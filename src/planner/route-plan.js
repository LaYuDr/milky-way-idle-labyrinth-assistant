// 纯 ESM 统一 RoutePlan 适配器、代币当量价值折算、四级执行顺序推导与防抖动替换策略

import { STORAGE_KEYS } from "../core/config.js";
import { neighbors } from "./path-solver.js";
import { ROOM_TYPE, getTorchPreserveRate } from "./rules.js";

export const ROUTE_DISPLAY_STORAGE_KEY = STORAGE_KEYS.ROUTE_DISPLAY;

export const STRATEGIES = Object.freeze({
  OFF: "off",
  SPEED: "speed",
  GAIN: "gain"
});

export const DEFAULT_QUEUE_CAP = 7;

export const PRICING_MODE = Object.freeze({
  TOKEN_EQUIVALENT: "token_equivalent"
});

// 3 档斗篷消耗偏好预设
export const SHROUD_PREFERENCES = Object.freeze({
  save: Object.freeze({ id: "save", label: "省篷冲层", shroudScale: 1.65 }),
  balanced: Object.freeze({ id: "balanced", label: "均衡", shroudScale: 1.0 }),
  greedy: Object.freeze({ id: "greedy", label: "贪箱", shroudScale: 0.55 })
});

export const DEFAULT_TOKEN_WEIGHTS = Object.freeze({
  token: 1,
  skillingBox: 20,
  combatBox: 20,
  refinementChest: 40,
  purityRune: 0,
  xpPerThousand: 0
});

// 影子价格默认兜底值（代币当量）
export const DEFAULT_SHADOW_PRICES = Object.freeze({
  shroud: 14,
  beacon: 5,
  torch: 0.5
});

export function normalizeShroudPreference(pref) {
  if (typeof pref === "string" && Object.hasOwn(SHROUD_PREFERENCES, pref)) return pref;
  return "balanced";
}

export function normalizePricingConfig(input = {}) {
  const mode = PRICING_MODE.TOKEN_EQUIVALENT;
  const refundUnusedSupplies = Boolean(input.refundUnusedSupplies);
  const lambdaTime = Math.max(0, Number(input.lambdaTime) || 0);
  const tokenWeights = {
    ...DEFAULT_TOKEN_WEIGHTS,
    ...(input.tokenWeights && typeof input.tokenWeights === "object" ? input.tokenWeights : {})
  };
  const fallbackShadowPrices = {
    ...DEFAULT_SHADOW_PRICES,
    ...(input.fallbackShadowPrices && typeof input.fallbackShadowPrices === "object" ? input.fallbackShadowPrices : {})
  };
  return { mode, refundUnusedSupplies, lambdaTime, tokenWeights, fallbackShadowPrices };
}

// 正式服单房通关期望奖励向量
export function expectedRoomRewards(roomType, floor) {
  const f = Math.max(1, Math.floor(Number(floor) || 1));
  if (roomType === ROOM_TYPE.TREASURE) {
    const boxChance = Math.min(f * 0.05, 0.5);
    return {
      tokens: Math.min(f, 10),
      skillingBoxes: boxChance,
      combatBoxes: boxChance,
      refinementChests: 0,
      purityRunes: 0,
      points: f,
      xp: 0
    };
  }
  if (roomType === ROOM_TYPE.DESCEND) {
    return {
      tokens: 5 * f + (f >= 6 ? (5 * (f - 5) * (f - 4)) / 2 : 0),
      skillingBoxes: f >= 4 ? (f - 3) / 2 : 0,
      combatBoxes: f >= 4 ? (f - 3) / 2 : 0,
      refinementChests: f >= 6 ? 1 + (f - 6) / 5 : 0,
      purityRunes: f >= 8 ? Math.min(1, (f - 7) * 0.02) : 0,
      points: f,
      xp: 0
    };
  }
  if (roomType === ROOM_TYPE.SKILLING || roomType === ROOM_TYPE.COMBAT) {
    const tokenChance = Math.min(f * 0.05, 0.5);
    const boxChance = Math.min(f * 0.01, 0.1);
    return {
      tokens: tokenChance,
      skillingBoxes: roomType === ROOM_TYPE.SKILLING ? boxChance : 0,
      combatBoxes: roomType === ROOM_TYPE.COMBAT ? boxChance : 0,
      refinementChests: 0,
      purityRunes: 0,
      points: f,
      xp: 0
    };
  }
  return { tokens: 0, skillingBoxes: 0, combatBoxes: 0, refinementChests: 0, purityRunes: 0, points: 0, xp: 0 };
}

export function valueOfRewardVector(vec, pricingInput = {}) {
  if (!vec) return 0;
  const cfg = normalizePricingConfig(pricingInput);
  const w = cfg.tokenWeights;
  return (
    (Number(vec.tokens) || 0) * (Number(w.token) || 0) +
    (Number(vec.skillingBoxes) || 0) * (Number(w.skillingBox) || 0) +
    (Number(vec.combatBoxes) || 0) * (Number(w.combatBox) || 0) +
    (Number(vec.refinementChests) || 0) * (Number(w.refinementChest) || 0) +
    (Number(vec.purityRunes) || 0) * (Number(w.purityRune) || 0) +
    ((Number(vec.xp) || 0) / 1000) * (Number(w.xpPerThousand) || 0)
  );
}

// 单一来源的默认代币当量奖励值（供 rollout 与规划器共享）
export function defaultRewardValues(floor, pricingInput = {}) {
  return {
    challenge: valueOfRewardVector(expectedRoomRewards(ROOM_TYPE.SKILLING, floor), pricingInput),
    treasure: valueOfRewardVector(expectedRoomRewards(ROOM_TYPE.TREASURE, floor), pricingInput),
    exit: valueOfRewardVector(expectedRoomRewards(ROOM_TYPE.DESCEND, floor), pricingInput)
  };
}

// 首次进房期望火把消耗 = 1 - 保留率（1.0 / 0.9 / 0.8）
export function expectedTorchConsumption(torchItemHrid) {
  return 1 - getTorchPreserveRate(torchItemHrid);
}

export function directSupplyCosts(pricingInput = {}) {
  const cfg = normalizePricingConfig(pricingInput);
  if (!cfg.refundUnusedSupplies) {
    return { torch: 0, shroud: 0, beacon: 0 };
  }
  return {
    torch: Math.max(0, Number(cfg.tokenWeights.torch) || 0),
    shroud: Math.max(0, Number(cfg.tokenWeights.shroud) || 0),
    beacon: Math.max(0, Number(cfg.tokenWeights.beacon) || 0)
  };
}

export function getShadowPrices(pricingInput = {}) {
  const cfg = normalizePricingConfig(pricingInput);
  const fb = cfg.fallbackShadowPrices;
  const shroud = Math.max(0, Number(fb.shroud) || 0);
  const beacon = Math.max(0, Number(fb.beacon) || 0);
  const torch = Math.max(0, Number(fb.torch) || 0);
  return {
    source: "estimated",
    estimated: true,
    shroud,
    beacon,
    torch,
    continuationValue: (ns, nb, nt) => Math.max(0, ns * shroud + nb * beacon + nt * torch)
  };
}

export function buildPlannerValueParams(obs, options = {}) {
  const floor = Math.max(1, Math.floor(Number(obs?.currentFloor) || 1));
  const cfg = normalizePricingConfig(options.pricing || options);
  const shroudPreference = normalizeShroudPreference(options.shroudPreference ?? options.pricing?.shroudPreference);
  const shroudScale = SHROUD_PREFERENCES[shroudPreference].shroudScale;
  const direct = directSupplyCosts(cfg);
  const rawShadow = getShadowPrices(cfg);
  const scaledShroudShadow = rawShadow.shroud * shroudScale;
  const shroudDelta = scaledShroudShadow - rawShadow.shroud;
  const shadow = {
    ...rawShadow,
    shroud: scaledShroudShadow,
    continuationValue: (ns, nb, nt) => Math.max(0, rawShadow.continuationValue(ns, nb, nt) + ns * shroudDelta)
  };
  const torchConsume = expectedTorchConsumption(obs?.torchItemHrid || "/items/expert_torch");

  const challengeVec = expectedRoomRewards(ROOM_TYPE.SKILLING, floor);
  const treasureVec = expectedRoomRewards(ROOM_TYPE.TREASURE, floor);
  const exitVec = expectedRoomRewards(ROOM_TYPE.DESCEND, floor);

  return {
    pricingMode: cfg.mode,
    shroudPreference,
    shroudScale,
    refundUnusedSupplies: cfg.refundUnusedSupplies,
    lambdaTime: cfg.lambdaTime,
    shadowSource: shadow.source,
    shadowEstimated: shadow.estimated,
    torchExpectedConsumption: torchConsume,
    torchDirectCost: direct.torch,
    shroudDirectCost: direct.shroud,
    beaconDirectCost: direct.beacon,
    torchShadowPrice: shadow.torch,
    shroudShadowPrice: shadow.shroud,
    beaconShadowPrice: shadow.beacon,
    torchUnitCost: torchConsume * (direct.torch + shadow.torch),
    shroudUnitCost: direct.shroud + shadow.shroud,
    beaconUnitCost: direct.beacon + shadow.beacon,
    challengeValue: valueOfRewardVector(challengeVec, cfg),
    treasureValue: valueOfRewardVector(treasureVec, cfg),
    exitValue: valueOfRewardVector(exitVec, cfg),
    rawRewards: {
      challenge: challengeVec,
      treasure: treasureVec,
      exit: exitVec
    },
    continuationValue: shadow.continuationValue
  };
}

export function isValidStrategy(value) {
  return value === STRATEGIES.OFF || value === STRATEGIES.SPEED || value === STRATEGIES.GAIN;
}

function formatCoord(id, size) {
  return `(${id % size},${(id / size) | 0})`;
}

// 解析当前 v2 路线显示存储状态（STORAGE_KEYS.ROUTE_DISPLAY）
export function parseRouteDisplayState(raw) {
  let obj = null;
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    obj = raw;
  } else if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) obj = parsed;
    } catch {
      obj = null;
    }
  }
  if (!obj) return { automatic: true, override: null };
  const automatic = typeof obj.automatic === "boolean" ? obj.automatic : true;
  const ov = obj.override;
  const override =
    ov && typeof ov === "object" && typeof ov.key === "string" && isValidStrategy(ov.value)
      ? { key: ov.key, value: ov.value }
      : null;
  return { automatic, override };
}

// 决定本层生效策略的四条规则
export function resolveFloorStrategy({ automatic = true, stopBeforeFloor = null, floor = null, override = null } = {}) {
  if (isValidStrategy(override)) return override;
  if (!automatic) return STRATEGIES.OFF;
  if (
    stopBeforeFloor === null ||
    stopBeforeFloor === undefined ||
    (Number.isSafeInteger(floor) && floor > 0 && floor < stopBeforeFloor)
  ) {
    return STRATEGIES.SPEED;
  }
  return STRATEGIES.OFF;
}

// 从 Steiner 树推导四级执行顺序并按原生队列上限 (3..7) 分段
// 优先级：1 相邻正收益宝箱 -> 2 朝出口无斗篷主干 -> 3 斗篷节点 -> 4 宝箱支线（火把紧张时出口主干优先）
export function deriveGainExecutionOrder({
  size,
  rootIds = [0],
  clearCells = [],
  shroudCells = [],
  cells = [],
  terminals = [],
  selectedTerminals = [],
  exitId = size * size - 1,
  queueCap = DEFAULT_QUEUE_CAP,
  prioritizeExitForTorch = false
} = {}) {
  const cap = Math.max(3, Math.min(7, Math.floor(Number(queueCap) || DEFAULT_QUEUE_CAP)));
  const rootSet = new Set(rootIds && rootIds.length ? rootIds : [0]);
  const shroudSet = new Set((shroudCells || []).filter((id) => !rootSet.has(id) && !cells[id]?.cleared));
  const clearSet = new Set(
    (clearCells || []).filter((id) => !rootSet.has(id) && !shroudSet.has(id) && !cells[id]?.cleared)
  );
  const remaining = new Set([...clearSet, ...shroudSet]);

  if (remaining.size === 0) {
    return { steps: [], segments: [], firstBatchEnd: 0, queueCap: cap };
  }

  const reached = new Set(rootSet);
  const expandCleared = (seedList) => {
    const q = [...seedList];
    for (let i = 0; i < q.length; i += 1) {
      for (const nb of neighbors(q[i], size)) {
        if (!reached.has(nb) && cells[nb]?.cleared) {
          reached.add(nb);
          q.push(nb);
        }
      }
    }
  };
  expandCleared(rootSet);

  const positiveTreasureSet = new Set();
  const termList = selectedTerminals.length ? selectedTerminals : terminals;
  for (const t of termList) {
    if (t && t.kind === "treasure" && Number(t.prize) > 0 && remaining.has(t.id)) {
      positiveTreasureSet.add(t.id);
    }
  }

  const subgraph = new Set([...remaining, ...reached]);
  for (let id = 0; id < cells.length; id += 1) {
    if (cells[id]?.cleared) subgraph.add(id);
  }

  const distToExit = new Map();
  const exitOnTree = remaining.has(exitId) || termList.some((t) => t?.id === exitId);
  if (exitOnTree && subgraph.has(exitId)) {
    distToExit.set(exitId, 0);
    const q = [exitId];
    for (let i = 0; i < q.length; i += 1) {
      const u = q[i];
      const du = distToExit.get(u);
      for (const nb of neighbors(u, size)) {
        if (subgraph.has(nb) && !distToExit.has(nb)) {
          distToExit.set(nb, du + 1);
          q.push(nb);
        }
      }
    }
  }

  const exitPathSet = new Set();
  if (distToExit.size > 0) {
    const distFromRoot = new Map();
    const q = [];
    for (const id of reached) {
      distFromRoot.set(id, 0);
      q.push(id);
    }
    for (let i = 0; i < q.length; i += 1) {
      const u = q[i];
      const du = distFromRoot.get(u);
      for (const nb of neighbors(u, size)) {
        if (subgraph.has(nb) && !distFromRoot.has(nb)) {
          distFromRoot.set(nb, du + 1);
          q.push(nb);
        }
      }
    }
    const rootToExit = distFromRoot.get(exitId);
    if (Number.isFinite(rootToExit)) {
      for (const id of remaining) {
        const dFrom = distFromRoot.get(id);
        const dTo = distToExit.get(id);
        if (Number.isFinite(dFrom) && Number.isFinite(dTo) && dFrom + dTo === rootToExit) {
          exitPathSet.add(id);
        }
      }
    }
  }

  const isAdjToReached = (id) => neighbors(id, size).some((nb) => reached.has(nb));
  const steps = [];

  while (remaining.size > 0) {
    const candidates = [];
    for (const id of remaining) {
      const isShroud = shroudSet.has(id);
      const adj = isAdjToReached(id);
      if (!isShroud && !adj) continue;
      let tier;
      let phase;
      if (prioritizeExitForTorch && exitPathSet.has(id)) {
        tier = isShroud ? 2.5 : 1;
        phase = isShroud ? "shroud" : "exit";
      } else if (!isShroud && positiveTreasureSet.has(id)) {
        tier = prioritizeExitForTorch ? 2 : 1;
        phase = "dominance";
      } else if (!isShroud && exitPathSet.has(id)) {
        tier = 2;
        phase = "exit";
      } else if (isShroud) {
        tier = exitPathSet.has(id) ? 3 : 3.5;
        phase = "shroud";
      } else {
        tier = 4;
        phase = "treasure";
      }
      const dExit = distToExit.has(id)
        ? distToExit.get(id)
        : Math.abs((exitId % size) - (id % size)) + Math.abs(((exitId / size) | 0) - ((id / size) | 0));
      candidates.push({ id, isShroud, adj, tier, phase, dExit });
    }

    if (candidates.length === 0) {
      const fallbackId = Math.min(...remaining);
      candidates.push({
        id: fallbackId,
        isShroud: shroudSet.has(fallbackId),
        adj: false,
        tier: 5,
        phase: "treasure",
        dExit: 0
      });
    }

    candidates.sort((a, b) => {
      if (a.tier !== b.tier) return a.tier - b.tier;
      if (a.isShroud && b.isShroud && a.adj !== b.adj) return a.adj ? -1 : 1;
      if (a.dExit !== b.dExit) return a.dExit - b.dExit;
      return a.id - b.id;
    });

    const chosen = candidates[0];
    remaining.delete(chosen.id);
    reached.add(chosen.id);
    expandCleared([chosen.id]);

    const cellInfo = cells[chosen.id] || {};
    const isUnknown = Boolean(cellInfo.unknown);
    steps.push({
      id: chosen.id,
      order: steps.length + 1,
      action: chosen.isShroud ? "shroud" : "clear",
      certainty: isUnknown ? "branch" : "known",
      known: !isUnknown,
      phase: chosen.phase
    });
  }

  let leadClear = 0;
  while (leadClear < steps.length && steps[leadClear].action === "clear") leadClear += 1;
  const firstBatchEnd = Math.min(leadClear, cap);

  const segments = [];
  for (let start = 1; start <= steps.length; start += cap) {
    segments.push({ start, end: Math.min(steps.length, start + cap - 1) });
  }

  return { steps, segments, firstBatchEnd, queueCap: cap };
}

export function adaptSpeedResult(map, coreResult, beaconPlan = null) {
  const size = map?.size || 8;
  const route = coreResult?.main || coreResult?.breakthrough || null;
  const steps = [];

  if (route && Array.isArray(route.path)) {
    let number = 0;
    const seen = new Set();
    for (const id of route.path) {
      const cell = map.cells[id];
      const forced = Boolean(route.forcedRooms?.includes(id));
      if (!cell || id === route.source || cell.visited || (cell.entered && !forced) || seen.has(id)) continue;
      seen.add(id);
      if (!cell.entered) number += 1;
      const known = Boolean(cell.revealed && cell.passable === true);
      steps.push({
        id,
        order: cell.entered ? null : number,
        action: forced ? "shroud" : "clear",
        certainty: known ? "known" : "branch",
        known,
        entered: Boolean(cell.entered),
        forceChance: forced ? cell.forceChance : undefined
      });
    }
  }

  const treasures = (coreResult?.treasures || []).map((tr, index) => ({
    id: tr.target,
    included: index === 0,
    source: tr.source,
    path: tr.path,
    cost: tr.cost,
    marginalCost: tr.cost
  }));

  let next = null;
  if (steps.length > 0) {
    const first = steps[0];
    next = {
      type: first.action === "shroud" ? "shroud" : "enter",
      id: first.id,
      label: first.action === "shroud" ? `斗篷 ${formatCoord(first.id, size)}` : `下一格 ${formatCoord(first.id, size)}`
    };
  }

  const beacon = beaconPlan
    ? {
        centers: (beaconPlan.points || []).map((p) => ({
          id: p.id,
          x: p.id % size,
          y: (p.id / size) | 0,
          added: p.added
        })),
        targets: beaconPlan.targets || [],
        total: beaconPlan.total || 0,
        recommended: (beaconPlan.points || []).length > 0
      }
    : null;

  return {
    strategy: STRATEGIES.SPEED,
    stage: "instant",
    steps,
    treasures,
    beacon,
    next,
    comparison: null,
    segments: null,
    meta: {
      forceStatus: coreResult?.forceStatus || "",
      forceCount: route?.forceCount || 0,
      forceSuccess: route?.forceSuccess ?? 1,
      availableShrouds: route?.availableShrouds ?? null,
      explorationOptimal: coreResult?.main ? coreResult.main.explorationOptimal : true,
      cost: route?.cost ?? null,
      hasRoute: Boolean(route),
      isBreakthroughOnly: !coreResult?.main && Boolean(coreResult?.breakthrough),
      source: route?.source ?? null,
      rawPath: Array.isArray(route?.path) ? route.path : []
    }
  };
}

export function adaptGainResult(workerResult, options = {}) {
  if (!workerResult) return null;
  const size = Number(workerResult.size || options.size || 8);
  const ov = workerResult.overlay || {};
  const ordered = workerResult.orderedSteps
    ? {
        steps: workerResult.orderedSteps,
        segments: workerResult.segments || [],
        firstBatchEnd: workerResult.firstBatchEnd ?? 0,
        queueCap: workerResult.queueCap ?? DEFAULT_QUEUE_CAP
      }
    : deriveGainExecutionOrder({
        size,
        rootIds: workerResult.rootIds || [0],
        clearCells: ov.clearCells || [],
        shroudCells: ov.shroudCells || [],
        cells: options.cells || [],
        selectedTerminals: (ov.treasureCells || [])
          .filter((t) => t.included)
          .map((t) => ({ id: t.id, kind: "treasure", prize: t.prize })),
        queueCap: options.queueCap ?? DEFAULT_QUEUE_CAP
      });

  const branchSet = new Set(ov.branchCells || []);
  const steps = ordered.steps.map((s) => ({
    ...s,
    certainty: branchSet.has(s.id) || s.certainty === "branch" ? "branch" : "known",
    known: !(branchSet.has(s.id) || s.certainty === "branch")
  }));

  const treasures = (ov.treasureCells || []).map((t) => ({
    id: t.id,
    included: Boolean(t.included),
    marginalCost: t.marginalCost,
    marginalNet: t.marginalNet,
    value: t.prize,
    extraShrouds: t.extraShrouds || 0
  }));

  const beaconInfo = workerResult.beaconAdvice || null;
  const beacon = beaconInfo
    ? {
        centers: beaconInfo.centers || [],
        standbyCenters: beaconInfo.standbyCenters || [],
        standbyTargets: beaconInfo.standbyTargets || [],
        targets: beaconInfo.targets || [],
        total: (beaconInfo.targets || []).length,
        primaryAdded: beaconInfo.primaryAdded ?? (beaconInfo.centers?.[0]?.added || 0),
        value: beaconInfo.value,
        netValue: beaconInfo.netValue,
        savedShrouds: beaconInfo.savedShrouds,
        expectedBeacons: beaconInfo.expectedBeacons ?? null,
        timing: beaconInfo.timing || (beaconInfo.recommended ? "now" : "none"),
        recommended: Boolean(beaconInfo.recommended),
        maxBeacons: beaconInfo.maxBeacons
      }
    : Number.isInteger(ov.beaconCenter)
      ? {
          centers: [
            {
              id: ov.beaconCenter,
              x: ov.beaconCenter % size,
              y: (ov.beaconCenter / size) | 0,
              added: (ov.beaconTargets || []).length
            }
          ],
          targets: ov.beaconTargets || [],
          total: (ov.beaconTargets || []).length,
          recommended: true
        }
      : null;

  const nextAction = workerResult.nextAction || null;
  const next = nextAction
    ? {
        type: nextAction.type,
        id: nextAction.id ?? null,
        label: workerResult.nextActionLabel || "等待",
        gain: workerResult.expectedGap || 0,
        mean: workerResult.bestMean,
        se: workerResult.bestSe,
        ciLow: workerResult.bestCiLow,
        ciHigh: workerResult.bestCiHigh
      }
    : null;

  return {
    strategy: STRATEGIES.GAIN,
    stage: workerResult.stage === "refined" ? "refined" : "coarse",
    steps,
    treasures,
    treasureLedger: workerResult.treasureLedger || [],
    plans: workerResult.plans || [],
    defaultPlanId: workerResult.defaultPlanId || "recommended",
    unknownStats: workerResult.unknownStats || null,
    torchSafety: workerResult.torchSafety || null,
    exitDiagnostic: workerResult.exitDiagnostic || null,
    lowWinWhiteRooms: workerResult.lowWinWhiteRooms || [],
    beacon,
    next,
    comparison: workerResult.comparisonRows || [],
    segments: {
      queueCap: ordered.queueCap,
      firstBatchEnd: ordered.firstBatchEnd,
      ranges: ordered.segments
    },
    meta: {
      ...(workerResult.meta || {}),
      elapsedMs: workerResult.elapsedMs || 0,
      particlesEvaluated: workerResult.particlesEvaluated || 0,
      mandatoryQueueIds: workerResult.mandatoryQueueIds || [],
      generation: workerResult.generation
    }
  };
}

// 置信上界防抖动：已稳定精化建议仅在新期望严格超过旧建议置信上界时才替换；地图事实、队列或假白房可行性变化立即替换
export function shouldReplaceGainPlan(
  currentPlan,
  candidatePlan,
  { factsOrQueueChanged = false, evalFeasibilityChanged = false } = {}
) {
  if (!candidatePlan) return false;
  if (!currentPlan || factsOrQueueChanged || evalFeasibilityChanged) return true;
  if (currentPlan.stage === "coarse" && candidatePlan.stage === "refined") return true;
  const curNext = currentPlan.next;
  const candNext = candidatePlan.next;
  if (!curNext || !candNext) return true;
  if (curNext.type === candNext.type && curNext.id === candNext.id) return true;
  if (currentPlan.stage !== "refined") return true;
  const candMean = Number(candNext.mean);
  const curCiHigh = Number(curNext.ciHigh);
  if (!Number.isFinite(candMean) || !Number.isFinite(curCiHigh)) return true;
  return candMean > curCiHigh;
}
