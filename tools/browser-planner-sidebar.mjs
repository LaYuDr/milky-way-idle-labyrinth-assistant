import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright";
import { ARTIFACT, ROOT } from "./project.mjs";

const workspace = process.argv[2];
const packages = {
  迷宫助手: path.join(ROOT, "dist", ARTIFACT)
};
if (workspace)
  for (const [name, file] of [
    ["公会助手", "dist/milky-way-idle-guild-assistant.user.js"],
    ["强化助手", "dist/mwi-layu-enhancement.user.js"],
    ["资产助手", "deliverables/mwi-layu-assets.user.js"],
    ["邀请助手", "dist/mwi-guild-invite-tracker.user.js"],
    ["配装助手", "deliverables/mwi_combat_loadout_archive.user.js"]
  ])
    packages[name] = path.resolve(workspace, name, file);

const scripts = await Promise.all(
  Object.entries(packages).map(async ([name, file]) => {
    const bundle = await fs.readFile(file, "utf8");
    const parts = bundle.split(/^\/\/ (?:SOURCE: |---- ).*planner-sidebar-link\.js(?: ----)?\r?$/m);
    assert.equal(parts.length, 2, `${name} should bundle the sidebar module once`);
    return [name, parts[1].split(/^\/\/ (?:SOURCE: |---- )/m, 1)[0].trim()];
  })
);

const destinations = ["https://layu.love/#labyrinth", "https://layu.love/#simulator"];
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
  <div id="root"></div></html>`;
const gameRow = '<div class="NavigationBar_minorNavigationLink__fixture"><span>News</span></div>';
const toolsRow = '<div class="NavigationBar_minorNavigationLink__fixture" data-mwitools-external-link="true">Q7</div>';

async function openFixture(browser, url, width = 900) {
  const context = await browser.newContext({ viewport: { width, height: 700 }, locale: "en-US" });
  await context.route("**/*", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: fixture
    })
  );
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

const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  for (const [name, source] of scripts) {
    const { context, page, run } = await openFixture(browser, gameUrl);
    try {
      await run(name, source);
      assert.equal(await page.locator(selector).count(), 0);
      await mountSidebar(page, sidebar.replace("</div>", `${gameRow}</div>`));
      await assertTopLinks(page, english, ["News"]);
      console.log(`PASS ${name} standalone`);
    } finally {
      await context.close();
    }
  }

  for (const width of [390, 440, 680, 900, 1440]) {
    const { context, page, run } = await openFixture(browser, worldUrl, width);
    try {
      await page.evaluate(() => globalThis.localStorage.setItem("i18nextLng", "zh-CN"));
      // Run all copies in separate isolated worlds, alternating which one starts first.
      for (const [name, source] of width < 900 ? scripts : [...scripts].reverse()) await run(name, source);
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
        await planner.waitForURL(url);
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
