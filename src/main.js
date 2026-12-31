// 迷宫助手纯 ESM 统一主入口与生命周期装配器：
// - 统一组合全部 7 层模块（core / game / engine / planner / live / features / ui）；
// - 彻底消灭旧版 4 层猴子补丁与双 1s 定时器，全部由单一 domScheduler 驱动（非迷宫态自动降频休眠）；
// - 地图刷新采用 computeMapFingerprint(map) 轻量签名，指纹未变时跳过 beacons.apply()；
// - 彻底修复 QUICK_RESTART_HEADER_ID 未定义 Bug（直接使用 DOM_IDS.QUICK_RESTART_HEADER）；
// - 销毁 destroy() 时完整落盘、终止 Worker、取消定时器/Observer、移除自有 DOM/样式并安全恢复自有 WS 钩子。

import {
  COMBAT_ONE_SECOND_NS,
  COMBAT_UPGRADE_ON_HOVER,
  DEFAULT_COMBAT_SIM_TRIALS,
  DOM_CLASSES,
  DOM_IDS,
  ETA_INFINITE_TEXT,
  LABYRINTH_ABILITY_NAME_ZH_MAP,
  LABYRINTH_COMBAT_ROOM_TYPE,
  LABYRINTH_DESCEND_ROOM_TYPE,
  LABYRINTH_MONSTER_NAME_ZH_BY_TAIL,
  LABYRINTH_MONSTER_NAME_ZH_MAP,
  LABYRINTH_SKILLING_ROOM_TYPE,
  LABYRINTH_TREASURE_ROOM_TYPE,
  ROOM_DURATION_SECONDS,
  normalizeCombatSimTrials,
  t
} from "./core/config.js";
import { createDomScheduler } from "./core/dom-scheduler.js";
import {
  clamp01,
  createCharacterStorage,
  finiteNumber,
  getContainerEntries,
  getContainerValue,
  hashString,
  positiveNumber,
  stableStringify
} from "./core/utils.js";
import { createWsBus } from "./core/ws-bus.js";

import {
  buildMaxEnhancementByItem,
  createCharacterSnapshot,
  getAbilityDetailByHrid,
  getActiveCombatCommunityBuffs,
  getActiveGuildCombatShrineLevels,
  getCombatUpgradeOptions,
  getCurrentEquippedCombatItems,
  getItemDetailByHrid,
  getLabyrinthCrateSelection,
  isUsableCombatRoomLoadout,
  mergeLabyrinthUpgradeLevels,
  parseWearableReference,
  readLabyrinthUpgradeLevelsFromState,
  resolveCombatRoomLoadout,
  resolveLoadoutWearableMap,
  resolveUpgradeLevelsWithStorage
} from "./game/character-snapshot.js";
import { createFingerprintTracker } from "./game/fingerprint.js";
import { createGameTimingLoader } from "./game/game-timing.js";
import { createStateReader } from "./game/state-reader.js";

import {
  createCombatRunner,
  createMonsterCombatTemplate,
  getAccuracyRating,
  getCombatStyleHrid,
  getDamageTypeHrid,
  getEvasionRating,
  getMaxDamage,
  getResistance
} from "./engine/combat-runner.js";
import { createCombatWorkerPool } from "./engine/combat-worker-pool.js";
import { createCurveEngine } from "./engine/curve-engine.js";
import { createCurveStore } from "./engine/curve-store.js";
import * as experiencePolicy from "./engine/experience-policy.js";
import * as restartModelModule from "./engine/restart-model.js";
import {
  computeEnhancingClearStats,
  computeNonEnhancingClearStats,
  createRoomRewardPreview,
  createSkillingSolver,
  formatEtaText,
  getBadgeColor
} from "./engine/skilling-solver.js";

import { apply as applyBeacons } from "./planner/beacons.js";
import { plan as planPath } from "./planner/path-solver.js";
import { applyShrouds, getRoomTypeKey, getShroudSuccessRate } from "./planner/rules.js";
import { createDeepPlannerHost, defaultScheduler } from "./planner/worker-host.js";

import { createArchiveController } from "./live/archive.js";
import {
  createProgressTracker,
  formatLiveEstimateTitle,
  getEffectiveRestartTiming,
  getLabyrinthDisplaySignature,
  getRestartAdviceState
} from "./live/progress-tracker.js";
import { createQuickRestartController } from "./live/quick-restart.js";
import {
  createRoomLogTracker,
  getCombatMonsterDisplayName,
  getCurrentCombatRoomContext,
  getCurrentSkillingRoomContext
} from "./live/room-log.js";

import {
  createAutomationSolver,
  createCalculationRunSnapshot,
  getAutomationCombatBaseLevel,
  resolveAutomationSkipThreshold
} from "./features/automation-solver.js";
import * as externalBridgeModule from "./features/external-bridge.js";
import { computeMapFingerprint, computeMapHoverFingerprint, readMap } from "./features/map-reader.js";
import { createResultsStore } from "./features/results-store.js";
import { createTokenController } from "./features/tokens.js";

import { createAutomationView } from "./ui/automation-view.js";
import { createCompanionTools } from "./ui/companion-tools.js";
import { createDistributionView } from "./ui/distribution-view.js";
import { createHistoryView } from "./ui/history-view.js";
import { createPlannerPanel } from "./ui/planner-panel.js";
import { ensureThemeStyle, removeThemeStyle } from "./ui/theme.js";
import { createTokenView } from "./ui/token-view.js";
import { createRoomPreviewTooltip, destroyTooltipDelegate, installTooltipDelegate } from "./ui/tooltip.js";

const GLOBAL_HANDLE_KEY = "__mwiLabyrinthAssistant";
const LIVE_ROOM_CARD_ID = "mwi-labyrinth-calc-live-card";
const LIVE_ACTION_RATE_COLOR = "#90ee90";
const LIVE_ACTION_RATE_FONT_SIZE = "12px";

// 仅保留影响迷宫胜率且不含高频动态噪声（经验/成就计数/消耗品时间戳）的稳定字典
const SIGNATURE_DICT_KEYS = Object.freeze([
  "characterLoadoutDict",
  "characterTalismanMap",
  "noncombatStats",
  "abilityCombatTriggersDict",
  "characterHouseRoomDict",
  "guildBuildingLevelDict",
  "guildActionTypeBuffsDict",
  "equipmentActionTypeBuffsDict",
  "communityActionTypeBuffsDict",
  "houseActionTypeBuffsDict",
  "achievementActionTypeBuffsDict",
  "mooPassActionTypeBuffsDict"
]);

const SIGNATURE_REF_KEYS = Object.freeze([
  ...SIGNATURE_DICT_KEYS,
  "characterAbilityMap",
  "characterAchievementMap",
  "communityBuffs",
  "mooPassBuffs",
  "characterSkillMap",
  "characterItemMap",
  "characterItemByLocationMap",
  "characterSetting",
  "characterInfo",
  "character",
  "characterGuildBuffDict"
]);

const COMBAT_STYLE_ZH = Object.freeze({
  "/combat_styles/stab": "刺击",
  "/combat_styles/slash": "劈砍",
  "/combat_styles/smash": "钝击",
  "/combat_styles/ranged": "远程",
  "/combat_styles/magic": "魔法"
});

const DAMAGE_TYPE_ZH = Object.freeze({
  "/damage_types/water": { name: "水系", mitigation: "水系抗性" },
  "/damage_types/nature": { name: "自然系", mitigation: "自然抗性" },
  "/damage_types/fire": { name: "火系", mitigation: "火系抗性" },
  "/damage_types/physical": { name: "物理", mitigation: "护甲" }
});

function isCalculableRoom(room) {
  return Boolean(
    room && (room.roomType === LABYRINTH_COMBAT_ROOM_TYPE || room.roomType === LABYRINTH_SKILLING_ROOM_TYPE)
  );
}

function stripQueueFromFingerprint(fp) {
  const qIdx = fp.indexOf("|q:");
  if (qIdx < 0) return fp;
  const cIdx = fp.indexOf("|c:", qIdx);
  return cIdx < 0 ? fp : `${fp.slice(0, qIdx)}${fp.slice(cIdx)}`;
}

let cachedRoomGridParent = null;
let cachedRoomGridDoc = null;

function findRoomGridCells(doc, totalCells) {
  if (!doc?.querySelectorAll || totalCells <= 0) return [];
  if (cachedRoomGridDoc === doc && cachedRoomGridParent?.isConnected) {
    const quick = [...cachedRoomGridParent.children].filter((el) =>
      String(el.className || "").includes("LabyrinthPanel_roomCell")
    );
    if (quick.length === totalCells) return quick;
  }
  const allCells = [...doc.querySelectorAll('div[class*="LabyrinthPanel_roomCell"]')];
  if (!allCells.length) {
    cachedRoomGridParent = null;
    return [];
  }
  const parentCount = new Map();
  for (const cell of allCells) {
    const parent = cell.parentElement;
    if (parent) parentCount.set(parent, (parentCount.get(parent) || 0) + 1);
  }
  const candidates = [];
  for (const [parent, count] of parentCount.entries()) {
    if (count === totalCells) candidates.push(parent);
  }
  if (!candidates.length) {
    cachedRoomGridParent = null;
    return [];
  }
  const preferred =
    candidates.find((parent) =>
      parent.querySelector('svg[aria-label="Exit"], use[href$="#flag"], use[xlink\\:href$="#flag"]')
    ) || candidates[0];
  cachedRoomGridDoc = doc;
  cachedRoomGridParent = preferred;
  return [...preferred.children].filter((el) => String(el.className || "").includes("LabyrinthPanel_roomCell"));
}

function getLoadoutWeaponMetaForRoom(state, initClientData, room) {
  const loadoutInfo = resolveCombatRoomLoadout(state, room);
  const loadout = loadoutInfo?.loadout;
  const useCurrent = loadoutInfo?.source === "current";
  if (!useCurrent && !isUsableCombatRoomLoadout(loadout)) return null;

  const resolvedMap = useCurrent
    ? new Map(getCurrentEquippedCombatItems(state).map((item) => [item.locationHrid, item]))
    : resolveLoadoutWearableMap(state, loadout, buildMaxEnhancementByItem(state));
  let styleHrid = "";
  let damageTypeHrid = "";
  for (const slotKey of ["/item_locations/two_hand", "/item_locations/main_hand"]) {
    const entry = resolvedMap.get(slotKey) || parseWearableReference(loadout?.wearableMap?.[slotKey]);
    if (!entry?.itemHrid) continue;
    const baseStats = getItemDetailByHrid(state, initClientData, entry.itemHrid)?.equipmentDetail?.combatStats || {};
    if (!styleHrid) {
      styleHrid = String(baseStats.combatStyleHrids?.[0] || baseStats.combatStyleHrid || "");
    }
    if (!damageTypeHrid && typeof baseStats.damageType === "string") {
      damageTypeHrid = baseStats.damageType;
    }
    if (styleHrid && damageTypeHrid) break;
  }
  return styleHrid || damageTypeHrid ? { styleHrid, damageTypeHrid } : null;
}

function buildCombatPreview(state, room, initClientData, result = null) {
  if (!room || room.roomType !== LABYRINTH_COMBAT_ROOM_TYPE || !room.monsterHrid) return null;
  const monster = initClientData?.combatMonsterDetailMap?.[room.monsterHrid];
  const baseDetails = monster?.combatDetails;
  if (!baseDetails?.combatStats) return null;

  const scaledTemplate = createMonsterCombatTemplate(initClientData, room);
  const details = scaledTemplate?.combatDetails || baseDetails;
  const stats = details.combatStats || baseDetails.combatStats;
  const roomLevel = positiveNumber(room?.recommendedLevel, positiveNumber(baseDetails.combatLevel, 100));
  const combatLevel = Math.max(1, Math.floor(roomLevel));
  const baseCombatLevel = positiveNumber(baseDetails.combatLevel, combatLevel);
  const abilityLevelScale = roomLevel / Math.max(1, baseCombatLevel);

  const styleHrid = getCombatStyleHrid(stats);
  const damageTypeHrid = getDamageTypeHrid(stats);
  const weaponMeta = getLoadoutWeaponMetaForRoom(state, initClientData, room);
  const currentStats = state?.combatUnit?.combatDetails?.combatStats || null;
  const targetStyleHrid = weaponMeta?.styleHrid || getCombatStyleHrid(currentStats);
  const targetDamageTypeHrid = weaponMeta?.damageTypeHrid || getDamageTypeHrid(currentStats);

  const styleName = COMBAT_STYLE_ZH[styleHrid] || t("unknown");
  const targetStyleName = COMBAT_STYLE_ZH[targetStyleHrid] || t("unknown");
  const damageMeta = DAMAGE_TYPE_ZH[damageTypeHrid] || { name: t("unknown"), mitigation: "护甲" };
  const targetDamageMeta = DAMAGE_TYPE_ZH[targetDamageTypeHrid] || { name: t("unknown"), mitigation: "护甲" };
  const attackIntervalNs = positiveNumber(details.attackInterval || stats.attackInterval, COMBAT_ONE_SECOND_NS);
  const abilityMap = initClientData?.abilityDetailMap || {};

  const abilities = [];
  for (const rawAbility of Array.isArray(monster?.abilities) ? monster.abilities : []) {
    if (!rawAbility?.abilityHrid) continue;
    const abilityHrid = String(rawAbility.abilityHrid);
    const detail =
      getAbilityDetailByHrid(state, initClientData, abilityHrid) || getContainerValue(abilityMap, abilityHrid);
    const tail = abilityHrid.split("/").pop() || abilityHrid;
    abilities.push({
      level: Math.max(1, Math.round(positiveNumber(rawAbility.level, 1) * abilityLevelScale)),
      name: String(LABYRINTH_ABILITY_NAME_ZH_MAP[abilityHrid] || detail?.name || tail)
    });
  }

  const tail = String(room.monsterHrid).split("/").pop() || "";
  return {
    type: "combat",
    room,
    monsterHrid: room.monsterHrid,
    combatExperience: result?.combatExperience,
    upgradeImpact: result?.upgradeImpact,
    experiencePerHour: result?.experiencePerHour,
    experiencePerRoom: result?.experiencePerRoom,
    clearChance: result?.clearChance,
    expectedSecondsPerClear: result?.expectedSecondsPerClear,
    monsterName: String(
      LABYRINTH_MONSTER_NAME_ZH_BY_TAIL[tail] ||
        LABYRINTH_MONSTER_NAME_ZH_MAP[room.monsterHrid] ||
        monster?.name ||
        tail ||
        room.monsterHrid
    ),
    baseCombatLevel: combatLevel,
    styleLabel: styleName,
    damageTypeLabel: damageMeta.name,
    attackIntervalSeconds: attackIntervalNs / COMBAT_ONE_SECOND_NS,
    totalCastSpeed: finiteNumber(details.totalCastSpeed, finiteNumber(baseDetails.totalCastSpeed, 0)),
    styleAccuracyLabel: `${styleName}命中`,
    styleDamageLabel: `${styleName}伤害`,
    maxHitpoints: positiveNumber(details.maxHitpoints, 1),
    maxManapoints: positiveNumber(details.maxManapoints, 1),
    styleAccuracy: getAccuracyRating(details, styleHrid),
    styleDamage: getMaxDamage(details, styleHrid),
    defensiveMaxDamage: positiveNumber(details.defensiveMaxDamage, 0),
    targetEvasionLabel: `${targetStyleName}闪避`,
    targetEvasionRating: getEvasionRating(details, targetStyleHrid),
    targetMitigationLabel: targetDamageMeta.mitigation,
    targetMitigationValue: getResistance(details, targetDamageTypeHrid),
    totalThreat: positiveNumber(details.totalThreat, 100),
    rewardPreview: createRoomRewardPreview(state, room),
    failureReason: String(result?.combatMeta?.failureReason || ""),
    liveCombatBaseline:
      result?.combatMeta && Number.isFinite(Number(result.combatMeta.trials)) && Number(result.combatMeta.trials) > 0
        ? {
            trials: result.combatMeta.trials,
            successes: result.combatMeta.successes,
            failedByDeath: result.combatMeta.failedByDeath,
            failedByTimeout: result.combatMeta.failedByTimeout,
            totalSpentSeconds: result.combatMeta.totalSpentSeconds,
            minElapsedSeconds: result.combatMeta.minElapsedSeconds,
            maxElapsedSeconds: result.combatMeta.maxElapsedSeconds,
            durationM2SecondsSquared: result.combatMeta.durationM2SecondsSquared,
            durationSuccessComomentSeconds: result.combatMeta.durationSuccessComomentSeconds
          }
        : null,
    combatModelSignature: result?.combatMeta?.modelSignature || null,
    profileHash: String(result?.combatMeta?.profileHash || ""),
    roomKey: String(result?.combatMeta?.roomKey || ""),
    abilities
  };
}

function buildRewardOnlyPreview(state, room) {
  const rewardPreview = createRoomRewardPreview(state, room);
  if (!rewardPreview) return null;
  const type = String(room?.roomType || "");
  const title =
    type === LABYRINTH_TREASURE_ROOM_TYPE
      ? t("treasureRoomPreview")
      : type === LABYRINTH_DESCEND_ROOM_TYPE
        ? t("floorExitPreview")
        : t("roomPreview");
  return { type: "reward-only", room, title, rewardPreview };
}

function createRestartModelAdapter() {
  return {
    ...restartModelModule,
    solveSkilling: restartModelModule.solveSkillingRestart,
    solve: restartModelModule.solveSkillingRestart,
    calibrateFromStats(rawStats, duration = ROOM_DURATION_SECONDS) {
      const stats = restartModelModule.extractBaselineCombatStats(rawStats);
      if (!stats) return null;
      const meanSpent = Math.max(1, stats.meanSpentSeconds);
      const drift = 1 / meanSpent;
      const sigma = 0.08 * Math.sqrt(drift);
      const deathHazard = stats.failedByDeath > 0 ? stats.failedByDeath / Math.max(1, stats.totalSpentSeconds) : 0;
      return {
        stats,
        freshChance: stats.clearChance,
        lowConfidence: stats.trials < restartModelModule.MIN_PRIOR_TRIALS,
        dominantFailure: stats.dominantFailure,
        drift,
        sigma,
        deathHazard,
        duration
      };
    },
    clearProbability(remainingHpRatio, remainingSeconds, drift, sigma, deathHazard) {
      if (remainingHpRatio <= 0) return 1;
      if (remainingSeconds <= 0) return 0;
      const expectedSec = drift > 0 ? remainingHpRatio / drift : Infinity;
      const stdSec = Math.max(1, (sigma * Math.sqrt(Math.max(1, remainingSeconds))) / Math.max(1e-6, drift));
      const timeProb = restartModelModule.normalCdf((remainingSeconds - expectedSec) / stdSec);
      const survive = Math.exp(-Math.max(0, deathHazard) * Math.min(remainingSeconds, expectedSec));
      return clamp01(timeProb * survive);
    },
    solveCombatRestart(rawStats, opts = {}) {
      return {
        evaluate(stateInput) {
          return restartModelModule.evaluateCombatBaselineState(rawStats, stateInput, opts);
        }
      };
    }
  };
}

export function createAssistant(options = {}) {
  const doc = options.doc ?? globalThis.document;
  const win = options.win ?? globalThis.window ?? globalThis;
  const restartAdviceEnabled = options.enableRestartAdvice !== false;
  const autoStart = options.start !== false;

  let destroyed = false;
  let inputRevision = 0;
  let previousIdentity = "";
  let previousCalcSignature = null;
  let lastProfileCheckRevision = -1;
  let lastProfileCheckIdentity = "";
  let lastProfileCheckDone = false;

  // 地图指纹与路线连续性状态（零 JSON.stringify(map.cells)）
  let lastMapFingerprint = "";
  let lastMapHoverFingerprint = "";
  let lastBeaconItemSig = "";
  let lastGrid = null;
  let lastNodes = [];
  let previousRoute = null;
  let previousQueue = [];
  let routeTerrainSig = "";

  // 主计算运行态与当前楼层缓存
  let manualUpdateRunning = false;
  let activeFloorRun = null;
  const latestRoomEstimates = new Map();
  let lastRestoreSig = "";
  let lastRestoreCells = null;
  let lastExitCellBound = null;
  let lastExitFloorBound = null;
  let controlUi = null;
  let plannerVisible = false;

  // 计算签名引用短路缓存
  let lastSigRefs = null;
  let lastSigIdentity = "";
  let lastSigFloorStartedAt;
  let lastSigFloorNumber;
  let lastSigCratesKey = "";
  let lastSigInitReady = false;
  let lastSigResult = "";
  let cachedActionNameEl = null;
  let progressTracker = null;
  let unsubSettingUpdated = null;
  let unsubInitCharacterData = null;

  // ---------- Layer 1 & 2: 核心总线、状态读取、指纹、计时 ----------
  const getIdentity = (stateOverride = null) => {
    if (options.identity) return String(options.identity);
    try {
      const state = stateOverride || stateReader?.getGameState?.();
      return String(state?.character?.id ?? state?.characterId ?? "");
    } catch {
      return "";
    }
  };

  const storage =
    options.storage ||
    createCharacterStorage(
      () => getIdentity(),
      () => win?.localStorage
    );

  const domScheduler = createDomScheduler({ doc, win });
  const stateReader = createStateReader({ doc, win, storage });
  const wsBus = createWsBus({
    targetWindow: win,
    getGameState: () => stateReader.getGameState(),
    peekGameState: () => stateReader.peekGameState()
  });
  const fingerprintTracker = createFingerprintTracker({
    getCachedInitClientDataRaw: () => stateReader.getCachedInitClientDataRaw(),
    storage
  });
  const gameTimingLoader = createGameTimingLoader({ doc, win });

  // ---------- Layer 3: 计算引擎与多核 Worker 池 ----------
  const combatWorkerPool = createCombatWorkerPool({
    win,
    storage,
    stateReader,
    scheduler: defaultScheduler,
    getIdentity,
    hasExternalForegroundWork: () => manualUpdateRunning || automationSolver.isRunning()
  });

  const skillingSolver = createSkillingSolver({ stateReader, storage, fingerprintTracker });
  const curveStore = createCurveStore({ indexedDB: win?.indexedDB });
  const isElementVisible = (el) => {
    if (!el || !el.isConnected) return false;
    if (typeof el.closest === "function" && el.closest("[hidden]")) return false;
    if (typeof el.getClientRects === "function") return el.getClientRects().length > 0;
    return true;
  };
  const isLabyrinthSurfaceVisible = () => {
    if (!doc || doc.hidden) return false;
    const candidates = doc.querySelectorAll?.(
      '[class*="LabyrinthPanel_roomGrid"], [class*="LabyrinthPanel_automationTable"]'
    );
    if (!candidates?.length) return false;
    for (const el of candidates) {
      if (isElementVisible(el)) return true;
    }
    return false;
  };
  const curveEngine = createCurveEngine({
    workerPool: combatWorkerPool,
    skillingSolver,
    curveStore,
    fingerprintTracker,
    stateReader,
    storage,
    win,
    doc,
    getIdentity,
    getTargetTrials: () => DEFAULT_COMBAT_SIM_TRIALS,
    isSurfaceActive: isLabyrinthSurfaceVisible,
    isPausedByLiveCombat: () => Boolean(progressTracker?.isInLiveCombat?.())
  });
  const combatRunner = createCombatRunner({
    curveEngine,
    workerPool: combatWorkerPool,
    fingerprintTracker,
    stateReader,
    storage
  });

  // ---------- Layer 4: 收益规划 Worker 宿主 ----------
  const plannerHost = createDeepPlannerHost({
    window: win,
    scheduler: defaultScheduler
  });

  // ---------- Layer 6 (前置依赖): 外部桥接与结果持久化 ----------
  const hostNetwork = externalBridgeModule.createPlannerHostNetwork(win);
  const externalBridge = Object.freeze({
    ...externalBridgeModule,
    hostNetwork,
    openRoomInOptimizer: (roomSpec, extra = {}) =>
      externalBridgeModule.openRoomInOptimizer(roomSpec, {
        getGameState: () => stateReader.getGameState(),
        getInitClientData: () => stateReader.getInitClientData(),
        hostNetwork,
        storage,
        win,
        ...extra
      })
  });
  const sidebarController = externalBridgeModule.createPlannerSidebarController({
    hostNetwork,
    getGameState: () => stateReader.getGameState(),
    getInitClientData: () => stateReader.getInitClientData(),
    doc,
    win
  });

  function clearDisplayedBadgesAndPreviews() {
    previewTooltip?.hide?.();
    latestRoomEstimates.clear();
    lastRestoreSig = "";
    lastRestoreCells = null;
    lastExitCellBound = null;
    lastExitFloorBound = null;
    if (!doc) return;
    for (const cell of doc.querySelectorAll('div[class*="LabyrinthPanel_roomCell"]')) {
      cell.querySelector(`.${DOM_CLASSES.BADGE}`)?.remove();
      previewTooltip?.unbindCellPreview?.(cell);
    }
  }

  const resultsStore = createResultsStore({
    storage,
    getIdentity,
    getGameState: () => stateReader.getGameState(),
    getInitClientData: () => stateReader.getInitClientData(),
    getLatestCombatProfileHash: (hrid) => fingerprintTracker.getLatestCombatProfileHash(hrid),
    getLatestSkillProfileKey: (hrid) => fingerprintTracker.getLatestSkillProfileKey(hrid),
    getShroudSuccessRate,
    getRoomTypeKey,
    resolveSkipThreshold: (typeKey, state) => resolveAutomationSkipThreshold(null, typeKey, state),
    getCombatBaseLevel: (state) => getAutomationCombatBaseLevel(state),
    isCalculableRoom,
    onRoomScopeChanged: () => clearDisplayedBadgesAndPreviews(),
    win,
    doc
  });

  // ---------- Layer 5: 实时追踪、快速重开、房间日志、挑战档案 ----------
  const roomLog = createRoomLogTracker({
    wsBus,
    storage,
    getIdentity,
    getGameState: () => stateReader.getGameState(),
    getInitClientData: () => stateReader.getInitClientData(),
    getLabyrinthUpgradeLevels: () => resolveUpgradeLevelsWithStorage(stateReader.getGameState(), storage),
    onChange: () => historyView?.refresh?.(),
    win,
    doc
  });

  const restartModel = createRestartModelAdapter();
  const quickRestart = createQuickRestartController({
    getGameState: () => stateReader.getGameState(),
    getGamePageInstance: () => stateReader.getGamePageInstance(),
    getLatestEstimate: () => progressTracker.getLatestEstimate(),
    getAdviceState: (est) => getRestartAdviceState(est, restartAdviceEnabled),
    getGameTravelTiming: () => gameTimingLoader.get(),
    isEnabled: () => restartAdviceEnabled,
    onRender: (state) => {
      syncLiveRoomCard(progressTracker.getLatestEstimate(), state);
      syncQuickRestartHeaderBadge(state);
    }
  });

  progressTracker = createProgressTracker({
    wsBus,
    getGameState: () => stateReader.getGameState(),
    getInitClientData: () => stateReader.getInitClientData(),
    getIdentity,
    getInputRevision: () => inputRevision,
    getGameTravelTiming: () => gameTimingLoader.get(),
    loadGameTravelTiming: () => gameTimingLoader.load(),
    isRestartAdviceEnabled: () => restartAdviceEnabled,
    getCombatSimTrials: () => DEFAULT_COMBAT_SIM_TRIALS,
    isManualUpdateRunning: () => manualUpdateRunning,
    restartModel,
    combatWorkerPool,
    skillingMath: { computeEnhancingClearStats, computeNonEnhancingClearStats },
    fingerprintTracker,
    curveLookup: curveEngine,
    resultsStore,
    getCurrentSkillingRoomContext,
    getCurrentCombatRoomContext,
    getCombatMonsterDisplayName,
    isCalculableRoom,
    onLiveUpdate: (estimate, presentation) => {
      curveEngine.setLiveCombatPaused?.(progressTracker.isInLiveCombat());
      upsertLiveActionRateDisplay(presentation.text, presentation.title, presentation.adviceState);
      syncLiveRoomCard(estimate);
      syncQuickRestartHeaderBadge();
    },
    onLiveClear: () => {
      curveEngine.setLiveCombatPaused?.(false);
      removeLiveActionRateDisplay();
      syncLiveRoomCard(null);
      syncQuickRestartHeaderBadge();
    },
    onQuickRestartNotify: (kind, state) => {
      if (kind === "action_packet") quickRestart.notifyActionPacket();
      else quickRestart.syncOnState(state);
    },
    onAutoRecalcRooms: (roomKeys) => {
      if (!destroyed && roomKeys.length && isLabyrinthSurfaceVisible()) {
        void runManualUpdate({ trigger: "auto-new-tiles", roomKeys });
      }
    },
    onRoomCleared: (roomKey, state) => {
      clearSingleRoomDisplay(state, roomKey);
    },
    onTransition: (_sig, { preserveTooltip } = {}) => {
      if (preserveTooltip) {
        latestRoomEstimates.clear();
        lastRestoreSig = "";
        lastRestoreCells = null;
        lastExitCellBound = null;
        lastExitFloorBound = null;
        for (const cell of doc?.querySelectorAll?.('div[class*="LabyrinthPanel_roomCell"]') || []) {
          cell.querySelector(`.${DOM_CLASSES.BADGE}`)?.remove();
        }
      } else {
        clearDisplayedBadgesAndPreviews();
      }
    }
  });

  // 非迷宫战斗期间门控跳过高频消息，消除普通副本与日常挂机 24/7 重复 JSON.parse
  wsBus.setTypeGate?.(["battle_updated", "battle_consumable_ability_updated"], () =>
    Boolean(progressTracker?.isInLiveCombat?.())
  );
  wsBus.setTypeGate?.(["actions_updated"], () => Boolean(quickRestart.hasActiveSession()));
  wsBus.setTypeGate?.(["new_battle"], () => {
    const peek = stateReader.peekGameState();
    return (
      !peek ||
      Boolean(
        peek.characterLabyrinth || progressTracker?.isInLiveCombat?.() || progressTracker?.isLiveContextActive?.()
      )
    );
  });

  const archiveController = createArchiveController({
    wsBus,
    getGameState: () => stateReader.getGameState(),
    useExternalTick: true,
    indexedDB: win?.indexedDB,
    win
  });

  // ---------- Layer 6: 自动化求解器与代币控制器 ----------
  const automationSolver = createAutomationSolver({
    getGameState: () => stateReader.getGameState(),
    getInitClientData: () => stateReader.getInitClientData(),
    getIdentity,
    getInputRevision: () => inputRevision,
    getExperienceRevision: () => resultsStore.getExperienceRevision(),
    getCombatParallelism: () => combatWorkerPool.getParallelism(),
    getActiveWorkerCount: () => combatWorkerPool.getConcurrencyState().active,
    combatWorkerPool,
    storage,
    fingerprintTracker,
    evaluateSkillingRoom: ({ state, initClientData, room, maxEnhancementByItem, ...rest }) =>
      skillingSolver.evaluateSkillingRoom(state, initClientData, room, maxEnhancementByItem, rest),
    evaluateCombatRoom: ({ state, initClientData, room, maxEnhancementByItem, trials, cacheKey, ...rest }) =>
      combatRunner.evaluateCombatRoom(state, initClientData, room, maxEnhancementByItem, null, trials, cacheKey, rest),
    buildCombatPreview,
    onReleaseIdleWorkers: (delayMs) => combatWorkerPool.scheduleIdleRelease(delayMs)
  });

  let tokenView = null;
  const tokenController = createTokenController({
    getGameState: () => stateReader.getGameState(),
    getInitClientData: () => stateReader.getInitClientData(),
    getItemDetailByHrid,
    indexedDB: win?.indexedDB,
    doc,
    onUpdate: (snapshot) => tokenView?.refresh?.(snapshot)
  });

  // ---------- Layer 7: 全部 UI 视图装配 ----------
  const previewTooltip = createRoomPreviewTooltip({
    doc,
    win,
    stateReader,
    skillingSolver,
    combatRunner,
    combatWorkerPool,
    experiencePolicy,
    resultsStore,
    externalBridge
  });

  const companionTools = createCompanionTools({ doc, win, externalBridge, storage });
  const historyView = createHistoryView({ doc, win, storage, roomLog });
  const distributionView = createDistributionView({
    doc,
    win,
    storage,
    stateReader,
    combatRunner,
    skillingSolver,
    fingerprintTracker,
    onVisibilityChange: (visible) => {
      if (controlUi?.distCheckbox) controlUi.distCheckbox.checked = visible;
    }
  });
  const automationView = createAutomationView({
    doc,
    win,
    stateReader,
    automationSolver,
    resultsStore,
    previewTooltip,
    externalBridge,
    companionTools,
    storage,
    curveEngine,
    getIdentity
  });
  tokenView = createTokenView({ doc, win, tokenController });

  function resolveUpdateCharacterSettingHandler() {
    const gamePage = stateReader.getGamePageInstance();
    if (typeof gamePage?.handleUpdateCharacterSetting === "function") {
      return (patch) => gamePage.handleUpdateCharacterSetting(patch);
    }
    const panelEl = doc?.querySelector?.('div[class*="LabyrinthPanel_labyrinthPanel"]');
    if (panelEl) {
      const reactKey = Object.keys(panelEl).find((key) => key.startsWith("__reactFiber$"));
      let fiber = reactKey ? panelEl[reactKey] : null;
      for (let depth = 0; fiber && depth < 16; depth += 1) {
        const inst = fiber.stateNode;
        if (typeof inst?.props?.updateCharacterSettingHandler === "function") {
          return (patch) => inst.props.updateCharacterSettingHandler(patch);
        }
        if (typeof inst?.handleManualPathIgnoreSkipChange === "function") {
          return (patch) =>
            inst.handleManualPathIgnoreSkipChange({
              target: { value: patch?.labyrinthManualPathIgnoreSkip ? "yes" : "no" }
            });
        }
        fiber = fiber.return;
      }
    }
    return null;
  }

  const plannerPanel = doc
    ? createPlannerPanel({
        doc,
        win,
        storage,
        plannerHost,
        onStrategyChange: () => domScheduler.scheduleNow(),
        onManualPathIgnoreSkipChange: (next) => {
          const updateSetting = resolveUpdateCharacterSettingHandler();
          if (!updateSetting) return false;
          try {
            updateSetting({ labyrinthManualPathIgnoreSkip: Boolean(next) });
            return true;
          } catch {
            return false;
          }
        }
      })
    : Object.freeze({
        element: null,
        calculationHost: () => null,
        liveRoomHost: () => null,
        update() {},
        updateReveal() {},
        syncManualPathIgnoreSkip() {},
        error() {},
        hide() {},
        destroy() {}
      });

  function syncManualPathIgnoreSkip(stateOverride = null, settingOverride = null) {
    const state = stateOverride || stateReader.getGameState();
    const setting = settingOverride || state?.characterSetting;
    plannerPanel.syncManualPathIgnoreSkip?.({
      available: Boolean(resolveUpdateCharacterSettingHandler()),
      enabled: Boolean(setting?.labyrinthManualPathIgnoreSkip)
    });
  }

  // ---------- 顶部动作栏单行提示 & 侧栏实时房间卡 + 快速重开单按钮 ----------

  function getLiveActionRateHost() {
    if (!doc) return null;
    if (!cachedActionNameEl?.isConnected || !cachedActionNameEl.matches?.("div[class*='Header_actionName']")) {
      cachedActionNameEl = doc.querySelector("div[class*='Header_actionName']");
    }
    if (!cachedActionNameEl) return null;
    return cachedActionNameEl.querySelector("div[class*='Header_displayName']") || cachedActionNameEl;
  }

  function removeLiveActionRateDisplay() {
    doc?.getElementById?.(DOM_IDS.LIVE_ACTION_RATE)?.remove();
  }

  function upsertLiveActionRateDisplay(text, title, adviceState = "unavailable") {
    const host = getLiveActionRateHost();
    if (!host || !doc) return false;
    let node = doc.getElementById(DOM_IDS.LIVE_ACTION_RATE);
    if (!node || node.parentElement !== host) {
      node?.remove();
      node = doc.createElement("span");
      node.id = DOM_IDS.LIVE_ACTION_RATE;
      node.className = DOM_CLASSES.LIVE_ACTION_RATE;
      node.style.whiteSpace = "nowrap";
      node.style.fontSize = LIVE_ACTION_RATE_FONT_SIZE;
      host.append(node);
    }
    if (node.textContent !== text) node.textContent = text;
    if (node.dataset.restartAdvice !== adviceState) node.dataset.restartAdvice = adviceState;
    const nextColor = adviceState === "restart" ? "#e9c487" : LIVE_ACTION_RATE_COLOR;
    if (node.style.color !== nextColor) node.style.color = nextColor;
    const nextTitle = title || "";
    if (node.title !== nextTitle) node.title = nextTitle;
    return true;
  }

  // 修复旧版 QUICK_RESTART_HEADER_ID 未定义 Bug：统一使用 DOM_IDS.QUICK_RESTART_HEADER
  function syncQuickRestartHeaderBadge(stateOverride = null) {
    if (!doc) return;
    const existing = doc.getElementById(DOM_IDS.QUICK_RESTART_HEADER);
    if (!quickRestart.hasActiveSession()) {
      existing?.remove();
      return;
    }
    const state = stateOverride || stateReader.getGameState();
    const qr = quickRestart.getView(state, progressTracker.getLatestEstimate());
    if (!qr.visible || !qr.compactLabel) {
      existing?.remove();
      return;
    }
    const host = getLiveActionRateHost();
    if (!host) return;
    let node = existing;
    if (!node || node.parentElement !== host) {
      node?.remove();
      node = doc.createElement("span");
      node.id = DOM_IDS.QUICK_RESTART_HEADER;
      node.style.whiteSpace = "nowrap";
      host.append(node);
    }
    if (node.textContent !== qr.compactLabel) node.textContent = qr.compactLabel;
  }

  function isLiveHeaderDetached() {
    const host = getLiveActionRateHost();
    if (!host || !doc) return false;
    if (progressTracker.getLatestEstimate()) {
      const rateNode = doc.getElementById(DOM_IDS.LIVE_ACTION_RATE);
      if (!rateNode || rateNode.parentElement !== host) return true;
    }
    if (quickRestart.hasActiveSession()) {
      const qr = quickRestart.getView();
      if (qr?.visible && qr.compactLabel) {
        const qrNode = doc.getElementById(DOM_IDS.QUICK_RESTART_HEADER);
        if (!qrNode || qrNode.parentElement !== host) return true;
      }
    }
    return false;
  }

  function formatCombatPct(v) {
    return `${Math.round(clamp01(v) * 100)}%`;
  }

  function formatSkillingPct(v) {
    return `${(clamp01(v) * 100).toFixed(1)}%`;
  }

  function syncLiveRoomCard(estimate, stateOverride = null) {
    if (!doc || destroyed) return;
    const state = stateOverride && typeof stateOverride === "object" ? stateOverride : stateReader.getGameState();
    const qr = quickRestart.getView(state, estimate) || { visible: false };
    const host = plannerPanel.liveRoomHost?.() || doc.getElementById(DOM_IDS.CALC_DOCK);
    let card = doc.getElementById(LIVE_ROOM_CARD_ID);
    if (!host || (!estimate && !qr.visible)) {
      if (card && !card.hidden) card.hidden = true;
      return;
    }
    if (!host.isConnected || host.closest?.("[hidden]")) {
      return;
    }

    if (!card || card.parentElement !== host) {
      card?.remove();
      card = doc.createElement("section");
      card.id = LIVE_ROOM_CARD_ID;
      card.className = "mwi-labyrinth-calc-live-card";
      card.setAttribute("aria-label", "当前房间实时胜率");

      const actions = doc.createElement("div");
      actions.className = "mwi-labyrinth-calc-live-card__actions";
      actions.hidden = true;

      const actionRow = doc.createElement("div");
      actionRow.className = "mwi-labyrinth-calc-live-card__action-row";
      const restartBtn = doc.createElement("button");
      restartBtn.type = "button";
      restartBtn.className = "mwi-labyrinth-calc-live-card__restart-btn";
      restartBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        quickRestart.trigger();
      });
      actionRow.append(restartBtn);

      const metaRow = doc.createElement("div");
      metaRow.className = "mwi-labyrinth-calc-live-card__action-meta";
      const hintEl = doc.createElement("div");
      hintEl.className = "mwi-labyrinth-calc-live-card__action-hint";
      hintEl.setAttribute("role", "status");
      hintEl.setAttribute("aria-live", "polite");
      const cancelBtn = doc.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "mwi-labyrinth-calc-live-card__cancel-btn";
      cancelBtn.textContent = "取消";
      cancelBtn.hidden = true;
      cancelBtn.addEventListener("click", (event) => {
        event.stopPropagation();
        quickRestart.cancel();
      });
      metaRow.append(hintEl, cancelBtn);
      actions.append(actionRow, metaRow);

      const body = doc.createElement("div");
      body.className = "mwi-labyrinth-calc-live-card__body";
      // 快速重开按钮置顶固定，防止连点时内容变化引起按钮位移
      card.append(actions, body);
      card._mwiRefs = { body, actions, restartBtn, cancelBtn, hintEl };
      host.prepend(card);
    }

    const refs = card._mwiRefs || {
      body: card.querySelector(".mwi-labyrinth-calc-live-card__body"),
      actions: card.querySelector(".mwi-labyrinth-calc-live-card__actions"),
      restartBtn: card.querySelector(".mwi-labyrinth-calc-live-card__restart-btn"),
      cancelBtn: card.querySelector(".mwi-labyrinth-calc-live-card__cancel-btn"),
      hintEl: card.querySelector(".mwi-labyrinth-calc-live-card__action-hint")
    };
    const { body, actions, restartBtn, cancelBtn, hintEl } = refs;

    if (actions && restartBtn && cancelBtn && hintEl) {
      const hideActions = !qr.visible;
      if (actions.hidden !== hideActions) actions.hidden = hideActions;
      if (qr.visible) {
        const showPrimary = qr.phase !== "notice";
        if (restartBtn.hidden !== !showPrimary) restartBtn.hidden = !showPrimary;
        if (showPrimary) {
          if (restartBtn.textContent !== qr.buttonLabel) restartBtn.textContent = qr.buttonLabel;
          const nextDisabled = !qr.nextStep || Boolean(qr.inFlight);
          if (restartBtn.disabled !== nextDisabled) restartBtn.disabled = nextDisabled;
          const nextBusy = String(Boolean(qr.inFlight));
          if (restartBtn.getAttribute("aria-busy") !== nextBusy) restartBtn.setAttribute("aria-busy", nextBusy);
          const nextEmphasis = qr.emphasized ? "primary" : "secondary";
          if (restartBtn.dataset.emphasis !== nextEmphasis) restartBtn.dataset.emphasis = nextEmphasis;
          const nextStatus = qr.status || "idle";
          if (restartBtn.dataset.status !== nextStatus) restartBtn.dataset.status = nextStatus;
          const nextBtnTitle =
            qr.nextStep?.kind === "enqueue" || qr.totalSteps === 3
              ? "每次点击执行 1 步：添加迷宫队列 → 撤离当前房间 → 置顶重进，不清空已有队列"
              : "每次点击执行 1 步：第 1 下撤离当前房间，第 2 下重新开始探索";
          if (restartBtn.title !== nextBtnTitle) restartBtn.title = nextBtnTitle;
        }
        if (cancelBtn.hidden !== !qr.canDismiss) cancelBtn.hidden = !qr.canDismiss;
        const nextHint = qr.hint || "";
        if (hintEl.hidden !== !nextHint) hintEl.hidden = !nextHint;
        if (hintEl.textContent !== nextHint) hintEl.textContent = nextHint;
        const nextWarn = qr.isWarn ? "true" : "false";
        if (hintEl.dataset.warn !== nextWarn) hintEl.dataset.warn = nextWarn;
        const hideMeta = !nextHint && !qr.canDismiss;
        if (hintEl.parentElement && hintEl.parentElement.hidden !== hideMeta) hintEl.parentElement.hidden = hideMeta;
      }
    }

    if (card.hidden) card.hidden = false;
    if (!estimate) {
      const cardAdvice = qr.phase === "await_start" || qr.phase === "pending" ? "restart" : "unavailable";
      if (card.dataset.advice !== cardAdvice) card.dataset.advice = cardAdvice;
      if (card.dataset.mode !== "restart") card.dataset.mode = "restart";
      const roomTitle = qr.roomTitle || "迷宫房间";
      const pillText =
        qr.phase === "reentering"
          ? "重返房间中"
          : qr.inFlight
            ? qr.buttonLabel
            : qr.phase === "await_start"
              ? "已撤离 · 待重进"
              : qr.phase === "cleared"
                ? "已通关"
                : "快速重开";
      const renderKey = `qr|${roomTitle}|${pillText}|${cardAdvice}`;
      if (body && card.dataset.renderKey !== renderKey) {
        card.dataset.renderKey = renderKey;
        body.textContent = "";
        const head = doc.createElement("div");
        head.className = "mwi-labyrinth-calc-live-card__head";
        const titleEl = doc.createElement("strong");
        titleEl.className = "mwi-labyrinth-calc-live-card__title";
        titleEl.textContent = roomTitle;
        const pill = doc.createElement("span");
        pill.className = "mwi-labyrinth-calc-live-card__pill";
        pill.textContent = pillText;
        head.append(titleEl, pill);
        body.append(head);
      }
      const nextQrTitle = qr.hint || "每次点击执行 1 步，不会自动撤离或重新开始。";
      if (card.title !== nextQrTitle) card.title = nextQrTitle;
      return;
    }

    const adviceState = getRestartAdviceState(estimate, restartAdviceEnabled);
    if (card.dataset.advice !== adviceState) card.dataset.advice = adviceState;
    const nextMode = estimate.isCombat ? "combat" : estimate.isEnhancing ? "enhancing" : "skilling";
    if (card.dataset.mode !== nextMode) card.dataset.mode = nextMode;

    const r = estimate.restart;
    const displaySaving = estimate.isCombat
      ? r?.saving || 0
      : Number.isFinite(r?.commitSaving)
        ? r.commitSaving
        : r?.saving || 0;
    const badgeLabels = {
      restart: `建议重开 · 省 ${Math.max(0, Math.floor(displaySaving))}s`,
      continue:
        estimate.isCombat && r?.confirming
          ? "重开确认中"
          : estimate.attemptsLeft === 0 && !estimate.isCombat
            ? "等待结束"
            : "继续本场",
      warmup: "观察中",
      "low-confidence": "低置信",
      "death-dominated": "未计己血",
      dryad: "怪物会回血",
      stale: "数据停更",
      mismatch: "状态不一致",
      done: estimate.isCombat ? "已击败" : "已达目标",
      unavailable: estimate.loading ? "计算中" : !restartAdviceEnabled ? "仅看胜率" : "实时监控"
    };
    const badgeLabel = badgeLabels[adviceState] || "实时监控";
    const roomTitle = `${estimate.roomName || (estimate.isCombat ? "战斗" : "试炼")}${
      estimate.roomLevel > 0 ? ` Lv.${estimate.roomLevel}` : ""
    }`;
    const livePct = Number.isFinite(estimate.clearChance)
      ? estimate.isCombat
        ? formatCombatPct(estimate.clearChance)
        : formatSkillingPct(estimate.clearChance)
      : "--";
    const freshVal = Number.isFinite(estimate.freshChance)
      ? estimate.freshChance
      : Number.isFinite(r?.freshChance)
        ? r.freshChance
        : null;
    const freshText =
      freshVal !== null
        ? `开局 ${estimate.isCombat ? formatCombatPct(freshVal) : formatSkillingPct(freshVal)}`
        : "开局 --";

    let etaText = "";
    if (
      restartAdviceEnabled &&
      (adviceState === "restart" || adviceState === "continue") &&
      r &&
      Number.isFinite(r.restartSeconds) &&
      (Number.isFinite(r.commitSeconds) || Number.isFinite(r.continueSeconds))
    ) {
      const keepSec = Math.round(Number.isFinite(r.commitSeconds) ? r.commitSeconds : r.continueSeconds);
      const keepLabel = !estimate.isCombat && estimate.attemptsLeft === 0 ? "等待约" : "打完约";
      etaText = `${keepLabel} ${keepSec}s · 重开约 ${Math.round(r.restartSeconds)}s`;
    }

    let noteText = "";
    if (adviceState === "restart" && estimate.isCombat && r?.isDryad && estimate.engineMode !== "wasm-resume") {
      noteText = "超时必败（怪物回血）";
    } else if (adviceState === "low-confidence") {
      const trials = Math.floor(Number(estimate.trials ?? r?.trials) || 0);
      noteText = trials > 0 ? `样本 ${trials} 场 (<200)` : "样本不足 200 场";
    } else if (adviceState === "stale") {
      noteText = `已停更 ${Math.max(3, Math.floor(Number(estimate.staleSeconds) || 0))}s`;
    } else if (adviceState === "mismatch") {
      noteText = "房间状态不一致";
    } else if (adviceState === "unavailable" && estimate.loading) {
      noteText = "补算开局数据中…";
    } else if (
      estimate.isCombat &&
      estimate.engineMode === "wasm-resume" &&
      estimate.trackingCompleteness === "partial"
    ) {
      noteText = "中途接管 · 部分状态估算";
    }

    const renderKey = `${roomTitle}|${badgeLabel}|${livePct}|${freshText}|${etaText}|${noteText}|${adviceState}`;
    if (body && card.dataset.renderKey !== renderKey) {
      card.dataset.renderKey = renderKey;
      body.textContent = "";
      const head = doc.createElement("div");
      head.className = "mwi-labyrinth-calc-live-card__head";
      const titleEl = doc.createElement("strong");
      titleEl.className = "mwi-labyrinth-calc-live-card__title";
      titleEl.textContent = roomTitle;
      const pill = doc.createElement("span");
      pill.className = "mwi-labyrinth-calc-live-card__pill";
      pill.textContent = badgeLabel;
      head.append(titleEl, pill);

      const metrics = doc.createElement("div");
      metrics.className = "mwi-labyrinth-calc-live-card__metrics";
      const chanceEl = doc.createElement("span");
      chanceEl.className = "mwi-labyrinth-calc-live-card__chance";
      chanceEl.textContent = `${estimate.isCombat && estimate.engineMode !== "wasm-resume" ? "实时约 " : "实时 "}${livePct}`;
      const freshEl = doc.createElement("span");
      freshEl.className = "mwi-labyrinth-calc-live-card__fresh";
      freshEl.textContent = freshText;
      metrics.append(chanceEl, freshEl);

      body.append(head, metrics);
      if (etaText) {
        const etaEl = doc.createElement("div");
        etaEl.className = "mwi-labyrinth-calc-live-card__eta";
        etaEl.textContent = etaText;
        body.append(etaEl);
      }
      if (noteText) {
        const reasonEl = doc.createElement("div");
        reasonEl.className = "mwi-labyrinth-calc-live-card__reason";
        reasonEl.textContent = noteText;
        body.append(reasonEl);
      }
    }
    const nextTitle = formatLiveEstimateTitle(estimate, {
      restartAdviceEnabled,
      effectiveTiming: getEffectiveRestartTiming(gameTimingLoader.get())
    });
    if (card.title !== nextTitle) card.title = nextTitle;
  }

  // ---------- 主计算控制区与地图格子胜率角标 ----------

  function ensureControlPanel(grid) {
    if (!grid || !doc || destroyed || !isElementVisible(grid)) return null;
    const existingDock = doc.getElementById(DOM_IDS.CALC_DOCK);
    const host =
      existingDock?.parentElement?.id === "mwi-labyrinth-calculation-slot" && plannerPanel.element?.isConnected
        ? existingDock.parentElement
        : plannerPanel.calculationHost?.(grid);
    if (!host) return null;

    let dock = doc.getElementById(DOM_IDS.CALC_DOCK);
    if (!dock) {
      dock = doc.createElement("section");
      dock.id = DOM_IDS.CALC_DOCK;
      dock.setAttribute("aria-label", "房间计算");
      host.append(dock);
    } else if (dock.parentElement !== host) {
      host.append(dock);
    }
    if (dock.hidden) dock.hidden = false;

    if (!controlUi) {
      const root = doc.createElement("div");
      root.id = DOM_IDS.CONTROL;
      root.className = DOM_CLASSES.CONTROL;

      const calcBtn = doc.createElement("button");
      calcBtn.type = "button";
      calcBtn.className = `${DOM_CLASSES.CONTROL}__button`;
      calcBtn.textContent = t("calcMaze");
      calcBtn.addEventListener(
        "click",
        (event) => {
          event.preventDefault();
          event.stopImmediatePropagation?.();
          event.stopPropagation();
          void runManualUpdate({ trigger: "manual" });
        },
        true
      );

      const logBtn = doc.createElement("button");
      logBtn.type = "button";
      logBtn.className = `${DOM_CLASSES.CONTROL}__log-toggle`;
      logBtn.textContent = t("roomLog");
      logBtn.addEventListener(
        "click",
        (event) => {
          event.preventDefault();
          event.stopImmediatePropagation?.();
          event.stopPropagation();
          historyView.toggle();
        },
        true
      );

      const distLabel = doc.createElement("label");
      distLabel.className = `${DOM_CLASSES.CONTROL}__distribution-toggle`;
      const distCheckbox = doc.createElement("input");
      distCheckbox.type = "checkbox";
      distCheckbox.checked = distributionView.restoreEnabled() || distributionView.isVisible();
      const distCaption = doc.createElement("span");
      distCaption.textContent = t("roomDistribution");
      distLabel.append(distCheckbox, distCaption);
      distCheckbox.addEventListener(
        "change",
        (event) => {
          event.stopImmediatePropagation?.();
          if (distCheckbox.checked) {
            distributionView.open();
            if (!manualUpdateRunning) void runManualUpdate({ trigger: "distribution" });
          } else {
            distributionView.close();
          }
        },
        true
      );

      const progressWrap = doc.createElement("div");
      progressWrap.className = `${DOM_CLASSES.CONTROL}__progress`;
      progressWrap.hidden = true;
      const track = doc.createElement("div");
      track.className = `${DOM_CLASSES.CONTROL}__track`;
      const bar = doc.createElement("div");
      bar.className = `${DOM_CLASSES.CONTROL}__bar`;
      track.append(bar);
      const text = doc.createElement("div");
      text.className = `${DOM_CLASSES.CONTROL}__text`;
      text.textContent = t("pending");
      progressWrap.append(track, text);

      root.append(calcBtn, logBtn, distLabel, progressWrap);
      controlUi = { root, calcBtn, logBtn, distCheckbox, progressWrap, track, bar, text };
    }

    if (controlUi.root.parentElement !== dock) {
      dock.append(controlUi.root);
    }
    const persistedDistEnabled = distributionView.restoreEnabled();
    if (
      controlUi.distCheckbox &&
      controlUi.distCheckbox.checked !== (persistedDistEnabled || distributionView.isVisible())
    ) {
      controlUi.distCheckbox.checked = persistedDistEnabled || distributionView.isVisible();
    }
    if (persistedDistEnabled && !distributionView.isVisible()) {
      distributionView.open();
    }
    if (restartAdviceEnabled && !gameTimingLoader.get()) void gameTimingLoader.load();
    if (progressTracker.getLatestEstimate() || quickRestart.hasActiveSession()) {
      syncLiveRoomCard(progressTracker.getLatestEstimate());
    }
    return controlUi.root;
  }

  function setControlStatus(status = {}) {
    if (destroyed || !controlUi) return;
    const isRunning = Object.prototype.hasOwnProperty.call(status, "running")
      ? Boolean(status.running)
      : manualUpdateRunning;
    if (Object.prototype.hasOwnProperty.call(status, "running")) {
      controlUi.calcBtn.disabled = isRunning;
      controlUi.calcBtn.textContent = isRunning ? t("calculating") : t("calcMaze");
      controlUi.logBtn.disabled = isRunning;
      controlUi.distCheckbox.disabled = isRunning;
    }
    if (Object.prototype.hasOwnProperty.call(status, "ratio")) {
      const ratio = clamp01(finiteNumber(status.ratio, 0));
      controlUi.bar.style.width = `${(ratio * 100).toFixed(1)}%`;
    }
    if (typeof status.message === "string") {
      controlUi.text.textContent = status.message;
      controlUi.text.style.display = status.error ? "block" : "";
    }
    const msg = controlUi.text.textContent.trim();
    controlUi.progressWrap.hidden = !isRunning && !status.error && ["", t("pending"), t("calcDone")].includes(msg);
    controlUi.track.hidden = !isRunning;
  }

  function upsertBadge(cell, probability, expectedSeconds, details = "") {
    if (!cell || !doc) return;
    let badge = cell.querySelector(`.${DOM_CLASSES.BADGE}`);
    if (!badge) {
      badge = doc.createElement("div");
      badge.className = DOM_CLASSES.BADGE;
      cell.append(badge);
    }
    let chanceNode = badge.querySelector(`.${DOM_CLASSES.BADGE}__chance`);
    if (!chanceNode) {
      chanceNode = doc.createElement("div");
      chanceNode.className = `${DOM_CLASSES.BADGE}__chance`;
      badge.append(chanceNode);
    }
    let etaNode = badge.querySelector(`.${DOM_CLASSES.BADGE}__eta`);
    if (!etaNode) {
      etaNode = doc.createElement("div");
      etaNode.className = `${DOM_CLASSES.BADGE}__eta`;
      badge.append(etaNode);
    }
    const shownPercent = Math.round(clamp01(probability) * 100);
    chanceNode.textContent = `${shownPercent}%`;
    etaNode.textContent = formatEtaText(expectedSeconds);
    badge.style.backgroundColor = getBadgeColor(probability);
    badge.title = String(details || "");
  }

  function updateRoomEstimate(roomKey, result) {
    if (!roomKey || !result) return;
    const clearChance = clamp01(finiteNumber(result.clearChance, 0));
    const expectedSeconds = finiteNumber(result.expectedSecondsPerClear, Infinity);
    const etaText = formatEtaText(expectedSeconds);
    latestRoomEstimates.set(roomKey, {
      clearChance,
      expectedSeconds,
      shownPercent: Math.round(clearChance * 100),
      etaText,
      isImpassable: etaText === ETA_INFINITE_TEXT
    });
  }

  function clearSingleRoomDisplay(state, roomKey) {
    if (!roomKey || !doc) return;
    latestRoomEstimates.delete(roomKey);
    const rows = state?.characterLabyrinth?.roomData;
    const width = Array.isArray(rows?.[0]) ? rows[0].length : 0;
    const total = Array.isArray(rows) ? rows.flat().length : 0;
    const [x, y] = String(roomKey).split(",").map(Number);
    if (!Number.isInteger(x) || !Number.isInteger(y) || width <= 0 || total <= 0) return;
    const cells = findRoomGridCells(doc, total);
    const cell = cells[y * width + x];
    if (!cell) return;
    cell.querySelector(`.${DOM_CLASSES.BADGE}`)?.remove();
    previewTooltip?.unbindCellPreview?.(cell);
  }

  function restoreSavedRoomResults(state, gridCellsOverride = null) {
    const scope = resultsStore.syncRoomResultScope(state);
    if (!scope || !state?.characterLabyrinth?.roomData || !doc) return;
    const rows = state.characterLabyrinth.roomData;
    if (!Array.isArray(rows) || !rows.length || !Array.isArray(rows[0])) return;
    const width = rows[0].length;
    const totalRooms = rows.length * width;
    const cells =
      Array.isArray(gridCellsOverride) && gridCellsOverride.length === totalRooms
        ? gridCellsOverride
        : findRoomGridCells(doc, totalRooms);
    if (cells.length !== totalRooms) return;

    // 仅在出口格节点或当前楼层变化时绑定出口奖励预览，避免每帧重绑打断悬浮窗
    const exitCell = cells[cells.length - 1];
    const currentFloor = state.characterLabyrinth.currentFloor;
    if (
      exitCell &&
      Number.isSafeInteger(currentFloor) &&
      (exitCell !== lastExitCellBound || currentFloor !== lastExitFloorBound)
    ) {
      lastExitCellBound = exitCell;
      lastExitFloorBound = currentFloor;
      previewTooltip?.bindCellPreview?.(exitCell, {
        type: "reward-only",
        title: t("floorRewardPreviewFmt", { floor: currentFloor }),
        rewardPreview: createRoomRewardPreview(state, { roomType: LABYRINTH_DESCEND_ROOM_TYPE })
      });
    }
    const records = resultsStore.getRoomResultRecords();
    for (let idx = 0; idx < totalRooms; idx += 1) {
      const room = rows[Math.floor(idx / width)]?.[idx % width];
      if (!room || (room.roomType !== LABYRINTH_TREASURE_ROOM_TYPE && room.roomType !== LABYRINTH_DESCEND_ROOM_TYPE)) {
        continue;
      }
      const roomKey = `${idx % width},${Math.floor(idx / width)}`;
      if (records.has(roomKey)) continue;
      const rewardPreview = buildRewardOnlyPreview(state, room);
      if (rewardPreview) {
        previewTooltip?.bindCellPreview?.(cells[idx], rewardPreview);
        resultsStore.saveRoomResult(state, roomKey, null, { skillingPreview: rewardPreview });
      }
    }

    const sameCells =
      Array.isArray(lastRestoreCells) &&
      lastRestoreCells.length === cells.length &&
      cells.every((cell, i) => cell === lastRestoreCells[i]);
    let displaySig = `${scope}|${resultsStore.getRoomResultsRevision()}|${records.size}`;
    for (const entry of records.values()) {
      const [x, y] = entry.key.split(",").map(Number);
      const cell = x < width && y < rows.length ? cells[y * width + x] : null;
      if (!cell) continue;
      const displayable = entry.result ? resultsStore.isRoomResultDisplayable(state, entry.key, cell) : true;
      const hasBadge = entry.result ? Boolean(cell.querySelector(`.${DOM_CLASSES.BADGE}`)) : true;
      displaySig += `|${entry.key}:${displayable ? 1 : 0}:${hasBadge ? 1 : 0}`;
    }
    if (sameCells && displaySig === lastRestoreSig) return;

    for (const entry of records.values()) {
      const [x, y] = entry.key.split(",").map(Number);
      const cell = x < width && y < rows.length ? cells[y * width + x] : null;
      if (!cell) continue;
      if (entry.result && !resultsStore.isRoomResultDisplayable(state, entry.key, cell)) {
        cell.querySelector(`.${DOM_CLASSES.BADGE}`)?.remove();
        previewTooltip?.unbindCellPreview?.(cell);
        latestRoomEstimates.delete(entry.key);
        continue;
      }
      if (entry.result && !cell.querySelector(`.${DOM_CLASSES.BADGE}`)) {
        upsertBadge(cell, entry.result.clearChance, entry.result.expectedSecondsPerClear, entry.result.debug);
      }
      if (entry.result && !latestRoomEstimates.has(entry.key)) {
        updateRoomEstimate(entry.key, entry.result);
      }
      const preview = entry.combatPreview || entry.skillingPreview || null;
      if (preview) previewTooltip?.bindCellPreview?.(cell, preview);
    }
    lastRestoreCells = cells;
    lastRestoreSig = displaySig;
  }

  // ---------- 房间批量计算（手动点击 / 新地块增量自动重算） ----------

  function computeCalculationSignature(state, allowShortCircuit = true) {
    if (!state) return "";
    const identity = getIdentity(state);
    const lab = state.characterLabyrinth;
    const floorStartedAt = lab?.startedAt;
    const floorNumber = lab?.currentFloor;
    const crates = getLabyrinthCrateSelection(state);
    const cratesKey = `${crates.teaCrateItemHrid || ""}|${crates.coffeeCrateItemHrid || ""}|${crates.foodCrateItemHrid || ""}`;
    const initClientData = stateReader.getInitClientData();
    const itemDetailMap = initClientData?.itemDetailMap || null;
    const initReady = Boolean(itemDetailMap);
    if (
      allowShortCircuit &&
      lastSigRefs &&
      lastSigIdentity === identity &&
      lastSigFloorStartedAt === floorStartedAt &&
      lastSigFloorNumber === floorNumber &&
      lastSigCratesKey === cratesKey &&
      lastSigInitReady === initReady &&
      SIGNATURE_REF_KEYS.every((key, i) => state[key] === lastSigRefs[i])
    ) {
      return lastSigResult;
    }
    const data = { character: identity };
    for (const key of SIGNATURE_DICT_KEYS) data[key] = state[key];
    data.levels = getContainerEntries(state.characterSkillMap).map(([key, val]) => [key, val?.level]);
    // 仅提取能力等级与槽位，剥离战斗实时涨经验噪声
    data.abilities = getContainerEntries(state.characterAbilityMap)
      .map(([key, val]) => [String(val?.abilityHrid || key), Number(val?.level) || 0, Number(val?.slotNumber) || 0])
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
    // 仅提取已完成成就列表，剥离每杀怪/动作递增进度计数噪声
    data.achievements = getContainerEntries(state.characterAchievementMap)
      .filter(([, val]) => Boolean(val?.isCompleted))
      .map(([key, val]) => String(val?.achievementHrid || key))
      .sort();
    // 仅保留装备类物品清单，剥离普通材料/火把/探照灯消耗导致的误击穿
    const owned = buildMaxEnhancementByItem(state);
    if (owned?._ownedByItem instanceof Map) {
      const equipRows = [];
      for (const [hrid, list] of owned._ownedByItem.entries()) {
        if (itemDetailMap && !itemDetailMap[hrid]?.equipmentDetail) continue;
        equipRows.push([hrid, list.map((e) => `${e.locationHrid}|${e.enhancementLevel}`).sort()]);
      }
      equipRows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
      data.equipment = equipRows;
    } else {
      data.equipment = owned;
    }
    data.equippedCombat = getCurrentEquippedCombatItems(state).map((e) => [
      e.locationHrid,
      e.itemHrid,
      e.enhancementLevel
    ]);
    data.settings = Object.fromEntries(
      Object.entries(state.characterSetting || {}).filter(
        ([key]) =>
          key.startsWith("labyrinth") && !key.startsWith("labyrinthSkip") && key !== "labyrinthManualPathIgnoreSkip"
      )
    );
    data.crates = crates;
    data.upgrades = mergeLabyrinthUpgradeLevels(
      resolveUpgradeLevelsWithStorage(state, storage),
      readLabyrinthUpgradeLevelsFromState(state)
    );
    data.guild = getActiveGuildCombatShrineLevels(state);
    data.community = getActiveCombatCommunityBuffs(state);
    // 社区非战斗经验 Buff 与月卡仅取等级/激活态，剥离过期时间戳噪声
    data.communityExp = Array.isArray(state.communityBuffs)
      ? state.communityBuffs
          .filter((b) => b && (Number(b.level) || 0) > 0)
          .map((b) => `${b.hrid || ""}:${Number(b.level) || 0}`)
          .sort()
      : [];
    data.mooPass = Array.isArray(state.mooPassBuffs)
      ? state.mooPassBuffs
          .map((b) => `${b?.typeHrid || b?.hrid || ""}:${Number(b?.flatBoost || b?.ratioBoost || 0)}`)
          .sort()
      : Boolean(state.mooPassBuffs);
    data.floor = [floorStartedAt, floorNumber];

    const sig = hashString(stableStringify(data));
    lastSigRefs = SIGNATURE_REF_KEYS.map((key) => state[key]);
    lastSigIdentity = identity;
    lastSigFloorStartedAt = floorStartedAt;
    lastSigFloorNumber = floorNumber;
    lastSigCratesKey = cratesKey;
    lastSigInitReady = initReady;
    lastSigResult = sig;
    return sig;
  }

  function createProgressMeter(totalUnits) {
    const safeTotal = Math.max(1, Math.floor(finiteNumber(totalUnits, 1)));
    let completed = 0;
    let lastPaintAt = 0;
    let pendingMsg = null;
    let paintTimer = null;
    let cancelled = false;

    const clearPaintTimer = () => {
      if (paintTimer !== null) {
        win.clearTimeout?.(paintTimer);
        paintTimer = null;
      }
    };

    const paint = (msg) => {
      clearPaintTimer();
      pendingMsg = null;
      if (cancelled || destroyed) return;
      lastPaintAt = win?.performance?.now?.() ?? Date.now();
      const ratio = clamp01(completed / safeTotal);
      setControlStatus({
        running: true,
        ratio,
        message: msg || t("progressFmt", { percent: Math.round(ratio * 100) })
      });
    };

    paint(t("preparing"));
    return {
      add(units = 1, msg) {
        if (cancelled || destroyed) return;
        completed = Math.min(safeTotal, completed + Math.max(0, Math.floor(finiteNumber(units, 0))));
        pendingMsg = msg;
        const now = win?.performance?.now?.() ?? Date.now();
        if (now - lastPaintAt >= 60 || completed >= safeTotal) {
          paint(pendingMsg);
        } else if (paintTimer === null) {
          paintTimer = win.setTimeout(
            () => {
              paintTimer = null;
              paint(pendingMsg);
            },
            60 - (now - lastPaintAt)
          );
        }
      },
      finish(msg) {
        if (cancelled || destroyed) return;
        completed = safeTotal;
        paint(msg || t("calcDone"));
        cancelled = true;
      },
      cancel() {
        cancelled = true;
        clearPaintTimer();
        pendingMsg = null;
      }
    };
  }

  async function updateRoomBadges(runOptions = {}) {
    if (destroyed) return { ok: false, failedCount: 0, message: "" };
    previewTooltip?.hide?.();

    const state = runOptions.snapshot?.state || stateReader.getGameState();
    const roomRows = state?.characterLabyrinth?.roomData;
    if (!state?.characterLabyrinth || !Array.isArray(roomRows)) {
      progressTracker.markLabyrinthTransition("");
      setControlStatus({ running: false, ratio: 0, message: t("notInLabyrinth") });
      return { ok: false, failedCount: 0, message: t("notInLabyrinth") };
    }

    const flatRooms = roomRows.flat();
    const colCount = Array.isArray(roomRows[0]) ? roomRows[0].length : 0;
    if (!flatRooms.length || colCount <= 0) {
      setControlStatus({ running: false, ratio: 0, message: t("noLabyrinthData") });
      return { ok: false, failedCount: 0, message: t("noLabyrinthData") };
    }

    const roomCells = findRoomGridCells(doc, flatRooms.length);
    if (roomCells.length !== flatRooms.length) {
      setControlStatus({ running: false, ratio: 0, message: t("cellsNotFound") });
      return { ok: false, failedCount: 0, message: t("cellsNotFound") };
    }
    ensureControlPanel(roomCells[0]?.parentElement || null);

    const filterKeys = Array.isArray(runOptions.roomKeys) ? runOptions.roomKeys : [];
    const targetIndexes = [];
    if (filterKeys.length > 0) {
      const seen = new Set();
      for (const rk of filterKeys) {
        const [x, y] = String(rk).split(",").map(Number);
        const idx = y * colCount + x;
        if (
          Number.isInteger(x) &&
          Number.isInteger(y) &&
          x >= 0 &&
          x < colCount &&
          idx >= 0 &&
          idx < flatRooms.length &&
          isCalculableRoom(flatRooms[idx]) &&
          flatRooms[idx]?.isCleared !== true &&
          !seen.has(idx)
        ) {
          seen.add(idx);
          targetIndexes.push(idx);
        }
      }
      targetIndexes.sort((a, b) => a - b);
      if (!targetIndexes.length) {
        setControlStatus({ running: false, ratio: 1, message: t("noNewTiles") });
        return { ok: true, failedCount: 0, message: t("noNewTiles") };
      }
    } else {
      for (let i = 0; i < flatRooms.length; i += 1) {
        if (flatRooms[i]?.isCleared === true) continue;
        targetIndexes.push(i);
      }
    }

    const initClientData = stateReader.getInitClientData();
    const maxEnh = buildMaxEnhancementByItem(state);
    const upgradeLevels =
      runOptions.snapshot?.labyrinthUpgradeLevels || resolveUpgradeLevelsWithStorage(state, storage);
    const combatTrials = normalizeCombatSimTrials(DEFAULT_COMBAT_SIM_TRIALS);
    const deferUpgradesToHover = Boolean(COMBAT_UPGRADE_ON_HOVER && !runOptions.eagerCombatUpgrades);
    const combatUpgrades = deferUpgradesToHover ? [] : getCombatUpgradeOptions(upgradeLevels);
    const activeUpgrades = combatUpgrades.filter((u) => u.cost !== null).length;
    const combatUnits = combatTrials * (1 + activeUpgrades);

    let totalUnits = 0;
    for (const i of targetIndexes) {
      if (flatRooms[i]?.roomType === LABYRINTH_COMBAT_ROOM_TYPE) totalUnits += combatUnits;
      else if (flatRooms[i]?.roomType === LABYRINTH_SKILLING_ROOM_TYPE) totalUnits += 1;
    }
    const meter = createProgressMeter(totalUnits);
    try {
      const sharedSnapshot = createCharacterSnapshot(state, initClientData, {
        maxEnhancementByItem: maxEnh,
        labyrinthUpgradeLevels: upgradeLevels,
        storage
      });
      const skProfileCache = new Map();
      const cbProfileCache = new Map();
      const failedLabels = [];
      const isRunStale = () => Boolean(destroyed || runOptions.snapshot?.isStale?.());

      let cursor = 0;
      const lanes = Math.max(1, Math.min(targetIndexes.length, combatWorkerPool.getParallelism()));
      await Promise.all(
        Array.from({ length: lanes }, async () => {
          while (cursor < targetIndexes.length && !isRunStale()) {
            const pos = cursor++;
            const idx = targetIndexes[pos];
            const room = flatRooms[idx];
            const cell = roomCells[idx];
            const roomKey = `${idx % colCount},${Math.floor(idx / colCount)}`;
            if (!cell) continue;

            let result = null;
            if (room?.roomType === LABYRINTH_SKILLING_ROOM_TYPE) {
              try {
                if (!skProfileCache.has(room.skillHrid)) {
                  skProfileCache.set(
                    room.skillHrid,
                    fingerprintTracker.extractSkillingProfile(state, initClientData, room.skillHrid, maxEnh, {
                      labyrinthUpgradeLevels: upgradeLevels,
                      snapshot: sharedSnapshot
                    })
                  );
                }
                result = skillingSolver.evaluateSkillingRoom(state, initClientData, room, maxEnh, {
                  labyrinthUpgradeLevels: upgradeLevels,
                  profile: skProfileCache.get(room.skillHrid)
                });
              } catch (err) {
                failedLabels.push(`${roomKey}（${err?.message || t("calcFailed")}）`);
              }
              meter.add(1, t("roomFmt", { current: pos + 1, total: targetIndexes.length }));
            } else if (room?.roomType === LABYRINTH_COMBAT_ROOM_TYPE) {
              if (!cbProfileCache.has(room.monsterHrid)) {
                cbProfileCache.set(
                  room.monsterHrid,
                  fingerprintTracker.extractCombatProfile(state, initClientData, room.monsterHrid, maxEnh, {
                    labyrinthUpgradeLevels: upgradeLevels,
                    snapshot: sharedSnapshot
                  })
                );
              }
              let reported = 0;
              const roomTracker = {
                add(units = 1, msg) {
                  const n = Math.min(Math.max(0, combatUnits - reported), Math.max(0, Math.floor(Number(units) || 0)));
                  if (n > 0) {
                    reported += n;
                    meter.add(n, msg || t("combatFmt", { current: pos + 1, total: targetIndexes.length }));
                  }
                }
              };
              try {
                result = await combatRunner.evaluateCombatRoom(
                  state,
                  initClientData,
                  room,
                  maxEnh,
                  roomTracker,
                  combatTrials,
                  roomKey,
                  {
                    labyrinthUpgradeLevels: upgradeLevels,
                    profile: cbProfileCache.get(room.monsterHrid),
                    deferUpgradesToHover,
                    allowExtremeBaseHit: true,
                    priority: 0,
                    parallel: true,
                    tag: "floor-calc",
                    ...(deferUpgradesToHover ? {} : { combatUpgrades }),
                    isRunStale
                  }
                );
              } catch (err) {
                if (!isRunStale()) failedLabels.push(`${roomKey}（${err?.message || t("calcFailed")}）`);
              }
              if (combatUnits - reported > 0) meter.add(combatUnits - reported);
            }

            if (isRunStale()) return;

            if (!result) {
              cell.querySelector(`.${DOM_CLASSES.BADGE}`)?.remove();
              if (!isCalculableRoom(room)) {
                const rewardOnly = buildRewardOnlyPreview(state, room);
                if (rewardOnly) {
                  previewTooltip?.bindCellPreview?.(cell, rewardOnly);
                  resultsStore.saveRoomResult(state, roomKey, null, { skillingPreview: rewardOnly });
                }
              } else {
                latestRoomEstimates.delete(roomKey);
                previewTooltip?.unbindCellPreview?.(cell);
              }
            } else {
              const liveState = stateReader.getGameState();
              if (resultsStore.isRoomResultDisplayable(liveState, roomKey, cell)) {
                upsertBadge(cell, result.clearChance, result.expectedSecondsPerClear, result.debug);
              } else {
                cell.querySelector(`.${DOM_CLASSES.BADGE}`)?.remove();
              }
              if (isCalculableRoom(room)) updateRoomEstimate(roomKey, result);
              const skillingPreview = result.skillingPreview ? { ...result.skillingPreview, room, roomKey } : null;
              const combatPreview = buildCombatPreview(state, room, initClientData, result);
              const preview = combatPreview || skillingPreview;
              if (preview) previewTooltip?.bindCellPreview?.(cell, preview);
              else previewTooltip?.unbindCellPreview?.(cell);
              resultsStore.saveRoomResult(state, roomKey, result, { skillingPreview, combatPreview });
            }

            if ((pos + 1) % 2 === 0) {
              await new Promise((resolve) => {
                win.setTimeout(resolve, 0);
              });
            }
          }
        })
      );

      if (isRunStale()) return { ok: false, failedCount: 0, message: "" };
      if (failedLabels.length > 0) {
        const msg = `部分计算失败（${failedLabels.length} 项）：${failedLabels.join("；")}`;
        meter.finish(msg);
        return { ok: true, failedCount: failedLabels.length, message: msg };
      }
      meter.finish(t("calcDone"));
      return { ok: true, failedCount: 0, message: t("calcDone") };
    } finally {
      meter.cancel();
    }
  }

  async function runManualUpdate(runOptions = {}) {
    if (destroyed || manualUpdateRunning) return;
    const trigger = String(runOptions.trigger || "manual");
    const live = stateReader.getGameState();
    resultsStore.syncRoomResultScope(live);
    if (trigger === "manual") resultsStore.resetSavedRoomResults(live);

    manualUpdateRunning = true;
    setControlStatus({
      running: true,
      ratio: 0,
      message: trigger === "auto-new-tiles" ? t("autoNewTiles") : t("preparing")
    });

    let snapshot = null;
    try {
      if (live?.characterLabyrinth) {
        snapshot = createCalculationRunSnapshot(live, { identity: getIdentity(live), storage });
        snapshot.floorSignature = getLabyrinthDisplaySignature(live, snapshot.identity);
        snapshot.inputSignature = computeCalculationSignature(live, true);
        snapshot.isStale = () =>
          destroyed ||
          Boolean(snapshot.cancelled) ||
          getIdentity() !== snapshot.identity ||
          getLabyrinthDisplaySignature(stateReader.getGameState(), getIdentity()) !== snapshot.floorSignature;
        activeFloorRun = snapshot;
      }

      const outcome = await updateRoomBadges({ ...runOptions, snapshot });
      if (destroyed || snapshot?.isStale?.()) return;

      if (outcome.ok) {
        if (trigger !== "auto-new-tiles" && distributionView.isVisible()) {
          await distributionView.updateFromRooms({
            snapshot,
            parallelism: combatWorkerPool.getParallelism(),
            onProgress: (current, total) => {
              setControlStatus({
                running: true,
                ratio: current / Math.max(1, total),
                message: t("roomDistributionCalculatingFmt", { current, total })
              });
            }
          });
        }
        if (destroyed || snapshot?.isStale?.()) return;
        if (snapshot) {
          progressTracker.updateAutoRecalcBaseline(snapshot.state);
          curveEngine.scheduleBackgroundPrecompute(snapshot.state, {
            scope: "floor",
            inputRevision,
            labyrinthUpgradeLevels: snapshot.labyrinthUpgradeLevels
          });
        }
        resultsStore.flushRoomResults();
        const doneMsg = resultsStore.hasRoomResultsStorageError()
          ? "结果仅保留在本页，本机保存失败。请检查浏览器存储空间。"
          : outcome.message || t("calcDone");
        setControlStatus({ running: false, ratio: 1, error: outcome.failedCount > 0, message: doneMsg });
        domScheduler.scheduleNow();
      }
    } catch (error) {
      if (!destroyed && !snapshot?.isStale?.()) {
        setControlStatus({
          running: false,
          error: true,
          message: `${t("calcFailed")} · ${error?.message || String(error)}`
        });
      }
    } finally {
      combatWorkerPool.scheduleIdleRelease(60000);
      activeFloorRun = null;
      manualUpdateRunning = false;
      if (!destroyed && snapshot?.isStale?.()) {
        setControlStatus({ running: false, ratio: 0, message: t("pending") });
      }
    }
  }

  // ---------- 单一主刷新循环（由 domScheduler 统一驱动） ----------

  function syncCharacterIdentity(state) {
    const identity = getIdentity(state);
    const identityChanged = identity !== previousIdentity;
    if (identityChanged) {
      previousIdentity = identity;
      cachedRoomGridParent = null;
      cachedRoomGridDoc = null;
      cachedActionNameEl = null;
      lastMapFingerprint = "";
      lastMapHoverFingerprint = "";
      lastBeaconItemSig = "";
      lastGrid = null;
      lastNodes = [];
      previousRoute = null;
      previousQueue = [];
      routeTerrainSig = "";
      lastSigRefs = null;
      lastSigIdentity = "";
      lastSigResult = "";
      fingerprintTracker.reset();
      lastProfileCheckRevision = -1;
      lastProfileCheckIdentity = "";
      lastProfileCheckDone = false;
      curveEngine.stopBackgroundPrecompute();
      automationSolver.cancel();
      automationView.resetForCharacterSwitch?.();
      distributionView.resetForCharacterSwitch?.();
      roomLog.initialize();
      progressTracker.resetAutoRecalcState();
      progressTracker.resetLiveRoomHealth();
      progressTracker.clearLiveDisplay?.();
      quickRestart.cancel?.();
      clearDisplayedBadgesAndPreviews();
      if (!manualUpdateRunning) {
        setControlStatus({ running: false, ratio: 0, message: t("pending") });
      }
      tokenController.refresh(true);
    }

    const preserveAutoRun = automationSolver.getActiveSnapshot()?.identity === identity;
    const leftFloor = activeFloorRun && !activeFloorRun.cancelled && activeFloorRun.isStale();
    if (leftFloor) activeFloorRun.cancelled = true;
    if (identityChanged) {
      combatWorkerPool.reset(new Error("角色已切换"));
    } else if (leftFloor && !preserveAutoRun) {
      // 同角色切楼层仅按标签取消旧楼层排队任务，保留热 Worker 避免冷启动重建
      combatWorkerPool.cancelByTag?.("floor-calc", new Error("迷宫楼层已切换"));
    }

    return { identity, identityChanged, preserveAutoRun };
  }

  function syncCalculationSignature(state, identity, identityChanged, preserveAutoRun) {
    const sig = computeCalculationSignature(state, true);
    if (identityChanged || (previousCalcSignature !== null && sig !== previousCalcSignature && !preserveAutoRun)) {
      inputRevision += 1;
    }
    if (!preserveAutoRun || identityChanged) previousCalcSignature = sig;
  }

  function runProfileDiffIfStale(state, identity) {
    const initClientData = stateReader.getInitClientData();
    if (!initClientData || !state?.characterLabyrinth) return;
    const stale =
      !lastProfileCheckDone || inputRevision !== lastProfileCheckRevision || identity !== lastProfileCheckIdentity;
    if (!stale) {
      const curveStatus = curveEngine.getPrecomputeStatus();
      if (curveStatus.stage === "idle" || (curveStatus.stage === "paused" && !curveStatus.userPaused)) {
        curveEngine.scheduleBackgroundPrecompute(state, { inputRevision });
      }
      return;
    }

    lastProfileCheckDone = true;
    lastProfileCheckRevision = inputRevision;
    lastProfileCheckIdentity = identity;

    const diff = fingerprintTracker.detectRoomProfileChanges(state, initClientData, { identity });
    const roomRows = Array.isArray(state.characterLabyrinth.roomData) ? state.characterLabyrinth.roomData : [];
    const flatRooms = roomRows.flat();
    const colCount = Array.isArray(roomRows[0]) ? roomRows[0].length : 0;

    if (
      !diff.identityChanged &&
      flatRooms.length > 0 &&
      colCount > 0 &&
      (diff.changedSkills.length || diff.changedMonsters.length)
    ) {
      const changedSkills = new Set(diff.changedSkills);
      const changedMonsters = new Set(diff.changedMonsters);
      const roomCells = findRoomGridCells(doc, flatRooms.length);
      const affectedCombatKeys = [];

      for (let idx = 0; idx < flatRooms.length; idx += 1) {
        const room = flatRooms[idx];
        const cell = roomCells[idx];
        if (!room || !cell) continue;
        const roomKey = `${idx % colCount},${Math.floor(idx / colCount)}`;
        if (!resultsStore.isRoomResultDisplayable(state, roomKey, cell)) continue;

        if (room.roomType === LABYRINTH_SKILLING_ROOM_TYPE && changedSkills.has(room.skillHrid)) {
          const updated = skillingSolver.evaluateSkillingRoom(state, initClientData, room, diff.maxEnhancementByItem, {
            labyrinthUpgradeLevels: diff.labyrinthUpgradeLevels,
            profile: diff.skillProfiles.get(room.skillHrid)
          });
          if (updated) {
            upsertBadge(cell, updated.clearChance, updated.expectedSecondsPerClear, updated.debug);
            updateRoomEstimate(roomKey, updated);
            const skillingPreview = updated.skillingPreview ? { ...updated.skillingPreview, room, roomKey } : null;
            if (skillingPreview) previewTooltip?.bindCellPreview?.(cell, skillingPreview);
            resultsStore.saveRoomResult(state, roomKey, updated, { skillingPreview });
          }
        } else if (room.roomType === LABYRINTH_COMBAT_ROOM_TYPE && changedMonsters.has(room.monsterHrid)) {
          previewTooltip?.unbindCellPreview?.(cell);
          affectedCombatKeys.push(roomKey);
        }
      }

      if (affectedCombatKeys.length) {
        previewTooltip?.hide?.();
        resultsStore.invalidateSavedRoomKeys(state, affectedCombatKeys);
        void runManualUpdate({ trigger: "auto-new-tiles", roomKeys: affectedCombatKeys });
      }
    }

    curveEngine.scheduleBackgroundPrecompute(state, {
      scope: "floor",
      inputRevision,
      maxEnhancementByItem: diff.maxEnhancementByItem,
      labyrinthUpgradeLevels: diff.labyrinthUpgradeLevels,
      combatProfiles: diff.combatProfiles,
      skillProfiles: diff.skillProfiles
    });
  }

  function refreshMapAndPlanner(state) {
    const gridEl = doc.querySelector('[class*="LabyrinthPanel_roomGrid"]');
    if (!isElementVisible(gridEl)) {
      if (plannerVisible) {
        plannerPanel.hide();
        plannerVisible = false;
      }
      plannerHost.setPanelActive(false);
      lastMapFingerprint = "";
      lastMapHoverFingerprint = "";
      lastBeaconItemSig = "";
      lastGrid = null;
      lastNodes = [];
      routeTerrainSig = "";
      previousRoute = null;
      return false;
    }

    let map = null;
    try {
      map = readMap(doc, state, gridEl);
    } catch (error) {
      lastMapFingerprint = "";
      lastMapHoverFingerprint = "";
      lastBeaconItemSig = "";
      lastGrid = null;
      lastNodes = [];
      routeTerrainSig = "";
      previousRoute = null;
      plannerPanel.error(`无法规划：${error.message}`, gridEl);
      plannerVisible = true;
      return false;
    }

    if (!map) {
      if (plannerVisible) {
        plannerPanel.hide();
        plannerVisible = false;
      }
      plannerHost.setPanelActive(false);
      lastMapFingerprint = "";
      lastMapHoverFingerprint = "";
      lastBeaconItemSig = "";
      lastGrid = null;
      lastNodes = [];
      routeTerrainSig = "";
      previousRoute = null;
      return false;
    }

    plannerHost.setPanelActive(true);
    applyShrouds(map, state);
    syncManualPathIgnoreSkip(state);

    // 地形指纹与探照灯悬停指纹分离：滑过格子走超轻悬停快路径，零寻路/零路线重建
    const mapFp = `${computeMapFingerprint(map)}|s:${map.shroudCount ?? ""}:${map.shroudInfoKnown ? 1 : 0}`;
    const hoverFp = computeMapHoverFingerprint(map);
    const beaconItemSig = `${state?.characterLabyrinth?.beaconItemHrid || ""}|${
      state?.characterLabyrinth?.beaconCount ?? ""
    }|${state?.characterLabyrinth?.torchCount ?? ""}|${state?.characterLabyrinth?.torchItemHrid || ""}|${resultsStore.getRoomResultsRevision()}|${latestRoomEstimates.size}|${manualUpdateRunning ? 1 : 0}`;
    const nodesUnchanged = map.nodes.length === lastNodes.length && map.nodes.every((n, i) => n === lastNodes[i]);

    const extras = {
      state,
      getRoomEvaluations: (floorKey) => resultsStore.getRoomEvaluations(floorKey, latestRoomEstimates),
      resultsRevision: resultsStore.getRoomResultsRevision(),
      roomEstimateCount: latestRoomEstimates.size,
      batchCalculating: manualUpdateRunning,
      companionTools,
      openCompanionDialog: () => companionTools.openDialog()
    };

    if (mapFp === lastMapFingerprint && doc.getElementById(DOM_IDS.PLANNER_PANEL) && nodesUnchanged) {
      if (map.grid !== lastGrid || beaconItemSig !== lastBeaconItemSig) {
        applyBeacons(map, state);
        plannerPanel.updateReveal(map, extras);
        lastGrid = map.grid;
        lastBeaconItemSig = beaconItemSig;
        lastMapHoverFingerprint = hoverFp;
      } else if (hoverFp !== lastMapHoverFingerprint) {
        plannerPanel.updateHover?.(map, state);
        lastMapHoverFingerprint = hoverFp;
      }
      return true;
    }

    applyBeacons(map, state);
    const terrainSig = stripQueueFromFingerprint(mapFp);
    const added = map.queue.slice(previousQueue.length);
    const offset = previousRoute?.indexOf(added[0]) ?? -1;
    const followsRoute =
      terrainSig === routeTerrainSig &&
      map.queue.length >= previousQueue.length &&
      previousQueue.every((id, i) => map.queue[i] === id) &&
      (added.length === 0 || (offset >= 0 && offset <= 1 && added.every((id, i) => previousRoute[offset + i] === id)));

    const speedResult = planPath(map, { preferredPath: followsRoute ? previousRoute : undefined });
    previousRoute = (speedResult.main || speedResult.breakthrough)?.path || null;
    previousQueue = [...map.queue];
    routeTerrainSig = terrainSig;

    plannerPanel.update(map, speedResult, state, extras);
    const wasVisible = plannerVisible;
    plannerVisible = true;
    if (!wasVisible) syncLiveRoomCard(progressTracker.getLatestEstimate());
    lastMapFingerprint = mapFp;
    lastMapHoverFingerprint = hoverFp;
    lastBeaconItemSig = beaconItemSig;
    lastGrid = map.grid;
    lastNodes = map.nodes;
    return true;
  }

  function refreshAll(flags = null) {
    if (destroyed || !doc || doc.hidden) return;
    // 顶部动作栏独立快路径：仅当实时监控节点脱落时补挂，避免日常计时触发全量地图与签名重算
    if (flags?.header && !flags.childList && !flags.attributes && !flags.characterData) {
      if (isLiveHeaderDetached()) {
        const liveState = stateReader.peekGameState() || stateReader.getGameState();
        progressTracker.refresh(liveState, null, { forcePresent: true });
        syncQuickRestartHeaderBadge(liveState);
      }
      return;
    }

    const state = stateReader.getGameState();
    archiveController.observeState(state);

    const { identity, identityChanged, preserveAutoRun } = syncCharacterIdentity(state);
    if (state?.characterLabyrinth) {
      resultsStore.syncRoomResultScope(state);
    }
    const needHeaderRestore = Boolean(flags?.header && isLiveHeaderDetached());
    progressTracker.refresh(state, null, needHeaderRestore ? { forcePresent: true } : undefined);
    curveEngine.setLiveCombatPaused?.(progressTracker.isInLiveCombat());
    roomLog.syncState(state);
    if (historyView.isVisible()) historyView.refresh();

    const hasMap = refreshMapAndPlanner(state);
    const hasAuto = automationView.refresh();
    const hasShop = Boolean(tokenView.refresh());
    if (hasShop) tokenController.refresh();

    // 非迷宫态跳过昂贵的全背包/15 字典序列化签名，仅在切号或迷宫面/活动计算期间校验输入变化
    if (
      identityChanged ||
      (state?.characterLabyrinth &&
        (hasMap ||
          hasAuto ||
          manualUpdateRunning ||
          automationSolver.isRunning() ||
          progressTracker.isLiveContextActive()))
    ) {
      syncCalculationSignature(state, identity, identityChanged, preserveAutoRun);
    }

    if (state?.characterLabyrinth) {
      const displaySig = getLabyrinthDisplaySignature(state, identity);
      if (displaySig && displaySig !== progressTracker.getLastDisplaySignature()) {
        progressTracker.markLabyrinthTransition(displaySig, { preserveTooltip: hasAuto });
        setControlStatus({ running: false, ratio: 0, message: t("pending") });
      }
      progressTracker.syncCompletedRoomCleanup(state);
      if (hasMap) {
        restoreSavedRoomResults(state, lastNodes);
        if (lastGrid) ensureControlPanel(lastGrid);
      }
      if (hasMap || hasAuto) {
        runProfileDiffIfStale(state, identity);
      }
      if (hasMap) {
        progressTracker.scheduleAutoRecalcIfNeeded(state);
      }
    } else {
      const dock = doc.getElementById(DOM_IDS.CALC_DOCK);
      if (dock && !dock.hidden) dock.hidden = true;
    }

    // 自适应调度：仅在可见迷宫面或真实进行房间挑战/任务时活跃，非迷宫页自动降频休眠
    const isActiveSurface = Boolean(
      hasMap ||
      hasAuto ||
      hasShop ||
      manualUpdateRunning ||
      automationSolver.isRunning() ||
      progressTracker.isLiveContextActive() ||
      quickRestart.hasActiveSession()
    );
    domScheduler.setActive(isActiveSurface);
  }

  // ---------- 启动与完整销毁 ----------

  function start() {
    if (destroyed || !doc) return;
    ensureThemeStyle(doc);
    installTooltipDelegate(doc);
    roomLog.initialize();
    archiveController.start();
    sidebarController.start();
    unsubSettingUpdated = wsBus.onMessage("setting_updated", (packet) => {
      if (destroyed) return;
      const nextSetting = packet?.msg?.characterSetting;
      if (nextSetting && typeof nextSetting === "object") {
        syncManualPathIgnoreSkip(null, nextSetting);
      }
      domScheduler.scheduleNow();
    });
    // 切换角色/重连时立刻作废旧 React 实例缓存并刷新，防止 SPA 切号粘滞旧角色状态
    unsubInitCharacterData = wsBus.onMessage("init_character_data", () => {
      if (destroyed) return;
      stateReader.invalidate();
      domScheduler.scheduleNow();
    });

    domScheduler.onDomChange((flags) => refreshAll(flags));
    domScheduler.onTick(() => refreshAll(null));
    domScheduler.onVisibilityChange((visible) => {
      if (visible) {
        refreshAll(null);
      } else {
        resultsStore.flushAll();
        roomLog.flushStorage();
        tokenController.flushAll();
        void curveEngine.flush();
      }
    });
    domScheduler.start();
    domScheduler.pauseWhile(() => refreshAll(null));
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;

    // 1. 优先落盘所有持久化存储
    resultsStore.flushAll();
    roomLog.flushStorage();
    tokenController.flushAll();
    void curveEngine.flush();

    // 2. 终止异步任务、Worker、定时器与观测器
    automationSolver.cancel();
    domScheduler.destroy();
    plannerHost.destroy();
    combatWorkerPool.dispose();
    curveEngine.dispose();
    progressTracker.destroy();
    quickRestart.destroy();
    roomLog.destroy();
    tokenController.destroy();
    gameTimingLoader.destroy();
    stateReader.destroy();
    sidebarController.destroy();
    resultsStore.destroy();
    void archiveController.destroy();

    // 3. 卸载所有 UI 视图、清理自有 DOM/角标/绑定标记与主题样式（保留原生进度条 DOM 自动恢复显示）
    automationView.destroy();
    distributionView.destroy();
    historyView.destroy();
    tokenView.destroy();
    companionTools.destroy();
    plannerPanel.destroy();
    previewTooltip.destroy();
    if (doc) {
      destroyTooltipDelegate(doc);
      for (const id of [
        DOM_IDS.CALC_DOCK,
        DOM_IDS.CONTROL,
        LIVE_ROOM_CARD_ID,
        DOM_IDS.LIVE_ACTION_RATE,
        DOM_IDS.QUICK_RESTART_HEADER
      ]) {
        doc.getElementById(id)?.remove();
      }
      for (const badge of doc.querySelectorAll(`.${DOM_CLASSES.BADGE}`)) {
        badge.remove();
      }
      removeThemeStyle(doc);
    }

    // 4. 安全恢复自有 WS 钩子（不覆盖第三方钩子）
    unsubSettingUpdated?.();
    unsubSettingUpdated = null;
    unsubInitCharacterData?.();
    unsubInitCharacterData = null;
    wsBus.setTypeGate?.(["battle_updated", "battle_consumable_ability_updated", "actions_updated", "new_battle"], null);
    wsBus.destroy();
    latestRoomEstimates.clear();
    controlUi = null;

    // 5. 释放全局实例句柄
    if (globalThis[GLOBAL_HANDLE_KEY] === publicHandle) {
      delete globalThis[GLOBAL_HANDLE_KEY];
    }
  }

  const publicHandle = Object.freeze({
    version: "__BUILD_VERSION__",
    status: "ready",
    plan: planPath,
    refresh: () => refreshAll(null),
    destroy
  });

  if (autoStart) start();
  return publicHandle;
}

// 浏览器环境下自动挂载唯一只读全局句柄（重复加载防重入）
if (
  typeof document !== "undefined" &&
  !globalThis[GLOBAL_HANDLE_KEY] &&
  !globalThis.__MWI_LABYRINTH_SKIP_AUTO_MOUNT__
) {
  globalThis[GLOBAL_HANDLE_KEY] = createAssistant();
}
