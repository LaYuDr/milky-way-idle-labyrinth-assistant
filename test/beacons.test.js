const test = require("node:test");
const assert = require("node:assert/strict");
const { recommend, apply } = require("../src/runtime/beacons.js");
const item = (tier) => `/items/${tier}_beacon`;
const board = (size) => ({
  size,
  cells: Array.from({ length: size * size }, (_, id) => ({ revealed: id === 0, visited: id === 0 }))
});

test("三种探照灯分别覆盖 5、9、13 格；保留所有并列最佳位置", () => {
  for (const [tier, count] of [
    ["basic", 5],
    ["advanced", 9],
    ["expert", 13]
  ]) {
    const result = recommend(board(8), item(tier));
    assert.equal(result.maxNew, count);
    assert.ok(result.positions.length > 1);
    assert.ok(result.positions.includes(27));
    assert.ok(!result.positions.includes(0));
    assert.ok(!result.positions.includes(63));
  }
});

test("去除已揭示和已通关格、入口及出口；中心可以是已知房间", () => {
  const map = board(3);
  map.cells.forEach((cell) => {
    cell.revealed = true;
  });
  for (const id of [1, 3, 5, 7, 8]) map.cells[id].revealed = false;
  assert.deepEqual(recommend(map, item("basic")), { maxNew: 4, positions: [4] });
  map.cells[1].visited = true;
  assert.equal(recommend(map, item("basic")).maxNew, 3);
  map.cells.forEach((cell) => {
    cell.revealed = true;
  });
  map.cells[8].revealed = false;
  assert.deepEqual(recommend(map, item("expert")), { maxNew: 0, positions: [] });
});

test("随机地图逐位置独立枚举，验证边界裁切、去重和最大值", () => {
  let seed = 19;
  for (const size of [2, 3, 5, 8, 15, 20]) {
    for (let run = 0; run < 5; run++) {
      const map = board(size);
      map.cells.forEach((cell) => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        cell.revealed = seed % 3 === 0;
      });
      for (const tier of ["basic", "advanced", "expert"]) {
        const counts = map.cells.map((_, center) =>
          map.cells.reduce((count, cell, target) => {
            if (target === 0 || target === map.cells.length - 1 || cell.revealed || cell.visited) return count;
            const dx = Math.abs((center % size) - (target % size));
            const dy = Math.abs(Math.floor(center / size) - Math.floor(target / size));
            const inside = tier === "advanced" ? Math.max(dx, dy) <= 1 : dx + dy <= (tier === "expert" ? 2 : 1);
            return count + Number(inside);
          }, 0)
        );
        const maxNew = Math.max(...counts);
        assert.deepEqual(recommend(map, item(tier)), {
          maxNew,
          positions: maxNew ? counts.flatMap((count, id) => (count === maxNew ? [id] : [])) : []
        });
      }
    }
  }
});

test("只读取道具和余量，不读取隐藏房间；未知道具不猜测形状", () => {
  const map = board(8);
  const state = {
    characterLabyrinth: {
      beaconItemHrid: item("expert"),
      beaconCount: 2,
      roomData: Array.from({ length: 8 }, () =>
        Array.from(
          { length: 8 },
          () =>
            new Proxy(
              {},
              {
                get() {
                  throw new Error("不得读取隐藏房间");
                }
              }
            )
        )
      )
    }
  };
  apply(map, state);
  assert.equal(map.beaconAdvice.maxNew, 13);
  assert.equal(map.beaconAdvice.status, "ready");
  state.characterLabyrinth.beaconCount = 0;
  assert.equal(apply(map, state).beaconAdvice.status, "empty");
  state.characterLabyrinth.beaconCount = undefined;
  assert.equal(apply(map, state).beaconAdvice.remaining, null);
  state.characterLabyrinth.beaconItemHrid = "/items/future_beacon";
  assert.equal(apply(map, state).beaconAdvice.status, "unknown");
  state.characterLabyrinth.roomData = [[]];
  assert.equal(apply(map, state).beaconAdvice.status, "unknown");
  assert.equal(recommend(map, item("unknown")), null);
});

const { analyze, bestPair } = require("../src/runtime/beacons.js");
test("范围构成相加等于灯的完整范围，路线外收益按整条路线揭示并集计算", () => {
  const map = board(5);
  map.cells[6].revealed = true;
  const path = [0, 1, 2, 7, 12, 17, 22, 23, 24];
  const result = analyze(map, item("expert"), path);
  const route = new Set(path);
  for (let target = 0; target < 25; target++) {
    if (
      path.some(
        (center) =>
          Math.abs((center % 5) - (target % 5)) + Math.abs(Math.floor(center / 5) - Math.floor(target / 5)) === 1
      )
    )
      route.add(target);
  }
  for (const candidate of result.candidates) {
    assert.equal(candidate.count + candidate.known + candidate.exit + candidate.outside, 13);
    assert.equal(candidate.offRoute, candidate.targets.filter((id) => !route.has(id)).length);
    assert.equal(new Set(candidate.targets).size, candidate.count);
  }
  assert.equal(analyze(map, item("basic")).candidates[0].offRoute, null);
  const flattened = result.groups.flatMap((group) => group.centers).sort((a, b) => a - b);
  assert.deepEqual(
    flattened,
    result.candidates.filter((c) => c.count).map((c) => c.id)
  );
  for (const group of result.groups)
    for (const id of group.centers) assert.deepEqual(result.candidates[id].targets, group.targets);
});

test("两盏联合规划与独立穷举一致，不相加重复覆盖，不只搜索单盏前三名", () => {
  let seed = 41;
  for (const size of [3, 5, 8])
    for (let run = 0; run < 8; run++) {
      const map = board(size);
      for (const cell of map.cells) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        cell.revealed = seed % 4 === 0;
      }
      for (const tier of ["basic", "advanced", "expert"]) {
        const result = analyze(map, item(tier));
        const independent = map.cells.map(
          (_, center) =>
            new Set(
              map.cells.flatMap((cell, id) => {
                const dx = Math.abs((center % size) - (id % size)),
                  dy = Math.abs(Math.floor(center / size) - Math.floor(id / size));
                const inside = tier === "advanced" ? Math.max(dx, dy) <= 1 : dx + dy <= (tier === "expert" ? 2 : 1);
                return inside && id !== 0 && id !== size * size - 1 && !cell.revealed && !cell.visited ? [id] : [];
              })
            )
        );
        let maximum = 0;
        for (const a of independent)
          for (const b of independent) maximum = Math.max(maximum, new Set([...a, ...b]).size);
        const pair = bestPair(result);
        assert.equal(pair?.total ?? result.maxNew, maximum);
        if (pair) {
          assert.equal(pair.first + pair.second, pair.total);
          assert.equal(new Set(pair.targets).size, pair.total);
          assert.equal(result.candidates[pair.b].count - pair.overlap, pair.second);
        }
      }
    }
});

test("空地图和只需一盏时不推荐多用，最大尺寸仍返回精确可复算的组合", () => {
  const map = board(5);
  map.cells.forEach((c) => {
    c.revealed = true;
  });
  assert.equal(bestPair(analyze(map, item("expert"))), null);
  map.cells[12].revealed = false;
  assert.equal(bestPair(analyze(map, item("basic"))), null);
  const large = analyze(board(20), item("expert"));
  assert.equal(bestPair(large).total, 26);
  assert.equal(bestPair(null), null);
});

test("一至三盏联合规划与穷举一致，重复覆盖只计一次", () => {
  const { analyze, plan } = require("../src/runtime/beacons.js");
  for (let seed = 1; seed <= 12; seed++) {
    const map = board(4);
    map.cells.forEach((c, i) => {
      c.revealed = (i * 7 + seed * 11) % 13 < 5;
    });
    const analysis = analyze(map, item("expert"));
    for (const count of [1, 2, 3]) {
      let maximum = 0;
      const scan = (start, ids, depth) => {
        maximum = Math.max(maximum, new Set(ids).size);
        if (!depth) return;
        for (let i = start; i < analysis.candidates.length; i++)
          scan(i + 1, [...ids, ...analysis.candidates[i].targets], depth - 1);
      };
      scan(0, [], count);
      const result = plan(analysis, count);
      assert.equal(result.total, maximum);
      assert.equal(
        result.points.reduce((sum, p) => sum + p.added, 0),
        maximum
      );
      assert.equal(new Set(result.targets).size, maximum);
    }
  }
  const map = board(20);
  assert.equal(plan(analyze(map, item("expert")), 3).total, 39);
  map.cells.forEach((c) => {
    c.revealed = true;
  });
  map.cells[20].revealed = false;
  assert.equal(plan(analyze(map, item("expert")), 3).points.length, 1);
  assert.equal(plan(null, 3).total, 0);
});

test("数量允许零与三盏以上，大库存不重复使用无收益点位", () => {
  const { analyze, plan } = require("../src/runtime/beacons.js");
  const analysis = analyze(board(8), item("expert"));
  assert.equal(plan(analysis, 0).points.length, 0);
  for (const count of [4, 5, 8, 999]) {
    const result = plan(analysis, count),
      seen = new Set();
    assert.ok(result.points.length <= count);
    assert.equal(new Set(result.points.map((p) => p.id)).size, result.points.length);
    for (const point of result.points) {
      const fresh = analysis.candidates[point.id].targets.filter((id) => !seen.has(id));
      assert.equal(point.added, fresh.length);
      assert.ok(point.added > 0);
      fresh.forEach((id) => seen.add(id));
    }
    assert.equal(seen.size, result.total);
    assert.ok(result.total >= plan(analysis, 3).total);
    assert.equal(typeof result.exact, "boolean");
  }
  const small = analyze(board(3), item("basic"));
  assert.equal(plan(small, 4).total, 7);
  assert.equal(plan(small, 4).exact, true);
});

const freshFloor = (size) => ({
  size,
  cells: Array.from({ length: size * size }, (_, id) => ({
    revealed: id === 0 || id === 1 || id === size,
    visited: id === 0
  }))
});

test("常规 6×6 至 8×8 各档位多盏联合规划达到精确最优且无冗余灯", () => {
  const { analyze, plan } = require("../src/runtime/beacons.js");
  // 8×8 专家灯（60 未知格）：6 盏 57 格，7 盏即全亮 60 格，8 盏以上不多用灯
  const exp8 = analyze(freshFloor(8), item("expert"));
  const p8e6 = plan(exp8, 6);
  const p8e7 = plan(exp8, 7);
  const p8e8 = plan(exp8, 8);
  assert.equal(p8e6.total, 57);
  assert.equal(p8e6.exact, true);
  assert.equal(p8e7.total, 60);
  assert.equal(p8e7.points.length, 7);
  assert.equal(p8e7.exact, true);
  assert.equal(p8e8.total, 60);
  assert.equal(p8e8.points.length, 7);
  assert.equal(p8e8.exact, true);

  // 8×8 高级灯（60 未知格）：7 盏 56 格，8 盏 59 格，9 盏全亮 60 格
  const adv8 = analyze(freshFloor(8), item("advanced"));
  assert.equal(plan(adv8, 7).total, 56);
  assert.equal(plan(adv8, 8).total, 59);
  const p8a10 = plan(adv8, 10);
  assert.equal(p8a10.total, 60);
  assert.equal(p8a10.points.length, 9);
  assert.equal(p8a10.exact, true);

  // 7×7 专家灯（45 未知格）：5 盏全亮，调大数量不退化多花灯
  const exp7 = analyze(freshFloor(7), item("expert"));
  for (const k of [5, 6, 7, 8, 10]) {
    const res = plan(exp7, k);
    assert.equal(res.total, 45);
    assert.equal(res.points.length, 5);
    assert.equal(res.exact, true);
  }

  // 7×7 高级灯（45 未知格）：7 盏全亮且无事后 0 贡献冗余灯
  const adv7 = analyze(freshFloor(7), item("advanced"));
  for (const k of [7, 8, 10]) {
    const res = plan(adv7, k);
    assert.equal(res.total, 45);
    assert.equal(res.points.length, 7);
    assert.equal(res.exact, true);
  }

  // 6×6 初级/高级/专家灯全亮最优与单调性回归
  const bas6 = analyze(freshFloor(6), item("basic"));
  assert.equal(plan(bas6, 8).total, 32);
  assert.equal(plan(bas6, 10).points.length, 8);
  for (const tier of ["advanced", "expert"]) {
    const a6 = analyze(freshFloor(6), item(tier));
    for (const k of [4, 5, 6, 7, 8]) {
      const res = plan(a6, k);
      assert.equal(res.total, 32);
      assert.equal(res.points.length, 4);
      assert.equal(res.exact, true);
    }
  }
});

test("随机小图四至五盏与独立穷举一致（含最少用灯数）", () => {
  const { analyze, plan } = require("../src/runtime/beacons.js");
  let seed = 97;
  const next = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  for (let run = 0; run < 10; run++) {
    const map = board(4);
    map.cells.forEach((cell, id) => {
      cell.revealed = id === 0 || (id !== 15 && next() < 0.35);
    });
    for (const tier of ["basic", "advanced", "expert"]) {
      const analysis = analyze(map, item(tier));
      for (const count of [4, 5]) {
        let bestTotal = 0,
          bestLen = 0;
        const cov = new Set();
        const scan = (start, used) => {
          if (cov.size > bestTotal || (cov.size === bestTotal && used < bestLen)) {
            bestTotal = cov.size;
            bestLen = used;
          }
          if (used === count) return;
          for (let i = start; i < analysis.groups.length; i++) {
            const added = analysis.groups[i].targets.filter((t) => !cov.has(t));
            if (!added.length) continue;
            added.forEach((t) => cov.add(t));
            scan(i + 1, used + 1);
            added.forEach((t) => cov.delete(t));
          }
        };
        scan(0, 0);
        const result = plan(analysis, count);
        assert.equal(result.total, bestTotal);
        assert.equal(result.points.length, bestLen);
        assert.equal(result.exact, true);
      }
    }
  }
});

test("方案满足单调性、无事后冗余灯、边际收益降序编号且返回值与缓存隔离", () => {
  const { analyze, plan } = require("../src/runtime/beacons.js");
  for (const size of [6, 7, 8, 10]) {
    for (const tier of ["basic", "advanced", "expert"]) {
      const analysis = analyze(freshFloor(size), item(tier));
      let prev = null;
      for (const k of [1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 999]) {
        const res = plan(analysis, k);
        // 1. 边际收益严格按顺序递减且与实际去重增量一致
        const seen = new Set();
        for (let i = 0; i < res.points.length; i++) {
          const fresh = analysis.candidates[res.points[i].id].targets.filter((t) => !seen.has(t));
          assert.equal(res.points[i].added, fresh.length);
          assert.ok(fresh.length > 0);
          if (i > 0) assert.ok(res.points[i - 1].added >= res.points[i].added);
          fresh.forEach((t) => seen.add(t));
        }
        assert.equal(seen.size, res.total);
        // 2. 删去任意一盏灯都会严格减少总覆盖数（无事后冗余灯）
        for (let i = 0; i < res.points.length; i++) {
          const without = new Set();
          for (let j = 0; j < res.points.length; j++) {
            if (j === i) continue;
            analysis.candidates[res.points[j].id].targets.forEach((t) => without.add(t));
          }
          assert.ok(without.size < res.total, `${size}x${size} ${tier} k=${k} 存在冗余灯`);
        }
        // 3. 随数量增加单调不退化
        if (prev) {
          assert.ok(res.total >= prev.total);
          if (res.total === prev.total) assert.ok(res.points.length <= prev.points.length);
        }
        prev = res;
      }
    }
  }
  // 4. 修改返回值不影响后续缓存读取
  const analysis = analyze(freshFloor(8), item("expert"));
  const first = plan(analysis, 7);
  first.points.pop();
  first.targets.length = 0;
  const second = plan(analysis, 7);
  assert.equal(second.total, 60);
  assert.equal(second.points.length, 7);
  assert.equal(second.targets.length, 60);
});
