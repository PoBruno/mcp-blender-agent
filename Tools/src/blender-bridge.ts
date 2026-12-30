/**
 * HTTP bridge from the MCP server to the BlenderAgent Python addon.
 *
 * Handles snake_case ↔ camelCase translation, headless Blender spawn,
 * and surfaces typed errors when Blender isn't reachable.
 */

import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  authHeaders,
  findBlenderBinary,
  isProcessAlive,
  listInstances,
  pingPort,
  preferredInstance,
  PROTOCOL_VERSION,
  readConfig,
  type BlenderInstance,
} from "./instances.js";
import { packageVersion } from "./package-info.js";
import type { BlenderResponse } from "./types.js";

export { findBlenderBinary };

const DEFAULT_PORT = Number(process.env.BLENDER_PORT ?? process.env.BLENDER_AGENT_PORT ?? 9877);
const DEFAULT_HOST = process.env.BLENDER_HOST ?? "127.0.0.1";
const DEFAULT_TIMEOUT_MS = Number(process.env.BLENDER_TIMEOUT_MS ?? 60_000);

/** Tests set this so they never wander off to the developer's own Blender. */
const PINNED = process.env.BLENDER_AGENT_PIN_PORT === "1";
const REMOTE = !["127.0.0.1", "localhost"].includes(DEFAULT_HOST);

let headlessProcess: ChildProcess | null = null;

/** The Blender this session talks to. Chosen on first use, then sticky. */
let target: { port: number; pid: number; protocol: number } | null = null;
let notices: string[] = [];

function describe(i: BlenderInstance): string {
  const kind = i.background ? "headless" : "window";
  return `port ${i.port} (${kind}, pid ${i.pid || "unknown"}, ${i.file ?? "unsaved scene"})`;
}

export function selectInstance(instance: BlenderInstance): void {
  target = { port: instance.port, pid: instance.pid, protocol: instance.protocolVersion ?? 0 };
}

export function currentPort(): number {
  return target?.port ?? DEFAULT_PORT;
}

export async function findInstances(): Promise<BlenderInstance[]> {
  if (PINNED || REMOTE) {
    const only = await pingPort(DEFAULT_HOST, DEFAULT_PORT);
    return only ? [only] : [];
  }
  return listInstances(DEFAULT_HOST, DEFAULT_PORT);
}

async function resolveTarget(): Promise<number> {
  if (target) return target.port;
  const all = await findInstances();
  const best = preferredInstance(all, DEFAULT_PORT);
  if (!best) return DEFAULT_PORT;
  selectInstance(best);
  if (all.length > 1) {
    notices.push(
      `${all.length} Blenders are open; using ${describe(best)}. Switch with blender_select.`,
    );
  }
  return best.port;
}

/**
 * Checked before anything is sent: an addon from another protocol version could
 * misread the call. /server/* stays open so the user can still look and quit.
 */
async function requireSameProtocol(path: string): Promise<void> {
  if (!target || target.protocol === PROTOCOL_VERSION || path.startsWith("/server/")) return;
  // The user may have updated the addon and reopened Blender since we last looked.
  const now = await pingPort(DEFAULT_HOST, target.port);
  if (now) selectInstance(now);
  if (!now || target.protocol === PROTOCOL_VERSION) return;
  if (target.protocol < PROTOCOL_VERSION) {
    throw new BlenderBridgeError(
      "The BlenderAgent addon in this Blender is older than the MCP server. Run " +
        `\`npx -y @pobruno/blender-agent@${packageVersion()} --print-addon-zip\`, install that zip in Blender ` +
        "(Preferences > Add-ons > Install from Disk) and restart Blender.",
      "ADDON_OUTDATED",
    );
  }
  throw new BlenderBridgeError(
    "The BlenderAgent addon is newer than this MCP server. Point your MCP config at the latest " +
      "@pobruno/blender-agent and restart the agent.",
    "SERVER_OUTDATED",
  );
}

/** After the target stops listening: move on only when the choice is unambiguous. */
async function replaceTarget(): Promise<number | null> {
  if (PINNED || REMOTE) return null;
  const windows = (await findInstances()).filter((i) => !i.background);
  if (windows.length !== 1) return null;
  selectInstance(windows[0]);
  notices.push(`the previous Blender is gone; now using ${describe(windows[0])}. Check its scene before editing.`);
  return windows[0].port;
}

function isRefused(err: unknown): boolean {
  const cause = (err as { cause?: { code?: string } }).cause;
  return cause?.code === "ECONNREFUSED";
}

function withNotices<T>(response: BlenderResponse<T>, servedBy: string | null): BlenderResponse<T> {
  const pid = Number(servedBy ?? 0);
  if (pid && target) {
    if (target.pid && target.pid !== pid) {
      notices.push(
        `Blender on port ${target.port} was restarted (pid ${target.pid} → ${pid}); earlier objects may not exist.`,
      );
    }
    target.pid = pid;
  }
  if (response.errorCode === "HANDLER_NOT_FOUND" && !servedBy) {
    notices.push("the BlenderAgent addon in this Blender is older than the MCP server; reinstall the addon.");
  }
  if (notices.length === 0) return response;
  const warnings = [...(response.warnings ?? []), ...notices];
  notices = [];
  return { ...response, warnings };
}

export class BlenderBridgeError extends Error {
  readonly errorCode: string;
  readonly status?: number;
  readonly body?: unknown;
  constructor(message: string, errorCode: string, status?: number, body?: unknown) {
    super(message);
    this.name = "BlenderBridgeError";
    this.errorCode = errorCode;
    this.status = status;
    this.body = body;
  }
}

async function request<T>(
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  timeoutMs?: number,
): Promise<BlenderResponse<T>> {
  const port = await resolveTarget();
  await requireSameProtocol(path);
  try {
    return await send<T>(port, method, path, body, timeoutMs);
  } catch (err) {
    // Refused means nothing was delivered, so sending it once more is safe.
    if (!(err instanceof BlenderBridgeError) || !isRefused(err)) throw err;
    const next = await replaceTarget();
    if (next === null) {
      target = null;
      throw err;
    }
    await requireSameProtocol(path);
    return send<T>(next, method, path, body, timeoutMs);
  }
}

async function send<T>(
  port: number,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  timeoutMs?: number,
): Promise<BlenderResponse<T>> {
  const url = `http://${DEFAULT_HOST}:${port}${path}`;
  const controller = new AbortController();
  const effectiveTimeout = timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timeoutHandle = setTimeout(() => controller.abort(), effectiveTimeout);
  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json", ...(await authHeaders(port)) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timeoutHandle);
    if ((err as Error).name === "AbortError") {
      throw new BlenderBridgeError(
        `Request to Blender timed out after ${effectiveTimeout}ms`,
        "BLENDER_TIMEOUT",
      );
    }
    const failure = new BlenderBridgeError(
      `Cannot reach Blender at ${url}: ${(err as Error).message}. Open one with blender_launch, or see blender_instances.`,
      "BLENDER_UNREACHABLE",
    );
    failure.cause = (err as Error).cause;
    throw failure;
  }
  clearTimeout(timeoutHandle);

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new BlenderBridgeError(
      `Blender response was not JSON (status ${response.status})`,
      "INVALID_RESPONSE",
      response.status,
    );
  }
  if (!response.ok) {
    // If the response is a structured ToolResult ({ok:false, errorCode, message}),
    // return it as-is so the caller can branch on errorCode. Throw only when the
    // body is not the expected shape (raw error string, empty body, etc.).
    const obj = payload as { ok?: boolean; errorCode?: string; message?: string };
    if (obj?.errorCode === "UNAUTHORIZED") {
      throw new BlenderBridgeError(
        `Blender on port ${port} refused this server: ${obj.message}. Both must run as the same user and share ` +
          "BLENDER_AGENT_HOME, or set the same BLENDER_AGENT_TOKEN on both sides.",
        "UNAUTHORIZED",
        response.status,
      );
    }
    if (obj && typeof obj === "object" && obj.ok === false && typeof obj.errorCode === "string") {
      return withNotices(payload as BlenderResponse<T>, response.headers.get("x-blender-pid"));
    }
    throw new BlenderBridgeError(
      obj?.message ?? `Blender returned ${response.status}`,
      obj?.errorCode ?? `HTTP_${response.status}`,
      response.status,
      payload,
    );
  }
  return withNotices(payload as BlenderResponse<T>, response.headers.get("x-blender-pid"));
}

export async function blenderGet<T>(path: string, timeoutMs?: number): Promise<BlenderResponse<T>> {
  return request<T>("GET", path, undefined, timeoutMs);
}

export async function blenderPost<T>(
  path: string,
  body: Record<string, unknown> = {},
  timeoutMs?: number,
): Promise<BlenderResponse<T>> {
  return request<T>("POST", path, body, timeoutMs);
}

export async function isBlenderReachable(): Promise<boolean> {
  return (await pingPort(DEFAULT_HOST, currentPort())) !== null;
}

export async function ensureBlenderRunning(opts?: { timeoutMs?: number }): Promise<void> {
  if (await isBlenderReachable()) return;
  const bin = findBlenderBinary();
  if (!bin) {
    throw new BlenderBridgeError(
      "Blender not reachable and no executable found. Set BLENDER_BIN or install Blender 4.5+.",
      "BLENDER_NOT_FOUND",
    );
  }

  const addonPath = resolve(process.cwd(), "..", "BlenderAgent");
  const args = [
    "--background",
    "--python-expr",
    "import sys, importlib, importlib.util\n" +
      `sys.path.insert(0, r"${resolve(process.cwd(), "..")}")\n` +
      "import BlenderAgent\nBlenderAgent.serve_blocking()\n",
  ];
  headlessProcess = spawn(bin, args, {
    env: { ...process.env, BLENDER_AGENT_ADDON_PATH: addonPath },
    stdio: ["ignore", "pipe", "pipe"],
    detached: false,
  });
  headlessProcess.stderr?.on("data", (chunk) => console.error("[blender]", String(chunk).trimEnd()));

  const timeoutMs = opts?.timeoutMs ?? 30_000;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isBlenderReachable()) return;
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new BlenderBridgeError(
    `Headless Blender did not respond within ${timeoutMs}ms`,
    "BLENDER_TIMEOUT",
  );
}

/** Folder holding BlenderAgent/, when running from a checkout. */
function repoRoot(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [process.env.BLENDER_AGENT_REPO, resolve(here, "..", "..")];
  return candidates.find((c) => c && existsSync(join(c, "BlenderAgent", "__init__.py"))) ?? null;
}

/**
 * Runs inside a Blender we spawned. An explicit BLENDER_AGENT_REPO replaces the
 * installed addon so a stale install can't shadow the checkout.
 */
function guiBootstrap(): string {
  return [
    "import sys, os, addon_utils, bpy",
    "repo = os.environ.get('BLENDER_AGENT_REPO')",
    "force = os.environ.get('BLENDER_AGENT_FORCE_REPO') == '1'",
    "ours = lambda name: name == 'BlenderAgent' or name.endswith('.blender_agent')",
    "loaded = [m for name, m in list(sys.modules.items()) if ours(name) and hasattr(m, 'unregister')]",
    "if force:",
    "    for module in loaded:",
    "        module.unregister()",
    "    for name in [n for n in sys.modules if n == 'BlenderAgent' or n.startswith('BlenderAgent.')]:",
    "        del sys.modules[name]",
    "elif not loaded:",
    "    # The extension (dotted name) wins over a leftover plain addon.",
    "    installed = sorted((m.__name__ for m in addon_utils.modules() if ours(m.__name__)), key=lambda n: '.' not in n)",
    "    for name in installed[:1]:",
    "        try:",
    "            bpy.ops.preferences.addon_enable(module=name)",
    "        except Exception as exc:",
    "            print('BlenderAgent could not be enabled:', exc)",
    "    loaded = [sys.modules[name] for name in installed[:1] if name in sys.modules]",
    "if force or (repo and not loaded):",
    "    sys.path.insert(0, repo)",
    "    try:",
    "        import BlenderAgent",
    "        BlenderAgent.register()",
    "    except Exception as exc:",
    "        print('BlenderAgent bootstrap failed:', exc)",
  ].join("\n");
}

export interface LaunchOptions {
  timeoutMs?: number;
  blendFile?: string;
  newInstance?: boolean;
  maximized?: boolean;
}

export interface LaunchResult {
  alreadyRunning: boolean;
  instance: BlenderInstance;
  binary?: string;
  warnings: string[];
}

/**
 * Give the session a Blender with a window. Reuses an open one unless
 * `newInstance`; a headless Blender never counts as open, because edits there
 * are invisible to the user.
 */
export async function launchBlenderGui(opts: LaunchOptions = {}): Promise<LaunchResult> {
  const warnings: string[] = [];
  const running = await findInstances();
  const windows = running.filter((i) => !i.background);
  const wantedFile = opts.blendFile ? resolve(opts.blendFile) : null;

  if (windows.length > 0 && !opts.newInstance) {
    const withFile = windows.find((i) => wantedFile && i.file && resolve(i.file) === wantedFile);
    const current = windows.find((i) => i.port === target?.port);
    const reuse = withFile ?? current ?? preferredInstance(windows, DEFAULT_PORT) ?? windows[0];
    selectInstance(reuse);
    if (wantedFile && !withFile) {
      warnings.push(
        `${opts.blendFile} was NOT opened: this Blender already has ${reuse.file ?? "an unsaved scene"}. Use file_open here, or newInstance=true.`,
      );
    }
    if (windows.length > 1) warnings.push(`${windows.length} Blender windows are open; using ${describe(reuse)}`);
    return { alreadyRunning: true, instance: reuse, warnings };
  }

  if (wantedFile && !existsSync(wantedFile)) {
    throw new BlenderBridgeError(`No such .blend file: ${wantedFile}`, "INVALID_INPUT");
  }
  const config = await readConfig();
  const bin = findBlenderBinary(config.blenderBin);
  if (!bin) {
    throw new BlenderBridgeError(
      "No Blender executable found. Point to it with blender_config blenderBin, or set BLENDER_BIN. Needs 4.5+.",
      "BLENDER_NOT_FOUND",
    );
  }

  const repo = repoRoot();
  const launchId = randomUUID();
  const args: string[] = [];
  if (opts.maximized ?? config.launchMaximized ?? true) args.push("--window-maximized");
  if (wantedFile) args.push(wantedFile);
  args.push("--python-expr", guiBootstrap());
  const child = spawn(bin, args, {
    env: {
      ...process.env,
      ...(repo ? { BLENDER_AGENT_REPO: repo } : {}),
      BLENDER_AGENT_FORCE_REPO: repo && repo === process.env.BLENDER_AGENT_REPO ? "1" : "0",
      BLENDER_AGENT_PORT: String(DEFAULT_PORT),
      BLENDER_AGENT_LAUNCH_ID: launchId,
    },
    stdio: "ignore",
    detached: true,
  });
  let exit: string | null = null;
  child.once("error", (err) => (exit = err.message));
  child.once("exit", (code) => (exit = `exit code ${code}`));
  child.unref();

  const knownPorts = new Set(running.map((i) => i.port));
  const timeoutMs = opts.timeoutMs ?? 60_000;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const mine = (await findInstances()).find(
      (i) => i.launchId === launchId || (i.outdatedAddon && !knownPorts.has(i.port)),
    );
    if (mine) {
      selectInstance(mine);
      if (mine.outdatedAddon) warnings.push("the installed BlenderAgent addon is outdated; reinstall it");
      const headless = running.filter((i) => i.background);
      if (headless.length > 0) warnings.push(`a headless Blender is also running: ${headless.map(describe).join(", ")}`);
      return { alreadyRunning: false, instance: mine, binary: bin, warnings };
    }
    if (exit) throw new BlenderBridgeError(`Blender closed while starting (${exit})`, "BLENDER_LAUNCH_FAILED");
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new BlenderBridgeError(
    `Blender (pid ${child.pid}) opened but its addon did not answer within ${timeoutMs}ms`,
    "BLENDER_TIMEOUT",
  );
}

/** Wait for a quitting Blender to exit, so a relaunch can't race it. */
export async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(pid)) return true;
    await new Promise((r) => setTimeout(r, 150));
  }
  return !isProcessAlive(pid);
}

export function forgetTarget(): void {
  target = null;
}

export async function shutdownHeadlessBlender(): Promise<void> {
  if (!headlessProcess) return;
  try {
    await blenderPost("/server/shutdown", {});
  } catch {
    // ignore
  }
  try {
    headlessProcess.kill();
  } catch {
    // ignore
  }
  headlessProcess = null;
}
