#!/usr/bin/env node
/**
 * node scripts/get-blender.mjs 5.2.6 <folder>
 *
 * Downloads an official Blender, checks its SHA-256, unpacks it and prints the
 * path of the executable. Does nothing when it is already there.
 */

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [version, folder] = process.argv.slice(2);
if (!/^\d+\.\d+\.\d+$/.test(version ?? "") || !folder) {
  console.error("usage: get-blender.mjs <x.y.z> <folder>");
  process.exit(64);
}
const [suffix, inside] = {
  linux: ["linux-x64.tar.xz", "blender"],
  win32: ["windows-x64.zip", "blender.exe"],
  darwin: ["macos-arm64.dmg", "Blender.app/Contents/MacOS/Blender"],
}[process.platform];
const file = `blender-${version}-${suffix}`;
const target = resolve(folder);
const top = process.platform === "darwin" ? target : join(target, file.replace(/\.(tar\.xz|zip)$/, ""));
const executable = join(top, inside);

function run(command, args) {
  const res = spawnSync(command, args, { stdio: ["ignore", "ignore", "inherit"] });
  if (res.status !== 0) throw new Error(`${command} ${args.join(" ")} failed: ${res.error ?? res.status}`);
}

async function download(name) {
  const url = `https://download.blender.org/release/Blender${version.replace(/\.\d+$/, "")}/${name}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

if (!existsSync(executable)) {
  mkdirSync(target, { recursive: true });
  const archive = join(target, file);
  if (!existsSync(archive)) writeFileSync(archive, await download(file));
  const sums = (await download(`blender-${version}.sha256`)).toString("utf8");
  const expected = sums.split("\n").find((line) => line.trim().endsWith(` ${file}`))?.split(/\s+/)[0];
  const actual = createHash("sha256").update(readFileSync(archive)).digest("hex");
  if (!expected || actual !== expected) {
    rmSync(archive);
    throw new Error(`${file}: SHA-256 is ${actual}, expected ${expected}`);
  }
  if (process.platform === "darwin") {
    const mount = join(target, "mount");
    run("hdiutil", ["attach", "-nobrowse", "-readonly", "-mountpoint", mount, archive]);
    cpSync(join(mount, "Blender.app"), join(target, "Blender.app"), { recursive: true, verbatimSymlinks: true });
    run("hdiutil", ["detach", mount]);
  } else {
    const tar = process.platform === "win32" ? join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe") : "tar";
    run(tar, ["-xf", archive, "-C", target]);
  }
  rmSync(archive);
}
console.log(executable);
