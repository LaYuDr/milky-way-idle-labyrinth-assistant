import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { createHash, webcrypto } from "node:crypto";
import { gzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { ROOT } from "./project.mjs";

const PLANNER_ROOT = path.resolve(process.env.MWI_PLANNER_DIR || path.resolve(ROOT, "../规划助手"));
const DEFAULT_WASM = path.join(
  PLANNER_ROOT,
  "rust/mwi-labyrinth-engine/target/lab-only/wasm32-unknown-unknown/release/mwi_labyrinth_engine.wasm"
);
const LOCAL_WORKER = path.join(ROOT, "tools/labyrinth-worker.js");
const PLANNER_WORKER = path.join(PLANNER_ROOT, "src/labyrinth-v2/labyrinth-worker.js");

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function buildCompactData(engineMod, testServerMod) {
  const { LAB_META, NUMERIC_STAT_NAMES, EQUIPMENT_COMBAT_STATS, MONSTER_OPTIONAL_STATS } = engineMod;
  const { TEST_STAT_NAMES, resolveTestServerDataDir } = testServerMod;
  for (const requiredStat of ["tenacity", "abilityHaste"]) {
    if (!MONSTER_OPTIONAL_STATS.includes(requiredStat)) {
      throw new Error(`规划助手 MONSTER_OPTIONAL_STATS 缺少必需字段：${requiredStat}`);
    }
  }
  const testDataDir = resolveTestServerDataDir(PLANNER_ROOT);
  const allItems = readJson(path.join(testDataDir, "items.json"));
  const equipmentItems = {};
  for (const [hrid, item] of Object.entries(allItems)) {
    if (item && item.equipmentDetail) {
      equipmentItems[hrid] = { hrid: item.hrid || hrid, equipmentDetail: item.equipmentDetail };
    }
  }
  const abilities = readJson(path.join(testDataDir, "abilities.json"));
  const enhancement = readJson(path.join(testDataDir, "enhancement.json"));
  const slots = readJson(path.join(testDataDir, "slots.json"));
  const zoneMeta = readJson(path.join(testDataDir, "zone-meta.json"));
  const talismanInfoRaw = zoneMeta.talismanInfo || readJson(path.join(testDataDir, "talisman-info.json"));
  const talismanInfo = {
    maxGrade: Number(talismanInfoRaw.maxGrade || 6),
    maxModifierCount: Number(talismanInfoRaw.maxModifierCount || 4),
    maxSlotCount: Number(talismanInfoRaw.maxSlotCount || 3)
  };
  const talismanModifierDetailMap =
    zoneMeta.talismanModifierDetailMap || readJson(path.join(testDataDir, "talisman-modifiers.json"));
  const triggerConditions = zoneMeta.triggerConditions || readJson(path.join(testDataDir, "trigger-conditions.json"));

  const testMonsters = zoneMeta.monsters || readJson(path.join(testDataDir, "monsters.json"));
  const labMonsters = {};
  for (const hrid of Object.keys(LAB_META.LAB_MONSTERS)) {
    if (!testMonsters[hrid]) {
      throw new Error(`测试服数据缺少迷宫怪物：${hrid}`);
    }
    labMonsters[hrid] = testMonsters[hrid];
  }
  const updatedLabMeta = {
    ...LAB_META,
    LAB_MONSTERS: labMonsters
  };

  // src/engine/combat-assets.js 仅内嵌 4 张引擎专有元表；与游戏 initClientData 重复的完整字典另存测试夹具
  const embeddedData = {
    fallbackData: {},
    originalMaps: {
      LAB_META: updatedLabMeta,
      ENGINE_STAT_LISTS: {
        NUMERIC_STAT_NAMES: Array.from(NUMERIC_STAT_NAMES),
        TEST_STAT_NAMES: Array.from(TEST_STAT_NAMES),
        EQUIPMENT_COMBAT_STATS: Array.from(EQUIPMENT_COMBAT_STATS),
        MONSTER_OPTIONAL_STATS: Array.from(MONSTER_OPTIONAL_STATS)
      },
      talismanInfo,
      triggerConditions
    }
  };

  const gameDataFixture = {
    testRules: true,
    itemDetailMap: equipmentItems,
    abilityDetailMap: abilities,
    combatMonsterDetailMap: labMonsters,
    talismanInfo,
    talismanModifierDetailMap,
    combatTriggerConditionDetailMap: triggerConditions,
    enhancementLevelTotalBonusMultiplierTable: enhancement,
    abilitySlotsLevelRequirementList: slots
  };

  return { embeddedData, gameDataFixture };
}

function buildLiveInitMaps(engineMod) {
  const dataDir = path.join(PLANNER_ROOT, "data");
  const allItems = readJson(path.join(dataDir, "items.json"));
  const equipmentItems = {};
  for (const [hrid, item] of Object.entries(allItems)) {
    if (item && item.equipmentDetail) {
      equipmentItems[hrid] = { hrid: item.hrid || hrid, equipmentDetail: item.equipmentDetail };
    }
  }
  const zoneMetaPath = path.join(dataDir, "zone-meta.json");
  const zoneMeta = fs.existsSync(zoneMetaPath) ? readJson(zoneMetaPath) : null;
  const monstersPath = path.join(dataDir, "monsters.json");
  const allMonsters = zoneMeta?.monsters || (fs.existsSync(monstersPath) ? readJson(monstersPath) : null);
  const labMonsters = {};
  for (const hrid of Object.keys(engineMod.LAB_META.LAB_MONSTERS)) {
    labMonsters[hrid] = allMonsters?.[hrid] || engineMod.LAB_META.LAB_MONSTERS[hrid];
  }
  const talismanInfoPath = path.join(dataDir, "talisman-info.json");
  const talismanInfoRaw =
    zoneMeta?.talismanInfo || (fs.existsSync(talismanInfoPath) ? readJson(talismanInfoPath) : null);
  const talismanModPath = path.join(dataDir, "talisman-modifiers.json");
  const talismanModifierDetailMap =
    zoneMeta?.talismanModifierDetailMap || (fs.existsSync(talismanModPath) ? readJson(talismanModPath) : null);
  const trigPath = path.join(dataDir, "trigger-conditions.json");
  const triggerConditions = zoneMeta?.triggerConditions || (fs.existsSync(trigPath) ? readJson(trigPath) : null);

  return {
    itemDetailMap: equipmentItems,
    abilityDetailMap: readJson(path.join(dataDir, "abilities.json")),
    combatMonsterDetailMap: labMonsters,
    enhancementLevelTotalBonusMultiplierTable: readJson(path.join(dataDir, "enhancement.json")),
    abilitySlotsLevelRequirementList: readJson(path.join(dataDir, "slots.json")),
    ...(talismanInfoRaw
      ? {
          talismanInfo: {
            maxGrade: Number(talismanInfoRaw.maxGrade || 6),
            maxModifierCount: Number(talismanInfoRaw.maxModifierCount || 4),
            maxSlotCount: Number(talismanInfoRaw.maxSlotCount || 3)
          }
        }
      : {}),
    ...(talismanModifierDetailMap ? { talismanModifierDetailMap } : {}),
    ...(triggerConditions ? { triggerConditions } : {})
  };
}

function runWorkerCases(workerSource, wasmBytes, gameData, originalMaps, cases) {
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
    const ready = await call({
      type: "init",
      id: 1,
      wasm: wasmBytes.buffer.slice(wasmBytes.byteOffset, wasmBytes.byteOffset + wasmBytes.byteLength),
      gameData,
      fallbackData: {},
      originalMaps
    });
    const out = [];
    for (let i = 0; i < cases.length; i++) {
      const resp = await call({ type: "run", id: i * 2 + 2, params: cases[i].params });
      const resumeResp = await call({
        type: "runResume",
        id: i * 2 + 3,
        params: { ...cases[i].params, resumeState: { elapsedSeconds: 0 } }
      });
      out.push({ run: resp.result, resume: resumeResp.result, ready });
    }
    return out;
  })();
}

function verifyAgainstNativeEngine(engineMod, plannerEngine, cases, workerResults, label) {
  for (let i = 0; i < cases.length; i++) {
    const p = cases[i].params;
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
        `[${label}] t=0 resume parity mismatch on case ${i} (${p.monsterHrid}@${p.mazeDifficulty}): run=${JSON.stringify(
          {
            w: wRes.successes,
            d: wRes.failedByDeath,
            t: wRes.failedByTimeout,
            s: wRes.totalSpentSeconds
          }
        )} resume=${JSON.stringify({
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
      achievements: dto.achievements || {},
      ...(Array.isArray(dto.slottedTalismans) && dto.slottedTalismans.length
        ? { slottedTalismans: dto.slottedTalismans }
        : {})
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
        `[${label}] Parity mismatch on case ${i} (${p.monsterHrid}@${p.mazeDifficulty}): worker=${JSON.stringify({
          w: wRes.successes,
          d: wRes.failedByDeath,
          t: wRes.failedByTimeout,
          s: wRes.totalSpentSeconds
        })} planner=${JSON.stringify({ w: pWins, d: pDeaths, t: pTimeouts, s: pSpent })}`
      );
    }
  }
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
  const testServerMod = await import(pathToFileURL(path.join(PLANNER_ROOT, "src/test-server-data.mjs")).href);
  const policyMod = await import(pathToFileURL(path.join(PLANNER_ROOT, "web/labyrinth-policy.js")).href);
  // Cross-verify shared Wilson-95 lower bound formula matches 迷宫助手 src/engine/combat-stats.js
  const { wilsonLower: pluginWilsonLower } = await import(
    pathToFileURL(path.join(ROOT, "src/engine/combat-stats.js")).href
  );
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

  const isCompleteWorker = (filePath) => {
    if (!fs.existsSync(filePath)) return false;
    const src = fs.readFileSync(filePath, "utf8");
    return src.includes("LAB_OPT_TEST_STATS") && src.includes("talismanModifierDetailMap");
  };
  const workerPath = isCompleteWorker(PLANNER_WORKER)
    ? PLANNER_WORKER
    : fs.existsSync(LOCAL_WORKER)
      ? LOCAL_WORKER
      : PLANNER_WORKER;
  if (!fs.existsSync(workerPath)) {
    throw new Error(`找不到统一战斗 Worker：${workerPath}`);
  }
  const workerSource = fs.readFileSync(workerPath, "utf8");
  if (workerPath === PLANNER_WORKER) {
    fs.writeFileSync(LOCAL_WORKER, workerSource);
  }
  const { embeddedData, gameDataFixture } = buildCompactData(engineMod, testServerMod);
  const dataJson = JSON.stringify(embeddedData);

  const wasmHash = sha(wasmBytes);
  const workerHash = sha(workerSource);
  const dataHash = sha(dataJson);

  const wasmGzB64 = gzipSync(wasmBytes, { level: 9, mtime: 0 }).toString("base64");
  const workerGzB64 = gzipSync(workerSource, { level: 9, mtime: 0 }).toString("base64");
  const dataGzB64 = gzipSync(dataJson, { level: 9, mtime: 0 }).toString("base64");

  const engineTag = `mwi-labyrinth-unified:v3-test+wasm:${wasmHash.slice(0, 12)}`;
  const assetsTarget = path.join(ROOT, "src/engine/combat-assets.js");
  const assetsSource = [
    "// 内置统一战斗模拟引擎固定资产（WASM + Worker + 仅引擎专有元表；与游戏 initClientData 重复的目录已剥离）",
    "// Engine authors & licenses: docs/THIRD_PARTY.md",
    "",
    `export const MWISIM_ENGINE_TAG = ${JSON.stringify(engineTag)};`,
    `export const MWISIM_WASM_SHA256 = ${JSON.stringify(wasmHash)};`,
    `export const MWISIM_WORKER_GZ_BASE64 = ${JSON.stringify(workerGzB64)};`,
    `export const MWISIM_WASM_GZ_BASE64 = ${JSON.stringify(wasmGzB64)};`,
    `export const MWISIM_DATA_GZ_BASE64 = ${JSON.stringify(dataGzB64)};`,
    ""
  ].join("\n");
  fs.writeFileSync(assetsTarget, assetsSource);

  const gameDataFixturePath = path.join(ROOT, "test/fixtures/combat-game-data.json");
  fs.writeFileSync(gameDataFixturePath, JSON.stringify(gameDataFixture));

  // Update references/combat-engine.json
  const refPath = path.join(ROOT, "references/combat-engine.json");
  const manifest = readJson(path.join(PLANNER_ROOT, "runtime/manifest.json"));
  fs.writeFileSync(
    refPath,
    JSON.stringify(
      {
        engine: "mwi-labyrinth-engine",
        upstreamSimulator: "MWI Combat Simulator",
        upstreamVersion: manifest.version || "3.2.2",
        upstreamCommit: manifest.git || "",
        dataProfile: "test-server",
        wasmSha256: wasmHash,
        workerSha256: workerHash,
        experienceWorkerSha256: workerHash,
        dataSha256: dataHash,
        authors: ["AmVoidGuy", "shykai", "dakonglong", "wow121", "Yinhr", "柆雨"],
        workerExtension:
          "Unified mwi-labyrinth-engine WASM + test-server rules (belt, combat talismans, overallResistance, shield_bash/provoke, updated monsters/items) + live-server fallback + mid-fight evaluate_resume + prefix-aligned Mulberry32 seeding (baseSeed=88421001) + exact 7-skill XP."
      },
      null,
      2
    ) + "\n"
  );

  // Regenerate & cross-verify 20 golden reference cases against Planner's test-server native engine!
  const fixturePath = path.join(ROOT, "test/fixtures/combat-engine-reference.json");
  const fixture = readJson(fixturePath);
  const testWorkerResults = await runWorkerCases(
    workerSource,
    wasmBytes,
    gameDataFixture,
    embeddedData.originalMaps,
    fixture.cases
  );
  if (testWorkerResults[0]?.ready?.capabilities?.testRules !== true) {
    throw new Error("测试服静态数据初始化未激活 testRules");
  }
  const testPlannerEngine = engineMod.createLabyrinthEngine({
    dataDir: testServerMod.resolveTestServerDataDir(PLANNER_ROOT),
    forceBackend: "native"
  });
  verifyAgainstNativeEngine(engineMod, testPlannerEngine, fixture.cases, testWorkerResults, "test-server");

  // Also verify belt + talismans + shield_bash + mimic/siren test-server cases against Planner native engine
  const extraTestCases = [
    {
      params: {
        monsterHrid: "/monsters/mimic",
        mazeDifficulty: 120,
        trials: 30,
        seed: 88421001,
        mazeCrateItemHrids: ["/items/expert_coffee_crate", "/items/expert_food_crate"],
        playerDto: {
          hrid: "player1",
          staminaLevel: 120,
          intelligenceLevel: 120,
          attackLevel: 120,
          meleeLevel: 120,
          defenseLevel: 120,
          rangedLevel: 120,
          magicLevel: 120,
          equipment: {
            "/equipment_types/main_hand": { hrid: "/items/taurus_slasher_refined", enhancementLevel: 10 },
            "/equipment_types/off_hand": { hrid: "/items/orions_shield_refined", enhancementLevel: 10 },
            "/equipment_types/hands": { hrid: "/items/gemini_gloves_refined", enhancementLevel: 10 },
            "/equipment_types/belt": { hrid: "/items/orions_belt_refined", enhancementLevel: 12 },
            "/equipment_types/pouch": { hrid: "/items/guzzling_pouch", enhancementLevel: 10 }
          },
          abilities: [
            { hrid: "/abilities/fierce_aura", level: 50 },
            { hrid: "/abilities/shield_bash", level: 50 },
            { hrid: "/abilities/provoke", level: 50 },
            { hrid: "/abilities/cleave", level: 50 },
            { hrid: "/abilities/heal", level: 50 }
          ],
          slottedTalismans: [
            {
              slotIndex: 1,
              talismanTypeHrid: "/talisman_types/combat",
              modifiers: [
                { hrid: "/talisman_modifiers/echo", grade: 6 },
                { hrid: "/talisman_modifiers/critical_rate", grade: 6 },
                { hrid: "/talisman_modifiers/critical_rate", grade: 4 },
                { hrid: "/talisman_modifiers/physical_amplify", grade: 6 }
              ]
            },
            {
              slotIndex: 2,
              talismanTypeHrid: "/talisman_types/combat",
              modifiers: [
                { hrid: "/talisman_modifiers/echo", grade: 4 },
                { hrid: "/talisman_modifiers/smite", grade: 6 },
                { hrid: "/talisman_modifiers/finisher", grade: 5 }
              ]
            }
          ],
          houseRooms: {},
          guildBuffs: {},
          achievements: {},
          labyrinthUpgrades: {}
        }
      }
    }
  ];
  const extraResults = await runWorkerCases(
    workerSource,
    wasmBytes,
    gameDataFixture,
    embeddedData.originalMaps,
    extraTestCases
  );
  verifyAgainstNativeEngine(engineMod, testPlannerEngine, extraTestCases, extraResults, "test-server-talisman");

  // Cross-verify live-server data (规划助手/data/ now runs live v1.20261223.0 with testRules === true)
  const liveMaps = buildLiveInitMaps(engineMod);
  const liveWorkerResults = await runWorkerCases(
    workerSource,
    wasmBytes,
    liveMaps,
    embeddedData.originalMaps,
    fixture.cases
  );
  if (liveWorkerResults[0]?.ready?.capabilities?.testRules !== true) {
    throw new Error("正式服静态数据初始化未激活 testRules");
  }
  const livePlannerEngine = engineMod.createLabyrinthEngine({
    dataDir: path.join(PLANNER_ROOT, "data"),
    forceBackend: "native"
  });
  verifyAgainstNativeEngine(engineMod, livePlannerEngine, fixture.cases, liveWorkerResults, "live-v1");

  for (let i = 0; i < fixture.cases.length; i++) {
    const wRes = testWorkerResults[i].run;
    fixture.cases[i].expected = {
      trials: wRes.trials,
      successes: wRes.successes,
      failedByDeath: wRes.failedByDeath,
      failedByTimeout: wRes.failedByTimeout,
      totalSpentSeconds: wRes.totalSpentSeconds
    };
  }
  fixture.engine = "mwi-labyrinth-engine";
  fixture.dataProfile = "test-server";
  fixture.commit = manifest.git || "";
  fixture.wasmSha256 = wasmHash;
  fs.writeFileSync(fixturePath, JSON.stringify(fixture, null, 2) + "\n");

  const prettierBin = path.join(ROOT, "node_modules/.bin/prettier");
  if (fs.existsSync(prettierBin)) {
    const prettierTargets = [assetsTarget, fixturePath];
    if (fs.existsSync(LOCAL_WORKER)) prettierTargets.unshift(LOCAL_WORKER);
    execFileSync(prettierBin, ["--write", ...prettierTargets], { cwd: ROOT, stdio: "ignore" });
  }

  console.log(
    `Synced unified test-server labyrinth engine! wasm=${wasmHash.slice(0, 12)} (b64=${wasmGzB64.length}) worker=${workerHash.slice(0, 12)} (b64=${workerGzB64.length}) data=${dataHash.slice(0, 12)} (b64=${dataGzB64.length}) totalB64=${wasmGzB64.length + workerGzB64.length + dataGzB64.length}`
  );
  console.log(
    `All ${fixture.cases.length}/${fixture.cases.length} reference cases verified 0-diff in BOTH test-server (incl. belt/talisman/shield_bash) & live-v1 modes!`
  );
}

main().catch((err) => {
  console.error(err?.stack || err?.message || err);
  process.exit(1);
});
