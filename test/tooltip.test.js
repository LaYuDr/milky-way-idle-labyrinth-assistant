const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function createTooltipDom() {
  const docListeners = new Map();
  const winListeners = new Map();
  let timers = [];
  let nextTimerId = 1;

  class MockElement {
    constructor(tagName) {
      this.nodeType = 1;
      this.tagName = tagName.toUpperCase();
      this.id = "";
      this.parentElement = null;
      this.children = [];
      this.attributes = new Map();
      this.dataset = {};
      this.style = {
        left: "",
        top: "",
        props: {},
        setProperty(k, v) {
          this.props[k] = v;
        }
      };
      this._textContent = "";
      this._className = "";
      this.hidden = false;
      this.rect = { left: 200, top: 120, right: 260, bottom: 144, width: 60, height: 24 };
      this.ownerDocument = null;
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
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.body || cur === doc.head) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    get title() {
      return this.getAttribute("title") || "";
    }
    set title(v) {
      if (v === "" || v === null || v === undefined) this.removeAttribute("title");
      else this.setAttribute("title", String(v));
    }
    append(...nodes) {
      for (const node of nodes) {
        if (!node) continue;
        if (node.parentElement) node.remove();
        node.parentElement = this;
        node.ownerDocument = doc;
        this.children.push(node);
      }
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    setAttribute(name, value) {
      if (name === "class") this._className = String(value || "");
      this.attributes.set(name, String(value));
    }
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    removeAttribute(name) {
      this.attributes.delete(name);
    }
    matches(selector) {
      const parts = selector.split(",").map((s) => s.trim());
      return parts.some((sel) => {
        if (sel.startsWith("#")) return this.id === sel.slice(1);
        if (sel === '[id^="mwi-labyrinth-"]') return this.id.startsWith("mwi-labyrinth-");
        if (sel === '[class*="mwi-labyrinth-"]') return this._className.includes("mwi-labyrinth-");
        if (sel === '[class*="mwi-lab-"]') return this._className.includes("mwi-lab-");
        if (sel === "[data-mwi-lab-tip]") return this.dataset.mwiLabTip !== undefined;
        return false;
      });
    }
    closest(selector) {
      let cur = this;
      while (cur) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }
    getBoundingClientRect() {
      return this.rect;
    }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.children) c.findAll(pred, out);
      return out;
    }
  }

  const head = new MockElement("head");
  const body = new MockElement("body");
  const win = {
    innerWidth: 400,
    innerHeight: 300,
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      timers.push({ id, fn, ms });
      return id;
    },
    clearTimeout(id) {
      timers = timers.filter((t) => t.id !== id);
    },
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    }
  };
  const doc = {
    head,
    body,
    documentElement: { clientWidth: 400, clientHeight: 300 },
    defaultView: win,
    createElement: (tag) => {
      const el = new MockElement(tag);
      el.ownerDocument = doc;
      return el;
    },
    getElementById(id) {
      return body.findAll((el) => el.id === id)[0] || head.findAll((el) => el.id === id)[0] || null;
    },
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatch(type, event) {
      for (const fn of docListeners.get(type) || []) fn(event);
    }
  };

  function flushTimers() {
    const queue = timers.slice();
    timers = [];
    for (const item of queue) item.fn();
  }

  const sandbox = {
    globalThis: null,
    console,
    Math,
    Number,
    Object,
    Array,
    Map,
    Set,
    WeakMap,
    Date,
    String,
    Boolean
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  const src = fs.readFileSync(path.join(__dirname, "../src/ui/tooltip.js"), "utf8");
  vm.runInContext(src, sandbox, { filename: "src/ui/tooltip.js" });

  return { Tooltip: sandbox.MwiLabyrinthTooltip, doc, win, flushTimers, MockElement };
}

test("tooltip renders structured specs, suppresses native title, and flips cleanly inside viewport", () => {
  const { Tooltip, doc, flushTimers } = createTooltipDom();
  const ctrl = Tooltip.install(doc);
  assert.ok(ctrl);
  ctrl.element.rect = { left: 0, top: 0, right: 160, bottom: 50, width: 160, height: 50 };

  const panel = doc.createElement("section");
  panel.id = "mwi-labyrinth-planner";
  doc.body.append(panel);

  // 1. Structured rich tooltip (no native title attribute ever set).
  const chip = doc.createElement("span");
  chip.className = "mwi-lab-torch-chip";
  chip.rect = { left: 20, top: 12, right: 52, bottom: 32, width: 32, height: 20 }; // near top edge -> should flip bottom
  panel.append(chip);
  Tooltip.set(chip, {
    title: "巨蝎",
    badge: "必红",
    tone: "danger",
    rows: [["变红线", "≥ 184 级"]]
  });
  assert.equal(chip.getAttribute("title"), null);

  doc.dispatch("pointerover", { target: chip });
  flushTimers();
  assert.equal(ctrl.element.hidden, false);
  assert.equal(ctrl.element.dataset.open, "true");
  assert.equal(ctrl.element.dataset.tone, "danger");
  assert.equal(ctrl.element.dataset.placement, "bottom"); // flipped below because top=12 < tipH(50)+gap(8)
  assert.match(ctrl.element.textContent, /巨蝎/);
  assert.match(ctrl.element.textContent, /必红/);
  assert.match(ctrl.element.textContent, /≥ 184 级/);
  assert.equal(ctrl.element.style.left, "8px"); // clamped to viewport margin

  // 2. Auto-interception of native title on assistant elements stashes and restores title cleanly.
  const btn = doc.createElement("button");
  btn.title = "放大地图 10%";
  btn.rect = { left: 180, top: 180, right: 220, bottom: 204, width: 40, height: 24 };
  panel.append(btn);

  doc.dispatch("pointerout", { target: chip, relatedTarget: btn });
  // Warm transfer opens immediately without waiting for timer, and native title is stashed!
  assert.equal(btn.getAttribute("title"), null);
  assert.equal(ctrl.element.hidden, false);
  assert.equal(ctrl.element.dataset.placement, "top");
  assert.match(ctrl.element.textContent, /放大地图 10%/);

  // Leaving restores native title attribute.
  doc.dispatch("pointerout", { target: btn, relatedTarget: null });
  assert.equal(ctrl.element.hidden, true);
  assert.equal(btn.getAttribute("title"), "放大地图 10%");

  // 3. Non-assistant native game elements are NEVER intercepted.
  const nativeGameBtn = doc.createElement("button");
  nativeGameBtn.title = "Native Game Hint";
  doc.body.append(nativeGameBtn);
  doc.dispatch("pointerover", { target: nativeGameBtn });
  flushTimers();
  assert.equal(nativeGameBtn.getAttribute("title"), "Native Game Hint");
  assert.equal(ctrl.element.hidden, true);

  // 4. Escape dismisses an open tooltip and destroy cleans up DOM.
  doc.dispatch("focusin", { target: chip });
  assert.equal(ctrl.element.hidden, false);
  doc.dispatch("keydown", { key: "Escape" });
  assert.equal(ctrl.element.hidden, true);

  Tooltip.destroy(doc);
  assert.equal(doc.getElementById(Tooltip.TOOLTIP_ID), null);
  assert.equal(doc.getElementById(Tooltip.STYLE_ID), null);
});
