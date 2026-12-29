// 统一 1..300+ 等级战斗曲线引擎、P0/P1/P2 优先级调度、跨怪流水线后台预计算与悬停 4 项升级收益计算
// P0 并发调度优化：后台多怪预计算通过统一多怪工作队列流水线派发给共享 Worker 池，
// 消除每怪/每阶段串行等待收尾（tail barrier）造成的多核空转，并通过动态块领取消除同级并发跳块。

import {
  COMBAT_MODEL_SIGNATURE,
  DEFAULT_AUTOMATION_COMBAT_SIM_TRIALS,
  DEFAULT_COMBAT_SIM_SEED,
  HOVER_UPGRADE_COMBAT_SIM_TRIALS,
  LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES,
  LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES,
  LABYRINTH_COMBAT_ROOM_TYPE,
  LABYRINTH_SKILLING_ROOM_TYPE,
  ROOM_ENTRY_SECONDS,
  normalizeCombatSimTrials,
  t
} from "../core/config.js";
import { deepCloneJson, finiteNumber, positiveNumber } from "../core/utils.js";
import {
  buildCombatInputSnapshot,
  buildMaxEnhancementByItem,
  createCharacterSnapshot,
  getCombatUpgradeOptions,
  resolveUpgradeLevelsWithStorage
} from "../game/character-snapshot.js";
import {
  DEFAULT_BASE_SEED,
  DEFAULT_BASE_TRIALS,
  DEFAULT_CHUNK_TRIALS,
  DEFAULT_MAX_LEVEL,
  STRIDE,
  buildChunkPlan,
  createCurveBuffer,
  expandCurveBuffer,
  isArrayBuffer,
  mergeIntoLevel,
  readLevel,
  readTrialsAt,
  selectRefinementLevels,
  summarizeCombatExperience,
  toWorkerResult,
  writeLevel
} from "./combat-stats.js";
import { formatEtaText } from "./skilling-solver.js";

export const FULL_PRECISION_STORAGE_KEY = "mwi-labyrinth:calculator:curve-full-precision:v1";

const DEFAULT_BATCH_SIZE = 3;
const BG_BATCH_COOLDOWN_MS = 150;
const BG_FOREGROUND_WAIT_MS = 150;
const NOTIFY_THROTTLE_MS = 250;

function defaultFailureReason(totalFailures, failedByTimeout, failedByDeath) {
  const failures = Math.max(0, Math.floor(finiteNumber(totalFailures, 0)));
  if (failures <= 0) return "";
  const timeoutCount = Math.max(0, Math.floor(finiteNumber(failedByTimeout, 0)));
  const deathCount = Math.max(0, Math.floor(finiteNumber(failedByDeath, 0)));
  return deathCount > timeoutCount ? t("failureDefense") : t("failureDamage");
}

function cloneOutcome(value) {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      /* 回退安全 JSON 克隆 */
    }
  }
  return deepCloneJson(value);
}

function countCompletedLevels(view, maxLevel, minimum = DEFAULT_BASE_TRIALS) {
  let count = 0;
  for (let lv = 1; lv <= maxLevel; lv += 1) {
    if (readTrialsAt(view, lv) >= minimum) count += 1;
  }
  return count;
}

function seededProfile(profile, seed) {
  const defaultSeed = DEFAULT_COMBAT_SIM_SEED ?? DEFAULT_BASE_SEED;
  if (!profile || seed === undefined || seed === null || seed === defaultSeed) return profile;
  return { ...profile, curveKey: `${profile.curveKey}:seed=${seed}` };
}

function curveCovers(entry, hi, baseN, targetN, fullPrecision, lo = 1) {
  if (!entry?.view) return false;
  for (let lv = lo; lv <= hi; lv += 1) {
    if (readTrialsAt(entry.view, lv) < baseN) return false;
  }
  if (targetN > baseN) {
    const missing = selectRefinementLevels(entry.view, hi, targetN, {
      minLevel: lo,
      forceFull: Boolean(fullPrecision)
    });
    if (missing.length > 0) return false;
  }
  return true;
}

function rewriteHoverRoomKey(outcome, roomKey) {
  if (!outcome?.baseResult || !roomKey) return outcome;
  const base = outcome.baseResult;
  if (base.combatMeta && typeof base.combatMeta === "object") {
    base.combatMeta.roomKey = roomKey;
  }
  if (base.combatInputSnapshot && typeof base.combatInputSnapshot === "object") {
    base.combatInputSnapshot.roomKey = roomKey;
  }
  if (base.combatPreview?.combatInputSnapshot && typeof base.combatPreview.combatInputSnapshot === "object") {
    base.combatPreview.combatInputSnapshot.roomKey = roomKey;
  }
  return outcome;
}

function isExtremeBaseStats(stats) {
  return Boolean(
    stats && stats.trials >= DEFAULT_BASE_TRIALS && (stats.successes === 0 || stats.successes === stats.trials)
  );
}

export function createCurveEngine({
  workerPool,
  skillingSolver = null,
  curveStore = null,
  fingerprintTracker = null,
  stateReader = null,
  storage = null,
  win = globalThis.window || globalThis,
  doc = globalThis.document || null,
  getIdentity = null,
  getTargetTrials = null,
  isSurfaceActive = null,
  isPausedByLiveCombat = null,
  cooldownMs = BG_BATCH_COOLDOWN_MS,
  formatFailureReason = defaultFailureReason,
  formatEta = formatEtaText
} = {}) {
  const combatCurves = new Map();
  const hydratingCurves = new Map();
  const inFlightLevels = new Map();
  const upgradeImpactCache = new Map();
  const upgradeInFlight = new Map();
  const curveListeners = new Set();

  let destroyed = false;
  let backgroundRunId = 0;
  let backgroundRunning = false;
  let backgroundPaused = false;
  let userPausedBackground = false;
  let liveCombatPaused = false;
  let lastScheduledState = null;
  let lastScheduledOptions = null;
  let activeBackgroundSignature = "";
  let lastNotifyAt = 0;
  let pendingNotifyTimer = null;
  let backgroundProgress = {
    readyMonsters: 0,
    totalMonsters: 10,
    refinedMonsters: 0,
    currentMonster: "",
    stage: "idle",
    scope: "floor"
  };

  const defaultCooldownMs = Math.max(0, Math.floor(finiteNumber(cooldownMs, BG_BATCH_COOLDOWN_MS)));
  const checkLiveCombatPaused = () => liveCombatPaused || Boolean(isPausedByLiveCombat?.());
  const scheduleTimer = (fn, ms) =>
    typeof win?.setTimeout === "function" ? win.setTimeout(fn, ms) : setTimeout(fn, ms);
  const cancelTimer = (id) => {
    if (typeof win?.clearTimeout === "function") win.clearTimeout(id);
    else clearTimeout(id);
  };

  const resolveIdentity = (state = null) => {
    if (typeof getIdentity === "function") return String(getIdentity(state) || "");
    const target = state || stateReader?.getGameState?.() || null;
    return String(target?.character?.id ?? target?.characterId ?? "");
  };

  const checkSurfaceActive = () => {
    if (typeof isSurfaceActive === "function") return Boolean(isSurfaceActive());
    if (!doc || doc.hidden) return false;
    return Boolean(
      doc.querySelector?.('[class*="LabyrinthPanel_roomGrid"], [class*="LabyrinthPanel_automationTable"]')
    );
  };

  const sleepMs = (ms) =>
    new Promise((resolve) => {
      if (typeof win?.setTimeout === "function") win.setTimeout(resolve, ms);
      else setTimeout(resolve, ms);
    });

  const onPageHide = () => {
    void curveStore?.flush?.();
  };
  const onVisibilityChange = () => {
    if (doc?.hidden) void curveStore?.flush?.();
  };
  win?.addEventListener?.("pagehide", onPageHide);
  doc?.addEventListener?.("visibilitychange", onVisibilityChange);

  function getPrecomputeStatus() {
    return {
      running: backgroundRunning,
      paused: backgroundPaused,
      userPaused: userPausedBackground,
      liveCombatPaused: checkLiveCombatPaused(),
      ...backgroundProgress
    };
  }

  function emitCurveListeners() {
    lastNotifyAt = Date.now();
    const snapshot = getPrecomputeStatus();
    for (const listener of curveListeners) {
      try {
        listener(snapshot);
      } catch {
        /* 监听异常不可中断引擎 */
      }
    }
  }

  function notifyCurveListeners(force = false) {
    if (destroyed || curveListeners.size === 0) return;
    if (force) {
      if (pendingNotifyTimer !== null) {
        cancelTimer(pendingNotifyTimer);
        pendingNotifyTimer = null;
      }
      emitCurveListeners();
      return;
    }
    const elapsed = Date.now() - lastNotifyAt;
    if (elapsed >= NOTIFY_THROTTLE_MS) {
      if (pendingNotifyTimer !== null) {
        cancelTimer(pendingNotifyTimer);
        pendingNotifyTimer = null;
      }
      emitCurveListeners();
      return;
    }
    if (pendingNotifyTimer === null) {
      pendingNotifyTimer = scheduleTimer(() => {
        pendingNotifyTimer = null;
        if (!destroyed && curveListeners.size > 0) emitCurveListeners();
      }, NOTIFY_THROTTLE_MS - elapsed);
      if (typeof pendingNotifyTimer?.unref === "function") pendingNotifyTimer.unref();
    }
  }

  function onStatusChange(listener) {
    if (typeof listener !== "function") return () => {};
    curveListeners.add(listener);
    return () => curveListeners.delete(listener);
  }

  function getFullPrecisionSetting() {
    try {
      return storage?.getItem?.(FULL_PRECISION_STORAGE_KEY) === "true";
    } catch {
      return false;
    }
  }

  function setFullPrecisionSetting(enabled) {
    const value = Boolean(enabled);
    try {
      storage?.setItem?.(FULL_PRECISION_STORAGE_KEY, String(value));
    } catch {
      /* 存储不可用时保持运行态生效 */
    }
    if (value) {
      for (const entry of combatCurves.values()) {
        if (!entry.fullPrecision) entry.refinedComplete = false;
      }
    }
    notifyCurveListeners(true);
    return value;
  }

  async function acquireLevelLocks(entryKey, levels) {
    const unique = [...new Set(levels)].sort((a, b) => a - b);
    while (unique.some((lv) => inFlightLevels.has(`${entryKey}:${lv}`))) {
      const blocker = unique.find((lv) => inFlightLevels.has(`${entryKey}:${lv}`));
      await inFlightLevels.get(`${entryKey}:${blocker}`);
      if (destroyed) return null;
    }
    let releaseGate;
    const gate = new Promise((resolve) => {
      releaseGate = resolve;
    });
    for (const lv of unique) inFlightLevels.set(`${entryKey}:${lv}`, gate);
    return () => {
      for (const lv of unique) {
        if (inFlightLevels.get(`${entryKey}:${lv}`) === gate) inFlightLevels.delete(`${entryKey}:${lv}`);
      }
      releaseGate();
    };
  }

  function createCurveEntry(profile, maxLevel = DEFAULT_MAX_LEVEL, buffer = null) {
    const levels = Math.max(DEFAULT_MAX_LEVEL, Math.floor(finiteNumber(maxLevel, DEFAULT_MAX_LEVEL)));
    const rawBuffer = isArrayBuffer(buffer) ? buffer : createCurveBuffer(levels);
    const view = new Float64Array(rawBuffer);
    const actualMaxLevel = Math.floor(view.length / STRIDE);
    return {
      key: profile.curveKey,
      characterId: profile.characterId,
      monsterHrid: profile.monsterHrid,
      profileHash: profile.profileHash,
      engineSignature: profile.engineSignature,
      gameDataHash: profile.gameDataHash,
      maxLevel: actualMaxLevel,
      baseTrials: DEFAULT_BASE_TRIALS,
      targetTrials: 0,
      completedLevels: countCompletedLevels(view, actualMaxLevel),
      refinedComplete: false,
      fullPrecision: false,
      hydrated: false,
      updatedAt: Date.now(),
      buffer: rawBuffer,
      view
    };
  }

  function ensureCurveCapacity(entry, requiredLevel) {
    const needed = Math.max(1, Math.floor(finiteNumber(requiredLevel, DEFAULT_MAX_LEVEL)));
    if (needed <= entry.maxLevel) return entry;
    const nextMax = Math.ceil(needed / 50) * 50;
    const expanded = expandCurveBuffer(entry.buffer, nextMax);
    entry.buffer = expanded;
    entry.view = new Float64Array(expanded);
    entry.maxLevel = nextMax;
    entry.refinedComplete = false;
    return entry;
  }

  function rememberCombatCurve(entry) {
    if (!entry?.key) return entry;
    combatCurves.delete(entry.key);
    combatCurves.set(entry.key, entry);
    if (combatCurves.size > 48) {
      combatCurves.delete(combatCurves.keys().next().value);
    }
    return entry;
  }

  function persistCurveEntry(entry, { throttleMs = 0 } = {}) {
    if (!entry?.key) return;
    if (!curveStore || !entry.characterId) return;
    const now = Date.now();
    if (throttleMs > 0 && entry._lastPersistAt && now - entry._lastPersistAt < throttleMs) return;
    entry._lastPersistAt = now;
    entry.updatedAt = now;
    curveStore.schedulePut(entry.key, {
      characterId: entry.characterId,
      monsterHrid: entry.monsterHrid,
      profileHash: entry.profileHash,
      engineSignature: entry.engineSignature,
      gameDataHash: entry.gameDataHash,
      maxLevel: entry.maxLevel,
      baseTrials: entry.baseTrials,
      targetTrials: entry.targetTrials,
      completedLevels: entry.completedLevels,
      refinedComplete: entry.refinedComplete,
      fullPrecision: entry.fullPrecision,
      updatedAt: entry.updatedAt,
      buffer: entry.buffer
    });
  }

  function getCombatCurveSync(profile) {
    if (!profile?.curveKey) return null;
    const entry = combatCurves.get(profile.curveKey);
    if (!entry) return null;
    if (entry.engineSignature !== profile.engineSignature || entry.gameDataHash !== profile.gameDataHash) {
      combatCurves.delete(profile.curveKey);
      return null;
    }
    rememberCombatCurve(entry);
    return entry;
  }

  async function hydrateCombatCurve(profile, minMaxLevel = DEFAULT_MAX_LEVEL) {
    if (!profile?.curveKey) {
      const transientKey = `transient:${profile?.monsterHrid || ""}:${profile?.profileHash || ""}`;
      const existing = combatCurves.get(transientKey);
      if (existing) return ensureCurveCapacity(existing, minMaxLevel);
      const created = createCurveEntry({ ...profile, curveKey: transientKey }, minMaxLevel);
      created.hydrated = true;
      return rememberCombatCurve(created);
    }

    const existing = getCombatCurveSync(profile);
    if (existing?.hydrated) return ensureCurveCapacity(existing, minMaxLevel);
    if (hydratingCurves.has(profile.curveKey)) {
      const loaded = await hydratingCurves.get(profile.curveKey);
      return ensureCurveCapacity(loaded, minMaxLevel);
    }

    const pending = (async () => {
      const entry = existing || rememberCombatCurve(createCurveEntry(profile, minMaxLevel));
      if (curveStore) {
        try {
          const stored = await curveStore.get(profile.curveKey);
          if (
            stored &&
            stored.engineSignature === profile.engineSignature &&
            stored.gameDataHash === profile.gameDataHash &&
            isArrayBuffer(stored.buffer)
          ) {
            ensureCurveCapacity(entry, stored.maxLevel);
            const storedView = new Float64Array(stored.buffer);
            const limit = Math.min(entry.maxLevel, stored.maxLevel);
            for (let lv = 1; lv <= limit; lv += 1) {
              const diskTrials = readTrialsAt(storedView, lv);
              const memTrials = readTrialsAt(entry.view, lv);
              if (diskTrials > memTrials) {
                writeLevel(entry.view, lv, readLevel(storedView, lv));
              }
            }
            entry.completedLevels = countCompletedLevels(entry.view, entry.maxLevel);
            entry.targetTrials = Math.max(entry.targetTrials, stored.targetTrials || 0);
            entry.fullPrecision = Boolean(stored.fullPrecision);
            entry.refinedComplete = Boolean(stored.refinedComplete && entry.maxLevel <= stored.maxLevel);
          }
        } catch {
          /* 持久化异常自动退化为内存曲线 */
        }
      }
      entry.hydrated = true;
      return ensureCurveCapacity(entry, minMaxLevel);
    })().finally(() => {
      if (hydratingCurves.get(profile.curveKey) === pending) {
        hydratingCurves.delete(profile.curveKey);
      }
    });

    hydratingCurves.set(profile.curveKey, pending);
    return pending;
  }

  function buildCombatResultFromCurveStats(stats, profile, room, roomKey = "", extraMeta = {}) {
    if (!stats || !profile) return null;
    const workerResult = toWorkerResult(stats, { entrySeconds: ROOM_ENTRY_SECONDS });
    if (!workerResult) return null;
    const roomLevel = Math.max(1, Math.floor(positiveNumber(room?.recommendedLevel, 1)));
    const combatExperience = summarizeCombatExperience(workerResult, ROOM_ENTRY_SECONDS);
    const executedTrials = workerResult.trials;
    const successes = workerResult.successes;
    const totalSpentSeconds = workerResult.totalSpentSeconds;
    const minElapsedSeconds = workerResult.minElapsedSeconds;
    const maxElapsedSeconds = workerResult.maxElapsedSeconds;
    const failedByTimeout = workerResult.failedByTimeout;
    const failedByDeath = workerResult.failedByDeath;
    const totalFailures = Math.max(0, executedTrials - successes);
    const clearChance = workerResult.clearChance;
    const expectedSecondsPerClear = workerResult.expectedSecondsPerClear;
    const failureReason = clearChance < 1 ? formatFailureReason(totalFailures, failedByTimeout, failedByDeath) : "";
    const inputSnapshot = buildCombatInputSnapshot(profile.playerData, room);
    if (inputSnapshot) inputSnapshot.roomKey = String(roomKey || "");
    const loadoutInfo = profile.playerData.loadoutInfo;
    const combatCrate = profile.combatCrate;
    const guildCombatShrineLevels = profile.guildCombatShrineLevels;
    const combatCrateSignature = profile.combatCrateSignature;

    return {
      clearChance,
      upgradeImpact: extraMeta.upgradeImpact,
      expectedSecondsPerClear,
      combatExperience,
      experiencePerHour: combatExperience.experiencePerHour,
      experiencePerRoom: combatExperience.experiencePerRoom,
      combatMeta: {
        source: extraMeta.source || "curve",
        modelSignature: COMBAT_MODEL_SIGNATURE,
        profileHash: profile.profileHash,
        completedTrials: executedTrials,
        roomKey: String(roomKey || ""),
        monsterHrid: String(room?.monsterHrid || profile.monsterHrid || ""),
        roomLevel,
        trials: executedTrials,
        successes,
        failures: totalFailures,
        failedByTimeout,
        failedByDeath,
        failureReason,
        totalSpentSeconds,
        minElapsedSeconds,
        maxElapsedSeconds,
        durationM2SecondsSquared: workerResult.durationM2SecondsSquared,
        durationSuccessComomentSeconds: workerResult.durationSuccessComomentSeconds,
        expectedSecondsPerClearRaw: expectedSecondsPerClear,
        loadoutId: loadoutInfo.loadoutId || 0,
        loadoutName: loadoutInfo.loadout?.name || "",
        loadoutMode: loadoutInfo.loadout ? (loadoutInfo.loadout.useExactEnhancement ? "exact" : "highest") : "current",
        loadoutSource: loadoutInfo.source || "room",
        selectedLoadoutId: loadoutInfo.selectedLoadoutId || loadoutInfo.loadoutId || 0,
        mazeCrateItemHrid: combatCrateSignature,
        mazeCrateItemHrids: Array.isArray(combatCrate.combatCrateItemHrids)
          ? combatCrate.combatCrateItemHrids.slice()
          : [],
        mazeCrateBuffCount: Array.isArray(combatCrate.combatBuffs) ? combatCrate.combatBuffs.length : 0,
        labyrinthBuffCount: Object.values(profile.playerDto.labyrinthUpgrades).filter((level) => level > 0).length,
        guildBuffCount: Object.values(guildCombatShrineLevels).filter((level) => level > 0).length,
        guildCombatShrineLevels,
        combatInputSnapshot: inputSnapshot,
        firstRunDebug: null
      },
      debug: [
        "combat-curve",
        `monster=${String(profile.monsterHrid).split("/").pop() || profile.monsterHrid}`,
        `loadout=${loadoutInfo.loadout?.name || loadoutInfo.loadoutId || "current"}`,
        `roomLv=${roomLevel}`,
        `trials=${executedTrials}`,
        `wins=${successes}`,
        `t=${minElapsedSeconds.toFixed(2)}-${maxElapsedSeconds.toFixed(2)}s`,
        totalFailures > 0 ? `failT=${failedByTimeout}` : "",
        totalFailures > 0 ? `failD=${failedByDeath}` : "",
        failureReason ? `why=${failureReason}` : "",
        `eta=${formatEta(expectedSecondsPerClear)}`
      ]
        .filter(Boolean)
        .join(" | ")
    };
  }

  function lookupCombatLevelSync(profile, roomLevel, minTrials = 1, options = null) {
    const lv = Math.floor(finiteNumber(roomLevel, 0));
    if (!profile || lv < 1) return null;
    const entry = getCombatCurveSync(profile);
    if (!entry || lv > entry.maxLevel) return null;
    const stats = readLevel(entry.view, lv);
    if (!stats) return null;
    if (stats.trials >= minTrials) return stats;
    if (options?.allowExtremeBase && isExtremeBaseStats(stats)) return stats;
    return null;
  }

  async function ensureCombatLevelStats(
    profile,
    roomLevel,
    {
      targetTrials = DEFAULT_BASE_TRIALS,
      priority = 0,
      seed = DEFAULT_COMBAT_SIM_SEED ?? DEFAULT_BASE_SEED,
      chunkSize = DEFAULT_CHUNK_TRIALS,
      progressTracker = null,
      skipExistingProgress = false,
      isRunStale = null,
      tag = ""
    } = {}
  ) {
    if (!profile || !workerPool) return null;
    const lv = Math.max(1, Math.floor(finiteNumber(roomLevel, 1)));
    const goal = Math.max(1, Math.min(3000, Math.floor(finiteNumber(targetTrials, DEFAULT_BASE_TRIALS))));
    const effectiveProfile = seededProfile(profile, seed);
    const entry = await hydrateCombatCurve(effectiveProfile, lv);
    if (isRunStale?.() || destroyed) return null;

    const existing = readLevel(entry.view, lv);
    if (existing && existing.trials >= goal) {
      if (!skipExistingProgress) progressTracker?.add(goal);
      return existing;
    }
    const existingTrials = existing ? existing.trials : 0;
    if (existingTrials > 0 && !skipExistingProgress) progressTracker?.add(existingTrials);

    const releaseLock = await acquireLevelLocks(entry.key, [lv]);
    if (!releaseLock) return null;
    try {
      if (isRunStale?.() || destroyed) return null;
      const latestBefore = readLevel(entry.view, lv);
      const startIndex = latestBefore ? latestBefore.trials : 0;
      if (startIndex >= goal) {
        const remaining = Math.max(0, goal - existingTrials);
        if (remaining > 0) progressTracker?.add(remaining);
        return latestBefore;
      }
      if (startIndex > existingTrials) {
        progressTracker?.add(startIndex - existingTrials);
      }

      const deltaStats = await workerPool.runChunked(
        {
          playerDto: profile.playerDto,
          monsterHrid: profile.monsterHrid,
          mazeDifficulty: lv,
          mazeCrateItemHrids: profile.mazeCrateItemHrids,
          existingTrials: startIndex,
          trials: goal,
          seed,
          chunkSize,
          parallel: true,
          priority,
          ...(tag ? { tag } : {}),
          ...(isRunStale ? { isCancelled: isRunStale } : {})
        },
        progressTracker
      );
      if (!deltaStats || destroyed) return readLevel(entry.view, lv);
      if (deltaStats.trials !== goal - startIndex) return readLevel(entry.view, lv);
      if (readTrialsAt(entry.view, lv) !== startIndex) return readLevel(entry.view, lv);
      const merged = mergeIntoLevel(entry.view, lv, deltaStats);
      if (startIndex < DEFAULT_BASE_TRIALS && merged && merged.trials >= DEFAULT_BASE_TRIALS) {
        entry.completedLevels += 1;
      }
      persistCurveEntry(entry);
      return merged;
    } finally {
      releaseLock();
    }
  }

  async function computeCombatUpgradesInternal(baseParams, combatUpgrades, progressTracker, options = {}) {
    if (!Array.isArray(combatUpgrades)) return { upgradeImpact: undefined, failedUpgrades: [] };
    const upgradeImpact = {};
    const failedUpgrades = [];
    const calculateOne = async ({ key, buff, level, cost }) => {
      if (options.isRunStale?.()) return;
      let clearChance = null;
      let experiencePerHour = null;
      if (cost !== null) {
        let reported = 0;
        const upgradeTracker = progressTracker
          ? {
              add(units = 1, message) {
                const n = Math.max(0, Math.floor(finiteNumber(units, 0)));
                const delta = Math.min(Math.max(0, baseParams.trials - reported), n);
                if (delta > 0) {
                  reported += delta;
                  progressTracker.add(delta, message);
                }
              }
            }
          : null;
        const nextDto = {
          ...baseParams.playerDto,
          labyrinthUpgrades: { ...baseParams.playerDto.labyrinthUpgrades, [buff]: level + 1 }
        };
        try {
          const upgradedStats = await workerPool.runChunked(
            {
              playerDto: nextDto,
              monsterHrid: baseParams.monsterHrid,
              mazeDifficulty: baseParams.mazeDifficulty,
              mazeCrateItemHrids: baseParams.mazeCrateItemHrids,
              existingTrials: 0,
              trials: baseParams.trials,
              seed: baseParams.seed,
              parallel: baseParams.parallel !== false,
              priority: options.priority ?? 0,
              ...(options.tag ? { tag: options.tag } : {}),
              ...(options.isRunStale ? { isCancelled: options.isRunStale } : {})
            },
            upgradeTracker
          );
          if (!upgradedStats) throw new Error("升级模拟返回空统计");
          const workerResult = toWorkerResult(upgradedStats, { entrySeconds: ROOM_ENTRY_SECONDS });
          clearChance = workerResult.clearChance;
          experiencePerHour = summarizeCombatExperience(workerResult, ROOM_ENTRY_SECONDS).experiencePerHour;
        } catch (error) {
          if (!options.tolerateUpgradeErrors || options.isRunStale?.()) throw error;
          const remaining = Math.max(0, baseParams.trials - reported);
          if (remaining > 0) progressTracker?.add(remaining);
          failedUpgrades.push({ key, error });
        }
      }
      upgradeImpact[key] = { level, cost, clearChance, experiencePerHour };
    };

    if (options.parallel !== false) {
      const settled = await Promise.allSettled(combatUpgrades.map(calculateOne));
      if (!options.tolerateUpgradeErrors) {
        const failure = settled.find((entry) => entry.status === "rejected");
        if (failure) throw failure.reason;
      }
    } else {
      for (const upgrade of combatUpgrades) await calculateOne(upgrade);
    }
    return { upgradeImpact, failedUpgrades };
  }

  async function queryCombatRoomViaCurve(
    state,
    initClientData,
    room,
    maxEnhancementByItem,
    progressTracker,
    combatTrials,
    roomKey = "",
    options = {}
  ) {
    if (!room || room.roomType !== LABYRINTH_COMBAT_ROOM_TYPE || !room.monsterHrid) return null;
    const profile =
      options.profile && options.profile.monsterHrid === room.monsterHrid
        ? options.profile
        : fingerprintTracker?.extractCombatProfile?.(
            state,
            initClientData,
            room.monsterHrid,
            maxEnhancementByItem,
            options
          );
    if (!profile) return null;

    const roomLevel = Math.max(1, Math.floor(positiveNumber(room.recommendedLevel, 1)));
    const trials = normalizeCombatSimTrials(combatTrials);
    const minAcceptableTrials = options.allowBaseCurveHit ? Math.min(trials, DEFAULT_BASE_TRIALS) : trials;
    const allowExtremeBase = Boolean(options.allowExtremeBaseHit);

    const syncStats = lookupCombatLevelSync(profile, roomLevel, minAcceptableTrials, { allowExtremeBase });
    if (syncStats && (!options.combatUpgrades || options.deferUpgradesToHover)) {
      progressTracker?.add(trials);
      return buildCombatResultFromCurveStats(syncStats, profile, room, roomKey, { source: "curve" });
    }

    let stats = null;
    let baseReported = false;
    if (allowExtremeBase && minAcceptableTrials > DEFAULT_BASE_TRIALS) {
      const baseStats = await ensureCombatLevelStats(profile, roomLevel, {
        targetTrials: DEFAULT_BASE_TRIALS,
        priority: options.priority ?? 0,
        seed: options.seed ?? DEFAULT_COMBAT_SIM_SEED ?? DEFAULT_BASE_SEED,
        progressTracker,
        isRunStale: options.isRunStale,
        tag: options.tag || ""
      });
      if (!baseStats || options.isRunStale?.()) return null;
      baseReported = true;
      if (isExtremeBaseStats(baseStats)) stats = baseStats;
    }
    if (!stats) {
      stats = await ensureCombatLevelStats(profile, roomLevel, {
        targetTrials: minAcceptableTrials,
        priority: options.priority ?? 0,
        seed: options.seed ?? DEFAULT_COMBAT_SIM_SEED ?? DEFAULT_BASE_SEED,
        progressTracker,
        skipExistingProgress: baseReported,
        isRunStale: options.isRunStale,
        tag: options.tag || ""
      });
    }
    if (!stats || options.isRunStale?.()) return null;

    let upgradeImpact;
    if (options.combatUpgrades && !options.deferUpgradesToHover) {
      const outcome = await computeCombatUpgradesInternal(
        {
          playerDto: profile.playerDto,
          monsterHrid: profile.monsterHrid,
          mazeDifficulty: roomLevel,
          mazeCrateItemHrids: profile.mazeCrateItemHrids,
          trials,
          seed: options.seed ?? DEFAULT_COMBAT_SIM_SEED ?? DEFAULT_BASE_SEED,
          parallel: true
        },
        options.combatUpgrades,
        progressTracker,
        options
      );
      upgradeImpact = outcome?.upgradeImpact;
    }

    return buildCombatResultFromCurveStats(stats, profile, room, roomKey, {
      source: "curve",
      upgradeImpact
    });
  }

  // 悬停按需计算 4 项战斗属性升级收益（+1 级），与楼层预计算解耦。
  async function ensureCombatUpgradeImpactOnHover(state, initClientData, room, options = {}) {
    if (!state || !initClientData || !room || room.roomType !== LABYRINTH_COMBAT_ROOM_TYPE || !room.monsterHrid) {
      return null;
    }
    const maxEnhancementByItem = options.maxEnhancementByItem || buildMaxEnhancementByItem(state);
    const labyrinthUpgradeLevels = resolveUpgradeLevelsWithStorage(
      state,
      storage,
      options.labyrinthUpgradeLevels || null
    );
    const combatUpgrades = getCombatUpgradeOptions(labyrinthUpgradeLevels);
    if (!combatUpgrades.some((u) => u.cost !== null)) {
      return { upgradeImpact: {}, failedUpgrades: [] };
    }

    const profile =
      options.profile && options.profile.monsterHrid === room.monsterHrid
        ? options.profile
        : fingerprintTracker?.extractCombatProfile?.(state, initClientData, room.monsterHrid, maxEnhancementByItem, {
            labyrinthUpgradeLevels,
            identity: resolveIdentity(state)
          });
    if (!profile) return null;

    const roomLevel = Math.max(1, Math.floor(positiveNumber(room.recommendedLevel, 1)));
    const seed = options.seed ?? DEFAULT_COMBAT_SIM_SEED ?? DEFAULT_BASE_SEED;
    const requestedTrials = normalizeCombatSimTrials(
      Math.max(
        finiteNumber(options.trials, HOVER_UPGRADE_COMBAT_SIM_TRIALS ?? 1000),
        finiteNumber(options.minTrials, 0)
      )
    );
    const baseStats = await ensureCombatLevelStats(profile, roomLevel, {
      targetTrials: requestedTrials,
      priority: 0,
      seed
    }).catch(() => null);
    const trials = normalizeCombatSimTrials(Math.max(requestedTrials, finiteNumber(baseStats?.trials, 0)));
    const cacheKey = `${seededProfile(profile, seed).curveKey}:${roomLevel}:${trials}`;
    const roomKey = options.roomKey || "";

    const hit = upgradeImpactCache.get(cacheKey);
    if (hit) {
      upgradeImpactCache.delete(cacheKey);
      upgradeImpactCache.set(cacheKey, hit);
      return rewriteHoverRoomKey(cloneOutcome(hit), roomKey);
    }
    if (upgradeInFlight.has(cacheKey)) {
      return rewriteHoverRoomKey(cloneOutcome(await upgradeInFlight.get(cacheKey)), roomKey);
    }

    const pending = (async () => {
      const upgradeImpact = {};
      const failedUpgrades = [];
      const effectiveBaseStats =
        baseStats && baseStats.trials >= trials
          ? baseStats
          : await ensureCombatLevelStats(profile, roomLevel, {
              targetTrials: trials,
              priority: 0,
              seed
            }).catch(() => baseStats);

      await Promise.all(
        combatUpgrades.map(async ({ key, buff, level, cost }) => {
          if (cost === null) {
            upgradeImpact[key] = { level, cost: null, clearChance: null, experiencePerHour: null };
            return;
          }
          const nextDto = {
            ...profile.playerDto,
            labyrinthUpgrades: { ...profile.playerDto.labyrinthUpgrades, [buff]: level + 1 }
          };
          try {
            const upgradedStats = await workerPool.runChunked({
              playerDto: nextDto,
              monsterHrid: profile.monsterHrid,
              mazeDifficulty: roomLevel,
              mazeCrateItemHrids: profile.mazeCrateItemHrids,
              existingTrials: 0,
              trials,
              seed,
              parallel: true,
              priority: 0
            });
            if (!upgradedStats) throw new Error("升级模拟返回空统计");
            const workerResult = toWorkerResult(upgradedStats, { entrySeconds: ROOM_ENTRY_SECONDS });
            const xp = summarizeCombatExperience(workerResult, ROOM_ENTRY_SECONDS);
            upgradeImpact[key] = {
              level,
              cost,
              clearChance: workerResult.clearChance,
              experiencePerHour: xp.experiencePerHour
            };
          } catch (error) {
            failedUpgrades.push({ key, error });
            upgradeImpact[key] = { level, cost, clearChance: null, experiencePerHour: null };
          }
        })
      );

      const baseResult = effectiveBaseStats
        ? buildCombatResultFromCurveStats(effectiveBaseStats, profile, room, roomKey, { source: "curve" })
        : null;
      const outcome = {
        upgradeImpact,
        failedUpgrades,
        profileHash: profile.profileHash,
        trials,
        baseResult
      };
      if (!failedUpgrades.length) {
        upgradeImpactCache.set(cacheKey, outcome);
        if (upgradeImpactCache.size > 256) {
          upgradeImpactCache.delete(upgradeImpactCache.keys().next().value);
        }
      }
      return outcome;
    })().finally(() => {
      if (upgradeInFlight.get(cacheKey) === pending) upgradeInFlight.delete(cacheKey);
      workerPool?.scheduleIdleRelease?.(60000);
    });

    upgradeInFlight.set(cacheKey, pending);
    return rewriteHoverRoomKey(cloneOutcome(await pending), roomKey);
  }

  // 在持锁状态下对一组等级执行 1 步前缀对齐分块，返回仍未达标需继续排队的等级列表。
  async function executeBatchLevels(entry, profile, levels, targetTrials, chunkSize, seed, priority, cancelled) {
    const releaseLock = await acquireLevelLocks(entry.key, levels);
    if (!releaseLock) return { mergedAny: false, remainingLevels: [] };
    let mergedAny = false;
    const remainingLevels = [];
    try {
      if (cancelled() || destroyed) return { mergedAny: false, remainingLevels: [] };
      const runnable = [];
      for (const lv of levels) {
        const have = readTrialsAt(entry.view, lv);
        if (have >= targetTrials) continue;
        const stepGoal = Math.min(targetTrials, have + chunkSize);
        const plan = buildChunkPlan(have, stepGoal, { baseSeed: seed, chunkSize });
        if (plan.length) {
          runnable.push({
            level: lv,
            trials: plan[0].trials,
            seed: plan[0].seed,
            startIndex: plan[0].startIndex
          });
        }
      }
      if (!runnable.length) return { mergedAny: false, remainingLevels: [] };

      const rows = await workerPool.runBatch({
        playerDto: profile.playerDto,
        monsterHrid: profile.monsterHrid,
        mazeCrateItemHrids: profile.mazeCrateItemHrids,
        jobs: runnable,
        parallel: true,
        priority
      });
      if (destroyed) return { mergedAny: false, remainingLevels: [] };
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        const job = runnable[i];
        if (row?.stats && job && readTrialsAt(entry.view, row.level) === job.startIndex) {
          mergeIntoLevel(entry.view, row.level, row.stats);
          if (job.startIndex === 0 && row.stats.trials > 0) {
            entry.completedLevels += 1;
          }
          mergedAny = true;
        }
      }
      for (const lv of levels) {
        if (readTrialsAt(entry.view, lv) < targetTrials) remainingLevels.push(lv);
      }
      return { mergedAny, remainingLevels };
    } finally {
      releaseLock();
    }
  }

  function chunkArray(items, size) {
    const out = [];
    const step = Math.max(1, size);
    for (let i = 0; i < items.length; i += step) out.push(items.slice(i, i + step));
    return out;
  }

  // 单怪两阶段自适应构筑（Stage 1A+1B 合并同队列无尾屏障，Stage 2 动态分块均衡收尾）
  async function buildCombatCurve(
    profile,
    {
      minLevel = 1,
      maxLevel = DEFAULT_MAX_LEVEL,
      baseTrials = DEFAULT_BASE_TRIALS,
      targetTrials = 2500,
      fullPrecision = getFullPrecisionSetting(),
      priorityLevels = null,
      priority = 2,
      batchSize = DEFAULT_BATCH_SIZE,
      seed = DEFAULT_COMBAT_SIM_SEED ?? DEFAULT_BASE_SEED,
      cooldownMs: overrideCooldownMs,
      cancelled = () => false,
      onBatchProgress = null
    } = {}
  ) {
    if (!profile || !workerPool) return null;
    const hi = Math.max(DEFAULT_MAX_LEVEL, Math.floor(finiteNumber(maxLevel, DEFAULT_MAX_LEVEL)));
    const lo = Math.max(1, Math.min(hi, Math.floor(finiteNumber(minLevel, 1))));
    const baseN = Math.max(50, Math.min(3000, Math.floor(finiteNumber(baseTrials, DEFAULT_BASE_TRIALS))));
    const targetN = Math.max(baseN, Math.min(3000, Math.floor(finiteNumber(targetTrials, 2500))));
    const batchCooldownMs = Math.max(0, Math.floor(finiteNumber(overrideCooldownMs, defaultCooldownMs)));
    const entry = await hydrateCombatCurve(profile, hi);
    if (cancelled() || destroyed) return entry;

    const maxLanes =
      priority >= 2
        ? Math.max(1, Math.min(2, Math.floor(workerPool.getParallelism() / 2)))
        : workerPool.getParallelism();

    const runLevelQueue = async (initialBatches, goalTrials, chunkStep, stageName) => {
      if (!initialBatches.length) return;
      const work = initialBatches.slice();
      let active = 0;
      const waiters = [];
      const wake = () => {
        while (waiters.length) waiters.shift()();
      };
      const lanes = Math.max(1, Math.min(maxLanes, work.length));

      await Promise.all(
        Array.from({ length: lanes }, async () => {
          while (!cancelled() && !destroyed) {
            if (priority >= 2 && (workerPool.hasForegroundWork?.() || checkLiveCombatPaused())) {
              await sleepMs(BG_FOREGROUND_WAIT_MS);
              continue;
            }
            const levels = work.shift();
            if (!levels) {
              if (active > 0) {
                await new Promise((resolve) => {
                  waiters.push(resolve);
                });
                continue;
              }
              return;
            }
            active += 1;
            try {
              const { mergedAny, remainingLevels } = await executeBatchLevels(
                entry,
                profile,
                levels,
                goalTrials,
                chunkStep,
                seed,
                priority,
                cancelled
              );
              if (mergedAny) {
                persistCurveEntry(entry, { throttleMs: 1000 });
              }
              if (remainingLevels.length && !cancelled() && !destroyed) {
                work.push(remainingLevels);
                wake();
              }
              onBatchProgress?.({
                stage: stageName,
                completedLevels: entry.completedLevels,
                maxLevel: hi
              });
            } finally {
              active -= 1;
              wake();
            }
            if (priority >= 2 && batchCooldownMs > 0 && !cancelled() && !destroyed) {
              await sleepMs(batchCooldownMs);
            }
          }
        })
      );
    };

    // 合并 Stage 1A（热区优先）与 Stage 1B（全区补齐）到单一队列，避免 1A->1B 尾屏障空转。
    const seen = new Set();
    const hotLevels = [];
    if (Array.isArray(priorityLevels)) {
      for (const rawLv of priorityLevels) {
        const lv = Math.floor(Number(rawLv));
        if (lv >= lo && lv <= hi && !seen.has(lv)) {
          seen.add(lv);
          if (readTrialsAt(entry.view, lv) < baseN) hotLevels.push(lv);
        }
      }
    }
    const restLevels = [];
    for (let lv = lo; lv <= hi; lv += 1) {
      if (!seen.has(lv) && readTrialsAt(entry.view, lv) < baseN) restLevels.push(lv);
    }
    const stage1Batches = [...chunkArray(hotLevels, batchSize), ...chunkArray(restLevels, batchSize)];
    await runLevelQueue(stage1Batches, baseN, baseN, "stage1");
    persistCurveEntry(entry);
    if (cancelled() || destroyed) return entry;

    if (targetN > baseN) {
      for (let pass = 0; pass < 6 && !cancelled() && !destroyed; pass += 1) {
        const refineLevels = selectRefinementLevels(entry.view, hi, targetN, {
          minLevel: lo,
          forceFull: Boolean(fullPrecision)
        });
        if (!refineLevels.length) break;
        const stage2Batches = chunkArray(refineLevels, Math.min(batchSize, 4));
        await runLevelQueue(stage2Batches, targetN, DEFAULT_CHUNK_TRIALS, "stage2");
      }
    }

    if (!cancelled() && !destroyed) {
      entry.baseTrials = Math.max(entry.baseTrials, baseN);
      entry.targetTrials = Math.max(entry.targetTrials, targetN);
      entry.fullPrecision = Boolean(fullPrecision);
      entry.refinedComplete = curveCovers(entry, hi, baseN, targetN, fullPrecision, lo);
      persistCurveEntry(entry);
    }
    return entry;
  }

  function pauseBackgroundPrecompute() {
    userPausedBackground = true;
    backgroundRunId += 1;
    backgroundRunning = false;
    backgroundPaused = true;
    activeBackgroundSignature = "";
    workerPool?.cancelQueuedByPriority?.(2);
    backgroundProgress = { ...backgroundProgress, stage: "paused", currentMonster: "" };
    notifyCurveListeners(true);
  }

  function stopBackgroundPrecompute() {
    userPausedBackground = false;
    backgroundRunId += 1;
    backgroundRunning = false;
    backgroundPaused = false;
    activeBackgroundSignature = "";
    lastScheduledState = null;
    lastScheduledOptions = null;
    workerPool?.cancelQueuedByPriority?.(2);
    backgroundProgress = { ...backgroundProgress, stage: "idle", currentMonster: "" };
    notifyCurveListeners(true);
  }

  function setLiveCombatPaused(paused) {
    const next = Boolean(paused);
    if (next === liveCombatPaused) return liveCombatPaused;
    liveCombatPaused = next;
    if (next) {
      workerPool?.cancelQueuedByPriority?.(2);
      if (backgroundRunning) {
        backgroundPaused = true;
        backgroundProgress = { ...backgroundProgress, stage: "paused" };
        notifyCurveListeners(true);
      }
    } else if (backgroundRunning) {
      backgroundPaused = false;
      notifyCurveListeners(true);
    } else if (!userPausedBackground && lastScheduledState) {
      scheduleBackgroundPrecompute(lastScheduledState, lastScheduledOptions || {});
    }
    return liveCombatPaused;
  }

  function triggerBackgroundPrecompute(state, options = {}) {
    userPausedBackground = false;
    const targetState = state || stateReader?.getGameState?.();
    if (!targetState?.characterLabyrinth) return;
    scheduleBackgroundPrecompute(targetState, { scope: "full", ...options, force: true });
  }

  function isWindowReady(entry, targetLevels, targetTrials, fullPrecision, windowMin, windowMax, isFullScope) {
    if (!entry || !entry.hydrated || entry.maxLevel < windowMax) return false;
    if (isFullScope) {
      return (
        entry.completedLevels >= windowMax &&
        entry.refinedComplete &&
        entry.targetTrials >= targetTrials &&
        (!fullPrecision || entry.fullPrecision)
      );
    }
    for (let i = 0; i < targetLevels.length; i += 1) {
      if (readTrialsAt(entry.view, targetLevels[i]) < DEFAULT_BASE_TRIALS) return false;
    }
    if (targetTrials <= DEFAULT_BASE_TRIALS) return true;
    const pendingRefine = selectRefinementLevels(entry.view, windowMax, targetTrials, {
      minLevel: windowMin,
      forceFull: Boolean(fullPrecision)
    });
    return pendingRefine.length === 0;
  }

  // 迷宫页门控的跨怪流水线后台预计算（默认仅预热当前楼层出现的怪物与当前层等级窗口，scope="full" 才扫 10 怪 × 1..300 级）
  function scheduleBackgroundPrecompute(state, options = {}) {
    if (destroyed || !state?.characterLabyrinth || !workerPool) return;
    const initClientData = options.initClientData || stateReader?.getInitClientData?.();
    if (!initClientData) return;
    const scope =
      options.scope === "full" || options.scope === "floor" ? options.scope : options.force ? "full" : "floor";
    if (options.force) userPausedBackground = false;
    if (userPausedBackground && !options.force) return;
    if (!options.force && !checkSurfaceActive()) {
      if (backgroundRunning) {
        backgroundPaused = true;
        backgroundRunId += 1;
        backgroundRunning = false;
        activeBackgroundSignature = "";
        workerPool.cancelQueuedByPriority?.(2);
        backgroundProgress = { ...backgroundProgress, stage: "paused" };
        notifyCurveListeners(true);
      }
      return;
    }

    const identity = String(options.identity ?? resolveIdentity(state));
    if (!identity) return;

    lastScheduledState = state;
    lastScheduledOptions = { ...options, scope };
    if (checkLiveCombatPaused()) {
      if (backgroundRunning) {
        backgroundPaused = true;
        backgroundProgress = { ...backgroundProgress, stage: "paused" };
        notifyCurveListeners(true);
      }
      return;
    }

    const floorMonsters = new Set();
    const floorSkills = new Set();
    const floorLevelsByMonster = new Map();
    let floorMinRoomLevel = Infinity;
    let floorMaxRoomLevel = 0;
    const roomRows = Array.isArray(state.characterLabyrinth?.roomData) ? state.characterLabyrinth.roomData : [];
    for (const row of roomRows) {
      if (!Array.isArray(row)) continue;
      for (const room of row) {
        if (!room) continue;
        const lv = Math.max(1, Math.floor(finiteNumber(room.recommendedLevel, 0)));
        if (room.roomType === LABYRINTH_COMBAT_ROOM_TYPE && room.monsterHrid) {
          floorMonsters.add(room.monsterHrid);
          if (lv > 0) {
            if (lv < floorMinRoomLevel) floorMinRoomLevel = lv;
            if (lv > floorMaxRoomLevel) floorMaxRoomLevel = lv;
            if (!floorLevelsByMonster.has(room.monsterHrid)) floorLevelsByMonster.set(room.monsterHrid, []);
            floorLevelsByMonster.get(room.monsterHrid).push(lv);
          }
        } else if (room.roomType === LABYRINTH_SKILLING_ROOM_TYPE && room.skillHrid) {
          floorSkills.add(room.skillHrid);
          if (lv > 0) {
            if (lv < floorMinRoomLevel) floorMinRoomLevel = lv;
            if (lv > floorMaxRoomLevel) floorMaxRoomLevel = lv;
          }
        }
      }
    }

    const isFullScope = scope === "full";
    const floor = Math.max(1, Math.floor(finiteNumber(state.characterLabyrinth?.currentFloor, 1)));
    const floorBase = Number.isFinite(floorMinRoomLevel) ? floorMinRoomLevel : floor * 20;
    const defaultMaxLevel = Math.max(
      DEFAULT_MAX_LEVEL,
      floor * 20 + 40,
      floorMaxRoomLevel > 0 ? floorMaxRoomLevel + 45 : 0
    );
    const windowMin = isFullScope ? 1 : Math.max(1, floorBase - 15);
    const windowMax = isFullScope
      ? defaultMaxLevel
      : Math.min(defaultMaxLevel, Math.max(floorBase + 45, (floorMaxRoomLevel || floorBase) + 25));

    const targetEntries = isFullScope
      ? LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES.slice().sort((a, b) => {
          const aHot = floorMonsters.has(a.monsterHrid) ? 0 : 1;
          const bHot = floorMonsters.has(b.monsterHrid) ? 0 : 1;
          return aHot - bHot;
        })
      : LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES.filter((a) => floorMonsters.has(a.monsterHrid));

    if (!targetEntries.length && !floorSkills.size) {
      return;
    }

    const maxEnhancementByItem = options.maxEnhancementByItem || buildMaxEnhancementByItem(state);
    const labyrinthUpgradeLevels = resolveUpgradeLevelsWithStorage(
      state,
      storage,
      options.labyrinthUpgradeLevels || null
    );
    const fullPrecision = getFullPrecisionSetting();
    const targetTrials = Math.max(
      DEFAULT_BASE_TRIALS,
      normalizeCombatSimTrials(getTargetTrials ? getTargetTrials() : DEFAULT_AUTOMATION_COMBAT_SIM_TRIALS)
    );
    const bgCooldownMs = Math.max(0, Math.floor(finiteNumber(options.cooldownMs, defaultCooldownMs)));

    const providedCombatProfiles = options.combatProfiles;
    const providedSkillProfiles = options.skillProfiles;

    // 仅构建 1 次共享 CharacterSnapshot 透传给全部怪物/技能指纹提取，消除 10-20 次重复快照分配
    const needsAnyProfileExtraction =
      targetEntries.some((item) => !providedCombatProfiles?.get?.(item.monsterHrid)) ||
      (Boolean(skillingSolver?.getSkillingCurve) &&
        (isFullScope
          ? LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES.some((item) => !providedSkillProfiles?.get?.(item.skillHrid))
          : [...floorSkills].some((hrid) => !providedSkillProfiles?.get?.(hrid))));
    const sharedSnapshot = needsAnyProfileExtraction
      ? options.snapshot ||
        createCharacterSnapshot(state, initClientData, {
          storage,
          maxEnhancementByItem,
          labyrinthUpgradeLevels,
          identity
        })
      : options.snapshot || null;
    const gameDataHash = options.gameDataHash || fingerprintTracker?.getSyncGameDataHash?.(initClientData) || "";
    const sharedProfileOpts = {
      labyrinthUpgradeLevels,
      identity,
      ...(sharedSnapshot ? { snapshot: sharedSnapshot } : {}),
      ...(gameDataHash ? { gameDataHash } : {})
    };

    // 同步预热生活技能精确曲线（floor 模式仅预热本层出现技能，full 模式预热全部 10 技能）
    if (skillingSolver?.getSkillingCurve) {
      const skillEntries = isFullScope
        ? LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES
        : LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES.filter((item) => floorSkills.has(item.skillHrid));
      for (const item of skillEntries) {
        const skProfile =
          providedSkillProfiles?.get?.(item.skillHrid) ||
          fingerprintTracker?.extractSkillingProfile?.(
            state,
            initClientData,
            item.skillHrid,
            maxEnhancementByItem,
            sharedProfileOpts
          );
        if (skProfile) skillingSolver.getSkillingCurve(skProfile, defaultMaxLevel);
      }
    }

    if (!targetEntries.length) return;

    const profiles = [];
    for (const item of targetEntries) {
      const profile =
        providedCombatProfiles?.get?.(item.monsterHrid) ||
        fingerprintTracker?.extractCombatProfile?.(
          state,
          initClientData,
          item.monsterHrid,
          maxEnhancementByItem,
          sharedProfileOpts
        );
      if (profile) profiles.push(profile);
    }
    if (!profiles.length) return;

    const windowLevelList = [];
    if (!isFullScope) {
      for (let lv = windowMin; lv <= windowMax; lv += 1) windowLevelList.push(lv);
    }

    const allReady = profiles.every((p) => {
      const e = getCombatCurveSync(p);
      return isWindowReady(e, windowLevelList, targetTrials, fullPrecision, windowMin, windowMax, isFullScope);
    });
    if (allReady) {
      backgroundRunning = false;
      backgroundPaused = false;
      activeBackgroundSignature = "";
      backgroundProgress = {
        readyMonsters: profiles.length,
        totalMonsters: profiles.length,
        refinedMonsters: profiles.length,
        currentMonster: "",
        stage: "ready",
        scope
      };
      notifyCurveListeners(true);
      return;
    }

    const stableKeys = profiles.map((p) => p.curveKey).sort();
    const runSignature = `${scope}|${windowMin}-${windowMax}|${stableKeys.join(",")}|${targetTrials}|${fullPrecision}|${defaultMaxLevel}`;
    if (backgroundRunning && activeBackgroundSignature === runSignature) return;

    workerPool.cancelQueuedByPriority?.(2);
    activeBackgroundSignature = runSignature;
    const runId = ++backgroundRunId;
    backgroundRunning = true;
    backgroundPaused = false;
    const seed = options.seed ?? DEFAULT_COMBAT_SIM_SEED ?? DEFAULT_BASE_SEED;
    const hotMin = Math.max(windowMin, floorBase - 5);
    const hotMax = Math.min(windowMax, (floorMaxRoomLevel || floorBase) + 15);
    const isCancelled = () =>
      destroyed ||
      runId !== backgroundRunId ||
      resolveIdentity() !== identity ||
      (!options.force && !checkSurfaceActive());

    void (async () => {
      try {
        backgroundProgress = {
          readyMonsters: 0,
          totalMonsters: profiles.length,
          refinedMonsters: 0,
          currentMonster: "",
          stage: "hydrating",
          scope
        };
        notifyCurveListeners(true);

        const hydratedEntries = await Promise.all(profiles.map((p) => hydrateCombatCurve(p, defaultMaxLevel)));
        if (isCancelled()) return;

        // 构建跨目标怪物的统一三级流水线队列，并以 O(1) 增量计数替代 10×300 全表重扫
        const hotQueue = [];
        const stage1Queue = [];
        const stage2Queue = [];
        const stage2BatchSize = Math.min(DEFAULT_BATCH_SIZE, 4);
        const waiters = [];
        const wakeWaiters = () => {
          while (waiters.length) waiters.shift()();
        };

        const checkMonsterStage1Ready = (ms) => {
          if (isFullScope) return ms.entry.completedLevels >= defaultMaxLevel;
          return ms.stage1Pending === 0;
        };

        const checkMonsterRefinedReady = (ms) => {
          if (isFullScope) {
            return Boolean(
              ms.entry.refinedComplete &&
              ms.entry.targetTrials >= targetTrials &&
              (!fullPrecision || ms.entry.fullPrecision)
            );
          }
          return ms.windowDone;
        };

        const syncMonsterCounters = (ms) => {
          const isReady = checkMonsterStage1Ready(ms);
          if (isReady !== ms.wasReady) {
            ms.wasReady = isReady;
            backgroundProgress.readyMonsters += isReady ? 1 : -1;
          }
          const isRefined = checkMonsterRefinedReady(ms);
          if (isRefined !== ms.wasRefined) {
            ms.wasRefined = isRefined;
            backgroundProgress.refinedMonsters += isRefined ? 1 : -1;
          }
        };

        const markMonsterComplete = (ms) => {
          ms.windowDone = true;
          ms.entry.baseTrials = Math.max(ms.entry.baseTrials, DEFAULT_BASE_TRIALS);
          if (isFullScope) {
            ms.entry.targetTrials = Math.max(ms.entry.targetTrials, targetTrials);
            ms.entry.fullPrecision = Boolean(fullPrecision);
            ms.entry.refinedComplete = true;
          }
          persistCurveEntry(ms.entry);
          syncMonsterCounters(ms);
        };

        const unlockStage2ForMonster = (ms) => {
          if (ms.stage2Unlocked || isCancelled()) return;
          ms.stage2Unlocked = true;
          persistCurveEntry(ms.entry);
          const needsRefine =
            targetTrials > DEFAULT_BASE_TRIALS &&
            (!isFullScope ||
              !ms.entry.refinedComplete ||
              ms.entry.targetTrials < targetTrials ||
              (fullPrecision && !ms.entry.fullPrecision));
          if (!needsRefine) {
            if (checkMonsterStage1Ready(ms)) markMonsterComplete(ms);
            return;
          }
          const refineLevels = selectRefinementLevels(ms.entry.view, windowMax, targetTrials, {
            minLevel: windowMin,
            forceFull: Boolean(fullPrecision)
          });
          if (!refineLevels.length) {
            markMonsterComplete(ms);
            return;
          }
          const batches = chunkArray(refineLevels, stage2BatchSize);
          ms.stage2Pending = batches.length;
          for (const levels of batches) {
            stage2Queue.push({ ms, stage: "stage2", levels });
          }
          wakeWaiters();
        };

        const monsterStates = profiles.map((profile, i) => {
          const entry = hydratedEntries[i];
          const hotSeen = new Set();
          const hotLevels = [];
          for (const lv of floorLevelsByMonster.get(profile.monsterHrid) || []) {
            if (lv >= 1 && lv <= defaultMaxLevel && !hotSeen.has(lv)) {
              hotSeen.add(lv);
              if (readTrialsAt(entry.view, lv) < DEFAULT_BASE_TRIALS) hotLevels.push(lv);
            }
          }
          for (let lv = hotMin; lv <= hotMax; lv += 1) {
            if (!hotSeen.has(lv)) {
              hotSeen.add(lv);
              if (readTrialsAt(entry.view, lv) < DEFAULT_BASE_TRIALS) hotLevels.push(lv);
            }
          }
          const restLevels = [];
          for (let lv = windowMin; lv <= windowMax; lv += 1) {
            if (!hotSeen.has(lv) && readTrialsAt(entry.view, lv) < DEFAULT_BASE_TRIALS) restLevels.push(lv);
          }
          const hotBatches = chunkArray(hotLevels, DEFAULT_BATCH_SIZE);
          const restBatches = chunkArray(restLevels, DEFAULT_BATCH_SIZE);
          const ms = {
            profile,
            entry,
            hotBatches,
            restBatches,
            stage1Pending: hotBatches.length + restBatches.length,
            stage2Pending: 0,
            stage2Unlocked: false,
            windowDone: false,
            wasReady: false,
            wasRefined: false
          };
          syncMonsterCounters(ms);
          return ms;
        });

        for (const ms of monsterStates) {
          for (const levels of ms.hotBatches) hotQueue.push({ ms, stage: "stage1-hot", levels });
        }
        for (const ms of monsterStates) {
          for (const levels of ms.restBatches) stage1Queue.push({ ms, stage: "stage1", levels });
        }
        for (const ms of monsterStates) {
          if (ms.stage1Pending === 0) unlockStage2ForMonster(ms);
        }
        notifyCurveListeners(true);

        const lanes = Math.max(1, Math.min(2, Math.floor(workerPool.getParallelism() / 2)));
        let activeInFlight = 0;

        await Promise.all(
          Array.from({ length: lanes }, async () => {
            while (!isCancelled()) {
              if (workerPool.hasForegroundWork?.() || checkLiveCombatPaused()) {
                await sleepMs(BG_FOREGROUND_WAIT_MS);
                continue;
              }
              const item = hotQueue.shift() || stage1Queue.shift() || stage2Queue.shift();
              if (!item) {
                if (activeInFlight > 0) {
                  await new Promise((resolve) => {
                    waiters.push(resolve);
                  });
                  continue;
                }
                return;
              }

              activeInFlight += 1;
              const { ms, stage, levels } = item;
              const isStage2 = stage === "stage2";
              const goalTrials = isStage2 ? targetTrials : DEFAULT_BASE_TRIALS;
              const chunkStep = isStage2 ? DEFAULT_CHUNK_TRIALS : DEFAULT_BASE_TRIALS;

              backgroundProgress.currentMonster = ms.profile.monsterHrid;
              backgroundProgress.stage = isStage2 ? "stage2" : "stage1";
              notifyCurveListeners(false);

              try {
                const { mergedAny, remainingLevels } = await executeBatchLevels(
                  ms.entry,
                  ms.profile,
                  levels,
                  goalTrials,
                  chunkStep,
                  seed,
                  2,
                  isCancelled
                );
                if (mergedAny) {
                  persistCurveEntry(ms.entry, { throttleMs: 2500 });
                }
                if (isStage2) {
                  if (remainingLevels.length && !isCancelled()) {
                    stage2Queue.push({ ms, stage: "stage2", levels: remainingLevels });
                  } else {
                    ms.stage2Pending = Math.max(0, ms.stage2Pending - 1);
                    if (ms.stage2Pending === 0 && !isCancelled()) {
                      markMonsterComplete(ms);
                    }
                  }
                } else {
                  if (remainingLevels.length && !isCancelled()) {
                    stage1Queue.push({ ms, stage: "stage1", levels: remainingLevels });
                  } else {
                    ms.stage1Pending = Math.max(0, ms.stage1Pending - 1);
                    if (ms.stage1Pending === 0 && !isCancelled()) {
                      unlockStage2ForMonster(ms);
                    }
                  }
                }
                syncMonsterCounters(ms);
                notifyCurveListeners(false);
              } catch (err) {
                if (checkLiveCombatPaused() && !isCancelled()) {
                  if (stage === "stage1-hot") hotQueue.unshift(item);
                  else if (isStage2) stage2Queue.unshift(item);
                  else stage1Queue.unshift(item);
                } else {
                  throw err;
                }
              } finally {
                activeInFlight -= 1;
                wakeWaiters();
              }

              if (!isCancelled() && bgCooldownMs > 0) {
                await sleepMs(bgCooldownMs);
              }
            }
          })
        );

        if (!isCancelled()) {
          for (const ms of monsterStates) syncMonsterCounters(ms);
          backgroundProgress.currentMonster = "";
          backgroundProgress.stage = "ready";
          void curveStore?.flush?.();
        }
      } catch {
        /* 后台预计算异常不以弹窗打断用户 */
      } finally {
        if (runId === backgroundRunId) {
          backgroundRunning = false;
          if (!checkSurfaceActive() && backgroundProgress.stage !== "ready") {
            backgroundPaused = true;
            backgroundProgress.stage = "paused";
          }
          workerPool.scheduleIdleRelease?.(60000);
          notifyCurveListeners(true);
        }
      }
    })();
  }

  async function flush() {
    return curveStore?.flush?.();
  }

  async function clear() {
    stopBackgroundPrecompute();
    combatCurves.clear();
    upgradeImpactCache.clear();
    skillingSolver?.clearSkillingCache?.();
    return curveStore ? curveStore.clear() : true;
  }

  function dispose() {
    if (destroyed) return;
    destroyed = true;
    if (pendingNotifyTimer !== null) {
      cancelTimer(pendingNotifyTimer);
      pendingNotifyTimer = null;
    }
    stopBackgroundPrecompute();
    win?.removeEventListener?.("pagehide", onPageHide);
    doc?.removeEventListener?.("visibilitychange", onVisibilityChange);
    combatCurves.clear();
    hydratingCurves.clear();
    inFlightLevels.clear();
    upgradeImpactCache.clear();
    upgradeInFlight.clear();
    curveListeners.clear();
    curveStore?.close?.();
  }

  return Object.freeze({
    onStatusChange,
    getPrecomputeStatus,
    getFullPrecisionSetting,
    setFullPrecisionSetting,
    setLiveCombatPaused,
    hydrateCombatCurve,
    getCombatCurveSync,
    lookupCombatLevelSync,
    buildCombatResultFromCurveStats,
    ensureCombatLevelStats,
    queryCombatRoomViaCurve,
    ensureCombatUpgradeImpactOnHover,
    buildCombatCurve,
    scheduleBackgroundPrecompute,
    triggerBackgroundPrecompute,
    pauseBackgroundPrecompute,
    stopBackgroundPrecompute,
    flush,
    clear,
    dispose
  });
}
