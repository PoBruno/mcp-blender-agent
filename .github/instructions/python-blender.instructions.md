---
applyTo: "BlenderAgent/**/*.py"
---

# Addon rules (Python)

Code here runs inside Blender's own Python, 3.11 or newer. Standard library and Blender modules only: users install a zip, nothing else.

## A handler

```python
from typing import Any

from ..helpers import InvalidInputError, composite_undo, get_object
from ..server import handler


@handler("POST", "/object/rename")
def object_rename(body: dict[str, Any]) -> dict[str, Any]:
    """Rename an object. Body: {objectName, newName}."""
    obj = get_object(body.get("objectName"))
    new_name = body.get("newName")
    if not new_name:
        raise InvalidInputError("newName is required")
    with composite_undo(f"object_rename:{obj.name}->{new_name}"):
        obj.name = str(new_name)
    return {
        "ok": True,
        "data": {"objectName": obj.name, "requestedName": new_name},
        "refs": {"objectName": obj.name},
    }
```

- New files are imported in `handlers/__init__.py`, or their routes do not exist.
- Import `bpy` inside the function.
- Read names back after setting them. Blender turns a taken name into `Cube.001`.
- Slow work needs its own limit: `@handler("POST", "/bake/run", timeout=900.0)`. The default is 30 s.

## Main thread

`bpy` is not thread-safe. The HTTP server runs on its own thread and puts each request in a queue; a `bpy.app.timers` callback runs it on Blender's main thread. Handler bodies are already there.

- Do not start threads that touch `bpy`.
- Do not call `time.sleep()` in a handler. It freezes Blender.
- When Blender must redraw or switch workspace first, make the handler a generator: `yield seconds` gives the main thread back, then it goes on. The final `return` is the response. Read `window` and `area` again after each `yield`, because a workspace switch frees them.

## Choosing the API

- `bpy.data` to read and change data.
- `bpy.ops` for mode switches, files, render and what has no data API. It depends on context and may return `{'CANCELLED'}`: check it.
- `bmesh` for topology.
- Operators that need a 3D View go inside `with_3dview_context()`. Headless Blender has none.

## Mode, selection and undo

- `with with_mode(obj, "EDIT"):` enters the mode and restores mode and active object.
- `with composite_undo("message"):` pushes one undo step at the end. Use it once per handler. It does not roll back: check input before changing anything, and clean up if a later step can fail.

## Errors

Raise a class from `helpers.py`. Each one carries an `error_code`; the server turns it into `{ ok: false, errorCode, message }`. The message should say what to do about it. A new code also goes in [mcp-tools.instructions.md](mcp-tools.instructions.md).

## Do not

- Touch `bpy.data` in `register()`. Blender restricts it there and the addon fails to enable.
- Use `print()`. Use `logging.getLogger("BlenderAgent")`.
- Use `eval` or `exec`. `exec_python` is the only exception, and it is off by default.
- Loosen the checks in `server.py`. They keep web pages out of the user's Blender.
