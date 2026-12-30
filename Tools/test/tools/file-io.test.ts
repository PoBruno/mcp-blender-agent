import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { existsSync, mkdtempSync, rmSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { findBlenderBinary } from "../../src/blender-bridge.js";
import { blenderGet, blenderPost, startBlender, stopBlender } from "../bootstrap.js";

let workDir = "";

describe("file IO — save / open / append", () => {
  beforeAll(async () => {
    await startBlender();
    workDir = mkdtempSync(join(tmpdir(), "blender-agent-fileio-"));
  }, 90_000);

  afterAll(async () => {
    await stopBlender();
    if (workDir && existsSync(workDir)) rmSync(workDir, { recursive: true, force: true });
  });

  it("saves the file to a new path and re-opens it", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "Persistent" });

    const filepath = join(workDir, "scene.blend");
    const save = await blenderPost("/file/save_as", { filepath });
    expect(save.ok).toBe(true);
    expect(existsSync(filepath)).toBe(true);

    const open = await blenderPost("/file/open", { filepath });
    expect(open.ok).toBe(true);
  });

  it("does not run scripts stored in a file unless asked", async () => {
    const filepath = join(workDir, "scripted.blend");
    const make = [
      "import bpy",
      "text = bpy.data.texts.new('auto.py')",
      "text.write(\"import bpy; bpy.data.scenes[0].name = 'ScriptRan'\")",
      "text.use_module = True",
      `bpy.ops.wm.save_as_mainfile(filepath=r"${filepath}")`,
    ].join("\n");
    const made = spawnSync(findBlenderBinary() ?? "", ["--background", "--factory-startup", "--python-expr", make]);
    expect(made.status).toBe(0);
    const openedScene = async (body: Record<string, unknown>): Promise<string> => {
      expect((await blenderPost("/file/open", { filepath, ...body })).ok).toBe(true);
      const status = await blenderGet<{ scene: string }>("/server/status");
      return status.data?.scene ?? "";
    };
    expect(await openedScene({})).toBe("Scene");
    expect(await openedScene({ runScripts: true })).toBe("ScriptRan");
  });

  it("appends an Object, links it into the scene and returns its name", async () => {
    await blenderPost("/file/new", { empty: true });
    await blenderPost("/object/create", { type: "CUBE", name: "AppendDonor" });
    const donorPath = join(workDir, "donor.blend");
    expect((await blenderPost("/file/save_as", { filepath: donorPath })).ok).toBe(true);

    await blenderPost("/file/new", { empty: true });
    const res = await blenderPost("/file/append_data", {
      filepath: donorPath,
      datablockType: "Object",
      names: ["AppendDonor"],
    });
    expect(res.ok).toBe(true);
    expect(res.data.appended).toEqual(["AppendDonor"]);
    expect(res.refs.objectNames).toEqual(["AppendDonor"]);

    const list = await blenderPost("/object/list", { namePattern: "AppendDonor" });
    expect(list.data.count).toBe(1);
    expect(list.data.objects[0].collections.length).toBeGreaterThan(0);
  });

  it("returns the suffixed name when the appended Object collides with an existing one", async () => {
    await blenderPost("/file/new", { empty: true });
    await blenderPost("/object/create", { type: "CUBE", name: "Clash" });
    const donorPath = join(workDir, "clash.blend");
    expect((await blenderPost("/file/save_as", { filepath: donorPath })).ok).toBe(true);

    await blenderPost("/file/new", { empty: true });
    await blenderPost("/object/create", { type: "CUBE", name: "Clash" });
    const res = await blenderPost("/file/append_data", {
      filepath: donorPath,
      datablockType: "Object",
      names: ["Clash"],
    });
    expect(res.ok).toBe(true);
    expect(res.data.appended).toEqual(["Clash.001"]);
    expect(res.refs.objectNames).toEqual(["Clash.001"]);

    const list = await blenderPost("/object/list", { namePattern: "Clash.001" });
    expect(list.data.count).toBe(1);
    expect(list.data.objects[0].collections.length).toBeGreaterThan(0);
  });

  it.each(["Mesh", "NodeGroup"])("accepts %s as a datablock type", async (datablockType) => {
    const donorPath = join(workDir, "types.blend");
    await blenderPost("/file/new", { empty: true });
    await blenderPost("/object/create", { type: "CUBE", name: "TypeDonor" });
    expect((await blenderPost("/file/save_as", { filepath: donorPath })).ok).toBe(true);
    await blenderPost("/file/new", { empty: true });

    const res = await blenderPost("/file/append_data", {
      filepath: donorPath,
      datablockType,
      names: ["NoSuchName"],
    });
    expect(res.ok).toBe(true);
    expect(res.data.appended).toEqual([]);
  });

  it("rejects /file/open on a missing path with INVALID_INPUT", async () => {
    const res = await blenderPost("/file/open", {
      filepath: join(workDir, "does-not-exist.blend"),
    });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe("INVALID_INPUT");
  });
});
