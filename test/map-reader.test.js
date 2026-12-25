const test = require("node:test");
const assert = require("node:assert/strict");
const pathSolver = require("../src/planner/path-solver.js");
const { readMap, computeMapFingerprint } = require("../src/features/map-reader.js");

function fixture() {
  const nodes = Array.from({ length: 9 }, (_, id) => ({
    dataset: { roomX: String(id % 3), roomY: String(Math.floor(id / 3)) },
    className: id === 0 ? "LabyrinthPanel_clearedRoom_hash" : "LabyrinthPanel_fogRoom_hash",
    level: null,
    querySelector(selector) {
      return selector.includes("roomLevel") ? this.level : null;
    }
  }));
  const grid = { querySelectorAll: () => nodes };
  return { nodes, document: { querySelector: () => grid } };
}

function level(node, blocked) {
  node.level = {
    textContent: "Lv.73",
    className: `LabyrinthPanel_roomLevel_hash ${blocked ? "LabyrinthPanel_roomLevelWarning_hash" : ""}`
  };
}

test("等级警告为障碍，白色可通行，未揭示格仍未知", () => {
  const f = fixture();
  level(f.nodes[1], true);
  level(f.nodes[3], false);
  const map = readMap(f.document);
  assert.equal(map.cells[1].passable, false);
  assert.equal(map.cells[3].passable, true);
  assert.equal(map.cells[2].passable, null);
  assert.equal(map.cells[2].revealed, false);
  assert.equal(pathSolver.plan(map).main.source, 3);
  assert.ok(!pathSolver.plan(map).main.path.includes(1));
});

test("同一地图警告更新后立即使用新规则，不保留手动覆盖", () => {
  const f = fixture();
  level(f.nodes[1], true);
  level(f.nodes[3], true);
  assert.equal(pathSolver.plan(readMap(f.document)).main, null);
  level(f.nodes[1], false);
  assert.equal(pathSolver.plan(readMap(f.document)).main.source, 1);
  level(f.nodes[1], true);
  level(f.nodes[3], false);
  assert.equal(pathSolver.plan(readMap(f.document)).main.source, 3);
});

test("已通关房不因残留警告被阻断，缺少等级不猜测可通行", () => {
  const f = fixture();
  level(f.nodes[1], true);
  f.nodes[1].className = "LabyrinthPanel_clearedRoom_hash";
  f.nodes[3].level = { textContent: "", className: "LabyrinthPanel_roomLevel_hash" };
  const map = readMap(f.document);
  assert.equal(map.cells[1].passable, true);
  assert.equal(map.cells[3].passable, null);
});

test("队列扩展的 visibleRoom 样式不代表揭示，也不代表已经进入", () => {
  const f = fixture();
  f.nodes[1].className = "LabyrinthPanel_visibleRoom_hash";
  f.nodes[1].querySelector = (selector) => (selector.includes("queueNumber") ? { textContent: "2" } : null);
  f.nodes[3].querySelector = (selector) => (selector.includes("queueNumber") ? { textContent: "1" } : null);
  const map = readMap(f.document);
  assert.equal(map.cells[1].revealed, false);
  assert.equal(map.cells[1].entered, false);
  assert.equal(map.cells[1].visited, false);
  assert.deepEqual(Array.from(map.queue), [3, 1]);
  assert.equal(pathSolver.plan(map).main.cost, 3);
  assert.equal(map.cells[1].queueOrder, undefined);
});

test("只有有效原生编号才作为已规划房间，孤立编号不提供起点", () => {
  const f = fixture();
  let number = "1";
  f.nodes[7].querySelector = (selector) => (selector.includes("queueNumber") ? { textContent: number } : null);
  for (const value of ["1", "8", " 12 "]) {
    number = value;
    const map = readMap(f.document);
    assert.deepEqual(Array.from(map.queue), [7]);
    assert.equal(map.cells[7].revealed, false);
    assert.equal(pathSolver.plan(map).main.source, 0);
    assert.equal(pathSolver.plan(map).main.cost, 4);
  }
  for (const value of ["", "0", "-1", "预览", "1.5", "9007199254740992"]) {
    number = value;
    assert.deepEqual(Array.from(readMap(f.document).queue), []);
  }
});

test("楼层范围使用匹配地图的当前层，本次挑战和角色共同标识楼层", () => {
  const f = fixture();
  const state = {
    character: { id: "a" },
    characterLabyrinth: {
      currentFloor: 6,
      startedAt: "run-a",
      roomData: Array.from({ length: 3 }, () => Array(3).fill(null))
    }
  };
  const map = readMap(f.document, state);
  assert.equal(map.floor, 6);
  assert.equal(map.floorKey, JSON.stringify(["a", "run-a", 6]));
  state.characterLabyrinth.startedAt = "run-b";
  assert.notEqual(readMap(f.document, state).floorKey, map.floorKey);
  state.character.id = "b";
  assert.equal(readMap(f.document, state).floorKey, JSON.stringify(["b", "run-b", 6]));
  for (const value of [undefined, null, 0, -1, 1.5, "6"]) {
    state.characterLabyrinth.currentFloor = value;
    assert.equal(readMap(f.document, state).floor, null);
  }
  state.characterLabyrinth.currentFloor = 6;
  state.characterLabyrinth.roomData = [[]];
  assert.equal(readMap(f.document, state).floorKey, null);
  assert.equal(readMap(f.document).floor, null);
});

test("探照灯按钮位于地图容器外侧，预览实时去重且退出后清除", () => {
  const f = fixture();
  let item = "#expert_beacon";
  const button = { textContent: "使用" };
  const supply = {
    querySelectorAll(selector) {
      if (selector === "use,image,img") return [{ getAttribute: () => item }];
      if (selector === "button") return [button];
      return [];
    }
  };
  const panel = { querySelectorAll: () => [supply] };
  const activeRun = { parentElement: panel, querySelectorAll: () => [] };
  const grid = f.document.querySelector();
  grid.closest = () => activeRun;
  assert.equal(readMap(f.document).beaconMode, false);
  button.textContent = "X";
  assert.equal(readMap(f.document).beaconMode, true);
  assert.equal(readMap(f.document).beaconPreviewCount, null);
  f.nodes[0].className += " LabyrinthPanel_supplyHover_hash LabyrinthPanel_beaconPreview_hash";
  level(f.nodes[1], false);
  for (const id of [1, 2, 8]) f.nodes[id].className += " LabyrinthPanel_beaconPreview_hash";
  assert.equal(readMap(f.document).beaconPreviewCount, 1); // Exclude known, cleared and exit rooms.
  assert.equal(readMap(f.document).beaconPreviewCount, 1);
  f.nodes[2].className = "LabyrinthPanel_fogRoom_hash";
  assert.equal(readMap(f.document).beaconPreviewCount, 0);
  for (const node of f.nodes) node.className = node.className.replaceAll(" LabyrinthPanel_beaconPreview_hash", "");
  assert.equal(readMap(f.document).beaconPreviewCount, 0);
  button.textContent = "使用";
  assert.equal(readMap(f.document).beaconPreviewCount, null);
  button.textContent = "X";
  item = "#expert_shroud";
  assert.equal(readMap(f.document).beaconMode, false);
  assert.equal(readMap(f.document).shroudMode, true);
  assert.equal(readMap(f.document).beaconPreviewCount, null);
  button.textContent = "使用";
  assert.equal(readMap(f.document).shroudMode, false);
});

test("读取失败房间标记并区分已进入与曾失败状态", () => {
  const f = fixture();
  f.nodes[1].querySelector = (selector) => (selector.includes("roomEntered") ? {} : null);
  f.nodes[2].querySelector = (selector) => (selector.includes("roomFailCount") ? {} : null);
  const map = readMap(f.document);
  assert.equal(map.cells[1].entered, true);
  assert.equal(map.cells[1].failed, false);
  assert.equal(map.cells[2].entered, true);
  assert.equal(map.cells[2].failed, true);
  assert.equal(map.cells[3].entered, false);
  assert.equal(map.cells[3].failed, false);
});

test("原生队列按编号排序，重复编号保守忽略，顺序改变会影响连接", () => {
  const f = fixture();
  const orders = { 1: "1", 4: "2" };
  for (const id of [1, 4]) {
    f.nodes[id].querySelector = (selector) => (selector.includes("queueNumber") ? { textContent: orders[id] } : null);
  }
  assert.deepEqual(Array.from(readMap(f.document).queue), [1, 4]);
  assert.equal(pathSolver.plan(readMap(f.document)).main.source, 4);
  orders[1] = "2";
  orders[4] = "1";
  assert.deepEqual(Array.from(readMap(f.document).queue), [4, 1]);
  assert.equal(pathSolver.plan(readMap(f.document)).main.source, 1);
  orders[1] = "1";
  assert.deepEqual(Array.from(readMap(f.document).queue), []);
});

test("computeMapFingerprint 稳定无副作用且响应地图格状态、队列、悬停与斗篷概率变化", () => {
  const f = fixture();
  level(f.nodes[1], false);
  const mapA = readMap(f.document);
  const fp1 = computeMapFingerprint(mapA);
  const fp2 = computeMapFingerprint(readMap(f.document));
  assert.equal(fp1, fp2);
  assert.ok(fp1.length > 0);
  assert.equal(computeMapFingerprint(null), "");

  level(f.nodes[1], true);
  const fpBlocked = computeMapFingerprint(readMap(f.document));
  assert.notEqual(fpBlocked, fp1);

  const mapQueue = readMap(f.document);
  mapQueue.queue = [3];
  assert.notEqual(computeMapFingerprint(mapQueue), fpBlocked);

  const mapForce = readMap(f.document);
  mapForce.cells[1].forceChance = 0.84;
  assert.notEqual(computeMapFingerprint(mapForce), fpBlocked);
});
