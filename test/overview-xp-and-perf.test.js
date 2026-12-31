const assert = require("node:assert/strict");
const test = require("node:test");
const { createDomScheduler } = require("../src/core/dom-scheduler.js");
const { createWsBus } = require("../src/core/ws-bus.js");

test("wsBus 出站快筛直接跳过非迷宫 new_character_action，不触发监听与状态读取", () => {
  let stateReads = 0;
  let received = 0;
  class FakeWS {
    send() {
      return "ok";
    }
  }
  const win = { WebSocket: FakeWS };
  const bus = createWsBus({
    targetWindow: win,
    getGameState: () => {
      stateReads += 1;
      return {};
    }
  });
  bus.onSend(() => {
    received += 1;
  });
  const ws = new FakeWS();
  ws.send(JSON.stringify({ type: "new_character_action", actionHrid: "/actions/milking/cow" }));
  assert.equal(received, 0);
  assert.equal(stateReads, 0);
  ws.send(JSON.stringify({ type: "new_character_action", actionHrid: "/actions/labyrinth/explore" }));
  assert.equal(received, 1);
  bus.destroy();
});

test("domScheduler 排除 LabyrinthPanel_roomTab 子树内的动画变更", () => {
  let observerCb = null;
  let domHits = 0;
  class FakeObserver {
    constructor(cb) {
      observerCb = cb;
    }
    observe() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  const win = {
    MutationObserver: FakeObserver,
    setInterval: () => 1,
    clearInterval() {},
    setTimeout: (fn) => {
      fn();
      return 1;
    },
    clearTimeout() {},
    addEventListener() {}
  };
  const doc = {
    hidden: false,
    body: { isConnected: true },
    addEventListener() {}
  };
  const scheduler = createDomScheduler({ doc, win });
  scheduler.onDomChange(() => {
    domHits += 1;
  });
  scheduler.start();
  scheduler.setActive(true);
  const roomTabTarget = {
    nodeType: 1,
    closest: (sel) => sel.includes("LabyrinthPanel_roomTab") || sel.includes("LabyrinthPanel_labyrinthPanel")
  };
  observerCb([{ type: "attributes", target: roomTabTarget }]);
  assert.equal(domHits, 0);
  scheduler.destroy();
});
