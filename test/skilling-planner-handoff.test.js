const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

function createBridgeContext() {
  const opened = [];
  const root = {
    document: {},
    MwiPlannerOpenRoomInOptimizer(payload) {
      opened.push(payload);
      return true;
    }
  };
  root.globalThis = root;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../src/calculator/simulator-bridge.js"), "utf8"), root);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../src/calculator/previews.js"), "utf8"), root);
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "../src/calculator/automation.js"), "utf8"), root);

  const ctx = {
    SIMULATOR_BRIDGE_SOURCE: "mwi-labyrinth-assistant",
    SIMULATOR_BRIDGE_VERSION: 2,
    LABYRINTH_COMBAT_ROOM_TYPE: "/labyrinth_room_types/combat",
    LABYRINTH_SKILLING_ROOM_TYPE: "/labyrinth_room_types/skilling",
    PREVIEW_CELL_BOUND_FLAG: "previewBound",
    AUTOMATION_ESTIMATE_CELL_BOUND_FLAG: "autoEstBound",
    AUTOMATION_RECOMMEND_CELL_BOUND_FLAG: "autoRecBound",
    skillingPreviewByCell: new Map(),
    combatPreviewByCell: new Map(),
    automationEstimateByRoomTypeKey: new Map(),
    automationRecommendByRoomTypeKey: new Map(),
    window: {
      location: { hostname: "www.milkywayidlecn.com" },
      alert: () => {}
    },
    listen: (cell, name, handler) => cell.listeners.set(name, handler),
    finiteNumber: (v, fb = 0) => (Number.isFinite(Number(v)) ? Number(v) : fb),
    getUiLanguage: () => "zh",
    skillHridToSkillId: (hrid) => String(hrid || "").replace(/^\/skills\//, ""),
    skillIdToActionTypeHrid: (id) => `/action_types/${id}`,
    getToolSlotForActionType: (actionTypeHrid) =>
      `/item_locations/${String(actionTypeHrid || "").replace(/^\/action_types\//, "")}_tool`,
    shouldUseWearableSlotForSkillingAction: (slotKey, actionTypeHrid) =>
      !slotKey.endsWith("_tool") ||
      slotKey === `/item_locations/${String(actionTypeHrid || "").replace(/^\/action_types\//, "")}_tool`,
    getLabyrinthCrateSelection: () => ({ teaCrateItemHrid: "/items/advanced_tea_crate" }),
    resolveLabyrinthUpgradeLevels: () => ({
      skilling_speed: 6,
      skilling_efficiency: 5,
      skilling_success: 4,
      skilling_double_progress: 3,
      experience: 2
    }),
    getSkillLevel: (_map, skillHrid) => (skillHrid === "/skills/cooking" ? 101 : 100),
    buildHouseRoomLevelMap: () => ({ "/house_rooms/kitchen": 4, "/house_rooms/dairy_barn": 4 }),
    buildMaxEnhancementByItem: () => new Map(),
    getLabyrinthRoomLoadout: () => ({
      loadout: {
        wearableMap: {
          "/item_locations/cooking_tool": "/items/holy_spatula::10",
          "/item_locations/head": "/items/red_culinary_hat::10"
        }
      }
    }),
    resolveLoadoutWearableMap: () =>
      new Map([
        ["/item_locations/cooking_tool", { itemHrid: "/items/holy_spatula", enhancementLevel: 10 }],
        ["/item_locations/head", { itemHrid: "/items/red_culinary_hat", enhancementLevel: 10 }],
        ["/item_locations/milking_tool", { itemHrid: "/items/holy_brush", enhancementLevel: 10 }]
      ]),
    resolveWearableEnhancement: (entry) => Number(entry?.enhancementLevel || 0),
    parseWearableReference: () => null,
    getCurrentEquippedItemForLocation: () => null,
    getRoomKeyFromCell: (cell) => cell.roomKey,
    parseRoomKey: () => ({ x: 0, y: 0 }),
    getInitClientData: () => ({}),
    getGameState: () => ({
      character: { id: 12345 },
      characterSkillMap: {},
      characterLabyrinth: {
        roomData: [
          [
            {
              roomType: "/labyrinth_room_types/skilling",
              skillHrid: "/skills/cooking",
              recommendedLevel: 173
            }
          ]
        ]
      }
    }),
    getLabyrinthPanelInstance: () => null,
    getAutomationRoomTypeEntryByKey: (key) =>
      key === "cooking" ? { key: "cooking", isCombat: false, skillHrid: "/skills/cooking" } : null,
    createAutomationRoomFromEntry: (entry, level) => ({
      roomType: "/labyrinth_room_types/skilling",
      skillHrid: entry.skillHrid,
      recommendedLevel: level
    }),
    t: (k) => k
  };

  root.MwiLabyrinthCalculatorModules["simulator-bridge"](ctx);
  root.MwiLabyrinthCalculatorModules.previews(ctx);
  root.MwiLabyrinthCalculatorModules.automation(ctx);
  ctx.getLabyrinthPanelInstance = () => null;
  ctx.getAutomationRoomTypeEntryByKey = (key) =>
    key === "cooking" ? { key: "cooking", isCombat: false, skillHrid: "/skills/cooking" } : null;
  ctx.getCellPreview = (cell) => ctx.combatPreviewByCell.get(cell) || ctx.skillingPreviewByCell.get(cell);
  return { ctx, opened };
}

test("right-clicking a skilling room map cell hands off live skill, room level, and filtered gear to planner", () => {
  const { ctx, opened } = createBridgeContext();
  const cell = { listeners: new Map(), isConnected: true, roomKey: "0,0" };
  ctx.setCellSkillingPreview(cell, { type: "skilling", skillHrid: "/skills/cooking" });

  let prevented = false;
  let stopped = false;
  cell.listeners.get("contextmenu")({
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {
      stopped = true;
    }
  });

  assert.equal(prevented, true);
  assert.equal(stopped, true);
  assert.equal(opened.length, 1);
  const payload = opened[0];
  assert.equal(payload.roomType, "skilling");
  assert.equal(payload.skill, "cooking");
  assert.equal(payload.skillHrid, "/skills/cooking");
  assert.equal(payload.roomLevel, 173);
  assert.equal(payload.skillLevel, 101);
  assert.equal(payload.teaCrateItemHrid, "/items/advanced_tea_crate");
  assert.equal(payload.houseRooms["/house_rooms/kitchen"], 4);
  assert.deepEqual(
    Array.from(payload.equipment, (e) => e.itemHrid),
    ["/items/holy_spatula", "/items/red_culinary_hat"]
  );
});

test("right-clicking a skilling row in automation table opens planner at that room level", () => {
  const { ctx, opened } = createBridgeContext();
  ctx.automationEstimateByRoomTypeKey.set("cooking", {
    status: "ready",
    isCombat: false,
    roomLevel: 196
  });
  const cell = {
    listeners: new Map(),
    getAttribute: (name) => (name === "data-mwi-labyrinth-calc-auto-room-key" ? "cooking" : "")
  };
  ctx.bindAutomationEstimateCellEvents(cell);

  let prevented = false;
  cell.listeners.get("contextmenu")({
    preventDefault: () => {
      prevented = true;
    },
    stopPropagation: () => {}
  });

  assert.equal(prevented, true);
  assert.equal(opened.length, 1);
  assert.equal(opened[0].roomType, "skilling");
  assert.equal(opened[0].skill, "cooking");
  assert.equal(opened[0].roomLevel, 196);
});
