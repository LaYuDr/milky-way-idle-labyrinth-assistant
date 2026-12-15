// Benchmark script for Layer-A Steiner DP (8x8 grid, |K| = 8 terminals, shroud budgets 4..12).
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const rules = require("../src/planner/rules.js");
const steiner = require("../src/planner/steiner.js");

function makeProblem(seed, maxShrouds = 8, terminalCount = 8) {
  const size = 8;
  const n = size * size;
  const rng = rules.createCounterRng(seed, "bench", 11, 0, 0, 0);
  const cells = Array.from({ length: n }, (_, id) => {
    if (id === 0) return { cleared: true, fightCost: 0, shroudCost: Infinity, canShroud: false };
    const r = rng.next();
    if (r < 0.35) return { cleared: false, fightCost: 0.8 + rng.next() * 2, shroudCost: Infinity, canShroud: false };
    if (r < 0.55)
      return { cleared: false, fightCost: 12 + rng.next() * 6, shroudCost: 7, shroudUse: 1, canShroud: true };
    return { cleared: false, fightCost: Infinity, shroudCost: 7.5, shroudUse: 1, canShroud: true };
  });
  cells[n - 1] = { cleared: false, fightCost: 0.8, shroudCost: Infinity, canShroud: false };
  const pool = [];
  for (let id = 1; id < n - 1; id++) pool.push(id);
  const extras = rng.shuffle(pool).slice(0, terminalCount - 1);
  const terminals = [
    { id: n - 1, prize: 60, kind: "exit" },
    ...extras.map((id, i) => ({ id, prize: i < 6 ? 15 : 6, kind: i < 6 ? "treasure" : "probe" }))
  ];
  return { size, rootIds: [0], cells, terminals, maxShrouds };
}

// Warm up
for (let i = 0; i < 5; i++) steiner.solveSteinerTree(makeProblem(100 + i, 8, 8));

for (const maxShrouds of [4, 8, 12]) {
  const times = [];
  const runs = 40;
  for (let i = 0; i < runs; i++) {
    const p = makeProblem(2000 + i, maxShrouds, 8);
    const t0 = performance.now();
    steiner.solveSteinerTree(p);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  const mean = times.reduce((a, b) => a + b, 0) / times.length;
  const p50 = times[Math.floor(times.length * 0.5)];
  const p95 = times[Math.min(times.length - 1, Math.floor(times.length * 0.95))];
  const max = times[times.length - 1];
  console.log(
    `8x8 |K|=8 maxShrouds=${String(maxShrouds).padStart(2)}: mean=${mean.toFixed(2)}ms  p50=${p50.toFixed(2)}ms  p95=${p95.toFixed(2)}ms  max=${max.toFixed(2)}ms`
  );
}
