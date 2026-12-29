// 迷宫房间日志浮窗视图（纯 ESM）：
// - 复用 src/ui/floating-window.js 统一拖拽与视口钳制；
// - 根治每秒全量 DOM 重建 Bug：严格按 roomLog.getRenderRevision() 门控，无进行中房间时历史列表不再因存在未完成失败记录而每秒重建；
// - 战斗房不再先构造并丢弃空元信息/行动明细节点；
// - 遵守 AGENTS.md：全部记录和行动明细直接展开展示，不使用折叠控件。

import {
  DOM_CLASSES,
  DOM_IDS,
  ROOM_LOG_ACTION_OUTCOME_DOUBLE,
  ROOM_LOG_ACTION_OUTCOME_FAIL,
  ROOM_LOG_ACTION_OUTCOME_SUCCESS,
  ROOM_LOG_ACTION_OUTCOME_UNKNOWN,
  ROOM_LOG_MAX_SESSIONS,
  STORAGE_KEYS,
  t
} from "../core/config.js";
import { clamp01, finiteNumber } from "../core/utils.js";
import { getEffectiveSkillingProgressPerSuccess } from "../game/character-snapshot.js";
import { formatRoomLogExperience, formatRoomLogPercent } from "../live/room-log.js";
import { createFloatingWindow } from "./floating-window.js";
import { ensureThemeStyle } from "./theme.js";

const LOG_PANEL_CLASS = "mwi-labyrinth-calc-clear-rate-control__log-panel";
const LOG_LIST_CLASS = "mwi-labyrinth-calc-clear-rate-control__log-list";
const LOG_ITEM_CLASS = "mwi-labyrinth-calc-clear-rate-control__log-item";
const LOG_META_CLASS = "mwi-labyrinth-calc-clear-rate-control__log-meta";
const LOG_INCOMPLETE_CLASS = "mwi-labyrinth-calc-clear-rate-control__log-incomplete";
const LOG_ACTION_CLASS = "mwi-labyrinth-calc-clear-rate-control__log-action";
const CLEAR_BTN_CLASS = "mwi-labyrinth-calc-room-log-floating__clear";

function formatDurationSeconds(session, nowMs = Date.now()) {
  if (!session || typeof session !== "object") return "--";
  const startedAt = Math.max(0, Math.floor(finiteNumber(session.startedAt, 0)));
  if (!startedAt) return "--";
  const endedAtRaw = Math.max(0, Math.floor(finiteNumber(session.endedAt, 0)));
  const endedAt = endedAtRaw > 0 ? endedAtRaw : nowMs;
  const seconds = Math.max(0, Math.round(Math.max(0, endedAt - startedAt) / 1000));
  return t("roomLogDurationFmt", { seconds });
}

function normalizeDisplaySkillName(rawName) {
  const input = String(rawName || "").trim();
  if (!input) return "--";
  const cleaned = input.replace(/^(技能|skill|skilling|强化|enhancing)\s*[·.:：-]?\s*/i, "").trim();
  return cleaned || input;
}

function getActionOutcomeClass(action) {
  const outcome = String(action?.outcome || ROOM_LOG_ACTION_OUTCOME_UNKNOWN);
  if (outcome === ROOM_LOG_ACTION_OUTCOME_DOUBLE) return `${LOG_ACTION_CLASS} ${LOG_ACTION_CLASS}--double`;
  if (outcome === ROOM_LOG_ACTION_OUTCOME_SUCCESS) return `${LOG_ACTION_CLASS} ${LOG_ACTION_CLASS}--success`;
  if (outcome === ROOM_LOG_ACTION_OUTCOME_FAIL) return `${LOG_ACTION_CLASS} ${LOG_ACTION_CLASS}--fail`;
  return `${LOG_ACTION_CLASS} ${LOG_ACTION_CLASS}--unknown`;
}

function formatSessionMeta(session) {
  const successText = formatRoomLogPercent(clamp01(finiteNumber(session?.successRate, 0)) * 100);
  const doubleText = formatRoomLogPercent(clamp01(finiteNumber(session?.doubleChance, 0)) * 100);
  const parts = [t("roomLogRateFmt", { success: successText, double: doubleText })];
  if (session?.mode === "enhancing") {
    parts.push(
      t("roomLogEnhFmt", {
        current: Math.max(0, Math.floor(finiteNumber(session?.currentEnhLevel, 0))),
        target: Math.max(0, Math.floor(finiteNumber(session?.targetLevel, 0)))
      })
    );
  } else {
    parts.push(t("roomLogWorkFmt", { value: getEffectiveSkillingProgressPerSuccess(session?.progressPerAction) }));
    parts.push(
      t("roomLogProgressFmt", {
        current: formatRoomLogPercent(Math.max(0, finiteNumber(session?.currentProgressPct, 0))),
        target: 100
      })
    );
  }
  return parts.join(" | ");
}

function formatIncompleteText(session) {
  const reasons = Array.isArray(session?.incompleteReasons) ? session.incompleteReasons : [];
  if (reasons.includes("action_gap")) {
    return `${t("roomLogIncomplete")} · ${t("roomLogActionGap")}`;
  }
  return t("roomLogIncomplete");
}

function formatSessionTimeText(session, nowMs = Date.now()) {
  const durationText = formatDurationSeconds(session, nowMs);
  const experienceValue =
    session?.mode === "combat" && !session.experienceRecorded
      ? t("roomLogExpUnknown")
      : formatRoomLogExperience(session?.totalExperience);
  return `${durationText} | ${t("roomLogExpFmt", { value: experienceValue })}`;
}

function resolveSessionKey(session, fallbackIndex = 0) {
  if (session?.id) return String(session.id);
  return `${session?.mode || ""}:${session?.startedAt || 0}:${session?.skillName || ""}:${fallbackIndex}`;
}

function appendActionRange(doc, container, actions, startIndex = 0) {
  const actionList = Array.isArray(actions) ? actions : [];
  const start = Math.max(0, startIndex);
  if (actionList.length === 0) {
    const empty = doc.createElement("span");
    empty.className = `${LOG_ACTION_CLASS} ${LOG_ACTION_CLASS}--unknown`;
    empty.textContent = "--";
    container.append(empty);
    return { actionCount: 0, emptyPlaceholder: empty };
  }
  const frag = typeof doc.createDocumentFragment === "function" ? doc.createDocumentFragment() : null;
  const target = frag || container;
  for (let i = start; i < actionList.length; i += 1) {
    if (i > 0) {
      const separator = doc.createElement("span");
      separator.className = `${LOG_ITEM_CLASS}__sep`;
      separator.textContent = " - ";
      target.append(separator);
    }
    const action = actionList[i];
    const node = doc.createElement("span");
    node.className = getActionOutcomeClass(action);
    node.textContent = String(action?.text || "?");
    target.append(node);
  }
  if (frag) container.append(frag);
  return { actionCount: actionList.length, emptyPlaceholder: null };
}

function buildSessionCardRecord(doc, session, { isActive = false, nowMs = Date.now(), sessionKey = "" } = {}) {
  const card = doc.createElement("div");
  card.className = LOG_ITEM_CLASS;
  if (isActive) card.dataset.active = "true";

  const header = doc.createElement("div");
  header.className = `${LOG_ITEM_CLASS}__header`;

  const level = Math.max(0, Math.floor(finiteNumber(session?.recommendedLevel, 0)));
  const displaySkillName = normalizeDisplaySkillName(session?.skillName);
  const titleText = doc.createElement("span");
  titleText.textContent = level > 0 ? `${displaySkillName} Lv.${level}` : displaySkillName;

  const timeEl = doc.createElement("span");
  timeEl.className = `${LOG_ITEM_CLASS}__time`;
  timeEl.textContent = formatSessionTimeText(session, nowMs);

  header.append(titleText, timeEl);
  let badgeEl = null;
  if (isActive) {
    badgeEl = doc.createElement("span");
    badgeEl.className = LOG_INCOMPLETE_CLASS;
    badgeEl.textContent = "进行中";
    header.append(badgeEl);
  } else if (session?.incomplete || !session?.completed) {
    badgeEl = doc.createElement("span");
    badgeEl.className = LOG_INCOMPLETE_CLASS;
    badgeEl.textContent = formatIncompleteText(session);
    header.append(badgeEl);
  }
  card.append(header);

  let metaEl = null;
  let actionRowEl = null;
  let actionCount = 0;
  let emptyPlaceholder = null;
  // 战斗房不构造空元信息与行动明细节点，非战斗房直接全部展开展示
  if (session?.mode !== "combat") {
    metaEl = doc.createElement("div");
    metaEl.className = LOG_META_CLASS;
    metaEl.textContent = formatSessionMeta(session);
    actionRowEl = doc.createElement("div");
    actionRowEl.className = `${LOG_ITEM_CLASS}__actions`;
    const appended = appendActionRange(doc, actionRowEl, session?.actions, 0);
    actionCount = appended.actionCount;
    emptyPlaceholder = appended.emptyPlaceholder;
    card.append(metaEl, actionRowEl);
  }
  return {
    sessionId: sessionKey || resolveSessionKey(session),
    mode: session?.mode || "",
    card,
    timeEl,
    metaEl,
    actionRowEl,
    actionCount,
    emptyPlaceholder,
    sig: ""
  };
}

function patchSessionCardInPlace(doc, record, session, nowMs) {
  const nextTime = formatSessionTimeText(session, nowMs);
  if (record.timeEl.textContent !== nextTime) {
    record.timeEl.textContent = nextTime;
  }
  if (record.metaEl) {
    const nextMeta = formatSessionMeta(session);
    if (record.metaEl.textContent !== nextMeta) {
      record.metaEl.textContent = nextMeta;
    }
  }
  if (record.actionRowEl) {
    const actions = Array.isArray(session?.actions) ? session.actions : [];
    if (actions.length > record.actionCount) {
      if (record.emptyPlaceholder) {
        record.emptyPlaceholder.remove();
        record.emptyPlaceholder = null;
      }
      const appended = appendActionRange(doc, record.actionRowEl, actions, record.actionCount);
      record.actionCount = appended.actionCount;
    } else if (actions.length < record.actionCount) {
      record.actionRowEl.textContent = "";
      const rebuilt = appendActionRange(doc, record.actionRowEl, actions, 0);
      record.actionCount = rebuilt.actionCount;
      record.emptyPlaceholder = rebuilt.emptyPlaceholder;
    }
  }
}

export function createHistoryView({
  doc = globalThis.document,
  win = globalThis.window || globalThis,
  storage = null,
  roomLog = null
} = {}) {
  let floating = null;
  let clearButton = null;
  let listWrap = null;
  let activeContainer = null;
  let historyContainer = null;
  let emptyNode = null;
  let activeCardRecord = null;
  const historyCardById = new Map();
  let lastActiveRevision = "";
  let lastHistoryRevision = "";
  let lastRenderRevision = "";
  let destroyed = false;

  function ensureWindow() {
    if (floating || destroyed || !doc) return floating;
    ensureThemeStyle(doc);

    clearButton = doc.createElement("button");
    clearButton.type = "button";
    clearButton.className = CLEAR_BTN_CLASS;
    clearButton.textContent = t("roomLogClear");
    clearButton.title = t("roomLogClear");
    clearButton.addEventListener("click", (event) => {
      event?.preventDefault();
      event?.stopPropagation();
      roomLog?.clearSessions?.();
      refresh(true);
    });

    floating = createFloatingWindow({
      id: DOM_IDS.ROOM_LOG_FLOAT,
      className: DOM_CLASSES.ROOM_LOG_FLOAT,
      title: t("roomLogTitleFmt", { count: ROOM_LOG_MAX_SESSIONS }),
      storage,
      positionStorageKey: STORAGE_KEYS.ROOM_LOG_POSITION,
      doc,
      win,
      headerActions: [clearButton]
    });

    const panelWrap = doc.createElement("div");
    panelWrap.className = LOG_PANEL_CLASS;
    listWrap = doc.createElement("div");
    listWrap.className = LOG_LIST_CLASS;

    activeContainer = doc.createElement("div");
    activeContainer.className = `${LOG_LIST_CLASS}__active`;

    historyContainer = doc.createElement("div");
    historyContainer.className = `${LOG_LIST_CLASS}__history`;

    listWrap.append(historyContainer);
    panelWrap.append(listWrap);
    floating.body.append(panelWrap);
    return floating;
  }

  function isVisible() {
    return Boolean(floating?.isVisible?.());
  }

  function syncActiveCard(activeSession, nowMs) {
    if (!activeContainer) return;
    if (!activeSession) {
      activeCardRecord = null;
      if (activeContainer.parentElement || activeContainer.childElementCount > 0) {
        activeContainer.hidden = true;
        activeContainer.textContent = "";
        activeContainer.remove();
      }
      return;
    }

    activeContainer.hidden = false;
    if (activeContainer.parentElement !== listWrap) {
      if (listWrap?.insertBefore) listWrap.insertBefore(activeContainer, listWrap.firstChild || null);
      else if (listWrap?.prepend) listWrap.prepend(activeContainer);
      else listWrap?.append?.(activeContainer);
    }

    const sessionId = resolveSessionKey(activeSession, 0);
    const mode = activeSession.mode || "";
    if (
      activeCardRecord &&
      activeCardRecord.sessionId === sessionId &&
      activeCardRecord.mode === mode &&
      activeCardRecord.card.parentElement === activeContainer
    ) {
      patchSessionCardInPlace(doc, activeCardRecord, activeSession, nowMs);
      return;
    }

    activeCardRecord = buildSessionCardRecord(doc, activeSession, {
      isActive: true,
      nowMs,
      sessionKey: sessionId
    });
    activeContainer.replaceChildren(activeCardRecord.card);
  }

  function syncHistoryCards(sessions, activeSession, nowMs) {
    if (!historyContainer) return;
    const displaySessions = sessions.slice(0, ROOM_LOG_MAX_SESSIONS);
    if (displaySessions.length === 0) {
      for (const rec of historyCardById.values()) rec.card.remove();
      historyCardById.clear();
      if (!activeSession) {
        if (!emptyNode) {
          emptyNode = doc.createElement("div");
          emptyNode.className = LOG_META_CLASS;
          emptyNode.textContent = t("roomLogEmpty");
        }
        if (emptyNode.parentElement !== historyContainer) {
          historyContainer.replaceChildren(emptyNode);
        }
      } else if (emptyNode?.parentElement) {
        emptyNode.remove();
      }
      return;
    }

    if (emptyNode?.parentElement) emptyNode.remove();

    const orderedRecords = [];
    const desiredKeys = new Set();
    for (let i = 0; i < displaySessions.length; i += 1) {
      const session = displaySessions[i];
      const key = resolveSessionKey(session, i);
      desiredKeys.add(key);
      const sig = `${session.mode || ""}|${session.completed ? 1 : 0}|${session.incomplete ? 1 : 0}|${
        session.endedAt || 0
      }|${session.totalExperience || 0}|${session.experienceRecorded ? 1 : 0}|${session.actions?.length || 0}`;

      let rec = historyCardById.get(key);
      if (
        !rec ||
        rec.mode !== (session.mode || "") ||
        rec.incompleteFlag !== Boolean(session.incomplete || !session.completed)
      ) {
        rec?.card?.remove?.();
        rec = buildSessionCardRecord(doc, session, { isActive: false, nowMs, sessionKey: key });
        rec.incompleteFlag = Boolean(session.incomplete || !session.completed);
        rec.sig = sig;
        historyCardById.set(key, rec);
      } else if (rec.sig !== sig) {
        patchSessionCardInPlace(doc, rec, session, nowMs);
        rec.sig = sig;
      }
      orderedRecords.push(rec);
    }

    for (const [key, rec] of historyCardById.entries()) {
      if (!desiredKeys.has(key)) {
        rec.card.remove();
        historyCardById.delete(key);
      }
    }

    if (typeof historyContainer.insertBefore === "function") {
      for (let i = 0; i < orderedRecords.length; i += 1) {
        const card = orderedRecords[i].card;
        const currentAtPos = historyContainer.children[i] || null;
        if (currentAtPos !== card) {
          historyContainer.insertBefore(card, currentAtPos);
        }
      }
    } else {
      let needsReorder = historyContainer.children.length !== orderedRecords.length;
      if (!needsReorder) {
        for (let i = 0; i < orderedRecords.length; i += 1) {
          if (historyContainer.children[i] !== orderedRecords[i].card) {
            needsReorder = true;
            break;
          }
        }
      }
      if (needsReorder) {
        historyContainer.replaceChildren(...orderedRecords.map((r) => r.card));
      }
    }
  }

  function refresh(force = false, { allowHidden = false } = {}) {
    if (destroyed || !floating || (!allowHidden && !isVisible())) return;
    const nowMs = Date.now();
    const hasSplitRev =
      typeof roomLog?.getActiveRevision === "function" && typeof roomLog?.getHistoryRevision === "function";

    let shouldUpdateActive = force;
    let shouldUpdateHistory = force;
    if (hasSplitRev) {
      const nextActiveRev = String(roomLog.getActiveRevision(nowMs));
      const nextHistoryRev = String(roomLog.getHistoryRevision());
      if (!force && nextActiveRev === lastActiveRevision && nextHistoryRev === lastHistoryRevision) {
        return;
      }
      shouldUpdateActive = force || nextActiveRev !== lastActiveRevision;
      shouldUpdateHistory = force || nextHistoryRev !== lastHistoryRevision;
      lastActiveRevision = nextActiveRev;
      lastHistoryRevision = nextHistoryRev;
    } else {
      const renderRev = roomLog?.getRenderRevision ? String(roomLog.getRenderRevision(nowMs)) : "";
      const nextHistoryRev = typeof roomLog?.getDataRevision === "function" ? String(roomLog.getDataRevision()) : "";
      if (!force && renderRev && renderRev === lastRenderRevision) {
        return;
      }
      shouldUpdateActive = true;
      shouldUpdateHistory = force || !nextHistoryRev || nextHistoryRev !== lastHistoryRevision;
      lastRenderRevision = renderRev;
      lastHistoryRevision = nextHistoryRev;
    }

    const activeSession = roomLog?.getActiveSession?.() || null;
    const sessions = Array.isArray(roomLog?.getSessions?.()) ? roomLog.getSessions() : [];

    if (clearButton) {
      const nextDisabled = sessions.length === 0;
      if (clearButton.disabled !== nextDisabled) clearButton.disabled = nextDisabled;
    }

    if (shouldUpdateActive) {
      syncActiveCard(activeSession, nowMs);
    }
    if (shouldUpdateHistory) {
      syncHistoryCards(sessions, activeSession, nowMs);
    }
  }

  function open() {
    if (destroyed) return;
    const handle = ensureWindow();
    if (!handle) return;
    refresh(true, { allowHidden: true });
    handle.show();
  }

  function close() {
    floating?.hide?.();
  }

  function toggle() {
    if (isVisible()) {
      close();
      return false;
    }
    open();
    return true;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    floating?.destroy?.();
    floating = null;
    clearButton = null;
    listWrap = null;
    activeContainer = null;
    historyContainer = null;
    emptyNode = null;
    activeCardRecord = null;
    historyCardById.clear();
    lastActiveRevision = "";
    lastHistoryRevision = "";
    lastRenderRevision = "";
  }

  return Object.freeze({
    open,
    close,
    toggle,
    isVisible,
    refresh,
    destroy
  });
}
