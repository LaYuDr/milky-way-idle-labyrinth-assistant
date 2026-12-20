(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MwiLabyrinthBeacons = api;
})(globalThis, function () {
  "use strict";
  // Client getBeaconPattern / getBeaconRevealRooms (2026-11-08).
  const patterns = {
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
  function analyze(map, item, path = null) {
    if (!Object.hasOwn(patterns, item)) return null;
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
    const candidates = cells.map((_, id) => {
      const targets = [];
      let known = 0,
        exit = 0,
        outside = 0;
      for (const [dx, dy] of patterns[item]) {
        const nx = (id % size) + dx,
          ny = Math.floor(id / size) + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) {
          outside++;
          continue;
        }
        const target = ny * size + nx;
        if (target === cells.length - 1) exit++;
        else if (target === 0 || cells[target].revealed || cells[target].visited) known++;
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
    const groups = [],
      byTargets = new Map();
    for (const candidate of ranked) {
      const key = candidate.targets.join(",");
      const group = byTargets.get(key);
      if (group) group.centers.push(candidate.id);
      else {
        const next = { ...candidate, centers: [candidate.id] };
        groups.push(next);
        byTargets.set(key, next);
      }
    }
    const maxNew = ranked[0]?.count || 0;
    return {
      candidates,
      groups,
      maxNew,
      positions: candidates.filter((c) => maxNew && c.count === maxNew).map((c) => c.id)
    };
  }
  function recommend(map, item) {
    const result = analyze(map, item);
    return result && { maxNew: result.maxNew, positions: result.positions };
  }
  // Exact union search. Only equal target sets are merged; no top-N pruning.
  function bestPair(analysis) {
    if (!analysis) return null;
    let best = null;
    const groups = analysis.groups;
    const sets = groups.map((c) => new Set(c.targets));
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        const a = groups[i],
          b = groups[j];
        const secondTargets = b.targets.filter((id) => !sets[i].has(id));
        const total = a.count + secondTargets.length;
        if (total <= analysis.maxNew || (best && total <= best.total)) continue;
        best = {
          a: a.id,
          b: b.id,
          first: a.count,
          second: secondTargets.length,
          total,
          overlap: b.count - secondTargets.length,
          targets: [...a.targets, ...secondTargets]
        };
      }
    }
    return best;
  }
  function popcount32(x) {
    x -= (x >>> 1) & 0x55555555;
    x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
    return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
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
      return { id: g.id, count: g.count, offRoute: g.offRoute ?? 0, bits };
    });
    // Exact dominated-set elimination: drop any candidate whose targets are a subset of another.
    const cands = [];
    for (let i = 0; i < rawMasks.length; i++) {
      const a = rawMasks[i];
      let dominated = false;
      for (let j = 0; j < rawMasks.length; j++) {
        if (i === j) continue;
        const b = rawMasks[j];
        if (b.count < a.count || (b.count === a.count && j > i)) continue;
        let sub = true;
        for (let w = 0; w < W; w++) {
          if ((a.bits[w] & ~b.bits[w]) !== 0) {
            sub = false;
            break;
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
  // Exact maximum coverage for 1-3 lamps and all standard labyrinth sizes (4x4-8x8); bounded dynamic
  // branch-and-bound with bitsets, dominated-set elimination, local-search seeding, zero-slack MRV
  // branching, post-hoc redundancy pruning, and greedy marginal display ordering.
  function plan(analysis, count) {
    const rawGroups = analysis?.groups || [];
    const limit = Number.isFinite(count) ? Math.max(0, Math.min(rawGroups.length, Math.trunc(count))) : 0;
    if (!limit || !rawGroups.length) return { total: 0, points: [], targets: [], exact: true };
    const model = getPlanModel(analysis);
    const { targetIds, U, W, cands } = model;
    const G = cands.length;
    const effLimit = Math.min(limit, G);
    function maskCount(m) {
      let sum = 0;
      for (let w = 0; w < W; w++) sum += popcount32(m[w]);
      return sum;
    }
    function gainOf(idx, cov) {
      const b = cands[idx].bits;
      let sum = 0;
      for (let w = 0; w < W; w++) sum += popcount32(b[w] & ~cov[w]);
      return sum;
    }
    function unionOf(set, skipA = -1, skipB = -1) {
      const m = new Uint32Array(W);
      for (let i = 0; i < set.length; i++) {
        if (i === skipA || i === skipB) continue;
        const b = cands[set[i]].bits;
        for (let w = 0; w < W; w++) m[w] |= b[w];
      }
      return m;
    }
    function pruneRedundant(set) {
      const out = set.slice();
      for (let i = out.length - 1; i >= 0; i--) {
        if (gainOf(out[i], unionOf(out, i)) === 0) out.splice(i, 1);
      }
      return out;
    }
    function formatPlan(set, exact) {
      const cleaned = pruneRedundant(set);
      const rem = cleaned.slice();
      const dispCov = new Uint32Array(W);
      const points = [];
      while (rem.length) {
        let pickPos = 0,
          bestG = -1;
        for (let i = 0; i < rem.length; i++) {
          const g = gainOf(rem[i], dispCov);
          const ca = cands[rem[i]],
            cb = cands[rem[pickPos]];
          if (
            g > bestG ||
            (g === bestG &&
              (ca.count > cb.count ||
                (ca.count === cb.count &&
                  (ca.offRoute > cb.offRoute || (ca.offRoute === cb.offRoute && ca.id < cb.id)))))
          ) {
            bestG = g;
            pickPos = i;
          }
        }
        const idx = rem.splice(pickPos, 1)[0];
        if (bestG <= 0) continue;
        const bits = cands[idx].bits;
        for (let w = 0; w < W; w++) dispCov[w] |= bits[w];
        points.push({ id: cands[idx].id, added: bestG });
      }
      const targets = [];
      for (let b = 0; b < U; b++) {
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
    function improveLocal(set) {
      let cur = pruneRedundant(set);
      let tot = maskCount(unionOf(cur));
      let improved = true;
      while (improved) {
        improved = false;
        for (let a = 0; a < cur.length; a++) {
          const base = unionOf(cur, a);
          const baseCnt = maskCount(base);
          if (baseCnt === tot) {
            cur.splice(a, 1);
            improved = true;
            break;
          }
          let pick = -1,
            bestG = tot - baseCnt;
          for (let i = 0; i < G; i++) {
            const g = gainOf(i, base);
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
        // 2-to-1 reduction: replace two lamps with one when coverage does not drop.
        if (cur.length >= 2 && cur.length <= 24) {
          outer: for (let a = 0; a < cur.length; a++) {
            for (let b = a + 1; b < cur.length; b++) {
              const base = unionOf(cur, a, b);
              const baseCnt = maskCount(base);
              const need = tot - baseCnt;
              let pick = -1,
                bestG = Math.max(0, need - 1);
              for (let i = 0; i < G; i++) {
                const g = gainOf(i, base);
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
          const base = unionOf(cur);
          let pick = -1,
            bestG = 0;
          for (let i = 0; i < G; i++) {
            const g = gainOf(i, base);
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
    for (let s = 0; s < effLimit; s++) {
      let pick = -1,
        bestG = 0;
      for (let i = 0; i < G; i++) {
        const g = gainOf(i, seedCov);
        if (g > bestG) {
          bestG = g;
          pick = i;
        }
      }
      if (pick < 0) break;
      seedChosen.push(pick);
      const b = cands[pick].bits;
      for (let w = 0; w < W; w++) seedCov[w] |= b[w];
    }
    let { set: bestSet, tot: bestTotal } = improveLocal(seedChosen);
    // Guarantee monotonic quality against any previously solved smaller budget on this analysis.
    for (const prev of model.results.values()) {
      if (prev.set.length > effLimit) continue;
      const lifted = prev.set.length < effLimit && prev.tot < U ? improveLocal(prev.set) : prev;
      if (lifted.tot > bestTotal || (lifted.tot === bestTotal && lifted.set.length < bestSet.length)) {
        bestSet = lifted.set.slice();
        bestTotal = lifted.tot;
      }
    }
    // shortcut: opBudget bounds worst-case latency on huge 10x10-20x20 maps, upgrade only if maps exceed 8x8.
    const opBudget = effLimit > 3 ? 3000000 : Infinity;
    let ops = 0,
      stopped = false;
    const stack = [];
    function topGainSum(scored, start, n) {
      let sum = 0;
      const end = Math.min(scored.length, start + n);
      for (let t = start; t < end; t++) sum += scored[t].g;
      return sum;
    }
    function search(avail, cov, covCnt, depth) {
      if (covCnt > bestTotal || (covCnt === bestTotal && depth < bestSet.length)) {
        bestTotal = covCnt;
        bestSet = stack.slice();
      }
      const left = effLimit - depth;
      const tieLeft = Math.min(left, bestSet.length - 1 - depth);
      const possibleA = bestTotal < U && left > 0;
      const possibleB = tieLeft > 0;
      if ((!possibleA && !possibleB) || avail.length === 0) return;
      ops += avail.length * W + 1;
      if (stopped || ops > opBudget) {
        stopped = true;
        return;
      }
      const union = new Uint32Array(W);
      const scored = [];
      for (let i = 0; i < avail.length; i++) {
        const idx = avail[i];
        const bits = cands[idx].bits;
        let g = 0;
        for (let w = 0; w < W; w++) {
          const d = bits[w] & ~cov[w];
          if (d) {
            g += popcount32(d);
            union[w] |= d;
          }
        }
        if (g > 0) scored.push({ idx, g });
      }
      if (!scored.length) return;
      const unionCnt = maskCount(union);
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
      // Zero-slack MRV branching: when every remaining uncovered target must be hit, branch on the rarest one.
      const zeroSlack =
        (!canA && canB && covCnt + unionCnt === bestTotal) || (canA && !canB && covCnt + unionCnt === bestTotal + 1);
      if (zeroSlack) {
        let bestBit = -1,
          bestFreq = Infinity;
        for (let w = 0; w < W; w++) {
          let m = union[w];
          while (m) {
            const lsb = m & -m;
            const bit = (w << 5) + 31 - Math.clz32(lsb);
            let freq = 0;
            for (let i = 0; i < scored.length; i++) {
              if (cands[scored[i].idx].bits[w] & lsb) {
                if (++freq >= bestFreq) break;
              }
            }
            if (freq < bestFreq) {
              bestFreq = freq;
              bestBit = bit;
              if (bestFreq <= 1) break;
            }
            m ^= lsb;
          }
          if (bestFreq <= 1) break;
        }
        if (bestBit >= 0) {
          const bw = bestBit >>> 5,
            bm = 1 << (bestBit & 31);
          const covering = [],
            rest = [];
          for (let i = 0; i < scored.length; i++) {
            if (cands[scored[i].idx].bits[bw] & bm) covering.push(scored[i]);
            else rest.push(scored[i].idx);
          }
          for (let i = 0; i < covering.length; i++) {
            if (stopped) return;
            const pick = covering[i];
            const nextCov = new Uint32Array(W);
            const bits = cands[pick.idx].bits;
            for (let w = 0; w < W; w++) nextCov[w] = cov[w] | bits[w];
            const nextAvail = rest.slice();
            for (let j = i + 1; j < covering.length; j++) nextAvail.push(covering[j].idx);
            stack.push(pick.idx);
            search(nextAvail, nextCov, covCnt + pick.g, depth + 1);
            stack.pop();
          }
          return;
        }
      }
      for (let i = 0; i < scored.length; i++) {
        if (stopped) return;
        const curLeft = effLimit - depth;
        const curTieLeft = Math.min(curLeft, bestSet.length - 1 - depth);
        const subA = bestTotal < U && curLeft > 0 && covCnt + topGainSum(scored, i, curLeft) > bestTotal;
        const subB = curTieLeft > 0 && covCnt + topGainSum(scored, i, curTieLeft) >= bestTotal;
        if (!subA && !subB) break;
        const pick = scored[i];
        const nextCov = new Uint32Array(W);
        const bits = cands[pick.idx].bits;
        for (let w = 0; w < W; w++) nextCov[w] = cov[w] | bits[w];
        const nextAvail = [];
        for (let j = i + 1; j < scored.length; j++) nextAvail.push(scored[j].idx);
        stack.push(pick.idx);
        search(nextAvail, nextCov, covCnt + pick.g, depth + 1);
        stack.pop();
      }
    }
    search(
      cands.map((_, i) => i),
      new Uint32Array(W),
      0,
      0
    );
    ({ set: bestSet, tot: bestTotal } = improveLocal(bestSet));
    const exact = !stopped;
    model.results.set(effLimit, { set: bestSet.slice(), tot: bestTotal, exact });
    if (exact && bestTotal === U && (!model.exactFull || bestSet.length < model.exactFull.set.length)) {
      model.exactFull = { set: bestSet.slice(), tot: bestTotal };
    }
    return formatPlan(bestSet, exact);
  }
  function apply(map, state) {
    const labyrinth = state?.characterLabyrinth;
    const rows = labyrinth?.roomData;
    const matched =
      Array.isArray(rows) &&
      rows.length === map.size &&
      rows.every((row) => Array.isArray(row) && row.length === map.size);
    const item = matched ? labyrinth.beaconItemHrid : null;
    const rawCount = matched ? labyrinth.beaconCount : null;
    const remaining = Number.isInteger(rawCount) && rawCount >= 0 ? rawCount : null;
    // Read only the supply identity/count and shape, never hidden room contents.
    const result = recommend(map, item);
    map.beaconAdvice = {
      ...result,
      item,
      remaining,
      status: remaining === 0 ? "empty" : !result ? "unknown" : result.maxNew === 0 ? "covered" : "ready"
    };
    return map;
  }
  return { patterns, recommend, analyze, bestPair, plan, apply };
});
