/** Facts about the published package. */

import { readFileSync } from "node:fs";
import { z } from "zod";

export function packageVersion(): string {
  const raw: unknown = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  return z.object({ version: z.string() }).parse(raw).version;
}
