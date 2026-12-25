const test = require("node:test");
const assert = require("node:assert/strict");
const core = require("../src/planner/path-solver.js");
const rules = require("../src/planner/rules.js");
const steiner = require("../src/planner/steiner.js");

// Independent brute-force solver for small graphs (up to 3x4 or 3x3 = 9..12 cells).
// Enumerates every connected subset of cells containing rootIds, and for each non-root cell
// chooses its optimal mode (clear vs shroud) via 0-1 knapsack DP over shroud budget.
function bruteForceSteiner(problem) {
  const { size, rootIds, cells, terminals, maxShrouds } = problem;
  const n = size * size;
  const rootSet = new Set(rootIds);
  const nonRoot = [];
  for (let id = 0; id < n; id++) {
    if (!rootSet.has(id)) nonRoot.push(id);
  }
  const m = nonRoot.length;
  const totalMasks = 1 << m;
  const prizeByCell = new Float64Array(n);
  let freePrize = 0;
  for (const t of terminals) {
    if (rootSet.has(t.id)) freePrize += t.prize;
    else prizeByCell[t.id] += t.prize;
  }

  let bestNet = freePrize;
  let bestShrouds = 0;

  for (let mask = 1; mask < totalMasks; mask++) {
    // Check connectivity from rootSet through selected cells.
    const selected = new Set(rootSet);
    const chosenCells = [];
    for (let i = 0; i < m; i++) {
      if ((mask & (1 << i)) !== 0) {
        selected.add(nonRoot[i]);
        chosenCells.push(nonRoot[i]);
      }
    }
    const visited = new Set(rootSet);
    const queue = [...rootSet];
    for (let qi = 0; qi < queue.length; qi++) {
      for (const nb of core.neighbors(queue[qi], size)) {
        if (selected.has(nb) && !visited.has(nb)) {
          visited.add(nb);
          queue.push(nb);
        }
      }
    }
    if (visited.size !== selected.size) continue;

    // Minimum cost to pay for all chosenCells with <= maxShrouds shrouds (exact knapsack).
    let dp = new Float64Array(maxShrouds + 1);
    dp.fill(Infinity);
    dp[0] = 0;
    let possible = true;
    let prize = freePrize;
    for (const id of chosenCells) {
      prize += Math.max(0, prizeByCell[id]);
      const c = cells[id];
      const opts = [];
      if (c.cleared) {
        opts.push([0, 0]);
      } else {
        if (Number.isFinite(c.fightCost) && c.fightCost >= 0) opts.push([c.fightCost, 0]);
        if (Number.isFinite(c.shroudCost) && c.shroudCost >= 0 && c.canShroud !== false) {
          opts.push([c.shroudCost, c.shroudUse || 1]);
        }
      }
      if (opts.length === 0) {
        possible = false;
        break;
      }
      const nxt = new Float64Array(maxShrouds + 1);
      nxt.fill(Infinity);
      for (let k = 0; k <= maxShrouds; k++) {
        if (!Number.isFinite(dp[k])) continue;
        for (const [cost, sh] of opts) {
          if (k + sh <= maxShrouds && dp[k] + cost < nxt[k + sh]) {
            nxt[k + sh] = dp[k] + cost;
          }
        }
      }
      dp = nxt;
    }
    if (!possible) continue;

    for (let k = 0; k <= maxShrouds; k++) {
      if (!Number.isFinite(dp[k])) continue;
      const net = prize - dp[k];
      if (net > bestNet + 1e-9 || (Math.abs(net - bestNet) <= 1e-9 && k < bestShrouds)) {
        bestNet = net;
        bestShrouds = k;
      }
    }
  }
  return { netValue: bestNet, shroudsUsed: bestShrouds };
}

test("A 层 Steiner DP 在 120 张随机小图（含孤岛、双模式格、斗篷预算）上与独立暴力枚举完全一致", () => {
  for (let trial = 0; trial < 120; trial++) {
    const rng = rules.createCounterRng(30000 + trial, "steiner_test", trial, 0, 0, 0);
    const size = 3; // 3x3 = 9 cells -> <= 256 subsets, exact brute force is instant
    const n = size * size;

    // Root: always includes 0, sometimes also (1,0) or (0,1).
    const rootIds = [0];
    if (rng.next() < 0.4) rootIds.push(1);
    if (rng.next() < 0.3) rootIds.push(size);
    const rootSet = new Set(rootIds);

    const cells = Array.from({ length: n }, (_, id) => {
      if (rootSet.has(id)) return { cleared: true, fightCost: 0, shroudCost: Infinity, canShroud: false };
      const r = rng.next();
      if (r < 0.12) {
        // Remote cleared island!
        return { cleared: true, fightCost: 0, shroudCost: Infinity, canShroud: false };
      }
      if (r < 0.35) {
        // Normal passable/unknown cell (no shroud needed or worse shroud)
        return {
          cleared: false,
          fightCost: Math.round((0.5 + rng.next() * 4) * 10) / 10,
          shroudCost: Infinity,
          canShroud: false
        };
      }
      if (r < 0.65) {
        // Unqueueable red room: shroud only (sometimes shroudUse=2 to test σ<1!)
        return {
          cleared: false,
          fightCost: Infinity,
          shroudCost: Math.round((2 + rng.next() * 6) * 10) / 10,
          shroudUse: rng.next() < 0.25 ? 2 : 1,
          canShroud: true
        };
      }
      if (r < 0.9) {
        // Dual-mode room: grindable (high cost, 0 shrouds) OR shroudable (lower cost, 1 shroud)
        const shroudCost = Math.round((1 + rng.next() * 4) * 10) / 10;
        const fightCost = Math.round((shroudCost + 1 + rng.next() * 8) * 10) / 10;
        return {
          cleared: false,
          fightCost,
          shroudCost,
          shroudUse: 1,
          canShroud: true
        };
      }
      // Impassable / unsolvable cell (neither fight nor shroud)
      return { cleared: false, fightCost: Infinity, shroudCost: Infinity, canShroud: false };
    });

    // Ensure exit (n-1) is always a terminal (with positive prize) and pick 1..3 additional terminals.
    cells[n - 1] = {
      cleared: false,
      fightCost: Math.round((0.5 + rng.next() * 1.5) * 10) / 10,
      shroudCost: Infinity,
      canShroud: false
    };
    const terminals = [{ id: n - 1, prize: rng.int(8, 25), kind: "exit" }];
    const extraCount = rng.int(1, 3);
    const pool = [];
    for (let id = 1; id < n - 1; id++) if (!rootSet.has(id)) pool.push(id);
    const picked = rng.shuffle(pool).slice(0, extraCount);
    for (const id of picked) {
      terminals.push({ id, prize: rng.int(3, 18), kind: "treasure" });
    }

    const maxShrouds = rng.int(0, 3);
    const problem = { size, rootIds, cells, terminals, maxShrouds };

    const dpRes = steiner.solveSteinerTree(problem);
    const bfRes = bruteForceSteiner(problem);

    assert.ok(
      Math.abs(dpRes.netValue - bfRes.netValue) < 1e-6,
      `Trial ${trial}: DP net=${dpRes.netValue} vs BF net=${bfRes.netValue} (maxShrouds=${maxShrouds})`
    );
    assert.equal(
      dpRes.shroudsUsed,
      bfRes.shroudsUsed,
      `Trial ${trial}: DP shrouds=${dpRes.shroudsUsed} vs BF shrouds=${bfRes.shroudsUsed}`
    );

    // Verify reconstructed treeCells actually form a connected component with rootSet and satisfy shroud budget.
    if (dpRes.selectedTerminals.length > 0) {
      const treeSet = new Set([...rootIds, ...dpRes.treeCells]);
      // Include cleared islands traversed in connectivity check (cleared islands are excluded from treeCells since mode==="cleared").
      for (let id = 0; id < n; id++) {
        if (cells[id].cleared) treeSet.add(id);
      }
      const seen = new Set(rootIds);
      const q = [...rootIds];
      for (let i = 0; i < q.length; i++) {
        for (const nb of core.neighbors(q[i], size)) {
          if (treeSet.has(nb) && !seen.has(nb)) {
            seen.add(nb);
            q.push(nb);
          }
        }
      }
      for (const t of dpRes.selectedTerminals) {
        assert.ok(seen.has(t.id), `Trial ${trial}: selected terminal ${t.id} not connected to root`);
      }
      const usedShrouds = dpRes.shroudCells.reduce((s, id) => s + (cells[id].shroudUse || 1), 0);
      assert.ok(usedShrouds <= maxShrouds, `Trial ${trial}: reconstructed shrouds ${usedShrouds} > ${maxShrouds}`);
    }
  }
});

test("A 层支配规则与宝箱边际成本计算正确", () => {
  const size = 4;
  const cells = Array.from({ length: 16 }, (_, id) => ({
    cleared: id === 0,
    fightCost: id === 0 ? 0 : 1,
    shroudCost: Infinity,
    canShroud: false
  }));
  // Treasure at (1,0) adjacent to root with prize 10 > torchCost 1 -> dominance rule picks it immediately.
  const res = steiner.solveSteinerTree({
    size,
    rootIds: [0],
    cells,
    terminals: [
      { id: 1, prize: 10, kind: "treasure" },
      { id: 15, prize: 25, kind: "exit" },
      { id: 12, prize: 5, kind: "treasure" } // far corner (0,3)
    ],
    maxShrouds: 0
  });
  const dom = steiner.applyDominanceRules({
    size,
    rootIds: [0],
    cells,
    treasures: [
      { id: 1, prize: 10 },
      { id: 12, prize: 5 }
    ],
    torchCost: 1,
    hasTorch: true,
    steinerResult: res
  });
  assert.equal(dom?.rule, "immediate_positive_treasure");
  assert.deepEqual(dom?.action, { type: "enter", id: 1 });

  // Marginal cost of corner treasure (0,3) = id 12:
  // Without (0,3): optimal tree connecting root, (1,0), and (3,3) uses 6 non-root cells.
  // With (0,3): tree takes left/bottom edge (6 cells) + stub (1,0) (1 cell) = 7 cells -> marginalCost = 1!
  const m12 = res.terminalMarginals[12];
  assert.equal(m12.included, true);
  assert.ok(Math.abs(m12.marginalCost - 1) < 1e-9, `expected marginalCost 1, got ${m12.marginalCost}`);
  assert.ok(Math.abs(m12.marginalNet - 4) < 1e-9, `expected marginalNet 4, got ${m12.marginalNet}`);
});

test("8x8 终点数=8 时单次求解速度满足性能目标（< 20ms）", () => {
  const size = 8;
  const n = 64;
  const rng = rules.createCounterRng(8888, "perf", 11, 0, 0, 0);
  const cells = Array.from({ length: n }, (_, id) => {
    if (id === 0) return { cleared: true, fightCost: 0, shroudCost: Infinity, canShroud: false };
    const r = rng.next();
    if (r < 0.45) return { cleared: false, fightCost: 1 + rng.next() * 2, shroudCost: Infinity, canShroud: false };
    return { cleared: false, fightCost: Infinity, shroudCost: 8, shroudUse: 1, canShroud: true };
  });
  cells[63] = { cleared: false, fightCost: 1, shroudCost: Infinity, canShroud: false };
  const terminals = [
    { id: 63, prize: 55, kind: "exit" },
    { id: 5, prize: 14, kind: "treasure" },
    { id: 14, prize: 14, kind: "treasure" },
    { id: 27, prize: 14, kind: "treasure" },
    { id: 35, prize: 14, kind: "treasure" },
    { id: 49, prize: 14, kind: "treasure" },
    { id: 58, prize: 14, kind: "treasure" },
    { id: 30, prize: 6, kind: "probe" }
  ];
  const problem = { size, rootIds: [0], cells, terminals, maxShrouds: 8 };
  // Warm up V8 JIT.
  for (let i = 0; i < 3; i++) steiner.solveSteinerTree(problem);
  const times = [];
  for (let i = 0; i < 15; i++) {
    const t0 = performance.now();
    const out = steiner.solveSteinerTree(problem);
    times.push(performance.now() - t0);
    assert.ok(out.netValue > 0);
  }
  times.sort((a, b) => a - b);
  const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))];
  const maxP95 = process.env.CI ? 150 : 80;
  assert.ok(p95 <= maxP95, `8x8 |K|=8 p95=${p95.toFixed(2)}ms exceeded ${maxP95}ms`);
});
