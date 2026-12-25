/* global window, document, MutationObserver */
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

// Offline fixtures only: all requests are fulfilled locally or aborted.
const directory = path.join(ROOT, ".workbench/optimizations");
fs.mkdirSync(directory, { recursive: true });
const gameData = loadOfflineClientData();
const runtime = await loadRuntimeScript();
const scanHelperScript = await bundleEsmSnippet(
  `
  export { LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES } from "./src/core/config.js";
  export { createCombatWorkerPool } from "./src/engine/combat-worker-pool.js";
  export { createCurveEngine } from "./src/engine/curve-engine.js";
  export { createCombatRunner } from "./src/engine/combat-runner.js";
  export { buildMaxEnhancementByItem } from "./src/game/character-snapshot.js";
  export { createFingerprintTracker } from "./src/game/fingerprint.js";
  export { createStateReader } from "./src/game/state-reader.js";
  export {
    createAutomationRoomFromEntry,
    createCalculationRunSnapshot,
    scanExperienceLevels
  } from "./src/features/automation-solver.js";
  `,
  "MwiBrowserOptimizationHelpers"
);
const html = fs.readFileSync(path.join(ROOT, "tools/harness/calculator.html"), "utf8");
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});
const reports = [];
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 1000 } });
    const page = await context.newPage(),
      errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.hostname !== "optimization.fixture.invalid") return route.abort();
      if (url.pathname === "/runtime.js") return route.fulfill({ contentType: "text/javascript", body: runtime });
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: html });
      return route.abort();
    });
    await page.addInitScript((value) => localStorage.setItem("initClientData", JSON.stringify(value)), gameData);
    await page.goto("https://optimization.fixture.invalid/");
    const goals = page.locator("#mwi-labyrinth-calc-experience-goals");
    await goals.waitFor({ state: "visible" });
    await page.waitForFunction(
      () => !document.querySelector(".mwi-labyrinth-calc-clear-rate-control__button")?.disabled
    );
    const full = goals.getByRole("checkbox", { name: "完整扫描", exact: true });
    assert.equal(await goals.locator("[data-experience-scan-note]").count(), 0);
    await full.check();
    assert.match(await full.getAttribute("title"), /全部等级/);
    await page.reload();
    await goals.waitFor({ state: "visible" });
    assert.equal(await full.isChecked(), true);
    await full.uncheck();
    assert.match(await full.getAttribute("title"), /可能漏掉/);

    // A real storage exception must leave the draft visible and offer a working retry.
    await page.evaluate(() => {
      window.optimizationSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.includes("experience-targets")) throw new DOMException("fixture quota", "QuotaExceededError");
        return window.optimizationSetItem.call(this, key, value);
      };
    });
    const milk = goals.locator('input[data-skill="milking"]');
    await milk.fill("91.7");
    const warning = goals.locator("[data-experience-save-error]");
    assert.equal(await warning.isVisible(), true);
    assert.equal(await milk.inputValue(), "91.7");
    await goals.screenshot({ path: path.join(directory, `save-error-${width}.png`) });
    await page.evaluate(() => {
      Storage.prototype.setItem = window.optimizationSetItem;
    });
    await warning.getByRole("button", { name: "重试保存" }).click();
    assert.equal(await warning.isVisible(), false);
    await page.reload();
    await goals.waitFor({ state: "visible" });
    assert.equal(await milk.inputValue(), "91.7");
    await goals.screenshot({ path: path.join(directory, `goals-${width}.png`) });
    const overflowing = await goals.evaluate((host) => {
      const box = host.getBoundingClientRect();
      return [...host.querySelectorAll("input,button,label,p")]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width && (r.left < box.left - 1 || r.right > box.right + 1);
        })
        .map((el) => el.outerHTML);
    });
    assert.deepEqual(overflowing, []);

    // Use the real worker pool and cache with a bounded range to verify both modes share samples.
    await page.addScriptTag({ content: scanHelperScript });
    const scans = await page.evaluate(async () => {
      const H = window.MwiBrowserOptimizationHelpers;
      const stateReader = H.createStateReader({ doc: document, win: window });
      const fingerprintTracker = H.createFingerprintTracker({
        getCachedInitClientDataRaw: () => stateReader.getCachedInitClientDataRaw()
      });
      let requests = 0;
      const workerBlobUrls = [];
      const workerPool = H.createCombatWorkerPool({
        win: window,
        stateReader,
        getIdentity: () => "1001",
        workerFactory: (workerBuffer) => {
          const url = URL.createObjectURL(new Blob([workerBuffer], { type: "text/javascript" }));
          workerBlobUrls.push(url);
          const worker = new window.Worker(url);
          const origPost = worker.postMessage.bind(worker);
          worker.postMessage = (message, ...args) => {
            if (message?.type === "run") requests += 1;
            else if (message?.type === "runBatch") requests += Array.isArray(message.jobs) ? message.jobs.length : 1;
            return origPost(message, ...args);
          };
          return worker;
        }
      });
      const curveEngine = H.createCurveEngine({
        workerPool,
        fingerprintTracker,
        stateReader,
        win: window,
        doc: document,
        getIdentity: () => "1001"
      });
      const combatRunner = H.createCombatRunner({
        curveEngine,
        workerPool,
        fingerprintTracker,
        stateReader
      });
      const initClientData = stateReader.getInitClientData();
      const snapshot = H.createCalculationRunSnapshot(window.fixtureState, { identity: "1001" });
      snapshot.state.characterSkillMap["/skills/combat"].level = 1;
      const maxEnh = H.buildMaxEnhancementByItem(snapshot.state);
      const entry = { ...H.LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES[0], isCombat: true };
      const combatProfile = fingerprintTracker.extractCombatProfile(
        snapshot.state,
        initClientData,
        entry.monsterHrid,
        maxEnh,
        { identity: "1001", labyrinthUpgradeLevels: snapshot.labyrinthUpgradeLevels }
      );
      const evaluateLevel = async (roomLevel) => {
        const room = H.createAutomationRoomFromEntry(entry, roomLevel);
        const result = await combatRunner.evaluateCombatRoom(
          snapshot.state,
          initClientData,
          room,
          maxEnh,
          null,
          1,
          `auto:experience:${entry.key}:${roomLevel}`,
          {
            identity: "1001",
            includePersonalBuffs: false,
            labyrinthUpgradeLevels: snapshot.labyrinthUpgradeLevels,
            profile: combatProfile,
            parallel: true,
            priority: 1
          }
        );
        return { clearChance: result?.clearChance, experiencePerHour: result?.experiencePerHour, result };
      };
      try {
        const quick = await H.scanExperienceLevels({
          minLevel: 1,
          maxLevel: 11,
          target: 1e20,
          tailLevels: 5,
          evaluate: evaluateLevel
        });
        const quickRequests = requests;
        const fullRes = await H.scanExperienceLevels({
          minLevel: 1,
          maxLevel: 11,
          target: 1e20,
          tailLevels: null,
          evaluate: evaluateLevel
        });
        const totalRequests = requests;
        await H.scanExperienceLevels({
          minLevel: 1,
          maxLevel: 11,
          target: 1e20,
          tailLevels: null,
          evaluate: evaluateLevel
        });
        return {
          quickTo: quick.maxLevel,
          fullTo: fullRes.maxLevel,
          quickRequests,
          totalRequests,
          repeatRequests: requests - totalRequests
        };
      } finally {
        curveEngine.dispose();
        workerPool.dispose();
        for (const url of workerBlobUrls) URL.revokeObjectURL(url);
        stateReader.destroy();
      }
    });
    assert.equal(scans.quickTo, 6);
    assert.equal(scans.fullTo, 11);
    assert.equal(scans.quickRequests, 6);
    assert.equal(scans.totalRequests, 11);
    assert.equal(scans.repeatRequests, 0);

    // Unrelated page changes and polling outside the labyrinth should do no panel work.
    const idle = await page.evaluate(async () => {
      const native = document.querySelector('[class*="LabyrinthPanel_labyrinthPanel"]');
      const planner = document.getElementById("mwi-labyrinth-planner");
      const ancestor = native.parentElement;
      ancestor.hidden = true;
      window.__mwiLabyrinthAssistant.refresh();
      await new Promise((resolve) => {
        setTimeout(resolve, 350);
      });
      let mutations = 0;
      const observer = new MutationObserver(() => {
        mutations += 1;
      });
      observer.observe(planner, { attributes: true, childList: true, subtree: true });
      const outside = document.createElement("div");
      document.body.append(outside);
      for (let i = 0; i < 30; i++) {
        outside.textContent = `unrelated ${i}`;
        await new Promise((resolve) => {
          setTimeout(resolve, 50);
        });
      }
      outside.remove();
      const hiddenMutations = mutations;
      observer.disconnect();
      ancestor.hidden = false;
      window.__mwiLabyrinthAssistant.refresh();
      await new Promise((resolve) => {
        setTimeout(resolve, 350);
      });
      return { hiddenMutations, reopenedVisible: Boolean(planner && !planner.hidden) };
    });
    assert.equal(idle.hiddenMutations, 0);
    assert.equal(idle.reopenedVisible, true);

    // Native shop inline token bar (#mwi-labyrinth-token-bar) mounts only when the shop tab is visible and reuses DOM.
    const tokens = await page.evaluate(async () => {
      const native = document.querySelector('[class*="LabyrinthPanel_labyrinthPanel"]');
      const closedPresent = Boolean(document.getElementById("mwi-labyrinth-token-bar"));
      const shop = document.createElement("div");
      shop.className = "LabyrinthPanel_labyrinthShopTab_optimization";
      shop.innerHTML =
        '<div class="LabyrinthPanel_buyableGrid_optimization"><div class="LabyrinthPanel_upgrade_optimization"><div class="LabyrinthPanel_name_optimization">入场冷却</div><div class="LabyrinthPanel_iconContainer_optimization"><svg><use href="#labyrinth_cooldown"/></svg></div><div class="LabyrinthPanel_price_optimization">800</div></div></div>';
      native.append(shop);
      window.__mwiLabyrinthAssistant.refresh();
      await new Promise((resolve) => {
        setTimeout(resolve, 150);
      });
      const barAfterOpen = document.getElementById("mwi-labyrinth-token-bar");
      const ctrlAfterOpen = shop.querySelector(".mwi-labyrinth-calc-token-ctrl");
      for (let i = 0; i < 10; i++) window.__mwiLabyrinthAssistant.refresh();
      const sameBarNode = document.getElementById("mwi-labyrinth-token-bar") === barAfterOpen;
      const sameCtrlNode = shop.querySelector(".mwi-labyrinth-calc-token-ctrl") === ctrlAfterOpen;
      const visible =
        Boolean(barAfterOpen && barAfterOpen.getClientRects().length > 0) &&
        shop.querySelectorAll(".mwi-labyrinth-calc-token-ctrl").length === 1;
      shop.remove();
      window.__mwiLabyrinthAssistant.refresh();
      const removedOnClose = !document.getElementById("mwi-labyrinth-token-bar");
      return { closedPresent, sameBarNode, sameCtrlNode, visible, removedOnClose };
    });
    assert.equal(tokens.closedPresent, false);
    assert.equal(tokens.sameBarNode, true);
    assert.equal(tokens.sameCtrlNode, true);
    assert.equal(tokens.visible, true);
    assert.equal(tokens.removedOnClose, true);
    assert.deepEqual(errors, []);
    reports.push({ width, scans, idle, tokens, errors });
    await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
    await context.close();
  }
} finally {
  await browser.close();
}
fs.writeFileSync(path.join(directory, "browser-results.json"), JSON.stringify(reports, null, 2));
console.log(JSON.stringify(reports));
