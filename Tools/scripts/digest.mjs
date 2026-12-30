#!/usr/bin/env node
/**
 * Writes the tool lists in install/context-skill/TOOLS.md from the built server.
 *
 * Each `<!-- tools: a_* b_c -->` marker says which tools go in that spot; tools
 * with a note of their own are listed by hand. With
 * --check nothing is written; it fails when the file is stale, a skill file
 * names a tool that does not exist, an error code is missing from the registry,
 * or the version differs between files.
 */

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { Client, InMemoryTransport } from "@modelcontextprotocol/client";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const skillDir = join(root, "install", "context-skill");
const read = (path) => readFileSync(path, "utf8").replaceAll("\r\n", "\n");
const problems = [];

const { buildServer } = await import("../dist/build-server.js");
const client = new Client({ name: "digest", version: "0" });
const [a, b] = InMemoryTransport.createLinkedPair();
await Promise.all([buildServer().connect(a), client.connect(b)]);
const names = (await client.listTools()).tools.map((t) => t.name);
await client.close();

const placed = new Map(names.map((n) => [n, 0]));
const toRegex = (pattern) => new RegExp(`^${pattern.replaceAll("*", ".*")}$`);
const path = join(skillDir, "TOOLS.md");
const before = read(path);
const after = before
  .replace(/<!-- count -->.*?<!-- \/count -->/, `<!-- count -->${names.length} tools.<!-- /count -->`)
  .replace(/<!-- tools: (.*?) -->\n[\s\S]*?<!-- \/tools -->/g, (_all, patterns) => {
    const lines = patterns.split("|").map((group) => {
      const found = group.trim().split(/\s+/).flatMap((p) => {
        const hits = names.filter((n) => toRegex(p).test(n));
        if (hits.length === 0) problems.push(`TOOLS.md: marker "${p}" matches no tool`);
        return hits;
      });
      for (const n of found) placed.set(n, placed.get(n) + 1);
      return `${found.map((n) => `\`${n}\``).join(", ")}.`;
    });
    return `<!-- tools: ${patterns} -->\n${lines.join("\n\n")}\n<!-- /tools -->`;
  });
const handWritten = after.replace(/<!-- tools: (.*?) -->\n[\s\S]*?<!-- \/tools -->/g, "");
for (const [name, times] of placed) {
  if (times > 1) problems.push(`TOOLS.md: ${name} is in ${times} markers`);
  if (times === 0 && !handWritten.includes(`\`${name}\``)) problems.push(`TOOLS.md: ${name} is missing`);
}

const groups = new Set(names.map((n) => n.split("_")[0]));
for (const file of readdirSync(skillDir).filter((f) => f.endsWith(".md"))) {
  const text = file === "TOOLS.md" ? after : read(join(skillDir, file));
  for (const [, word] of text.matchAll(/`([a-z]+(?:_[a-z0-9]+)+)`/g)) {
    if (groups.has(word.split("_")[0]) && !placed.has(word)) problems.push(`${file}: no tool named ${word}`);
  }
}

const walk = (dir, ext) =>
  readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(ext)).map((f) => read(join(dir, f)));
const python = walk(join(root, "BlenderAgent"), ".py").join("\n");
const typescript = walk(join(root, "Tools", "src"), ".ts").join("\n");
const code = "([A-Z]+(?:_[A-Z]+)+)";
const used = new Set(
  [
    ...python.matchAll(new RegExp(`(?:error_code = |"errorCode": |_reject\\(\\d+, )"${code}"`, "g")),
    ...typescript.matchAll(new RegExp(`errorCode: "${code}"`, "g")),
    ...typescript.matchAll(new RegExp(`new BlenderBridgeError\\([^;]*?"${code}"[^;]*?\\)`, "g")),
  ].map((m) => m[1]),
);
const registry = read(join(root, ".github", "instructions", "mcp-tools.instructions.md"));
const documented = new Set([...registry.matchAll(new RegExp(`^\\| \`${code}\` \\|`, "gm"))].map((m) => m[1]));
for (const c of used) if (!documented.has(c)) problems.push(`error code ${c} is not in the registry`);
for (const c of documented) if (!used.has(c)) problems.push(`registry lists ${c}, which nothing returns`);

const version = JSON.parse(read(join(root, "Tools", "package.json"))).version;
const manifest = read(join(root, "BlenderAgent", "blender_manifest.toml")).match(/^version = "(.+)"$/m)?.[1];
const blInfo = read(join(root, "BlenderAgent", "__init__.py")).match(/"version": \((.+?)\)/)?.[1].replaceAll(", ", ".");
if (manifest !== version) problems.push(`blender_manifest.toml is ${manifest}, package.json is ${version}`);
if (blInfo !== version) problems.push(`bl_info is ${blInfo}, package.json is ${version}`);

if (process.argv.includes("--check")) {
  if (after !== before) problems.push("TOOLS.md is stale: run npm run digest");
} else if (after !== before) {
  writeFileSync(path, after);
}
for (const p of problems) console.error(p);
console.log(`${names.length} tools, version ${version}, ${problems.length} problem(s)`);
process.exit(problems.length ? 1 : 0);
