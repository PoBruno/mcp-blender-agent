import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { expect, it } from "vitest";

import { findBlenderBinary } from "../../src/blender-bridge.js";

it("opening the port never looks up a name in DNS", () => {
  const code = [
    "import socket, sys",
    "def lookup(*_): raise SystemExit('DNS lookup')",
    "socket.getfqdn = socket.gethostbyaddr = lookup",
    `sys.path.insert(0, r"${resolve(__dirname, "..", "..", "..")}")`,
    "from BlenderAgent import server",
    `server._bind_free_port(${Number(process.env.BLENDER_PORT) + 1}).server_close()`,
    "print('BOUND')",
  ].join("\n");
  const run = spawnSync(findBlenderBinary() ?? "", ["--background", "--factory-startup", "--python-expr", code], {
    encoding: "utf8",
    timeout: 60_000,
  });
  expect(run.stdout + run.stderr).toContain("BOUND");
});
