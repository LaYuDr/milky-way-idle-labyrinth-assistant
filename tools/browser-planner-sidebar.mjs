/* global document */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { loadRuntimeScript } from "./browser-common.mjs";

const workspace = process.argv[2];
const runtime = await loadRuntimeScript();

const scripts = [["迷宫助手", runtime]];
if (workspace) {
  for (const [name, file] of [
    ["公会助手", "dist/milky-way-idle-guild-assistant.user.js"],
    ["强化助手", "dist/mwi-layu-enhancement.user.js"],
    ["资产助手", "deliverables/mwi-layu-assets.user.js"],
    ["邀请助手", "dist/mwi-guild-invite-tracker.user.js"],
    ["配装助手", "deliverables/mwi_combat_loadout_archive.user.js"]
  ]) {
    const bundle = await fs.readFile(path.resolve(workspace, name, file), "utf8");
    scripts.push([name, bundle]);
  }
}

const destinations = [
  "https://layu.love/?mwi_entry=labyrinth#labyrinth",
  "https://layu.love/?mwi_entry=simulator#simulator"
];
const chinese = ["迷宫配装优化 LAYU", "超级战斗模拟器 LAYU"];
const english = ["Labyrinth Gear Optimizer LAYU", "Super Combat Simulator LAYU"];
const gameUrl = "https://www.milkywayidle.com/game";
const worldUrl = "https://www.milkywayidlecn.com/game";
const selector = "[data-layu-planner-sidebar-link]";
const sidebar = '<div class="NavigationBar_minorNavigationLinks__fixture"></div>';
const fixture = `<!doctype html><html lang="en">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <style>
    html { color-scheme: dark; }
    #root { width: min(100%, 14rem); }
    @media (max-width: 420px) { #root { width: min(100%, 12rem); } }
    [class*="NavigationBar_minorNavigationLinks__"] { display: flex; flex-direction: column; gap: 2px; }
    .NavigationBar_minorNavigationLink__fixture { display: flex; align-items: center; gap: 8px; margin: 0 10px 4px; padding: 4px 8px; background: #26273a; font: 500 13px/1.4 system-ui; }
  </style>
  <div class="GamePage_fixture"></div>
  <div id="root"></div></html>`;
const gameRow = '<div class="NavigationBar_minorNavigationLink__fixture"><span>News</span></div>';
const toolsRow = '<div class="NavigationBar_minorNavigationLink__fixture" data-mwitools-external-link="true">Q7</div>';

const FAVICON_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
  "base64"
);

async function openFixture(browser, url, width = 900) {
  const context = await browser.newContext({ viewport: { width, height: 700 }, locale: "en-US" });
  await context.route("**/*", (route) => {
    const reqUrl = new URL(route.request().url());
    if (reqUrl.hostname === "layu.love" && reqUrl.pathname === "/favicon.ico") {
      return route.fulfill({ contentType: "image/png", body: FAVICON_PNG });
    }
    if (reqUrl.hostname === "layu.love" || reqUrl.hostname === "layu.shapez.ltd") {
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><script>
          const id = new URL(location.href).searchParams.get('handoff');
          addEventListener('message', e => {
            if (e.data?.id !== id) return;
            if (e.data.type === 'mwi-planner-offer') e.source.postMessage({type:'mwi-planner-ready',id},e.origin);
            if (e.data.type === 'mwi-planner-delivery') {
              window.fixtureDelivery = e.data.payload;
              document.title = e.data.kind + ':' + e.data.payload.schema;
            }
          });</script>`
      });
    }
    return route.fulfill({ contentType: "text/html", body: fixture });
  });
  const page = await context.newPage();
  await page.goto(url);
  const cdp = await context.newCDPSession(page);
  const { frameTree } = await cdp.send("Page.getFrameTree");
  return {
    context,
    page,
    async run(name, expression) {
      const { executionContextId } = await cdp.send("Page.createIsolatedWorld", {
        frameId: frameTree.frame.id,
        worldName: name
      });
      const { exceptionDetails } = await cdp.send("Runtime.evaluate", { contextId: executionContextId, expression });
      assert.equal(exceptionDetails, undefined, JSON.stringify(exceptionDetails));
    }
  };
}

async function mountSidebar(page, html) {
  await page.locator("#root").evaluate((root, markup) => {
    root.innerHTML = markup;
  }, html);
}

async function assertTopLinks(page, names, otherRows) {
  const links = page.locator(selector);
  await links.nth(1).waitFor();
  assert.deepEqual(await links.allTextContents(), names);
  assert.deepEqual(await links.evaluateAll((nodes) => nodes.map((node) => node.href)), destinations);
  const rows = await page
    .locator('[class*="NavigationBar_minorNavigationLinks__"] > *')
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-layu-planner-sidebar-link") ?? node.textContent)
    );
  assert.deepEqual(rows, ["labyrinth", "simulator", ...otherRows]);
}

const stateSetupSnippet = `
  (() => {
    const state = {
      character: { id: 51, name: "Entry QA" },
      characterSkillMap: { "/skills/attack": { level: 5, experience: 100 } },
      characterItemMap: {},
      characterLabyrinth: null
    };
    const gamePage = document.querySelector(".GamePage_fixture");
    if (gamePage) gamePage.__reactFiber$fixture = { return: { stateNode: { state } } };
    globalThis.mwi = { game: { state } };
  })();
`;

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const [name, source] of scripts) {
    const { context, page, run } = await openFixture(browser, gameUrl);
    try {
      // Each copy runs in its own JS world with synthetic game state and no sync userscript.
      await run(name, stateSetupSnippet + source);
      assert.equal(await page.locator(selector).count(), 0);
      await mountSidebar(page, sidebar.replace("</div>", `${gameRow}</div>`));
      await assertTopLinks(page, english, ["News"]);
      for (const [index, link] of (await page.locator(selector).all()).entries()) {
        const pending = page.waitForEvent("popup");
        await link.click({ button: index === 0 ? "left" : "middle" });
        const popup = await pending;
        await popup.waitForFunction(() => document.title === "bundle:mwi-planner-sync-v2");
        assert.equal(await popup.evaluate(() => globalThis.fixtureDelivery.snapshots[0]?.characterId), 51);
        await popup.close();
      }
      console.log(`PASS ${name} standalone, both entries with character snapshot`);
    } finally {
      await context.close();
    }
  }

  for (const width of [390, 440, 680, 900, 1440]) {
    const { context, page, run } = await openFixture(browser, worldUrl, width);
    try {
      await page.evaluate(() => globalThis.localStorage.setItem("i18nextLng", "zh-CN"));
      // Run all copies in separate isolated worlds, alternating which one starts first.
      for (const [name, source] of width < 900 ? scripts : [...scripts].reverse()) {
        await run(name, stateSetupSnippet + source);
      }
      await mountSidebar(page, sidebar.replace("</div>", `${gameRow}</div>`));
      await assertTopLinks(page, chinese, ["News"]);
      const links = page.locator(selector);
      const typeStyles = await page.locator('[class*="NavigationBar_minorNavigationLinks__"] > *').evaluateAll((rows) =>
        rows.map((row) => {
          const { fontFamily, fontSize, fontStyle, fontWeight, lineHeight } = globalThis.getComputedStyle(row);
          return { fontFamily, fontSize, fontStyle, fontWeight, lineHeight };
        })
      );
      assert.deepEqual(typeStyles.slice(0, 2), [typeStyles[2], typeStyles[2]]);
      const presentation = await links.evaluateAll((nodes) =>
        nodes.map((link) => ({
          fits: link.scrollWidth === link.clientWidth,
          color: globalThis.getComputedStyle(link).color,
          children: link.childElementCount
        }))
      );
      assert.deepEqual(
        presentation,
        Array.from({ length: 2 }, () => ({ fits: true, color: "rgb(255, 173, 201)", children: 0 })),
        `labels match the native typography and fit at ${width}px`
      );
      await page.locator('[class*="NavigationBar_minorNavigationLinks__"]').evaluate((list, markup) => {
        list.insertAdjacentHTML("afterbegin", markup);
      }, toolsRow);
      await assertTopLinks(page, chinese, ["Q7", "News"]);
      await links.first().evaluate((node) => node.remove());
      await assertTopLinks(page, chinese, ["Q7", "News"]);
      await links.last().evaluate((node) => node.remove());
      await assertTopLinks(page, chinese, ["Q7", "News"]);
      await mountSidebar(page, sidebar.replace("</div>", `${toolsRow}${gameRow}</div>`));
      await assertTopLinks(page, chinese, ["Q7", "News"]);
      assert.equal(await page.locator("[data-layu-planner-sidebar-owner]").count(), 1);

      for (const [index, url] of destinations.entries()) {
        const link = page.getByRole("link", { name: `${chinese[index]} (在新标签页打开)` });
        assert.equal(await link.getAttribute("rel"), "noopener noreferrer");
        await link.focus();
        const popup = page.waitForEvent("popup");
        await page.keyboard.press("Enter");
        const planner = await popup;
        await planner.waitForFunction(() => document.title === "bundle:mwi-planner-sync-v2");
        const destination = new URL(planner.url());
        assert.equal(destination.origin, new URL(url).origin);
        assert.equal(destination.hash, new URL(url).hash);
        assert.equal(destination.searchParams.get("mwi_entry"), destination.hash.slice(1));
        assert.deepEqual([...destination.searchParams.keys()].sort(), ["handoff", "mwi_entry"]);
        assert.equal(await planner.evaluate(() => globalThis.opener), null);
        await planner.close();
      }

      await page.getByText("News", { exact: true }).evaluate((label) => {
        globalThis.localStorage.setItem("i18nextLng", "zh-TW");
        label.firstChild.nodeValue = "新聞";
      });
      await page.getByRole("link", { name: "迷宮配裝優化 LAYU (在新分頁開啟)" }).waitFor();
      await assertTopLinks(page, ["迷宮配裝優化 LAYU", "超級戰鬥模擬器 LAYU"], ["Q7", "新聞"]);
      console.log(
        `PASS ${width}px · ${scripts.length} scripts · two top links · remount · keyboard navigation · locale`
      );
    } finally {
      await context.close();
    }
  }

  const { context, page, run } = await openFixture(browser, "https://shykai.github.io/MWICombatSimulatorTest/dist/");
  try {
    await mountSidebar(page, sidebar.replace("</div>", `${gameRow}</div>`));
    await run("simulator", scripts[0][1]);
    assert.equal(await page.locator(selector).count(), 0);
  } finally {
    await context.close();
  }
} finally {
  await browser.close();
}
