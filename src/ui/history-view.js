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

function appendActionNodes(doc, container, actions) {
  const actionList = Array.isArray(actions) ? actions : [];
  if (!actionList.length) {
    const empty = doc.createElement("span");
    empty.className = `${LOG_ACTION_CLASS} ${LOG_ACTION_CLASS}--unknown`;
    empty.textContent = "--";
    container.append(empty);
    return;
  }
  for (let i = 0; i < actionList.length; i += 1) {
    if (i > 0) {
      const separator = doc.createElement("span");
      separator.className = `${LOG_ITEM_CLASS}__sep`;
      separator.textContent = " - ";
      container.append(separator);
    }
    const action = actionList[i];
    const node = doc.createElement("span");
    node.className = getActionOutcomeClass(action);
    node.textContent = String(action?.text || "?");
    container.append(node);
  }
}

function buildSessionCard(doc, session, { isActive = false, nowMs = Date.now() } = {}) {
  const card = doc.createElement("div");
  card.className = LOG_ITEM_CLASS;
  if (isActive) card.dataset.active = "true";

  const header = doc.createElement("div");
  header.className = `${LOG_ITEM_CLASS}__header`;

  const level = Math.max(0, Math.floor(finiteNumber(session?.recommendedLevel, 0)));
  const displaySkillName = normalizeDisplaySkillName(session?.skillName);
  const titleText = doc.createElement("span");
  titleText.textContent = level > 0 ? `${displaySkillName} Lv.${level}` : displaySkillName;

  const timeText = doc.createElement("span");
  timeText.className = `${LOG_ITEM_CLASS}__time`;
  const durationText = formatDurationSeconds(session, nowMs);
  const experienceValue =
    session?.mode === "combat" && !session.experienceRecorded
      ? t("roomLogExpUnknown")
      : formatRoomLogExperience(session?.totalExperience);
  timeText.textContent = `${durationText} | ${t("roomLogExpFmt", { value: experienceValue })}`;

  header.append(titleText, timeText);
  if (isActive) {
    const activeBadge = doc.createElement("span");
    activeBadge.className = LOG_INCOMPLETE_CLASS;
    activeBadge.textContent = "进行中";
    header.append(activeBadge);
  } else if (session?.incomplete || !session?.completed) {
    const incomplete = doc.createElement("span");
    incomplete.className = LOG_INCOMPLETE_CLASS;
    incomplete.textContent = formatIncompleteText(session);
    header.append(incomplete);
  }
  card.append(header);

  // 战斗房不构造空元信息与行动明细节点，非战斗房直接全部展开展示
  if (session?.mode !== "combat") {
    const meta = doc.createElement("div");
    meta.className = LOG_META_CLASS;
    meta.textContent = formatSessionMeta(session);
    const actionRow = doc.createElement("div");
    actionRow.className = `${LOG_ITEM_CLASS}__actions`;
    appendActionNodes(doc, actionRow, session?.actions);
    card.append(meta, actionRow);
  }
  return card;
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
  let lastRenderRevision = "";
  let lastHistoryDataRevision = -1;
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

  function refresh(force = false) {
    if (destroyed || !floating || !isVisible()) return;
    const nowMs = Date.now();
    const renderRev = roomLog?.getRenderRevision ? String(roomLog.getRenderRevision(nowMs)) : "";
    if (!force && renderRev && renderRev === lastRenderRevision) {
      return;
    }
    lastRenderRevision = renderRev;

    const activeSession = roomLog?.getActiveSession?.() || null;
    const sessions = Array.isArray(roomLog?.getSessions?.()) ? roomLog.getSessions() : [];
    const dataRev = typeof roomLog?.getDataRevision === "function" ? roomLog.getDataRevision() : -1;

    if (clearButton) {
      clearButton.disabled = sessions.length === 0;
    }

    // 进行中会话独立刷新（避免牵连整个历史记录重建；空闲时不挂载空容器）
    if (activeContainer) {
      if (activeSession) {
        activeContainer.hidden = false;
        if (activeContainer.parentElement !== listWrap) {
          if (listWrap?.insertBefore) listWrap.insertBefore(activeContainer, listWrap.firstChild || null);
          else if (listWrap?.prepend) listWrap.prepend(activeContainer);
          else listWrap?.append?.(activeContainer);
        }
        activeContainer.replaceChildren(buildSessionCard(doc, activeSession, { isActive: true, nowMs }));
      } else if (activeContainer.parentElement || activeContainer.childElementCount > 0) {
        activeContainer.hidden = true;
        activeContainer.textContent = "";
        activeContainer.remove();
      }
    }

    // 仅在数据版本变化或显式强制刷新时重绘历史列表
    if (force || dataRev !== lastHistoryDataRevision) {
      lastHistoryDataRevision = dataRev;
      historyContainer.textContent = "";
      if (sessions.length === 0) {
        if (!activeSession) {
          const empty = doc.createElement("div");
          empty.className = LOG_META_CLASS;
          empty.textContent = t("roomLogEmpty");
          historyContainer.append(empty);
        }
        return;
      }
      const frag = doc.createDocumentFragment();
      const displaySessions = sessions.slice(0, ROOM_LOG_MAX_SESSIONS);
      for (const session of displaySessions) {
        frag.append(buildSessionCard(doc, session, { isActive: false, nowMs }));
      }
      historyContainer.append(frag);
    }
  }

  function open() {
    if (destroyed) return;
    const handle = ensureWindow();
    if (!handle) return;
    handle.show();
    handle.centerOrRestore?.();
    refresh(true);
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
    lastRenderRevision = "";
    lastHistoryDataRevision = -1;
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
