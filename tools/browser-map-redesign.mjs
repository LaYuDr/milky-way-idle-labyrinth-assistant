/* global document, window, getComputedStyle */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { ROOT } from "./project.mjs";

const output = path.join(ROOT, ".workbench/map-redesign-verify");
fs.mkdirSync(output, { recursive: true });

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.MWI_TEST_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
});

try {
  for (const width of [1440, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    await page.route("**/*", (route) => route.abort());
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setContent(`<!doctype html><html lang="zh-CN"><meta charset="utf-8"><style>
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
    </style><div class="LabyrinthPanel_roomGrid_fixture">${Array.from({ length: 36 }, (_, id) => {
      const x = id % 6,
        y = Math.floor(id / 6);
      const cls =
        id === 0
          ? "LabyrinthPanel_clearedRoom_fixture"
          : [1, 2, 7, 8, 9].includes(id)
            ? "LabyrinthPanel_visibleRoom_fixture"
            : "";
      const icon =
        '<div class="LabyrinthPanel_roomIcon_fixture"><svg width="20" height="20"><circle cx="10" cy="10" r="8" fill="#7c8ce0"/></svg></div>';
      let inner = "";
      if (id === 1) inner = '<span class="LabyrinthPanel_roomLevel_fixture">Lv.204</span>' + icon;
      if (id === 2)
        inner =
          '<span class="LabyrinthPanel_roomLevel_fixture LabyrinthPanel_roomLevelWarning_fixture">Lv.232</span>' + icon;
      if (id === 7) inner = '<span class="LabyrinthPanel_roomLevel_fixture">Lv.208</span>' + icon;
      if (id === 8) inner = '<span class="LabyrinthPanel_roomLevel_fixture">Lv.211</span>' + icon;
      if (id === 9)
        inner =
          '<div class="LabyrinthPanel_roomIcon_fixture"><svg width="20" height="20"><rect x="3" y="6" width="14" height="10" fill="#e5b84b"/></svg></div>';
      if (id === 35)
        inner =
          '<div class="LabyrinthPanel_roomIcon_fixture"><svg width="18" height="18"><path d="M4 2v14M4 3h10l-3 4 3 4H4" stroke="#fff" fill="none"/></svg></div>';
      return `<div class="LabyrinthPanel_roomCell_fixture ${cls}" data-room-x="${x}" data-room-y="${y}" data-id="${id}">${inner}</div>`;
    }).join("")}</div></html>`);

    for (const file of [
      "src/core.js",
      "src/ui/sidebar.js",
      "src/runtime/beacons.js",
      "src/planner/route-plan.js",
      "src/ui/theme.js",
      "src/ui/companion-tools.js",
      "src/ui/beacon-view.js",
      "src/ui/panel-layout.js",
      "src/ui/planner-view.js",
      "src/calculator/configuration.js",
      "src/calculator/skilling.js",
      "src/calculator/appearance.js",
      "src/calculator/live-progress.js"
    ]) {
      await page.addScriptTag({ content: fs.readFileSync(path.join(ROOT, file), "utf8") });
    }

    await page.evaluate(() => {
      const ctx = {
        BADGE_CLASS: "mwi-labyrinth-calc-clear-rate-badge",
        STYLE_ID: "mwi-labyrinth-calc-style",
        CONTROL_CLASS: "mwi-labyrinth-calc-clear-rate-control",
        CONTROL_LOG_TOGGLE_CLASS: "mwi-labyrinth-calc-clear-rate-control__log-toggle",
        CONTROL_DISTRIBUTION_TOGGLE_CLASS: "mwi-labyrinth-calc-clear-rate-control__distribution-toggle",
        PREVIEW_TOOLTIP_CLASS: "mwi-labyrinth-calc-clear-rate-preview",
        LIVE_ACTION_RATE_CLASS: "mwi-labyrinth-calc-live-rate",
        LIVE_ACTION_RATE_MWITOOLS_FONT_SIZE: "11px",
        LIVE_ACTION_RATE_MWITOOLS_COLOR: "#91dfcb",
        ETA_INFINITE_TEXT: "999+",
        clamp01: (v) => Math.max(0, Math.min(1, v)),
        finiteNumber: (v, d) => (Number.isFinite(v) ? v : d),
        latestRoomEstimateByRoomKey: new Map(),
        resetAutoRecalcState() {},
        handleRoomDistributionLabyrinthTransition() {}
      };
      window.MwiLabyrinthCalculatorModules.skilling(ctx);
      window.MwiLabyrinthCalculatorModules.appearance(ctx);
      window.MwiLabyrinthCalculatorModules["live-progress"](ctx);
      ctx.ensureStyle();

      const grid = document.querySelector(".LabyrinthPanel_roomGrid_fixture");
      const nodes = [...grid.querySelectorAll(".LabyrinthPanel_roomCell_fixture")];
      ctx.upsertBadge(nodes[1], 0.99, 28, "99%");
      ctx.upsertBadge(nodes[2], 0.1, Infinity, "10%");
      ctx.upsertBadge(nodes[7], 0.86, 52, "86%");
      ctx.upsertBadge(nodes[8], 0.64, 112, "64%");

      const cells = nodes.map((_, id) => ({
        type:
          id === 0
            ? "start"
            : id === 35
              ? "exit"
              : id === 9
                ? "treasure"
                : [1, 2, 7, 8].includes(id)
                  ? "challenge"
                  : "unknown",
        visited: id === 0,
        entered: id === 0 || id === 7 || id === 8,
        failed: id === 8,
        revealed: [0, 1, 2, 7, 8, 9].includes(id),
        passable: id === 2 ? false : [0, 1, 7, 8, 9, 35].includes(id) ? true : null,
        forceChance: id === 2 ? 0.86 : undefined
      }));
      const map = {
        size: 6,
        grid,
        nodes,
        cells,
        queue: [],
        floor: 10,
        floorKey: "redesign:10",
        beaconMode: false,
        shroudMode: false,
        beaconHover: null,
        beaconPreviewCount: null
      };
      window.MwiLabyrinthBeacons.apply(map, {
        characterLabyrinth: {
          beaconItemHrid: "/items/expert_beacon",
          beaconCount: 2,
          roomData: Array.from({ length: 6 }, () => Array(6).fill(null))
        }
      });
      const result = {
        main: null,
        breakthrough: {
          source: 0,
          path: [0, 1, 2, 8, 9, 15, 21, 27, 33, 34, 35],
          forcedRooms: [2],
          forceCount: 1,
          forceSuccess: 0.86,
          cost: 9,
          explorationOptimal: true
        },
        treasures: [],
        forceStatus: ""
      };
      window.testMap = map;
      window.testResult = result;
      window.testView = window.MwiLabyrinthView.create(document);
      window.testView.update(map, result);
    });

    // 1. SVG path spine rendered with lines & directional chevrons
    assert.equal(await page.locator("#mwi-labyrinth-path-svg").count(), 1);
    assert.ok((await page.locator("#mwi-labyrinth-path-svg line").count()) >= 8);
    assert.ok((await page.locator("#mwi-labyrinth-path-svg path").count()) >= 8);

    // 2. Harmonized win-rate bottom dock with 5-tier data-tier attributes
    assert.equal(
      await page.locator('[data-id="1"] .mwi-labyrinth-calc-clear-rate-badge').getAttribute("data-tier"),
      "5"
    );
    assert.equal(
      await page.locator('[data-id="2"] .mwi-labyrinth-calc-clear-rate-badge').getAttribute("data-tier"),
      "1"
    );
    assert.equal(
      await page.locator('[data-id="7"] .mwi-labyrinth-calc-clear-rate-badge').getAttribute("data-tier"),
      "4"
    );

    // 3. Entered / failed micro-ticks rendered on entered rooms
    assert.equal(await page.locator('[data-id="7"] .mwi-lab-entered-tick').getAttribute("data-failed"), "false");
    assert.equal(await page.locator('[data-id="8"] .mwi-lab-entered-tick').getAttribute("data-failed"), "true");

    // 4. Shroud compact label & next-focus step 1 (all route chips visibly placed on 46px cells, zero hidden-order overflow!)
    assert.equal(await page.locator('[data-id="1"] .mwi-lab-route').getAttribute("data-next-focus"), "true");
    assert.equal(await page.locator('[data-id="1"] .mwi-lab-route b').isVisible(), true);
    assert.equal(await page.locator('[data-id="2"] .mwi-lab-route b').isVisible(), true);
    assert.equal(await page.locator('[data-id="2"] .mwi-lab-route b').textContent(), "2篷");
    assert.equal(await page.locator('[data-id="9"] .mwi-lab-route b').isVisible(), true);
    assert.equal(await page.locator('[data-id="35"] .mwi-lab-route b').isVisible(), true);
    assert.equal(await page.locator(".mwi-lab-route-hidden-order").isHidden(), true);

    // 5. Beacon contour illumination + star pin ✦1 + reticle attribute
    assert.ok((await page.locator(".mwi-lab-beacon-range[data-contour]").count()) > 0);
    assert.equal(await page.locator(".mwi-lab-beacon-pin").first().textContent(), "✦1");
    assert.ok((await page.locator("[data-mwi-lab-beacon-center]").count()) >= 1);

    // 6. Zero overlap between visible route chips / beacon pins and native level or win-rate dock across zoom levels
    for (const zoom of ["0.5", "1", "1.5", "2"]) {
      await page.evaluate((z) => {
        window.testMap.grid.style.zoom = z;
        window.testView.updateReveal(window.testMap);
      }, zoom);
      const overlaps = await page.evaluate(() => {
        const bad = [];
        for (const badge of document.querySelectorAll(".mwi-lab-route b, .mwi-lab-beacon-pin")) {
          if (badge.hidden) continue;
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
          for (const target of cell.querySelectorAll(
            ".LabyrinthPanel_roomLevel_fixture, .mwi-labyrinth-calc-clear-rate-badge"
          )) {
            const b = target.getBoundingClientRect();
            if (a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5) {
              bad.push(`${cell.dataset.id}:overlap:${target.className}`);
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

    // 7. Auto-Yield Mode on native shroudMode and beaconMode
    await page.evaluate(() => {
      window.testMap.grid.style.zoom = "1";
      window.testMap.shroudMode = true;
      window.testView.updateReveal(window.testMap);
    });
    assert.equal(
      await page.locator(".LabyrinthPanel_roomGrid_fixture").getAttribute("data-mwi-lab-native-yield"),
      "true"
    );
    await page.waitForFunction(
      () => Math.abs(Number(getComputedStyle(document.querySelector("#mwi-labyrinth-path-svg")).opacity) - 0.22) < 0.02
    );
    await page.evaluate(() => {
      window.testMap.shroudMode = false;
      window.testMap.beaconMode = true;
      window.testMap.beaconHover = 20;
      window.testMap.beaconPreviewCount = 12;
      window.testView.updateReveal(window.testMap);
    });
    assert.equal(await page.locator("#mwi-labyrinth-beacon-hover").textContent(), "+12");
    assert.equal(await page.locator("#mwi-labyrinth-beacon-hover").getAttribute("data-center"), "true");

    // 8. Native queue hides redundant route chip while keeping rim and SVG spine
    await page.evaluate(() => {
      window.testMap.beaconMode = false;
      window.testMap.beaconHover = null;
      window.testMap.beaconPreviewCount = null;
      window.testMap.nodes[1].insertAdjacentHTML(
        "beforeend",
        '<span class="LabyrinthPanel_queueNumber_fixture">1</span>'
      );
      window.testView.updateReveal(window.testMap);
    });
    assert.equal(await page.locator('[data-id="1"] .mwi-lab-route b').isHidden(), true);
    assert.equal(await page.locator('[data-id="1"] .mwi-lab-route').count(), 1);

    // 9. Clean destroy removes every overlay and grid attribute
    await page.evaluate(() => window.testView.destroy());
    assert.equal(
      await page
        .locator(
          ".mwi-lab-route, #mwi-labyrinth-path-svg, .mwi-lab-entered-tick, .mwi-lab-beacon-pin, .mwi-lab-beacon-range"
        )
        .count(),
      0
    );
    assert.equal(
      await page.locator("[data-mwi-lab-grid],[data-mwi-lab-native-yield],[data-mwi-lab-beacon-center]").count(),
      0
    );
    assert.deepEqual(errors, []);
    await page.close();
  }
  console.log(
    "通过 1440px 与 390px：46px 统一地图显示（SVG 脊线、五档融合胜率条、探照灯轮廓与星标准星、进入竖条、智能退让、零重叠及完整清理）。"
  );
} finally {
  await browser.close();
}
