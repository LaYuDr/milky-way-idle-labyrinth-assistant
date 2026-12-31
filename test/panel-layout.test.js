const test = require("node:test");
const assert = require("node:assert/strict");
const { createPlannerPanel, normalizeLayoutState, clampPanelPoint } = require("../src/ui/planner-panel.js");

function createMockPanelEnv() {
  let nextTimerId = 1;
  const timers = new Map();

  class MockNode {
    constructor(tagName) {
      this.nodeType = 1;
      this.tagName = tagName.toUpperCase();
      this.id = "";
      this.className = "";
      this.hidden = false;
      this.disabled = false;
      this.checked = false;
      this.value = "";
      this.textContent = "";
      this.innerHTML = "";
      this.dataset = {};
      this.parentElement = null;
      this.children = [];
      this.attributes = new Map();
      this.listeners = new Map();
      this.style = {
        setProperty() {},
        removeProperty() {},
        getPropertyValue() {
          return "";
        },
        getPropertyPriority() {
          return "";
        }
      };
      this.classList = {
        add: (...cls) => {
          const set = new Set(
            String(this.className || "")
              .split(/\s+/)
              .filter(Boolean)
          );
          for (const c of cls) set.add(c);
          this.className = [...set].join(" ");
        },
        remove: (...cls) => {
          const set = new Set(
            String(this.className || "")
              .split(/\s+/)
              .filter(Boolean)
          );
          for (const c of cls) set.delete(c);
          this.className = [...set].join(" ");
        },
        contains: (c) =>
          String(this.className || "")
            .split(/\s+/)
            .includes(c)
      };
      this.validity = { badInput: false };
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.body || cur === doc.head) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    append(...nodes) {
      for (const n of nodes) {
        if (!n || typeof n === "string") continue;
        if (n.parentElement) n.remove();
        n.parentElement = this;
        this.children.push(n);
      }
    }
    prepend(...nodes) {
      for (let i = nodes.length - 1; i >= 0; i -= 1) {
        const n = nodes[i];
        if (!n || typeof n === "string") continue;
        if (n.parentElement) n.remove();
        n.parentElement = this;
        this.children.unshift(n);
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
    click() {
      if (this.disabled) return;
      for (const fn of this.listeners.get("click") || []) {
        fn({ target: this, preventDefault() {}, stopPropagation() {} });
      }
    }
    find(predicate) {
      if (predicate(this)) return this;
      for (const child of this.children) {
        if (typeof child.find === "function") {
          const hit = child.find(predicate);
          if (hit) return hit;
        }
      }
      return null;
    }
    findAll(predicate, out = []) {
      if (predicate(this)) out.push(this);
      for (const child of this.children) {
        if (typeof child.findAll === "function") child.findAll(predicate, out);
      }
      return out;
    }
    getClientRects() {
      return [{ left: 0, top: 0, right: 320, bottom: 320, width: 320, height: 320 }];
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, right: 320, bottom: 320, width: 320, height: 320 };
    }
    querySelector() {
      return null;
    }
    querySelectorAll() {
      return [];
    }
    closest() {
      return null;
    }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }
  }

  const head = new MockNode("head");
  const body = new MockNode("body");
  const doc = {
    head,
    body,
    documentElement: new MockNode("html"),
    createElement: (tag) => new MockNode(tag),
    createElementNS: (_ns, tag) => new MockNode(tag),
    createTextNode: (text) => ({ nodeType: 3, nodeValue: String(text ?? ""), remove() {} }),
    getElementById: (id) => body.find((n) => n.id === id) || head.find((n) => n.id === id),
    addEventListener() {},
    removeEventListener() {}
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener() {},
    removeEventListener() {},
    setTimeout(fn) {
      const id = nextTimerId++;
      timers.set(id, fn);
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    flushTimers() {
      for (const [id, fn] of [...timers.entries()]) {
        timers.delete(id);
        fn();
      }
    }
  };
  doc.defaultView = win;
  return { doc, win, timers };
}

test("面板布局只接受明确的折叠状态与有限数值坐标", () => {
  for (const value of [
    null,
    [],
    "broken",
    { collapsed: "true", position: { x: "1", y: 2 } },
    { position: { x: Infinity, y: 0 } }
  ]) {
    assert.deepEqual(normalizeLayoutState(value), { collapsed: false, position: null });
  }
  assert.deepEqual(normalizeLayoutState({ collapsed: true, position: { x: -30, y: 90 }, extra: 1 }), {
    collapsed: true,
    position: { x: -30, y: 90 }
  });
});

test("拖动及恢复位置不会将面板移出可用视口", () => {
  const size = { width: 270, height: 240 };
  const viewport = { width: 390, height: 600 };
  assert.deepEqual(clampPanelPoint({ x: -300, y: -50 }, size, viewport), { x: 8, y: 8 });
  assert.deepEqual(clampPanelPoint({ x: 800, y: 900 }, size, viewport), { x: 112, y: 352 });
  assert.deepEqual(clampPanelPoint({ x: 80, y: 150 }, size, viewport), { x: 80, y: 150 });
  assert.deepEqual(clampPanelPoint({ x: 80, y: 150 }, size, { width: 240, height: 120 }), { x: 8, y: 8 });
});

test("外层卡片手动路径忽略跳过阈值开关支持同步、防连点、超时回退与清理", () => {
  const { doc, win, timers } = createMockPanelEnv();
  const calls = [];
  let shouldSucceed = true;
  const panel = createPlannerPanel({
    doc,
    win,
    plannerHost: {
      plan() {},
      cancel() {},
      setPanelActive() {},
      destroy() {}
    },
    onManualPathIgnoreSkipChange(next) {
      calls.push(next);
      return shouldSucceed;
    }
  });
  doc.body.append(panel.element);

  const card = panel.element.find((n) => String(n.className).includes("mwi-lab-manual-skip-card"));
  const noBtn = card.find((n) => n.dataset?.value === "no");
  const yesBtn = card.find((n) => n.dataset?.value === "yes");

  assert.equal(card.hidden, true);

  panel.syncManualPathIgnoreSkip({ available: true, enabled: false });
  assert.equal(card.hidden, false);
  assert.equal(card.dataset.enabled, "false");
  assert.equal(card.getAttribute("title"), null);
  assert.equal(card.dataset.mwiLabTip, "1");
  assert.equal(noBtn.getAttribute("aria-checked"), "true");
  assert.equal(yesBtn.getAttribute("aria-checked"), "false");

  // 点击当前已选中的「否」不重复发送
  noBtn.click();
  assert.deepEqual(calls, []);

  // 点击「是」进入待确认状态，期间禁用按钮防止连点
  yesBtn.click();
  assert.deepEqual(calls, [true]);
  assert.equal(card.dataset.pending, "true");
  assert.equal(card.dataset.enabled, "true");
  assert.equal(yesBtn.disabled, true);
  assert.equal(noBtn.disabled, true);
  noBtn.click();
  assert.deepEqual(calls, [true]);

  // 收到游戏确认后解除待确认态并同步
  panel.syncManualPathIgnoreSkip({ available: true, enabled: true });
  assert.equal(card.dataset.pending, "false");
  assert.equal(card.dataset.enabled, "true");
  assert.equal(yesBtn.getAttribute("aria-checked"), "true");
  assert.equal(noBtn.getAttribute("aria-checked"), "false");
  assert.equal(yesBtn.disabled, false);

  // 未收到服务器确认时超时自动回退到真实状态
  noBtn.click();
  assert.deepEqual(calls, [true, false]);
  assert.equal(card.dataset.pending, "true");
  assert.equal(card.dataset.enabled, "false");
  win.flushTimers();
  assert.equal(card.dataset.pending, "false");
  assert.equal(card.dataset.enabled, "true");

  // 回调返回 false 时立刻回退，不留挂起定时器
  shouldSucceed = false;
  noBtn.click();
  assert.deepEqual(calls, [true, false, false]);
  assert.equal(card.dataset.pending, "false");
  assert.equal(card.dataset.enabled, "true");
  assert.equal(timers.size, 0);

  // 外部（如自动化页）改动后同步回来
  panel.syncManualPathIgnoreSkip({ available: true, enabled: false });
  assert.equal(card.dataset.enabled, "false");
  assert.equal(noBtn.getAttribute("aria-checked"), "true");

  panel.destroy();
  assert.equal(timers.size, 0);
});

test("路线规划策略栏仅保留隐藏与速通按钮，旧缓存中的收益覆盖自动回退", () => {
  const { doc, win } = createMockPanelEnv();
  const floorKey = '["char-1","run-1",1]';
  const kv = new Map([
    ["mwi-labyrinth:route-display:v2", JSON.stringify({ automatic: true, override: { key: floorKey, value: "gain" } })]
  ]);
  const storage = {
    getItem: (k) => (kv.has(k) ? kv.get(k) : null),
    setItem: (k, v) => kv.set(k, String(v)),
    removeItem: (k) => kv.delete(k)
  };
  let planCalls = 0;
  const panel = createPlannerPanel({
    doc,
    win,
    storage,
    plannerHost: {
      plan() {
        planCalls += 1;
      },
      cancel() {},
      setPanelActive() {},
      destroy() {}
    }
  });

  const strategyBtns = panel.element.findAll((n) => String(n.className).includes("mwi-lab-strategy-btn"));
  assert.deepEqual(
    strategyBtns.map((b) => [b.dataset.strategy, b.textContent]),
    [
      ["off", "隐藏"],
      ["speed", "速通"]
    ]
  );

  const host = doc.createElement("div");
  const grid = doc.createElement("div");
  const cell0 = doc.createElement("div");
  const cell1 = doc.createElement("div");
  grid.append(cell0, cell1);
  host.append(grid);
  doc.body.append(host);

  const map = {
    size: 2,
    floor: 1,
    floorKey,
    grid,
    nodes: [cell0, cell1],
    cells: [
      { id: 0, type: "start", revealed: true, visited: true, entered: true, passable: true },
      { id: 1, type: "exit", revealed: true, visited: false, entered: false, passable: true }
    ],
    queue: []
  };
  panel.update(map, { main: { source: 0, path: [0, 1], explorationOptimal: true }, treasures: [] }, null, {});

  const offBtn = strategyBtns[0];
  const speedBtn = strategyBtns[1];
  const deepPanel = panel.element.find((n) => n.id === "mwi-labyrinth-deep-panel");
  assert.equal(offBtn.getAttribute("aria-checked"), "false");
  assert.equal(speedBtn.getAttribute("aria-checked"), "true");
  assert.equal(deepPanel.hidden, true);
  assert.equal(planCalls, 0);

  panel.destroy();
});
