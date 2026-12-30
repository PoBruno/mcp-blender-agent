# mcp-blender-agent

An MCP server that lets AI agents work in Blender through typed tools. Two parts:

- **`BlenderAgent/`**: Python addon. Runs an HTTP server inside Blender on `127.0.0.1:9877`. Standard library only.
- **`Tools/`**: TypeScript MCP server. Turns tool calls into HTTP calls to the addon. Published as `@pobruno/blender-agent`.

Supports Blender 4.5 LTS and newer, Node 20 and newer.

## Commands

Run in `Tools/`:

```bash
npm install
npm run build          # after any TypeScript change
npm test               # starts its own headless Blender
npx vitest run test/tools/bone-roll.test.ts   # one file
npm run digest         # after adding or renaming a tool, an error code or the version
npm run build:addon-zip && npm run test:install   # installs the zip in an empty Blender profile
```

Blender is found on `PATH`, in the usual install folders, or through `BLENDER_BIN`. Tests use their own port, home folder and Blender profile, so they never touch an open Blender. Tests that need a window run with `BLENDER_GUI_TESTS=1`.

## Rules that matter

1. **`bpy` runs on the main thread only.** Handlers already do. Never call `bpy` from the HTTP thread or a thread of your own.
2. **Every tool returns the same shape:** `{ ok, data, refs, nextSteps, warnings, errorCode, message }`. `refs` keys match the input name of the next tool, so `refs.objectName` feeds `objectName`.
3. **One tool call is one Ctrl+Z.** Wrap mutations in `composite_undo(...)`.
4. **Restore what you change.** Mode, active object and selection go back to how the user had them.
5. **Never lose the user's work.** Nothing closes or replaces an unsaved file without being told to.
6. **Every tool has a test** in `Tools/test/tools/`, including its failures.
7. **New error codes** go in the table in [mcp-tools.instructions.md](.github/instructions/mcp-tools.instructions.md). `npm run digest:check` compares it with the code.

## Where things are

| Path | What |
|---|---|
| `BlenderAgent/server.py` | HTTP server, access checks, main-thread queue |
| `BlenderAgent/handlers/` | One file per domain, each function is a route |
| `BlenderAgent/helpers.py` | Lookups, errors, `with_mode`, `composite_undo` |
| `BlenderAgent/library/` | Parametric builders and proportion tables |
| `Tools/src/tools/` | Tool definitions, one file per group |
| `Tools/src/blender-bridge.ts` | HTTP client, finding and starting Blender |
| `Tools/test/` | Tests against a real Blender |
| `install/` | Install guides, and the skill shipped to users |

## Read before changing

- Python: [python-blender.instructions.md](.github/instructions/python-blender.instructions.md)
- TypeScript: [typescript.instructions.md](.github/instructions/typescript.instructions.md)
- Tools: [mcp-tools.instructions.md](.github/instructions/mcp-tools.instructions.md)
- How it fits together: [ARCHITECTURE.md](docs/ARCHITECTURE.md). Why: [DECISIONS.md](docs/DECISIONS.md). What is next: [ROADMAP.md](ROADMAP.md)

Skills in `.claude/skills/`: `new-tool`, `blender-api`, `modeling`, `install`.

## Conventions

- Python `snake_case`, TypeScript `camelCase`, tool names `domain_verb` such as `object_create`. JSON keys are `camelCase` on both sides.
- Comment only what the code cannot say.
- Branch from `dev` and open pull requests against `dev`. `main` holds releases.
- Commits: `type: short description`, up to 72 characters. Types: `feat`, `fix`, `refactor`, `docs`, `test`, `chore`.
- Do not copy code from other Blender MCPs. Some are GPL and this project is MIT.
