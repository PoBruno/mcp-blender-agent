import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { startBlender, stopBlender } from "../bootstrap.js";
import { connectTools, type Call } from "../mcp-client.js";

type Found = {
  operators: { operator: string; shortcuts: string[]; menus: { path: string; openMenu: string }[] }[];
  tools: { tool: string; modes: string[] }[];
  settings: { id: string; where: string; value: unknown }[];
};

describe("ui tools, headless", () => {
  let call: Call;
  let close: () => Promise<void>;

  beforeAll(async () => {
    await startBlender();
    ({ call, close } = await connectTools());
  }, 90_000);

  afterAll(async () => {
    await close();
    await stopBlender();
  });

  it("report NO_VIEWPORT instead of acting on an invisible screen", async () => {
    expect((await call("ui_get_state")).errorCode).toBe("NO_VIEWPORT");
    expect((await call("ui_set", { mode: "EDIT" })).errorCode).toBe("NO_VIEWPORT");
    expect((await call("ui_hint", { text: "x" })).errorCode).toBe("NO_VIEWPORT");
  });

  it("ui_find still finds operators", async () => {
    const res = await call("ui_find", { query: "loop cut" });
    expect((res.data as Found).operators.map((o) => o.operator)).toContain("mesh.loopcut_slide");
    const none = await call("ui_find", { query: "zzqqxx" });
    expect(none.ok).toBe(true);
    expect(none.warnings).toHaveLength(1);
  });

  it("live_mode saves settings and says it cannot run", async () => {
    const res = await call("live_mode", { stepDelay: 0.4 });
    expect(res.data).toMatchObject({ stepDelay: 0.4, active: false });
    expect(res.warnings).toHaveLength(1);
    await call("live_mode", { stepDelay: 0.15 });
  });
});

// Opens a real window for ~10s, so it only runs when asked: BLENDER_GUI_TESTS=1.
describe.runIf(process.env.BLENDER_GUI_TESTS === "1")("ui tools, in a window", () => {
  let call: Call;
  let close: () => Promise<void>;

  beforeAll(async () => {
    ({ call, close } = await connectTools());
    const res = await call("blender_launch", { focus: false });
    expect(res.ok, res.message).toBe(true);
  }, 90_000);

  afterAll(async () => {
    await call("blender_quit", { discardUnsaved: true });
    await close();
  });

  it("explains why something does not work, then shows where it is", async () => {
    const before = await call("ui_get_state", { checkOperator: "mesh.bevel" });
    expect(before.data).toMatchObject({ mode: "OBJECT", operatorCheck: { availableNow: false } });

    const tool = await call("ui_set", { objectName: "Cube", tool: "Bevel" });
    expect(tool.data).toMatchObject({ mode: "EDIT_MESH", applied: { tool: { tool: "builtin.bevel" } } });

    const after = await call("ui_get_state", { checkOperator: "mesh.bevel", screenshot: true });
    expect(after.data).toMatchObject({ mode: "EDIT", operatorCheck: { availableNow: true } });
    expect(after.content.some((c) => c.type === "image" && (c.data?.length ?? 0) > 1000)).toBe(true);

    const found = (await call("ui_find", { query: "bevel" })).data as Found;
    const menu = found.operators.find((o) => o.operator === "mesh.bevel")?.menus.at(-1);
    expect(menu?.path).toBe("Edge › Bevel Edges");
    expect((await call("ui_set", { openMenu: menu?.openMenu })).ok).toBe(true);
    expect((await call("ui_set", { openMenu: "NOPE_MT_x" })).errorCode).toBe("INVALID_INPUT");
  });

  it("finds header settings with their value", async () => {
    const found = (await call("ui_find", { query: "snap" })).data as Found;
    expect(found.settings.find((s) => s.id === "use_snap")?.value).toBe(false);
  });

  it("reports gotchas caused by a user setting", async () => {
    const batch = await call("batch", {
      ops: [
        { path: "/ui/set", body: { mode: "OBJECT" } },
        { path: "/object/set_transform", body: { objectName: "Cube", scale: [1, 2, 1] } },
      ],
    });
    expect(batch.ok, JSON.stringify(batch.data)).toBe(true);
    const { gotchas } = (await call("ui_get_state")).data as { gotchas: { what: string }[] };
    expect(gotchas.some((g) => g.what.startsWith("scale is not applied"))).toBe(true);
  });

  it("switches workspace, panels and maximize, and reports what was applied on failure", async () => {
    const res = await call("ui_set", { workspace: "Shading", sidebarTab: "View", shading: "MATERIAL" });
    expect(res.data).toMatchObject({ screen: { sidebarTab: "View", shading: "MATERIAL" } });
    const max = await call("ui_set", { maximizeArea: true });
    expect(max.data).toMatchObject({ applied: { maximizeArea: true } });
    await call("ui_set", { maximizeArea: false });
    const bad = await call("ui_set", { sidebar: true, sidebarTab: "Nope" });
    expect(bad.errorCode).toBe("INVALID_INPUT");
    expect(bad.message).toContain("already applied");
  });

  it("paces a batch so each step is visible", async () => {
    const ops = [0, 1, 2, 3].map((i) => ({ path: "/object/create", body: { type: "CUBE", name: `S${i}` } }));
    await call("live_mode", { stepDelay: 0.2 });
    let started = Date.now();
    expect((await call("batch", { ops })).ok).toBe(true);
    expect(Date.now() - started).toBeGreaterThan(750);
    await call("live_mode", { enabled: false });
    started = Date.now();
    await call("batch", { ops });
    expect(Date.now() - started).toBeLessThan(700);
    await call("live_mode", { enabled: true, stepDelay: 0.15 });
  });
});
