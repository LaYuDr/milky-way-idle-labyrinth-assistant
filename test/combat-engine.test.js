const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const zlib = require("node:zlib");
const { webcrypto, createHash } = require("node:crypto");

const {
  MWISIM_WASM_SHA256,
  MWISIM_WORKER_GZ_BASE64,
  MWISIM_WASM_GZ_BASE64,
  MWISIM_DATA_GZ_BASE64
} = require("../src/engine/combat-assets.js");
const { createCombatWorkerPool } = require("../src/engine/combat-worker-pool.js");
const { createCurveEngine } = require("../src/engine/curve-engine.js");
const { summarizeCombatExperience, toWorkerResult } = require("../src/engine/combat-stats.js");
const { scan: scanExperience } = require("../src/engine/experience-policy.js");
const { buildCombatGameDataSubset } = require("../src/game/state-reader.js");
const { STORAGE_KEYS, LABYRINTH_COMBAT_ROOM_TYPE } = require("../src/core/config.js");

const ROOT = path.resolve(__dirname, "..");
const reference = require("./fixtures/combat-engine-reference.json");
const combatGameData = JSON.parse(fs.readFileSync(path.join(ROOT, "test/fixtures/combat-game-data.json"), "utf8"));
const embeddedAssets = JSON.parse(zlib.gunzipSync(Buffer.from(MWISIM_DATA_GZ_BASE64, "base64")).toString("utf8"));
const gameDataSubset = buildCombatGameDataSubset(combatGameData);

function createPoolFixture({
  storage,
  navigator,
  timeoutMs = 180000,
  maxRetries = 1,
  prepareAssets = null,
  gameData = combatGameData,
  rawGameData = null,
  timers = null
} = {}) {
  const state = {
    created: 0,
    runs: 0,
    batchRuns: 0,
    stopped: 0,
    silent: false,
    lastInitGameData: null,
    transform: (m) => m
  };
  let currentRaw = rawGameData ?? JSON.stringify(gameData);
  let currentGameData = gameData;
  let currentSubset = buildCombatGameDataSubset(currentGameData);

  const win = {
    crypto: webcrypto,
    localStorage: storage,
    navigator,
    performance,
    document: { hidden: false },
    setTimeout: timers ? timers.setTimeout : setTimeout,
    clearTimeout: timers ? timers.clearTimeout : clearTimeout
  };

  const stateReader = {
    getInitClientData: () => currentGameData,
    getCombatGameDataSubset: () => currentSubset,
    getCachedInitClientDataRaw: () => currentRaw
  };

  function workerFactory(workerBuffer) {
    state.created += 1;
    const workerSource = Buffer.from(workerBuffer).toString("utf8");
    const target = new EventTarget();
    target.stopped = false;
    const self = {
      postMessage(message) {
        if (target.stopped) return;
        const transformed = state.transform(structuredClone(message));
        const emitList = Array.isArray(transformed) ? transformed : [transformed];
        for (const item of emitList) {
          if (!item) continue;
          const event = new Event("message");
          event.data = item;
          queueMicrotask(() => {
            if (!target.stopped) target.dispatchEvent(event);
          });
        }
      }
    };
    vm.runInNewContext(workerSource, {
      self,
      WebAssembly,
      TextEncoder,
      TextDecoder,
      structuredClone,
      crypto: webcrypto,
      performance
    });
    target.postMessage = (message) => {
      if (message.type === "init") state.lastInitGameData = structuredClone(message.gameData);
      if (message.type === "run") state.runs += 1;
      if (message.type === "runBatch") state.batchRuns += 1;
      if (state.silent || target.stopped) return;
      Promise.resolve(self.onmessage({ data: structuredClone(message) })).catch((error) => {
        const event = new Event("error");
        event.message = error.message;
        target.dispatchEvent(event);
      });
    };
    target.terminate = () => {
      target.stopped = true;
      state.stopped += 1;
    };
    return target;
  }

  const pool = createCombatWorkerPool({
    win,
    stateReader,
    workerFactory,
    prepareAssets,
    timeoutMs,
    maxRetries
  });

  return {
    pool,
    win,
    state,
    stateReader,
    updateGameData(nextData, nextRaw) {
      currentGameData = nextData;
      currentSubset = buildCombatGameDataSubset(nextData);
      currentRaw = nextRaw ?? JSON.stringify(nextData);
    }
  };
}

function simulationValues(value) {
  const copy = structuredClone(value);
  function visit(node) {
    if (!node || typeof node !== "object") return;
    if (node.firstRunDebug) delete node.firstRunDebug.elapsedMs;
    for (const child of Object.values(node)) visit(child);
  }
  visit(copy);
  return copy;
}

test("固定 WASM 与上游一致，Worker 只扩展经验输出；20 组胜负与耗时逐项匹配", async () => {
  const wasmBytes = zlib.gunzipSync(Buffer.from(MWISIM_WASM_GZ_BASE64, "base64"));
  const workerBytes = zlib.gunzipSync(Buffer.from(MWISIM_WORKER_GZ_BASE64, "base64"));
  assert.equal(createHash("sha256").update(wasmBytes).digest("hex"), reference.wasmSha256);
  assert.equal(MWISIM_WASM_SHA256, reference.wasmSha256);
  assert.equal(
    createHash("sha256").update(workerBytes).digest("hex"),
    require("../references/combat-engine.json").experienceWorkerSha256
  );

  const { pool, state } = createPoolFixture();
  try {
    for (const row of reference.cases) {
      let done = 0;
      const result = await pool.runSingle(row.params, { add: (n) => (done += n) });
      assert.equal(done, row.params.trials);
      for (const [key, value] of Object.entries(row.expected)) {
        assert.equal(result[key], value, `${row.params.monsterHrid}: ${key}`);
      }
      assert.equal(result.completedTrials, row.params.trials);
      const xp = Object.values(result.experienceGained).flatMap((skills) => Object.values(skills));
      assert.ok(xp.every((value) => Number.isFinite(value) && value >= 0));
      assert.equal(xp.reduce((sum, value) => sum + value, 0) > 0, result.successes > 0);
      assert.equal(
        result.expectedSecondsPerClear,
        result.successes ? result.totalSpentSeconds / result.successes : Infinity
      );
    }
  } finally {
    pool.dispose();
  }
  assert.equal(state.stopped, state.created);
});

test("完整场数精确执行、进度累计正确、固定种子重复运行一致", async () => {
  const { pool } = createPoolFixture();
  try {
    for (const trials of [1, 7, 300, 1000]) {
      const params = { ...reference.cases[0].params, trials };
      let done = 0;
      const a = await pool.runSingle(params, {
        add: (n) => {
          assert.ok(n > 0);
          done += n;
        }
      });
      const b = await pool.runSingle(params);
      assert.equal(done, trials);
      assert.equal(a.trials, trials);
      assert.equal(a.successes + a.failedByDeath + a.failedByTimeout, trials);
      for (const key of ["successes", "failedByDeath", "failedByTimeout", "totalSpentSeconds"]) {
        assert.equal(a[key], b[key]);
      }
      assert.ok(a.maxElapsedSeconds <= 120);
    }
  } finally {
    pool.dispose();
  }
});

test("拒绝不完整场数并终止 Worker，下一次可重新初始化", async () => {
  const { pool, state } = createPoolFixture();
  state.transform = (m) => (m.type === "result" ? { ...m, result: { ...m.result, completedTrials: 0 } } : m);
  await assert.rejects(pool.runSingle(reference.cases[0].params), /未完成请求场数/);
  assert.equal(state.stopped, 1);
  state.transform = (m) => m;
  try {
    assert.equal((await pool.runSingle(reference.cases[0].params)).trials, 17);
  } finally {
    pool.dispose();
  }
});

test("初始化超时清理所有等待请求；取消解压中的初始化不创建 Worker", async () => {
  const { pool, state } = createPoolFixture({ timeoutMs: 20 });
  state.silent = true;
  await assert.rejects(pool.ensureWorker(), /超时/);
  pool.dispose();

  let release;
  const next = createPoolFixture({
    prepareAssets: () =>
      new Promise((resolve) => {
        release = resolve;
      })
  });
  const pending = next.pool.ensureWorker();
  next.pool.reset();
  release({});
  await assert.rejects(pending, /初始化已取消/);
  assert.equal(next.state.created, 0);
  next.pool.dispose();
});

// Boundary scenarios verifying strict 120.000s inclusive deadline in the unified WASM engine.
test("实际 WASM 严格执行 120 秒截止：截止时击杀有效，截止后事件不执行", async () => {
  const wasmBytes = zlib.gunzipSync(Buffer.from(MWISIM_WASM_GZ_BASE64, "base64"));
  const workerSrc = zlib.gunzipSync(Buffer.from(MWISIM_WORKER_GZ_BASE64, "base64")).toString("utf8");
  for (const winner of ["player", "monster"]) {
    for (const seconds of [119.999999, 120, 120.000001]) {
      let resolveMsg;
      const self = {
        postMessage(m) {
          if (m.type === "ready" || m.type === "result" || m.type === "error") resolveMsg?.(m);
        }
      };
      vm.runInNewContext(workerSrc, {
        self,
        WebAssembly,
        TextEncoder,
        TextDecoder,
        structuredClone,
        crypto: webcrypto,
        performance
      });
      const call = (msg) =>
        new Promise((resolve) => {
          resolveMsg = resolve;
          self.onmessage({ data: msg });
        });
      const dummyMonster = {
        hrid: "/monsters/cyclops",
        enrageTime: 600e9,
        abilities: [],
        combatDetails: {
          staminaLevel: 0,
          intelligenceLevel: 0,
          attackLevel: 0,
          meleeLevel: 0,
          defenseLevel: 0,
          rangedLevel: 0,
          magicLevel: 0,
          attackInterval: winner === "monster" ? seconds * 1e9 : 500e9,
          combatStats: {
            combatStyleHrids: ["/combat_styles/stab"],
            damageType: "/damage_types/physical",
            attackInterval: winner === "monster" ? seconds * 1e9 : 500e9,
            autoAttackDamage: winner === "monster" ? 1e8 : -1,
            stabAccuracy: 1e12,
            armor: 0,
            waterResistance: 0,
            natureResistance: 0,
            fireResistance: 0
          }
        }
      };
      const dummyWeapon = {
        hrid: "/items/_test_deadline_weapon",
        equipmentDetail: {
          type: "/equipment_types/two_hand",
          combatStats: {
            combatStyleHrids: ["/combat_styles/stab"],
            damageType: "/damage_types/physical",
            primaryTraining: "/skills/melee",
            attackInterval: winner === "player" ? seconds * 1e9 : 500e9,
            autoAttackDamage: winner === "player" ? 1e8 : -1,
            stabAccuracy: 1e12
          },
          combatEnhancementBonuses: {}
        }
      };
      const initRes = await call({
        type: "init",
        id: 1,
        wasm: wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
        gameData: {
          ...combatGameData,
          itemDetailMap: { ...combatGameData.itemDetailMap, [dummyWeapon.hrid]: dummyWeapon },
          combatMonsterDetailMap: { ...combatGameData.combatMonsterDetailMap, "/monsters/cyclops": dummyMonster }
        },
        originalMaps: embeddedAssets.originalMaps
      });
      assert.equal(initRes.type, "ready");
      const runRes = await call({
        type: "run",
        id: 2,
        params: {
          monsterHrid: "/monsters/cyclops",
          mazeDifficulty: 100,
          trials: 3,
          seed: 7,
          mazeCrateItemHrids: [],
          playerDto: {
            hrid: "player1",
            staminaLevel: 0,
            intelligenceLevel: 0,
            attackLevel: 0,
            meleeLevel: 0,
            defenseLevel: 0,
            rangedLevel: 0,
            magicLevel: 0,
            equipment: { "/equipment_types/two_hand": { hrid: dummyWeapon.hrid, enhancementLevel: 0 } },
            abilities: [],
            houseRooms: {},
            guildBuffs: {},
            achievements: {},
            labyrinthUpgrades: {}
          }
        }
      });
      assert.equal(runRes.type, "result");
      const stats = runRes.result;
      assert.equal(stats.completedTrials, 3);
      assert.equal(stats.successes, seconds <= 120 && winner === "player" ? 3 : 0);
      assert.equal(stats.failedByDeath, seconds <= 120 && winner === "monster" ? 3 : 0);
      assert.equal(stats.failedByTimeout, seconds > 120 ? 3 : 0);
      assert.ok(Math.abs(stats.totalSpentSeconds - 3 * Math.min(seconds, 120)) < 1e-6);
    }
  }
});

test("真实 WASM 经验升级只改变经验且按上限 12 级封顶，不改变同种子胜负与耗时", async () => {
  const { pool } = createPoolFixture();
  try {
    const params = structuredClone(reference.cases[0].params);
    params.trials = 100;
    const a = await pool.runSingle(params);
    params.playerDto.labyrinthUpgrades["/buff_uniques/labyrinth_upgrade_experience"] = 12;
    const b = await pool.runSingle(params);
    params.playerDto.labyrinthUpgrades["/buff_uniques/labyrinth_upgrade_experience"] = 100;
    const c = await pool.runSingle(params);
    assert.equal(b.successes, a.successes);
    assert.equal(b.totalSpentSeconds, a.totalSpentSeconds);
    assert.equal(c.successes, a.successes);
    assert.equal(c.totalSpentSeconds, a.totalSpentSeconds);
    for (const key of Object.keys(a.experienceGained.player1)) {
      assert.ok(Math.abs(b.experienceGained.player1[key] - 1.12 * a.experienceGained.player1[key]) < 1e-6);
      assert.ok(Math.abs(c.experienceGained.player1[key] - b.experienceGained.player1[key]) < 1e-9);
    }
  } finally {
    pool.dispose();
  }
});

test("完整等级曲线、经验目标与推荐不变；CurveEngine 重复扫描零新增模拟", async (t) => {
  const { pool, state, win, stateReader } = createPoolFixture();
  const baseParams = reference.cases[0].params;
  const profile = {
    characterId: "char-scan",
    monsterHrid: baseParams.monsterHrid,
    profileHash: "scan-hash-1",
    playerProfileHash: "scan-hash-1",
    curveKey: `char-scan:${baseParams.monsterHrid}:scan-hash-1`,
    engineSignature: "sig-scan",
    gameDataHash: "gd-scan",
    playerData: {
      playerDto: structuredClone(baseParams.playerDto),
      loadoutInfo: { loadoutId: 1, loadout: { name: "Bow" }, source: "room", selectedLoadoutId: 1 }
    },
    playerDto: structuredClone(baseParams.playerDto),
    mazeCrateItemHrids: baseParams.mazeCrateItemHrids || [],
    combatCrate: {
      combatCrateItemHrids: baseParams.mazeCrateItemHrids || [],
      combatBuffs: [],
      combatCrateSignature: ""
    },
    combatCrateSignature: "",
    guildCombatShrineLevels: {},
    labyrinthUpgradeLevels: {}
  };
  const curveEngine = createCurveEngine({
    workerPool: pool,
    stateReader,
    win,
    doc: win.document,
    getIdentity: () => "char-scan"
  });

  const scanDirect = (target) =>
    scanExperience({
      maxLevel: 12,
      target,
      evaluate: async (mazeDifficulty) => {
        const result = await pool.runSingle({
          ...baseParams,
          trials: 30,
          seed: 173,
          mazeDifficulty
        });
        return { ...summarizeCombatExperience(result), clearChance: result.clearChance };
      }
    });

  const scanViaCurve = (target) =>
    scanExperience({
      maxLevel: 12,
      target,
      evaluate: async (mazeDifficulty) => {
        const res = await curveEngine.queryCombatRoomViaCurve(
          {},
          combatGameData,
          {
            roomType: LABYRINTH_COMBAT_ROOM_TYPE,
            monsterHrid: baseParams.monsterHrid,
            recommendedLevel: mazeDifficulty
          },
          new Map(),
          null,
          30,
          "0,0",
          { profile, seed: 173 }
        );
        return { ...res.combatExperience, clearChance: res.clearChance };
      }
    });

  try {
    const baseline = await scanDirect(0);
    const firstStart = performance.now();
    const first = await scanViaCurve(0);
    const firstMs = performance.now() - firstStart;
    assert.deepEqual(simulationValues(first), simulationValues(baseline));

    const beforeBatch = state.batchRuns;
    const beforeSingle = state.runs;
    const repeatStart = performance.now();
    assert.deepEqual(simulationValues(await scanViaCurve(0)), simulationValues(baseline));
    const repeatMs = performance.now() - repeatStart;
    assert.equal(state.batchRuns, beforeBatch);
    assert.equal(state.runs, beforeSingle);

    const target = first.peak.experiencePerHour / 2;
    const cached = await scanViaCurve(target);
    assert.equal(state.batchRuns, beforeBatch);
    assert.equal(state.runs, beforeSingle);
    assert.deepEqual(simulationValues(cached), simulationValues(await scanDirect(target)));
    t.diagnostic(
      `12 等级 × 30 场：首次 ${firstMs.toFixed(1)}ms，曲线复查 ${repeatMs.toFixed(1)}ms；重复扫描新增模拟 0 场`
    );
  } finally {
    curveEngine.dispose();
    pool.dispose();
  }
});

test("多 Worker 并发调度结果与串行一致，释放空闲线程", async () => {
  const { pool, win, state } = createPoolFixture();
  win.navigator = { hardwareConcurrency: 8, deviceMemory: 8 };
  assert.equal(pool.getParallelism(), 7);
  try {
    const params = reference.cases.slice(0, 8).map((r) => ({ ...r.params, parallel: true }));
    const concurrent = await Promise.all(params.map((p) => pool.runSingle(p)));
    assert.ok(state.created >= 4 && state.created <= 7);
    for (let i = 0; i < params.length; i++) {
      const serial = await pool.runSingle({ ...params[i], parallel: false });
      assert.deepEqual(simulationValues(serial), simulationValues(concurrent[i]));
    }
    pool.releaseIdleWorkers();
    assert.equal(state.stopped, state.created - 1);
  } finally {
    pool.dispose();
  }
  assert.equal(state.stopped, state.created);
});

test("并发上限为核心数减一且最多十六路，低内存降级；取消清空队列且可恢复", async () => {
  const { pool, win, state } = createPoolFixture();
  for (const [cores, memory, count] of [
    [undefined, undefined, 1],
    [1, 8, 1],
    [2, 8, 1],
    [4, 8, 3],
    [16, 8, 15],
    [32, 32, 16],
    [18, 32, 16],
    [32, undefined, 16],
    [16, 4, 2],
    [16, 2, 1]
  ]) {
    win.navigator = { hardwareConcurrency: cores, deviceMemory: memory };
    assert.equal(pool.getParallelism(), count);
  }
  win.navigator = { hardwareConcurrency: 8, deviceMemory: 8 };
  await Promise.all(
    Array.from({ length: 4 }, (_, i) => pool.runSingle({ ...reference.cases[i].params, parallel: true }))
  );
  state.silent = true;
  const jobs = Array.from({ length: 10 }, () => pool.runSingle({ ...reference.cases[0].params, parallel: true }));
  const settled = Promise.allSettled(jobs);
  pool.reset(new Error("cancel pool"));
  assert.ok((await settled).every((r) => r.status === "rejected"));
  assert.equal(state.stopped, state.created);
  state.silent = false;
  try {
    assert.equal((await pool.runSingle(reference.cases[0].params)).trials, 17);
  } finally {
    pool.dispose();
  }
});

test("自适应池逐步扩容，页面延迟时减半，后台计时不误判，恢复后继续增加", async () => {
  const { pool, win, state } = createPoolFixture();
  let clock = 1000;
  win.performance = { now: () => clock };
  win.document = { hidden: true };
  win.navigator = { hardwareConcurrency: 18, deviceMemory: 32 };
  state.transform = (message) => {
    if (message.type === "result") clock += 200;
    return message;
  };
  const run = () =>
    Promise.all(
      Array.from({ length: 90 }, (_, i) =>
        pool.runSingle({
          ...reference.cases[i % reference.cases.length].params,
          trials: 1,
          parallel: true
        })
      )
    );
  try {
    assert.equal(pool.getConcurrencyState().limit, 4);
    await run();
    const high = pool.getConcurrencyState().limit;
    assert.ok(high > 4 && high <= 16);
    assert.ok(state.created > 4 && state.created <= 16);
    pool.observeResponsiveness(500, true);
    assert.equal(pool.getConcurrencyState().limit, high);
    pool.observeResponsiveness(500, false);
    assert.equal(pool.getConcurrencyState().limit, Math.floor(high / 2));
    assert.equal(pool.getConcurrencyState().backoffs, 1);
    await run();
    assert.ok(pool.getConcurrencyState().limit > Math.floor(high / 2));
    assert.equal(pool.getConcurrencyState().queued, 0);
  } finally {
    pool.dispose();
  }
});

test("降低并发后不继续补位；取消时在途任务和队列全部落定", async () => {
  const { pool, win, state } = createPoolFixture();
  win.navigator = { hardwareConcurrency: 18, deviceMemory: 32 };
  await pool.ensureWorker();
  state.silent = true;
  const jobs = Array.from({ length: 12 }, () => pool.runSingle({ ...reference.cases[0].params, parallel: true }));
  const settled = Promise.allSettled(jobs);
  await new Promise((r) => {
    setTimeout(r, 5);
  });
  assert.equal(pool.getConcurrencyState().active, 4);
  pool.observeResponsiveness(200);
  assert.equal(pool.getConcurrencyState().limit, 2);
  const runs = state.runs;
  const extra = pool.runSingle({ ...reference.cases[0].params, parallel: true });
  const extraSettled = Promise.allSettled([extra]);
  await new Promise((r) => {
    setTimeout(r, 5);
  });
  assert.equal(state.runs, runs);
  assert.equal(pool.getConcurrencyState().active, 4);
  pool.reset(new Error("stop test"));
  assert.ok((await settled).every((r) => r.status === "rejected"));
  assert.equal((await extraSettled)[0].status, "rejected");
  pool.dispose();
});

const concurrencyStorageKey = STORAGE_KEYS.COMBAT_CONCURRENCY;
function concurrencyStorage(initial) {
  const values = new Map(initial ? [[concurrencyStorageKey, initial]] : []);
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value)
  };
}
function savedConcurrency(limit, cores = 20, memory = 8) {
  return JSON.stringify({ schema: 1, profile: JSON.stringify([cores, memory]), limit });
}

test("长任务按 4→6→9→14→16 扩容，卡顿降档后仍保存并放慢恢复", async () => {
  const storage = concurrencyStorage();
  const timers = new Map();
  let id = 0;
  let clock = 1000;
  const { pool, win, state } = createPoolFixture({
    storage,
    navigator: { hardwareConcurrency: 20, deviceMemory: 8 },
    timers: {
      setTimeout: (fn, delay) => {
        timers.set(++id, { fn, delay });
        return id;
      },
      clearTimeout: (key) => timers.delete(key)
    }
  });
  win.performance = { now: () => clock };
  await pool.ensureWorker();
  state.silent = true;
  const pending = Promise.allSettled(
    Array.from({ length: 20 }, () => pool.runSingle({ ...reference.cases[0].params, parallel: true }))
  );
  function tick(delay = 0) {
    const [key, timer] = [...timers].find(([, value]) => value.delay === 100);
    timers.delete(key);
    clock += 100 + delay;
    timer.fn();
  }
  try {
    assert.equal(pool.getConcurrencyState().queued, 16);
    assert.equal(pool.getConcurrencyState().active, 4);
    for (const expected of [6, 9, 14, 16]) {
      tick();
      tick();
      assert.ok(pool.getConcurrencyState().limit < expected);
      tick();
      assert.equal(pool.getConcurrencyState().limit, expected);
      assert.equal(pool.getConcurrencyState().active, expected);
    }
    assert.equal(pool.getConcurrencyState().ceiling, 16);
    assert.equal(storage.getItem(concurrencyStorageKey), null);
    tick(200);
    assert.equal(pool.getConcurrencyState().limit, 8);
    assert.equal(pool.getConcurrencyState().active, 16);
    assert.equal(JSON.parse(storage.getItem(concurrencyStorageKey)).limit, 8);
    for (let i = 0; i < 9; i++) tick();
    assert.equal(pool.getConcurrencyState().limit, 8);
    win.document = { hidden: true };
    for (let i = 0; i < 20; i++) tick();
    assert.equal(pool.getConcurrencyState().limit, 8);
    win.document.hidden = false;
    for (let i = 0; i < 10; i++) tick();
    assert.equal(pool.getConcurrencyState().limit, 12);
    assert.equal(JSON.parse(storage.getItem(concurrencyStorageKey)).limit, 8);
  } finally {
    pool.dispose();
    assert.ok((await pending).every((item) => item.status === "rejected"));
    assert.equal(timers.size, 0);
  }
});

test("并发偏好跨实例恢复，按设备配置隔离，坏记录回退且始终遵守硬上限", () => {
  const navigator = { hardwareConcurrency: 20, deviceMemory: 8 };
  const storage = concurrencyStorage(savedConcurrency(12));
  const { pool, win } = createPoolFixture({ storage, navigator });
  assert.equal(pool.getConcurrencyState().limit, 12);
  pool.reset();
  assert.equal(pool.getConcurrencyState().limit, 12);
  win.navigator = { hardwareConcurrency: 8, deviceMemory: 8 };
  assert.equal(pool.getConcurrencyState().limit, 4);
  win.navigator = navigator;
  assert.equal(pool.getConcurrencyState().limit, 12);
  pool.dispose();

  for (const invalid of [
    "{",
    "null",
    savedConcurrency(0),
    savedConcurrency(17),
    savedConcurrency(1.5),
    JSON.stringify({ schema: 2, profile: "[20,8]", limit: 12 }),
    savedConcurrency(12, 24)
  ]) {
    const next = createPoolFixture({ storage: concurrencyStorage(invalid), navigator }).pool;
    assert.equal(next.getConcurrencyState().limit, 4);
    next.dispose();
  }
  const low = createPoolFixture({
    storage: concurrencyStorage(savedConcurrency(16, 20, 4)),
    navigator: { hardwareConcurrency: 20, deviceMemory: 4 }
  }).pool;
  assert.equal(low.getConcurrencyState().limit, 2);
  low.dispose();
});

test("只记住已稳定完成的并发数，取消和释放线程不抹掉偏好", async () => {
  const storage = concurrencyStorage();
  const navigator = { hardwareConcurrency: 20, deviceMemory: 8 };
  const { pool, win, state } = createPoolFixture({ storage, navigator });
  let clock = 1000;
  win.performance = { now: () => clock };
  win.document = { hidden: false };
  pool.observeResponsiveness(0);
  state.transform = (message) => {
    if (message.type === "result") clock += 200;
    return message;
  };
  try {
    await Promise.all(
      Array.from({ length: 80 }, (_, i) =>
        pool.runSingle({
          ...reference.cases[i % reference.cases.length].params,
          trials: 1,
          parallel: true
        })
      )
    );
    const saved = JSON.parse(storage.getItem(concurrencyStorageKey));
    assert.ok(saved.limit >= 4 && saved.limit <= pool.getConcurrencyState().limit);
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
    pool.releaseIdleWorkers();
    assert.equal(pool.getConcurrencyState().limit, saved.limit);
    pool.reset();
    assert.equal(pool.getConcurrencyState().limit, saved.limit);
    const reloaded = createPoolFixture({ storage, navigator }).pool;
    assert.equal(reloaded.getConcurrencyState().limit, saved.limit);
    reloaded.dispose();
  } finally {
    pool.dispose();
  }
});

test("卡顿降档立即保存，后台不误降，Worker 故障后的下次启动采用较低并发", () => {
  const navigator = { hardwareConcurrency: 20, deviceMemory: 8 };
  const storage = concurrencyStorage(savedConcurrency(12));
  const { pool } = createPoolFixture({ storage, navigator });
  pool.observeResponsiveness(500, true);
  assert.equal(JSON.parse(storage.getItem(concurrencyStorageKey)).limit, 12);
  pool.observeResponsiveness(500);
  assert.equal(JSON.parse(storage.getItem(concurrencyStorageKey)).limit, 6);
  pool.reset(new Error("worker failure"), { failed: true });
  assert.equal(JSON.parse(storage.getItem(concurrencyStorageKey)).limit, 3);
  assert.equal(pool.getConcurrencyState().limit, 3);
  pool.dispose();
  const next = createPoolFixture({ storage, navigator }).pool;
  assert.equal(next.getConcurrencyState().limit, 3);
  next.dispose();
});

test("浏览器禁止存储时计算仍可完成，当前页面仍记住降低后的并发", async () => {
  const storage = {
    getItem() {
      throw new Error("denied");
    },
    setItem() {
      throw new Error("full");
    }
  };
  const { pool } = createPoolFixture({ storage, navigator: { hardwareConcurrency: 20, deviceMemory: 8 } });
  assert.equal(pool.getConcurrencyState().limit, 4);
  pool.observeResponsiveness(500);
  pool.reset();
  assert.equal(pool.getConcurrencyState().limit, 2);
  try {
    assert.equal((await pool.runSingle(reference.cases[0].params)).trials, 17);
  } finally {
    pool.dispose();
  }
});

test("init 自动裁剪战斗字典，游戏数据变更时重建 Worker", async () => {
  const bloatedGameData = {
    ...combatGameData,
    itemDetailMap: {
      ...combatGameData.itemDetailMap,
      "/items/cowbell_deco": { hrid: "/items/cowbell_deco", categoryHrid: "/item_categories/currency" }
    },
    combatMonsterDetailMap: {
      ...combatGameData.combatMonsterDetailMap,
      "/monsters/non_labyrinth_cow": { hrid: "/monsters/non_labyrinth_cow", combatDetails: {} }
    }
  };
  const { pool, state, updateGameData } = createPoolFixture({
    gameData: bloatedGameData,
    rawGameData: "raw-v1"
  });
  try {
    await pool.runSingle(reference.cases[0].params);
    assert.equal(state.created, 1);
    assert.equal(state.lastInitGameData.itemDetailMap["/items/cowbell_deco"], undefined);
    assert.equal(state.lastInitGameData.combatMonsterDetailMap["/monsters/non_labyrinth_cow"], undefined);
    assert.ok(state.lastInitGameData.combatMonsterDetailMap["/monsters/shadow_archer"]);
    assert.equal(Object.keys(gameDataSubset.combatMonsterDetailMap).length, 10);

    // Updating raw initClientData tears down and re-initializes the worker slot
    updateGameData(bloatedGameData, "raw-v2");
    await pool.runSingle(reference.cases[0].params);
    assert.equal(state.created, 2);
    assert.equal(state.stopped, 1);
  } finally {
    pool.dispose();
  }
});

test("单槽 Worker 报错只重建出错线程并有限重试，不中断其余任务，重试进度不重复累加", async () => {
  const { pool, win, state } = createPoolFixture();
  win.navigator = { hardwareConcurrency: 8, deviceMemory: 8 };
  const targetTrials = 25;
  let crashedRequestId = null;
  state.transform = (message) => {
    if (message.type === "progress" && message.target === targetTrials && message.completed >= 10) {
      if (crashedRequestId === null) {
        crashedRequestId = message.id;
        return [
          { type: "progress", id: message.id, completed: 10, target: targetTrials },
          { type: "error", id: message.id, error: "模拟单槽瞬时故障" }
        ];
      }
    }
    return message;
  };
  try {
    const progressByJob = [0, 0, 0, 0];
    const batchParams = reference.cases.slice(1, 5).map((row, idx) => ({
      ...row.params,
      trials: idx === 0 ? targetTrials : row.params.trials,
      parallel: true
    }));
    const results = await Promise.all(
      batchParams.map((p, idx) =>
        pool.runSingle(p, {
          add(n) {
            assert.ok(n > 0);
            progressByJob[idx] += n;
          }
        })
      )
    );
    assert.notEqual(crashedRequestId, null);
    assert.equal(results.length, 4);
    for (let i = 0; i < 4; i++) {
      assert.equal(results[i].trials, batchParams[i].trials);
      assert.equal(progressByJob[i], batchParams[i].trials);
    }
    assert.equal(state.stopped, 1);
    assert.equal(state.runs, 5, "4 jobs + 1 retry");
  } finally {
    pool.dispose();
  }
});

test("重试耗尽后仅失败任务报错，其余并发与排队任务继续完成", async () => {
  const { pool, win, state } = createPoolFixture({ maxRetries: 1 });
  win.navigator = { hardwareConcurrency: 8, deviceMemory: 8 };
  const failingTrials = 19;
  const failedRequestIds = new Set();
  state.transform = (message) => {
    if (message.type === "progress" && message.target === failingTrials) {
      failedRequestIds.add(message.id);
      return { type: "error", id: message.id, error: "持续故障" };
    }
    return message;
  };
  try {
    const params = reference.cases.slice(0, 6).map((row, idx) => ({
      ...row.params,
      trials: idx === 1 ? failingTrials : row.params.trials,
      parallel: true
    }));
    const settled = await Promise.allSettled(params.map((p) => pool.runSingle(p)));
    assert.equal(settled[1].status, "rejected");
    assert.match(settled[1].reason.message, /持续故障/);
    assert.equal(failedRequestIds.size, 2, "failed once initially and once on retry");
    assert.equal(state.stopped, 2, "only the failing slot worker was rebuilt twice");
    for (const i of [0, 2, 3, 4, 5]) {
      assert.equal(settled[i].status, "fulfilled", `job ${i} must succeed`);
      assert.equal(settled[i].value.trials, reference.cases[i].params.trials);
    }
  } finally {
    pool.dispose();
  }
});

test("前缀分片(250+150)与单次400场及 runChunked 在统一基准种子88421001下逐项完全一致", async () => {
  const { pool } = createPoolFixture();
  const baseParams = { ...reference.cases[0].params, trials: 400, seed: 88421001 };
  try {
    const single = await pool.runSingle(baseParams);
    const chunkA = await pool.runSingle({ ...baseParams, trials: 250, startIndex: 0 });
    const chunkB = await pool.runSingle({ ...baseParams, trials: 150, startIndex: 250 });
    const chunked = toWorkerResult(await pool.runChunked({ ...baseParams, existingTrials: 0, chunkSize: 250 }), {
      entrySeconds: 0
    });
    assert.equal(single.trials, 400);
    assert.equal(chunkA.successes + chunkB.successes, single.successes);
    assert.equal(chunkA.failedByDeath + chunkB.failedByDeath, single.failedByDeath);
    assert.equal(chunkA.failedByTimeout + chunkB.failedByTimeout, single.failedByTimeout);
    assert.ok(Math.abs(chunkA.totalSpentSeconds + chunkB.totalSpentSeconds - single.totalSpentSeconds) < 1e-9);
    assert.equal(chunked.successes, single.successes);
    assert.equal(chunked.failedByDeath, single.failedByDeath);
    assert.equal(chunked.failedByTimeout, single.failedByTimeout);
    assert.ok(Math.abs(chunked.totalSpentSeconds - single.totalSpentSeconds) < 1e-9);
    assert.ok(Math.abs(chunked.durationM2SecondsSquared - single.durationM2SecondsSquared) < 1e-6);
    for (const sk of ["stamina", "intelligence", "attack", "melee", "defense", "ranged", "magic"]) {
      const sumSk =
        (Object.values(chunkA.experienceGained)[0]?.[sk] || 0) + (Object.values(chunkB.experienceGained)[0]?.[sk] || 0);
      const singleSk = Object.values(single.experienceGained)[0]?.[sk] || 0;
      const chunkedSk = Object.values(chunked.experienceGained)[0]?.[sk] || 0;
      assert.ok(Math.abs(sumSk - singleSk) < 1e-6, `skill ${sk}: ${sumSk} != ${singleSk}`);
      assert.ok(Math.abs(chunkedSk - singleSk) < 1e-6, `chunked skill ${sk}: ${chunkedSk} != ${singleSk}`);
    }
  } finally {
    pool.dispose();
  }
});

test("t=0 中途续算入口与原 WASM 20 组黄金用例逐场逐项 0 差异", async () => {
  const { pool } = createPoolFixture();
  try {
    for (const row of reference.cases) {
      const base = await pool.runSingle(row.params);
      const resumed = await pool.runResume({
        ...row.params,
        resumeState: { elapsedSeconds: 0, player: {}, monster: {}, dots: [] }
      });
      assert.equal(resumed.completedTrials, row.params.trials, row.params.monsterHrid);
      assert.equal(resumed.successes, row.expected.successes, `${row.params.monsterHrid}: successes`);
      assert.equal(resumed.failedByDeath, row.expected.failedByDeath, `${row.params.monsterHrid}: death`);
      assert.equal(resumed.failedByTimeout, row.expected.failedByTimeout, `${row.params.monsterHrid}: timeout`);
      assert.equal(resumed.totalSpentSeconds, row.expected.totalSpentSeconds, `${row.params.monsterHrid}: spent`);
      assert.equal(resumed.minElapsedSeconds, base.minElapsedSeconds, `${row.params.monsterHrid}: min`);
      assert.equal(resumed.maxElapsedSeconds, base.maxElapsedSeconds, `${row.params.monsterHrid}: max`);
      assert.equal(resumed.durationM2SecondsSquared, base.durationM2SecondsSquared, `${row.params.monsterHrid}: m2`);
      assert.equal(
        resumed.durationSuccessComomentSeconds,
        base.durationSuccessComomentSeconds,
        `${row.params.monsterHrid}: comoment`
      );
    }
  } finally {
    pool.dispose();
  }
});

test("真实 WASM 中局续算覆盖低血濒死、死亡主导房、空蓝 OOM、树精回血、Buff/光环重施、技能冷却、DoT、CC、读条进度与 CRN 稳定性", async () => {
  const { pool } = createPoolFixture();
  const basePlayer = structuredClone(reference.cases[0].params.playerDto);
  basePlayer.rangedLevel = 120;
  basePlayer.attackLevel = 120;
  basePlayer.defenseLevel = 120;
  basePlayer.equipment["/equipment_types/two_hand"] = { hrid: "/items/redwood_bow", enhancementLevel: 10 };
  basePlayer.equipment["/equipment_types/legs"] = { hrid: "/items/umbral_chaps", enhancementLevel: 10 };
  const runResume = (monsterHrid, mazeDifficulty, playerDto, resumeState, trials = 400, seed = 88421001) =>
    pool.runResume({
      playerDto,
      monsterHrid,
      mazeDifficulty,
      mazeCrateItemHrids: [],
      trials,
      seed,
      resumeState
    });

  try {
    // 1) 低血量 / 濒死 vs 满血（死亡主导房玩家血量敏感度）
    const nearDead = await runResume("/monsters/shadow_archer", 40, basePlayer, {
      elapsedSeconds: 30,
      player: { currentHp: 30 },
      monster: { currentHp: 220 }
    });
    const healthy = await runResume("/monsters/shadow_archer", 40, basePlayer, {
      elapsedSeconds: 30,
      player: { currentHp: 1100 },
      monster: { currentHp: 220 }
    });
    assert.ok(
      nearDead.deathRate > healthy.deathRate + 0.3,
      `nearDead=${nearDead.deathRate}, healthy=${healthy.deathRate}`
    );
    assert.ok(
      nearDead.clearChance < healthy.clearChance - 0.3,
      `nearDead=${nearDead.clearChance}, healthy=${healthy.clearChance}`
    );

    // 2) 空蓝 OOM vs 满蓝（耗蓝技能输出掉速）
    const casterPlayer = structuredClone(basePlayer);
    casterPlayer.abilities = [
      { hrid: "/abilities/quick_shot", level: 60, triggers: [] },
      { hrid: "/abilities/penetrating_shot", level: 60, triggers: [] },
      { hrid: "/abilities/rain_of_arrows", level: 60, triggers: [] },
      null,
      null
    ];
    const oomRes = await runResume("/monsters/shadow_archer", 15, casterPlayer, {
      elapsedSeconds: 60,
      player: { currentHp: 1100, currentMp: 0 },
      monster: { currentHp: 2200 }
    });
    const fullMpRes = await runResume("/monsters/shadow_archer", 15, casterPlayer, {
      elapsedSeconds: 60,
      player: { currentHp: 1100, currentMp: 1100 },
      monster: { currentHp: 2200 }
    });
    assert.ok(
      oomRes.clearChance < fullMpRes.clearChance ||
        oomRes.meanRemainingSpentSeconds > fullMpRes.meanRemainingSpentSeconds + 0.5,
      `oom=(${oomRes.clearChance},${oomRes.meanRemainingSpentSeconds}) vs fullMp=(${fullMpRes.clearChance},${fullMpRes.meanRemainingSpentSeconds})`
    );

    // 3) 树精 life_drain 读条/冷却就绪回血 vs 冷却锁定（纯回血拖入超时，玩家不阵亡）
    const dryadOtherCds = [
      { abilityHrid: "/abilities/guardian_aura", remainingSeconds: 120 },
      { abilityHrid: "/abilities/toxic_pollen", remainingSeconds: 120 },
      { abilityHrid: "/abilities/natures_veil", remainingSeconds: 120 },
      { abilityHrid: "/abilities/entangle", remainingSeconds: 120 }
    ];
    const dryadTarget = structuredClone(casterPlayer);
    dryadTarget.defenseLevel = 10;
    delete dryadTarget.equipment["/equipment_types/legs"];
    const dryadReady = await runResume("/monsters/dryad", 120, dryadTarget, {
      elapsedSeconds: 115,
      player: { currentHp: 1100, currentMp: 800, action: { kind: "autoAttack", remainingSeconds: 2.0 } },
      monster: {
        currentHp: 50,
        currentMp: 1000,
        action: { kind: "abilityCast", abilityHrid: "/abilities/life_drain", remainingSeconds: 0.2 },
        abilityCooldowns: [...dryadOtherCds, { abilityHrid: "/abilities/life_drain", remainingSeconds: 0 }]
      }
    });
    const dryadLocked = await runResume("/monsters/dryad", 120, dryadTarget, {
      elapsedSeconds: 115,
      player: { currentHp: 1100, currentMp: 800, action: { kind: "autoAttack", remainingSeconds: 2.0 } },
      monster: {
        currentHp: 50,
        currentMp: 1000,
        action: { kind: "autoAttack", remainingSeconds: 10.0 },
        abilityCooldowns: [...dryadOtherCds, { abilityHrid: "/abilities/life_drain", remainingSeconds: 120 }]
      }
    });
    assert.ok(
      dryadReady.clearChance < dryadLocked.clearChance - 0.05,
      `dryadReady=(${dryadReady.clearChance},${dryadReady.deathRate},${dryadReady.timeoutRate}) vs locked=(${dryadLocked.clearChance},${dryadLocked.deathRate},${dryadLocked.timeoutRate})`
    );

    // 4) 独眼巨人 Toughness + 光环 Guardian Aura 注入重施不报 policy 错误；影弓 Elusiveness 降胜率
    const cyclopsTough = await runResume("/monsters/cyclops", 10, casterPlayer, {
      elapsedSeconds: 50,
      player: { currentHp: 1100, currentMp: 1000 },
      monster: {
        currentHp: 2500,
        abilityCooldowns: [
          { abilityHrid: "/abilities/toughness", remainingSeconds: 30 },
          { abilityHrid: "/abilities/guardian_aura", remainingSeconds: 1 }
        ],
        buffs: [
          {
            uniqueHrid: "/buff_uniques/toughness_armor",
            typeHrid: "/buff_types/armor",
            ratioBoost: 0.4,
            flatBoost: 150,
            remainingSeconds: 20
          },
          {
            uniqueHrid: "/buff_uniques/guardian_aura_armor",
            typeHrid: "/buff_types/armor",
            ratioBoost: 0,
            flatBoost: 15,
            remainingSeconds: 5
          }
        ]
      }
    });
    const cyclopsPlain = await runResume("/monsters/cyclops", 10, casterPlayer, {
      elapsedSeconds: 50,
      player: { currentHp: 1100, currentMp: 1000 },
      monster: {
        currentHp: 2500,
        abilityCooldowns: [
          { abilityHrid: "/abilities/toughness", remainingSeconds: 30 },
          { abilityHrid: "/abilities/guardian_aura", remainingSeconds: 1 }
        ],
        buffs: []
      }
    });
    assert.ok(
      cyclopsTough.meanRemainingSpentSeconds > cyclopsPlain.meanRemainingSpentSeconds + 0.5 ||
        cyclopsTough.clearChance < cyclopsPlain.clearChance,
      `tough=(${cyclopsTough.clearChance},${cyclopsTough.meanRemainingSpentSeconds}) vs plain=(${cyclopsPlain.clearChance},${cyclopsPlain.meanRemainingSpentSeconds})`
    );

    const archerElusive = await runResume("/monsters/shadow_archer", 10, basePlayer, {
      elapsedSeconds: 60,
      player: { currentHp: 1100 },
      monster: {
        currentHp: 1800,
        abilityCooldowns: [{ abilityHrid: "/abilities/elusiveness", remainingSeconds: 30 }],
        buffs: [
          {
            uniqueHrid: "/buff_uniques/elusiveness",
            typeHrid: "/buff_types/evasion",
            ratioBoost: 0.8,
            flatBoost: 0,
            remainingSeconds: 20
          }
        ]
      }
    });
    const archerPlain = await runResume("/monsters/shadow_archer", 10, basePlayer, {
      elapsedSeconds: 60,
      player: { currentHp: 1100 },
      monster: {
        currentHp: 1800,
        abilityCooldowns: [{ abilityHrid: "/abilities/elusiveness", remainingSeconds: 30 }],
        buffs: []
      }
    });
    assert.ok(
      archerElusive.clearChance < archerPlain.clearChance ||
        archerElusive.meanRemainingSpentSeconds > archerPlain.meanRemainingSpentSeconds + 0.5
    );

    // 5) 玩家爆发技能冷却就绪 vs 长冷却
    const cdReady = await runResume("/monsters/shadow_archer", 10, casterPlayer, {
      elapsedSeconds: 85,
      player: {
        currentHp: 1100,
        currentMp: 1000,
        abilityCooldowns: [
          { abilityHrid: "/abilities/quick_shot", remainingSeconds: 0 },
          { abilityHrid: "/abilities/penetrating_shot", remainingSeconds: 0 },
          { abilityHrid: "/abilities/rain_of_arrows", remainingSeconds: 0 }
        ]
      },
      monster: { currentHp: 1500 }
    });
    const cdLocked = await runResume("/monsters/shadow_archer", 10, casterPlayer, {
      elapsedSeconds: 85,
      player: {
        currentHp: 1100,
        currentMp: 1000,
        abilityCooldowns: [
          { abilityHrid: "/abilities/quick_shot", remainingSeconds: 120 },
          { abilityHrid: "/abilities/penetrating_shot", remainingSeconds: 120 },
          { abilityHrid: "/abilities/rain_of_arrows", remainingSeconds: 120 }
        ]
      },
      monster: { currentHp: 1500 }
    });
    assert.ok(
      cdReady.clearChance > cdLocked.clearChance ||
        cdReady.meanRemainingSpentSeconds < cdLocked.meanRemainingSpentSeconds - 0.5
    );

    // 6) 激活 DoT 斩杀低血怪物（玩家被眩晕 60s 无法出手，仅靠 DoT 完成击杀）
    const withDot = await runResume(
      "/monsters/shadow_archer",
      1,
      basePlayer,
      {
        elapsedSeconds: 90,
        player: { currentHp: 1100, stunRemainingSeconds: 60 },
        monster: { currentHp: 100 },
        dots: [
          {
            sourceIsPlayer: true,
            targetIsPlayer: false,
            nextTickRemainingSeconds: 0.5,
            totalDamage: 1200,
            totalTicks: 3,
            currentTick: 1,
            combatStyleHrid: "/combat_styles/ranged"
          }
        ]
      },
      20
    );
    const noDot = await runResume(
      "/monsters/shadow_archer",
      1,
      basePlayer,
      {
        elapsedSeconds: 90,
        player: { currentHp: 1100, stunRemainingSeconds: 60 },
        monster: { currentHp: 100 },
        dots: []
      },
      20
    );
    assert.equal(withDot.clearChance, 1);
    assert.equal(noDot.clearChance, 0);

    // 7) 眩晕 / 致盲 / 沉默均降低输出
    const ccBase = await runResume("/monsters/shadow_archer", 10, casterPlayer, {
      elapsedSeconds: 80,
      player: { currentHp: 1100, currentMp: 1000 },
      monster: { currentHp: 1600 }
    });
    const ccStun = await runResume("/monsters/shadow_archer", 10, casterPlayer, {
      elapsedSeconds: 80,
      player: { currentHp: 1100, currentMp: 1000, stunRemainingSeconds: 20 },
      monster: { currentHp: 1600 }
    });
    const ccSilence = await runResume("/monsters/shadow_archer", 10, casterPlayer, {
      elapsedSeconds: 80,
      player: { currentHp: 1100, currentMp: 1000, silenceRemainingSeconds: 30 },
      monster: { currentHp: 1600 }
    });
    const ccBlindPlain = await runResume("/monsters/shadow_archer", 1, basePlayer, {
      elapsedSeconds: 90,
      player: { currentHp: 1100 },
      monster: { currentHp: 1000 }
    });
    const ccBlinded = await runResume("/monsters/shadow_archer", 1, basePlayer, {
      elapsedSeconds: 90,
      player: { currentHp: 1100, blindRemainingSeconds: 25 },
      monster: { currentHp: 1000 }
    });
    assert.ok(
      ccStun.clearChance < ccBase.clearChance - 0.1 ||
        ccStun.meanRemainingSpentSeconds > ccBase.meanRemainingSpentSeconds + 3
    );
    assert.ok(
      ccSilence.clearChance < ccBase.clearChance ||
        ccSilence.meanRemainingSpentSeconds > ccBase.meanRemainingSpentSeconds + 0.5
    );
    assert.ok(
      ccBlinded.clearChance < ccBlindPlain.clearChance - 0.1 ||
        ccBlinded.meanRemainingSpentSeconds > ccBlindPlain.meanRemainingSpentSeconds + 3
    );

    // 8) 当前读条 / 普攻进度（剩 2s 时，0.2s 立即完成出手 vs 5s 来不及出手）
    const fastAuto = await runResume(
      "/monsters/shadow_archer",
      1,
      basePlayer,
      {
        elapsedSeconds: 118,
        player: { currentHp: 1100, action: { kind: "autoAttack", remainingSeconds: 0.2 } },
        monster: { currentHp: 20 }
      },
      200
    );
    const slowAuto = await runResume(
      "/monsters/shadow_archer",
      1,
      basePlayer,
      {
        elapsedSeconds: 118,
        player: { currentHp: 1100, action: { kind: "autoAttack", remainingSeconds: 5.0 } },
        monster: { currentHp: 20 }
      },
      200
    );
    assert.ok(
      fastAuto.clearChance > 0.3 && slowAuto.clearChance === 0,
      `fastAuto=${fastAuto.clearChance}, slowAuto=${slowAuto.clearChance}`
    );

    const fastCast = await runResume(
      "/monsters/shadow_archer",
      1,
      casterPlayer,
      {
        elapsedSeconds: 118,
        player: {
          currentHp: 1100,
          currentMp: 1000,
          action: { kind: "abilityCast", abilityHrid: "/abilities/penetrating_shot", remainingSeconds: 0.2 }
        },
        monster: { currentHp: 50 }
      },
      200
    );
    assert.ok(fastCast.clearChance > 0.5, `fastCast=${fastCast.clearChance}`);

    // 9) CRN 固定前缀种子重复运行完全确定
    const crnA = await runResume(
      "/monsters/shadow_archer",
      10,
      casterPlayer,
      {
        elapsedSeconds: 45,
        player: { currentHp: 900, currentMp: 450 },
        monster: { currentHp: 2400 }
      },
      1000,
      88421001
    );
    const crnB = await runResume(
      "/monsters/shadow_archer",
      10,
      casterPlayer,
      {
        elapsedSeconds: 45,
        player: { currentHp: 900, currentMp: 450 },
        monster: { currentHp: 2400 }
      },
      1000,
      88421001
    );
    assert.deepEqual(crnA, crnB);
  } finally {
    pool.dispose();
  }
});

test("真实 WASM 中局续算严格执行 120.000s 临界截止与同归于尽判定", async () => {
  const wasmBytes = zlib.gunzipSync(Buffer.from(MWISIM_WASM_GZ_BASE64, "base64"));
  const workerSrc = zlib.gunzipSync(Buffer.from(MWISIM_WORKER_GZ_BASE64, "base64")).toString("utf8");

  let resolveMsg;
  const self = {
    postMessage(m) {
      if (m.type === "ready" || m.type === "resumeResult" || m.type === "error") resolveMsg?.(m);
    }
  };
  vm.runInNewContext(workerSrc, {
    self,
    WebAssembly,
    TextEncoder,
    TextDecoder,
    structuredClone,
    crypto: webcrypto,
    performance
  });
  const call = (msg) =>
    new Promise((resolve) => {
      resolveMsg = resolve;
      self.onmessage({ data: msg });
    });

  const dummyMonster = {
    hrid: "/monsters/cyclops",
    enrageTime: 600e9,
    abilities: [],
    combatDetails: {
      staminaLevel: 0,
      intelligenceLevel: 0,
      attackLevel: 0,
      meleeLevel: 0,
      defenseLevel: 0,
      rangedLevel: 0,
      magicLevel: 0,
      attackInterval: 500e9,
      combatStats: {
        combatStyleHrids: ["/combat_styles/stab"],
        damageType: "/damage_types/physical",
        attackInterval: 500e9,
        autoAttackDamage: -1,
        stabAccuracy: 1e12,
        armor: 0,
        waterResistance: 0,
        natureResistance: 0,
        fireResistance: 0
      }
    }
  };
  const dummyWeapon = {
    hrid: "/items/_test_resume_deadline_weapon",
    equipmentDetail: {
      type: "/equipment_types/two_hand",
      combatStats: {
        combatStyleHrids: ["/combat_styles/stab"],
        damageType: "/damage_types/physical",
        primaryTraining: "/skills/melee",
        attackInterval: 10e9,
        autoAttackDamage: 1e8,
        stabAccuracy: 1e12
      },
      combatEnhancementBonuses: {}
    }
  };
  const initRes = await call({
    type: "init",
    id: 1,
    wasm: wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
    gameData: {
      ...combatGameData,
      itemDetailMap: { ...combatGameData.itemDetailMap, [dummyWeapon.hrid]: dummyWeapon },
      combatMonsterDetailMap: { ...combatGameData.combatMonsterDetailMap, "/monsters/cyclops": dummyMonster }
    },
    originalMaps: embeddedAssets.originalMaps
  });
  assert.equal(initRes.type, "ready");
  assert.equal(initRes.capabilities.resume, true);

  const baseReq = {
    monsterHrid: "/monsters/cyclops",
    mazeDifficulty: 100,
    trials: 3,
    seed: 7,
    mazeCrateItemHrids: [],
    playerDto: {
      hrid: "player1",
      staminaLevel: 0,
      intelligenceLevel: 0,
      attackLevel: 0,
      meleeLevel: 0,
      defenseLevel: 0,
      rangedLevel: 0,
      magicLevel: 0,
      equipment: { "/equipment_types/two_hand": { hrid: dummyWeapon.hrid, enhancementLevel: 0 } },
      abilities: [],
      houseRooms: {},
      guildBuffs: {},
      achievements: {},
      labyrinthUpgrades: {}
    }
  };

  // Exactly at 120.000s (119.5 + 0.5) -> inclusive deadline win!
  const atDeadline = await call({
    type: "runResume",
    id: 2,
    params: {
      ...baseReq,
      resumeState: {
        elapsedSeconds: 119.5,
        player: { action: { kind: "autoAttack", remainingSeconds: 0.5 } },
        monster: { action: { kind: "autoAttack", remainingSeconds: 50 } }
      }
    }
  });
  assert.equal(atDeadline.type, "resumeResult");
  assert.equal(atDeadline.result.successes, 3);
  assert.equal(atDeadline.result.failedByTimeout, 0);

  // Past 120.000s (119.5 + 0.500001) -> timeout!
  const pastDeadline = await call({
    type: "runResume",
    id: 3,
    params: {
      ...baseReq,
      resumeState: {
        elapsedSeconds: 119.5,
        player: { action: { kind: "autoAttack", remainingSeconds: 0.500001 } },
        monster: { action: { kind: "autoAttack", remainingSeconds: 50 } }
      }
    }
  });
  assert.equal(pastDeadline.type, "resumeResult");
  assert.equal(pastDeadline.result.successes, 0);
  assert.equal(pastDeadline.result.failedByTimeout, 3);

  // Mutual kill (playerHp = 0 && monsterHp = 0) -> counted as win!
  const mutualKill = await call({
    type: "runResume",
    id: 4,
    params: {
      ...baseReq,
      resumeState: {
        elapsedSeconds: 60,
        player: { currentHp: 0 },
        monster: { currentHp: 0 }
      }
    }
  });
  assert.equal(mutualKill.type, "resumeResult");
  assert.equal(mutualKill.result.successes, 3);
  assert.equal(mutualKill.result.failedByDeath, 0);
});
