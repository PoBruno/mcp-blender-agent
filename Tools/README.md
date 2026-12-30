# blender-agent

An MCP server that lets your AI agent work in Blender through typed tools instead of improvised Python.

Modeling, modifiers, UVs, rigging, animation, materials, geometry nodes, rendering, and FBX and glTF export. Works with Claude Code, GitHub Copilot, Cursor, Codex, opencode and Claude Desktop.

**You need** Blender 4.5 LTS or newer and Node.js 20 or newer.

## Install

1. Add the server to your client's MCP config. For Claude Code that is `.mcp.json`:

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

2. Get the path of the Blender extension that comes in this package:

   ```
   npx -y @pobruno/blender-agent@latest --print-addon-zip
   ```

3. In Blender: *Edit → Preferences → Add-ons*, menu at the top right, *Install from Disk...*, choose that zip and turn on **BlenderAgent**.

4. Restart your agent and ask: *"Which Blender version are you connected to?"*

Other clients, updating and troubleshooting: [install guide](https://github.com/PoBruno/mcp-blender-agent/blob/main/install/INSTALL.md).

## Commands

| | |
|---|---|
| `blender-agent` | Start the MCP server. Your client does this |
| `--print-addon-zip` | Path of the Blender extension |
| `--print-skill-dir` | Path of the files that teach an agent to use the tools |
| `--version`, `--help` | |

## More

- [What it can do, and its limits](https://github.com/PoBruno/mcp-blender-agent#what-it-does)
- [Changelog](https://github.com/PoBruno/mcp-blender-agent/blob/main/CHANGELOG.md)
- [Issues](https://github.com/PoBruno/mcp-blender-agent/issues)

MIT. Not affiliated with the Blender Foundation.
