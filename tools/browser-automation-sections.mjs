/* global window, document, getComputedStyle */
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { CHROME_EXECUTABLE_PATH, loadRuntimeScript } from "./browser-common.mjs";

const runtime = await loadRuntimeScript();
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});
try {
  for (const [name, width, sectionMax] of [
    ["1200", 1200, "920px"],
    ["448", 900, "448px"],
    ["390", 390, "100%"]
  ]) {
    const html = `<!doctype html><meta charset="utf-8"><style>body{background:#121318;color:#eee;font:14px system-ui;margin:16px}section{max-width:${sectionMax};margin:auto}table{width:100%;border-collapse:collapse}td,th{padding:6px 4px;text-align:left}</style><main class="GamePage_fixture"><div class="LabyrinthPanel_labyrinthPanel_fixture"><section class="LabyrinthPanel_automationSection_fixture"><div id="single">单房间设置<br>每房间最多尝试次数：20</div><table class="LabyrinthPanel_automationTable_fixture"><thead><tr><th>房间类型</th><th>配装</th><th>跳过如果高出等级</th></tr></thead><tbody><tr><td>挤奶</td><td>所有行动</td><td>≥ 80</td></tr><tr><td>暗影弓手</td><td>近战</td><td>≥ 3</td></tr></tbody></table></section></div></main>`;
    const context = await browser.newContext({ viewport: { width, height: 1000 } });
    await context.route("**/*", (route) =>
      route.request().isNavigationRequest()
        ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html })
        : route.abort()
    );
    const page = await context.newPage();
    await page.goto("https://www.milkywayidle.com/automation-sections");
    await page.evaluate(() => {
      window.fixtureState = {
        character: { id: "sections-fixture" },
        characterLabyrinth: {
          isActive: true,
          startedAt: "run-sections",
          currentFloor: 1,
          roomData: [[{}]]
        }
      };
      document.querySelector(".GamePage_fixture").__reactFiber$fixture = {
        return: { stateNode: { state: window.fixtureState } }
      };
      document.querySelector(".LabyrinthPanel_labyrinthPanel_fixture").__reactFiber$fixture = {
        stateNode: {
          getSkillingRoomTypes: () => [{ key: "milking", skillHrid: "/skills/milking" }],
          getCombatRoomTypes: () => [{ key: "shadow_archer", monsterHrid: "/monsters/shadow_archer" }]
        }
      };
      localStorage.setItem(
        "mwi-labyrinth:calculator:recommendation-results:v1:character:sections-fixture",
        JSON.stringify({
          schema: 1,
          owner: "sections-fixture",
          visible: true,
          basis: "winRate",
          entries: [
            ["milking", { status: "ready", levelDelta: 80, roomLevel: 180, clearChance: 0.72 }],
            ["shadow_archer", { status: "ready", levelDelta: 2, roomLevel: 102, clearChance: 0.71 }]
          ]
        })
      );
    });
    await page.addScriptTag({ content: runtime });
    await page.locator("#mwi-labyrinth-calc-auto-estimate-control").waitFor({ state: "visible" });
    await page.evaluate(() => {
      const milk = document.querySelector('#mwi-labyrinth-calc-experience-goals input[data-skill="milking"]');
      if (milk) milk.value = "120";
    });
    assert.equal(
      await page.evaluate(
        () =>
          document
            .querySelector("#single")
            .compareDocumentPosition(document.querySelector("#mwi-labyrinth-calc-auto-estimate-control")) & 4
      ),
      4
    );
    assert.equal(
      await page.evaluate(
        () =>
          document
            .querySelector("#mwi-labyrinth-calc-auto-estimate-control")
            .compareDocumentPosition(document.querySelector(".mwi-labyrinth-calc-prefill-toggle")) & 4
      ),
      4,
      "预填开关应紧贴表格上方，位于房间推荐之后"
    );
    assert.deepEqual(
      await page
        .locator("[data-mwi-labyrinth-room-group]")
        .evaluateAll((ns) => ns.map((n) => n.getAttribute("data-mwi-labyrinth-room-group"))),
      ["生活", "战斗"]
    );
    assert.equal(await page.locator("tbody tr").count(), 2);
    assert.equal(
      await page
        .locator("[data-mwi-labyrinth-room-group]")
        .first()
        .evaluate((n) => getComputedStyle(n, "::before").content),
      '"生活"'
    );
    await page.screenshot({ path: `.workbench/automation-sections-${name}.png`, fullPage: true });
    await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
    await context.close();
    console.log(name, "分区与顺序通过");
  }
} finally {
  await browser.close();
}
