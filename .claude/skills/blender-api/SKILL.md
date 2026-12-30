---
name: blender-api
description: Which part of Blender's Python API to use, and the traps that waste time. Use when writing or reviewing an addon handler.
---

# Blender Python API

## Which call

| Task | Use |
|---|---|
| New mesh, material, action | `bpy.data.<type>.new(name)`, then link it |
| Set a property | Assign it: `obj.location = ...` |
| Modifier, constraint, keyframe | `obj.modifiers.new(...)`, `obj.constraints.new(...)`, `obj.keyframe_insert(...)` |
| Change topology | `bmesh` |
| Switch mode, apply a transform, files, render, import, export | `bpy.ops` |

Prefer data over operators: operators depend on mode, selection and window.

## Traps

1. **`bpy.context` is mostly read-only.** Set the active object with `bpy.context.view_layer.objects.active = obj`.
2. **Names change.** A taken name becomes `Cube.001`. Read it back.
3. **Operators can do nothing and not raise.** They return `{'CANCELLED'}`. Check the return value.
4. **Edit Mode hides changes.** `obj.data` is stale while editing. Use `bmesh.from_edit_mesh`, or leave Edit Mode first.
5. **Indices do not survive edits.** After any topology change, find the elements again.
6. **`edit_bones` exist only in Edit Mode.** `data.bones` is the rest pose, `pose.bones` the current one.
7. **References die.** Undo, opening a file or removing data invalidates Python references. Copy the name before removing something.
8. **Matrices lag.** `matrix_world` updates after `view_layer.update()`.
9. **Final geometry is elsewhere.** Modifiers show up in `obj.evaluated_get(depsgraph)`, not in `obj.data`.
10. **Sockets can share a name.** Index or identifier is safer than the label on nodes with several modes.

## Between versions

- EEVEE is `BLENDER_EEVEE_NEXT` in 4.5 and `BLENDER_EEVEE` in 5.x.
- Actions have layers and slots. Go through the helpers in `handlers/animation.py` instead of `action.fcurves`.
- The compositor tree moved in 5.x. See `handlers/compositor.py`.
- Test on 4.5 and on the newest release. A name that exists in one may be gone in the other.

Reference: <https://docs.blender.org/api/current/>
