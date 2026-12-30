# BlenderAgent

The Blender side of [mcp-blender-agent](https://github.com/PoBruno/mcp-blender-agent): an extension that lets your AI agent work in this Blender. Standard library only, no build step.

- `server.py` — HTTP on localhost, one queue drained on Blender's main thread
- `instance.py` — announces this Blender and holds its secret token
- `handlers/` — one file per domain
- `library/` — parametric builders and anatomy data

Read [the addon rules](https://github.com/PoBruno/mcp-blender-agent/blob/main/.github/instructions/python-blender.instructions.md) before changing anything: `bpy` runs on the main thread only.
