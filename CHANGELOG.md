# Changelog

## 0.2.0

**Update both parts.** The 0.2 server does not talk to a 0.1 addon. Remove the old **BlenderAgent** entry in Blender, then install the new zip.

### Security

- The local server now asks for a token, checks `Host`, refuses web pages and accepts only JSON. Up to 0.1.2, a web page open in your browser could send commands to Blender. Please update.
- Scripts inside a `.blend` no longer run when the agent opens it, unless asked.

### Added

- Ships as a Blender extension.
- `ui_get_state`, `ui_set`, `ui_find` and `ui_hint`: the agent sees your interface, opens the right menu and explains what is wrong.
- `live_mode`: watch a batch happen step by step.
- `blender_instances`, `blender_select` and `blender_config`, for more than one Blender.
- `blender_quit` refuses to lose unsaved work.

### Changed

- Needs Blender 4.5 LTS or newer and Node 20 or newer.
- Moved to MCP SDK v2.
- A missing or closed Blender is always `BLENDER_UNREACHABLE`.

### Fixed

- The addon no longer looks up the computer's name in DNS when it starts, which could freeze Blender on macOS.

## 0.1.2

- `file_append_data` links the objects it appends and returns their real names. Thanks to [@executorrr86](https://github.com/executorrr86) for the report and the fix.

## 0.1.1

- The command line starts on Windows.

## 0.1.0

- First release.
