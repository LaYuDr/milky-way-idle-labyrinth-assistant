/* global document, window */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { CHROME_EXECUTABLE_PATH, loadRuntimeScript } from "./browser-common.mjs";
import { ROOT } from "./project.mjs";

const output = path.join(ROOT, ".workbench/automation-layout");
fs.mkdirSync(output, { recursive: true });
const nativeCss = fs.readFileSync(path.join(ROOT, "tools/harness/automation-native.css"), "utf8");
const runtime = await loadRuntimeScript();
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});
const ROOM_KEYS = [
  "milking",
  "foraging",
  "woodcutting",
  "cheesesmithing",
  "crafting",
  "tailoring",
  "cooking",
  "frost_sniper",
  "cyclops",
  "mimic"
];
try {
  for (const width of [390, 900, 1440])
    for (const locale of ["zh", "en"]) {
      const html = `<!doctype html><meta charset="utf-8"><style>:root{--spacing-xs:4px;--spacing-xs-plus:6px;--button-height-small:24px;--button-min-width-small:26px;--button-padding-x-small:6px;--font-size-base:16px;--font-size-sm:14px;--font-weight-semibold:600;--font-weight-medium:500;--radius-sm:4px;--color-midnight-700:#232438;--color-midnight-800:#191a23;--color-primary:#465bb3;--color-text-dark-mode:#eee;--color-space-100:#dfe3fa}body{background:#121318;color:#eee;font:16px/1.5 system-ui;margin:20px}main{max-width:28rem;margin:auto}#scroller{overflow:auto}select{width:150px;font:inherit}.icon{width:28px;height:32px;flex:none;background:#465bb3}button,input,select{box-sizing:border-box}h1{font-size:18px} ${nativeCss}</style><main class="GamePage_fixture"><h1>原生自动化表格 · 离线布局验证</h1><div class="LabyrinthPanel_labyrinthPanel__20JNz"><div class="LabyrinthPanel_tabsComponentContainer__nYNJQ"><div class="LabyrinthPanel_automationTab__TLTUz"><div id="scroller"><table class="LabyrinthPanel_automationTable__38WwV mwi-labyrinth-auto-table"><thead><tr><th>${locale === "zh" ? "房间类型" : "Room type"}</th><th>${locale === "zh" ? "配装" : "Loadout"}</th><th>${locale === "zh" ? "跳过如果高出等级" : "Skip if level above"}</th></tr></thead><tbody></tbody></table></div></div></div></div></main>`;
      const context = await browser.newContext({ viewport: { width, height: 1100 } });
      await context.route("**/*", (route) =>
        route.request().isNavigationRequest()
          ? route.fulfill({ contentType: "text/html; charset=utf-8", body: html })
          : route.abort()
      );
      const page = await context.newPage();
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto("https://www.milkywayidle.com/automation-layout");
      await page.evaluate(
        ({ locale, roomKeys }) => {
          window.saved = [];
          const names =
            locale === "zh"
              ? ["挤奶", "采摘", "伐木", "奶酪锻造", "制作", "缝纫", "烹饪", "霜冻狙击手", "独眼巨人", "宝箱怪"]
              : [
                  "Shadow Archer",
                  "Flame Hunter",
                  "Frost Sniper",
                  "Cheesesmithing",
                  "Salamander",
                  "Treant",
                  "Giant Scorpion",
                  "Giant Mantis",
                  "Cyclops",
                  "Mimic"
                ];
          const button = (text) => `<button class="Button_button__1Fe9z Button_small__3fqC7">${text}</button>`;
          names.forEach((name) => {
            const row = document.createElement("tr");
            row.innerHTML = `<td><div class="LabyrinthPanel_roomLabel__Sju5O"><i class="icon"></i><span>${name}</span></div></td><td><select><option>${locale === "zh" ? "远程迷宫配装" : "Ranged labyrinth"}</option></select></td><td><div class="LabyrinthPanel_skipThreshold__1qXz5"></div></td>`;
            const threshold = row.querySelector('[class*="skipThreshold"]');
            let current = 27;
            const render = () => {
              threshold.innerHTML = `<span>≥ ${current}</span>${button(locale === "zh" ? "编辑" : "Edit")}`;
              threshold.querySelector("button").onclick = () => {
                threshold.innerHTML = `<div class="LabyrinthPanel_thresholdButtonContainer__35skt">${button("−")}</div><div class="LabyrinthPanel_thresholdButtonContainer__35skt">${button("+")}</div><div class="LabyrinthPanel_thresholdInputContainer__3cxLu"><div class="Input_inputContainer__22GnD Input_small__1-Eva"><input class="Input_input__2-t98" type="number" value="${current}"></div></div>${button(locale === "zh" ? "保存" : "Save")}`;
                const input = threshold.querySelector("input");
                let draft = current;
                input.oninput = () => {
                  draft = Number(input.value);
                };
                const buttons = threshold.querySelectorAll("button");
                buttons[0].onclick = () => {
                  input.value = String(--draft);
                };
                buttons[1].onclick = () => {
                  input.value = String(++draft);
                };
                buttons[2].onclick = () => {
                  window.saved.push(draft);
                  current = draft;
                  render();
                };
              };
            };
            render();
            document.querySelector("tbody").append(row);
          });

          window.fixtureState = {
            character: { id: "layout-fixture" },
            characterLabyrinth: {
              isActive: true,
              startedAt: "run-layout",
              currentFloor: 1,
              roomData: [[{}]]
            }
          };
          document.querySelector(".GamePage_fixture").__reactFiber$fixture = {
            return: { stateNode: { state: window.fixtureState } }
          };
          document.querySelector(".LabyrinthPanel_labyrinthPanel__20JNz").__reactFiber$fixture = {
            stateNode: {
              getSkillingRoomTypes: () => roomKeys.slice(0, 7).map((key) => ({ key, skillHrid: `/skills/${key}` })),
              getCombatRoomTypes: () => roomKeys.slice(7).map((key) => ({ key, monsterHrid: `/monsters/${key}` }))
            }
          };
          localStorage.setItem(
            "mwi-labyrinth:calculator:recommendation-results:v1:character:layout-fixture",
            JSON.stringify({
              schema: 1,
              owner: "layout-fixture",
              visible: true,
              basis: "winRate",
              entries: roomKeys.map((key) => [
                key,
                { status: "ready", levelDelta: -1000, roomLevel: 1, clearChance: 0.7 }
              ])
            })
          );
        },
        { locale, roomKeys: ROOM_KEYS }
      );
      await page.addScriptTag({ content: runtime });
      await page.waitForFunction(
        () => document.querySelectorAll("td.mwi-labyrinth-calc-auto-recommend-cell").length === 10
      );
      const layout = await page.locator("tbody tr").evaluateAll((nodes) =>
        nodes.map((row) => {
          const label = row.querySelector('[class*="roomLabel"]');
          const text = label.querySelector("span");
          const range = document.createRange();
          range.selectNodeContents(text);
          return {
            textLines: range.getClientRects().length,
            labelWidth: label.getBoundingClientRect().width,
            labelFits: label.scrollWidth <= label.clientWidth,
            selectWidth: row.querySelector("select").getBoundingClientRect().width,
            thresholdWidth: row.querySelector('[class*="skipThreshold"]').getBoundingClientRect().width
          };
        })
      );
      layout.forEach((row) => {
        assert.equal(row.textLines, 1, `${width} ${locale}: room name must remain on one line`);
        assert.ok(row.labelWidth >= 112 && row.labelFits, `${width} ${locale}: room name is squeezed`);
        assert.equal(row.selectWidth, 88);
        assert.equal(row.thresholdWidth, 137);
      });
      // Narrow hosts scroll the table instead of breaking room names into individual characters.
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      const rows = page.locator("tbody tr");
      const target = rows.nth(3);
      await target.locator("button").scrollIntoViewIfNeeded();
      const rectangles = () =>
        page.locator("tbody tr, tbody td").evaluateAll((nodes) =>
          nodes.map((node) => {
            const { x, y, width, height } = node.getBoundingClientRect();
            return { x, y, width, height };
          })
        );
      const before = await rectangles();
      const edit = await target.locator("button").boundingBox();
      const point = { x: edit.x + edit.width / 2, y: edit.y + edit.height / 2 };
      await page.mouse.click(point.x, point.y);
      await page.waitForFunction(() => document.querySelector("tbody tr:nth-child(4) input")?.value === "-999");
      const save = await target.locator("button").last().boundingBox();
      const inputFits = await target.locator("input").evaluate((input) => {
        const canvas = document.createElement("canvas");
        const context = canvas.getContext("2d");
        const style = window.getComputedStyle(input);
        context.font = style.font;
        return (
          context.measureText(input.value).width <=
          input.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
        );
      });
      assert.ok(inputFits, `${width} ${locale}: signed recommendation must fit the input`);
      const after = await rectangles();
      for (const key of ["x", "y", "width", "height"])
        assert.ok(
          Math.abs(edit[key] - save[key]) < 0.5,
          `${width} ${locale}: action ${key} moved ${edit[key]} -> ${save[key]}`
        );
      before.forEach((rect, i) => {
        for (const key of ["x", "y", "width", "height"])
          assert.ok(Math.abs(rect[key] - after[i][key]) < 0.5, `${width} ${locale}: cell ${i} ${key} moved`);
      });
      assert.deepEqual(await page.evaluate(() => window.saved), []);
      await page.screenshot({ path: path.join(output, `${locale}-${width}-editing.png`) });
      // Reuse the exact mouse position without locating or scrolling the Save button.
      await page.mouse.click(point.x, point.y);
      assert.deepEqual(await page.evaluate(() => window.saved), [-999]);
      assert.equal(await target.locator("input").count(), 0);
      assert.deepEqual(await rectangles(), before);
      await page.screenshot({ path: path.join(output, `${locale}-${width}-saved.png`) });
      // Optional calculation columns must not take space away from room names either.
      await page.evaluate(() => {
        const head = document.querySelector("thead tr");
        head.insertAdjacentHTML(
          "beforeend",
          '<th class="mwi-labyrinth-calc-auto-floor-header">最高层数</th><th class="mwi-labyrinth-calc-auto-estimate-header">胜率 / 耗时</th>'
        );
        document
          .querySelectorAll("tbody tr")
          .forEach((row) =>
            row.insertAdjacentHTML(
              "beforeend",
              '<td class="mwi-labyrinth-calc-auto-floor-cell">999</td><td class="mwi-labyrinth-calc-auto-estimate-cell">100%<br>99分59秒</td>'
            )
          );
      });
      assert.ok(
        await page.locator('[class*="roomLabel"] span').evaluateAll((nodes) =>
          nodes.every((node) => {
            const range = document.createRange();
            range.selectNodeContents(node);
            return range.getClientRects().length === 1 && node.scrollWidth <= node.clientWidth;
          })
        )
      );
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
      assert.deepEqual(errors, []);
      await context.close();
      console.log(
        `通过 ${width}px ${locale}：房间名完整单行、配装和等级列收窄，所有行列尺寸稳定，编辑与保存坐标一致，同一坐标二次点击保存预填值。`
      );
    }
} finally {
  await browser.close();
}
