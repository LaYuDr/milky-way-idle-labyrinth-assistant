// Batch Monte Carlo backtesting & offline C-layer value-table induction CLI using worker_threads.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Worker } from "node:worker_threads";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const rules = require("../src/planner/rules.js");
const valuesMod = require("../src/planner/values.js");

const WORKER_URL = new URL("./sandbox-worker.mjs", import.meta.url);

export const DEFAULT_POLICIES = ["full_auto", "max_reveal", "binary_a", "deep_planner"];

export const DEFAULT_SCENARIOS = [
  { id: "F4-balanced", floor: 4, preset: "balanced", torchCount: 35, shroudCount: 4, beaconCount: 4 },
  { id: "F6-balanced", floor: 6, preset: "balanced", torchCount: 45, shroudCount: 6, beaconCount: 5 },
  { id: "F9-high", floor: 9, preset: "floor11-rush", torchCount: 45, shroudCount: 8, beaconCount: 6 },
  { id: "F10-high", floor: 10, preset: "floor11-rush", torchCount: 45, shroudCount: 8, beaconCount: 6 },
  { id: "F11-high", floor: 11, preset: "floor11-rush", torchCount: 45, shroudCount: 8, beaconCount: 6 }
];

export async function runTasksInPool(tasks, workerCount = Math.max(1, Math.min(os.cpus().length - 1, 8))) {
  if (tasks.length === 0) return [];
  const nWorkers = Math.max(1, Math.min(workerCount, tasks.length));
  const chunkSize = Math.ceil(tasks.length / nWorkers);
  const workers = [];
  const promises = [];

  for (let w = 0; w < nWorkers; w++) {
    const slice = tasks.slice(w * chunkSize, (w + 1) * chunkSize);
    if (slice.length === 0) continue;
    const worker = new Worker(WORKER_URL);
    workers.push(worker);
    promises.push(
      new Promise((resolve, reject) => {
        worker.once("message", (msg) => {
          if (msg.ok) resolve(msg.results);
          else reject(new Error(msg.error || "Worker execution failed"));
        });
        worker.once("error", reject);
        worker.postMessage({ id: w, type: "batch", tasks: slice });
      })
    );
  }

  try {
    const parts = await Promise.all(promises);
    return parts.flat();
  } finally {
    await Promise.all(workers.map((w) => w.terminate()));
  }
}

export function pairedStats(aVals, bVals, bootstrapSamples = 500, seed = 42) {
  const n = Math.min(aVals.length, bVals.length);
  if (n === 0) return { n: 0, meanDiff: 0, se: 0, ciLow: 0, ciHigh: 0, bootLow: 0, bootHigh: 0 };
  const diffs = new Float64Array(n);
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const d = aVals[i] - bVals[i];
    diffs[i] = d;
    sum += d;
  }
  const meanDiff = sum / n;
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const dd = diffs[i] - meanDiff;
    sq += dd * dd;
  }
  const se = n > 1 ? Math.sqrt(sq / (n * (n - 1))) : 0;
  const tCrit = n >= 30 ? 1.96 : 2.09;

  // Deterministic bootstrap 95% CI.
  const rng = rules.createCounterRng(seed, "boot", n, 0, 0, 0);
  const bootMeans = new Float64Array(bootstrapSamples);
  for (let b = 0; b < bootstrapSamples; b++) {
    let bSum = 0;
    for (let i = 0; i < n; i++) bSum += diffs[Math.floor(rng.next() * n)];
    bootMeans[b] = bSum / n;
  }
  bootMeans.sort();
  const bootLow = bootMeans[Math.floor(bootstrapSamples * 0.025)];
  const bootHigh = bootMeans[Math.min(bootstrapSamples - 1, Math.floor(bootstrapSamples * 0.975))];

  return {
    n,
    meanDiff,
    se,
    ciLow: meanDiff - tCrit * se,
    ciHigh: meanDiff + tCrit * se,
    bootLow,
    bootHigh,
    significantPositive: meanDiff - tCrit * se > 0 && bootLow > 0
  };
}

export async function runBacktestMatrix(options = {}) {
  const scenarios = options.scenarios || DEFAULT_SCENARIOS;
  const policies = options.policies || DEFAULT_POLICIES;
  const seeds =
    Array.isArray(options.seeds) && options.seeds.length > 0
      ? options.seeds
      : Array.from({ length: Number(options.seedCount) || 40 }, (_, i) => 202600 + i);
  const pricing = valuesMod.normalizePricingConfig(options.pricing || {});
  const valueTable = options.valueTable || null;
  const variants = rules.normalizeVariants(options.variants);
  const deepOptions = options.deepOptions || {};

  const tasks = [];
  for (const scenario of scenarios) {
    for (const policyName of policies) {
      for (const seed of seeds) {
        tasks.push({ scenario, policyName, seed, pricing, valueTable, variants, deepOptions });
      }
    }
  }

  const rawResults = await runTasksInPool(tasks, options.workers);

  // Aggregate by scenario and policy.
  const report = {
    generatedAt: new Date().toISOString(),
    seedCount: seeds.length,
    pricingMode: pricing.mode,
    variants,
    scenarios: {}
  };

  for (const scenario of scenarios) {
    const byPolicy = {};
    for (const p of policies) {
      const rows = rawResults
        .filter((r) => r.scenarioId === scenario.id && r.policy === p)
        .sort((a, b) => a.seed - b.seed);
      const n = rows.length || 1;
      byPolicy[p] = {
        n: rows.length,
        avgTotalValue: rows.reduce((s, r) => s + r.totalValue, 0) / n,
        avgRealizedReward: rows.reduce((s, r) => s + r.realizedReward, 0) / n,
        exitRate: rows.reduce((s, r) => s + (r.exitCleared ? 1 : 0), 0) / n,
        avgTreasures: rows.reduce((s, r) => s + r.treasuresClaimed, 0) / n,
        avgShrouds: rows.reduce((s, r) => s + r.shroudsUsed, 0) / n,
        avgBeacons: rows.reduce((s, r) => s + r.beaconsUsed, 0) / n,
        avgTorches: rows.reduce((s, r) => s + r.torchesSpent, 0) / n,
        valuesBySeed: rows.map((r) => r.totalValue)
      };
    }

    const pairedVsBaselines = {};
    if (byPolicy.deep_planner) {
      for (const base of policies) {
        if (base === "deep_planner") continue;
        pairedVsBaselines[base] = pairedStats(
          byPolicy.deep_planner.valuesBySeed,
          byPolicy[base].valuesBySeed,
          500,
          scenario.floor * 97
        );
      }
    }

    // Strip per-seed array from summary output to keep report clean.
    const summaryPolicies = {};
    for (const [p, stats] of Object.entries(byPolicy)) {
      const copy = { ...stats };
      delete copy.valuesBySeed;
      summaryPolicies[p] = copy;
    }

    report.scenarios[scenario.id] = {
      floor: scenario.floor,
      preset: scenario.preset || "custom",
      policies: summaryPolicies,
      pairedVsBaselines
    };
  }

  return report;
}

// Offline C-layer backward induction of V_f(s, b, t) with 3D isotonic monotonicity.
export async function computeOfflineValueTable(options = {}) {
  const minFloor = Math.max(1, Math.floor(Number(options.minFloor ?? 9)));
  const maxFloor = Math.max(minFloor, Math.floor(Number(options.maxFloor ?? 12)));
  const maxShrouds = Math.max(0, Math.floor(Number(options.maxShrouds ?? 8)));
  const maxBeacons = Math.max(0, Math.floor(Number(options.maxBeacons ?? 6)));
  const torchBuckets = Array.isArray(options.torchBuckets)
    ? options.torchBuckets
    : [...valuesMod.DEFAULT_TORCH_BUCKETS];
  const episodesPerState = Math.max(2, Math.floor(Number(options.episodesPerState ?? 8)));
  const pricing = valuesMod.normalizePricingConfig(options.pricing || {});
  const variants = rules.normalizeVariants(options.variants);
  const preset = options.preset || "floor11-rush";

  const nS = maxShrouds + 1;
  const nB = maxBeacons + 1;
  const nT = torchBuckets.length;
  const table = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    characterFingerprint: options.characterFingerprint || preset,
    pricingMode: pricing.mode,
    maxShrouds,
    maxBeacons,
    torchBuckets,
    variants,
    floors: {}
  };

  // Backward induction from maxFloor down to minFloor.
  for (let floor = maxFloor; floor >= minFloor; floor--) {
    const tasks = [];
    for (let s = 0; s <= maxShrouds; s++) {
      for (let b = 0; b <= maxBeacons; b++) {
        for (let ti = 0; ti < nT; ti++) {
          const t = torchBuckets[ti];
          if (t === 0 && s === 0) continue; // value is 0 with no torches and no shrouds
          for (let ep = 0; ep < episodesPerState; ep++) {
            tasks.push({
              scenario: {
                id: `${floor}:${s}:${b}:${ti}`,
                floor,
                preset,
                torchCount: t,
                shroudCount: s,
                beaconCount: b
              },
              policyName: "deep_planner",
              seed: 700000 + floor * 1000 + ep,
              pricing,
              valueTable: floor < maxFloor ? table : null,
              variants,
              deepOptions: { beaconParticles: 10, maxBeaconScreen: 4 }
            });
          }
        }
      }
    }

    const results = await runTasksInPool(tasks, options.workers);
    const sums = new Float64Array(nS * nB * nT);
    const counts = new Uint32Array(nS * nB * nT);
    for (const r of results) {
      const [, sStr, bStr, tiStr] = r.scenarioId.split(":");
      const idx = (Number(sStr) * nB + Number(bStr)) * nT + Number(tiStr);
      sums[idx] += r.totalValue;
      counts[idx] += 1;
    }
    const rawGrid = new Float64Array(nS * nB * nT);
    for (let i = 0; i < rawGrid.length; i++) {
      rawGrid[i] = counts[i] > 0 ? Math.max(0, sums[i] / counts[i]) : 0;
    }
    table.floors[String(floor)] = valuesMod.enforceMonotone3D(rawGrid, nS, nB, nT);
  }

  return valuesMod.exportValueTable(table);
}

export function formatBacktestMarkdown(report) {
  const lines = [
    "# 沙盒批量蒙特卡洛回测报告（阶段 6）",
    "",
    `- 生成时间：${report.generatedAt}`,
    `- 每场景种子数：${report.seedCount}（共同随机数 CRN）`,
    `- 价格口径：\`${report.pricingMode}\``,
    `- 规则变体：\`shroudRevealsNeighbors=${report.variants.shroudRevealsNeighbors}\`, \`treasureConsumesTorch=${report.variants.treasureConsumesTorch}\`, \`exitConsumesTorch=${report.variants.exitConsumesTorch}\`, \`revealNeighborsOn=${report.variants.revealNeighborsOn}\``,
    ""
  ];
  for (const [id, sc] of Object.entries(report.scenarios)) {
    lines.push(`## 场景：${id}（第 ${sc.floor} 层，预设 ${sc.preset}）`, "");
    lines.push("| 策略 | 均总价值 | 均本层奖励 | 出口率 | 均宝箱 | 均斗篷 | 均探照灯 | 均火把 |");
    lines.push("| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for (const [p, st] of Object.entries(sc.policies)) {
      lines.push(
        `| ${p} | ${st.avgTotalValue.toFixed(2)} | ${st.avgRealizedReward.toFixed(2)} | ${(st.exitRate * 100).toFixed(1)}% | ${st.avgTreasures.toFixed(2)} | ${st.avgShrouds.toFixed(2)} | ${st.avgBeacons.toFixed(2)} | ${st.avgTorches.toFixed(2)} |`
      );
    }
    lines.push("", "**成对 CRN 差值（`deep_planner − 基线`）：**", "");
    lines.push("| 对照基线 | 均差值 | SE | 95% CI | 自助法 95% CI | 显著提升 |");
    lines.push("| --- | ---: | ---: | --- | --- | --- |");
    for (const [base, d] of Object.entries(sc.pairedVsBaselines)) {
      lines.push(
        `| ${base} | ${d.meanDiff >= 0 ? "+" : ""}${d.meanDiff.toFixed(2)} | ${d.se.toFixed(2)} | [${d.ciLow.toFixed(2)}, ${d.ciHigh.toFixed(2)}] | [${d.bootLow.toFixed(2)}, ${d.bootHigh.toFixed(2)}] | ${d.significantPositive ? "是" : "否"} |`
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}

// CLI entrypoint
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const getArg = (flag, fallback) => {
    const idx = args.indexOf(flag);
    return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback;
  };
  const mode = getArg("--mode", "backtest");
  const outPath = getArg("--out", "");

  if (mode === "value-table") {
    const exported = await computeOfflineValueTable({
      minFloor: Number(getArg("--min-floor", 9)),
      maxFloor: Number(getArg("--max-floor", 12)),
      maxShrouds: Number(getArg("--max-shrouds", 8)),
      maxBeacons: Number(getArg("--max-beacons", 6)),
      episodesPerState: Number(getArg("--episodes", 8))
    });
    const dest =
      outPath || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.workbench/value-table-v1.json");
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, JSON.stringify(exported, null, 2));
    console.log(`已导出跨层价值表至 ${dest}（楼层：${Object.keys(exported.floors).join(", ")}）`);
  } else {
    const vtPath = getArg("--value-table", "");
    const valueTable =
      vtPath && fs.existsSync(vtPath) ? valuesMod.importValueTable(fs.readFileSync(vtPath, "utf8")) : null;
    const report = await runBacktestMatrix({
      seedCount: Number(getArg("--seeds", 40)),
      valueTable
    });
    const md = formatBacktestMarkdown(report);
    const dest =
      outPath || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../.workbench/backtest-report.md");
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, md);
    console.log(md);
    console.log(`报告已写入 ${dest}`);
  }
}
