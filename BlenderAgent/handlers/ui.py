"""UI introspection and control — what the user sees, and putting them on the right screen.

Everything is discovered from the running Blender (tool registry, keymaps, RNA),
so the result matches the user's version, add-ons and custom shortcuts.
"""

from __future__ import annotations

import os
import time
from typing import Any, Iterator, Optional

from .. import instance, live, ui_map
from ..helpers import InvalidInputError, NoViewportError, OperatorFailedError, get_object
from ..server import handler

# Blender applies workspace/editor/region changes on the next event-loop pass.
_SETTLE = 0.15

_SHADING = {"WIREFRAME", "SOLID", "MATERIAL", "RENDERED"}
_AXES = {"FRONT", "BACK", "LEFT", "RIGHT", "TOP", "BOTTOM"}
_SELECT_MODES = ("VERT", "EDGE", "FACE")

# Tool contexts and context.mode use different names than object.mode_set.
_CONTEXT_TO_OBJECT_MODE = {
    "OBJECT": "OBJECT",
    "POSE": "POSE",
    "SCULPT": "SCULPT",
    "SCULPT_CURVES": "SCULPT_CURVES",
    "PAINT_VERTEX": "VERTEX_PAINT",
    "PAINT_WEIGHT": "WEIGHT_PAINT",
    "PAINT_TEXTURE": "TEXTURE_PAINT",
    "PARTICLE": "PARTICLE_EDIT",
}
_EDIT_CONTEXT_BY_TYPE = {
    "MESH": "EDIT_MESH", "CURVE": "EDIT_CURVE", "SURFACE": "EDIT_SURFACE", "FONT": "EDIT_TEXT",
    "ARMATURE": "EDIT_ARMATURE", "META": "EDIT_METABALL", "LATTICE": "EDIT_LATTICE",
    "CURVES": "EDIT_CURVES", "GREASEPENCIL": "EDIT_GREASE_PENCIL", "POINTCLOUD": "EDIT_POINTCLOUD",
}

_operator_cache: Optional[list[tuple[str, str, str]]] = None


# ----------------------------------------------------------------------------
# Shared lookups
# ----------------------------------------------------------------------------

def _require_gui() -> None:
    import bpy  # type: ignore
    if bpy.app.background or not bpy.context.window_manager.windows:
        raise NoViewportError("this Blender has no window (headless); open one with blender_launch")


def _window(index: Any = None) -> Any:
    import bpy  # type: ignore
    windows = bpy.context.window_manager.windows
    i = int(index or 0)
    if not 0 <= i < len(windows):
        raise InvalidInputError(f"window {i} does not exist; {len(windows)} open")
    return windows[i]


def _region(area: Any, kind: str = "WINDOW") -> Any:
    return next((r for r in area.regions if r.type == kind), None)


def _pick_area(window: Any, body: dict[str, Any]) -> Any:
    """The area named by `area` index, else the 3D View, else the largest one."""
    areas = list(window.screen.areas)
    if body.get("area") is not None:
        i = int(body["area"])
        if not 0 <= i < len(areas):
            raise InvalidInputError(f"area {i} does not exist; this screen has {len(areas)}")
        return areas[i]
    views = [a for a in areas if a.type == "VIEW_3D"]
    return max(views or areas, key=lambda a: a.width * a.height)


def _override(window: Any, area: Any) -> Any:
    import bpy  # type: ignore
    return bpy.context.temp_override(window=window, area=area, region=_region(area))


def _tool_class(space_type: str) -> Any:
    from bl_ui.space_toolsystem_common import ToolSelectPanelHelper  # type: ignore
    return ToolSelectPanelHelper._tool_class_from_space_type(space_type)


def _tools(space_type: str) -> list[dict[str, Any]]:
    """Every toolbar tool of an editor, by mode. Call inside an override for that editor."""
    import bpy  # type: ignore
    cls = _tool_class(space_type)
    if cls is None:
        return []
    out: list[dict[str, Any]] = []
    shared = set()
    for mode, _items in cls.tools_all():
        try:
            tools = [t for t in cls._tools_flatten(cls.tools_from_context(bpy.context, mode=mode)) if t]
        except (AttributeError, TypeError, KeyError):
            continue
        for tool in tools:
            key = (mode, tool.idname)
            if key in shared:
                continue
            shared.add(key)
            out.append({"tool": tool.idname, "label": tool.label, "mode": mode})
    return out


def _active_tool(window: Any, area: Any) -> Optional[dict[str, Any]]:
    import bpy  # type: ignore
    cls = _tool_class(area.type)
    if cls is None:
        return None
    try:
        with _override(window, area):
            active = cls.tool_active_from_context(bpy.context)
            if active is None:
                return None
            label = next((t["label"] for t in _tools(area.type) if t["tool"] == active.idname), None)
            return {"tool": active.idname, "label": label}
    except (AttributeError, TypeError, KeyError):
        return None


def _translated(text: str) -> Optional[str]:
    import bpy  # type: ignore
    shown = bpy.app.translations.pgettext_iface(text)
    return shown if shown != text else None


# ----------------------------------------------------------------------------
# State
# ----------------------------------------------------------------------------

def _shrink(path: str, max_size: int) -> None:
    import bpy  # type: ignore
    image = bpy.data.images.load(path, check_existing=False)
    try:
        width, height = image.size
        factor = max_size / max(width, height, 1)
        if factor < 1:
            image.scale(max(int(width * factor), 1), max(int(height * factor), 1))
            image.save(filepath=path)
    finally:
        bpy.data.images.remove(image)


def _area_state(window: Any, index: int, area: Any) -> dict[str, Any]:
    space = area.spaces.active
    state: dict[str, Any] = {
        "area": index, "editor": area.ui_type,
        "x": area.x, "y": area.y, "width": area.width, "height": area.height,
    }
    for key, attr in (("toolbarOpen", "show_region_toolbar"), ("sidebarOpen", "show_region_ui")):
        if hasattr(space, attr):
            state[key] = bool(getattr(space, attr))
    sidebar = _region(area, "UI")
    if state.get("sidebarOpen") and sidebar is not None:
        tab = getattr(sidebar, "active_panel_category", None)
        if tab and tab != "UNSUPPORTED":
            state["sidebarTab"] = tab
    tool = _active_tool(window, area)
    if tool:
        state["activeTool"] = tool
    if area.type == "VIEW_3D":
        state["shading"] = space.shading.type
        state["view"] = space.region_3d.view_perspective if space.region_3d else None
        state["overlays"] = bool(space.overlay.show_overlays)
    elif area.type == "PROPERTIES":
        state["propertiesTab"] = space.context
    elif area.type == "NODE_EDITOR" and space.edit_tree:
        state["nodeTree"] = space.edit_tree.name
    return state


def _full_state() -> dict[str, Any]:
    import bpy  # type: ignore
    ctx = bpy.context
    windows = []
    for i, window in enumerate(ctx.window_manager.windows):
        windows.append({
            "window": i, "workspace": window.workspace.name, "scene": window.scene.name,
            "width": window.width, "height": window.height,
            "areaMaximized": bool(window.screen.show_fullscreen),
            "areas": [_area_state(window, n, a) for n, a in enumerate(window.screen.areas)],
        })
    layer = _window().view_layer
    obj = layer.objects.active
    data: dict[str, Any] = {
        "file": bpy.data.filepath or None,
        "unsaved": instance.has_unsaved_changes(),
        "windowMaximized": instance.is_window_maximized(),
        "workspaces": [w.name for w in bpy.data.workspaces],
        "windows": windows,
        "mode": obj.mode if obj else "OBJECT",
        "activeObject": {"name": obj.name, "type": obj.type} if obj else None,
        "selectedObjects": [o.name for o in layer.objects if o.select_get(view_layer=layer)][:50],
        "frame": ctx.scene.frame_current,
        "playing": any(w.screen.is_animation_playing for w in ctx.window_manager.windows),
        "recentOperators": [{"operator": op.bl_idname, "label": op.bl_label}
                            for op in list(ctx.window_manager.operators)[-8:]],
        "hint": (live.get_hint() or {}).get("text"),
        "live": live.settings(),
    }
    if obj is not None and obj.type == "MESH" and obj.mode == "EDIT":
        import bmesh  # type: ignore
        bm = bmesh.from_edit_mesh(obj.data)
        flags = ctx.scene.tool_settings.mesh_select_mode
        data["meshEdit"] = {
            "selectMode": [n for n, on in zip(_SELECT_MODES, flags) if on],
            "selectedVerts": sum(v.select for v in bm.verts),
            "selectedEdges": sum(e.select for e in bm.edges),
            "selectedFaces": sum(f.select for f in bm.faces),
        }
    return data


def _gotchas(window: Any) -> list[dict[str, str]]:
    """Settings that commonly make Blender look broken to someone learning it."""
    import bpy  # type: ignore
    found: list[dict[str, str]] = []

    def note(what: str, effect: str, fix: str) -> None:
        found.append({"what": what, "effect": effect, "fix": fix})

    scene, layer = window.scene, window.view_layer
    ts, obj = scene.tool_settings, layer.objects.active
    editing = obj is not None and obj.mode == "EDIT"

    if obj is None:
        note("no active object", "Edit Mode, modifiers and most Object menu entries are unavailable", "click an object")
    else:
        selected = obj.select_get(view_layer=layer)
        if not selected and obj.mode == "OBJECT":
            note(f"{obj.name} is active but not selected", "move/rotate/scale and delete skip it", "click it")
        if not obj.visible_get(view_layer=layer):
            note(f"{obj.name} is hidden", "edits to it are not visible", "Alt+H, or the eye icon in the Outliner")
        for attr, name in (("lock_location", "move"), ("lock_rotation", "rotate"), ("lock_scale", "scale")):
            axes = "".join(a for a, on in zip("XYZ", getattr(obj, attr)) if on)
            if axes and obj.mode == "OBJECT":
                note(f"{attr} is on for {axes}", f"{obj.name} does not {name} on those axes", "padlocks in Sidebar (N) › Item")
        if obj.library or (obj.data and obj.data.library):
            note(f"{obj.name} is linked from another file", "it cannot be edited here", "Object › Library Override, or edit the source file")
        if obj.data and getattr(obj.data, "users", 1) > 1 and obj.type != "EMPTY":
            note(f"{obj.name} shares its data with {obj.data.users - 1} other user(s)",
                 "editing one changes all; applying transforms or modifiers is refused",
                 "Object › Relations › Make Single User › Object & Data")
        scale = [round(v, 4) for v in obj.scale]
        if obj.type in _EDIT_CONTEXT_BY_TYPE and len({abs(v) for v in scale}) > 1:
            note(f"scale is not applied {scale}", "bevel, inset, UVs and some modifiers come out stretched",
                 "in Object Mode: Ctrl+A › Scale")
        if min(scale) < 0:
            note(f"negative scale {scale}", "normals may be flipped", "Ctrl+A › Scale, then recalculate normals (Shift+N in Edit Mode)")
        if obj.animation_data and obj.animation_data.drivers:
            paths = sorted({d.data_path for d in obj.animation_data.drivers})
            note(f"driven properties: {paths[:5]}", "values snap back when changed by hand", "right click the field › Delete Driver")
        if obj.constraints and any(not c.mute for c in obj.constraints):
            note(f"active constraints: {[c.name for c in obj.constraints if not c.mute]}",
                 "they can override moving or rotating by hand", "Properties › Constraints tab")
        for mod in obj.modifiers:
            if not mod.show_viewport:
                note(f"modifier {mod.name} is off in the viewport", "its effect is not visible", "monitor icon in the Modifiers tab")
            elif editing and not mod.show_in_editmode:
                note(f"modifier {mod.name} is hidden in Edit Mode", "the mesh looks different while editing", "Edit Mode icon in the Modifiers tab")
        if obj.type == "MESH" and obj.data.shape_keys and obj.active_shape_key_index > 0:
            note(f"shape key {obj.active_shape_key.name} is active", "sculpt and edits go into that key, not the base shape",
                 "select Basis in Properties › Data › Shape Keys")

    if editing and obj.type == "MESH":
        import bmesh  # type: ignore
        bm = bmesh.from_edit_mesh(obj.data)
        if not any(v.select for v in bm.verts):
            note("nothing is selected in the mesh", "extrude, bevel, inset, delete do nothing", "press A for all, or click elements")
        hidden = sum(f.hide for f in bm.faces)
        if hidden:
            note(f"{hidden} faces are hidden", "part of the mesh seems missing", "Alt+H")
        if ts.use_mesh_automerge:
            note("Auto Merge is on", "vertices fuse when moved onto each other", "Options in the 3D View header, top right")
        if obj.data.use_mirror_x or obj.data.use_mirror_y or obj.data.use_mirror_z:
            note("mesh symmetry is on", "edits repeat on the other side", "X/Y/Z butterfly icon in the 3D View header, top right")

    if (ts.use_proportional_edit if editing else ts.use_proportional_edit_objects):
        note("Proportional Editing is on", "moving one thing drags its neighbours", "press O")
    if ts.use_snap:
        note(f"snapping is on ({', '.join(sorted(ts.snap_elements))})", "movement jumps instead of being smooth", "magnet icon, or Shift+Tab")
    if ts.use_transform_data_origin:
        note("Options › Origins is on", "transforms move the origin, not the object", "Options in the 3D View header, top right")
    if ts.use_transform_pivot_point_align:
        note("Options › Locations is on", "rotate and scale only change positions", "Options in the 3D View header, top right")
    if ts.use_transform_skip_children:
        note("Options › Parents is on", "children stay behind when the parent moves", "Options in the 3D View header, top right")
    if ts.use_keyframe_insert_auto:
        note("Auto Keying is on", "every transform records a keyframe", "round record button in the Timeline")
    pivot = ts.transform_pivot_point
    if pivot in {"CURSOR", "INDIVIDUAL_ORIGINS", "ACTIVE_ELEMENT"}:
        note(f"pivot point is {pivot}", "rotate and scale turn around it, not the middle of the selection", "press . (period) › Median Point")
    orientation = scene.transform_orientation_slots[0].type
    if orientation != "GLOBAL":
        note(f"transform orientation is {orientation}", "the X/Y/Z gizmo is not aligned to the world", "press , (comma) › Global")

    for area in window.screen.areas:
        if area.type != "VIEW_3D":
            continue
        space = area.spaces.active
        if space.local_view:
            note("Local View is on", "other objects are hidden in this viewport", "press / on the numpad")
        if space.region_3d and space.region_3d.use_clip_planes:
            note("Clipping Region is on", "the view cuts objects off", "Alt+B")
        if not space.overlay.show_overlays:
            note("overlays are off", "grid, selection outline and edit wires are invisible", "overlay button in the 3D View header")
        if not space.show_gizmo:
            note("gizmos are off", "move/rotate handles do not show", "Ctrl+` or the gizmo button in the header")
        if space.lock_camera:
            note("Lock Camera to View is on", "orbiting the view moves the camera", "Sidebar (N) › View")
    return found


def _operator_available(window: Any, area: Any, idname: str) -> dict[str, Any]:
    import bpy  # type: ignore
    known = {op[0] for op in _operators()}
    if idname not in known:
        raise InvalidInputError(f"no operator {idname!r}; look it up with ui_find")
    module, name = idname.split(".", 1)
    with _override(window, area):
        ok = bool(getattr(getattr(bpy.ops, module), name).poll())
        mode = bpy.context.mode
    return {"operator": idname, "availableNow": ok, "mode": mode, "editor": area.ui_type}


@handler("POST", "/ui/state")
def ui_state(body: dict[str, Any]) -> dict[str, Any]:
    """What the user is looking at right now.

    Body: { screenshotPath?: str, maxSize?: int, checkOperator?: str }
    """
    import bpy  # type: ignore
    _require_gui()
    data = _full_state()
    window = _window()
    data["gotchas"] = _gotchas(window)
    if body.get("checkOperator"):
        data["operatorCheck"] = _operator_available(window, _pick_area(window, body), str(body["checkOperator"]))
    refs: dict[str, Any] = {}
    if data["activeObject"]:
        refs["objectName"] = data["activeObject"]["name"]
    path = body.get("screenshotPath")
    if path:
        os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        with bpy.context.temp_override(window=_window()):
            bpy.ops.screen.screenshot(filepath=path)
        if body.get("maxSize"):
            _shrink(path, int(body["maxSize"]))
        data["screenshot"] = path
        refs["filepath"] = path
    return {"ok": True, "data": data, "refs": refs}


# ----------------------------------------------------------------------------
# Control
# ----------------------------------------------------------------------------

def _set_enum(target: Any, attr: str, value: str, what: str) -> None:
    try:
        setattr(target, attr, value)
    except TypeError as exc:
        raise InvalidInputError(f"{what} {value!r} is not available here: {exc}") from exc


def _resolve_tool(query: str, area: Any, mode: str) -> dict[str, Any]:
    tools = _tools(area.type)
    q = query.strip().lower()
    ranked = [
        [t for t in tools if q in (t["tool"].lower(), t["label"].lower(), (_translated(t["label"]) or "").lower())],
        [t for t in tools if q in t["label"].lower() or q in t["tool"].lower()],
    ]
    for matches in ranked:
        if not matches:
            continue
        # mode None marks tools shared by every mode of the editor
        return next((t for t in matches if t["mode"] in (mode, None)), matches[0])
    raise InvalidInputError(f"no toolbar tool matches {query!r} in {area.ui_type}; look it up with ui_find")


def _set_mode(window: Any, area: Any, mode: str) -> None:
    import bpy  # type: ignore
    obj = window.view_layer.objects.active
    if obj is None:
        if mode == "OBJECT":
            return
        raise InvalidInputError(f"mode {mode} needs an active object; pass objectName")
    if obj.mode == mode:
        return
    with _override(window, area):
        try:
            bpy.ops.object.mode_set(mode=mode)
        except (RuntimeError, TypeError) as exc:
            raise InvalidInputError(f"{obj.name} ({obj.type}) cannot enter {mode}: {exc}") from exc


def _context_mode(window: Any, area: Any) -> str:
    import bpy  # type: ignore
    with _override(window, area):
        return bpy.context.mode


def _activate_tool(window: Any, area: Any, query: str, applied: dict[str, Any]) -> None:
    import bpy  # type: ignore
    mode = _context_mode(window, area) if area.type == "VIEW_3D" else ""
    with _override(window, area):
        tool = _resolve_tool(query, area, mode)
    if area.type == "VIEW_3D" and tool["mode"] not in (mode, None):
        obj = window.view_layer.objects.active
        needed = tool["mode"]
        target = _CONTEXT_TO_OBJECT_MODE.get(needed)
        if target is None and obj is not None and _EDIT_CONTEXT_BY_TYPE.get(obj.type) == needed:
            target = "EDIT"
        if target is None:
            have = f"{obj.name} is a {obj.type}" if obj else "nothing is active"
            raise InvalidInputError(f"{tool['label']} only exists in {needed}, but {have}")
        _set_mode(window, area, target)
        applied["mode"] = target
    with _override(window, area):
        bpy.ops.wm.tool_set_by_id(name=tool["tool"], space_type=area.type)
    active = _active_tool(window, area)
    if not active or active["tool"] != tool["tool"]:
        raise OperatorFailedError(f"Blender did not switch to {tool['tool']}")
    applied["tool"] = active


def _set_view(window: Any, area: Any, view: str) -> None:
    import bpy  # type: ignore
    r3d = area.spaces.active.region_3d
    with _override(window, area):
        if view in _AXES:
            bpy.ops.view3d.view_axis(type=view)
        elif view == "CAMERA":
            if window.scene.camera is None:
                raise InvalidInputError("the scene has no active camera")
            r3d.view_perspective = "CAMERA"
        elif view in ("PERSP", "ORTHO"):
            r3d.view_perspective = view
        else:
            raise InvalidInputError(f"unknown view {view!r}")


def _open_popup(window: Any, area: Any, key: str, idname: str) -> None:
    """Open a menu or panel as a popup and leave it for the user."""
    import bpy  # type: ignore
    kind = "MT" if key == "openMenu" else "PT"
    if f"_{kind}_" not in idname or getattr(bpy.types, idname, None) is None:
        raise InvalidInputError(f"{idname!r} is not a {key[4:].lower()} id; get it from ui_find")
    # Popups open at the pointer and close when it is far away.
    region = _region(area)
    window.cursor_warp(region.x + region.width // 3, region.y + region.height * 2 // 3)
    with _override(window, area):
        if key == "openMenu":
            result = bpy.ops.wm.call_menu("INVOKE_DEFAULT", name=idname)
        else:
            result = bpy.ops.wm.call_panel("INVOKE_DEFAULT", name=idname, keep_open=True)
    # Blender answers CANCELLED for a menu with no entries in this context.
    if result == {"CANCELLED"}:
        raise InvalidInputError(f"{idname} has nothing to show in the current mode")


@handler("POST", "/ui/set")
def ui_set(body: dict[str, Any]) -> Iterator[float]:
    """Put the user's screen in a given state. Steps run in a fixed order and
    stop at the first failure; the error says what was already applied.

    Body: { window?, area?, workspace?, objectName?, mode?, selectMode?, editor?,
            maximizeArea?, toolbar?, sidebar?, sidebarTab?, propertiesTab?, tool?,
            shading?, overlays?, view?, frame?, focusWindow?, openMenu?, openPanel? }
    """
    import bpy  # type: ignore
    _require_gui()
    applied: dict[str, Any] = {}
    warnings: list[str] = []

    def screen() -> tuple[Any, Any]:
        # Re-read after each yield: a workspace switch frees the old area pointers.
        window = _window(body.get("window"))
        return window, _pick_area(window, body)

    def view3d(what: str) -> tuple[Any, Any]:
        window, area = screen()
        if area.type != "VIEW_3D":
            raise InvalidInputError(f"{what} needs a 3D View; this area is {area.ui_type}")
        return window, area

    try:
        if body.get("workspace"):
            workspace = bpy.data.workspaces.get(body["workspace"])
            if workspace is None:
                names = [w.name for w in bpy.data.workspaces]
                raise InvalidInputError(f"workspace {body['workspace']!r} not in this file; it has {names}")
            window = _window(body.get("window"))
            if window.workspace != workspace:
                window.workspace = workspace
                yield _SETTLE
            applied["workspace"] = _window(body.get("window")).workspace.name

        if body.get("objectName"):
            window, area = screen()
            obj = get_object(body["objectName"])
            layer = window.view_layer
            if obj.name not in layer.objects:
                raise InvalidInputError(f"{obj.name} is not in the visible view layer")
            if layer.objects.active != obj:
                _set_mode(window, area, "OBJECT")
            if not (layer.objects.active == obj and obj.mode != "OBJECT"):
                for other in layer.objects:
                    other.select_set(other == obj, view_layer=layer)
                layer.objects.active = obj
            applied["objectName"] = obj.name

        if body.get("mode"):
            window, area = screen()
            _set_mode(window, area, body["mode"])
            applied["mode"] = body["mode"]

        if body.get("selectMode"):
            wanted = body["selectMode"]
            if isinstance(wanted, str):
                wanted = [wanted]
            if not set(wanted) <= set(_SELECT_MODES):
                raise InvalidInputError(f"selectMode takes {_SELECT_MODES}")
            _window(body.get("window")).scene.tool_settings.mesh_select_mode = [m in wanted for m in _SELECT_MODES]
            applied["selectMode"] = wanted

        if body.get("editor"):
            window = _window(body.get("window"))
            existing = None
            if body.get("area") is None:
                existing = next((i for i, a in enumerate(window.screen.areas) if a.ui_type == body["editor"]), None)
            if existing is not None:
                body["area"] = existing
            else:
                area = _pick_area(window, body)
                body["area"] = list(window.screen.areas).index(area)
                _set_enum(area, "ui_type", body["editor"], "editor")
                yield _SETTLE
            applied["editor"], applied["area"] = body["editor"], body["area"]

        if body.get("maximizeArea") is not None:
            window, area = screen()
            wanted = bool(body["maximizeArea"])
            if bool(window.screen.show_fullscreen) != wanted:
                with _override(window, area):
                    bpy.ops.screen.screen_full_area()
                # A maximized area lives alone on a temporary screen, so indices restart.
                body["area"] = None
                yield _SETTLE
            applied["maximizeArea"] = wanted

        for key, attr in (("toolbar", "show_region_toolbar"), ("sidebar", "show_region_ui")):
            wanted = body.get(key)
            if key == "sidebar" and body.get("sidebarTab"):
                wanted = True
            if wanted is None:
                continue
            _window_, area = screen()
            space = area.spaces.active
            if not hasattr(space, attr):
                raise InvalidInputError(f"{area.ui_type} has no {key}")
            setattr(space, attr, bool(wanted))
            applied[key] = bool(wanted)
            yield _SETTLE

        if body.get("sidebarTab"):
            _window_, area = screen()
            region = _region(area, "UI")
            if region is None or not hasattr(region, "active_panel_category"):
                raise InvalidInputError(f"sidebar tabs cannot be switched in {area.ui_type}")
            _set_enum(region, "active_panel_category", body["sidebarTab"], "sidebar tab")
            area.tag_redraw()
            applied["sidebarTab"] = region.active_panel_category

        if body.get("propertiesTab"):
            window = _window(body.get("window"))
            area = next((a for a in window.screen.areas if a.type == "PROPERTIES"), None)
            if area is None:
                raise InvalidInputError("no Properties editor on this screen")
            _set_enum(area.spaces.active, "context", body["propertiesTab"], "properties tab")
            applied["propertiesTab"] = area.spaces.active.context

        if body.get("tool"):
            window, area = screen()
            _activate_tool(window, area, str(body["tool"]), applied)

        if body.get("shading"):
            if body["shading"] not in _SHADING:
                raise InvalidInputError(f"shading takes {sorted(_SHADING)}")
            _window_, area = view3d("shading")
            area.spaces.active.shading.type = body["shading"]
            applied["shading"] = body["shading"]

        if body.get("overlays") is not None:
            _window_, area = view3d("overlays")
            area.spaces.active.overlay.show_overlays = bool(body["overlays"])
            applied["overlays"] = bool(body["overlays"])

        if body.get("view"):
            window, area = view3d("view")
            _set_view(window, area, body["view"])
            applied["view"] = body["view"]

        if body.get("frame"):
            window, area = view3d("frame")
            with _override(window, area):
                if body["frame"] == "ALL":
                    bpy.ops.view3d.view_all()
                elif bpy.ops.view3d.view_selected.poll():
                    bpy.ops.view3d.view_selected()
                else:
                    raise InvalidInputError("nothing is selected to frame")
            applied["frame"] = body["frame"]

        if body.get("focusWindow"):
            focused = instance.show_window(maximize=False)
            applied["focusWindow"] = bool(focused)
            if not focused:
                warnings.append("could not bring Blender to the front; the user has to click its window")
        for key in ("openMenu", "openPanel"):
            if body.get(key):
                window, area = screen()
                _open_popup(window, area, key, str(body[key]))
                applied[key] = body[key]
    except Exception as exc:
        if applied:
            exc.args = (f"{exc} (already applied: {applied})",)
        raise

    if not applied:
        raise InvalidInputError("nothing to do; pass at least one setting")
    yield 0.05
    window, area = screen()
    return {
        "ok": True,
        "data": {"applied": applied, "mode": _context_mode(window, area),
                 "screen": _area_state(window, list(window.screen.areas).index(area), area)},
        "warnings": warnings,
        "nextSteps": ["ui_hint can tell the user what to do on this screen"],
    }


# ----------------------------------------------------------------------------
# Lookup
# ----------------------------------------------------------------------------

def _shortcuts() -> dict[str, list[str]]:
    import bpy  # type: ignore
    out: dict[str, list[str]] = {}
    config = bpy.context.window_manager.keyconfigs.user
    for keymap in config.keymaps:
        # Tool keymaps ("3D View Tool: ...") only apply while that tool is active.
        if keymap.is_modal or "Tool:" in keymap.name:
            continue
        for item in keymap.keymap_items:
            if not item.active or item.map_type not in {"KEYBOARD", "MOUSE"}:
                continue
            text = f"{item.to_string()} ({keymap.name})"
            entry = out.setdefault(item.idname, [])
            if text not in entry:
                entry.append(text)
    return out


def _operators() -> list[tuple[str, str, str]]:
    global _operator_cache
    import bpy  # type: ignore
    if _operator_cache is None:
        found = []
        for module in dir(bpy.ops):
            for name in dir(getattr(bpy.ops, module)):
                try:
                    rna = getattr(getattr(bpy.ops, module), name).get_rna_type()
                except (KeyError, AttributeError, RuntimeError):
                    continue
                found.append((f"{module}.{name}", rna.name, rna.description))
        _operator_cache = found
    return _operator_cache


def _score(words: list[str], *names: Optional[str]) -> int:
    texts = [n.lower().replace("_", " ") for n in names if n]
    joined = " ".join(words)
    if joined in texts:
        return 100
    if any(t.startswith(joined) for t in texts):
        return 60
    if any(all(w in t for w in words) for t in texts):
        return 40
    return 0


@handler("POST", "/ui/find")
def ui_find(body: dict[str, Any]) -> dict[str, Any]:
    """Search toolbar tools, operators (shortcut and menu path), settings (current
    value and panel), workspaces and sidebar tabs. Headless finds operators only.

    Body: { query: str, limit?: int=10, area?: int }
    """
    import bpy  # type: ignore
    query = str(body.get("query") or "").strip()
    if not query:
        raise InvalidInputError("query is required")
    words = query.lower().replace("_", " ").split()
    limit = max(1, int(body.get("limit") or 10))

    tools: dict[tuple[str, str], dict[str, Any]] = {}
    seen_editors = set()
    if not bpy.app.background:
        for window in bpy.context.window_manager.windows:
            for area in window.screen.areas:
                if area.type in seen_editors:
                    continue
                seen_editors.add(area.type)
                with _override(window, area):
                    listed = _tools(area.type)
                for tool in listed:
                    score = _score(words, tool["label"], tool["tool"].split(".")[-1], _translated(tool["label"]))
                    if not score:
                        continue
                    entry = tools.setdefault((area.type, tool["tool"]), {
                        "tool": tool["tool"], "label": tool["label"], "editor": area.ui_type,
                        "modes": [], "_score": score})
                    entry["modes"].append(tool["mode"] or "ANY")

    menus: list[dict[str, Any]] = []
    settings: list[dict[str, Any]] = []
    if not bpy.app.background:
        window = _window()
        main = _pick_area(window, body)
        with _override(window, main):
            menus = ui_map.menu_entries(main.type, bpy.context)
        for area in {a.type: a for a in window.screen.areas if a.type in {main.type, "PROPERTIES"}}.values():
            with _override(window, area):
                for entry in ui_map.settings(bpy.context, area.type):
                    score = _score(words, entry["label"], entry["name"], entry["id"], _translated(entry["name"]))
                    if score and not any(s["id"] == entry["id"] and s["where"] == entry["where"] for s in settings):
                        settings.append({**entry, "_score": score})
    places: dict[str, list[dict[str, str]]] = {}
    for entry in menus:
        if entry["operator"]:
            places.setdefault(entry["operator"], []).append({"path": entry["path"], "openMenu": entry["openMenu"]})
    matching_menus = [{"path": m["path"], "openMenu": m["openMenu"], "_score": _score(words, m["label"], _translated(m["label"]))}
                      for m in menus]

    shortcuts = _shortcuts()
    operators = []
    for idname, label, description in _operators():
        score = _score(words, label, idname.split(".", 1)[1], _translated(label))
        if score:
            keys = shortcuts.get(idname, [])
            operators.append({"operator": idname, "label": label, "description": description,
                              "shortcuts": keys[:4], "menus": places.get(idname, [])[:3],
                              "_score": score + (10 if keys else 0) + (10 if idname in places else 0)})

    tabs = {getattr(cls, "bl_category", None) for cls in bpy.types.Panel.__subclasses__()
            if getattr(cls, "bl_region_type", "") == "UI" and getattr(cls, "bl_space_type", "") == "VIEW_3D"}

    def top(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
        items.sort(key=lambda e: -e["_score"])
        return [{k: v for k, v in e.items() if k != "_score"} for e in items[:limit]]

    for entry in tools.values():
        # Mode None repeats whatever the current mode offers.
        entry["modes"] = [m for m in entry["modes"] if m != "ANY"] or ["ANY"]
    data = {
        "tools": top(list(tools.values())),
        "operators": top(operators),
        "menuEntries": top([m for m in matching_menus if m["_score"]]),
        "settings": top(settings),
        "workspaces": [w.name for w in bpy.data.workspaces if _score(words, w.name)],
        "sidebarTabs": sorted(t for t in tabs if t and _score(words, t)),
    }
    out: dict[str, Any] = {"ok": True, "data": data,
                           "nextSteps": ["menus and settings are those of the current mode and screen; "
                                         "change mode with ui_set first if the thing lives in another one",
                                         "ui_set openMenu / openPanel / propertiesTab / sidebarTab shows it to the user"]}
    if not any(data.values()):
        out["warnings"] = [f"nothing matches {query!r}; Blender's English names work best"]
    return out


# ----------------------------------------------------------------------------
# Guidance and live mode
# ----------------------------------------------------------------------------

@handler("POST", "/ui/hint")
def ui_hint(body: dict[str, Any]) -> dict[str, Any]:
    """Show a card over the 3D View, or remove it.

    Body: { text?: str, title?: str, seconds?: float, clear?: bool }
    """
    _require_gui()
    if body.get("clear"):
        live.set_hint(None)
        return {"ok": True, "data": {"visible": False}}
    text = str(body.get("text") or "").strip()
    if not text:
        raise InvalidInputError("text is required unless clear=true")
    seconds = body.get("seconds")
    live.set_hint({"text": text, "title": body.get("title"),
                   "until": time.monotonic() + float(seconds) if seconds else None})
    if live.main_view3d() is None:
        return {"ok": True, "data": {"visible": False},
                "warnings": ["no 3D View on this screen, so the hint is not visible yet"]}
    return {"ok": True, "data": {"visible": True},
            "nextSteps": ["ui_get_state shows whether the user did it (recentOperators, selection, mode)"]}


@handler("POST", "/ui/live")
def ui_live(body: dict[str, Any]) -> dict[str, Any]:
    """Read or change live mode. Saved for the next session.

    Body: { enabled?: bool, stepDelay?: float, follow?: bool, hud?: bool }
    """
    if any(body.get(k) is not None for k in ("enabled", "stepDelay", "follow", "hud")):
        delay = body.get("stepDelay")
        if delay is not None and not 0 <= float(delay) <= 5:
            raise InvalidInputError("stepDelay must be between 0 and 5 seconds")
        live.configure(body)
    out: dict[str, Any] = {"ok": True, "data": live.settings()}
    if live.settings()["enabled"] and not live.active():
        out["warnings"] = ["this Blender is headless, so there is nothing to watch"]
    return out
