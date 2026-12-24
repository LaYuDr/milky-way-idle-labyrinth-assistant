// Layer-A planner: Node-Weighted Prize-Collecting Dreyfus-Wagner Steiner Tree DP with shroud budget dimension.
(function (root, factory) {
  const api = factory(typeof module === "object" && module.exports ? require("../core.js") : root.MwiLabyrinthCore);
  api.__factory = factory;
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MwiLabyrinthSteiner = api;
})(globalThis, function (core) {
  "use strict";

  const INF = 1e15;
  const MAX_TERMINALS = 10;

  // Grow-only scratch workspace reused across solveSteinerTree invocations to eliminate per-call MB allocations.
  const scratch = {
    dpIn: new Float64Array(0),
    dpOut: new Float64Array(0),
    parentIn: new Int32Array(0),
    modeOut: new Int8Array(0),
    activeKCounts: new Uint8Array(0),
    activeKIdx: new Uint8Array(0),
    minPoppedK: new Uint8Array(0),
    heap: null
  };

  function ensureScratch(totalStates, numMasksV, V) {
    if (scratch.dpIn.length < totalStates) {
      scratch.dpIn = new Float64Array(totalStates);
      scratch.dpOut = new Float64Array(totalStates);
      scratch.parentIn = new Int32Array(totalStates);
      scratch.modeOut = new Int8Array(totalStates);
      scratch.activeKIdx = new Uint8Array(totalStates);
    }
    if (scratch.activeKCounts.length < numMasksV) {
      scratch.activeKCounts = new Uint8Array(numMasksV);
    }
    if (scratch.minPoppedK.length < V) {
      scratch.minPoppedK = new Uint8Array(V);
    }
    if (!scratch.heap) {
      scratch.heap = createMinHeap(Math.max(128, V * 16));
    }
    return scratch;
  }

  // Compact binary min-heap keyed by priority (Float64) storing packed integer state indices.
  function createMinHeap(capacity) {
    let keys = new Float64Array(capacity);
    let vals = new Int32Array(capacity);
    let len = 0;

    function grow() {
      const nextKeys = new Float64Array(keys.length * 2);
      const nextVals = new Int32Array(vals.length * 2);
      nextKeys.set(keys);
      nextVals.set(vals);
      keys = nextKeys;
      vals = nextVals;
    }

    return {
      clear() {
        len = 0;
      },
      size() {
        return len;
      },
      push(key, val) {
        if (len === keys.length) grow();
        let i = len++;
        keys[i] = key;
        vals[i] = val;
        while (i > 0) {
          const p = (i - 1) >> 1;
          if (keys[p] <= keys[i]) break;
          const tk = keys[p];
          const tv = vals[p];
          keys[p] = keys[i];
          vals[p] = vals[i];
          keys[i] = tk;
          vals[i] = tv;
          i = p;
        }
      },
      popVal() {
        const top = vals[0];
        const lastKey = keys[--len];
        const lastVal = vals[len];
        if (len > 0) {
          let i = 0;
          const half = len >> 1;
          while (i < half) {
            let child = (i << 1) + 1;
            const right = child + 1;
            if (right < len && keys[right] < keys[child]) child = right;
            if (lastKey <= keys[child]) break;
            keys[i] = keys[child];
            vals[i] = vals[child];
            i = child;
          }
          keys[i] = lastKey;
          vals[i] = lastVal;
        }
        return top;
      },
      peekKey() {
        return keys[0];
      }
    };
  }

  // Normalize a cell's traversal modes into Pareto-optimal pairs [(cost, shroudCost), ...].
  // All costs are clamped >= 0 so Dijkstra is exact.
  function buildVertexModes(node) {
    if (!node || node.cleared || node.isRoot) {
      return [{ cost: 0, shrouds: 0, mode: "cleared" }];
    }
    const modes = [];
    const fightCost = node.fightCost;
    const hasFight = Number.isFinite(fightCost) && fightCost >= 0;
    const shroudCost = node.shroudCost;
    const shroudUse = Number.isInteger(node.shroudUse) && node.shroudUse > 0 ? node.shroudUse : 1;
    const hasShroud = Number.isFinite(shroudCost) && shroudCost >= 0 && node.canShroud !== false;

    if (hasFight) {
      modes.push({ cost: fightCost, shrouds: 0, mode: "clear" });
    }
    if (hasShroud && (!hasFight || shroudCost < fightCost)) {
      modes.push({ cost: shroudCost, shrouds: shroudUse, mode: "shroud" });
    }
    return modes;
  }

  // Contract the connected cleared root region into vertex 0, keeping all other grid cells as 1..V-1.
  function contractGridGraph(size, cellConfigs, rootSet) {
    const nCells = size * size;
    const cellToVertex = new Int32Array(nCells);
    cellToVertex.fill(-1);
    const vertexCells = [[]];

    for (let id = 0; id < nCells; id++) {
      if (rootSet.has(id)) {
        cellToVertex[id] = 0;
        vertexCells[0].push(id);
      } else {
        const v = vertexCells.length;
        cellToVertex[id] = v;
        vertexCells.push([id]);
      }
    }

    const V = vertexCells.length;
    const rootAdj = new Set();
    const adj = new Array(V);
    const tmp = new Int32Array(4);
    for (let y = 0; y < size; y++) {
      const rowOff = y * size;
      for (let x = 0; x < size; x++) {
        const id = rowOff + x;
        const u = cellToVertex[id];
        if (u === 0) {
          if (x + 1 < size) {
            const v = cellToVertex[id + 1];
            if (v !== 0) rootAdj.add(v);
          }
          if (y + 1 < size) {
            const v = cellToVertex[id + size];
            if (v !== 0) rootAdj.add(v);
          }
          if (x > 0) {
            const v = cellToVertex[id - 1];
            if (v !== 0) rootAdj.add(v);
          }
          if (y > 0) {
            const v = cellToVertex[id - size];
            if (v !== 0) rootAdj.add(v);
          }
        } else {
          let len = 0;
          let hasZero = false;
          const addNb = (v) => {
            if (v === u) return;
            if (v === 0) {
              if (hasZero) return;
              hasZero = true;
            }
            tmp[len++] = v;
          };
          if (x + 1 < size) addNb(cellToVertex[id + 1]);
          if (y + 1 < size) addNb(cellToVertex[id + size]);
          if (x > 0) addNb(cellToVertex[id - 1]);
          if (y > 0) addNb(cellToVertex[id - size]);
          adj[u] = tmp.slice(0, len);
        }
      }
    }
    adj[0] = Int32Array.from(rootAdj);
    const modes = new Array(V);
    modes[0] = [{ cost: 0, shrouds: 0, mode: "cleared" }];
    for (let v = 1; v < V; v++) {
      const cellId = vertexCells[v][0];
      modes[v] = buildVertexModes(cellConfigs[cellId]);
    }
    return { V, adj, modes, cellToVertex, vertexCells };
  }

  /**
   * Solve the Node-Weighted Prize-Collecting Steiner Tree with Shroud Budget.
   *
   * Problem shape:
   * - size: grid dimension N (e.g. 4..8)
   * - rootIds: Iterable<number> (connected cleared cells from (0,0); defaults to [0])
   * - cells: Array of length N*N, each {
   *     cleared?: boolean,
   *     fightCost?: number (>=0, Infinity if unqueueable/unwinnable),
   *     shroudCost?: number (>=0, Infinity if cannot shroud),
   *     shroudUse?: number (integer >=1, default 1),
   *     canShroud?: boolean
   *   }
   * - terminals: Array of { id: cellId, prize: number, kind?: string } (up to MAX_TERMINALS)
   * - maxShrouds: integer >= 0 (available shroud budget)
   *
   * Returns exact optimal subset, net value, tree vertices, shroud targets, mode per cell,
   * marginal cost of each terminal, and DP table summary for fast subset queries.
   */
  function solveSteinerTree(problem) {
    const size = Number(problem.size);
    if (!Number.isInteger(size) || size < 2 || size > 20) {
      throw new Error("Steiner 规划网格尺寸无效");
    }
    const nCells = size * size;
    const cellConfigs = problem.cells || [];
    if (cellConfigs.length !== nCells) {
      throw new Error("Steiner 规划节点数组长度与网格不匹配");
    }

    const rootSet = new Set(problem.rootIds && problem.rootIds.length !== 0 ? problem.rootIds : [0]);
    if (rootSet.size === 0) rootSet.add(0);

    const maxShrouds = Math.max(0, Math.min(30, Math.floor(Number(problem.maxShrouds ?? 0))));
    const K = maxShrouds + 1;

    const { V, adj, modes, cellToVertex, vertexCells } = contractGridGraph(size, cellConfigs, rootSet);

    // Filter and deduplicate non-root terminals; any terminal already in root yields free prize.
    let freePrize = 0;
    const rawTerminals = Array.isArray(problem.terminals) ? problem.terminals : [];
    const requiredIdSet = new Set();
    if (problem.requiredIds) {
      for (const rid of problem.requiredIds) {
        if (Number.isInteger(rid) && rid >= 0 && rid < nCells && !rootSet.has(rid)) requiredIdSet.add(rid);
      }
    }
    const terminalByVertex = new Map();
    const terminals = [];
    for (const t of rawTerminals) {
      if (!t || !Number.isInteger(t.id) || t.id < 0 || t.id >= nCells) continue;
      const prize = Number(t.prize) || 0;
      const v = cellToVertex[t.id];
      if (v === 0) {
        if (prize > 0) freePrize += prize;
        continue;
      }
      if (terminalByVertex.has(v)) {
        const existing = terminalByVertex.get(v);
        existing.prize += prize;
        if (requiredIdSet.has(t.id)) existing.required = true;
      } else {
        const entry = { id: t.id, v, prize, kind: t.kind || "terminal", required: requiredIdSet.has(t.id) };
        terminalByVertex.set(v, entry);
        terminals.push(entry);
      }
    }
    // Ensure every non-root required node is represented as a terminal.
    for (const rid of requiredIdSet) {
      const v = cellToVertex[rid];
      if (v <= 0) continue;
      if (terminalByVertex.has(v)) {
        terminalByVertex.get(v).required = true;
      } else {
        const entry = { id: rid, v, prize: 0, kind: "required", required: true };
        terminalByVertex.set(v, entry);
        terminals.push(entry);
      }
    }

    // Cap at MAX_TERMINALS (always keeping required nodes first, then exit, then highest prize).
    if (terminals.length > MAX_TERMINALS) {
      terminals.sort((a, b) => {
        const aReq = a.required ? 1 : 0;
        const bReq = b.required ? 1 : 0;
        const aExit = a.kind === "exit" ? 1 : 0;
        const bExit = b.kind === "exit" ? 1 : 0;
        return bReq - aReq || bExit - aExit || b.prize - a.prize || a.id - b.id;
      });
      terminals.length = MAX_TERMINALS;
    }

    let requiredMask = 0;
    for (let i = 0; i < terminals.length; i++) {
      if (terminals[i].required) requiredMask |= 1 << i;
    }

    const m = terminals.length;
    if (m === 0) {
      return {
        netValue: freePrize,
        totalPrize: freePrize,
        totalCost: 0,
        shroudsUsed: 0,
        selectedTerminals: [],
        treeCells: [],
        shroudCells: [],
        clearCells: [],
        terminalMarginals: {},
        querySubset: () => ({ cost: 0, shroudsUsed: 0, reachable: true })
      };
    }

    const numMasks = 1 << m;
    const strideV = K;
    const strideMask = V * K;
    const totalStates = numMasks * strideMask;
    const numMasksV = numMasks * V;

    // dpIn[mask, v, k]: min cost connecting terminals(mask) to v using <= k shrouds, EXCLUDING v's own cost.
    // dpOut[mask, v, k]: min cost INCLUDING v's own cost & shroud use.
    const ws = ensureScratch(totalStates, numMasksV, V);
    const dpIn = ws.dpIn;
    const dpOut = ws.dpOut;
    dpIn.fill(INF, 0, totalStates);
    dpOut.fill(INF, 0, totalStates);

    // Parent encoding for dpIn:
    //   0 => base terminal singleton
    //  <0 => Dijkstra transition from neighbor u = -(val + 1) (at same mask, same k)
    //  >0 => subset split: ((sub << 5) | k1) where sub = val >> 5, k1 = val & 31
    const parentIn = ws.parentIn;
    // Mode index chosen in modes[v] for dpOut[mask, v, k] (-1 if unreachable)
    const modeOut = ws.modeOut;
    modeOut.fill(-1, 0, totalStates);

    // Pre-allocate active-k lists per (mask, v) to skip dominated shroud budgets in subset merge.
    const activeKCounts = ws.activeKCounts;
    activeKCounts.fill(0, 0, numMasksV);
    const activeKIdx = ws.activeKIdx;

    const heap = ws.heap;
    const minPoppedK = ws.minPoppedK;

    // Helper: run Dijkstra for a fixed mask, relaxing dpIn -> dpOut -> neighbors' dpIn.
    // Because Dijkstra pops in non-decreasing dist order, any pop of (u, k) with k >= minPoppedK[u]
    // is strictly dominated by an earlier pop (u, k') with k' < k and dist' <= dist.
    function relaxMask(mask) {
      const base = mask * strideMask;
      heap.clear();
      for (let v = 0; v < V; v++) minPoppedK[v] = K;

      for (let v = 0; v < V; v++) {
        const vOff = base + v * strideV;
        const vModes = modes[v];
        const mLen = vModes.length;
        if (mLen === 0) continue;
        let bestIn = INF;
        for (let k = 0; k < K; k++) {
          const inCost = dpIn[vOff + k];
          if (inCost >= bestIn - 1e-12) continue;
          bestIn = inCost;
          for (let mi = 0; mi < mLen; mi++) {
            const md = vModes[mi];
            const nk = k + md.shrouds;
            if (nk >= K) continue;
            const cand = inCost + md.cost;
            const outIdx = vOff + nk;
            if (cand < dpOut[outIdx] - 1e-12) {
              dpOut[outIdx] = cand;
              modeOut[outIdx] = mi;
              heap.push(cand, v * K + nk);
            }
          }
        }
      }

      while (heap.size() > 0) {
        const dist = heap.peekKey();
        const packed = heap.popVal();
        const u = (packed / K) | 0;
        const k = packed - u * K;
        if (k >= minPoppedK[u]) continue;
        const uOutIdx = base + u * strideV + k;
        if (dist > dpOut[uOutIdx] + 1e-12) continue;
        minPoppedK[u] = k;

        const neighbors = adj[u];
        for (let i = 0; i < neighbors.length; i++) {
          const v = neighbors[i];
          if (k >= minPoppedK[v]) continue;
          const vInIdx = base + v * strideV + k;
          if (dist < dpIn[vInIdx] - 1e-12) {
            dpIn[vInIdx] = dist;
            parentIn[vInIdx] = -(u + 1);
            const vModes = modes[v];
            const mLen = vModes.length;
            for (let mi = 0; mi < mLen; mi++) {
              const md = vModes[mi];
              const nk = k + md.shrouds;
              if (nk >= minPoppedK[v]) continue;
              const cand = dist + md.cost;
              const vOutIdx = base + v * strideV + nk;
              if (cand < dpOut[vOutIdx] - 1e-12) {
                dpOut[vOutIdx] = cand;
                modeOut[vOutIdx] = mi;
                heap.push(cand, v * K + nk);
              }
            }
          }
        }
      }

      // Record Pareto-strictly-improving k values for dpIn[mask, v, *] to accelerate merges.
      const mvBase = mask * V;
      for (let v = 0; v < V; v++) {
        const vOff = base + v * strideV;
        let bestSoFar = INF;
        let cnt = 0;
        const listBase = (mvBase + v) * K;
        for (let k = 0; k < K; k++) {
          const val = dpIn[vOff + k];
          if (val < bestSoFar - 1e-12) {
            bestSoFar = val;
            activeKIdx[listBase + cnt++] = k;
          }
        }
        activeKCounts[mvBase + v] = cnt;
      }
    }

    // Singleton masks: base dpIn[1<<i, t_i, 0] = 0.
    for (let i = 0; i < m; i++) {
      const mask = 1 << i;
      const tv = terminals[i].v;
      const idx = mask * strideMask + tv * strideV;
      dpIn[idx] = 0;
      parentIn[idx] = 0;
      relaxMask(mask);
    }

    // Subset merges in increasing mask order (every proper submask has smaller integer value).
    for (let mask = 3; mask < numMasks; mask++) {
      if ((mask & (mask - 1)) === 0) continue; // skip singletons
      const base = mask * strideMask;
      // Enumerate half of proper non-empty submasks (symmetrical pairs {sub, mask ^ sub}).
      const lowestBit = mask & -mask;
      for (let sub = (mask - 1) & mask; sub > 0; sub = (sub - 1) & mask) {
        if ((sub & lowestBit) === 0) continue;
        const comp = mask ^ sub;
        const subBase = sub * strideMask;
        const compBase = comp * strideMask;
        const subMv = sub * V;
        const compMv = comp * V;

        for (let v = 0; v < V; v++) {
          const c1 = activeKCounts[subMv + v];
          if (c1 === 0) continue;
          const c2 = activeKCounts[compMv + v];
          if (c2 === 0) continue;

          const vOff = base + v * strideV;
          const sOff = subBase + v * strideV;
          const tOff = compBase + v * strideV;
          const l1 = (subMv + v) * K;
          const l2 = (compMv + v) * K;

          for (let a = 0; a < c1; a++) {
            const k1 = activeKIdx[l1 + a];
            const val1 = dpIn[sOff + k1];
            for (let b = 0; b < c2; b++) {
              const k2 = activeKIdx[l2 + b];
              const nk = k1 + k2;
              if (nk >= K) break; // activeKIdx is strictly increasing in k
              const cand = val1 + dpIn[tOff + k2];
              if (cand < dpIn[vOff + nk] - 1e-12) {
                dpIn[vOff + nk] = cand;
                parentIn[vOff + nk] = (sub << 5) | k1;
              }
            }
          }
        }
      }
      relaxMask(mask);
    }

    // Precompute subset prizes and evaluate all (mask, k) at root vertex 0.
    const subsetPrize = new Float64Array(numMasks);
    for (let mask = 1; mask < numMasks; mask++) {
      const lb = mask & -mask;
      const bitIdx = Math.clz32(lb) ^ 31;
      subsetPrize[mask] = subsetPrize[mask ^ lb] + terminals[bitIdx].prize;
    }

    if (problem.valueOnly) {
      let bestMaskVal = requiredMask === 0 ? 0 : -1;
      let bestKVal = 0;
      let bestNetVal = requiredMask === 0 ? freePrize : -Infinity;
      let bestCostVal = requiredMask === 0 ? 0 : Infinity;
      for (let mask = 1; mask < numMasks; mask++) {
        if ((mask & requiredMask) !== requiredMask) continue;
        const off = mask * strideMask;
        let minC = INF;
        let minK = 0;
        for (let k = 0; k <= maxShrouds; k++) {
          const c = dpIn[off + k];
          if (c < minC - 1e-12) {
            minC = c;
            minK = k;
          }
        }
        if (minC >= INF * 0.5) continue;
        const net = freePrize + subsetPrize[mask] - minC;
        if (bestMaskVal < 0 || net > bestNetVal + 1e-9 || (Math.abs(net - bestNetVal) <= 1e-9 && minK < bestKVal)) {
          bestNetVal = net;
          bestMaskVal = mask;
          bestKVal = minK;
          bestCostVal = minC;
        }
      }
      return {
        reachable: bestMaskVal >= 0,
        netValue: bestMaskVal >= 0 ? bestNetVal : -Infinity,
        totalPrize: bestMaskVal >= 0 ? freePrize + subsetPrize[bestMaskVal] : freePrize,
        totalCost: bestCostVal,
        shroudsUsed: bestKVal,
        selectedMask: Math.max(0, bestMaskVal)
      };
    }

    // Snapshot only the compact root-vertex slice (numMasks * K doubles) so querySubset stays valid after scratch reuse.
    const rootDpIn = new Float64Array(numMasks * K);
    for (let mask = 1; mask < numMasks; mask++) {
      const srcOff = mask * strideMask;
      const dstOff = mask * K;
      for (let k = 0; k < K; k++) rootDpIn[dstOff + k] = dpIn[srcOff + k];
    }

    let bestMask = requiredMask === 0 ? 0 : -1;
    let bestK = 0;
    let bestNet = requiredMask === 0 ? freePrize : -Infinity;
    let bestCost = requiredMask === 0 ? 0 : Infinity;

    function querySubset(mask, maxBudget = maxShrouds) {
      if (mask === 0) return { reachable: true, cost: 0, shroudsUsed: 0, netValue: freePrize };
      const limit = Math.min(maxShrouds, Math.max(0, Math.floor(maxBudget)));
      const off = mask * K; // vertex 0 = root
      let minC = INF;
      let minK = 0;
      for (let k = 0; k <= limit; k++) {
        const c = rootDpIn[off + k];
        if (c < minC - 1e-12) {
          minC = c;
          minK = k;
        }
      }
      if (minC >= INF * 0.5) return { reachable: false, cost: Infinity, shroudsUsed: 0, netValue: -Infinity };
      return {
        reachable: true,
        cost: minC,
        shroudsUsed: minK,
        netValue: freePrize + subsetPrize[mask] - minC
      };
    }

    for (let mask = 1; mask < numMasks; mask++) {
      if ((mask & requiredMask) !== requiredMask) continue;
      const res = querySubset(mask, maxShrouds);
      if (!res.reachable) continue;
      if (
        bestMask < 0 ||
        res.netValue > bestNet + 1e-9 ||
        (Math.abs(res.netValue - bestNet) <= 1e-9 && res.shroudsUsed < bestK)
      ) {
        bestNet = res.netValue;
        bestMask = mask;
        bestK = res.shroudsUsed;
        bestCost = res.cost;
      }
    }

    if (bestMask < 0) {
      return {
        reachable: false,
        netValue: -Infinity,
        totalPrize: freePrize,
        totalCost: Infinity,
        shroudsUsed: 0,
        selectedMask: 0,
        terminals,
        selectedTerminals: [],
        treeCells: [],
        shroudCells: [],
        clearCells: [],
        terminalMarginals: {},
        querySubset
      };
    }

    // Reconstruct optimal Steiner tree vertices and chosen modes (clear vs shroud) for any (mask, k).
    function reconstructSolution(targetMask, targetK, costVal) {
      const chosenModeByVertex = new Map();
      const visitedStates = new Set();

      function traceIn(mask, v, k) {
        const stateKey = mask * strideMask + v * strideV + k;
        if (visitedStates.has(stateKey)) return;
        visitedStates.add(stateKey);
        const p = parentIn[stateKey];
        if (p === 0) return; // singleton terminal base
        if (p < 0) {
          const u = -p - 1;
          traceOut(mask, u, k);
        } else {
          const sub = p >> 5;
          const k1 = p & 31;
          const comp = mask ^ sub;
          const k2 = k - k1;
          traceIn(sub, v, k1);
          traceIn(comp, v, k2);
        }
      }

      function traceOut(mask, v, k) {
        const stateKey = mask * strideMask + v * strideV + k;
        const mi = modeOut[stateKey];
        if (mi < 0) return;
        const md = modes[v][mi];
        if (v !== 0 && md.mode !== "cleared") {
          // Keep shroud mode if any branch required shrouding this vertex.
          const prev = chosenModeByVertex.get(v);
          if (!prev || md.mode === "shroud") chosenModeByVertex.set(v, md.mode);
        }
        traceIn(mask, v, k - md.shrouds);
      }

      if (targetMask > 0) {
        traceIn(targetMask, 0, targetK);
      }

      const treeCells = [];
      const shroudCells = [];
      const clearCells = [];
      for (const [v, mode] of chosenModeByVertex.entries()) {
        const cellId = vertexCells[v][0];
        treeCells.push(cellId);
        if (mode === "shroud") shroudCells.push(cellId);
        else clearCells.push(cellId);
      }
      treeCells.sort((a, b) => a - b);
      shroudCells.sort((a, b) => a - b);
      clearCells.sort((a, b) => a - b);

      const selectedTerminals = [];
      for (let i = 0; i < m; i++) {
        if ((targetMask & (1 << i)) !== 0) selectedTerminals.push(terminals[i]);
      }

      return {
        reachable: targetMask >= 0 && costVal < INF * 0.5,
        selectedMask: Math.max(0, targetMask),
        netValue: freePrize + (targetMask > 0 ? subsetPrize[targetMask] : 0) - costVal,
        totalPrize: freePrize + (targetMask > 0 ? subsetPrize[targetMask] : 0),
        totalCost: costVal,
        shroudsUsed: targetK,
        selectedTerminals,
        treeCells,
        shroudCells,
        clearCells
      };
    }

    const mainSol = reconstructSolution(bestMask, bestK, bestCost);
    const { treeCells, shroudCells, clearCells, selectedTerminals } = mainSol;

    let presets = null;
    if (problem.extractPresets) {
      const exitIdx = terminals.findIndex((t) => t.kind === "exit");
      const exitBit = exitIdx >= 0 ? 1 << exitIdx : 0;
      const treasureBits = [];
      let allTreasureBits = 0;
      for (let i = 0; i < m; i++) {
        if (terminals[i].kind === "treasure") {
          treasureBits.push(1 << i);
          allTreasureBits |= 1 << i;
        }
      }
      const countTreasuresInMask = (mask) => {
        let cnt = 0;
        for (let i = 0; i < treasureBits.length; i++) {
          if ((mask & treasureBits[i]) !== 0) cnt++;
        }
        return cnt;
      };

      const baseRequired = requiredMask | exitBit;

      // 1. Minimum-shroud solution reaching exit (picking max netValue / free-along-the-way treasures at that minimum k).
      let minShroudCand = null;
      if (exitBit > 0) {
        for (let mask = 1; mask < numMasks; mask++) {
          if ((mask & baseRequired) !== baseRequired) continue;
          const off = mask * K;
          for (let k = 0; k <= maxShrouds; k++) {
            const c = rootDpIn[off + k];
            if (c >= INF * 0.5) continue;
            const net = freePrize + subsetPrize[mask] - c;
            const tCnt = countTreasuresInMask(mask);
            if (
              !minShroudCand ||
              k < minShroudCand.k ||
              (k === minShroudCand.k &&
                (tCnt > minShroudCand.tCnt || (tCnt === minShroudCand.tCnt && net > minShroudCand.net + 1e-9)))
            ) {
              minShroudCand = { mask, k, cost: c, net, tCnt };
            }
            break; // smallest reachable k for this mask is enough for min-shroud comparison
          }
        }
      }

      // 2. Best solution per shroud tier k (reaching exit when exitBit > 0, or best overall otherwise) to surface Pareto upgrade options.
      const bestByK = new Map();
      for (let mask = 1; mask < numMasks; mask++) {
        if ((mask & baseRequired) !== baseRequired) continue;
        const off = mask * K;
        const tCnt = countTreasuresInMask(mask);
        for (let k = 0; k <= maxShrouds; k++) {
          const c = rootDpIn[off + k];
          if (c >= INF * 0.5) continue;
          const net = freePrize + subsetPrize[mask] - c;
          const prev = bestByK.get(k);
          if (!prev || tCnt > prev.tCnt || (tCnt === prev.tCnt && net > prev.net + 1e-9)) {
            bestByK.set(k, { mask, k, cost: c, net, tCnt });
          }
        }
      }

      // Build Pareto frontier over shroud budget k (strictly more treasures or strictly higher netValue than lower k).
      const paretoByShrouds = [];
      let bestTreasuresSoFar = -1;
      let bestNetSoFar = -Infinity;
      const sortedKs = [...bestByK.keys()].sort((a, b) => a - b);
      for (const k of sortedKs) {
        const cand = bestByK.get(k);
        if (cand.tCnt > bestTreasuresSoFar || cand.net > bestNetSoFar + 1e-6) {
          bestTreasuresSoFar = Math.max(bestTreasuresSoFar, cand.tCnt);
          bestNetSoFar = Math.max(bestNetSoFar, cand.net);
          paretoByShrouds.push({
            ...reconstructSolution(cand.mask, cand.k, cand.cost),
            treasureCount: cand.tCnt
          });
        }
      }

      // 3. Max-treasure solution within shroud budget (reaching exit if exit terminal exists and is reachable).
      let maxTreasureCand = null;
      for (const cand of bestByK.values()) {
        if (
          !maxTreasureCand ||
          cand.tCnt > maxTreasureCand.tCnt ||
          (cand.tCnt === maxTreasureCand.tCnt &&
            (cand.net > maxTreasureCand.net + 1e-9 ||
              (Math.abs(cand.net - maxTreasureCand.net) <= 1e-9 && cand.k < maxTreasureCand.k)))
        ) {
          maxTreasureCand = cand;
        }
      }

      // 4. All-known-treasures + exit query (even if unreachable within maxShrouds).
      const allTreasMask = baseRequired | allTreasureBits;
      const allTreasQuery = allTreasMask > 0 ? querySubset(allTreasMask, maxShrouds) : null;
      const allKnownTreasures =
        allTreasQuery && allTreasQuery.reachable
          ? {
              ...reconstructSolution(allTreasMask, allTreasQuery.shroudsUsed, allTreasQuery.cost),
              treasureCount: treasureBits.length
            }
          : {
              reachable: false,
              selectedMask: allTreasMask,
              netValue: -Infinity,
              totalPrize: freePrize + (allTreasMask > 0 ? subsetPrize[allTreasMask] : 0),
              totalCost: Infinity,
              shroudsUsed: 0,
              treasureCount: treasureBits.length,
              selectedTerminals: [],
              treeCells: [],
              shroudCells: [],
              clearCells: []
            };

      presets = {
        recommended: mainSol,
        minShroudExit: minShroudCand
          ? {
              ...reconstructSolution(minShroudCand.mask, minShroudCand.k, minShroudCand.cost),
              treasureCount: minShroudCand.tCnt
            }
          : null,
        maxTreasureWithinBudget: maxTreasureCand
          ? {
              ...reconstructSolution(maxTreasureCand.mask, maxTreasureCand.k, maxTreasureCand.cost),
              treasureCount: maxTreasureCand.tCnt
            }
          : null,
        allKnownTreasures,
        paretoByShrouds
      };
    }

    // Marginal cost/value for each terminal (used for treasure detour display: dp[S∪{t}] - dp[S]).
    const terminalMarginals = {};
    for (let i = 0; i < m; i++) {
      const bit = 1 << i;
      const t = terminals[i];
      const inBest = (bestMask & bit) !== 0;
      const withMask = bestMask | bit;
      const withoutMask = bestMask & ~bit;
      const qWith = querySubset(withMask, maxShrouds);
      const qWithout = querySubset(withoutMask, maxShrouds);
      const marginalCost = qWith.reachable && qWithout.reachable ? qWith.cost - qWithout.cost : Infinity;
      const marginalNet = qWith.reachable && qWithout.reachable ? qWith.netValue - qWithout.netValue : -Infinity;
      terminalMarginals[t.id] = {
        id: t.id,
        kind: t.kind,
        prize: t.prize,
        included: inBest,
        marginalCost,
        marginalNet,
        extraShrouds: qWith.reachable && qWithout.reachable ? qWith.shroudsUsed - qWithout.shroudsUsed : 0
      };
    }

    return {
      reachable: true,
      netValue: bestNet,
      totalPrize: freePrize + subsetPrize[bestMask],
      totalCost: bestCost,
      shroudsUsed: bestK,
      selectedMask: bestMask,
      terminals,
      selectedTerminals,
      treeCells,
      shroudCells,
      clearCells,
      terminalMarginals,
      presets,
      querySubset
    };
  }

  /**
   * Dominance rules (integrated plan §5.2 & B doc §4.4):
   * 1. Immediately queueable positive-net treasure -> always take first.
   * 2. Exit adjacent and on optimal tree -> clear early (can stay on floor afterwards).
   * 3. Clearable/info actions on the tree before irreversible shroud.
   */
  function applyDominanceRules(params) {
    const {
      size,
      rootIds,
      cells,
      treasures = [],
      exitId = size * size - 1,
      torchCost = 0,
      hasTorch = true,
      steinerResult = null
    } = params;

    const rootSet = new Set(rootIds || [0]);
    const isAdjToRoot = (id) => core.neighbors(id, size).some((n) => rootSet.has(n));

    // Rule 1: Immediately adjacent, uncollected treasure with positive net value > torchCost.
    const immediateTreasures = treasures
      .filter((t) => {
        if (rootSet.has(t.id) || cells[t.id]?.cleared) return false;
        if (!isAdjToRoot(t.id)) return false;
        const needsTorch = cells[t.id]?.needsTorch !== false;
        if (needsTorch && !hasTorch) return false;
        return t.prize > (needsTorch ? torchCost : 0);
      })
      .sort((a, b) => b.prize - a.prize || a.id - b.id);

    if (immediateTreasures.length > 0) {
      return {
        rule: "immediate_positive_treasure",
        action: { type: "enter", id: immediateTreasures[0].id },
        reason: "相邻宝箱净收益为正，支配规则优先领取"
      };
    }

    // Rule 2: Exit is adjacent and on optimal Steiner tree -> clear early without losing remaining options.
    if (
      steinerResult &&
      !rootSet.has(exitId) &&
      !cells[exitId]?.cleared &&
      isAdjToRoot(exitId) &&
      steinerResult.selectedTerminals.some((t) => t.id === exitId)
    ) {
      const needsTorch = cells[exitId]?.needsTorch !== false;
      if (!needsTorch || hasTorch) {
        return {
          rule: "early_exit_on_tree",
          action: { type: "enter", id: exitId },
          reason: "出口已在最优计划树上且相邻，先通关出口可锁定下层且不影响继续收宝箱"
        };
      }
    }

    return null;
  }

  // Recommend next step from a Steiner solution, ordering clearable adjacent cells before irreversible shrouds.
  function pickNextActionFromSteiner(params) {
    const dom = applyDominanceRules(params);
    if (dom) return dom;

    const { size, rootIds, cells, steinerResult, exitId = size * size - 1 } = params;
    if (!steinerResult || steinerResult.treeCells.length === 0) return null;

    const rootSet = new Set(rootIds || [0]);
    const isAdjToRoot = (id) => core.neighbors(id, size).some((n) => rootSet.has(n));

    // Prefer adjacent clearable cells on the tree (especially unknown cells or cells with most unrevealed neighbors).
    const adjClears = steinerResult.clearCells.filter(
      (id) => !rootSet.has(id) && !cells[id]?.cleared && isAdjToRoot(id)
    );
    if (adjClears.length > 0) {
      adjClears.sort((a, b) => {
        const revA = core.neighbors(a, size).filter((n) => cells[n]?.unknown).length;
        const revB = core.neighbors(b, size).filter((n) => cells[n]?.unknown).length;
        const exitA = a === exitId ? 1 : 0;
        const exitB = b === exitId ? 1 : 0;
        return exitB - exitA || revB - revA || a - b;
      });
      return {
        rule: "tree_clear_before_shroud",
        action: { type: "enter", id: adjClears[0] },
        reason: "先推进最优树上可打/可揭示格，再考虑不可逆的斗篷消耗"
      };
    }

    // Otherwise execute a planned shroud target (prefer adjacent shroud targets first, then highest neighbor reveal).
    const shrouds = steinerResult.shroudCells.filter((id) => !rootSet.has(id) && !cells[id]?.cleared);
    if (shrouds.length > 0) {
      shrouds.sort((a, b) => {
        const adjA = isAdjToRoot(a) ? 1 : 0;
        const adjB = isAdjToRoot(b) ? 1 : 0;
        const revA = core.neighbors(a, size).filter((n) => cells[n]?.unknown).length;
        const revB = core.neighbors(b, size).filter((n) => cells[n]?.unknown).length;
        return adjB - adjA || revB - revA || a - b;
      });
      return {
        rule: "tree_shroud",
        action: { type: "shroud", id: shrouds[0] },
        reason: "最优树需使用斗篷打通关键节点"
      };
    }

    return null;
  }

  return {
    INF,
    MAX_TERMINALS,
    solveSteinerTree,
    applyDominanceRules,
    pickNextActionFromSteiner
  };
});
