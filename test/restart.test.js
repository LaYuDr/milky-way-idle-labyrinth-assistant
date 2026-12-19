const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const sandbox = vm.createContext({});
vm.runInContext(fs.readFileSync(require.resolve("../src/calculator/restart.js"), "utf8"), sandbox);
const { solve } = sandbox.MwiLabyrinthRestart;

// Enumerate every deterministic policy for a tiny room. Each state is an affine
// cost A + B * fresh; solve the renewal equation directly, without bisection.
function exhaustive(options) {
  const { goal, success: p, double: d, interval, duration, restart, retry, kind } = options;
  const count = Math.floor(duration / interval),
    tail = duration - count * interval;
  const policies = [];
  for (let mask = 0; mask < 2 ** (count * goal); mask++) {
    const rows = [];
    for (let n = 0; n < count; n++) {
      rows[n] = Array.from({ length: goal + 1 }, (_, x) => {
        if (x === goal) return [0, 0];
        if (mask & (1 << (n * goal + x))) return [restart, 1];
        if (n === 0) return [tail + retry, 1];
        return advance(rows[n - 1], x);
      });
    }
    function advance(row, x) {
      const result = [interval, 0];
      const paths = [
        [1 - p, kind === "enhancing" ? Math.max(0, x - 1) : x],
        [p * (1 - d), Math.min(goal, x + 1)],
        [p * d, Math.min(goal, x + 2)]
      ];
      for (const [weight, y] of paths) for (let i = 0; i < 2; i++) result[i] += weight * row[y][i];
      return result;
    }
    const [a, b] = advance(rows[count - 1], 0);
    if (b < 1) policies.push({ fresh: a / (1 - b), rows });
  }
  const fresh = Math.min(...policies.map((p) => p.fresh));
  return { fresh, best: (n, x) => Math.min(...policies.map(({ rows }) => rows[n][x][0] + rows[n][x][1] * fresh)) };
}

test("重开策略与独立策略穷举一致，包括失败降级、双倍和尾部等待", () => {
  for (const kind of ["skilling", "enhancing"])
    for (const success of [0.25, 0.7, 1])
      for (const double of [0, 0.3, 1])
        for (const duration of [8, 11]) {
          const options = { kind, goal: 2, success, double, interval: 4, duration, restart: 2, retry: 1 };
          const expected = exhaustive(options),
            model = solve(options);
          assert.ok(Math.abs(model.fresh - expected.fresh) < 1e-7, JSON.stringify(options));
          for (let n = 0; n < model.count; n++)
            for (let x = 0; x < model.goal; x++) {
              const value = model.evaluate(n, x);
              assert.ok(Math.abs(Math.min(value.continueSeconds, value.restartSeconds) - expected.best(n, x)) < 1e-7);
            }
        }
});

test("最后动作后使用实际剩余等待，临近结束应等待自然重试", () => {
  const model = solve({ kind: "skilling", goal: 5, success: 0.7, double: 0.2, interval: 11, restart: 3 });
  assert.equal(model.tail, 10);
  assert.equal(model.evaluate(0, 0).decision, "restart");
  assert.equal(model.evaluate(0, 0, 1).decision, "continue");
  assert.equal(model.evaluate(0, 0, 1).saving, -1);
  assert.equal(model.evaluate(0, 0, 11), null);
  assert.equal(model.evaluate(0, 5, 1).decision, "done");
  assert.equal(model.evaluate(0, 5, 1).commitSeconds, 0);
  const mid = model.evaluate(3, 1);
  assert.ok(Number.isFinite(mid.commitSeconds) && mid.commitSeconds >= mid.continueSeconds - 1e-9);
  assert.ok(Math.abs(mid.commitSaving - (mid.commitSeconds - mid.restartSeconds)) < 1e-9);
  assert.equal(solve({ kind: "unknown", goal: 5, success: 0.7, double: 0.2, interval: 11 }), null);
});

test("previewNext 提前计算失败/成功/双倍三种下轮结果并与 evaluate 完全一致", () => {
  const skilling = solve({ kind: "skilling", goal: 10, success: 0.55, double: 0.2, interval: 10, restart: 5 });
  const skNext = skilling.previewNext(8, 3);
  assert.equal(skNext.length, 3);
  assert.deepEqual(
    Array.from(skNext, (o) => [o.key, o.label, o.nextAttemptsLeft, o.nextX]),
    [
      ["fail", "失败", 7, 3],
      ["single", "成功", 7, 4],
      ["double", "双倍", 7, 5]
    ]
  );
  const probSum = skNext.reduce((acc, o) => acc + o.probability, 0);
  assert.ok(Math.abs(probSum - 1) < 1e-12);
  for (const outcome of skNext) {
    const direct = skilling.evaluate(7, outcome.nextX);
    assert.equal(outcome.decision, direct.decision);
    assert.equal(outcome.chance, direct.chance);
    assert.equal(outcome.continueSeconds, direct.continueSeconds);
    assert.equal(outcome.commitSeconds, direct.commitSeconds);
    assert.equal(outcome.restartSeconds, direct.restartSeconds);
  }
  assert.equal(skilling.previewNext(0, 3), null);
  assert.equal(skilling.previewNext(5, 10), null);

  // Near-goal skilling: single and double both clear immediately.
  const nearGoal = skilling.previewNext(3, 9);
  assert.equal(nearGoal[0].decision === "done", false);
  assert.equal(nearGoal[1].decision, "done");
  assert.equal(nearGoal[1].chance, 1);
  assert.equal(nearGoal[2].decision, "done");
  assert.equal(nearGoal[2].chance, 1);

  // Enhancing: failure drops 1 level (clamped at 0), single +1, double +2.
  const enhancing = solve({ kind: "enhancing", goal: 5, success: 0.55, double: 0.15, interval: 8, restart: 5 });
  const enhAt2 = enhancing.previewNext(10, 2);
  assert.deepEqual(
    Array.from(enhAt2, (o) => [o.key, o.nextX]),
    [
      ["fail", 1],
      ["single", 3],
      ["double", 4]
    ]
  );
  const enhAt0 = enhancing.previewNext(10, 0);
  assert.equal(enhAt0[0].nextX, 0);
});
