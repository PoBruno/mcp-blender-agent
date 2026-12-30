#!/usr/bin/env node
/**
 * Installs the built zip the way a user does, in an empty Blender profile, and
 * checks it from the outside: enable, answer, survive a restart, upgrade, remove.
 *
 *   BLENDER_BIN=... npm run test:install [-- --from old.zip]
 *
 * --from also checks the move from an older plain addon.
 */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const tools = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const zip = join(tools, "assets", "BlenderAgent.zip");
const { authHeaders, findBlenderBinary, PROTOCOL_VERSION } = await import("../dist/instances.js");
const { packageVersion } = await import("../dist/package-info.js");

const blender = findBlenderBinary();
const from = process.argv.includes("--from") ? process.argv[process.argv.indexOf("--from") + 1] : null;
if (!blender || !existsSync(zip)) {
  console.error(blender ? "run npm run build:addon-zip first" : "set BLENDER_BIN");
  process.exit(1);
}

const profile = mkdtempSync(join(tmpdir(), "blender-agent-install-"));
const port = Number(process.env.BLENDER_TEST_PORT ?? 9957);
process.env.BLENDER_AGENT_HOME = join(profile, "agent");
delete process.env.BLENDER_AGENT_TOKEN;
// Blender silently reads the real profile when this folder is missing.
mkdirSync(join(profile, "blender"));
const env = {
  ...process.env,
  BLENDER_USER_RESOURCES: join(profile, "blender"),
  BLENDER_AGENT_PORT: String(port),
};

function fail(step, detail) {
  throw new Error(`${step}: ${detail}`);
}

function run(step, args) {
  const res = spawnSync(blender, args, { env, encoding: "utf8", timeout: 120_000 });
  const output = `${res.stdout}${res.stderr}`;
  if (res.status !== 0 || /Traceback/.test(output)) fail(step, output.trim().split("\n").slice(-15).join("\n"));
  return output;
}

/** Start Blender normally and let whatever is installed answer, like after a reboot. */
async function whileRunning(step, check) {
  // --background exits after its arguments, so keep the main thread turning.
  const loop = [
    "import sys, time",
    "mods = [m for n, m in sys.modules.items() if (n == 'BlenderAgent' or n.endswith('.blender_agent')) and hasattr(m, 'server')]",
    // After a move both can be loaded, in either order; only the new one may answer.
    "print('LOADED', [m.__name__ for m in mods], flush=True)",
    "new = next((m for m in mods if '.' in m.__name__), mods[0] if mods else None)",
    "end = time.time() + 40",
    "while new and time.time() < end and not new.server.shutdown_requested():",
    "    new.server.drain_once()",
    "    time.sleep(0.02)",
  ].join("\n");
  const child = spawn(blender, ["--background", "--python-expr", loop], { env, stdio: ["ignore", "pipe", "ignore"] });
  let loaded = "";
  child.stdout.on("data", (chunk) => (loaded = String(chunk).match(/LOADED (.*)/)?.[1] ?? loaded));
  const gone = new Promise((done) => child.once("exit", done));
  try {
    const call = async (method, path) => {
      const headers = { "Content-Type": "application/json", ...(await authHeaders(port)) };
      const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers, body: method === "POST" ? "{}" : undefined });
      return res.json();
    };
    let status = null;
    while (!status && child.exitCode === null) {
      status = await call("GET", "/server/status").catch(() => null);
      if (!status) await new Promise((r) => setTimeout(r, 200));
    }
    check(status);
    if (status) await call("POST", "/server/shutdown");
    await gone;
  } finally {
    child.kill();
  }
  console.log(`ok  ${step} ${loaded}`);
}

const answers = (status) => {
  if (!status?.ok) fail("status", JSON.stringify(status));
  if (status.data.addonVersion !== packageVersion()) fail("version", status.data.addonVersion);
  if (status.data.protocolVersion !== PROTOCOL_VERSION) fail("protocol", status.data.protocolVersion);
};
const silent = (status) => {
  if (status) fail("removed addon still answers", JSON.stringify(status));
};
const install = ["--command", "extension", "install-file", "--repo", "user_default", "--enable", zip];

try {
  if (from) {
    const py = `import bpy\nbpy.ops.preferences.addon_install(filepath=r"${resolve(from)}", overwrite=True)\nbpy.ops.preferences.addon_enable(module="BlenderAgent")\nbpy.ops.wm.save_userpref()`;
    run("install old addon", ["--background", "--python-exit-code", "1", "--python-expr", py]);
  }
  run("install", install);
  await whileRunning(from ? "takes over from the old addon" : "installed, enabled and answering after a restart", answers);
  run("reinstall", install);
  await whileRunning("still answers after an upgrade", answers);
  if (!from) {
    run("remove", ["--command", "extension", "remove", "blender_agent"]);
    await whileRunning("gone after removal", silent);
  }
} catch (err) {
  console.error(`FAILED ${err.message}`);
  process.exitCode = 1;
} finally {
  rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
}
