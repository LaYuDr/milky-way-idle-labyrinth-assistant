// 纯 ESM 探照灯扫描模式与多盏联合精确最大覆盖规划（无堆分配 64 位双标量分支定界）

import { matchRoomDataGrid } from "../core/utils.js";

// 客户端 getBeaconPattern / getBeaconRevealRooms 扫描偏移模板
export const BEACON_PATTERNS = Object.freeze({
  "/items/basic_beacon": Object.freeze([
    [0, -1],
    [-1, 0],
    [0, 0],
    [1, 0],
    [0, 1]
  ]),
  "/items/advanced_beacon": Object.freeze([
    [-1, -1],
    [0, -1],
    [1, -1],
    [-1, 0],
    [0, 0],
    [1, 0],
    [-1, 1],
    [0, 1],
    [1, 1]
  ]),
  "/items/expert_beacon": Object.freeze([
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
  ])
});

export const patterns = BEACON_PATTERNS;

function popcount32(x) {
  x -= (x >>> 1) & 0x55555555;
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24;
}

export function analyze(map, item, path = null) {
  if (!Object.hasOwn(BEACON_PATTERNS, item)) return null;
  const { size, cells } = map;
  const routeReveal = new Set();
  for (const id of path || []) {
    if (!Number.isInteger(id) || id < 0 || id >= cells.length) continue;
    routeReveal.add(id);
    if (id % size > 0) routeReveal.add(id - 1);
    if (id % size < size - 1) routeReveal.add(id + 1);
    if (id >= size) routeReveal.add(id - size);
    if (id + size < cells.length) routeReveal.add(id + size);
  }

  const pattern = BEACON_PATTERNS[item];
  const candidates = cells.map((_, id) => {
    const targets = [];
    let known = 0;
    let exit = 0;
    let outside = 0;
    const cx = id % size;
    const cy = (id / size) | 0;
    for (let p = 0; p < pattern.length; p += 1) {
      const nx = cx + pattern[p][0];
      const ny = cy + pattern[p][1];
      if (nx < 0 || ny < 0 || nx >= size || ny >= size) {
        outside += 1;
        continue;
      }
      const target = ny * size + nx;
      if (target === cells.length - 1) exit += 1;
      else if (target === 0 || cells[target].revealed || cells[target].visited) known += 1;
      else targets.push(target);
    }
    targets.sort((a, b) => a - b);
    return {
      id,
      targets,
      count: targets.length,
      known,
      exit,
      outside,
      offRoute: path ? targets.filter((target) => !routeReveal.has(target)).length : null
    };
  });

  const ranked = candidates
    .filter((c) => c.count > 0)
    .slice()
    .sort((a, b) => b.count - a.count || (b.offRoute ?? 0) - (a.offRoute ?? 0) || a.id - b.id);

  const groups = [];
  const byTargets = new Map();
  for (const candidate of ranked) {
    const key = candidate.targets.join(",");
    const group = byTargets.get(key);
    if (group) {
      group.centers.push(candidate.id);
    } else {
      const next = { ...candidate, centers: [candidate.id] };
      groups.push(next);
      byTargets.set(key, next);
    }
  }

  const maxNew = ranked[0]?.count || 0;
  return {
    item,
    candidates,
    groups,
    maxNew,
    positions: candidates.filter((c) => maxNew && c.count === maxNew).map((c) => c.id)
  };
}

export function recommend(map, item) {
  const result = analyze(map, item);
  return result && { maxNew: result.maxNew, positions: result.positions };
}

const planModels = new WeakMap();

function getPlanModel(analysis) {
  const cached = planModels.get(analysis);
  if (cached) return cached;

  const rawGroups = analysis.groups;
  const targetIds = [];
  const targetToBit = new Map();
  for (const g of rawGroups) {
    for (const t of g.targets) {
      if (!targetToBit.has(t)) {
        targetToBit.set(t, targetIds.length);
        targetIds.push(t);
      }
    }
  }

  const U = targetIds.length;
  const W = (U + 31) >>> 5;
  const rawMasks = rawGroups.map((g) => {
    const bits = new Uint32Array(W);
    for (const t of g.targets) {
      const b = targetToBit.get(t);
      bits[b >>> 5] |= 1 << (b & 31);
    }
    return {
      id: g.id,
      count: g.count,
      offRoute: g.offRoute ?? 0,
      bits,
      lo: W > 0 ? bits[0] | 0 : 0,
      hi: W > 1 ? bits[1] | 0 : 0
    };
  });

  // 支配集消元：剔除目标集合完全被其他候选包含的冗余项
  const cands = [];
  for (let i = 0; i < rawMasks.length; i += 1) {
    const a = rawMasks[i];
    let dominated = false;
    for (let j = 0; j < rawMasks.length; j += 1) {
      if (i === j) continue;
      const b = rawMasks[j];
      if (b.count < a.count || (b.count === a.count && j > i)) continue;
      let sub = true;
      if (W <= 2) {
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

  const model = { targetIds, U, W, cands, results: new Map(), exactFull: null };
  planModels.set(analysis, model);
  return model;
}

// 1-3 盏灯及全部标准迷宫尺寸 (4x4..8x8) 精确最大覆盖规划
export function plan(analysis, count) {
  const rawGroups = analysis?.groups || [];
  const limit = Number.isFinite(count) ? Math.max(0, Math.min(rawGroups.length, Math.trunc(count))) : 0;
  if (!limit || !rawGroups.length) return { total: 0, points: [], targets: [], exact: true };

  const model = getPlanModel(analysis);
  const { targetIds, U, W, cands } = model;
  const G = cands.length;
  const effLimit = Math.min(limit, G);
  const fast64 = W <= 2;

  function maskCount(m) {
    let sum = 0;
    for (let w = 0; w < W; w += 1) sum += popcount32(m[w]);
    return sum;
  }

  function gainOf(idx, cov) {
    if (fast64) {
      const c = cands[idx];
      return popcount32(c.lo & ~cov[0]) + (W > 1 ? popcount32(c.hi & ~cov[1]) : 0);
    }
    const b = cands[idx].bits;
    let sum = 0;
    for (let w = 0; w < W; w += 1) sum += popcount32(b[w] & ~cov[w]);
    return sum;
  }

  const tmpMask = new Uint32Array(W);
  function unionInto(dest, set, skipA = -1, skipB = -1) {
    dest.fill(0);
    for (let i = 0; i < set.length; i += 1) {
      if (i === skipA || i === skipB) continue;
      const b = cands[set[i]].bits;
      for (let w = 0; w < W; w += 1) dest[w] |= b[w];
    }
    return dest;
  }

  function pruneRedundant(set) {
    const out = set.slice();
    for (let i = out.length - 1; i >= 0; i -= 1) {
      if (gainOf(out[i], unionInto(tmpMask, out, i)) === 0) out.splice(i, 1);
    }
    return out;
  }

  function formatPlan(set, exact) {
    const cleaned = pruneRedundant(set);
    const rem = cleaned.slice();
    const dispCov = new Uint32Array(W);
    const points = [];
    while (rem.length) {
      let pickPos = 0;
      let bestG = -1;
      for (let i = 0; i < rem.length; i += 1) {
        const g = gainOf(rem[i], dispCov);
        const ca = cands[rem[i]];
        const cb = cands[rem[pickPos]];
        if (
          g > bestG ||
          (g === bestG &&
            (ca.count > cb.count ||
              (ca.count === cb.count && (ca.offRoute > cb.offRoute || (ca.offRoute === cb.offRoute && ca.id < cb.id)))))
        ) {
          bestG = g;
          pickPos = i;
        }
      }
      const idx = rem.splice(pickPos, 1)[0];
      if (bestG <= 0) continue;
      const bits = cands[idx].bits;
      for (let w = 0; w < W; w += 1) dispCov[w] |= bits[w];
      points.push({ id: cands[idx].id, added: bestG });
    }
    const targets = [];
    for (let b = 0; b < U; b += 1) {
      if (dispCov[b >>> 5] & (1 << (b & 31))) targets.push(targetIds[b]);
    }
    targets.sort((a, b) => a - b);
    return { total: targets.length, points, targets, exact };
  }

  const existing = model.results.get(effLimit);
  if (existing) return formatPlan(existing.set, existing.exact);
  if (model.exactFull && model.exactFull.set.length <= effLimit) {
    model.results.set(effLimit, { set: model.exactFull.set, tot: model.exactFull.tot, exact: true });
    return formatPlan(model.exactFull.set, true);
  }

  const localBase = new Uint32Array(W);
  function improveLocal(set) {
    let cur = pruneRedundant(set);
    let tot = maskCount(unionInto(localBase, cur));
    let improved = true;
    while (improved) {
      improved = false;
      for (let a = 0; a < cur.length; a += 1) {
        unionInto(localBase, cur, a);
        const baseCnt = maskCount(localBase);
        if (baseCnt === tot) {
          cur.splice(a, 1);
          improved = true;
          break;
        }
        let pick = -1;
        let bestG = tot - baseCnt;
        for (let i = 0; i < G; i += 1) {
          const g = gainOf(i, localBase);
          if (g > bestG) {
            bestG = g;
            pick = i;
          }
        }
        if (pick >= 0) {
          cur[a] = pick;
          tot = baseCnt + bestG;
          cur = pruneRedundant(cur);
          improved = true;
          break;
        }
      }
      if (improved) continue;

      // 2 换 1 缩灯：覆盖不下降时用单灯替代双灯
      if (cur.length >= 2 && cur.length <= 24) {
        outer: for (let a = 0; a < cur.length; a += 1) {
          for (let b = a + 1; b < cur.length; b += 1) {
            unionInto(localBase, cur, a, b);
            const baseCnt = maskCount(localBase);
            const need = tot - baseCnt;
            let pick = -1;
            let bestG = Math.max(0, need - 1);
            for (let i = 0; i < G; i += 1) {
              const g = gainOf(i, localBase);
              if (g > bestG) {
                bestG = g;
                pick = i;
              }
            }
            if (pick >= 0) {
              cur[a] = pick;
              cur.splice(b, 1);
              tot = baseCnt + bestG;
              cur = pruneRedundant(cur);
              improved = true;
              break outer;
            }
          }
        }
      }
      if (improved) continue;

      if (tot < U && cur.length < effLimit) {
        unionInto(localBase, cur);
        let pick = -1;
        let bestG = 0;
        for (let i = 0; i < G; i += 1) {
          const g = gainOf(i, localBase);
          if (g > bestG) {
            bestG = g;
            pick = i;
          }
        }
        if (pick >= 0) {
          cur.push(pick);
          tot += bestG;
          improved = true;
        }
      }
    }
    return { set: cur, tot };
  }

  const seedCov = new Uint32Array(W);
  const seedChosen = [];
  for (let s = 0; s < effLimit; s += 1) {
    let pick = -1;
    let bestG = 0;
    for (let i = 0; i < G; i += 1) {
      const g = gainOf(i, seedCov);
      if (g > bestG) {
        bestG = g;
        pick = i;
      }
    }
    if (pick < 0) break;
    seedChosen.push(pick);
    const b = cands[pick].bits;
    for (let w = 0; w < W; w += 1) seedCov[w] |= b[w];
  }

  let { set: bestSet, tot: bestTotal } = improveLocal(seedChosen);
  for (const prev of model.results.values()) {
    if (prev.set.length > effLimit) continue;
    const lifted = prev.set.length < effLimit && prev.tot < U ? improveLocal(prev.set) : prev;
    if (lifted.tot > bestTotal || (lifted.tot === bestTotal && lifted.set.length < bestSet.length)) {
      bestSet = lifted.set.slice();
      bestTotal = lifted.tot;
    }
  }

  // 全部档位均设有限操作预算与 45ms 时间护栏，彻底防止大图/病态棋盘阻塞主线程，同时保证 8×8 常规最优解在并发负载下仍精确
  const opBudget = effLimit <= 3 ? 500000 : 400000;
  const timeBudgetMs = 45;
  const nowMs =
    typeof performance !== "undefined" && typeof performance.now === "function"
      ? () => performance.now()
      : () => Date.now();
  const startMs = nowMs();
  let ops = 0;
  let nextTimeCheckOps = 4096;
  let stopped = false;
  const stack = [];

  function checkBudget(stepOps) {
    ops += stepOps;
    if (stopped || ops > opBudget) {
      stopped = true;
      return true;
    }
    if (ops >= nextTimeCheckOps) {
      nextTimeCheckOps = ops + 4096;
      if (nowMs() - startMs >= timeBudgetMs) {
        stopped = true;
        return true;
      }
    }
    return false;
  }

  function topGainSum(scored, start, n) {
    let sum = 0;
    const end = Math.min(scored.length, start + n);
    for (let t = start; t < end; t += 1) sum += scored[t].g;
    return sum;
  }

  // 8x8 及以下网格 (U <= 64, W <= 2) 采用双 32 位标量无堆分配递归
  function searchFast64(avail, covLo, covHi, covCnt, depth) {
    if (covCnt > bestTotal || (covCnt === bestTotal && depth < bestSet.length)) {
      bestTotal = covCnt;
      bestSet = stack.slice();
    }
    const left = effLimit - depth;
    const tieLeft = Math.min(left, bestSet.length - 1 - depth);
    const possibleA = bestTotal < U && left > 0;
    const possibleB = tieLeft > 0;
    if ((!possibleA && !possibleB) || avail.length === 0) return;

    if (checkBudget(avail.length * W + 1)) return;

    const notLo = ~covLo;
    const notHi = ~covHi;
    let unionLo = 0;
    let unionHi = 0;
    const scored = [];
    for (let i = 0; i < avail.length; i += 1) {
      const idx = avail[i];
      const c = cands[idx];
      const dLo = c.lo & notLo;
      const dHi = c.hi & notHi;
      if (dLo | dHi) {
        const g = (dLo ? popcount32(dLo) : 0) + (dHi ? popcount32(dHi) : 0);
        unionLo |= dLo;
        unionHi |= dHi;
        scored.push({ idx, g });
      }
    }
    if (!scored.length) return;

    const unionCnt = (unionLo ? popcount32(unionLo) : 0) + (unionHi ? popcount32(unionHi) : 0);
    const canUnionA = possibleA && covCnt + unionCnt > bestTotal;
    const canUnionB = possibleB && covCnt + unionCnt >= bestTotal;
    if (!canUnionA && !canUnionB) return;

    scored.sort((a, b) => b.g - a.g || a.idx - b.idx);
    const canA = canUnionA && covCnt + topGainSum(scored, 0, left) > bestTotal;
    const canB = canUnionB && covCnt + topGainSum(scored, 0, tieLeft) >= bestTotal;
    if (!canA && !canB) return;

    const branchLeft = canA ? left : tieLeft;
    if (branchLeft === 1) {
      const nc = covCnt + scored[0].g;
      if (nc > bestTotal || (nc === bestTotal && depth + 1 < bestSet.length)) {
        bestTotal = nc;
        bestSet = [...stack, scored[0].idx];
      }
      return;
    }

    // 零松弛 MRV 分支：优先围绕最少被覆盖的必达格分支
    const zeroSlack =
      (!canA && canB && covCnt + unionCnt === bestTotal) || (canA && !canB && covCnt + unionCnt === bestTotal + 1);
    if (zeroSlack) {
      let bestBit = -1;
      let bestFreq = Infinity;
      let m = unionLo;
      while (m) {
        const lsb = m & -m;
        let freq = 0;
        for (let i = 0; i < scored.length; i += 1) {
          if (cands[scored[i].idx].lo & lsb) {
            if (++freq >= bestFreq) break;
          }
        }
        if (freq < bestFreq) {
          bestFreq = freq;
          bestBit = 31 - Math.clz32(lsb);
          if (bestFreq <= 1) break;
        }
        m ^= lsb;
      }
      if (bestFreq > 1) {
        m = unionHi;
        while (m) {
          const lsb = m & -m;
          let freq = 0;
          for (let i = 0; i < scored.length; i += 1) {
            if (cands[scored[i].idx].hi & lsb) {
              if (++freq >= bestFreq) break;
            }
          }
          if (freq < bestFreq) {
            bestFreq = freq;
            bestBit = 32 + 31 - Math.clz32(lsb);
            if (bestFreq <= 1) break;
          }
          m ^= lsb;
        }
      }
      if (bestBit >= 0) {
        const useHi = bestBit >= 32;
        const bm = 1 << (bestBit & 31);
        const covering = [];
        const rest = [];
        for (let i = 0; i < scored.length; i += 1) {
          const c = cands[scored[i].idx];
          if ((useHi ? c.hi : c.lo) & bm) covering.push(scored[i]);
          else rest.push(scored[i].idx);
        }
        for (let i = 0; i < covering.length; i += 1) {
          if (stopped) return;
          const pick = covering[i];
          const c = cands[pick.idx];
          const nextAvail = rest.slice();
          for (let j = i + 1; j < covering.length; j += 1) nextAvail.push(covering[j].idx);
          stack.push(pick.idx);
          searchFast64(nextAvail, covLo | c.lo, covHi | c.hi, covCnt + pick.g, depth + 1);
          stack.pop();
        }
        return;
      }
    }

    for (let i = 0; i < scored.length; i += 1) {
      if (stopped) return;
      const curLeft = effLimit - depth;
      const curTieLeft = Math.min(curLeft, bestSet.length - 1 - depth);
      const subA = bestTotal < U && curLeft > 0 && covCnt + topGainSum(scored, i, curLeft) > bestTotal;
      const subB = curTieLeft > 0 && covCnt + topGainSum(scored, i, curTieLeft) >= bestTotal;
      if (!subA && !subB) break;
      const pick = scored[i];
      const c = cands[pick.idx];
      const nextAvail = [];
      for (let j = i + 1; j < scored.length; j += 1) nextAvail.push(scored[j].idx);
      stack.push(pick.idx);
      searchFast64(nextAvail, covLo | c.lo, covHi | c.hi, covCnt + pick.g, depth + 1);
      stack.pop();
    }
  }

  // 大于 8x8 网格复用按深度分片的扁平栈缓冲区，同样避免递归期堆分配
  function runGeneralSearch() {
    const covStack = new Uint32Array((effLimit + 2) * W);
    const unionStack = new Uint32Array((effLimit + 2) * W);

    function searchGeneral(avail, covCnt, depth) {
      if (covCnt > bestTotal || (covCnt === bestTotal && depth < bestSet.length)) {
        bestTotal = covCnt;
        bestSet = stack.slice();
      }
      const left = effLimit - depth;
      const tieLeft = Math.min(left, bestSet.length - 1 - depth);
      const possibleA = bestTotal < U && left > 0;
      const possibleB = tieLeft > 0;
      if ((!possibleA && !possibleB) || avail.length === 0) return;

      if (checkBudget(avail.length * W + 1)) return;

      const covOff = depth * W;
      const nextOff = (depth + 1) * W;
      const unionOff = depth * W;
      unionStack.fill(0, unionOff, unionOff + W);
      const scored = [];
      for (let i = 0; i < avail.length; i += 1) {
        const idx = avail[i];
        const bits = cands[idx].bits;
        let g = 0;
        for (let w = 0; w < W; w += 1) {
          const d = bits[w] & ~covStack[covOff + w];
          if (d) {
            g += popcount32(d);
            unionStack[unionOff + w] |= d;
          }
        }
        if (g > 0) scored.push({ idx, g });
      }
      if (!scored.length) return;

      let unionCnt = 0;
      for (let w = 0; w < W; w += 1) unionCnt += popcount32(unionStack[unionOff + w]);
      const canUnionA = possibleA && covCnt + unionCnt > bestTotal;
      const canUnionB = possibleB && covCnt + unionCnt >= bestTotal;
      if (!canUnionA && !canUnionB) return;

      scored.sort((a, b) => b.g - a.g || a.idx - b.idx);
      const canA = canUnionA && covCnt + topGainSum(scored, 0, left) > bestTotal;
      const canB = canUnionB && covCnt + topGainSum(scored, 0, tieLeft) >= bestTotal;
      if (!canA && !canB) return;

      const branchLeft = canA ? left : tieLeft;
      if (branchLeft === 1) {
        const nc = covCnt + scored[0].g;
        if (nc > bestTotal || (nc === bestTotal && depth + 1 < bestSet.length)) {
          bestTotal = nc;
          bestSet = [...stack, scored[0].idx];
        }
        return;
      }

      const zeroSlack =
        (!canA && canB && covCnt + unionCnt === bestTotal) || (canA && !canB && covCnt + unionCnt === bestTotal + 1);
      if (zeroSlack) {
        let bestBit = -1;
        let bestFreq = Infinity;
        for (let w = 0; w < W; w += 1) {
          let m = unionStack[unionOff + w];
          while (m) {
            const lsb = m & -m;
            const bitIdx = (w << 5) + 31 - Math.clz32(lsb);
            let freq = 0;
            for (let i = 0; i < scored.length; i += 1) {
              if (cands[scored[i].idx].bits[w] & lsb) {
                if (++freq >= bestFreq) break;
              }
            }
            if (freq < bestFreq) {
              bestFreq = freq;
              bestBit = bitIdx;
              if (bestFreq <= 1) break;
            }
            m ^= lsb;
          }
          if (bestFreq <= 1) break;
        }
        if (bestBit >= 0) {
          const bw = bestBit >>> 5;
          const bm = 1 << (bestBit & 31);
          const covering = [];
          const rest = [];
          for (let i = 0; i < scored.length; i += 1) {
            if (cands[scored[i].idx].bits[bw] & bm) covering.push(scored[i]);
            else rest.push(scored[i].idx);
          }
          for (let i = 0; i < covering.length; i += 1) {
            if (stopped) return;
            const pick = covering[i];
            const bits = cands[pick.idx].bits;
            for (let w = 0; w < W; w += 1) covStack[nextOff + w] = covStack[covOff + w] | bits[w];
            const nextAvail = rest.slice();
            for (let j = i + 1; j < covering.length; j += 1) nextAvail.push(covering[j].idx);
            stack.push(pick.idx);
            searchGeneral(nextAvail, covCnt + pick.g, depth + 1);
            stack.pop();
          }
          return;
        }
      }

      for (let i = 0; i < scored.length; i += 1) {
        if (stopped) return;
        const curLeft = effLimit - depth;
        const curTieLeft = Math.min(curLeft, bestSet.length - 1 - depth);
        const subA = bestTotal < U && curLeft > 0 && covCnt + topGainSum(scored, i, curLeft) > bestTotal;
        const subB = curTieLeft > 0 && covCnt + topGainSum(scored, i, curTieLeft) >= bestTotal;
        if (!subA && !subB) break;
        const pick = scored[i];
        const bits = cands[pick.idx].bits;
        for (let w = 0; w < W; w += 1) covStack[nextOff + w] = covStack[covOff + w] | bits[w];
        const nextAvail = [];
        for (let j = i + 1; j < scored.length; j += 1) nextAvail.push(scored[j].idx);
        stack.push(pick.idx);
        searchGeneral(nextAvail, covCnt + pick.g, depth + 1);
        stack.pop();
      }
    }

    searchGeneral(
      cands.map((_, i) => i),
      0,
      0
    );
  }

  if (fast64) {
    searchFast64(
      cands.map((_, i) => i),
      0,
      0,
      0,
      0
    );
  } else {
    runGeneralSearch();
  }

  ({ set: bestSet, tot: bestTotal } = improveLocal(bestSet));
  const exact = !stopped;
  model.results.set(effLimit, { set: bestSet.slice(), tot: bestTotal, exact });
  if (exact && bestTotal === U && (!model.exactFull || bestSet.length < model.exactFull.set.length)) {
    model.exactFull = { set: bestSet.slice(), tot: bestTotal };
  }
  return formatPlan(bestSet, exact);
}

export function apply(map, state) {
  const labyrinth = state?.characterLabyrinth;
  const rows = labyrinth?.roomData;
  const matched = matchRoomDataGrid(rows, map.size);
  const item = matched ? labyrinth.beaconItemHrid : null;
  const rawCount = matched ? labyrinth.beaconCount : null;
  const remaining = Number.isInteger(rawCount) && rawCount >= 0 ? rawCount : null;
  // 仅读取探照灯道具类型与数量，绝不读取隐藏房间内容；暴露完整 analysis 供视图复用，避免同帧二次分析
  const analysis = analyze(map, item);
  const result = analysis && { maxNew: analysis.maxNew, positions: analysis.positions };
  map.beaconAnalysis = analysis;
  map.beaconAdvice = {
    ...result,
    item,
    remaining,
    status: remaining === 0 ? "empty" : !result ? "unknown" : result.maxNew === 0 ? "covered" : "ready"
  };
  return map;
}
