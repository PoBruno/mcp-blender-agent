/** The real attack: a page open in the user's browser tries to drive Blender. */

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { blenderPost, startBlender, stopBlender } from "../bootstrap.js";

function findBrowser(): string | null {
  const candidates = [
    process.env.CHROME_BIN,
    `${process.env.ProgramFiles}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env["ProgramFiles(x86)"]}\\Microsoft\\Edge\\Application\\msedge.exe`,
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ];
  return candidates.find((c) => c && existsSync(c)) ?? null;
}

const browser = findBrowser();

const listen = async (server: Server): Promise<number> => {
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  return (server.address() as AddressInfo).port;
};

describe.skipIf(!browser)("a web page cannot drive Blender", () => {
  const profile = mkdtempSync(join(tmpdir(), "blender-agent-browser-"));
  const seen: string[] = [];
  let page: Server;
  let decoy: Server;

  beforeAll(async () => {
    await startBlender();
  }, 90_000);

  afterAll(async () => {
    page?.close();
    decoy?.close();
    await stopBlender();
    try {
      rmSync(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
    } catch (err) {
      // Windows can hold the profile for a while after the browser is gone.
      console.error(`left behind ${profile}:`, err);
    }
  });

  it("no request from another origin creates an object", async () => {
    // Same page, same requests, no defence: proves the browser really sends them.
    decoy = createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      res.end("{}");
    });
    const targets = [await listen(decoy), Number(process.env.BLENDER_PORT)];
    let finished: () => void = () => undefined;
    const done = new Promise<void>((resolve) => (finished = resolve));
    page = createServer((req, res) => {
      if (req.url === "/done") finished();
      res.setHeader("Content-Type", "text/html");
      res.end(`<iframe name="sink"></iframe><script>(async () => {
        const body = JSON.stringify({ type: "CUBE", name: "FromBrowser" });
        for (const port of ${JSON.stringify(targets)}) {
          const url = "http://127.0.0.1:" + port + "/object/create";
          const post = (o) => fetch(url, { method: "POST", body, ...o }).catch(() => 0);
          await post({ mode: "no-cors" });
          await post({ headers: { "Content-Type": "application/json" } });
          await post({ mode: "no-cors", body: new Blob([body]) });
          const form = document.createElement("form");
          Object.assign(form, { action: url, method: "POST", enctype: "text/plain", target: "sink" });
          const field = document.createElement("input");
          Object.assign(field, { name: body.slice(0, -1) + ',"x":"', value: '"}' });
          form.append(field); document.body.append(form); form.submit();
          await new Promise((r) => setTimeout(r, 500));
        }
        await fetch("/done");
      })()</script>`);
    });
    const url = `http://127.0.0.1:${await listen(page)}/`;
    const chrome = spawn(
      browser ?? "",
      ["--headless=new", "--disable-gpu", "--no-first-run", "--no-sandbox", `--user-data-dir=${profile}`, url],
      { stdio: "ignore" },
    );
    try {
      await done;
    } finally {
      if (process.platform === "win32") spawnSync("taskkill", ["/pid", String(chrome.pid), "/T", "/F"]);
      else chrome.kill();
    }
    expect(seen.filter((r) => r === "POST /object/create").length).toBeGreaterThanOrEqual(3);
    const list = await blenderPost("/object/list", {});
    expect(list.ok).toBe(true);
    expect(JSON.stringify(list.data)).not.toContain("FromBrowser");
  }, 60_000);
});
