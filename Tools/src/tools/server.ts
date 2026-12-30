/**
 * server_status, server_handlers, server_shutdown.
 * blender_launch / blender_quit / addon_restart — lifecycle control so the
 * agent can guarantee an open Blender instead of failing on BLENDER_UNREACHABLE.
 */

import { existsSync } from "node:fs";

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";

import {
  BlenderBridgeError,
  blenderGet,
  blenderPost,
  currentPort,
  findInstances,
  forgetTarget,
  launchBlenderGui,
  selectInstance,
  waitForExit,
} from "../blender-bridge.js";
import { findBlenderBinary, homeDir, readConfig, writeConfig, type AgentConfig, type BlenderInstance } from "../instances.js";
import type { ToolResult } from "../types.js";
import { passthroughGet, passthroughPost, registerTools } from "../tool-helpers.js";

interface QuitArgs {
  port?: number;
  force?: boolean;
  discardUnsaved?: boolean;
  [option: string]: unknown;
}

async function pickInstance(args: { port?: number; pid?: number }): Promise<BlenderInstance> {
  const all = await findInstances();
  const found = all.find((i) => (args.pid ? i.pid === args.pid : i.port === (args.port ?? currentPort())));
  if (!found) {
    const open = all.map((i) => i.port).join(", ") || "none";
    throw new BlenderBridgeError(`No such Blender. Open ports: ${open}`, "BLENDER_UNREACHABLE");
  }
  return found;
}

export function registerServerTools(server: McpServer): void {
  registerTools(server, [
    {
      name: "server_status",
      description:
        "Return BlenderAgent runtime status: Blender version, active scene, mode, exec-python flag.",
      inputSchema: {},
      handler: passthroughGet("/server/status"),
    },
    {
      name: "server_handlers",
      description: "List all registered handler routes inside the BlenderAgent addon.",
      inputSchema: {},
      handler: passthroughGet("/server/handlers"),
    },
    {
      name: "server_shutdown",
      description: "Shut the BlenderAgent HTTP server down. Used by tests on teardown.",
      inputSchema: {},
      handler: passthroughPost("/server/shutdown"),
    },
    {
      name: "blender_launch",
      description:
        "Open a Blender window (maximized) with the addon online, or reuse the open one. Call this FIRST so edits happen where the user can watch. A headless Blender does not count as open.",
      inputSchema: {
        blendFile: z
          .string()
          .optional()
          .describe("Optional .blend to open on launch. Not opened if a Blender window is reused; a warning says so."),
        newInstance: z.boolean().optional().describe("Open another Blender even if one is running. Default false."),
        maximized: z
          .boolean()
          .optional()
          .describe("Maximize the window. Default: the blender_config value, else true for new windows."),
        focus: z.boolean().optional().describe("Bring the window to the front. Default true."),
        timeoutMs: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("How long to wait for Blender to come online. Default 60000."),
      },
      handler: async (args): Promise<ToolResult> => {
        const { alreadyRunning, binary, instance, warnings } = await launchBlenderGui(args);
        if (args.focus !== false && !instance.outdatedAddon) {
          const shown = await blenderPost("/server/window", { maximize: args.maximized === true });
          warnings.push(...(shown.warnings ?? []));
        }
        const status = await blenderGet<Record<string, unknown>>("/server/status");
        return {
          ok: true,
          data: { alreadyRunning, binary, port: instance.port, pid: instance.pid, status: status.data },
          refs: status.refs,
          warnings: [...warnings, ...(status.warnings ?? [])],
          nextSteps: ["ui_get_state shows what the user is looking at"],
        };
      },
    },
    {
      name: "blender_instances",
      description:
        "List every running Blender: port, pid, window or headless, open file, unsaved changes, what it is busy with, and which one this session uses. Use when Blender seems stuck or edits don't show up.",
      inputSchema: {},
      handler: async (): Promise<ToolResult> => {
        const all = await findInstances();
        return {
          ok: true,
          data: { instances: all.map((i) => ({ ...i, selected: i.port === currentPort() })), count: all.length },
          nextSteps: all.length === 0 ? ["blender_launch opens one"] : undefined,
        };
      },
    },
    {
      name: "blender_select",
      description: "Point this session at another running Blender. Get port/pid from blender_instances.",
      inputSchema: {
        port: z.number().int().optional().describe("Port of the Blender to use."),
        pid: z.number().int().optional().describe("Process id of the Blender to use. Wins over port."),
        focus: z.boolean().optional().describe("Also bring its window to the front. Default true."),
      },
      handler: async (args): Promise<ToolResult> => {
        if (args.port === undefined && args.pid === undefined) {
          return { ok: false, errorCode: "INVALID_INPUT", message: "pass port or pid" };
        }
        const instance = await pickInstance(args);
        selectInstance(instance);
        const shown =
          args.focus !== false && !instance.background && !instance.outdatedAddon
            ? await blenderPost("/server/window", {})
            : undefined;
        return { ok: true, data: { selected: instance }, warnings: shown?.warnings };
      },
    },
    {
      name: "blender_config",
      description:
        "Read or change saved launch preferences: which Blender to open and whether it starts maximized. No arguments = read.",
      inputSchema: {
        blenderBin: z.string().optional().describe("Path to the Blender executable to launch. BLENDER_BIN overrides it."),
        launchMaximized: z.boolean().optional().describe("Open new windows maximized. Default true."),
      },
      handler: async (args: AgentConfig): Promise<ToolResult> => {
        if (args.blenderBin && !existsSync(args.blenderBin)) {
          return { ok: false, errorCode: "INVALID_INPUT", message: `no such file: ${args.blenderBin}` };
        }
        const patch = Object.fromEntries(Object.entries(args).filter(([, v]) => v !== undefined));
        const config = Object.keys(patch).length > 0 ? await writeConfig(patch) : await readConfig();
        return {
          ok: true,
          data: { config, launchMaximized: config.launchMaximized ?? true, willLaunch: findBlenderBinary(config.blenderBin), folder: homeDir() },
        };
      },
    },
    {
      name: "blender_quit",
      description:
        "Close a Blender and wait until it is gone. Refuses with UNSAVED_CHANGES if work would be lost: ask the user, then pass save, saveAs or discardUnsaved. force ends a frozen one.",
      inputSchema: {
        port: z.number().int().optional().describe("Which Blender to close. Default: the one in use."),
        save: z.boolean().optional().describe("Save to the current .blend first."),
        saveAs: z.string().optional().describe("Save to this .blend path first."),
        discardUnsaved: z.boolean().optional().describe("Lose unsaved changes. Only when the user agreed."),
        force: z
          .boolean()
          .optional()
          .describe("End the process of a Blender that stopped responding. Needs discardUnsaved. Refused while it responds."),
        delay: z
          .number()
          .positive()
          .optional()
          .describe("Seconds to wait before quitting so the HTTP response is sent first. Default 0.5."),
      },
      handler: async ({ port, force, ...body }: QuitArgs): Promise<ToolResult> => {
        const instance = await pickInstance({ port });
        if (force && instance.responsive === false && instance.pid) {
          if (!body.discardUnsaved) {
            return {
              ok: false,
              errorCode: "UNSAVED_CHANGES",
              message: `Blender is stuck on ${instance.busyWith ?? "something"} for ${instance.lastTickSecs}s. Ending it loses unsaved work; pass discardUnsaved once the user agrees.`,
            };
          }
          process.kill(instance.pid);
          const gone = await waitForExit(instance.pid, 10_000);
          forgetTarget();
          return { ok: gone, data: { killed: gone, pid: instance.pid }, errorCode: gone ? undefined : "BLENDER_TIMEOUT" };
        }
        const previous = currentPort();
        selectInstance(instance);
        const res = await blenderPost<Record<string, unknown>>("/server/blender_quit", body);
        if (!res.ok || !instance.pid) {
          if (!res.ok && previous !== instance.port) forgetTarget();
          return res;
        }
        const exited = await waitForExit(instance.pid, 20_000);
        forgetTarget();
        return {
          ...res,
          data: { ...res.data, exited, pid: instance.pid },
          warnings: exited ? res.warnings : [...(res.warnings ?? []), "Blender is still closing after 20s"],
        };
      },
    },
    {
      name: "addon_restart",
      description:
        "Disable + re-enable the BlenderAgent addon inside the running Blender to reload handler/operator/property registration without quitting Blender. Heavier than a handler-only reload; use after updating addon code.",
      inputSchema: {
        delay: z
          .number()
          .positive()
          .optional()
          .describe("Seconds before the restart fires so the HTTP response is sent first. Default 0.5."),
      },
      handler: passthroughPost("/server/addon_restart"),
    },
    {
      name: "batch",
      description:
        "Run many tool calls in ONE request — runs in order with no per-op round-trip and no other request in between; in live mode the user sees each step appear. Use for multi-part builds (a chair, a character) to cut latency. Each op = {path: '/object/create', body: {...}}. Returns per-op results; stops at the first failure unless stopOnError=false.",
      inputSchema: {
        ops: z
          .array(
            z.object({
              path: z.string().describe("Handler route, e.g. '/object/create'."),
              method: z.enum(["POST", "GET"]).optional().describe("Default POST."),
              body: z.record(z.string(), z.unknown()).optional().describe("Body for that op."),
            }),
          )
          .min(1)
          .describe("Ordered list of tool calls."),
        stopOnError: z.boolean().optional().describe("Stop at first failing op (default true)."),
      },
      handler: passthroughPost("/batch", { timeoutMs: 900_000 }),
    },
  ]);
}
