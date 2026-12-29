// 迷宫房间挑战日志追踪器（纯逻辑 + 持久化，视图渲染交给 ui/）：
// - 接入统一 wsBus（src/core/ws-bus.js）；
// - 性能修复：按进行中房间缓存恒定经验倍率，不再每 tick 重算；初始化时仅在恢复未完成旧记录时写入 localStorage；
// - 明确区分 activeSession（进行中）与 sessions（最多 30 条历史），提供 getRenderRevision() 根治每秒全量重建。

import {
  COMBAT_SKILL_HRID_BY_KEY,
  LABYRINTH_AUTOMATION_SKILL_NAME_ZH_BY_KEY,
  LABYRINTH_COMBAT_ROOM_TYPE,
  LABYRINTH_MONSTER_NAME_ZH_BY_TAIL,
  LABYRINTH_MONSTER_NAME_ZH_MAP,
  LABYRINTH_SKILLING_ROOM_TYPE,
  ROOM_LOG_ACTION_OUTCOME_DOUBLE,
  ROOM_LOG_ACTION_OUTCOME_FAIL,
  ROOM_LOG_ACTION_OUTCOME_SUCCESS,
  ROOM_LOG_ACTION_OUTCOME_UNKNOWN,
  ROOM_LOG_MAX_SESSIONS,
  STORAGE_KEYS,
  t
} from "../core/config.js";
import {
  clamp01,
  finiteNumber,
  getContainerValue,
  normalizeChance,
  skillHridToSkillId,
  skillIdToActionTypeHrid
} from "../core/utils.js";
import {
  computeSkillingExperienceBonusForRoom,
  getCrateBuffs,
  getLabyrinthCrateSelection,
  getLabyrinthUpgradeExperienceBonus,
  getSkillingActionMetricsFromState,
  getSkillingBuffMetrics,
  resolveUpgradeLevelsWithStorage
} from "../game/character-snapshot.js";
import { getCurrentPathRoomKey, getRoomAtKey } from "./progress-tracker.js";

const COMBAT_SKILL_HRIDS = Object.freeze(Object.values(COMBAT_SKILL_HRID_BY_KEY));
const MAX_ACTIONS_PER_SESSION = 200;
const SAVE_DEBOUNCE_MS = 4000;

export function formatRoomLogPercent(percentValue) {
  const value = Math.max(0, finiteNumber(percentValue, 0));
  const oneDecimal = Math.round(value * 10) / 10;
  return Math.abs(oneDecimal - Math.round(oneDecimal)) < 0.0001
    ? String(Math.round(oneDecimal))
    : oneDecimal.toFixed(1);
}

export function formatRoomLogExperience(value) {
  const n = Math.max(0, finiteNumber(value, 0));
  if (Math.abs(n - Math.round(n)) < 1e-9) return `${Math.round(n)}`;
  return n.toFixed(1).replace(/\.0$/, "");
}

export function getSkillNameByHrid(skillHrid) {
  const key =
    String(skillHrid || "")
      .split("/")
      .pop() || "";
  return LABYRINTH_AUTOMATION_SKILL_NAME_ZH_BY_KEY[key] || key || "--";
}

export function getCombatMonsterDisplayName(monsterHrid, initClientData = null) {
  const hrid = String(monsterHrid || "");
  if (!hrid) return t("roomLogModeCombat");
  const tail = hrid.split("/").pop() || hrid;
  return (
    LABYRINTH_MONSTER_NAME_ZH_BY_TAIL[tail] ||
    LABYRINTH_MONSTER_NAME_ZH_MAP[hrid] ||
    String(initClientData?.combatMonsterDetailMap?.[hrid]?.name || tail || hrid)
  );
}

export function getSkillExperienceValue(skillMap, skillHrid) {
  const hrid = String(skillHrid || "");
  if (!skillMap || !hrid) return NaN;
  const entry = getContainerValue(skillMap, hrid);
  return entry && Number.isFinite(entry.experience) ? Number(entry.experience) : NaN;
}

export function sanitizeCombatExperienceMap(values) {
  if (!values || typeof values !== "object") return null;
  const result = {};
  for (const hrid of COMBAT_SKILL_HRIDS) {
    const val = values[hrid];
    if (!Number.isFinite(val) || val < 0) return null;
    result[hrid] = Number(val);
  }
  return result;
}

export function readCombatExperienceMap(skillMap) {
  if (!skillMap) return null;
  const raw = {};
  for (const hrid of COMBAT_SKILL_HRIDS) {
    raw[hrid] = getSkillExperienceValue(skillMap, hrid);
  }
  return sanitizeCombatExperienceMap(raw);
}

export function getCurrentSkillingRoomContext(state) {
  const roomKey = getCurrentPathRoomKey(state);
  if (!roomKey) return null;
  const room = getRoomAtKey(state, roomKey);
  if (!room || room.roomType !== LABYRINTH_SKILLING_ROOM_TYPE) return null;
  const skillHrid = String(room.skillHrid || "");
  return {
    roomKey,
    roomType: String(room.roomType || ""),
    skillHrid,
    skillName: getSkillNameByHrid(skillHrid),
    recommendedLevel: Math.max(0, Math.floor(finiteNumber(room.recommendedLevel, 0)))
  };
}

export function getCurrentCombatRoomContext(state, initClientData = null) {
  const roomKey = getCurrentPathRoomKey(state);
  if (!roomKey) return null;
  const room = getRoomAtKey(state, roomKey);
  if (!room || room.roomType !== LABYRINTH_COMBAT_ROOM_TYPE) return null;
  const monsterHrid = String(room.monsterHrid || "");
  return {
    roomKey,
    roomType: String(room.roomType || ""),
    skillHrid: "",
    skillName: getCombatMonsterDisplayName(monsterHrid, initClientData),
    recommendedLevel: Math.max(0, Math.floor(finiteNumber(room.recommendedLevel, 0)))
  };
}

export function buildRoomLogSnapshot(roomProgress) {
  if (!roomProgress || typeof roomProgress !== "object") return null;
  const isEnhancing = roomProgress.targetLevel !== null && roomProgress.targetLevel !== undefined;
  const targetWorkValue = Math.max(0, finiteNumber(roomProgress.targetWorkValue, 0));
  let currentProgressRatio = clamp01(finiteNumber(roomProgress.currentProgress, 0));
  let currentWorkValue = Math.max(0, finiteNumber(roomProgress.currentWorkValue, 0));
  if (targetWorkValue > 0 && currentWorkValue <= 0 && currentProgressRatio > 0) {
    currentWorkValue = targetWorkValue * currentProgressRatio;
  }
  if (targetWorkValue > 0) {
    currentProgressRatio = clamp01(currentWorkValue / targetWorkValue);
  }
  return {
    isEnhancing,
    actionCounter: Math.max(0, Math.floor(finiteNumber(roomProgress.actionCounter, 0))),
    successRate: normalizeChance(roomProgress.successRate),
    doubleChance: normalizeChance(roomProgress.doubleProgressChance),
    progressPerAction: Math.max(0, finiteNumber(roomProgress.progressPerAction, 0)),
    targetWorkValue,
    currentWorkValue,
    currentProgressRatio,
    targetLevel: Math.max(0, Math.floor(finiteNumber(roomProgress.targetLevel, 0))),
    currentEnhLevel: Math.max(0, Math.floor(finiteNumber(roomProgress.currentEnhLevel, 0))),
    actionTimeMs: Math.max(1, finiteNumber(roomProgress.actionTimeMs, 1))
  };
}

export function computeSkillingRoomExperiencePerRoom(state, initClientData, roomContext, options = {}) {
  if (!state || !roomContext?.skillHrid) return 0;
  const skillId = skillHridToSkillId(roomContext.skillHrid);
  const actionTypeHrid = skillIdToActionTypeHrid(skillId);
  if (!skillId || !actionTypeHrid) return 0;

  const liveRoom = getRoomAtKey(state, roomContext.roomKey);
  const roomLevel = Math.max(0, finiteNumber(liveRoom?.recommendedLevel, roomContext.recommendedLevel));
  const baseExperiencePerRoom = roomLevel * 50;
  if (baseExperiencePerRoom <= 0) return 0;

  const equipmentMetrics = getSkillingActionMetricsFromState(
    state,
    skillId,
    actionTypeHrid,
    "equipmentActionTypeBuffsDict"
  );
  const teaCrateItemHrid = getLabyrinthCrateSelection(state).teaCrateItemHrid;
  const crateMetrics = getSkillingBuffMetrics(skillId, getCrateBuffs(initClientData, teaCrateItemHrid));
  const upgradeLevels = resolveUpgradeLevelsWithStorage(
    state,
    options.storage || null,
    options.labyrinthUpgradeLevels || null
  );
  const labyrinthExperienceBonus = getLabyrinthUpgradeExperienceBonus(upgradeLevels);
  const experienceBonusDetail = computeSkillingExperienceBonusForRoom(
    state,
    skillId,
    actionTypeHrid,
    equipmentMetrics,
    crateMetrics,
    false,
    labyrinthExperienceBonus
  );
  const multiplier = Math.max(0, finiteNumber(experienceBonusDetail?.multiplier, 1));
  return Math.max(0, baseExperiencePerRoom * multiplier);
}

export function createRoomLogUnknownAction(counter) {
  return {
    counter: Math.max(0, Math.floor(finiteNumber(counter, 0))),
    outcome: ROOM_LOG_ACTION_OUTCOME_UNKNOWN,
    text: "?",
    missing: true
  };
}

export function deriveRoomLogAction(prevSnapshot, nextSnapshot, actionCounter) {
  if (!nextSnapshot || typeof nextSnapshot !== "object") {
    return createRoomLogUnknownAction(actionCounter);
  }
  const safeCounter = Math.max(0, Math.floor(finiteNumber(actionCounter, 0)));
  if (nextSnapshot.isEnhancing) {
    const prevLevel = Math.max(0, Math.floor(finiteNumber(prevSnapshot?.currentEnhLevel, 0)));
    const nextLevel = Math.max(0, Math.floor(finiteNumber(nextSnapshot.currentEnhLevel, 0)));
    const delta = nextLevel - prevLevel;
    const outcome =
      delta >= 2
        ? ROOM_LOG_ACTION_OUTCOME_DOUBLE
        : delta >= 1
          ? ROOM_LOG_ACTION_OUTCOME_SUCCESS
          : ROOM_LOG_ACTION_OUTCOME_FAIL;
    return { counter: safeCounter, outcome, text: `+${nextLevel}`, missing: false };
  }

  const prevWork = Math.max(0, finiteNumber(prevSnapshot?.currentWorkValue, 0));
  const nextWork = Math.max(0, finiteNumber(nextSnapshot.currentWorkValue, 0));
  const workDelta = nextWork - prevWork;
  const prevProgress = clamp01(finiteNumber(prevSnapshot?.currentProgressRatio, 0));
  const nextProgress = clamp01(finiteNumber(nextSnapshot.currentProgressRatio, 0));
  const progressDelta = nextProgress - prevProgress;
  const expectedSingle = Math.max(0, finiteNumber(prevSnapshot?.progressPerAction, 0));

  let outcome = ROOM_LOG_ACTION_OUTCOME_FAIL;
  if (workDelta > 0.0001 || progressDelta > 0.0001) {
    outcome =
      expectedSingle > 0 && workDelta >= expectedSingle * 1.8
        ? ROOM_LOG_ACTION_OUTCOME_DOUBLE
        : ROOM_LOG_ACTION_OUTCOME_SUCCESS;
  }
  return {
    counter: safeCounter,
    outcome,
    text: `${formatRoomLogPercent(nextProgress * 100)}%`,
    missing: false
  };
}

export function isRoomLogSessionComplete(session) {
  if (!session || typeof session !== "object") return false;
  if (session.mode === "combat") return true;
  if (session.mode === "enhancing") {
    const target = Math.max(0, Math.floor(finiteNumber(session.targetLevel, 0)));
    const current = Math.max(0, Math.floor(finiteNumber(session.currentEnhLevel, 0)));
    return target > 0 && current >= target;
  }
  const targetWork = Math.max(0, finiteNumber(session.targetWorkValue, 0));
  const currentWork = Math.max(0, finiteNumber(session.currentWorkValue, 0));
  const progressPct = Math.max(0, finiteNumber(session.currentProgressPct, 0));
  return targetWork > 0 ? currentWork >= targetWork - 0.0001 || progressPct >= 99.9 : progressPct >= 99.9;
}

function sanitizeRoomLogAction(action, fallbackCounter = 0) {
  if (!action || typeof action !== "object") return createRoomLogUnknownAction(fallbackCounter);
  return {
    counter: Math.max(0, Math.floor(finiteNumber(action.counter, fallbackCounter))),
    outcome: String(action.outcome || ROOM_LOG_ACTION_OUTCOME_UNKNOWN),
    text: String(action.text || "?"),
    missing: action.missing === true
  };
}

export function sanitizeRoomLogSession(session) {
  if (!session || typeof session !== "object") return null;
  const startedAt = Math.max(0, Math.floor(finiteNumber(session.startedAt, 0)));
  const actions = Array.isArray(session.actions)
    ? session.actions.map((action, idx) => sanitizeRoomLogAction(action, idx + 1))
    : [];
  return {
    id: String(session.id || `room-log-${startedAt}`),
    startedAt,
    endedAt: Math.max(0, Math.floor(finiteNumber(session.endedAt, 0))),
    runKey: String(session.runKey || ""),
    roomKey: String(session.roomKey || ""),
    mode: String(session.mode || "skilling"),
    skillHrid: String(session.skillHrid || ""),
    skillName: String(session.skillName || "--"),
    recommendedLevel: Math.max(0, Math.floor(finiteNumber(session.recommendedLevel, 0))),
    successRate: clamp01(finiteNumber(session.successRate, 0)),
    doubleChance: clamp01(finiteNumber(session.doubleChance, 0)),
    progressPerAction: Math.max(0, finiteNumber(session.progressPerAction, 0)),
    experiencePerAction: Math.max(0, finiteNumber(session.experiencePerAction, 0)),
    predictedExperience: Math.max(
      0,
      finiteNumber(session.predictedExperience, finiteNumber(session.experiencePerAction, 0))
    ),
    actualExperienceGain: Math.max(0, finiteNumber(session.actualExperienceGain, 0)),
    startCombatExperience: sanitizeCombatExperienceMap(session.startCombatExperience),
    experienceRecorded: session.experienceRecorded === true,
    startSkillExperience: Math.max(0, finiteNumber(session.startSkillExperience, 0)),
    endSkillExperience: Math.max(0, finiteNumber(session.endSkillExperience, 0)),
    totalExperience: Math.max(0, finiteNumber(session.totalExperience, 0)),
    targetWorkValue: Math.max(0, finiteNumber(session.targetWorkValue, 0)),
    currentWorkValue: Math.max(0, finiteNumber(session.currentWorkValue, 0)),
    currentProgressPct: Math.max(0, finiteNumber(session.currentProgressPct, 0)),
    targetLevel: Math.max(0, Math.floor(finiteNumber(session.targetLevel, 0))),
    currentEnhLevel: Math.max(0, Math.floor(finiteNumber(session.currentEnhLevel, 0))),
    actions,
    incomplete: session.incomplete === true,
    incompleteReasons: Array.isArray(session.incompleteReasons)
      ? Array.from(new Set(session.incompleteReasons.map((reason) => String(reason || "").trim()).filter(Boolean)))
      : [],
    completed: session.completed === true
  };
}

function trimRoomLogSessions(sessions) {
  if (!Array.isArray(sessions)) return [];
  return sessions.filter((entry) => entry && typeof entry === "object").slice(0, ROOM_LOG_MAX_SESSIONS);
}

export function getRoomLogRunKey(state) {
  const labyrinth = state?.characterLabyrinth;
  if (!labyrinth) return "";
  const startedAt = String(labyrinth.startedAt || "");
  const floor = Math.max(0, Math.floor(finiteNumber(labyrinth.currentFloor, 0)));
  return `${startedAt}|${floor}`;
}

function buildSessionKey(state, roomContext, mode) {
  if (!roomContext) return "";
  return [
    getRoomLogRunKey(state),
    String(roomContext.roomKey || ""),
    String(roomContext.skillHrid || ""),
    String(mode || "skilling")
  ].join("|");
}

export function createRoomLogTracker({
  wsBus = null,
  storage = null,
  getIdentity = () => "",
  getGameState = () => null,
  getInitClientData = () => null,
  getLabyrinthUpgradeLevels = null,
  onChange = null,
  win = globalThis.window || null,
  doc = globalThis.document || null,
  timers = globalThis
} = {}) {
  let sessions = [];
  let activeSession = null;
  let dataRevision = 0;
  let activeDataRevision = 0;
  let historyRevision = 0;
  let cachedSessionsJson = null;
  let sessionsJsonDirty = true;
  let saveTimer = null;
  let saveDirty = false;
  let pendingOwner = undefined;
  let destroyed = false;

  // 单个进行中房间的恒定经验倍率缓存（避免每 tick 重复扫描全部 Buff 字典）
  let cachedExpSessionKey = "";
  let cachedPredictedExperience = NaN;

  const unsubscribers = [];

  function bumpRevision({ active = true, history = false } = {}) {
    dataRevision += 1;
    if (active) activeDataRevision += 1;
    if (history) {
      historyRevision += 1;
      sessionsJsonDirty = true;
    }
    onChange?.({
      activeSession,
      sessions,
      dataRevision,
      activeRevision: activeDataRevision,
      historyRevision
    });
  }

  function clearExperienceCache() {
    cachedExpSessionKey = "";
    cachedPredictedExperience = NaN;
  }

  function flushStorage() {
    if (saveTimer !== null) {
      timers.clearTimeout(saveTimer);
      saveTimer = null;
    }
    if (!saveDirty) return;
    saveDirty = false;
    const owner = pendingOwner;
    pendingOwner = undefined;
    if (!storage) return;
    if (sessionsJsonDirty || cachedSessionsJson === null) {
      cachedSessionsJson = JSON.stringify(trimRoomLogSessions(sessions));
      sessionsJsonDirty = false;
    }
    const activeJson = JSON.stringify(sanitizeRoomLogSession(activeSession));
    try {
      storage.setItem(STORAGE_KEYS.ROOM_LOG, `{"sessions":${cachedSessionsJson},"active":${activeJson}}`, owner);
    } catch {
      /* 忽略存储受限异常 */
    }
  }

  function schedulePersist(revFlags = { active: true, history: false }) {
    bumpRevision(revFlags);
    const owner = getIdentity();
    if (saveDirty && pendingOwner !== undefined && pendingOwner !== owner) {
      flushStorage();
    }
    saveDirty = true;
    pendingOwner = owner;
    if (saveTimer !== null) return;
    saveTimer = timers.setTimeout(() => {
      saveTimer = null;
      flushStorage();
    }, SAVE_DEBOUNCE_MS);
  }

  function persistNow(revFlags = { active: true, history: true }) {
    bumpRevision(revFlags);
    saveDirty = true;
    pendingOwner = getIdentity();
    flushStorage();
  }

  function loadStorage() {
    if (!storage) return { sessions: [], active: null };
    try {
      const raw = storage.getItem(STORAGE_KEYS.ROOM_LOG);
      if (!raw) return { sessions: [], active: null };
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return { sessions: [], active: null };
      return {
        sessions: Array.isArray(parsed.sessions)
          ? trimRoomLogSessions(parsed.sessions.map(sanitizeRoomLogSession).filter(Boolean))
          : [],
        active: sanitizeRoomLogSession(parsed.active)
      };
    } catch {
      return { sessions: [], active: null };
    }
  }

  function markIncomplete(session, reason) {
    if (!session || typeof session !== "object") return;
    session.incomplete = true;
    if (!Array.isArray(session.incompleteReasons)) session.incompleteReasons = [];
    const normalized = String(reason || "").trim();
    if (normalized && !session.incompleteReasons.includes(normalized)) {
      session.incompleteReasons.push(normalized);
    }
  }

  function refreshCombatExperience(session, state) {
    const start = sanitizeCombatExperienceMap(session?.startCombatExperience);
    const end = readCombatExperienceMap(state?.characterSkillMap);
    if (!start || !end || COMBAT_SKILL_HRIDS.some((hrid) => end[hrid] < start[hrid])) return false;
    const gain = COMBAT_SKILL_HRIDS.reduce((sum, hrid) => sum + (end[hrid] - start[hrid]), 0);
    const changed = session.totalExperience !== gain || !session.experienceRecorded;
    session.actualExperienceGain = gain;
    session.totalExperience = gain;
    session.experienceRecorded = true;
    return changed;
  }

  function refreshSkillingActualExperience(session, state) {
    if (!session || !state || !session.skillHrid) return NaN;
    const latest = getSkillExperienceValue(state.characterSkillMap, session.skillHrid);
    if (Number.isFinite(latest)) session.endSkillExperience = latest;
    const start = finiteNumber(session.startSkillExperience, NaN);
    const end = finiteNumber(session.endSkillExperience, NaN);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return NaN;
    const gained = Math.max(0, end - start);
    session.actualExperienceGain = gained;
    return gained;
  }

  function refreshSkillingExperience(session, state, roomContext, { forceRecompute = false } = {}) {
    if (!session || !roomContext) return;
    const expKey = `${session.sessionKey || ""}|${roomContext.roomKey}|${roomContext.skillHrid}|${roomContext.recommendedLevel}`;
    let predicted = cachedPredictedExperience;
    if (forceRecompute || expKey !== cachedExpSessionKey || !Number.isFinite(predicted)) {
      predicted = computeSkillingRoomExperiencePerRoom(state, getInitClientData(), roomContext, {
        storage,
        labyrinthUpgradeLevels: getLabyrinthUpgradeLevels?.() || null
      });
      cachedExpSessionKey = expKey;
      cachedPredictedExperience = predicted;
    }
    session.experiencePerAction = Math.max(0, finiteNumber(predicted, 0));
    session.predictedExperience = session.experiencePerAction;
    const actualGain = refreshSkillingActualExperience(session, state);
    if (Number.isFinite(actualGain) && (actualGain > 0 || session.completed)) {
      session.totalExperience = Math.max(0, actualGain);
    } else {
      session.totalExperience = Math.max(0, finiteNumber(session.predictedExperience, session.totalExperience));
    }
  }

  function applySnapshotToSession(session, snapshot) {
    session.successRate = snapshot.successRate;
    session.doubleChance = snapshot.doubleChance;
    session.progressPerAction = snapshot.progressPerAction;
    session.targetWorkValue = snapshot.targetWorkValue;
    session.currentWorkValue = snapshot.currentWorkValue;
    session.currentProgressPct = snapshot.currentProgressRatio * 100;
    session.targetLevel = snapshot.targetLevel;
    session.currentEnhLevel = snapshot.currentEnhLevel;
    session.totalExperience = Math.max(0, finiteNumber(session.totalExperience, session.experiencePerAction));
  }

  function appendAction(session, nextSnapshot) {
    const prevSnapshot = session.lastSnapshot || null;
    const prevCounter = Math.max(0, Math.floor(finiteNumber(prevSnapshot?.actionCounter, 0)));
    const nextCounter = Math.max(0, Math.floor(finiteNumber(nextSnapshot.actionCounter, 0)));

    if (!prevSnapshot || nextCounter <= prevCounter) {
      session.lastSnapshot = nextSnapshot;
      session.lastActionCounter = nextCounter;
      applySnapshotToSession(session, nextSnapshot);
      return;
    }

    if (!Array.isArray(session.actions)) session.actions = [];
    if (nextCounter - prevCounter > 1) {
      markIncomplete(session, "action_gap");
      for (let c = prevCounter + 1; c < nextCounter; c += 1) {
        session.actions.push(createRoomLogUnknownAction(c));
      }
    }
    session.actions.push(deriveRoomLogAction(prevSnapshot, nextSnapshot, nextCounter));
    if (session.actions.length > MAX_ACTIONS_PER_SESSION) {
      markIncomplete(session, "action_overflow");
      session.actions = session.actions.slice(session.actions.length - MAX_ACTIONS_PER_SESSION);
    }
    session.lastSnapshot = nextSnapshot;
    session.lastActionCounter = nextCounter;
    applySnapshotToSession(session, nextSnapshot);
  }

  function finalizeActiveSession(options = {}) {
    if (!activeSession) return;
    const session = activeSession;
    const latestState = getGameState();
    if (session.mode === "combat") {
      refreshCombatExperience(session, latestState);
    } else if (latestState && session.skillHrid) {
      refreshSkillingExperience(session, latestState, {
        roomKey: session.roomKey,
        roomType: LABYRINTH_SKILLING_ROOM_TYPE,
        skillHrid: session.skillHrid,
        skillName: session.skillName,
        recommendedLevel: session.recommendedLevel
      });
    }
    if (options.forceIncompleteReason) markIncomplete(session, options.forceIncompleteReason);
    const completed = typeof options.completed === "boolean" ? options.completed : isRoomLogSessionComplete(session);
    if (!completed) markIncomplete(session, "not_complete");

    session.endedAt = Date.now();
    session.completed = completed && !session.incomplete;
    const stored = sanitizeRoomLogSession(session);
    if (stored) {
      sessions.unshift(stored);
      sessions = trimRoomLogSessions(sessions);
    }
    activeSession = null;
    clearExperienceCache();
    persistNow({ active: true, history: true });
  }

  function ensureSkillingSession(state, roomContext, snapshot, { deferPersist = false } = {}) {
    const mode = snapshot.isEnhancing ? "enhancing" : "skilling";
    const sessionKey = buildSessionKey(state, roomContext, mode);
    if (!sessionKey) return null;
    if (activeSession && activeSession.sessionKey !== sessionKey) {
      finalizeActiveSession({ forceIncompleteReason: "room_switch" });
    }
    if (activeSession) return activeSession;

    const now = Date.now();
    const startExp = getSkillExperienceValue(state?.characterSkillMap, roomContext.skillHrid);
    clearExperienceCache();
    activeSession = {
      id: `room-log-${now}-${Math.random().toString(36).slice(2, 8)}`,
      startedAt: now,
      endedAt: 0,
      runKey: getRoomLogRunKey(state),
      sessionKey,
      roomKey: String(roomContext.roomKey || ""),
      mode,
      skillHrid: String(roomContext.skillHrid || ""),
      skillName: String(roomContext.skillName || "--"),
      recommendedLevel: Math.max(0, Math.floor(finiteNumber(roomContext.recommendedLevel, 0))),
      successRate: snapshot.successRate,
      doubleChance: snapshot.doubleChance,
      progressPerAction: snapshot.progressPerAction,
      experiencePerAction: 0,
      predictedExperience: 0,
      actualExperienceGain: 0,
      startCombatExperience: null,
      experienceRecorded: false,
      startSkillExperience: Number.isFinite(startExp) ? startExp : 0,
      endSkillExperience: Number.isFinite(startExp) ? startExp : 0,
      totalExperience: 0,
      targetWorkValue: snapshot.targetWorkValue,
      currentWorkValue: snapshot.currentWorkValue,
      currentProgressPct: snapshot.currentProgressRatio * 100,
      targetLevel: snapshot.targetLevel,
      currentEnhLevel: snapshot.currentEnhLevel,
      actions: [],
      lastActionCounter: snapshot.actionCounter,
      lastSnapshot: snapshot,
      incomplete: false,
      incompleteReasons: [],
      completed: false
    };
    refreshSkillingExperience(activeSession, state, roomContext, { forceRecompute: true });
    if (snapshot.actionCounter > 0) markIncomplete(activeSession, "start_midway");
    if (!deferPersist) schedulePersist({ active: true, history: false });
    return activeSession;
  }

  function ensureCombatSession(state, roomContext, { deferPersist = false } = {}) {
    const sessionKey = buildSessionKey(state, roomContext, "combat");
    if (!sessionKey) return { session: null, created: false };
    if (activeSession && activeSession.sessionKey !== sessionKey) {
      finalizeActiveSession({ forceIncompleteReason: "room_switch" });
    }
    if (activeSession) return { session: activeSession, created: false };

    const now = Date.now();
    clearExperienceCache();
    activeSession = {
      id: `room-log-${now}-${Math.random().toString(36).slice(2, 8)}`,
      startedAt: now,
      endedAt: 0,
      runKey: getRoomLogRunKey(state),
      sessionKey,
      roomKey: String(roomContext.roomKey || ""),
      mode: "combat",
      skillHrid: "",
      skillName: String(roomContext.skillName || t("roomLogModeCombat")),
      recommendedLevel: Math.max(0, Math.floor(finiteNumber(roomContext.recommendedLevel, 0))),
      successRate: 0,
      doubleChance: 0,
      progressPerAction: 0,
      experiencePerAction: 0,
      predictedExperience: 0,
      actualExperienceGain: 0,
      startCombatExperience: readCombatExperienceMap(state?.characterSkillMap),
      experienceRecorded: false,
      startSkillExperience: 0,
      endSkillExperience: 0,
      totalExperience: 0,
      targetWorkValue: 0,
      currentWorkValue: 0,
      currentProgressPct: 0,
      targetLevel: 0,
      currentEnhLevel: 0,
      actions: [],
      lastActionCounter: 0,
      lastSnapshot: null,
      incomplete: false,
      incompleteReasons: [],
      completed: false
    };
    refreshCombatExperience(activeSession, state);
    if (!deferPersist) schedulePersist({ active: true, history: false });
    return { session: activeSession, created: true };
  }

  function handleProgressMessage(roomProgressMessage, stateOverride = null) {
    if (destroyed || !roomProgressMessage || typeof roomProgressMessage !== "object") return;
    const state = stateOverride || getGameState();
    const roomContext = getCurrentSkillingRoomContext(state);
    if (!roomContext) return;
    const snapshot = buildRoomLogSnapshot(roomProgressMessage);
    if (!snapshot) return;
    const session = ensureSkillingSession(state, roomContext, snapshot, { deferPersist: true });
    if (!session) return;
    appendAction(session, snapshot);
    refreshSkillingExperience(session, state, roomContext);
    schedulePersist({ active: true, history: false });
  }

  function syncState(stateOverride = null) {
    if (destroyed) return;
    const state = stateOverride || getGameState();
    if (!state?.characterLabyrinth) {
      if (activeSession) finalizeActiveSession({ forceIncompleteReason: "left_labyrinth", completed: false });
      return;
    }

    const combatContext = getCurrentCombatRoomContext(state, getInitClientData());
    const isCombatRunning = Boolean(
      combatContext && Array.isArray(state.labyrinthBattleMonsters) && state.labyrinthBattleMonsters.length > 0
    );
    if (isCombatRunning) {
      const { session, created } = ensureCombatSession(state, combatContext, { deferPersist: true });
      if (created) {
        schedulePersist({ active: true, history: false });
      } else if (session && refreshCombatExperience(session, state)) {
        schedulePersist({ active: true, history: false });
      }
      return;
    }

    if (!activeSession) return;
    if (activeSession.mode === "combat") {
      finalizeActiveSession({ completed: true });
      return;
    }

    const roomContext = getCurrentSkillingRoomContext(state);
    if (!roomContext || !state.labyrinthRoomProgress) {
      finalizeActiveSession();
      return;
    }
    const snapshot = buildRoomLogSnapshot(state.labyrinthRoomProgress);
    if (!snapshot) return;
    const mode = snapshot.isEnhancing ? "enhancing" : "skilling";
    const expectedKey = buildSessionKey(state, roomContext, mode);
    if (activeSession.sessionKey !== expectedKey) {
      finalizeActiveSession({ forceIncompleteReason: "room_switch" });
      return;
    }
    const changed =
      activeSession.lastActionCounter !== snapshot.actionCounter ||
      activeSession.currentWorkValue !== snapshot.currentWorkValue ||
      activeSession.currentEnhLevel !== snapshot.currentEnhLevel;
    activeSession.lastSnapshot = snapshot;
    activeSession.lastActionCounter = snapshot.actionCounter;
    applySnapshotToSession(activeSession, snapshot);
    refreshSkillingExperience(activeSession, state, roomContext);
    if (changed) bumpRevision({ active: true, history: false });
  }

  // 初始化时绝不无条件写 localStorage；仅当存在待恢复的 staleActive 时才落盘
  function initialize() {
    flushStorage();
    clearExperienceCache();
    const loaded = loadStorage();
    sessions = trimRoomLogSessions(loaded.sessions);
    sessionsJsonDirty = true;
    activeSession = null;

    if (loaded.active) {
      const stale = loaded.active;
      markIncomplete(stale, "reload_recovered");
      stale.completed = false;
      stale.endedAt = Date.now();
      const stored = sanitizeRoomLogSession(stale);
      if (stored) {
        sessions.unshift(stored);
        sessions = trimRoomLogSessions(sessions);
      }
      persistNow({ active: true, history: true });
    } else {
      bumpRevision({ active: true, history: true });
    }
  }

  function clearSessions() {
    sessions = [];
    persistNow({ active: false, history: true });
  }

  // 进行中会话独立版本（秒跳与动作变化仅推动此版本）
  function getActiveRevision(nowMs = Date.now()) {
    if (!activeSession) return `${activeDataRevision}:none`;
    const elapsedSec = Math.max(0, Math.floor((nowMs - activeSession.startedAt) / 1000));
    return `${activeDataRevision}:active:${activeSession.id}:${elapsedSec}`;
  }

  // 无进行中房间时恒定返回 "${dataRevision}:0"，仅日志变化或 activeSession 运行期间逐秒递增
  function getRenderRevision(nowMs = Date.now()) {
    if (!activeSession) return `${dataRevision}:0`;
    const elapsedSec = Math.max(0, Math.floor((nowMs - activeSession.startedAt) / 1000));
    return `${dataRevision}:active:${activeSession.id}:${elapsedSec}`;
  }

  if (wsBus && typeof wsBus.onMessage === "function") {
    unsubscribers.push(
      wsBus.onMessage("labyrinth_room_progress", (packet) => {
        if (packet?.msg) handleProgressMessage(packet.msg, packet.getState?.() || null);
      })
    );
  }

  const onPageHide = () => flushStorage();
  const onVisibilityChange = () => {
    if (doc?.hidden) flushStorage();
  };
  win?.addEventListener?.("pagehide", onPageHide);
  doc?.addEventListener?.("visibilitychange", onVisibilityChange);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    flushStorage();
    for (const off of unsubscribers) {
      try {
        off();
      } catch {
        /* 忽略 */
      }
    }
    unsubscribers.length = 0;
    win?.removeEventListener?.("pagehide", onPageHide);
    doc?.removeEventListener?.("visibilitychange", onVisibilityChange);
  }

  return Object.freeze({
    initialize,
    handleProgressMessage,
    syncState,
    finalizeActiveSession,
    clearSessions,
    flushStorage,
    getActiveSession: () => activeSession,
    getSessions: () => sessions,
    getDataRevision: () => dataRevision,
    getActiveRevision,
    getHistoryRevision: () => historyRevision,
    getRenderRevision,
    destroy
  });
}
