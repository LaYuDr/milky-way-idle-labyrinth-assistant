const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { webcrypto } = require("node:crypto");

const { LABYRINTH_COMBAT_ROOM_TYPE, LABYRINTH_SKILLING_ROOM_TYPE } = require("../src/core/config.js");
const combatStats = require("../src/engine/combat-stats.js");
const { createCurveStore } = require("../src/engine/curve-store.js");
const {
  solveEnhancingClearStats,
  getSkillingCurve,
  lookupSkillingCurveStats,
  computeNonEnhancingClearStats,
  skillingSuccessChance,
  clearSkillingCache
} = require("../src/engine/skilling-solver.js");
const { createCombatWorkerPool } = require("../src/engine/combat-worker-pool.js");
const { createCurveEngine } = require("../src/engine/curve-engine.js");
const { createFingerprintTracker } = require("../src/game/fingerprint.js");
const { buildCombatGameDataSubset } = require("../src/game/state-reader.js");
const { createProgressTracker } = require("../src/live/progress-tracker.js");
const { createResultsStore } = require("../src/features/results-store.js");

const ROOT = path.join(__dirname, "..");
const combatGameData = JSON.parse(fs.readFileSync(path.join(ROOT, "test/fixtures/combat-game-data.json"), "utf8"));
const reference = require("./fixtures/combat-engine-reference.json");

// Minimal in-memory IndexedDB shim supporting curves + meta stores and usedAt index cursors.
function createFakeIndexedDB() {
  const databases = new Map();
  function makeReq() {
    return { result: undefined, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
  }
  function fire(fn, target) {
    queueMicrotask(() => {
      if (typeof fn === "function") fn({ target });
    });
  }
  return {
    open(name) {
      const req = makeReq();
      queueMicrotask(() => {
        let db = databases.get(name);
        const isNew = !db;
        if (isNew) {
          const stores = new Map();
          db = {
            stores,
            objectStoreNames: { contains: (storeName) => stores.has(storeName) },
            onversionchange: null,
            onclose: null,
            close() {},
            createObjectStore(storeName, opts = {}) {
              const map = new Map();
              const def = { name: storeName, keyPath: opts.keyPath || null, map, indexes: new Map() };
              stores.set(storeName, def);
              return {
                createIndex(indexName, keyPath) {
                  def.indexes.set(indexName, keyPath);
                }
              };
            },
            transaction(storeNames) {
              const tx = {
                oncomplete: null,
                onabort: null,
                onerror: null,
                aborted: false,
                pending: 0,
                abort() {
                  this.aborted = true;
                  fire(this.onabort, this);
                },
                doneOne() {
                  this.pending -= 1;
                  if (this.pending === 0 && !this.aborted) {
                    fire(this.oncomplete, this);
                  }
                },
                objectStore(storeName) {
                  const def = stores.get(storeName);
                  return {
                    get(key) {
                      const r = makeReq();
                      tx.pending += 1;
                      queueMicrotask(() => {
                        if (tx.aborted) return;
                        r.result = def.map.has(key) ? structuredClone(def.map.get(key)) : undefined;
                        if (r.onsuccess) r.onsuccess({ target: r });
                        tx.doneOne();
                      });
                      return r;
                    },
                    put(value, explicitKey) {
                      const key = def.keyPath ? value[def.keyPath] : explicitKey;
                      def.map.set(key, structuredClone(value));
                      const r = makeReq();
                      tx.pending += 1;
                      queueMicrotask(() => {
                        if (tx.aborted) return;
                        r.result = key;
                        if (r.onsuccess) r.onsuccess({ target: r });
                        tx.doneOne();
                      });
                      return r;
                    },
                    clear() {
                      def.map.clear();
                      const r = makeReq();
                      tx.pending += 1;
                      queueMicrotask(() => {
                        if (tx.aborted) return;
                        if (r.onsuccess) r.onsuccess({ target: r });
                        tx.doneOne();
                      });
                      return r;
                    },
                    index(indexName) {
                      const field = def.indexes.get(indexName);
                      return {
                        openCursor() {
                          const r = makeReq();
                          tx.pending += 1;
                          const entries = [...def.map.entries()].sort(
                            (a, b) => (a[1]?.[field] ?? 0) - (b[1]?.[field] ?? 0)
                          );
                          let pos = 0;
                          const step = () => {
                            queueMicrotask(() => {
                              if (tx.aborted) return;
                              if (pos >= entries.length) {
                                r.result = null;
                                if (r.onsuccess) r.onsuccess({ target: r });
                                tx.doneOne();
                                return;
                              }
                              const [k, v] = entries[pos];
                              let continued = false;
                              r.result = {
                                key: v[field],
                                primaryKey: k,
                                value: structuredClone(v),
                                delete() {
                                  def.map.delete(k);
                                },
                                continue() {
                                  continued = true;
                                  pos += 1;
                                  step();
                                }
                              };
                              if (r.onsuccess) r.onsuccess({ target: r });
                              if (!continued) tx.doneOne();
                            });
                          };
                          step();
                          return r;
                        }
                      };
                    }
                  };
                }
              };
              if (!Array.isArray(storeNames) || !storeNames.length) throw new Error("No stores");
              return tx;
            }
          };
          databases.set(name, db);
          req.result = db;
          if (req.onupgradeneeded) req.onupgradeneeded({ target: req });
        }
        req.result = db;
        if (req.onsuccess) req.onsuccess({ target: req });
      });
      return req;
    }
  };
}

function createVmWorker(workerBuffer, hooks = {}) {
  const code = Buffer.from(workerBuffer).toString("utf8");
  const target = new EventTarget();
  target.stopped = false;
  const self = {
    postMessage(message) {
      if (target.stopped) return;
      hooks.onWorkerPost?.(message);
      const ev = new Event("message");
      ev.data = structuredClone(message);
      queueMicrotask(() => {
        if (!target.stopped) target.dispatchEvent(ev);
      });
    }
  };
  vm.runInNewContext(code, {
    self,
    WebAssembly,
    TextEncoder,
    TextDecoder,
    structuredClone,
    crypto: webcrypto,
    performance
  });
  target.postMessage = (message) => {
    if (target.stopped) return;
    if (hooks.onHostPost?.(message, self) === false) return;
    Promise.resolve(self.onmessage({ data: structuredClone(message) })).catch((error) => {
      const errEv = new Event("error");
      errEv.message = error.message;
      target.dispatchEvent(errEv);
    });
  };
  target.terminate = () => {
    target.stopped = true;
    hooks.onTerminate?.();
  };
  return target;
}

test("combat-stats：Chan 二阶矩与协矩并行合并与单批整算逐项一致，缓冲区扩容与精化区间正确", () => {
  // Deterministic seed properties
  assert.equal(combatStats.chunkSeed(173, 0), 173);
  const seeds = new Set(Array.from({ length: 20 }, (_, i) => combatStats.chunkSeed(173, i)));
  assert.equal(seeds.size, 20);

  // Build synthetic per-trial durations & outcomes, split into 4 uneven chunks, compare Chan merge vs direct formula
  const rawSamples = Array.from({ length: 1000 }, (_, i) => {
    const win = i % 3 !== 0 ? 1 : 0;
    const death = !win && i % 2 === 0 ? 1 : 0;
    const timeout = !win && !death ? 1 : 0;
    const dur = win ? 25 + ((i * 17) % 70) : death ? 40 + ((i * 13) % 50) : 120;
    const xp = win ? [100 + i, 50, 200, 0, 150, 300, 0] : [0, 0, 0, 0, 0, 0, 0];
    return { win, death, timeout, dur, xp };
  });

  function directStats(samples) {
    const n = samples.length;
    let s = 0,
      d = 0,
      t = 0,
      tot = 0,
      minT = Infinity,
      maxT = 0;
    const xp = new Float64Array(7);
    for (const row of samples) {
      s += row.win;
      d += row.death;
      t += row.timeout;
      tot += row.dur;
      if (row.dur < minT) minT = row.dur;
      if (row.dur > maxT) maxT = row.dur;
      for (let k = 0; k < 7; k++) xp[k] += row.xp[k];
    }
    const meanT = tot / n;
    const meanY = s / n;
    let m2 = 0,
      co = 0;
    for (const row of samples) {
      m2 += (row.dur - meanT) ** 2;
      co += (row.dur - meanT) * (row.win - meanY);
    }
    return {
      trials: n,
      successes: s,
      failedByDeath: d,
      failedByTimeout: t,
      totalSpentSeconds: tot,
      minElapsedSeconds: minT,
      maxElapsedSeconds: maxT,
      durationM2SecondsSquared: m2,
      durationSuccessComomentSeconds: co,
      xp
    };
  }

  const whole = directStats(rawSamples);
  const splits = [
    rawSamples.slice(0, 123),
    rawSamples.slice(123, 373),
    rawSamples.slice(373, 700),
    rawSamples.slice(700)
  ].map(directStats);
  let merged = null;
  for (const part of splits) merged = combatStats.mergeStats(merged, part);

  assert.equal(merged.trials, whole.trials);
  assert.equal(merged.successes, whole.successes);
  assert.equal(merged.failedByDeath, whole.failedByDeath);
  assert.equal(merged.failedByTimeout, whole.failedByTimeout);
  assert.ok(Math.abs(merged.totalSpentSeconds - whole.totalSpentSeconds) < 1e-9);
  assert.equal(merged.minElapsedSeconds, whole.minElapsedSeconds);
  assert.equal(merged.maxElapsedSeconds, whole.maxElapsedSeconds);
  assert.ok(Math.abs(merged.durationM2SecondsSquared - whole.durationM2SecondsSquared) < 1e-7);
  assert.ok(Math.abs(merged.durationSuccessComomentSeconds - whole.durationSuccessComomentSeconds) < 1e-7);
  for (let k = 0; k < 7; k++) assert.ok(Math.abs(merged.xp[k] - whole.xp[k]) < 1e-9);

  // Buffer write, read, expand 300 -> 350, and transition refinement selection
  let buf = combatStats.createCurveBuffer(300);
  let view = new Float64Array(buf);
  for (let lv = 1; lv <= 300; lv++) {
    const wins = lv <= 150 ? 250 : lv >= 210 ? 0 : Math.round(((210 - lv) / 60) * 250);
    combatStats.writeLevel(view, lv, {
      trials: 250,
      successes: wins,
      failedByDeath: 0,
      failedByTimeout: 250 - wins,
      totalSpentSeconds: 250 * 40,
      minElapsedSeconds: 20,
      maxElapsedSeconds: 120,
      xp: [wins * 10, 0, 0, 0, 0, 0, 0]
    });
  }
  const refine = combatStats.selectRefinementLevels(view, 300, 2500);
  assert.equal(refine[0], 136, "includes 15-level guard below first mixed level 151");
  assert.equal(refine.at(-1), 224, "includes 15-level guard above last mixed level 209");
  assert.ok(!refine.includes(100), "skips deep 100% plateau");
  assert.ok(!refine.includes(280), "skips deep 0% plateau");

  const fullRefine = combatStats.selectRefinementLevels(view, 300, 2500, { forceFull: true });
  assert.equal(fullRefine.length, 300);

  buf = combatStats.expandCurveBuffer(buf, 350);
  view = new Float64Array(buf);
  assert.equal(view.length, 350 * combatStats.STRIDE);
  assert.equal(combatStats.readLevel(view, 150).successes, 250);
  assert.equal(combatStats.readLevel(view, 301), null);
});

test("curve-store：ArrayBuffer 整表持久化、防抖合批、LRU 淘汰与损坏恢复", async () => {
  let clock = 1000;
  const idb = createFakeIndexedDB();
  const store = createCurveStore({
    indexedDB: idb,
    maxEntries: 2,
    flushDelayMs: 10,
    now: () => (clock += 10)
  });

  const makeRec = (charId, monster, hash, val) => {
    const buffer = combatStats.createCurveBuffer(300);
    const view = new Float64Array(buffer);
    combatStats.writeLevel(view, 42, {
      trials: 250,
      successes: val,
      failedByDeath: 0,
      failedByTimeout: 250 - val,
      totalSpentSeconds: 10000,
      minElapsedSeconds: 20,
      maxElapsedSeconds: 120,
      xp: [100, 200, 300, 400, 500, 600, 700]
    });
    return {
      characterId: charId,
      monsterHrid: monster,
      profileHash: hash,
      engineSignature: "eng",
      gameDataHash: "gd",
      maxLevel: 300,
      baseTrials: 250,
      targetTrials: 2500,
      completedLevels: 1,
      refinedComplete: false,
      buffer
    };
  };

  store.schedulePut("c1:m1:h1", makeRec("c1", "m1", "h1", 200));
  store.schedulePut("c1:m2:h2", makeRec("c1", "m2", "h2", 150));
  await store.flush();

  // Touch m1 so m2 becomes the oldest
  const loaded1 = await store.get("c1:m1:h1");
  assert.ok(loaded1);
  assert.equal(combatStats.readLevel(new Float64Array(loaded1.buffer), 42).successes, 200);
  await store.flush();

  // Insert 3rd entry -> evicts m2 (LRU)
  await store.put("c1:m3:h3", makeRec("c1", "m3", "h3", 99));
  assert.equal(await store.get("c1:m2:h2"), null);
  assert.equal(combatStats.readLevel(new Float64Array((await store.get("c1:m1:h1")).buffer), 42).successes, 200);
  assert.equal(combatStats.readLevel(new Float64Array((await store.get("c1:m3:h3")).buffer), 42).successes, 99);

  store.close();
});

test("skilling 零分配双缓冲与强化 +5 标量展开：1~300 级与独立递推精确一致且支持动态扩表", () => {
  clearSkillingCache();

  // Reference exact DP for enhancing
  function refEnh(attempts, p, d, target = 5) {
    let dist = new Float64Array(target + 1);
    dist[0] = 1;
    let num = 0;
    for (let a = 1; a <= attempts; a++) {
      const nxt = new Float64Array(target + 1);
      for (let l = 0; l <= target; l++) {
        if (l === target) {
          nxt[target] += dist[target];
          continue;
        }
        nxt[Math.max(0, l - 1)] += dist[l] * (1 - p);
        nxt[Math.min(target, l + 1)] += dist[l] * p * (1 - d);
        nxt[Math.min(target, l + 2)] += dist[l] * p * d;
      }
      num += a * (nxt[target] - dist[target]);
      dist = nxt;
    }
    return { clearChance: dist[target], expectedAttemptsOnClear: dist[target] > 0 ? num / dist[target] : null };
  }

  for (const [p, d, attempts] of [
    [0.55, 0.1, 15],
    [0.82, 0.35, 30],
    [0.05, 0.2, 20],
    [1.0, 0.5, 12]
  ]) {
    const fast = solveEnhancingClearStats(attempts, p, d, 5, 0);
    const ref = refEnh(attempts, p, d, 5);
    assert.ok(Math.abs(fast.clearChance - ref.clearChance) < 1e-14);
    if (ref.expectedAttemptsOnClear !== null) {
      assert.ok(Math.abs(fast.expectedAttemptsOnClear - ref.expectedAttemptsOnClear) < 1e-12);
    }
  }

  // Skilling 1..300 curve + dynamic expansion beyond 300
  const profile = {
    coreProfileKey: "milking|0|120|240|100000000|200000000|24",
    isEnhancing: false,
    effectiveSkillLevel: 120,
    successBonus: 0.1,
    doubleChance: 0.2,
    attempts: 24,
    progressPerSuccess: 240
  };
  const curve300 = getSkillingCurve(profile, 300);
  assert.equal(curve300.maxLevel, 300);
  const lv120 = lookupSkillingCurveStats(profile, 120);
  const direct120 = computeNonEnhancingClearStats({
    attempts: 24,
    successChance: skillingSuccessChance(0.7 * (1 + 0.1)),
    doubleChance: 0.2,
    progressPerSuccess: 240,
    targetProgress: 1200
  });
  assert.ok(Math.abs(lv120.clearChance - direct120.clearChance) < 1e-15);

  const lv340 = lookupSkillingCurveStats(profile, 340);
  assert.ok(lv340 && lv340.clearChance >= 0 && lv340.clearChance <= 1);
  assert.ok(getSkillingCurve(profile, 300).maxLevel >= 340);
});

test("原生 Worker 批处理零拷贝 + CurveEngine：渐进两阶段建表、跨会话复活与悬停按需升级对比", async () => {
  const stats = { batchRuns: 0, singleRuns: 0, progressMsgs: 0 };
  const idb = createFakeIndexedDB();
  const refDto = structuredClone(reference.cases[0].params.playerDto);
  const rawGameData = JSON.stringify(combatGameData);
  const gameSubset = buildCombatGameDataSubset(combatGameData);

  // Realistic character state producing the reference case 0 build
  const fakeProfile = {
    characterId: "char-curve-1",
    monsterHrid: "/monsters/shadow_archer",
    profileHash: "test-profile-hash-1",
    playerProfileHash: "test-profile-hash-1",
    curveKey: "char-curve-1:/monsters/shadow_archer:test-profile-hash-1",
    engineSignature: "test-sig-v1",
    gameDataHash: "test-gd-hash-1",
    playerData: {
      playerDto: refDto,
      loadoutInfo: { loadoutId: 1, loadout: { name: "TestBow" }, source: "room", selectedLoadoutId: 1 }
    },
    playerDto: refDto,
    mazeCrateItemHrids: [],
    combatCrate: { combatCrateItemHrids: [], combatBuffs: [], combatCrateSignature: "" },
    combatCrateSignature: "",
    guildCombatShrineLevels: {},
    labyrinthUpgradeLevels: {}
  };

  function createEnv() {
    const storageMap = new Map();
    const storage = {
      getItem: (k) => storageMap.get(k) ?? null,
      setItem: (k, v) => storageMap.set(k, v),
      rawGet: (k) => storageMap.get(k) ?? null,
      rawSet: (k, v) => storageMap.set(k, v)
    };
    const stateReader = {
      getInitClientData: () => combatGameData,
      getCombatGameDataSubset: () => gameSubset,
      getCachedInitClientDataRaw: () => rawGameData
    };
    const win = {
      crypto: webcrypto,
      indexedDB: idb,
      navigator: { hardwareConcurrency: 4, deviceMemory: 8 },
      performance,
      setTimeout,
      clearTimeout,
      document: { hidden: false, addEventListener() {}, removeEventListener() {} },
      addEventListener() {},
      removeEventListener() {}
    };
    const workerPool = createCombatWorkerPool({
      win,
      storage,
      stateReader,
      getIdentity: () => "char-curve-1",
      workerFactory: (workerBuffer) =>
        createVmWorker(workerBuffer, {
          onHostPost: (message) => {
            if (message.type === "runBatch") stats.batchRuns += 1;
            if (message.type === "run") stats.singleRuns += 1;
          },
          onWorkerPost: (message) => {
            if (message.type === "progress" || message.type === "batchProgress") stats.progressMsgs += 1;
          }
        })
    });
    const curveStore = createCurveStore({ indexedDB: idb, flushDelayMs: 50 });
    const fingerprintTracker = {
      extractCombatProfile: () => fakeProfile
    };
    const curveEngine = createCurveEngine({
      workerPool,
      curveStore,
      fingerprintTracker,
      stateReader,
      storage,
      win,
      doc: win.document,
      getIdentity: () => "char-curve-1",
      getTargetTrials: () => 50
    });
    return { workerPool, curveEngine, curveStore };
  }

  const hoverUpgradeLevels = {
    "/labyrinth_upgrades/combat_damage": 1,
    "/labyrinth_upgrades/attack_speed": 12,
    "/labyrinth_upgrades/cast_speed": 12,
    "/labyrinth_upgrades/critical_rate": 12
  };

  const env1 = createEnv();
  try {
    // 1. Two-stage adaptive build across levels 1..30 (base 50, refine transition to 150)
    const curve = await env1.curveEngine.buildCombatCurve(fakeProfile, {
      minLevel: 1,
      maxLevel: 30,
      baseTrials: 50,
      targetTrials: 150,
      batchSize: 5,
      priority: 1
    });
    assert.ok(stats.batchRuns > 0, "uses native Worker runBatch protocol");
    assert.equal(curve.refinedComplete, true);
    // Lv.1 is mixed (~55% win rate) -> must be refined to 150 trials!
    const lv1 = env1.curveEngine.lookupCombatLevelSync(fakeProfile, 1, 1);
    assert.equal(lv1.trials, 150);
    assert.ok(lv1.successes > 0 && lv1.successes < 150);
    // Lv.28 is far into 0% plateau (outside 15-level buffer from Lv.1..5 transition) -> stays at 50 trials!
    const lv28 = env1.curveEngine.lookupCombatLevelSync(fakeProfile, 28, 1);
    assert.equal(lv28.trials, 50);
    assert.equal(lv28.successes, 0);

    // 2. Verify flush + reload in a fresh session revives the full curve with 0 new worker runs!
    await env1.curveEngine.flush();
    const batchBeforeReload = stats.batchRuns;
    const env2 = createEnv();
    try {
      const res = await env2.curveEngine.queryCombatRoomViaCurve(
        {},
        combatGameData,
        { roomType: LABYRINTH_COMBAT_ROOM_TYPE, monsterHrid: "/monsters/shadow_archer", recommendedLevel: 1 },
        new Map(),
        null,
        150,
        "0,0",
        { profile: fakeProfile }
      );
      assert.equal(stats.batchRuns, batchBeforeReload, "0 simulations needed after IndexedDB curve reload");
      assert.equal(res.combatMeta.trials, 150);
      assert.equal(res.combatMeta.successes, lv1.successes);

      // 3. On-demand hover upgrade impact computes only non-maxed upgrades and caches hits
      const beforeHover = stats.batchRuns;
      const room = {
        roomType: LABYRINTH_COMBAT_ROOM_TYPE,
        monsterHrid: "/monsters/shadow_archer",
        recommendedLevel: 1
      };
      const hover1 = await env2.curveEngine.ensureCombatUpgradeImpactOnHover({}, combatGameData, room, {
        trials: 50,
        profile: fakeProfile,
        labyrinthUpgradeLevels: hoverUpgradeLevels
      });
      assert.ok(Number.isFinite(hover1.upgradeImpact["/labyrinth_upgrades/combat_damage"].clearChance));
      assert.equal(hover1.upgradeImpact["/labyrinth_upgrades/attack_speed"].cost, null);
      assert.equal(stats.batchRuns, beforeHover + 1);
      const hover2 = await env2.curveEngine.ensureCombatUpgradeImpactOnHover({}, combatGameData, room, {
        trials: 50,
        profile: fakeProfile,
        labyrinthUpgradeLevels: hoverUpgradeLevels
      });
      assert.equal(stats.batchRuns, beforeHover + 1, "second hover hits cache");
      assert.equal(
        hover2.upgradeImpact["/labyrinth_upgrades/combat_damage"].clearChance,
        hover1.upgradeImpact["/labyrinth_upgrades/combat_damage"].clearChance
      );
      assert.equal(hover1.profileHash, fakeProfile.profileHash);
      assert.equal(hover1.baseResult.combatMeta.trials, 150);

      // 4. Hovering a room with fewer curve samples (50 < 120) refines baseResult to align with upgrade trials
      const lowRoom = {
        roomType: LABYRINTH_COMBAT_ROOM_TYPE,
        monsterHrid: "/monsters/shadow_archer",
        recommendedLevel: 28
      };
      assert.equal(env2.curveEngine.lookupCombatLevelSync(fakeProfile, 28, 1).trials, 50);
      const hoverRefined = await env2.curveEngine.ensureCombatUpgradeImpactOnHover({}, combatGameData, lowRoom, {
        trials: 120,
        profile: fakeProfile,
        labyrinthUpgradeLevels: hoverUpgradeLevels
      });
      assert.equal(hoverRefined.profileHash, fakeProfile.profileHash);
      assert.equal(hoverRefined.baseResult.combatMeta.trials, 120);
      assert.equal(env2.curveEngine.lookupCombatLevelSync(fakeProfile, 28, 1).trials, 120);

      // 5. Extreme 0%/100% rooms stop at 250 base trials under allowExtremeBaseHit without refining to 2500
      const extremeRoom = {
        roomType: LABYRINTH_COMBAT_ROOM_TYPE,
        monsterHrid: "/monsters/shadow_archer",
        recommendedLevel: 29
      };
      const extremeRes = await env2.curveEngine.queryCombatRoomViaCurve(
        {},
        combatGameData,
        extremeRoom,
        new Map(),
        null,
        2500,
        "0,1",
        { profile: fakeProfile, allowExtremeBaseHit: true }
      );
      assert.equal(extremeRes.combatMeta.trials, 250);
      assert.equal(extremeRes.combatMeta.successes, 0);
      assert.ok(env2.curveEngine.lookupCombatLevelSync(fakeProfile, 29, 2500, { allowExtremeBase: true }));
      assert.equal(env2.curveEngine.lookupCombatLevelSync(fakeProfile, 29, 2500), null);
    } finally {
      env2.curveEngine.dispose();
      env2.workerPool.dispose();
    }
  } finally {
    env1.curveEngine.dispose();
    env1.workerPool.dispose();
  }
});

test("profile-fingerprint：仅在对应房型属性变化时触发局部变更，经验条与无关装备不触发", () => {
  const tracker = createFingerprintTracker({ getCachedInitClientDataRaw: () => '{"v":1}' });
  const state = {
    character: { id: "char-1" },
    characterSkillMap: {
      "/skills/milking": { level: 100, experience: 1000 },
      "/skills/foraging": { level: 100, experience: 1000 },
      "/skills/stamina": { level: 100 },
      "/skills/intelligence": { level: 100 },
      "/skills/attack": { level: 100 },
      "/skills/melee": { level: 100 },
      "/skills/defense": { level: 100 },
      "/skills/ranged": { level: 100 },
      "/skills/magic": { level: 100 }
    },
    characterSetting: {
      labyrinthLoadoutShadowArcher: 1,
      labyrinthLoadoutCyclops: 2
    },
    characterLoadoutDict: {
      1: {
        id: 1,
        actionTypeHrid: "/action_types/combat",
        useExactEnhancement: true,
        wearableMap: {
          "/item_locations/main_hand": "1::/item_locations/main_hand::/items/cheese_sword::10"
        },
        abilityMap: {}
      },
      2: {
        id: 2,
        actionTypeHrid: "/action_types/combat",
        useExactEnhancement: true,
        wearableMap: {
          "/item_locations/main_hand": "1::/item_locations/main_hand::/items/cheese_sword::12"
        },
        abilityMap: {}
      }
    }
  };
  const initData = {
    itemDetailMap: {
      "/items/cheese_sword": {
        hrid: "/items/cheese_sword",
        equipmentDetail: { type: "/equipment_types/main_hand", combatStats: {} }
      }
    },
    abilityDetailMap: {}
  };

  // Baseline capture
  const first = tracker.detectRoomProfileChanges(state, initData);
  assert.equal(first.identityChanged, true);

  // No attribute changes (e.g. floor changed / XP ticked) -> 0 changes
  state.characterSkillMap["/skills/milking"].experience = 2500;
  state.characterLabyrinth = { currentFloor: 5 };
  const same = tracker.detectRoomProfileChanges(state, initData);
  assert.equal(same.identityChanged, false);
  assert.deepEqual(same.changedSkills, []);
  assert.deepEqual(same.changedMonsters, []);

  // Only milking leveled up -> only milking changes!
  state.characterSkillMap["/skills/milking"].level = 101;
  const skillUp = tracker.detectRoomProfileChanges(state, initData);
  assert.deepEqual(skillUp.changedSkills, ["/skills/milking"]);
  assert.deepEqual(skillUp.changedMonsters, []);

  // Only cyclops weapon enhanced -> only cyclops changes!
  state.characterLoadoutDict[2].wearableMap["/item_locations/main_hand"] =
    "1::/item_locations/main_hand::/items/cheese_sword::13";
  const gearUp = tracker.detectRoomProfileChanges(state, initData);
  assert.deepEqual(gearUp.changedSkills, []);
  assert.deepEqual(gearUp.changedMonsters, ["/monsters/cyclops"]);
});

test("combat-worker-pool 优先级队列：P0 立即抢占 P2 排队任务；热保活定时器按需回收与取消", async () => {
  const order = [];
  let holdFirst = null;
  const stopped = [];
  const timers = new Map();
  let nextTimerId = 0;
  const gameSubset = buildCombatGameDataSubset(combatGameData);

  const win = {
    crypto: webcrypto,
    navigator: { hardwareConcurrency: 2, deviceMemory: 8 },
    performance,
    setTimeout: (fn, delay) => {
      const id = ++nextTimerId;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeout: (id) => timers.delete(id)
  };
  const pool = createCombatWorkerPool({
    win,
    stateReader: {
      getInitClientData: () => combatGameData,
      getCombatGameDataSubset: () => gameSubset,
      getCachedInitClientDataRaw: () => "raw-v1"
    },
    workerFactory: (workerBuffer) =>
      createVmWorker(workerBuffer, {
        onHostPost: (m, self) => {
          if (m.type === "run") {
            order.push(m.params.mazeDifficulty);
            if (m.params.mazeDifficulty === 10 && !holdFirst) {
              holdFirst = () => void self.onmessage({ data: structuredClone(m) });
              return false;
            }
          }
          return true;
        },
        onTerminate: () => stopped.push(1)
      })
  });

  try {
    const base = { ...reference.cases[0].params, trials: 5 };
    const pRunning = pool.runSingle({ ...base, mazeDifficulty: 10, priority: 2 });
    while (!holdFirst) {
      await new Promise((r) => {
        setTimeout(r, 2);
      });
    }
    const pLow = pool.runSingle({ ...base, mazeDifficulty: 20, priority: 2 });
    const pHigh = pool.runSingle({ ...base, mazeDifficulty: 30, priority: 0 });
    await new Promise((r) => {
      setTimeout(r, 5);
    });
    holdFirst();
    await Promise.all([pRunning, pLow, pHigh]);
    // Lv.10 started first; while it blocked the single worker, Lv.30 (P0) jumped ahead of Lv.20 (P2)!
    assert.deepEqual(order, [10, 30, 20]);

    // Warm pool idle release timer only fires after delay when >1 slots exist
    win.navigator = { hardwareConcurrency: 8, deviceMemory: 8 };
    await Promise.all([
      pool.runSingle({ ...base, mazeDifficulty: 1, parallel: true }),
      pool.runSingle({ ...base, mazeDifficulty: 2, parallel: true })
    ]);
    const stoppedBefore = stopped.length;
    pool.scheduleIdleRelease(60000);
    const releaseEntry = [...timers.values()].find((t) => t.delay === 60000);
    assert.ok(releaseEntry, "scheduled 60s idle worker release");
    releaseEntry.fn();
    assert.ok(stopped.length > stoppedBefore, "idle release terminated extra worker slots");

    // Cancel queued P2 jobs without disrupting an in-flight P0 job
    win.navigator = { hardwareConcurrency: 2, deviceMemory: 8 };
    const origRun = order.length;
    holdFirst = null;
    const pForeground = pool.runSingle({ ...base, mazeDifficulty: 10, priority: 0 });
    while (!holdFirst) {
      await new Promise((r) => {
        setTimeout(r, 2);
      });
    }
    const pQueuedBg = pool.runSingle({ ...base, mazeDifficulty: 50, priority: 2 });
    while (pool.getConcurrencyState().queued < 1) {
      await new Promise((r) => {
        setTimeout(r, 2);
      });
    }
    const removed = pool.cancelQueuedByPriority(2);
    assert.equal(removed, 1, "should cancel queued P2 job");
    await assert.rejects(pQueuedBg, /后台预计算已取消/);
    holdFirst();
    await pForeground;
    assert.ok(order.length > origRun, "foreground P0 job completed normally");
  } finally {
    pool.dispose();
  }
});

test("progress-tracker：运行期间新地块防抖队列不丢失，空闲后即使无新增格子也能恢复触发重算", () => {
  const timers = new Map();
  let nextId = 0;
  const runs = [];
  let manualRunning = false;
  const state = {
    character: { id: "char-auto" },
    characterLabyrinth: {
      startedAt: "run1",
      currentFloor: 2,
      roomData: [
        [
          { roomType: LABYRINTH_COMBAT_ROOM_TYPE, monsterHrid: "/monsters/cyclops", recommendedLevel: 40 },
          { roomType: LABYRINTH_SKILLING_ROOM_TYPE, skillHrid: "/skills/milking", recommendedLevel: 40 }
        ]
      ]
    }
  };
  const tracker = createProgressTracker({
    getGameState: () => state,
    getInitClientData: () => ({ v: 1 }),
    getIdentity: () => "char-auto",
    isManualUpdateRunning: () => manualRunning,
    onAutoRecalcRooms: (keys) => runs.push(keys),
    timers: {
      setTimeout(fn, delay) {
        const id = ++nextId;
        timers.set(id, { fn, delay });
        return id;
      },
      clearTimeout: (id) => timers.delete(id)
    }
  });

  // Initial tile discovery schedules debounce timer with ["0,0", "1,0"]
  tracker.scheduleAutoRecalcIfNeeded(state);
  assert.equal(timers.size, 1);

  // Manual update starts before timer fires: timer firing while busy must NOT drop queued keys
  manualRunning = true;
  const [firstTimer] = [...timers.values()];
  timers.clear();
  firstTimer.fn();
  assert.equal(runs.length, 0);

  // Baseline advances so getNewCalculableRoomKeys() would return [] now, then manual update finishes
  tracker.updateAutoRecalcBaseline(state);
  manualRunning = false;
  tracker.scheduleAutoRecalcIfNeeded(state);
  assert.equal(timers.size, 1, "pending keys preserved across busy manual update trigger debounce once idle");
  const [secondTimer] = [...timers.values()];
  timers.clear();
  secondTimer.fn();
  assert.deepEqual(runs, [["0,0", "1,0"]]);

  tracker.destroy();
});

test("fingerprint + resultsStore：迷宫战斗属性升级后自动失效受影响战斗房结果并保留未受影响房间", () => {
  const storeMap = new Map();
  const storage = {
    getItem: (k) => storeMap.get(k) ?? null,
    setItem: (k, v) => storeMap.set(k, v),
    removeItem: (k) => storeMap.delete(k)
  };
  const state = {
    character: { id: "char-1" },
    characterInfo: { labyrinthCombatDamageLevel: 0 },
    characterLabyrinth: {
      startedAt: "run1",
      currentFloor: 3,
      roomData: [
        [
          { roomType: LABYRINTH_COMBAT_ROOM_TYPE, monsterHrid: "/monsters/cyclops", recommendedLevel: 154 },
          { roomType: LABYRINTH_SKILLING_ROOM_TYPE, skillHrid: "/skills/milking", recommendedLevel: 154 }
        ]
      ]
    },
    characterSkillMap: {
      "/skills/milking": { level: 100 },
      "/skills/stamina": { level: 100 },
      "/skills/intelligence": { level: 100 },
      "/skills/attack": { level: 100 },
      "/skills/melee": { level: 100 },
      "/skills/defense": { level: 100 },
      "/skills/ranged": { level: 100 },
      "/skills/magic": { level: 100 }
    },
    characterSetting: { labyrinthLoadoutCyclops: 1 },
    characterLoadoutDict: {
      1: {
        id: 1,
        actionTypeHrid: "/action_types/combat",
        wearableMap: { "/item_locations/main_hand": "1::/item_locations/main_hand::/items/cheese_sword::10" },
        abilityMap: {}
      }
    }
  };
  const initData = {
    itemDetailMap: {
      "/items/cheese_sword": {
        hrid: "/items/cheese_sword",
        equipmentDetail: { type: "/equipment_types/main_hand", combatStats: {} }
      }
    },
    abilityDetailMap: {}
  };

  const fpTracker = createFingerprintTracker({ storage });
  const resultsStore = createResultsStore({
    storage,
    getIdentity: () => "char-1",
    getGameState: () => state,
    getInitClientData: () => initData,
    getLatestCombatProfileHash: (hrid) => fpTracker.getLatestCombatProfileHash(hrid),
    getLatestSkillProfileKey: (hrid) => fpTracker.getLatestSkillProfileKey(hrid)
  });

  resultsStore.syncRoomResultScope(state);
  const baseDiff = fpTracker.detectRoomProfileChanges(state, initData);
  const cyclopsHash0 = baseDiff.combatProfiles.get("/monsters/cyclops").profileHash;
  const milkKey0 = baseDiff.skillProfiles.get("/skills/milking").fullProfileKey;

  resultsStore.saveRoomResult(
    state,
    "0,0",
    { clearChance: 0.332, expectedSecondsPerClear: 300 },
    {
      combatPreview: {
        type: "combat",
        monsterHrid: "/monsters/cyclops",
        combatModelSignature: "mwi-labyrinth-unified-v2",
        profileHash: cyclopsHash0
      }
    }
  );
  resultsStore.saveRoomResult(
    state,
    "1,0",
    { clearChance: 0.9, expectedSecondsPerClear: 80 },
    {
      skillingPreview: {
        type: "skilling",
        skillId: "milking",
        upgradePreviewVersion: 1,
        profileKey: milkKey0
      }
    }
  );
  assert.equal(resultsStore.hasSavedRoomResult(state, "0,0"), true);
  assert.equal(resultsStore.hasSavedRoomResult(state, "1,0"), true);

  // Combat damage upgrade purchased -> cyclops profile hash changes, milking stays untouched
  state.characterInfo.labyrinthCombatDamageLevel = 1;
  const nextDiff = fpTracker.detectRoomProfileChanges(state, initData);
  assert.ok(nextDiff.changedMonsters.includes("/monsters/cyclops"));
  assert.deepEqual(nextDiff.changedSkills, []);
  assert.equal(resultsStore.hasSavedRoomResult(state, "0,0"), false);
  assert.equal(resultsStore.hasSavedRoomResult(state, "1,0"), true);

  resultsStore.invalidateSavedRoomKeys(state, ["0,0"]);
  assert.equal(resultsStore.getSavedRoomResult(state, "0,0"), null);
  assert.ok(resultsStore.getSavedRoomResult(state, "1,0"));

  resultsStore.destroy();
});
