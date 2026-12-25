const test = require("node:test");
const assert = require("node:assert/strict");
const { LABYRINTH_SKILLING_ROOM_TYPE } = require("../src/core/config.js");
const {
  buildSkillingRoomBridgePayload,
  createPlannerHostNetwork,
  createPlannerSidebarController,
  openRoomInOptimizer
} = require("../src/features/external-bridge.js");
const { createRoomPreviewTooltip } = require("../src/ui/tooltip.js");
const { createAutomationView } = require("../src/ui/automation-view.js");

function makeCookingState() {
  return {
    character: { id: 12345 },
    characterInfo: {
      labyrinthSkillActionSpeedLevel: 6,
      labyrinthSkillingEfficiencyLevel: 5,
      labyrinthSkillingSuccessLevel: 4,
      labyrinthSkillingDoubleProgressLevel: 3,
      labyrinthExperienceLevel: 2
    },
    characterSetting: {
      labyrinthTeaCrateHrid: "/items/advanced_tea_crate",
      labyrinthLoadoutCooking: 10,
      labyrinthSkipCooking: 95
    },
    characterSkillMap: {
      "/skills/cooking": { level: 101 }
    },
    characterHouseRoomDict: {
      "/house_rooms/kitchen": { level: 4 },
      "/house_rooms/dairy_barn": { level: 4 }
    },
    characterLoadoutDict: {
      10: {
        id: 10,
        wearableMap: {
          "/item_locations/cooking_tool": "12345::/item_locations/cooking_tool::/items/holy_spatula::10",
          "/item_locations/head": "12345::/item_locations/head::/items/red_culinary_hat::10",
          "/item_locations/milking_tool": "12345::/item_locations/milking_tool::/items/holy_brush::10"
        }
      }
    },
    characterLabyrinth: {
      teaCrateItemHrid: "/items/advanced_tea_crate",
      roomData: [
        [
          {
            roomType: LABYRINTH_SKILLING_ROOM_TYPE,
            skillHrid: "/skills/cooking",
            recommendedLevel: 173
          }
        ]
      ]
    }
  };
}

function createMockElement(tagName) {
  const listeners = new Map();
  const attrs = new Map();
  const el = {
    nodeType: 1,
    tagName: tagName.toUpperCase(),
    id: "",
    className: "",
    textContent: "",
    dataset: {},
    style: {
      removeProperty() {}
    },
    parentElement: null,
    children: [],
    isConnected: true,
    classList: {
      add(...names) {
        const set = new Set(
          String(el.className || "")
            .split(/\s+/)
            .filter(Boolean)
        );
        for (const n of names) set.add(n);
        el.className = [...set].join(" ");
      },
      remove(...names) {
        const set = new Set(
          String(el.className || "")
            .split(/\s+/)
            .filter(Boolean)
        );
        for (const n of names) set.delete(n);
        el.className = [...set].join(" ");
      },
      contains: (name) =>
        String(el.className || "")
          .split(/\s+/)
          .includes(name)
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    hasAttribute(name) {
      return attrs.has(name);
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    get previousElementSibling() {
      if (!el.parentElement) return null;
      const idx = el.parentElement.children.indexOf(el);
      return idx > 0 ? el.parentElement.children[idx - 1] : null;
    },
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (typeof n === "object") {
          if (n.parentElement) n.remove();
          n.parentElement = el;
          el.children.push(n);
        }
      }
    },
    prepend(...nodes) {
      for (let i = nodes.length - 1; i >= 0; i -= 1) {
        const n = nodes[i];
        if (!n || typeof n !== "object") continue;
        if (n.parentElement) n.remove();
        n.parentElement = el;
        el.children.unshift(n);
      }
    },
    insertBefore(node, ref) {
      if (!node || typeof node !== "object") return node;
      if (node.parentElement) node.remove();
      node.parentElement = el;
      const idx = ref ? el.children.indexOf(ref) : -1;
      if (idx >= 0) el.children.splice(idx, 0, node);
      else el.children.push(node);
      return node;
    },
    before(...nodes) {
      if (!el.parentElement) return;
      for (const n of nodes) el.parentElement.insertBefore(n, el);
    },
    contains(target) {
      let cur = target;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentElement;
      }
      return false;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn(event);
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    closest() {
      return null;
    },
    remove() {
      if (el.parentElement) {
        const idx = el.parentElement.children.indexOf(el);
        if (idx >= 0) el.parentElement.children.splice(idx, 1);
        el.parentElement = null;
      }
      el.isConnected = false;
    },
    setCustomValidity() {}
  };
  return el;
}

function createFakeWindowForHandoff() {
  const delivered = [];
  const messageListeners = new Set();
  const openedTab = {
    closed: false,
    opener: {},
    href: "",
    location: {
      replace(url) {
        openedTab.href = url;
        const parsed = new URL(url);
        const id = parsed.searchParams.get("handoff");
        queueMicrotask(() => {
          for (const fn of [...messageListeners]) {
            fn({
              origin: parsed.origin,
              source: openedTab,
              data: { type: "mwi-planner-ready", id }
            });
          }
        });
      }
    },
    postMessage(msg, origin) {
      if (msg?.type === "mwi-planner-delivery") {
        delivered.push({ origin, msg });
      }
    }
  };

  const win = {
    location: { hostname: "www.milkywayidlecn.com" },
    open: () => openedTab,
    addEventListener(type, fn) {
      if (type === "message") messageListeners.add(fn);
    },
    removeEventListener(type, fn) {
      if (type === "message") messageListeners.delete(fn);
    },
    setInterval: () => 1,
    clearInterval() {},
    alert() {}
  };
  return { win, openedTab, delivered };
}

test("right-clicking a skilling room map cell hands off live skill, room level, and filtered gear via postMessage", async () => {
  const state = makeCookingState();
  const { win, openedTab, delivered } = createFakeWindowForHandoff();
  const head = createMockElement("head");
  const body = createMockElement("body");
  const doc = {
    head,
    body,
    defaultView: win,
    createElement: (tag) => createMockElement(tag),
    getElementById: () => null
  };

  const tooltip = createRoomPreviewTooltip({
    doc,
    win,
    stateReader: { getGameState: () => state, getInitClientData: () => ({}) },
    externalBridge: {
      hostNetwork: { resolve: () => Promise.resolve("https://layu.love") },
      openRoomInOptimizer
    }
  });

  const cell = createMockElement("div");
  cell.dataset = { roomX: "0", roomY: "0" };
  tooltip.bindCellPreview(cell, { type: "skilling", skillHrid: "/skills/cooking" });

  // Shift+right-click must NOT trigger optimizer (reserved for map annotations)
  let shiftPrevented = false;
  cell.dispatch("contextmenu", {
    shiftKey: true,
    preventDefault: () => {
      shiftPrevented = true;
    },
    stopPropagation: () => {}
  });
  assert.equal(shiftPrevented, false);
  assert.equal(openedTab.href, "");

  // Normal right-click opens planner tab and delivers skilling payload
  let prevented = false;
  let stopped = false;
  cell.dispatch("contextmenu", {
    shiftKey: false,
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {
      stopped = true;
    }
  });
  assert.equal(prevented, true);
  assert.equal(stopped, true);

  await new Promise((resolve) => {
    setTimeout(resolve, 10);
  });
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].origin, "https://layu.love");
  assert.equal(delivered[0].msg.kind, "room");
  const payload = delivered[0].msg.payload;
  assert.equal(payload.roomType, "skilling");
  assert.equal(payload.skill, "cooking");
  assert.equal(payload.skillHrid, "/skills/cooking");
  assert.equal(payload.roomLevel, 173);
  assert.equal(payload.skillLevel, 101);
  assert.equal(payload.teaCrateItemHrid, "/items/advanced_tea_crate");
  assert.equal(payload.houseRooms["/house_rooms/kitchen"], 4);
  assert.deepEqual(
    payload.equipment.map((e) => e.itemHrid),
    ["/items/holy_spatula", "/items/red_culinary_hat"]
  );
  tooltip.destroy();
});

test("right-clicking a skilling row in automation table opens planner at that room level", () => {
  const state = makeCookingState();
  const opened = [];
  const head = createMockElement("head");
  const body = createMockElement("body");

  const estCell = createMockElement("td");
  estCell.className = "mwi-labyrinth-calc-auto-estimate-cell";
  estCell.setAttribute("data-mwi-labyrinth-calc-auto-room-key", "cooking");
  estCell.closest = (sel) => (sel.includes("auto-estimate-cell") ? estCell : null);

  const table = createMockElement("table");
  table.className = "LabyrinthPanel_automationTable__x";
  table.append(estCell);
  table.querySelectorAll = (sel) => (sel === "tbody tr" ? [] : []);
  body.append(table);

  const doc = {
    head,
    body,
    createElement: (tag) => createMockElement(tag),
    createElementNS: (_ns, tag) => createMockElement(tag),
    getElementById: () => null,
    querySelector: (sel) => (sel.includes("automationTable") ? table : null),
    querySelectorAll: () => [],
    addEventListener() {},
    removeEventListener() {}
  };
  const win = { location: { hostname: "www.milkywayidlecn.com" } };

  const view = createAutomationView({
    doc,
    win,
    stateReader: { getGameState: () => state, getInitClientData: () => ({}) },
    externalBridge: {
      openRoomInOptimizer(spec) {
        const payload = buildSkillingRoomBridgePayload(spec.state, spec.initClientData, spec.room, null, {
          hostname: win.location.hostname
        });
        opened.push(payload);
        return true;
      }
    }
  });

  // Trigger refresh so automationView binds table contextmenu handler
  view.refresh();

  let prevented = false;
  table.dispatch("contextmenu", {
    target: estCell,
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {}
  });

  assert.equal(prevented, true);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].roomType, "skilling");
  assert.equal(opened[0].skill, "cooking");
  // effectiveLevel (101) + skipThreshold (95) - 1 = 195
  assert.equal(opened[0].roomLevel, 195);
  view.destroy();
});

test("hostNetwork resolves stale origin immediately on click and sidebar pre-warms even when another plugin owns sidebar", async () => {
  let probeCalls = 0;
  let resolveSecondProbe;
  const fakeWin = {
    Image: class FakeImage {
      set src(_v) {
        probeCalls += 1;
        if (probeCalls === 1) {
          queueMicrotask(() => this.onerror?.());
        } else {
          resolveSecondProbe = () => {
            this.naturalWidth = 16;
            this.onload?.();
          };
        }
      }
      removeAttribute() {}
    },
    setTimeout: () => 1,
    clearTimeout() {}
  };

  const net = createPlannerHostNetwork(fakeWin, {
    primary: "https://layu.love",
    backup: "https://layu.shapez.ltd"
  });
  assert.equal(await net.resolve(), "https://layu.shapez.ltd");
  assert.equal(probeCalls, 1);

  // Expire cache and call with allowStale: true -> must return backup immediately without waiting for slow probe
  net.invalidate();
  const fastOrigin = await net.resolve({ allowStale: true });
  assert.equal(fastOrigin, "https://layu.shapez.ltd");
  assert.equal(probeCalls, 2, "must trigger background refresh");
  resolveSecondProbe();
  await new Promise((r) => {
    setTimeout(r, 5);
  });
  assert.equal(net.current(), "https://layu.love");

  // Sidebar controller must still warm hostNetwork even if another plugin already claimed SIDEBAR_CLIP_FALLBACK_ATTR
  let warmed = 0;
  const rootEl = createMockElement("html");
  rootEl.setAttribute("data-layu-planner-clip-fallback", "");
  rootEl.setAttribute("data-layu-planner-sidebar-owner", "");
  const doc = { documentElement: rootEl, addEventListener() {}, removeEventListener() {} };
  const ctrlWin = {
    location: { protocol: "https:", hostname: "www.milkywayidlecn.com" },
    addEventListener() {},
    removeEventListener() {}
  };
  ctrlWin.top = ctrlWin;
  ctrlWin.self = ctrlWin;
  const ctrl = createPlannerSidebarController({
    hostNetwork: {
      watch: () => () => {},
      resolve: () => {
        warmed += 1;
        return Promise.resolve("https://layu.shapez.ltd");
      },
      invalidate() {},
      current: () => "https://layu.shapez.ltd",
      isFresh: () => true
    },
    doc,
    win: ctrlWin
  });
  ctrl.start();
  assert.equal(warmed, 1, "sidebar start must warm hostNetwork even when another plugin owns sidebar");
  ctrl.destroy();
});

test("openRoomInOptimizer appends roomType query hint on target URL", async () => {
  const state = makeCookingState();
  const { win, openedTab } = createFakeWindowForHandoff();
  const ok = openRoomInOptimizer(
    {
      state,
      initClientData: {},
      room: { roomType: LABYRINTH_SKILLING_ROOM_TYPE, skillHrid: "/skills/cooking", recommendedLevel: 173 }
    },
    {
      hostNetwork: { resolve: () => Promise.resolve("https://layu.shapez.ltd") },
      win
    }
  );
  assert.equal(ok, true);
  await new Promise((r) => {
    setTimeout(r, 10);
  });
  const parsed = new URL(openedTab.href);
  assert.equal(parsed.searchParams.get("roomType"), "skilling");
  assert.equal(parsed.hash, "#labyrinth");
});
