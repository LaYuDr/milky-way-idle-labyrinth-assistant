import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createHash, webcrypto } from "node:crypto";
import { gzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { ROOT } from "./project.mjs";

const PLANNER_ROOT = path.resolve(process.env.MWI_PLANNER_DIR || path.resolve(ROOT, "../规划助手"));
const DEFAULT_WASM = path.join(
  PLANNER_ROOT,
  "rust/mwi-labyrinth-engine/target/lab-only/wasm32-unknown-unknown/release/mwi_labyrinth_engine.wasm"
);
const PLANNER_WORKER = path.join(PLANNER_ROOT, "src/labyrinth-v2/labyrinth-worker.js");

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function buildCompactData(engineMod) {
  const { LAB_META, NUMERIC_STAT_NAMES, EQUIPMENT_COMBAT_STATS, MONSTER_OPTIONAL_STATS } = engineMod;
  for (const requiredStat of ["tenacity", "abilityHaste"]) {
    if (!MONSTER_OPTIONAL_STATS.includes(requiredStat)) {
      throw new Error(`规划助手 MONSTER_OPTIONAL_STATS 缺少必需字段：${requiredStat}`);
    }
  }
  const dataDir = path.join(PLANNER_ROOT, "data");
  const allItems = JSON.parse(fs.readFileSync(path.join(dataDir, "items.json"), "utf8"));
  const equipmentItems = {};
  for (const [hrid, item] of Object.entries(allItems)) {
    if (item && item.equipmentDetail) {
      equipmentItems[hrid] = { hrid: item.hrid || hrid, equipmentDetail: item.equipmentDetail };
    }
  }
  const abilities = JSON.parse(fs.readFileSync(path.join(dataDir, "abilities.json"), "utf8"));
  const enhancement = JSON.parse(fs.readFileSync(path.join(dataDir, "enhancement.json"), "utf8"));
  const slots = JSON.parse(fs.readFileSync(path.join(dataDir, "slots.json"), "utf8"));
  return {
    fallbackData: {},
    originalMaps: {
      LAB_META,
      ENGINE_STAT_LISTS: {
        NUMERIC_STAT_NAMES: Array.from(NUMERIC_STAT_NAMES),
        EQUIPMENT_COMBAT_STATS: Array.from(EQUIPMENT_COMBAT_STATS),
        MONSTER_OPTIONAL_STATS: Array.from(MONSTER_OPTIONAL_STATS)
      },
      itemDetailMap: equipmentItems,
      abilityDetailMap: abilities,
      combatMonsterDetailMap: LAB_META.LAB_MONSTERS,
      enhancementLevelTotalBonusMultiplierTable: enhancement,
      abilitySlotsLevelRequirementList: slots
    }
  };
}

function runWorkerCases(workerSource, wasmBytes, dataObj, cases) {
  let pendingResolve = null;
  let pendingReject = null;
  const self = {
    postMessage(msg) {
      if (!pendingResolve) return;
      if (msg.type === "ready" || msg.type === "result" || msg.type === "resumeResult") {
        const res = pendingResolve;
        pendingResolve = pendingReject = null;
        res(msg);
      } else if (msg.type === "error") {
        const rej = pendingReject;
        pendingResolve = pendingReject = null;
        rej(new Error(msg.error || "worker error"));
      }
    }
  };
  vm.runInNewContext(workerSource, {
    self,
    WebAssembly,
    TextEncoder,
    TextDecoder,
    structuredClone,
    crypto: webcrypto,
    performance
  });
  const call = (msg) =>
    new Promise((resolve, reject) => {
      pendingResolve = resolve;
      pendingReject = reject;
      Promise.resolve(self.onmessage({ data: msg })).catch(reject);
    });
  return (async () => {
    await call({
      type: "init",
      id: 1,
      wasm: wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
      gameData: dataObj.originalMaps,
      fallbackData: dataObj.fallbackData,
      originalMaps: dataObj.originalMaps
    });
    const out = [];
    for (let i = 0; i < cases.length; i++) {
      const resp = await call({ type: "run", id: i * 2 + 2, params: cases[i].params });
      const resumeResp = await call({
        type: "runResume",
        id: i * 2 + 3,
        params: { ...cases[i].params, resumeState: { elapsedSeconds: 0 } }
      });
      out.push({ run: resp.result, resume: resumeResp.result });
    }
    return out;
  })();
}

async function main() {
  const wasmPath = path.resolve(process.argv[2] || DEFAULT_WASM);
  const wasmBytes = fs.readFileSync(wasmPath);
  const mod = new WebAssembly.Module(wasmBytes);
  const exportNames = WebAssembly.Module.exports(mod).map((e) => e.name);
  for (const required of [
    "alloc",
    "dealloc",
    "has_scene",
    "prepare_scene",
    "evaluate_batch",
    "evaluate_resume",
    "result_ptr",
    "result_len",
    "error_ptr",
    "error_len"
  ]) {
    if (!exportNames.includes(required)) throw new Error(`迷宫 WASM 缺少必需导出：${required}`);
  }
  for (const name of exportNames) {
    if (name.includes("zone")) throw new Error(`迷宫 WASM 不应包含 zone 导出：${name}`);
  }

  const engineMod = await import(pathToFileURL(path.join(PLANNER_ROOT, "src/labyrinth-v2/engine.mjs")).href);
  const policyMod = await import(pathToFileURL(path.join(PLANNER_ROOT, "web/labyrinth-policy.js")).href);
  // Cross-verify shared Wilson-95 lower bound formula matches 迷宫助手 combat-stats.js
  const statsSandbox = {};
  statsSandbox.globalThis = statsSandbox;
  vm.runInNewContext(fs.readFileSync(path.join(ROOT, "src/calculator/combat-stats.js"), "utf8"), statsSandbox);
  const pluginWilsonLower = statsSandbox.MwiLabyrinthCombatStats.wilsonLower;
  for (const [w, n] of [
    [0, 100],
    [20, 100],
    [80, 400],
    [120, 400],
    [208, 400],
    [220, 400],
    [400, 400]
  ]) {
    const a = policyMod.wilsonLower95(w, n);
    const b = pluginWilsonLower(w, n);
    if (Math.abs(a - b) > 1e-12) {
      throw new Error(`Wilson-95 公式不一致 (${w}/${n}): planner=${a} plugin=${b}`);
    }
  }

  if (!fs.existsSync(PLANNER_WORKER)) {
    throw new Error(`找不到规划助手单一真源 Worker：${PLANNER_WORKER}`);
  }
  const workerSource = fs.readFileSync(PLANNER_WORKER, "utf8");
  const dataObj = buildCompactData(engineMod);
  const dataJson = JSON.stringify(dataObj);

  const wasmHash = sha(wasmBytes);
  const workerHash = sha(workerSource);
  const dataHash = sha(dataJson);

  const wasmGzB64 = gzipSync(wasmBytes, { level: 9, mtime: 0 }).toString("base64");
  const workerGzB64 = gzipSync(workerSource, { level: 9, mtime: 0 }).toString("base64");
  const dataGzB64 = gzipSync(dataJson, { level: 9, mtime: 0 }).toString("base64");

  const engineTag = `mwi-labyrinth-unified:v2+wasm:${wasmHash.slice(0, 12)}`;
  const code = [
    `ctx.MWISIM_ENGINE_TAG = ${JSON.stringify(engineTag)};`,
    `ctx.MWISIM_WASM_SHA256 = ${JSON.stringify(wasmHash)};`,
    `ctx.MWISIM_WORKER_GZ_BASE64 = ${JSON.stringify(workerGzB64)};`,
    `ctx.MWISIM_WASM_GZ_BASE64 = ${JSON.stringify(wasmGzB64)};`,
    `ctx.MWISIM_DATA_GZ_BASE64 = ${JSON.stringify(dataGzB64)};`
  ].join("\n    ");

  const target = path.join(ROOT, "src/calculator/combat-engine.js");
  const current = fs.readFileSync(target, "utf8");
  const marker = /\/\/ BEGIN PINNED COMBAT ASSETS[\s\S]*?\/\/ END PINNED COMBAT ASSETS/;
  if (!marker.test(current)) throw new Error("目标文件缺少资源标记");
  fs.writeFileSync(
    target,
    current.replace(marker, `// BEGIN PINNED COMBAT ASSETS\n    ${code}\n    // END PINNED COMBAT ASSETS`)
  );

  // Update references/combat-engine.json
  const refPath = path.join(ROOT, "references/combat-engine.json");
  const manifest = JSON.parse(fs.readFileSync(path.join(PLANNER_ROOT, "runtime/manifest.json"), "utf8"));
  fs.writeFileSync(
    refPath,
    JSON.stringify(
      {
        engine: "mwi-labyrinth-engine",
        upstreamSimulator: "MWI Combat Simulator",
        upstreamVersion: manifest.version || "3.2.2",
        upstreamCommit: manifest.git || "",
        wasmSha256: wasmHash,
        workerSha256: workerHash,
        experienceWorkerSha256: workerHash,
        dataSha256: dataHash,
        authors: ["AmVoidGuy", "shykai", "dakonglong", "wow121", "Yinhr", "柆雨"],
        workerExtension:
          "Unified mwi-labyrinth-engine WASM + mid-fight evaluate_resume + prefix-aligned Mulberry32 seeding (baseSeed=88421001) + exact 7-skill XP."
      },
      null,
      2
    ) + "\n"
  );

  // Regenerate & cross-verify 20 golden reference cases against Planner's native engine!
  const fixturePath = path.join(ROOT, "test/fixtures/combat-engine-reference.json");
  const fixture = JSON.parse(fs.readFileSync(fixturePath, "utf8"));
  const workerResults = await runWorkerCases(workerSource, wasmBytes, dataObj, fixture.cases);

  const plannerEngine = engineMod.createLabyrinthEngine({
    dataDir: path.join(PLANNER_ROOT, "data"),
    forceBackend: "native"
  });
  for (let i = 0; i < fixture.cases.length; i++) {
    const p = fixture.cases[i].params;
    const wRes = workerResults[i].run;
    const wResume = workerResults[i].resume;
    if (
      wResume.trials !== wRes.trials ||
      wResume.successes !== wRes.successes ||
      wResume.failedByDeath !== wRes.failedByDeath ||
      wResume.failedByTimeout !== wRes.failedByTimeout ||
      wResume.totalSpentSeconds !== wRes.totalSpentSeconds ||
      wResume.durationM2SecondsSquared !== wRes.durationM2SecondsSquared ||
      wResume.durationSuccessComomentSeconds !== wRes.durationSuccessComomentSeconds
    ) {
      throw new Error(
        `t=0 resume parity mismatch on case ${i} (${p.monsterHrid}@${p.mazeDifficulty}): run=${JSON.stringify({
          w: wRes.successes,
          d: wRes.failedByDeath,
          t: wRes.failedByTimeout,
          s: wRes.totalSpentSeconds
        })} resume=${JSON.stringify({
          w: wResume.successes,
          d: wResume.failedByDeath,
          t: wResume.failedByTimeout,
          s: wResume.totalSpentSeconds
        })}`
      );
    }
    const dto = p.playerDto;
    const eq = {};
    for (const [k, v] of Object.entries(dto.equipment || {})) {
      if (!v?.hrid) continue;
      const slot = k.replace(/^\/equipment_types\//, "");
      eq[slot === "main_hand" || slot === "two_hand" ? "weapon" : slot] = {
        itemHrid: v.hrid,
        enhancementLevel: v.enhancementLevel || 0
      };
    }
    const abilities = (dto.abilities || []).map((a) =>
      a?.hrid ? { abilityHrid: a.hrid, level: a.level || 1 } : { abilityHrid: "", level: 1 }
    );
    const triggerMap = {};
    for (const a of dto.abilities || []) {
      if (a?.hrid && Array.isArray(a.triggers)) triggerMap[a.hrid] = a.triggers;
    }
    const player = {
      hrid: dto.hrid || "player1",
      levels: {
        stamina: dto.staminaLevel,
        intelligence: dto.intelligenceLevel,
        attack: dto.attackLevel,
        melee: dto.meleeLevel,
        defense: dto.defenseLevel,
        ranged: dto.rangedLevel,
        magic: dto.magicLevel
      },
      equipment: eq,
      abilities,
      triggerMap,
      houseRooms: dto.houseRooms || {},
      guildBuffs: dto.guildBuffs || {},
      achievements: dto.achievements || {}
    };
    const seeds = engineMod.deriveLabyrinthSeeds(p.seed, Math.max(2, p.trials)).subarray(0, p.trials);
    const shopUp = {};
    for (const [key, field] of [
      ["damage", "/buff_uniques/labyrinth_upgrade_combat_damage"],
      ["attack_speed", "/buff_uniques/labyrinth_upgrade_attack_speed"],
      ["cast_speed", "/buff_uniques/labyrinth_upgrade_cast_speed"],
      ["critical_rate", "/buff_uniques/labyrinth_upgrade_critical_rate"],
      ["experience", "/buff_uniques/labyrinth_upgrade_experience"]
    ]) {
      if (dto.labyrinthUpgrades?.[field]) shopUp[key] = dto.labyrinthUpgrades[field];
    }
    const pBatch = plannerEngine.evaluateBatch({
      scene: {
        monsterHrid: p.monsterHrid,
        roomLevel: p.mazeDifficulty,
        player,
        crates: p.mazeCrateItemHrids || [],
        shopUpgrades: shopUp
      },
      candidates: [{ ...player, seeds }]
    });
    let pWins = 0,
      pDeaths = 0,
      pTimeouts = 0,
      pSpent = 0;
    for (let t = 0; t < p.trials; t++) {
      const o = pBatch.outcomes[t];
      const f = pBatch.flags[t];
      const isWin = o === engineMod.OUTCOME.WIN || (f & engineMod.RESULT_FLAG.MUTUAL_KILL) !== 0;
      pSpent += pBatch.durationNs[t] / 1e9;
      if (isWin) pWins++;
      else if (o === engineMod.OUTCOME.DEFEAT) pDeaths++;
      else pTimeouts++;
    }
    if (
      wRes.successes !== pWins ||
      wRes.failedByDeath !== pDeaths ||
      wRes.failedByTimeout !== pTimeouts ||
      Math.abs(wRes.totalSpentSeconds - pSpent) > 1e-9
    ) {
      throw new Error(
        `Parity mismatch on case ${i} (${p.monsterHrid}@${p.mazeDifficulty}): worker=${JSON.stringify({
          w: wRes.successes,
          d: wRes.failedByDeath,
          t: wRes.failedByTimeout,
          s: wRes.totalSpentSeconds
        })} planner=${JSON.stringify({ w: pWins, d: pDeaths, t: pTimeouts, s: pSpent })}`
      );
    }
    fixture.cases[i].expected = {
      trials: wRes.trials,
      successes: wRes.successes,
      failedByDeath: wRes.failedByDeath,
      failedByTimeout: wRes.failedByTimeout,
      totalSpentSeconds: wRes.totalSpentSeconds
    };
  }
  fixture.engine = "mwi-labyrinth-engine";
  fixture.commit = manifest.git || "";
  fixture.wasmSha256 = wasmHash;
  fs.writeFileSync(fixturePath, JSON.stringify(fixture, null, 2) + "\n");

  console.log(
    `Synced unified labyrinth engine! wasm=${wasmHash.slice(0, 12)} (b64=${wasmGzB64.length}) worker=${workerHash.slice(0, 12)} (b64=${workerGzB64.length}) data=${dataHash.slice(0, 12)} (b64=${dataGzB64.length}) totalB64=${wasmGzB64.length + workerGzB64.length + dataGzB64.length}`
  );
  console.log(
    `All ${fixture.cases.length}/${fixture.cases.length} reference cases verified 0-diff (evaluate_batch & t=0 evaluate_resume) against Planner native engine!`
  );
}

main().catch((err) => {
  console.error(err?.stack || err?.message || err);
  process.exit(1);
});
