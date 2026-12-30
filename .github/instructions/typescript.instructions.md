---
applyTo: "Tools/**/*.ts"
---

# MCP server rules (TypeScript)

- ES modules. Imports end in `.js`.
- `strict` is on. No `any`; use `unknown` and narrow it.
- `await`, not `.then()`.
- **Never write to stdout.** It carries the MCP protocol. Log with `console.error` and the prefix `[blender-agent]`.
- Tool files live in `src/tools/` and export `register<Group>Tools(server)`, called from `src/build-server.ts`.
- Talk to the addon with `passthroughPost` or `passthroughGet` from `tool-helpers.ts`. For more than forwarding, use `blenderPost` and `blenderGet` from `blender-bridge.ts`.
- `registerTools` already turns thrown errors into `{ ok: false, errorCode, message }`. To fail with a code, throw `BlenderBridgeError`.
- Finding, starting and authenticating with Blender belongs in `blender-bridge.ts` and `instances.ts`, not in tools.
- Build paths with `node:path`. The code runs on Windows, macOS and Linux.
- Run `npm run build` after a change. The tests use the build output in some cases.
