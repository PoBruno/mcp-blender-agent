"""Where things live in the interface.

Menus and panels are Python classes with a `draw` method. Running `draw`
against a recording layout yields what they contain, so the map always matches
this Blender version, the current mode and the enabled add-ons.
"""

from __future__ import annotations

import types
from typing import Any, Iterator, Optional

_ROOT_MENUS = {
    "VIEW_3D": "VIEW3D_MT_editor_menus",
    "IMAGE_EDITOR": "IMAGE_MT_editor_menus",
    "NODE_EDITOR": "NODE_MT_editor_menus",
    "DOPESHEET_EDITOR": "DOPESHEET_MT_editor_menus",
    "GRAPH_EDITOR": "GRAPH_MT_editor_menus",
    "NLA_EDITOR": "NLA_MT_editor_menus",
    "SEQUENCE_EDITOR": "SEQUENCER_MT_editor_menus",
    "TEXT_EDITOR": "TEXT_MT_editor_menus",
    "CLIP_EDITOR": "CLIP_MT_tracking_editor_menus",
}
_MAX_DEPTH = 5


class _Sink:
    """Accepts any attribute, call or item access a draw method throws at it."""

    def __getattr__(self, _name: str) -> Any:
        return _Sink()

    def __setattr__(self, _name: str, _value: Any) -> None:
        pass

    def __call__(self, *_args: Any, **_kwargs: Any) -> Any:
        return _Sink()

    def __bool__(self) -> bool:
        return True


class _Recorder:
    """Stands in for UILayout and records operators, submenus and properties."""

    def __init__(self) -> None:
        object.__setattr__(self, "items", [])

    def __setattr__(self, _name: str, _value: Any) -> None:
        pass

    def __getattr__(self, name: str) -> Any:
        if name.startswith("template_") or name in {"label", "separator", "separator_spacer", "context_pointer_set"}:
            return lambda *_a, **_k: None
        return lambda *_a, **_k: self

    def _add(self, kind: str, name: str, text: Optional[str], data: Any = None) -> None:
        self.items.append((kind, name, text, data))

    def panel(self, *_args: Any, **_kwargs: Any) -> Any:
        return self, self

    panel_prop = panel

    def operator(self, operator: str, text: Optional[str] = None, **_k: Any) -> Any:
        self._add("operator", operator, text)
        return _Sink()

    def operator_menu_enum(self, operator: str, property: str = "", text: Optional[str] = None, **_k: Any) -> Any:
        self._add("operator", operator, text)
        return _Sink()

    def operator_enum(self, operator: str, property: str = "", **_k: Any) -> None:
        self._add("operator", operator, None)

    def menu(self, menu: str, text: Optional[str] = None, **_k: Any) -> None:
        self._add("menu", menu, text)

    def menu_contents(self, menu: str) -> None:
        self._add("contents", menu, None)

    def popover(self, panel: str = "", text: Optional[str] = None, **_k: Any) -> None:
        self._add("popover", panel, text)

    def prop(self, data: Any, property: str, text: Optional[str] = None, **_k: Any) -> None:
        self._add("prop", property, text, data)

    def prop_menu_enum(self, data: Any, property: str, text: Optional[str] = None, **_k: Any) -> None:
        self._add("prop", property, text, data)

    def prop_enum(self, data: Any, property: str, value: str, **_k: Any) -> None:
        self._add("prop", property, None, data)

    def prop_search(self, data: Any, property: str, *_a: Any, text: Optional[str] = None, **_k: Any) -> None:
        self._add("prop", property, text, data)


class _FakeSelf:
    """`self` for a draw method: our layout, everything else from the class."""

    def __init__(self, cls: Any, layout: _Recorder) -> None:
        object.__setattr__(self, "_cls", cls)
        object.__setattr__(self, "layout", layout)

    def __getattr__(self, name: str) -> Any:
        value = getattr(object.__getattribute__(self, "_cls"), name)
        return types.MethodType(value, self) if isinstance(value, types.FunctionType) else value


def _drawn(cls: Any, context: Any) -> list[tuple[str, str, Optional[str], Any]]:
    recorder = _Recorder()
    try:
        if hasattr(cls, "poll") and not cls.poll(context):
            return []
        cls.draw(_FakeSelf(cls, recorder), context)
    except Exception:  # noqa: BLE001  (add-on UI code can do anything; keep what was recorded)
        pass
    return recorder.items


def _operator_label(idname: str) -> str:
    import bpy  # type: ignore
    try:
        module, name = idname.split(".", 1)
        return getattr(getattr(bpy.ops, module), name).get_rna_type().name
    except (AttributeError, KeyError, ValueError):
        return idname


def _walk(menu_id: str, trail: list[str], context: Any, seen: set[str], depth: int) -> Iterator[dict[str, Any]]:
    import bpy  # type: ignore
    cls = getattr(bpy.types, menu_id, None)
    if cls is None or menu_id in seen or depth > _MAX_DEPTH:
        return
    seen.add(menu_id)
    for kind, name, text, _data in _drawn(cls, context):
        if kind == "operator":
            label = text if text else _operator_label(name)
            yield {"operator": name, "label": label, "path": " › ".join([*trail, label]), "openMenu": menu_id}
        elif kind == "contents":
            yield from _walk(name, trail, context, seen, depth + 1)
        elif kind == "menu":
            sub = getattr(bpy.types, name, None)
            label = text or getattr(sub, "bl_label", "") or name
            yield {"operator": None, "label": label, "path": " › ".join([*trail, label]), "openMenu": name}
            yield from _walk(name, [*trail, label], context, seen, depth + 1)


def menu_entries(space_type: str, context: Any) -> list[dict[str, Any]]:
    """Every entry in the editor's header menus plus the top bar, in the current mode."""
    seen: set[str] = set()
    out: list[dict[str, Any]] = []
    for root in (_ROOT_MENUS.get(space_type), "TOPBAR_MT_editor_menus"):
        if root:
            out.extend(_walk(root, [], context, seen, 0))
    return out


def settings(context: Any, space_type: str) -> Iterator[dict[str, Any]]:
    """Properties drawn by the panels of one editor that apply right now."""
    import bpy  # type: ignore
    for cls in [*bpy.types.Header.__subclasses__(), *bpy.types.Panel.__subclasses__()]:
        if getattr(cls, "bl_space_type", "") != space_type:
            continue
        region = getattr(cls, "bl_region_type", "")
        title = getattr(cls, "bl_label", "") or cls.__name__
        is_header = issubclass(cls, bpy.types.Header)
        if is_header:
            tab = ""
            place = "Editor header (the bar along its edge)"
        elif space_type == "PROPERTIES":
            tab = str(getattr(cls, "bl_context", "")).upper()
            place = f"Properties › {tab.title()} tab › {title}"
        elif region == "UI":
            tab = getattr(cls, "bl_category", "")
            place = f"Sidebar (N) › {tab} › {title}"
        else:
            tab = ""
            place = f"Header popover › {title}"
        for kind, name, text, data in _drawn(cls, context):
            if kind != "prop":
                continue
            try:
                rna = data.bl_rna.properties[name]
                value = getattr(data, name)
            except (AttributeError, KeyError, TypeError):
                continue
            if not isinstance(value, (bool, int, float, str)):
                value = None
            entry = {"label": text or rna.name, "name": rna.name, "id": name, "value": value,
                     "description": rna.description, "where": place}
            if is_header:
                pass
            elif space_type == "PROPERTIES":
                entry["propertiesTab"] = tab
            elif region == "UI":
                entry["sidebarTab"] = tab
            else:
                entry["openPanel"] = cls.__name__
            yield entry
