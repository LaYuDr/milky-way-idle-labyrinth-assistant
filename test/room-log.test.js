const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
async function fixture({ map = false, missing = false } = {}) {
  const sources = (await import("../tools/runtime-sources.mjs")).default;
  const store = new Map();
  const storage = { getItem: (key) => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) };
  const window = { setTimeout, clearTimeout, setInterval, clearInterval, localStorage: storage };
  const sandbox = vm.createContext({ window, localStorage: storage, console, AbortController, URL, structuredClone });
  for (const file of sources.filter((f) => f.startsWith("src/calculator/") || f.startsWith("src/vendor/")))
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), sandbox);
  const ctx = sandbox.MwiLabyrinthCalculator.create({ start: false, identity: "room-log-test" }).context;
  const entries = sandbox.MwiLabyrinthCombatExperience.skills.map((skill) => [
    `/skills/${skill}`,
    { experience: 1000 }
  ]);
  const state = {
    characterLabyrinth: { startedAt: "run", currentFloor: 1 },
    characterSkillMap: map ? new Map(entries) : Object.fromEntries(entries),
    labyrinthBattleMonsters: [{}],
    combatContext: { roomKey: "1,0", skillName: "暗影弓箭手", recommendedLevel: 100 }
  };
  if (missing) delete state.characterSkillMap["/skills/magic"];
  ctx.getGameState = () => state;
  ctx.getCurrentCombatRoomContext = (value) => value.combatContext;
  ctx.getCurrentSkillingRoomContext = () => null;
  ctx.refreshRoomLogPanelIfVisible = () => {};
  const gain = (skill, amount) => {
    const entry = map ? state.characterSkillMap.get(`/skills/${skill}`) : state.characterSkillMap[`/skills/${skill}`];
    entry.experience += amount;
  };
  return { ctx, state, gain, store };
}
for (const map of [false, true]) {
  test(`战斗房累计七项技能经验，排除生活及汇总字段，支持 ${map ? "Map" : "对象"}`, async () => {
    const { ctx, state, gain } = await fixture({ map });
    ctx.syncRoomLogSessionState(state);
    gain("stamina", 12.5);
    gain("melee", 80);
    if (!map) {
      state.characterSkillMap["/skills/milking"] = { experience: 900000 };
      state.characterSkillMap["/skills/combat"] = { experience: 800000 };
    }
    ctx.syncRoomLogSessionState(state);
    assert.equal(ctx.activeRoomLogSession.totalExperience, 92.5);
    ctx.syncRoomLogSessionState(state);
    assert.equal(ctx.activeRoomLogSession.totalExperience, 92.5);
    gain("defense", 7.5);
    state.labyrinthBattleMonsters = [];
    ctx.syncRoomLogSessionState(state);
    assert.equal(ctx.roomLogSessions[0].totalExperience, 100);
    assert.equal(ctx.roomLogSessions[0].experienceRecorded, true);
    assert.equal(ctx.roomLogSessions[0].actualExperienceGain, 100);
    ctx.initializeRoomLogState();
    assert.equal(ctx.roomLogSessions[0].totalExperience, 100);
    assert.equal(ctx.roomLogSessions[0].experienceRecorded, true);
  });
}
test("连续战斗换房时保存上一间经验，新房独立计数", async () => {
  const { ctx, state, gain } = await fixture();
  ctx.syncRoomLogSessionState(state);
  gain("magic", 321);
  state.combatContext = { ...state.combatContext, roomKey: "2,0" };
  ctx.syncRoomLogSessionState(state);
  assert.equal(ctx.roomLogSessions[0].totalExperience, 321);
  assert.equal(ctx.activeRoomLogSession.totalExperience, 0);
  gain("ranged", 123);
  state.labyrinthBattleMonsters = [];
  ctx.syncRoomLogSessionState(state);
  assert.deepEqual(
    Array.from(ctx.roomLogSessions, (s) => s.totalExperience),
    [123, 321]
  );
});
test("缺少初始技能数据不将角色总经验误算为本房收益", async () => {
  const { ctx, state, gain } = await fixture({ missing: true });
  ctx.syncRoomLogSessionState(state);
  state.characterSkillMap["/skills/magic"] = { experience: 999999 };
  gain("attack", 100);
  state.labyrinthBattleMonsters = [];
  ctx.syncRoomLogSessionState(state);
  assert.equal(ctx.roomLogSessions[0].experienceRecorded, false);
  assert.equal(ctx.roomLogSessions[0].totalExperience, 0);
});
test("旧战斗记录标记未记录，已采集的零经验保留有效状态", async () => {
  const { ctx, state } = await fixture();
  assert.equal(ctx.sanitizeRoomLogSession({ mode: "combat", totalExperience: 0 }).experienceRecorded, false);
  ctx.syncRoomLogSessionState(state);
  state.labyrinthBattleMonsters = [];
  ctx.syncRoomLogSessionState(state);
  assert.equal(ctx.roomLogSessions[0].totalExperience, 0);
  assert.equal(ctx.roomLogSessions[0].experienceRecorded, true);
});
test("战斗中刷新恢复已保存经验，不继续拼接离线收益", async () => {
  const { ctx, state, gain } = await fixture();
  ctx.syncRoomLogSessionState(state);
  gain("intelligence", 234);
  ctx.syncRoomLogSessionState(state);
  ctx.initializeRoomLogState();
  assert.equal(ctx.activeRoomLogSession, null);
  assert.equal(ctx.roomLogSessions[0].totalExperience, 234);
  assert.equal(ctx.roomLogSessions[0].incomplete, true);
  gain("intelligence", 10000);
  ctx.syncRoomLogSessionState(state);
  assert.equal(ctx.activeRoomLogSession.totalExperience, 0);
  assert.equal(ctx.roomLogSessions[0].totalExperience, 234);
});
test("生活房日志仍保存原有经验和完整行动明细", async () => {
  const { ctx } = await fixture();
  const session = ctx.sanitizeRoomLogSession({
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
