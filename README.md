<div align="center">

# mcp-blender-agent

**Let your AI agent work in Blender through typed tools instead of improvised Python.**

[![npm](https://img.shields.io/npm/v/@pobruno/blender-agent)](https://www.npmjs.com/package/@pobruno/blender-agent)
[![Blender 4.5+](https://img.shields.io/badge/Blender-4.5%2B-orange)](https://www.blender.org/)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)

[Install](#install) · [Try it](#try-it) · [What it does](#what-it-does) · [Limits](#limits) · [Roadmap](ROADMAP.md)

</div>

Most Blender MCPs hand the agent a Python console. Every run writes different code, and when something breaks you cannot tell if it was the model, the script or the scene.

Here each operation is a tool with checked inputs and a structured answer:

```jsonc
// object_create { "type": "CUBE", "name": "Seat" }
{ "ok": true, "data": { ... }, "refs": { "objectName": "Seat" }, "nextSteps": [ ... ] }
```

The agent passes `refs` to the next tool, and a multi-step tool is a single Ctrl+Z.

Works with Claude Code, GitHub Copilot, Cursor, Codex, opencode and Claude Desktop. It is early (0.2) and built first for game artists shipping to Unreal Engine 5.

---

## Install

**You need** [Blender](https://www.blender.org/download/) 4.5 LTS or newer and [Node.js](https://nodejs.org/) 20+. No clone, no build.

### With your agent

Paste this in the chat. It detects your client, shows what it will change and asks first.

```
Install @pobruno/blender-agent into this workspace. Fetch and read
https://raw.githubusercontent.com/PoBruno/mcp-blender-agent/main/install/AGENT-INSTALL.md
and run every phase for the client you are running as. Show me the plan and ask
before changing global files or anything that already exists.
```

### By hand

1. **Add the server** to your client's MCP config:

   ```json
   {
     "mcpServers": {
       "blender-agent": {
         "command": "npx",
         "args": ["-y", "@pobruno/blender-agent@latest"]
       }
     }
   }
   ```

   | Client | File |
   |---|---|
   | Claude Code | `.mcp.json` |
   | Cursor | `.cursor/mcp.json` |
   | VS Code (Copilot) | `.vscode/mcp.json`, with `servers` instead of `mcpServers` |
   | Claude Desktop, Codex, opencode | [Install guide](install/INSTALL.md) |

2. **Get the addon** path:

   ```
   npx -y @pobruno/blender-agent@latest --print-addon-zip
   ```

3. **Enable it in Blender:** *Edit → Preferences → Add-ons*, open the menu at the top right, *Install from Disk...*, choose the zip and tick **BlenderAgent**.

4. **Restart your agent** and ask: *"Which Blender version are you connected to?"*

Something wrong? See [troubleshooting](install/INSTALL.md#7-troubleshooting). To remove it, see [uninstall](install/INSTALL.md#6-uninstall).

---

## Try it

> Launch Blender, create a 1 m cube called Hello and show me a snapshot.

> Build a beach chair from the parametric library and render it from several angles.

> Create a UE5-compatible skeleton 1.8 m tall and export it as FBX.

More in [prompt templates](install/PROMPT-TEMPLATES.md).

---

## What it does

| Area | Examples |
|---|---|
| Scene and objects | Create, transform, parent, collections, collision shapes |
| Modeling | Extrude, bevel, subdivide, modifiers, remesh, LODs, UVs |
| Rigging | Bones, constraints, IK, weights, UE5 naming and IK bones |
| Animation | Keyframes, actions, NLA, drivers, ARKit-52 face shapes |
| Materials and nodes | Principled, PBR from textures, shader, geometry and compositor nodes, baking |
| Render and vision | Cameras, lights, stills, animation, snapshots the agent can look at |
| Files | FBX and glTF export; FBX, OBJ and glTF import; library links |

Full list: [tool reference](install/context-skill/TOOLS.md).

## Limits

- Export covers FBX and glTF, not yet every option. USD, OBJ, Alembic and STL export are [planned](ROADMAP.md#delivery-to-ue5).
- Some mesh tools can report success without changing anything. Ask for a snapshot after edits. [Next on the roadmap](ROADMAP.md#trust).
- No simulation tools yet, and organic characters from primitives stay rough.
- Tested on Windows, and on Linux and macOS without a window.

## Safety

- Runs on your machine, with no telemetry. Blender only answers to your own agent: a secret in a file only you can read keeps web pages and other programs out.
- Scripts stored in a `.blend` do not run when the agent opens it.
- `exec_python` lets the agent run any Python. It is off unless you set `BLENDER_AGENT_ALLOW_EXEC_PYTHON=1`. Leave it off if you do not need it.
- Save your file before a long session.

---

## How it works

```
your agent  ──MCP──>  blender-agent (Node)  ──HTTP, localhost──>  BlenderAgent addon  ──>  Blender
```

It uses port 9877, so it can sit next to [blender-mcp](https://github.com/ahujasid/blender-mcp). Details in [ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Contributing

Setup, tests and conventions are in [CONTRIBUTING.md](CONTRIBUTING.md). Bugs and ideas go in [issues](https://github.com/PoBruno/mcp-blender-agent/issues). What changed in each version: [changelog](CHANGELOG.md).

Sister project: [mcp-unreal-agent](https://github.com/PoBruno/mcp-unreal-agent).

## Thanks

[@executorrr86](https://github.com/executorrr86) for finding and fixing the append bug in 0.1.2.

## License

[MIT](LICENSE). Not affiliated with the Blender Foundation.
