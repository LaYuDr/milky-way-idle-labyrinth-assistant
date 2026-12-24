const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

function createFakeDom() {
  class FakeClassList {
    constructor(node) {
      this.node = node;
    }
    _list() {
      return String(this.node.className || "")
        .split(/\s+/)
        .filter(Boolean);
    }
    add(...names) {
      const set = new Set(this._list());
      for (const name of names) if (name) set.add(name);
      this.node.className = [...set].join(" ");
    }
    remove(...names) {
      const remove = new Set(names);
      this.node.className = this._list()
        .filter((name) => !remove.has(name))
        .join(" ");
    }
    contains(name) {
      return this._list().includes(name);
    }
    toggle(name, force) {
      if (force === undefined ? !this.contains(name) : force) this.add(name);
      else this.remove(name);
    }
    [Symbol.iterator]() {
      return this._list()[Symbol.iterator]();
    }
  }

  class FakeText {
    constructor(value) {
      this.nodeType = 3;
      this.nodeValue = value;
      this.parentElement = null;
    }
    get textContent() {
      return this.nodeValue;
    }
  }

  class FakeElement {
    constructor(tagName, className = "") {
      this.nodeType = 1;
      this.tagName = tagName.toUpperCase();
      this.className = className;
      this.classList = new FakeClassList(this);
      this.attrs = new Map();
      this.childNodes = [];
      this.parentElement = null;
      this.hidden = false;
      this.tabIndex = 0;
      this.listeners = new Map();
      this._rectCount = 1;
    }
    get children() {
      return this.childNodes.filter((node) => node.nodeType === 1);
    }
    get isConnected() {
      let cur = this;
      while (cur.parentElement) cur = cur.parentElement;
      return cur.tagName === "BODY";
    }
    get textContent() {
      return this.childNodes.map((node) => node.textContent).join("");
    }
    set textContent(value) {
      this.childNodes = value ? [new FakeText(String(value))] : [];
    }
    set innerHTML(_value) {
      const nav = new FakeElement("nav");
      nav.setAttribute("role", "tablist");
      this.childNodes = [nav];
      nav.parentElement = this;
    }
    append(...nodes) {
      for (const node of nodes) {
        const entry = typeof node === "string" ? new FakeText(node) : node;
        if (entry.parentElement) entry.remove?.();
        entry.parentElement = this;
        this.childNodes.push(entry);
      }
    }
    remove() {
      if (!this.parentElement) return;
      const list = this.parentElement.childNodes;
      const index = list.indexOf(this);
      if (index >= 0) list.splice(index, 1);
      this.parentElement = null;
    }
    setAttribute(name, value) {
      this.attrs.set(name, String(value));
    }
    getAttribute(name) {
      return this.attrs.has(name) ? this.attrs.get(name) : null;
    }
    removeAttribute(name) {
      this.attrs.delete(name);
    }
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement;
      }
      return false;
    }
    getClientRects() {
      return this._rectCount > 0 ? [{}] : [];
    }
    addEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    removeEventListener(type, fn) {
      const list = this.listeners.get(type) || [];
      this.listeners.set(
        type,
        list.filter((entry) => entry !== fn)
      );
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] || null;
    }
    querySelectorAll(selector) {
      const results = [];
      const visit = (node) => {
        for (const child of node.children) {
          if (selector === "nav" && child.tagName === "NAV") results.push(child);
          else if (selector === '[role="tablist"]' && child.getAttribute("role") === "tablist") results.push(child);
          visit(child);
        }
      };
      visit(this);
      return results;
    }
  }

  const body = new FakeElement("body");
  const document = {
    body,
    createElement: (tag) => new FakeElement(tag),
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {}
  };
  return { FakeElement, FakeText, body, document };
}

function loadSidebar() {
  const code = fs.readFileSync(path.join(__dirname, "../src/ui/sidebar.js"), "utf8");
  const sandbox = {
    Event: class Event {
      constructor(type) {
        this.type = type;
      }
    },
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    }
  };
  sandbox.globalThis = sandbox;
  vm.runInNewContext(code, sandbox);
  return sandbox.MwiLabyrinthSidebar;
}

function makeTab(FakeElement, label, badge) {
  const button = new FakeElement("button", "MuiButtonBase-root MuiTab-root");
  button.setAttribute("role", "tab");
  if (badge) {
    const root = new FakeElement("span", "MuiBadge-root");
    const textSpan = new FakeElement("span");
    textSpan.textContent = label;
    const badgeSpan = new FakeElement("span", badge.className || "MuiBadge-badge");
    badgeSpan.textContent = badge.text;
    root.append(textSpan, badgeSpan);
    button.append(root);
  } else {
    button.textContent = label;
  }
  return button;
}

test("侧边栏挂载支持新版标签、角标剥离与繁简文案", () => {
  const sidebar = loadSidebar();
  const { FakeElement, body, document } = createFakeDom();
  const tabsComponent = new FakeElement("div", "TabsComponent_tabsComponent__1");
  const tabsContainer = new FakeElement("div", "TabsComponent_tabsContainer__1");
  const tablist = new FakeElement("div", "MuiTabs-flexContainer");
  tablist.setAttribute("role", "tablist");
  tablist.append(
    makeTab(FakeElement, "Inventory", { text: "12" }),
    makeTab(FakeElement, "Abilities", { className: "TabsComponent_badge__2", text: "3" }),
    makeTab(FakeElement, "Talismans", { text: "9+" }),
    makeTab(FakeElement, "Harvest")
  );
  tabsContainer.append(tablist);
  const host = new FakeElement("div", "TabsComponent_tabPanelsContainer__1");
  tabsComponent.append(tabsContainer, host);
  body.append(tabsComponent);

  const instance = sidebar.ensure(document);
  assert.equal(tablist.children.at(-1).id, "mwi-labyrinth-sidebar-tab");
  assert.equal(host.children.at(-1).id, "mwi-labyrinth-sidebar");
  instance.destroy();

  const zhTablist = new FakeElement("div", "MuiTabs-flexContainer");
  zhTablist.setAttribute("role", "tablist");
  zhTablist.append(
    makeTab(FakeElement, "庫存 5"),
    makeTab(FakeElement, "裝備"),
    makeTab(FakeElement, "護符", { text: "2" }),
    makeTab(FakeElement, "配裝")
  );
  tabsContainer.childNodes = [zhTablist];
  zhTablist.parentElement = tabsContainer;
  const zhInstance = sidebar.ensure(document);
  assert.equal(zhTablist.children.at(-1).id, "mwi-labyrinth-sidebar-tab");
  zhInstance.destroy();

  const zhCnTablist = new FakeElement("div", "MuiTabs-flexContainer");
  zhCnTablist.setAttribute("role", "tablist");
  zhCnTablist.append(
    makeTab(FakeElement, "库存"),
    makeTab(FakeElement, "装备"),
    makeTab(FakeElement, "符石", { text: "3" }),
    makeTab(FakeElement, "配装")
  );
  tabsContainer.childNodes = [zhCnTablist];
  zhCnTablist.parentElement = tabsContainer;
  const zhCnInstance = sidebar.ensure(document);
  assert.equal(zhCnTablist.children.at(-1).id, "mwi-labyrinth-sidebar-tab");
  zhCnInstance.destroy();
});

test("侧边栏在未知语言下通过 CharacterManagement_ 结构兜底挂载且不跨过 tabPanelsContainer", () => {
  const sidebar = loadSidebar();
  const { FakeElement, body, document } = createFakeDom();
  const charMgmt = new FakeElement("div", "CharacterManagement_characterManagement__abc");
  const outerTabs = new FakeElement("div", "TabsComponent_tabsComponent__outer");
  const outerBarWrap = new FakeElement("div", "TabsComponent_tabsContainer__outer");
  const outerTablist = new FakeElement("div", "MuiTabs-flexContainer");
  outerTablist.setAttribute("role", "tablist");
  for (const label of ["持ち物", "装備", "アビリティ", "タリスマン"]) outerTablist.append(makeTab(FakeElement, label));
  outerBarWrap.append(outerTablist);

  const outerHost = new FakeElement("div", "TabsComponent_tabPanelsContainer__outer");
  // Nested tablist inside tabPanelsContainer appears first in DOM order if inserted before outer,
  // or even when checked alone must never be selected by the CharacterManagement_ fallback.
  const nestedTabs = new FakeElement("div", "TabsComponent_tabsComponent__nested");
  const nestedBarWrap = new FakeElement("div", "TabsComponent_tabsContainer__nested");
  const nestedTablist = new FakeElement("div", "MuiTabs-flexContainer");
  nestedTablist.setAttribute("role", "tablist");
  for (const label of ["子页A", "子页B", "子页C", "子页D"]) nestedTablist.append(makeTab(FakeElement, label));
  nestedBarWrap.append(nestedTablist);
  const nestedHost = new FakeElement("div", "TabsComponent_tabPanelsContainer__nested");
  nestedTabs.append(nestedBarWrap, nestedHost);
  outerHost.append(nestedTabs);

  // Place outerHost first so nestedTablist precedes outerTablist in document.querySelectorAll order.
  outerTabs.append(outerHost, outerBarWrap);
  charMgmt.append(outerTabs);
  body.append(charMgmt);

  const instance = sidebar.ensure(document);
  assert.equal(
    nestedTablist.children.some((node) => node.id === "mwi-labyrinth-sidebar-tab"),
    false
  );
  assert.equal(outerTablist.children.at(-1).id, "mwi-labyrinth-sidebar-tab");
  assert.equal(outerHost.children.at(-1).id, "mwi-labyrinth-sidebar");
  instance.destroy();
});
