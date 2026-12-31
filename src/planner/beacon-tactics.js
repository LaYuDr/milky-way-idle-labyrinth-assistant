// 统一军师级探照灯战术评估与前缀锚定精确加权覆盖引擎（纯 ESM，零 DOM 依赖）
// 核心流程：收缩成本图 + 因果免费揭示扣除 + DAG 走廊流/Tarjan 割点/单格绕行 EVPI + 宝箱期权权重场 + 8KB LUT 前缀锚定精确分支定界

import { gridNeighbors } from "../core/utils.js";
import { BEACON_PATTERNS } from "./beacons.js";

const SQRT2PI_INV = 0.3989422804014327;
const LN2 = Math.LN2;
const WEIGHT_SCALE_MAX = 65535;
const DEFAULT_OP_BUDGET = 350000;
const ANCHOR_TOLERANCE = 0.015;
const MIN_UTILIZATION_TRANSIT = 0.35;
const MIN_UTILIZATION_CLEAR = 0.25;
const LOW_EFFICIENCY_RATIO = 0.45;

// 标准正态分布 PDF 与 CDF（Abramowitz-Stegun 7.1.26，误差 < 1.5e-7）
function normalPdf(z) {
  return SQRT2PI_INV * Math.exp(-0.5 * z * z);
}

function normalCdf(z) {
  if (z <= -8) return 0;
  if (z >= 8) return 1;
  const sign = z < 0 ? -1 : 1;
  const x = Math.abs(z) * 0.7071067811865475;
  const t = 1 / (1 + 0.3275911 * x);
  const poly = (((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592;
  const erf = 1 - poly * t * Math.exp(-x * x);
  return 0.5 * (1 + sign * erf);
}

// Bachelier 闭式看涨期权 E[max(0, strike - X)], X ~ N(mean, sigma^2)
function callOptionValue(strike, mean, sigma) {
  if (sigma <= 1e-9) return Math.max(0, strike - mean);
  const diff = strike - mean;
  const z = diff / sigma;
  return Math.max(0, diff * normalCdf(z) + sigma * normalPdf(z));
}

function popcount32(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

// 与 route-plan.js 同源的官方代币当量期望公式（避免循环依赖）
function defaultFloorRewards(floor) {
  const f = Math.max(1, Math.floor(Number(floor) || 1));
  const boxChance = Math.min(f * 0.05, 0.5);
  const treasure = Math.min(f, 10) + boxChance * 40;
  const exitTokens = 5 * f + (f >= 6 ? (5 * (f - 5) * (f - 4)) / 2 : 0);
  const exitBoxes = f >= 4 ? f - 3 : 0;
  const exitRef = f >= 6 ? 1 + (f - 6) / 5 : 0;
  const exit = exitTokens + exitBoxes * 20 + exitRef * 40;
  const challenge = Math.min(f * 0.05, 0.5) + Math.min(f * 0.01, 0.1) * 20;
  return { treasure, exit, challenge };
}

function floorPriorRedRate(floor) {
  if (floor <= 5) return 0.05;
  if (floor <= 7) return 0.14;
  if (floor === 8) return 0.25;
  if (floor === 9) return 0.42;
  if (floor === 10) return 0.56;
  if (floor === 11) return 0.72;
  return 0.82;
}

function resolveFloorIntent(floor, shroudCount, beaconCount, requestedIntent) {
  if (requestedIntent === "transit" || requestedIntent === "clear") return requestedIntent;
  if (floor >= 11) return "clear";
  if (floor >= 9 && Number.isInteger(shroudCount) && shroudCount <= 2) return "clear";
  if (Number.isInteger(beaconCount) && beaconCount >= 10 && floor >= 9) return "clear";
  return "transit";
}

function getStrictPattern(item) {
  return typeof item === "string" && Object.hasOwn(BEACON_PATTERNS, item) ? BEACON_PATTERNS[item] : null;
}

// 由运行时 DOM 地图对象构造统一战术上下文
export function buildTacticalContextFromMap(map, options = {}) {
  const size = Number(map?.size) || 0;
  const n = size * size;
  if (size < 2 || !Array.isArray(map?.cells) || map.cells.length !== n) return null;

  const item = options.item ?? map.beaconAdvice?.item ?? null;
  if (!getStrictPattern(item)) return null;

  const stateLab = options.state?.characterLabyrinth || null;
  const floor = Math.max(
    1,
    Math.floor(Number(options.floor ?? map.floor ?? stateLab?.currentFloor ?? (size >= 8 ? 8 : size - 3)) || 1)
  );
  const rewards = defaultFloorRewards(floor);
  const vp = options.vp || null;

  const torchItem = stateLab?.torchItemHrid || "/items/expert_torch";
  const torchPreserve = torchItem === "/items/expert_torch" ? 0.2 : torchItem === "/items/advanced_torch" ? 0.1 : 0;
  const torchExpectedConsume = 1 - torchPreserve;
  const torchCount = Number.isInteger(options.torchCount)
    ? options.torchCount
    : Number.isInteger(stateLab?.torchCount)
      ? stateLab.torchCount
      : null;
  const shroudCount = Number.isInteger(options.shroudCount)
    ? options.shroudCount
    : Number.isInteger(map.shroudCount)
      ? map.shroudCount
      : Number.isInteger(stateLab?.shroudCount)
        ? stateLab.shroudCount
        : null;
  const beaconCount = Number.isInteger(options.beaconCount)
    ? options.beaconCount
    : Number.isInteger(map.beaconAdvice?.remaining)
      ? map.beaconAdvice.remaining
      : Number.isInteger(stateLab?.beaconCount)
        ? stateLab.beaconCount
        : null;

  const roomEvaluations = options.roomEvaluations || null;
  const readEval = (id) => {
    if (!roomEvaluations) return null;
    const x = id % size;
    const y = (id / size) | 0;
    const key = `${x},${y}`;
    if (roomEvaluations instanceof Map) return roomEvaluations.get(key) ?? roomEvaluations.get(id) ?? null;
    return roomEvaluations[key] ?? roomEvaluations[id] ?? null;
  };

  let visibleUnclaimedTreasures = 0;
  let visibleClaimedTreasures = 0;
  let visibleRedChallenges = 0;
  let visibleChallenges = 0;
  const cells = new Array(n);
  const exitId = n - 1;

  for (let id = 0; id < n; id += 1) {
    const raw = map.cells[id] || {};
    const visited = Boolean(raw.visited || id === 0);
    const revealed = Boolean(raw.revealed || visited || id === exitId);
    const entered = Boolean(raw.entered);
    const isTreasure = raw.type === "treasure";
    const ev = readEval(id);
    const winRate = Number.isFinite(ev?.p)
      ? ev.p
      : Number.isFinite(ev?.winRate)
        ? ev.winRate
        : raw.passable === false
          ? 0
          : raw.passable === true
            ? 0.85
            : null;
    const zeroWinWhite = Boolean(
      revealed && !visited && !isTreasure && raw.passable === true && winRate !== null && winRate <= 0
    );
    const isRed = Boolean(
      revealed && !visited && !isTreasure && id !== exitId && (raw.passable === false || zeroWinWhite)
    );
    const canShroud = Boolean(
      revealed &&
      !visited &&
      !isTreasure &&
      id !== exitId &&
      (raw.forceChance == null ? true : Number(raw.forceChance) > 0)
    );
    const shroudRate = raw.forceChance == null ? 1 : Math.max(0, Math.min(1, Number(raw.forceChance)));

    if (revealed && isTreasure) {
      if (visited) visibleClaimedTreasures += 1;
      else visibleUnclaimedTreasures += 1;
    } else if (revealed && !visited && id !== exitId && !isTreasure && raw.passable !== null) {
      visibleChallenges += 1;
      if (isRed) visibleRedChallenges += 1;
    }

    cells[id] = {
      id,
      visited,
      revealed,
      entered,
      isTreasure,
      isExit: id === exitId,
      isRed,
      zeroWinWhite,
      passable: visited || id === exitId || isTreasure || (revealed && !isRed),
      winRate: visited ? 1 : isTreasure ? 1 : winRate,
      canShroud,
      shroudRate
    };
  }

  const totalTreasures = Number.isInteger(options.treasureTotal)
    ? options.treasureTotal
    : Number.isInteger(stateLab?.totalTreasureRooms)
      ? stateLab.totalTreasureRooms
      : Math.min(floor, 6);
  const remainingTreasures = Number.isInteger(options.treasureRemaining)
    ? options.treasureRemaining
    : Number.isInteger(stateLab?.remainingTreasureRooms)
      ? stateLab.remainingTreasureRooms
      : Math.max(0, totalTreasures - visibleClaimedTreasures);

  const priorQ = floorPriorRedRate(floor);
  const redPrior = (priorQ * 4 + visibleRedChallenges) / (4 + visibleChallenges);

  return {
    size,
    floor,
    item,
    cells,
    queue: Array.isArray(options.queue) ? options.queue : Array.isArray(map.queue) ? map.queue : [],
    plannedPath: Array.isArray(options.path) ? options.path : [],
    plannedShrouds: Array.isArray(options.forcedRooms) ? options.forcedRooms : [],
    shroudCount,
    beaconCount,
    torchCount,
    torchExpectedConsume,
    remainingTreasures,
    visibleUnclaimedTreasures,
    redPrior,
    belief: options.belief || null,
    vp: {
      torchUnitCost: vp?.torchUnitCost ?? torchExpectedConsume * 0.5,
      shroudUnitCost: vp?.shroudUnitCost ?? 14,
      beaconUnitCost: vp?.beaconUnitCost ?? 5,
      treasureValue: vp?.treasureValue ?? rewards.treasure,
      exitValue: vp?.exitValue ?? rewards.exit,
      challengeValue: vp?.challengeValue ?? rewards.challenge
    },
    floorIntent: resolveFloorIntent(floor, shroudCount, beaconCount, options.floorIntent),
    prevPlanIds: Array.isArray(options.prevPlanIds) ? options.prevPlanIds : []
  };
}

// 由规划器 / 离线沙盒观测 obs + belief + vp 构造统一战术上下文
export function buildTacticalContextFromObs(obs, belief = null, vp = null, options = {}) {
  const size = Number(obs?.size) || 0;
  const n = size * size;
  if (size < 2 || !Array.isArray(obs?.roomData)) return null;

  const item = options.item ?? obs.beaconItemHrid ?? null;
  if (!getStrictPattern(item)) return null;

  const floor = Math.max(1, Math.floor(Number(obs.currentFloor) || 1));
  const rewards = defaultFloorRewards(floor);
  const exitId = n - 1;

  const torchItem = obs.torchItemHrid || "/items/expert_torch";
  const torchPreserve = torchItem === "/items/expert_torch" ? 0.2 : torchItem === "/items/advanced_torch" ? 0.1 : 0;
  const torchExpectedConsume = 1 - torchPreserve;
  const shroudCount = Number.isInteger(obs.shroudCount) ? obs.shroudCount : 0;
  const beaconCount = Number.isInteger(obs.beaconCount) ? obs.beaconCount : 0;
  const torchCount = Number.isInteger(obs.torchCount) ? obs.torchCount : null;

  const evaluateRoom = typeof options.evaluateRoom === "function" ? options.evaluateRoom : null;
  const builtCells = options.builtCells || null;

  let visibleUnclaimedTreasures = 0;
  let visibleClaimedTreasures = 0;
  let visibleRedChallenges = 0;
  let visibleChallenges = 0;
  const cells = new Array(n);

  for (let id = 0; id < n; id += 1) {
    const x = id % size;
    const y = (id / size) | 0;
    const room = obs.roomData[y]?.[x];
    const hasRoom = Boolean(room && typeof room === "object" && Object.keys(room).length > 0);
    const visited = Boolean(id === 0 || (hasRoom && room.isCleared));
    const revealed = Boolean(visited || id === exitId || (hasRoom && (room.revealed !== false || room.roomType)));
    const entered = Boolean(hasRoom && (room.entryCount || 0) > 0);
    const isTreasure = Boolean(hasRoom && room.roomType === "/labyrinth_room_types/treasure");

    let isRed = false;
    let zeroWinWhite = false;
    let winRate = visited || isTreasure ? 1 : null;
    let canShroud = false;
    let shroudRate = 1;

    if (revealed && !visited && !isTreasure && id !== exitId) {
      const bc = builtCells?.[id] || null;
      if (bc) {
        isRed = !Number.isFinite(bc.fightCost);
        zeroWinWhite = Boolean(bc.zeroWinWhite);
        winRate = Number.isFinite(bc.winRate) ? bc.winRate : isRed ? 0 : 0.85;
        canShroud = Boolean(bc.canShroud);
        shroudRate = Number.isFinite(bc.shroudRate) ? bc.shroudRate : 1;
      } else {
        const ev = evaluateRoom ? evaluateRoom(room) : null;
        const wouldSkip = Boolean(room?.passable === false || ev?.wouldSkip);
        winRate = Number.isFinite(ev?.winRate) ? ev.winRate : wouldSkip ? 0 : 0.85;
        zeroWinWhite = !wouldSkip && winRate <= 0;
        isRed = wouldSkip || zeroWinWhite;
        canShroud =
          room?.roomType === "/labyrinth_room_types/combat" || room?.roomType === "/labyrinth_room_types/skilling";
        if (canShroud && Number.isFinite(ev?.shroudRate)) {
          shroudRate = Math.max(0, Math.min(1, ev.shroudRate));
          if (shroudRate <= 0) canShroud = false;
        }
      }
      visibleChallenges += 1;
      if (isRed) visibleRedChallenges += 1;
    } else if (revealed && isTreasure) {
      if (visited) visibleClaimedTreasures += 1;
      else visibleUnclaimedTreasures += 1;
    }

    cells[id] = {
      id,
      visited,
      revealed,
      entered,
      isTreasure,
      isExit: id === exitId,
      isRed,
      zeroWinWhite,
      passable: visited || id === exitId || isTreasure || (revealed && !isRed),
      winRate,
      canShroud,
      shroudRate
    };
  }

  const totalTreasures = Number.isInteger(obs.treasureTotal) ? obs.treasureTotal : Math.min(floor, 6);
  const remainingTreasures = Number.isInteger(obs.treasureRemaining)
    ? obs.treasureRemaining
    : Math.max(0, totalTreasures - visibleClaimedTreasures);

  const priorQ = belief?.mixture?.challengePrior?.redProb ?? floorPriorRedRate(floor);
  const redPrior = belief ? priorQ : (priorQ * 4 + visibleRedChallenges) / (4 + visibleChallenges);

  return {
    size,
    floor,
    item,
    cells,
    queue: Array.isArray(obs.queue) ? obs.queue : [],
    plannedPath: Array.isArray(options.path) ? options.path : [],
    plannedShrouds: Array.isArray(options.forcedRooms) ? options.forcedRooms : [],
    shroudCount,
    beaconCount,
    torchCount,
    torchExpectedConsume,
    remainingTreasures,
    visibleUnclaimedTreasures,
    redPrior,
    belief,
    vp: {
      torchUnitCost: vp?.torchUnitCost ?? torchExpectedConsume * 0.5,
      shroudUnitCost: vp?.shroudUnitCost ?? 14,
      beaconUnitCost: vp?.beaconUnitCost ?? 5,
      treasureValue: vp?.treasureValue ?? rewards.treasure,
      exitValue: vp?.exitValue ?? rewards.exit,
      challengeValue: vp?.challengeValue ?? rewards.challenge
    },
    floorIntent: resolveFloorIntent(floor, shroudCount, beaconCount, options.floorIntent),
    prevPlanIds: Array.isArray(options.prevPlanIds) ? options.prevPlanIds : []
  };
}

// 收缩连通已通关区 + 合法队列
function computeRootsAndQueue(cells, queue, size) {
  const n = size * size;
  const rootSet = new Set();
  const bfsQ = [];

  const absorbCleared = (startId) => {
    if (!rootSet.has(startId)) {
      rootSet.add(startId);
      bfsQ.push(startId);
    }
    while (bfsQ.length) {
      const cur = bfsQ.shift();
      for (const nb of gridNeighbors(cur, size)) {
        if (!rootSet.has(nb) && cells[nb].visited) {
          rootSet.add(nb);
          bfsQ.push(nb);
        }
      }
    }
  };

  if (cells[0]?.visited) absorbCleared(0);

  const validQueue = [];
  for (const id of queue || []) {
    if (!Number.isInteger(id) || id <= 0 || id >= n) continue;
    const cell = cells[id];
    if (!cell || cell.isRed) continue;
    const connected = rootSet.has(id) || gridNeighbors(id, size).some((nb) => rootSet.has(nb));
    if (!connected) continue;
    if (!cell.visited) validQueue.push(id);
    absorbCleared(id);
  }

  return { rootSet, validQueue };
}

// 轻量零 GC 小顶堆 Dijkstra（n <= 400）
function runDijkstra(size, sources, nodeCost, blockedId = -1, blockedCost = Infinity) {
  const n = size * size;
  const dist = new Float64Array(n);
  dist.fill(Infinity);
  const visited = new Uint8Array(n);

  for (const s of sources) {
    if (s >= 0 && s < n) dist[s] = 0;
  }

  for (let iter = 0; iter < n; iter += 1) {
    let u = -1;
    let best = Infinity;
    for (let i = 0; i < n; i += 1) {
      if (!visited[i] && dist[i] < best) {
        best = dist[i];
        u = i;
      }
    }
    if (u < 0 || !Number.isFinite(best)) break;
    visited[u] = 1;
    const ux = u % size;
    const uy = (u / size) | 0;
    if (ux > 0) {
      const v = u - 1;
      const c = v === blockedId ? blockedCost : nodeCost[v];
      if (!visited[v] && best + c < dist[v]) dist[v] = best + c;
    }
    if (ux + 1 < size) {
      const v = u + 1;
      const c = v === blockedId ? blockedCost : nodeCost[v];
      if (!visited[v] && best + c < dist[v]) dist[v] = best + c;
    }
    if (uy > 0) {
      const v = u - size;
      const c = v === blockedId ? blockedCost : nodeCost[v];
      if (!visited[v] && best + c < dist[v]) dist[v] = best + c;
    }
    if (uy + 1 < size) {
      const v = u + size;
      const c = v === blockedId ? blockedCost : nodeCost[v];
      if (!visited[v] && best + c < dist[v]) dist[v] = best + c;
    }
  }
  return dist;
}

// 反向 Dijkstra：dTo[u] 表示从 u 出发走到 exitId（不含 u 自身代价）的最短路
function runReverseDijkstra(size, exitId, nodeCost, rootSet) {
  const n = size * size;
  const dist = new Float64Array(n);
  dist.fill(Infinity);
  const visited = new Uint8Array(n);
  dist[exitId] = 0;

  for (let iter = 0; iter < n; iter += 1) {
    let u = -1;
    let best = Infinity;
    for (let i = 0; i < n; i += 1) {
      if (!visited[i] && dist[i] < best) {
        best = dist[i];
        u = i;
      }
    }
    if (u < 0 || !Number.isFinite(best)) break;
    visited[u] = 1;
    const stepFromU = rootSet.has(u) ? 0 : nodeCost[u];
    if (!Number.isFinite(stepFromU)) continue;
    const ux = u % size;
    const uy = (u / size) | 0;
    const cand = best + stepFromU;
    if (ux > 0 && !visited[u - 1] && cand < dist[u - 1]) dist[u - 1] = cand;
    if (ux + 1 < size && !visited[u + 1] && cand < dist[u + 1]) dist[u + 1] = cand;
    if (uy > 0 && !visited[u - size] && cand < dist[u - size]) dist[u - size] = cand;
    if (uy + 1 < size && !visited[u + size] && cand < dist[u + size]) dist[u + size] = cand;
  }
  return dist;
}

// 0-1 BFS 计算穿越最少已知红房数 sWall[u]
function computeRedWallDistance(size, rootSet, cells) {
  const n = size * size;
  const wall = new Int16Array(n);
  wall.fill(999);
  const deque = [];
  for (const r of rootSet) {
    wall[r] = 0;
    deque.push(r);
  }
  while (deque.length) {
    const u = deque.shift();
    const wu = wall[u];
    for (const v of gridNeighbors(u, size)) {
      const add = cells[v].isRed ? 1 : 0;
      if (wu + add < wall[v]) {
        wall[v] = wu + add;
        if (add === 0) deque.unshift(v);
        else deque.push(v);
      }
    }
  }
  return wall;
}

// Tarjan 割点检测（仅限非已知红房的零斗篷子图）
function computeArticulationPoints(size, rootSet, cells) {
  const n = size * size;
  const isArt = new Uint8Array(n);
  const disc = new Int16Array(n);
  const low = new Int16Array(n);
  const parent = new Int16Array(n);
  parent.fill(-1);
  let timer = 0;

  const active = new Uint8Array(n);
  for (let i = 0; i < n; i += 1) {
    if (rootSet.has(i) || !cells[i].isRed) active[i] = 1;
  }

  function dfs(u) {
    disc[u] = low[u] = ++timer;
    let children = 0;
    for (const v of gridNeighbors(u, size)) {
      if (!active[v]) continue;
      if (!disc[v]) {
        children += 1;
        parent[v] = u;
        dfs(v);
        if (low[v] < low[u]) low[u] = low[v];
        if (parent[u] !== -1 && low[v] >= disc[u]) isArt[u] = 1;
      } else if (v !== parent[u] && disc[v] < low[u]) {
        low[u] = disc[v];
      }
    }
    if (parent[u] === -1 && children > 1) isArt[u] = 1;
  }

  for (const r of rootSet) {
    if (active[r] && !disc[r]) dfs(r);
  }
  return isArt;
}

// 计算统一三项非负战术权重场
export function computeTacticalField(ctx) {
  const { size, floor, cells, queue, plannedPath, plannedShrouds, belief, vp } = ctx;
  const n = size * size;
  const exitId = n - 1;
  const { rootSet, validQueue } = computeRootsAndQueue(cells, queue, size);

  const unknownIds = [];
  const unknownMask = new Uint8Array(n);
  for (let id = 1; id < exitId; id += 1) {
    if (!cells[id].revealed && !cells[id].visited) {
      unknownIds.push(id);
      unknownMask[id] = 1;
    }
  }
  const unknownCount = unknownIds.length;
  const hiddenTreasures = belief
    ? belief.hiddenTreasures
    : Math.min(unknownCount, Math.max(0, ctx.remainingTreasures - ctx.visibleUnclaimedTreasures));

  // 1. 已知可通行可达区（零斗篷纯白房 BFS）与含斗篷已知连通最短斗篷数（0-1 BFS，不踩迷雾）
  const knownReach = new Set(rootSet);
  const kq = [...rootSet];
  while (kq.length) {
    const u = kq.shift();
    for (const v of gridNeighbors(u, size)) {
      if (knownReach.has(v)) continue;
      if (cells[v].revealed && cells[v].passable) {
        knownReach.add(v);
        kq.push(v);
      }
    }
  }
  const exitCleared = Boolean(cells[exitId].visited);
  const knownWhiteExitReachable = exitCleared || knownReach.has(exitId);

  // 已知区（含可斗篷红房，严格不含未揭示迷雾）到达出口所需最少斗篷数
  const availShrouds = Number.isInteger(ctx.shroudCount) ? ctx.shroudCount : 4;
  const knownShroudDist = new Int16Array(n);
  knownShroudDist.fill(999);
  const ksDeque = [];
  for (const r of rootSet) {
    knownShroudDist[r] = 0;
    ksDeque.push(r);
  }
  while (ksDeque.length) {
    const u = ksDeque.shift();
    const du = knownShroudDist[u];
    for (const v of gridNeighbors(u, size)) {
      if (!cells[v].revealed && !cells[v].visited && v !== exitId) continue;
      let add = 999;
      if (cells[v].visited || cells[v].passable || v === exitId) add = 0;
      else if (cells[v].isRed && cells[v].canShroud) add = 1;
      if (du + add < knownShroudDist[v]) {
        knownShroudDist[v] = du + add;
        if (add === 0) ksDeque.unshift(v);
        else ksDeque.push(v);
      }
    }
  }
  const knownMinShroudsToExit = exitCleared ? 0 : knownShroudDist[exitId];
  const knownExitReachableWithShrouds = exitCleared || knownMinShroudsToExit <= availShrouds;

  // 2. 距当前已知白房可达前沿的跳数 hFront[u]（紧邻已知可达区的未知格 hFront = 1）
  const hFront = new Int16Array(n);
  hFront.fill(999);
  const fq = [];
  for (const id of knownReach) {
    hFront[id] = 0;
    fq.push(id);
  }
  while (fq.length) {
    const u = fq.shift();
    const hu = hFront[u];
    for (const v of gridNeighbors(u, size)) {
      if (hFront[v] > hu + 1) {
        hFront[v] = hu + 1;
        fq.push(v);
      }
    }
  }

  // 3. 因果免费揭示集合（队列四邻、必经白房前缀四邻、计划斗篷四邻）+ “先清白房再点灯”判定
  const freeQueueSet = new Set();
  const enteredQueueSet = new Set();
  const freeCommitSet = new Set();
  const freeShroudSet = new Set();

  for (const qid of validQueue) {
    const cell = cells[qid];
    if (cell.entered) {
      for (const nb of gridNeighbors(qid, size)) {
        if (unknownMask[nb]) enteredQueueSet.add(nb);
      }
    }
    if (cell.revealed && cell.passable && (cell.winRate == null || cell.winRate >= 0.5)) {
      for (const nb of gridNeighbors(qid, size)) {
        if (unknownMask[nb]) freeQueueSet.add(nb);
      }
    }
  }

  for (const sid of plannedShrouds) {
    if (Number.isInteger(sid) && sid > 0 && sid < exitId) {
      for (const nb of gridNeighbors(sid, size)) {
        if (unknownMask[nb]) freeShroudSet.add(nb);
      }
    }
  }

  // 识别紧邻 rootSet 的高胜率未通关已知白房 / 宝箱
  const adjacentWhiteRooms = [];
  const adjacentRedRooms = [];
  for (let id = 1; id < exitId; id += 1) {
    if (rootSet.has(id) || cells[id].visited || !cells[id].revealed) continue;
    if (!gridNeighbors(id, size).some((nb) => rootSet.has(nb))) continue;
    if (cells[id].isRed) {
      adjacentRedRooms.push(id);
    } else if (cells[id].passable && (cells[id].winRate == null || cells[id].winRate >= 0.5)) {
      const freeNbrs = gridNeighbors(id, size).filter((nb) => unknownMask[nb]);
      adjacentWhiteRooms.push({ id, freeNbrs, isTreasure: cells[id].isTreasure, winRate: cells[id].winRate ?? 0.85 });
    }
  }

  // 将推荐主路的已知白房前缀（前 3 步）与紧邻已知宝箱纳入 freeCommitSet
  const routeCommitSet = new Set();
  if (plannedPath.length > 0) {
    let stepsAdded = 0;
    for (const pid of plannedPath) {
      if (rootSet.has(pid) || cells[pid]?.visited) continue;
      const cell = cells[pid];
      if (!cell || !cell.revealed || !cell.passable || cell.isRed || cell.isExit) break;
      if (cell.winRate !== null && cell.winRate < 0.5) break;
      routeCommitSet.add(pid);
      stepsAdded += 1;
      if (stepsAdded >= 3) break;
    }
  }
  for (const w of adjacentWhiteRooms) {
    if (w.isTreasure) routeCommitSet.add(w.id);
  }

  // 关键卡口识别（如截图：下路 0% 红蝎封死，只有 (1,0) 唯一白纸鹤能走）
  let walkFirstAdvice = null;
  const soleForcedWhite =
    validQueue.length === 0 && adjacentWhiteRooms.length === 1 && adjacentWhiteRooms[0].freeNbrs.length > 0
      ? adjacentWhiteRooms[0]
      : null;
  if (soleForcedWhite) {
    routeCommitSet.add(soleForcedWhite.id);
    walkFirstAdvice = {
      recommended: true,
      cellId: soleForcedWhite.id,
      x: soleForcedWhite.id % size,
      y: (soleForcedWhite.id / size) | 0,
      freeRevealCount: soleForcedWhite.freeNbrs.length,
      soleExit: true,
      label: `先打 (${soleForcedWhite.id % size},${(soleForcedWhite.id / size) | 0}) 免费开 ${soleForcedWhite.freeNbrs.length} 格`
    };
  } else if (validQueue.length === 0 && adjacentWhiteRooms.length > 0) {
    const bestWhite = adjacentWhiteRooms
      .slice()
      .sort(
        (a, b) =>
          Number(b.isTreasure) - Number(a.isTreasure) ||
          b.freeNbrs.length - a.freeNbrs.length ||
          b.winRate - a.winRate ||
          a.id - b.id
      )[0];
    if (bestWhite && (bestWhite.isTreasure || (bestWhite.freeNbrs.length >= 2 && bestWhite.winRate >= 0.8))) {
      walkFirstAdvice = {
        recommended: true,
        cellId: bestWhite.id,
        x: bestWhite.id % size,
        y: (bestWhite.id / size) | 0,
        freeRevealCount: bestWhite.freeNbrs.length,
        soleExit: false,
        label: bestWhite.isTreasure
          ? `先领 (${bestWhite.id % size},${(bestWhite.id / size) | 0}) 宝箱免费开 ${bestWhite.freeNbrs.length} 格`
          : `先清 (${bestWhite.id % size},${(bestWhite.id / size) | 0}) 免费开 ${bestWhite.freeNbrs.length} 格`
      };
    }
  }

  for (const cid of routeCommitSet) {
    for (const nb of gridNeighbors(cid, size)) {
      if (unknownMask[nb]) freeCommitSet.add(nb);
    }
  }

  // 4. 构建收缩期望成本图（用于双源最短路、DAG 走廊流与单格绕行 EVPI）
  const torchScarce =
    Number.isInteger(ctx.torchCount) &&
    !exitCleared &&
    ctx.torchCount < Math.max(8, (size - 1) * 2 * ctx.torchExpectedConsume * 1.15);
  const effTorchCost = torchScarce ? Math.max(vp.torchUnitCost, 3.0) : vp.torchUnitCost;
  const shroudCost = vp.shroudUnitCost;
  const whiteBaseCost = Math.max(0.2, effTorchCost);
  const redStepCost = availShrouds > 0 ? shroudCost : vp.exitValue;

  const tauArr = new Float64Array(n);
  const passPArr = new Float64Array(n);
  const nodeCost = new Float64Array(n);
  const nodeVar = new Float64Array(n);
  const whiteCostArr = new Float64Array(n);
  const redCostArr = new Float64Array(n);

  const defaultTau = unknownCount > 0 ? Math.min(1, hiddenTreasures / unknownCount) : 0;
  const chPassDefault = Math.max(0.02, Math.min(0.98, 1 - ctx.redPrior));

  for (let id = 0; id < n; id += 1) {
    if (rootSet.has(id) || cells[id].visited) {
      nodeCost[id] = 0;
      passPArr[id] = 1;
      continue;
    }
    if (id === exitId) {
      nodeCost[id] = cells[id].entered ? 0 : effTorchCost;
      passPArr[id] = 1;
      continue;
    }
    if (unknownMask[id]) {
      const tau = belief ? belief.treasureProbByCell[id] : defaultTau;
      const passP = belief
        ? belief.passableProbByCell[id]
        : Math.min(1, Math.max(0.01, tau + (1 - tau) * chPassDefault));
      const q = Math.max(0, 1 - passP);
      const cPlus = whiteBaseCost;
      const cMinus = redStepCost;
      // 2D 网格存在并行绕路自由度：单格红房迫使交篷的有效概率低于 1D 直线均值 q，按 q^1.5 平滑近似
      const q2d = Math.pow(q, 1.5);
      const mean = (1 - q2d) * cPlus + q2d * cMinus;
      const variance = passP * q * (cMinus - cPlus) * (cMinus - cPlus) * 0.35;
      tauArr[id] = tau;
      passPArr[id] = passP;
      whiteCostArr[id] = cPlus;
      redCostArr[id] = cMinus;
      nodeCost[id] = mean;
      nodeVar[id] = variance;
      continue;
    }
    if (cells[id].isTreasure) {
      nodeCost[id] = cells[id].entered ? 0 : effTorchCost;
      passPArr[id] = 1;
      continue;
    }
    if (cells[id].isRed) {
      const rate = cells[id].canShroud ? cells[id].shroudRate : 0;
      nodeCost[id] = availShrouds > 0 && rate > 0 ? shroudCost / rate : Infinity;
      passPArr[id] = 0;
      continue;
    }
    // 已知白房
    const wr = cells[id].winRate ?? 0.85;
    const riskExtra = wr < 0.5 ? (0.5 - wr) * 1.5 : 0;
    nodeCost[id] = (cells[id].entered ? 0 : effTorchCost) + riskExtra;
    passPArr[id] = 1;
  }

  const dFrom = runDijkstra(size, rootSet, nodeCost);
  const dTo = runReverseDijkstra(size, exitId, nodeCost, rootSet);
  const optDist = dFrom[exitId];
  const sWall = computeRedWallDistance(size, rootSet, cells);
  const isArticulation = computeArticulationPoints(size, rootSet, cells);

  // 5. DAG Boltzmann / Softmin 走廊流中心性（严格流守恒）
  const flow = new Float64Array(n);
  if (!knownWhiteExitReachable && Number.isFinite(optDist) && optDist > 0) {
    const avgStep = Math.max(0.5, (1 - ctx.redPrior) * whiteBaseCost + ctx.redPrior * shroudCost);
    const beta = LN2 / avgStep;
    const deltaTol = Math.max(avgStep * 3.5, shroudCost * 1.15);

    const order = [];
    for (let i = 0; i < n; i += 1) {
      if (Number.isFinite(dFrom[i]) && Number.isFinite(dTo[i])) order.push(i);
    }
    order.sort((a, b) => dFrom[a] - dFrom[b] || a - b);

    const zFwd = new Float64Array(n);
    const zBwd = new Float64Array(n);
    for (const r of rootSet) zFwd[r] = 1;
    zBwd[exitId] = 1;

    for (let i = 0; i < order.length; i += 1) {
      const u = order[i];
      const zu = zFwd[u];
      if (zu <= 0) continue;
      for (const v of gridNeighbors(u, size)) {
        if (dFrom[v] <= dFrom[u] + 1e-9 || !Number.isFinite(dTo[v])) continue;
        const cV = rootSet.has(v) ? 0 : nodeCost[v];
        if (!Number.isFinite(cV)) continue;
        const slack = dFrom[u] + cV + dTo[v] - optDist;
        if (slack > deltaTol) continue;
        zFwd[v] += zu * Math.exp(-beta * Math.max(0, slack));
      }
    }

    for (let i = order.length - 1; i >= 0; i -= 1) {
      const v = order[i];
      const zv = zBwd[v];
      if (zv <= 0) continue;
      const cV = rootSet.has(v) ? 0 : nodeCost[v];
      if (!Number.isFinite(cV)) continue;
      for (const u of gridNeighbors(v, size)) {
        if (dFrom[u] + 1e-9 >= dFrom[v] || !Number.isFinite(dFrom[u])) continue;
        const slack = dFrom[u] + cV + dTo[v] - optDist;
        if (slack > deltaTol) continue;
        zBwd[u] += zv * Math.exp(-beta * Math.max(0, slack));
      }
    }

    const zTotal = zFwd[exitId];
    if (zTotal > 1e-30) {
      for (const id of unknownIds) {
        flow[id] = Math.min(1, (zFwd[id] * zBwd[id]) / zTotal);
      }
    }
  }

  // 6. Top-24 高流未知格精确替代最短路 D_{-u}
  const detourDist = new Float64Array(n);
  detourDist.fill(optDist);
  if (!knownWhiteExitReachable && Number.isFinite(optDist) && unknownCount > 0) {
    const topFlow = unknownIds
      .filter((id) => flow[id] >= 0.03)
      .sort((a, b) => flow[b] - flow[a] || a - b)
      .slice(0, size <= 8 ? 24 : 16);
    for (const id of topFlow) {
      const alt = runDijkstra(size, rootSet, nodeCost, id, redCostArr[id]);
      detourDist[id] = alt[exitId];
    }
  }

  // 7. 计算可达宝箱期望到达成本（从已知白房可达前沿出发）及方差近似
  const dFromKnown = runDijkstra(size, knownReach, nodeCost);

  // 8. 合并三项非负权重 w(u) = wTreas(u) + wRoute(u) + wExpand(u)
  const wTreas = new Float64Array(n);
  const wRoute = new Float64Array(n);
  const wExpand = new Float64Array(n);
  const wTotal = new Float64Array(n);
  const freeKind = new Uint8Array(n); // 0=纯盲区, 1=推荐/必经白房邻格, 2=队列/斗篷免费邻格

  const netTreasureMargin = Math.max(0, vp.treasureValue - effTorchCost);
  const avgPassP = unknownCount > 0 ? unknownIds.reduce((s, id) => s + passPArr[id], 0) / unknownCount : 1;

  for (const id of unknownIds) {
    const inGuaranteedFree = freeQueueSet.has(id) || freeShroudSet.has(id);
    const inCommitFree = !inGuaranteedFree && freeCommitSet.has(id);
    freeKind[id] = inGuaranteedFree ? 2 : inCommitFree ? 1 : 0;

    // 因果发现类折扣
    const gammaDisc = inGuaranteedFree ? 0 : inCommitFree ? 0.1 : 1;
    // 因果预警类折扣（已进入队列邻格 0；唯一必经白房邻格 0.15，因为无论翻红翻白都必打该白房）
    const gammaWarn = enteredQueueSet.has(id)
      ? 0
      : soleForcedWhite && freeCommitSet.has(id)
        ? 0.15
        : inGuaranteedFree
          ? 0.25
          : 1;

    // (a) 可达隐藏宝箱期权价值（按相对去出口主路的真实绕路代价算，绝不把出口沿途宝箱误判成天价远路）
    if (hiddenTreasures > 0 && gammaDisc > 0 && sWall[id] <= availShrouds) {
      const fromKnownMu = Math.max(0, dFromKnown[id] - nodeCost[id]);
      const corridorDetour =
        !exitCleared && Number.isFinite(optDist) && Number.isFinite(dFrom[id]) && Number.isFinite(dTo[id])
          ? Math.max(0, dFrom[id] + dTo[id] - optDist) * 0.65
          : fromKnownMu;
      const mu = Math.min(fromKnownMu, corridorDetour);
      const hops = Math.max(0, Math.min(hFront[id] - 1, 4));
      const sigma = Math.sqrt(Math.max(0, hops * nodeVar[id]));
      // 轻度贴前沿时效折现（每远 1 跳仅折 3%）；乘以 0.32 信息增量折算（照灯赚的是“没照就可能错过”的边际发现率，而非凭空变出 100% 宝箱全价）
      const reachTimeDisc = Math.pow(0.97, Math.max(0, hFront[id] - 1));
      wTreas[id] = gammaDisc * reachTimeDisc * 0.32 * tauArr[id] * callOptionValue(netTreasureMargin, mu, sigma);
    }

    // (b) 路由不确定性与绕行避坑 EVPI
    if (
      !knownWhiteExitReachable &&
      gammaWarn > 0 &&
      Number.isFinite(optDist) &&
      Number.isFinite(dFrom[id]) &&
      Number.isFinite(dTo[id])
    ) {
      const p = passPArr[id];
      const q = 1 - p;
      const cBar = nodeCost[id];
      const lBar = dFrom[id] + dTo[id];
      const lMinus = lBar - cBar + redCostArr[id];
      const slack = Math.max(0, lBar - optDist);
      const dWithoutEff = Math.min(detourDist[id], vp.exitValue);

      const evpiDetour = dWithoutEff > lBar ? q * Math.max(0, Math.min(lMinus, dWithoutEff) - lBar) : 0;
      const evpiOpen = flow[id] * p * Math.max(0, q * (redCostArr[id] - whiteCostArr[id]) - slack);
      const stepDisc = Math.pow(0.94, Math.max(0, hFront[id] - 1));
      const artBoost = isArticulation[id] && flow[id] >= 0.08 ? 1.15 : 1.0;
      // 对出口双门 (N-2, N-1) 和 (N-1, N-2) 在未探明时保留基础核验权重，防最后两格双红翻车
      const isExitGate = id === exitId - 1 || id === exitId - size;
      const gateFloor = isExitGate && q >= 0.25 ? q * shroudCost * 0.14 : 0;
      wRoute[id] = gammaWarn * stepDisc * artBoost * Math.max(evpiDetour, evpiOpen, gateFloor);
    }

    // (c) 前沿二阶外扩价值 + 出口未安全连通时的断口桥接加权
    if (gammaDisc > 0 && hFront[id] <= 2 && (hiddenTreasures > 0 || !knownWhiteExitReachable)) {
      let degU = 0;
      for (const nb of gridNeighbors(id, size)) {
        if (unknownMask[nb]) degU += 1;
      }
      if (degU > 0) {
        const decay = hFront[id] === 1 ? 1 : 0.5;
        const treasExpand = tauArr[id] * netTreasureMargin * 0.28 * decay;
        const bridgeBonus = !knownWhiteExitReachable && hFront[id] === 1 ? 0.35 : 0;
        wExpand[id] = gammaDisc * passPArr[id] * degU * (treasExpand + bridgeBonus);
      }
    }
    // 若已知区无法在现有斗篷内连到出口（雾断路或斗篷不足），对靠近已揭示前沿的迷雾断口额外赋予保命桥接权（同样遵守因果免费折扣）
    if (!knownExitReachableWithShrouds && gammaDisc > 0) {
      let touchesKnown = false;
      for (const nb of gridNeighbors(id, size)) {
        if (knownShroudDist[nb] <= availShrouds) {
          touchesKnown = true;
          break;
        }
      }
      const exitUrgency = gammaDisc * (touchesKnown ? 1.8 : 0.6) * (0.4 + 1.6 * flow[id]);
      wRoute[id] += exitUrgency;
    }

    wTotal[id] = wTreas[id] + wRoute[id] + wExpand[id];
  }

  // 动态单灯机会成本（响应中转留灯 vs 收官清仓与低库存稀缺性）
  const intentScale = ctx.floorIntent === "clear" ? 0.45 : ctx.floor >= 10 ? 1.15 : 1.0;
  const effectiveBeaconCost = (kIndex) => {
    const remAfter = Number.isInteger(ctx.beaconCount) ? Math.max(0, ctx.beaconCount - (kIndex - 1)) : 5;
    const scarcity =
      ctx.floorIntent === "transit" && remAfter <= 2
        ? 1.35
        : ctx.floorIntent === "transit" && remAfter <= 4
          ? 1.1
          : 1.0;
    return vp.beaconUnitCost * intentScale * scarcity;
  };

  // 前沿质心（用于等价中心贴近前沿打破平局）
  let frontSumX = 0;
  let frontSumY = 0;
  let frontCnt = 0;
  for (const id of knownReach) {
    frontSumX += id % size;
    frontSumY += (id / size) | 0;
    frontCnt += 1;
  }
  const frontCx = frontCnt > 0 ? frontSumX / frontCnt : 0;
  const frontCy = frontCnt > 0 ? frontSumY / frontCnt : 0;

  return {
    size,
    floor,
    item: ctx.item,
    unknownIds,
    unknownMask,
    unknownCount,
    hiddenTreasures,
    rootSet,
    validQueue,
    knownReach,
    knownWhiteExitReachable,
    knownMinShroudsToExit,
    knownExitReachableWithShrouds,
    exitCleared,
    torchScarce,
    avgPassP,
    freeQueueSet,
    freeCommitSet,
    freeShroudSet,
    freeKind,
    walkFirstAdvice,
    hFront,
    sWall,
    flow,
    isArticulation,
    tauArr,
    passPArr,
    wTreas,
    wRoute,
    wExpand,
    wTotal,
    frontCx,
    frontCy,
    floorIntent: ctx.floorIntent,
    beaconUnitCost: vp.beaconUnitCost,
    effectiveBeaconCost
  };
}

// 为等价目标集合的多个候选中心选择最直觉、抗抖动的代表中心（Tie-break Level A）
function pickCanonicalCenter(centers, targets, ctx, field, prevIdSet) {
  if (centers.length <= 1) return centers[0];
  const { size, cells, plannedPath } = ctx;
  const routeSet = new Set(plannedPath || []);
  const targetSet = new Set(targets);

  let bestId = centers[0];
  let bestTuple = null;

  for (const cid of centers) {
    const cx = cid % size;
    const cy = (cid / size) | 0;
    let l1Sum = 0;
    for (let i = 0; i < targets.length; i += 1) {
      const tid = targets[i];
      l1Sum += Math.abs(cx - (tid % size)) + Math.abs(cy - ((tid / size) | 0));
    }
    const keptPrev = prevIdSet.has(cid) ? 0 : 1;
    const inFog = targetSet.has(cid) ? 0 : 1;
    const clutter = cells[cid].revealed && !cells[cid].visited ? 2 : routeSet.has(cid) ? 1 : 0;
    const distFront = Math.abs(cx - field.frontCx) + Math.abs(cy - field.frontCy);
    const diagSym = Math.abs(cx - cy);
    const tuple = [keptPrev, l1Sum, inFog, clutter, distFront, diagSym, cid];

    if (!bestTuple) {
      bestTuple = tuple;
      bestId = cid;
      continue;
    }
    for (let k = 0; k < tuple.length; k += 1) {
      if (tuple[k] !== bestTuple[k]) {
        if (tuple[k] < bestTuple[k]) {
          bestTuple = tuple;
          bestId = cid;
        }
        break;
      }
    }
  }
  return bestId;
}

// 为单盏灯生成 <=4 字大白话战术标签
function classifyBeaconReason(targets, field, added, patternArea, lowEfficiency) {
  if (lowEfficiency) return "效率偏低";
  const exitId = field.size * field.size - 1;
  const gateA = exitId - 1;
  const gateB = exitId - field.size;
  let sumTreas = 0;
  let sumRoute = 0;
  let sumExpand = 0;
  let touchesGate = 0;
  let hasArt = 0;
  for (const tid of targets) {
    sumTreas += field.wTreas[tid];
    sumRoute += field.wRoute[tid];
    sumExpand += field.wExpand[tid];
    if (tid === gateA || tid === gateB) touchesGate += 1;
    if (field.isArticulation[tid] && field.flow[tid] >= 0.12) hasArt += 1;
  }
  if (touchesGate >= 2 && !field.knownWhiteExitReachable) return "验出口";
  if (sumRoute >= sumTreas && sumRoute > 0.2) {
    return hasArt > 0 ? "破卡口" : "探主路";
  }
  if (sumTreas > 0.2) return "扫藏箱";
  if (sumExpand > 0.1) return "拓前沿";
  if (added / patternArea >= 0.7) return "广铺图";
  return "补盲区";
}

// 生成完整战术探照灯分析模型（含 8KB 查表整数权重与 64 格 O(1) 瞄准对比表）
export function analyzeTacticalBeacons(ctx) {
  if (!ctx) return null;
  const pattern = getStrictPattern(ctx.item);
  if (!pattern) return null;
  const field = computeTacticalField(ctx);
  const { size, cells } = ctx;
  const n = size * size;
  const exitId = n - 1;
  const patternArea = pattern.length;
  const prevIdSet = new Set(ctx.prevPlanIds || []);

  // 构建未知格位图索引与 16 位整数权重（零浮点漂移、完全确定性）
  const targetIds = field.unknownIds.slice();
  const U = targetIds.length;
  const W = (U + 31) >>> 5;
  const targetToBit = new Map();
  let maxFloatW = 0;
  for (let b = 0; b < U; b += 1) {
    const tid = targetIds[b];
    targetToBit.set(tid, b);
    if (field.wTotal[tid] > maxFloatW) maxFloatW = field.wTotal[tid];
  }

  // 当全部战术权重极低（如 H=0 且通路已明）时，仍给纯几何非免费格留微弱保底权重以便手动覆写有合理落点
  const pureGeometricFallback = maxFloatW <= 1e-6;
  const intScale = pureGeometricFallback ? 1 : WEIGHT_SCALE_MAX / Math.max(1e-6, maxFloatW * Math.max(1, patternArea));
  const weightInt = new Int32Array(U);
  for (let b = 0; b < U; b += 1) {
    const tid = targetIds[b];
    if (pureGeometricFallback) {
      weightInt[b] = field.freeKind[tid] === 2 ? 2 : field.freeKind[tid] === 1 ? 6 : 10;
    } else {
      const scaled = Math.round(field.wTotal[tid] * intScale);
      weightInt[b] = Math.max(field.freeKind[tid] === 2 ? 0 : 1, scaled);
    }
  }

  // 8×8 及以下（U <= 64）：构建 8 KB L1 字节查表 LUT，单次掩码加权求值仅需 8 次查表
  const fast64 = W <= 2;
  let lut = null;
  if (fast64 && U > 0) {
    lut = new Int32Array(8 * 256);
    for (let byteIdx = 0; byteIdx < 8; byteIdx += 1) {
      const bitBase = byteIdx * 8;
      if (bitBase >= U) break;
      const off = byteIdx * 256;
      for (let mask = 1; mask < 256; mask += 1) {
        const lsb = mask & -mask;
        const bit = 31 - Math.clz32(lsb);
        const gi = bitBase + bit;
        lut[off + mask] = lut[off + (mask ^ lsb)] + (gi < U ? weightInt[gi] : 0);
      }
    }
  }

  const candidates = new Array(n);
  const byTargets = new Map();
  let maxRawCount = 0;
  let maxTeScore = 0;
  let maxIntScore = 0;

  for (let id = 0; id < n; id += 1) {
    const cx = id % size;
    const cy = (id / size) | 0;
    const targets = [];
    let known = 0;
    let exit = 0;
    let outside = 0;
    let freeOverlap = 0;
    let teScore = 0;
    let intScore = 0;
    let expectedTreasures = 0;
    let expectedWhites = 0;
    let frontierHits = 0;

    for (let p = 0; p < patternArea; p += 1) {
      const nx = cx + pattern[p][0];
      const ny = cy + pattern[p][1];
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) {
        outside += 1;
        continue;
      }
      const tid = ny * size + nx;
      if (tid === exitId) {
        exit += 1;
      } else if (tid === 0 || cells[tid].revealed || cells[tid].visited) {
        known += 1;
      } else {
        targets.push(tid);
        if (field.freeKind[tid] > 0) freeOverlap += 1;
        teScore += field.wTotal[tid];
        intScore += weightInt[targetToBit.get(tid)];
        expectedTreasures += field.tauArr[tid];
        expectedWhites += Math.max(0, field.passPArr[tid] - field.tauArr[tid]);
        if (field.hFront[tid] <= 1) frontierHits += 1;
      }
    }
    targets.sort((a, b) => a - b);
    const count = targets.length;
    const effectiveCount = Math.max(0, count - freeOverlap);
    if (count > maxRawCount) maxRawCount = count;
    if (teScore > maxTeScore) maxTeScore = teScore;
    if (intScore > maxIntScore) maxIntScore = intScore;

    const cand = {
      id,
      x: cx,
      y: cy,
      targets,
      count,
      effectiveCount,
      freeOverlap,
      known,
      exit,
      outside,
      teScore,
      intScore,
      expectedTreasures: Math.min(field.hiddenTreasures, expectedTreasures),
      expectedWhites,
      frontierHits
    };
    candidates[id] = cand;

    if (count > 0) {
      const key = targets.join(",");
      let grp = byTargets.get(key);
      if (!grp) {
        grp = { ...cand, centers: [id] };
        byTargets.set(key, grp);
      } else {
        grp.centers.push(id);
      }
    }
  }

  // 等价组择优代表中心并按战术整数分降序排序
  const groups = [];
  for (const grp of byTargets.values()) {
    const canonId = pickCanonicalCenter(grp.centers, grp.targets, ctx, field, prevIdSet);
    const base = candidates[canonId];
    const bits = new Uint32Array(W);
    for (const tid of grp.targets) {
      const b = targetToBit.get(tid);
      bits[b >>> 5] |= 1 << (b & 31);
    }
    groups.push({
      ...base,
      centers: grp.centers,
      bits,
      lo: W > 0 ? bits[0] | 0 : 0,
      hi: W > 1 ? bits[1] | 0 : 0
    });
  }

  groups.sort(
    (a, b) =>
      b.intScore - a.intScore ||
      b.effectiveCount - a.effectiveCount ||
      b.frontierHits - a.frontierHits ||
      b.count - a.count ||
      a.id - b.id
  );

  // 支配集消元：仅当 a 的目标集合被 b 包含（因非负权重，覆盖子集得分必然 <= 超集）时剔除 a
  const cands = [];
  for (let i = 0; i < groups.length; i += 1) {
    const a = groups[i];
    let dominated = false;
    for (let j = 0; j < groups.length; j += 1) {
      if (i === j) continue;
      const b = groups[j];
      if (b.count < a.count || (b.count === a.count && j > i)) continue;
      let sub = true;
      if (fast64) {
        sub = (a.lo & ~b.lo) === 0 && (a.hi & ~b.hi) === 0;
      } else {
        for (let w = 0; w < W; w += 1) {
          if ((a.bits[w] & ~b.bits[w]) !== 0) {
            sub = false;
            break;
          }
        }
      }
      if (sub) {
        dominated = true;
        break;
      }
    }
    if (!dominated) cands.push(a);
  }

  // 构建 64 格 O(1) 原生瞄准实时对比表
  const topGroup = groups[0] || null;
  const hoverScores = new Array(n);
  for (let id = 0; id < n; id += 1) {
    const c = candidates[id];
    const ratio = maxIntScore > 0 ? c.intScore / maxIntScore : 0;
    const isBest = Boolean(topGroup && id === topGroup.id);
    const isTied = Boolean(
      !isBest &&
      topGroup &&
      c.count > 0 &&
      (c.intScore >= maxIntScore * 0.99 || (pureGeometricFallback && c.count === maxRawCount))
    );
    let tier = "zero";
    let diffText = "无新揭示";
    if (c.count === 0) {
      tier = "zero";
      diffText = "无新揭示";
    } else if (isBest) {
      tier = "best";
      diffText = "最优推荐";
    } else if (isTied) {
      tier = "tied";
      diffText = c.freeOverlap > 0 ? `并列近优 · 含${c.freeOverlap}免费` : "并列最优";
    } else if (ratio < 0.45 || c.count / patternArea < LOW_EFFICIENCY_RATIO) {
      tier = "low";
      const gap = Math.max(0, maxRawCount - c.count);
      diffText = c.freeOverlap > 0 ? `偏弱 · 含${c.freeOverlap}免费` : gap > 0 ? `比满格少${gap}格` : "偏离主战区";
    } else {
      tier = "good";
      if (c.freeOverlap > 0 && (!topGroup || topGroup.freeOverlap < c.freeOverlap)) {
        diffText = `含${c.freeOverlap}格免费视野`;
      } else if (topGroup && c.count < topGroup.count) {
        diffText = `比推荐少${topGroup.count - c.count}格`;
      } else {
        diffText = "不如1号关键";
      }
    }
    hoverScores[id] = {
      id,
      x: c.x,
      y: c.y,
      totalNew: c.count,
      freeOverlap: c.freeOverlap,
      netNew: c.effectiveCount,
      teValue: c.teScore,
      intScore: c.intScore,
      tier,
      diffText
    };
  }

  return {
    item: ctx.item,
    patternArea,
    size,
    field,
    ctx,
    targetIds,
    targetToBit,
    U,
    W,
    fast64,
    lut,
    weightInt,
    intScale,
    pureGeometricFallback,
    candidates,
    groups,
    cands,
    maxNew: maxRawCount,
    maxTeScore,
    maxIntScore,
    positions: candidates.filter((c) => maxRawCount > 0 && c.count === maxRawCount).map((c) => c.id),
    hoverScores,
    planCache: new Map()
  };
}

// 8 KB LUT 快速计算增量加权分（U <= 64 仅需 8 次查表，无循环）
function evalWeight64(dLo, dHi, lut) {
  let sum = 0;
  if (dLo) {
    sum +=
      lut[dLo & 255] +
      lut[256 + ((dLo >>> 8) & 255)] +
      lut[512 + ((dLo >>> 16) & 255)] +
      lut[768 + ((dLo >>> 24) & 255)];
  }
  if (dHi) {
    sum +=
      lut[1024 + (dHi & 255)] +
      lut[1280 + ((dHi >>> 8) & 255)] +
      lut[1536 + ((dHi >>> 16) & 255)] +
      lut[1792 + ((dHi >>> 24) & 255)];
  }
  return sum;
}

function evalWeightGeneral(bits, cov, W, weightInt) {
  let sum = 0;
  for (let w = 0; w < W; w += 1) {
    let m = bits[w] & ~cov[w];
    const base = w << 5;
    while (m) {
      const lsb = m & -m;
      sum += weightInt[base + 31 - Math.clz32(lsb)];
      m ^= lsb;
    }
  }
  return sum;
}

// 前缀锚定精确加权覆盖求解 + 自动推荐最佳用灯数 K*
export function planTacticalBeacons(analysis, count, options = {}) {
  if (!analysis || !analysis.cands.length) {
    return {
      total: 0,
      effectiveTotal: 0,
      totalScore: 0,
      recommendedCount: 0,
      stopReason: analysis?.field?.unknownCount === 0 ? "全图已揭示" : "暂无可用灯位",
      floorIntent: analysis?.field?.floorIntent || "transit",
      walkFirstAdvice: analysis?.field?.walkFirstAdvice || null,
      points: [],
      targets: [],
      curve: [],
      hoverScores: analysis?.hoverScores || [],
      exact: true
    };
  }

  const { cands, U, W, fast64, lut, weightInt, targetIds, field, patternArea } = analysis;
  const G = cands.length;
  const limit = Number.isFinite(count) ? Math.max(0, Math.min(G, Math.trunc(count))) : 0;
  const anchorId = Number.isInteger(options.anchorId) ? options.anchorId : null;
  const opBudget = Number.isInteger(options.opBudget) ? options.opBudget : DEFAULT_OP_BUDGET;
  const cacheKey = `${limit}|${anchorId ?? ""}|${opBudget}`;
  if (analysis.planCache.has(cacheKey)) return analysis.planCache.get(cacheKey);

  // 计算总可达到的权重和
  let totalWeightAll = 0;
  for (let b = 0; b < U; b += 1) totalWeightAll += weightInt[b];

  // 构建第 1 盏锚定池（锁定前缀质量，防止因 K 增大把 1 号灯拉偏）
  let anchorIndices = [];
  if (anchorId !== null) {
    const idx = cands.findIndex((c) => c.id === anchorId || c.centers?.includes(anchorId));
    if (idx >= 0) anchorIndices = [idx];
  }
  if (anchorIndices.length === 0) {
    const topW = cands[0].intScore;
    const minAnchorW = Math.floor(topW * (1 - ANCHOR_TOLERANCE));
    for (let i = 0; i < G && anchorIndices.length < 6; i += 1) {
      if (cands[i].intScore >= minAnchorW) anchorIndices.push(i);
      else break;
    }
    if (anchorIndices.length === 0) anchorIndices = [0];
  }

  function gainWeightOf(idx, cov) {
    if (fast64) {
      const c = cands[idx];
      return evalWeight64(c.lo & ~cov[0], W > 1 ? c.hi & ~cov[1] : 0, lut);
    }
    return evalWeightGeneral(cands[idx].bits, cov, W, weightInt);
  }

  function gainCountOf(idx, cov) {
    if (fast64) {
      const c = cands[idx];
      return popcount32(c.lo & ~cov[0]) + (W > 1 ? popcount32(c.hi & ~cov[1]) : 0);
    }
    let s = 0;
    const b = cands[idx].bits;
    for (let w = 0; w < W; w += 1) s += popcount32(b[w] & ~cov[w]);
    return s;
  }

  // 在给定固定第 1 盏或锚定池下，求解 K 盏精确加权覆盖
  function solveForK(kTarget) {
    if (kTarget <= 0) return { set: [], score: 0, exact: true };
    if (kTarget === 1) {
      const first = anchorIndices[0];
      return { set: [first], score: cands[first].intScore, exact: true };
    }

    // 贪心热启动下界（锚定第 1 盏 + 贪心补 K-1 盏）
    let bestSet = [];
    let bestScore = -1;
    let bestRawCount = -1;
    const tmpCov = new Uint32Array(W);

    for (const aIdx of anchorIndices) {
      tmpCov.fill(0);
      const cur = [aIdx];
      let curScore = cands[aIdx].intScore;
      let curRaw = cands[aIdx].count;
      for (let w = 0; w < W; w += 1) tmpCov[w] = cands[aIdx].bits[w];
      while (cur.length < kTarget) {
        let pick = -1;
        let pickW = 0;
        let pickC = 0;
        for (let i = 0; i < G; i += 1) {
          const gw = gainWeightOf(i, tmpCov);
          if (gw <= 0) continue;
          const gc = gainCountOf(i, tmpCov);
          if (gw > pickW || (gw === pickW && gc > pickC)) {
            pickW = gw;
            pickC = gc;
            pick = i;
          }
        }
        if (pick < 0) break;
        cur.push(pick);
        curScore += pickW;
        curRaw += pickC;
        for (let w = 0; w < W; w += 1) tmpCov[w] |= cands[pick].bits[w];
      }
      if (
        curScore > bestScore ||
        (curScore === bestScore &&
          (cur.length < bestSet.length || (cur.length === bestSet.length && curRaw > bestRawCount)))
      ) {
        bestScore = curScore;
        bestSet = cur;
        bestRawCount = curRaw;
      }
    }

    // 确定性操作预算分支定界（8×8 精确最优；大图自动停机不冻结）
    let ops = 0;
    let stopped = false;
    const stack = [];

    function topSum(scored, start, nTake) {
      let s = 0;
      const end = Math.min(scored.length, start + nTake);
      for (let i = start; i < end; i += 1) s += scored[i].gw;
      return s;
    }

    function searchFast64(avail, covLo, covHi, scoreSoFar, rawSoFar, depth) {
      if (
        scoreSoFar > bestScore ||
        (scoreSoFar === bestScore && (depth < bestSet.length || (depth === bestSet.length && rawSoFar > bestRawCount)))
      ) {
        bestScore = scoreSoFar;
        bestSet = stack.slice();
        bestRawCount = rawSoFar;
      }
      const left = kTarget - depth;
      const tieLeft = Math.min(left, bestSet.length - 1 - depth);
      const canBeat = scoreSoFar < totalWeightAll && left > 0;
      const canShorter = tieLeft > 0;
      if ((!canBeat && !canShorter) || avail.length === 0) return;

      ops += avail.length + 1;
      if (ops > opBudget) {
        stopped = true;
        return;
      }

      const notLo = ~covLo;
      const notHi = ~covHi;
      let unionLo = 0;
      let unionHi = 0;
      const scored = [];
      for (let i = 0; i < avail.length; i += 1) {
        const idx = avail[i];
        const c = cands[idx];
        const dLo = c.lo & notLo;
        const dHi = W > 1 ? c.hi & notHi : 0;
        if (dLo | dHi) {
          const gw = evalWeight64(dLo, dHi, lut);
          if (gw > 0) {
            const gc = (dLo ? popcount32(dLo) : 0) + (dHi ? popcount32(dHi) : 0);
            unionLo |= dLo;
            unionHi |= dHi;
            scored.push({ idx, gw, gc });
          }
        }
      }
      if (!scored.length) return;

      const unionW = evalWeight64(unionLo, unionHi, lut);
      const canUnionBeat = canBeat && scoreSoFar + unionW >= bestScore;
      const canUnionShort = canShorter && scoreSoFar + unionW >= bestScore;
      if (!canUnionBeat && !canUnionShort) return;

      scored.sort((a, b) => b.gw - a.gw || b.gc - a.gc || a.idx - b.idx);
      const ubBeat = scoreSoFar + topSum(scored, 0, left);
      if (ubBeat < bestScore) return;
      if (ubBeat === bestScore && !canShorter && left === 1 && rawSoFar + scored[0].gc <= bestRawCount) return;

      if (left === 1) {
        const pick = scored[0];
        const ns = scoreSoFar + pick.gw;
        const nr = rawSoFar + pick.gc;
        if (
          ns > bestScore ||
          (ns === bestScore && (depth + 1 < bestSet.length || (depth + 1 === bestSet.length && nr > bestRawCount)))
        ) {
          bestScore = ns;
          bestSet = [...stack, pick.idx];
          bestRawCount = nr;
        }
        return;
      }

      for (let i = 0; i < scored.length; i += 1) {
        if (stopped) return;
        const curLeft = kTarget - depth;
        if (scoreSoFar + topSum(scored, i, curLeft) < bestScore) break;
        const pick = scored[i];
        const c = cands[pick.idx];
        const nextAvail = [];
        for (let j = i + 1; j < scored.length; j += 1) nextAvail.push(scored[j].idx);
        stack.push(pick.idx);
        searchFast64(nextAvail, covLo | c.lo, covHi | c.hi, scoreSoFar + pick.gw, rawSoFar + pick.gc, depth + 1);
        stack.pop();
      }
    }

    if (fast64 && kTarget <= 8) {
      for (const aIdx of anchorIndices) {
        if (stopped) break;
        const c = cands[aIdx];
        const rest = [];
        for (let i = 0; i < G; i += 1) {
          if (i !== aIdx) rest.push(i);
        }
        stack.length = 0;
        stack.push(aIdx);
        searchFast64(rest, c.lo, c.hi, c.intScore, c.count, 1);
      }
    } else {
      stopped = G > 20 && kTarget > 3;
    }

    return { set: bestSet, score: bestScore, exact: !stopped };
  }

  // 生成前缀有序的边际曲线与自动推荐盏数 K*（评估到 max(limit, min(6, G))）
  const maxCurveK = Math.min(G, Math.max(limit, Math.min(6, G)));
  const orderedGreedy = [];
  const curve = [];
  const covCurve = new Uint32Array(W);

  // 先用 1 号锁定 + 逐盏前缀增益构建稳定的边际曲线（供推荐 K* 判断）
  const firstIdx = anchorIndices[0];
  let cumTotal = 0;
  let cumScoreTe = 0;
  for (let step = 1; step <= maxCurveK; step += 1) {
    let pickIdx = -1;
    if (step === 1) {
      pickIdx = firstIdx;
    } else {
      let bestW = 0;
      let bestC = 0;
      for (let i = 0; i < G; i += 1) {
        const gw = gainWeightOf(i, covCurve);
        if (gw <= 0) continue;
        const gc = gainCountOf(i, covCurve);
        if (gw > bestW || (gw === bestW && gc > bestC)) {
          bestW = gw;
          bestC = gc;
          pickIdx = i;
        }
      }
    }
    if (pickIdx < 0) break;
    const cand = cands[pickIdx];
    let added = 0;
    let effectiveAdded = 0;
    let marginalTe = 0;
    for (const tid of cand.targets) {
      const b = analysis.targetToBit.get(tid);
      if (!(covCurve[b >>> 5] & (1 << (b & 31)))) {
        added += 1;
        if (field.freeKind[tid] === 0) effectiveAdded += 1;
        marginalTe += field.wTotal[tid];
      }
    }
    if (added <= 0) break;
    for (let w = 0; w < W; w += 1) covCurve[w] |= cand.bits[w];
    orderedGreedy.push(pickIdx);
    cumTotal += added;
    cumScoreTe += marginalTe;
    curve.push({
      k: step,
      id: cand.id,
      total: cumTotal,
      marginalAdded: added,
      marginalEffective: effectiveAdded,
      marginalScore: marginalTe,
      cumScore: cumScoreTe,
      utilization: added / patternArea,
      effectiveUtilization: effectiveAdded / patternArea
    });
  }

  // 计算自动推荐盏数 K* 与大白话停灯原因
  let recommendedCount = 0;
  let stopReason = "";
  const exitUnreachable = !field.knownExitReachableWithShrouds;
  const minUtil = field.floorIntent === "clear" ? MIN_UTILIZATION_CLEAR : MIN_UTILIZATION_TRANSIT;
  if (field.knownWhiteExitReachable && field.hiddenTreasures === 0) {
    recommendedCount = 0;
    stopReason = "通路已明且宝箱已找齐，建议省灯";
  } else if (field.floor <= 8 && field.avgPassP >= 0.85 && !field.torchScarce) {
    recommendedCount = 0;
    stopReason = "本层白房好走，建议留灯给高层";
  } else {
    for (let i = 0; i < curve.length; i += 1) {
      const row = curve[i];
      const costK = field.effectiveBeaconCost(row.k);
      // 出口尚未安全连通时，仅放宽当前第 1 盏的利用率下限（保命优先），不放宽预演的第 5/6 盏尾灯
      const utilOk = exitUnreachable && row.k === 1 ? row.utilization >= 0.15 : row.utilization >= minUtil;
      const shroudReliefBonus = field.knownMinShroudsToExit >= 3 ? 0.55 : 0.65;
      const valueOk = analysis.pureGeometricFallback
        ? utilOk
        : (exitUnreachable && row.k === 1) || (row.marginalScore >= costK * shroudReliefBonus && utilOk);
      if (valueOk) {
        recommendedCount = row.k;
      } else {
        if (!utilOk) {
          stopReason = `第 ${row.k} 盏仅多照 ${row.marginalAdded} 格，效率偏低`;
        } else {
          stopReason =
            field.floorIntent === "transit"
              ? `前 ${recommendedCount} 盏已够用，余灯留给下层更值`
              : `第 ${row.k} 盏起收益低于灯成本`;
        }
        break;
      }
    }
    if (recommendedCount === 0 && exitUnreachable && curve.length > 0) {
      recommendedCount = 1;
      stopReason = "出口尚未安全连通，先照 1 盏打通前路";
    } else if (recommendedCount === 0 && !stopReason) {
      stopReason = "本层照灯收益低于留给下层";
    }
  }

  // 求解用户指定盏数 limit 的前缀锚定精确组合，并在组合内部按前缀边际价值排好 1..limit 序号
  const solved = solveForK(limit);
  const rem = solved.set.slice();
  const dispCov = new Uint32Array(W);
  const points = [];

  // 保持第 1 盏锚定位始终排第 1，后续按边际加权收益从大到小排
  if (rem.length > 0) {
    const firstPos = rem.findIndex((idx) => anchorIndices.includes(idx));
    if (firstPos > 0) {
      const [firstItem] = rem.splice(firstPos, 1);
      rem.unshift(firstItem);
    }
  }

  while (rem.length) {
    let pickPos = 0;
    if (points.length > 0) {
      let bestW = -1;
      let bestC = -1;
      for (let i = 0; i < rem.length; i += 1) {
        const gw = gainWeightOf(rem[i], dispCov);
        const gc = gainCountOf(rem[i], dispCov);
        if (gw > bestW || (gw === bestW && gc > bestC)) {
          bestW = gw;
          bestC = gc;
          pickPos = i;
        }
      }
    }
    const idx = rem.splice(pickPos, 1)[0];
    const cand = cands[idx];
    const freshTargets = [];
    const overlappedTargets = [];
    let effectiveAdded = 0;
    let freeOverlap = 0;
    let teGain = 0;
    let expTreas = 0;
    let expWhite = 0;

    for (const tid of cand.targets) {
      const b = analysis.targetToBit.get(tid);
      if (dispCov[b >>> 5] & (1 << (b & 31))) {
        overlappedTargets.push(tid);
      } else {
        freshTargets.push(tid);
        if (field.freeKind[tid] > 0) freeOverlap += 1;
        else effectiveAdded += 1;
        teGain += field.wTotal[tid];
        expTreas += field.tauArr[tid];
        expWhite += Math.max(0, field.passPArr[tid] - field.tauArr[tid]);
      }
    }
    if (freshTargets.length === 0) continue;
    for (let w = 0; w < W; w += 1) dispCov[w] |= cand.bits[w];

    const stepNum = points.length + 1;
    const util = freshTargets.length / patternArea;
    const costK = field.effectiveBeaconCost(stepNum);
    const lowValue = !analysis.pureGeometricFallback && teGain < costK * 0.65;
    const lowEfficiency =
      util < LOW_EFFICIENCY_RATIO || lowValue || (recommendedCount > 0 && stepNum > recommendedCount);
    points.push({
      id: cand.id,
      x: cand.x,
      y: cand.y,
      added: freshTargets.length,
      effectiveAdded,
      overlapped: overlappedTargets.length,
      freeOverlap,
      targets: freshTargets,
      allTargets: cand.targets,
      overlappedTargets,
      score: teGain,
      expectedTreasures: Math.min(field.hiddenTreasures, expTreas),
      expectedWhites: expWhite,
      utilization: util,
      effectiveUtilization: effectiveAdded / patternArea,
      lowEfficiency,
      reason: classifyBeaconReason(freshTargets, field, freshTargets.length, patternArea, lowEfficiency)
    });
  }

  const targets = [];
  let effectiveTotal = 0;
  let totalScore = 0;
  for (let b = 0; b < U; b += 1) {
    if (dispCov[b >>> 5] & (1 << (b & 31))) {
      const tid = targetIds[b];
      targets.push(tid);
      if (field.freeKind[tid] === 0) effectiveTotal += 1;
      totalScore += field.wTotal[tid];
    }
  }
  targets.sort((a, b) => a - b);

  const result = {
    total: targets.length,
    effectiveTotal,
    totalScore,
    recommendedCount,
    stopReason,
    floorIntent: field.floorIntent,
    walkFirstAdvice: field.walkFirstAdvice,
    points,
    targets,
    curve,
    hoverScores: analysis.hoverScores,
    exact: solved.exact
  };

  analysis.planCache.set(cacheKey, result);
  return result;
}

// 为 rollout Stage 0/1 提供多样化极速候选池（替代均匀先验下退化的 4-Steiner 初筛）
export function screenTacticalCandidates(obs, belief, vp, options = {}) {
  const ctx = buildTacticalContextFromObs(obs, belief, vp, options);
  const analysis = analyzeTacticalBeacons(ctx);
  if (!analysis || !analysis.groups.length) return [];

  const maxOut = Math.max(1, Number(options.maxBeaconScreen) || 8);
  const picked = [];
  const seen = new Set();
  const pushGroup = (grp) => {
    if (!grp || seen.has(grp.id) || picked.length >= maxOut) return;
    seen.add(grp.id);
    picked.push({
      id: grp.id,
      x: grp.x,
      y: grp.y,
      targets: grp.targets,
      revealCount: grp.count,
      screenScore: grp.teScore > 0 ? grp.teScore : grp.count * 0.01,
      effectiveCount: grp.effectiveCount,
      freeOverlap: grp.freeOverlap
    });
  };

  // 1. 前 6 个最高战术加权候选（自然兼顾走廊咽喉、可达藏箱与免费扣除）
  const topN = Math.min(Math.max(4, maxOut - 2), analysis.groups.length);
  for (let i = 0; i < topN; i += 1) pushGroup(analysis.groups[i]);

  // 2. 补充前沿桥接最强候选（紧贴已知可达前沿、利于打通雾断路）
  const byFrontier = analysis.groups
    .slice()
    .sort((a, b) => b.frontierHits - a.frontierHits || b.intScore - a.intScore || a.id - b.id);
  for (let i = 0; i < Math.min(2, byFrontier.length); i += 1) pushGroup(byFrontier[i]);

  // 3. 补充纯最大新揭示格数候选（防高宝箱均匀盘面漏掉高覆盖点）
  const byCount = analysis.groups.slice().sort((a, b) => b.count - a.count || b.intScore - a.intScore || a.id - b.id);
  for (let i = 0; i < Math.min(2, byCount.length); i += 1) pushGroup(byCount[i]);

  return picked.slice(0, maxOut);
}

// 为 rollout 内循环 π0 提供 <0.2ms 极速单步照灯选择（3~5x 加速闭环模拟）
export function pickFastTacticalBeacon(obs, belief, vp, options = {}) {
  const ctx = buildTacticalContextFromObs(obs, belief, vp, options);
  const analysis = analyzeTacticalBeacons(ctx);
  if (!analysis || !analysis.groups.length) return null;
  const best = analysis.groups[0];
  return {
    id: best.id,
    x: best.x,
    y: best.y,
    targets: best.targets,
    revealCount: best.count,
    screenScore: best.teScore
  };
}
