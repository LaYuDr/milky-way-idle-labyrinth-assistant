const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function loadTorchViewEnvironment() {
  class MockElement {
    constructor(tagName) {
      this.tagName = tagName.toUpperCase();
      this.id = "";
      this.parentElement = null;
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.style = {};
      this._textContent = "";
      this._className = "";
      this.hidden = false;
      this.disabled = false;
      this.type = "";
      this.title = "";
      this.listeners = new Map();
    }
    get className() {
      return this._className;
    }
    set className(v) {
      this._className = String(v || "");
    }
    get textContent() {
      if (this.children.length === 0) return this._textContent;
      return this.children.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      this.children = [];
      this._textContent = String(v ?? "");
    }
    append(...nodes) {
      for (const node of nodes) {
        if (!node) continue;
        if (node.parentElement) node.remove();
        node.parentElement = this;
        this.children.push(node);
      }
    }
    remove() {
      if (!this.parentElement) return;
      const list = this.parentElement.children;
      const idx = list.indexOf(this);
      if (idx >= 0) list.splice(idx, 1);
      this.parentElement = null;
    }
    setAttribute(name, value) {
      if (name === "class") this._className = String(value || "");
      this.attributes.set(name, String(value));
    }
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    click() {
      if (this.disabled) return;
      for (const fn of this.listeners.get("click") || []) fn({ target: this });
    }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.children) c.findAll(pred, out);
      return out;
    }
  }

  const head = new MockElement("head");
  const body = new MockElement("body");
  const document = {
    head,
    body,
    defaultView: { localStorage: { getItem: () => null, setItem: () => {} } },
    createElement: (tag) => new MockElement(tag),
    createElementNS: (_ns, tag) => new MockElement(tag),
    querySelectorAll: () => []
  };

  const sandbox = {
    globalThis: null,
    console,
    Math,
    Number,
    Object,
    Array,
    Map,
    Set,
    JSON,
    String,
    Boolean,
    Uint8Array,
    Int32Array,
    Float64Array
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);

  const files = [
    "../src/core.js",
    "../src/runtime/beacons.js",
    "../src/runtime/shrouds.js",
    "../src/planner/rules.js",
    "../src/planner/belief.js",
    "../src/planner/torch-forecast.js",
    "../src/ui/tooltip.js",
    "../src/ui/torch-view.js"
  ];
  for (const rel of files) {
    const src = fs.readFileSync(path.join(__dirname, rel), "utf8");
    vm.runInContext(src, sandbox, { filename: rel });
  }

  sandbox.MwiLabyrinthDeepPlannerView = {
    readSkipContext(state) {
      return state?.__mockSkipContext || null;
    }
  };

  return { sandbox, document };
}

test("torch-view renders minimal endurance, next-floor red rooms only, and floor tabs", () => {
  const { sandbox, document } = loadTorchViewEnvironment();
  let layoutChanges = 0;
  const view = sandbox.MwiLabyrinthTorchView.create(document, {
    onLayoutChange() {
      layoutChanges += 1;
    }
  });
  document.body.append(view.element);
  assert.equal(view.element.hidden, true);

  const rules = sandbox.MwiLabyrinthRules;
  const allKeys = [...rules.SKILL_ROOMS.map((r) => r.key), ...rules.COMBAT_ROOMS.map((r) => r.key)];
  const effectiveLevels = {};
  const skipThresholds = {};
  for (let i = 0; i < allKeys.length; i++) {
    effectiveLevels[allKeys[i]] = i < 4 ? 185 : i < 10 ? 200 : 230;
    skipThresholds[allKeys[i]] = 10;
  }

  const size = 8;
  const cells = Array.from({ length: size * size }, (_, id) => ({
    type: id === 0 ? "start" : id === 63 ? "exit" : "challenge",
    visited: id === 0,
    revealed: id === 0 || id === 1 || id === 2,
    entered: id === 0 || id === 1,
    passable: true,
    label: "190",
    resource:
      id === 1
        ? "/static/media/skills_sprite.abc123.svg#milking"
        : id === 2
          ? "/static/media/combat_monsters_sprite.def456.svg#shadow_archer"
          : "",
    forceChance: 1
  }));
  const map = {
    size,
    floor: 9,
    cells,
    shroudCount: 6,
    beaconAdvice: { remaining: 2 }
  };
  const state = {
    __mockSkipContext: { effectiveLevels, skipThresholds },
    characterLabyrinth: {
      startedAt: "run-ui-1",
      currentFloor: 9,
      torchCount: 24,
      torchItemHrid: "/items/expert_torch",
      shroudCount: 6,
      shroudItemHrid: "/items/expert_shroud",
      beaconCount: 2,
      roomData: Array.from({ length: size }, () => Array.from({ length: size }, () => ({})))
    }
  };
  const speedResult = {
    main: {
      source: 0,
      path: [0, 1, 2, 10, 18, 26, 34, 42, 50, 58, 59, 60, 61, 62, 63],
      forcedRooms: []
    }
  };

  view.update({ map, state, calculator: null, strategy: "speed", speedResult, gainPlan: null });
  assert.equal(view.element.hidden, false);
  assert.ok(layoutChanges >= 1);

  const text = view.element.textContent;
  assert.match(text, /专家 24 \(20%省把\)/);
  assert.match(text, /可进房间/);
  assert.match(text, /期望 30 间/);
  assert.doesNotMatch(text, /保底/);
  assert.match(text, /续打 1/);
  assert.match(text, /过本层余 .+ 把/);
  assert.match(text, /第 10 层预测/);
  assert.match(text, /10层/);
  assert.match(text, /11层/);
  assert.match(text, /12层/);
  assert.match(text, /预计火把 .+ 把/);
  assert.match(text, /通过率 \d+%/);
  assert.match(text, /必红/);
  assert.match(text, /概率/);

  // Only always-red (4) + partial-red (6) chips are rendered; 10 white rooms are omitted.
  // With native skill & monster sprite bases resolved, chips render SVG <use> game icons instead of text names.
  const redChips = view.element.findAll((el) => el.className === "mwi-lab-torch-chip" && el.dataset?.kind === "red");
  const partialChips = view.element.findAll(
    (el) => el.className === "mwi-lab-torch-chip" && el.dataset?.kind === "partial"
  );
  assert.equal(redChips.length, 4);
  assert.equal(partialChips.length, 6);
  const redUses = redChips.flatMap((c) => c.findAll((el) => el.tagName === "USE"));
  const partialUses = partialChips.flatMap((c) => c.findAll((el) => el.tagName === "USE"));
  assert.equal(redUses.length, 4);
  assert.equal(partialUses.length, 6);
  assert.ok(redUses.every((u) => /skills_sprite\.abc123\.svg#/.test(u.getAttribute("href"))));
  assert.equal(redChips[0].textContent, ""); // icon-only for 0% passable (always-red)
  assert.equal(redChips[0].getAttribute("title"), null); // uses custom tooltip, no native title
  assert.equal(redChips[0].dataset.mwiLabTip, "1");
  // Floor 10 is 200..220 (21 levels). Cutoff = 200+10 = 210 -> white levels 200..209 (10/21 = 47.6% -> 48%).
  assert.equal(partialChips[0].textContent, "48%");

  // Switch preview tab to floor 11.
  const tabPlus2 = view.element.findAll((el) => el.dataset?.offset === "2")[0];
  assert.ok(tabPlus2);
  tabPlus2.click();
  assert.match(view.element.textContent, /第 11 层预测/);

  // Observe a torch-preserved room entry.
  const nextCells = cells.map((c, idx) => (idx === 2 ? { ...c, entered: true } : c));
  view.update({
    map: { ...map, cells: nextCells },
    state,
    calculator: null,
    strategy: "speed",
    speedResult,
    gainPlan: null
  });
  assert.match(view.element.textContent, /已省 1/);

  // Hide & destroy cleanly.
  view.hide();
  assert.equal(view.element.hidden, true);
  view.destroy();
  assert.equal(document.head.children.length, 0);
  assert.equal(document.body.children.length, 0);
});
