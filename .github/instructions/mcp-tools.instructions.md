---
applyTo: "Tools/src/tools/**/*.ts"
---

# MCP tool contract

What an agent sees when it uses our tools. Applies to every file in `Tools/src/tools/`.

## Required output shape

```ts
export type ToolResult<T = unknown> = {
  ok: boolean;
  data?: T;
  refs?: Record<string, string | string[]>;
  nextSteps?: string[];
  warnings?: string[];
  errorCode?: string;
  message?: string;
};
```

| Field | Meaning |
|---|---|
| `ok` | `true` if operation succeeded. `false` → caller must inspect `errorCode`. |
| `data` | Tool-specific result payload. Type-parameterized. |
| `refs` | Map of named IDs the agent passes to subsequent tools. Single id (`<entity>Name` for Blender's name-keyed model: `objectName`, `materialName`, `actionName`, `boneName`) or an id list for enumerations (`objectNames`, `materialNames`). |
| `nextSteps` | Free-form hints. Never imperative — phrased as "you can call X next" or "consider Y if Z". |
| `warnings` | Non-fatal issues. Operation succeeded but something deserves attention. |
| `errorCode` | Stable code from the registry. Always set when `ok=false`. Never invent codes without adding to registry. |
| `message` | What went wrong, in words, when `ok=false`. |

## Error code registry

| Code | When |
|---|---|
| `BLENDER_UNREACHABLE` | Nothing answers on the port. Open one with `blender_launch`. |
| `BLENDER_NOT_FOUND` | No Blender executable found. Set `blenderBin` or `BLENDER_BIN`. |
| `BLENDER_LAUNCH_FAILED` | The Blender process exited before its addon came online. |
| `BLENDER_TIMEOUT` | No answer in time. Blender may still be working. |
| `BLENDER_VERSION_UNSUPPORTED` | Blender is older than 4.5 LTS. |
| `UNAUTHORIZED` | The addon refused the request: missing or wrong token, foreign `Host`, any `Origin`, or a body that is not JSON. |
| `ADDON_OUTDATED` | The addon speaks an older protocol than the MCP server. Reinstall the addon. |
| `SERVER_OUTDATED` | The addon is newer than the MCP server. Update the package. |
| `HANDLER_NOT_FOUND` | The addon has no such route. |
| `INVALID_JSON` | The request body is not a JSON object. |
| `INVALID_RESPONSE` | What answered on the port did not send JSON. |
| `UNSAVED_CHANGES` | Closing Blender would lose work. Ask the user, then retry with `save`, `saveAs` or `discardUnsaved`. |
| `OBJECT_NOT_FOUND` | Named object missing. |
| `COLLECTION_NOT_FOUND` | Named collection missing. |
| `SCENE_NOT_FOUND` | Named scene missing. |
| `MATERIAL_NOT_FOUND` | Named material missing. |
| `IMAGE_NOT_FOUND` | Named image missing. |
| `ACTION_NOT_FOUND` | Named action missing. |
| `ARMATURE_NOT_FOUND` | Named armature missing. |
| `BONE_NOT_FOUND` | Named bone missing on the armature. |
| `NODE_NOT_FOUND` | Named shader, geometry or compositor node missing in the tree. |
| `MODIFIER_NOT_FOUND` | Named modifier missing on the object. |
| `SHAPE_KEY_NOT_FOUND` | Named shape key missing on the mesh. |
| `VERTEX_GROUP_NOT_FOUND` | Named vertex group missing on the object. |
| `INVALID_INPUT` | A value is wrong or two values conflict. |
| `NAME_COLLISION` | The name is already taken. |
| `NO_VIEWPORT` | Needs a 3D View, and headless Blender has none. |
| `NO_UV_LAYER` | The mesh has no UV layer. |
| `CONTEXT_OVERRIDE_FAILED` | Blender refused the context the operator needs. |
| `OPERATOR_FAILED` | The Blender operator raised or was cancelled. |
| `EXPORT_FAILED` | The export operator raised or was cancelled. |
| `IMPORT_FAILED` | The import operator raised or was cancelled. |
| `EXEC_PYTHON_DISABLED` | `exec_python` is off. It needs `BLENDER_AGENT_ALLOW_EXEC_PYTHON=1` before Blender starts. |
| `EXEC_FAILED` | The Python passed to `exec_python` raised. |
| `BACKEND_NOT_CONFIGURED` | No image-to-3D provider is set. |
| `BACKEND_NOT_IMPLEMENTED` | The chosen image-to-3D provider is not supported. |
| `INTERNAL_ERROR` | Unexpected exception. A bug: report it. |

Input that fails the Zod schema never reaches a handler: the MCP SDK answers with its own error.

`npm run digest:check` fails when the code and this table disagree.

## Input validation with Zod

```ts
import { z } from "zod";

registerTools(server, [
  {
    name: "object_set_transform",
    description: "Set an object's location, rotation, and/or scale. Any unspecified component is left unchanged.",
    inputSchema: {
      objectName: z.string().describe("Object name (data-block key in bpy.data.objects)"),
      location: z.tuple([z.number(), z.number(), z.number()]).optional().describe("Meters, world space"),
      rotationEuler: z.tuple([z.number(), z.number(), z.number()]).optional().describe("XYZ Euler in radians"),
    },
    handler: passthroughPost("/object/set_transform"),
  },
]);
```

- Every parameter `.describe()`d with what the agent needs to know.
- Optional via `.optional()`, never `| undefined`.
- IDs as opaque strings — never tightly typed.

## ID chaining convention

Blender's data model is **name-keyed**. `refs` are emitted under the EXACT key the consuming tool accepts as input, so `refs.objectName` feeds the next tool's `objectName` param verbatim.

| Tool returns (primary key) | Consumed by param |
|---|---|
| `refs.objectName` | `objectName` |
| `refs.materialName` | `materialName` |
| `refs.actionName` | `actionName` |
| `refs.armatureName` | `armatureName` |
| `refs.boneName` | `boneName` |
| `refs.nodeName` | `nodeName` |
| `refs.modifierName` | `modifierName` |
| `refs.constraintName` | `constraintName` |
| `refs.collectionName` | `collectionName` |
| `refs.sceneName` | `sceneName` |
| `refs.objectNames[]` / `refs.materialNames[]` etc. | list enumerations |

When designing a tool, work backwards from the chain:
1. What does the agent know before calling? (inputs)
2. What does the agent need next? (refs + nextSteps)

## Tool descriptions

Written for the LLM agent:

- ✅ "Add a bone to an armature in edit mode. Returns the new bone name. Call bone_set_transform next."
- ❌ "Adds bone" (too terse)
- ❌ "This tool enters EDIT_ARMATURE mode via bpy.ops.object.mode_set, calls armature.edit_bones.new, sets head/tail, exits mode, returns bone name" (noise, wastes tokens)

Under 200 chars for simple tools. Multi-line structured for complex tools — especially the `export_*` family where every operator parameter is exposed.

## Export tools

Name the operator they wrap, group the options (transform, geometry, armature, animation) and reuse Blender's own tooltip in each `.describe()`.

## Tests are mandatory

Every new tool → integration test at `Tools/test/tools/<tool-name>.test.ts`. `Tools/test/bootstrap.ts` starts a headless Blender.

Required cases:
- Happy path.
- Each `errorCode` branch reachable.
- Idempotency where applicable.
- Cleanup — handler leaves Blender state as found.
