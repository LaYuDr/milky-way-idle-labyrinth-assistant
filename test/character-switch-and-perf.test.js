const assert = require("node:assert/strict");
const test = require("node:test");
const { createStateReader } = require("../src/game/state-reader.js");
const { createDomScheduler } = require("../src/core/dom-scheduler.js");
const { createCurveEngine } = require("../src/engine/curve-engine.js");
const { createSkillingSolver } = require("../src/engine/skilling-solver.js");
const { createAutomationSolver } = require("../src/features/automation-solver.js");
const { createProgressTracker } = require("../src/live/progress-tracker.js");

test("state-reader：SPA 切角色（如切铁牛）卸载旧 GamePage 后不得粘滞旧回退实例", () => {
  // 模拟角色 A 的 GamePage：通过 fallback(_reactRootContainer) 找到，随后卸载（_isMounted=false 且宿主节点断开），但 #root 永不断开且旧 state 仍残留
  const hostNodeA = { nodeType: 1, isConnected: true };
  const instanceA = {
    _isMounted: true,
    state: {
      character: { id: "char-main" },
      characterLabyrinth: { currentFloor: 5, startedAt: "2026-12-31T00:00:00Z", roomData: [[]] }
    }
  };
  const fiberA = { stateNode: instanceA, child: { stateNode: hostNodeA, child: null, sibling: null }, sibling: null };

  const hostNodeB = { nodeType: 1, isConnected: true };
  const instanceB = {
    _isMounted: true,
    state: {
      character: { id: "char-ironcow" },
      characterLabyrinth: { currentFloor: 1, startedAt: "2026-12-31T01:00:00Z", roomData: [[]] }
    }
  };
  const fiberB = { stateNode: instanceB, child: { stateNode: hostNodeB, child: null, sibling: null }, sibling: null };

  const rootContainer = { current: { stateNode: null, child: fiberA, sibling: null } };
  const rootEl = { id: "root", isConnected: true, _reactRootContainer: rootContainer };
  let activeGamePageEl = null;

  const doc = {
    querySelector(sel) {
      if (activeGamePageEl && (sel.includes("GamePage_gamePage") || sel.includes('class^="GamePage"'))) {
        return activeGamePageEl;
      }
      return null;
    },
    getElementById(id) {
      return id === "root" ? rootEl : null;
    },
    querySelectorAll() {
      return [];
    }
  };

  const reader = createStateReader({ doc, win: {} });

  // 1. 首次读取命中角色 A（走 fallback 路径并缓存）
  assert.equal(reader.getGameState()?.character?.id, "char-main");
  assert.equal(reader.peekGameState()?.character?.id, "char-main");

  // 2. 切号经过选角页：旧 GamePage 卸载（state 仍保留 characterLabyrinth），#root 依然 connected
  instanceA._isMounted = false;
  hostNodeA.isConnected = false;
  rootContainer.current = { stateNode: null, child: null, sibling: null };
  assert.equal(reader.peekGameState(), null, "卸载后的旧实例不得在 peekGameState 中继续返回");
  assert.equal(reader.getGameState(), null, "切号过渡期不得返回旧角色残留 state");

  // 3. 进入铁牛角色：挂载全新 GamePage（带 2 层 Fiber 包装），直接定位或 fallback 均应拿到铁牛
  const wrapperFiber = { stateNode: null, return: fiberB };
  activeGamePageEl = {
    nodeType: 1,
    isConnected: true,
    className: "ThemeWrap GamePage_gamePage__abc",
    __reactFiber$xyz: { stateNode: null, return: wrapperFiber }
  };
  rootContainer.current = { stateNode: null, child: fiberB, sibling: null };

  assert.equal(reader.getGameState()?.character?.id, "char-ironcow");
  assert.equal(reader.peekGameState()?.character?.id, "char-ironcow");

  // 4. 铁牛切回大号但仅走 fallback 且不置 _isMounted（仅断开宿主 DOM 节点）
  activeGamePageEl.isConnected = false;
  activeGamePageEl = null;
  hostNodeB.isConnected = false;
  const hostNodeC = { nodeType: 1, isConnected: true };
  const instanceC = { state: { character: { id: "char-third" }, characterLabyrinth: { currentFloor: 2 } } };
  const fiberC = { stateNode: instanceC, child: { stateNode: hostNodeC, child: null, sibling: null }, sibling: null };
  rootContainer.current = { stateNode: null, child: fiberC, sibling: null };
  assert.equal(reader.getGameState()?.character?.id, "char-third");

  reader.destroy();
});

test("dom-scheduler：真实 DOM 活跃态仅观测迷宫面板子树且分离 Header 变更与 80ms 节流", () => {
  const observedCalls = [];
  let obsCb = null;
  class FakeObserver {
    constructor(cb) {
      obsCb = cb;
    }
    observe(target, opts) {
      observedCalls.push({ target, opts });
    }
    disconnect() {
      observedCalls.length = 0;
    }
    takeRecords() {
      return [];
    }
  }

  function makeNode(cls, parent = null) {
    return {
      nodeType: 1,
      className: cls,
      isConnected: true,
      parentElement: parent,
      contains: () => false,
      matches(sel) {
        if (sel.includes("Header_actionName") && cls.includes("Header_actionName")) return true;
        if (sel.includes("LabyrinthPanel_labyrinthPanel") && cls.includes("LabyrinthPanel_labyrinthPanel")) return true;
        return false;
      },
      closest(sel) {
        return this.matches(sel) ? this : null;
      },
      querySelector: () => null
    };
  }

  const body = makeNode("App_body");
  const panelParent = makeNode("MainPanel_container", body);
  const panel = makeNode("LabyrinthPanel_labyrinthPanel__1", panelParent);
  const header = makeNode("Header_actionName__1", body);

  let nowMs = 1000;
  const timeouts = [];
  const frames = [];
  const win = {
    MutationObserver: FakeObserver,
    performance: { now: () => nowMs },
    setInterval: () => 1,
    clearInterval() {},
    setTimeout(fn, ms) {
      const entry = { id: timeouts.length + 1, fn, ms, cleared: false };
      timeouts.push(entry);
      return entry.id;
    },
    clearTimeout(id) {
      const entry = timeouts.find((t) => t.id === id);
      if (entry) entry.cleared = true;
    },
    requestAnimationFrame(fn) {
      frames.push(fn);
      return frames.length;
    },
    cancelAnimationFrame() {},
    addEventListener() {}
  };
  const doc = {
    hidden: false,
    body,
    querySelector(sel) {
      if (sel.includes("LabyrinthPanel_labyrinthPanel")) return panel;
      if (sel.includes("Header_actionName")) return header;
      return null;
    },
    addEventListener() {}
  };

  const receivedFlags = [];
  const scheduler = createDomScheduler({ doc, win, minFlushIntervalMs: 80 });
  scheduler.onDomChange((flags) => receivedFlags.push(flags));
  scheduler.start();
  scheduler.setActive(true);

  // 活跃态不得在 document.body 上开启 attributes/characterData 监听
  const bodyCalls = observedCalls.filter((c) => c.target === body);
  assert.equal(bodyCalls.length, 0, "迷宫面板已挂载时不得再监听整个 body");
  assert.ok(observedCalls.some((c) => c.target === panel && c.opts.attributes === true));
  assert.ok(observedCalls.some((c) => c.target === panelParent && c.opts.childList === true && !c.opts.subtree));
  assert.ok(observedCalls.some((c) => c.target === header && c.opts.childList === true && !c.opts.attributes));

  // Header_actionName 变动应仅置 header: true，不得误置 childList: true
  obsCb([{ type: "childList", target: header, addedNodes: [{ nodeType: 3 }], removedNodes: [] }]);
  assert.equal(frames.length, 1);
  frames.shift()();
  assert.deepEqual(receivedFlags[0], { childList: false, attributes: false, characterData: false, header: true });

  // 20ms 后再次变动应命中 80ms 节流（延迟至 setTimeout，不立刻排 rAF）
  nowMs += 20;
  obsCb([{ type: "attributes", target: panel, addedNodes: [], removedNodes: [] }]);
  assert.equal(frames.length, 0, "80ms 窗口内应合并节流");
  assert.equal(timeouts.filter((t) => !t.cleared).length, 1);

  scheduler.destroy();
});

test("curve-engine：纯生活技能房楼层重复调度不会反复重建角色快照与技能曲线", () => {
  let extractCount = 0;
  let curveCalls = 0;
  const engine = createCurveEngine({
    workerPool: { cancelQueuedByPriority() {} },
    skillingSolver: {
      getSkillingCurve() {
        curveCalls += 1;
        return new Float64Array(4);
      }
    },
    fingerprintTracker: {
      getSyncGameDataHash: () => "gd-1",
      extractSkillingProfile() {
        extractCount += 1;
        return { skillHrid: "/skills/foraging", key: "sk-1" };
      }
    },
    stateReader: {
      getInitClientData: () => ({ itemDetailMap: {} })
    },
    isSurfaceActive: () => true,
    getIdentity: () => "char-1"
  });

  const skillOnlyState = {
    character: { id: "char-1" },
    characterLabyrinth: {
      currentFloor: 1,
      startedAt: "2026-12-31T00:00:00Z",
      roomData: [[{ roomType: "/labyrinth_room_types/skilling", skillHrid: "/skills/foraging", recommendedLevel: 25 }]]
    },
    characterSkillMap: new Map(),
    characterItemMap: new Map()
  };

  engine.scheduleBackgroundPrecompute(skillOnlyState, { inputRevision: 1 });
  engine.scheduleBackgroundPrecompute(skillOnlyState, { inputRevision: 1 });
  engine.scheduleBackgroundPrecompute(skillOnlyState, { inputRevision: 1 });
  assert.equal(extractCount, 1, "同一纯技能层未变更输入时仅应预热一次");
  assert.equal(curveCalls, 1);

  // 输入版本号变化（换装/升级）后重新预热一次
  engine.scheduleBackgroundPrecompute(skillOnlyState, { inputRevision: 2 });
  assert.equal(extractCount, 2);
  engine.dispose();
});

test("automation-solver：快照构建异常时显式报错并复位 running，不静默卡死", async () => {
  const statuses = [];
  const solver = createAutomationSolver({
    getGameState: () => ({
      character: { id: "char-1" },
      characterLabyrinth: { currentFloor: 1 },
      // 注入不可被 structuredClone 克隆的函数，验证异常不会落在 try 块外被吞掉
      characterSetting: { brokenFn: () => {} }
    }),
    getInitClientData: () => ({ itemDetailMap: {} }),
    getIdentity: () => "char-1",
    evaluateSkillingRoom: () => null,
    evaluateCombatRoom: async () => null
  });

  const outcome = await solver.runEstimate({
    entries: [{ key: "foraging", isCombat: false, skillHrid: "/skills/foraging" }],
    combatTrials: 250,
    onStatus: (s) => statuses.push(s)
  });

  assert.equal(solver.isRunning(), false, "异常后必须复位 running 标志");
  assert.ok(outcome.error, "应捕获并返回快照异常");
  assert.ok(statuses.some((s) => s.running === false && String(s.message || "").includes("计算失败")));
});

test("skilling-solver：summaryOnly 模式必须返回 expectedSecondsPerClear，保证按耗时推荐生活房正常", () => {
  const fs = require("node:fs");
  const path = require("node:path");
  const initData = JSON.parse(fs.readFileSync(path.resolve(__dirname, "fixtures/combat-game-data.json"), "utf8"));
  const state = {
    character: { id: 1001 },
    characterLabyrinth: { teaCrateItemHrid: "/items/expert_tea_crate" },
    characterSkillMap: { "/skills/milking": { level: 100, experience: 100 } },
    characterItemMap: {},
    characterSetting: {}
  };
  const solver = createSkillingSolver({});
  const summary = solver.evaluateSkillingRoom(
    state,
    initData,
    { roomType: "/labyrinth_room_types/skilling", skillHrid: "/skills/milking", recommendedLevel: 80 },
    null,
    { includePersonalBuffs: false, summaryOnly: true }
  );
  assert.ok(Number.isFinite(summary?.expectedSecondsPerClear) && summary.expectedSecondsPerClear > 0);
});

test("progress-tracker：原地更新 roomData 揭示新地块时必须触发自动重算", () => {
  const roomData = [[{ roomType: "/labyrinth_room_types/start", isCleared: true }, {}]];
  const state = {
    character: { id: "char-1" },
    characterLabyrinth: { currentFloor: 1, startedAt: "2026-12-31T00:00:00Z", roomData }
  };
  const recalculated = [];
  let timerFn = null;
  const tracker = createProgressTracker({
    getGameState: () => state,
    getInitClientData: () => ({}),
    getIdentity: () => "char-1",
    timers: {
      setTimeout(fn) {
        timerFn = fn;
        return 1;
      },
      clearTimeout() {
        timerFn = null;
      }
    },
    onAutoRecalcRooms: (keys) => recalculated.push(...keys)
  });
  tracker.updateAutoRecalcBaseline(state);
  tracker.scheduleAutoRecalcIfNeeded(state);
  assert.equal(timerFn, null);

  // 原地写入新揭示的生活房（保持外层 roomData 数组引用不变）
  roomData[0][1] = { roomType: "/labyrinth_room_types/skilling", skillHrid: "/skills/milking", recommendedLevel: 80 };
  tracker.scheduleAutoRecalcIfNeeded(state);
  assert.equal(typeof timerFn, "function", "应检测到原地新增的可计算房间");
  timerFn();
  assert.deepEqual(recalculated, ["1,0"]);
  tracker.destroy();
});
