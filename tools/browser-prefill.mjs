#!/usr/bin/env node
/* global window, document, HTMLInputElement */
import { chromium } from "playwright";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { CHROME_EXECUTABLE_PATH, loadRuntimeScript } from "./browser-common.mjs";
import { ROOT } from "./project.mjs";

const runtime = await loadRuntimeScript();
fs.mkdirSync(path.join(ROOT, ".workbench"), { recursive: true });
const directory = fs.mkdtempSync(path.join(ROOT, ".workbench/labyrinth-prefill-"));
const results = [];
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});
try {
  for (const width of [320, 900])
    for (const locale of ["zh", "en"]) {
      const context = await browser.newContext({ viewport: { width, height: 900 } });
      await context.route("**/*", (route) =>
        route.request().isNavigationRequest()
          ? route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><meta charset="utf-8"><style>body{background:#111218;color:#ddd;font-family:system-ui;margin:8px}table{width:100%;font-size:12px}td{padding:4px}input[type=number]{width:45px}button{background:#4557a9;color:white;border:0;padding:6px}</style><main class="GamePage_fixture"><div class="LabyrinthPanel_labyrinthPanel_fixture"><div class="LabyrinthPanel_automationSection_fixture"><h3>Automation</h3><table class="LabyrinthPanel_automationTable__fixture"><thead><tr><th>Room</th><th>Loadout</th><th>Skip</th></tr></thead><tbody></tbody></table></div></div></main>`
            })
          : route.abort()
      );
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.goto("https://prefill.fixture.invalid/");
      await page.evaluate(
        ({ locale }) => {
          window.saved = [];
          window.drafts = [];
          window.roomEntries = [];
          window.fixtureState = {
            character: { id: "prefill-fixture" },
            characterLabyrinth: {
              isActive: true,
              startedAt: "run-prefill",
              currentFloor: 1,
              roomData: [[{}]]
            }
          };
          document.querySelector(".GamePage_fixture").__reactFiber$fixture = {
            return: { stateNode: { state: window.fixtureState } }
          };
          document.querySelector(".LabyrinthPanel_labyrinthPanel_fixture").__reactFiber$fixture = {
            stateNode: {
              getSkillingRoomTypes: () => window.roomEntries,
              getCombatRoomTypes: () => []
            }
          };
          localStorage.setItem(
            "mwi-labyrinth:calculator:recommendation-results:v1:character:prefill-fixture",
            JSON.stringify({
              schema: 1,
              owner: "prefill-fixture",
              visible: true,
              basis: "winRate",
              entries: [
                ["milking", { status: "ready", levelDelta: 62, roomLevel: 100, clearChance: 0.65 }],
                ["foraging", { status: "ready", levelDelta: 55, roomLevel: 100, clearChance: 0.65 }],
                ["woodcutting", { status: "ready", levelDelta: 89, roomLevel: 100, clearChance: 0.65 }],
                ["crafting", { status: "pending", message: "计算中..." }],
                ["tailoring", { status: "ready", levelDelta: -1, roomLevel: 100, clearChance: 0.65 }],
                ["cooking", { status: "ready", levelDelta: -13, roomLevel: 100, clearChance: 0.65 }],
                ["brewing", { status: "ready", levelDelta: 87, roomLevel: 100, clearChance: 0.65 }],
                ["alchemy", { status: "ready", levelDelta: 999, roomLevel: 100, clearChance: 0.65 }]
              ]
            })
          );
          window.mount = (key = "milking") => {
            window.roomEntries.push({ key, skillHrid: `/skills/${key}` });
            const row = document.createElement("tr");
            row.innerHTML = `<td>${key}</td><td><select><option>All actions</option></select></td><td><div class="LabyrinthPanel_skipThreshold__fixture"><button>${locale === "zh" ? "编辑" : "Edit"}</button></div></td>`;
            const threshold = row.querySelector("div");
            threshold.querySelector("button").onclick = () => {
              threshold.innerHTML = `<div class="LabyrinthPanel_thresholdInputContainer__fixture"><input type="number" value="70"></div><button>${locale === "zh" ? "保存" : "Save"}</button>`;
              const input = threshold.querySelector("input");
              let tracked = "70",
                draft = "70";
              const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
              // Model the React controlled-input tracker: direct input.value writes
              // update the tracker and suppress onChange; native setter must bypass it.
              Object.defineProperty(input, "value", {
                get: () => descriptor.get.call(input),
                set: (value) => {
                  tracked = String(value);
                  descriptor.set.call(input, value);
                }
              });
              input.addEventListener("input", () => {
                if (tracked !== input.value) {
                  tracked = draft = input.value;
                  window.drafts.push(draft);
                }
              });
              threshold.querySelector("button").onclick = () => window.saved.push(draft);
            };
            document.querySelector("tbody").append(row);
            window.__mwiLabyrinthAssistant?.refresh?.();
            return row;
          };
          window.mount("milking");
          window.mount("foraging");
        },
        { locale }
      );
      await page.addScriptTag({ content: runtime });
      const rows = page.locator("tbody tr");
      const toggle = page.locator(".mwi-labyrinth-calc-prefill-toggle input");
      await toggle.waitFor({ state: "visible" });
      assert.equal(await toggle.count(), 1);
      assert.equal(await toggle.isChecked(), true);
      await toggle.focus();
      await page.keyboard.press("Space");
      assert.equal(await toggle.isChecked(), false);
      await page.evaluate(() => {
        window.mount("woodcutting");
      });
      await rows.last().getByRole("button").click();
      assert.equal(await rows.last().locator("input").inputValue(), "70");
      await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
      await page.addScriptTag({ content: runtime });
      await toggle.waitFor({ state: "visible" });
      assert.equal(await toggle.isChecked(), false);
      await toggle.check();
      const bounds = await page.locator(".mwi-labyrinth-calc-prefill-toggle").boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width);
      await page.screenshot({ path: `${directory}/${locale}-${width}.png`, fullPage: true });

      await rows.nth(0).getByRole("button").click();
      await page.waitForFunction(() => window.drafts.length === 1);
      assert.equal(await rows.nth(0).locator("input").inputValue(), "63");
      assert.equal(await rows.nth(1).locator("input").count(), 0);
      assert.deepEqual(await page.evaluate(() => window.saved), []);
      await rows.nth(0).locator("input").fill("61");
      await page.evaluate(() => {
        document.querySelector(".mwi-labyrinth-calc-auto-recommend-cell").textContent = "+64";
      });
      assert.equal(await rows.nth(0).locator("input").inputValue(), "61");
      await rows.nth(0).getByRole("button").click();
      assert.deepEqual(await page.evaluate(() => window.saved), ["61"]);
      await rows.nth(1).getByRole("button").click();
      await page.waitForFunction(() => window.drafts.includes("56"));
      assert.deepEqual(await page.evaluate(() => window.saved), ["61"]);

      // Invalid/pending, zero, negative, out-of-range cases.
      for (const [key, expected] of [
        ["cheesesmithing", "70"],
        ["crafting", "70"],
        ["tailoring", "0"],
        ["cooking", "-12"],
        ["alchemy", "70"]
      ]) {
        await page.evaluate((roomKey) => window.mount(roomKey), key);
        const row = rows.last();
        await row.getByRole("button").click();
        assert.equal(await row.locator("input").inputValue(), expected);
      }

      // Delay the native editor to exercise the bounded observer and cancellation.
      for (const action of ["wait", "manual", "changed", "removed", "timeout", "off", "dispose"]) {
        await page.evaluate((action) => {
          const row = window.mount("brewing");
          const button = row.querySelector("button");
          const edit = button.onclick;
          button.onclick = () => {
            window.finishEdit = edit;
          };
          button.click();
          if (action === "manual") {
            row.dispatchEvent(new Event("input", { bubbles: true }));
          } else if (action === "changed") {
            row.lastElementChild.textContent = "+89";
          } else if (action === "removed") {
            row.remove();
          } else if (action === "off") {
            document.querySelector(".mwi-labyrinth-calc-prefill-toggle input").click();
          } else if (action === "dispose") {
            window.__mwiLabyrinthAssistant.destroy();
          }
        }, action);
        if (action === "timeout") await page.waitForTimeout(1100);
        await page.evaluate(() => window.finishEdit());
        if (action === "removed") {
          assert.equal(await rows.last().locator("input").inputValue(), "70");
        } else {
          assert.equal(await rows.last().locator("input").inputValue(), action === "wait" ? "88" : "70");
        }
        if (action === "off") await toggle.check();
        if (action === "dispose") {
          await page.addScriptTag({ content: runtime });
          await toggle.waitFor({ state: "visible" });
        }
      }

      await page.evaluate(() => {
        window.__mwiLabyrinthAssistant.destroy();
        window.mount("woodcutting");
      });
      await rows.last().getByRole("button").click();
      assert.equal(await rows.last().locator("input").inputValue(), "70");
      assert.equal(await page.locator(".mwi-labyrinth-calc-prefill-toggle").count(), 0);
      assert.deepEqual(errors, []);
      results.push({ width, locale, passed: true });
      await context.close();
      console.log(`PASS labyrinth-prefill ${locale} ${width}`);
    }
} finally {
  await browser.close();
  fs.writeFileSync(`${directory}/matrix.json`, JSON.stringify(results, null, 2) + "\n");
}
console.log(`Report: ${directory}/matrix.json`);
