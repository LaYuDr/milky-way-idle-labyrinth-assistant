// 房间计算结果、推荐结果、经验目标与推荐预填写统一持久化存储层：
// - 合并 room-results + recommendation-results + experience（目标与扫描模式）+ prefill（开关与三种推荐值适配）；
// - 复用 src/core/utils.js 的 encodeFiniteSafeJson / decodeFiniteSafeJson（同时兼容旧版 Infinity 标记读回）；
// - P0 性能修复：推荐结果落盘改为 250ms 防抖合批并剥离庞大的 detailPreview，消除 23× 同步 localStorage 阻塞；
// - 完整保留角色隔离、楼层作用域隔离、读回校验与 pagehide / visibilitychange 落盘。

import {
  COMBAT_MODEL_SIGNATURE,
  COMBAT_UPGRADE_ON_HOVER,
  LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES,
  LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES,
  LABYRINTH_COMBAT_ROOM_TYPE,
  LABYRINTH_SKILLING_ROOM_TYPE,
  STORAGE_KEYS
} from "../core/config.js";
import { decodeFiniteSafeJson, encodeFiniteSafeJson, finiteNumber } from "../core/utils.js";
import { getSkillLevel } from "../game/character-snapshot.js";
import { getSkillExperienceValue } from "../live/room-log.js";

const EXPERIENCE_SCAN_STORAGE_KEY = "mwi-labyrinth:calculator:experience-scan:v1";
const LEGACY_PREFILL_STORAGE_KEY = "mwi-labyrinth:prefill-enabled:v1";
const ROOM_SAVE_DEBOUNCE_MS = 800;
const REC_SAVE_DEBOUNCE_MS = 250;
const MAX_ROOM_RESULTS_BYTES = 2000000;
const MAX_RECOMMENDATION_BYTES = 1000000;

const EXPERIENCE_ROOM_KEYS = new Set([
  ...LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES.map((e) => e.key),
  ...LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES.map((e) => e.key)
]);

// ---------- 兼容旧版 Infinity 标记的单次 JSON 解码 ----------

function decodeStoredJson(raw) {
  return JSON.parse(raw, (_k, v) => {
    if (v === "__MWI_POS_INF__") return Number.POSITIVE_INFINITY;
    if (v === "__MWI_NEG_INF__") return Number.NEGATIVE_INFINITY;
    if (
      v &&
      typeof v === "object" &&
      !Array.isArray(v) &&
      (v.mwiLabNumber === "Infinity" || v.mwiLabInfinity === true) &&
      Object.keys(v).length === 1
    ) {
      return Number.POSITIVE_INFINITY;
    }
    return v;
  });
}

function normalizeFloorScope(raw) {
  if (typeof raw !== "string" || !raw) return "";
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length === 3) {
      return JSON.stringify([String(parsed[0] ?? ""), String(parsed[1] ?? ""), Number(parsed[2])]);
    }
  } catch {
    /* 保留原字符串 */
  }
  return raw;
}

function safeCloneValue(val) {
  if (val === null || val === undefined) return null;
  try {
    return structuredClone(val);
  } catch {
    return decodeFiniteSafeJson(encodeFiniteSafeJson(val));
  }
}

// ---------- 经验目标归一化与升级耗时 ----------

export function normalizeExperienceTarget(value) {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function experienceInputToTarget(value) {
  const n = normalizeExperienceTarget(value);
  return n === null ? null : normalizeExperienceTarget(n * 1000);
}

export function experienceTargetToInput(value) {
  const n = normalizeExperienceTarget(value);
  return n === null ? "" : String(n / 1000);
}

export function formatNextLevelTime(hours) {
  if (!Number.isFinite(hours) || hours <= 0) return "—";
  if (hours < 1 / 60) return "<1 分钟";
  if (hours < 1) return `${Math.ceil(hours * 60)} 分钟`;
  return `${hours.toFixed(1)} 小时`;
}

export function computeNextLevelTime({ skillId, targets, state, initClientData } = {}) {
  const key = String(skillId || "").replace(/^\/skills\//, "");
  if (!EXPERIENCE_ROOM_KEYS.has(key)) return null;
  const hrid = `/skills/${key}`;
  const target = targets?.[key] ?? targets?.[hrid];
  if (!Number.isFinite(target) || target <= 0) return null;
  const skillMap = state?.characterSkillMap;
  const level = getSkillLevel(skillMap, hrid);
  const experience = getSkillExperienceValue(skillMap, hrid);
  const table = initClientData?.levelExperienceTable;
  const start = table?.[level];
  const next = table?.[level + 1];
  if (
    !Number.isSafeInteger(level) ||
    level < 1 ||
    !Number.isFinite(experience) ||
    !Number.isFinite(start) ||
    start < 0 ||
    !Number.isFinite(next) ||
    next <= start ||
    experience < start ||
    experience >= next
  ) {
    return null;
  }
  const remaining = next - experience;
  const hours = remaining / target;
  return Number.isFinite(hours) && hours > 0 ? { remaining, target, hours } : null;
}

// ---------- 预填写三种推荐值适配（按胜率 / 按耗时 / 按经验统一为 levelDelta + 1） ----------

export function formatPrefillSettingValue(value) {
  const n = Math.floor(finiteNumber(value, 0));
  return n > 0 ? `+${n}` : String(n);
}

export function adaptRecommendationForPrefill(recommendation) {
  if (!recommendation || recommendation.status !== "ready") return null;
  if (!Number.isInteger(recommendation.levelDelta)) return null;
  const setting = recommendation.levelDelta + 1;
  if (!Number.isSafeInteger(setting) || setting < -999 || setting > 999) return null;
  return {
    basis: String(recommendation.basis || "winRate"),
    levelDelta: recommendation.levelDelta,
    setting,
    text: formatPrefillSettingValue(setting),
    value: String(setting)
  };
}

export function parsePrefillSettingText(text, expectedSettingAttr = null) {
  const trimmed = String(text || "").trim();
  if (!trimmed || !/^[+-]?\d+$/.test(trimmed)) return null;
  if (expectedSettingAttr !== null && expectedSettingAttr !== trimmed) return null;
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value) || value < -999 || value > 999) return null;
  return { value: String(value), numeric: value, text: trimmed };
}

function isValidRecommendationEntry(entry) {
  return (
    Array.isArray(entry) &&
    typeof entry[0] === "string" &&
    /^[a-zA-Z0-9_/-]{1,120}$/.test(entry[0]) &&
    Boolean(entry[1]) &&
    ["ready", "excluded", "error"].includes(entry[1].status) &&
    (entry[1].status !== "ready" ||
      (Number.isSafeInteger(entry[1].levelDelta) &&
        entry[1].levelDelta >= -1000 &&
        entry[1].levelDelta <= 998 &&
        Number.isFinite(entry[1].clearChance) &&
        entry[1].clearChance >= 0 &&
        entry[1].clearChance <= 1))
  );
}

// 持久化前剥离庞大的 detailPreview，避免 23× 同步序列化阻塞主线程与撑爆 localStorage
function stripRecommendationForStorage(record) {
  if (!record || typeof record !== "object") return record;
  const rest = { ...record };
  delete rest.detailPreview;
  if (rest.experienceAnalysis && typeof rest.experienceAnalysis === "object") {
    const { best, peak, ...analysisRest } = rest.experienceAnalysis;
    const stripSample = (sample) => {
      if (!sample || typeof sample !== "object") return sample;
      const sampleRest = { ...sample };
      delete sampleRest.result;
      return sampleRest;
    };
    rest.experienceAnalysis = {
      ...analysisRest,
      ...(best ? { best: stripSample(best) } : {}),
      ...(peak ? { peak: stripSample(peak) } : {})
    };
  }
  return rest;
}

// ---------- 统一结果与配置存储控制器 ----------

export function createResultsStore({
  storage,
  getIdentity = () => "",
  getGameState = () => null,
  getInitClientData = () => null,
  getLatestCombatProfileHash = null,
  getLatestSkillProfileKey = null,
  getShroudSuccessRate = null,
  getRoomTypeKey = null,
  resolveSkipThreshold = null,
  getCombatBaseLevel = null,
  isCalculableRoom = (room) =>
    Boolean(room && (room.roomType === LABYRINTH_COMBAT_ROOM_TYPE || room.roomType === LABYRINTH_SKILLING_ROOM_TYPE)),
  onRoomScopeChanged = null,
  win = globalThis.window || null,
  doc = globalThis.document || null,
  timers = globalThis
} = {}) {
  let destroyed = false;

  // ---- 1. 单层房间计算结果 ----
  let roomScope = "";
  let roomScopeOwner = "";
  let lastScopeIdentity = "";
  let lastScopeStartedAt = "";
  let lastScopeFloor = NaN;
  let lastScopeJson = "";
  let roomRecords = new Map();
  let roomRecordsRevision = 0;
  let roomWriteRevision = 0;
  let roomDirty = false;
  let roomSaveTimer = null;
  let roomStorageError = false;
  const pendingRoomWrites = new Map();
  const oversizeRoomOwners = new Set();

  function computeRoomScope(state) {
    const labyrinth = state?.characterLabyrinth;
    const identity = getIdentity();
    if (!identity || !labyrinth?.startedAt || !Number.isInteger(labyrinth.currentFloor)) return "";
    const startedAt = String(labyrinth.startedAt);
    const floor = labyrinth.currentFloor;
    if (identity === lastScopeIdentity && startedAt === lastScopeStartedAt && floor === lastScopeFloor) {
      return lastScopeJson;
    }
    lastScopeIdentity = identity;
    lastScopeStartedAt = startedAt;
    lastScopeFloor = floor;
    lastScopeJson = JSON.stringify([identity, startedAt, floor]);
    return lastScopeJson;
  }

  function flushRoomResults() {
    if (roomSaveTimer !== null) {
      timers.clearTimeout(roomSaveTimer);
      roomSaveTimer = null;
    }
    if (roomDirty && roomScope && roomScopeOwner) {
      const owner = roomScopeOwner;
      oversizeRoomOwners.delete(owner);
      pendingRoomWrites.set(owner, {
        schema: 1,
        scope: roomScope,
        rooms: [...roomRecords.values()],
        rev: ++roomWriteRevision
      });
      roomDirty = false;
    }
    if (!storage) return true;
    for (const [owner, payload] of pendingRoomWrites) {
      try {
        const raw = encodeFiniteSafeJson(payload);
        if (raw.length > MAX_ROOM_RESULTS_BYTES) {
          pendingRoomWrites.delete(owner);
          oversizeRoomOwners.add(owner);
          continue;
        }
        storage.setItem(STORAGE_KEYS.ROOM_RESULTS, raw, owner);
        const stored = storage.getItem(STORAGE_KEYS.ROOM_RESULTS, owner);
        if (stored && stored.length === raw.length && stored.slice(-32) === raw.slice(-32)) {
          pendingRoomWrites.delete(owner);
          oversizeRoomOwners.delete(owner);
        }
      } catch {
        /* 保留待重试快照，绝不串写到其他角色 */
      }
    }
    const currentId = getIdentity();
    roomStorageError = pendingRoomWrites.has(currentId) || oversizeRoomOwners.has(currentId);
    return pendingRoomWrites.size === 0 && !oversizeRoomOwners.has(currentId);
  }

  function scheduleRoomResultsFlush() {
    if (roomSaveTimer !== null) return;
    roomSaveTimer = timers.setTimeout(() => {
      roomSaveTimer = null;
      flushRoomResults();
    }, ROOM_SAVE_DEBOUNCE_MS);
  }

  function syncRoomResultScope(state) {
    const next = computeRoomScope(state);
    if (!next || next === roomScope) return next;
    flushRoomResults();
    roomScope = next;
    roomScopeOwner = getIdentity();
    roomRecords = new Map();
    roomRecordsRevision += 1;
    oversizeRoomOwners.delete(roomScopeOwner);
    roomStorageError = pendingRoomWrites.has(roomScopeOwner);
    onRoomScopeChanged?.(next);

    const raw = storage?.getItem(STORAGE_KEYS.ROOM_RESULTS);
    if (!raw) return next;
    try {
      if (raw.length > MAX_ROOM_RESULTS_BYTES) throw new Error("Room results too large");
      const data = decodeStoredJson(raw);
      if (data.schema !== 1 || data.scope !== roomScope || !Array.isArray(data.rooms) || data.rooms.length > 4096) {
        throw new Error("Room results scope or schema mismatch");
      }
      for (const entry of data.rooms) {
        if (!/^\d{1,2},\d{1,2}$/.test(entry?.key) || !Number.isFinite(entry.savedAt)) continue;
        const r = entry.result;
        if (
          r &&
          (!Number.isFinite(r.clearChance) ||
            r.clearChance < 0 ||
            r.clearChance > 1 ||
            !(
              r.expectedSecondsPerClear === Infinity ||
              (Number.isFinite(r.expectedSecondsPerClear) && r.expectedSecondsPerClear >= 0)
            ))
        ) {
          continue;
        }
        if (!r && !entry.skillingPreview && !entry.combatPreview) continue;
        roomRecords.set(entry.key, entry);
      }
    } catch {
      storage?.removeItem(STORAGE_KEYS.ROOM_RESULTS);
    }
    return next;
  }

  function resetSavedRoomResults(state) {
    if (!syncRoomResultScope(state)) return;
    if (roomSaveTimer !== null) {
      timers.clearTimeout(roomSaveTimer);
      roomSaveTimer = null;
    }
    roomDirty = false;
    const owner = getIdentity();
    pendingRoomWrites.delete(owner);
    oversizeRoomOwners.delete(owner);
    roomRecords.clear();
    roomRecordsRevision += 1;
    storage?.removeItem(STORAGE_KEYS.ROOM_RESULTS);
    roomStorageError = Boolean(storage && storage.getItem(STORAGE_KEYS.ROOM_RESULTS) !== null);
  }

  function saveRoomResult(state, roomKey, result, { skillingPreview = null, combatPreview = null } = {}) {
    if (!roomScope || computeRoomScope(state) !== roomScope || computeRoomScope(getGameState()) !== roomScope) return;
    if (!result && !skillingPreview && !combatPreview) return;
    const entry = {
      key: roomKey,
      savedAt: Date.now(),
      result: result
        ? {
            clearChance: result.clearChance,
            expectedSecondsPerClear: result.expectedSecondsPerClear ?? Infinity,
            debug: String(result.debug || "")
          }
        : null,
      skillingPreview: safeCloneValue(skillingPreview),
      combatPreview: safeCloneValue(combatPreview)
    };
    roomRecords.set(roomKey, entry);
    roomRecordsRevision += 1;
    roomDirty = true;
    scheduleRoomResultsFlush();
  }

  function invalidateSavedRoomKeys(state, roomKeys) {
    if (!Array.isArray(roomKeys) || !roomKeys.length) return;
    if (!roomScope || computeRoomScope(state) !== roomScope) return;
    let removed = false;
    for (const roomKey of roomKeys) {
      if (roomRecords.delete(roomKey)) removed = true;
    }
    if (removed) {
      roomRecordsRevision += 1;
      roomDirty = true;
      scheduleRoomResultsFlush();
    }
  }

  function getSavedRoomResult(state, roomKey) {
    if (!roomKey || !roomScope || computeRoomScope(state) !== roomScope) return null;
    return roomRecords.get(roomKey) || null;
  }

  function isRoomResultDisplayable(state, roomKey, cell = null) {
    const [x, y] = String(roomKey || "")
      .split(",")
      .map(Number);
    const room = state?.characterLabyrinth?.roomData?.[y]?.[x];
    return (
      isCalculableRoom(room) &&
      room.isCleared !== true &&
      !String(cell?.className || "").includes("LabyrinthPanel_clearedRoom")
    );
  }

  function hasSavedRoomResult(state, roomKey) {
    if (computeRoomScope(state) !== roomScope || !roomRecords.has(roomKey)) return false;
    const record = roomRecords.get(roomKey);
    if (record.combatPreview) {
      if (record.combatPreview.combatModelSignature !== COMBAT_MODEL_SIGNATURE) return false;
      const [rx, ry] = roomKey.split(",").map(Number);
      const monsterHrid =
        record.combatPreview.monsterHrid || state?.characterLabyrinth?.roomData?.[ry]?.[rx]?.monsterHrid;
      const expectedProfileHash = getLatestCombatProfileHash?.(monsterHrid);
      if (expectedProfileHash && record.combatPreview.profileHash !== expectedProfileHash) return false;
      const impact = record.combatPreview.upgradeImpact;
      if (impact) {
        if (Object.values(impact).some((item) => item?.cost !== null && !Number.isFinite(item?.experiencePerHour))) {
          return false;
        }
      } else if (!COMBAT_UPGRADE_ON_HOVER) {
        return false;
      }
    }
    const preview = record.skillingPreview;
    if (preview && preview.type !== "reward-only") {
      const [rx, ry] = roomKey.split(",").map(Number);
      const skillHrid =
        (preview.skillId ? `/skills/${preview.skillId}` : "") ||
        state?.characterLabyrinth?.roomData?.[ry]?.[rx]?.skillHrid;
      const expectedSkillKey = getLatestSkillProfileKey?.(skillHrid);
      if (expectedSkillKey && preview.profileKey !== expectedSkillKey) return false;
    }
    return !preview || preview.type === "reward-only" || preview.upgradePreviewVersion === 2;
  }

  function getRoomEvaluations(floorKey = "", extraEstimatesMap = null) {
    const state = getGameState();
    const liveScope = computeRoomScope(state);
    const activeScope = roomScope || liveScope;
    if (
      floorKey &&
      (!activeScope || (floorKey !== activeScope && normalizeFloorScope(floorKey) !== normalizeFloorScope(activeScope)))
    ) {
      return {};
    }

    const rows = Array.isArray(state?.characterLabyrinth?.roomData) ? state.characterLabyrinth.roomData : null;
    const shroudItemHrid = state?.characterLabyrinth?.shroudItemHrid || null;
    const manualIgnoreSkip = Boolean(state?.characterSetting?.labyrinthManualPathIgnoreSkip);
    const out = {};

    const toEval = (roomKey, clearChance, expectedSecondsPerClear, baseline = null) => {
      if (!Number.isFinite(clearChance)) return null;
      const p = Math.min(1, Math.max(0, Number(clearChance)));
      const bounded = (v) => Math.min(120, Math.max(1, v));
      let tF = 120;
      let tS = 120;
      const bTrials = Number(baseline?.trials);
      const bSuccesses = Number(baseline?.successes);
      const bTotal = Number(baseline?.totalSpentSeconds);
      const bComoment = Number(baseline?.durationSuccessComomentSeconds);
      const bDeaths = Number(baseline?.failedByDeath);
      if (Number.isFinite(bTrials) && bTrials > 0 && Number.isFinite(bTotal) && bTotal > 0) {
        const mean = bTotal / bTrials;
        const failures = bTrials - bSuccesses;
        if (Number.isFinite(bComoment) && bSuccesses > 0 && failures > 0) {
          tS = bounded(mean + bComoment / bSuccesses);
          tF = bounded(mean - bComoment / failures);
        } else if (bSuccesses > 0 && failures <= 0) {
          tS = bounded(mean);
        } else if (bSuccesses <= 0) {
          tF = bounded(mean);
        } else if (Number.isFinite(bDeaths) && bDeaths > 0) {
          tS = bounded(mean);
          tF = bounded(mean);
        } else if (p > 0 && Number.isFinite(expectedSecondsPerClear)) {
          tS = bounded(expectedSecondsPerClear - ((1 - p) * tF + 1) / p);
        }
      } else if (p > 0 && Number.isFinite(expectedSecondsPerClear)) {
        tS = bounded(expectedSecondsPerClear - ((1 - p) * tF + 1) / p);
      }
      const [x, y] = roomKey.split(",").map(Number);
      const room = rows?.[y]?.[x] || null;
      const lv = Number(room?.recommendedLevel);
      const rawSigma = shroudItemHrid && Number.isFinite(lv) ? getShroudSuccessRate?.(shroudItemHrid, lv) : null;
      const sigma = Number.isFinite(rawSigma) ? rawSigma : null;
      let queueable = true;
      if (room && !manualIgnoreSkip && getRoomTypeKey && resolveSkipThreshold && Number.isFinite(lv)) {
        const typeKey = getRoomTypeKey(room);
        if (typeKey) {
          const threshold = resolveSkipThreshold(typeKey, state);
          const effLevel =
            room.roomType === LABYRINTH_COMBAT_ROOM_TYPE
              ? getCombatBaseLevel?.(state)
              : getSkillLevel(state?.characterSkillMap, room.skillHrid);
          if (Number.isFinite(threshold) && Number.isFinite(effLevel) && effLevel > 0) {
            queueable = lv - effLevel < threshold;
          }
        }
      }
      return { p, t_s: tS, t_f: tF, σ: sigma, queueable };
    };

    for (const [roomKey, entry] of roomRecords.entries()) {
      const r = entry?.result;
      if (!r || !Number.isFinite(r.clearChance)) continue;
      const ev = toEval(roomKey, r.clearChance, r.expectedSecondsPerClear, entry?.combatPreview?.liveCombatBaseline);
      if (ev) out[roomKey] = ev;
    }
    if (extraEstimatesMap instanceof Map) {
      for (const [roomKey, est] of extraEstimatesMap.entries()) {
        if (Object.prototype.hasOwnProperty.call(out, roomKey) || !est) continue;
        const ev = toEval(
          roomKey,
          est.clearChance,
          est.expectedSeconds ?? est.expectedSecondsPerClear,
          est.liveCombatBaseline
        );
        if (ev) out[roomKey] = ev;
      }
    }
    return out;
  }

  // ---- 2. 推荐结果（P0 修复：250ms 防抖合批 + 剥离 detailPreview + 角色隔离 + 读回校验） ----
  let recOwner = null;
  let recBasis = "winRate";
  let recVisible = true;
  let recStorageError = false;
  let recSaveTimer = null;
  let recDirty = false;
  let recDirtyOwner = null;
  let lastSavedRecRaw = "";
  const recommendationMap = new Map();

  function flushRecommendations() {
    if (recSaveTimer !== null) {
      timers.clearTimeout(recSaveTimer);
      recSaveTimer = null;
    }
    if (!recDirty || !storage) return !recStorageError;
    const targetOwner = recDirtyOwner || recOwner;
    recDirty = false;
    recDirtyOwner = null;
    if (!targetOwner || targetOwner !== recOwner) return !recStorageError;

    try {
      const strippedEntries = [];
      for (const [roomKey, record] of recommendationMap.entries()) {
        const pair = [roomKey, stripRecommendationForStorage(record)];
        if (isValidRecommendationEntry(pair)) strippedEntries.push(pair);
      }
      const raw = encodeFiniteSafeJson({
        schema: 1,
        rules: "challenge-70",
        owner: targetOwner,
        basis: recBasis,
        visible: recVisible,
        entries: strippedEntries
      });
      if (raw === lastSavedRecRaw && !recStorageError) return true;
      if (raw.length > MAX_RECOMMENDATION_BYTES) {
        recStorageError = true;
        return false;
      }
      storage.setItem(STORAGE_KEYS.RECOMMENDATION_RESULTS, raw, targetOwner);
      const readBack = storage.getItem(STORAGE_KEYS.RECOMMENDATION_RESULTS, targetOwner);
      recStorageError = readBack !== raw;
      if (!recStorageError) lastSavedRecRaw = raw;
      return !recStorageError;
    } catch {
      recStorageError = true;
      return false;
    }
  }

  function schedulePersistRecommendations() {
    if (destroyed || !recOwner || recOwner !== getIdentity()) return;
    recDirty = true;
    recDirtyOwner = recOwner;
    if (recSaveTimer !== null) return;
    recSaveTimer = timers.setTimeout(() => {
      recSaveTimer = null;
      flushRecommendations();
    }, REC_SAVE_DEBOUNCE_MS);
  }

  function syncRecommendationOwner() {
    const identity = getIdentity();
    if (recOwner !== identity) {
      if (recDirty) flushRecommendations();
      recOwner = identity;
      lastSavedRecRaw = "";
      recVisible = true;
      recommendationMap.clear();
      recStorageError = false;
      if (!identity) return false;
      try {
        const raw = storage?.getItem(STORAGE_KEYS.RECOMMENDATION_RESULTS, identity);
        if (raw && raw.length <= MAX_RECOMMENDATION_BYTES) {
          const saved = decodeStoredJson(raw);
          if (
            saved.schema === 1 &&
            saved.owner === identity &&
            Array.isArray(saved.entries) &&
            saved.entries.length <= 100
          ) {
            const dropOldSkilling = saved.rules !== "challenge-70";
            for (const entry of saved.entries) {
              if (isValidRecommendationEntry(entry)) {
                if (dropOldSkilling && String(entry[0] || "").startsWith("skilling:")) continue;
                recommendationMap.set(entry[0], { ...entry[1], stale: false });
              }
            }
            if (["winRate", "seconds", "experience"].includes(saved.basis)) recBasis = saved.basis;
            recVisible = saved.visible !== false;
            lastSavedRecRaw = raw;
          }
        }
      } catch {
        /* 损坏的旧存储不影响新计算 */
      }
    }
    return Boolean(identity);
  }

  function beginRecommendationSnapshot(basis = recBasis) {
    syncRecommendationOwner();
    if (["winRate", "seconds", "experience"].includes(basis)) recBasis = basis;
    recVisible = true;
    recommendationMap.clear();
    schedulePersistRecommendations();
  }

  function setRecommendationResult(roomTypeKey, record) {
    if (!roomTypeKey) return;
    syncRecommendationOwner();
    recommendationMap.set(roomTypeKey, record);
    schedulePersistRecommendations();
  }

  function hideSavedRecommendations() {
    syncRecommendationOwner();
    recVisible = false;
    schedulePersistRecommendations();
  }

  // ---- 3. 经验目标与扫描模式（按角色隔离 + 读回校验） ----
  const expSessions = new Map();
  let expOwner = null;
  let expSettings = null;
  let expRevision = 0;
  let expStorageError = false;

  function ensureExperienceSession() {
    const identity = getIdentity();
    if (expOwner !== identity) {
      expOwner = identity;
      if (expSessions.has(identity)) {
        expSettings = expSessions.get(identity);
      } else {
        const targets = {};
        try {
          const saved = JSON.parse(storage?.getItem(STORAGE_KEYS.EXPERIENCE_TARGETS, identity) || "{}");
          for (const key of EXPERIENCE_ROOM_KEYS) {
            const n = normalizeExperienceTarget(saved?.[key]);
            if (n !== null) targets[key] = n;
          }
        } catch {
          /* 忽略无效 JSON */
        }
        const mode = storage?.getItem(EXPERIENCE_SCAN_STORAGE_KEY, identity) === "full" ? "full" : "quick";
        expSettings = { targets, mode, targetsDirty: false, modeDirty: false };
        expSessions.set(identity, expSettings);
      }
      expStorageError = Boolean(expSettings.targetsDirty || expSettings.modeDirty);
      expRevision += 1;
    }
    return expSettings;
  }

  function persistExperienceSettings() {
    const s = ensureExperienceSession();
    if (!storage || !expOwner) return !expStorageError;
    for (const [storageKey, flag, raw] of [
      [STORAGE_KEYS.EXPERIENCE_TARGETS, "targetsDirty", JSON.stringify(s.targets)],
      [EXPERIENCE_SCAN_STORAGE_KEY, "modeDirty", s.mode]
    ]) {
      if (!s[flag]) continue;
      try {
        storage.setItem(storageKey, raw, expOwner);
        s[flag] = storage.getItem(storageKey, expOwner) !== raw;
      } catch {
        /* 内存中保留修改以备重试 */
      }
    }
    expStorageError = Boolean(s.targetsDirty || s.modeDirty);
    return !expStorageError;
  }

  function getExperienceTargets() {
    return { ...ensureExperienceSession().targets };
  }

  function saveExperienceTarget(key, value) {
    const s = ensureExperienceSession();
    if (!EXPERIENCE_ROOM_KEYS.has(key)) return false;
    const n = normalizeExperienceTarget(value);
    if (n === null) delete s.targets[key];
    else s.targets[key] = n;
    s.targetsDirty = true;
    expRevision += 1;
    return persistExperienceSettings();
  }

  function getExperienceScanMode() {
    return ensureExperienceSession().mode;
  }

  function saveExperienceScanMode(mode) {
    const s = ensureExperienceSession();
    s.mode = mode === "full" ? "full" : "quick";
    s.modeDirty = true;
    expRevision += 1;
    return persistExperienceSettings();
  }

  function getNextLevelTime(skillId) {
    return computeNextLevelTime({
      skillId,
      targets: getExperienceTargets(),
      state: getGameState(),
      initClientData: getInitClientData()
    });
  }

  // ---- 4. 推荐等级预填写开关（兼容旧键读回 + 内存缓存与 storage 事件失效） ----
  let cachedPrefillEnabled = null;

  function getPrefillEnabled() {
    if (cachedPrefillEnabled !== null) return cachedPrefillEnabled;
    try {
      const current = storage?.rawGet
        ? storage.rawGet(STORAGE_KEYS.RECOMMENDATION_PREFILL)
        : globalThis.localStorage?.getItem(STORAGE_KEYS.RECOMMENDATION_PREFILL);
      if (current !== null && current !== undefined) {
        cachedPrefillEnabled = current !== "false";
        return cachedPrefillEnabled;
      }
      const legacy = storage?.rawGet
        ? storage.rawGet(LEGACY_PREFILL_STORAGE_KEY)
        : globalThis.localStorage?.getItem(LEGACY_PREFILL_STORAGE_KEY);
      cachedPrefillEnabled = legacy !== "false";
      return cachedPrefillEnabled;
    } catch {
      return true;
    }
  }

  function setPrefillEnabled(enabled) {
    const boolVal = Boolean(enabled);
    const raw = String(boolVal);
    try {
      let ok;
      if (storage?.rawSet) {
        storage.rawSet(STORAGE_KEYS.RECOMMENDATION_PREFILL, raw);
        ok = storage.rawGet(STORAGE_KEYS.RECOMMENDATION_PREFILL) === raw;
      } else {
        globalThis.localStorage?.setItem(STORAGE_KEYS.RECOMMENDATION_PREFILL, raw);
        ok = globalThis.localStorage?.getItem(STORAGE_KEYS.RECOMMENDATION_PREFILL) === raw;
      }
      cachedPrefillEnabled = ok ? boolVal : null;
      return ok;
    } catch {
      cachedPrefillEnabled = null;
      return false;
    }
  }

  function flushAll() {
    flushRoomResults();
    flushRecommendations();
    persistExperienceSettings();
  }

  const onPageHide = () => flushAll();
  const onVisibilityChange = () => {
    if (doc?.hidden) flushAll();
  };
  const onStorage = (event) => {
    if (
      !event ||
      !event.key ||
      event.key === STORAGE_KEYS.RECOMMENDATION_PREFILL ||
      event.key === LEGACY_PREFILL_STORAGE_KEY
    ) {
      cachedPrefillEnabled = null;
    }
  };
  win?.addEventListener?.("pagehide", onPageHide);
  win?.addEventListener?.("storage", onStorage);
  doc?.addEventListener?.("visibilitychange", onVisibilityChange);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    flushAll();
    win?.removeEventListener?.("pagehide", onPageHide);
    win?.removeEventListener?.("storage", onStorage);
    doc?.removeEventListener?.("visibilitychange", onVisibilityChange);
  }

  return Object.freeze({
    // 房间计算结果
    computeRoomScope,
    syncRoomResultScope,
    saveRoomResult,
    getSavedRoomResult,
    hasSavedRoomResult,
    isRoomResultDisplayable,
    invalidateSavedRoomKeys,
    resetSavedRoomResults,
    getRoomEvaluations,
    flushRoomResults,
    getRoomResultRecords: () => roomRecords,
    getRoomResultsRevision: () => roomRecordsRevision,
    hasRoomResultsStorageError: () => roomStorageError,

    // 推荐结果
    syncRecommendationOwner,
    beginRecommendationSnapshot,
    setRecommendationResult,
    getRecommendationResult: (key) => recommendationMap.get(key) || null,
    getRecommendationMap: () => recommendationMap,
    getRecommendationBasis: () => recBasis,
    setRecommendationBasis: (basis) => {
      if (["winRate", "seconds", "experience"].includes(basis)) recBasis = basis;
    },
    isRecommendationVisible: () => recVisible,
    hideSavedRecommendations,
    schedulePersistRecommendations,
    flushRecommendations,
    hasRecommendationStorageError: () => recStorageError,

    // 经验目标
    getExperienceTargets,
    saveExperienceTarget,
    getExperienceScanMode,
    saveExperienceScanMode,
    persistExperienceSettings,
    getExperienceRevision: () => expRevision,
    hasExperienceStorageError: () => expStorageError,
    getNextLevelTime,

    // 推荐预填写
    getPrefillEnabled,
    setPrefillEnabled,
    adaptRecommendationForPrefill,

    flushAll,
    destroy
  });
}
