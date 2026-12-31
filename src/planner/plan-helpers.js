// 收益规划轻量汇总与 Chan 并行矩合并共享辅助（供主线程 worker-host 与 Worker 共同引用，避免主包重复打包求解器）

import { getBeaconPattern, getBeaconRevealRooms } from "./rules.js";

export const CHUNK_STAT_STRIDE = 8;

export function mergeChanMoments(a, b) {
  if (!a || a.n === 0) return b ? { n: b.n, mean: b.mean, m2: b.m2 } : { n: 0, mean: 0, m2: 0 };
  if (!b || b.n === 0) return { n: a.n, mean: a.mean, m2: a.m2 };
  const n = a.n + b.n;
  const delta = b.mean - a.mean;
  const mean = a.mean + delta * (b.n / n);
  const m2 = Math.max(0, a.m2 + b.m2 + delta * delta * ((a.n * b.n) / n));
  return { n, mean, m2 };
}

export function finalizeChanMoments(acc) {
  const n = acc?.n || 0;
  if (n === 0) return { mean: -Infinity, se: Infinity, ciLow: -Infinity, ciHigh: Infinity, n: 0 };
  const mean = acc.mean;
  const se = n > 1 ? Math.sqrt(Math.max(0, acc.m2) / (n * (n - 1))) : 0;
  return { mean, se, ciLow: mean - 1.96 * se, ciHigh: mean + 1.96 * se, n };
}

export function selectSuccessiveHalvingSurvivors(active, roundIndex, totalRounds) {
  if (!Array.isArray(active) || active.length <= 2 || roundIndex >= totalRounds - 1) return active;
  const keep = Math.max(2, Math.ceil(active.length / 2));
  const leaderLow = active[0]?.stats?.ciLow ?? -Infinity;
  let survivors = active.filter((c, idx) => idx < keep || (c.stats?.ciHigh ?? -Infinity) >= leaderLow);
  if (survivors.length > keep + 2) survivors = survivors.slice(0, keep + 2);
  return survivors;
}

export function serializeSkipContext(skipContext) {
  if (!skipContext || typeof skipContext !== "object") return null;
  const out = {};
  if (skipContext.effectiveLevels && typeof skipContext.effectiveLevels === "object") {
    out.effectiveLevels = { ...skipContext.effectiveLevels };
  }
  if (skipContext.skipThresholds && typeof skipContext.skipThresholds === "object") {
    out.skipThresholds = { ...skipContext.skipThresholds };
  }
  if (skipContext.profile && typeof skipContext.profile === "object") {
    out.profile = skipContext.profile;
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function formatActionLabel(action, size) {
  if (!action) return "等待";
  if (action.type === "descend") return "前往下一层";
  if (action.type === "stop") return "结束本层";
  const x = Number.isInteger(action.id) ? action.id % size : action.x;
  const y = Number.isInteger(action.id) ? (action.id / size) | 0 : action.y;
  if (action.type === "beacon") return `探照灯 (${x},${y})`;
  if (action.type === "shroud") return `斗篷 (${x},${y})`;
  if (action.type === "enter") return `进入 (${x},${y})`;
  return "等待";
}

export function buildComparisonRows(plans) {
  if (!Array.isArray(plans) || plans.length === 0) return [];
  return plans.map((p) => ({
    id: p.id,
    label: p.label,
    expectedValue: p.expectedValue,
    baseNetValue: p.baseNetValue,
    opportunityValue: p.opportunityValue,
    knownTreasures: p.knownTreasures,
    expectedTreasures: p.expectedTreasures,
    expectedShrouds: p.expectedShrouds,
    revealUnknownCount: p.revealUnknownCount,
    exitProb: p.exitProb,
    expectedSeconds: p.expectedSeconds,
    torchSafety: p.torchSafety,
    reachable: p.reachable,
    isRecommended: p.isRecommended,
    note: p.note || ""
  }));
}

export function buildBeaconAdvice(
  bestAction,
  beaconVoiList,
  maxBeacons,
  size,
  shroudUnitCost,
  obs = null,
  guide = null,
  options = {}
) {
  const expectedBeacons = Number.isFinite(options?.expectedBeacons) ? Math.max(0, options.expectedBeacons) : null;
  if (maxBeacons <= 0) {
    return {
      recommended: false,
      timing: "none",
      centers: [],
      standbyCenters: [],
      targets: [],
      primaryAdded: 0,
      value: 0,
      netValue: 0,
      savedShrouds: 0,
      expectedBeacons,
      maxBeacons: 0
    };
  }

  const list = Array.isArray(beaconVoiList) ? beaconVoiList : [];
  const chosenImmediate = bestAction?.type === "beacon" ? list.find((b) => b.id === bestAction.id) || null : null;

  const evalEntryMetrics = (entry) => {
    if (!entry) return { val: 0, netVal: -Infinity, saved: 0 };
    const val = Number.isFinite(entry.refinedVoi) ? entry.refinedVoi : entry.coarseVoi || 0;
    const netVal = Number.isFinite(entry.refinedNetVoi) ? entry.refinedNetVoi : entry.coarseNetVoi || 0;
    const saved = Number.isFinite(entry.shroudsSaved)
      ? Math.max(0, entry.shroudsSaved)
      : shroudUnitCost > 0
        ? Math.max(0, val / shroudUnitCost)
        : 0;
    return { val, netVal, saved };
  };

  // 构造以 anchor 为第 1 盏的统一战术续灯序列（复用 Worker 预计算的 cellWeights 权重场，避免主包重复打包求解器）
  const buildSequence = (anchor, val, netVal, saved, primaryRole = "primary_voi") => {
    const primaryTargets = Array.isArray(anchor.targets) ? [...anchor.targets] : [];
    const covered = new Set(primaryTargets);
    const centers = [
      {
        id: anchor.id,
        x: anchor.id % size,
        y: (anchor.id / size) | 0,
        added: covered.size,
        targets: primaryTargets,
        voi: val,
        netVoi: netVal,
        savedShrouds: saved,
        role: primaryRole
      }
    ];

    if (maxBeacons > 1 && obs && guide && (guide.unknownIds?.length || 0) > covered.size) {
      const pattern = getBeaconPattern(obs.beaconItemHrid, { strict: true });
      const patArea = pattern ? pattern.length : 13;
      const cellWeights = Array.isArray(guide.cellWeights) ? guide.cellWeights : null;
      const exitX = size - 1;
      const exitY = size - 1;
      const maxDist = Math.max(1, exitX + exitY);
      const usedCenters = new Set([anchor.id]);
      while (centers.length < maxBeacons && covered.size < guide.unknownIds.length) {
        let bestNext = null;
        for (let cy = 0; cy < size; cy += 1) {
          for (let cx = 0; cx < size; cx += 1) {
            const cid = cy * size + cx;
            if (usedCenters.has(cid)) continue;
            const rawTargets = getBeaconRevealRooms(obs, cx, cy, { size, strict: true });
            const fresh = [];
            let score = 0;
            for (const p of rawTargets) {
              const tid = p.y * size + p.x;
              if (covered.has(tid)) continue;
              fresh.push(tid);
              if (cellWeights) {
                score += cellWeights[tid] || 0;
              } else {
                const progress = 1 - (Math.abs(exitX - p.x) + Math.abs(exitY - p.y)) / maxDist;
                const tau = guide.treasureProbByCell?.[tid] || 0;
                const passP = guide.passableProbByCell?.[tid] || 0;
                score += 1 + tau * 4 + passP * 0.5 + progress * 0.35;
              }
            }
            if (fresh.length === 0) continue;
            if (
              !bestNext ||
              score > bestNext.score + 1e-9 ||
              (Math.abs(score - bestNext.score) <= 1e-9 && fresh.length > bestNext.targets.length)
            ) {
              bestNext = { id: cid, x: cx, y: cy, targets: fresh, score, rawCount: rawTargets.length };
            }
          }
        }
        if (!bestNext) break;
        usedCenters.add(bestNext.id);
        for (const t of bestNext.targets) covered.add(t);
        const lowEfficiency = bestNext.targets.length / patArea < 0.45;
        centers.push({
          id: bestNext.id,
          x: bestNext.x,
          y: bestNext.y,
          added: bestNext.targets.length,
          overlapped: Math.max(0, bestNext.rawCount - bestNext.targets.length),
          targets: bestNext.targets,
          lowEfficiency,
          role: "followup_guide"
        });
      }
    }
    return { centers: centers.slice(0, maxBeacons), targets: [...covered], primaryAdded: primaryTargets.length };
  };

  if (chosenImmediate) {
    const { val, netVal, saved } = evalEntryMetrics(chosenImmediate);
    if (netVal <= 0) {
      return {
        recommended: false,
        timing: "none",
        centers: [],
        standbyCenters: [],
        targets: [],
        primaryAdded: 0,
        value: val,
        netValue: netVal,
        savedShrouds: saved,
        expectedBeacons,
        maxBeacons
      };
    }
    const seq = buildSequence(chosenImmediate, val, netVal, saved, "primary_voi");
    return {
      recommended: true,
      timing: "now",
      centers: seq.centers,
      standbyCenters: [],
      targets: seq.targets,
      primaryAdded: seq.primaryAdded,
      value: val,
      netValue: netVal,
      savedShrouds: saved,
      expectedBeacons,
      maxBeacons
    };
  }

  // 非立即照灯时（例如“先打一间必经白房”更优）：若仍有正净价值候选，保留 standbyCenters 供提前参考，不再一刀切静音
  let bestStandby = null;
  let bestStandbyMetrics = null;
  for (const entry of list) {
    const m = evalEntryMetrics(entry);
    if (m.netVal > 0 && (!bestStandbyMetrics || m.netVal > bestStandbyMetrics.netVal)) {
      bestStandby = entry;
      bestStandbyMetrics = m;
    }
  }
  if (bestStandby && bestStandbyMetrics) {
    const seq = buildSequence(
      bestStandby,
      bestStandbyMetrics.val,
      bestStandbyMetrics.netVal,
      bestStandbyMetrics.saved,
      "standby_voi"
    );
    return {
      recommended: false,
      timing: "after_step",
      centers: [],
      standbyCenters: seq.centers,
      standbyTargets: seq.targets,
      targets: [],
      primaryAdded: seq.primaryAdded,
      value: bestStandbyMetrics.val,
      netValue: bestStandbyMetrics.netVal,
      savedShrouds: bestStandbyMetrics.saved,
      expectedBeacons,
      maxBeacons
    };
  }

  return {
    recommended: false,
    timing: "none",
    centers: [],
    standbyCenters: [],
    targets: [],
    primaryAdded: 0,
    value: 0,
    netValue: 0,
    savedShrouds: 0,
    expectedBeacons,
    maxBeacons
  };
}
