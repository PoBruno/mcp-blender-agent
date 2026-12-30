#!/usr/bin/env node
/**
 * Build the prepack assets for @pobruno/blender-agent:
 *
 *   1. Tools/assets/BlenderAgent.zip   — built from ../BlenderAgent/
 *   2. Tools/LICENSE                   — copied from the repo root
 *   3. Tools/skill/*.md                — copied from ../install/context-skill/
 *                                         so the install harness can find them
 *                                         via `blender-agent --print-skill-dir`
 *                                         without needing the source repo.
 *
 * The zip holds one BlenderAgent/ folder with blender_manifest.toml inside:
 * Blender installs that as an extension.
 */

import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";

import { zipFolder } from "./zip.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const toolsRoot = resolve(__dirname, "..");
const repoRoot = resolve(toolsRoot, "..");

const addonSource = resolve(repoRoot, "BlenderAgent");
const assetsDir = resolve(toolsRoot, "assets");
const zipPath = resolve(assetsDir, "BlenderAgent.zip");
const licenseSource = resolve(repoRoot, "LICENSE");
const licenseDest = resolve(toolsRoot, "LICENSE");
const skillSource = resolve(repoRoot, "install", "context-skill");
const skillDest = resolve(toolsRoot, "skill");

if (!existsSync(addonSource) || !statSync(addonSource).isDirectory()) {
  console.error(`Addon source not found at ${addonSource}.`);
  process.exit(1);
}

if (!existsSync(resolve(addonSource, "__init__.py"))) {
  console.error(
    `Addon source ${addonSource} does not contain __init__.py — refusing to zip a non-addon folder.`
  );
  process.exit(1);
}

mkdirSync(assetsDir, { recursive: true });
if (existsSync(zipPath)) rmSync(zipPath, { force: true });

writeFileSync(zipPath, zipFolder(addonSource, "BlenderAgent"));

const { size } = statSync(zipPath);
console.log(`Wrote ${zipPath} (${size} bytes).`);

if (existsSync(licenseSource)) {
  copyFileSync(licenseSource, licenseDest);
  console.log(`Copied ${licenseSource} -> ${licenseDest}.`);
} else {
  console.warn(
    `LICENSE not found at ${licenseSource}; the published tarball will be missing one.`
  );
}

if (existsSync(skillSource) && statSync(skillSource).isDirectory()) {
  if (existsSync(skillDest)) rmSync(skillDest, { recursive: true, force: true });
  mkdirSync(skillDest, { recursive: true });
  const files = readdirSync(skillSource).filter((f) => f.endsWith(".md"));
  for (const f of files) {
    copyFileSync(join(skillSource, f), join(skillDest, f));
  }
  console.log(
    `Copied ${files.length} skill files from ${skillSource} -> ${skillDest}.`
  );
} else {
  console.warn(
    `Skill source not found at ${skillSource}; the install harness will need an alternate fetch path.`
  );
}
