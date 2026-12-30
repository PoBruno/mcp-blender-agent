---
name: new-tool
description: How to add or change an MCP tool in this repository, from the Python handler to the test. Use before touching Tools/src/tools/ or BlenderAgent/handlers/.
---

# Adding a tool

## One tool or several?

Make **one tool** when the steps in between are useless on their own: renaming a bone also has to update vertex groups, constraints and drivers. Keep **separate tools** when the agent may want to do something between the steps.

Look for an existing tool first with `server_handlers` or in [TOOLS.md](../../../install/context-skill/TOOLS.md). A parameter on an existing tool costs the agent less than a new tool.

## Steps

1. **Handler** in `BlenderAgent/handlers/<domain>.py`. Pattern: [python-blender.instructions.md](../../../.github/instructions/python-blender.instructions.md).
2. **Tool** in `Tools/src/tools/<group>.ts`. Contract, naming and descriptions: [mcp-tools.instructions.md](../../../.github/instructions/mcp-tools.instructions.md).

   ```ts
   {
     name: "object_rename",
     description: "Rename an object. Returns the name Blender gave it, which may get a suffix.",
     inputSchema: {
       objectName: z.string().describe("Current name."),
       newName: z.string().describe("Name to set."),
     },
     handler: passthroughPost("/object/rename"),
   },
   ```

   A new group also needs its `register<Group>Tools(server)` call in `Tools/src/build-server.ts`.

3. **Test** in `Tools/test/tools/`:

   ```ts
   import { afterAll, beforeAll, describe, expect, it } from "vitest";

   import { blenderPost, startBlender, stopBlender } from "../bootstrap.js";

   describe("object_rename", () => {
     beforeAll(async () => {
       await startBlender();
     }, 120_000);
     afterAll(async () => {
       await stopBlender();
     });

     it("renames", async () => {
       await blenderPost("/object/create", { type: "CUBE", name: "Old" });
       const res = await blenderPost("/object/rename", { objectName: "Old", newName: "New" });
       expect(res.refs?.objectName).toBe("New");
     });

     it("reports a missing object", async () => {
       const res = await blenderPost("/object/rename", { objectName: "Nope", newName: "X" });
       expect(res.errorCode).toBe("OBJECT_NOT_FOUND");
     });
   });
   ```

   Check the effect, not only `ok`: read the vertex count, the bounds or the property back.

4. Run `npm run build`, the test, then `npm run digest`.

## Before you finish

- [ ] A second identical call does something sensible.
- [ ] Each error code the handler raises has a test.
- [ ] Mode, selection and active object end as they started.
- [ ] One Ctrl+Z undoes the whole call.
- [ ] It works headless, or fails with a clear code.
