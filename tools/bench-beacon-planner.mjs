// 探照灯规划离线对比回测脚本（一键重跑）：
// 1) 5 场景蒙特卡洛 CRN 回测（200 局/策略，对照旧版纯覆盖、无灯基线、新版瞬时军师、升级版收益规划）；
// 2) 真实迷宫档案（97 有效层 / 57 层 8×8 / 33 层 >=92% 高实测真值层）单变量控制回测。

import fs from "node:fs";
import { createRequire } from "node:module";
import { performance } from "node:perf_hooks";
import { gridNeighbors } from "../src/core/utils.js";
import * as rules from "../src/planner/rules.js";
import * as steiner from "../src/planner/steiner.js";
import * as beliefMod from "../src/planner/belief.js";
import * as rollout from "../src/planner/rollout.js";
import * as routePlan from "../src/planner/route-plan.js";
import * as beaconsMod from "../src/planner/beacons.js";
import * as tactics from "../src/planner/beacon-tactics.js";
import { decodeArchiveFloor } from "../src/live/archive.js";
import { pairedStats, DEFAULT_SCENARIOS } from "./sandbox-cli.mjs";

const require = createRequire(import.meta.url);
const S = require("./harness/sandbox/engine.js");

const ARCHIVE_PATH = "/Users/layu/Downloads/real-archive-floors.json";

function buildSharedExecutor(profile, mode, options = {}) {
  const pricing = options.pricing || {};
  const evalFn = (room) => S.evaluateRoom(room, profile);
  const skipCtx = {
    manualPathIgnoreSkip: Boolean(profile.manualPathIgnoreSkip),
    getSkipThreshold: (key) => profile.rooms?.[key]?.skipThreshold ?? 100,
    getEffectiveLevel: (room, key) => profile.rooms?.[key]?.effectiveLevel ?? 100
  };
  let cachedFloor = -1;
  let cachedMixture = null;
  let beaconCallMs = 0;
  let beaconCalls = 0;

  const policy = function runStep(obs, step) {
    if (!obs.isActive) return { type: "stop" };
    const vp = routePlan.buildPlannerValueParams(obs, { pricing });
    if (obs.currentFloor !== cachedFloor || !cachedMixture) {
      cachedFloor = obs.currentFloor;
      cachedMixture = beliefMod.buildFloorMixture({
        floor: obs.currentFloor,
        variants: obs.variants,
        shroudItemHrid: obs.shroudItemHrid,
        manualPathIgnoreSkip: Boolean(profile.manualPathIgnoreSkip),
        evaluateRoom: evalFn,
        skipContext: skipCtx,
        challengeRewardValue: vp.challengeValue,
        torchUnitCost: vp.torchUnitCost,
        shroudUnitCost: vp.shroudUnitCost,
        lambdaTime: vp.lambdaTime
      });
    }

    const params = {
      ...vp,
      variants: obs.variants,
      manualPathIgnoreSkip: Boolean(profile.manualPathIgnoreSkip),
      evaluateRoom: evalFn,
      skipContext: skipCtx,
      mixture: cachedMixture
    };

    const belief = beliefMod.createBeliefState(obs, {
      floor: obs.currentFloor,
      variants: obs.variants,
      mixture: cachedMixture,
      torchUnitCost: vp.torchUnitCost,
      shroudUnitCost: vp.shroudUnitCost,
      treasureValue: vp.treasureValue,
      challengeRewardValue: vp.challengeValue,
      lambdaTime: vp.lambdaTime,
      skipUiStats: true,
      skipCalibration: true
    });
    const built = rollout.buildSteinerProblem(obs, belief, params, { skipMarginals: true });
    const st = steiner.solveSteinerTree(built.problem);
    const exitId = obs.size * obs.size - 1;
    const exitCleared = rules.isRoomCleared(obs, obs.size - 1, obs.size - 1);

    // 统一支配规则（相邻正收益宝箱/出口立即领取）
    const dom = steiner.applyDominanceRules({
      size: obs.size,
      rootIds: built.rootIds,
      cells: built.problem.cells,
      treasures: built.knownTreasures,
      exitId,
      torchCost: vp.torchUnitCost,
      hasTorch: obs.torchCount > 0,
      steinerResult: st
    });
    if (dom) return dom.action;

    // 唯一自变量：探照灯决策器（no_beacon / old_max_reveal / old_gated_max_reveal / new_tactical / new_deep_voi）
    if (obs.beaconCount > 0 && belief.unknownIds.length > 0) {
      if (mode === "old_max_reveal") {
        const t0 = performance.now();
        const board = S.boardFromObservation(obs, profile);
        const rec = beaconsMod.recommend(board, obs.beaconItemHrid);
        beaconCallMs += performance.now() - t0;
        beaconCalls += 1;
        if (rec && rec.maxNew > 0 && rec.positions.length > 0) {
          return { type: "beacon", id: rec.positions[0] };
        }
      } else if (mode === "old_gated_max_reveal") {
        const passablePrior = belief.mixture.challengePrior.passableProb;
        const hasBlockingUncertainty = passablePrior < 0.85 || st.shroudsUsed > 0;
        const unknownOnTree = st.treeCells.filter((id) => built.problem.cells[id]?.unknown).length;
        const shouldCheck =
          hasBlockingUncertainty &&
          ((!exitCleared && (!built.exitReachableInKnown || st.shroudsUsed > 0 || unknownOnTree >= 2)) ||
            (exitCleared && belief.hiddenTreasures > 0 && obs.torchCount > 4));
        if (shouldCheck) {
          const t0 = performance.now();
          const board = S.boardFromObservation(obs, profile);
          const rec = beaconsMod.recommend(board, obs.beaconItemHrid);
          beaconCallMs += performance.now() - t0;
          beaconCalls += 1;
          if (rec && rec.maxNew >= 5 && rec.positions.length > 0) {
            return { type: "beacon", id: rec.positions[0] };
          }
        }
      } else if (mode === "new_tactical") {
        const t0 = performance.now();
        const ctx = tactics.buildTacticalContextFromObs(obs, belief, vp, {
          builtCells: built.problem.cells,
          evaluateRoom: evalFn,
          floorIntent: options.floorIntent || "auto"
        });
        const analysis = tactics.analyzeTacticalBeacons(ctx);
        const planned = analysis ? tactics.planTacticalBeacons(analysis, 1) : null;
        beaconCallMs += performance.now() - t0;
        beaconCalls += 1;
        if (planned && planned.recommendedCount > 0 && planned.points.length > 0) {
          // 若当前存在免费开视野的必打白房（如截图纸鹤），先白嫖视野再决定是否点灯
          const walkFirst = planned.walkFirstAdvice;
          if (walkFirst?.recommended && obs.torchCount > 0) {
            const wCell = built.problem.cells[walkFirst.cellId];
            if (wCell && Number.isFinite(wCell.fightCost) && !wCell.cleared) {
              return { type: "enter", id: walkFirst.cellId, retryUntilClear: true };
            }
          }
          return { type: "beacon", id: planned.points[0].id };
        }
      } else if (mode === "new_deep_voi") {
        const passablePrior = belief.mixture.challengePrior.passableProb;
        const hasBlockingUncertainty = passablePrior < 0.85 || st.shroudsUsed > 0;
        const torchScarce =
          belief.hiddenTreasures > 0 && obs.torchCount < belief.unknownIds.length * vp.torchExpectedConsumption * 0.35;
        if (hasBlockingUncertainty || torchScarce) {
          const unknownOnTree = st.treeCells.filter((id) => built.problem.cells[id]?.unknown).length;
          const shouldCheckBeacon =
            (!exitCleared && (!built.exitReachableInKnown || st.shroudsUsed > 0 || unknownOnTree >= 2)) ||
            (exitCleared && belief.hiddenTreasures > 0 && obs.torchCount > 4);
          if (shouldCheckBeacon) {
            const t0 = performance.now();
            const screened = rollout.screenBeaconCandidates(obs, belief, {
              ...params,
              maxBeaconScreen: 6
            });
            if (screened.length > 0) {
              const coarse = rollout
                .evaluateBeaconVoiChunk(
                  obs,
                  belief,
                  screened,
                  0,
                  16,
                  ((obs.currentFloor * 100003) ^ (step * 7919) ^ 0x51a7) >>> 0,
                  params,
                  cachedMixture
                )
                .sort((a, b) => b.coarseVoi - a.coarseVoi || b.screenScore - a.screenScore || a.id - b.id);
              beaconCallMs += performance.now() - t0;
              beaconCalls += 1;
              if (
                coarse[0] &&
                (coarse[0].coarseVoi > vp.beaconUnitCost || (!exitCleared && !built.exitReachableInKnown))
              ) {
                return { type: "beacon", id: coarse[0].id };
              }
            }
          }
        }
      }
    }

    // 统一 Steiner 执行器
    const next = steiner.pickNextActionFromSteiner({
      size: obs.size,
      rootIds: built.rootIds,
      cells: built.problem.cells,
      treasures: built.knownTreasures,
      exitId,
      torchCost: vp.torchUnitCost,
      hasTorch: obs.torchCount > 0,
      steinerResult: st
    });
    if (next?.action) {
      return next.action.type === "enter" ? { ...next.action, retryUntilClear: true } : next.action;
    }

    // 统一正期望残余探索（与 sandbox-worker.mjs 一致）
    if (obs.torchCount > 0) {
      const rootSet = new Set(built.rootIds);
      const size = obs.size;
      let bestExplore = null;
      let bestScore = 0;
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          const id = y * size + x;
          if (id === 0 || id === exitId || rootSet.has(id)) continue;
          if (!rules.isAdjacentToSet(x, y, rootSet, size)) continue;
          const cell = built.problem.cells[id];
          if (!cell || cell.cleared || !Number.isFinite(cell.fightCost)) continue;
          const hiddenNbrs = gridNeighbors(id, size).filter(
            (nb) => nb !== exitId && !rules.isRoomVisible(obs, nb % size, Math.floor(nb / size))
          ).length;
          if (cell.unknown) {
            const tau = belief.treasureProbByCell[id];
            const ch = belief.mixture.challengePrior;
            const evClear = tau * vp.treasureValue + (1 - tau) * ch.passableProb * vp.challengeValue - vp.torchUnitCost;
            const revBonus =
              belief.hiddenTreasures > 0 && ch.passableProb >= 0.75
                ? hiddenNbrs * (belief.hiddenTreasures / Math.max(1, belief.unknownIds.length)) * vp.treasureValue * 0.4
                : 0;
            if (ch.passableProb >= 0.7 && evClear + revBonus > bestScore) {
              bestScore = evClear + revBonus;
              bestExplore = id;
            }
          } else {
            const room = obs.roomData[y][x];
            if (room?.roomType === rules.ROOM_TYPE.SKILLING || room?.roomType === rules.ROOM_TYPE.COMBAT) {
              const p = cell.winRate || 0;
              const immNet = p > 0.5 ? vp.challengeValue - vp.torchUnitCost : -1;
              const revBonus =
                p >= 0.85 && belief.hiddenTreasures > 0 && hiddenNbrs > 0
                  ? hiddenNbrs *
                    (belief.hiddenTreasures / Math.max(1, belief.unknownIds.length)) *
                    vp.treasureValue *
                    0.5
                  : 0;
              if (immNet + revBonus > bestScore) {
                bestScore = immNet + revBonus;
                bestExplore = id;
              }
            }
          }
        }
      }
      if (bestExplore !== null) return { type: "enter", id: bestExplore, retryUntilClear: true };
    }

    return { type: "stop" };
  };

  policy.getTiming = () => ({ beaconCallMs, beaconCalls });
  return policy;
}

function scoreRun(run, pricing = {}) {
  const exitCleared = rules.isRoomCleared({ roomData: run.roomData }, run.size - 1, run.size - 1);
  const vp = routePlan.buildPlannerValueParams(S.toClientView(run), { pricing });
  const directCosts = routePlan.directSupplyCosts(pricing);
  const realizedReward = routePlan.valueOfRewardVector(run.loot, pricing);
  const directSpent =
    run.usedSupplies.torchesSpent * directCosts.torch +
    run.usedSupplies.shroudsUsed * directCosts.shroud +
    run.usedSupplies.beaconsUsed * directCosts.beacon;
  const continuation = exitCleared
    ? vp.continuationValue(run.supplies.shroudCount, run.supplies.beaconCount, run.supplies.torchCount)
    : 0;
  return {
    totalValue: realizedReward - directSpent + continuation,
    realizedReward,
    exitCleared,
    treasuresClaimed: run.loot.treasuresClaimed,
    shroudsUsed: run.usedSupplies.shroudsUsed,
    beaconsUsed: run.usedSupplies.beaconsUsed,
    torchesSpent: run.usedSupplies.torchesSpent
  };
}

function summarize(rows) {
  const n = rows.length || 1;
  return {
    n: rows.length,
    val: rows.reduce((s, r) => s + r.totalValue, 0) / n,
    rew: rows.reduce((s, r) => s + r.realizedReward, 0) / n,
    exit: (rows.reduce((s, r) => s + (r.exitCleared ? 1 : 0), 0) / n) * 100,
    treas: rows.reduce((s, r) => s + r.treasuresClaimed, 0) / n,
    shroud: rows.reduce((s, r) => s + r.shroudsUsed, 0) / n,
    beacon: rows.reduce((s, r) => s + r.beaconsUsed, 0) / n,
    torch: rows.reduce((s, r) => s + r.torchesSpent, 0) / n,
    vals: rows.map((r) => r.totalValue)
  };
}

async function runSuite1MonteCarlo(seedCount = 24) {
  console.log(`\n========== 实验一：5 场景蒙特卡洛单变量控制回测（每场景 ${seedCount} 粒 CRN 种子）==========`);
  const modes = ["no_beacon", "old_max_reveal", "old_gated_max_reveal", "new_tactical", "new_deep_voi"];
  const seeds = Array.from({ length: seedCount }, (_, i) => 202600 + i);
  const timingTotals = Object.fromEntries(modes.map((m) => [m, { ms: 0, calls: 0 }]));

  for (const sc of DEFAULT_SCENARIOS) {
    const profile = S.createDefaultProfile(sc.preset);
    const results = Object.fromEntries(modes.map((m) => [m, []]));
    for (const seed of seeds) {
      for (const mode of modes) {
        const run = S.createRun({
          startFloor: sc.floor,
          seed,
          torchItemHrid: "/items/expert_torch",
          torchCount: sc.torchCount,
          shroudItemHrid: "/items/expert_shroud",
          shroudCount: sc.shroudCount,
          beaconItemHrid: "/items/expert_beacon",
          beaconCount: sc.beaconCount,
          profile
        });
        const pol = buildSharedExecutor(profile, mode);
        S.runPolicy(run, pol, { maxSteps: 250 });
        const tm = pol.getTiming();
        timingTotals[mode].ms += tm.beaconCallMs;
        timingTotals[mode].calls += tm.beaconCalls;
        results[mode].push(scoreRun(run));
      }
    }

    console.log(`\n--- ${sc.id} (F${sc.floor}, ${sc.preset}) ---`);
    console.log("策略                   |  总价值 | 本层奖励 | 出口率 | 宝箱 | 斗篷 | 探照灯 | 火把");
    const sums = {};
    for (const mode of modes) {
      const s = summarize(results[mode]);
      sums[mode] = s;
      console.log(
        `${mode.padEnd(22)} | ${s.val.toFixed(2).padStart(7)} | ${s.rew.toFixed(2).padStart(8)} | ${s.exit.toFixed(1).padStart(5)}% | ${s.treas.toFixed(2).padStart(4)} | ${s.shroud.toFixed(2).padStart(4)} | ${s.beacon.toFixed(2).padStart(6)} | ${s.torch.toFixed(1).padStart(4)}`
      );
    }
    const dVsOld = pairedStats(sums.new_tactical.vals, sums.old_max_reveal.vals, 400, sc.floor * 31);
    const dVsGated = pairedStats(sums.new_tactical.vals, sums.old_gated_max_reveal.vals, 400, sc.floor * 37);
    const dDeepVsOld = pairedStats(sums.new_deep_voi.vals, sums.old_max_reveal.vals, 400, sc.floor * 41);
    console.log(
      `  [配对] new_tactical - old_max_reveal       = ${dVsOld.meanDiff >= 0 ? "+" : ""}${dVsOld.meanDiff.toFixed(2)} (95%CI [${dVsOld.ciLow.toFixed(2)}, ${dVsOld.ciHigh.toFixed(2)}]${dVsOld.significantPositive ? " 显著胜出" : ""})`
    );
    console.log(
      `  [配对] new_tactical - old_gated_max_reveal = ${dVsGated.meanDiff >= 0 ? "+" : ""}${dVsGated.meanDiff.toFixed(2)} (95%CI [${dVsGated.ciLow.toFixed(2)}, ${dVsGated.ciHigh.toFixed(2)}]${dVsGated.significantPositive ? " 显著胜出" : ""})`
    );
    console.log(
      `  [配对] new_deep_voi - old_max_reveal       = ${dDeepVsOld.meanDiff >= 0 ? "+" : ""}${dDeepVsOld.meanDiff.toFixed(2)} (95%CI [${dDeepVsOld.ciLow.toFixed(2)}, ${dDeepVsOld.ciHigh.toFixed(2)}]${dDeepVsOld.significantPositive ? " 显著胜出" : ""})`
    );
  }

  console.log("\n[单次探照灯决策平均耗时]");
  for (const mode of ["old_max_reveal", "new_tactical", "new_deep_voi"]) {
    const t = timingTotals[mode];
    const avg = t.calls > 0 ? t.ms / t.calls : 0;
    console.log(`  ${mode.padEnd(18)}: ${avg.toFixed(3)} ms/次 (共 ${t.calls} 次)`);
  }
}

// 从真实档案恢复通关前真实等级（解决服务端通关归 0 问题）
function reconstructAnchoredFloor(decoded) {
  const size = decoded.width;
  const n = size * size;
  const anchored = new Array(n).fill(null);

  const ingest = (id, room) => {
    if (!room || id < 0 || id >= n) return;
    const prev = anchored[id];
    const level = room.recommendedLevel > 0 ? room.recommendedLevel : prev?.recommendedLevel || 0;
    anchored[id] = {
      ...(prev || {}),
      ...room,
      recommendedLevel: level
    };
  };

  if (Array.isArray(decoded.baseline)) {
    for (let i = 0; i < decoded.baseline.length; i += 1) ingest(i, decoded.baseline[i]);
  }
  for (const ev of decoded.events || []) {
    if (ev.type === "rooms_updated" && Array.isArray(ev.rooms)) {
      for (const r of ev.rooms) {
        const id = Number.isInteger(r.id) ? r.id : r.y * size + r.x;
        ingest(id, r);
      }
    }
  }
  if (Array.isArray(decoded.rooms)) {
    for (let i = 0; i < decoded.rooms.length; i += 1) ingest(i, decoded.rooms[i]);
  }

  let unrevNonExit = 0;
  let visibleTreasures = 0;
  for (let id = 1; id < n - 1; id += 1) {
    if (!anchored[id]) unrevNonExit += 1;
    else if (anchored[id].roomType === rules.ROOM_TYPE.TREASURE) visibleTreasures += 1;
  }

  return { size, floor: decoded.floor, anchored, unrevNonExit, visibleTreasures };
}

function buildTruthBoardFromAnchored(info, completionSeed, profile) {
  const { size, floor, anchored } = info;
  const n = size * size;
  const exitId = n - 1;

  // 构造仅含已观测锚点的 obs，借助 belief.sampleParticleAt 做严格无偏 CRN 补全
  const roomData = Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) => {
      const id = y * size + x;
      if (id === 0) return { roomType: rules.ROOM_TYPE.START, isCleared: true, revealed: true };
      if (id === exitId) return { roomType: rules.ROOM_TYPE.DESCEND, isCleared: false, revealed: true };
      const r = anchored[id];
      if (!r || !r.roomType) return {};
      return {
        roomType: r.roomType,
        ...(r.skillHrid ? { skillHrid: r.skillHrid } : {}),
        ...(r.monsterHrid ? { monsterHrid: r.monsterHrid } : {}),
        recommendedLevel: r.recommendedLevel || floor * 20 + 10,
        isCleared: false,
        revealed: true
      };
    })
  );
  const obs = {
    isActive: true,
    currentFloor: floor,
    size,
    treasureTotal: Math.min(floor, 6),
    treasureRemaining: Math.min(floor, 6),
    roomData
  };
  const belief = beliefMod.createBeliefState(obs, {
    floor,
    skipUiStats: true,
    skipCalibration: true
  });
  const pt = beliefMod.sampleParticleAt(obs, belief, completionSeed, 20261231);

  // 拼装完整真值图注入 sandbox engine（engine.js 将真实房格与 revealed 标志保存在同一张 run.roomData 中）
  const truth = Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) => {
      const id = y * size + x;
      const revealed = id === 0 || id === 1 || id === size;
      if (id === 0) {
        return {
          x,
          y,
          id,
          roomType: rules.ROOM_TYPE.START,
          recommendedLevel: 0,
          isCleared: true,
          revealed: true,
          entryCount: 0,
          failCount: 0
        };
      }
      if (id === exitId) {
        return {
          x,
          y,
          id,
          roomType: rules.ROOM_TYPE.DESCEND,
          recommendedLevel: 0,
          isCleared: false,
          revealed: false,
          entryCount: 0,
          failCount: 0
        };
      }
      const src = anchored[id]?.roomType ? anchored[id] : pt.hiddenRooms.get(id);
      if (!src || src.roomType === rules.ROOM_TYPE.TREASURE) {
        return {
          x,
          y,
          id,
          roomType: rules.ROOM_TYPE.TREASURE,
          recommendedLevel: 0,
          isCleared: false,
          revealed,
          entryCount: 0,
          failCount: 0
        };
      }
      return {
        x,
        y,
        id,
        roomType: src.roomType,
        ...(src.skillHrid ? { skillHrid: src.skillHrid } : {}),
        ...(src.monsterHrid ? { monsterHrid: src.monsterHrid } : {}),
        recommendedLevel: src.recommendedLevel > 0 ? src.recommendedLevel : floor * 20 + 10,
        isCleared: false,
        revealed,
        entryCount: 0,
        failCount: 0
      };
    })
  );

  // 借助 createRun 生成完整壳，再替换真值房格（包含初始可见三格与未揭示真实房型）
  const run = S.createRun({
    startFloor: floor,
    seed: completionSeed + floor * 997,
    torchItemHrid: "/items/expert_torch",
    torchCount: 45,
    shroudItemHrid: "/items/expert_shroud",
    shroudCount: floor >= 9 ? 8 : 6,
    beaconItemHrid: "/items/expert_beacon",
    beaconCount: floor >= 9 ? 6 : 5,
    profile
  });
  run.roomData = truth;
  return run;
}

async function runSuite2RealArchive() {
  if (!fs.existsSync(ARCHIVE_PATH)) {
    console.log(`\n未找到真实档案 ${ARCHIVE_PATH}，跳过实验二。`);
    return;
  }
  const raw = JSON.parse(fs.readFileSync(ARCHIVE_PATH, "utf8"));
  const ghostRuns = new Set(
    (raw.runs || [])
      .filter((r) => (r.value?.nextSeq || 0) <= 5 && (r.value?.floors?.length || 0) <= 1)
      .map((r) => JSON.stringify(r.key))
  );

  const decodedFloors = [];
  for (const entry of raw.floors || []) {
    const runKey = JSON.stringify([entry.key[0], entry.key[1]]);
    if (ghostRuns.has(runKey)) continue;
    const dec = await decodeArchiveFloor(entry.value);
    if (!dec || !dec.width) continue;
    const info = reconstructAnchoredFloor(dec);
    decodedFloors.push(info);
  }

  const floors8x8 = decodedFloors.filter((f) => f.size === 8);
  const highObs8x8 = floors8x8.filter((f) => f.unrevNonExit <= 5);
  const highFloor = floors8x8.filter((f) => f.floor >= 8);

  console.log(
    `\n========== 实验二：真实迷宫档案反事实控制回测（共 ${decodedFloors.length} 有效层，其中 8×8 共 ${floors8x8.length} 层、高实测 >=92% 共 ${highObs8x8.length} 层、F8–F11 高压共 ${highFloor.length} 层）==========`
  );

  const modes = ["old_max_reveal", "old_gated_max_reveal", "new_tactical"];
  const profile = S.createDefaultProfile("floor11-rush");

  const runSubset = (label, subset, completions = 4) => {
    const bucket = Object.fromEntries(modes.map((m) => [m, []]));
    for (let fIdx = 0; fIdx < subset.length; fIdx += 1) {
      const info = subset[fIdx];
      for (let c = 0; c < completions; c += 1) {
        const cSeed = fIdx * 100 + c + 1;
        for (const mode of modes) {
          const run = buildTruthBoardFromAnchored(info, cSeed, profile);
          const pol = buildSharedExecutor(profile, mode);
          S.runPolicy(run, pol, { maxSteps: 250 });
          bucket[mode].push(scoreRun(run));
        }
      }
    }
    console.log(`\n--- ${label}（${subset.length} 层 × ${completions} 补全 = ${subset.length * completions} 局）---`);
    console.log("策略                   |  总价值 | 本层奖励 | 出口率 | 宝箱 | 斗篷 | 探照灯 | 火把");
    const sums = {};
    for (const mode of modes) {
      const s = summarize(bucket[mode]);
      sums[mode] = s;
      console.log(
        `${mode.padEnd(22)} | ${s.val.toFixed(2).padStart(7)} | ${s.rew.toFixed(2).padStart(8)} | ${s.exit.toFixed(1).padStart(5)}% | ${s.treas.toFixed(2).padStart(4)} | ${s.shroud.toFixed(2).padStart(4)} | ${s.beacon.toFixed(2).padStart(6)} | ${s.torch.toFixed(1).padStart(4)}`
      );
    }
    const dOld = pairedStats(sums.new_tactical.vals, sums.old_max_reveal.vals, 400, 911);
    const dGated = pairedStats(sums.new_tactical.vals, sums.old_gated_max_reveal.vals, 400, 917);
    console.log(
      `  [配对] new_tactical - old_max_reveal       = ${dOld.meanDiff >= 0 ? "+" : ""}${dOld.meanDiff.toFixed(2)} (95%CI [${dOld.ciLow.toFixed(2)}, ${dOld.ciHigh.toFixed(2)}]${dOld.significantPositive ? " 显著胜出" : ""})`
    );
    console.log(
      `  [配对] new_tactical - old_gated_max_reveal = ${dGated.meanDiff >= 0 ? "+" : ""}${dGated.meanDiff.toFixed(2)} (95%CI [${dGated.ciLow.toFixed(2)}, ${dGated.ciHigh.toFixed(2)}]${dGated.significantPositive ? " 显著胜出" : ""})`
    );
  };

  runSubset("全部真实 8×8 楼层 (F5–F11)", floors8x8, 3);
  runSubset("高实测真值子集 (>=92% 真实格子)", highObs8x8, 3);
  runSubset("高压真实楼层 (F8–F11)", highFloor, 4);
}

await runSuite1MonteCarlo(24);
await runSuite2RealArchive();
