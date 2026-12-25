const test = require("node:test");
const assert = require("node:assert/strict");
const { DOM_IDS, LABYRINTH_COMBAT_ROOM_TYPE } = require("../src/core/config.js");
const { createRoomPreviewTooltip } = require("../src/ui/tooltip.js");

function createPreviewFixture(extraOpts = {}) {
  const frames = new Map();
  let nextId = 0;

  class MockElement {
    constructor(tagName) {
      this.nodeType = 1;
      this.tagName = tagName.toUpperCase();
      this.id = "";
      this.className = "";
      this.dataset = {};
      this.style = { display: "none", left: "", top: "", maxHeight: "" };
      this.attributes = new Map();
      this.parentElement = null;
      this.children = [];
      this.listeners = new Map();
      this._textContent = "";
      this.isConnected = true;
      this.scrollTop = 0;
      this.scrollHeight = 120;
      this.clientHeight = 120;
      this.scrollWidth = 220;
      this.clientWidth = 220;
      this.offsetWidth = 220;
      this.offsetHeight = 120;
      this.tabIndex = -1;
      this.renderCount = 0;
    }
    get childElementCount() {
      return this.children.length;
    }
    get textContent() {
      if (!this.children.length) return this._textContent;
      return this.children.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      if (v === "") this.renderCount += 1;
      for (const c of this.children) c.parentElement = null;
      this.children = [];
      this._textContent = String(v ?? "");
    }
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (n.parentElement) n.remove();
        n.parentElement = this;
        this.children.push(n);
      }
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
    }
    getAttribute(k) {
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    removeAttribute(k) {
      this.attributes.delete(k);
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatch(type, event = {}) {
      for (const fn of [...(this.listeners.get(type) || [])]) fn(event);
    }
    querySelector() {
      return null;
    }
    getBoundingClientRect() {
      return { left: 100, top: 100, width: 48, height: 48 };
    }
  }

  const head = new MockElement("head");
  const body = new MockElement("body");
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    requestAnimationFrame(fn) {
      const id = ++nextId;
      frames.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    }
  };
  const doc = {
    head,
    body,
    documentElement: { clientWidth: 1280, clientHeight: 800 },
    defaultView: win,
    createElement: (tag) => new MockElement(tag),
    getElementById(id) {
      const find = (node) => {
        if (node.id === id) return node;
        for (const c of node.children) {
          const hit = find(c);
          if (hit) return hit;
        }
        return null;
      };
      return find(body) || find(head);
    }
  };

  const tooltip = createRoomPreviewTooltip({
    doc,
    win,
    ...extraOpts
  });

  function makeCell(data) {
    const cell = new MockElement("div");
    body.append(cell);
    tooltip.bindCellPreview(cell, data);
    return cell;
  }

  function flushFrames() {
    for (const [id, fn] of [...frames.entries()]) {
      frames.delete(id);
      fn();
    }
  }

  const emit = (cell, name, x = 10, y = 20) => cell.dispatch(name, { clientX: x, clientY: y });
  const getTip = () => doc.getElementById(DOM_IDS.PREVIEW_TOOLTIP);

  return { tooltip, doc, win, frames, makeCell, flushFrames, emit, getTip };
}

test("生活与战斗详情移入立即显示、移动仅通过 rAF 定位且不重绘 DOM、移开立即隐藏", () => {
  for (const data of [
    { type: "skilling", skillId: "milking", clearChance: 0.85, expectedSecondsPerClear: 45, experiencePerRoom: 5000 },
    {
      type: "combat",
      monsterHrid: "/monsters/cyclops",
      clearChance: 0.72,
      expectedSecondsPerClear: 60,
      upgradeImpact: {}
    }
  ]) {
    const f = createPreviewFixture();
    const tile = f.makeCell(data);
    f.emit(tile, "mouseenter", 10, 20);
    const tip = f.getTip();
    assert.ok(tip);
    assert.equal(tip.style.display, "block");
    assert.equal(tip.style.left, "22px");
    assert.equal(tip.style.top, "32px");
    const rendersAfterEnter = tip.renderCount;

    f.emit(tile, "mousemove", 40, 50);
    assert.equal(f.frames.size, 1);
    f.flushFrames();
    assert.equal(tip.style.left, "52px");
    assert.equal(tip.style.top, "62px");
    assert.equal(tip.renderCount, rendersAfterEnter, "mousemove repositions without re-rendering DOM");

    f.emit(tile, "mouseleave");
    assert.equal(tip.style.display, "none");
    f.tooltip.destroy();
  }
});

test("快速切换房间立即显示新详情，离开取消旧定位更新", () => {
  const f = createPreviewFixture();
  const a = f.makeCell({ title: "房间A", sections: [{ kind: "plain", rows: [{ label: "k", value: "a" }] }] });
  const b = f.makeCell({ title: "房间B", sections: [{ kind: "plain", rows: [{ label: "k", value: "b" }] }] });

  f.emit(a, "mouseenter", 10, 20);
  f.emit(a, "mousemove", 30, 40);
  f.emit(a, "mouseleave");
  assert.equal(f.frames.size, 0);

  f.emit(b, "mouseenter", 70, 80);
  const tip = f.getTip();
  assert.equal(tip.style.display, "block");
  assert.match(tip.textContent, /房间B/);
  assert.equal(tip.style.left, "82px");
  assert.equal(tip.style.top, "92px");

  f.emit(b, "mousemove", 90, 100);
  f.emit(b, "mouseleave");
  f.flushFrames();
  assert.equal(tip.style.display, "none");
  assert.equal(f.frames.size, 0);
  f.tooltip.destroy();
});

test("显示中的详情随数据更新，隐藏后不弹回，已销毁或脱离 DOM 的地块不显示", () => {
  const f = createPreviewFixture();
  const tile = f.makeCell({ title: "旧标题", sections: [{ kind: "plain", rows: [] }] });

  f.emit(tile, "mouseenter", 10, 20);
  const tip = f.getTip();
  assert.match(tip.textContent, /旧标题/);

  f.tooltip.bindCellPreview(tile, { title: "新标题", sections: [{ kind: "plain", rows: [] }] });
  assert.match(tip.textContent, /新标题/);

  f.tooltip.hide();
  f.flushFrames();
  assert.equal(tip.style.display, "none");

  tile.isConnected = false;
  f.emit(tile, "mouseenter", 10, 20);
  assert.equal(tip.style.display, "none");

  tile.isConnected = true;
  f.tooltip.destroy();
  f.emit(tile, "mouseenter", 10, 20);
  assert.equal(f.getTip(), null);
});

test("战斗房悬停拒绝旧属性指纹混入新升级收益，并把精算后的基础胜率同步回缓存与回调", async () => {
  let latestHash = "hash-lv1";
  let hoverCalls = 0;
  let resolveHover = null;
  const staleQueued = [];
  const applied = [];
  const saved = [];

  const f = createPreviewFixture({
    stateReader: {
      getGameState: () => ({ characterLabyrinth: { roomData: [] } }),
      getInitClientData: () => ({})
    },
    getLatestCombatProfileHash: () => latestHash,
    onStaleCombatPreview: (roomKey) => staleQueued.push(roomKey),
    onCombatHoverUpgradeApplied: (cell, raw, base) => applied.push({ cell, clearChance: base.clearChance, raw }),
    resultsStore: {
      saveRoomResult: (_s, key, res) => saved.push({ key, clearChance: res.clearChance })
    },
    combatRunner: {
      evaluateCombatUpgradesOnHover: () => {
        hoverCalls += 1;
        return new Promise((resolve) => {
          resolveHover = resolve;
        });
      }
    }
  });

  // 1. Stale preview (hash-lv0 while current is hash-lv1) must NOT run hover upgrade calc; notify stale instead.
  const staleTile = f.makeCell({
    type: "combat",
    monsterHrid: "/monsters/cyclops",
    baseCombatLevel: 154,
    profileHash: "hash-lv0",
    roomKey: "1,1",
    clearChance: 0.332
  });
  f.emit(staleTile, "mouseenter");
  assert.equal(hoverCalls, 0);
  assert.deepEqual(staleQueued, ["1,1"]);

  // 2. Fresh preview (hash-lv1) runs hover calc and syncs refined baseResult onto preview, save & callback.
  const freshPreview = {
    type: "combat",
    room: { roomType: LABYRINTH_COMBAT_ROOM_TYPE, monsterHrid: "/monsters/cyclops", recommendedLevel: 154 },
    monsterHrid: "/monsters/cyclops",
    baseCombatLevel: 154,
    profileHash: "hash-lv1",
    roomKey: "1,1",
    clearChance: 0.332,
    expectedSecondsPerClear: 322
  };
  const freshTile = f.makeCell(freshPreview);
  f.emit(freshTile, "mouseenter");
  assert.equal(hoverCalls, 1);
  resolveHover({
    profileHash: "hash-lv1",
    failedUpgrades: [],
    baseResult: {
      clearChance: 0.368,
      expectedSecondsPerClear: 295,
      experiencePerHour: 95000,
      experiencePerRoom: 7800,
      combatExperience: { total: 7800 },
      combatMeta: { failureReason: "伤害不足" },
      debug: "refined"
    },
    upgradeImpact: {
      "/labyrinth_upgrades/combat_damage": { level: 3, cost: 160, clearChance: 0.389, experiencePerHour: 102900 }
    }
  });
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(freshPreview.clearChance, 0.368);
  assert.equal(freshPreview.expectedSecondsPerClear, 295);
  assert.equal(freshPreview.upgradeImpact["/labyrinth_upgrades/combat_damage"].clearChance, 0.389);
  assert.equal(applied.at(-1).clearChance, 0.368);
  assert.equal(saved.at(-1).clearChance, 0.368);

  // 3. In-flight profile hash change rejects mismatched outcome instead of mixing stale results.
  const racePreview = {
    type: "combat",
    monsterHrid: "/monsters/cyclops",
    baseCombatLevel: 154,
    profileHash: "hash-lv1",
    roomKey: "2,2",
    clearChance: 0.4
  };
  const raceTile = f.makeCell(racePreview);
  f.emit(raceTile, "mouseenter");
  assert.equal(hoverCalls, 2);
  latestHash = "hash-lv2";
  resolveHover({
    profileHash: "hash-lv1",
    failedUpgrades: [],
    baseResult: { clearChance: 0.99, expectedSecondsPerClear: 10 },
    upgradeImpact: { "/labyrinth_upgrades/combat_damage": { level: 1, cost: 40, clearChance: 1 } }
  });
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(racePreview.clearChance, 0.4);
  assert.equal(racePreview.upgradeImpact, undefined);
  assert.equal(staleQueued.at(-1), "2,2");

  f.tooltip.destroy();
});
