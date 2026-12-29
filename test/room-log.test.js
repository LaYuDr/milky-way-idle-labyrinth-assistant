const test = require("node:test");
const assert = require("node:assert/strict");
const { COMBAT_SKILL_HRID_BY_KEY, LABYRINTH_COMBAT_ROOM_TYPE } = require("../src/core/config.js");
const { createCharacterStorage } = require("../src/core/utils.js");
const { createRoomLogTracker, sanitizeRoomLogSession } = require("../src/live/room-log.js");
const { createHistoryView } = require("../src/ui/history-view.js");

const COMBAT_SKILLS = Object.keys(COMBAT_SKILL_HRID_BY_KEY);

function createFixture({ map = false, missing = false } = {}) {
  const store = new Map();
  let setCount = 0;
  const rawStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => {
      setCount += 1;
      store.set(key, String(value));
    },
    removeItem: (key) => store.delete(key)
  };
  const storage = createCharacterStorage(
    () => "room-log-test",
    () => rawStorage
  );
  const entries = COMBAT_SKILLS.map((skill) => [`/skills/${skill}`, { experience: 1000 }]);
  const state = {
    character: { id: "room-log-test" },
    characterLabyrinth: {
      startedAt: "run",
      currentFloor: 1,
      pathData: JSON.stringify([{ x: 1, y: 0 }]),
      roomData: [
        [
          { roomType: "/labyrinth_room_types/start", isCleared: true },
          {
            roomType: LABYRINTH_COMBAT_ROOM_TYPE,
            monsterHrid: "/monsters/shadow_archer",
            recommendedLevel: 100
          },
          {
            roomType: LABYRINTH_COMBAT_ROOM_TYPE,
            monsterHrid: "/monsters/siren",
            recommendedLevel: 110
          }
        ]
      ]
    },
    characterSkillMap: map ? new Map(entries) : Object.fromEntries(entries),
    labyrinthBattleMonsters: [{ combatMonsterHrid: "/monsters/shadow_archer" }]
  };
  if (missing) delete state.characterSkillMap["/skills/magic"];

  const tracker = createRoomLogTracker({
    storage,
    getIdentity: () => "room-log-test",
    getGameState: () => state,
    getInitClientData: () => ({}),
    timers: {
      setTimeout: () => 1,
      clearTimeout() {}
    }
  });

  const gain = (skill, amount) => {
    const entry = map ? state.characterSkillMap.get(`/skills/${skill}`) : state.characterSkillMap[`/skills/${skill}`];
    entry.experience += amount;
  };
  return { tracker, state, gain, store, getSetCount: () => setCount };
}

for (const map of [false, true]) {
  test(`战斗房累计七项技能经验，排除生活及汇总字段，支持 ${map ? "Map" : "对象"}`, () => {
    const { tracker, state, gain } = createFixture({ map });
    tracker.syncState(state);
    gain("stamina", 12.5);
    gain("melee", 80);
    if (!map) {
      state.characterSkillMap["/skills/milking"] = { experience: 900000 };
      state.characterSkillMap["/skills/combat"] = { experience: 800000 };
    }
    tracker.syncState(state);
    assert.equal(tracker.getActiveSession().totalExperience, 92.5);
    tracker.syncState(state);
    assert.equal(tracker.getActiveSession().totalExperience, 92.5);
    gain("defense", 7.5);
    state.labyrinthBattleMonsters = [];
    tracker.syncState(state);
    assert.equal(tracker.getSessions()[0].totalExperience, 100);
    assert.equal(tracker.getSessions()[0].experienceRecorded, true);
    assert.equal(tracker.getSessions()[0].actualExperienceGain, 100);
    tracker.initialize();
    assert.equal(tracker.getSessions()[0].totalExperience, 100);
    assert.equal(tracker.getSessions()[0].experienceRecorded, true);
    tracker.destroy();
  });
}

test("连续战斗换房时保存上一间经验，新房独立计数", () => {
  const { tracker, state, gain } = createFixture();
  tracker.syncState(state);
  gain("magic", 321);
  state.characterLabyrinth.pathData = JSON.stringify([{ x: 2, y: 0 }]);
  tracker.syncState(state);
  assert.equal(tracker.getSessions()[0].totalExperience, 321);
  assert.equal(tracker.getActiveSession().totalExperience, 0);
  gain("ranged", 123);
  state.labyrinthBattleMonsters = [];
  tracker.syncState(state);
  assert.deepEqual(
    tracker.getSessions().map((s) => s.totalExperience),
    [123, 321]
  );
  tracker.destroy();
});

test("缺少初始技能数据不将角色总经验误算为本房收益", () => {
  const { tracker, state, gain } = createFixture({ missing: true });
  tracker.syncState(state);
  state.characterSkillMap["/skills/magic"] = { experience: 999999 };
  gain("attack", 100);
  state.labyrinthBattleMonsters = [];
  tracker.syncState(state);
  assert.equal(tracker.getSessions()[0].experienceRecorded, false);
  assert.equal(tracker.getSessions()[0].totalExperience, 0);
  tracker.destroy();
});

test("旧战斗记录标记未记录，已采集的零经验保留有效状态，干净初始化不写存储", () => {
  const { tracker, state, getSetCount } = createFixture();
  assert.equal(sanitizeRoomLogSession({ mode: "combat", totalExperience: 0 }).experienceRecorded, false);
  // Clean initialize without stale active session does NOT write localStorage
  tracker.initialize();
  assert.equal(getSetCount(), 0);

  tracker.syncState(state);
  state.labyrinthBattleMonsters = [];
  tracker.syncState(state);
  assert.equal(tracker.getSessions()[0].totalExperience, 0);
  assert.equal(tracker.getSessions()[0].experienceRecorded, true);
  tracker.destroy();
});

test("战斗中刷新恢复已保存经验，不继续拼接离线收益", () => {
  const { tracker, state, gain } = createFixture();
  tracker.syncState(state);
  gain("intelligence", 234);
  tracker.syncState(state);
  tracker.initialize();
  assert.equal(tracker.getActiveSession(), null);
  assert.equal(tracker.getSessions()[0].totalExperience, 234);
  assert.equal(tracker.getSessions()[0].incomplete, true);
  gain("intelligence", 10000);
  tracker.syncState(state);
  assert.equal(tracker.getActiveSession().totalExperience, 0);
  assert.equal(tracker.getSessions()[0].totalExperience, 234);
  tracker.destroy();
});

test("生活房日志仍保存原有经验和完整行动明细", () => {
  const session = sanitizeRoomLogSession({
    mode: "skilling",
    skillHrid: "/skills/milking",
    totalExperience: 5750,
    actualExperienceGain: 5750,
    completed: true,
    actions: [{ counter: 1, outcome: "success", text: "100%" }]
  });
  assert.equal(session.totalExperience, 5750);
  assert.equal(session.actions[0].text, "100%");
  assert.equal(session.completed, true);
});

function createHistoryMockDom() {
  class MockNode {
    constructor(tagName) {
      this.nodeType = tagName === "#fragment" ? 11 : 1;
      this.tagName = tagName.toUpperCase();
      this.id = "";
      this.className = "";
      this.type = "";
      this.title = "";
      this.hidden = false;
      this.disabled = false;
      this.dataset = {};
      this.style = {};
      this.attributes = new Map();
      this.parentElement = null;
      this.children = [];
      this.listeners = new Map();
      this._textContent = "";
    }
    get childElementCount() {
      return this.children.length;
    }
    get textContent() {
      if (!this.children.length) return this._textContent;
      return this.children.map((c) => c.textContent).join("");
    }
    set textContent(v) {
      for (const c of this.children) c.parentElement = null;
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
    append(...nodes) {
      for (const n of nodes) {
        if (!n) continue;
        if (n.nodeType === 11) {
          this.append(...n.children);
          n.children = [];
          continue;
        }
        if (n.parentElement) n.remove();
        n.parentElement = this;
        this.children.push(n);
      }
    }
    replaceChildren(...nodes) {
      this.textContent = "";
      this.append(...nodes);
    }
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
    setAttribute(k, v) {
      this.attributes.set(k, String(v));
    }
    getAttribute(k) {
      return this.attributes.has(k) ? this.attributes.get(k) : null;
    }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, new Set());
      this.listeners.get(type).add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 380, height: 260 };
    }
    findByClass(cls) {
      const out = [];
      const walk = (n) => {
        if (
          String(n.className || "")
            .split(/\s+/)
            .includes(cls)
        ) {
          out.push(n);
        }
        for (const c of n.children) walk(c);
      };
      walk(this);
      return out;
    }
  }

  const head = new MockNode("head");
  const body = new MockNode("body");
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    addEventListener() {},
    removeEventListener() {}
  };
  const doc = {
    head,
    body,
    documentElement: { clientWidth: 1280, clientHeight: 800 },
    defaultView: win,
    createElement: (tag) => new MockNode(tag),
    createDocumentFragment: () => new MockNode("#fragment"),
    getElementById(id) {
      const find = (n) => {
        if (n.id === id) return n;
        for (const c of n.children) {
          const hit = find(c);
          if (hit) return hit;
        }
        return null;
      };
      return find(body) || find(head);
    }
  };
  return { doc, win };
}

test("历史未完成记录不再每秒全量重建 DOM，进行中会话仅独立更新自身节点", () => {
  const { tracker, state, gain } = createFixture();
  // Create a historical incomplete combat session + a completed skilling session
  tracker.syncState(state);
  gain("melee", 50);
  tracker.syncState(state);
  tracker.initialize(); // Recovers as incomplete history record; activeSession is now null
  assert.equal(tracker.getActiveSession(), null);
  assert.equal(tracker.getSessions().length, 1);
  assert.equal(tracker.getSessions()[0].incomplete, true);

  // Render revision stays constant across seconds when no active session is running
  const baseNow = 1700000000000;
  assert.equal(tracker.getRenderRevision(baseNow), tracker.getRenderRevision(baseNow + 1000));
  assert.equal(tracker.getRenderRevision(baseNow), tracker.getRenderRevision(baseNow + 5000));

  const { doc, win } = createHistoryMockDom();
  const origDateNow = Date.now;
  let fakeNow = baseNow;
  Date.now = () => fakeNow;

  const view = createHistoryView({ doc, win, roomLog: tracker });
  try {
    view.open();
    const historyWrap = doc.body.findByClass("mwi-labyrinth-calc-clear-rate-control__log-list__history")[0];
    assert.ok(historyWrap);
    assert.equal(historyWrap.children.length, 1);
    const firstHistoryCard = historyWrap.children[0];
    // Combat card does NOT create empty meta or action detail nodes
    assert.equal(firstHistoryCard.findByClass("mwi-labyrinth-calc-clear-rate-control__log-meta").length, 0);
    assert.equal(firstHistoryCard.findByClass("mwi-labyrinth-calc-clear-rate-control__log-item__actions").length, 0);

    // Tick 5 seconds with historical incomplete session -> ZERO rebuilds, exact same DOM card node!
    for (let s = 1; s <= 5; s += 1) {
      fakeNow = baseNow + s * 1000;
      view.refresh();
      assert.strictEqual(historyWrap.children[0], firstHistoryCard);
    }

    // Start a new active combat session -> dataRevision bumps once, then subsequent seconds ONLY update activeContainer
    tracker.syncState(state);
    view.refresh();
    const historyCardDuringActive = historyWrap.children[0];
    const activeWrap = doc.body.findByClass("mwi-labyrinth-calc-clear-rate-control__log-list__active")[0];
    assert.equal(activeWrap.hidden, false);
    const activeCardAtT0 = activeWrap.children[0];

    const activeTimeBefore = activeCardAtT0.findByClass("mwi-labyrinth-calc-clear-rate-control__log-item__time")[0]
      ?.textContent;

    fakeNow += 2000;
    view.refresh();
    assert.strictEqual(
      activeWrap.children[0],
      activeCardAtT0,
      "active card DOM node reused in place on elapsed second"
    );
    const activeTimeAfter = activeWrap.children[0].findByClass(
      "mwi-labyrinth-calc-clear-rate-control__log-item__time"
    )[0]?.textContent;
    assert.notEqual(activeTimeAfter, activeTimeBefore, "active card elapsed time updated in place");
    assert.strictEqual(historyWrap.children[0], historyCardDuringActive, "history list NOT rebuilt on active tick");
  } finally {
    Date.now = origDateNow;
    view.destroy();
    tracker.destroy();
  }
});
