/** Mixed versions: whichever side is old, the user is told what to update and no call goes through. */

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { afterEach, describe, expect, it, vi } from "vitest";

let fake: Server | null = null;
const pinnedPort = process.env.BLENDER_PORT;

async function fakeAddon(protocolVersion: number | undefined, seen: string[]): Promise<void> {
  fake = createServer((req, res) => {
    seen.push(req.url ?? "");
    const { port } = fake?.address() as AddressInfo;
    const data = { mode: "blender-agent", version: "5.2.6", pid: process.pid, port, background: false, protocolVersion };
    // Addons up to 0.1.2 have no /server/ping.
    const known = protocolVersion !== undefined || req.url !== "/server/ping";
    res.writeHead(known ? 200 : 404, { "Content-Type": "application/json" });
    res.end(JSON.stringify(known ? { ok: true, data } : { ok: false, errorCode: "HANDLER_NOT_FOUND" }));
  });
  await new Promise<void>((ready) => fake?.listen(0, "127.0.0.1", ready));
  process.env.BLENDER_PORT = String((fake.address() as AddressInfo).port);
  vi.resetModules();
}

describe("protocol handshake", () => {
  afterEach(() => {
    fake?.close();
    process.env.BLENDER_PORT = pinnedPort;
  });

  it.each([
    ["an addon from before the handshake", undefined, "ADDON_OUTDATED"],
    ["an older addon", 0, "ADDON_OUTDATED"],
    ["a newer addon", 99, "SERVER_OUTDATED"],
  ])("stops at %s", async (_label, version, errorCode) => {
    const seen: string[] = [];
    await fakeAddon(version, seen);
    const bridge = await import("../../src/blender-bridge.js");
    await expect(bridge.blenderPost("/object/create", { type: "CUBE" })).rejects.toMatchObject({ errorCode });
    expect(seen).not.toContain("/object/create");
    expect((await bridge.blenderGet("/server/status")).ok).toBe(true);
  });

  it("works when both match", async () => {
    const seen: string[] = [];
    const { PROTOCOL_VERSION } = await import("../../src/instances.js");
    await fakeAddon(PROTOCOL_VERSION, seen);
    const bridge = await import("../../src/blender-bridge.js");
    expect((await bridge.blenderPost("/object/create", { type: "CUBE" })).ok).toBe(true);
    expect(seen).toContain("/object/create");
  });
});

describe("MCP over stdio (needs npm run build)", () => {
  it.each([
    ["2025-era", "legacy" as const, /^2025/],
    ["2026-07-28", { pin: "2026-07-28" }, /^2026-07-28$/],
  ])("a %s client lists and calls tools", async (_label, mode, negotiated) => {
    const cli = fileURLToPath(new URL("../../bin/cli.mjs", import.meta.url));
    const client = new Client({ name: "test", version: "0" }, { versionNegotiation: { mode } });
    const env = Object.fromEntries(Object.entries(process.env).filter((e): e is [string, string] => !!e[1]));
    const transport = new StdioClientTransport({ command: process.execPath, args: [cli], env });
    await client.connect(transport);
    const pid = transport.pid;
    try {
      expect(client.getNegotiatedProtocolVersion()).toMatch(negotiated);
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toContain("object_create");
      expect(tools.find((t) => t.name === "object_create")?.inputSchema.properties).toHaveProperty("name");
      const res = await client.callTool({ name: "blender_instances", arguments: {} });
      expect(JSON.stringify(res.content)).toContain("ok");
    } finally {
      await client.close();
    }
    await vi.waitFor(() => expect(() => process.kill(pid ?? 0, 0)).toThrow(), 5_000);
  });
});
