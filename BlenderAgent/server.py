"""HTTP server for BlenderAgent.

The HTTP server runs on a background thread (`ThreadingHTTPServer`). All
request handlers enqueue their work onto `_job_queue` and block on a
`threading.Event` until `_drain` runs them on the main thread. The drain is
registered via `bpy.app.timers.register(_drain, persistent=True)`.

`bpy` is NOT thread-safe — never call `bpy.*` from the HTTP thread directly.
"""

from __future__ import annotations

import hmac
import inspect
import json
import logging
import os
import queue
import socket
import socketserver
import sys
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Callable, Iterator, Optional

from . import instance, live

logger = logging.getLogger("BlenderAgent.server")

# ----------------------------------------------------------------------------
# Module-level state
# ----------------------------------------------------------------------------

_DEFAULT_PORT = 9877
_PORT_SCAN = 20
_DRAIN_INTERVAL_SECS = 0.016  # ~60 Hz

# Bump when the HTTP contract with the MCP server changes incompatibly.
# Keep in step with PROTOCOL_VERSION in Tools/src/instances.ts.
PROTOCOL_VERSION = 1
_MAX_BODY_BYTES = 32 * 1024 * 1024
_LOCAL_HOSTS = {"127.0.0.1", "localhost"}

_job_queue: queue.Queue[tuple[Callable[[], Any], threading.Event, list[Any]]] = queue.Queue()
_server: Optional[ThreadingHTTPServer] = None
_server_thread: Optional[threading.Thread] = None
_shutdown_event = threading.Event()
_drain_registered = False

# Default main-thread timeout for a handler. Light ops finish in well under a
# second; heavy ones (render, bake, remesh) declare their own via the decorator
# so a slow-but-legitimate render does not get killed mid-flight and wedge the
# main thread for every request that follows it.
_DEFAULT_HANDLER_TIMEOUT = 30.0


# ----------------------------------------------------------------------------
# Handler registry
# ----------------------------------------------------------------------------

# Map of (method, path) → callable(body_dict) → response_dict
_handlers: dict[tuple[str, str], Callable[[dict[str, Any]], dict[str, Any]]] = {}
# Map of (method, path) → main-thread timeout in seconds.
_handler_timeouts: dict[tuple[str, str], float] = {}


def handler(method: str, path: str, *, timeout: float = _DEFAULT_HANDLER_TIMEOUT) -> Callable[
    [Callable[[dict[str, Any]], dict[str, Any]]],
    Callable[[dict[str, Any]], dict[str, Any]],
]:
    """Decorator: register an HTTP handler.

    The decorated function takes the parsed JSON body (or empty dict for GET)
    and returns the response dict. It is called on the **main thread** via the
    timer drain, so it may freely call `bpy.*`.

    `timeout` is the main-thread budget in seconds. Heavy operations (renders,
    bakes, remeshes) MUST raise it above the 30s default — otherwise the job is
    declared timed-out while it is still running synchronously on the main
    thread, blocking the drain for every subsequent request (cascading freeze).

    Exceptions are caught at the boundary and converted to
    `{"ok": False, "errorCode": "...", "message": "..."}`.
    """
    def decorator(fn: Callable[[dict[str, Any]], dict[str, Any]]) -> Callable[[dict[str, Any]], dict[str, Any]]:
        key = (method.upper(), path)
        if key in _handlers:
            raise RuntimeError(f"Duplicate handler registration for {method} {path}")
        _handlers[key] = fn
        _handler_timeouts[key] = timeout
        return fn
    return decorator


_READ_ONLY_PREFIXES = ("/server/", "/ui/", "/vision/")
_READ_ONLY_VERBS = ("list", "get", "inspect", "validate")

# Held for the whole life of a request so a staged handler (one that yields
# between main-thread steps) is never interleaved with another request.
_exclusive = threading.Lock()


def _is_edit(method: str, path: str) -> bool:
    if method == "GET" or path == "/batch" or path.startswith(_READ_ONLY_PREFIXES):
        return False
    return not path.rsplit("/", 1)[-1].startswith(_READ_ONLY_VERBS)


def _call_handler(method: str, path: str, body: dict[str, Any]) -> Any:
    """Run one handler on the main thread and record the edit for live mode."""
    capturing = path.startswith("/vision/")
    if capturing:
        live.suppress(True)
    try:
        result = _handlers[(method, path)](body)
    finally:
        if capturing:
            live.suppress(False)
    if inspect.isgenerator(result):
        return result
    if not isinstance(result, dict):
        result = {"ok": True, "data": result}
    result.setdefault("ok", True)
    if _is_edit(method, path):
        instance.mark_touched()
        try:
            live.after_edit(path, body, result)
        except Exception:  # noqa: BLE001  (visual feedback must not fail the edit)
            logger.exception("live feedback failed for %s", path)
    return result


def _run_request(method: str, path: str, body: dict[str, Any]) -> dict[str, Any]:
    """HTTP-thread side. A handler that returns a generator is staged: every
    `yield seconds` hands the main thread back to Blender so the UI can update.
    """
    timeout = _handler_timeouts.get((method, path), _DEFAULT_HANDLER_TIMEOUT)
    if not _exclusive.acquire(timeout=timeout):
        raise TimeoutError(f"Blender is still busy with another request after {timeout}s")
    try:
        result = _run_on_main_thread(lambda: _call_handler(method, path, body), timeout, path)
        if not inspect.isgenerator(result):
            return result
        steps = result

        def advance() -> tuple[bool, Any]:
            try:
                return False, next(steps)
            except StopIteration as stop:
                return True, stop.value

        while True:
            done, value = _run_on_main_thread(advance, timeout, path)
            if done:
                return value
            time.sleep(float(value or 0))
    finally:
        _exclusive.release()


# ----------------------------------------------------------------------------
# Main-thread marshalling
# ----------------------------------------------------------------------------

def _run_on_main_thread(fn: Callable[[], Any], timeout: float = 30.0, label: str = "job") -> Any:
    """Enqueue `fn` for the next timer drain. Block until it completes.

    Returns the function's return value, or re-raises its exception.
    """
    done = threading.Event()
    result: list[Any] = [None, None]  # [value, exception]

    def wrapped() -> None:
        instance.set_busy(label)
        try:
            result[0] = fn()
        except BaseException as exc:  # noqa: BLE001  (re-raised on calling thread)
            result[1] = exc
        finally:
            instance.set_busy(None)
            done.set()

    _job_queue.put((wrapped, done, result))

    if not done.wait(timeout=timeout):
        raise TimeoutError(f"main-thread job exceeded {timeout}s")

    if result[1] is not None:
        raise result[1]  # type: ignore[misc]
    return result[0]


def _drain() -> Optional[float]:
    """Timer callback — runs queued jobs on the main thread.

    Returns the next poll interval (seconds). Returning None deregisters.
    """
    instance.tick()
    live.tick()
    # In live mode one job per tick, so Blender redraws between edits.
    deadline_jobs = 1 if live.active() else 16
    processed = 0
    while processed < deadline_jobs:
        try:
            fn, _done, _result = _job_queue.get_nowait()
        except queue.Empty:
            break
        try:
            fn()
        except BaseException:  # noqa: BLE001  (caught inside wrapped)
            logger.exception("drain: wrapped fn raised unexpectedly")
        processed += 1

    if _shutdown_event.is_set():
        return None  # deregister
    return _DRAIN_INTERVAL_SECS


def drain_once() -> None:
    """Manual drain for headless `serve_blocking` mode."""
    _drain()


def shutdown_requested() -> bool:
    return _shutdown_event.is_set()


# ----------------------------------------------------------------------------
# HTTP request handler
# ----------------------------------------------------------------------------

class _RequestHandler(BaseHTTPRequestHandler):
    server_version = "BlenderAgent"
    timeout = 60  # seconds a client may stall while sending

    def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A003
        # Suppress default stderr access log — use our logger instead.
        logger.debug("HTTP %s - %s", self.address_string(), fmt % args)

    def _send_json(self, status: int, body: dict[str, Any]) -> None:
        payload = json.dumps(body).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("X-Blender-Pid", str(os.getpid()))
        self.send_header("X-Blender-Protocol", str(PROTOCOL_VERSION))
        self.end_headers()
        self.wfile.write(payload)

    def _reject(self, status: int, code: str, message: str) -> None:
        # Take what was already sent, or Windows resets the connection before
        # the client reads the reason.
        try:
            pending = min(max(int(self.headers.get("Content-Length") or 0), 0), 1024 * 1024)
            self.connection.settimeout(1)
            self.rfile.read(pending)
        except (OSError, ValueError):
            pass
        self.close_connection = True
        self._send_json(status, {"ok": False, "errorCode": code, "message": message})

    def _is_trusted(self, method: str) -> bool:
        """Any web page can reach localhost, so a request must prove it comes
        from the MCP server. `Host` stops DNS rebinding, `Origin` and the JSON
        type stop cross-site posts, the token stops everything else.
        """
        host = (self.headers.get("Host") or "").rsplit(":", 1)[0].lower()
        if host not in _LOCAL_HOSTS:
            self._reject(403, "UNAUTHORIZED", "this server only answers to localhost")
            return False
        if self.headers.get("Origin") is not None:
            self._reject(403, "UNAUTHORIZED", "requests from web pages are refused")
            return False
        sent = (self.headers.get("X-Blender-Agent-Token") or "").encode("utf-8", "replace")
        expected = instance.token().encode("utf-8")
        if not expected or not hmac.compare_digest(sent, expected):
            self._reject(401, "UNAUTHORIZED", "missing or wrong X-Blender-Agent-Token")
            return False
        if method == "POST" and self.headers.get_content_type() != "application/json":
            self._reject(415, "UNAUTHORIZED", "send application/json")
            return False
        return True

    def _dispatch(self, method: str) -> None:
        if not self._is_trusted(method):
            return
        if (method, self.path) == ("GET", "/server/ping"):
            # Answered without the main thread, so a busy Blender is not mistaken for a dead one.
            self._send_json(200, {"ok": True, "data": instance.snapshot()})
            return
        if (method, self.path) not in _handlers:
            self._send_json(404, {
                "ok": False,
                "errorCode": "HANDLER_NOT_FOUND",
                "message": f"No handler for {method} {self.path}",
            })
            return

        try:
            length = int(self.headers.get("Content-Length", "0") or "0")
            if length > _MAX_BODY_BYTES:
                self._reject(413, "INVALID_INPUT", f"body is over {_MAX_BODY_BYTES} bytes")
                return
            raw = self.rfile.read(length) if length > 0 else b""
            body: dict[str, Any] = json.loads(raw) if raw else {}
            if not isinstance(body, dict):
                raise ValueError("body must be a JSON object")
        except ValueError as exc:
            self._send_json(400, {
                "ok": False,
                "errorCode": "INVALID_JSON",
                "message": str(exc),
            })
            return

        try:
            result = _run_request(method, self.path, body)
        except TimeoutError as exc:
            self._send_json(504, {
                "ok": False,
                "errorCode": "BLENDER_TIMEOUT",
                "message": str(exc),
            })
            return
        except BaseException as exc:  # noqa: BLE001
            tb = traceback.format_exc()
            logger.error("handler %s %s raised: %s\n%s", method, self.path, exc, tb)
            error_code = getattr(exc, "error_code", "INTERNAL_ERROR")
            self._send_json(500, {
                "ok": False,
                "errorCode": error_code,
                "message": str(exc),
            })
            return

        self._send_json(200, result)

    def do_GET(self) -> None:  # noqa: N802
        self._dispatch("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._dispatch("POST")


# ----------------------------------------------------------------------------
# Lifecycle
# ----------------------------------------------------------------------------

def _get_port() -> int:
    raw = os.environ.get("BLENDER_AGENT_PORT") or os.environ.get("BLENDER_PORT")
    if not raw:
        return _DEFAULT_PORT
    try:
        return int(raw)
    except ValueError:
        logger.warning("invalid BLENDER_AGENT_PORT %r — falling back to %d", raw, _DEFAULT_PORT)
        return _DEFAULT_PORT


class _ExclusiveServer(ThreadingHTTPServer):
    """On Windows SO_REUSEADDR lets two processes listen on one port and the OS
    picks who answers. Claim the port exclusively so a second Blender moves on.
    """

    daemon_threads = True
    allow_reuse_address = sys.platform != "win32"

    def server_bind(self) -> None:
        if sys.platform == "win32":
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        # HTTPServer.server_bind also looks up this machine's name in DNS, which
        # can freeze Blender for half a minute on macOS. Nothing uses the name.
        socketserver.TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:2]


def _bind_free_port(first: int) -> _ExclusiveServer:
    for port in range(first, first + _PORT_SCAN):
        try:
            return _ExclusiveServer(("127.0.0.1", port), _RequestHandler)
        except OSError:
            logger.info("port %d is taken, trying the next one", port)
    raise RuntimeError(f"no free port between {first} and {first + _PORT_SCAN - 1}")


def _addon_version() -> str:
    # Blender strips bl_info from extensions, so the manifest is the one source
    # that exists however the addon was installed.
    import tomllib
    from pathlib import Path
    manifest = Path(__file__).with_name("blender_manifest.toml")
    return tomllib.loads(manifest.read_text(encoding="utf-8"))["version"]


def _register_drain() -> None:
    """Register the main-thread drain via bpy.app.timers.

    Skipped if `bpy` cannot be imported (e.g. unit tests that import server.py
    without Blender). In that case the caller is responsible for invoking
    `drain_once()` manually.
    """
    global _drain_registered
    if _drain_registered:
        return
    try:
        import bpy  # type: ignore
    except ImportError:
        logger.warning("bpy not available — drain must be pumped manually via drain_once()")
        return

    if not bpy.app.timers.is_registered(_drain):
        bpy.app.timers.register(_drain, first_interval=_DRAIN_INTERVAL_SECS, persistent=True)
    _drain_registered = True


def _unregister_drain() -> None:
    global _drain_registered
    try:
        import bpy  # type: ignore
    except ImportError:
        _drain_registered = False
        return
    if bpy.app.timers.is_registered(_drain):
        bpy.app.timers.unregister(_drain)
    _drain_registered = False


def _import_handlers() -> None:
    """Import all handler modules so their `@handler` decorators fire."""
    from . import handlers  # noqa: F401  (side-effect: registers handlers)


def start() -> None:
    global _server, _server_thread
    if _server is not None:
        logger.info("server already running")
        return

    _import_handlers()

    _shutdown_event.clear()
    _server = _bind_free_port(_get_port())
    port = _server.server_address[1]
    live.start()
    instance.announce(port, _addon_version(), PROTOCOL_VERSION)
    _server_thread = threading.Thread(
        target=_server.serve_forever,
        name="BlenderAgent-HTTP",
        daemon=True,
    )
    _server_thread.start()
    _register_drain()
    logger.info("BlenderAgent listening on 127.0.0.1:%d", port)


def stop() -> None:
    global _server, _server_thread
    _shutdown_event.set()
    if _server is not None:
        try:
            _server.shutdown()
            _server.server_close()
        except Exception:  # noqa: BLE001
            logger.exception("error during server.shutdown")
        _server = None
    _server_thread = None
    instance.withdraw()
    live.stop()
    _unregister_drain()
    logger.info("BlenderAgent stopped")


# ----------------------------------------------------------------------------
# Built-in handlers (server lifecycle)
# ----------------------------------------------------------------------------

@handler("GET", "/server/status")
def _server_status(_body: dict[str, Any]) -> dict[str, Any]:
    import bpy  # type: ignore

    from .handlers.exec_python import _exec_allowed
    return {
        "ok": True,
        "data": {
            "version": bpy.app.version_string,
            "versionTuple": list(bpy.app.version),
            "scene": bpy.context.scene.name if bpy.context.scene else None,
            "mode": "blender-agent",
            "addonVersion": _addon_version(),
            "protocolVersion": PROTOCOL_VERSION,
            "execPythonAllowed": _exec_allowed(),
            "instance": instance.snapshot(),
            "live": live.settings(),
        },
        "refs": {
            "sceneName": bpy.context.scene.name if bpy.context.scene else "",
        },
    }


@handler("POST", "/server/shutdown")
def _server_shutdown(_body: dict[str, Any]) -> dict[str, Any]:
    _shutdown_event.set()
    return {"ok": True, "data": {"shuttingDown": True}}


@handler("POST", "/server/addon_restart")
def _server_addon_restart(body: dict[str, Any]) -> dict[str, Any]:
    """Disable + re-enable the BlenderAgent addon in the running Blender.

    Scheduled via `bpy.app.timers.register` with a small delay so the HTTP
    response is sent BEFORE the server gets torn down. The re-enable then
    spins a fresh server on the same port. Use this to fully re-register
    bl_info-level state (handler classes, operators, properties) — heavier
    than `/server/reload` which only re-imports handler submodules.

    Body: { delay?: float (default 0.5) }
    Returns: { restarting, addonModule, delay }
    """
    import bpy  # type: ignore

    delay = float(body.get("delay", 0.5))
    if delay < 0.1:
        delay = 0.1
    module_name = __package__ or "BlenderAgent"

    def _do_restart() -> None:
        try:
            bpy.ops.preferences.addon_disable(module=module_name)
        except Exception:  # noqa: BLE001
            logger.exception("addon_disable failed")
        try:
            bpy.ops.preferences.addon_enable(module=module_name)
        except Exception:  # noqa: BLE001
            logger.exception("addon_enable failed")
        return None  # do not repeat

    bpy.app.timers.register(_do_restart, first_interval=delay)

    return {
        "ok": True,
        "data": {
            "restarting": True,
            "addonModule": module_name,
            "delay": delay,
        },
    }


@handler("POST", "/server/blender_quit")
def _server_blender_quit(body: dict[str, Any]) -> dict[str, Any]:
    """Quit the host Blender process from inside the addon.

    Refuses while there is unsaved work unless told what to do with it. Saving
    happens before the quit is scheduled, so a failed save keeps Blender open.

    Body: { save?: bool, saveAs?: str, discardUnsaved?: bool, delay?: float (default 0.5) }
    Returns: { quitting, delay, savedTo }
    """
    import bpy  # type: ignore

    save_as = body.get("saveAs")
    saved_to: Optional[str] = None
    if save_as or body.get("save"):
        target = str(save_as) if save_as else bpy.data.filepath
        if not target:
            return {"ok": False, "errorCode": "INVALID_INPUT",
                    "message": "this scene was never saved to disk; pass saveAs with a .blend path"}
        try:
            bpy.ops.wm.save_as_mainfile(filepath=target)
        except RuntimeError as exc:
            return {"ok": False, "errorCode": "OPERATOR_FAILED",
                    "message": f"could not save to {target}, Blender was left open: {exc}"}
        saved_to = target
    elif instance.has_unsaved_changes() and not body.get("discardUnsaved"):
        return {"ok": False, "errorCode": "UNSAVED_CHANGES",
                "message": "Blender has unsaved changes. Ask the user, then pass save, saveAs or discardUnsaved.",
                "data": {"file": bpy.data.filepath or None}}

    delay = max(float(body.get("delay", 0.5)), 0.1)

    def _do_quit() -> None:
        bpy.ops.wm.quit_blender()

    if bpy.app.background:
        _shutdown_event.set()
    else:
        bpy.app.timers.register(_do_quit, first_interval=delay)
    return {"ok": True, "data": {"quitting": True, "delay": delay, "savedTo": saved_to}}


@handler("POST", "/server/window")
def _server_window(body: dict[str, Any]) -> dict[str, Any]:
    """Bring the Blender window to the front. Body: { maximize?: bool }."""
    focused = instance.show_window(maximize=bool(body.get("maximize")))
    out: dict[str, Any] = {"ok": True, "data": {"focused": bool(focused),
                                                "maximized": instance.is_window_maximized()}}
    if focused is None:
        out["warnings"] = ["window control is only available on Windows with a visible Blender"]
    elif not focused:
        out["warnings"] = ["the OS refused to move focus; click Blender in the taskbar"]
    return out


@handler("POST", "/batch", timeout=900.0)
def _batch(body: dict[str, Any]) -> Iterator[float]:
    """Run many tool calls in one request.

    Never interleaved with other requests. In live mode it pauses after each
    edit so the user sees the build grow; otherwise it runs in one main-thread
    job. Each op = {path, method?='POST', body?={}}.

    Body: { ops: [ {path, method?, body?}, ... ], stopOnError?: bool=true }
    Returns { ok, data: { results: [{index, path, ok, ...}], count, failedAt? } }.
    """
    ops = body.get("ops")
    if not isinstance(ops, list) or not ops:
        return {"ok": False, "errorCode": "INVALID_INPUT", "message": "ops must be a non-empty list"}
    stop_on_error = bool(body.get("stopOnError", True))

    results: list[dict[str, Any]] = []
    ok_all = True
    failed_at: Optional[int] = None
    for i, op in enumerate(ops):
        if not isinstance(op, dict) or not op.get("path"):
            res = {"ok": False, "errorCode": "INVALID_INPUT", "message": "each op needs a 'path'"}
        else:
            method = str(op.get("method", "POST")).upper()
            path = op["path"]
            op_body = op.get("body") or {}
            if (method, path) not in _handlers:
                res = {"ok": False, "errorCode": "HANDLER_NOT_FOUND",
                       "message": f"no handler for {method} {path}"}
            else:
                try:
                    res = _call_handler(method, path, op_body)
                    if inspect.isgenerator(res):
                        res = yield from res
                except BaseException as exc:  # noqa: BLE001
                    res = {"ok": False,
                           "errorCode": getattr(exc, "error_code", "INTERNAL_ERROR"),
                           "message": str(exc)}
        results.append({"index": i, "path": op.get("path") if isinstance(op, dict) else None, **res})
        if not res.get("ok", True):
            ok_all = False
            failed_at = i
            if stop_on_error:
                break
        if live.active() and _is_edit("POST", str(op.get("path") if isinstance(op, dict) else "")):
            yield live.batch_delay(len(ops))

    data: dict[str, Any] = {"results": results, "count": len(results)}
    if failed_at is not None:
        data["failedAt"] = failed_at
    return {"ok": ok_all, "data": data}


@handler("GET", "/server/handlers")
def _server_handlers(_body: dict[str, Any]) -> dict[str, Any]:
    return {
        "ok": True,
        "data": {
            "handlers": sorted(f"{m} {p}" for (m, p) in _handlers.keys()),
            "count": len(_handlers),
        },
    }


@handler("POST", "/server/reload")
def _server_reload(_body: dict[str, Any]) -> dict[str, Any]:
    """Re-import every BlenderAgent.handlers.* submodule and re-register handlers.

    Lets dev iterate on handler code without restarting Blender: edit a Python
    file in BlenderAgent/handlers/, sync it into the installed addon folder,
    then POST here. The next handler call sees the new code.

    Safe because we only reload modules whose name starts with
    'BlenderAgent.handlers.'. The registry is cleared and rebuilt; built-in
    /server/* handlers are re-added via the import of this very module.
    """
    import importlib
    import sys as _sys

    # Snapshot built-in /server/* handlers so we don't lose them when wiping.
    builtin = {k: v for k, v in _handlers.items() if k[1].startswith("/server/")}

    # Wipe so duplicate registration doesn't trip
    _handlers.clear()
    _handlers.update(builtin)

    reloaded: list[str] = []
    errors: list[dict[str, str]] = []

    # Reload the handlers package itself so __init__'s re-exports refresh
    pkg_name = f"{__package__}.handlers"
    target_names = [n for n in list(_sys.modules.keys())
                    if n == pkg_name or n.startswith(pkg_name + ".")]
    # Also reload the library subpackages so parametric builders pick up edits.
    lib_pkg = f"{__package__}.library"
    target_names.extend(n for n in list(_sys.modules.keys())
                        if n == lib_pkg or n.startswith(lib_pkg + "."))
    # Deterministic order: package first, then submodules alphabetically
    target_names.sort(key=lambda n: (0 if n == pkg_name else 1, n))

    for name in target_names:
        mod = _sys.modules.get(name)
        if mod is None:
            continue
        try:
            importlib.reload(mod)
            reloaded.append(name)
        except Exception as exc:  # noqa: BLE001
            errors.append({"module": name, "error": f"{type(exc).__name__}: {exc}"})

    return {
        "ok": len(errors) == 0,
        "data": {
            "reloadedCount": len(reloaded),
            "reloaded": reloaded,
            "handlerCount": len(_handlers),
            "errorCount": len(errors),
            "errors": errors,
        },
    }
