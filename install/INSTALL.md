# Install guide

Every step by hand. To let your agent do most of it, use the prompt in the [README](../README.md#install), which follows [AGENT-INSTALL.md](AGENT-INSTALL.md).

> **Prereqs:**
> - Blender **4.5 LTS or newer**. On `PATH` or in a default install location.
> - **Node.js 20+** (ships with `npx`).
>
> **Port:** the addon listens on **`9877`** so it coexists with the popular [`ahujasid/blender-mcp`](https://github.com/ahujasid/blender-mcp) on 9876.
>
> **No clone, no build.** The MCP server runs straight from npm via `npx`. The Blender addon zip is bundled inside the npm package.

---

## 1. Wire `blender-agent` into your agent harness

Pick the section that matches your agent. All paths are workspace-relative unless noted.

### 1.1 GitHub Copilot (VS Code)

Create or merge into `.vscode/mcp.json`:

```json
{
  "servers": {
    "blender-agent": {
      "command": "npx",
      "args": ["-y", "@pobruno/blender-agent@latest"],
      "env": { "BLENDER_PORT": "9877" }
    }
  }
}
```

Run **Developer: Reload Window** (Ctrl+Shift+P). The tools appear under the Copilot Chat tool picker. The first call will be slower while `npx` fetches the package.

### 1.2 Claude Code

Create or merge into `.mcp.json` at the workspace root:

```json
{
  "mcpServers": {
    "blender-agent": {
      "command": "npx",
      "args": ["-y", "@pobruno/blender-agent@latest"],
      "env": { "BLENDER_PORT": "9877" }
    }
  }
}
```

Close and re-open the Claude Code session.

### 1.3 Cursor

`.cursor/mcp.json` in the project, or `~/.cursor/mcp.json` for every project (same shape as Claude Code), then **Developer: Reload Window**.

### 1.4 Claude Desktop

Edit `%APPDATA%\Claude\claude_desktop_config.json` (Windows) or `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS):

```json
{
  "mcpServers": {
    "blender-agent": {
      "command": "npx",
      "args": ["-y", "@pobruno/blender-agent@latest"],
      "env": { "BLENDER_PORT": "9877" }
    }
  }
}
```

Quit and re-open Claude Desktop.

### 1.5 Windows: `npx` not on PATH

If your harness can't find `npx`, point at the absolute path Node ships:

```json
{
  "command": "C:\\Program Files\\nodejs\\npx.cmd",
  "args": ["-y", "@pobruno/blender-agent@latest"]
}
```

### 1.6 Version pinning (optional, recommended for teams)

Replace `@latest` with a specific version (e.g. `@0.2.0`) so the whole team runs the same code:

```json
"args": ["-y", "@pobruno/blender-agent@0.2.0"]
```

Find the latest version:

```powershell
npm view @pobruno/blender-agent version
```

---

## 2. Install the Blender addon

The npm package bundles `BlenderAgent.zip`. Print its absolute path:

```powershell
npx -y @pobruno/blender-agent@latest --print-addon-zip
```

Output:

```
C:\Users\me\AppData\Local\npm-cache\_npx\<hash>\node_modules\@pobruno\blender-agent\assets\BlenderAgent.zip
```

Then pick one.

**In Blender**

1. In Blender: **Edit → Preferences → Add-ons**.
2. Open the menu at the top right (the down arrow) and pick **Install from Disk...**.
3. Choose the zip from the path above.
4. Search **"BlenderAgent"** and tick it if it is not on yet.
5. **Save Preferences**, if auto-save is off, so it loads next time.

**From the command line** — close Blender first. If it is open and saves its preferences later, the addon ends up disabled.

```powershell
$blender = "C:\Program Files\Blender Foundation\Blender 5.2\blender.exe"
$zip = npx -y @pobruno/blender-agent@latest --print-addon-zip
& $blender --command extension install-file --repo user_default --enable $zip
```

**Coming from 0.1.x?** That was a plain addon and this is an extension, so Blender keeps both. The new one takes over, but remove the old one: Preferences → Add-ons → the older **BlenderAgent** → Uninstall.

With Blender open, check from another terminal:

```powershell
curl.exe -s http://127.0.0.1:9877/server/status
```

`"errorCode": "UNAUTHORIZED"` is the right answer: the addon is running, and it only talks to your agent.

---

## 3. Install the passive context skill

The skill makes your agent always know it controls Blender, so it picks the right tools on the first try and runs the see-and-refine loop instead of describing what it would do.

Print the bundled skill directory:

```powershell
npx -y @pobruno/blender-agent@latest --print-skill-dir
```

Then copy the markdown files into your harness:

| Harness | Source filename (under `<skill-dir>`) | Destination |
|---|---|---|
| Claude Code | `SKILL.md`, `FLOWS.md`, `TOOLS.md` | `.claude/skills/blender-agent/<filename>` |
| Copilot | `instructions.md` | `.github/instructions/blender-agent.instructions.md` |
| Copilot | `FLOWS.md`, `TOOLS.md` | `.github/instructions/blender-agent/<filename>` |
| Cursor / generic | `SKILL.md`, `FLOWS.md`, `TOOLS.md` | `blender-agent/<filename>` at workspace root |

Then add the **managed block** from `<skill-dir>/MANAGED-BLOCK.md` (pick the section matching your harness) to your primary instruction file:

- Claude Code → `CLAUDE.md` (or create one)
- Copilot → `.github/copilot-instructions.md` (or create one)
- Cursor → `AGENTS.md` (or create one)

The block has delimiters (`<!-- BEGIN blender-agent ... <!-- END blender-agent -->`). Uninstall removes only the delimited region — never anything outside it.

---

## 4. Verify end-to-end

Ask your agent:

> Use the `server_status` tool and tell me the Blender version.

Expected: `{ ok: true, data: { version: "5.x.x", ... } }`. Then try:

> Launch Blender, create a 1 m cube called `Hello`, then take a viewport snapshot.

The agent should call `blender_launch` → `object_create` → `vision_snapshot` and show you the PNG. If yes, you're done.

---

## 5. Optional environment variables

| Var | Default | Purpose |
|---|---|---|
| `BLENDER_PORT` | `9877` | HTTP port the addon binds to. |
| `BLENDER_HOST` | `127.0.0.1` | HTTP host the MCP server talks to. |
| `BLENDER_BIN` | autodetect | Path to the Blender executable for headless fallback. |
| `BLENDER_AGENT_HOME` | `~/.blender-agent` | Where running Blenders register, with their tokens. Must match on both sides. |
| `BLENDER_AGENT_TOKEN` | random per run | Fixed token, for when the two sides cannot share that folder (container, tunnel). Set it on both. |
| `BLENDER_TIMEOUT_MS` | `60000` | Per-call HTTP timeout. |
| `BLENDER_AGENT_ALLOW_EXEC_PYTHON` | unset | Set to `1` before launching Blender to enable the `exec_python` tool. Disabled by default. |

---

## 6. Uninstall

Reverse order:

1. **Managed block** — open your primary instruction file and delete the region between (and including) the `<!-- BEGIN blender-agent` / `<!-- END blender-agent -->` delimiters. Nothing else.
2. **Skill files** — delete the per-harness paths from §3.
3. **MCP config** — open `.mcp.json` / `.cursor/mcp.json` / `.vscode/mcp.json` and remove the `blender-agent` key only. Preserve every other server.
4. **npx cache** *(optional)* — `Remove-Item -Recurse -Force "$env:LOCALAPPDATA\npm-cache\_npx\*\node_modules\@pobruno\blender-agent"` (Windows). Frees ~1 MB. Skip if you use the package elsewhere.
5. **Blender addon** — Blender → Edit → Preferences → Add-ons → search "BlenderAgent" → open its menu → **Uninstall**. Then delete `~/.blender-agent`.

---

## 7. Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| `BLENDER_UNREACHABLE` | Addon not enabled OR Blender not running | Enable the addon (§2), or set `BLENDER_BIN` for headless. |
| `BLENDER_NOT_FOUND` | Headless wanted but no `blender` binary | Install Blender 4.5 LTS or set `BLENDER_BIN`. |
| `EXEC_PYTHON_DISABLED` | Calling `exec_python` without the env flag | Set `BLENDER_AGENT_ALLOW_EXEC_PYTHON=1` before Blender starts. |
| `BLENDER_VERSION_UNSUPPORTED` | Blender < 4.5 | Upgrade to 4.5 LTS or newer. |
| `UNAUTHORIZED` | Blender and the agent run as different users or with different `BLENDER_AGENT_HOME` | Run both as you, or set the same `BLENDER_AGENT_TOKEN` on both sides. |
| `ADDON_OUTDATED` | Addon older than the MCP server | Install the zip from `--print-addon-zip` again and restart Blender. |
| `SERVER_OUTDATED` | Addon newer than the MCP server | Point your MCP config at the latest version and restart the agent. |
| `HANDLER_NOT_FOUND` | TS server newer than installed addon | Re-print `--print-addon-zip` and re-install the addon in Blender. |
| Tools don't show up in the agent | MCP config not reloaded, OR npx couldn't fetch | Reload the editor window / restart the agent. Run `npx -y @pobruno/blender-agent --version` in a terminal to confirm. |
| First call hangs for ~30s | Cold `npx` fetch | Expected on first run. Subsequent calls are instant. |
| Two `blender-agent` entries appear | Stale config | Open the relevant MCP config and keep only one entry. |

For anything else, ask your agent to run `server_handlers` and surface every route the addon exposes, then [open an issue](https://github.com/PoBruno/mcp-blender-agent/issues).

---

## 8. Working from source

```bash
git clone https://github.com/PoBruno/mcp-blender-agent.git
cd mcp-blender-agent/Tools
npm install
npm run build
npm run build:addon-zip
npm test    # needs Blender 4.5 LTS on PATH or BLENDER_BIN
```

Then point your MCP config at the local `dist/index.js` instead of npx:

```json
{
  "command": "node",
  "args": ["/path/to/mcp-blender-agent/Tools/dist/index.js"]
}
```

The Blender addon source lives at `BlenderAgent/`. Install the freshly built `Tools/assets/BlenderAgent.zip` in Blender (same GUI steps as §2).
