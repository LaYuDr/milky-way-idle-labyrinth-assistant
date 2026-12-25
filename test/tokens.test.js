const test = require("node:test");
const assert = require("node:assert/strict");
const {
  TOKEN_HRID,
  UPGRADE_DEFINITIONS,
  buildTokenCatalog,
  readTokenBalance,
  createEmptyTokenPlan,
  validateTokenPlan,
  evaluateTokenPlan,
  computeShopCatalogDigest,
  identifyShopCard,
  createTokenStore,
  createTokenController
} = require("../src/features/tokens.js");
const { createTokenView } = require("../src/ui/token-view.js");

function makeState(extra = {}) {
  return {
    character: { id: 42 },
    characterInfo: Object.fromEntries(UPGRADE_DEFINITIONS.map((d) => [d[2], d[5]])),
    characterItemMap: new Map([
      ["token", { itemHrid: TOKEN_HRID, itemLocationHrid: "/item_locations/inventory", count: 500 }]
    ]),
    ...extra
  };
}

const makePlan = (entries, extras = {}) => ({ ...createEmptyTokenPlan(), entries, ...extras });

function createFakeIndexedDB(initial = {}) {
  const stores = new Map([["characters", new Map(Object.entries(initial))]]);
  const db = {
    objectStoreNames: { contains: (name) => stores.has(name) },
    createObjectStore(name) {
      if (!stores.has(name)) stores.set(name, new Map());
    },
    transaction() {
      const tx = {
        oncomplete: null,
        onabort: null,
        onerror: null,
        error: null,
        abort() {
          this.onabort?.();
        },
        objectStore(name) {
          const map = stores.get(name);
          return {
            get(key) {
              const req = { result: undefined, onsuccess: null, onerror: null };
              queueMicrotask(() => {
                req.result = map.has(key) ? map.get(key) : undefined;
                req.onsuccess?.();
              });
              return req;
            },
            put(value, key) {
              const req = { result: key, onsuccess: null, onerror: null };
              map.set(key, value);
              queueMicrotask(() => req.onsuccess?.());
              return req;
            }
          };
        }
      };
      setTimeout(() => tx.oncomplete?.(), 0);
      return tx;
    },
    close() {}
  };
  return {
    stores,
    open() {
      const req = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      queueMicrotask(() => req.onsuccess?.());
      return req;
    }
  };
}

test("14项升级：逐级成本、容量换算、满级与未知等级", () => {
  const s = makeState();
  const catalog = buildTokenCatalog(s);
  assert.equal(catalog.length, 14);
  for (const item of catalog) assert.equal(item.current, 0);
  assert.deepEqual(catalog[0].costs, [800, 1200, 1800, 2600, 3600, 4800]);
  assert.equal(catalog[1].costs.at(-1), 1500);
  assert.equal(catalog[2].costs.at(-1), 640);
  assert.equal(catalog[3].costs.at(-1), 600);
  assert.equal(catalog[4].costs.at(-1), 450);
  assert.equal(catalog[13].costs.at(-1), 960);

  s.characterInfo.labyrinthTorchCap = 140;
  assert.equal(buildTokenCatalog(s)[1].current, 2);
  s.characterInfo.labyrinthCooldownHours = 48;
  assert.equal(buildTokenCatalog(s)[0].current, 6);
  delete s.characterInfo.labyrinthSkillingSuccessLevel;
  assert.equal(buildTokenCatalog(s)[7].current, null);
  s.characterInfo.labyrinthTorchCap = null;
  assert.equal(buildTokenCatalog(s)[1].current, null);
});

test("顺序共用预算、手动预算与部分覆盖状态精确计算", () => {
  const catalog = buildTokenCatalog(makeState());
  const entries = [
    { id: catalog[5].id, target: 5 }, // costs: 40+80+120+160+200 = 600
    { id: catalog[0].id, target: 1 } // cost: 800
  ];
  const res = evaluateTokenPlan(makePlan(entries), catalog, 250);
  assert.equal(res.total, 1400);
  assert.equal(res.available, 250);
  assert.equal(res.remaining, -1150);
  assert.equal(res.groups[0].cost, 600);
  assert.equal(res.groups[0].covered, 3);
  assert.equal(res.groups[0].affordableTarget, 3);
  assert.equal(res.groups[0].budgetState, "partial");
  assert.equal(res.groups[1].covered, 0);
  assert.equal(res.groups[1].budgetState, "outside");

  // Manual budget overrides live balance (including 0)
  const zeroManual = evaluateTokenPlan(makePlan(entries, { budget: 0 }), catalog, 500);
  assert.equal(zeroManual.available, 0);
  assert.equal(zeroManual.remaining, -1400);
  assert.equal(zeroManual.groups[0].budgetState, "outside");

  // Unknown live balance with no manual budget
  const noBal = evaluateTokenPlan(makePlan(entries), catalog, null);
  assert.equal(noBal.available, null);
  assert.equal(noBal.remaining, null);
  assert.equal(noBal.groups[0].budgetState, "unknown");
});

test("真实升级同步剩余成本，未知项阻止累计报价而不让后项免费通过", () => {
  const s = makeState();
  s.characterInfo.labyrinthSkillActionSpeedLevel = 1;
  const catalog = buildTokenCatalog(s);
  const id = catalog[5].id;

  assert.equal(evaluateTokenPlan(makePlan([{ id, target: 3 }]), catalog, 300).total, 200);
  assert.equal(evaluateTokenPlan(makePlan([{ id, target: 1 }]), catalog, 300).groups[0].budgetState, "complete");
  assert.equal(evaluateTokenPlan(makePlan([{ id, target: 13 }]), catalog, 300).total, null);

  const unknown = evaluateTokenPlan(
    makePlan([
      { id: "/labyrinth_shop_items/missing", target: 1 },
      { id, target: 2 }
    ]),
    catalog,
    1000
  );
  assert.equal(unknown.total, null);
  assert.equal(unknown.groups[0].budgetState, "unknown");
  assert.equal(unknown.groups[1].budgetState, "unknown");
});

test("兑换使用实时目录价格和产出，拒绝非代币价格与损坏条目，支持大数量兑换", () => {
  const item = {
    hrid: "/labyrinth_shop_items/test",
    itemHrid: "/items/test",
    cost: { itemHrid: TOKEN_HRID, count: 25 },
    outputCount: 5
  };
  const catalog = buildTokenCatalog(
    makeState(),
    { labyrinthShopItemDetailMap: { a: item, b: { ...item, cost: { itemHrid: "/items/coin", count: 1 } } } },
    () => "测试碎片"
  );
  assert.equal(catalog.length, 15);
  assert.equal(catalog.at(-1).output, 5);
  assert.equal(catalog.at(-1).name, "测试碎片");

  const small = evaluateTokenPlan(makePlan([{ id: item.hrid, target: 3 }]), catalog, 100);
  assert.equal(small.total, 75);
  assert.equal(small.remaining, 25);
  assert.equal(small.groups[0].budgetState, "within");

  const huge = evaluateTokenPlan(makePlan([{ id: item.hrid, target: 1000000 }]), catalog, 112);
  assert.equal(huge.total, 25000000);
  assert.equal(huge.groups[0].covered, 4);
  assert.equal(huge.groups[0].budgetState, "partial");
});

test("背包余额不混入其他存放位置与异角色数据，未知数据不当零", () => {
  const s = makeState();
  s.characterItemMap.set("other", { itemHrid: TOKEN_HRID, itemLocationHrid: "/item_locations/market", count: 999 });
  assert.equal(readTokenBalance(s), 500);
  assert.equal(readTokenBalance({}), null);
  assert.equal(readTokenBalance({ characterItemMap: new Map() }), 0);

  s.characterItemMap.get("token").count = -1;
  assert.equal(readTokenBalance(s), null);

  const foreign = makeState();
  foreign.characterItemMap.set("foreign", {
    characterId: 99,
    itemHrid: TOKEN_HRID,
    itemLocationHrid: "/item_locations/inventory",
    count: 100
  });
  assert.equal(readTokenBalance(foreign), null);
});

test("无效方案校验明确拒绝，轻量目录摘要响应价格与等级变化", () => {
  for (const p of [
    makePlan([], { budget: -1 }),
    makePlan([], { budget: 1.5 }),
    makePlan([{ id: "__proto__", target: 1 }]),
    makePlan([{ id: "/items/a", target: 1000001 }]),
    makePlan([
      { id: "/items/a", target: 1 },
      { id: "/items/a", target: 2 }
    ])
  ]) {
    assert.throws(() => validateTokenPlan(p));
  }

  const s = makeState();
  const init = {
    labyrinthShopItemDetailMap: {
      a: {
        hrid: "/labyrinth_shop_items/a",
        itemHrid: "/items/a",
        cost: { itemHrid: TOKEN_HRID, count: 10 },
        outputCount: 1
      }
    }
  };
  const d1 = computeShopCatalogDigest(s, init, null, "42", "zh-CN");
  s.characterInfo.labyrinthTorchCap = 120;
  const d2 = computeShopCatalogDigest(s, init, null, "42", "zh-CN");
  assert.notEqual(d1, d2);
});

test("原生商店卡片识别：React key、图标、同物品价格与数量消歧、未知拒绝", () => {
  const init = {
    labyrinthShopItemDetailMap: {
      a: {
        hrid: "/labyrinth_shop_items/shard_1",
        itemHrid: "/items/labyrinth_shard",
        outputCount: 1,
        cost: { itemHrid: TOKEN_HRID, count: 10 }
      },
      b: {
        hrid: "/labyrinth_shop_items/shard_5",
        itemHrid: "/items/labyrinth_shard",
        outputCount: 5,
        cost: { itemHrid: TOKEN_HRID, count: 45 }
      },
      c: {
        hrid: "/labyrinth_shop_items/scroll",
        itemHrid: "/items/processing_scroll",
        outputCount: 1,
        cost: { itemHrid: TOKEN_HRID, count: 30 }
      }
    }
  };
  const catalog = buildTokenCatalog(makeState(), init, (hrid) => (hrid.includes("shard") ? "精炼碎片" : "加工卷轴"));
  const fakeCard = ({ className, reactKey, href, name, price }) => {
    const iconNode = href
      ? {
          closest: () => null,
          getAttribute: (attr) => (attr === "href" ? href : null)
        }
      : null;
    const node = {
      className,
      querySelector(selector) {
        if (selector.includes("LabyrinthPanel_iconContainer")) {
          return { querySelectorAll: () => (iconNode ? [iconNode] : []) };
        }
        if (selector.includes("LabyrinthPanel_name")) return name ? { textContent: name } : null;
        if (selector.includes("LabyrinthPanel_price")) return price ? { textContent: price } : null;
        return null;
      },
      querySelectorAll: () => (iconNode ? [iconNode] : [])
    };
    if (reactKey) node.__reactFiber$test = { key: reactKey };
    return node;
  };

  assert.equal(
    identifyShopCard(
      fakeCard({ className: "LabyrinthPanel_upgrade__x", reactKey: "/labyrinth_upgrades/cooldown" }),
      catalog
    ),
    "/labyrinth_upgrades/cooldown"
  );
  assert.equal(
    identifyShopCard(
      fakeCard({ className: "LabyrinthPanel_upgrade__x", href: "/static/misc.svg#labyrinth_skilling_success" }),
      catalog
    ),
    "/labyrinth_upgrades/skilling_success"
  );
  assert.equal(
    identifyShopCard(
      fakeCard({
        className: "LabyrinthPanel_item__x",
        href: "/static/items.svg#labyrinth_shard",
        name: "5 精炼碎片",
        price: "45"
      }),
      catalog
    ),
    "/labyrinth_shop_items/shard_5"
  );
  assert.equal(
    identifyShopCard(
      fakeCard({ className: "LabyrinthPanel_item__x", href: "/static/items.svg#processing_scroll" }),
      catalog
    ),
    "/labyrinth_shop_items/scroll"
  );
  assert.equal(
    identifyShopCard(
      fakeCard({ className: "LabyrinthPanel_item__x", href: "/static/items.svg#unknown_item", name: "未知商品" }),
      catalog
    ),
    null
  );
});

test("代币持久化存储：按角色存取、保留旧版 runs 字段且拒绝不兼容 schema 不覆盖原数据", async () => {
  const legacyRuns = [{ startedAt: "2026-11-01", tokens: 120 }];
  const fakeIdb = createFakeIndexedDB({
    42: {
      schema: 1,
      plan: { entries: [{ id: "/labyrinth_upgrades/cooldown", target: 2 }], budget: 900 },
      runs: legacyRuns
    },
    99: { schema: 2, plan: { entries: [], budget: null } }
  });
  const store = createTokenStore({ indexedDB: fakeIdb });

  const loaded = await store.load("42");
  assert.deepEqual(loaded, { entries: [{ id: "/labyrinth_upgrades/cooldown", target: 2 }], budget: 900 });

  await store.savePlan("42", { entries: [{ id: "/labyrinth_upgrades/torch_cap", target: 3 }], budget: 1500 });
  const rawAfter = fakeIdb.stores.get("characters").get("42");
  assert.deepEqual(rawAfter.runs, legacyRuns, "existing runs preserved without wiping");
  assert.deepEqual(rawAfter.plan, { entries: [{ id: "/labyrinth_upgrades/torch_cap", target: 3 }], budget: 1500 });

  // Incompatible schema=2 rejects on both load and save without overwriting original record
  await assert.rejects(() => store.load("99"), /保留/);
  await assert.rejects(() => store.savePlan("99", createEmptyTokenPlan()), /保留/);
  assert.equal(fakeIdb.stores.get("characters").get("99").schema, 2);
  store.close();
});

test("内联商店预算条：卡片步进不冒泡触发购买、增量复用 chip、支持清空与撤销", async () => {
  const fakeIdb = createFakeIndexedDB();
  const state = makeState();
  let lastSnap = null;
  const controller = createTokenController({
    getGameState: () => state,
    getInitClientData: () => ({}),
    indexedDB: fakeIdb,
    onUpdate: (snap) => {
      lastSnap = snap;
      view.refresh(snap);
    }
  });

  // Minimal DOM supporting querySelector / matches / stopPropagation for token-view
  class El {
    constructor(tag) {
      this.nodeType = 1;
      this.tagName = tag.toUpperCase();
      this.id = "";
      this.className = "";
      this.type = "";
      this.min = "";
      this.max = "";
      this.step = "";
      this.value = "";
      this.placeholder = "";
      this.title = "";
      this.hidden = false;
      this.disabled = false;
      this.validity = { badInput: false };
      this.dataset = {};
      this.style = {};
      this.attrs = new Map();
      this.parentElement = null;
      this.children = [];
      this.listeners = new Map();
      this._text = "";
      this._innerHTML = "";
      this.classList = {
        add: (...names) => {
          const s = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const n of names) s.add(n);
          this.className = [...s].join(" ");
        },
        contains: (name) => this.className.split(/\s+/).includes(name)
      };
    }
    get textContent() {
      return this.children.length ? this.children.map((c) => c.textContent).join("") : this._text;
    }
    set textContent(v) {
      this.children = [];
      this._text = String(v ?? "");
    }
    get innerHTML() {
      return this._innerHTML;
    }
    set innerHTML(html) {
      this._innerHTML = String(html);
      // Build the expected token bar structure when bar.innerHTML is assigned
      if (this.id === "mwi-labyrinth-token-bar") {
        this.children = [];
        const budget = new El("input");
        budget.setAttribute("data-token-budget", "");
        const total = new El("strong");
        total.setAttribute("data-token-total", "");
        const remBox = new El("span");
        remBox.setAttribute("data-token-remaining-box", "");
        const rem = new El("strong");
        rem.setAttribute("data-token-remaining", "");
        remBox.append(rem);
        const err = new El("span");
        err.className = "mwi-labyrinth-calc-token-error";
        err.hidden = true;
        const retry = new El("button");
        retry.dataset.tokenAction = "retry";
        retry.setAttribute("data-token-action", "retry");
        retry.hidden = true;
        const undo = new El("button");
        undo.dataset.tokenAction = "undo";
        undo.setAttribute("data-token-action", "undo");
        undo.hidden = true;
        const clear = new El("button");
        clear.dataset.tokenAction = "clear";
        clear.setAttribute("data-token-action", "clear");
        clear.hidden = true;
        const list = new El("div");
        list.className = "mwi-labyrinth-calc-token-list";
        list.hidden = true;
        this.append(budget, total, remBox, err, retry, undo, clear, list);
      }
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.body || cur === doc.head) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    get lastElementChild() {
      return this.children.at(-1) || null;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (n.parentElement) n.remove();
        n.parentElement = this;
        this.children.push(n);
      }
    }
    insertBefore(node, ref) {
      if (node.parentElement) node.remove();
      node.parentElement = this;
      const idx = ref ? this.children.indexOf(ref) : -1;
      if (idx >= 0) this.children.splice(idx, 0, node);
      else this.children.push(node);
      return node;
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    setAttribute(k, v) {
      this.attrs.set(k, String(v));
    }
    getAttribute(k) {
      return this.attrs.has(k) ? this.attrs.get(k) : null;
    }
    removeAttribute(k) {
      this.attrs.delete(k);
    }
    hasAttribute(k) {
      return this.attrs.has(k);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(type, extra = {}) {
      let stopped = false;
      const event = {
        target: this,
        stopPropagation() {
          stopped = true;
        },
        preventDefault() {},
        ...extra
      };
      let cur = this;
      while (cur && !stopped) {
        for (const fn of [...(cur.listeners.get(type) || [])]) fn(event);
        cur = cur.parentElement;
      }
    }
    getClientRects() {
      return [{ width: 400, height: 300 }];
    }
    focus() {}
    blur() {}
    select() {}
    matchesOne(sel) {
      const s = sel.trim();
      if (s.startsWith(":scope > .")) return this.classList.contains(s.slice(10));
      if (s.startsWith(".")) return this.classList.contains(s.slice(1));
      if (s.startsWith('[class*="') && s.endsWith('"]')) {
        return this.className.includes(s.slice(9, -2));
      }
      const attrEq = s.match(/^\[([a-z0-9-]+)="([^"]+)"\]$/i);
      if (attrEq) {
        const camel = attrEq[1].replace(/^data-/, "").replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        return this.attrs.get(attrEq[1]) === attrEq[2] || this.dataset[camel] === attrEq[2];
      }
      const attrHas = s.match(/^\[([a-z0-9-]+)\]$/i);
      if (attrHas) {
        const camel = attrHas[1].replace(/^data-/, "").replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        return this.attrs.has(attrHas[1]) || camel in this.dataset;
      }
      return false;
    }
    matches(selector) {
      return selector.split(",").some((part) => this.matchesOne(part));
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    querySelectorAll(selector) {
      if (selector.startsWith(":scope > ")) {
        return this.children.filter((c) => c.matches(selector));
      }
      const out = [];
      const walk = (node) => {
        for (const c of node.children) {
          if (c.matches(selector)) out.push(c);
          walk(c);
        }
      };
      walk(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
  }

  const head = new El("head");
  const body = new El("body");
  const shopTab = new El("div");
  shopTab.className = "LabyrinthPanel_labyrinthShopTab__1";
  const card = new El("div");
  card.className = "LabyrinthPanel_upgrade__1";
  card.__reactFiber$test = { key: "/labyrinth_upgrades/skill_action_speed" };
  const cardName = new El("div");
  cardName.className = "LabyrinthPanel_name__1";
  cardName.textContent = "生活行动速度";
  card.append(cardName);
  let nativeBuyClicks = 0;
  card.addEventListener("click", () => {
    nativeBuyClicks += 1;
  });
  shopTab.append(card);
  body.append(shopTab);

  const doc = {
    head,
    body,
    activeElement: null,
    createElement: (tag) => new El(tag),
    createElementNS: (_ns, tag) => new El(tag),
    getElementById: (id) =>
      body.querySelectorAll("*").find((n) => n.id === id) || head.children.find((n) => n.id === id) || null,
    querySelectorAll: (sel) => body.querySelectorAll(sel)
  };
  const win = { setTimeout, clearTimeout };
  const view = createTokenView({ doc, win, tokenController: controller });

  controller.refresh(true);
  await new Promise((resolve) => {
    setTimeout(resolve, 20);
  });
  assert.equal(lastSnap.loaded, true);

  // Clicking '+' on card adds upgrade to plan and MUST NOT bubble to native card buy handler
  const incBtn = card.querySelector('[data-token-action="inc"]');
  assert.ok(incBtn);
  incBtn.dispatchEvent("click");
  assert.equal(nativeBuyClicks, 0, "clicking planner '+' must never bubble to native buy card");
  const bar = shopTab.lastElementChild;
  assert.equal(bar.id, "mwi-labyrinth-token-bar");
  assert.equal(bar.querySelector("[data-token-total]").textContent, "40");
  assert.equal(bar.querySelector("[data-token-remaining]").textContent, "460");

  // Incremental chip update reuses exact same chip DOM node on second '+' click
  const listEl = bar.querySelector(".mwi-labyrinth-calc-token-list");
  const firstChip = listEl.children[0];
  assert.ok(firstChip);
  incBtn.dispatchEvent("click");
  assert.equal(bar.querySelector("[data-token-total]").textContent, "120");
  assert.strictEqual(listEl.children[0], firstChip, "incremental diff reuses existing chip DOM node");

  // Clear + Undo restores exact plan
  bar.querySelector('[data-token-action="clear"]').dispatchEvent("click");
  assert.equal(bar.querySelector("[data-token-total]").textContent, "0");
  assert.equal(bar.querySelector('[data-token-action="undo"]').hidden, false);
  bar.querySelector('[data-token-action="undo"]').dispatchEvent("click");
  assert.equal(bar.querySelector("[data-token-total]").textContent, "120");

  view.destroy();
  controller.destroy();
});
