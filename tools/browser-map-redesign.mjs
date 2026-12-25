/* global document, window, getComputedStyle */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { CHROME_EXECUTABLE_PATH, loadOfflineClientData, loadRuntimeScript } from "./browser-common.mjs";
import { ROOT } from "./project.mjs";

const output = path.join(ROOT, ".workbench/map-redesign-verify");
fs.mkdirSync(output, { recursive: true });
const runtime = await loadRuntimeScript();
const gameData = loadOfflineClientData();

const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});

try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.route("**/*", (route) =>
      route.request().isNavigationRequest()
        ? route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>
      body{margin:16px;background:#131419;color:#edf0fa;font:13px/1.4 system-ui,sans-serif}
      .LabyrinthPanel_roomGrid_fixture{display:grid;grid-template-columns:repeat(6,46px);gap:2px;padding:2px;background:#000;width:max-content;margin:24px auto}
      .LabyrinthPanel_roomCell_fixture{position:relative;width:46px;height:46px;border-radius:2px;display:grid;background:#191a24}
      .LabyrinthPanel_roomCell_fixture>*{grid-area:1/1}
      .LabyrinthPanel_visibleRoom_fixture{background:#2c2e45}
      .LabyrinthPanel_clearedRoom_fixture{background:#454771}
      .LabyrinthPanel_roomLevel_fixture{justify-self:start;align-self:start;margin:1px 0 0 2px;font-size:10px;line-height:12px;color:#d5d9e8}
      .LabyrinthPanel_roomLevelWarning_fixture{color:#ef4b4b;font-weight:700}
      .LabyrinthPanel_roomIcon_fixture{width:24px;height:24px;justify-self:center;align-self:center;display:flex;align-items:center;justify-content:center}
      .LabyrinthPanel_queueNumber_fixture{justify-self:center;align-self:center;font-size:18px;font-weight:800;color:#fff}
    </style><main class="GamePage_fixture"><div class="LabyrinthPanel_activeRun_fixture"><div class="LabyrinthPanel_roomGrid_fixture">${Array.from(
      { length: 36 },
      (_, id) => {
        const x = id % 6,
          y = Math.floor(id / 6);
        const cls =
          id === 0
            ? "LabyrinthPanel_clearedRoom_fixture"
            : [1, 2, 6, 7, 8, 9].includes(id)
              ? "LabyrinthPanel_visibleRoom_fixture"
              : "";
        const icon =
          '<div class="LabyrinthPanel_roomIcon_fixture"><svg width="20" height="20"><circle cx="10" cy="10" r="8" fill="#7c8ce0"/></svg></div>';
        let inner = "";
        if (id === 1) inner = '<span class="LabyrinthPanel_roomLevel_fixture">Lv.104</span>' + icon;
        if (id === 2)
          inner =
            '<span class="LabyrinthPanel_roomLevel_fixture LabyrinthPanel_roomLevelWarning_fixture">Lv.232</span>' +
            icon;
        if (id === 6)
          inner =
            '<span class="LabyrinthPanel_roomLevel_fixture LabyrinthPanel_roomLevelWarning_fixture">Lv.230</span>' +
            icon;
        if (id === 7)
          inner =
            '<span class="LabyrinthPanel_roomLevel_fixture LabyrinthPanel_roomLevelWarning_fixture">Lv.228</span>' +
            icon;
        if (id === 8) inner = '<span class="LabyrinthPanel_roomLevel_fixture">Lv.111</span>' + icon;
        if (id === 9)
          inner =
            '<div class="LabyrinthPanel_roomIcon_fixture"><svg width="20" height="20"><use href="#loot"></use><rect x="3" y="6" width="14" height="10" fill="#e5b84b"/></svg></div>';
        if (id === 35)
          inner =
            '<div class="LabyrinthPanel_roomIcon_fixture"><svg width="18" height="18"><path d="M4 2v14M4 3h10l-3 4 3 4H4" stroke="#fff" fill="none"/></svg></div>';
        return `<div class="LabyrinthPanel_roomCell_fixture ${cls}" data-room-x="${x}" data-room-y="${y}" data-id="${id}">${inner}</div>`;
      }
    ).join(
      ""
    )}</div></div><div class="LabyrinthPanel_bottomArea_fixture"><div class="LabyrinthPanel_supplyWithButton_fixture"><svg><use href="#expert_beacon"></use></svg><button id="beacon-btn">使用</button></div></div></main></html>`
          })
        : route.abort()
    );
    await context.addInitScript((data) => localStorage.setItem("initClientData", JSON.stringify(data)), gameData);
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto("https://map-redesign.fixture.invalid/");

    await page.evaluate(() => {
      const roomData = Array.from({ length: 6 }, () => Array.from({ length: 6 }, () => ({})));
      roomData[0][0] = { roomType: "/labyrinth_room_types/start", isCleared: true };
      roomData[0][1] = {
        roomType: "/labyrinth_room_types/skilling",
        skillHrid: "/skills/milking",
        recommendedLevel: 104
      };
      roomData[0][2] = {
        roomType: "/labyrinth_room_types/skilling",
        skillHrid: "/skills/milking",
        recommendedLevel: 232
      };
      roomData[1][0] = {
        roomType: "/labyrinth_room_types/skilling",
        skillHrid: "/skills/milking",
        recommendedLevel: 230
      };
      roomData[1][1] = {
        roomType: "/labyrinth_room_types/skilling",
        skillHrid: "/skills/milking",
        recommendedLevel: 228
      };
      roomData[1][2] = {
        roomType: "/labyrinth_room_types/skilling",
        skillHrid: "/skills/milking",
        recommendedLevel: 111
      };
      roomData[1][3] = { roomType: "/labyrinth_room_types/treasure" };
      roomData[5][5] = { roomType: "/labyrinth_room_types/descend" };
      window.fixtureState = {
        character: { id: "redesign-fixture" },
        characterSkillMap: { "/skills/milking": { level: 120, experience: 1000 } },
        characterLabyrinth: {
          isActive: true,
          startedAt: "redesign",
          currentFloor: 10,
          beaconItemHrid: "/items/expert_beacon",
          beaconCount: 2,
          shroudItemHrid: "/items/expert_shroud",
          shroudCount: 2,
          roomData
        }
      };
      document.querySelector(".GamePage_fixture").__reactFiber$fixture = {
        return: { stateNode: { state: window.fixtureState } }
      };
    });

    await page.addScriptTag({ content: runtime });
    await page.waitForFunction(() => document.querySelectorAll(".mwi-labyrinth-calc-clear-rate-badge").length >= 4);
    await page.waitForFunction(() => document.querySelectorAll('.mwi-lab-route[data-force="true"]').length === 1);

    // 1. Shroud compact label and route markers rendered cleanly
    assert.match(await page.locator('.mwi-lab-route[data-force="true"] b').textContent(), /篷$/);
    assert.ok((await page.locator(".mwi-lab-route").count()) >= 5);

    // 2. Beacon fill and numbered pin rendered cleanly
    assert.ok((await page.locator("[data-mwi-lab-beacon-fill]").count()) > 0);
    assert.equal(await page.locator(".mwi-lab-beacon-pin").first().textContent(), "1");

    // 3. Beacon pins and win-rate badges remain inside cells without overlapping native level or badges across zooms
    for (const zoom of ["0.5", "1", "1.5", "2"]) {
      await page.evaluate((z) => {
        document.querySelector(".LabyrinthPanel_roomGrid_fixture").style.zoom = z;
        window.__mwiLabyrinthAssistant.refresh();
      }, zoom);
      const overlaps = await page.evaluate(() => {
        const bad = [];
        for (const badge of document.querySelectorAll(".mwi-lab-beacon-pin, .mwi-labyrinth-calc-clear-rate-badge")) {
          if (badge.hidden || getComputedStyle(badge).display === "none") continue;
          const cell = badge.closest(".LabyrinthPanel_roomCell_fixture");
          const a = badge.getBoundingClientRect();
          const box = cell.getBoundingClientRect();
          if (
            a.left < box.left - 0.5 ||
            a.right > box.right + 0.5 ||
            a.top < box.top - 0.5 ||
            a.bottom > box.bottom + 0.5
          ) {
            bad.push(`${cell.dataset.id}:outside`);
          }
          if (badge.classList.contains("mwi-lab-beacon-pin")) {
            for (const target of cell.querySelectorAll(
              ".LabyrinthPanel_roomLevel_fixture, .mwi-labyrinth-calc-clear-rate-badge"
            )) {
              const b = target.getBoundingClientRect();
              if (
                a.left < b.right - 0.5 &&
                a.right > b.left + 0.5 &&
                a.top < b.bottom - 0.5 &&
                a.bottom > b.top + 0.5
              ) {
                bad.push(`${cell.dataset.id}:overlap:${target.className}`);
              }
            }
          }
        }
        return bad;
      });
      assert.deepEqual(overlaps, [], `zoom ${zoom} overlaps: ${JSON.stringify(overlaps)}`);
      if (zoom === "1") await page.screenshot({ path: path.join(output, `redesign-100-${width}.png`), fullPage: true });
      if (zoom === "1.5")
        await page.screenshot({ path: path.join(output, `redesign-150-${width}.png`), fullPage: true });
    }

    // 4. Native beaconMode yields fills and shows hover preview count
    await page.evaluate(() => {
      document.querySelector(".LabyrinthPanel_roomGrid_fixture").style.zoom = "1";
      document.querySelector("#beacon-btn").textContent = "X";
      const nodes = [...document.querySelectorAll("[data-room-x][data-room-y]")];
      nodes[20].classList.add("LabyrinthPanel_supplyHover_fixture");
      for (const idx of [14, 15, 19, 20, 21, 22, 25, 26, 27, 28, 31, 32]) {
        nodes[idx].classList.add("LabyrinthPanel_beaconPreview_fixture");
      }
      window.__mwiLabyrinthAssistant.refresh();
    });
    assert.equal(await page.locator("[data-mwi-lab-beacon-fill]").count(), 0);
    assert.equal(await page.locator("#mwi-labyrinth-beacon-hover").textContent(), "+12");

    // 5. Clean destroy removes every overlay, badge, and theme style
    await page.evaluate(() => window.__mwiLabyrinthAssistant.destroy());
    assert.equal(
      await page
        .locator(
          ".mwi-lab-route, .mwi-lab-beacon-pin, [data-mwi-lab-beacon-fill], .mwi-labyrinth-calc-clear-rate-badge"
        )
        .count(),
      0
    );
    assert.equal(await page.locator("#mwi-labyrinth-theme-style").count(), 0);
    assert.deepEqual(errors, []);
    await context.close();
  }
  console.log(
    "通过 1440px 与 390px：46px 统一地图显示（路线与斗篷标记、胜率角标、探照灯底色与编号、原生预览退让、零重叠及完整清理）。"
  );
} finally {
  await browser.close();
}
