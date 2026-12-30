#!/usr/bin/env node
/**
 * blender-agent MCP server entry point.
 *
 * Boots the MCP server over stdio.
 * Headless Blender is NOT spawned automatically here — use `ensureBlenderRunning`
 * from blender-bridge.ts in tests/CI.
 */

import { serveStdio } from "@modelcontextprotocol/server/stdio";

import { buildServer } from "./build-server.js";

// Serves both 2025-era clients (initialize) and 2026-07-28 ones (server/discover).
serveStdio(() => buildServer());
