const test = require("node:test");
const assert = require("node:assert/strict");
const rules = require("../src/planner/rules.js");
const rulesExt = require("../tools/harness/sandbox/rules-ext.js");
const S = require("../tools/harness/sandbox/engine.js");
const core = require("../src/planner/path-solver.js");

// Verbatim reference implementation of game client functions (game-readable.js L4540-4815, L46904-47877).
function createClientOracle(setting, effectiveLevels) {
  const SHROUD_CAPS = { "/items/basic_shroud": 50, "/items/advanced_shroud": 100, "/items/expert_shroud": 999 };
  const PATTERNS = {
    "/items/basic_beacon": [
      [0, -1],
      [-1, 0],
      [0, 0],
      [1, 0],
      [0, 1]
    ],
    "/items/advanced_beacon": [
      [-1, -1],
      [0, -1],
      [1, -1],
      [-1, 0],
      [0, 0],
      [1, 0],
      [-1, 1],
      [0, 1],
      [1, 1]
    ],
    "/items/expert_beacon": [
      [-2, 0],
      [-1, 0],
      [0, 0],
      [1, 0],
      [2, 0],
      [-1, 1],
      [0, 1],
      [1, 1],
      [-1, -1],
      [0, -1],
      [1, -1],
      [0, 2],
      [0, -2]
    ]
  };
  const getGridSize = (e) => (!e || e <= 0 ? 4 : e >= 5 ? 8 : 3 + e);
  const getRoomAt = (e, t, a) => (e && e[a] && e[a][t] ? e[a][t] : null);
  const isRoomVisible = (e, t, a) => {
    if (!e) return false;
    const i = getRoomAt(e.roomData, t, a);
    return Boolean(i && Object.keys(i).length > 0);
  };
  const isRoomCleared = (e, t, a) => {
    if (!e) return false;
    const i = getRoomAt(e.roomData, t, a);
    return i?.isCleared === true;
  };
  const getShroudSuccessRate = (e, t) => {
    if (!e || !t) return 1;
    const a = SHROUD_CAPS[e];
    if (a === undefined) return 1;
    if (t <= a) return 1;
    return 1 - Math.min(0.02 * (t - a), 1);
  };
  const getBeaconRevealRooms = (e, t, a) => {
    if (!e || !e.beaconItemHrid) return [];
    const i = getGridSize(e.currentFloor || 1);
    const s = PATTERNS[e.beaconItemHrid] || PATTERNS["/items/basic_beacon"];
    const n = [];
    for (const [r, o] of s) {
      const nx = t + r;
      const ny = a + o;
      if (nx >= 0 && nx < i && ny >= 0 && ny < i) {
        if ((nx === i - 1 && ny === i - 1) || isRoomVisible(e, nx, ny)) continue;
        n.push({ x: nx, y: ny });
      }
    }
    return n;
  };
  const getRoomTypeKeyFromRoom = (e) => {
    if (!e) return null;
    if (e.roomType === rules.ROOM_TYPE.SKILLING && e.skillHrid) return e.skillHrid.split("/").at(-1);
    if (e.roomType === rules.ROOM_TYPE.COMBAT && e.monsterHrid) return e.monsterHrid.split("/").at(-1);
    return null;
  };
  const wouldRoomBeSkipped = (e) => {
    if (!e) return false;
    if (e.roomType !== rules.ROOM_TYPE.SKILLING && e.roomType !== rules.ROOM_TYPE.COMBAT) return false;
    const key = getRoomTypeKeyFromRoom(e);
    if (!key) return false;
    const threshold = setting.skipThresholds[key];
    const eff = effectiveLevels[key] || 0;
    return (e.recommendedLevel || 0) - eff >= threshold;
  };
  const getClearedRoomSet = (e, t) => {
    const a = new Set();
    if (!e || !e.roomData) return a;
    for (let s = 0; s < t; s++) {
      for (let x = 0; x < t; x++) {
        const r = getRoomAt(e.roomData, x, s);
        if (r && r.isCleared) a.add(`${x},${s}`);
      }
    }
    return a;
  };
  const getConnectedClearedRoomSet = (e, t) => {
    const a = getClearedRoomSet(e, t);
    const i = new Set();
    if (!a.has("0,0")) return i;
    const s = [{ x: 0, y: 0 }];
    i.add("0,0");
    const dirs = [
      { dx: 0, dy: 1 },
      { dx: 0, dy: -1 },
      { dx: 1, dy: 0 },
      { dx: -1, dy: 0 }
    ];
    while (s.length > 0) {
      const cur = s.shift();
      for (const d of dirs) {
        const nx = cur.x + d.dx;
        const ny = cur.y + d.dy;
        if (nx < 0 || nx >= t || ny < 0 || ny >= t) continue;
        const k = `${nx},${ny}`;
        if (!i.has(k) && a.has(k)) {
          i.add(k);
          s.push({ x: nx, y: ny });
        }
      }
    }
    return i;
  };
  const isAdjacentToSet = (e, t, a, i) => {
    for (const [dx, dy] of [
      [0, 1],
      [0, -1],
      [-1, 0],
      [1, 0]
    ]) {
      const nx = e + dx;
      const ny = t + dy;
      if (nx >= 0 && nx < i && ny >= 0 && ny < i && a.has(`${nx},${ny}`)) return true;
    }
    return false;
  };
  const isRoomPathable = (e, t, a, i, s) => {
    const n = a?.roomData;
    if (!n) return false;
    const r = getRoomAt(n, e, t);
    if (r) {
      if (r.roomType === rules.ROOM_TYPE.START) return false;
      if (r.isCleared) return false;
      if (!setting.manualPathIgnoreSkip && wouldRoomBeSkipped(r)) return false;
    }
    const o = getClearedRoomSet(a, s);
    const l = getConnectedClearedRoomSet(a, s);
    if (isAdjacentToSet(e, t, l, s)) return true;
    const c = new Set(l);
    const dirs = [
      { dx: 0, dy: 1 },
      { dx: 0, dy: -1 },
      { dx: 1, dy: 0 },
      { dx: -1, dy: 0 }
    ];
    for (const h of i || []) {
      c.add(`${h.x},${h.y}`);
      const q = [{ x: h.x, y: h.y }];
      while (q.length > 0) {
        const cur = q.shift();
        for (const d of dirs) {
          const nx = cur.x + d.dx;
          const ny = cur.y + d.dy;
          if (nx < 0 || nx >= s || ny < 0 || ny >= s) continue;
          const k = `${nx},${ny}`;
          if (o.has(k) && !c.has(k)) {
            c.add(k);
            q.push({ x: nx, y: ny });
          }
        }
      }
      if (isAdjacentToSet(e, t, c, s)) return true;
    }
    return false;
  };
  const isValidShroudTarget = (e, t, a, i) => {
    if (isRoomCleared(a, e, t)) return false;
    if (!isRoomVisible(a, e, t)) return false;
    const s = getRoomAt(i, e, t);
    if (!s) return false;
    if (s.roomType !== rules.ROOM_TYPE.SKILLING && s.roomType !== rules.ROOM_TYPE.COMBAT) return false;
    return getShroudSuccessRate(a.shroudItemHrid, s.recommendedLevel) > 0;
  };
  const canMakeAdditionalProgress = (e) => {
    if (!e) return false;
    if (e.torchCount <= 0) return false;
    const t = getGridSize(e.currentFloor || 1);
    const a = e.roomData;
    if (isRoomCleared(e, t - 1, t - 1)) return true;
    if (e.shroudCount > 0) return true;
    const i = getConnectedClearedRoomSet(e, t);
    const s = setting.maxAttemptsPerRoom ?? 1;
    for (let y = 0; y < t; y++) {
      for (let x = 0; x < t; x++) {
        const r = getRoomAt(a, x, y);
        if (r && !r.isCleared && r.roomType !== rules.ROOM_TYPE.START && isAdjacentToSet(x, y, i, t)) {
          if (r.roomType === rules.ROOM_TYPE.TREASURE || r.roomType === rules.ROOM_TYPE.DESCEND) return true;
          if (!wouldRoomBeSkipped(r) && !((r.failCount || 0) >= s)) return true;
        }
      }
    }
    return false;
  };
  return {
    getGridSize,
    isRoomPathable,
    isValidShroudTarget,
    getShroudSuccessRate,
    getBeaconRevealRooms,
    wouldRoomBeSkipped,
    canMakeAdditionalProgress
  };
}

test("共享规则内核与客户端原逻辑在 240 个随机局面上完全一致（含孤岛吸收）", () => {
  const shroudTiers = ["/items/basic_shroud", "/items/advanced_shroud", "/items/expert_shroud"];
  const beaconTiers = ["/items/basic_beacon", "/items/advanced_beacon", "/items/expert_beacon"];

  for (let floor = -1; floor <= 15; floor++) {
    assert.equal(rules.getGridSize(floor), createClientOracle({}, {}).getGridSize(floor));
  }

  for (let trial = 0; trial < 240; trial++) {
    const rng = rules.createCounterRng(90000 + trial, "test", trial, 0, 0, 0);
    const floor = rng.int(1, 12);
    const size = rules.getGridSize(floor);
    const generated = S.generateFloor(floor, 50000 + trial);

    // Randomize visibility, cleared islands, fail counts, and settings.
    const roomData = generated.roomData.map((row, y) =>
      row.map((room, x) => {
        if (x === 0 && y === 0) return { roomType: rules.ROOM_TYPE.START, isCleared: true };
        const visible = rng.next() < 0.65;
        if (!visible) return {};
        const isCleared = rng.next() < 0.25;
        return {
          roomType: room.roomType,
          ...(room.skillHrid ? { skillHrid: room.skillHrid } : {}),
          ...(room.monsterHrid ? { monsterHrid: room.monsterHrid } : {}),
          ...(room.recommendedLevel ? { recommendedLevel: room.recommendedLevel } : {}),
          isCleared,
          entryCount: isCleared ? 1 : rng.int(0, 2),
          failCount: isCleared ? 0 : rng.int(0, 4)
        };
      })
    );

    const skipThresholds = {};
    const effectiveLevels = {};
    for (const s of rules.SKILL_ROOMS) {
      skipThresholds[s.key] = rng.int(10, 120);
      effectiveLevels[s.key] = rng.int(80, 160);
    }
    for (const c of rules.COMBAT_ROOMS) {
      skipThresholds[c.key] = rng.int(10, 120);
      effectiveLevels[c.key] = rng.int(80, 160);
    }

    const setting = {
      skipThresholds,
      manualPathIgnoreSkip: rng.next() < 0.4,
      maxAttemptsPerRoom: rng.int(1, 5)
    };
    const lab = {
      currentFloor: floor,
      roomData,
      torchCount: rng.next() < 0.15 ? 0 : rng.int(1, 30),
      shroudCount: rng.next() < 0.5 ? 0 : rng.int(1, 5),
      shroudItemHrid: rng.pick(shroudTiers),
      beaconItemHrid: rng.pick(beaconTiers)
    };

    const oracle = createClientOracle(setting, effectiveLevels);
    const opts = {
      skipThresholds,
      effectiveLevels,
      manualPathIgnoreSkip: setting.manualPathIgnoreSkip,
      maxAttemptsPerRoom: setting.maxAttemptsPerRoom
    };

    // Build a realistic random path queue (some adjacent to cleared islands!).
    const path = [];
    for (let step = 0; step < 5; step++) {
      const cand = [];
      for (let y = 0; y < size; y++) {
        for (let x = 0; x < size; x++) {
          if (!path.some((p) => p.x === x && p.y === y) && oracle.isRoomPathable(x, y, lab, path, size)) {
            cand.push({ x, y });
          }
        }
      }
      if (!cand.length) break;
      path.push(rng.pick(cand));
    }

    assert.equal(
      rulesExt.canMakeAdditionalProgress(lab, opts),
      oracle.canMakeAdditionalProgress(lab),
      `canMakeAdditionalProgress mismatch on trial ${trial}`
    );

    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        assert.equal(
          rulesExt.isRoomPathable(x, y, lab, path, size, opts),
          oracle.isRoomPathable(x, y, lab, path, size),
          `isRoomPathable mismatch at (${x},${y}) trial ${trial}`
        );
        assert.equal(
          rules.isValidShroudTarget(x, y, lab),
          oracle.isValidShroudTarget(x, y, lab, roomData),
          `isValidShroudTarget mismatch at (${x},${y}) trial ${trial}`
        );
        assert.deepEqual(
          rules.getBeaconRevealRooms(lab, x, y),
          oracle.getBeaconRevealRooms(lab, x, y),
          `getBeaconRevealRooms mismatch at (${x},${y}) trial ${trial}`
        );
        const cell = roomData[y][x];
        assert.equal(
          rules.wouldRoomBeSkipped(cell, opts),
          oracle.wouldRoomBeSkipped(cell),
          `wouldRoomBeSkipped mismatch at (${x},${y}) trial ${trial}`
        );
        if (cell.recommendedLevel) {
          assert.equal(
            rules.getShroudSuccessRate(lab.shroudItemHrid, cell.recommendedLevel),
            oracle.getShroudSuccessRate(lab.shroudItemHrid, cell.recommendedLevel)
          );
        }
      }
    }
  }
});

test("isRoomPathable 显式验证队列吸收远程已通关孤岛", () => {
  const run = S.createRun({ startFloor: 5, seed: 31415, shroudCount: 4, beaconCount: 4 });
  // Reveal (2,0) and (3,0), shroud-clear (2,0) as a remote island.
  const r10 = S.roomAt(run, 1, 0);
  const r20 = S.roomAt(run, 2, 0);
  const r30 = S.roomAt(run, 3, 0);
  r10.roomType = rules.ROOM_TYPE.TREASURE;
  r20.revealed = true;
  r20.roomType = rules.ROOM_TYPE.SKILLING;
  r20.skillHrid = "/skills/milking";
  r20.recommendedLevel = 100;
  r30.revealed = true;
  r30.roomType = rules.ROOM_TYPE.TREASURE;

  assert.equal(S.useShroud(run, r20.id).succeeded, true);
  // Before queueing (1,0), (3,0) is NOT pathable because (2,0) is disconnected.
  assert.equal(S.isRoomPathable(run, r30.id, []), false);
  // Once (1,0) is queued, BFS absorbs cleared island (2,0), making (3,0) pathable!
  assert.equal(S.isRoomPathable(run, r30.id, [{ x: 1, y: 0 }]), true);
});

test("观察等价测试：观察相同、隐藏真值不同的两个世界，策略输出逐字节完全相同", () => {
  const profile = S.createDefaultProfile("floor11-rush");
  profile.shroudAutoUse = "when_stuck";

  for (let i = 0; i < 100; i++) {
    const runA = S.createRun({ startFloor: 11, seed: 1000 + i, profile });
    const runB = S.createRun({ startFloor: 11, seed: 80000 + i, profile });

    // Force runB's visible cells AND treasureRemaining to match runA identically,
    // while leaving every hidden room's truth completely different!
    for (let y = 0; y < runA.size; y++) {
      for (let x = 0; x < runA.size; x++) {
        if (runA.roomData[y][x].revealed) {
          runB.roomData[y][x] = structuredClone(runA.roomData[y][x]);
        } else {
          runB.roomData[y][x].revealed = false;
        }
      }
    }
    // Equalize hidden treasure count so treasureRemaining in observation matches identically.
    const hiddenTreasuresA = runA.roomData
      .flat()
      .filter((r) => !r.revealed && r.roomType === rules.ROOM_TYPE.TREASURE).length;
    const hiddenB = runB.roomData.flat().filter((r) => !r.revealed);
    let currentTreasuresB = hiddenB.filter((r) => r.roomType === rules.ROOM_TYPE.TREASURE).length;
    for (const cell of hiddenB) {
      if (currentTreasuresB < hiddenTreasuresA && cell.roomType !== rules.ROOM_TYPE.TREASURE) {
        cell.roomType = rules.ROOM_TYPE.TREASURE;
        delete cell.skillHrid;
        delete cell.monsterHrid;
        delete cell.recommendedLevel;
        currentTreasuresB++;
      } else if (currentTreasuresB > hiddenTreasuresA && cell.roomType === rules.ROOM_TYPE.TREASURE) {
        cell.roomType = rules.ROOM_TYPE.SKILLING;
        cell.skillHrid = "/skills/alchemy";
        cell.recommendedLevel = 235;
        currentTreasuresB--;
      }
    }

    const obsA = S.toClientView(runA);
    const obsB = S.toClientView(runB);
    assert.deepEqual(obsA, obsB, `Observations must match on trial ${i}`);

    // Policy 1: Full-auto baseline
    const cmdAutoA = S.chooseFullAutoAction(obsA, profile);
    const cmdAutoB = S.chooseFullAutoAction(obsB, profile);
    assert.equal(JSON.stringify(cmdAutoA), JSON.stringify(cmdAutoB));

    // Policy 2: Existing core planner
    const planA = core.plan(S.boardFromObservation(obsA, profile));
    const planB = core.plan(S.boardFromObservation(obsB, profile));
    assert.equal(JSON.stringify(planA), JSON.stringify(planB));

    // Direct rules queries on truth runA vs runB must also never leak hidden room levels!
    for (let id = 0; id < runA.size * runA.size; id++) {
      assert.equal(S.isRoomPathable(runA, id), S.isRoomPathable(runB, id));
    }
    assert.equal(S.canMakeAdditionalProgress(runA), S.canMakeAdditionalProgress(runB));
  }
});

test("计数器式随机流按 (seed, stream, floor, x, y, attempt) 独立，不受访问顺序影响", () => {
  const profile = S.createDefaultProfile("balanced");
  profile.manualPathIgnoreSkip = true;
  const run1 = S.createRun({ startFloor: 5, seed: 7777, profile, torchCount: 50 });
  const run2 = S.createRun({ startFloor: 5, seed: 7777, profile, torchCount: 50 });

  // Visit (1,0) then (0,1) in run1; visit (0,1) then (1,0) in run2.
  const r1_10 = S.enterRoom(run1, 1, { retryUntilClear: false });
  const r1_01 = S.enterRoom(run1, run1.size, { retryUntilClear: false });

  const r2_01 = S.enterRoom(run2, run2.size, { retryUntilClear: false });
  const r2_10 = S.enterRoom(run2, 1, { retryUntilClear: false });

  assert.equal(r1_10.cleared, r2_10.cleared);
  assert.equal(r1_10.torchPreserved, r2_10.torchPreserved);
  assert.deepEqual(r1_10.reward, r2_10.reward);

  assert.equal(r1_01.cleared, r2_01.cleared);
  assert.equal(r1_01.torchPreserved, r2_01.torchPreserved);
  assert.deepEqual(r1_01.reward, r2_01.reward);
});

test("火把保留率符合官方规则（基础 0%、进阶 10%、专家 20%）", () => {
  assert.equal(rules.getTorchPreserveRate("/items/basic_torch"), 0);
  assert.equal(rules.getTorchPreserveRate("/items/advanced_torch"), 0.1);
  assert.equal(rules.getTorchPreserveRate("/items/expert_torch"), 0.2);

  const N = 20000;
  let basicHits = 0;
  let advHits = 0;
  let expHits = 0;
  for (let i = 0; i < N; i++) {
    const u = rules.hashStream(12345, "torch", 11, i % 8, Math.floor(i / 8), 0, 0);
    if (u < 0) basicHits++;
    if (u < 0.1) advHits++;
    if (u < 0.2) expHits++;
  }
  assert.equal(basicHits, 0);
  assert.ok(Math.abs(advHits / N - 0.1) < 0.008, `advanced preserve rate ${advHits / N} out of tolerance`);
  assert.ok(Math.abs(expHits / N - 0.2) < 0.01, `expert preserve rate ${expHits / N} out of tolerance`);
});

test("高层斗篷有效性：第 11 层（220-240）只有专家斗篷有效，且成功率恒为 1", () => {
  const floor11 = S.generateFloor(11, 202611);
  const challenges = floor11.roomData
    .flat()
    .filter((r) => r.roomType === rules.ROOM_TYPE.SKILLING || r.roomType === rules.ROOM_TYPE.COMBAT);
  assert.equal(challenges.length, 56);

  for (const room of challenges) {
    assert.ok(room.recommendedLevel >= 220 && room.recommendedLevel <= 240);
    assert.equal(rules.getShroudSuccessRate("/items/basic_shroud", room.recommendedLevel, { strict: true }), 0);
    assert.equal(rules.getShroudSuccessRate("/items/advanced_shroud", room.recommendedLevel, { strict: true }), 0);
    assert.equal(rules.getShroudSuccessRate("/items/expert_shroud", room.recommendedLevel, { strict: true }), 1);
  }

  for (const tier of ["/items/basic_shroud", "/items/advanced_shroud", "/items/expert_shroud"]) {
    const run = S.createRun({ startFloor: 11, seed: 202611, shroudItemHrid: tier, shroudCount: 5 });
    const target = S.roomAt(run, 1, 0);
    target.roomType = rules.ROOM_TYPE.COMBAT;
    target.monsterHrid = "/monsters/mimic";
    target.recommendedLevel = 220;
    const check = S.canUseShroud(run, target.id);
    if (tier === "/items/expert_shroud") {
      assert.equal(check.ok, true);
      assert.equal(check.rate, 1);
      const res = S.useShroud(run, target.id);
      assert.equal(res.succeeded, true);
    } else {
      assert.equal(check.ok, false);
    }
  }
});

test("变体开关与精确生活模拟对拍正常生效", () => {
  // Variant: shroudRevealsNeighbors=false & treasureConsumesTorch=false
  const run = S.createRun({
    startFloor: 11,
    seed: 101,
    torchCount: 5,
    shroudCount: 3,
    variants: { shroudRevealsNeighbors: false, treasureConsumesTorch: false }
  });
  const r10 = S.roomAt(run, 1, 0);
  r10.roomType = rules.ROOM_TYPE.SKILLING;
  r10.skillHrid = "/skills/milking";
  r10.recommendedLevel = 220;
  const sRes = S.useShroud(run, r10.id);
  assert.equal(sRes.succeeded, true);
  assert.equal(sRes.revealed.length, 0);

  const r01 = S.roomAt(run, 0, 1);
  r01.roomType = rules.ROOM_TYPE.TREASURE;
  const beforeTorches = run.supplies.torchCount;
  const tRes = S.enterRoom(run, r01.id);
  assert.equal(tRes.ok, true);
  assert.equal(tRes.torchSpent, false);
  assert.equal(run.supplies.torchCount, beforeTorches);

  // S5 cross-check: exact skilling mode vs exact DP winRate (normal + enhancing).
  const profile = S.createDefaultProfile("balanced");
  const normalRoom = { roomType: rules.ROOM_TYPE.SKILLING, skillHrid: "/skills/milking", recommendedLevel: 215 };
  const enhRoom = { roomType: rules.ROOM_TYPE.SKILLING, skillHrid: "/skills/enhancing", recommendedLevel: 195 };
  for (const room of [normalRoom, enhRoom]) {
    const dp = S.evaluateRoom(room, profile);
    const trials = 6000;
    let wins = 0;
    for (let k = 0; k < trials; k++) {
      const rng = rules.createCounterRng(7000 + k, "room", 10, 1, 1, k);
      if (S.resolveSkillingRoomExact(room, profile, rng).cleared) wins++;
    }
    const emp = wins / trials;
    const se = Math.sqrt(Math.max(1e-6, dp.winRate * (1 - dp.winRate)) / trials);
    assert.ok(Math.abs(emp - dp.winRate) <= 3.5 * se + 0.005, `exact=${emp} vs dp=${dp.winRate}`);
  }
});
