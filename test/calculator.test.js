const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
async function fixture(options = { identity: "fixture" }) {
  const sources = (await import("../tools/runtime-sources.mjs")).default;
  const store = new Map();
  const window = {
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    location: { href: "https://www.milkywayidle.com/", hostname: "www.milkywayidle.com", pathname: "/" }
  };
  const sandbox = vm.createContext({
    window,
    console,
    AbortController,
    structuredClone,
    URL,
    Blob,
    Response,
    DecompressionStream,
    atob,
    localStorage: {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    }
  });
  for (const file of sources.filter((f) => f.startsWith("src/calculator/") || f.startsWith("src/vendor/")))
    vm.runInContext(fs.readFileSync(path.join(__dirname, "..", file), "utf8"), sandbox);
  window.localStorage = sandbox.localStorage;
  const api = sandbox.MwiLabyrinthCalculator.create({ start: false, ...options });
  return { ctx: api.context, api, sandbox, store };
}
function close(actual, expected) {
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);
}
function enumerate({ attempts, p, d, goal, start = 0, enhancing = false }) {
  let win = 0,
    moment = 0;
  function visit(n, x, weight) {
    if (x >= goal) {
      win += weight;
      moment += (attempts - n) * weight;
      return;
    }
    if (!n) return;
    visit(n - 1, enhancing ? Math.max(0, x - 1) : x, weight * (1 - p));
    visit(n - 1, x + 1, weight * p * (1 - d));
    visit(n - 1, x + 2, weight * p * d);
  }
  visit(attempts, start, 1);
  return { win, mean: win ? moment / win : null };
}
test("战斗房的四种升级共用基准场景，独立升一级且跳过已满级项", async () => {
  const { ctx } = await fixture();
  const levels = {
    [ctx.LABYRINTH_UPGRADE_KEY_COMBAT_DAMAGE]: 2,
    [ctx.LABYRINTH_UPGRADE_KEY_CAST_SPEED]: 11,
    [ctx.LABYRINTH_UPGRADE_KEY_LABYRINTH_EXPERIENCE]: 4
  };
  const room = {
    roomType: ctx.LABYRINTH_COMBAT_ROOM_TYPE,
    monsterHrid: "/monsters/shadow_archer",
    recommendedLevel: 91
  };
  const calls = [];
  ctx.getCombatCrateBuffs = () => ({ combatCrateItemHrids: ["/items/expert_food_crate"] });
  ctx.buildCombatPlayerDtoForRoom = () => ({
    playerDto: {
      equipment: { main_hand: { hrid: "/items/cheese_sword" } },
      labyrinthUpgrades: ctx.buildSimulatorLabyrinthUpgrades(levels)
    },
    loadoutInfo: {}
  });
  ctx.simulateCombatRoomWithWorker = async (params) => {
    calls.push(structuredClone(params));
    const { trials } = params;
    const successes = calls.length;
    return {
      trials,
      successes,
      totalSpentSeconds: trials * 70,
      experienceGained: {
        player1: { stamina: successes * 100, intelligence: 0, attack: 0, melee: 5, defense: 0, ranged: 0, magic: 0 }
      }
    };
  };
  const run = (options) =>
    ctx.computeCombatRoomClearChance({}, {}, room, {}, null, 100, "0,0", {
      labyrinthUpgradeLevels: levels,
      ...options
    });
  const result = await run({ combatUpgrades: ctx.getCombatUpgradeOptions(levels) });
  assert.equal(calls.length, 5);
  assert.ok(calls.every((params) => params.reuseSimulation && params.seed === 88421001));
  assert.equal(result.clearChance, 0.01);
  for (const [i, suffix] of ["combat_damage", "attack_speed", "cast_speed", "critical_rate"].entries()) {
    const key = "/labyrinth_upgrades/" + suffix;
    const buff = "/buff_uniques/labyrinth_upgrade_" + suffix;
    const expected = structuredClone(calls[0]);
    const level = levels[key] || 0;
    expected.playerDto.labyrinthUpgrades[buff] = level + 1;
    assert.deepEqual(calls[i + 1], expected);
    assert.deepEqual(structuredClone(result.upgradeImpact[key]), {
      level,
      cost: 40 * (level + 1),
      clearChance: (i + 2) / 100,
      experiencePerHour: (((i + 2) * 100 + 5) / 7100) * 3600
    });
  }
  const originalSimulate = ctx.simulateCombatRoomWithWorker;
  let active = 0,
    peak = 0;
  ctx.simulateCombatRoomWithWorker = async (params) => {
    active++;
    peak = Math.max(peak, active);
    const value = await originalSimulate(params);
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    active--;
    return value;
  };
  calls.length = 0;
  const concurrent = await run({ combatUpgrades: ctx.getCombatUpgradeOptions(levels), parallel: true });
  assert.equal(peak, 4);
  assert.deepEqual(concurrent, result);
  assert.ok(calls.every((params) => params.parallel === true));
  ctx.simulateCombatRoomWithWorker = originalSimulate;
  calls.length = 0;
  levels[ctx.LABYRINTH_UPGRADE_KEY_CAST_SPEED] = 12;
  const capped = await run({ combatUpgrades: ctx.getCombatUpgradeOptions(levels) });
  assert.equal(calls.length, 4);
  assert.deepEqual(structuredClone(capped.upgradeImpact[ctx.LABYRINTH_UPGRADE_KEY_CAST_SPEED]), {
    level: 12,
    cost: null,
    clearChance: null,
    experiencePerHour: null
  });
  calls.length = 0;
  assert.equal((await run({})).upgradeImpact, undefined);
  assert.equal(calls.length, 1);
});

test("普通生活和强化的概率、条件耗时与独立路径枚举一致", async () => {
  const { ctx } = await fixture();
  for (const enhancing of [false, true])
    for (const p of [0.15, 0.65, 1])
      for (const d of [0, 0.2, 1]) {
        const expected = enumerate({ attempts: 5, p, d, goal: 4, enhancing });
        const result = enhancing
          ? ctx.computeEnhancingClearStats({
              attempts: 5,
              successChance: p,
              doubleChance: d,
              targetLevel: 4,
              startLevel: 0
            })
          : ctx.computeNonEnhancingClearStats({
              attempts: 5,
              successChance: p,
              doubleChance: d,
              targetProgress: 40,
              progressPerSuccess: 10
            });
        close(result.clearChance, expected.win);
        close(result.expectedAttemptsOnClear, expected.mean);
      }
  assert.equal(ctx.computeEnhancingClearStats({ attempts: 0, targetLevel: 5, startLevel: 5 }).clearChance, 1);
  assert.equal(
    ctx.computeNonEnhancingClearStats({
      attempts: 3,
      successChance: 1,
      doubleChance: 1,
      progressPerSuccess: 10,
      targetProgress: 61
    }).clearChance,
    0
  );
});
test("重开动态规划与独立 Python 穷举/更新周期结果一致，低胜率并不总该重开", async () => {
  const { sandbox } = await fixture();
  const m = sandbox.MwiLabyrinthRestart.solve({
    kind: "skilling",
    goal: 10,
    success: 0.65,
    double: 0.1,
    interval: 10,
    restart: 5
  });
  close(m.fresh, 278.26883666998117);
  close(m.baseline, 365.78030379435774);
  assert.equal(m.evaluate(11, 0).decision, "restart");
  assert.equal(m.evaluate(1, 8).decision, "continue");
  close(m.evaluate(1, 8).chance, 0.065);
  assert.equal(m.evaluate(7, 3).decision, "continue");
  const enh = sandbox.MwiLabyrinthRestart.solve({
    kind: "enhancing",
    goal: 5,
    success: 0.55,
    double: 0.1,
    interval: 8,
    restart: 5
  });
  close(enh.fresh, 152.04889468347795);
  assert.equal(enh.evaluate(5, 0).decision, "restart");
  assert.equal(
    sandbox.MwiLabyrinthRestart.solve({ kind: "skilling", goal: 3, success: 0, double: 0, interval: 10 }),
    null
  );
  assert.equal(
    sandbox.MwiLabyrinthRestart.solve({ kind: "skilling", goal: 3, success: 0.7, double: 0, interval: 0 }),
    null
  );
});
test("实时估算读取当前进度；过期数据不给重开建议", async () => {
  const { ctx } = await fixture({ identity: "fixture", enableRestartAdvice: true });
  ctx.gameTravelTiming = { restart: 3, retry: 1 };
  const progress = {
    timeoutAt: new Date(Date.now() + 110000).toISOString(),
    actionCounter: 1,
    actionTimeMs: 10000,
    successRate: 0.65,
    doubleProgressChance: 0.1,
    progressPerAction: 100,
    targetWorkValue: 1000,
    currentWorkValue: 0
  };
  let result = ctx.computeLabyrinthLiveSkillingEstimate(progress);
  close(result.clearChance, 0.19466615807025361);
  assert.equal(result.restart.decision, "restart");
  result = ctx.computeLabyrinthLiveSkillingEstimate({
    ...progress,
    timeoutAt: new Date(Date.now() - 20000).toISOString()
  });
  assert.equal(result.restart, null);
  result = ctx.computeLabyrinthLiveSkillingEstimate({
    ...progress,
    actionCounter: 11,
    currentWorkValue: 800,
    timeoutAt: new Date(Date.now() + 10000).toISOString()
  });
  assert.equal(result.restart.decision, "continue");
  assert.equal(ctx.computeLabyrinthLiveSkillingEstimate({ ...progress, actionTimeMs: 0 }), null);
});
test("推荐使用未取整胜率，返回达标样本；全部不达标时不伪装推荐", async () => {
  const { ctx } = await fixture();
  ctx.computeAutomationEntryClearChanceByRoomLevel = async (_params, level) => ({
    clearChance: level <= 100 ? 0.72 : 0.699,
    result: { expectedSecondsPerClear: 100 }
  });
  const params = { entry: { isCombat: false }, effectiveLevel: 100, targetChance: 0.7, targetSeconds: 0 };
  let result = await ctx.findAutomationRecommendedLevelDelta(params);
  assert.equal(result.roomLevel, 100);
  assert.equal(result.targetMet, true);
  ctx.computeAutomationEntryClearChanceByRoomLevel = async () => ({
    clearChance: 0.699,
    result: { expectedSecondsPerClear: 100 }
  });
  result = await ctx.findAutomationRecommendedLevelDelta(params);
  assert.equal(result, null);
});
test("推荐耗时不先四舍五入；战斗使用置信下限", async () => {
  const { ctx } = await fixture();
  ctx.computeAutomationEntryClearChanceByRoomLevel = async (_params, level) => ({
    clearChance: 1,
    result: { expectedSecondsPerClear: level <= 100 ? 299.9 : 300.1, combatMeta: { successes: 99, trials: 100 } }
  });
  const result = await ctx.findAutomationRecommendedLevelDelta({
    entry: { isCombat: false },
    effectiveLevel: 100,
    targetChance: 0,
    targetSeconds: 300
  });
  assert.equal(result.roomLevel, 100);
  assert.ok(ctx.wilsonLower(100, 100) < 1);
  assert.ok(ctx.wilsonLower(70, 100) < 0.7);
});
test("设置使用独立键，不迁移或重置参考插件数据；压缩客户端数据可读取", async () => {
  const { ctx, sandbox, store } = await fixture();
  store.set("mwi_lab_clear_rate_combat_trials", "1234");
  ctx.saveAutomationTargetWinRateSetting(85);
  assert.equal(ctx.loadAutomationTargetWinRateSetting(), 85);
  assert.equal(store.get("mwi_lab_clear_rate_combat_trials"), "1234");
  assert.ok([...store.keys()].some((k) => k.startsWith("mwi-labyrinth:calculator:")));
  const raw = JSON.stringify({ itemDetailMap: { x: { name: "测试" } } });
  store.set("initClientData", sandbox.MwiLabyrinthCompression.compressToUTF16(raw));
  assert.equal(ctx.getInitClientData().itemDetailMap.x.name, "测试");
});
test("角色等级或方案变化会改变计算签名，经验增长不会触发无关重算", async () => {
  const { ctx } = await fixture();
  const state = {
    characterLabyrinth: { currentFloor: 1, startedAt: "fixture" },
    characterSkillMap: { x: { level: 10, experience: 0 } },
    characterLoadoutDict: { a: { name: "a" } }
  };
  const a = ctx.calculationSignature(state);
  state.characterSkillMap.x.experience = 10;
  assert.equal(ctx.calculationSignature(state), a);
  state.characterSkillMap.x.level = 11;
  assert.notEqual(ctx.calculationSignature(state), a);
  const b = ctx.calculationSignature(state);
  state.characterLoadoutDict.a.name = "b";
  assert.notEqual(ctx.calculationSignature(state), b);
});
test("保存跳过等级不改变推荐输入签名，装备方案变化会改变签名", async () => {
  const { ctx } = await fixture();
  const state = {
    characterLabyrinth: { currentFloor: 1, startedAt: "fixture" },
    characterSetting: { labyrinthSkipMilking: 20, labyrinthSkipEnhancing: 30, labyrinthLoadoutMilking: 1 }
  };
  const before = ctx.calculationSignature(state);
  state.characterSetting.labyrinthSkipMilking = 78;
  state.characterSetting.labyrinthSkipEnhancing = -5;
  assert.equal(ctx.calculationSignature(state), before);
  state.characterSetting.labyrinthLoadoutMilking = 2;
  assert.notEqual(ctx.calculationSignature(state), before);
});
test("同帧并发只创建一个战斗 Worker；销毁拒绝未完成请求并释放 URL", async () => {
  const { ctx, sandbox } = await fixture();
  let count = 0,
    terminated = 0,
    revoked = 0;
  sandbox.Worker = class extends EventTarget {
    constructor() {
      super();
      count++;
    }
    postMessage(message) {
      if (message.type === "init")
        queueMicrotask(() => {
          const event = new Event("message");
          event.data = { id: message.id, type: "ready" };
          this.dispatchEvent(event);
        });
    }
    terminate() {
      terminated++;
    }
  };
  sandbox.URL = { createObjectURL: () => "blob:fixture", revokeObjectURL: () => revoked++ };
  ctx.prepareMwisimWorkerAssets = async () => ({ workerBuffer: new ArrayBuffer(0), wasmBuffer: new ArrayBuffer(0) });
  ctx.getInitClientData = () => ({ combatMonsterDetailMap: {} });
  await Promise.all([ctx.ensureCombatSimulatorWorker(), ctx.ensureCombatSimulatorWorker()]);
  assert.equal(count, 1);
  const pending = ctx.simulateCombatRoomWithWorker({ trials: 10, playerDto: {} }, null);
  await new Promise((resolve) => {
    setImmediate(resolve);
  });
  ctx.resetCombatSimulatorWorker(new Error("cancelled"));
  await assert.rejects(pending, /cancelled/);
  assert.equal(terminated, 1);
  assert.equal(revoked, 1);
  assert.equal(ctx.combatWorkerPendingRequests.size, 0);
});

test("战斗模拟场数采用分层固定值并忽略旧本地设置", async () => {
  const { ctx } = await fixture();
  assert.equal(ctx.DEFAULT_COMBAT_SIM_TRIALS, 2500);
  assert.equal(ctx.DEFAULT_AUTOMATION_COMBAT_SIM_TRIALS, 2500);
  assert.equal(ctx.HOVER_UPGRADE_COMBAT_SIM_TRIALS, 1000);
  for (const [key, load] of [
    ["mwi-labyrinth:calculator:clear_rate_combat_trials", ctx.loadCombatSimTrialsSetting],
    ["mwi-labyrinth:calculator:auto_combat_trials", ctx.loadAutomationCombatSimTrialsSetting]
  ]) {
    ctx.storage.setItem(key, "5000");
    assert.equal(load(), 2500);
    ctx.storage.setItem(key, "50");
    assert.equal(load(), 2500);
  }
  assert.equal(ctx.normalizeCombatSimTrials(3001), 3000);
  assert.equal(ctx.normalizeCombatSimTrials(0), 1);
  assert.equal(ctx.normalizeCombatSimTrials(NaN), 2500);
});

test("角色切换与未识别角色不会读写其他角色设置", async () => {
  const { ctx, store } = await fixture({});
  let id = 1001;
  ctx.getGameState = () => ({ character: { id } });
  ctx.saveAutomationTargetWinRateSetting(85);
  id = 1002;
  ctx.saveAutomationTargetWinRateSetting(60);
  assert.equal(ctx.loadAutomationTargetWinRateSetting(), 60);
  id = 1001;
  assert.equal(ctx.loadAutomationTargetWinRateSetting(), 85);
  id = null;
  const before = JSON.stringify([...store]);
  ctx.saveAutomationTargetWinRateSetting(90);
  assert.equal(JSON.stringify([...store]), before);
  assert.equal(ctx.storage.getItem(ctx.AUTOMATION_TARGET_WIN_RATE_STORAGE_KEY), null);
});
test("计算销毁后不会重建面板或启动尚未准备好的 Worker", async () => {
  const { ctx, sandbox } = await fixture();
  let release;
  ctx.prepareMwisimWorkerAssets = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const pending = ctx.ensureCombatSimulatorWorker();
  ctx.destroyed = true;
  release({ workerBuffer: new ArrayBuffer(0), wasmBuffer: new ArrayBuffer(0) });
  await assert.rejects(pending, /计算已停止/);
  sandbox.document = new Proxy(
    {},
    {
      get() {
        throw new Error("销毁后不能触碰界面");
      }
    }
  );
  assert.equal(await ctx.updateRoomBadges(), false);
  ctx.renderRoomDistributionPanel();
  ctx.setAutomationEstimateControlStatus({ running: false });
  close(ctx.skillingSuccessChance(0), 0.05);
});

test("经验效率包含失败时间和每次入场，按期望经验/期望时间计算", async () => {
  const { sandbox } = await fixture();
  const { rate } = sandbox.MwiLabyrinthExperiencePolicy;
  close(rate({ chance: 0.5, successSeconds: 60, experience: 1000 }), 1800000 / 91);
  close(rate({ chance: 1, successSeconds: 60, experience: 1000 }), 3600000 / 61);
  close(rate({ chance: 0, successSeconds: null, experience: 1000 }), 0);
  close(rate({ chance: 1, successSeconds: 120 + 1e-12, experience: 1000 }), 3600000 / 121);
  assert.equal(rate({ chance: 0.5, successSeconds: NaN, experience: 1000 }), null);
  assert.equal(rate({ chance: 2, successSeconds: 60, experience: 1000 }), null);
});
test("经验推荐逐级扫描非单调曲线，严格高于目标并保留分离区间", async () => {
  const { sandbox } = await fixture();
  const rates = [100, 200, 80, 300, 90, 200];
  const evaluate = (level) => ({ experiencePerHour: rates[level - 1] });
  const scan = sandbox.MwiLabyrinthExperiencePolicy.scan;
  const result = await scan({ maxLevel: 6, target: 150, evaluate });
  assert.equal(result.best.roomLevel, 6);
  assert.equal(result.peak.roomLevel, 4);
  assert.equal(
    JSON.stringify(result.ranges),
    JSON.stringify([
      [2, 2],
      [4, 4],
      [6, 6]
    ])
  );
  assert.equal(result.atSearchLimit, true);
  const equality = await scan({ maxLevel: 6, target: 200, evaluate });
  assert.equal(JSON.stringify(equality.ranges), JSON.stringify([[4, 4]]));
  const impossible = await scan({ maxLevel: 6, target: 300, evaluate });
  assert.equal(impossible.best, null);
  assert.equal(impossible.peak.experiencePerHour, 300);
  await assert.rejects(scan({ maxLevel: 6, target: -1, evaluate }), /无效/);
  await assert.rejects(scan({ maxLevel: 6, target: 0, evaluate: () => null }), /缺少/);
});
test("经验目标以 K/h 输入，兼容原有经验/小时存储", async () => {
  const { ctx, sandbox } = await fixture();
  assert.equal(ctx.formatExperienceRate(91700), "91.7 K/h");
  assert.equal(ctx.formatExperienceRate(0), "0.0 K/h");
  assert.equal(ctx.formatExperienceRate(100000), ctx.formatPreviewExperiencePerHourK(100000));
  assert.equal(ctx.experienceInputToTarget("100"), 100000);
  assert.equal(ctx.experienceInputToTarget("91.7"), 91700);
  assert.equal(ctx.experienceInputToTarget("0"), 0);
  for (const value of ["", " ", null, undefined, -1, Infinity, "1e308", "abc"])
    assert.equal(ctx.experienceInputToTarget(value), null);
  assert.equal(ctx.experienceTargetToInput(undefined), "");
  assert.equal(ctx.experienceTargetToInput(0), "0");
  ctx.saveExperienceTarget("milking", 100000);
  assert.equal(ctx.experienceTargetToInput(ctx.getExperienceTargets().milking), "100");
  ctx.saveExperienceTarget("milking", ctx.experienceInputToTarget("91.7"));
  const reloaded = sandbox.MwiLabyrinthCalculator.create({ start: false, identity: "fixture" }).context;
  assert.equal(reloaded.getExperienceTargets().milking, 91700);
  assert.equal(reloaded.experienceTargetToInput(reloaded.getExperienceTargets().milking), "91.7");
});
test("升级耗时用实时剩余经验除以该技能目标，缺失或不一致的数据不估算", async () => {
  const { ctx, sandbox } = await fixture();
  const skill = { level: 10, experience: 750000 };
  let state = { characterSkillMap: { "/skills/milking": skill } };
  const table = { 10: 500000, 11: 1000000 };
  ctx.getGameState = () => state;
  ctx.getInitClientData = () => ({ levelExperienceTable: table });
  ctx.isChineseUi = () => true;
  ctx.saveExperienceTarget("milking", ctx.experienceInputToTarget("100"));
  close(ctx.getNextLevelTime("milking").hours, 2.5);
  assert.equal(ctx.getNextLevelTime("milking").remaining, 250000);
  assert.equal(ctx.formatNextLevelTime(2.5), "2.5 小时");
  assert.equal(ctx.formatNextLevelTime(0.5), "30 分钟");
  assert.equal(ctx.formatNextLevelTime(0.001), "<1 分钟");
  assert.equal(ctx.formatNextLevelTime(Infinity), "—");
  skill.experience = 900000;
  close(ctx.getNextLevelTime("/skills/milking").hours, 1);
  ctx.saveExperienceTarget("milking", 200000);
  close(ctx.getNextLevelTime("milking").hours, 0.5);
  state = {
    characterSkillMap: vm.runInContext('new Map([["/skills/milking", {level:10, experience:900000}]])', sandbox)
  };
  close(ctx.getNextLevelTime("milking").hours, 0.5);
  state = { characterSkillMap: { "/skills/milking": skill } };
  for (const target of [0, "", -1, Infinity]) {
    ctx.saveExperienceTarget("milking", target);
    assert.equal(ctx.getNextLevelTime("milking"), null);
  }
  ctx.saveExperienceTarget("milking", 100000);
  for (const xp of [undefined, NaN, -1, 499999, 1000000, 1000001]) {
    skill.experience = xp;
    assert.equal(ctx.getNextLevelTime("milking"), null);
  }
  skill.experience = 750000;
  delete table[11];
  assert.equal(ctx.getNextLevelTime("milking"), null);
  assert.equal(ctx.getNextLevelTime("enhancing"), null);
  assert.equal(ctx.getNextLevelTime("unknown"), null);
  ctx.isChineseUi = () => false;
  assert.equal(ctx.formatNextLevelTime(2.5), "2.5 h");
});
test("经验扫描可取消，设置覆盖全部十项且按角色隔离", async () => {
  const { ctx, sandbox } = await fixture({});
  let actor = 1001,
    cancelled = false,
    visited = 0;
  ctx.getGameState = () => ({ character: { id: actor } });
  for (const entry of ctx.LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES) ctx.saveExperienceTarget(entry.key, 100000);
  assert.equal(Object.keys(ctx.getExperienceTargets()).length, 10);
  ctx.saveExperienceTarget("milking", "");
  ctx.saveExperienceTarget("enhancing", -2);
  assert.equal(ctx.getExperienceTargets().milking, undefined);
  assert.equal(ctx.getExperienceTargets().enhancing, undefined);
  ctx.saveExperienceTarget("milking", 0);
  assert.equal(ctx.getExperienceTargets().milking, 0);
  actor = 1002;
  assert.equal(Object.keys(ctx.getExperienceTargets()).length, 0);
  actor = 1001;
  assert.equal(ctx.getExperienceTargets().milking, 0);
  await assert.rejects(
    sandbox.MwiLabyrinthExperiencePolicy.scan({
      maxLevel: 30,
      target: 0,
      evaluate: () => {
        visited++;
        return { experiencePerHour: 100 };
      },
      cancelled: () => cancelled,
      yieldControl: async () => {
        cancelled = true;
      }
    }),
    /已变化/
  );
  assert.equal(visited, 8);
});

test("胜率条样式及五档颜色与参考插件原版一致", async () => {
  const { ctx } = await fixture();
  assert.deepEqual([1, 0.9, 0.7, 0.5, 0.1].map(ctx.getBadgeColor), [
    "#1fbf60",
    "#77b82a",
    "#d2ac19",
    "#d27a1f",
    "#d84b4b"
  ]);
  const reference = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures/reference-badge-style.json"), "utf8"));
  const appearance = fs
    .readFileSync(path.join(__dirname, "../src/calculator/appearance.js"), "utf8")
    .replaceAll("ctx.", "");
  const badgeCss = (source) =>
    source
      .slice(source.indexOf(".${BADGE_CLASS} {"), source.indexOf(".${LIVE_ACTION_RATE_CLASS} {"))
      .replace(/\s+/g, " ");
  assert.equal(badgeCss(appearance), reference.badgeCss.replace(/\s+/g, " "));
});

test("专业升级的下一档代币花费与预览使用同一等级快照", async () => {
  const { ctx } = await fixture();
  for (const [level, cost] of [
    [0, 40],
    [1, 80],
    [5, 240],
    [11, 480],
    [12, null],
    [13, null],
    [-1, null],
    [1.5, null],
    [undefined, null]
  ])
    assert.equal(ctx.getLabyrinthStatUpgradeTokenCost(level), cost);
  const state = { characterSkillMap: { "/skills/milking": { level: 100 }, "/skills/enhancing": { level: 100 } } };
  for (const skill of ["milking", "enhancing"]) {
    const room = { roomType: ctx.LABYRINTH_SKILLING_ROOM_TYPE, skillHrid: `/skills/${skill}`, recommendedLevel: 100 };
    const levels = {
      [ctx.LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS]: 5,
      [ctx.LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS]: 11
    };
    const preview = ctx.computeRoomClearChance(state, {}, room, {}, { labyrinthUpgradeLevels: levels }).skillingPreview;
    assert.equal(preview.nextSkillingSuccessCost, 240);
    assert.equal(preview.nextSkillingDoubleProgressCost, 480);
    const capped = ctx.computeRoomClearChance(
      state,
      {},
      room,
      {},
      {
        labyrinthUpgradeLevels: {
          [ctx.LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS]: 12,
          [ctx.LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS]: 12
        }
      }
    ).skillingPreview;
    assert.equal(capped.nextSkillingSuccessCost, null);
    assert.equal(capped.nextSkillingDoubleProgressCost, null);
    assert.equal(capped.nextSkillingSuccessClearChance, null);
    assert.equal(capped.nextSkillingDoubleProgressClearChance, null);
    assert.equal(preview.nextSkillingSuccessCost, 240);
  }
});

test("升级后经验效率与逐项升级后独立重算一致，速度升档使用新行动时长", async () => {
  const { ctx } = await fixture();
  for (const skill of ["milking", "enhancing"]) {
    const state = { characterSkillMap: { [`/skills/${skill}`]: { level: 100 } } };
    const room = { roomType: ctx.LABYRINTH_SKILLING_ROOM_TYPE, skillHrid: `/skills/${skill}`, recommendedLevel: 120 };
    const levels = {
      [ctx.LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS]: 3,
      [ctx.LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS]: 1
    };
    const compute = (options = { labyrinthUpgradeLevels: levels }) =>
      ctx.computeRoomClearChance(state, {}, room, {}, options).skillingPreview;
    const base = compute();
    assert.equal(base.nextSkillingSuccessCost, 160);
    assert.equal(base.nextSkillingDoubleProgressCost, 80);
    state.characterSkillMap[`/skills/${skill}`].level++;
    close(base.nextLevelExperiencePerHour, compute().experiencePerHour);
    state.characterSkillMap[`/skills/${skill}`].level--;
    for (const [key, field] of [
      [ctx.LABYRINTH_UPGRADE_KEY_SKILLING_SUCCESS, "nextSkillingSuccessExperiencePerHour"],
      [ctx.LABYRINTH_UPGRADE_KEY_SKILLING_DOUBLE_PROGRESS, "nextSkillingDoubleProgressExperiencePerHour"]
    ]) {
      close(base[field], compute({ labyrinthUpgradeLevels: { ...levels, [key]: levels[key] + 1 } }).experiencePerHour);
    }
    const get = ctx.getSkillingGlobalMetrics;
    ctx.getSkillingGlobalMetrics = (...args) => {
      const metrics = get(...args);
      // Step just above the threshold to avoid a floating-point floor at 12.999999999999998.
      metrics.globalMetrics.actionSpeedBonus += base.speedDeltaForOneMoreAttempt + 1e-14;
      return metrics;
    };
    const speed = compute();
    close(base.speedTierExperiencePerHour, speed.experiencePerHour);
    ctx.getSkillingGlobalMetrics = get;
    if (skill === "milking") {
      ctx.getSkillingGlobalMetrics = (...args) => {
        const metrics = get(...args);
        metrics.globalMetrics.efficiencyBonus += base.efficiencyDeltaForOneLessProgressUnit + 1e-14;
        return metrics;
      };
      close(base.efficiencyTierExperiencePerHour, compute().experiencePerHour);
      ctx.getSkillingGlobalMetrics = get;
    }
  }
});
test("终点奖励只用当前层数，未揭示也可预览，不累计上一层奖励", async () => {
  const { ctx } = await fixture();
  for (const [floor, values] of [
    [1, ["5", "0", "0", "0"]],
    [4, ["20", "0.5", "0.5", "0"]],
    [5, ["25", "1", "1", "0"]],
    [6, ["35", "1.5", "1.5", "1"]],
    [8, ["70", "2.5", "2.5", "1.4", "2.0%"]],
    [10, ["125", "3.5", "3.5", "1.8", "6.0%"]],
    [15, ["350", "6", "6", "2.8", "16.0%"]]
  ]) {
    const preview = ctx.buildFloorExitPreview({ characterLabyrinth: { currentFloor: floor, roomData: [] } });
    assert.equal(preview.type, "reward-only");
    assert.deepEqual(
      Array.from(preview.rewardPreview.rows, (row) => row.value),
      values
    );
    assert.equal(preview.rewardPreview.floor, floor);
  }
  for (const floor of [undefined, null, 0, -1, 1.5, "6"])
    assert.equal(ctx.buildFloorExitPreview({ characterLabyrinth: { currentFloor: floor } }), null);
});

test("推荐结果持久化，重载按角色恢复且旧版待更新标记不限制使用", async () => {
  const { ctx, sandbox, store } = await fixture({ identity: "a" });
  ctx.syncRecommendationOwner();
  ctx.beginRecommendationSnapshot();
  const ready = {
    status: "ready",
    basis: "winRate",
    stale: true,
    levelDelta: 72,
    roomLevel: 100,
    clearChance: 0.8,
    detailPreview: { duration: Infinity }
  };
  ctx.automationRecommendBasis = "winRate";
  ctx.automationRecommendByRoomTypeKey.set("milking", ready);
  ctx.persistRecommendations();
  assert.equal(store.size, 1);
  const second = sandbox.MwiLabyrinthCalculator.create({ start: false, identity: "a" });
  second.context.syncRecommendationOwner();
  assert.equal(second.context.automationRecommendByRoomTypeKey.get("milking").levelDelta, 72);
  assert.equal(second.context.automationRecommendByRoomTypeKey.get("milking").detailPreview.duration, Infinity);
  assert.equal(second.context.automationRecommendColumnEnabled, true);
  assert.equal(second.context.automationRecommendByRoomTypeKey.get("milking").stale, false);
  second.context.storageIdentity = () => "b";
  second.context.syncRecommendationOwner();
  assert.equal(second.context.automationRecommendByRoomTypeKey.size, 0);
  second.context.storageIdentity = () => "";
  second.context.syncRecommendationOwner();
  second.context.persistRecommendations();
  assert.equal(store.size, 1);
  second.context.storageIdentity = () => "a";
  second.context.syncRecommendationOwner();
  assert.equal(second.context.automationRecommendByRoomTypeKey.get("milking").levelDelta, 72);
  second.context.beginRecommendationSnapshot();
  assert.equal(second.context.automationRecommendByRoomTypeKey.size, 0);
  second.context.automationRecommendByRoomTypeKey.set("milking", { ...ready, stale: false, levelDelta: 80 });
  second.context.persistRecommendations();
  assert.equal(second.context.automationRecommendByRoomTypeKey.get("milking").stale, false);
});

test("推荐存储损坏或写入失败不丢本页结果", async () => {
  const { ctx, store } = await fixture();
  const key = "mwi-labyrinth:calculator:recommendation-results:v1:character:fixture";
  store.set(key, "{broken");
  ctx.syncRecommendationOwner();
  assert.equal(ctx.automationRecommendByRoomTypeKey.size, 0);
  for (const name of ["milking", "foraging"])
    ctx.automationRecommendByRoomTypeKey.set(name, { status: "ready", levelDelta: 10, clearChance: 0.5 });
  ctx.storage.setItem = () => {};
  ctx.automationRecommendByRoomTypeKey.set("milking", { status: "ready", levelDelta: 20, clearChance: 0.5 });
  ctx.persistRecommendations();
  assert.equal(ctx.recommendationStorageError, true);
  assert.equal(ctx.automationRecommendByRoomTypeKey.get("milking").levelDelta, 20);
});

test("自动化结果由玩家手动更新，角色、目标和表格条目变化均保留快照", async () => {
  const { ctx } = await fixture();
  const estimate = { status: "ready", clearChance: 0.8, expectedSeconds: 100 };
  const recommendation = { status: "ready", basis: "experience", levelDelta: 72, clearChance: 0.8 };
  ctx.automationEstimateByRoomTypeKey.set("milking", estimate);
  ctx.automationRecommendByRoomTypeKey.set("milking", recommendation);
  ctx.automationRecommendBasis = "experience";
  ctx.automationEstimateSignatureByRoomTypeKey.set("milking", "old");
  ctx.automationRecommendSignatureByRoomTypeKey.set("milking", "old");
  ctx.getAutomationEstimateTable = () => ({});
  ctx.getLabyrinthPanelInstance = () => ({});
  let entries = [{ key: "milking", isCombat: false }];
  ctx.getAutomationRoomTypeEntries = () => entries;
  ctx.getAutomationEstimateSection = () => ({});
  ctx.applyAutomationWideLayout = () => {};
  ctx.ensureAutomationEstimateControl = () => {};
  ctx.setAutomationEstimateControlStatus = () => {};
  ctx.renderAutomationEstimateTable = () => {};
  ctx.inputRevision++;
  ctx.saveExperienceTarget("milking", 50000);
  ctx.refreshAutomationEstimatePanel({ characterLabyrinth: { currentFloor: 2 } });
  entries = [];
  ctx.refreshAutomationEstimatePanel({ characterLabyrinth: { currentFloor: 3 } });
  assert.equal(ctx.automationEstimateByRoomTypeKey.get("milking"), estimate);
  assert.equal(ctx.automationRecommendByRoomTypeKey.get("milking"), recommendation);
});

test("推荐差异使用实际保存阈值，包含正负等级；相等、未参与和异常结果不高亮", async () => {
  const { ctx } = await fixture();
  const ready = (setting) => ({ status: "ready", levelDelta: setting - 1 });
  assert.equal(ctx.getAutomationAdjustment(80, ready(73)).direction, "down");
  assert.equal(ctx.getAutomationAdjustment(-3, ready(-2)).difference, 1);
  assert.equal(ctx.getAutomationAdjustment(0, ready(0)), null);
  assert.equal(ctx.getAutomationAdjustment(72, ready(72)), null);
  assert.equal(ctx.getAutomationAdjustment(NaN, ready(73)), null);
  assert.equal(ctx.getAutomationAdjustment(80, { status: "excluded", levelDelta: 72 }), null);
  assert.equal(ctx.getAutomationAdjustment(80, { status: "error" }), null);
  assert.equal(ctx.getAutomationAdjustment(80, ready(1000)), null);
});

test("战斗经验目标按怪物保存，逐级异步扫描并复用达标样本，输入变化可取消", async () => {
  const { ctx, sandbox } = await fixture({ identity: "combat-xp" });
  ctx.saveExperienceTarget("shadow_archer", 123000);
  ctx.saveExperienceTarget("siren", 0);
  const restored = sandbox.MwiLabyrinthCalculator.create({ start: false, identity: "combat-xp" }).context;
  assert.equal(restored.getExperienceTargets().shadow_archer, 123000);
  assert.equal(restored.getExperienceTargets().siren, 0);
  ctx.AUTOMATION_RECOMMEND_MAX_DELTA = 3;
  ctx.nextFrame = async () => {};
  const visits = [];
  const hourly = [0, 100, 0, 200, 0, 100];
  ctx.computeCombatRoomClearChance = async (_state, _data, room, _gear, _progress, trials, _key, options) => {
    visits.push(room.recommendedLevel);
    assert.equal(trials, 77);
    assert.equal(options.seed, 88421001);
    assert.equal(options.reuseSimulation, true);
    return { clearChance: 0.8, experiencePerHour: hourly[room.recommendedLevel], marker: room.recommendedLevel };
  };
  const params = {
    state: {},
    initClientData: {},
    entry: { key: "shadow_archer", monsterHrid: "/monsters/shadow_archer", isCombat: true },
    effectiveLevel: 2,
    recommendCombatTrials: 77,
    targetExperience: 100
  };
  const result = await ctx.findExperienceRecommendation(params);
  assert.deepEqual(visits, [1, 2, 3, 4, 5]);
  assert.equal(result.best.roomLevel, 3);
  assert.equal(result.best.levelDelta, 1);
  assert.equal(result.best.result.marker, 3);
  ctx.computeCombatRoomClearChance = async () => {
    ctx.inputRevision++;
    return { experiencePerHour: 100 };
  };
  await assert.rejects(ctx.findExperienceRecommendation(params), /输入已变化/);
});

test("经验推荐快照隔离实时角色与升级变化，扫描使用固定升级参数", async () => {
  const { ctx } = await fixture();
  const live = {
    characterSkillMap: new Map([["/skills/milking", { level: 10 }]]),
    characterLoadoutDict: { 1: { name: "old" } },
    characterTalismanMap: {
      101: {
        id: 101,
        slotIndex: 1,
        talismanTypeHrid: "/talisman_types/skilling",
        modifiers: [{ hrid: "/talisman_modifiers/epiphany", grade: 6 }]
      }
    },
    talismanModifierDetailDict: {
      "/talisman_modifiers/epiphany": {
        talismanTypeHrid: "/talisman_types/skilling",
        targetHrid: "/talisman_modifier_targets/noncombat_stat",
        groupHrid: "/talisman_modifier_groups/special",
        keys: ["Epiphany"],
        gradeValues: [0.01, 0.015, 0.02, 0.025, 0.03, 0.04]
      }
    },
    talismanInfo: { maxGrade: 6, maxModifierCount: 4, maxSlotCount: 3 },
    noncombatStats: { epiphany: 0.04 }
  };
  ctx.resolveLabyrinthUpgradeLevels = (options) => options?.labyrinthUpgradeLevels || { experience: 2 };
  const snapshot = ctx.createCalculationRunSnapshot(live);
  live.characterSkillMap.get("/skills/milking").level = 11;
  live.characterLoadoutDict[1].name = "new";
  live.characterTalismanMap[101].modifiers[0].grade = 1;
  live.talismanInfo.maxSlotCount = 1;
  live.noncombatStats.epiphany = 0;
  assert.equal(snapshot.state.characterSkillMap.get("/skills/milking").level, 10);
  assert.equal(snapshot.state.characterLoadoutDict[1].name, "old");
  assert.equal(snapshot.state.characterTalismanMap[101].modifiers[0].grade, 6);
  assert.equal(snapshot.state.talismanModifierDetailDict["/talisman_modifiers/epiphany"].gradeValues[5], 0.04);
  assert.equal(snapshot.state.talismanInfo.maxSlotCount, 3);
  assert.equal(snapshot.state.noncombatStats.epiphany, 0.04);
  for (const data of [
    { character: { combatLevel: 83.7 } },
    { combatUnit: { combatLevel: 84.1 } },
    { combatUnit: { combatDetails: { combatLevel: 85.2 } } }
  ]) {
    assert.equal(
      ctx.getAutomationCombatBaseLevel(ctx.createCalculationRunSnapshot(data).state),
      ctx.getAutomationCombatBaseLevel(data)
    );
  }
  ctx.AUTOMATION_RECOMMEND_MAX_DELTA = 2;
  ctx.computeCombatRoomClearChance = async (state, _data, _room, _gear, _progress, _trials, _key, options) => {
    assert.equal(state.characterSkillMap.get("/skills/milking").level, 10);
    assert.equal(options.labyrinthUpgradeLevels.experience, 2);
    return { experiencePerHour: 100 };
  };
  const result = await ctx.findExperienceRecommendation({
    state: snapshot.state,
    initClientData: {},
    effectiveLevel: 1,
    targetExperience: 1,
    entry: { key: "shadow_archer", isCombat: true },
    labyrinthUpgradeLevels: snapshot.labyrinthUpgradeLevels
  });
  assert.equal(result.best.roomLevel, 3);
});

test("经验扫描中同角色数据更新不重置内核，结束后生效，切换角色仍取消", async () => {
  const { ctx, sandbox } = await fixture();
  sandbox.document = { getElementById: () => null };
  let identity = "one",
    live = 1,
    resets = 0;
  ctx.storageIdentity = () => identity;
  ctx.refreshControlPanelPlacement = () => null;
  sandbox.MwiLabyrinthCalculatorModules.integration(ctx);
  ctx.calculationSignature = () => `${identity}:${live}`;
  ctx.getGameState = () => ({});
  ctx.resetCombatSimulatorWorker = () => resets++;
  ctx.clearRoomDistributionSnapshot = () => {};
  ctx.resetAutoRecalcState = () => {};
  ctx.initializeRoomLogState = () => {};
  ctx.setControlStatus = () => {};
  ctx.refreshControlPanelPlacement();
  ctx.automationRunSnapshot = { identity };
  live++;
  ctx.refreshControlPanelPlacement();
  assert.equal(resets, 0);
  assert.equal(ctx.inputRevision, 0);
  ctx.automationRunSnapshot = null;
  ctx.refreshControlPanelPlacement();
  assert.equal(resets, 0);
  assert.equal(ctx.inputRevision, 1);
  ctx.automationRunSnapshot = { identity };
  identity = "two";
  ctx.refreshControlPanelPlacement();
  assert.equal(resets, 1);
  assert.equal(ctx.inputRevision, 2);
});

test("胜率分布与本轮地图共享属性，换层或换角色后丢弃在途结果", async () => {
  const { ctx } = await fixture();
  const live = {
    character: { id: 1 },
    characterLabyrinth: { startedAt: "run", currentFloor: 1, roomData: [[{}]] },
    characterSkillMap: { "/skills/melee": { level: 80 } }
  };
  ctx.getGameState = () => live;
  ctx.storageIdentity = () => String(live.character.id);
  ctx.getInitClientData = () => ({});
  ctx.syncRoomResultScope = () => {};
  ctx.resetSavedRoomResults = () => {};
  ctx.setControlStatus = () => {};
  ctx.updateAutoRecalcBaseline = () => {};
  ctx.roomDistributionEnabled = true;
  ctx.isRoomDistributionUnsupportedDevice = () => false;
  ctx.renderRoomDistributionPanel = () => {};
  ctx.ROOM_DISTRIBUTION_LEVEL_SPAN = 1;
  ctx.getRoomDistributionEntries = () => [{ key: "shadow_archer", isCombat: true }];
  let changeScope;
  const levels = [];
  ctx.updateRoomBadges = async () => {
    live.characterSkillMap["/skills/melee"].level++;
    return true;
  };
  ctx.computeCombatRoomClearChance = async (state) => {
    levels.push(state.characterSkillMap["/skills/melee"].level);
    changeScope?.();
    return { clearChance: 0.5 };
  };
  await ctx.runManualUpdate();
  assert.deepEqual(levels, [80, 80]);
  assert.equal(ctx.roomDistributionSnapshot.chances.length, 2);
  await ctx.runManualUpdate();
  assert.deepEqual(levels, [80, 80, 81, 81]);
  for (changeScope of [() => live.characterLabyrinth.currentFloor++, () => live.character.id++]) {
    ctx.clearRoomDistributionSnapshot();
    const count = levels.length;
    await ctx.runManualUpdate();
    assert.equal(levels.length, count + 1);
    assert.equal(ctx.roomDistributionSnapshot, null);
    assert.equal(ctx.manualUpdateRunning, false);
    assert.equal(ctx.activeFloorRun, null);
  }
});

test("地图与分布取消不报错，真实战斗故障只记录一次并允许重算", async () => {
  for (const stage of ["rooms", "distribution"]) {
    for (const reason of ["floor", "character", "exit", "destroy", "failure"]) {
      const { ctx, sandbox } = await fixture();
      const live = {
        character: { id: 1 },
        characterLabyrinth: { startedAt: "run", currentFloor: 1, roomData: [[{}]] }
      };
      const logs = [],
        statuses = [];
      sandbox.console = { ...console, error: (...args) => logs.push(args) };
      ctx.getGameState = () => live;
      ctx.storageIdentity = () => String(live.character.id);
      ctx.syncRoomResultScope = () => {};
      ctx.resetSavedRoomResults = () => {};
      ctx.setControlStatus = (status) => statuses.push(status);
      ctx.updateAutoRecalcBaseline = () => {};
      ctx.roomDistributionEnabled = stage === "distribution";
      ctx.isRoomDistributionUnsupportedDevice = () => false;
      const failure = new Error("模拟线程失败");
      // Exercise the real combat error propagation, then change scope while it is pending.
      let rejectCalculation, entered;
      const ready = new Promise((resolve) => {
        entered = resolve;
      });
      ctx.computeCombatRoomClearChanceFullFlow = () =>
        new Promise((_resolve, reject) => {
          rejectCalculation = reject;
          entered();
        });
      const calculate = () =>
        ctx.computeCombatRoomClearChance(
          {},
          {},
          {
            roomType: ctx.LABYRINTH_COMBAT_ROOM_TYPE,
            monsterHrid: "/monsters/shadow_archer"
          },
          {},
          null,
          100
        );
      ctx.updateRoomBadges = stage === "rooms" ? calculate : async () => true;
      ctx.calculateCurrentFloorRoomDistribution = calculate;
      const pending = ctx.runManualUpdate();
      await ready;
      if (reason === "floor") live.characterLabyrinth.currentFloor++;
      if (reason === "character") live.character.id++;
      if (reason === "exit") live.characterLabyrinth = null;
      if (reason === "destroy") ctx.destroyed = true;
      rejectCalculation(failure);
      await pending;
      assert.equal(logs.length, reason === "failure" ? 1 : 0, `${stage}: ${reason}`);
      if (reason === "failure") assert.equal(logs[0][1], failure);
      else assert.ok(statuses.every((status) => !status.error && status.ratio !== 1));
      assert.equal(ctx.manualUpdateRunning, false);
      assert.equal(ctx.activeFloorRun, null);
      if (reason !== "destroy") {
        live.characterLabyrinth ||= { startedAt: "next", currentFloor: 1, roomData: [[{}]] };
        ctx.updateRoomBadges = async () => true;
        ctx.calculateCurrentFloorRoomDistribution = async () => true;
        await ctx.runManualUpdate();
        assert.equal(statuses.at(-1).ratio, 1);
        assert.equal(ctx.manualUpdateRunning, false);
      }
    }
  }
});

test("从项目基础等级起算，未达标后追加五级；反弹重置观察窗口", async () => {
  const { ctx, sandbox } = await fixture();
  const scan = sandbox.MwiLabyrinthExperiencePolicy.scan;
  const values = { 10: 200, 11: 0, 12: 0, 13: 220, 14: 0, 15: 0, 16: 0, 17: 0, 18: 0, 19: 0, 20: 999 };
  for (const concurrency of [1, 2, 4]) {
    const visits = [];
    const result = await scan({
      minLevel: 10,
      maxLevel: 30,
      target: 100,
      tailLevels: 5,
      concurrency,
      evaluate: async (level) => {
        visits.push(level);
        await new Promise((r) => {
          setTimeout(r, (4 - (level % 4)) * 2);
        });
        return { experiencePerHour: values[level] || 0 };
      }
    });
    assert.deepEqual(visits, [10, 11, 12, 13, 14, 15, 16, 17, 18, 19]);
    assert.equal(result.best.roomLevel, 13);
    assert.equal(result.maxLevel, 19);
    assert.equal(result.stoppedEarly, true);
    assert.equal(result.searchMaxLevel, 30);
  }
  const misses = [];
  const result = await scan({
    minLevel: 50,
    maxLevel: 100,
    target: 100,
    tailLevels: 5,
    concurrency: 4,
    evaluate: (level) => {
      misses.push(level);
      return { experiencePerHour: 100 };
    }
  });
  assert.deepEqual(misses, [50, 51, 52, 53, 54, 55]);
  assert.equal(result.best, null);
  ctx.AUTOMATION_RECOMMEND_MAX_DELTA = 300;
  ctx.computeCombatRoomClearChance = async () => ({ experiencePerHour: 0 });
  ctx.computeRoomClearChance = () => ({ experiencePerHour: 0 });
  const state = { characterSkillMap: { "/skills/combat": { level: 83.99 }, "/skills/milking": { level: 82 } } };
  for (const [entry, effective, start] of [
    [{ key: "shadow_archer", isCombat: true }, 98.7, 83],
    [{ key: "milking", skillHrid: "/skills/milking" }, 97, 82]
  ]) {
    const r = await ctx.findExperienceRecommendation({
      state,
      initClientData: {},
      entry,
      effectiveLevel: effective,
      targetExperience: 100
    });
    assert.equal(r.minLevel, start);
    assert.equal(r.maxLevel, entry.isCombat ? start + 5 : start);
  }
});

test("并行扫描取消或失败会等当前批次结束，不再派发新等级", async () => {
  const { sandbox } = await fixture();
  const scan = sandbox.MwiLabyrinthExperiencePolicy.scan;
  for (const failing of [false, true]) {
    const visited = [],
      finished = [];
    let cancelled = false;
    await assert.rejects(
      scan({
        maxLevel: 50,
        target: 0,
        concurrency: 4,
        tailLevels: 5,
        cancelled: () => cancelled,
        evaluate: async (level) => {
          visited.push(level);
          await new Promise((r) => {
            setTimeout(r, level * 2);
          });
          finished.push(level);
          if (level === 1) {
            if (failing) throw Error("sample failed");
            cancelled = true;
          }
          return { experiencePerHour: 100 };
        }
      }),
      failing ? /sample failed/ : /已变化/
    );
    assert.deepEqual(visited, [1, 2, 3, 4]);
    assert.deepEqual(finished, [1, 2, 3, 4]);
  }
});

test("生活缓存按进度档位复用，成功率变化不串值", async () => {
  const { ctx } = await fixture();
  const cache = new Map();
  const base = { attempts: 27, successChance: 0.65, doubleChance: 0.3, progressPerSuccess: 136 };
  const a = ctx.computeNonEnhancingClearStats({ ...base, targetProgress: 670 }, cache);
  const b = ctx.computeNonEnhancingClearStats({ ...base, targetProgress: 680 }, cache);
  assert.deepEqual(a, b);
  assert.equal(cache.size, 1);
  for (const progress of [136, 151, 0])
    for (const p of [0.05, 0.65, 1])
      for (const target of [680, 690, 1760, 4000]) {
        const args = { ...base, progressPerSuccess: progress, successChance: p, targetProgress: target };
        assert.deepEqual(ctx.computeNonEnhancingClearStats(args, cache), ctx.computeNonEnhancingClearStats(args));
      }
  a.clearChance = -1;
  assert.notEqual(ctx.computeNonEnhancingClearStats({ ...base, targetProgress: 680 }, cache).clearChance, -1);
});

test("生活安全上限扫描与完整扫描一致，覆盖锯齿回升与临界目标", async () => {
  const { ctx, sandbox } = await fixture();
  const scan = sandbox.MwiLabyrinthExperiencePolicy.scan;
  for (const effective of [25, 97, 106]) {
    const minLevel = Math.max(1, effective - 15),
      maxLevel = effective + 300;
    const points = new Map();
    for (let level = minLevel; level <= maxLevel; level++) {
      const delta = effective - level;
      const stats = ctx.computeNonEnhancingClearStats({
        attempts: 27,
        successChance: Math.max(0.05, Math.min(1, 0.8 * (1 + (delta >= 0 ? delta * 0.005 : delta * 0.01) + 0.1))),
        doubleChance: 0.3,
        progressPerSuccess: Math.floor(effective * 1.4),
        targetProgress: level * 10
      });
      points.set(level, {
        clearChance: stats.clearChance,
        experiencePerHour: sandbox.MwiLabyrinthExperiencePolicy.rate({
          chance: stats.clearChance,
          successSeconds: stats.expectedAttemptsOnClear === null ? null : stats.expectedAttemptsOnClear * 4.4,
          experience: level * 50 * 1.5
        })
      });
    }
    const targets = [0, 1, 40000, 1000000, points.get(minLevel).experiencePerHour];
    for (const target of targets) {
      const options = { minLevel, maxLevel, target, evaluate: (level) => points.get(level) };
      const full = await scan(options);
      for (const concurrency of [1, 4]) {
        const fast = await scan({
          ...options,
          concurrency,
          futureUpperBound: (sample, level, max) => (sample.experiencePerHour * max) / level
        });
        assert.deepEqual(fast.best, full.best);
        assert.deepEqual(fast.peak, full.peak);
        assert.deepEqual(fast.ranges, full.ranges);
        assert.equal(fast.minLevel, minLevel);
        if (fast.stoppedEarly)
          for (let l = fast.maxLevel + 1; l <= maxLevel; l++) assert.ok(points.get(l).experiencePerHour <= target);
      }
    }
  }
});

test("生活推荐不因连续六级未达标漏掉后续回升，强化保持全范围检查", async () => {
  const { ctx } = await fixture();
  ctx.nextFrame = async () => {};
  ctx.AUTOMATION_RECOMMEND_MAX_DELTA = 30;
  ctx.computeRoomClearChance = (_s, _d, room) => ({
    experiencePerHour: room.recommendedLevel <= 16 ? 90 : room.recommendedLevel <= 20 ? 120 : 0
  });
  for (const skill of ["milking", "enhancing"]) {
    const result = await ctx.findExperienceRecommendation({
      state: { characterSkillMap: { [`/skills/${skill}`]: { level: 10 } } },
      initClientData: {},
      entry: { key: skill, skillHrid: `/skills/${skill}` },
      effectiveLevel: 10,
      targetExperience: 100
    });
    assert.equal(result.best.roomLevel, 20);
    assert.equal(result.minLevel, 10);
    assert.equal(result.maxLevel, skill === "milking" ? 21 : 40);
  }
});

test("胜率、耗时和估算均用冻结输入，升级时不中断，并发房型结果全部保留", async () => {
  for (const mode of ["estimate", "winRate", "seconds"]) {
    const { ctx, sandbox } = await fixture();
    sandbox.document = { getElementById: () => null };
    let version = 0,
      resets = 0,
      active = 0,
      peak = 0;
    const live = { characterLabyrinth: { currentFloor: 1 }, characterSkillMap: { "/skills/combat": { level: 50 } } };
    const entries = Array.from({ length: 7 }, (_, i) => ({ key: `room${i}`, isCombat: true }));
    ctx.window.navigator = { hardwareConcurrency: 8, deviceMemory: 8 };
    ctx.refreshControlPanelPlacement = () => null;
    sandbox.MwiLabyrinthCalculatorModules.integration(ctx);
    ctx.calculationSignature = () => String(version);
    ctx.getGameState = () => live;
    ctx.resetCombatSimulatorWorker = () => resets++;
    ctx.setControlStatus = () => {};
    ctx.clearRoomDistributionSnapshot = () => {};
    ctx.resetAutoRecalcState = () => {};
    ctx.refreshControlPanelPlacement();
    ctx.getLabyrinthPanelInstance = () => ({});
    ctx.getAutomationEstimateTable = () => ({});
    ctx.getAutomationRoomTypeEntries = () => entries;
    ctx.getInitClientData = () => ({});
    ctx.getAutomationRoomLabel = (entry) => entry.key;
    ctx.resolveLabyrinthUpgradeLevels = () => ({ experience: version });
    ctx.buildMaxEnhancementByItem = () => new Map();
    ctx.resolveAutomationEffectiveLevel = (_p, _e, state) => state.characterSkillMap["/skills/combat"].level;
    ctx.resolveAutomationSkipThreshold = () => 2;
    ctx.buildAutomationSkipThresholdOverrideMap = () => new Map();
    ctx.buildCombatPreview = () => null;
    ctx.getSelectedAutomationCombatTrials = () => 17;
    ctx.getSelectedAutomationTargetWinRate = () => 50;
    ctx.getSelectedAutomationTargetSeconds = () => 300;
    ctx.nextFrame = async () => {};
    for (const key of [
      "renderAutomationEstimateTable",
      "setAutomationEstimateControlStatus",
      "captureAutomationInputSignatures",
      "beginRecommendationSnapshot",
      "hideSavedRecommendations"
    ])
      ctx[key] = () => {};
    const calculate = async (state, options) => {
      active++;
      peak = Math.max(peak, active);
      await new Promise((r) => {
        setTimeout(r, 2);
      });
      live.characterSkillMap["/skills/combat"].level++;
      version++;
      ctx.refreshControlPanelPlacement();
      assert.equal(state.characterSkillMap["/skills/combat"].level, 50);
      assert.equal(options.labyrinthUpgradeLevels.experience, 0);
      active--;
      return { clearChance: 0.8, expectedSecondsPerClear: 30 };
    };
    ctx.computeCombatRoomClearChance = async (state, _data, _room, _gear, _progress, _trials, _key, options) =>
      calculate(state, options);
    ctx.findAutomationRecommendedLevelDelta = async (params) => {
      assert.equal(params.effectiveLevel, 50);
      const result = await calculate(params.state, params);
      return { roomLevel: 51, levelDelta: 2, clearChance: 0.8, result };
    };
    if (mode === "estimate") await ctx.runAutomationEstimateCalculation();
    else await ctx.runAutomationRecommendCalculation(mode);
    assert.ok(peak > 1);
    assert.equal(resets, 0);
    const values = mode === "estimate" ? ctx.automationEstimateByRoomTypeKey : ctx.automationRecommendByRoomTypeKey;
    assert.equal(values.size, 7);
    assert.ok([...values.values()].every((x) => x.status === "ready"));
    assert.match(ctx.automationEstimateStatusText, /7\/7/);
    assert.equal(ctx.automationRunSnapshot, null);
    ctx.refreshControlPanelPlacement();
    assert.equal(resets, 0);
    assert.equal(ctx.inputRevision, 1);
  }
});

test("并行项目取消停止派发，异常先收齐在途任务，状态区分停止与失败", async () => {
  const { ctx } = await fixture();
  ctx.window.navigator = { hardwareConcurrency: 4, deviceMemory: 8 };
  ctx.setAutomationEstimateControlStatus = () => {};
  ctx.nextFrame = async () => {};
  let stop = false,
    started = 0,
    settled = 0;
  const task = ctx.runAutomationEntries(
    Array.from({ length: 12 }),
    () => stop,
    async () => {
      started++;
      await new Promise((r) => {
        setTimeout(r, 3);
      });
      settled++;
      stop = true;
    }
  );
  await task;
  assert.equal(started, 3);
  assert.equal(settled, 3);
  stop = false;
  started = 0;
  settled = 0;
  await assert.rejects(
    ctx.runAutomationEntries(
      Array.from({ length: 12 }),
      () => false,
      async () => {
        const id = started++;
        await new Promise((r) => {
          setTimeout(r, 3);
        });
        settled++;
        if (id === 0) throw new Error("模拟异常");
      }
    ),
    /模拟异常/
  );
  assert.equal(started, 3);
  assert.equal(settled, 3);
  ctx.finishAutomationStatus("已手动停止", 2, 12, 0);
  assert.match(ctx.automationEstimateStatusText, /已手动停止.*2\/12/);
  ctx.finishAutomationStatus("", 12, 12, 2);
  assert.match(ctx.automationEstimateStatusText, /2 项失败/);
});

test("让出主线程不依赖后台标签暂停的动画帧", async () => {
  const { ctx } = await fixture();
  let yielded = false;
  const pending = ctx.nextFrame().then(() => {
    yielded = true;
  });
  assert.equal(yielded, false);
  await pending;
  assert.equal(yielded, true);
});

test("从当前游戏客户端读取移动耗时，缺失或冲突时不采用旧的五秒设置", async () => {
  const { ctx, sandbox, store } = await fixture();
  const parse = sandbox.MwiLabyrinthGameTiming.parse;
  const source = "x={LabyrinthInitialTravelTimeSeconds:3,LabyrinthTravelTimeSeconds:1}";
  assert.equal(parse(source).restart, 3);
  assert.equal(parse(source).retry, 1);
  assert.equal(parse(source.replace(":3", ":4.5")).restart, 4.5);
  for (const text of ["", source + source, source.replace(":3", ":-1"), source.replace(":3", ":Infinity")])
    assert.equal(parse(text), null);
  store.set("mwi-labyrinth:calculator:restart-seconds:v1", "59");
  assert.equal(ctx.gameTravelTiming, null);
  sandbox.document = {
    querySelectorAll: () => [{ src: "https://www.milkywayidle.com/static/js/main.fixture.chunk.js" }]
  };
  ctx.window.location.origin = "https://www.milkywayidle.com";
  let reads = 0;
  ctx.window.fetch = async (_url, options) => {
    reads++;
    assert.equal(options.credentials, "omit");
    return { ok: true, text: async () => source };
  };
  await Promise.all([ctx.loadGameTravelTiming(), ctx.loadGameTravelTiming()]);
  assert.equal(reads, 1);
  assert.equal(ctx.gameTravelTiming.restart, 3);
});

test("重开建议拒绝缺失、矛盾和已错过下一次动作的数据", async () => {
  const { ctx, sandbox } = await fixture({ identity: "fixture", enableRestartAdvice: true });
  const now = 1700000000000;
  vm.runInContext(`Date.now = () => ${now}`, sandbox);
  ctx.gameTravelTiming = { restart: 3, retry: 1 };
  const progress = {
    actionCounter: 1,
    actionTimeMs: 10000,
    successRate: 0.65,
    doubleProgressChance: 0.1,
    progressPerAction: 100,
    targetWorkValue: 1000,
    currentWorkValue: 0,
    timeoutAt: new Date(now + 110000).toISOString()
  };
  const estimate = (patch) => ctx.computeLabyrinthLiveSkillingEstimate({ ...progress, ...patch });
  assert.equal(estimate({}).restart.decision, "restart");
  for (const patch of [
    { timeoutAt: undefined },
    { timeoutAt: "invalid" },
    { timeoutAt: new Date(now - 1).toISOString() },
    { timeoutAt: new Date(now + 100000).toISOString() },
    { timeoutAt: new Date(now + 111000).toISOString() },
    { actionCounter: undefined },
    { actionCounter: -1 },
    { actionCounter: 1.5 },
    { actionCounter: 13 },
    { currentWorkValue: undefined },
    { currentWorkValue: -100 },
    { currentWorkValue: 25 },
    { targetLevel: 5, currentEnhLevel: 1.5 }
  ])
    assert.equal(estimate(patch).restart, null, JSON.stringify(patch));
  for (const successRate of [null, undefined, "", Infinity]) assert.equal(estimate({ successRate }), null);
  const nearAction = estimate({ timeoutAt: new Date(now + 100500).toISOString() });
  assert.equal(nearAction.restart.decision, "continue");
  ctx.gameTravelTiming = null;
  assert.match(estimate({}).restartUnavailable, /移动耗时/);
});

test("实时提醒覆盖最后等待、完成及统一的两秒提示阈值", async () => {
  const { ctx, sandbox } = await fixture({ identity: "fixture", enableRestartAdvice: true });
  const now = 1700000000000;
  vm.runInContext(`Date.now = () => ${now}`, sandbox);
  ctx.gameTravelTiming = { restart: 3, retry: 1 };
  const progress = {
    actionCounter: 10,
    actionTimeMs: 11000,
    successRate: 0.65,
    doubleProgressChance: 0.1,
    progressPerAction: 100,
    targetWorkValue: 500,
    currentWorkValue: 0,
    timeoutAt: new Date(now + 10000).toISOString()
  };
  const estimate = ctx.computeLabyrinthLiveSkillingEstimate(progress);
  assert.equal(estimate.attemptsLeft, 0);
  // C = initialTravel (3s) + operationDelay (2s) = 5s; R = 1s => saving = 10 + 1 - 5 = 6s.
  assert.equal(estimate.restart.saving, 6);
  assert.match(ctx.formatLabyrinthLiveEstimateText(estimate), /重开省 6s/);
  assert.doesNotMatch(ctx.formatLabyrinthLiveEstimateTitle(estimate), /不计.*火把|尝试次数/);
  assert.match(ctx.formatLabyrinthLiveEstimateTitle(estimate), /重开耗时 5 秒/);
  for (const [remaining, state, label] of [
    [4000, "continue", "等待本场结束"],
    [1000, "continue", "等待本场结束"]
  ]) {
    const e = ctx.computeLabyrinthLiveSkillingEstimate({
      ...progress,
      timeoutAt: new Date(now + remaining).toISOString()
    });
    assert.equal(ctx.getRestartAdviceState(e), state);
    assert.ok(ctx.formatLabyrinthLiveEstimateText(e).includes(label));
  }
  const done = ctx.computeLabyrinthLiveSkillingEstimate({ ...progress, currentWorkValue: 500 });
  assert.equal(ctx.getRestartAdviceState(done), "done");
  assert.match(ctx.formatLabyrinthLiveEstimateText(done), /已达目标/);
  assert.doesNotMatch(ctx.formatLabyrinthLiveEstimateTitle(done), /现在重开约/);

  // Fast skilling room (4s action, mid-action wait=1s, live win rate ~0.5% vs fresh ~49%):
  // one-step saving is capped by wait (1s <= 2s), but optimal stopping is already in restart region
  // and commitSaving (~30s) >> 2s, so it must still recommend restart instead of flickering to "continue".
  const fastHopeless = ctx.computeLabyrinthLiveSkillingEstimate({
    actionCounter: 21,
    actionTimeMs: 4000,
    successRate: 0.55,
    doubleProgressChance: 0.1,
    progressPerAction: 118,
    targetWorkValue: 2170,
    currentWorkValue: 472,
    timeoutAt: new Date(now + 33000).toISOString()
  });
  assert.ok(fastHopeless.clearChance < 0.02);
  assert.equal(fastHopeless.restart.decision, "restart");
  assert.ok(fastHopeless.restart.saving <= 2);
  assert.ok(fastHopeless.restart.commitSaving > 20);
  assert.equal(ctx.getRestartAdviceState(fastHopeless), "restart");
  assert.match(ctx.formatLabyrinthLiveEstimateText(fastHopeless), /重开省 \d+s/);
});

test("完整战斗扫描找到六次未达标之后的回升，模式按角色保存且仍可取消", async () => {
  const { ctx, sandbox } = await fixture({ identity: "scan-full" });
  ctx.AUTOMATION_RECOMMEND_MAX_DELTA = 20;
  ctx.nextFrame = async () => {};
  ctx.computeCombatRoomClearChance = async (_s, _i, room) => ({
    clearChance: 0.8,
    experiencePerHour: room.recommendedLevel === 1 || room.recommendedLevel === 15 ? 200 : 0
  });
  const params = {
    state: {},
    initClientData: {},
    entry: { key: "shadow_archer", isCombat: true },
    effectiveLevel: 1,
    targetExperience: 100
  };
  const quick = await ctx.findExperienceRecommendation(params);
  assert.equal(quick.best.roomLevel, 1);
  assert.equal(quick.maxLevel, 7);
  ctx.saveExperienceScanMode("full");
  const full = await ctx.findExperienceRecommendation(params);
  assert.equal(full.best.roomLevel, 15);
  assert.equal(full.maxLevel, 21);
  assert.equal(full.stoppedEarly, false);
  assert.equal(
    sandbox.MwiLabyrinthCalculator.create({ start: false, identity: "scan-full" }).context.getExperienceScanMode(),
    "full"
  );
  assert.equal(
    sandbox.MwiLabyrinthCalculator.create({ start: false, identity: "other" }).context.getExperienceScanMode(),
    "quick"
  );
  ctx.computeCombatRoomClearChance = async () => {
    ctx.automationStopRequested = true;
    return { experiencePerHour: 0 };
  };
  await assert.rejects(ctx.findExperienceRecommendation(params), /输入已变化/);
});

test("经验设置保存失败保留各角色草稿，读回校验并重试，零值与模式不丢失", async () => {
  const { ctx, sandbox } = await fixture({ identity: "goals-failure" });
  let owner = "A";
  ctx.storageIdentity = () => owner;
  const write = ctx.storage.setItem;
  ctx.storage.setItem = () => {};
  ctx.saveExperienceTarget("milking", 0);
  ctx.saveExperienceScanMode("full");
  assert.equal(ctx.experienceStorageError, true);
  owner = "B";
  assert.equal(ctx.getExperienceTargets().milking, undefined);
  assert.equal(ctx.experienceStorageError, false);
  ctx.saveExperienceTarget("milking", 123000);
  owner = "A";
  assert.equal(ctx.getExperienceTargets().milking, 0);
  assert.equal(ctx.getExperienceScanMode(), "full");
  assert.equal(ctx.experienceStorageError, true);
  ctx.storage.setItem = write;
  assert.equal(ctx.persistExperienceSettings(), true);
  const restored = sandbox.MwiLabyrinthCalculator.create({ start: false, identity: "A" }).context;
  assert.equal(restored.getExperienceTargets().milking, 0);
  assert.equal(restored.getExperienceScanMode(), "full");
  owner = "B";
  assert.equal(ctx.getExperienceTargets().milking, 123000);
  assert.equal(ctx.experienceStorageError, true);
  assert.equal(ctx.persistExperienceSettings(), true);
});

test("胜率分布开关按角色保存，恢复不启动计算，损坏值回退关闭", async () => {
  const { ctx } = await fixture();
  let identity = "one";
  ctx.storageIdentity = () => identity;
  ctx.syncRoomDistributionToggleState = () => {};
  ctx.renderRoomDistributionPanel = () => {};
  ctx.getRoomDistributionFloatingPanel = () => null;
  ctx.runManualUpdate = () => {};
  ctx.setRoomDistributionEnabled(true);
  assert.equal(ctx.storage.getItem("mwi-labyrinth:calculator:distribution-enabled:v1"), "true");
  identity = "two";
  ctx.restoreRoomDistributionSetting();
  assert.equal(ctx.roomDistributionEnabled, false);
  identity = "one";
  ctx.restoreRoomDistributionSetting();
  assert.equal(ctx.roomDistributionEnabled, true);
  ctx.setRoomDistributionEnabled(false);
  assert.equal(ctx.storage.getItem("mwi-labyrinth:calculator:distribution-enabled:v1"), "false");
  identity = "bad";
  ctx.storage.setItem("mwi-labyrinth:calculator:distribution-enabled:v1", "corrupt");
  ctx.restoreRoomDistributionSetting();
  assert.equal(ctx.roomDistributionEnabled, false);
});

test("战斗房切换通用配装（所有技能）或无配装（当前装备）时使用新配装与已装备技能", async () => {
  const { ctx } = await fixture();
  const room = {
    roomType: ctx.LABYRINTH_COMBAT_ROOM_TYPE,
    monsterHrid: "/monsters/shadow_archer",
    recommendedLevel: 80
  };
  const initClientData = {
    itemDetailMap: {
      "/items/old_sword": {
        equipmentDetail: {
          type: "/equipment_types/main_hand",
          combatStats: { combatStyleHrids: ["/combat_styles/slash"], damageType: "/damage_types/physical" }
        }
      },
      "/items/generic_bow": {
        equipmentDetail: {
          type: "/equipment_types/two_hand",
          combatStats: { combatStyleHrids: ["/combat_styles/ranged"], damageType: "/damage_types/physical" }
        }
      },
      "/items/current_staff": {
        equipmentDetail: {
          type: "/equipment_types/main_hand",
          combatStats: { combatStyleHrids: ["/combat_styles/magic"], damageType: "/damage_types/fire" }
        }
      },
      "/items/upgraded_staff": {
        equipmentDetail: {
          type: "/equipment_types/main_hand",
          combatStats: { combatStyleHrids: ["/combat_styles/magic"], damageType: "/damage_types/water" }
        }
      },
      "/items/inventory_decoy": {
        equipmentDetail: {
          type: "/equipment_types/head",
          combatStats: {}
        }
      },
      "/items/cheese_brush": {
        equipmentDetail: {
          type: "/equipment_types/milking_tool",
          noncombatStats: { milkingSpeed: 0.2 }
        }
      }
    },
    abilityDetailMap: {
      "/abilities/fireball": { defaultCombatTriggers: [] },
      "/abilities/cleave": { defaultCombatTriggers: [] }
    }
  };

  const state = {
    character: { id: 1001 },
    characterLabyrinth: { startedAt: "2026-11-24T00:00:00Z", currentFloor: 1, roomData: [[room]] },
    characterSetting: { labyrinthLoadoutShadowArcher: 1 },
    characterSkillMap: new Map([
      ["/skills/stamina", { level: 90 }],
      ["/skills/intelligence", { level: 95 }],
      ["/skills/attack", { level: 90 }],
      ["/skills/melee", { level: 90 }],
      ["/skills/defense", { level: 90 }],
      ["/skills/ranged", { level: 90 }],
      ["/skills/magic", { level: 90 }]
    ]),
    characterItemMap: new Map([
      [
        "1001::/item_locations/inventory::/items/old_sword::5",
        {
          itemLocationHrid: "/item_locations/inventory",
          itemHrid: "/items/old_sword",
          enhancementLevel: 5,
          count: 1
        }
      ],
      [
        "1001::/item_locations/inventory::/items/generic_bow::12",
        {
          itemLocationHrid: "/item_locations/inventory",
          itemHrid: "/items/generic_bow",
          enhancementLevel: 12,
          count: 1
        }
      ],
      [
        "1001::/item_locations/main_hand::/items/current_staff::9",
        {
          itemLocationHrid: "/item_locations/main_hand",
          itemHrid: "/items/current_staff",
          enhancementLevel: 9,
          count: 1
        }
      ]
    ]),
    characterItemByLocationMap: new Map([
      [
        "/item_locations/main_hand",
        {
          itemLocationHrid: "/item_locations/main_hand",
          itemHrid: "/items/current_staff",
          enhancementLevel: 9,
          count: 1
        }
      ],
      [
        "/item_locations/milking_tool",
        {
          itemLocationHrid: "/item_locations/milking_tool",
          itemHrid: "/items/cheese_brush",
          enhancementLevel: 8,
          count: 1
        }
      ],
      [
        "/item_locations/inventory",
        {
          itemLocationHrid: "/item_locations/inventory",
          itemHrid: "/items/inventory_decoy",
          enhancementLevel: 15,
          count: 1
        }
      ]
    ]),
    characterAbilityMap: new Map([
      ["/abilities/cleave", { abilityHrid: "/abilities/cleave", level: 40, slotNumber: 0 }],
      ["/abilities/fireball", { abilityHrid: "/abilities/fireball", level: 55, slotNumber: 2 }]
    ]),
    abilityCombatTriggersDict: {
      "/abilities/fireball": [
        {
          dependencyHrid: "/combat_trigger_dependencies/self",
          conditionHrid: "/combat_trigger_conditions/current_mp",
          comparatorHrid: "/combat_trigger_comparators/greater_than_equal",
          value: 10
        }
      ]
    },
    characterLoadoutDict: {
      1: {
        id: 1,
        name: "旧战斗配装",
        actionTypeHrid: "/action_types/combat",
        useExactEnhancement: true,
        wearableMap: {
          "/item_locations/main_hand": "1001::/item_locations/main_hand::/items/old_sword::5"
        },
        abilityMap: { 1: "/abilities/cleave" },
        abilityCombatTriggersMap: {}
      },
      2: {
        id: 2,
        name: "新通用配装",
        actionTypeHrid: "",
        useExactEnhancement: false,
        wearableMap: {
          "/item_locations/two_hand": "1001::/item_locations/two_hand::/items/generic_bow::4",
          "/item_locations/milking_tool": "1001::/item_locations/milking_tool::/items/cheese_brush::8"
        },
        abilityMap: {}
      }
    }
  };

  // 1. 初始使用专属战斗配装
  ctx.getGameState = () => state;
  let built = ctx.buildCombatPlayerDtoForRoom(state, initClientData, room, ctx.buildMaxEnhancementByItem(state));
  assert.equal(built.loadoutInfo.source, "room");
  assert.equal(built.loadoutInfo.loadoutId, 1);
  assert.equal(built.playerDto.equipment["/equipment_types/main_hand"].hrid, "/items/old_sword");
  assert.equal(built.playerDto.abilities[0].hrid, "/abilities/cleave");

  // 2. 切换为“所有技能”通用配装（actionTypeHrid === ""）：不再静默回退旧配装，且沿用当前已装备技能与全局触发器
  state.characterSetting.labyrinthLoadoutShadowArcher = 2;
  built = ctx.buildCombatPlayerDtoForRoom(state, initClientData, room, ctx.buildMaxEnhancementByItem(state));
  assert.equal(built.loadoutInfo.source, "room");
  assert.equal(built.loadoutInfo.loadoutId, 2);
  assert.deepEqual(structuredClone(built.playerDto.equipment), {
    "/equipment_types/two_hand": { hrid: "/items/generic_bow", enhancementLevel: 12 }
  });
  assert.equal(built.playerDto.abilities[0], null);
  assert.equal(built.playerDto.abilities[1].hrid, "/abilities/fireball");
  assert.equal(built.playerDto.abilities[1].level, 55);
  assert.equal(built.playerDto.abilities[1].triggers.length, 1);
  assert.deepEqual(structuredClone(ctx.getLoadoutWeaponCombatMetaForRoom(state, initClientData, room)), {
    styleHrid: "/combat_styles/ranged",
    damageTypeHrid: "/damage_types/physical"
  });

  // 3. 切换为“无配装”（0）：使用角色当前穿戴装备与技能，忽略背包和生活工具；更换当前穿戴后签名与配置同步更新
  state.characterSetting.labyrinthLoadoutShadowArcher = 0;
  const sigBeforeSwap = ctx.calculationSignature(state);
  built = ctx.buildCombatPlayerDtoForRoom(state, initClientData, room, ctx.buildMaxEnhancementByItem(state));
  assert.equal(built.loadoutInfo.source, "current");
  assert.equal(built.loadoutInfo.loadoutId, 0);
  assert.deepEqual(structuredClone(built.playerDto.equipment), {
    "/equipment_types/main_hand": { hrid: "/items/current_staff", enhancementLevel: 9 }
  });
  assert.equal(built.playerDto.abilities[1].hrid, "/abilities/fireball");
  assert.deepEqual(structuredClone(ctx.getLoadoutWeaponCombatMetaForRoom(state, initClientData, room)), {
    styleHrid: "/combat_styles/magic",
    damageTypeHrid: "/damage_types/fire"
  });

  state.characterItemByLocationMap.set("/item_locations/main_hand", {
    itemLocationHrid: "/item_locations/main_hand",
    itemHrid: "/items/upgraded_staff",
    enhancementLevel: 14,
    count: 1
  });
  const sigAfterSwap = ctx.calculationSignature(state);
  assert.notEqual(sigAfterSwap, sigBeforeSwap);
  built = ctx.buildCombatPlayerDtoForRoom(state, initClientData, room, ctx.buildMaxEnhancementByItem(state));
  assert.deepEqual(structuredClone(built.playerDto.equipment), {
    "/equipment_types/main_hand": { hrid: "/items/upgraded_staff", enhancementLevel: 14 }
  });
  assert.deepEqual(structuredClone(ctx.getLoadoutWeaponCombatMetaForRoom(state, initClientData, room)), {
    styleHrid: "/combat_styles/magic",
    damageTypeHrid: "/damage_types/water"
  });

  // 4. 最小化离线状态不含当前穿戴映射时，保持原有回退逻辑
  const minimalState = {
    characterSetting: {},
    characterSkillMap: state.characterSkillMap,
    characterLoadoutDict: { 1: state.characterLoadoutDict[1] }
  };
  const fallbackBuilt = ctx.buildCombatPlayerDtoForRoom(
    minimalState,
    initClientData,
    room,
    ctx.buildMaxEnhancementByItem(minimalState)
  );
  assert.equal(fallbackBuilt.loadoutInfo.source, "fallback-any");
  assert.equal(fallbackBuilt.loadoutInfo.loadoutId, 1);
});

test("战斗预计通关耗时计入每场入场时间，且有效战斗等级按官方口径向下取整", async () => {
  const { ctx, sandbox } = await fixture();
  const res = sandbox.MwiLabyrinthCombatStats.toWorkerResult(
    { trials: 100, successes: 50, failedByDeath: 50, failedByTimeout: 0, totalSpentSeconds: 5000 },
    { entrySeconds: 1 }
  );
  assert.equal(res.expectedSecondsPerClear, (5000 + 100) / 50);
  assert.equal(ctx.getAutomationCombatBaseLevel({ combatUnit: { combatDetails: { combatLevel: 120.7 } } }), 120);
  assert.equal(
    ctx.getAutomationCombatBaseLevel({
      characterSkillMap: {
        "/skills/stamina": { level: 100 },
        "/skills/intelligence": { level: 90 },
        "/skills/attack": { level: 100 },
        "/skills/defense": { level: 100 },
        "/skills/melee": { level: 110 },
        "/skills/ranged": { level: 50 },
        "/skills/magic": { level: 50 }
      }
    }),
    Math.floor(0.1 * (100 + 90 + 100 + 100 + 110) + 0.5 * 110)
  );
});

test("实时重开建议默认常开（忽略旧关闭存储），支持WS廉价预过滤、时钟锚定、停更/hrid校验与战斗房平铺卡片", async () => {
  const { ctx, sandbox, store } = await fixture({ identity: "live-combat" });
  assert.equal(ctx.restartAdviceEnabled, true);
  assert.equal(ctx.getEffectiveRestartTiming(), null);
  const disabled = await fixture({ identity: "live-off", enableRestartAdvice: false });
  assert.equal(disabled.ctx.restartAdviceEnabled, false);

  // Removing the toggle must not leave users with legacy "false" storage stuck off.
  store.set("mwi-labyrinth:restart-advice-enabled:v1", "false");
  const legacy = sandbox.MwiLabyrinthCalculator.create({ start: false, identity: "live-legacy" });
  assert.equal(legacy.context.restartAdviceEnabled, true);

  let now = 1700000000000;
  sandbox.__getNow = () => now;
  vm.runInContext("Date.now = () => globalThis.__getNow()", sandbox);
  ctx.gameTravelTiming = { restart: 3, retry: 1 };
  const effective = ctx.getEffectiveRestartTiming();
  assert.deepEqual({ ...effective }, { initialTravel: 3, operationDelay: 2, restart: 5, retry: 1 });

  // Skilling restart exposes freshChance, commitSeconds, and removes torch/attempt disclaimer.
  const skillingEst = ctx.computeLabyrinthLiveSkillingEstimate({
    actionCounter: 1,
    actionTimeMs: 10000,
    successRate: 0.65,
    doubleProgressChance: 0.1,
    progressPerAction: 100,
    targetWorkValue: 1000,
    currentWorkValue: 0,
    timeoutAt: new Date(now + 110000).toISOString()
  });
  assert.ok(skillingEst.restart.freshChance > skillingEst.clearChance);
  assert.ok(skillingEst.restart.commitSeconds >= skillingEst.restart.continueSeconds);
  const skillingTitle = ctx.formatLabyrinthLiveEstimateTitle(skillingEst);
  assert.match(skillingTitle, /开局胜率/);
  assert.match(skillingTitle, /打完本场约/);
  assert.match(skillingTitle, /撤离后重新开始/);
  assert.doesNotMatch(skillingTitle, /火把|尝试次数/);

  // Skilling clock skew anchoring: local clock 35s slower than server timeoutAt still resolves exact remaining time.
  const skewedProgress = {
    type: "labyrinth_room_progress",
    actionCounter: 1,
    actionTimeMs: 10000,
    successRate: 0.65,
    doubleProgressChance: 0.1,
    progressPerAction: 100,
    targetWorkValue: 1000,
    currentWorkValue: 0,
    timeoutAt: new Date(now + 110000 + 35000).toISOString()
  };
  ctx.recordLiveSkillingPacket(skewedProgress, now);
  const skewedEst = ctx.computeLabyrinthLiveSkillingEstimate(skewedProgress);
  assert.ok(skewedEst.restart, "anchored skilling packet should survive +35s clock skew");
  assert.equal(skewedEst.restart.decision, "restart");

  // WS cheap pre-filter: battle_updated outside labyrinth never calls getGameState();
  // inside labyrinth it also avoids calling getGameState() on every battle_updated tick.
  let stateReads = 0;
  ctx.getGameState = () => {
    stateReads += 1;
    return null;
  };
  ctx.liveLabyrinthContextActive = false;
  ctx.handleLiveActionRateWsMessage(JSON.stringify({ type: "battle_updated", battleId: "b-outside" }));
  assert.equal(stateReads, 0);
  let scheduled = 0;
  const origSchedule = ctx.scheduleLiveCombatRefresh;
  ctx.scheduleLiveCombatRefresh = () => {
    scheduled += 1;
  };
  ctx.liveLabyrinthContextActive = true;
  ctx.handleLiveActionRateWsMessage(JSON.stringify({ type: "battle_updated", battleId: "b-1" }));
  assert.equal(stateReads, 0);
  assert.equal(scheduled, 1);
  ctx.scheduleLiveCombatRefresh = origSchedule;

  // Combat room real-time estimate using saved room baseline (and no fake saved-summary/estimate fallback).
  const room = {
    roomType: ctx.LABYRINTH_COMBAT_ROOM_TYPE,
    monsterHrid: "/monsters/shadow_archer",
    recommendedLevel: 95
  };
  const makeState = ({
    elapsedSec,
    monsterHp,
    playerHp = 1000,
    battleId = "b-1",
    monsterHrid = "/monsters/shadow_archer",
    roomMonsterHrid = "/monsters/shadow_archer",
    clockSkewSec = 0
  }) => ({
    character: { id: "live-combat" },
    characterLabyrinth: {
      startedAt: "2026-12-12T00:00:00Z",
      currentFloor: 10,
      pathData: JSON.stringify([{ x: 0, y: 0 }]),
      roomData: [[{ ...room, monsterHrid: roomMonsterHrid }]]
    },
    battleId,
    combatStartTime: new Date(now - (elapsedSec - clockSkewSec) * 1000).toISOString(),
    labyrinthBattleMonsters: [{ combatMonsterHrid: monsterHrid, currentHitpoints: monsterHp, maxHitpoints: 10000 }],
    combatUnitInBattle: { character: { id: "live-combat" }, currentHitpoints: playerHp, maxHitpoints: 1000 }
  });

  // Verify saved-summary / latestRoomEstimateByRoomKey are NOT fabricated into baselines.
  ctx.latestRoomEstimateByRoomKey.set("0,0", { clearChance: 0.48, expectedSeconds: 235 });
  ctx.getSavedRoomResult = () => ({ result: { clearChance: 0.48, expectedSecondsPerClear: 235 } });
  const noFake = ctx.resolveLiveCombatBaseline(makeState({ elapsedSec: 40, monsterHp: 8800 }), room, "0,0");
  assert.equal(noFake.stats, null);

  // Verify curve lookup requests minTrials >= 200 under fixed 2500 combat trials.
  const seenMinTrials = [];
  ctx.getInitClientData = () => ({ combatMonsterDetailMap: {} });
  ctx.extractCombatProfile = () => ({ profileHash: "p1", monsterHrid: room.monsterHrid });
  ctx.lookupCombatLevelSync = (_profile, _lv, minTrials) => {
    seenMinTrials.push(minTrials);
    return null;
  };
  ctx.resolveLiveCombatBaseline(makeState({ elapsedSec: 40, monsterHp: 8800 }), room, "0,0");
  assert.equal(seenMinTrials.at(-1), 200);
  ctx.lookupCombatLevelSync = null;

  const fullBaseline = {
    trials: 2500,
    successes: 1200,
    failedByDeath: 0,
    failedByTimeout: 1300,
    totalSpentSeconds: 1200 * 102 + 1300 * 120,
    minElapsedSeconds: 74,
    maxElapsedSeconds: 120,
    durationM2SecondsSquared: 2500 * 115,
    durationSuccessComomentSeconds: 1200 * (102 - 111.36)
  };
  ctx.getSavedRoomResult = () => ({
    combatPreview: { monsterHrid: room.monsterHrid, liveCombatBaseline: fullBaseline }
  });

  // Combat clock skew anchoring via new_battle: server combatStartTime is +45s off local clock.
  ctx.resetLiveRoomHealth();
  ctx.recordLiveCombatPacket(
    { type: "new_battle", battleId: "b-skew", combatStartTime: new Date(now + 45000).toISOString() },
    now
  );
  now += 5000; // 5s elapsed locally
  ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "b-skew" }, now);
  const warmup = ctx.computeLabyrinthLiveCombatEstimate(
    makeState({ elapsedSec: 5, monsterHp: 9900, battleId: "b-skew", clockSkewSec: 45 })
  );
  assert.ok(Math.abs(warmup.elapsedSeconds - 5) < 0.01);
  assert.equal(ctx.getRestartAdviceState(warmup), "warmup");
  // Combat win rate is formatted as integer %.
  assert.match(ctx.formatLabyrinthLiveEstimateText(warmup), /^ 实时约 \d+% · 开局 \d+% · 观察中$/);

  // Behind pace (40s elapsed, 88% HP left): requires 2 consecutive evaluations >= 1s apart before restart.
  now += 35000; // 40s elapsed
  ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "b-skew" }, now);
  const behind1 = ctx.computeLabyrinthLiveCombatEstimate(
    makeState({ elapsedSec: 40, monsterHp: 8800, battleId: "b-skew", clockSkewSec: 45 })
  );
  assert.equal(ctx.getRestartAdviceState(behind1), "continue");
  assert.equal(behind1.restart.confirming, true);

  now += 1000; // 41s elapsed (>= 1s later)
  ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "b-skew" }, now);
  const behind2 = ctx.computeLabyrinthLiveCombatEstimate(
    makeState({ elapsedSec: 41, monsterHp: 8800, battleId: "b-skew", clockSkewSec: 45 })
  );
  assert.equal(ctx.getRestartAdviceState(behind2), "restart");
  assert.ok(behind2.clearChance < behind2.freshChance);
  assert.match(ctx.formatLabyrinthLiveEstimateText(behind2), /实时约 \d+% · 开局 \d+% · 重开省 \d+s/);
  assert.match(ctx.formatLabyrinthLiveEstimateTitle(behind2), /打完本场约/);
  assert.doesNotMatch(ctx.formatLabyrinthLiveEstimateTitle(behind2), /火把|尝试次数/);

  // Stale battle_updated (> 3s without update): withdraws restart advice.
  now += 3500;
  const stale = ctx.computeLabyrinthLiveCombatEstimate(
    makeState({ elapsedSec: 44.5, monsterHp: 8800, battleId: "b-skew", clockSkewSec: 45 })
  );
  assert.equal(stale.dataHealth, "stale");
  assert.equal(ctx.getRestartAdviceState(stale), "stale");
  assert.equal(stale.restart, null);
  assert.match(stale.restartUnavailable, /停更/);
  assert.match(ctx.formatLabyrinthLiveEstimateText(stale), /数据停更/);

  // Resume battle_updated -> fresh again; ahead of pace continues.
  ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "b-skew" }, now);
  const ahead = ctx.computeLabyrinthLiveCombatEstimate(
    makeState({ elapsedSec: 44.5, monsterHp: 4000, battleId: "b-skew", clockSkewSec: 45 })
  );
  assert.equal(ahead.dataHealth, "fresh");
  assert.equal(ctx.getRestartAdviceState(ahead), "continue");
  assert.ok(ahead.clearChance > ahead.freshChance);
  assert.match(ctx.formatLabyrinthLiveEstimateText(ahead), /继续本场/);

  // Monster hrid mismatch -> withdraws advice and clears unreliable win rate.
  const hridMismatch = ctx.computeLabyrinthLiveCombatEstimate(
    makeState({
      elapsedSec: 45,
      monsterHp: 8800,
      battleId: "b-skew",
      monsterHrid: "/monsters/siren",
      roomMonsterHrid: "/monsters/shadow_archer"
    })
  );
  assert.equal(hridMismatch.dataHealth, "mismatch");
  assert.equal(ctx.getRestartAdviceState(hridMismatch), "mismatch");
  assert.equal(hridMismatch.restart, null);
  assert.match(hridMismatch.restartUnavailable, /不一致/);

  // BattleId mismatch against latest WS battleId -> withdraws advice.
  ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "b-newer" }, now);
  const idMismatch = ctx.computeLabyrinthLiveCombatEstimate(
    makeState({ elapsedSec: 45, monsterHp: 8800, battleId: "b-skew" })
  );
  assert.equal(idMismatch.dataHealth, "mismatch");
  assert.equal(idMismatch.restart, null);
  assert.match(idMismatch.restartUnavailable, /战斗编号/);

  // Low trials (< 200) -> low-confidence, shows win rate, suppresses restart.
  ctx.resetLiveRoomHealth();
  ctx.getSavedRoomResult = () => ({
    combatPreview: {
      monsterHrid: room.monsterHrid,
      liveCombatBaseline: {
        trials: 80,
        successes: 38,
        failedByDeath: 0,
        failedByTimeout: 42,
        totalSpentSeconds: 38 * 100 + 42 * 120,
        durationSuccessComomentSeconds: 38 * (100 - (38 * 100 + 42 * 120) / 80)
      }
    }
  });
  const lowConf = ctx.computeLabyrinthLiveCombatEstimate(
    makeState({ elapsedSec: 50, monsterHp: 9000, battleId: "b-low" })
  );
  assert.equal(ctx.getRestartAdviceState(lowConf), "low-confidence");
  assert.ok(Number.isFinite(lowConf.clearChance));
  assert.match(ctx.formatLabyrinthLiveEstimateText(lowConf), /低置信/);

  // Death-dominated room -> suppresses restart and labels "未计己方血量".
  ctx.getSavedRoomResult = () => ({
    combatPreview: {
      monsterHrid: room.monsterHrid,
      liveCombatBaseline: {
        trials: 400,
        successes: 200,
        failedByDeath: 160,
        failedByTimeout: 40,
        totalSpentSeconds: 200 * 60 + 160 * 40 + 40 * 120,
        durationSuccessComomentSeconds: 200 * (60 - 58)
      }
    }
  });
  const deathDom = ctx.computeLabyrinthLiveCombatEstimate(
    makeState({ elapsedSec: 50, monsterHp: 9000, battleId: "b-death" })
  );
  assert.equal(ctx.getRestartAdviceState(deathDom), "death-dominated");
  assert.match(ctx.formatLabyrinthLiveEstimateText(deathDom), /未计己血/);

  // Dryad room -> normal behind-pace suppressed with "怪物会回血"; timeout-certain allowed after 2 evals >= 1s.
  ctx.getSavedRoomResult = () => ({
    combatPreview: { monsterHrid: "/monsters/dryad", liveCombatBaseline: fullBaseline }
  });
  const dryadNormal = ctx.computeLabyrinthLiveCombatEstimate(
    makeState({
      elapsedSec: 50,
      monsterHp: 8400,
      battleId: "b-dryad",
      monsterHrid: "/monsters/dryad",
      roomMonsterHrid: "/monsters/dryad"
    })
  );
  assert.equal(ctx.getRestartAdviceState(dryadNormal), "dryad");
  assert.match(ctx.formatLabyrinthLiveEstimateText(dryadNormal), /怪物回血/);

  ctx.recordLiveCombatPacket(
    { type: "new_battle", battleId: "b-dryad-hopeless", combatStartTime: new Date(now - 100000).toISOString() },
    now - 100000
  );
  ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "b-dryad-hopeless" }, now);
  const dryadCertain1 = ctx.computeLabyrinthLiveCombatEstimate(
    makeState({
      elapsedSec: 100,
      monsterHp: 9600,
      battleId: "b-dryad-hopeless",
      monsterHrid: "/monsters/dryad",
      roomMonsterHrid: "/monsters/dryad"
    })
  );
  assert.equal(ctx.getRestartAdviceState(dryadCertain1), "continue");
  now += 1000;
  ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "b-dryad-hopeless" }, now);
  const dryadCertain2 = ctx.computeLabyrinthLiveCombatEstimate(
    makeState({
      elapsedSec: 101,
      monsterHp: 9600,
      battleId: "b-dryad-hopeless",
      monsterHrid: "/monsters/dryad",
      roomMonsterHrid: "/monsters/dryad"
    })
  );
  assert.equal(ctx.getRestartAdviceState(dryadCertain2), "restart");
  assert.match(ctx.formatLabyrinthLiveEstimateTitle(dryadCertain2), /超时必败/);
  assert.match(ctx.formatLabyrinthLiveEstimateTitle(dryadCertain2), /怪物会回血/);

  // Missing travel timing: still computes live win rate, suppresses restart advice.
  ctx.resetLiveRoomHealth();
  ctx.gameTravelTiming = null;
  ctx.getSavedRoomResult = () => ({
    combatPreview: { monsterHrid: room.monsterHrid, liveCombatBaseline: fullBaseline }
  });
  const noTiming = ctx.computeLabyrinthLiveCombatEstimate(
    makeState({ elapsedSec: 40, monsterHp: 8800, battleId: "b-notiming" })
  );
  assert.ok(Number.isFinite(noTiming.clearChance));
  assert.equal(noTiming.restart, null);
  assert.match(noTiming.restartUnavailable, /移动耗时/);
});

test("配装包含库存缺失装备时不更换该槽位：战斗与生活均沿用当前穿戴，补齐装备后签名与计算同步更新", async () => {
  const { ctx } = await fixture();
  const combatRoom = {
    roomType: ctx.LABYRINTH_COMBAT_ROOM_TYPE,
    monsterHrid: "/monsters/shadow_archer",
    recommendedLevel: 120
  };
  const skillingRoom = {
    roomType: ctx.LABYRINTH_SKILLING_ROOM_TYPE,
    skillHrid: "/skills/milking",
    recommendedLevel: 120
  };
  const initClientData = {
    enhancementLevelTotalBonusMultiplierTable: { 0: 0, 5: 5, 6: 6, 8: 8, 10: 10, 12: 12 },
    itemDetailMap: {
      "/items/new_helm": {
        equipmentDetail: {
          type: "/equipment_types/head",
          combatStats: {},
          noncombatStats: { milkingSpeed: 0.25 },
          noncombatEnhancementBonuses: { milkingSpeed: 0.02 }
        }
      },
      "/items/old_helm": {
        equipmentDetail: {
          type: "/equipment_types/head",
          combatStats: {},
          noncombatStats: { milkingSpeed: 0.05 },
          noncombatEnhancementBonuses: { milkingSpeed: 0.01 }
        }
      },
      "/items/new_body": { equipmentDetail: { type: "/equipment_types/body", combatStats: {} } },
      "/items/old_body": { equipmentDetail: { type: "/equipment_types/body", combatStats: {} } },
      "/items/new_bow": {
        equipmentDetail: {
          type: "/equipment_types/two_hand",
          combatStats: { combatStyleHrids: ["/combat_styles/ranged"], damageType: "/damage_types/physical" }
        }
      },
      "/items/cur_staff": {
        equipmentDetail: {
          type: "/equipment_types/main_hand",
          combatStats: { combatStyleHrids: ["/combat_styles/magic"], damageType: "/damage_types/fire" }
        }
      },
      "/items/cur_shield": { equipmentDetail: { type: "/equipment_types/off_hand", combatStats: {} } },
      "/items/new_sword": {
        equipmentDetail: {
          type: "/equipment_types/main_hand",
          combatStats: { combatStyleHrids: ["/combat_styles/slash"], damageType: "/damage_types/physical" }
        }
      },
      "/items/new_shield": { equipmentDetail: { type: "/equipment_types/off_hand", combatStats: {} } },
      "/items/cur_twohand": {
        equipmentDetail: {
          type: "/equipment_types/two_hand",
          combatStats: { combatStyleHrids: ["/combat_styles/smash"], damageType: "/damage_types/physical" }
        }
      },
      "/items/new_brush": {
        equipmentDetail: {
          type: "/equipment_types/milking_tool",
          noncombatStats: { milkingEfficiency: 0.3 },
          noncombatEnhancementBonuses: { milkingEfficiency: 0.03 }
        }
      },
      "/items/old_brush": {
        equipmentDetail: {
          type: "/equipment_types/milking_tool",
          noncombatStats: { milkingEfficiency: 0.1 },
          noncombatEnhancementBonuses: { milkingEfficiency: 0.01 }
        }
      }
    },
    abilityDetailMap: {},
    labyrinthCrateDetailMap: {}
  };

  // 1. 战斗房：最高强化模式下配装有新头盔(+10)和双手弓(+10)但库存没有（含市场挂单和 count=0 干扰项）
  const state = {
    character: { id: 1001 },
    characterLabyrinth: { startedAt: "2026-12-16T00:00:00Z", currentFloor: 1, roomData: [[combatRoom, skillingRoom]] },
    characterSetting: { labyrinthLoadoutShadowArcher: 1, labyrinthLoadoutMilking: 3 },
    characterSkillMap: new Map([
      ["/skills/stamina", { level: 100 }],
      ["/skills/intelligence", { level: 100 }],
      ["/skills/attack", { level: 100 }],
      ["/skills/melee", { level: 100 }],
      ["/skills/defense", { level: 100 }],
      ["/skills/ranged", { level: 100 }],
      ["/skills/magic", { level: 100 }],
      ["/skills/milking", { level: 100 }]
    ]),
    characterItemMap: new Map([
      [
        "1001::/item_locations/head::/items/old_helm::6",
        { itemLocationHrid: "/item_locations/head", itemHrid: "/items/old_helm", enhancementLevel: 6, count: 1 }
      ],
      [
        "1001::/item_locations/main_hand::/items/cur_staff::8",
        { itemLocationHrid: "/item_locations/main_hand", itemHrid: "/items/cur_staff", enhancementLevel: 8, count: 1 }
      ],
      [
        "1001::/item_locations/off_hand::/items/cur_shield::8",
        { itemLocationHrid: "/item_locations/off_hand", itemHrid: "/items/cur_shield", enhancementLevel: 8, count: 1 }
      ],
      [
        "1001::/item_locations/inventory::/items/new_helm::10",
        { itemLocationHrid: "/item_locations/inventory", itemHrid: "/items/new_helm", enhancementLevel: 10, count: 0 }
      ],
      [
        "1001::/item_locations/market::/items/new_bow::10",
        { itemLocationHrid: "/item_locations/market", itemHrid: "/items/new_bow", enhancementLevel: 10, count: 1 }
      ],
      [
        "1001::/item_locations/milking_tool::/items/old_brush::5",
        {
          itemLocationHrid: "/item_locations/milking_tool",
          itemHrid: "/items/old_brush",
          enhancementLevel: 5,
          count: 1
        }
      ]
    ]),
    characterItemByLocationMap: new Map([
      [
        "/item_locations/head",
        { itemLocationHrid: "/item_locations/head", itemHrid: "/items/old_helm", enhancementLevel: 6, count: 1 }
      ],
      [
        "/item_locations/main_hand",
        { itemLocationHrid: "/item_locations/main_hand", itemHrid: "/items/cur_staff", enhancementLevel: 8, count: 1 }
      ],
      [
        "/item_locations/off_hand",
        { itemLocationHrid: "/item_locations/off_hand", itemHrid: "/items/cur_shield", enhancementLevel: 8, count: 1 }
      ],
      [
        "/item_locations/milking_tool",
        {
          itemLocationHrid: "/item_locations/milking_tool",
          itemHrid: "/items/old_brush",
          enhancementLevel: 5,
          count: 1
        }
      ]
    ]),
    characterLoadoutDict: {
      1: {
        id: 1,
        name: "战斗最高强化",
        actionTypeHrid: "/action_types/combat",
        useExactEnhancement: false,
        wearableMap: {
          "/item_locations/head": "1001::/item_locations/head::/items/new_helm::10",
          "/item_locations/body": "1001::/item_locations/body::/items/new_body::10",
          "/item_locations/two_hand": "1001::/item_locations/two_hand::/items/new_bow::10"
        },
        abilityMap: {}
      },
      2: {
        id: 2,
        name: "战斗精确强化",
        actionTypeHrid: "/action_types/combat",
        useExactEnhancement: true,
        wearableMap: {
          "/item_locations/body": "1001::/item_locations/body::/items/new_body::10",
          "/item_locations/main_hand": "1001::/item_locations/main_hand::/items/new_sword::8",
          "/item_locations/off_hand": "1001::/item_locations/off_hand::/items/new_shield::8"
        },
        abilityMap: {}
      },
      3: {
        id: 3,
        name: "生活挤奶",
        actionTypeHrid: "/action_types/milking",
        useExactEnhancement: false,
        wearableMap: {
          "/item_locations/head": "1001::/item_locations/head::/items/new_helm::10",
          "/item_locations/milking_tool": "1001::/item_locations/milking_tool::/items/new_brush::10"
        }
      }
    }
  };
  ctx.getGameState = () => state;

  // 缺件时：头盔保留旧头盔(+6)，胸甲原本为空所以仍为空，双手弓缺失故保持当前主手+副手
  const sigMissing = ctx.calculationSignature(state);
  const profileMissing = ctx.extractCombatProfile(
    state,
    initClientData,
    combatRoom.monsterHrid,
    ctx.buildMaxEnhancementByItem(state)
  );
  assert.deepEqual(structuredClone(profileMissing.playerDto.equipment), {
    "/equipment_types/head": { hrid: "/items/old_helm", enhancementLevel: 6 },
    "/equipment_types/main_hand": { hrid: "/items/cur_staff", enhancementLevel: 8 },
    "/equipment_types/off_hand": { hrid: "/items/cur_shield", enhancementLevel: 8 }
  });
  assert.deepEqual(structuredClone(ctx.getLoadoutWeaponCombatMetaForRoom(state, initClientData, combatRoom)), {
    styleHrid: "/combat_styles/magic",
    damageTypeHrid: "/damage_types/fire"
  });

  // 生活房缺件时：沿用旧头盔(+6)与旧挤奶刷(+5)，不计入缺失的新头盔与新刷子
  const skillingBefore = ctx.computeRoomClearChance(
    state,
    initClientData,
    skillingRoom,
    ctx.buildMaxEnhancementByItem(state)
  );
  const totalsBefore = ctx.buildLoadoutNoncombatStatTotals(
    state,
    initClientData,
    state.characterLoadoutDict[3],
    ctx.buildMaxEnhancementByItem(state),
    "/action_types/milking"
  );
  assert.ok(Math.abs(totalsBefore.milkingSpeed - (0.05 + 0.01 * 6)) < 1e-9);
  assert.ok(Math.abs(totalsBefore.milkingEfficiency - (0.1 + 0.01 * 5)) < 1e-9);

  // 重新弄出同强化等级(+10)的新头盔、新双手弓和新刷子：签名、配置指纹、穿戴装备和生活胜率全部真实变化
  state.characterItemMap = new Map(state.characterItemMap);
  state.characterItemMap.set("1001::/item_locations/inventory::/items/new_helm::10", {
    itemLocationHrid: "/item_locations/inventory",
    itemHrid: "/items/new_helm",
    enhancementLevel: 10,
    count: 1
  });
  state.characterItemMap.set("1001::/item_locations/inventory::/items/new_bow::10", {
    itemLocationHrid: "/item_locations/inventory",
    itemHrid: "/items/new_bow",
    enhancementLevel: 10,
    count: 1
  });
  state.characterItemMap.set("1001::/item_locations/inventory::/items/new_brush::10", {
    itemLocationHrid: "/item_locations/inventory",
    itemHrid: "/items/new_brush",
    enhancementLevel: 10,
    count: 1
  });

  const sigOwned = ctx.calculationSignature(state);
  assert.notEqual(sigOwned, sigMissing);
  const profileOwned = ctx.extractCombatProfile(
    state,
    initClientData,
    combatRoom.monsterHrid,
    ctx.buildMaxEnhancementByItem(state)
  );
  assert.notEqual(profileOwned.profileHash, profileMissing.profileHash);
  assert.deepEqual(structuredClone(profileOwned.playerDto.equipment), {
    "/equipment_types/head": { hrid: "/items/new_helm", enhancementLevel: 10 },
    "/equipment_types/two_hand": { hrid: "/items/new_bow", enhancementLevel: 10 }
  });
  assert.deepEqual(structuredClone(ctx.getLoadoutWeaponCombatMetaForRoom(state, initClientData, combatRoom)), {
    styleHrid: "/combat_styles/ranged",
    damageTypeHrid: "/damage_types/physical"
  });
  const skillingAfter = ctx.computeRoomClearChance(
    state,
    initClientData,
    skillingRoom,
    ctx.buildMaxEnhancementByItem(state)
  );
  assert.ok(skillingAfter.clearChance > skillingBefore.clearChance);
  assert.notEqual(skillingAfter.skillingPreview.profileKey, skillingBefore.skillingPreview.profileKey);

  // 2. 精确强化模式：背包只有 +12 的新胸甲（缺少精确 +10）时仍视为缺件，当前胸甲保持旧胸甲(+5)；补齐精确 +10 后才更换且签名变化
  state.characterSetting.labyrinthLoadoutShadowArcher = 2;
  state.characterItemByLocationMap = new Map([
    [
      "/item_locations/body",
      { itemLocationHrid: "/item_locations/body", itemHrid: "/items/old_body", enhancementLevel: 5, count: 1 }
    ],
    [
      "/item_locations/two_hand",
      { itemLocationHrid: "/item_locations/two_hand", itemHrid: "/items/cur_twohand", enhancementLevel: 6, count: 1 }
    ]
  ]);
  state.characterItemMap = new Map([
    [
      "1001::/item_locations/body::/items/old_body::5",
      { itemLocationHrid: "/item_locations/body", itemHrid: "/items/old_body", enhancementLevel: 5, count: 1 }
    ],
    [
      "1001::/item_locations/two_hand::/items/cur_twohand::6",
      { itemLocationHrid: "/item_locations/two_hand", itemHrid: "/items/cur_twohand", enhancementLevel: 6, count: 1 }
    ],
    [
      "1001::/item_locations/inventory::/items/new_body::12",
      { itemLocationHrid: "/item_locations/inventory", itemHrid: "/items/new_body", enhancementLevel: 12, count: 1 }
    ]
  ]);
  const sigExactMissing = ctx.calculationSignature(state);
  let exactBuilt = ctx.buildCombatPlayerDtoForRoom(
    state,
    initClientData,
    combatRoom,
    ctx.buildMaxEnhancementByItem(state)
  );
  // 主副手均缺失，原双手武器不被顶掉；胸甲缺少精确 +10，保持旧胸甲 +5
  assert.deepEqual(structuredClone(exactBuilt.playerDto.equipment), {
    "/equipment_types/body": { hrid: "/items/old_body", enhancementLevel: 5 },
    "/equipment_types/two_hand": { hrid: "/items/cur_twohand", enhancementLevel: 6 }
  });

  // 新增精确 +10 胸甲（虽低于已有 +12）及精确 +8 盾牌（顶掉原双手武器，主手剑仍缺失故留空）
  state.characterItemMap = new Map(state.characterItemMap);
  state.characterItemMap.set("1001::/item_locations/inventory::/items/new_body::10", {
    itemLocationHrid: "/item_locations/inventory",
    itemHrid: "/items/new_body",
    enhancementLevel: 10,
    count: 1
  });
  state.characterItemMap.set("1001::/item_locations/inventory::/items/new_shield::8", {
    itemLocationHrid: "/item_locations/inventory",
    itemHrid: "/items/new_shield",
    enhancementLevel: 8,
    count: 1
  });
  const sigExactOwned = ctx.calculationSignature(state);
  assert.notEqual(sigExactOwned, sigExactMissing);
  exactBuilt = ctx.buildCombatPlayerDtoForRoom(state, initClientData, combatRoom, ctx.buildMaxEnhancementByItem(state));
  assert.deepEqual(structuredClone(exactBuilt.playerDto.equipment), {
    "/equipment_types/body": { hrid: "/items/new_body", enhancementLevel: 10 },
    "/equipment_types/off_hand": { hrid: "/items/new_shield", enhancementLevel: 8 }
  });
});

test("实时重开建议防闪烁：生活房WS抖动/读条中段/滞后state与战斗房空state.battleId均保持稳定", async () => {
  const { ctx, sandbox } = await fixture({ identity: "anti-flicker", enableRestartAdvice: true });
  let now = 1700000000000;
  sandbox.__getNow = () => now;
  vm.runInContext("Date.now = () => globalThis.__getNow()", sandbox);
  ctx.gameTravelTiming = { restart: 3, retry: 1 };

  // 1) Skilling: 350ms client clock skew (in the old 250ms..500ms deadzone) is anchored immediately on WS receipt.
  const baseTimeoutIso = new Date(now + 90000 + 350).toISOString();
  const skillingPacket = {
    type: "labyrinth_room_progress",
    actionCounter: 10,
    actionTimeMs: 3000,
    successRate: 0.55,
    doubleProgressChance: 0.1,
    progressPerAction: 100,
    targetWorkValue: 2000,
    currentWorkValue: 200,
    timeoutAt: baseTimeoutIso
  };
  ctx.recordLiveSkillingPacket(skillingPacket, now);
  const atStart = ctx.computeLabyrinthLiveSkillingEstimate(skillingPacket);
  assert.ok(atStart?.restart, "350ms skewed packet should be anchored and evaluated");
  assert.equal(ctx.getRestartAdviceState(atStart), "restart");

  // Mid-action (2s into 3s action): saving dips slightly below 0 (-0.32s >= -1.2s) while commitSaving > 14s -> stays restart.
  now += 2000;
  const midAction = ctx.computeLabyrinthLiveSkillingEstimate(skillingPacket);
  assert.equal(ctx.getRestartAdviceState(midAction), "restart");
  assert.equal(midAction.restart.latched, true);

  // Brief WS jitter after action due (3.5s elapsed -> wait = -0.5s within grace): does NOT flicker to unavailable.
  now += 1500;
  const jitter = ctx.computeLabyrinthLiveSkillingEstimate(skillingPacket);
  assert.ok(jitter?.restart, "brief WS jitter should stay evaluated instead of flashing unavailable");
  assert.equal(ctx.getRestartAdviceState(jitter), "restart");

  // Overdue beyond jitter grace (5s elapsed -> wait = -2.0s): withdraws safely to unavailable.
  now += 1500;
  const overdue = ctx.computeLabyrinthLiveSkillingEstimate(skillingPacket);
  assert.equal(overdue.restart, null);
  assert.equal(ctx.getRestartAdviceState(overdue), "unavailable");

  // 2) WS advances to actionCounter=11 before React state commits: stale state (counter=10) must not roll back or zero wait.
  sandbox.document = { getElementById: () => null, querySelector: () => null };
  ctx.getGameState = () => null;
  ctx.upsertLiveActionRateDisplay = () => true;
  ctx.syncLiveRoomPanelCard = () => {};
  const nextPacket = { ...skillingPacket, actionCounter: 11, currentWorkValue: 200 };
  ctx.recordLiveSkillingPacket(nextPacket, now);
  ctx.refreshLiveActionRateDisplay(null, nextPacket);
  const staleStateRemaining = ctx.getAnchoredSkillingRemainingSeconds(skillingPacket, now);
  assert.ok(Math.abs(staleStateRemaining - 90) < 0.05);
  ctx.refreshLiveActionRateDisplay({ labyrinthRoomProgress: skillingPacket });
  assert.equal(ctx.latestLiveRoomEstimate.actionCounter, 11);
  assert.equal(ctx.getRestartAdviceState(ctx.latestLiveRoomEstimate), "restart");

  // Once action succeeds and advances progress meaningfully (x=3), latch clears and returns to continue.
  now += 3000;
  const recoveredPacket = { ...skillingPacket, actionCounter: 12, currentWorkValue: 400 };
  ctx.recordLiveSkillingPacket(recoveredPacket, now);
  const recovered = ctx.computeLabyrinthLiveSkillingEstimate(recoveredPacket);
  assert.equal(ctx.getRestartAdviceState(recovered), "continue");

  // 3) Combat: missing state.battleId must NOT ping-pong against WS battleId or wipe restartGate/wsAnchored.
  ctx.resetLiveRoomHealth();
  const room = {
    roomType: ctx.LABYRINTH_COMBAT_ROOM_TYPE,
    monsterHrid: "/monsters/shadow_archer",
    recommendedLevel: 95
  };
  const fullBaseline = {
    trials: 2500,
    successes: 1200,
    failedByDeath: 0,
    failedByTimeout: 1300,
    totalSpentSeconds: 1200 * 102 + 1300 * 120,
    minElapsedSeconds: 74,
    maxElapsedSeconds: 120,
    durationM2SecondsSquared: 2500 * 115,
    durationSuccessComomentSeconds: 1200 * (102 - 111.36)
  };
  ctx.getSavedRoomResult = () => ({
    combatPreview: { monsterHrid: room.monsterHrid, liveCombatBaseline: fullBaseline }
  });
  const makeNoBattleIdState = (monsterHp) => ({
    character: { id: "anti-flicker" },
    characterLabyrinth: {
      startedAt: "2026-12-16T00:00:00Z",
      currentFloor: 10,
      pathData: JSON.stringify([{ x: 0, y: 0 }]),
      roomData: [[room]]
    },
    // Intentionally omit battleId and combatStartTime on React state to verify WS anchoring persists.
    labyrinthBattleMonsters: [
      { combatMonsterHrid: room.monsterHrid, currentHitpoints: monsterHp, maxHitpoints: 10000 }
    ],
    combatUnitInBattle: { character: { id: "anti-flicker" }, currentHitpoints: 950, maxHitpoints: 1000 }
  });

  const battleStartMs = now;
  ctx.recordLiveCombatPacket(
    { type: "new_battle", battleId: "ws-b-1", combatStartTime: new Date(battleStartMs).toISOString() },
    battleStartMs
  );
  // Partial labyrinth_updated without characterLabyrinth property must not disable WS pre-filter.
  ctx.liveLabyrinthContextActive = true;
  ctx.handleLiveActionRateWsMessage(JSON.stringify({ type: "labyrinth_updated", torchCount: 5 }));
  assert.equal(ctx.liveLabyrinthContextActive, true);

  now = battleStartMs + 40000;
  ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "ws-b-1" }, now);
  const c1 = ctx.computeLabyrinthLiveCombatEstimate(makeNoBattleIdState(8800));
  assert.equal(c1.wsAnchored, true);
  assert.equal(ctx.getRestartAdviceState(c1), "continue");
  assert.equal(c1.restart.confirming, true);

  // 1s later with another battle_updated carrying WS battleId -> confirms restart instead of resetting gate!
  now += 1000;
  ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "ws-b-1" }, now);
  const c2 = ctx.computeLabyrinthLiveCombatEstimate(makeNoBattleIdState(8800));
  assert.equal(c2.wsAnchored, true);
  assert.equal(ctx.getRestartAdviceState(c2), "restart");

  // Next battle_updated 1s later -> stays restart without flickering off!
  now += 1000;
  ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "ws-b-1" }, now);
  const c3 = ctx.computeLabyrinthLiveCombatEstimate(makeNoBattleIdState(8750));
  assert.equal(c3.wsAnchored, true);
  assert.equal(ctx.getRestartAdviceState(c3), "restart");
});

test("实时战斗基线不再锁死 250 场，且接入 WASM 续算后解除死亡主导房/树精限制并清晰展示边界说明", async () => {
  const { ctx, sandbox } = await fixture({ identity: "wasm-resume-e2e", enableRestartAdvice: true });
  let now = 1700005000000;
  sandbox.__getNow = () => now;
  vm.runInContext("Date.now = () => globalThis.__getNow()", sandbox);
  ctx.gameTravelTiming = { restart: 3, retry: 1 };

  // 1) resolveLiveCombatBaseline honors default 2500 target (no 250 cap).
  const requestedTargets = [];
  const fakeProfile = {
    profileHash: "prof-hash-1",
    playerDto: { hrid: "player1", equipment: {}, abilities: [] },
    mazeCrateItemHrids: []
  };
  ctx.getInitClientData = () => ({ abilityDetailMap: {}, combatMonsterDetailMap: {}, itemDetailMap: {} });
  ctx.extractCombatProfile = () => fakeProfile;
  ctx.lookupCombatLevelSync = () => null;
  ctx.getSavedRoomResult = () => null;
  ctx.ensureCombatLevelStats = (_profile, _level, opts) => {
    requestedTargets.push(opts.targetTrials);
    return new Promise(() => {});
  };
  const room = {
    roomType: ctx.LABYRINTH_COMBAT_ROOM_TYPE,
    monsterHrid: "/monsters/dryad",
    recommendedLevel: 88
  };
  const baseState = {
    character: { id: "wasm-resume-e2e" },
    characterLabyrinth: {
      startedAt: "2026-12-20T00:00:00Z",
      currentFloor: 12,
      pathData: JSON.stringify([{ x: 0, y: 0 }]),
      roomData: [[room]]
    },
    battleId: "b-resume-1",
    combatStartTime: new Date(now).toISOString(),
    labyrinthBattleMonsters: [{ combatMonsterHrid: "/monsters/dryad", currentHitpoints: 3200, maxHitpoints: 4400 }],
    combatUnitInBattle: {
      character: { id: "wasm-resume-e2e" },
      currentHitpoints: 200,
      maxHitpoints: 1000,
      currentManapoints: 150,
      maxManapoints: 600
    }
  };
  const loadingRes = ctx.resolveLiveCombatBaseline(baseState, room, "0,0");
  assert.equal(loadingRes.loading, true);
  assert.deepEqual(requestedTargets, [2500]);

  // 2) Full WASM resume E2E on a Dryad + death-dominated room: unlocks restart & shows honest boundary note.
  const deathDryadBaseline = {
    trials: 400,
    successes: 220,
    failedByDeath: 140,
    failedByTimeout: 40,
    totalSpentSeconds: 220 * 55 + 140 * 40 + 40 * 120,
    minElapsedSeconds: 25,
    maxElapsedSeconds: 120,
    durationM2SecondsSquared: 400 * 300,
    durationSuccessComomentSeconds: 220 * (55 - (220 * 55 + 140 * 40 + 40 * 120) / 400)
  };
  ctx.lookupCombatLevelSync = () => deathDryadBaseline;
  const resumeCalls = [];
  ctx.simulateLiveCombatResumeWithWorker = async (params) => {
    resumeCalls.push(params);
    return {
      trials: params.trials,
      completedTrials: params.trials,
      successes: Math.round(params.trials * 0.08),
      failedByDeath: Math.round(params.trials * 0.82),
      failedByTimeout: Math.round(params.trials * 0.1),
      clearChance: 0.08,
      deathRate: 0.82,
      timeoutRate: 0.1,
      elapsedSeconds: params.resumeState.elapsedSeconds,
      meanRemainingSpentSeconds: 26,
      meanWinRemainingSeconds: 38,
      remainingM2SecondsSquared: params.trials * 20
    };
  };
  ctx.upsertLiveActionRateDisplay = () => true;
  ctx.syncLiveRoomPanelCard = () => {};
  ctx.getGameState = () => baseState;

  ctx.recordLiveCombatPacket(
    {
      type: "new_battle",
      battleId: "b-resume-1",
      combatStartTime: new Date(now).toISOString(),
      players: [baseState.combatUnitInBattle],
      monsters: baseState.labyrinthBattleMonsters
    },
    now
  );

  // Advance to 30s into fight -> triggers immediate first WASM resume solve.
  now += 30000;
  ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "b-resume-1" }, now);
  const firstFrame = ctx.computeLabyrinthLiveCombatEstimate(baseState);
  assert.equal(firstFrame.engineMode, "analytic-fallback");
  assert.equal(resumeCalls.length, 1);
  assert.equal(resumeCalls[0].trials, 4000);
  assert.equal(resumeCalls[0].resumeState.trackingCompleteness, "full");

  // Wait microtasks for WASM resume result to land -> 1st WASM eval enters confirming.
  await new Promise((r) => {
    setTimeout(r, 10);
  });
  const w1 = ctx.computeLabyrinthLiveCombatEstimate(baseState);
  assert.equal(w1.engineMode, "wasm-resume");
  assert.equal(w1.trackingCompleteness, "full");
  assert.equal(w1.restart.confirming, true);
  assert.equal(ctx.getRestartAdviceState(w1), "continue");

  // 1s later -> 2nd WASM eval confirms restart on death-dominated Dryad room!
  now += 1000;
  ctx.recordLiveCombatPacket({ type: "battle_updated", battleId: "b-resume-1" }, now);
  const w2 = ctx.computeLabyrinthLiveCombatEstimate(baseState);
  assert.equal(w2.engineMode, "wasm-resume");
  assert.equal(ctx.getRestartAdviceState(w2), "restart");
  assert.ok(w2.restart.saving > 5);

  const headerText = ctx.formatLabyrinthLiveEstimateText(w2);
  assert.ok(headerText.includes("实时 8%") && headerText.includes("重开省 "), headerText);
  const tooltipText = ctx.formatLabyrinthLiveEstimateTitle(w2);
  assert.ok(tooltipText.includes("WASM 续算 4000 场"), tooltipText);
  assert.ok(tooltipText.includes("开局全程追踪"), tooltipText);
  assert.ok(tooltipText.includes("角色蓝量 25%"), tooltipText);
  assert.ok(tooltipText.includes("阵亡 82%"), tooltipText);
  assert.ok(tooltipText.includes("battle_updated"), tooltipText);

  // Stale (>3s) withdraws restart advice even when WASM resume result exists.
  now += 3500;
  const stale = ctx.computeLabyrinthLiveCombatEstimate(baseState);
  assert.equal(stale.dataHealth, "stale");
  assert.equal(stale.restart, null);
  assert.equal(ctx.getRestartAdviceState(stale), "stale");

  // Monster mismatch withdraws restart advice cleanly.
  now += 100;
  const mismatch = ctx.computeLabyrinthLiveCombatEstimate({
    ...baseState,
    labyrinthBattleMonsters: [{ combatMonsterHrid: "/monsters/cyclops", currentHitpoints: 3000, maxHitpoints: 4400 }]
  });
  assert.equal(mismatch.dataHealth, "mismatch");
  assert.equal(mismatch.restart, null);
});
