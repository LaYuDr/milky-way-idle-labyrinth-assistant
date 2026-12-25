/* global window */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import {
  CHROME_EXECUTABLE_PATH,
  bundleEsmSnippet,
  loadOfflineClientData,
  loadRuntimeScript
} from "./browser-common.mjs";
import { ROOT } from "./project.mjs";

// Offline fixture: real browser Workers/WASM, no game/account/network requests.
await loadRuntimeScript();
const gameData = loadOfflineClientData();
const poolBundle = await bundleEsmSnippet(
  `export { createCombatWorkerPool, prepareMwisimWorkerAssets } from "./src/engine/combat-worker-pool.js";`,
  "MwiBrowserCombatPool"
);
const reference = JSON.parse(fs.readFileSync(path.join(ROOT, "test/fixtures/combat-engine-reference.json"), "utf8"));
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});
const report = [];
try {
  for (const [cores, memory, width, expectedCeiling] of [
    [2, 8, 390, 1],
    [8, 4, 1440, 2],
    [20, 8, 1440, 16]
  ]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.route("**/*", (route) =>
      route.fulfill({ contentType: "text/html", body: "<!doctype html><title>离线并行验证</title>" })
    );
    await page.goto("https://labyrinth.test/");
    await page.addScriptTag({ content: poolBundle });
    const result = await page.evaluate(
      async ({ cores, memory, params, initData }) => {
        let active = 0,
          peak = 0,
          heartbeats = 0;
        const NativeWorker = window.Worker;
        window.Worker = class extends NativeWorker {
          constructor(...args) {
            super(...args);
            this.addEventListener("message", ({ data }) => {
              if (data.type === "result") active--;
            });
          }
          postMessage(message, ...args) {
            if (message.type === "run") peak = Math.max(peak, ++active);
            super.postMessage(message, ...args);
          }
        };
        const fakeWin = {
          navigator: { hardwareConcurrency: cores, deviceMemory: memory },
          crypto: window.crypto,
          performance: window.performance,
          document: window.document,
          localStorage: window.localStorage,
          Worker: window.Worker,
          Blob: window.Blob,
          URL: window.URL,
          setTimeout: window.setTimeout.bind(window),
          clearTimeout: window.clearTimeout.bind(window),
          addEventListener: window.addEventListener.bind(window),
          removeEventListener: window.removeEventListener.bind(window)
        };
        const H = window.MwiBrowserCombatPool;
        const assets = await H.prepareMwisimWorkerAssets({ cryptoObj: window.crypto });
        const pool = H.createCombatWorkerPool({
          win: fakeWin,
          storage: window.localStorage,
          stateReader: {
            getInitClientData: () => initData,
            getCombatGameDataSubset: () => initData
          },
          prepareAssets: async () => assets,
          getIdentity: () => "parallel-fixture"
        });
        const jobs = Array.from({ length: 20 }, (_, i) => ({
          ...params[i % params.length],
          trials: 3000,
          seed: 1700 + i
        }));
        function values(res) {
          const copy = structuredClone(res);
          if (copy.firstRunDebug) delete copy.firstRunDebug.elapsedMs;
          return copy;
        }
        await pool.ensureWorker();
        const serialStart = window.performance.now();
        const serial = [];
        for (const job of jobs) serial.push(values(await pool.runSingle({ ...job, parallel: false })));
        const serialMs = window.performance.now() - serialStart;
        peak = 0;
        const heartbeat = window.setInterval(() => heartbeats++, 20);
        let progress = 0;
        const parallelStart = window.performance.now();
        try {
          const concurrent = await Promise.all(
            jobs.map((job) => pool.runSingle({ ...job, parallel: true }, { add: (n) => (progress += n) }).then(values))
          );
          const parallelMs = window.performance.now() - parallelStart;
          // Force a responsive-policy backoff, then verify real localStorage
          // survives a full navigation below (not merely a new JS context).
          pool.observeResponsiveness(200);
          const savedStartup = pool.getConcurrencyState().limit;
          return {
            savedStartup,
            cores,
            memory,
            ceiling: pool.getParallelism(),
            peak,
            heartbeats,
            progress,
            serialMs: Math.round(serialMs),
            parallelMs: Math.round(parallelMs),
            identical: JSON.stringify(serial) === JSON.stringify(concurrent)
          };
        } finally {
          window.clearInterval(heartbeat);
          pool.dispose();
        }
      },
      { cores, memory, params: reference.cases.slice(0, 8).map((entry) => entry.params), initData: gameData }
    );
    assert.equal(result.identical, true);
    assert.equal(result.ceiling, expectedCeiling);
    assert.equal(result.progress, 60000);
    assert.ok(result.peak <= expectedCeiling);
    assert.ok(result.peak >= Math.min(4, expectedCeiling));
    assert.ok(result.heartbeats > 0);
    await page.reload();
    await page.addScriptTag({ content: poolBundle });
    result.restoredStartup = await page.evaluate(
      ({ cores, memory }) => {
        const pool = window.MwiBrowserCombatPool.createCombatWorkerPool({
          win: {
            navigator: { hardwareConcurrency: cores, deviceMemory: memory },
            localStorage: window.localStorage
          },
          storage: window.localStorage
        });
        const limit = pool.getConcurrencyState().limit;
        pool.dispose();
        return limit;
      },
      { cores, memory }
    );
    assert.equal(result.restoredStartup, result.savedStartup);
    report.push(result);
    console.log(JSON.stringify(result));
    await page.close();
  }
} finally {
  await browser.close();
}
fs.mkdirSync(path.join(ROOT, ".workbench"), { recursive: true });
fs.writeFileSync(path.join(ROOT, ".workbench/combat-parallel-browser.json"), JSON.stringify(report, null, 2) + "\n");
