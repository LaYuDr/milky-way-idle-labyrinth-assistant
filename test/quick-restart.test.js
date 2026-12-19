const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function loadQuickRestart() {
  const sandbox = vm.createContext({
    Date,
    Number,
    Array,
    Boolean,
    String,
    JSON,
    Error
  });
  vm.runInContext(fs.readFileSync(`${__dirname}/../src/calculator/quick-restart.js`, "utf8"), sandbox);
  return {
    api: sandbox.MwiLabyrinthQuickRestart,
    register: sandbox.MwiLabyrinthCalculatorModules["quick-restart"]
  };
}

function makeRoomState(overrides = {}) {
  return {
    characterActions: [{ id: 101, actionHrid: "/actions/labyrinth/explore" }],
    characterSetting: { insertToFrontOnStartNow: false },
    characterInfo: { actionQueueCap: 3 },
    labyrinthRoomProgress: {
      actionCounter: 1,
      actionTimeMs: 10000,
      currentWorkValue: 0,
      targetWorkValue: 1000,
      timeoutAt: "2026-12-16T00:02:00.000Z"
    },
    characterLabyrinth: {
      startedAt: "run-1",
      currentFloor: 2,
      isActive: true,
      torchCount: 5,
      pathData: JSON.stringify([{ x: 0, y: 0 }]),
      roomData: [
        [
          {
            roomType: "/labyrinth_room_types/skilling",
            skillHrid: "/skills/milking",
            recommendedLevel: 120,
            entryCount: 1,
            isCleared: false
          }
        ]
      ]
    },
    ...overrides
  };
}

function createRuntimeHarness(initialState, handlers = {}) {
  const { register } = loadQuickRestart();
  let state = initialState;
  let nextTimerId = 1;
  const intervals = new Map();
  const timeouts = new Map();
  let renders = 0;

  const ctx = {
    destroyed: false,
    restartAdviceEnabled: true,
    latestLiveRoomEstimate: {
      isCombat: false,
      roomName: "挤奶",
      roomLevel: 120,
      restart: { decision: "restart", commitSaving: 12, saving: 12 }
    },
    getRestartAdviceState: () => "restart",
    getGameState: () => state,
    getGamePageInstance: () => ({
      state,
      handleCancelCharacterAction: handlers.cancel,
      handleNewCharacterAction: handlers.start,
      handleMoveCharacterActionToFront: handlers.promote
    }),
    getLabyrinthPanelInstance: () => null,
    renderQuickRestartUi: () => {
      renders += 1;
    },
    setInterval(fn, ms) {
      const id = nextTimerId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      timeouts.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timeouts.delete(id);
    }
  };
  register(ctx);
  return {
    ctx,
    setState(next) {
      state = next;
    },
    getRenders: () => renders,
    intervals,
    timeouts,
    tickIntervals() {
      for (const entry of [...intervals.values()]) entry.fn();
    },
    fireTimeouts() {
      for (const [id, entry] of [...timeouts.entries()]) {
        timeouts.delete(id);
        entry.fn();
      }
    }
  };
}

test("planQuickRestart enforces preconditions: torches, entryCount, queue cap, multi-action queue, mismatch, done", () => {
  const { api } = loadQuickRestart();
  const base = makeRoomState();

  const ready = api.planQuickRestart(base, {
    enabled: true,
    adviceState: "restart",
    canCancel: true,
    canStart: true
  });
  assert.equal(ready.visible, true);
  assert.equal(ready.status, "ready");
  assert.equal(ready.actionableCount, 2);
  assert.equal(ready.nextStep.kind, "stop");
  assert.equal(ready.nextStep.actionId, 101);
  assert.equal(ready.emphasized, true);

  // Zero torches is still allowed when the current room has already been entered (entryCount > 0).
  const zeroTorchEntered = makeRoomState({
    characterLabyrinth: { ...base.characterLabyrinth, torchCount: 0 }
  });
  assert.equal(
    api.planQuickRestart(zeroTorchEntered, { enabled: true, adviceState: "restart", canCancel: true, canStart: true })
      .status,
    "ready"
  );

  // Zero torches with entryCount === 0 must be blocked.
  const zeroTorchFresh = makeRoomState({
    characterLabyrinth: {
      ...base.characterLabyrinth,
      torchCount: 0,
      roomData: [[{ ...base.characterLabyrinth.roomData[0][0], entryCount: 0 }]]
    }
  });
  const blockedTorch = api.planQuickRestart(zeroTorchFresh, {
    enabled: true,
    adviceState: "restart",
    canCancel: true,
    canStart: true
  });
  assert.equal(blockedTorch.status, "blocked");
  assert.match(blockedTorch.hint, /火把不足/);

  // Without insertToFrontOnStartNow, >= 2 remaining queued actions after stopping blocks when promote is unavailable.
  const multiQueue = makeRoomState({
    characterActions: [
      { id: 101, actionHrid: "/actions/labyrinth/explore" },
      { id: 102, actionHrid: "/actions/milking/cow" },
      { id: 103, actionHrid: "/actions/foraging/asteroid_belt" }
    ],
    characterSetting: { insertToFrontOnStartNow: false },
    characterInfo: { actionQueueCap: 13 }
  });
  const blockedQueue = api.planQuickRestart(multiQueue, {
    enabled: true,
    adviceState: "restart",
    canCancel: true,
    canStart: true
  });
  assert.equal(blockedQueue.status, "blocked");
  assert.match(blockedQueue.hint, /排队动作/);

  // With promote available and free queue capacity, Step 1 enqueues explore instead of blocking.
  const enqueueFirst = api.planQuickRestart(multiQueue, {
    enabled: true,
    adviceState: "restart",
    canCancel: true,
    canStart: true,
    canPromote: true
  });
  assert.equal(enqueueFirst.status, "ready");
  assert.equal(enqueueFirst.actionableCount, 3);
  assert.equal(enqueueFirst.totalSteps, 3);
  assert.equal(enqueueFirst.buttonLabel, "添加队列（1/3）");
  assert.equal(enqueueFirst.nextStep.kind, "enqueue");

  // When currently at queue cap (3/3) so enqueue needs the slot freed by stopping first, Step 1 stops first.
  const fullMultiQueue = makeRoomState({
    ...multiQueue,
    characterInfo: { actionQueueCap: 3 }
  });
  const stopThenEnqueue = api.planQuickRestart(fullMultiQueue, {
    enabled: true,
    adviceState: "restart",
    canCancel: true,
    canStart: true,
    canPromote: true
  });
  assert.equal(stopThenEnqueue.status, "ready");
  assert.equal(stopThenEnqueue.actionableCount, 3);
  assert.equal(stopThenEnqueue.totalSteps, 3);
  assert.equal(stopThenEnqueue.buttonLabel, "撤离重开（1/3）");
  assert.equal(stopThenEnqueue.nextStep.kind, "stop");

  // When queue is still at/above cap even after stopping, block cleanly with queue-full reason.
  const overCapQueue = makeRoomState({
    ...multiQueue,
    characterInfo: { actionQueueCap: 2 }
  });
  const blockedOverCap = api.planQuickRestart(overCapQueue, {
    enabled: true,
    adviceState: "restart",
    canCancel: true,
    canStart: true,
    canPromote: true
  });
  assert.equal(blockedOverCap.status, "blocked");
  assert.match(blockedOverCap.hint, /队列已满/);

  // With insertToFrontOnStartNow enabled, the same 2 remaining actions are allowed if below cap.
  const insertFrontState = makeRoomState({
    ...multiQueue,
    characterSetting: { insertToFrontOnStartNow: true },
    characterInfo: { actionQueueCap: 3 }
  });
  assert.equal(
    api.planQuickRestart(insertFrontState, { enabled: true, adviceState: "restart", canCancel: true, canStart: true })
      .status,
    "ready"
  );

  // At queue cap with insertToFrontOnStartNow during Step 2 (await_start), must block.
  const queueFullAwait = makeRoomState({
    characterActions: [
      { id: 102, actionHrid: "/actions/milking/cow" },
      { id: 103, actionHrid: "/actions/foraging/asteroid_belt" }
    ],
    labyrinthRoomProgress: null,
    characterSetting: { insertToFrontOnStartNow: true },
    characterInfo: { actionQueueCap: 2 }
  });
  const blockedFull = api.planQuickRestart(queueFullAwait, {
    enabled: true,
    session: { phase: "await_start", runKey: "run-1|2", roomKey: "0,0", roomTitle: "挤奶 Lv.120" },
    canCancel: true,
    canStart: true
  });
  assert.equal(blockedFull.status, "blocked");
  assert.match(blockedFull.hint, /队列已满/);

  // Mismatch blocks; done hides; disabled hides.
  assert.equal(
    api.planQuickRestart(base, { enabled: true, adviceState: "mismatch", canCancel: true, canStart: true }).status,
    "blocked"
  );
  assert.equal(
    api.planQuickRestart(base, { enabled: true, adviceState: "done", canCancel: true, canStart: true }).visible,
    false
  );
  assert.equal(
    api.planQuickRestart(base, { enabled: false, adviceState: "restart", canCancel: true, canStart: true }).visible,
    false
  );
});

test("two-click execution calls native handlers once per click, polls for confirmation, and prevents double-submit", () => {
  const calls = [];
  const state = makeRoomState();
  const h = createRuntimeHarness(state, {
    cancel(id) {
      calls.push(["cancel", id]);
    },
    start(...args) {
      calls.push(["start", args]);
    }
  });

  // Click 1: dispatches cancel only, enters pending, ignores duplicate clicks.
  assert.equal(h.ctx.triggerQuickRestart(), true);
  assert.deepEqual(calls, [["cancel", 101]]);
  assert.equal(h.ctx.triggerQuickRestart(), false);
  assert.equal(calls.length, 1);

  const pendingStop = h.ctx.getQuickRestartView();
  assert.equal(pendingStop.status, "pending");
  assert.equal(pendingStop.inFlight, true);
  assert.equal(pendingStop.buttonLabel, "撤离中…");
  assert.equal(h.intervals.size, 1);
  assert.equal(h.timeouts.size, 1);

  // Server confirms cancellation -> transitions to await_start (Step 2 ready).
  h.setState(
    makeRoomState({
      characterActions: [],
      labyrinthRoomProgress: null
    })
  );
  h.tickIntervals();
  assert.equal(h.intervals.size, 0);
  assert.equal(h.timeouts.size, 0);

  const awaitStart = h.ctx.getQuickRestartView(null, null);
  assert.equal(awaitStart.visible, true);
  assert.equal(awaitStart.phase, "await_start");
  assert.equal(awaitStart.status, "ready");
  assert.equal(awaitStart.actionableCount, 1);
  assert.equal(awaitStart.buttonLabel, "重新进入（2/2）");
  assert.equal(awaitStart.canDismiss, true);

  // Click 2: dispatches start with official LabyrinthPanel parameters.
  assert.equal(h.ctx.triggerQuickRestart(), true);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], ["start", ["/actions/labyrinth/explore", 0, false, 0, "", "", 0, 0, 0, true]]);

  const pendingStart = h.ctx.getQuickRestartView(null, null);
  assert.equal(pendingStart.status, "pending");
  assert.equal(pendingStart.buttonLabel, "重开中…");

  // Server confirms explore restarted (still traveling -> enters reentering lock to guard against accidental 3rd click).
  h.setState(
    makeRoomState({
      characterActions: [{ id: 102, actionHrid: "/actions/labyrinth/explore" }],
      labyrinthRoomProgress: null
    })
  );
  h.tickIntervals();
  const reentering = h.ctx.getQuickRestartView(null, null);
  assert.equal(reentering.visible, true);
  assert.equal(reentering.phase, "reentering");
  assert.equal(reentering.inFlight, true);
  assert.equal(reentering.nextStep, null);
  assert.match(reentering.buttonLabel, /重返房间中…/);
  // Accidental 3rd click during travel must NOT cancel the newly started explore action.
  assert.equal(h.ctx.triggerQuickRestart(), false);
  assert.equal(calls.length, 2);

  // New room progress arrives -> reentering unlocks seamlessly into next round Step 1!
  h.setState(
    makeRoomState({
      characterActions: [{ id: 102, actionHrid: "/actions/labyrinth/explore" }],
      labyrinthRoomProgress: {
        actionCounter: 0,
        actionTimeMs: 10000,
        currentWorkValue: 0,
        targetWorkValue: 1000,
        timeoutAt: "2026-12-16T00:04:00.000Z"
      }
    })
  );
  h.ctx.notifyQuickRestartActionPacket();
  h.fireTimeouts();
  assert.equal(h.ctx.hasActiveQuickRestartSession(), false);
  const nextRound = h.ctx.getQuickRestartView();
  assert.equal(nextRound.phase, "in_room");
  assert.equal(nextRound.status, "ready");
  assert.equal(nextRound.nextStep.kind, "stop");
  assert.equal(nextRound.nextStep.actionId, 102);
  assert.equal(h.intervals.size, 0);
  assert.equal(h.timeouts.size, 0);
});

test("promotes already-queued labyrinth explore via handleMoveCharacterActionToFront even when queue is full", () => {
  const calls = [];
  const fullQueueState = makeRoomState({
    characterActions: [
      { id: 201, actionHrid: "/actions/labyrinth/explore" },
      { id: 202, actionHrid: "/actions/milking/cow" },
      { id: 203, actionHrid: "/actions/labyrinth/explore" }
    ],
    characterSetting: { insertToFrontOnStartNow: true },
    characterInfo: { actionQueueCap: 2 }
  });
  const h = createRuntimeHarness(fullQueueState, {
    cancel: (id) => calls.push(["cancel", id]),
    start: (...args) => calls.push(["start", args]),
    promote: (id) => calls.push(["promote", id])
  });

  // Step 1 stops action 201 even though remaining queue is at cap (2 === 2), because 203 can be promoted.
  assert.equal(h.ctx.triggerQuickRestart(), true);
  assert.deepEqual(calls, [["cancel", 201]]);

  h.setState(
    makeRoomState({
      characterActions: [
        { id: 202, actionHrid: "/actions/milking/cow" },
        { id: 203, actionHrid: "/actions/labyrinth/explore" }
      ],
      labyrinthRoomProgress: null,
      characterSetting: { insertToFrontOnStartNow: true },
      characterInfo: { actionQueueCap: 2 }
    })
  );
  h.tickIntervals();

  const step2 = h.ctx.getQuickRestartView(null, null);
  assert.equal(step2.status, "ready");
  assert.equal(step2.buttonLabel, "置顶重进（2/2）");
  assert.equal(step2.nextStep.kind, "promote");
  assert.equal(step2.nextStep.actionId, 203);

  assert.equal(h.ctx.triggerQuickRestart(), true);
  assert.deepEqual(calls, [
    ["cancel", 201],
    ["promote", 203]
  ]);
  h.ctx.disposeQuickRestart();
});

test("aborts Step 2 when room clears before Step 1 settles, handles timeout, and supports manual cancel", () => {
  const calls = [];
  const state = makeRoomState();
  const h = createRuntimeHarness(state, {
    cancel(id) {
      calls.push(["cancel", id]);
    },
    start(...args) {
      calls.push(["start", args]);
    }
  });

  // Scenario A: timeout when server never replies.
  assert.equal(h.ctx.triggerQuickRestart(), true);
  assert.equal(h.timeouts.size, 1);
  h.fireTimeouts();
  assert.equal(h.intervals.size, 0);
  const afterTimeout = h.ctx.getQuickRestartView();
  assert.equal(afterTimeout.status, "ready");
  assert.equal(afterTimeout.isWarn, true);
  assert.match(afterTimeout.hint, /操作未生效/);

  // Scenario B: room clears while Step 1 is in flight -> does NOT offer Step 2.
  assert.equal(h.ctx.triggerQuickRestart(), true);
  const clearedLab = {
    ...state.characterLabyrinth,
    roomData: [[{ ...state.characterLabyrinth.roomData[0][0], isCleared: true }]]
  };
  h.setState(
    makeRoomState({
      characterActions: [],
      labyrinthRoomProgress: null,
      characterLabyrinth: clearedLab
    })
  );
  h.tickIntervals();
  const afterCleared = h.ctx.getQuickRestartView(null, null);
  assert.equal(afterCleared.phase, "notice");
  assert.equal(afterCleared.nextStep, null);
  assert.match(afterCleared.hint, /已通关/);

  // Scenario C: cancel dismisses notice/session cleanly.
  assert.equal(h.ctx.cancelQuickRestart(), true);
  assert.equal(h.ctx.hasActiveQuickRestartSession(), false);
  assert.equal(h.ctx.getQuickRestartView(null, null).visible, false);
});

test("falls back to LabyrinthPanel props handlers when GamePage methods are unavailable", () => {
  const { register } = loadQuickRestart();
  const called = [];
  const state = makeRoomState();
  const ctx = {
    destroyed: false,
    restartAdviceEnabled: true,
    latestLiveRoomEstimate: null,
    getRestartAdviceState: () => "restart",
    getGameState: () => state,
    getGamePageInstance: () => ({ state }),
    getLabyrinthPanelInstance: () => ({
      props: {
        cancelCharacterActionHandler: (id) => called.push(["panel-cancel", id]),
        newCharacterActionHandler: (...args) => called.push(["panel-start", args[0], args[9]])
      }
    }),
    renderQuickRestartUi: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    setTimeout: () => 2,
    clearTimeout: () => {}
  };
  register(ctx);
  assert.equal(ctx.triggerQuickRestart(), true);
  assert.deepEqual(called, [["panel-cancel", 101]]);
  ctx.disposeQuickRestart();
});

test("three-click multi-queue cycle: enqueue -> stop -> promote preserves existing queue and loops cleanly", () => {
  const calls = [];
  const multiQueueState = makeRoomState({
    characterActions: [
      { id: 301, actionHrid: "/actions/labyrinth/explore" },
      { id: 302, actionHrid: "/actions/alchemy/transmute" },
      { id: 303, actionHrid: "/actions/foraging/volcanic_coffee_bean" }
    ],
    characterSetting: { insertToFrontOnStartNow: false },
    characterInfo: { actionQueueCap: 13 }
  });
  const h = createRuntimeHarness(multiQueueState, {
    cancel: (id) => calls.push(["cancel", id]),
    start: (...args) => calls.push(["start", args]),
    promote: (id) => calls.push(["promote", id])
  });

  // Initial view: ready with Step 1/3 enqueue.
  const initial = h.ctx.getQuickRestartView();
  assert.equal(initial.status, "ready");
  assert.equal(initial.buttonLabel, "添加队列（1/3）");
  assert.equal(initial.nextStep.kind, "enqueue");

  // Click 1: dispatches add-to-queue (isStartNow = false).
  assert.equal(h.ctx.triggerQuickRestart(), true);
  assert.deepEqual(calls, [["start", ["/actions/labyrinth/explore", 0, false, 0, "", "", 0, 0, 0, false]]]);
  assert.equal(h.ctx.getQuickRestartView().buttonLabel, "添加队列中…");

  // Server appends explore #304 to queue -> Step 2/3 stop.
  h.setState(
    makeRoomState({
      characterActions: [
        { id: 301, actionHrid: "/actions/labyrinth/explore" },
        { id: 302, actionHrid: "/actions/alchemy/transmute" },
        { id: 303, actionHrid: "/actions/foraging/volcanic_coffee_bean" },
        { id: 304, actionHrid: "/actions/labyrinth/explore" }
      ],
      characterSetting: { insertToFrontOnStartNow: false },
      characterInfo: { actionQueueCap: 13 }
    })
  );
  h.tickIntervals();

  const step2 = h.ctx.getQuickRestartView();
  assert.equal(step2.status, "ready");
  assert.equal(step2.phase, "in_room");
  assert.equal(step2.buttonLabel, "撤离重开（2/3）");
  assert.equal(step2.nextStep.kind, "stop");
  assert.equal(step2.nextStep.actionId, 301);

  // Click 2: cancels active explore #301.
  assert.equal(h.ctx.triggerQuickRestart(), true);
  assert.deepEqual(calls[1], ["cancel", 301]);

  h.setState(
    makeRoomState({
      characterActions: [
        { id: 302, actionHrid: "/actions/alchemy/transmute" },
        { id: 303, actionHrid: "/actions/foraging/volcanic_coffee_bean" },
        { id: 304, actionHrid: "/actions/labyrinth/explore" }
      ],
      labyrinthRoomProgress: null,
      characterSetting: { insertToFrontOnStartNow: false },
      characterInfo: { actionQueueCap: 13 }
    })
  );
  h.tickIntervals();

  const step3 = h.ctx.getQuickRestartView(null, null);
  assert.equal(step3.status, "ready");
  assert.equal(step3.phase, "await_start");
  assert.equal(step3.buttonLabel, "置顶重进（3/3）");
  assert.equal(step3.nextStep.kind, "promote");
  assert.equal(step3.nextStep.actionId, 304);

  // Click 3: promotes #304 to front without clearing #302 and #303.
  assert.equal(h.ctx.triggerQuickRestart(), true);
  assert.deepEqual(calls[2], ["promote", 304]);

  // Server confirms #304 moved to front -> reentering lock -> room progress arrives -> back to Step 1/3!
  h.setState(
    makeRoomState({
      characterActions: [
        { id: 304, actionHrid: "/actions/labyrinth/explore" },
        { id: 302, actionHrid: "/actions/alchemy/transmute" },
        { id: 303, actionHrid: "/actions/foraging/volcanic_coffee_bean" }
      ],
      labyrinthRoomProgress: null,
      characterSetting: { insertToFrontOnStartNow: false },
      characterInfo: { actionQueueCap: 13 }
    })
  );
  h.tickIntervals();
  assert.equal(h.ctx.getQuickRestartView(null, null).phase, "reentering");

  h.setState(
    makeRoomState({
      characterActions: [
        { id: 304, actionHrid: "/actions/labyrinth/explore" },
        { id: 302, actionHrid: "/actions/alchemy/transmute" },
        { id: 303, actionHrid: "/actions/foraging/volcanic_coffee_bean" }
      ],
      characterSetting: { insertToFrontOnStartNow: false },
      characterInfo: { actionQueueCap: 13 }
    })
  );
  h.ctx.notifyQuickRestartActionPacket();
  h.fireTimeouts();
  assert.equal(h.ctx.hasActiveQuickRestartSession(), false);
  const nextRound = h.ctx.getQuickRestartView();
  assert.equal(nextRound.phase, "in_room");
  assert.equal(nextRound.status, "ready");
  assert.equal(nextRound.buttonLabel, "添加队列（1/3）");
  assert.equal(nextRound.nextStep.kind, "enqueue");
  h.ctx.disposeQuickRestart();
});

test("three-click full-queue fallback: stop -> enqueue -> promote when queue is at cap before canceling", () => {
  const calls = [];
  const fullState = makeRoomState({
    characterActions: [
      { id: 401, actionHrid: "/actions/labyrinth/explore" },
      { id: 402, actionHrid: "/actions/alchemy/transmute" },
      { id: 403, actionHrid: "/actions/foraging/volcanic_coffee_bean" }
    ],
    characterSetting: { insertToFrontOnStartNow: false },
    characterInfo: { actionQueueCap: 3 }
  });
  const h = createRuntimeHarness(fullState, {
    cancel: (id) => calls.push(["cancel", id]),
    start: (...args) => calls.push(["start", args]),
    promote: (id) => calls.push(["promote", id])
  });

  // Click 1: stops #401 first to free 1 slot in the 3/3 queue.
  assert.equal(h.ctx.getQuickRestartView().buttonLabel, "撤离重开（1/3）");
  assert.equal(h.ctx.triggerQuickRestart(), true);
  assert.deepEqual(calls[0], ["cancel", 401]);

  h.setState(
    makeRoomState({
      characterActions: [
        { id: 402, actionHrid: "/actions/alchemy/transmute" },
        { id: 403, actionHrid: "/actions/foraging/volcanic_coffee_bean" }
      ],
      labyrinthRoomProgress: null,
      characterSetting: { insertToFrontOnStartNow: false },
      characterInfo: { actionQueueCap: 3 }
    })
  );
  h.tickIntervals();

  // Click 2: enqueues #404 into the freed slot (2/3 -> 3/3).
  const step2 = h.ctx.getQuickRestartView(null, null);
  assert.equal(step2.phase, "await_start");
  assert.equal(step2.buttonLabel, "添加队列（2/3）");
  assert.equal(step2.nextStep.kind, "enqueue");
  assert.equal(h.ctx.triggerQuickRestart(), true);
  assert.deepEqual(calls[1], ["start", ["/actions/labyrinth/explore", 0, false, 0, "", "", 0, 0, 0, false]]);

  h.setState(
    makeRoomState({
      characterActions: [
        { id: 402, actionHrid: "/actions/alchemy/transmute" },
        { id: 403, actionHrid: "/actions/foraging/volcanic_coffee_bean" },
        { id: 404, actionHrid: "/actions/labyrinth/explore" }
      ],
      labyrinthRoomProgress: null,
      characterSetting: { insertToFrontOnStartNow: false },
      characterInfo: { actionQueueCap: 3 }
    })
  );
  h.tickIntervals();

  // Click 3: promotes #404 to front.
  const step3 = h.ctx.getQuickRestartView(null, null);
  assert.equal(step3.phase, "await_start");
  assert.equal(step3.buttonLabel, "置顶重进（3/3）");
  assert.equal(step3.nextStep.kind, "promote");
  assert.equal(step3.nextStep.actionId, 404);
  assert.equal(h.ctx.triggerQuickRestart(), true);
  assert.deepEqual(calls[2], ["promote", 404]);
  h.ctx.disposeQuickRestart();
});

test("cleans up enqueued session if queued explore is removed manually or room clears during enqueue", () => {
  const calls = [];
  const multiQueueState = makeRoomState({
    characterActions: [
      { id: 501, actionHrid: "/actions/labyrinth/explore" },
      { id: 502, actionHrid: "/actions/milking/cow" },
      { id: 503, actionHrid: "/actions/foraging/asteroid_belt" }
    ],
    characterSetting: { insertToFrontOnStartNow: false },
    characterInfo: { actionQueueCap: 13 }
  });
  const h = createRuntimeHarness(multiQueueState, {
    cancel: (id) => calls.push(["cancel", id]),
    start: (...args) => calls.push(["start", args]),
    promote: (id) => calls.push(["promote", id])
  });

  // Enqueue succeeds -> enters enqueued session (Step 2/3).
  assert.equal(h.ctx.triggerQuickRestart(), true);
  h.setState(
    makeRoomState({
      characterActions: [
        { id: 501, actionHrid: "/actions/labyrinth/explore" },
        { id: 502, actionHrid: "/actions/milking/cow" },
        { id: 503, actionHrid: "/actions/foraging/asteroid_belt" },
        { id: 504, actionHrid: "/actions/labyrinth/explore" }
      ],
      characterSetting: { insertToFrontOnStartNow: false },
      characterInfo: { actionQueueCap: 13 }
    })
  );
  h.tickIntervals();
  assert.equal(h.ctx.getQuickRestartView().buttonLabel, "撤离重开（2/3）");

  // User manually removes #504 from queue -> enqueued session clears and returns to Step 1/3.
  h.setState(multiQueueState);
  h.ctx.syncQuickRestartOnState();
  assert.equal(h.ctx.hasActiveQuickRestartSession(), false);
  assert.equal(h.ctx.getQuickRestartView().buttonLabel, "添加队列（1/3）");

  // Room clears while enqueue is in flight -> clears pending and shows cleared notice.
  assert.equal(h.ctx.triggerQuickRestart(), true);
  h.setState(
    makeRoomState({
      characterActions: [
        { id: 502, actionHrid: "/actions/milking/cow" },
        { id: 503, actionHrid: "/actions/foraging/asteroid_belt" }
      ],
      labyrinthRoomProgress: null,
      characterLabyrinth: {
        ...multiQueueState.characterLabyrinth,
        roomData: [[{ ...multiQueueState.characterLabyrinth.roomData[0][0], isCleared: true }]]
      }
    })
  );
  h.tickIntervals();
  const afterCleared = h.ctx.getQuickRestartView(null, null);
  assert.equal(afterCleared.phase, "notice");
  assert.match(afterCleared.hint, /已通关/);
  h.ctx.disposeQuickRestart();
});
