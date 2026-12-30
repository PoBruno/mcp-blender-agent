# Decisions

Why the project is built this way. Numbers never change; the missing ones were replaced by a later decision. To change one, add a new entry and say which it replaces.

## In place

### ADR-001: Run handlers from a timer

`bpy` only works on the main thread and HTTP arrives on another. A `bpy.app.timers` callback empties a queue there. A modal operator would also work, but it has a longer life cycle and depends on interface events. Cost: up to one timer tick per call, and a long operation blocks the queue.

### ADR-003: HTTP, not a raw socket

Paths and status codes come for free, and the standard library has the server. A raw socket needs its own error format; gRPC needs a dependency inside Blender.

### ADR-004: One undo step per tool call

People expect Ctrl+Z to undo what the agent just did, not one fifth of it.

### ADR-005: Names are the IDs

Blender identifies data by name, and so does its own scripting. Generated IDs would need a side table that can go stale. Cost: a rename makes an old reference invalid, so tools return the name Blender really used.

### ADR-006: The MCP server is TypeScript

It has the most used MCP SDK and Zod for input checks. The addon stays free of dependencies. Cost: two languages.

### ADR-008: `exec_python` is opt-in

Arbitrary Python can delete files or send them away. It needs `BLENDER_AGENT_ALLOW_EXEC_PYTHON=1` before Blender starts, and answers `EXEC_PYTHON_DISABLED` otherwise.

### ADR-009: ARKit-52 for faces

The 52 ARKit shapes are plain shape keys and work with Live Link Face. The full MetaHuman rig depends on Epic's own tools, so it is out of scope.

### ADR-010: No freehand sculpting

Brush strokes need live mouse input and do not repeat exactly. We ship the operations that do: remesh and dyntopo.

### ADR-011: Library override conflicts are for people

The tools link, override and reload. When the source and the local change disagree, only the artist knows which one is right.

### ADR-014: One port per Blender, found through a registry

On Windows two processes could listen on the same port with no error, and a forgotten headless Blender might receive the edits. Each Blender now claims its port alone and publishes itself in `~/.blender-agent/instances/`.

### ADR-015: Read the interface, do not map it

Menu paths, settings and shortcuts come from the running Blender. A stored map breaks with every version, language and add-on. Moving the mouse from outside breaks with every layout.

### ADR-024: The local server asks who is calling

A web page can send requests to localhost. The addon needs a token per run, checks `Host`, refuses any `Origin` and accepts only JSON. Checking `Host` alone does not stop other programs. Cost: `curl` needs the token.

### ADR-025: Blender 4.5 LTS is the oldest supported version

4.2 LTS reached its end of life in July 2026. We support each LTS until it ends, plus the current release.

### ADR-026: MCP SDK v2

One server process answers both older and newer clients. Needs Node 20 and Zod 4.

## Accepted, not built yet

The [roadmap](../ROADMAP.md) says when.

### ADR-016: Proven results over tool count

More tools cost the agent context and do not make the result better. A milestone closes when a measured goal passes.

### ADR-017: `ok: true` needs evidence

Some mesh and node tools report success with no effect. Mutations will compare before and after, and answer `NO_EFFECT` when nothing changed.

### ADR-018: Roll back with copies, not with undo

Undo is shared with the user and invalidates Python references. Copying the data a tool will touch is nearly free, even at a million vertices.

### ADR-019: A short default tool list

About 30 tools by default, with search for the rest. Listing all of them costs some clients tens of thousands of tokens.

### ADR-020: Select by description

Vertex indices change with every edit. The agent will describe what it wants ("faces pointing up, at the top") and get a named selection back.

### ADR-021: Long work runs in a second Blender

Bakes and renders freeze the window. They will run in the background on a copy of the file.

### ADR-023: The user has priority

When the user moves the view or changes the selection, the agent finishes the current step and waits.

### ADR-027: The installer is a program

Today an agent reads a guide and edits config files by hand, which cannot be tested. `setup`, `doctor`, `update` and `uninstall` will do it, showing the plan first.
