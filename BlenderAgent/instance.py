"""Identity of this Blender process: port, registry file, heartbeat, window.

Each running addon writes `~/.blender-agent/instances/<pid>.json` so the MCP
server can discover every open Blender, not only whichever owns port 9877.

Everything the HTTP thread reads lives in `_state`, a plain dict refreshed by
the main-thread drain. That is what lets `GET /server/ping` answer while the
main thread is busy rendering.
"""

from __future__ import annotations

import atexit
import json
import logging
import os
import secrets
import sys
import threading
import time
from pathlib import Path
from typing import Any, Optional

logger = logging.getLogger("BlenderAgent.instance")

_REFRESH_SECS = 0.5
_HANG_SECS = 5.0

_lock = threading.Lock()
_state: dict[str, Any] = {}
_busy: Optional[tuple[str, float]] = None
_last_tick = 0.0
_last_refresh = 0.0
_touched = False
_registry_file: Optional[Path] = None
_token = ""


def home_dir() -> Path:
    override = os.environ.get("BLENDER_AGENT_HOME")
    return Path(override) if override else Path.home() / ".blender-agent"


def read_config() -> dict[str, Any]:
    try:
        data = json.loads((home_dir() / "config.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def write_config(patch: dict[str, Any]) -> None:
    path = home_dir() / "config.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    merged = {**read_config(), **patch}
    tmp = path.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(json.dumps(merged, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def token() -> str:
    return _token


def _write_private(path: Path, text: str) -> None:
    """The file carries the token, so only this user may read it (0600)."""
    path.unlink(missing_ok=True)
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        f.write(text)


def announce(port: int, addon_version: str, protocol: int) -> None:
    """Publish this instance. Main thread only."""
    global _registry_file, _last_tick, _token
    import bpy  # type: ignore

    _token = os.environ.get("BLENDER_AGENT_TOKEN") or secrets.token_hex(32)
    _last_tick = time.monotonic()
    with _lock:
        _state.clear()
        _state.update({
            "mode": "blender-agent",
            "pid": os.getpid(),
            "port": port,
            "background": bool(bpy.app.background),
            "version": bpy.app.version_string,
            "addonVersion": addon_version,
            "protocolVersion": protocol,
            "file": None,
            "unsaved": False,
            "launchId": os.environ.get("BLENDER_AGENT_LAUNCH_ID"),
            "startedAt": time.time(),
        })
    _refresh()
    try:
        folder = home_dir() / "instances"
        folder.mkdir(parents=True, exist_ok=True, mode=0o700)
        path = folder / f"{os.getpid()}.json"
        _write_private(path, json.dumps({**_state, "token": _token}))
        _registry_file = path
        atexit.register(withdraw)
    except OSError:
        logger.exception("could not write the instance registry file")

    for handlers in (bpy.app.handlers.save_post, bpy.app.handlers.load_post):
        if _on_file_synced not in handlers:
            handlers.append(_on_file_synced)


def withdraw() -> None:
    global _registry_file
    if _registry_file is not None:
        try:
            _registry_file.unlink(missing_ok=True)
        except OSError:
            pass
        _registry_file = None
    try:
        import bpy  # type: ignore
        for handlers in (bpy.app.handlers.save_post, bpy.app.handlers.load_post):
            if _on_file_synced in handlers:
                handlers.remove(_on_file_synced)
    except Exception:  # noqa: BLE001  (interpreter may already be tearing down)
        pass


def _on_file_synced(*_args: Any) -> None:
    global _touched
    _touched = False


try:
    from bpy.app.handlers import persistent as _persistent  # type: ignore
    _on_file_synced = _persistent(_on_file_synced)
except ImportError:
    pass


def mark_touched() -> None:
    """Record an agent edit. `bpy.data.is_dirty` misses edits without undo push."""
    global _touched
    _touched = True


def has_unsaved_changes() -> bool:
    import bpy  # type: ignore
    return bool(bpy.data.is_dirty or _touched)


def set_busy(path: Optional[str]) -> None:
    global _busy
    _busy = (path, time.monotonic()) if path else None


def _refresh() -> None:
    global _last_refresh
    import bpy  # type: ignore
    _last_refresh = time.monotonic()
    if not hasattr(bpy.data, "filepath"):
        return  # Blender hides bpy.data while an addon registers; the next tick fills it in
    fresh = {"file": bpy.data.filepath or None, "unsaved": has_unsaved_changes()}
    with _lock:
        _state.update(fresh)


def tick() -> None:
    global _last_tick
    _last_tick = time.monotonic()
    if _last_tick - _last_refresh > _REFRESH_SECS:
        _refresh()


def snapshot() -> dict[str, Any]:
    """Thread-safe view for `/server/ping`. Never touches bpy."""
    now = time.monotonic()
    busy = _busy
    with _lock:
        out = dict(_state)
    idle = now - _last_tick
    out["lastTickSecs"] = round(idle, 2)
    out["busyWith"] = busy[0] if busy else None
    out["busySecs"] = round(now - busy[1], 2) if busy else 0
    out["responsive"] = idle < _HANG_SECS
    return out


# ----------------------------------------------------------------------------
# OS window (Windows only — bpy exposes no focus/maximize API)
# ----------------------------------------------------------------------------

def _main_hwnd() -> Optional[int]:
    if sys.platform != "win32":
        return None
    import ctypes
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32")
    proc_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    user32.EnumWindows.argtypes = [proc_type, wintypes.LPARAM]
    user32.GetWindowRect.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.RECT)]
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user32.IsWindowVisible.argtypes = [wintypes.HWND]
    user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    found: list[tuple[int, int]] = []

    def visit(hwnd: int, _lparam: int) -> bool:
        pid = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value == os.getpid() and user32.IsWindowVisible(hwnd):
            name = ctypes.create_unicode_buffer(64)
            user32.GetClassNameW(hwnd, name, 64)
            if name.value == "GHOST_WindowClass":
                rect = wintypes.RECT()
                user32.GetWindowRect(hwnd, ctypes.byref(rect))
                found.append(((rect.right - rect.left) * (rect.bottom - rect.top), hwnd))
        return True

    user32.EnumWindows(proc_type(visit), 0)
    return max(found)[1] if found else None


def is_window_maximized() -> Optional[bool]:
    hwnd = _main_hwnd()
    if hwnd is None:
        return None
    import ctypes
    from ctypes import wintypes
    user32 = ctypes.WinDLL("user32")
    user32.IsZoomed.argtypes = [wintypes.HWND]
    return bool(user32.IsZoomed(hwnd))


def show_window(*, maximize: bool) -> Optional[bool]:
    """Raise the Blender window. None = unsupported OS, False = the OS refused focus."""
    hwnd = _main_hwnd()
    if hwnd is None:
        return None
    import ctypes
    from ctypes import wintypes
    user32 = ctypes.WinDLL("user32")
    for fn in (user32.IsIconic, user32.SetForegroundWindow):
        fn.argtypes = [wintypes.HWND]
    user32.ShowWindow.argtypes = [wintypes.HWND, ctypes.c_int]
    user32.GetForegroundWindow.restype = wintypes.HWND
    sw_maximize, sw_restore = 3, 9
    if maximize:
        user32.ShowWindow(hwnd, sw_maximize)
    elif user32.IsIconic(hwnd):
        user32.ShowWindow(hwnd, sw_restore)
    user32.SetForegroundWindow(hwnd)
    return user32.GetForegroundWindow() == hwnd
