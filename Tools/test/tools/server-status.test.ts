import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { PROTOCOL_VERSION } from "../../src/instances.js";
import { packageVersion } from "../../src/package-info.js";
import { assertStatus, blenderGet, blenderPost, startBlender, stopBlender } from "../bootstrap.js";

describe("server_status", () => {
  beforeAll(async () => {
    await startBlender();
  }, 90_000);

  afterAll(async () => {
    await stopBlender();
  });

  it("responds with ok=true and a supported Blender", async () => {
    await assertStatus();
    const res = await blenderGet<{
      version: string;
      versionTuple: number[];
      addonVersion: string;
      execPythonAllowed: boolean;
      protocolVersion: number;
      mode: string;
    }>("/server/status");
    expect(res.ok).toBe(true);
    expect(res.data?.version).toMatch(/^(4|5)\./);
    const v = res.data?.versionTuple ?? [0, 0, 0];
    const supported = v[0] > 4 || (v[0] === 4 && v[1] >= 5);
    expect(supported, `Blender ${v.join(".")} below required 4.5`).toBe(true);
  });

  it("reports the installed version, not a constant", async () => {
    const res = await blenderGet<{ addonVersion: string; protocolVersion: number }>("/server/status");
    expect(res.data?.addonVersion).toBe(packageVersion());
    expect(res.data?.protocolVersion).toBe(PROTOCOL_VERSION);
  });

  it("tells the truth about exec_python", async () => {
    const status = await blenderGet<{ execPythonAllowed: boolean }>("/server/status");
    const run = await blenderPost("/exec/python", { code: "result = 1" });
    expect(status.data?.execPythonAllowed).toBe(false);
    expect(run.errorCode).toBe("EXEC_PYTHON_DISABLED");
  });

  it("answers quickly on a small scene", async () => {
    const p95 = async (call: () => Promise<unknown>): Promise<number> => {
      const took: number[] = [];
      for (let i = 0; i < 40; i++) {
        const start = performance.now();
        await call();
        took.push(performance.now() - start);
      }
      return took.sort((a, b) => a - b)[37];
    };
    expect(await p95(() => blenderPost("/object/list", {}))).toBeLessThan(200);
    expect(await p95(() => blenderPost("/object/create", { type: "CUBE" }))).toBeLessThan(1000);
  });

  it("lists registered handlers", async () => {
    const res = await blenderGet<{ handlers: string[] }>("/server/handlers");
    expect(res.ok).toBe(true);
    const handlers = res.data?.handlers ?? [];
    expect(handlers).toContain("GET /server/status");
    expect(handlers).toContain("POST /scene/create");
    expect(handlers).toContain("POST /object/create");
    expect(handlers).toContain("POST /export/fbx_static");
  });
});
