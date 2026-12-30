import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineConfig } from "vitest/config";

const testPort = process.env.BLENDER_TEST_PORT ?? "9897";
const home = join(tmpdir(), `blender-agent-test-${testPort}`);
const profile = join(home, "blender-profile");
// Blender silently falls back to the real profile when this folder is missing.
mkdirSync(profile, { recursive: true });

export default defineConfig({
  test: {
    // Own port, home folder and Blender profile: the suite deletes scenes, so it
    // must never reach a Blender the developer has open, nor load or change
    // what they have installed.
    env: {
      BLENDER_PORT: testPort,
      BLENDER_AGENT_PIN_PORT: "1",
      BLENDER_AGENT_ALLOW_EXEC_PYTHON: "0",
      BLENDER_AGENT_HOME: home,
      BLENDER_USER_RESOURCES: profile,
    },
    globals: false,
    testTimeout: 120_000,
    hookTimeout: 60_000,
    pool: "forks",
    poolOptions: {
      forks: {
        singleFork: true,
      },
    },
    include: ["test/**/*.test.ts"],
  },
});
