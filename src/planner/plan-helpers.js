// 收益规划轻量汇总与 Chan 并行矩合并共享辅助（供主线程 worker-host 与 Worker 共同引用，避免主包重复打包求解器）

import { getBeaconRevealRooms } from "./rules.js";

export const CHUNK_STAT_STRIDE = 7;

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
  guide = null
) {
  if (maxBeacons <= 0) {
    return { recommended: false, centers: [], targets: [], value: 0, netValue: 0, savedShrouds: 0, maxBeacons: 0 };
  }
  const chosen =
    bestAction?.type === "beacon" ? (beaconVoiList || []).find((b) => b.id === bestAction.id) || null : null;
  if (!chosen) {
    return { recommended: false, centers: [], targets: [], value: 0, netValue: 0, savedShrouds: 0, maxBeacons };
  }
  const val = Number.isFinite(chosen.refinedVoi) ? chosen.refinedVoi : chosen.coarseVoi || 0;
  const netVal = Number.isFinite(chosen.refinedNetVoi) ? chosen.refinedNetVoi : chosen.coarseNetVoi || 0;
  const saved = Number.isFinite(chosen.shroudsSaved)
    ? Math.max(0, chosen.shroudsSaved)
    : shroudUnitCost > 0
      ? Math.max(0, val / shroudUnitCost)
      : 0;
  if (netVal <= 0) {
    return {
      recommended: false,
      centers: [],
      targets: [],
      value: val,
      netValue: netVal,
      savedShrouds: saved,
      maxBeacons
    };
  }

  const covered = new Set(chosen.targets || []);
  const centers = [
    {
      id: chosen.id,
      x: chosen.id % size,
      y: (chosen.id / size) | 0,
      added: covered.size,
      targets: [...covered],
      voi: val,
      netVoi: netVal,
      savedShrouds: saved,
      role: "primary_voi"
    }
  ];

  if (maxBeacons > 1 && obs && guide && (guide.unknownIds?.length || 0) > covered.size) {
    const exitX = size - 1;
    const exitY = size - 1;
    const maxDist = Math.max(1, exitX + exitY);
    const usedCenters = new Set([chosen.id]);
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
            const progress = 1 - (Math.abs(exitX - p.x) + Math.abs(exitY - p.y)) / maxDist;
            const tau = guide.treasureProbByCell[tid] || 0;
            const passP = guide.passableProbByCell[tid] || 0;
            score += 1 + tau * 4 + passP * 0.5 + progress * 0.35;
          }
          if (fresh.length === 0) continue;
          if (
            !bestNext ||
            score > bestNext.score + 1e-9 ||
            (Math.abs(score - bestNext.score) <= 1e-9 && fresh.length > bestNext.targets.length)
          ) {
            bestNext = { id: cid, x: cx, y: cy, targets: fresh, score };
          }
        }
      }
      if (!bestNext) break;
      usedCenters.add(bestNext.id);
      for (const t of bestNext.targets) covered.add(t);
      centers.push({
        id: bestNext.id,
        x: bestNext.x,
        y: bestNext.y,
        added: bestNext.targets.length,
        targets: bestNext.targets,
        role: "followup_guide"
      });
    }
  }

  return {
    recommended: true,
    centers: centers.slice(0, maxBeacons),
    targets: [...covered],
    value: val,
    netValue: netVal,
    savedShrouds: saved,
    maxBeacons
  };
}
