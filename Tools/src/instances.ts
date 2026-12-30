/**
 * Discovery of running Blenders.
 *
 * Every addon writes `~/.blender-agent/instances/<pid>.json`. Files are only a
 * hint: an instance counts as alive when `/server/ping` answers with that pid.
 */

import { existsSync, readdirSync } from "node:fs";
import { mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir, platform } from "node:os";
import { join, resolve } from "node:path";
import { z } from "zod";

/** Bump with PROTOCOL_VERSION in BlenderAgent/server.py when the HTTP contract breaks. */
export const PROTOCOL_VERSION = 1;

const instanceSchema = z.object({
  pid: z.number(),
  port: z.number(),
  background: z.boolean(),
  version: z.string().optional(),
  addonVersion: z.string().optional(),
  protocolVersion: z.number().optional(),
  launchId: z.string().nullish(),
  startedAt: z.number().optional(),
  file: z.string().nullish(),
  unsaved: z.boolean().optional(),
  busyWith: z.string().nullish(),
  busySecs: z.number().optional(),
  lastTickSecs: z.number().optional(),
  responsive: z.boolean().optional(),
});

export type BlenderInstance = z.infer<typeof instanceSchema> & {
  /** Addon from before 0.2: no identity and no token. */
  outdatedAddon?: boolean;
};

const configSchema = z
  .object({
    blenderBin: z.string().optional(),
    launchMaximized: z.boolean().optional(),
  })
  .passthrough();

export type AgentConfig = z.infer<typeof configSchema>;

export function homeDir(): string {
  return process.env.BLENDER_AGENT_HOME ?? join(homedir(), ".blender-agent");
}

export async function readConfig(): Promise<AgentConfig> {
  try {
    const raw: unknown = JSON.parse(await readFile(join(homeDir(), "config.json"), "utf8"));
    const parsed = configSchema.safeParse(raw);
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

export async function writeConfig(patch: AgentConfig): Promise<AgentConfig> {
  const merged = { ...(await readConfig()), ...patch };
  await mkdir(homeDir(), { recursive: true });
  const path = join(homeDir(), "config.json");
  const tmp = `${path}.${process.pid}.tmp`;
  await writeFile(tmp, JSON.stringify(merged, null, 2), "utf8");
  await rename(tmp, path);
  return merged;
}

/**
 * The secret of the Blender listening on `port`. The addon writes it to a file
 * only this user can read. BLENDER_AGENT_TOKEN replaces it when the two sides
 * do not share a home folder (containers, tunnels).
 */
export async function tokenFor(port: number): Promise<string | null> {
  if (process.env.BLENDER_AGENT_TOKEN) return process.env.BLENDER_AGENT_TOKEN;
  const folder = join(homeDir(), "instances");
  const entrySchema = z.object({ pid: z.number(), port: z.number(), token: z.string(), startedAt: z.number() });
  let best: z.infer<typeof entrySchema> | null = null;
  for (const file of await readdir(folder).catch(() => [])) {
    if (!file.endsWith(".json")) continue;
    try {
      const entry = entrySchema.parse(JSON.parse(await readFile(join(folder, file), "utf8")));
      if (entry.port !== port || !isProcessAlive(entry.pid)) continue;
      if (!best || entry.startedAt > best.startedAt) best = entry;
    } catch {
      // half-written, or from an addon without tokens
    }
  }
  return best?.token ?? null;
}

export async function authHeaders(port: number): Promise<Record<string, string>> {
  const token = await tokenFor(port);
  return token ? { "X-Blender-Agent-Token": token } : {};
}

async function getJson(url: string, timeoutMs: number, headers: Record<string, string> = {}): Promise<{ status: number; body: unknown } | null> {
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    return { status: res.status, body: await res.json() };
  } catch {
    return null;
  }
}

/** Identify whatever answers on `port`, or null when it is not a BlenderAgent. */
export async function pingPort(host: string, port: number): Promise<BlenderInstance | null> {
  const base = `http://${host}:${port}`;
  const ping = await getJson(`${base}/server/ping`, 1500, await authHeaders(port));
  if (!ping) return null;
  const parsed = z.object({ data: instanceSchema }).safeParse(ping.body);
  if (parsed.success) return parsed.data.data;

  const status = await getJson(`${base}/server/status`, 1500);
  const legacy = z
    .object({ data: z.object({ mode: z.literal("blender-agent"), version: z.string() }) })
    .safeParse(status?.body);
  if (!legacy.success) return null;
  return { pid: 0, port, background: false, version: legacy.data.data.version, outdatedAddon: true };
}

/** Every reachable Blender: the default port plus the registry. Prunes dead entries. */
export async function listInstances(host: string, defaultPort: number): Promise<BlenderInstance[]> {
  const folder = join(homeDir(), "instances");
  let files: string[] = [];
  try {
    files = (await readdir(folder)).filter((f) => f.endsWith(".json"));
  } catch {
    // no Blender ever registered on this machine
  }
  const registered = await Promise.all(
    files.map(async (file) => {
      const path = join(folder, file);
      try {
        const entry = instanceSchema.parse(JSON.parse(await readFile(path, "utf8")));
        const alive = await pingPort(host, entry.port);
        if (alive?.pid === entry.pid) return alive;
        if (!isProcessAlive(entry.pid)) await unlink(path);
      } catch {
        // half-written or already removed
      }
      return null;
    }),
  );
  const byPort = new Map<number, BlenderInstance>();
  for (const found of [await pingPort(host, defaultPort), ...registered]) {
    if (found) byPort.set(found.port, found);
  }
  return [...byPort.values()].sort((a, b) => a.port - b.port);
}

export function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Window beats headless; then the default port; then the most recent. */
export function preferredInstance(all: BlenderInstance[], defaultPort: number): BlenderInstance | null {
  const rank = (i: BlenderInstance): number =>
    (i.background ? 0 : 4) + (i.port === defaultPort ? 2 : 0);
  const sorted = [...all].sort((a, b) => rank(b) - rank(a) || (b.startedAt ?? 0) - (a.startedAt ?? 0));
  return sorted[0] ?? null;
}

function versionedInstalls(root: string, exe: string): string[] {
  try {
    return readdirSync(root)
      .filter((d) => /^blender/i.test(d))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((d) => join(root, d, exe));
  } catch {
    return [];
  }
}

/**
 * Locate the Blender executable.
 *
 * Order: BLENDER_BIN env, `blenderBin` from blender_config, install folders
 * (newest version first), Steam, PATH.
 */
export function findBlenderBinary(configured?: string): string | null {
  for (const explicit of [process.env.BLENDER_BIN, configured]) {
    if (explicit && existsSync(explicit)) return resolve(explicit);
  }
  const os = platform();
  const candidates: string[] = [];
  if (os === "win32") {
    const programFiles = process.env.ProgramFiles ?? "C:\\Program Files";
    const x86 = process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)";
    candidates.push(
      ...versionedInstalls(join(programFiles, "Blender Foundation"), "blender.exe"),
      join(x86, "Steam", "steamapps", "common", "Blender", "blender.exe"),
    );
  } else if (os === "darwin") {
    candidates.push("/Applications/Blender.app/Contents/MacOS/Blender");
  } else {
    candidates.push("/usr/bin/blender", "/usr/local/bin/blender", "/snap/bin/blender", "/opt/blender/blender");
  }
  const exe = os === "win32" ? "blender.exe" : "blender";
  const separator = os === "win32" ? ";" : ":";
  for (const dir of (process.env.PATH ?? "").split(separator)) {
    if (dir) candidates.push(join(dir, exe));
  }
  return candidates.find((c) => existsSync(c)) ?? null;
}
