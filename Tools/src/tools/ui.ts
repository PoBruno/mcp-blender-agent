/**
 * ui_get_state / ui_set / ui_find / ui_hint / live_mode — see and drive the
 * Blender interface, so the agent can teach and hand the screen to the user.
 */

import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/server";

import { blenderPost } from "../blender-bridge.js";
import { passthroughPost, registerTools } from "../tool-helpers.js";
import type { ToolResult } from "../types.js";

const SCREENSHOT_MAX_SIZE = 1568;

async function getState(args: {
  screenshot?: boolean;
  screenshotPath?: string;
  checkOperator?: string;
}): Promise<ToolResult> {
  const { screenshot, screenshotPath, checkOperator } = args;
  if (!screenshot) return blenderPost("/ui/state", { screenshotPath, checkOperator });
  const folder = await mkdtemp(join(tmpdir(), "blender-agent-"));
  try {
    const path = screenshotPath ?? join(folder, "screen.png");
    const res: ToolResult = await blenderPost("/ui/state", {
      screenshotPath: path,
      maxSize: SCREENSHOT_MAX_SIZE,
      checkOperator,
    });
    if (!res.ok) return res;
    if (!screenshotPath) {
      delete (res.data as Record<string, unknown>).screenshot;
      delete res.refs?.filepath;
    }
    return { ...res, images: [{ data: (await readFile(path)).toString("base64"), mimeType: "image/png" }] };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

export function registerUiTools(server: McpServer): void {
  registerTools(server, [
    {
      name: "ui_get_state",
      description:
        "What the user sees now: workspace, editors, active tool, open panels, mode, selection, latest operators, plus `gotchas`: settings that often explain 'it isn't working' and how to undo them. Call FIRST when the user is stuck, and again to check a step was done.",
      inputSchema: {
        screenshot: z.boolean().optional().describe("Return an image of the Blender window, to see what the text can't say."),
        checkOperator: z
          .string()
          .optional()
          .describe("Operator id from ui_find, e.g. 'mesh.bevel': reports whether it can run in the current context."),
        screenshotPath: z.string().optional().describe("Also save a PNG of the whole Blender window to this path."),
      },
      handler: getState,
    },
    {
      name: "ui_set",
      description: [
        "Put the user's Blender screen in a given state and leave it there: pick a tool, workspace, mode, editor, panel or view for them.",
        "Pass only what should change; everything is applied in one call. Unlike editing tools, the mode and tool stay active.",
        "A tool from another mode switches mode by itself (tool='Loop Cut' enters Edit Mode).",
        "Example: { objectName: 'Cube', tool: 'Loop Cut', frame: 'SELECTED', focusWindow: true }",
      ].join("\n"),
      inputSchema: {
        workspace: z.string().optional().describe("Workspace tab name, e.g. 'Modeling', 'Shading', 'Animation'."),
        objectName: z.string().optional().describe("Object to select and make active."),
        mode: z
          .enum([
            "OBJECT", "EDIT", "POSE", "SCULPT", "VERTEX_PAINT", "WEIGHT_PAINT",
            "TEXTURE_PAINT", "PARTICLE_EDIT", "SCULPT_CURVES",
          ])
          .optional()
          .describe("Interaction mode for the active object."),
        selectMode: z
          .array(z.enum(["VERT", "EDGE", "FACE"]))
          .min(1)
          .optional()
          .describe("Mesh Edit Mode element types to select."),
        tool: z
          .string()
          .optional()
          .describe("Toolbar tool by label or id: 'Loop Cut', 'Bevel', 'builtin.move'. Look names up with ui_find."),
        editor: z
          .string()
          .optional()
          .describe(
            "Editor to show: VIEW_3D, ShaderNodeTree, GeometryNodeTree, UV, IMAGE_EDITOR, TIMELINE, DOPESHEET, FCURVES, NLA_EDITOR, OUTLINER, PROPERTIES, TEXT_EDITOR... Reuses one on screen, else replaces the 3D View or `area`.",
          ),
        area: z.number().int().min(0).optional().describe("Area index from ui_get_state. Default: the largest 3D View."),
        window: z.number().int().min(0).optional().describe("Window index from ui_get_state. Default 0."),
        maximizeArea: z.boolean().optional().describe("Fill the window with this editor (Ctrl+Space), or go back."),
        toolbar: z.boolean().optional().describe("Show or hide the left toolbar (T)."),
        sidebar: z.boolean().optional().describe("Show or hide the right sidebar (N)."),
        sidebarTab: z.string().optional().describe("Sidebar tab to open: 'Item', 'Tool', 'View' or an add-on's tab."),
        propertiesTab: z
          .string()
          .optional()
          .describe("Properties editor tab: OBJECT, MODIFIER, MATERIAL, DATA, PHYSICS, RENDER, OUTPUT, SCENE, WORLD..."),
        shading: z.enum(["WIREFRAME", "SOLID", "MATERIAL", "RENDERED"]).optional().describe("Viewport shading."),
        overlays: z.boolean().optional().describe("Show or hide viewport overlays."),
        view: z
          .enum(["FRONT", "BACK", "LEFT", "RIGHT", "TOP", "BOTTOM", "CAMERA", "PERSP", "ORTHO"])
          .optional()
          .describe("Viewpoint for the 3D View."),
        frame: z.enum(["SELECTED", "ALL"]).optional().describe("Zoom the 3D View to the selection or the whole scene."),
        openMenu: z
          .string()
          .optional()
          .describe("Menu id from ui_find to open and leave open for the user. Moves the mouse pointer to it."),
        openPanel: z
          .string()
          .optional()
          .describe("Panel id from ui_find (settings.openPanel) to pop up and leave open. Moves the mouse pointer to it."),
        focusWindow: z.boolean().optional().describe("Bring Blender to the front, so the user can continue at once."),
      },
      handler: passthroughPost("/ui/set"),
    },
    {
      name: "ui_find",
      description:
        "Find where something is in this Blender: menu path, shortcut, toolbar tool and its mode, or the panel of a setting and its current value. Use it to answer 'where is…' and 'how do I…' instead of recalling. ui_set can then open it.",
      inputSchema: {
        query: z.string().min(1).describe("What to look for, best in English: 'loop cut', 'bevel', 'shade smooth'."),
        area: z.number().int().min(0).optional().describe("Area whose menus to search. Default: the 3D View."),
        limit: z.number().int().min(1).max(50).optional().describe("Results per kind. Default 10."),
      },
      handler: passthroughPost("/ui/find"),
    },
    {
      name: "ui_hint",
      description:
        "Show a short instruction card over the 3D View, e.g. the next step of a lesson. Stays until replaced, cleared, or `seconds` pass. Write it in the user's language.",
      inputSchema: {
        text: z.string().max(600).optional().describe("The instruction. Required unless clear=true."),
        title: z.string().max(80).optional().describe("Optional heading, e.g. 'Step 2 of 5'."),
        seconds: z.number().positive().optional().describe("Hide after this long. Default: stays."),
        clear: z.boolean().optional().describe("Remove the current card."),
      },
      handler: passthroughPost("/ui/hint"),
    },
    {
      name: "live_mode",
      description:
        "Control how the user watches edits: pause between batch steps, camera follow, on-screen action list. On by default in a Blender window. Saved across sessions. No arguments = read.",
      inputSchema: {
        enabled: z.boolean().optional().describe("Turn live mode on or off. Off = fastest batches."),
        stepDelay: z
          .number()
          .min(0)
          .max(5)
          .optional()
          .describe("Seconds between batch steps. Default 0.15; use 0.5-1 for teaching. A batch adds at most 30s in total."),
        follow: z.boolean().optional().describe("Move the view to the edited object when it is off-screen or tiny."),
        hud: z.boolean().optional().describe("List recent actions in the viewport corner."),
      },
      handler: passthroughPost("/ui/live"),
    },
  ]);
}
