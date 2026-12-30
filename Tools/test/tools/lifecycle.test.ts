import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { authHeaders, findBlenderBinary, listInstances, preferredInstance, type BlenderInstance } from "../../src/instances.js";
import { blenderPost, startBlender, stopBlender } from "../bootstrap.js";
import { connectTools, type Call } from "../mcp-client.js";

const port = Number(process.env.BLENDER_PORT);
const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

async function waitFor<T>(probe: () => Promise<T | undefined>, ms: number): Promise<T> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value !== undefined) return value;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("timed out");
}

describe("lifecycle", () => {
  let call: Call;
  let close: () => Promise<void>;
  let folder: string;

  beforeAll(async () => {
    folder = await mkdtemp(join(tmpdir(), "lifecycle-"));
    await startBlender();
    ({ call, close } = await connectTools());
  }, 90_000);

  afterAll(async () => {
    await close();
    await stopBlender();
    await rm(folder, { recursive: true, force: true });
  });

  it("blender_instances reports identity and the selected one", async () => {
    const res = await call("blender_instances");
    const { instances } = res.data as { instances: (BlenderInstance & { selected: boolean })[] };
    expect(instances).toHaveLength(1);
    expect(instances[0]).toMatchObject({ port, background: true, responsive: true, selected: true });
    expect(instances[0].pid).toBeGreaterThan(0);
  });

  it("a second Blender takes the next port instead of sharing ours", async () => {
    const code = `import sys; sys.path.insert(0, r"${repo}"); import BlenderAgent; BlenderAgent.serve_blocking()`;
    const second = spawn(findBlenderBinary() ?? "", ["--background", "--factory-startup", "--python-expr", code], {
      env: { ...process.env, BLENDER_AGENT_PORT: String(port) },
      stdio: "ignore",
    });
    try {
      const both = await waitFor(async () => {
        const all = await listInstances("127.0.0.1", port);
        return all.length === 2 ? all : undefined;
      }, 60_000);
      expect(both[0].port).toBe(port);
      expect(both[1].port).toBeGreaterThan(port);
      expect(both[1].pid).toBe(second.pid);
    } finally {
      second.kill();
    }
    const left = await waitFor(async () => {
      const all = await listInstances("127.0.0.1", port);
      return all.length === 1 ? all : undefined;
    }, 10_000);
    expect(left[0].port).toBe(port);
  });

  it("prefers a window over a headless Blender on the default port", () => {
    const headless = { pid: 1, port: 9877, background: true } as BlenderInstance;
    const window = { pid: 2, port: 9878, background: false } as BlenderInstance;
    expect(preferredInstance([headless, window], 9877)).toBe(window);
    expect(preferredInstance([headless], 9877)).toBe(headless);
    expect(preferredInstance([], 9877)).toBeNull();
  });

  it("blender_select rejects missing and unknown targets", async () => {
    expect((await call("blender_select")).errorCode).toBe("INVALID_INPUT");
    expect((await call("blender_select", { port: 1 })).errorCode).toBe("BLENDER_UNREACHABLE");
    expect((await call("blender_select", { port })).ok).toBe(true);
  });

  it("blender_config persists and rejects a bad binary", async () => {
    expect((await call("blender_config", { launchMaximized: false })).ok).toBe(true);
    expect((await call("blender_config")).data).toMatchObject({ launchMaximized: false });
    await call("blender_config", { launchMaximized: true });
    expect((await call("blender_config", { blenderBin: join(folder, "nope.exe") })).errorCode).toBe("INVALID_INPUT");
  });

  it("ping answers while the main thread is busy", async () => {
    const ops = Array.from({ length: 12 }, (_, i) => ({
      path: "/object/create",
      body: { type: "UV_SPHERE", name: `Busy${i}`, segments: 256, ringCount: 256 },
    }));
    const work = blenderPost("/batch", { ops }, 60_000);
    const started = Date.now();
    const res = await fetch(`http://127.0.0.1:${port}/server/ping`, { headers: await authHeaders(port) });
    expect(res.ok).toBe(true);
    expect(Date.now() - started).toBeLessThan(1500);
    await work;
  });

  it("server_window reports that headless has no window", async () => {
    const res = await blenderPost("/server/window", {});
    expect(res.ok).toBe(true);
    expect(res.warnings?.length).toBe(1);
  });

  it("blender_quit protects unsaved work, then saves and exits", async () => {
    await blenderPost("/object/create", { type: "CUBE", name: "Unsaved" });
    expect((await call("blender_quit")).errorCode).toBe("UNSAVED_CHANGES");
    expect((await call("blender_quit", { save: true })).errorCode).toBe("INVALID_INPUT");
    const bad = await call("blender_quit", { saveAs: join(folder, "missing", "dir", "x.blend") });
    expect(bad.errorCode).toBe("OPERATOR_FAILED");

    const file = join(folder, "kept.blend");
    const res = await call("blender_quit", { saveAs: file });
    expect(res.data).toMatchObject({ exited: true, savedTo: file });
    expect(existsSync(file)).toBe(true);
    expect((await call("blender_quit")).errorCode).toBe("BLENDER_UNREACHABLE");
  });

  it("force ends a frozen Blender, only with consent to lose work", async () => {
    process.env.BLENDER_AGENT_ALLOW_EXEC_PYTHON = "1";
    await startBlender();
    process.env.BLENDER_AGENT_ALLOW_EXEC_PYTHON = "0";
    const frozen = blenderPost("/exec/python", { code: "import time; time.sleep(60)" }).catch(() => null);
    await waitFor(async () => {
      const { instances } = (await call("blender_instances")).data as { instances: BlenderInstance[] };
      return instances[0]?.responsive === false ? true : undefined;
    }, 15_000);
    expect((await call("blender_quit", { force: true })).errorCode).toBe("UNSAVED_CHANGES");
    expect((await call("blender_quit", { force: true, discardUnsaved: true })).data).toMatchObject({ killed: true });
    await frozen;
  });
});
