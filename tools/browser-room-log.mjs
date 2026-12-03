/* global document, window, MwiLabyrinthCalculator, MwiLabyrinthTheme, MwiLabyrinthCombatExperience */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import sources from "./runtime-sources.mjs";
import { ROOT } from "./project.mjs";
// Offline fixture only: all requests are fulfilled locally; no real game or telemetry calls.
const code = sources
  .filter((file) => file.startsWith("src/calculator/") || file.startsWith("src/vendor/") || file === "src/ui/theme.js")
  .map((file) => fs.readFileSync(path.join(ROOT, file), "utf8"))
  .join("\n");
const html =
  '<!doctype html><meta charset="utf-8"><style>body{background:#191c2e}</style><script src="/fixture.js"></script>';
const output = path.join(ROOT, ".workbench/room-log");
fs.mkdirSync(output, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.MWI_TEST_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
});
try {
  for (const width of [1440, 390, 320]) {
    for (const language of ["zh", "en"]) {
      const page = await browser.newPage({ viewport: { width, height: 900 } });
      const errors = [];
      page.on("pageerror", (error) => errors.push(error.message));
      await page.route("**/*", (route) =>
        route.fulfill({
          contentType: route.request().url().endsWith("/fixture.js") ? "application/javascript" : "text/html",
          body: route.request().url().endsWith("/fixture.js") ? code : html
        })
      );
      await page.goto("https://room-log.fixture.invalid/");
      async function open() {
        await page.evaluate((lang) => {
          localStorage.setItem("i18nextLng", lang);
          window.ctx = MwiLabyrinthCalculator.create({ start: false, identity: "fixture" }).context;
          // The shipped UI currently prefers Chinese; exercise both translation tables explicitly.
          window.ctx.getUiLanguage = () => lang;
          window.ctx.ensureStyle();
          MwiLabyrinthTheme.install(document);
          window.ctx.initializeRoomLogState();
          window.ctx.setRoomLogPanelOpen(true);
        }, language);
      }
      await open();
      await page.evaluate(() => {
        const ctx = window.ctx;
        const state = {
          characterLabyrinth: {
            startedAt: "run",
            currentFloor: 1,
            pathData: [{ x: 0, y: 0 }],
            roomData: [
              [
                {
                  roomType: ctx.LABYRINTH_COMBAT_ROOM_TYPE,
                  monsterHrid: "/monsters/shadow_archer",
                  recommendedLevel: 100
                }
              ]
            ]
          },
          labyrinthBattleMonsters: [{}],
          characterSkillMap: new Map(
            MwiLabyrinthCombatExperience.skills.map((skill) => [`/skills/${skill}`, { experience: 1000 }])
          )
        };
        ctx.getGameState = () => state;
        ctx.syncRoomLogSessionState(state);
        state.characterSkillMap.get("/skills/stamina").experience += 125;
        state.characterSkillMap.get("/skills/melee").experience += 1000;
        ctx.syncRoomLogSessionState(state);
        state.characterSkillMap.get("/skills/defense").experience += 25;
        state.labyrinthBattleMonsters = [];
        ctx.syncRoomLogSessionState(state);
        ctx.roomLogSessions.push(
          ctx.sanitizeRoomLogSession({
            id: "legacy",
            mode: "combat",
            skillName: "旧战斗 / Previous battle",
            completed: true,
            startedAt: Date.now() - 15000,
            endedAt: Date.now(),
            totalExperience: 0
          })
        );
        ctx.roomLogSessions.push(
          ctx.sanitizeRoomLogSession({
            id: "life",
            mode: "skilling",
            skillName: "挤奶 / Milking",
            completed: true,
            startedAt: Date.now() - 20000,
            endedAt: Date.now(),
            totalExperience: 5750,
            actions: [{ counter: 1, text: "100%", outcome: "success" }]
          })
        );
        ctx.persistRoomLogStorage();
        ctx.renderRoomLogPanel();
      });
      const log = page.locator("#mwi-labyrinth-calc-room-log-floating");
      for (const reload of [false, true]) {
        if (reload) {
          await page.reload();
          await open();
        }
        const text = await log.innerText();
        assert.match(text, language === "zh" ? /经验 1150/ : /EXP 1150/);
        assert.match(text, language === "zh" ? /经验 未记录/ : /EXP Not recorded/);
        assert.match(text, language === "zh" ? /经验 5750/ : /EXP 5750/);
        assert.match(text, /100%/);
        assert.equal(await log.locator("details, summary").count(), 0);
        assert.ok(await log.evaluate((node) => node.scrollWidth <= node.clientWidth + 1));
        const bounds = await log.boundingBox();
        assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= width + 1);
      }
      await log.screenshot({ path: path.join(output, `${language}-${width}.png`) });
      assert.deepEqual(errors, []);
      await page.close();
      console.log(`通过房间日志 ${language} ${width}px：经验结算、旧记录、生活房、刷新、无折叠/溢出`);
    }
  }
} finally {
  await browser.close();
}
