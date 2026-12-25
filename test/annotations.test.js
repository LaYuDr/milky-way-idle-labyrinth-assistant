const test = require("node:test");
const assert = require("node:assert/strict");
const annotations = require("../src/features/annotations.js");
const beacons = require("../src/planner/beacons.js");

function createMemoryStorage({ throwOnSet = false } = {}) {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => {
      if (throwOnSet) throw new Error("quota exceeded");
      map.set(key, String(value));
    },
    dump: () => map
  };
}

test("normalize 清洗无效坐标、重复路径与未知贴纸", () => {
  for (const broken of [null, [], "bad", 42]) {
    assert.deepEqual(annotations.normalize(broken, 16), {
      routes: { primary: [], alt: [] },
      stickers: {}
    });
  }
  assert.deepEqual(
    annotations.normalize(
      {
        routes: {
          primary: [0, 1, 1, -1, 16, "2", 2],
          alt: [5, 5, 6]
        },
        stickers: {
          0: "star",
          3: "unknown",
          16: "avoid",
          abc: "shroud",
          7: "beacon"
        }
      },
      16
    ),
    {
      routes: { primary: [0, 1, 2], alt: [5, 6] },
      stickers: { 0: "star", 7: "beacon" }
    }
  );
});

test("stepPath 支持邻接延伸、快速拖拽插值、多步回退、直线快连及远点重起", () => {
  let data = annotations.createEmpty();
  // Click start at 0, fast-drag directly to 2 (skips 1) then L-corner directly to 7 (3,1) on 4x4 grid
  data = annotations.stepPath(data, "primary", 0, true, 4).data;
  data = annotations.stepPath(data, "primary", 2, false, 4).data;
  assert.deepEqual(data.routes.primary, [0, 1, 2]);
  data = annotations.stepPath(data, "primary", 7, false, 4, { preferHorizontal: true }).data;
  assert.deepEqual(data.routes.primary, [0, 1, 2, 3, 7]);

  // Multi-step drag backtrack back to 1 smoothly unwinds 2, 3, 7
  data = annotations.stepPath(data, "primary", 1, false, 4).data;
  assert.deepEqual(data.routes.primary, [0, 1]);

  // Clicking straight down in same column (1 -> 13) auto-connects straight segment
  data = annotations.stepPath(data, "primary", 13, true, 4).data;
  assert.deepEqual(data.routes.primary, [0, 1, 5, 9, 13]);

  // Clicking earlier node (5) truncates route to [0, 1, 5]
  data = annotations.stepPath(data, "primary", 5, true, 4).data;
  assert.deepEqual(data.routes.primary, [0, 1, 5]);

  // Clicking tail (5) pops it
  data = annotations.stepPath(data, "primary", 5, true, 4).data;
  assert.deepEqual(data.routes.primary, [0, 1]);

  // Clicking non-collinear far cell (10) starts a fresh line
  data = annotations.stepPath(data, "primary", 10, true, 4).data;
  assert.deepEqual(data.routes.primary, [10]);
});

test("interpolateCells 自动补齐拐角并绕开已占格", () => {
  assert.deepEqual(annotations.interpolateCells(0, 5, 4, { preferHorizontal: true }), [1, 5]);
  assert.deepEqual(annotations.interpolateCells(0, 5, 4, { preferHorizontal: false }), [4, 5]);
  // If 1 is occupied, diagonal 0 -> 5 picks unoccupied corner 4
  assert.deepEqual(annotations.interpolateCells(0, 5, 4, { preferHorizontal: true, avoid: new Set([1]) }), [4, 5]);
});

test("applySticker 支持贴标切换与擦除并保持剩余路线连通", () => {
  let data = annotations.normalize(
    {
      routes: { primary: [0, 1, 2, 3], alt: [4, 5] },
      stickers: { 2: "shroud", 5: "star" }
    },
    16
  );
  // Toggle off same sticker
  data = annotations.applySticker(data, 5, "star", "toggle", 16).data;
  assert.equal(data.stickers[5], undefined);

  // Add new sticker
  data = annotations.applySticker(data, 5, "maybe", "add", 16).data;
  assert.equal(data.stickers[5], "maybe");

  // Erase cell 2 removes sticker AND truncates primary route at 2 (keeps [0, 1] connected)
  data = annotations.applySticker(data, 2, null, "erase", 16).data;
  assert.equal(data.stickers[2], undefined);
  assert.deepEqual(data.routes.primary, [0, 1]);
  assert.deepEqual(data.routes.alt, [4, 5]);
});

test("按楼层存取标记、自动淘汰旧楼层并容错损坏或只读存储", () => {
  const storage = createMemoryStorage();
  for (let i = 1; i <= 8; i++) {
    const data = { routes: { primary: [0, i], alt: [] }, stickers: { [i]: "star" } };
    assert.equal(annotations.saveFloor(storage, `floor-${i}`, data, 16), true);
  }
  // Oldest 2 floors (1, 2) evicted beyond MAX_FLOORS (6)
  assert.equal(annotations.isEmpty(annotations.loadFloor(storage, "floor-1", 16)), true);
  assert.equal(annotations.isEmpty(annotations.loadFloor(storage, "floor-2", 16)), true);
  assert.deepEqual(annotations.loadFloor(storage, "floor-8", 16).routes.primary, [0, 8]);

  // Saving empty clears that floor
  assert.equal(annotations.saveFloor(storage, "floor-8", annotations.createEmpty(), 16), true);
  assert.equal(annotations.isEmpty(annotations.loadFloor(storage, "floor-8", 16)), true);

  // Corrupt JSON returns empty cleanly
  storage.setItem(annotations.STORAGE_KEY, "{broken");
  assert.equal(annotations.isEmpty(annotations.loadFloor(storage, "floor-3", 16)), true);

  // Throwing storage returns false without throwing
  const ro = createMemoryStorage({ throwOnSet: true });
  assert.equal(annotations.saveFloor(ro, "floor-1", { routes: { primary: [0], alt: [] }, stickers: {} }, 16), false);
});

test("beaconPreviewCells 与 summarize 按当前探照灯形状统计暗格与资源", () => {
  const size = 4;
  const cells = Array.from({ length: 16 }, (_, id) => ({
    type: id === 0 ? "start" : id === 15 ? "exit" : id < 4 ? "challenge" : "unknown",
    visited: id === 0,
    revealed: id < 4 || id === 15
  }));
  const map = {
    size,
    cells,
    shroudCount: 1,
    beaconAdvice: { item: "/items/basic_beacon", remaining: 2 }
  };
  const data = {
    routes: { primary: [0, 1, 5, 9], alt: [4, 8] },
    stickers: { 1: "shroud", 2: "shroud", 6: "beacon", 9: "star", 10: "avoid" }
  };
  // basic_beacon at (2,1)=6 covers (2,0)=2(revealed), (1,1)=5(fog), (2,1)=6(fog), (3,1)=7(fog), (2,2)=10(fog)
  const preview = annotations.beaconPreviewCells(data, map, beacons.BEACON_PATTERNS);
  assert.deepEqual(
    [...preview].sort((a, b) => a - b),
    [5, 6, 7, 10]
  );

  const summary = annotations.summarize(data, map, beacons.BEACON_PATTERNS);
  assert.deepEqual(summary, {
    primarySteps: 4,
    altSteps: 2,
    fogInPrimary: 2,
    shrouds: 2,
    beacons: 1,
    stars: 1,
    avoids: 1,
    maybes: 0,
    stickerCount: 5,
    beaconRevealCount: 4,
    shroudRemaining: 1,
    beaconRemaining: 2
  });
});

test("createAnnotationState 支持撤销/重做、楼层切换恢复与清空", () => {
  const storage = createMemoryStorage();
  const state = annotations.createAnnotationState({ getStorage: () => storage });
  assert.equal(state.syncFloor("floor-1", 16), true);
  assert.equal(state.canUndo(), false);

  state.commit({ routes: { primary: [0, 1], alt: [] }, stickers: { 2: "star" } });
  assert.equal(state.canUndo(), true);
  assert.deepEqual(state.getData().routes.primary, [0, 1]);

  assert.equal(state.undo(), true);
  assert.equal(annotations.isEmpty(state.getData()), true);
  assert.equal(state.canRedo(), true);

  assert.equal(state.redo(), true);
  assert.equal(state.getData().stickers[2], "star");

  // Floor switch resets undo stack and loads separate floor data
  assert.equal(state.syncFloor("floor-2", 16), true);
  assert.equal(state.canUndo(), false);
  assert.equal(annotations.isEmpty(state.getData()), true);

  assert.equal(state.syncFloor("floor-1", 16), true);
  assert.equal(state.getData().stickers[2], "star");
  assert.equal(state.clear(), true);
  assert.equal(annotations.isEmpty(state.getData()), true);
});
