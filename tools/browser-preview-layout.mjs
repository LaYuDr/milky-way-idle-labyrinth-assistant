/* global window, document */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { CHROME_EXECUTABLE_PATH, bundleEsmSnippet, loadRuntimeScript } from "./browser-common.mjs";
import { ROOT } from "./project.mjs";

const directory = path.join(ROOT, ".workbench/preview-layout");
fs.mkdirSync(directory, { recursive: true });
await loadRuntimeScript();
const previewBundle = await bundleEsmSnippet(
  `
  export { COMBAT_STAT_UPGRADES, t } from "./src/core/config.js";
  export { createRoomPreviewTooltip } from "./src/ui/tooltip.js";
  export { ensureThemeStyle, removeThemeStyle } from "./src/ui/theme.js";
  `,
  "MwiBrowserPreviewHarness"
);
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});
try {
  for (const [width, height] of [
    [1440, 900],
    [390, 844],
    [390, 320],
    [320, 700]
  ]) {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.route("**/*", (route) => route.abort());
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.setContent(
      '<style>body{margin:24px;background:#121318;color:#edf0fa;font:14px system-ui}#cell{width:70px;height:70px;background:#494b75;margin:30px}</style><p>生活试炼详情 · 截图数据复现</p><div id="cell">Lv.103</div>'
    );
    await page.addScriptTag({ content: previewBundle });

    await page.evaluate(() => {
      const H = window.MwiBrowserPreviewHarness;
      H.ensureThemeStyle(document);
      window.mockTargets = { "/skills/milking": 100000, milking: 100000 };
      window.mockState = {
        characterSkillMap: { "/skills/milking": { level: 10, experience: 750000 } }
      };
      window.mockInitData = { levelExperienceTable: { 10: 500000, 11: 1000000 } };
      window.tooltipApi = H.createRoomPreviewTooltip({
        doc: document,
        win: window,
        stateReader: {
          getGameState: () => window.mockState,
          getInitClientData: () => window.mockInitData
        },
        resultsStore: {
          getExperienceTargets: () => window.mockTargets
        }
      });
      window.previewData = {
        type: "skilling",
        skillId: "/skills/milking",
        clearChance: 0.423,
        workPower: 155.33,
        effectiveProgressPerSuccess: 155,
        successChance: 0.348,
        doubleChance: 0.07,
        attempts: 27,
        actionSeconds: 4.3,
        expectedSecondsPerClear: 264,
        experiencePerRoom: 13132,
        experiencePerHour: 179300,
        efficiencyDeltaForOneLessProgressUnit: 0.0487,
        speedDeltaForOneMoreAttempt: 0.0083,
        nextLevelClearChance: 0.457,
        efficiencyTierClearChance: 0.567,
        speedTierClearChance: 0.477,
        nextSkillingSuccessCost: 240,
        nextSkillingDoubleProgressCost: 480,
        nextSkillingSuccessClearChance: 0.44,
        nextSkillingDoubleProgressClearChance: 0.437,
        rewardPreview: {
          rows: [
            { label: H.t("tokenExpected"), value: "0.35" },
            { label: H.t("skillingBoxExpected"), value: "0.07" }
          ]
        }
      };
      window.previewRows = (tip) =>
        [...tip.querySelectorAll(".mwi-labyrinth-calc-clear-rate-preview__row")].map((row) => [
          row.querySelector(".mwi-labyrinth-calc-clear-rate-preview__label").textContent,
          row.querySelector(".mwi-labyrinth-calc-clear-rate-preview__value").textContent
        ]);
      window.showPreview = (data) => {
        const cell = document.querySelector("#cell");
        window.tooltipApi.bindCellPreview(cell, data);
        window.tooltipApi.showForCell(cell, { clientX: 80, clientY: 100 });
        return document.getElementById("mwi-labyrinth-calc-clear-rate-preview");
      };
      window.tooltipApi.bindCellPreview(document.querySelector("#cell"), window.previewData);
    });

    const showsImmediately = await page.evaluate(() => {
      const cell = document.querySelector("#cell");
      const rect = cell.getBoundingClientRect();
      cell.dispatchEvent(new window.MouseEvent("mouseenter", { clientX: rect.x + 10, clientY: rect.y + 10 }));
      return document.getElementById("mwi-labyrinth-calc-clear-rate-preview")?.style.display === "block";
    });
    assert.equal(showsImmediately, true);

    const tip = page.locator("#mwi-labyrinth-calc-clear-rate-preview");
    const leavesImmediately = await page.evaluate(() => {
      document.querySelector("#cell").dispatchEvent(new window.MouseEvent("mouseleave"));
      return document.getElementById("mwi-labyrinth-calc-clear-rate-preview")?.style.display === "none";
    });
    assert.equal(leavesImmediately, true);

    await page.mouse.move(1, 1);
    await page.locator("#cell").hover();
    await tip.waitFor({ state: "visible" });

    if (width === 1440) {
      const stacking = await tip.evaluate((el) => {
        const reference = document.createElement("div");
        reference.id = "mwi-lab-clear-rate-preview";
        const { left, top } = el.getBoundingClientRect();
        reference.style.cssText = `position:fixed;z-index:2147483646;left:${left}px;top:${top}px;width:140px;height:80px;`;
        const pointerEvents = el.style.pointerEvents;
        el.style.pointerEvents = "auto";
        try {
          const layersAtOverlap = () =>
            document.elementsFromPoint(left + 12, top + 12).filter((node) => node === el || node === reference);
          el.before(reference);
          const insertedBefore = layersAtOverlap();
          el.after(reference);
          const insertedAfter = layersAtOverlap();
          return [insertedBefore, insertedAfter].map((layers) => layers.map((node) => node.id));
        } finally {
          el.style.pointerEvents = pointerEvents;
          reference.remove();
        }
      });
      const expectedLayers = ["mwi-labyrinth-calc-clear-rate-preview", "mwi-lab-clear-rate-preview"];
      assert.deepEqual(stacking, [expectedLayers, expectedLayers], "两种插入顺序下，迷宫助手的预览都应显示在上层");
    }

    const actual = await tip.evaluate((el) => window.previewRows(el));
    const sharedStructure = await tip.evaluate((el) => ({
      width: el.getBoundingClientRect().width,
      summary: [...el.querySelectorAll(".mwi-labyrinth-calc-preview-summary [class$='__label']")].map(
        (x) => x.textContent
      )
    }));
    assert.deepEqual(sharedStructure.summary, ["通关胜率", "每小时经验"]);
    assert.deepEqual(await tip.locator(".mwi-labyrinth-calc-preview-requirement").allTextContents(), [
      "2.5 小时",
      "+4.87%",
      "+0.83%",
      "240 代币",
      "480 代币"
    ]);
    const aligned = await tip.locator(".mwi-labyrinth-calc-preview-upgrade").evaluateAll((rows) =>
      rows.every((row) => {
        const children = [...row.children].map((el) => el.getBoundingClientRect());
        return children.length === 4 && children.every((rect, i) => i === 0 || rect.x >= children[i - 1].right - 0.5);
      })
    );
    assert.ok(aligned, "项目、门槛花费、胜率、变化四列不能重叠");
    assert.ok(actual.some(([label, value]) => label === "期望通关时长" && value === "264s"));
    assert.deepEqual(await tip.locator(".mwi-labyrinth-calc-preview-delta").allTextContents(), [
      "+3.4",
      "+14.4",
      "+5.4",
      "+1.7",
      "+1.4"
    ]);
    assert.equal(await tip.locator("[hidden]").count(), 0);
    const bounds = await tip.boundingBox();
    assert.ok(
      bounds.x >= 7 && bounds.y >= 7 && bounds.x + bounds.width <= width - 7 && bounds.y + bounds.height <= height - 7
    );
    assert.equal(await tip.evaluate((el) => el.scrollWidth <= el.clientWidth), true);
    if (width === 1440) {
      assert.ok(bounds.width <= 320, "四列详情始终保持 320px 紧凑宽度");
      assert.ok(bounds.height <= 470, "门槛移入升级表后的紧凑详情高度不超过 470px");
    }
    await page.screenshot({ path: path.join(directory, `zh-${width}-${height}.png`) });

    const scrollable = (await tip.getAttribute("data-scrollable")) === "true";
    if (height === 320) assert.equal(scrollable, true);
    if (scrollable) {
      await tip.evaluate((el) => {
        el.scrollTop = 1200;
      });
      await page.waitForFunction(() => document.querySelector("#mwi-labyrinth-calc-clear-rate-preview").scrollTop > 0);
      await tip.focus();
      await page.keyboard.press("End");
      await page.waitForTimeout(150);
      assert.equal(await tip.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight < 2), true);
      await page.screenshot({ path: path.join(directory, `zh-${width}-${height}-bottom.png`) });
      await tip.evaluate((el) => el.blur());
    }

    // Below-target previews add hourly experience for each independent upgrade at the far right.
    await page.evaluate(() => {
      window.mockTargets = { "/skills/milking": 200000, milking: 200000 };
      window.upgradeData = {
        ...window.previewData,
        nextLevelClearChance: 1,
        nextLevelExperiencePerHour: 210000,
        efficiencyTierExperiencePerHour: 198000,
        speedTierExperiencePerHour: 220000,
        nextSkillingSuccessExperiencePerHour: 200000,
        nextSkillingDoubleProgressExperiencePerHour: 0
      };
      const el = window.showPreview(window.upgradeData);
      el.scrollTop = 0;
    });
    assert.ok((await tip.boundingBox()).width <= 320);
    assert.deepEqual(await tip.locator(".mwi-labyrinth-calc-preview-upgrade-experience").allTextContents(), [
      "210.0 K/h",
      "198.0 K/h",
      "220.0 K/h",
      "200.0 K/h",
      "0.0 K/h"
    ]);
    assert.equal(await tip.locator('.mwi-labyrinth-calc-preview-upgrade-experience[data-tone="good"]').count(), 2);
    assert.ok(await tip.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await page.screenshot({ path: path.join(directory, `experience-zh-${width}-${height}.png`) });

    // Contrast & 5-tone palette check
    const palette = await page.evaluate(() => {
      const result = [];
      for (const chance of [0.017, 0.4, 0.6, 0.8, 0.95]) {
        const el = window.showPreview({ ...window.upgradeData, clearChance: chance });
        const row = el.querySelector("[data-chance-tone]");
        result.push([row.dataset.chanceTone, window.getComputedStyle(row.querySelector('[class$="__value"]')).color]);
      }
      window.mockTargets = { "/skills/milking": 100000, milking: 100000 };
      const el = window.showPreview({
        ...window.previewData,
        clearChance: 0.017,
        successChance: 0.212,
        experiencePerHour: 7500,
        experiencePerRoom: 14527.3
      });
      const rgb = (value) => (value.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
      const luminance = (color) =>
        rgb(color)
          .map((value) => {
            const c = value / 255;
            return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
          })
          .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
      const contrasts = [...el.querySelectorAll('span,h4,[class$="__title"]')]
        .filter((node) => node.textContent.trim())
        .map((node) => {
          let ancestor = node;
          while (
            ancestor &&
            ["transparent", "rgba(0, 0, 0, 0)"].includes(window.getComputedStyle(ancestor).backgroundColor)
          )
            ancestor = ancestor.parentElement;
          const foreground = luminance(window.getComputedStyle(node).color),
            background = luminance(window.getComputedStyle(ancestor || el).backgroundColor);
          return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
        });
      return {
        result,
        minimumContrast: Math.min(...contrasts),
        experience: window.getComputedStyle(el.querySelector('[data-experience-tone] [class$="__value"]')).color
      };
    });
    assert.deepEqual(palette.result, [
      ["poor", "rgb(239, 160, 168)"],
      ["low", "rgb(239, 181, 138)"],
      ["fair", "rgb(237, 204, 140)"],
      ["good", "rgb(184, 216, 139)"],
      ["excellent", "rgb(142, 219, 197)"]
    ]);
    assert.equal(palette.experience, "rgb(237, 204, 140)");
    assert.ok(palette.minimumContrast >= 4.5, `preview text contrast ${palette.minimumContrast}`);

    // Combat layout, upgrades, weakness, and rAF hover throttling
    const combat = await page.evaluate(() => {
      const H = window.MwiBrowserPreviewHarness;
      window.mockTargets = { siren: 110000 };
      const data = {
        type: "combat",
        monsterName: "海妖",
        monsterHrid: "/monsters/siren",
        experiencePerHour: 80000,
        combatExperience: { experiencePerHour: 80000, experiencePerRoom: 7629 },
        expectedSecondsPerClear: 85,
        clearChance: 0,
        styleLabel: "魔法",
        damageTypeLabel: "水系",
        abilities: [{ level: 60, name: "元素光环" }],
        rewardPreview: {
          rows: [
            { label: H.t("tokenExpected"), value: "0.35" },
            { label: H.t("combatBoxExpected"), value: "0.07" }
          ]
        },
        failureReason: H.t("failureDefense")
      };
      window.combatPreviewData = data;
      const el = window.showPreview(data);
      return {
        layout: el.dataset.layout,
        rows: window.previewRows(el),
        text: el.textContent
      };
    });
    assert.equal(combat.layout, "combat");
    assert.ok(combat.rows.some(([label, value]) => label === "失败原因" && value === "防御不足"));
    assert.doesNotMatch(combat.text, /攻击间隔|施法速度|最大HP/);
    assert.equal((await tip.boundingBox()).width, sharedStructure.width, "生活与战斗详情使用相同宽度");
    await page.screenshot({ path: path.join(directory, `combat-zh-${width}-${height}.png`) });

    const upgradeRows = await page.evaluate(() => {
      const H = window.MwiBrowserPreviewHarness;
      const upgradeImpact = Object.fromEntries(
        H.COMBAT_STAT_UPGRADES.map(({ key }, i) => [
          key,
          {
            level: [2, 1, 1, 12][i],
            cost: [120, 80, 80, null][i],
            clearChance: [0.52, 0.488, 0.5, null][i],
            experiencePerHour: [120000, 110000, 0, null][i]
          }
        ])
      );
      const el = window.showPreview({ ...window.combatPreviewData, clearChance: 0.5, upgradeImpact });
      const table = el.querySelector(".mwi-labyrinth-calc-preview-upgrades");
      return [...table.querySelectorAll(".mwi-labyrinth-calc-preview-upgrade")].map((row) =>
        [...row.children].map((cell) => cell.textContent)
      );
    });
    assert.deepEqual(upgradeRows, [
      ["战斗伤害", "120 代币", "52.0%", "+2.0", "120.0 K/h"],
      ["攻击速度", "80 代币", "48.8%", "-1.2", "110.0 K/h"],
      ["施法速度", "80 代币", "50.0%", "0.0", "0.0 K/h"]
    ]);

    const hoverChecks = await page.evaluate(async () => {
      const cell = document.querySelector("#cell");
      const data = {
        ...window.combatPreviewData,
        monsterHrid: "/monsters/giant_scorpion",
        monsterName: "巨蝎",
        combatExperience: {
          experiencePerRoom: 7607.8,
          experiencePerHour: 342600,
          bySkill: {
            stamina: { experiencePerHour: 0 },
            magic: { experiencePerHour: 342600 }
          }
        }
      };
      const el = window.showPreview(data);
      const first = el.firstElementChild;
      const result = {
        skills: [...el.querySelectorAll("[data-combat-experience]")].map((n) => n.dataset.combatExperience),
        weakness: el.querySelector(".mwi-labyrinth-calc-preview-weakness")?.textContent || ""
      };
      const frame = () =>
        new Promise((resolve) => {
          window.requestAnimationFrame(resolve);
        });
      for (let i = 0; i < 300; i++)
        cell.dispatchEvent(new window.MouseEvent("mousemove", { clientX: 80 + (i % 10), clientY: 100 }));
      await frame();
      result.sameNodeAfterMove = first === el.firstElementChild;
      window.tooltipApi.hide();
      result.staysHidden = el.style.display === "none";
      return result;
    });
    assert.deepEqual(hoverChecks.skills, []);
    assert.match(hoverChecks.weakness, /水系、自然系魔法/);
    assert.equal(hoverChecks.sameNodeAfterMove, true);
    assert.equal(hoverChecks.staysHidden, true);

    await page.evaluate(() => {
      window.tooltipApi.destroy();
      window.MwiBrowserPreviewHarness.removeThemeStyle(document);
    });
    assert.deepEqual(errors, []);
    await page.close();
    console.log(`通过 ${width}×${height}：统一详情布局、生活升级表、对比度、战斗精简字段、弱点与节流重绘验证。`);
  }
} finally {
  await browser.close();
}
