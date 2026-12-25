/* global window, document, getComputedStyle */
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { CHROME_EXECUTABLE_PATH, loadRuntimeScript } from "./browser-common.mjs";

const runtime = await loadRuntimeScript();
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
            body: `<!doctype html><meta charset="utf-8"><style>body{background:#191c2e;color:#edf0fa;font-family:system-ui}.LabyrinthPanel_roomGrid_fixture{display:grid;grid-template-columns:repeat(8,60px);gap:3px;width:max-content}.LabyrinthPanel_roomCell_fixture{position:relative;width:60px;height:60px;background:#191b24;color:white}.label{position:absolute;top:2px;left:2px}</style><main class="GamePage_fixture"><div class="LabyrinthPanel_activeRun_fixture"><div class="LabyrinthPanel_roomGrid_fixture">${Array.from({ length: 64 }, (_, i) => `<div class="LabyrinthPanel_roomCell_fixture ${i === 0 ? "LabyrinthPanel_clearedRoom_fixture" : ""}" data-room-x="${i % 8}" data-room-y="${Math.floor(i / 8)}"><span class="label">${i}</span></div>`).join("")}</div></div><div class="LabyrinthPanel_bottomArea_fixture"><div class="LabyrinthPanel_supplyWithButton_fixture"><svg><use href="#expert_beacon"></use></svg><button id="beacon-btn">使用</button></div></div></main>`
          })
        : route.abort()
    );
    const page = await context.newPage();
    await page.goto("https://beacon-fill.fixture.invalid/");
    await page.evaluate(() => {
      window.fixtureState = {
        character: { id: "beacon-fill" },
        characterLabyrinth: {
          startedAt: "fill-run",
          currentFloor: 1,
          beaconItemHrid: "/items/expert_beacon",
          beaconCount: 3,
          roomData: Array.from({ length: 8 }, () => Array(8).fill(null))
        }
      };
      document.querySelector(".GamePage_fixture").__reactFiber$fixture = {
        return: { stateNode: { state: window.fixtureState } }
      };
    });
    await page.addScriptTag({ content: runtime });
    await page.locator(".mwi-lab-beacons").waitFor({ state: "visible" });

    for (const zoom of [0.5, 1, 2]) {
      await page.evaluate((z) => {
        document.querySelector(".LabyrinthPanel_roomGrid_fixture").style.zoom = String(z);
        window.__mwiLabyrinthAssistant.refresh();
      }, zoom);
      const result = await page.evaluate(() => {
        const cells = [...document.querySelectorAll("[data-mwi-lab-beacon-fill]")];
        const nodes = [...document.querySelectorAll("[data-room-x][data-room-y]")];
        return {
          count: cells.length,
          colors: cells.every((c) => getComputedStyle(c).backgroundColor === "rgb(72, 107, 125)"),
          labels: cells.every((c) => {
            const l = c.querySelector(".label"),
              r = l.getBoundingClientRect();
            // Hit testing only applies inside the viewport; the zoomed map can scroll.
            if (r.x + 2 >= window.innerWidth || r.y + 2 >= window.innerHeight) return true;
            return document.elementFromPoint(r.x + 2, r.y + 2) === l;
          }),
          known: nodes[0].hasAttribute("data-mwi-lab-beacon-fill")
        };
      });
      assert.deepEqual(result, { count: 13, colors: true, labels: true, known: false });
    }

    await page.evaluate(() => {
      document.querySelector(".LabyrinthPanel_roomGrid_fixture").style.zoom = "1";
      window.fixtureState.characterLabyrinth.beaconCount = 8;
      window.__mwiLabyrinthAssistant.refresh();
    });
    const quantity = page.getByLabel("规划使用数量", { exact: true });
    await quantity.fill("5");
    await quantity.dispatchEvent("change");
    assert.equal(await quantity.inputValue(), "5");
    assert.ok((await page.locator(".mwi-lab-beacon-pin").count()) > 3);
    assert.ok((await page.locator(".mwi-lab-beacon-pin").allTextContents()).includes("1"));
    assert.equal(
      await page
        .locator(".mwi-lab-beacon-pin")
        .first()
        .evaluate((n) => getComputedStyle(n).borderRadius),
      "50%"
    );
    await quantity.fill("0");
    await quantity.dispatchEvent("change");
    assert.equal(await page.locator("[data-mwi-lab-beacon-fill],.mwi-lab-beacon-pin").count(), 0);
    await page.evaluate(() => window.__mwiLabyrinthAssistant.refresh());
    assert.equal(await quantity.inputValue(), "0");
    await page.getByRole("button", { name: "增加一盏" }).click();
    assert.equal(await quantity.inputValue(), "1");
    await quantity.fill("9");
    await quantity.dispatchEvent("change");
    assert.equal(await quantity.getAttribute("aria-invalid"), "true");
    await quantity.fill("8");
    await quantity.dispatchEvent("change");
    const plus = page.getByRole("button", { name: "增加一盏" });
    assert.equal(await plus.isDisabled(), false);
    assert.equal(await page.locator(".mwi-lab-beacon-feedback").count(), 0);
    assert.equal(await page.getByRole("button", { name: "恢复库存限制" }).count(), 0);
    await plus.click();
    assert.equal(await quantity.inputValue(), "8");
    assert.equal(await plus.getAttribute("data-limit"), "true");
    await page.evaluate(() => window.__mwiLabyrinthAssistant.refresh());
    await plus.press("Enter");
    assert.equal(await quantity.inputValue(), "9");
    assert.equal(await quantity.getAttribute("data-overstock"), "true");
    await quantity.fill("12");
    await quantity.dispatchEvent("change");
    await page.evaluate(() => window.__mwiLabyrinthAssistant.refresh());
    assert.equal(await quantity.inputValue(), "12");
    await quantity.fill("65");
    await quantity.dispatchEvent("change");
    assert.equal(await quantity.getAttribute("aria-invalid"), "true");
    await quantity.fill("8");
    await quantity.dispatchEvent("change");
    assert.equal(await quantity.inputValue(), "8");
    await plus.click();
    await quantity.focus();
    assert.equal(await plus.getAttribute("data-limit"), "false");
    await page.getByRole("button", { name: "减少一盏" }).click();
    await page.evaluate(() => {
      window.fixtureState.characterLabyrinth.beaconCount = 2;
      window.__mwiLabyrinthAssistant.refresh();
    });
    assert.equal(await quantity.inputValue(), "1");
    await plus.click();
    await plus.click();
    await plus.click();
    assert.equal(await quantity.inputValue(), "3");
    assert.equal(await quantity.getAttribute("data-overstock"), "true");
    await page.evaluate(() => {
      window.fixtureState.characterLabyrinth.beaconCount = 0;
      window.__mwiLabyrinthAssistant.refresh();
    });
    assert.equal(await quantity.inputValue(), "1");
    assert.equal(await quantity.getAttribute("data-overstock"), "true");
    await page.screenshot({ path: `.workbench/beacon-quantity-${width}.png`, fullPage: true });

    await page.evaluate(() => {
      window.fixtureState.characterLabyrinth.currentFloor = 2;
      window.__mwiLabyrinthAssistant.refresh();
    });
    assert.equal(await quantity.inputValue(), "0");
    await plus.click();
    await plus.click();
    assert.equal(await quantity.inputValue(), "1");
    assert.ok(await page.locator(".mwi-lab-beacon-pin").count());
    await quantity.fill("64");
    await quantity.dispatchEvent("change");
    assert.equal(await plus.isDisabled(), true);

    await page.evaluate(() => {
      window.fixtureState.characterLabyrinth.beaconItemHrid = "/items/basic_beacon";
      window.__mwiLabyrinthAssistant.refresh();
    });
    assert.equal(await quantity.inputValue(), "0");
    await plus.click();
    await plus.click();
    await page.evaluate(() => {
      window.fixtureState.characterLabyrinth.beaconItemHrid = "/items/expert_beacon";
      window.fixtureState.characterLabyrinth.beaconCount = null;
      window.__mwiLabyrinthAssistant.refresh();
    });
    assert.equal(await plus.isDisabled(), true);
    assert.equal(await quantity.isDisabled(), true);
    assert.equal(await page.locator(".mwi-lab-beacon-pin").count(), 0);

    await page.evaluate(() => {
      window.fixtureState.characterLabyrinth.beaconCount = 2;
      window.__mwiLabyrinthAssistant.refresh();
    });
    await plus.click();
    await page.evaluate(() => {
      document.querySelector("#beacon-btn").textContent = "X";
      window.__mwiLabyrinthAssistant.refresh();
      window.savedPins = [...document.querySelectorAll(".mwi-lab-beacon-pin")];
    });
    assert.equal(await page.locator("[data-mwi-lab-beacon-fill]").count(), 0);
    const hover = page.locator("#mwi-labyrinth-beacon-hover");
    assert.equal(await hover.count(), 0);

    await page.evaluate(() => {
      const nodes = [...document.querySelectorAll("[data-room-x][data-room-y]")];
      nodes[22].classList.add("LabyrinthPanel_supplyHover_fixture");
      for (const idx of [6, 13, 14, 15, 20, 21, 22, 23, 29, 30, 31, 38]) {
        nodes[idx].classList.add("LabyrinthPanel_beaconPreview_fixture");
      }
      window.__mwiLabyrinthAssistant.refresh();
    });
    assert.equal(await hover.textContent(), "+12");
    assert.equal(
      await page.evaluate(() => {
        const current = [...document.querySelectorAll(".mwi-lab-beacon-pin")];
        return current.length === window.savedPins.length && current.every((n, i) => n === window.savedPins[i]);
      }),
      true,
      "hover updates must reuse existing beacon pin DOM nodes"
    );
    assert.equal(await page.locator("#mwi-labyrinth-planner .mwi-lab-beacon-hover-preview").count(), 0);

    await page.addStyleTag({
      content:
        ".LabyrinthPanel_roomGrid_fixture{grid-template-columns:repeat(8,46px)}.LabyrinthPanel_roomCell_fixture{width:46px;height:46px;display:grid}.LabyrinthPanel_roomCell_fixture>*{grid-area:1/1}"
    });
    for (const zoom of [0.5, 1, 2]) {
      await page.evaluate((z) => {
        const grid = document.querySelector(".LabyrinthPanel_roomGrid_fixture");
        grid.style.zoom = String(z);
        document.querySelectorAll("[data-room-x][data-room-y]")[22].querySelector(".label").hidden = true;
        window.__mwiLabyrinthAssistant.refresh();
      }, zoom);
      assert.equal(
        await hover.evaluate((n) => {
          const nodes = [...document.querySelectorAll("[data-room-x][data-room-y]")];
          const r = n.getBoundingClientRect(),
            c = n.parentElement.getBoundingClientRect();
          return (
            n.parentElement === nodes[22] &&
            r.left >= c.left &&
            r.right <= c.right &&
            r.top >= c.top &&
            r.bottom <= c.bottom &&
            n.style.top === "3px" &&
            n.offsetWidth === 32 &&
            n.offsetHeight === 20 &&
            getComputedStyle(n).fontSize === "12px" &&
            getComputedStyle(n).pointerEvents === "none"
          );
        }),
        true
      );
    }

    await quantity.fill("0");
    await quantity.dispatchEvent("change");
    assert.equal(await hover.isVisible(), true);
    await page.evaluate(() => {
      const nodes = [...document.querySelectorAll("[data-room-x][data-room-y]")];
      nodes.forEach((n) =>
        n.classList.remove("LabyrinthPanel_supplyHover_fixture", "LabyrinthPanel_beaconPreview_fixture")
      );
      nodes[0].querySelector(".label").hidden = true;
      nodes[0].classList.add("LabyrinthPanel_supplyHover_fixture");
      window.__mwiLabyrinthAssistant.refresh();
    });
    assert.equal(await hover.textContent(), "+0");
    await page.evaluate(() => {
      document
        .querySelectorAll("[data-room-x][data-room-y]")
        .forEach((n) =>
          n.classList.remove("LabyrinthPanel_supplyHover_fixture", "LabyrinthPanel_beaconPreview_fixture")
        );
      document.querySelector("#beacon-btn").textContent = "使用";
      window.__mwiLabyrinthAssistant.refresh();
      window.__mwiLabyrinthAssistant.destroy();
    });
    assert.equal(await page.locator("[data-mwi-lab-beacon-fill]").count(), 0);
    assert.equal(
      await page
        .locator(".LabyrinthPanel_roomCell_fixture")
        .first()
        .evaluate((c) => getComputedStyle(c).backgroundColor),
      "rgb(25, 27, 36)"
    );
    await context.close();
  }
  console.log(
    "通过：桌面及窄屏库存解锁、键盘反馈、库存变化、换层复位、未知库存保护；蓝灰底色、原生文字点击、50%—200%缩放、原生预览让位和销毁恢复。"
  );
} finally {
  await browser.close();
}
