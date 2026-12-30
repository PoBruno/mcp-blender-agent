"""Live mode — makes agent edits watchable in the open viewport.

Three parts: the server runs one edit per event-loop tick so Blender redraws in
between, a HUD lists what just happened, and the view glides to the edited
object when it is off-screen or tiny. Selection is never changed: later tool
calls may depend on it.
"""

from __future__ import annotations

import logging
import math
import time
from typing import Any, Iterator, Optional

from . import instance

logger = logging.getLogger("BlenderAgent.live")

_DEFAULTS: dict[str, Any] = {"enabled": True, "stepDelay": 0.15, "follow": True, "hud": True}
_MAX_BATCH_DELAY = 30.0
_HUD_SECS = 5.0
_GLIDE_STEPS = 14

_settings: dict[str, Any] = dict(_DEFAULTS)
_background = True
_suppressed = False
_events: list[tuple[float, str, bool]] = []
_hint: Optional[dict[str, Any]] = None
_focus_name: Optional[str] = None
_focus_until = 0.0
_draw_handles: list[Any] = []
_glide: Optional[Iterator[None]] = None
_was_drawing = False


def start() -> None:
    global _background
    import bpy  # type: ignore
    _background = bool(bpy.app.background)
    saved = instance.read_config().get("live")
    _settings.update(_DEFAULTS)
    if isinstance(saved, dict):
        _settings.update({k: v for k, v in saved.items() if k in _DEFAULTS})
    if not _background and not _draw_handles:
        space = bpy.types.SpaceView3D
        _draw_handles.append(space.draw_handler_add(_draw_pixels, (), "WINDOW", "POST_PIXEL"))
        _draw_handles.append(space.draw_handler_add(_draw_outline, (), "WINDOW", "POST_VIEW"))


def stop() -> None:
    import bpy  # type: ignore
    for handle in _draw_handles:
        try:
            bpy.types.SpaceView3D.draw_handler_remove(handle, "WINDOW")
        except ValueError:
            pass
    _draw_handles.clear()
    _events.clear()


def active() -> bool:
    return bool(_settings["enabled"]) and not _background


def settings() -> dict[str, Any]:
    return {**_settings, "active": active()}


def configure(patch: dict[str, Any]) -> None:
    _settings.update({k: v for k, v in patch.items() if k in _DEFAULTS and v is not None})
    instance.write_config({"live": dict(_settings)})
    redraw()


def batch_delay(op_count: int) -> float:
    return min(float(_settings["stepDelay"]), _MAX_BATCH_DELAY / max(op_count, 1))


def set_hint(hint: Optional[dict[str, Any]]) -> None:
    global _hint
    _hint = hint
    redraw()


def get_hint() -> Optional[dict[str, Any]]:
    if _hint and _hint["until"] and time.monotonic() > _hint["until"]:
        return None
    return _hint


def suppress(value: bool) -> None:
    """Keep overlays out of the screenshots the agent judges its work by."""
    global _suppressed
    _suppressed = value


def redraw() -> None:
    import bpy  # type: ignore
    if _background:
        return
    for window in bpy.context.window_manager.windows:
        for area in window.screen.areas:
            if area.type == "VIEW_3D":
                area.tag_redraw()


def after_edit(path: str, body: dict[str, Any], result: dict[str, Any]) -> None:
    """Called on the main thread after every mutating handler."""
    global _focus_name, _focus_until
    if not active():
        return
    now = time.monotonic()
    ok = bool(result.get("ok", True))
    obj = _edited_object(body, result)
    label = path.strip("/").replace("/", " › ").replace("_", " ")
    _events.append((now, f"{label}  ·  {obj.name}" if obj else label, ok))
    del _events[:-6]
    if obj is not None:
        _focus_name, _focus_until = obj.name, now + 1.5
        if ok and _settings["follow"]:
            frame_object(obj)
    redraw()


def tick() -> None:
    global _glide, _was_drawing
    if _background:
        return
    if _glide is not None:
        try:
            next(_glide)
        except StopIteration:
            _glide = None
        except Exception:  # noqa: BLE001  (area closed mid-glide)
            _glide = None
            logger.debug("glide aborted", exc_info=True)
    drawing = bool(_recent_events()) or time.monotonic() < _focus_until or get_hint() is not None
    if _was_drawing and not drawing:
        redraw()
    _was_drawing = drawing


def _edited_object(body: dict[str, Any], result: dict[str, Any]) -> Any:
    import bpy  # type: ignore
    refs = result.get("refs") if isinstance(result.get("refs"), dict) else {}
    for source in (refs, body):
        for key in ("objectName", "meshObjectName", "armatureName", "name"):
            name = source.get(key)
            if isinstance(name, str):
                obj = bpy.data.objects.get(name)
                if obj is not None and obj.name in bpy.context.view_layer.objects:
                    return obj
    return None


# ----------------------------------------------------------------------------
# Follow
# ----------------------------------------------------------------------------

def main_view3d() -> Optional[tuple[Any, Any, Any]]:
    import bpy  # type: ignore
    if _background:
        return None
    best = None
    for window in bpy.context.window_manager.windows:
        for area in window.screen.areas:
            if area.type == "VIEW_3D":
                size = area.width * area.height
                if best is None or size > best[0]:
                    region = next((r for r in area.regions if r.type == "WINDOW"), None)
                    if region is not None:
                        best = (size, window, area, region)
    return best[1:] if best else None


def frame_object(obj: Any, *, force: bool = False) -> bool:
    """Glide the largest viewport to `obj`. Leaves the view alone when it already shows it."""
    global _glide
    import bpy  # type: ignore
    from bpy_extras.view3d_utils import location_3d_to_region_2d  # type: ignore
    from mathutils import Vector  # type: ignore

    found = main_view3d()
    if found is None:
        return False
    _window, area, region = found
    space = area.spaces.active
    r3d = space.region_3d
    if r3d is None or (r3d.view_perspective == "CAMERA" and not force):
        return False

    bpy.context.view_layer.update()
    corners = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    center = sum(corners, Vector()) / 8
    radius = max((c - center).length for c in corners) or 0.5

    if not force:
        flat = [location_3d_to_region_2d(region, r3d, c) for c in corners]
        if all(p is not None and 0 <= p.x <= region.width and 0 <= p.y <= region.height for p in flat):
            xs, ys = [p.x for p in flat], [p.y for p in flat]
            extent = max(max(xs) - min(xs), max(ys) - min(ys))
            if extent > 0.08 * min(region.width, region.height):
                return False

    if r3d.view_perspective == "CAMERA":
        r3d.view_perspective = "PERSP"
    aspect = max(region.width, region.height) / max(min(region.width, region.height), 1)
    distance = max(radius * 2.0 * space.lens / 36.0 * aspect, 0.01)
    _glide = _glide_view(area, r3d, center, distance)
    return True


def _glide_view(area: Any, r3d: Any, center: Any, distance: float) -> Iterator[None]:
    from_loc, from_dist = r3d.view_location.copy(), max(r3d.view_distance, 1e-4)
    for i in range(1, _GLIDE_STEPS + 1):
        t = i / _GLIDE_STEPS
        t = t * t * (3 - 2 * t)
        r3d.view_location = from_loc.lerp(center, t)
        r3d.view_distance = math.exp(math.log(from_dist) * (1 - t) + math.log(distance) * t)
        area.tag_redraw()
        yield


# ----------------------------------------------------------------------------
# Drawing
# ----------------------------------------------------------------------------

def _recent_events() -> list[tuple[float, str, bool]]:
    limit = time.monotonic() - _HUD_SECS
    return [e for e in _events if e[0] > limit]


def _rect(x: float, y: float, w: float, h: float, color: tuple[float, ...]) -> None:
    import gpu  # type: ignore
    from gpu_extras.batch import batch_for_shader  # type: ignore
    shader = gpu.shader.from_builtin("UNIFORM_COLOR")
    batch = batch_for_shader(shader, "TRIS", {"pos": [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]},
                             indices=[(0, 1, 2), (0, 2, 3)])
    gpu.state.blend_set("ALPHA")
    shader.bind()
    shader.uniform_float("color", color)
    batch.draw(shader)
    gpu.state.blend_set("NONE")


def _wrap(text: str, max_width: float) -> list[str]:
    import blf  # type: ignore
    lines: list[str] = []
    for paragraph in text.splitlines():
        current = ""
        for word in paragraph.split():
            trial = f"{current} {word}".strip()
            if current and blf.dimensions(0, trial)[0] > max_width:
                lines.append(current)
                current = word
            else:
                current = trial
        lines.append(current)
    return lines


def _is_main_area() -> bool:
    import bpy  # type: ignore
    found = main_view3d()
    return found is not None and found[1] == bpy.context.area


def _draw_pixels() -> None:
    if _suppressed or not _is_main_area():
        return
    import blf  # type: ignore
    import bpy  # type: ignore

    scale = bpy.context.preferences.system.ui_scale
    region = bpy.context.region
    line = 20 * scale
    toolbar = next((r.width for r in bpy.context.area.regions if r.type == "TOOLS"), 0)
    left = toolbar + 16 * scale

    events = _recent_events() if active() and _settings["hud"] else []
    if events:
        blf.size(0, 13 * scale)
        width = max(blf.dimensions(0, text)[0] for _, text, _ in events) + 40 * scale
        _rect(left, 16 * scale, width, line * len(events) + 12 * scale, (0.05, 0.05, 0.05, 0.72))
        for i, (_, text, ok) in enumerate(reversed(events)):
            y = 16 * scale + 11 * scale + i * line
            _rect(left + 10 * scale, y + 1 * scale, 7 * scale, 7 * scale,
                  (0.35, 0.8, 0.45, 1) if ok else (0.95, 0.35, 0.3, 1))
            blf.color(0, 1, 1, 1, 1.0 if i == 0 else 0.6)
            blf.position(0, left + 26 * scale, y, 0)
            blf.draw(0, text)

    hint = get_hint()
    if hint:
        pad = 16 * scale
        sidebar = next((r.width for r in bpy.context.area.regions if r.type == "UI"), 0)
        free = max(region.width - toolbar - sidebar, 200 * scale)
        max_width = min(free * 0.85 - 2 * pad, 640 * scale)
        blf.size(0, 16 * scale)
        body = _wrap(hint["text"], max_width)
        text_width = max([blf.dimensions(0, t)[0] for t in body + [hint.get("title") or ""]] + [1])
        rows = len(body) + (1 if hint.get("title") else 0)
        height = rows * 24 * scale + 2 * pad
        width = text_width + 2 * pad
        x = toolbar + (free - width) / 2
        top = region.height - 90 * scale
        _rect(x, top - height, width, height, (0.06, 0.07, 0.1, 0.92))
        _rect(x, top - height, 4 * scale, height, (0.95, 0.55, 0.15, 1))
        y = top - pad - 16 * scale
        if hint.get("title"):
            blf.color(0, 0.98, 0.7, 0.35, 1)
            blf.position(0, x + pad, y, 0)
            blf.draw(0, hint["title"])
            y -= 24 * scale
        blf.color(0, 1, 1, 1, 1)
        for text in body:
            blf.position(0, x + pad, y, 0)
            blf.draw(0, text)
            y -= 24 * scale


def _draw_outline() -> None:
    if _suppressed or not active() or time.monotonic() > _focus_until or not _focus_name:
        return
    import bpy  # type: ignore
    import gpu  # type: ignore
    from gpu_extras.batch import batch_for_shader  # type: ignore
    from mathutils import Vector  # type: ignore

    obj = bpy.data.objects.get(_focus_name)
    if obj is None:
        return
    corners = [obj.matrix_world @ Vector(c) for c in obj.bound_box]
    edges = [(0, 1), (1, 2), (2, 3), (3, 0), (4, 5), (5, 6), (6, 7), (7, 4), (0, 4), (1, 5), (2, 6), (3, 7)]
    shader = gpu.shader.from_builtin("UNIFORM_COLOR")
    batch = batch_for_shader(shader, "LINES", {"pos": corners}, indices=edges)
    shader.bind()
    shader.uniform_float("color", (0.98, 0.6, 0.2, 1))
    batch.draw(shader)
