/** Minimal zip writer: same bytes on every OS, no system `zip` or PowerShell. */

import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";

const CRC = Array.from({ length: 256 }, (_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});

function crc32(data) {
  let crc = 0xffffffff;
  for (const byte of data) crc = CRC[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** Files under `root`, without caches and dotfiles, in a stable order. */
export function sourceFiles(root, inside = "") {
  return readdirSync(join(root, inside), { withFileTypes: true })
    .filter((e) => !e.name.startsWith(".") && e.name !== "__pycache__" && !/\.py[co]$/.test(e.name))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
    .flatMap((e) => (e.isDirectory() ? sourceFiles(root, `${inside}${e.name}/`) : [`${inside}${e.name}`]));
}

export function zipFolder(root, topFolder) {
  const body = [];
  const directory = [];
  let offset = 0;
  const files = sourceFiles(root);
  for (const file of files) {
    const name = Buffer.from(`${topFolder}/${file}`, "utf8");
    // A Windows checkout may hold CRLF; the package must not depend on that.
    const raw = readFileSync(join(root, file));
    const isText = /\.(py|toml|md|txt|json)$/.test(file);
    const data = isText ? Buffer.from(raw.toString("latin1").replaceAll("\r\n", "\n"), "latin1") : raw;
    const packed = deflateRawSync(data, { level: 9 });
    const shared = Buffer.alloc(26);
    shared.writeUInt16LE(20, 0); // version needed
    shared.writeUInt16LE(0x0800, 2); // UTF-8 names
    shared.writeUInt16LE(8, 4); // deflate
    shared.writeUInt16LE(0x0021, 8); // 1980-01-01
    shared.writeUInt32LE(crc32(data), 10);
    shared.writeUInt32LE(packed.length, 14);
    shared.writeUInt32LE(data.length, 18);
    shared.writeUInt16LE(name.length, 22);
    body.push(Buffer.from("PK\x03\x04", "latin1"), shared, name, packed);

    const attributes = Buffer.alloc(14);
    attributes.writeUInt32LE((0o100644 << 16) >>> 0, 6);
    attributes.writeUInt32LE(offset, 10);
    directory.push(Buffer.from("PK\x01\x02\x14\x03", "latin1"), shared, attributes, name);
    offset += 30 + name.length + packed.length;
  }
  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", "latin1");
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, index, end]);
}
