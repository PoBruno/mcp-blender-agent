# Roadmap

> Give an AI agent control of Blender where every result is **proven, reversible and visible** to the person at the screen.

- **Proven:** the addon measured the effect. `ok: true` with no effect is a bug.
- **Reversible:** a step that fails leaves no trace, and a good state can be brought back.
- **Visible:** you can watch, pause and learn from the work.

First audience: game artists shipping to Unreal Engine 5.

There are no dates. A milestone ships when its goal is met. The details may change; ideas and corrections are welcome in [issues](https://github.com/PoBruno/mcp-blender-agent/issues).

| | Milestone | Done when |
|---|---|---|
| ✅ | [Safe base](#safe-base-02) | Only your agent can drive Blender, on every supported version |
| ⏭️ | [Trust](#trust) | No tool says `ok` without an effect; a failed step leaves the scene as it was |
| | [Install](#install) | From nothing to a first cube in 5 minutes, one command |
| | [Smaller tool list](#smaller-tool-list) | The default list fits in 6,000 tokens, with no loss in quality |
| | [Modeling](#modeling) | A chair from text, no vertex index used, no defect found, 3 times out of 3 |
| | [Delivery to UE5](#delivery-to-ue5) | Every export option reachable; exported assets pass checks inside Unreal |
| | [Motion](#motion) | A walk and a car that pass contact checks and look right |
| | [Effects and scenes](#effects-and-scenes) | Falling leaves, water and cloth without freezing the window |
| | [Live experience](#live-experience) | You can tell what the agent is doing, and stop it, without reading the chat |
| | [1.0](#10) | All of the above on the release build |

## Safe base (0.2)

- Token, `Host`, `Origin` and content checks on the local server.
- Ships as a Blender extension.
- Blender 4.5 LTS, 5.2 LTS and the current release.
- Clear message when the addon and the server do not match.
- MCP SDK v2. The tool reference is generated from the code.

## Trust

- Compare before and after every change, and return what changed.
- Fix loop cut, bevel, extrude and node links that report success with no effect.
- Roll back `batch` and multi-step tools when a step fails.
- Named checkpoints: create, compare, restore.
- `mesh_validate`: open edges, inverted normals, floating parts, zero-area faces, overlapping faces, thin walls. Each finding comes with the call that fixes it.
- Pictures returned to the agent directly, for clients with no access to the disk.
- A set of benchmark tasks, repeated, with the results published.

## Install

- `setup`, `doctor`, `update` and `uninstall` commands. They show the plan first and can be undone.
- Work with Claude Code, VS Code, Cursor, Codex, opencode and Claude Desktop.
- A panel inside Blender with status, versions and connected agent.
- One-click installs where the client has them.

## Smaller tool list

- A `core` set of about 30 tools by default, other sets by choice, and search across all of them.
- Read-only and destructive hints on every tool.

## Modeling

- Select by description: faces pointing up, sharp edges, the part nearest to a point.
- Mesh edits that give the same result with or without a window.
- Attach parts by named points, with joints that have limits.
- Compare a model with a reference model, by surface distance.
- Save a finished build as a reusable, adjustable item.
- Skinning: limit influences, find unweighted vertices, test poses.

## Delivery to UE5

- Export options checked against the running Blender, so none is missing.
- Export for USD, OBJ, Alembic and STL.
- Presets for static, skeletal, animation and modular kits, with each value explained.
- Checks before export: units, names, UVs, collision, LODs, bones, influences.
- Export, import again and compare, on every pull request.

## Motion

- Checks for foot sliding, ground contact, joint limits and loop seams.
- Walk, idle, start, stop, turn and run, built on published gait data and scaled to the rig.
- Vehicles: wheels that roll the right distance, steering, suspension.
- Bring in motion capture, retarget it and lock the feet.

## Effects and scenes

- Falling leaves, paper and petals from a published flight model.
- Fluid, cloth and rigid body presets that estimate time and memory first.
- Bakes and renders in a second Blender, with progress and cancel.
- Geometry Nodes from one description, checked before anything is created.
- Place objects by relation: on, against, facing, around.

## Live experience

- One strip in the viewport: current step, pause, stop.
- When you move the view or select something, the agent waits.
- Help in steps: say why, show where, open it, demonstrate.
- Short lessons on your own scene.

## 1.0

- Every goal above holds on the release build.
- Tool names and the result format stop changing without a major version.
- `SECURITY.md`, a published benchmark, and videos of unedited runs.

## Not planned

- Bundled AI models. Image to 3D stays an optional bridge you set up.
- Freehand sculpting, or the full MetaHuman face rig.
- Telemetry.
- Render farms, or several agents in one Blender, before 1.0.
