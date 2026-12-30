# Architecture

```
your agent ──MCP over stdio──> blender-agent ──HTTP, localhost──> BlenderAgent ──> Blender
                               (Node, Tools/)                     (Python addon)
```

Two processes, because `bpy` only exists inside Blender and an MCP server should be cheap to start and restart. HTTP between them gives paths, status codes and easy debugging, with nothing to install on the Python side.

## Where Blender runs

- **With a window.** The addon starts its server when Blender opens. This is the normal case.
- **Headless.** With no Blender running, the MCP server starts `blender --background`. Tests and batch work use this too.

### Several Blenders at once

The addon takes port 9877, or the next free one up to 9896. It writes `~/.blender-agent/instances/<pid>.json`, and the MCP server trusts an entry only after `GET /server/ping` answers with the same pid.

A session picks a Blender on first use: one with a window before a headless one, then the default port, then the newest. It keeps that choice. If that Blender goes away or restarts, the next answer says so in `warnings`.

`/server/ping` is answered by the HTTP thread, so it works while the main thread is rendering, and reports what Blender is busy with.

## A request, step by step

1. The agent calls a tool. The MCP server checks the input with Zod.
2. `blender-bridge.ts` compares protocol versions and sends `POST /<domain>/<verb>` with the token.
3. The HTTP thread checks access, then queues the job and waits.
4. A `bpy.app.timers` callback runs the job on Blender's main thread, one request at a time.
5. The handler returns `{ ok, data, refs, ... }` or raises a typed error, which becomes `{ ok: false, errorCode, message }`.

`bpy` is not thread-safe, so step 4 is the only place that may touch it. Each route has a time limit, 30 s by default and more for bakes and renders. Past it the caller gets `BLENDER_TIMEOUT`, and Blender may still be working.

Handlers can be generators. They give the main thread back between steps so Blender can redraw; `batch` and the `ui_*` tools rely on it.

## Who may call

Any page open in the user's browser can reach localhost, so these checks in `server.py` run before anything else:

| Check | Stops |
|---|---|
| Bound to `127.0.0.1` | Other machines |
| `Host` is `127.0.0.1` or `localhost` | DNS rebinding |
| No `Origin` header, no CORS answer | Web pages |
| `X-Blender-Agent-Token` matches | Programs that cannot read the user's files |
| JSON bodies only, 32 MB at most | Form posts, memory exhaustion |

The token is 256 random bits per Blender run, stored in the instance file. That file is private to the user: mode 0600, or the profile folder's permissions on Windows. A program running as the same user can read it, and that is outside what we defend against.

Two more defaults: scripts inside a `.blend` do not run when the agent opens it, and `exec_python` needs `BLENDER_AGENT_ALLOW_EXEC_PYTHON=1` in Blender's environment.

## Versions

The addon and the npm package share one version, and `npm run digest:check` fails when they differ. `PROTOCOL_VERSION`, in `server.py` and `instances.ts`, changes when the HTTP contract breaks. On a mismatch the call stops with `ADDON_OUTDATED` or `SERVER_OUTDATED` and says what to update.

## Undo

Blender's undo history is flat, so a tool pushes one step at the end, however many changes it made. A call that fails halfway is not rolled back yet: [that is the next milestone](../ROADMAP.md).

## Seeing and steering the interface

- `live.py` spreads a batch over several redraws, with a list of steps, an outline and a camera that follows. It never changes the selection.
- `ui_map.py` learns where things are by running Blender's own menu and panel code against a recorder. No map of the interface is stored, so it follows add-ons, language and custom shortcuts.
- `handlers/ui.py` reads the state, opens menus and panels, and shows hints.

Settings for both sides live in `~/.blender-agent/config.json`.

## Packages

- **npm:** `@pobruno/blender-agent` holds the server, the addon zip and the skill files that teach an agent to use the tools.
- **Blender:** the zip is an extension with a `blender_manifest.toml`. The same zip is attached to each GitHub release.
