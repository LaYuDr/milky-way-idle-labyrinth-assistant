// 迷宫房间单步快速重开控制器：
// - 严格坚持单次点击仅执行 1 步（绝不自动连发）：「添加队列 → 撤离重开 → 置顶重进 → 防误触倒计时」；
// - 复用 src/core/utils.js 的路径与房间键工具，保留队列满腾位、房间通关/路径变更/火把不足/多排队清空风险拦截；
// - 保留明确的 DOM 头部常量 QUICK_RESTART_HEADER_ID（来自 DOM_IDS.QUICK_RESTART_HEADER）。

import { DOM_IDS } from "../core/config.js";
import { getRoomAt, getRunKey, parseLabyrinthPathData, toRoomKey } from "../core/utils.js";

export const QUICK_RESTART_HEADER_ID = DOM_IDS.QUICK_RESTART_HEADER;
export const EXPLORE_ACTION_HRID = "/actions/labyrinth/explore";
export const POLL_INTERVAL_MS = 80;
export const REENTER_TICK_MS = 200;
export const ACTION_TIMEOUT_MS = 2500;
export const NOTICE_TTL_MS = 3500;

function pointToRoomKey(point) {
  if (!point) return "";
  const x = Number(point.x);
  const y = Number(point.y);
  return Number.isInteger(x) && Number.isInteger(y) ? toRoomKey(x, y) : "";
}

function getRoomAtKeyString(roomData, roomKey) {
  if (!Array.isArray(roomData) || !roomKey) return null;
  const [xRaw, yRaw] = String(roomKey).split(",");
  const x = Number(xRaw);
  const y = Number(yRaw);
  return Number.isInteger(x) && Number.isInteger(y) ? getRoomAt(roomData, x, y) : null;
}

function getFloorRunKey(lab) {
  if (!lab || typeof lab !== "object") return "";
  return `${getRunKey(lab)}|${lab.currentFloor ?? ""}`;
}

function getActiveExploreAction(state) {
  const first = Array.isArray(state?.characterActions) ? state.characterActions[0] : null;
  if (!first || first.actionHrid !== EXPLORE_ACTION_HRID) return null;
  const id = Number(first.id);
  return Number.isSafeInteger(id) && id > 0 ? { id, action: first } : null;
}

function getQueuedExploreAction(state, startIndex = 1) {
  const actions = Array.isArray(state?.characterActions) ? state.characterActions : [];
  for (let i = startIndex; i < actions.length; i += 1) {
    const entry = actions[i];
    if (entry?.actionHrid === EXPLORE_ACTION_HRID) {
      const id = Number(entry.id);
      if (Number.isSafeInteger(id) && id > 0) return { id, index: i, action: entry };
    }
  }
  return null;
}

function countNonPartyActions(actions) {
  let count = actions.length;
  if (actions[0]?.partyID) count -= 1;
  return count;
}

function hasLiveRoomData(state) {
  return Boolean(
    state?.labyrinthRoomProgress ||
    (Array.isArray(state?.labyrinthBattleMonsters) && state.labyrinthBattleMonsters.length > 0)
  );
}

function isLabyrinthActive(lab) {
  return Boolean(lab && typeof lab === "object" && lab.isActive !== false && Array.isArray(lab.roomData));
}

export function buildStateFingerprint(state) {
  const actions = Array.isArray(state?.characterActions)
    ? state.characterActions.map((entry) => `${entry?.id ?? ""}:${entry?.actionHrid ?? ""}`).join(",")
    : "";
  const progress = state?.labyrinthRoomProgress;
  const progressKey = progress
    ? `${progress.timeoutAt || ""}:${progress.actionCounter ?? ""}:${progress.currentWorkValue ?? progress.currentProgress ?? ""}:${progress.currentEnhLevel ?? ""}`
    : "";
  const combatCount = Array.isArray(state?.labyrinthBattleMonsters) ? state.labyrinthBattleMonsters.length : 0;
  const lab = state?.characterLabyrinth;
  const path = parseLabyrinthPathData(lab?.pathData);
  const headKey = pointToRoomKey(path[0]);
  const headRoom = getRoomAtKeyString(lab?.roomData, headKey);
  return [
    actions,
    progressKey,
    String(combatCount),
    getFloorRunKey(lab),
    headKey,
    headRoom?.isCleared === true ? "1" : "0"
  ].join("|");
}

export function evaluateStartPreconditions(state, options = {}) {
  const afterCancelingFirst = Boolean(options.afterCancelingFirst);
  const canStart = options.canStart !== false;
  const canPromote = Boolean(options.canPromote);
  const lab = state?.characterLabyrinth;
  if (!isLabyrinthActive(lab)) {
    return { ok: false, reason: "当前不在进行中的迷宫" };
  }
  const hasResolved = Boolean(options._resolved);
  const headKey = hasResolved ? options._resolved.headKey : pointToRoomKey(parseLabyrinthPathData(lab.pathData)[0]);
  const headRoom = hasResolved ? options._resolved.headRoom : getRoomAtKeyString(lab.roomData, headKey);
  const runKey = hasResolved ? options._resolved.runKey : getFloorRunKey(lab);
  if (!headKey || !headRoom) {
    return { ok: false, reason: "当前路径为空，无法重新进入" };
  }
  if (headRoom.isCleared === true) {
    return { ok: false, reason: "该房间已通关，无需重开" };
  }
  if (options.expectedRoomKey && headKey !== options.expectedRoomKey) {
    return { ok: false, reason: "路径头房间已变化，请手动确认后开始" };
  }
  const canProceedWithoutTorches = Number(headRoom.entryCount) > 0;
  const torchCount = Number(lab.torchCount || 0);
  if (torchCount <= 0 && !canProceedWithoutTorches) {
    return { ok: false, reason: "火把不足，无法重新进入" };
  }
  const rawActions = Array.isArray(state?.characterActions) ? state.characterActions : [];
  const actions = afterCancelingFirst ? rawActions.slice(1) : rawActions;
  const queuedExplore = getQueuedExploreAction({ characterActions: actions }, 1);
  if (queuedExplore && canPromote) {
    return {
      ok: true,
      mode: "promote",
      actionId: queuedExplore.id,
      headKey,
      headRoom,
      runKey
    };
  }
  if (!canStart) {
    return { ok: false, reason: "当前页面暂不支持重新开始操作" };
  }
  const nonPartyCount = countNonPartyActions(actions);
  const insertToFront = Boolean(state?.characterSetting?.insertToFrontOnStartNow);
  const queueCap = Number(state?.characterInfo?.actionQueueCap || 0);
  if (insertToFront && actions.length > 0 && queueCap > 0 && nonPartyCount >= queueCap) {
    return { ok: false, reason: "动作队列已满，无法立即开始" };
  }
  if (!insertToFront && actions.length >= 2) {
    if (!canPromote) {
      return { ok: false, reason: "存在多个排队动作，请手动开始以免清空队列" };
    }
    if (afterCancelingFirst) {
      if (queueCap <= 0 || countNonPartyActions(rawActions) < queueCap) {
        return { ok: true, mode: "enqueue_first", headKey, headRoom, runKey };
      }
      if (nonPartyCount < queueCap) {
        return { ok: true, mode: "stop_then_enqueue", headKey, headRoom, runKey };
      }
      return { ok: false, reason: "动作队列已满，无法添加队列" };
    }
    if (queueCap <= 0 || nonPartyCount < queueCap) {
      return { ok: true, mode: "enqueue", headKey, headRoom, runKey };
    }
    return { ok: false, reason: "动作队列已满，无法添加队列" };
  }
  return { ok: true, mode: "start", headKey, headRoom, runKey };
}

export function planQuickRestart(state, runtime = {}) {
  const {
    enabled = true,
    estimate = null,
    adviceState = "unavailable",
    session = null,
    pending = null,
    notice = null,
    canCancel = false,
    canStart = false,
    canPromote = false,
    nowMs = Date.now()
  } = runtime;

  if (!enabled) {
    return { visible: false, phase: "disabled", status: "idle", actionableCount: 0, nextStep: null };
  }

  const activeExplore = getActiveExploreAction(state);
  const lab = state?.characterLabyrinth;
  const labActive = isLabyrinthActive(lab);
  const runKey = getFloorRunKey(lab);
  const path = parseLabyrinthPathData(lab?.pathData);
  const headKey = pointToRoomKey(path[0]);
  const headRoom = getRoomAtKeyString(lab?.roomData, headKey);

  if (pending) {
    const remaining = Number(pending.actionableCount) || (pending.stepKind === "stop" ? 2 : 1);
    const busyLabel =
      pending.stepKind === "enqueue"
        ? "添加队列中…"
        : pending.stepKind === "stop"
          ? "撤离中…"
          : pending.stepKind === "promote"
            ? "置顶中…"
            : "重开中…";
    return {
      visible: true,
      phase: "pending",
      status: "pending",
      inFlight: true,
      actionableCount: remaining,
      totalSteps: pending.totalSteps || 2,
      nextStep: null,
      emphasized: true,
      canDismiss: false,
      roomTitle: pending.roomTitle || session?.roomTitle || "",
      buttonLabel: busyLabel,
      hint: "",
      isWarn: false
    };
  }

  if (session?.phase === "reentering") {
    if (!labActive || (session.runKey && runKey && session.runKey !== runKey)) {
      return { visible: false, phase: "expired", status: "idle", actionableCount: 0, nextStep: null };
    }
    const targetRoom = session.roomKey ? getRoomAtKeyString(lab.roomData, session.roomKey) : headRoom;
    if (targetRoom?.isCleared === true) {
      return { visible: false, phase: "completed", status: "idle", actionableCount: 0, nextStep: null };
    }
    if (activeExplore && !hasLiveRoomData(state)) {
      const expected = Math.max(1, Number(session.expectedSeconds) || 3);
      const elapsed = Math.max(0, (nowMs - Number(session.startedAtMs || nowMs)) / 1000);
      const rem = Math.max(0, expected - elapsed);
      const suffix = rem > 0.05 ? ` ${rem.toFixed(1)}s` : "";
      return {
        visible: true,
        phase: "reentering",
        status: "reentering",
        inFlight: true,
        actionableCount: 0,
        nextStep: null,
        emphasized: false,
        canDismiss: true,
        roomTitle: session.roomTitle || "",
        buttonLabel: `重返房间中…${suffix}`,
        hint: "",
        isWarn: false
      };
    }
  }

  if (session?.phase === "await_start") {
    if (activeExplore) {
      return { visible: false, phase: "completed", status: "idle", actionableCount: 0, nextStep: null };
    }
    if (!labActive || (session.runKey && runKey && session.runKey !== runKey)) {
      return { visible: false, phase: "expired", status: "idle", actionableCount: 0, nextStep: null };
    }
    const targetRoom = session.roomKey ? getRoomAtKeyString(lab.roomData, session.roomKey) : headRoom;
    if (targetRoom?.isCleared === true) {
      return {
        visible: true,
        phase: "cleared",
        status: "blocked",
        inFlight: false,
        actionableCount: 0,
        nextStep: null,
        emphasized: false,
        canDismiss: true,
        roomTitle: session.roomTitle || "",
        buttonLabel: "已通关",
        hint: "该房间已通关，无需重开",
        isWarn: false
      };
    }
    const startCheck = evaluateStartPreconditions(state, {
      afterCancelingFirst: false,
      canStart,
      canPromote,
      expectedRoomKey: session.roomKey || "",
      _resolved: { headKey, headRoom, runKey }
    });
    if (!startCheck.ok) {
      return {
        visible: true,
        phase: "await_start",
        status: "blocked",
        inFlight: false,
        actionableCount: 0,
        nextStep: null,
        emphasized: false,
        canDismiss: true,
        roomTitle: session.roomTitle || "",
        buttonLabel: "需手动处理",
        hint: notice?.text || startCheck.reason,
        isWarn: true
      };
    }
    const isPromote = startCheck.mode === "promote";
    const isEnqueue = startCheck.mode === "enqueue";
    const totalSteps = session.totalSteps === 3 ? 3 : 2;
    return {
      visible: true,
      phase: "await_start",
      status: "ready",
      inFlight: false,
      actionableCount: isEnqueue ? 2 : 1,
      totalSteps,
      nextStep: isEnqueue
        ? { kind: "enqueue", label: "添加迷宫队列", runKey: startCheck.runKey, roomKey: startCheck.headKey, totalSteps }
        : isPromote
          ? {
              kind: "promote",
              actionId: startCheck.actionId,
              label: "置顶迷宫探索",
              runKey: startCheck.runKey,
              roomKey: startCheck.headKey,
              totalSteps
            }
          : {
              kind: "start",
              label: "重新进入当前房间",
              runKey: startCheck.runKey,
              roomKey: startCheck.headKey,
              totalSteps
            },
      emphasized: true,
      canDismiss: true,
      roomTitle: session.roomTitle || "",
      buttonLabel: isEnqueue
        ? totalSteps === 3
          ? "添加队列（2/3）"
          : "添加队列（1/2）"
        : isPromote
          ? totalSteps === 3
            ? "置顶重进（3/3）"
            : "置顶重进（2/2）"
          : "重新进入（2/2）",
      hint: notice?.text || "",
      isWarn: Boolean(notice?.isWarn)
    };
  }

  const inLiveRoom = Boolean(activeExplore && (estimate || hasLiveRoomData(state)));
  if (!inLiveRoom) {
    if (notice?.text && labActive) {
      return {
        visible: true,
        phase: "notice",
        status: "notice",
        inFlight: false,
        actionableCount: 0,
        nextStep: null,
        emphasized: false,
        canDismiss: true,
        roomTitle: notice.roomTitle || "",
        buttonLabel: "已停止",
        hint: notice.text,
        isWarn: Boolean(notice.isWarn)
      };
    }
    return { visible: false, phase: "idle", status: "idle", actionableCount: 0, nextStep: null };
  }

  if (adviceState === "done") {
    return { visible: false, phase: "done", status: "idle", actionableCount: 0, nextStep: null };
  }

  const roomTitle = estimate
    ? `${estimate.roomName || (estimate.isCombat ? "战斗" : "试炼")}${estimate.roomLevel > 0 ? ` Lv.${estimate.roomLevel}` : ""}`
    : "";

  if (adviceState === "mismatch") {
    return {
      visible: true,
      phase: "in_room",
      status: "blocked",
      inFlight: false,
      actionableCount: 0,
      nextStep: null,
      emphasized: false,
      canDismiss: false,
      roomTitle,
      buttonLabel: "暂不可重开",
      hint: "当前房间状态不一致，已暂停快速重开",
      isWarn: true
    };
  }

  if (!canCancel) {
    return {
      visible: true,
      phase: "in_room",
      status: "blocked",
      inFlight: false,
      actionableCount: 0,
      nextStep: null,
      emphasized: false,
      canDismiss: false,
      roomTitle,
      buttonLabel: "暂不可重开",
      hint: "当前页面暂不支持撤离操作",
      isWarn: true
    };
  }

  const startCheck = evaluateStartPreconditions(state, {
    afterCancelingFirst: true,
    canStart,
    canPromote,
    _resolved: { headKey, headRoom, runKey }
  });
  if (!startCheck.ok) {
    return {
      visible: true,
      phase: "in_room",
      status: "blocked",
      inFlight: false,
      actionableCount: 0,
      nextStep: null,
      emphasized: false,
      canDismiss: false,
      roomTitle,
      buttonLabel: "需手动处理",
      hint: startCheck.reason,
      isWarn: true
    };
  }

  const recommended = adviceState === "restart";
  if (startCheck.mode === "enqueue_first") {
    return {
      visible: true,
      phase: "in_room",
      status: "ready",
      inFlight: false,
      actionableCount: 3,
      totalSteps: 3,
      nextStep: {
        kind: "enqueue",
        label: "添加迷宫队列",
        runKey: startCheck.runKey,
        roomKey: startCheck.headKey,
        totalSteps: 3
      },
      emphasized: recommended,
      canDismiss: false,
      roomTitle,
      buttonLabel: "添加队列（1/3）",
      hint: notice?.text || "",
      isWarn: Boolean(notice?.isWarn)
    };
  }

  const isStopThenEnqueue = startCheck.mode === "stop_then_enqueue";
  const isAfterEnqueue =
    !isStopThenEnqueue &&
    session?.phase === "enqueued" &&
    session.totalSteps === 3 &&
    (!session.runKey || session.runKey === startCheck.runKey) &&
    (!session.roomKey || session.roomKey === startCheck.headKey);
  const totalSteps = isStopThenEnqueue || isAfterEnqueue ? 3 : 2;
  const stepSuffix = isStopThenEnqueue ? "（1/3）" : isAfterEnqueue ? "（2/3）" : "（1/2）";
  return {
    visible: true,
    phase: "in_room",
    status: "ready",
    inFlight: false,
    actionableCount: isStopThenEnqueue ? 3 : 2,
    totalSteps,
    nextStep: {
      kind: "stop",
      actionId: activeExplore.id,
      label: "撤离当前房间",
      runKey: startCheck.runKey,
      roomKey: startCheck.headKey,
      totalSteps
    },
    emphasized: recommended,
    canDismiss: false,
    roomTitle,
    buttonLabel: `${recommended ? "撤离重开" : "快速重开"}${stepSuffix}`,
    hint: notice?.text || "",
    isWarn: Boolean(notice?.isWarn)
  };
}

export function createQuickRestartController({
  getGameState = () => null,
  getGamePageInstance = () => null,
  getLabyrinthPanelInstance = () => null,
  getLatestEstimate = () => null,
  getAdviceState = () => "unavailable",
  getGameTravelTiming = () => null,
  isEnabled = () => true,
  onRender = null,
  timers = globalThis
} = {}) {
  let session = null;
  let pending = null;
  let notice = null;
  let pollTimerId = 0;
  let reenterTimerId = 0;
  let timeoutTimerId = 0;
  let noticeTimerId = 0;
  let wsWakeupTimerId = 0;
  let destroyed = false;

  const enabled = () => (typeof isEnabled === "function" ? Boolean(isEnabled()) : Boolean(isEnabled));

  function clearPending() {
    pending = null;
    if (pollTimerId) {
      timers.clearInterval(pollTimerId);
      pollTimerId = 0;
    }
    if (timeoutTimerId) {
      timers.clearTimeout(timeoutTimerId);
      timeoutTimerId = 0;
    }
  }

  function clearReenterTimer() {
    if (reenterTimerId) {
      timers.clearInterval(reenterTimerId);
      reenterTimerId = 0;
    }
  }

  function startReenterTimer() {
    clearReenterTimer();
    reenterTimerId = timers.setInterval(() => {
      if (destroyed || session?.phase !== "reentering") {
        clearReenterTimer();
        return;
      }
      if (!syncOnState()) onRender?.();
    }, REENTER_TICK_MS);
  }

  function clearNotice() {
    notice = null;
    if (noticeTimerId) {
      timers.clearTimeout(noticeTimerId);
      noticeTimerId = 0;
    }
  }

  function setNotice(text, isWarn = false, roomTitle = "") {
    clearNotice();
    if (!text) return;
    notice = { text, isWarn: Boolean(isWarn), roomTitle };
    noticeTimerId = timers.setTimeout(() => {
      noticeTimerId = 0;
      notice = null;
      onRender?.();
    }, NOTICE_TTL_MS);
  }

  function getHandlers() {
    const gamePage = getGamePageInstance();
    const panel = getLabyrinthPanelInstance();
    const cancel =
      typeof gamePage?.handleCancelCharacterAction === "function"
        ? (actionId) => gamePage.handleCancelCharacterAction(actionId)
        : typeof panel?.props?.cancelCharacterActionHandler === "function"
          ? (actionId) => panel.props.cancelCharacterActionHandler(actionId)
          : null;
    const start =
      typeof gamePage?.handleNewCharacterAction === "function"
        ? (...args) => gamePage.handleNewCharacterAction(...args)
        : typeof panel?.props?.newCharacterActionHandler === "function"
          ? (...args) => panel.props.newCharacterActionHandler(...args)
          : null;
    const promote =
      typeof gamePage?.handleMoveCharacterActionToFront === "function"
        ? (actionId) => gamePage.handleMoveCharacterActionToFront(actionId)
        : typeof panel?.props?.moveCharacterActionToFrontHandler === "function"
          ? (actionId) => panel.props.moveCharacterActionToFrontHandler(actionId)
          : null;
    return { cancel, start, promote };
  }

  function hasActiveSession() {
    return Boolean(pending || session || notice);
  }

  function notifyActionPacket() {
    if (destroyed || !hasActiveSession() || wsWakeupTimerId) return;
    wsWakeupTimerId = timers.setTimeout(() => {
      wsWakeupTimerId = 0;
      if (!destroyed && hasActiveSession()) syncOnState();
    }, 0);
  }

  function enterReenteringPhase(finished, state) {
    if (hasLiveRoomData(state)) {
      session = null;
      clearReenterTimer();
      return;
    }
    const expectedSeconds = Math.max(1, Number(getGameTravelTiming()?.restart) || 3);
    session = {
      phase: "reentering",
      runKey: finished.runKey,
      roomKey: finished.roomKey,
      roomTitle: finished.roomTitle,
      startedAtMs: Date.now(),
      expectedSeconds
    };
    startReenterTimer();
  }

  function syncOnState(stateOverride = null) {
    if (!pending && !session) return false;
    const state = stateOverride && typeof stateOverride === "object" ? stateOverride : getGameState();
    let changed = false;

    if (pending) {
      const activeExplore = getActiveExploreAction(state);
      const fingerprint = buildStateFingerprint(state);
      if (pending.stepKind === "stop") {
        if (!activeExplore && fingerprint !== pending.fingerprint) {
          const finished = pending;
          clearPending();
          clearReenterTimer();
          changed = true;
          const lab = state?.characterLabyrinth;
          const sameRun = isLabyrinthActive(lab) && (!finished.runKey || getFloorRunKey(lab) === finished.runKey);
          const targetRoom = sameRun ? getRoomAtKeyString(lab?.roomData, finished.roomKey) : null;
          if (!sameRun) {
            session = null;
          } else if (targetRoom?.isCleared === true) {
            session = null;
            setNotice("该房间已通关，无需重开", false, finished.roomTitle);
          } else {
            session = {
              phase: "await_start",
              totalSteps: finished.totalSteps || 2,
              runKey: finished.runKey,
              roomKey: finished.roomKey,
              roomTitle: finished.roomTitle,
              updatedAt: Date.now()
            };
            clearNotice();
          }
        }
      } else if (pending.stepKind === "enqueue") {
        const lab = state?.characterLabyrinth;
        const sameRun = isLabyrinthActive(lab) && (!pending.runKey || getFloorRunKey(lab) === pending.runKey);
        const targetRoom = sameRun ? getRoomAtKeyString(lab?.roomData, pending.roomKey) : null;
        const rawActions = Array.isArray(state?.characterActions) ? state.characterActions : [];
        const queuedAfterCancel = getQueuedExploreAction({ characterActions: rawActions.slice(1) }, 1);
        const queuedNow = getQueuedExploreAction(state, 1);
        if (!sameRun) {
          clearPending();
          clearReenterTimer();
          session = null;
          changed = true;
        } else if (targetRoom?.isCleared === true) {
          const finished = pending;
          clearPending();
          clearReenterTimer();
          session = null;
          setNotice("该房间已通关，无需重开", false, finished.roomTitle);
          changed = true;
        } else if (pending.fromPhase === "await_start") {
          if (activeExplore) {
            const finished = pending;
            clearPending();
            clearNotice();
            changed = true;
            enterReenteringPhase(finished, state);
          } else if (queuedNow && fingerprint !== pending.fingerprint) {
            const finished = pending;
            clearPending();
            clearNotice();
            session = {
              phase: "await_start",
              totalSteps: finished.totalSteps || session?.totalSteps || 2,
              runKey: finished.runKey,
              roomKey: finished.roomKey,
              roomTitle: finished.roomTitle,
              updatedAt: Date.now()
            };
            changed = true;
          }
        } else if (!activeExplore && fingerprint !== pending.fingerprint) {
          const finished = pending;
          clearPending();
          clearReenterTimer();
          session = {
            phase: "await_start",
            totalSteps: finished.totalSteps || 3,
            runKey: finished.runKey,
            roomKey: finished.roomKey,
            roomTitle: finished.roomTitle,
            updatedAt: Date.now()
          };
          clearNotice();
          changed = true;
        } else if (queuedAfterCancel && fingerprint !== pending.fingerprint) {
          const finished = pending;
          clearPending();
          clearNotice();
          session = {
            phase: "enqueued",
            totalSteps: finished.totalSteps || 3,
            runKey: finished.runKey,
            roomKey: finished.roomKey,
            roomTitle: finished.roomTitle,
            updatedAt: Date.now()
          };
          changed = true;
        }
      } else if (pending.stepKind === "start" || pending.stepKind === "promote") {
        if (activeExplore) {
          const finished = pending;
          clearPending();
          clearNotice();
          changed = true;
          enterReenteringPhase(finished, state);
        }
      }
    }

    if (!pending && session?.phase === "reentering") {
      const activeExplore = getActiveExploreAction(state);
      const lab = state?.characterLabyrinth;
      const sameRun = isLabyrinthActive(lab) && (!session.runKey || getFloorRunKey(lab) === session.runKey);
      const targetRoom = sameRun ? getRoomAtKeyString(lab?.roomData, session.roomKey) : null;
      const maxWaitMs = Math.max(((Number(session.expectedSeconds) || 3) + 5) * 1000, 8000);
      const expired = Date.now() - Number(session.startedAtMs || 0) > maxWaitMs;
      if (!sameRun || targetRoom?.isCleared === true || hasLiveRoomData(state) || expired) {
        session = null;
        clearReenterTimer();
        changed = true;
      } else if (!activeExplore) {
        session = {
          phase: "await_start",
          runKey: session.runKey,
          roomKey: session.roomKey,
          roomTitle: session.roomTitle,
          updatedAt: Date.now()
        };
        clearReenterTimer();
        changed = true;
      }
    }

    if (!pending && session?.phase === "enqueued") {
      const activeExplore = getActiveExploreAction(state);
      const lab = state?.characterLabyrinth;
      const sameRun = isLabyrinthActive(lab) && (!session.runKey || getFloorRunKey(lab) === session.runKey);
      const path = parseLabyrinthPathData(lab?.pathData);
      const headKey = pointToRoomKey(path[0]);
      const targetRoom = sameRun ? getRoomAtKeyString(lab?.roomData, session.roomKey) : null;
      const rawActions = Array.isArray(state?.characterActions) ? state.characterActions : [];
      const queuedAfterCancel = getQueuedExploreAction({ characterActions: rawActions.slice(1) }, 1);
      if (
        !sameRun ||
        !activeExplore ||
        !queuedAfterCancel ||
        targetRoom?.isCleared === true ||
        (session.roomKey && headKey && session.roomKey !== headKey)
      ) {
        session = null;
        changed = true;
      }
    }

    if (!pending && session?.phase === "await_start") {
      const activeExplore = getActiveExploreAction(state);
      const lab = state?.characterLabyrinth;
      const sameRun = isLabyrinthActive(lab) && (!session.runKey || getFloorRunKey(lab) === session.runKey);
      if (activeExplore || !sameRun) {
        session = null;
        clearNotice();
        changed = true;
      }
    }

    if (changed) onRender?.(state);
    return changed;
  }

  function getView(stateOverride = null, estimateOverride = undefined) {
    const state = stateOverride && typeof stateOverride === "object" ? stateOverride : getGameState();
    const estimate = estimateOverride === undefined ? getLatestEstimate() : estimateOverride;
    const adviceState = estimate ? getAdviceState(estimate) || "unavailable" : "unavailable";
    const handlers = getHandlers();
    return planQuickRestart(state, {
      enabled: enabled(),
      estimate,
      adviceState,
      session,
      pending,
      notice,
      canCancel: typeof handlers.cancel === "function",
      canStart: typeof handlers.start === "function",
      canPromote: typeof handlers.promote === "function",
      nowMs: Date.now()
    });
  }

  function cancel() {
    if (pending) return false;
    const had = Boolean(session || notice);
    session = null;
    clearReenterTimer();
    clearNotice();
    if (had) onRender?.();
    return had;
  }

  function trigger() {
    if (destroyed || pending || !enabled()) return false;
    const state = getGameState();
    syncOnState(state);
    const handlers = getHandlers();
    const estimate = getLatestEstimate();
    const adviceState = estimate ? getAdviceState(estimate) || "unavailable" : "unavailable";
    const plan = planQuickRestart(state, {
      enabled: enabled(),
      estimate,
      adviceState,
      session,
      pending,
      notice,
      canCancel: typeof handlers.cancel === "function",
      canStart: typeof handlers.start === "function",
      canPromote: typeof handlers.promote === "function",
      nowMs: Date.now()
    });
    if (!plan.nextStep) {
      onRender?.(state);
      return false;
    }

    const step = plan.nextStep;
    const fingerprint = buildStateFingerprint(state);
    clearNotice();
    pending = {
      stepKind: step.kind,
      fromPhase: session?.phase === "await_start" ? "await_start" : "in_room",
      totalSteps: step.totalSteps || plan.totalSteps || 2,
      actionableCount: plan.actionableCount,
      label: step.label,
      fingerprint,
      runKey: step.runKey || session?.runKey || "",
      roomKey: step.roomKey || session?.roomKey || "",
      roomTitle: plan.roomTitle || session?.roomTitle || "",
      sentAt: Date.now()
    };

    try {
      if (step.kind === "stop") {
        if (typeof handlers.cancel !== "function") throw new Error("当前页面暂不支持撤离操作");
        handlers.cancel(step.actionId);
      } else if (step.kind === "enqueue") {
        if (typeof handlers.start !== "function") throw new Error("当前页面暂不支持添加队列操作");
        handlers.start(EXPLORE_ACTION_HRID, 0, false, 0, "", "", 0, 0, 0, false);
      } else if (step.kind === "promote") {
        if (typeof handlers.promote !== "function") throw new Error("当前页面暂不支持置顶队列操作");
        handlers.promote(step.actionId);
      } else {
        if (typeof handlers.start !== "function") throw new Error("当前页面暂不支持重新开始操作");
        handlers.start(EXPLORE_ACTION_HRID, 0, false, 0, "", "", 0, 0, 0, true);
      }
    } catch (error) {
      const failedTitle = pending.roomTitle;
      clearPending();
      setNotice(error?.message || "发送重开操作失败，请重试。", true, failedTitle);
      onRender?.();
      return false;
    }

    if (syncOnState()) return true;

    onRender?.(state);
    const sentStepKind = pending.stepKind;
    const sentAt = pending.sentAt;
    pollTimerId = timers.setInterval(() => {
      if (!pending || destroyed) {
        clearPending();
        return;
      }
      syncOnState();
    }, POLL_INTERVAL_MS);
    timeoutTimerId = timers.setTimeout(() => {
      if (!pending || pending.stepKind !== sentStepKind || pending.sentAt !== sentAt) return;
      const failedLabel = pending.label;
      const failedTitle = pending.roomTitle;
      clearPending();
      setNotice(`操作未生效（${failedLabel}），请检查连接或队列后重试。`, true, failedTitle);
      onRender?.();
    }, ACTION_TIMEOUT_MS);
    return true;
  }

  function destroy() {
    destroyed = true;
    clearPending();
    clearReenterTimer();
    clearNotice();
    if (wsWakeupTimerId) {
      timers.clearTimeout(wsWakeupTimerId);
      wsWakeupTimerId = 0;
    }
    session = null;
  }

  return Object.freeze({
    hasActiveSession,
    notifyActionPacket,
    syncOnState,
    getView,
    cancel,
    trigger,
    destroy
  });
}
