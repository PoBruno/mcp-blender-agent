import { request } from "node:http";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { homeDir, tokenFor } from "../../src/instances.js";
import { blenderGet, blenderPost, startBlender, stopBlender } from "../bootstrap.js";

const port = Number(process.env.BLENDER_PORT);

/** Raw HTTP: fetch() would not let us forge Host or Origin. */
function raw(
  method: string,
  path: string,
  headers: Record<string, string>,
  body = "",
): Promise<{ status: number; text: string; headers: NodeJS.Dict<string | string[]> }> {
  return new Promise((done, fail) => {
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      let text = "";
      res.on("data", (chunk) => (text += String(chunk)));
      res.on("end", () => done({ status: res.statusCode ?? 0, text, headers: res.headers }));
    });
    req.on("error", fail);
    req.end(body);
  });
}

describe("only the MCP server may drive Blender", () => {
  let good: Record<string, string>;
  const cube = (name: string): string => JSON.stringify({ type: "CUBE", name });

  beforeAll(async () => {
    await startBlender();
    good = { "X-Blender-Agent-Token": (await tokenFor(port)) ?? "", "Content-Type": "application/json" };
  }, 90_000);

  afterAll(async () => {
    await stopBlender();
  });

  const hostile: [string, () => Record<string, string>, number][] = [
    ["no token", () => ({ "Content-Type": "application/json" }), 401],
    ["a wrong token", () => ({ ...good, "X-Blender-Agent-Token": "0".repeat(64) }), 401],
    ["a non-ASCII token", () => ({ ...good, "X-Blender-Agent-Token": "é" }), 401],
    ["a web page origin, even with the token", () => ({ ...good, Origin: "https://evil.example" }), 403],
    ["a sandboxed page origin", () => ({ ...good, Origin: "null" }), 403],
    ["a rebound host name", () => ({ ...good, Host: `evil.example:${port}` }), 403],
    ["a lookalike host name", () => ({ ...good, Host: `localhost.evil.example:${port}` }), 403],
    ["a form content type", () => ({ ...good, "Content-Type": "text/plain" }), 415],
  ];
  it.each(hostile)("refuses %s and changes nothing", async (label, headers, status) => {
    const name = `Hostile ${label}`;
    const res = await raw("POST", "/object/create", headers(), cube(name));
    expect(res.status).toBe(status);
    expect(JSON.parse(res.text)).toMatchObject({ ok: false, errorCode: "UNAUTHORIZED" });
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
    const list = await blenderPost("/object/list", {});
    expect(list.ok).toBe(true);
    expect(JSON.stringify(list.data)).not.toContain(name);
  });

  it("refuses reads without the token, including ping and status", async () => {
    for (const path of ["/server/ping", "/server/status", "/server/handlers"]) {
      const res = await raw("GET", path, {});
      expect(res.status, path).toBe(401);
      expect(res.text).not.toContain("version");
    }
  });

  it("refuses CORS preflight", async () => {
    const res = await raw("OPTIONS", "/object/create", { ...good, Origin: "https://evil.example" });
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.headers["access-control-allow-origin"]).toBeUndefined();
  });

  it("refuses a body over the limit without reading it, and one that is not an object", async () => {
    const big = await raw("POST", "/object/create", { ...good, "Content-Length": String(64 * 1024 * 1024) }).catch(
      (e: Error) => ({ status: 413, text: e.message }),
    );
    expect(big.status).toBe(413);
    const list = await raw("POST", "/object/create", good, "[1]");
    expect(list.status).toBe(400);
  });

  it("accepts the token on both loopback names", async () => {
    for (const host of ["127.0.0.1", "localhost"]) {
      const res = await raw("GET", "/server/ping", { ...good, Host: `${host}:${port}` });
      expect(res.status).toBe(200);
      expect(res.text).not.toContain(good["X-Blender-Agent-Token"]);
    }
  });

  it("keeps the token in a file only this user can read, never in a response", async () => {
    expect(good["X-Blender-Agent-Token"]).toMatch(/^[0-9a-f]{64}$/);
    const status = await blenderGet("/server/status");
    expect(JSON.stringify(status)).not.toContain(good["X-Blender-Agent-Token"]);
    const folder = join(homeDir(), "instances");
    const [file] = (await readdir(folder)).filter((f) => f.endsWith(".json"));
    expect(await readFile(join(folder, file), "utf8")).toContain('"token"');
    if (process.platform !== "win32") expect((await stat(join(folder, file))).mode & 0o077).toBe(0);
  });

  it("a normal call still works", async () => {
    expect((await blenderPost("/object/create", { type: "CUBE", name: "Allowed" })).ok).toBe(true);
  });
});
