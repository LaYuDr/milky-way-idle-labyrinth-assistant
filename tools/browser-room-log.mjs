/* global document, window */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { CHROME_EXECUTABLE_PATH, loadRuntimeScript } from "./browser-common.mjs";
import { ROOT } from "./project.mjs";

// Offline fixture only: all requests are fulfilled locally; no real game or telemetry calls.
const runtime = await loadRuntimeScript();
const html = `<!doctype html><meta charset="utf-8"><style>
body{background:#191c2e;color:#eee;font:14px system-ui;margin:16px}
.LabyrinthPanel_roomGrid_fixture{display:grid;grid-template-columns:repeat(2,64px);gap:3px;width:max-content}
.LabyrinthPanel_roomCell_fixture{position:relative;width:64px;height:64px;background:#2c3047}
.LabyrinthPanel_clearedRoom_fixture{background:#484e80}
</style><main class="GamePage_fixture"><div class="LabyrinthPanel_roomGrid_fixture">
  <div class="LabyrinthPanel_roomCell_fixture LabyrinthPanel_clearedRoom_fixture" data-room-x="0" data-room-y="0"></div>
  <div class="LabyrinthPanel_roomCell_fixture" data-room-x="1" data-room-y="0"></div>
  <div class="LabyrinthPanel_roomCell_fixture" data-room-x="0" data-room-y="1"></div>
  <div class="LabyrinthPanel_roomCell_fixture" data-room-x="1" data-room-y="1"></div>
</div></main><script src="/runtime.js"></script>`;
const output = path.join(ROOT, ".workbench/room-log");
fs.mkdirSync(output, { recursive: true });
const COMBAT_SKILLS = ["stamina", "intelligence", "attack", "melee", "defense", "ranged", "magic"];

const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});
try {
  for (const width of [1440, 390, 320]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.route("**/*", (route) =>
      route.fulfill({
        contentType: route.request().url().endsWith("/runtime.js") ? "application/javascript" : "text/html",
        body: route.request().url().endsWith("/runtime.js") ? runtime : html
      })
    );
    await context.addInitScript((skills) => {
      window.addEventListener("DOMContentLoaded", () => {
        const state = (window.fixtureState = {
          character: { id: "fixture" },
          characterLabyrinth: {
            startedAt: "run",
            currentFloor: 1,
            pathData: [{ x: 0, y: 0 }],
            roomData: [
              [
                {
                  roomType: "/labyrinth_room_types/combat",
                  monsterHrid: "/monsters/shadow_archer",
                  recommendedLevel: 100
                },
                {}
              ],
              [{}, {}]
            ]
          },
          labyrinthBattleMonsters: window.sessionStorage.getItem("room-log-battle-done") === "1" ? [] : [{}],
          characterSkillMap: new Map(skills.map((skill) => [`/skills/${skill}`, { experience: 1000 }]))
        });
        document.querySelector(".GamePage_fixture").__reactFiber$fixture = {
          return: { stateNode: { state } }
        };
      });
    }, COMBAT_SKILLS);

    await page.goto("https://room-log.fixture.invalid/");
    await page.locator("#mwi-labyrinth-calc-clear-rate-control").waitFor({ state: "visible" });
    await page.evaluate(() => {
      window.__mwiLabyrinthAssistant.destroy();
      const storageKey = "mwi-labyrinth:calculator:skilling_room_logs_v1:character:fixture";
      const now = Date.now();
      localStorage.setItem(
        storageKey,
        JSON.stringify({
          sessions: [
            {
              id: "legacy",
              mode: "combat",
              skillName: "旧战斗 / Previous battle",
              completed: true,
              startedAt: now - 15000,
              endedAt: now,
              totalExperience: 0,
              experienceRecorded: false
            },
            {
              id: "life",
              mode: "skilling",
              skillName: "挤奶 / Milking",
              completed: true,
              startedAt: now - 20000,
              endedAt: now,
              totalExperience: 5750,
              actions: [{ counter: 1, text: "100%", outcome: "success" }]
            }
          ],
          active: null
        })
      );
    });
    await page.addScriptTag({ content: runtime });
    await page.locator("#mwi-labyrinth-calc-clear-rate-control").waitFor({ state: "visible" });
    await page.evaluate(() => {
      const state = window.fixtureState;
      window.__mwiLabyrinthAssistant.refresh();
      state.characterSkillMap.get("/skills/stamina").experience += 125;
      state.characterSkillMap.get("/skills/melee").experience += 1000;
      window.__mwiLabyrinthAssistant.refresh();
      state.characterSkillMap.get("/skills/defense").experience += 25;
      state.labyrinthBattleMonsters = [];
      window.sessionStorage.setItem("room-log-battle-done", "1");
      window.__mwiLabyrinthAssistant.refresh();
    });

    const log = page.locator("#mwi-labyrinth-calc-room-log-floating");
    for (const reload of [false, true]) {
      if (reload) {
        await page.reload();
        await page.locator("#mwi-labyrinth-calc-clear-rate-control").waitFor({ state: "visible" });
      }
      await page.getByRole("button", { name: "日志", exact: true }).click();
      await log.waitFor({ state: "visible" });
      const text = await log.innerText();
      assert.match(text, /经验 1150/);
      assert.match(text, /经验 未记录/);
      assert.match(text, /经验 5750/);
      assert.match(text, /100%/);
      assert.equal(await log.locator("details, summary").count(), 0);
      assert.ok(await log.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
      const bounds = await log.boundingBox();
      assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
    }
    await log.screenshot({ path: path.join(output, `zh-${width}.png`) });
    await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
    assert.deepEqual(errors, []);
    await context.close();
    console.log(`通过房间日志 ${width}px：经验结算、旧记录、生活房、刷新、无折叠/溢出`);
  }
} finally {
  await browser.close();
}
