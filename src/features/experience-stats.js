// 迷宫全技能实时/历史/分层经验统计、主界面悬浮投屏与可拖拽非模态浮窗

import {
  LABYRINTH_AUTOMATION_SKILL_NAME_ZH_BY_KEY,
  LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES,
  LABYRINTH_COMBAT_ROOM_TYPE,
  LABYRINTH_SKILLING_ROOM_TYPE,
  ROOM_ENTRY_SECONDS
} from "../core/config.js";
import { COMBAT_SKILLS, summarizeCombatExperience, toWorkerResult } from "../engine/combat-stats.js";

const ACTION_EXPLORE = "/actions/labyrinth/explore";
const CHECKPOINT_KEY = "mwi-labyrinth:xp-current:v1";
const CAST_KEY = "mwi-labyrinth:xp-cast:v1";
const DB_NAME = "mwi-labyrinth-experience-v1";
const LIFE_SKILLS = LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES.map((r) => r.key);
const SKILLS = Object.freeze([...LIFE_SKILLS, ...COMBAT_SKILLS]);
const SKILL_HRIDS = Object.freeze(SKILLS.map((name) => `/skills/${name}`));
const SKILL_LABELS = Object.freeze([
  ...LIFE_SKILLS.map((key) => LABYRINTH_AUTOMATION_SKILL_NAME_ZH_BY_KEY[key] || key),
  "耐力",
  "智力",
  "攻击",
  "近战",
  "防御",
  "远程",
  "魔法"
]);

const emptyXp = () => SKILLS.map(() => 0);
const sumXp = (values) => values.reduce((a, b) => a + b, 0);
const two = (n) => String(n).padStart(2, "0");
const numFmt = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2, useGrouping: false });

function parseStamp(v) {
  if (typeof v === "number" || (typeof v === "string" && /^\d+$/.test(v))) {
    const n = Number(v);
    return n > 1e9 && n < 1e11 ? n * 1000 : n;
  }
  return v ? Date.parse(v) : NaN;
}

function parseAmount(v) {
  if (typeof v !== "number" && !(typeof v === "string" && v.trim())) return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function sameRunId(a, b) {
  return a === b || (a > 1e11 && b > 1e11 && Math.abs(a - b) <= 1000);
}

function isValidRun(r, who) {
  return Boolean(
    r?.owner === who &&
    Number.isFinite(r.id) &&
    r.id > 0 &&
    r.floors &&
    Object.values(r.floors).every(
      (f) =>
        Number.isFinite(f?.ms) && Array.isArray(f.xp) && f.xp.length === SKILLS.length && f.xp.every(Number.isFinite)
    )
  );
}

function fmtXp(n) {
  if (!Number.isFinite(n)) return "-";
  if (n > 0 && n < 0.005) return "<0.01";
  if (n >= 999995) return `${numFmt.format(n / 1e6)}M`;
  if (n >= 999.995) return `${numFmt.format(n / 1e3)}K`;
  return numFmt.format(n);
}

function fmtDate(id) {
  const d = new Date(id);
  return `${d.getFullYear()}/${two(d.getMonth() + 1)}/${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`;
}

function fmtElapsed(ms) {
  const n = Math.floor(ms / 1000);
  return `${two(Math.floor(n / 3600))}:${two(Math.floor(n / 60) % 60)}:${two(n % 60)}`;
}

function setText(node, text) {
  if (node && node.textContent !== text) node.textContent = text;
}

function isExploringAction(state) {
  const first = state?.characterActions?.[0];
  return first
    ? first.actionHrid === ACTION_EXPLORE && !first.isDone && !first.isPaused
    : Boolean(state?.labyrinthRoomProgress || state?.labyrinthBattleMonsters?.length);
}

function cloneRecord(run) {
  if (typeof structuredClone === "function") return structuredClone(run);
  return JSON.parse(JSON.stringify(run));
}

export function createExperienceStatsController({
  wsBus = null,
  storage = null,
  getGameState = () => null,
  getInitClientData = () => null,
  getIdentity = () => "",
  getLatestLiveEstimate = () => null,
  getLiveContextActive = () => false,
  getSavedRoomResult = () => null,
  hasSavedRoomResult = () => false,
  getRoomLogSession = () => null,
  getRoomLogRunKey = () => "",
  getCurrentPathRoomKey = () => "",
  getRoomAtKey = () => null,
  isRoomChallengeRunning = () => false,
  getCurrentSkillingRoomContext = () => null,
  computeSkillingRoomExperiencePerRoom = () => 0,
  getCombatMonsterDisplayName = (hrid) => String(hrid || ""),
  lookupCombatLevelSync = null,
  extractCombatProfile = null,
  getRoomCombatTrialTarget = () => 1,
  wakePoll = null,
  onQueueUpdated = null,
  indexedDB: idb = globalThis.indexedDB,
  win = globalThis.window || globalThis,
  doc = globalThis.document || null
} = {}) {
  const abortController = typeof AbortController === "function" ? new AbortController() : null;
  const unsubscribers = [];
  const recent = new Map();
  const pending = new Map();
  const logOwners = new WeakMap();

  let destroyed = false;
  let owner = "";
  let current = null;
  let previous = null;
  let baseline = [];
  let lastMap = null;
  let lastLog = null;
  let dirty = false;
  let savingTimer = 0;
  let settlingTimer = 0;
  let warning = "";
  let dbPromise = null;
  let clearedAt = 0;
  let clearedRun = 0;
  let historyVersion = 0;
  let pendingClear = false;
  let checkpointPending = false;
  let queueChanged = false;

  let dialog = null;
  let selected = null;
  let floorChoice = 0;
  let listVersion = 0;
  let selectionVersion = 0;
  let xpWindow = null;
  let runsEl = null;
  let floorsEl = null;
  let headingEl = null;
  let hintEl = null;
  let timesEl = null;
  let noteEl = null;
  let totalRow = null;
  let skillRows = null;
  let floorKey = "";

  let castEnabled = false;
  let castGrid = null;
  let castButton = null;
  let castEl = null;
  let castValues = null;
  let castResize = null;
  let castChanges = null;
  let castFrame = 0;
  let historyButton = null;

  const resolveId = (state) => String(state?.character?.id || state?.characterId || getIdentity(state) || "");

  function listen(target, type, handler, options = undefined) {
    if (!target || typeof target.addEventListener !== "function") return;
    const opts =
      abortController && typeof options === "object"
        ? { ...options, signal: abortController.signal }
        : abortController
          ? { signal: abortController.signal }
          : options;
    target.addEventListener(type, handler, opts);
  }

  function openDb() {
    if (!idb) return Promise.resolve(null);
    if (!dbPromise) {
      dbPromise = new Promise((resolve) => {
        try {
          const req = idb.open(DB_NAME, 1);
          req.onupgradeneeded = () => req.result.createObjectStore("runs", { keyPath: ["owner", "id"] });
          req.onsuccess = () => {
            const db = req.result;
            db.onversionchange = () => {
              db.close();
              dbPromise = null;
            };
            resolve(db);
          };
          req.onerror = req.onblocked = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    }
    return dbPromise;
  }

  async function accessDb(mode, operation) {
    try {
      const db = await openDb();
      if (!db) throw new Error("db unavailable");
      return await new Promise((resolve, reject) => {
        const tx = db.transaction("runs", mode);
        const req = operation(tx.objectStore("runs"));
        tx.oncomplete = () => resolve(req.result);
        tx.onabort = tx.onerror = () => reject(tx.error);
      });
    } catch {
      warning = "本地历史存储不可用，部分记录可能只在本页保留。";
      return null;
    }
  }

  const keyRange = (who, start = 0, end = Number.MAX_SAFE_INTEGER) =>
    win?.IDBKeyRange
      ? win.IDBKeyRange.bound([who, start], [who, end])
      : globalThis.IDBKeyRange.bound([who, start], [who, end]);

  function archiveRun(run) {
    if (!run) return;
    if (run.owner === owner) {
      recent.set(run.id, run);
      if (recent.size > 24) recent.delete(recent.keys().next().value);
    }
    const copy = cloneRecord(run);
    pending.set(copy.id, copy);
    if (pending.size > 32) pending.delete(pending.keys().next().value);
    void accessDb("readwrite", (store) => store.put(copy)).then((key) => {
      if (key && pending.get(copy.id) === copy) {
        pending.delete(copy.id);
        if (!destroyed && !dirty && checkpointPending && current) markDirty();
      }
    });
  }

  function flush() {
    if (savingTimer) {
      win.clearTimeout(savingTimer);
      savingTimer = 0;
    }
    if ((!current && !clearedAt) || !owner || !dirty || !storage) return;
    const data = JSON.stringify({
      run: current,
      baseline,
      pending: [...pending.values()],
      clearedAt,
      clearedRun,
      pendingClear
    });
    checkpointPending = pending.size > 0;
    storage.setItem(CHECKPOINT_KEY, data, owner);
    if (storage.getItem(CHECKPOINT_KEY, owner) !== data) {
      checkpointPending = false;
      warning = "本地快照未保存，刷新可能丢失部分进度。";
      archiveRun(current);
    }
    dirty = false;
  }

  function markDirty() {
    dirty = true;
    if (!savingTimer) savingTimer = win.setTimeout(flush, 600);
  }

  function freshRun(who, id) {
    return { owner: who, id, floors: {}, level: 0, active: false, running: false, at: 0, partial: false };
  }

  function syncCastButton() {
    if (!castButton) return;
    castButton.setAttribute("aria-pressed", String(castEnabled));
    setText(castButton, castEnabled ? "取消当前行为经验到主界面" : "投屏当前行为经验到主界面");
  }

  function unmountCast() {
    if (castFrame) {
      win?.cancelAnimationFrame?.(castFrame);
      castFrame = 0;
    }
    castResize?.disconnect();
    castChanges?.disconnect();
    castEl?.parentElement?.style?.removeProperty?.("--mwi-xp-gap");
    castEl?.remove();
  }

  async function eraseHistory(who, version, end) {
    const result = await accessDb("readwrite", (store) => store.delete(keyRange(who, 0, end)));
    if (destroyed || who !== owner || version !== historyVersion) return;
    if (result === null) {
      warning = "历史存储不可用，下次加载时将重试清除。";
      render(getGameState());
      return;
    }
    pendingClear = false;
    dirty = true;
    flush();
  }

  function switchOwner(who) {
    flush();
    owner = who;
    unmountCast();
    castEnabled = storage?.getItem?.(CAST_KEY, who) === "1";
    syncCastButton();
    historyVersion += 1;
    clearedAt = 0;
    clearedRun = 0;
    pendingClear = false;
    current = null;
    previous = null;
    selected = null;
    lastMap = null;
    lastLog = null;
    baseline = [];
    warning = "";
    recent.clear();
    pending.clear();
    checkpointPending = false;
    floorChoice = 0;
    selectionVersion += 1;
    listVersion += 1;
    if (dialog?.open) dialog.close();
    try {
      const raw = storage?.getItem?.(CHECKPOINT_KEY, who);
      if (!raw) return;
      const data = JSON.parse(raw);
      clearedAt = parseAmount(data?.clearedAt) || 0;
      clearedRun = parseAmount(data?.clearedRun) || 0;
      pendingClear = Boolean(clearedAt) && data?.pendingClear === true;
      if (pendingClear) void eraseHistory(who, historyVersion, Math.max(clearedAt, clearedRun));
      if (isValidRun(data?.run, who) && Array.isArray(data.baseline)) {
        current = data.run;
        baseline = data.baseline;
        checkpointPending = Boolean(data.pending?.length);
        for (const run of (data.pending || []).slice(-32)) {
          if (isValidRun(run, who)) archiveRun(run);
        }
      }
    } catch {
      warning = "本地经验快照无法读取，已重新开始记录。";
    }
  }

  async function reconcileLootLog(log, who) {
    const version = historyVersion;
    const rows = log.filter(
      (row) =>
        row?.actionHrid === ACTION_EXPLORE &&
        row.xpGains &&
        (row.characterId == null || String(row.characterId) === who)
    );
    for (const row of rows) {
      const id = parseStamp(row.startTime);
      if (!Number.isFinite(id) || id <= clearedAt || sameRunId(id, clearedRun)) continue;
      const xp = SKILL_HRIDS.map((key) => parseAmount(row.xpGains[key]) ?? 0);
      if (!sumXp(xp)) continue;
      let run = sameRunId(current?.id, id) ? current : [...recent.values()].find((r) => sameRunId(r.id, id));
      if (!run) {
        const data = await accessDb("readonly", (store) => store.get(keyRange(who, id - 1000, id + 1000)));
        if (destroyed || who !== owner || version !== historyVersion) return;
        run =
          (sameRunId(current?.id, id) ? current : [...recent.values()].find((r) => sameRunId(r.id, id))) ||
          (isValidRun(data, who) && sameRunId(data.id, id) ? data : freshRun(who, id));
      }
      const ms = parseAmount(row.totalActiveMillis) || Math.max(0, parseStamp(row.endTime) - id) || 0;
      if (run.native && sumXp(run.native.xp) > sumXp(xp)) continue;
      const complete = !run.active;
      if (run.native?.ms === ms && run.native.complete === complete && run.native.xp.every((n, i) => n === xp[i])) {
        continue;
      }
      run.native = { xp, ms, complete };
      if (current === run) markDirty();
      if (selected?.id === run.id) selected = run;
      archiveRun(run);
    }
    if (dialog?.open && owner === who) void refreshList();
  }

  function advanceClock(now) {
    if (!current?.active) return;
    const elapsed = Math.max(0, now - current.at);
    if (current.running && current.floors[current.level]) current.floors[current.level].ms += elapsed;
    current.at = now;
  }

  function retainTail(now) {
    if (!current?.running) return;
    if (now - (current.paidAt || 0) < 2500) {
      previous = null;
      return;
    }
    previous = {
      run: current,
      level: current.level,
      action: current.action,
      until: now + 2500,
      battleId: current.battleId,
      timeoutAt: current.timeoutAt
    };
  }

  function collectSkills(source, now, action, allow = true) {
    if (!source) return;
    const tail = previous && now <= previous.until ? previous : null;
    const explicit = action?.actionHrid;
    const eligible = allow && (!explicit || explicit === ACTION_EXPLORE);
    const explicitOld =
      action?.id != null && String(action.id) === String(tail?.action) && String(action.id) !== String(current?.action);
    const old =
      tail &&
      (explicitOld ||
        (!current?.running && !current?.foreign) ||
        (tail.run === current && tail.level !== current.level && !current.inRoom));
    const run = old ? tail.run : current;
    const level = old ? tail.level : current?.level;
    const floor =
      eligible && (old || (current?.active && (current.running || explicit === ACTION_EXPLORE)))
        ? run?.floors[level]
        : null;
    let changed = false;
    const readEntry = (i, entry) => {
      if (i < 0 || !entry || (entry.characterId != null && String(entry.characterId) !== owner)) return;
      const value = parseAmount(entry.experience);
      const before = baseline[i];
      if (value === null || (before != null && value <= before)) return;
      baseline[i] = value;
      if (before != null && floor) {
        floor.xp[i] += value - before;
        changed = true;
      }
      if (current?.running || floor) markDirty();
    };
    if (Array.isArray(source)) {
      for (const skill of source) readEntry(SKILL_HRIDS.indexOf(skill?.skillHrid), skill);
    } else {
      SKILL_HRIDS.forEach((key, i) => readEntry(i, typeof source.get === "function" ? source.get(key) : source[key]));
    }
    if (changed) {
      if (!old) run.paidAt = now;
      if (run !== current) archiveRun(run);
    }
  }

  function observeState(state, lab = state?.characterLabyrinth) {
    const who = resolveId(state);
    if (!who || destroyed || (lab?.characterId != null && String(lab.characterId) !== who)) return;
    if (who !== owner) switchOwner(who);
    const now = Date.now();
    const id = parseStamp(lab?.startedAt);
    const level = Number(lab?.currentFloor);
    const validRun = Boolean(
      lab &&
      lab.isActive !== false &&
      Number.isFinite(id) &&
      id > 0 &&
      Number.isInteger(level) &&
      level > 0 &&
      level <= 10000
    );
    const continuing = validRun && current?.active && current.id === id;
    if (continuing && level < current.level) return;

    const map = state.characterSkillMap;
    if (previous && now > previous.until) previous = null;
    if (current?.active) {
      const returning = !lastMap;
      const gap = Math.max(0, now - current.at);
      const uncertain =
        returning &&
        (!continuing || current.level !== level || current.running !== isExploringAction(state) || gap > 30000);
      if (uncertain) {
        current.at = now;
        current.partial = true;
        current.running = false;
        markDirty();
      }
      advanceClock(now);
      const otherAction = state.characterActions?.[0]?.actionHrid;
      collectSkills(map, now, null, !uncertain && (!otherAction || otherAction === ACTION_EXPLORE));
      if (!continuing) {
        retainTail(now);
        current.active = false;
        current.running = false;
        markDirty();
        archiveRun(current);
        if (dialog?.open) void refreshList();
      }
    } else if (previous || validRun) {
      collectSkills(map, now, state.characterActions?.[0]);
    }

    if (validRun) {
      if (!current || current.id !== id) {
        if (current && !recent.has(current.id)) archiveRun(current);
        current = freshRun(who, id);
        current.partial = level > 1 || now - id > 15000;
        current.at = now;
        if (!previous) baseline = [];
        collectSkills(map, now, null, false);
        selected = null;
        floorChoice = 0;
        selectionVersion += 1;
        markDirty();
      }
      const live = isExploringAction(state);
      if (current.level !== level || current.running !== live || !current.active) {
        const start = !current.active;
        retainTail(now);
        current.active = true;
        current.running = live;
        current.at = now;
        current.level = level;
        current.floors[level] ||= { xp: emptyXp(), ms: 0 };
        if (start && dialog?.open) void refreshList();
        markDirty();
      }
      current.action = state.characterActions?.[0]?.id ?? null;
      current.foreign = Boolean(state.characterActions?.[0]) && !live;
      const board = state.characterLabyrinth;
      const synced = board === lab || (Number(board?.currentFloor) === level && parseStamp(board?.startedAt) === id);
      const tail = previous?.run === current && previous.level !== level ? previous : null;
      const battleId = String(state.battleId ?? "");
      const timeoutAt = String(state.labyrinthRoomProgress?.timeoutAt ?? "");
      const inBattle =
        Boolean(state.labyrinthBattleMonsters?.length) && (!tail || (battleId && battleId !== tail.battleId));
      const inSkill = Boolean(state.labyrinthRoomProgress) && (!tail || (timeoutAt && timeoutAt !== tail.timeoutAt));
      current.inRoom = Boolean(synced && (inBattle || inSkill));
      if (synced) {
        current.battleId = battleId;
        current.timeoutAt = timeoutAt;
      }
    }

    lastMap = map;
    if (state.lootLog !== lastLog && Array.isArray(state.lootLog)) {
      lastLog = state.lootLog;
      if (lastLog.length && (!logOwners.has(lastLog) || logOwners.get(lastLog) === who)) {
        logOwners.set(lastLog, who);
        void reconcileLootLog(lastLog, who);
      }
    }
    if (dialog?.open || (castEnabled && castGrid)) render(state);
  }

  function scheduleAfterGameUpdate() {
    if (settlingTimer || destroyed) return;
    settlingTimer = win.setTimeout(() => {
      settlingTimer = 0;
      if (destroyed) return;
      const state = getGameState();
      if (queueChanged) {
        queueChanged = false;
        try {
          onQueueUpdated?.(state);
        } catch {
          /* 忽略外部队列刷新异常 */
        }
      }
      observeState(state);
    }, 40);
  }

  function handleWsPacket(packet) {
    if (destroyed || !packet?.type) return;
    const { type, msg, getState } = packet;
    if (type === "init_character_data" || type === "labyrinth_updated" || type === "labyrinth_room_progress") {
      wakePoll?.();
    }
    if (type === "init_character_data") lastMap = null;
    if (type === "actions_updated") {
      if (!current?.active && !getLiveContextActive() && !getLatestLiveEstimate()) return;
      queueChanged = true;
    }
    if (type === "init_character_data" || type === "actions_updated" || type === "loot_log_updated") {
      scheduleAfterGameUpdate();
      return;
    }
    if (type !== "labyrinth_updated" && type !== "action_completed" && type !== "skills_updated") return;
    if (type !== "labyrinth_updated" && !current?.active && !previous) return;
    const state = getState ? getState() : getGameState();
    const who = resolveId(state);
    if (!who || !msg) return;
    if (
      [msg.characterId, msg.labyrinth?.characterId, msg.endCharacterAction?.characterId].some(
        (id) => id != null && String(id) !== who
      )
    ) {
      return;
    }
    if (type === "labyrinth_updated") {
      if (msg.labyrinth !== undefined) observeState(state, msg.labyrinth);
      scheduleAfterGameUpdate();
    } else if (owner === who && Array.isArray(msg.endCharacterSkills)) {
      const first = state.characterActions?.[0];
      const allow = Boolean(msg.endCharacterAction) || !first || first.actionHrid === ACTION_EXPLORE;
      collectSkills(msg.endCharacterSkills, Date.now(), msg.endCharacterAction, allow);
    }
  }

  function forecast(state) {
    const out = { title: "当前未探索", expected: null, hourly: null, detail: "" };
    if (
      !current?.active ||
      !current.running ||
      !sameRunId(current.id, parseStamp(state?.characterLabyrinth?.startedAt)) ||
      current.level !== Number(state?.characterLabyrinth?.currentFloor)
    ) {
      return out;
    }
    const key = getCurrentPathRoomKey(state);
    const room = key && getRoomAtKey(state, key);
    if (!room || room.isCleared) return { ...out, title: "等待进入房间" };
    const isCombat = room.roomType === LABYRINTH_COMBAT_ROOM_TYPE;
    if (!isCombat && room.roomType !== LABYRINTH_SKILLING_ROOM_TYPE) {
      return { ...out, title: "当前房间无技能经验预估" };
    }
    const lv = Number(room.recommendedLevel);
    const skillIndex = SKILL_HRIDS.indexOf(room.skillHrid);
    const entry = hasSavedRoomResult(state, key) && getSavedRoomResult(state, key);
    const data = isCombat ? entry?.combatPreview : entry?.skillingPreview;
    const live = getLatestLiveEstimate();
    const matching = Boolean(
      live?.roomKey === key &&
      Number(live.roomLevel) === lv &&
      Boolean(live.isCombat) === isCombat &&
      !live.loading &&
      live.dataHealth !== "stale" &&
      live.dataHealth !== "mismatch" &&
      Number.isFinite(live.clearChance) &&
      (isCombat
        ? live.monsterHrid === room.monsterHrid &&
          (!live.battleMonsterHrid || live.battleMonsterHrid === room.monsterHrid) &&
          (state.battleId == null || String(state.battleId) === String(live.battleId)) &&
          (!live.profileHash || !data?.profileHash || live.profileHash === data.profileHash)
        : !live.skillHrid || live.skillHrid === room.skillHrid) &&
      isRoomChallengeRunning(state)
    );
    let chance = matching ? live.clearChance : null;
    const reward = emptyXp();
    const rates = emptyXp();
    let known = false;
    let hasRate = false;

    if (isCombat) {
      const matches = data?.monsterHrid === room.monsterHrid && Number(data?.baseCombatLevel) === lv;
      const init = getInitClientData();
      out.title = `${(matches && data.monsterName) || getCombatMonsterDisplayName(room.monsterHrid, init)} Lv.${lv}`;
      let xp = matches ? data.combatExperience : null;
      if (matches) chance ??= data.clearChance;
      if (!xp && lookupCombatLevelSync && extractCombatProfile && init) {
        try {
          const profile = extractCombatProfile(state, init, room.monsterHrid);
          const stats = profile && lookupCombatLevelSync(profile, lv, getRoomCombatTrialTarget() ?? 1);
          const worker = stats && toWorkerResult(stats, { entrySeconds: ROOM_ENTRY_SECONDS });
          if (worker) {
            xp = summarizeCombatExperience(worker, ROOM_ENTRY_SECONDS);
            chance ??= worker.clearChance;
          }
        } catch {
          /* 曲线未就绪时跳过 */
        }
      }
      if (xp?.bySkill && (Number.isFinite(xp.experiencePerRoom) || chance === 0)) {
        SKILLS.forEach((name, i) => {
          reward[i] = xp.bySkill[name]?.experiencePerRoom ?? 0;
          rates[i] = xp.bySkill[name]?.experiencePerHour ?? 0;
          if (reward[i] > (reward[out.focus] || 0)) out.focus = i;
        });
        known = true;
        hasRate = true;
      }
    } else if (skillIndex >= 0) {
      out.focus = skillIndex;
      out.title = `${SKILL_LABELS[skillIndex]} Lv.${lv}`;
      if (data?.skillId === SKILLS[skillIndex] && Number.isFinite(data.experiencePerRoom)) {
        reward[skillIndex] = data.experiencePerRoom;
        known = true;
        chance ??= data.clearChance;
        if (Number.isFinite(data.experiencePerHour)) {
          rates[skillIndex] = data.experiencePerHour;
          hasRate = true;
        }
      } else {
        const log = getRoomLogSession();
        if (
          log?.runKey === getRoomLogRunKey(state) &&
          log.roomKey === key &&
          log.skillHrid === room.skillHrid &&
          log.predictedExperience > 0
        ) {
          reward[skillIndex] = log.predictedExperience;
          known = true;
        } else if (matching && state.labyrinthRoomProgress) {
          const init = getInitClientData();
          const fallback =
            init && computeSkillingRoomExperiencePerRoom(state, init, getCurrentSkillingRoomContext(state));
          if (fallback > 0) {
            reward[skillIndex] = fallback;
            known = true;
          }
        }
      }
    }

    if (known && Number.isFinite(chance)) {
      out.expected = reward.map((v) => v * chance);
      out.detail = `${matching ? "实时" : "开局"}胜率 ${(chance * 100).toFixed(1)}%`;
      if (sumXp(reward)) out.detail += ` · 通关约 ${fmtXp(sumXp(reward))} 经验`;
    } else {
      out.detail = "暂无房间预估，可在助手中点击“计算迷宫”";
    }
    if (hasRate) out.hourly = rates;
    return out;
  }

  function positionCast() {
    castFrame = 0;
    const host = castEl?.parentElement;
    if (!host || !castGrid?.isConnected || castGrid.parentElement !== host) return;
    let board = castGrid.getBoundingClientRect();
    if (!board.width) return;
    const width = `${Math.max(224, Math.round(board.width))}px`;
    if (castEl.style.maxWidth !== width) castEl.style.maxWidth = width;
    const height = castEl.offsetHeight;
    const needed = height + 8;
    const stacked = host.dataset.mwiLabyrinthStacked === "true";
    const extra = stacked ? needed : Math.min(needed, Math.max(0, 2 * needed + board.height - host.clientHeight));
    const zoom = parseFloat(win?.getComputedStyle?.(castGrid)?.zoom) || 1;
    const gap = `${Math.ceil(extra / zoom)}px`;
    if (host.style.getPropertyValue("--mwi-xp-gap") !== gap) {
      host.style.setProperty("--mwi-xp-gap", gap);
      board = castGrid.getBoundingClientRect();
    }
    const box = host.getBoundingClientRect();
    const top = board.top - box.top + host.scrollTop;
    const center = board.left - box.left + host.scrollLeft + board.width / 2;
    const space = stacked ? 8 : Math.max(8, Math.min(48, (top - height) / 2));
    castEl.style.left = `${center}px`;
    castEl.style.top = `${top - space}px`;
  }

  function scheduleCast() {
    if (!castFrame && castEl?.isConnected && typeof win?.requestAnimationFrame === "function") {
      castFrame = win.requestAnimationFrame(positionCast);
    }
  }

  function showCast(info) {
    if (!doc || !castGrid?.parentElement) return;
    const host = castGrid.parentElement;
    if (!castEl) {
      castEl = doc.createElement("div");
      castEl.id = "mwi-labyrinth-calc-xp-cast";
      castEl.setAttribute("role", "group");
      castEl.setAttribute("aria-label", "当前行为经验");
      castEl.innerHTML =
        "<div>经验类型<strong></strong></div><div>本房预计<strong></strong></div><div>预计/时<strong></strong></div>";
      castValues = castEl.querySelectorAll("strong");
      if (typeof win?.ResizeObserver === "function") castResize = new win.ResizeObserver(scheduleCast);
      if (typeof win?.MutationObserver === "function") castChanges = new win.MutationObserver(scheduleCast);
      listen(win, "resize", scheduleCast);
    }
    const index = info.focus;
    setText(castValues[0], SKILL_LABELS[index] || (current?.running ? "等待预估" : "已暂停"));
    setText(castValues[1], fmtXp(info.expected?.[index]));
    setText(castValues[2], fmtXp(info.hourly?.[index]));
    if (castEl.parentElement === host) return;
    unmountCast();
    castGrid.before(castEl);
    castResize?.observe(host);
    castResize?.observe(castGrid);
    castResize?.observe(castEl);
    castChanges?.observe(castGrid, { attributes: true, attributeFilter: ["style"] });
    castChanges?.observe(host, { childList: true, attributes: true, attributeFilter: ["data-mwi-labyrinth-stacked"] });
    const tabs = host.closest?.('[class*="TabsComponent_tabPanelsContainer"]');
    if (tabs) castChanges?.observe(tabs, { attributes: true, attributeFilter: ["data-mwi-lab-overview"] });
    positionCast();
  }

  function render(state) {
    if (!doc || doc.hidden || destroyed) return;
    const projecting = Boolean(castEnabled && castGrid?.isConnected && current?.active);
    const liveInfo = projecting ? forecast(state) : null;
    if (projecting) showCast(liveInfo);
    else if (castEl?.parentElement) unmountCast();
    if (!dialog?.open) return;

    const record = selected || current;
    const live = record === current && current?.active;
    const values = emptyXp();
    let ms = 0;
    const layers = Object.keys(record?.floors || {})
      .map(Number)
      .sort((a, b) => b - a);
    for (const lv of layers) {
      const part = record.floors[lv];
      ms += part.ms;
      part.xp.forEach((v, i) => {
        values[i] += v;
      });
    }
    const key = [record?.id, live, ...layers].join("|");
    if (key !== floorKey) {
      floorKey = key;
      if (!layers.includes(floorChoice)) floorChoice = 0;
      const Opt = win?.Option || globalThis.Option;
      floorsEl.replaceChildren(new Opt(live ? "当前楼层" : layers.length ? "最后记录层" : "无分层数据", "0"));
      for (const n of layers) floorsEl.add(new Opt(`第 ${n} 层`, String(n)));
      floorsEl.value = String(floorChoice);
      floorsEl.disabled = !layers.length;
    }

    const n = floorChoice || record?.level;
    const layer = record?.floors[n];
    let source = "本地记录";
    const native = record?.native;
    if (native && (native.complete || native.xp.every((v, i) => v >= values[i]))) {
      native.xp.forEach((v, i) => {
        values[i] = v;
      });
      ms = live ? Math.max(ms, native.ms) : native.ms || ms;
      source = "原生日志";
    }
    const info = live
      ? liveInfo || forecast(state)
      : {
          title: record ? "已结束" : "暂无记录",
          detail: record ? fmtDate(record.id) : "开始探索后自动记录，也可以打开游戏的战利品与经验日志同步历史。"
        };
    setText(headingEl, info.title);
    setText(hintEl, info.detail);
    setText(
      timesEl,
      record ? `${source} · ${fmtElapsed(ms)}${layer ? `　${n} 层 · ${fmtElapsed(layer.ms)}` : ""}` : ""
    );

    const notes = [];
    if (record && record.id === clearedRun) notes.push("本趟从清除时重新计数。");
    else if (record?.partial) notes.push("中途开始或记录有间断，分层仅含已确认的经验。");
    if (native && !layers.length) notes.push("原生日志只提供整趟数据。");
    else if (
      native &&
      source === "原生日志" &&
      native.xp.some((v, i) => v !== layers.reduce((total, k) => total + record.floors[k].xp[i], 0))
    ) {
      notes.push("整趟以原生日志为准，未确认的差额不分摊到楼层。");
    }
    if (warning) notes.push(warning);
    setText(noteEl, notes.join(" "));

    const head = dialog.querySelector("thead tr").cells;
    setText(head[1], live ? "本次迷宫" : "整趟迷宫");
    setText(head[2], layer ? `${live && n === record.level ? "当前楼层 · " : ""}第 ${n} 层` : "楼层");

    const rate = (v, t) => (t > 0 ? (v * 3600000) / t : null);
    const paintRow = (cells, i) => {
      const val = (arr) => (!arr ? null : i < 0 ? sumXp(arr) : arr[i]);
      const runXP = record ? val(values) : null;
      const floorXP = val(layer?.xp);
      const focused = i >= 0 && i === info.focus;
      if (i >= 0) cells[0].parentElement.classList.toggle("xp-active", focused);
      const columns = [
        runXP,
        rate(runXP, ms),
        floorXP,
        rate(floorXP, layer?.ms),
        focused ? val(info.expected) : null,
        focused ? val(info.hourly) : null
      ];
      columns.forEach((value, j) => {
        const node = cells[j + 1];
        const label = fmtXp(value);
        if (node.textContent === label) return;
        node.textContent = label;
        node.classList.toggle("xp-muted", !value);
      });
    };
    paintRow(totalRow, -1);
    skillRows.forEach(paintRow);
  }

  function populateRuns(keys) {
    const stored = keys.map((key) => key[1]).filter((id) => !pendingClear || id > Math.max(clearedAt, clearedRun));
    const ids = new Set([...stored, ...recent.keys()]);
    if (current) ids.add(current.id);
    const Opt = win?.Option || globalThis.Option;
    const options = [...ids]
      .sort((a, b) => b - a)
      .map((id) => new Opt(`${current?.id === id && current.active ? "本次 · " : ""}${fmtDate(id)}`, String(id)));
    if (!options.length) options.push(new Opt("暂无记录", ""));
    runsEl.replaceChildren(...options);
    if (selected || current) runsEl.value = String((selected || current).id);
    else if (options[0].value) void selectRun();
    render(getGameState());
  }

  async function refreshList() {
    if (!dialog?.open) return;
    const version = ++listVersion;
    const who = owner;
    populateRuns([]);
    const keys = who && (await accessDb("readonly", (store) => store.getAllKeys(keyRange(who))));
    if (!dialog?.open || destroyed || version !== listVersion || owner !== who) return;
    if (keys?.length) populateRuns(keys);
  }

  async function selectRun() {
    const id = Number(runsEl.value);
    const who = owner;
    const version = ++selectionVersion;
    const entry =
      current?.id === id ? current : recent.get(id) || (await accessDb("readonly", (store) => store.get([who, id])));
    if (destroyed || !dialog?.open || who !== owner || version !== selectionVersion) return;
    if (!isValidRun(entry, who)) return;
    selected = entry === current ? null : entry;
    floorChoice = 0;
    floorKey = "";
    render(getGameState());
  }

  function clearHistory() {
    const state = getGameState();
    const who = owner;
    if (!who || who !== resolveId(state) || destroyed) return;
    observeState(state);
    const version = ++historyVersion;
    selectionVersion += 1;
    listVersion += 1;
    selected = null;
    previous = null;
    floorChoice = 0;
    floorKey = "";
    recent.clear();
    pending.clear();
    warning = "";
    clearedAt = Date.now();
    clearedRun = current?.active ? current.id : 0;
    pendingClear = true;
    if (clearedRun) {
      collectSkills(state.characterSkillMap, clearedAt, null, false);
      const { level, running, action, foreign, inRoom } = current;
      current = {
        ...freshRun(who, clearedRun),
        level,
        running,
        action,
        foreign,
        inRoom,
        active: true,
        at: clearedAt,
        partial: true,
        floors: { [level]: { xp: emptyXp(), ms: 0 } }
      };
    } else {
      current = null;
      baseline = [];
    }
    dirty = true;
    flush();
    populateRuns([]);
    void eraseHistory(who, version);
  }

  function createDialogDrag(bar, scroll) {
    let drag = null;
    let frame = 0;
    function place(x, y, width, height) {
      dialog.dataset.moved = "";
      dialog.style.left = `${Math.max(0, Math.min(x, win.innerWidth - width))}px`;
      dialog.style.top = `${Math.max(0, Math.min(y, win.innerHeight - height))}px`;
    }
    function layout() {
      if (!dialog.open) return;
      scroll.classList.toggle(
        "xp-overflow",
        scroll.scrollHeight > scroll.clientHeight || scroll.scrollWidth > scroll.clientWidth
      );
      if (!dialog.hasAttribute("data-moved")) return;
      const r = dialog.getBoundingClientRect();
      place(r.left, r.top, r.width, r.height);
    }
    function paint() {
      frame = 0;
      if (drag) place(drag.x, drag.y, drag.width, drag.height);
    }
    function finish() {
      if (frame) {
        win.cancelAnimationFrame(frame);
        paint();
      }
      drag = null;
    }
    listen(bar, "pointerdown", (event) => {
      if (event.button !== 0 || !event.isPrimary || event.target.closest("button,select")) return;
      const r = dialog.getBoundingClientRect();
      bar.setPointerCapture?.(event.pointerId);
      drag = {
        id: event.pointerId,
        dx: event.clientX - r.left,
        dy: event.clientY - r.top,
        x: r.left,
        y: r.top,
        width: r.width,
        height: r.height
      };
      event.preventDefault();
    });
    listen(bar, "pointermove", (event) => {
      if (!drag || drag.id !== event.pointerId) return;
      drag.x = event.clientX - drag.dx;
      drag.y = event.clientY - drag.dy;
      if (!frame) frame = win.requestAnimationFrame(paint);
    });
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      listen(bar, type, (event) => {
        if (drag?.id === event.pointerId) finish();
      });
    }
    listen(bar, "dblclick", (event) => {
      if (event.target.closest("button,select")) return;
      finish();
      delete dialog.dataset.moved;
      dialog.style.removeProperty("left");
      dialog.style.removeProperty("top");
    });
    const observer = typeof win?.ResizeObserver === "function" ? new win.ResizeObserver(layout) : null;
    listen(win, "resize", layout);
    return {
      open() {
        observer?.observe(scroll);
        observer?.observe(dialog);
        layout();
      },
      close() {
        observer?.disconnect();
        finish();
      }
    };
  }

  function open() {
    if (!doc) return;
    if (dialog?.open) {
      dialog.close();
      return;
    }
    const state = getGameState();
    observeState(state);
    if (!dialog) {
      dialog = doc.createElement("dialog");
      dialog.id = "mwi-labyrinth-calc-xp";
      dialog.setAttribute("aria-labelledby", "mwi-xp-heading");
      dialog.innerHTML = `<div class="xp-bar"><h2 id="mwi-xp-heading" tabindex="-1" title="拖动标题栏移动，双击居中">经验统计</h2><button type="button" class="xp-danger xp-clear" aria-expanded="false" aria-controls="mwi-xp-confirm">清除所有数据</button><button type="button" class="xp-cast-toggle" aria-pressed="false">投屏当前行为经验到主界面</button><div class="xp-pickers"><select class="xp-runs" aria-label="按开始时间选择迷宫"></select><select class="xp-floors" aria-label="选择楼层"></select></div><button type="button" class="xp-close" aria-label="关闭" title="关闭 (Esc)">×</button></div><div id="mwi-xp-confirm" class="xp-confirm" role="group" aria-label="确认清除经验统计" hidden><span>清除当前角色的全部迷宫经验统计？本趟将从现在重新计数，游戏日志不受影响。此操作无法撤销。</span><button type="button" class="xp-cancel">取消</button><button type="button" class="xp-danger xp-accept">确认清除</button></div><div class="xp-summary"><strong></strong><span></span><span class="xp-times"></span></div><div class="xp-scroll"><table aria-label="各技能经验和每小时经验"><thead><tr><th>技能</th><th colspan="2">本次迷宫</th><th colspan="2">当前楼层</th><th colspan="2">当前行为</th></tr><tr><th></th><th>已获得经验</th><th>每小时</th><th>已获得经验</th><th>每小时</th><th>本房预计</th><th>预计/时</th></tr><tr class="xp-total"></tr></thead><tbody></tbody></table></div><div class="xp-foot"><div class="xp-note"></div>每小时经验按实际运行时长计算，暂停不计时。本房预计已计入胜率，预计/时沿用房间模拟。<br>战斗预估仅显示经验最高的技能。记录仅存本机，清除前开始的迷宫不会再从游戏日志导入。</div>`;
      const find = (q) => dialog.querySelector(q);
      runsEl = find(".xp-runs");
      floorsEl = find(".xp-floors");
      headingEl = find("strong");
      hintEl = find(".xp-summary span");
      timesEl = find(".xp-times");
      noteEl = find(".xp-note");
      const makeRow = (tr, name) => {
        const th = doc.createElement("th");
        th.scope = "row";
        th.textContent = name;
        tr.append(th);
        for (let i = 0; i < 6; i += 1) tr.insertCell();
        return Array.from(tr.cells);
      };
      totalRow = makeRow(find(".xp-total"), "合计");
      skillRows = SKILL_LABELS.map((label) => makeRow(find("tbody").insertRow(), label));
      xpWindow = createDialogDrag(find(".xp-bar"), find(".xp-scroll"));
      castButton = find(".xp-cast-toggle");
      syncCastButton();
      listen(castButton, "click", () => {
        castEnabled = !castEnabled;
        storage?.setItem?.(CAST_KEY, castEnabled ? "1" : "0", owner);
        syncCastButton();
        render(getGameState());
      });
      const confirmBar = find(".xp-confirm");
      const clearBtn = find(".xp-clear");
      const setConfirm = (show) => {
        confirmBar.hidden = !show;
        clearBtn.setAttribute("aria-expanded", String(show));
      };
      listen(clearBtn, "click", () => setConfirm(confirmBar.hidden));
      listen(find(".xp-cancel"), "click", () => setConfirm(false));
      listen(find(".xp-accept"), "click", () => {
        if (!dialog.open || confirmBar.hidden) return;
        setConfirm(false);
        clearHistory();
      });
      listen(find(".xp-close"), "click", () => dialog.close());
      listen(dialog, "keydown", (event) => {
        if (event.key !== "Escape" || event.defaultPrevented) return;
        if (confirmBar.hidden) dialog.close();
        else setConfirm(false);
      });
      listen(runsEl, "change", () => void selectRun());
      listen(floorsEl, "change", () => {
        floorChoice = Number(floorsEl.value);
        render(getGameState());
      });
      listen(dialog, "close", () => {
        if (dialog.open) return;
        setConfirm(false);
        xpWindow?.close();
        selectionVersion += 1;
        listVersion += 1;
      });
      doc.body.append(dialog);
    }
    selected = null;
    floorChoice = 0;
    floorKey = "";
    dialog.show();
    wakePoll?.();
    const scroll = dialog.querySelector(".xp-scroll");
    if (scroll) {
      scroll.scrollTop = 0;
      scroll.scrollLeft = 0;
    }
    render(state);
    void refreshList();
    xpWindow?.open();
  }

  function createButton() {
    if (!doc) return null;
    const el = doc.createElement("button");
    el.type = "button";
    el.className = "mwi-xp-button";
    el.textContent = "经验统计";
    el.setAttribute("aria-haspopup", "dialog");
    el.addEventListener("click", open);
    return el;
  }

  function syncEntry(visibleGrid) {
    if (!doc || destroyed) return;
    const grid = visibleGrid && visibleGrid.isConnected ? visibleGrid : null;
    if (grid !== castGrid) {
      unmountCast();
      castGrid = grid;
      if (castEnabled && grid) render(getGameState());
    }
    if (grid) {
      historyButton?.remove();
      return;
    }
    const host = doc.querySelector('[class*="LabyrinthPanel_labyrinthPanel"] [class*="TabsComponent_tabsContainer"]');
    if (!host) return;
    historyButton ||= createButton();
    if (!historyButton) return;
    historyButton.id = "mwi-labyrinth-calc-xp-history";
    if (historyButton.parentElement !== host) host.append(historyButton);
  }

  function savePage() {
    if (current?.active) advanceClock(Date.now());
    if (current?.active || pending.size) dirty = true;
    flush();
  }

  function start() {
    if (destroyed) return;
    observeState(getGameState());
    if (wsBus && typeof wsBus.onMessage === "function") {
      unsubscribers.push(
        wsBus.onMessage(
          [
            "init_character_data",
            "actions_updated",
            "loot_log_updated",
            "labyrinth_updated",
            "action_completed",
            "skills_updated"
          ],
          handleWsPacket
        )
      );
    }
    listen(win, "pagehide", savePage);
    listen(doc, "visibilitychange", () => {
      if (doc?.hidden) savePage();
      else observeState(getGameState());
    });
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    savePage();
    if (savingTimer) {
      win.clearTimeout(savingTimer);
      savingTimer = 0;
    }
    if (settlingTimer) {
      win.clearTimeout(settlingTimer);
      settlingTimer = 0;
    }
    for (const off of unsubscribers) {
      try {
        off();
      } catch {
        /* 忽略 */
      }
    }
    unsubscribers.length = 0;
    abortController?.abort();
    unmountCast();
    castGrid = null;
    xpWindow?.close();
    dialog?.close();
    dialog?.remove();
    historyButton?.remove();
    if (dbPromise) void dbPromise.then((db) => db?.close());
  }

  return Object.freeze({
    start,
    observeState,
    syncEntry,
    createButton,
    open,
    flush: savePage,
    needsPoll: () => Boolean(current?.active || previous || dialog?.open || (castEnabled && castGrid)),
    destroy
  });
}
