const test = require("node:test");
const assert = require("node:assert/strict");
const { createAutomationSolver } = require("../src/features/automation-solver.js");
const { createCombatRunner } = require("../src/engine/combat-runner.js");
const { LABYRINTH_COMBAT_ROOM_TYPE } = require("../src/core/config.js");

const flush = () =>
  new Promise((resolve) => {
    setImmediate(resolve);
  });

function createSolverFixture(count = 8) {
  const entries = Array.from({ length: count }, (_, id) => ({
    key: `m${id}`,
    isCombat: true,
    monsterHrid: `/monsters/m${id}`
  }));
  const state = {
    character: { id: "char-floor-1", combatLevel: 100 },
    characterLabyrinth: {
      currentFloor: 3,
      roomData: [
        entries.map((e) => ({ roomType: LABYRINTH_COMBAT_ROOM_TYPE, monsterHrid: e.monsterHrid, recommendedLevel: 99 }))
      ]
    },
    characterSetting: {}
  };
  const saved = new Map();
  const statuses = [];
  const pending = [];
  let identity = "char-floor-1";
  let inputRev = 0;

  const solver = createAutomationSolver({
    getGameState: () => state,
    getInitClientData: () => ({ combatMonsterDetailMap: {} }),
    getIdentity: () => identity,
    getInputRevision: () => inputRev,
    getCombatParallelism: () => 4,
    getActiveWorkerCount: () => 4,
    yieldControl: async () => {},
    evaluateSkillingRoom: () => null,
    evaluateCombatRoom: ({ room, trials, parallel }) => {
      assert.equal(parallel, true);
      assert.equal(trials, 2500);
      const id = Number(room.monsterHrid.slice("/monsters/m".length));
      return new Promise((resolve, reject) => {
        pending.push({
          id,
          key: `m${id}`,
          reject,
          resolve() {
            resolve({
              clearChance: id / 10,
              expectedSecondsPerClear: 60 + id,
              combatMeta: { failureReason: "" }
            });
          }
        });
      });
    }
  });

  return {
    solver,
    entries,
    saved,
    statuses,
    pending,
    setIdentity: (next) => {
      identity = next;
    },
    bumpInput: () => {
      inputRev += 1;
    },
    run: () =>
      solver.runEstimate({
        entries,
        combatTrials: 2500,
        onRowResult: (entry, record) => saved.set(entry.key, structuredClone(record)),
        onStatus: (status) => statuses.push(status)
      })
  };
}

test("房间有界并行、乱序完成不串格，全部收齐后才结束", async () => {
  const f = createSolverFixture(8);
  const run = f.run();
  assert.equal(f.pending.length, 4);
  f.pending[2].resolve();
  await flush();
  assert.equal(f.saved.get("m2").clearChance, 0.2);
  assert.equal(f.pending.length, 5);
  assert.equal(f.solver.isRunning(), true);
  for (let i = 0; i < 8; i++) {
    if (i !== 2) f.pending[i].resolve();
    await flush();
  }
  const outcome = await run;
  assert.equal(outcome.started, true);
  assert.equal(outcome.cancelled, false);
  assert.equal(outcome.errorCount, 0);
  assert.equal(f.saved.size, 8);
  for (let i = 0; i < 8; i++) assert.equal(f.saved.get(`m${i}`).clearChance, i / 10);
  assert.equal(f.solver.isRunning(), false);
});

test("单个房间失败不拖停其余房间，其余结果正常保存并明确列出失败项，可重新计算", async () => {
  const f = createSolverFixture(8);
  const run = f.run();
  f.pending[0].reject(new Error("test failure"));
  await flush();
  assert.equal(f.pending.length, 5, "remaining rooms continue dispatching after a single failure");
  for (let i = 1; i < 8; i++) {
    f.pending[i].resolve();
    await flush();
  }
  const outcome = await run;
  assert.equal(outcome.errorCount, 1);
  assert.equal(f.saved.get("m0").status, "error");
  assert.match(f.saved.get("m0").message, /test failure/);
  for (let i = 1; i < 8; i++) {
    assert.equal(f.saved.get(`m${i}`).status, "ready");
    assert.equal(f.saved.get(`m${i}`).clearChance, i / 10);
  }
  assert.match(outcome.message, /1 项失败/);

  // Retry succeeds cleanly across all 8 entries
  const retry = f.run();
  for (let i = 8; i < 16; i++) {
    f.pending[i].resolve();
    await flush();
  }
  const retryOutcome = await retry;
  assert.equal(retryOutcome.errorCount, 0);
  assert.equal(f.saved.get("m0").status, "ready");
  assert.equal(f.saved.get("m0").clearChance, 0);
});

test("战斗升级收益并发执行，单项升级失败不清空基础胜率并保留其余升级结果与进度统计", async () => {
  const upgrades = [
    {
      key: "/labyrinth_upgrades/combat_damage",
      buff: "/buff_uniques/labyrinth_upgrade_combat_damage",
      level: 1,
      cost: 80
    },
    {
      key: "/labyrinth_upgrades/attack_speed",
      buff: "/buff_uniques/labyrinth_upgrade_attack_speed",
      level: 2,
      cost: 120
    },
    { key: "/labyrinth_upgrades/cast_speed", buff: "/buff_uniques/labyrinth_upgrade_cast_speed", level: 12, cost: null }
  ];
  const pendingUpgrades = [];
  let reportedTrials = 0;

  const workerPool = {
    runChunked: (params, tracker) =>
      new Promise((resolve, reject) => {
        pendingUpgrades.push({ params, tracker, resolve, reject });
      })
  };
  const runner = createCombatRunner({ curveEngine: {}, workerPool });

  const baseParams = {
    playerDto: {
      hrid: "player1",
      labyrinthUpgrades: {
        "/buff_uniques/labyrinth_upgrade_combat_damage": 1,
        "/buff_uniques/labyrinth_upgrade_attack_speed": 2,
        "/buff_uniques/labyrinth_upgrade_cast_speed": 12
      }
    },
    monsterHrid: "/monsters/shadow_archer",
    mazeDifficulty: 80,
    mazeCrateItemHrids: [],
    trials: 1000,
    seed: 88421001,
    parallel: true
  };

  const run = runner.evaluateCombatUpgradesForParams(
    baseParams,
    upgrades,
    { add: (n) => (reportedTrials += n) },
    { parallel: true, tolerateUpgradeErrors: true }
  );

  // Only the 2 non-maxed upgrades are dispatched concurrently
  assert.equal(pendingUpgrades.length, 2);
  pendingUpgrades[0].tracker.add(1000);
  pendingUpgrades[0].resolve({
    trials: 1000,
    successes: 750,
    failedByDeath: 0,
    failedByTimeout: 250,
    totalSpentSeconds: 70000,
    xp: [1000, 0, 0, 0, 0, 0, 0]
  });
  pendingUpgrades[1].tracker.add(300);
  pendingUpgrades[1].reject(new Error("升级模拟超时"));

  const outcome = await run;
  assert.equal(outcome.upgradeImpact["/labyrinth_upgrades/combat_damage"].clearChance, 0.75);
  assert.ok(outcome.upgradeImpact["/labyrinth_upgrades/combat_damage"].experiencePerHour > 0);
  assert.equal(outcome.upgradeImpact["/labyrinth_upgrades/attack_speed"].clearChance, null);
  assert.equal(outcome.upgradeImpact["/labyrinth_upgrades/cast_speed"].cost, null);
  assert.equal(outcome.failedUpgrades.length, 1);
  assert.equal(outcome.failedUpgrades[0].key, "/labyrinth_upgrades/attack_speed");
  assert.match(outcome.failedUpgrades[0].error.message, /升级模拟超时/);
  assert.equal(reportedTrials, 2000, "failed upgrade backfills remaining progress units cleanly");
});

test("取消或切换角色时不保存旧结果、不派发剩余房间", async () => {
  const f = createSolverFixture(8);
  const run = f.run();
  assert.equal(f.pending.length, 4);
  f.setIdentity("char-other");
  for (const task of f.pending) task.resolve();
  const outcome = await run;
  assert.equal(outcome.cancelled, true);
  assert.equal(f.pending.length, 4);
  assert.equal(f.saved.size, 0);
});
