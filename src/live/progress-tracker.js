// 迷宫房间实时进度与中局重开计算调度器（纯逻辑，视图渲染通过回调交给 ui/）：
// - 接入统一 wsBus（src/core/ws-bus.js），不再自建 WS 钩子或重复 JSON.parse；
// - 修复 labyrinth_updated 字段读取 bug（优先检查 msg.labyrinth，兼容 msg.characterLabyrinth），离开迷宫时准确关闭预过滤；
// - 删除无赋值的 combatSimTrialsRevision 与重复的 markLabyrinthTransitionPreserveTooltip；
// - 保留生活/强化房 WS 抖动宽限、3 种下轮结果前置缓存（失败/成功/双倍）、同次动作中段滞回、战斗 120ms 防抖 4000 场 WASM 续算。

import {
  AUTO_RECALC_DEBOUNCE_MS,
  BASE_ACTION_SECONDS,
  BASE_ENHANCING_ACTION_SECONDS,
  DEFAULT_COMBAT_SIM_SEED,
  DEFAULT_COMBAT_SIM_TRIALS,
  ETA_INFINITE_TEXT,
  LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES,
  LABYRINTH_COMBAT_ROOM_TYPE,
  LABYRINTH_SKILLING_ROOM_TYPE,
  RESTART_OPERATION_DELAY_SECONDS,
  ROOM_DURATION_SECONDS,
  t
} from "../core/config.js";
import {
  clamp01,
  finiteNumber,
  getRoomAt,
  hashString,
  normalizeChance,
  parseLabyrinthPathData,
  stableStringify,
  toRoomKey
} from "../core/utils.js";
import { buildMaxEnhancementByItem, getEffectiveSkillingProgressPerSuccess } from "../game/character-snapshot.js";
import { createCombatTracker, readLiveCombatHpSnapshot } from "./combat-tracker.js";

export const LIVE_COMBAT_STALE_MS = 3000;
export const LIVE_COMBAT_RESUME_TRIALS = 4000;
export const LIVE_COMBAT_RESUME_DEBOUNCE_MS = 120;
export const LIVE_COMBAT_RESUME_MIN_INTERVAL_MS = 850;
export const LIVE_COMBAT_RESUME_WARMUP_SECONDS = 6;
export const LIVE_COMBAT_RESUME_WARMUP_INTERVAL_MS = 1500;
export const LIVE_COMBAT_RESUME_MAX_AGE_MS = 3500;
export const SKILLING_WS_JITTER_GRACE_MAX_SECONDS = 1.25;
export const SKILLING_MID_ACTION_STAY_TOLERANCE_SECONDS = 1.45;

const LABYRINTH_EXPLORE_ACTION_HRID = "/actions/labyrinth/explore";
const LABYRINTH_MONSTER_HRID_SET = new Set(LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES.map((entry) => entry.monsterHrid));

function isExploringLabyrinth(state) {
  const firstAction = Array.isArray(state?.characterActions) ? state.characterActions[0] : null;
  return firstAction?.actionHrid === LABYRINTH_EXPLORE_ACTION_HRID;
}

function isInActiveLabyrinthChallenge(state) {
  if (!state || typeof state !== "object") return false;
  if (state.labyrinthRoomProgress) return true;
  if (Array.isArray(state.labyrinthBattleMonsters) && state.labyrinthBattleMonsters.length > 0) return true;
  return Boolean(state.characterLabyrinth && isExploringLabyrinth(state));
}

function isLabyrinthNewBattle(msg, state) {
  if (Array.isArray(msg?.labyrinthBattleMonsters) && msg.labyrinthBattleMonsters.length > 0) return true;
  if (Array.isArray(state?.labyrinthBattleMonsters) && state.labyrinthBattleMonsters.length > 0) return true;
  if (isExploringLabyrinth(state)) return true;
  const actions = Array.isArray(state?.characterActions) ? state.characterActions : null;
  if (actions && actions.length > 0) return false;
  if (!state?.characterLabyrinth || state.characterLabyrinth.isActive === false) return false;
  const monsters = Array.isArray(msg?.monsters) ? msg.monsters : [];
  if (monsters.length > 0) {
    return monsters.some((m) =>
      LABYRINTH_MONSTER_HRID_SET.has(String(m?.combatMonsterHrid || m?.monsterHrid || m?.hrid || ""))
    );
  }
  return false;
}

// ---------- 路径与房间基础工具 ----------

export function parseRoomKey(roomKey) {
  if (!roomKey) return null;
  const [xRaw, yRaw] = String(roomKey).split(",");
  const x = Number(xRaw);
  const y = Number(yRaw);
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
  return { x, y };
}

export function getCurrentPathRoomKey(state) {
  const labyrinth = state?.characterLabyrinth;
  if (!labyrinth) return "";
  const path = parseLabyrinthPathData(labyrinth.pathData);
  const point = path[0];
  if (!point) return "";
  const x = Number(point.x);
  const y = Number(point.y);
  return Number.isInteger(x) && Number.isInteger(y) ? toRoomKey(x, y) : "";
}

export function getRoomAtKey(state, roomKey) {
  const point = parseRoomKey(roomKey);
  if (!point) return null;
  return getRoomAt(state?.characterLabyrinth?.roomData, point.x, point.y);
}

export function isRoomChallengeRunning(state) {
  if (!state?.characterLabyrinth) return false;
  if (state.labyrinthRoomProgress) return true;
  return Array.isArray(state.labyrinthBattleMonsters) && state.labyrinthBattleMonsters.length > 0;
}

export function formatEtaText(expectedSeconds) {
  if (expectedSeconds === Infinity) return ETA_INFINITE_TEXT;
  if (!Number.isFinite(expectedSeconds)) return "--";
  const rounded = Math.max(0, Math.ceil(expectedSeconds));
  return rounded > 999 ? "999+" : `${rounded}s`;
}

export function getEffectiveRestartTiming(gameTravelTiming) {
  if (!gameTravelTiming || !(Number(gameTravelTiming.restart) > 0) || !(Number(gameTravelTiming.retry) >= 0)) {
    return null;
  }
  const initialTravel = Number(gameTravelTiming.restart);
  const operationDelay = Number(RESTART_OPERATION_DELAY_SECONDS) || 0;
  return {
    initialTravel,
    operationDelay,
    restart: initialTravel + operationDelay,
    retry: Number(gameTravelTiming.retry)
  };
}

export function buildLiveProgressToken(roomProgress) {
  if (!roomProgress || typeof roomProgress !== "object") return "";
  return JSON.stringify([
    roomProgress.targetLevel,
    roomProgress.currentEnhLevel,
    roomProgress.actionCounter,
    roomProgress.currentProgress,
    roomProgress.currentWorkValue,
    roomProgress.targetWorkValue,
    roomProgress.progressPerAction,
    roomProgress.successRate,
    roomProgress.doubleProgressChance,
    roomProgress.actionTimeMs,
    roomProgress.timeoutAt
  ]);
}

// 内置精确生活/强化单房通关率兜底（优先使用外部注入的 skillingMath）
function fallbackNonEnhancingClearChance(attempts, successChance, doubleChance, neededUnits) {
  if (!Number.isFinite(neededUnits) || neededUnits <= 0) return 1;
  if (!Number.isFinite(attempts) || attempts <= 0) return 0;
  const p = clamp01(successChance);
  const d = clamp01(doubleChance);
  if (p <= 0 || neededUnits > attempts * 2) return 0;
  const q0 = 1 - p;
  const q1 = p * (1 - d);
  const q2 = p * d;
  let cur = new Float64Array(neededUnits);
  let nxt = new Float64Array(neededUnits);
  cur[0] = 1;
  let cleared = 0;
  for (let step = 1; step <= attempts; step += 1) {
    const prevMax = Math.min(neededUnits - 1, (step - 1) * 2);
    nxt.fill(0);
    for (let u = 0; u <= prevMax; u += 1) {
      const prob = cur[u];
      if (prob <= 0) continue;
      if (q0 > 0) nxt[u] += prob * q0;
      if (u + 1 >= neededUnits) cleared += prob * (q1 + q2);
      else if (u + 2 >= neededUnits) {
        nxt[u + 1] += prob * q1;
        cleared += prob * q2;
      } else {
        nxt[u + 1] += prob * q1;
        nxt[u + 2] += prob * q2;
      }
    }
    const tmp = cur;
    cur = nxt;
    nxt = tmp;
  }
  return clamp01(cleared);
}

function fallbackEnhancingClearChance(attempts, successChance, doubleChance, targetLevel, startLevel) {
  const target = Math.max(0, Math.floor(finiteNumber(targetLevel, 0)));
  const start = Math.max(0, Math.floor(finiteNumber(startLevel, 0)));
  if (target <= 0 || start >= target) return 1;
  if (!Number.isFinite(attempts) || attempts <= 0) return 0;
  const p = clamp01(successChance);
  const d = clamp01(doubleChance);
  const q0 = 1 - p;
  const q1 = p * (1 - d);
  const q2 = p * d;
  let cur = new Float64Array(target);
  let nxt = new Float64Array(target);
  cur[Math.min(start, target - 1)] = 1;
  let cleared = 0;
  for (let step = 1; step <= attempts; step += 1) {
    nxt.fill(0);
    for (let lv = 0; lv < target; lv += 1) {
      const prob = cur[lv];
      if (prob <= 0) continue;
      nxt[lv > 0 ? lv - 1 : 0] += prob * q0;
      if (lv + 1 >= target) cleared += prob * (q1 + q2);
      else if (lv + 2 >= target) {
        nxt[lv + 1] += prob * q1;
        cleared += prob * q2;
      } else {
        nxt[lv + 1] += prob * q1;
        nxt[lv + 2] += prob * q2;
      }
    }
    const tmp = cur;
    cur = nxt;
    nxt = tmp;
  }
  return clamp01(cleared);
}

export function computeLiveSkillingClearChance(roomProgress, skillingMath = null) {
  if (!roomProgress || typeof roomProgress !== "object") return null;
  const isEnhancing = roomProgress.targetLevel !== null && roomProgress.targetLevel !== undefined;
  const successChance = normalizeChance(roomProgress.successRate);
  const doubleChance = normalizeChance(roomProgress.doubleProgressChance);
  const fallbackActionMs = (isEnhancing ? BASE_ENHANCING_ACTION_SECONDS : BASE_ACTION_SECONDS) * 1000;
  const actionTimeMs = Math.max(1, finiteNumber(roomProgress.actionTimeMs, fallbackActionMs));
  const totalAttempts = Math.max(0, Math.floor((ROOM_DURATION_SECONDS * 1000) / actionTimeMs + 1e-9));
  const actionCounter = Math.max(0, Math.floor(finiteNumber(roomProgress.actionCounter, 0)));
  const attemptsLeft = Math.max(0, totalAttempts - actionCounter);

  if (isEnhancing) {
    const targetLevel = Math.max(0, Math.floor(finiteNumber(roomProgress.targetLevel, 0)));
    if (targetLevel <= 0) return null;
    const currentLevel = Math.max(0, Math.floor(finiteNumber(roomProgress.currentEnhLevel, 0)));
    const clearChance =
      typeof skillingMath?.computeEnhancingClearStats === "function"
        ? clamp01(
            finiteNumber(
              skillingMath.computeEnhancingClearStats({
                attempts: attemptsLeft,
                successChance,
                doubleChance,
                targetLevel,
                startLevel: currentLevel
              })?.clearChance,
              0
            )
          )
        : fallbackEnhancingClearChance(attemptsLeft, successChance, doubleChance, targetLevel, currentLevel);
    return {
      isEnhancing: true,
      successChance,
      doubleChance,
      actionCounter,
      totalAttempts,
      attemptsLeft,
      targetLevel,
      currentLevel,
      clearChance
    };
  }

  const workPower = Math.max(0, finiteNumber(roomProgress.progressPerAction, 0));
  const progressPerSuccess = getEffectiveSkillingProgressPerSuccess(workPower);
  const targetWorkValue = Math.max(0, finiteNumber(roomProgress.targetWorkValue, 0));
  if (targetWorkValue <= 0) return null;
  let currentWorkValue = Math.max(0, finiteNumber(roomProgress.currentWorkValue, 0));
  if (currentWorkValue <= 0) {
    const progressRatio = clamp01(finiteNumber(roomProgress.currentProgress, 0));
    if (progressRatio > 0) currentWorkValue = targetWorkValue * progressRatio;
  }
  const remainingWorkValue = Math.max(0, targetWorkValue - currentWorkValue);
  const neededUnits = progressPerSuccess > 0 ? Math.ceil(remainingWorkValue / progressPerSuccess - 1e-9) : Infinity;
  const clearChance =
    typeof skillingMath?.computeNonEnhancingClearStats === "function"
      ? clamp01(
          finiteNumber(
            skillingMath.computeNonEnhancingClearStats({
              attempts: attemptsLeft,
              successChance,
              doubleChance,
              progressPerSuccess,
              targetProgress: remainingWorkValue
            })?.clearChance,
            0
          )
        )
      : fallbackNonEnhancingClearChance(attemptsLeft, successChance, doubleChance, neededUnits);

  return {
    isEnhancing: false,
    successChance,
    doubleChance,
    actionCounter,
    totalAttempts,
    attemptsLeft,
    targetWorkValue,
    currentWorkValue,
    workPower,
    progressPerSuccess,
    clearChance
  };
}

// ---------- 重开建议状态与展示文案格式化 ----------

export function getRestartAdviceState(estimate, restartAdviceEnabled = true) {
  if (estimate?.dataHealth === "stale") return "stale";
  if (estimate?.dataHealth === "mismatch") return "mismatch";
  if (!restartAdviceEnabled) return "unavailable";
  const r = estimate?.restart;
  if (!r) return "unavailable";
  if (r.decision === "done") return "done";
  if (r.decision === "ended" || r.decision === "unavailable") return "unavailable";
  if (estimate?.isCombat) {
    if (r.suppressedReason === "low_confidence") return "low-confidence";
    if (r.suppressedReason === "death_dominated") return "death-dominated";
    if (r.suppressedReason === "dryad_heal") return "dryad";
    if (r.decision === "warmup") return "warmup";
    return r.decision === "restart" ? "restart" : "continue";
  }
  const commitSaving = Number.isFinite(r.commitSaving) ? r.commitSaving : r.saving;
  return r.decision === "restart" && commitSaving > 2 ? "restart" : "continue";
}

function formatCombatPct(value) {
  return `${Math.round(clamp01(value) * 100)}%`;
}

function formatSkillingPct(value) {
  return `${(clamp01(value) * 100).toFixed(1)}%`;
}

export function formatFreshnessLabel(estimate) {
  if (estimate?.dataHealth === "mismatch") return "数据：不一致";
  if (estimate?.dataHealth === "stale") {
    const sec = Math.max(3, Math.floor(Number(estimate.staleSeconds) || 0));
    return `数据：已停更 ${sec}s`;
  }
  const sec = Number(estimate?.staleSeconds);
  if (!Number.isFinite(sec) || sec < 1) return "数据：新鲜";
  return `数据：${Math.floor(sec)}s 前`;
}

export function formatConfidenceLabel(estimate) {
  if (!estimate?.isCombat) return "置信：精确计算";
  if (estimate.dataHealth === "mismatch" || !Number.isFinite(estimate.clearChance)) return "置信：不可用";
  const trials = Math.floor(Number(estimate.trials ?? estimate.restart?.trials) || 0);
  if (estimate.engineMode === "wasm-resume") {
    const resumeTrials = Math.floor(Number(estimate.resumeTrials ?? estimate.restart?.resumeTrials) || 0);
    const trackTag = estimate.trackingCompleteness === "full" ? "开局全程追踪" : "中途接管";
    if (estimate.lowConfidence || estimate.restart?.lowConfidence) {
      return `WASM 续算 ${resumeTrials} 场（${trackTag}｜开局基线仅 ${trials} 场）`;
    }
    return `WASM 续算 ${resumeTrials} 场（${trackTag}｜开局 ${trials} 场）`;
  }
  if (estimate.lowConfidence || estimate.restart?.lowConfidence) {
    return trials > 0 ? `置信：低置信（${trials} 场）` : "置信：低置信";
  }
  if ((estimate.dominantFailure || estimate.restart?.dominantFailure) === "death") {
    return "置信：低置信（未计己方血量）";
  }
  if (estimate.isDryad || estimate.restart?.isDryad) {
    return "置信：低置信（树精回血）";
  }
  return trials > 0 ? `置信：常规（${trials} 场）` : "置信：常规";
}

export function buildCombatReasonText(estimate, adviceState, restartAdviceEnabled = true) {
  if (estimate.loading) return estimate.restartUnavailable || "正在补算本房开局模拟数据...";
  if (estimate.dataHealth === "mismatch" || estimate.dataHealth === "stale") {
    return estimate.restartUnavailable || "数据异常，已撤下重开建议";
  }
  if (!restartAdviceEnabled) return "已关闭实时重开建议，仅显示实时胜率";
  const r = estimate.restart;
  if (!r || r.decision === "unavailable" || r.decision === "ended") {
    return estimate.restartUnavailable || "重开建议需要完整、及时的战斗数据";
  }
  if (r.decision === "done") return "已击败怪物，等待游戏结算";
  if (adviceState === "low-confidence") {
    return estimate.restartUnavailable || "先验样本不足 200 场，低置信，仅显示胜率，不触发重开";
  }
  if (adviceState === "death-dominated") return "死亡主导房（未计己方血量），仅显示胜率，不触发重开";
  if (adviceState === "dryad") return "怪物会回血，估算偏差较大；仅在超时必败时提示重开";
  if (adviceState === "warmup") return "开局前 8 秒波动较大，暂不触发重开建议";

  const remSec = Number.isFinite(estimate.remainingSeconds) ? Math.ceil(estimate.remainingSeconds) : null;
  const needSec =
    Number.isFinite(r.expectedRemainingSeconds) && r.expectedRemainingSeconds < 999
      ? Math.round(r.expectedRemainingSeconds)
      : null;
  const pacePrefix =
    needSec !== null && remSec !== null
      ? `按当前进度还需约 ${needSec} 秒，剩余 ${remSec} 秒`
      : remSec !== null
        ? `本场剩余 ${remSec} 秒`
        : "";
  if (adviceState === "restart") {
    const dryadTag = r.isDryad && estimate.engineMode !== "wasm-resume" ? "超时必败（怪物会回血，估算偏差较大）；" : "";
    const saveSec = Math.max(0, Math.floor(r.saving || 0));
    return `${dryadTag}${pacePrefix ? `${pacePrefix}；` : ""}建议撤离后重新开始，省约 ${saveSec} 秒`;
  }
  if (r.confirming) {
    return `${pacePrefix ? `${pacePrefix}；` : ""}已达悲观门槛，等待连续 2 次（≥1 秒）确认`;
  }
  return pacePrefix ? `${pacePrefix}，继续本场更省时` : "继续本场更省时";
}

export function formatLiveEstimateText(estimate, { restartAdviceEnabled = true } = {}) {
  if (!estimate) return "";
  if (estimate.isCombat) {
    if (estimate.loading) return " 胜率计算中…";
    if (estimate.dataHealth === "mismatch") return " 状态不一致";
    if (!Number.isFinite(estimate.clearChance)) return "";
    const isWasmResume = estimate.engineMode === "wasm-resume";
    const curText = `${isWasmResume ? "实时" : "实时约"} ${formatCombatPct(estimate.clearChance)}`;
    const freshPart = Number.isFinite(estimate.freshChance) ? ` · 开局 ${formatCombatPct(estimate.freshChance)}` : "";
    if (!restartAdviceEnabled) return ` ${curText}${freshPart}`;
    const state = getRestartAdviceState(estimate, restartAdviceEnabled);
    const suffix = {
      restart: ` · 重开省 ${Math.max(0, Math.floor(estimate.restart?.saving || 0))}s`,
      continue: " · 继续本场",
      warmup: " · 观察中",
      "low-confidence": " · 低置信",
      "death-dominated": " · 未计己血",
      dryad: " · 怪物回血",
      stale: " · 数据停更",
      mismatch: " · 状态不一致",
      done: " · 已击败",
      unavailable: ""
    }[state];
    return ` ${curText}${freshPart}${suffix || ""}`;
  }

  const chanceText = (clamp01(estimate.clearChance) * 100).toFixed(1);
  const baseText = estimate.isEnhancing
    ? t("liveEnhFmt", {
        chance: chanceText,
        current: estimate.currentLevel,
        target: estimate.targetLevel,
        left: estimate.attemptsLeft
      })
    : t("liveBasicFmt", { chance: chanceText, left: estimate.attemptsLeft || 0 });
  const state = getRestartAdviceState(estimate, restartAdviceEnabled);
  const skillingSaving = Number.isFinite(estimate.restart?.commitSaving)
    ? estimate.restart.commitSaving
    : estimate.restart?.saving || 0;
  const suffix = {
    restart: ` · 重开省 ${Math.max(0, Math.floor(skillingSaving))}s`,
    continue: estimate.attemptsLeft === 0 ? " · 等待本场结束" : " · 继续本场",
    done: " · 已达目标",
    mismatch: " · 房间不一致",
    unavailable: ""
  }[state];
  return baseText + (suffix || "");
}

export function formatLiveEstimateTitle(estimate, { restartAdviceEnabled = true, effectiveTiming = null } = {}) {
  if (!estimate) return "";
  if (estimate.isCombat) {
    if (estimate.loading) return estimate.restartUnavailable || "正在补算本房开局模拟数据...";
    const isWasmResume = estimate.engineMode === "wasm-resume";
    const lines = [];
    if (Number.isFinite(estimate.clearChance)) {
      const cur = formatCombatPct(estimate.clearChance);
      const fresh = Number.isFinite(estimate.freshChance) ? ` | 开局模拟 ${formatCombatPct(estimate.freshChance)}` : "";
      const modeTag = isWasmResume
        ? `（WASM 续算 ${Math.floor(Number(estimate.resumeTrials) || 0)} 场）`
        : "（首帧近似兜底）";
      lines.push(`实时估算胜率 ${cur}${modeTag}${fresh}`);
    }
    const hpPct = `${Math.round(clamp01(estimate.remainingHpRatio) * 100)}%`;
    const playerPct = `${Math.round(clamp01(estimate.playerHpRatio) * 100)}%`;
    const mpPart = Number.isFinite(estimate.playerMpRatio)
      ? ` | 角色蓝量 ${Math.round(clamp01(estimate.playerMpRatio) * 100)}%`
      : "";
    const rem = Number.isFinite(estimate.remainingSeconds) ? `${Math.ceil(estimate.remainingSeconds)} 秒` : "--";
    lines.push(`怪物剩余血量 ${hpPct} | 角色血量 ${playerPct}${mpPart} | 剩余 ${rem}`);
    if (isWasmResume && Number.isFinite(estimate.deathRate) && Number.isFinite(estimate.timeoutRate)) {
      lines.push(
        `续算结果分布：通关 ${formatCombatPct(estimate.clearChance)} / 阵亡 ${formatCombatPct(estimate.deathRate)} / 超时 ${formatCombatPct(estimate.timeoutRate)}`
      );
    }
    const adviceState = getRestartAdviceState(estimate, restartAdviceEnabled);
    lines.push(buildCombatReasonText(estimate, adviceState, restartAdviceEnabled));
    const r = estimate.restart;
    if (
      restartAdviceEnabled &&
      r &&
      r.decision !== "done" &&
      r.decision !== "ended" &&
      r.decision !== "unavailable" &&
      Number.isFinite(r.continueSeconds) &&
      Number.isFinite(r.restartSeconds)
    ) {
      if (isWasmResume) {
        lines.push(
          `打完本场约 ${Math.round(r.commitSeconds)} 秒；撤离后重新开始约 ${Math.round(r.restartSeconds)} 秒。`
        );
      } else {
        const commitPart = Number.isFinite(r.commitSeconds) ? `；打完本场约 ${Math.round(r.commitSeconds)} 秒` : "";
        lines.push(
          `继续一步约 ${Math.round(r.continueSeconds)} 秒${commitPart}；撤离后重新开始约 ${Math.round(r.restartSeconds)} 秒。`
        );
      }
    }
    lines.push(`${formatConfidenceLabel(estimate)} | ${formatFreshnessLabel(estimate)}`);
    if (effectiveTiming) {
      lines.push(
        `重开耗时 ${effectiveTiming.restart} 秒（首次移动 ${effectiveTiming.initialTravel} 秒 + 操作延迟 ${effectiveTiming.operationDelay} 秒），自然重试 ${effectiveTiming.retry} 秒。`
      );
    }
    lines.push(
      isWasmResume
        ? "注：基于被动观测的血蓝/冷却/读条/增益/DoT/控制运行 WASM 中局续算；游戏 battle_updated 不推送被动叠层（狂暴/诅咒/虚弱）与完整增益表，相关叠层为被动推算，且未来随机判定仍有波动。"
        : "按本房完整模拟分布与当前血量/倒计时估算（首帧近似兜底，待 WASM 中局续算接管）。"
    );
    lines.push("仅以最短通关时间为目标，不会自动撤离或重新开始。");
    return lines.join("\n");
  }

  const baseParts = [
    t("liveSuccessFmt", { chance: (clamp01(estimate.successChance) * 100).toFixed(1) }),
    t("liveDoubleFmt", { chance: (clamp01(estimate.doubleChance) * 100).toFixed(1) }),
    t("liveActionsFmt", { current: estimate.actionCounter, total: estimate.totalAttempts })
  ];
  if (estimate.isEnhancing) {
    baseParts.push(t("liveEnhTitleFmt", { current: estimate.currentLevel, target: estimate.targetLevel }));
  } else {
    baseParts.push(
      t("liveProgressFmt", {
        current: Math.round(finiteNumber(estimate.currentWorkValue, 0)),
        target: Math.round(finiteNumber(estimate.targetWorkValue, 0))
      })
    );
  }
  const baseTitle = baseParts.join(" | ");
  if (!restartAdviceEnabled) return baseTitle;
  const r = estimate.restart;
  if (!r) return `${baseTitle}\n${estimate.restartUnavailable || "重开建议需要完整、及时的动作数据。"}`;
  if (r.decision === "done") return `${baseTitle}\n已达目标，等待游戏更新。`;
  const freshLine = Number.isFinite(r.freshChance)
    ? `\n实时胜率 ${formatSkillingPct(estimate.clearChance)} vs 开局胜率 ${formatSkillingPct(r.freshChance)}。`
    : "";
  const commitPart = Number.isFinite(r.commitSeconds) ? `；打完本场约 ${Math.round(r.commitSeconds)} 秒` : "";
  const timingLine = effectiveTiming
    ? `\n重开耗时 ${effectiveTiming.restart} 秒（首次移动 ${effectiveTiming.initialTravel} 秒 + 操作延迟 ${effectiveTiming.operationDelay} 秒），自然重试 ${effectiveTiming.retry} 秒。`
    : "";
  return (
    baseTitle +
    freshLine +
    `\n预计通关：继续一步约 ${Math.round(r.continueSeconds)} 秒${commitPart}；撤离后重新开始约 ${Math.round(r.restartSeconds)} 秒。` +
    "\n均包含后续重试；继续后仍可根据新进度决策。预计节省不超过 2 秒时，保留本场。" +
    timingLine +
    "\n仅以最短通关时间为目标，不会自动撤离或重新开始。"
  );
}

// ---------- 可计算房间快照与楼层签名 ----------

export function getLabyrinthDisplaySignature(state, identity = "") {
  const labyrinth = state?.characterLabyrinth;
  if (!labyrinth) return "";
  return hashString(
    stableStringify({
      identity: String(identity || ""),
      startedAt: String(labyrinth.startedAt || ""),
      currentFloor: Math.max(0, Math.floor(finiteNumber(labyrinth.currentFloor, 0)))
    })
  );
}

export function getCalculableRoomSnapshot(state) {
  const roomData = state?.characterLabyrinth?.roomData;
  if (!Array.isArray(roomData) || roomData.length === 0) {
    return { count: 0, signature: "", entries: [] };
  }
  const parts = [];
  for (let y = 0; y < roomData.length; y += 1) {
    const row = roomData[y];
    if (!Array.isArray(row)) continue;
    for (let x = 0; x < row.length; x += 1) {
      const room = row[x];
      if (!room || room.isCleared === true) continue;
      const roomType = String(room.roomType || "");
      if (roomType !== LABYRINTH_COMBAT_ROOM_TYPE && roomType !== LABYRINTH_SKILLING_ROOM_TYPE) continue;
      parts.push(
        `${x},${y}|${roomType}|${String(room?.monsterHrid || "")}|${String(room?.skillHrid || "")}|${Math.max(
          0,
          Math.floor(finiteNumber(room?.recommendedLevel, 0))
        )}`
      );
    }
  }
  parts.sort();
  return {
    count: parts.length,
    signature: parts.length > 0 ? hashString(parts.join("||")) : "",
    entries: parts
  };
}

function isValidLiveCombatBaselineStats(raw) {
  if (!raw || typeof raw !== "object") return false;
  const trials = Number(raw.trials ?? raw.completedTrials);
  const successes = Number(raw.successes);
  const totalSpentSeconds = Number(raw.totalSpentSeconds);
  return (
    Number.isFinite(trials) &&
    trials >= 1 &&
    Number.isFinite(successes) &&
    successes >= 0 &&
    successes <= trials + 1e-6 &&
    Number.isFinite(totalSpentSeconds) &&
    totalSpentSeconds > 0
  );
}

function buildSkillingPrecomputeKey(timeoutAt, isEnhancing, goal, success, doubleChance, actionTimeMs, timing) {
  return JSON.stringify([
    String(timeoutAt || ""),
    isEnhancing ? "enhancing" : "skilling",
    goal,
    success,
    doubleChance,
    actionTimeMs,
    timing ? timing.restart : null,
    timing ? timing.retry : null
  ]);
}

function annotateNextOutcomes(rawOutcomes) {
  if (!Array.isArray(rawOutcomes) || !rawOutcomes.length) return null;
  return rawOutcomes.map((outcome) => {
    const commitSaving = Number.isFinite(outcome.commitSaving) ? outcome.commitSaving : outcome.saving;
    const advice =
      outcome.decision === "done"
        ? "done"
        : outcome.decision === "restart" && commitSaving > 2
          ? "restart"
          : "continue";
    return { ...outcome, advice };
  });
}

function buildLiveResumeRequestKey(req) {
  const s = req.resumeState || {};
  const p = s.player || {};
  const m = s.monster || {};
  return JSON.stringify([
    req.battleId,
    req.roomKey,
    req.monsterHrid,
    req.roomLevel,
    req.curveKey || req.profileHash,
    Math.floor(finiteNumber(req.lastPacketLocalMs, 0) / 500),
    Math.round(m.currentHp ?? -1),
    Math.round(p.currentHp ?? -1),
    Math.round(p.currentMp ?? -1),
    p.action?.kind || "",
    p.action?.abilityHrid || "",
    m.action?.kind || "",
    m.action?.abilityHrid || "",
    p.stunRemainingSeconds > 0 ? 1 : 0,
    p.blindRemainingSeconds > 0 ? 1 : 0,
    p.silenceRemainingSeconds > 0 ? 1 : 0,
    m.stunRemainingSeconds > 0 ? 1 : 0,
    (p.buffs || []).length,
    (m.buffs || []).length,
    (s.dots || []).length
  ]);
}

// ---------- 实时进度控制器 ----------

export function createProgressTracker({
  wsBus = null,
  getGameState = () => null,
  getInitClientData = () => null,
  getIdentity = () => "",
  getInputRevision = () => 0,
  getGameTravelTiming = () => null,
  loadGameTravelTiming = null,
  isRestartAdviceEnabled = () => true,
  getCombatSimTrials = () => DEFAULT_COMBAT_SIM_TRIALS,
  isManualUpdateRunning = () => false,
  restartModel = null,
  combatWorkerPool = null,
  skillingMath = null,
  fingerprintTracker = null,
  curveLookup = null,
  resultsStore = null,
  getCurrentSkillingRoomContext = null,
  getCurrentCombatRoomContext = null,
  getCombatMonsterDisplayName = null,
  isCalculableRoom = (room) =>
    Boolean(room && (room.roomType === LABYRINTH_COMBAT_ROOM_TYPE || room.roomType === LABYRINTH_SKILLING_ROOM_TYPE)),
  onLiveUpdate = null,
  onLiveClear = null,
  onQuickRestartNotify = null,
  onRoomLogProgress = null,
  onAutoRecalcRooms = null,
  onRoomCleared = null,
  onTransition = null,
  timers = globalThis
} = {}) {
  const combatTracker = createCombatTracker();
  const combatGate = restartModel?.createRestartGate?.() || null;

  let destroyed = false;
  let liveLabyrinthContextActive = false;
  let inLiveCombat = false;
  let latestLiveEstimate = null;
  let lastLiveToken = "";
  let lastRoomProgressOverride = null;
  let lastCombatContext = null;
  let combatProfileCache = { key: "", profile: null };
  const combatPendingEnsureKeys = new Set();
  let combatRefreshTimerId = 0;

  const combatResume = {
    seq: 0,
    inFlight: false,
    debounceTimerId: 0,
    pendingRequest: null,
    lastSolvedKey: "",
    lastSolvedAtMs: 0,
    lastSolvedBattleElapsed: -1,
    result: null
  };

  const skillingHealth = {
    timeoutAt: "",
    actionCounter: -1,
    actionTimeMs: NaN,
    anchoredDeadlineMs: NaN,
    lastPacketLocalMs: NaN,
    wsAnchored: false
  };

  const skillingRestartLatch = { timeoutAt: "", actionCounter: -1, progressKey: "", active: false };
  let skillingPrecomputed = null;
  let skillingCurrentActionCache = null;
  let skillingModelCache = { key: "", model: null };

  // 自动重算与已通关房间清理状态
  let lastProgressRoomKey = "";
  let wasRoomChallengeRunning = false;
  let lastObservedPathRoomKey = "";
  let lastDisplaySignature = "";
  let autoRecalcArmed = false;
  let autoRecalcSignature = "";
  let lastCalculableEntries = new Set();
  const pendingAutoRecalcKeys = new Set();
  let autoRecalcTimerId = 0;
  let autoRecalcBaselineVersion = 0;
  let autoRecalcCache = null;
  let displaySigCache = { identity: "", startedAt: "", floor: NaN, sig: "" };

  const unsubscribers = [];

  const restartEnabled = () =>
    typeof isRestartAdviceEnabled === "function" ? Boolean(isRestartAdviceEnabled()) : Boolean(isRestartAdviceEnabled);

  const solveSkillingModel = (params) => {
    if (typeof restartModel?.solveSkilling === "function") return restartModel.solveSkilling(params);
    if (typeof restartModel?.solve === "function") return restartModel.solve(params);
    return null;
  };

  const runResumeSim = (payload) => {
    if (typeof combatWorkerPool?.runResume === "function") return combatWorkerPool.runResume(payload);
    if (typeof combatWorkerPool === "function") return combatWorkerPool(payload);
    return null;
  };

  function resetCombatResume() {
    combatResume.seq += 1;
    combatResume.inFlight = false;
    if (combatResume.debounceTimerId) {
      timers.clearTimeout(combatResume.debounceTimerId);
      combatResume.debounceTimerId = 0;
    }
    combatResume.pendingRequest = null;
    combatResume.lastSolvedKey = "";
    combatResume.lastSolvedAtMs = 0;
    combatResume.lastSolvedBattleElapsed = -1;
    combatResume.result = null;
  }

  function resetCombatGate(key = "") {
    if (combatGate && typeof restartModel?.resetRestartGate === "function") {
      restartModel.resetRestartGate(combatGate, key);
    }
  }

  function resetSkillingRestartLatch() {
    skillingRestartLatch.timeoutAt = "";
    skillingRestartLatch.actionCounter = -1;
    skillingRestartLatch.progressKey = "";
    skillingRestartLatch.active = false;
  }

  function clearSkillingPrecomputed() {
    skillingPrecomputed = null;
    skillingCurrentActionCache = null;
    skillingModelCache = { key: "", model: null };
  }

  function resetLiveRoomHealth() {
    liveLabyrinthContextActive = false;
    inLiveCombat = false;
    lastCombatContext = null;
    combatTracker.reset({ clearWsBattleId: true, clearClockOffset: true });
    resetCombatResume();
    resetCombatGate("");
    skillingHealth.timeoutAt = "";
    skillingHealth.actionCounter = -1;
    skillingHealth.actionTimeMs = NaN;
    skillingHealth.anchoredDeadlineMs = NaN;
    skillingHealth.lastPacketLocalMs = NaN;
    skillingHealth.wsAnchored = false;
    resetSkillingRestartLatch();
    clearSkillingPrecomputed();
  }

  function clearLiveDisplay() {
    lastLiveToken = "";
    latestLiveEstimate = null;
    lastRoomProgressOverride = null;
    resetCombatGate("");
    resetCombatResume();
    resetSkillingRestartLatch();
    clearSkillingPrecomputed();
    onLiveClear?.();
  }

  // ---------- 生活/强化 WS 时钟锚点与下轮前置缓存 ----------

  function recordLiveSkillingPacket(msg, nowMs = Date.now()) {
    if (!msg || typeof msg !== "object") return;
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    liveLabyrinthContextActive = true;
    inLiveCombat = false;
    const timeoutAt = String(msg.timeoutAt || "");
    const timeoutAtMs = Date.parse(timeoutAt);
    const isEnhancing = msg.targetLevel !== null && msg.targetLevel !== undefined;
    const fallbackActionMs = (isEnhancing ? BASE_ENHANCING_ACTION_SECONDS : BASE_ACTION_SECONDS) * 1000;
    const actionTimeMs = Math.max(1, finiteNumber(msg.actionTimeMs, fallbackActionMs));
    const actionCounter = Math.max(0, Math.floor(finiteNumber(msg.actionCounter, 0)));
    const expectedRemainingMs = Math.max(0, ROOM_DURATION_SECONDS * 1000 - actionCounter * actionTimeMs);
    const sameRun = Boolean(timeoutAt && skillingHealth.timeoutAt === timeoutAt);
    const counterChanged = !sameRun || actionCounter !== skillingHealth.actionCounter;
    const rawRemainingMs = Number.isFinite(timeoutAtMs) ? timeoutAtMs - now : NaN;
    const obviousClockSkew =
      Number.isFinite(rawRemainingMs) &&
      (rawRemainingMs > expectedRemainingMs + 200 || rawRemainingMs < expectedRemainingMs - actionTimeMs - 500);

    if (counterChanged && (sameRun || actionCounter === 0 || obviousClockSkew || !Number.isFinite(timeoutAtMs))) {
      const anchoredDeadlineMs = now + expectedRemainingMs;
      if (Number.isFinite(timeoutAtMs)) {
        combatTracker.setClockOffsetMs(anchoredDeadlineMs - timeoutAtMs);
      }
      skillingHealth.timeoutAt = timeoutAt;
      skillingHealth.actionCounter = actionCounter;
      skillingHealth.actionTimeMs = actionTimeMs;
      skillingHealth.anchoredDeadlineMs = anchoredDeadlineMs;
      skillingHealth.lastPacketLocalMs = now;
      skillingHealth.wsAnchored = true;
      return;
    }

    if (sameRun) {
      skillingHealth.lastPacketLocalMs = now;
      return;
    }

    const offset = combatTracker.getClockOffsetMs();
    skillingHealth.timeoutAt = timeoutAt;
    skillingHealth.actionCounter = actionCounter;
    skillingHealth.actionTimeMs = actionTimeMs;
    skillingHealth.anchoredDeadlineMs = Number.isFinite(timeoutAtMs)
      ? timeoutAtMs + (Number.isFinite(offset) ? offset : 0)
      : NaN;
    skillingHealth.lastPacketLocalMs = now;
    skillingHealth.wsAnchored = Number.isFinite(offset);
  }

  function getAnchoredSkillingRemainingSeconds(progress, nowMs = Date.now()) {
    if (!progress || typeof progress !== "object") return NaN;
    const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    const timeoutAt = String(progress.timeoutAt || "");
    if (timeoutAt && skillingHealth.timeoutAt === timeoutAt && Number.isFinite(skillingHealth.anchoredDeadlineMs)) {
      const progressCounter = Number(progress.actionCounter);
      if (
        Number.isInteger(progressCounter) &&
        Number.isInteger(skillingHealth.actionCounter) &&
        skillingHealth.actionCounter >= 0 &&
        progressCounter !== skillingHealth.actionCounter
      ) {
        const stepMs = Number(progress.actionTimeMs) || Number(skillingHealth.actionTimeMs);
        if (Number.isFinite(stepMs) && stepMs > 0) {
          return (
            (skillingHealth.anchoredDeadlineMs + (skillingHealth.actionCounter - progressCounter) * stepMs - now) / 1000
          );
        }
      }
      return (skillingHealth.anchoredDeadlineMs - now) / 1000;
    }
    const deadlineMs = Date.parse(timeoutAt);
    if (!Number.isFinite(deadlineMs)) return NaN;
    const offset = combatTracker.getClockOffsetMs();
    return (deadlineMs + (Number.isFinite(offset) ? offset : 0) - now) / 1000;
  }

  function tryBuildPrecomputedSkillingEstimate(progress) {
    const pre = skillingPrecomputed;
    if (!pre || !restartEnabled() || !progress || typeof progress !== "object") return null;
    if (!Number.isInteger(progress.actionCounter) || progress.actionCounter < 0) return null;
    const timing = getEffectiveRestartTiming(getGameTravelTiming());
    if (!timing) return null;
    const isEnhancing = progress.targetLevel !== null && progress.targetLevel !== undefined;
    const successChance = normalizeChance(progress.successRate);
    const doubleChance = normalizeChance(progress.doubleProgressChance);
    const fallbackActionMs = (isEnhancing ? BASE_ENHANCING_ACTION_SECONDS : BASE_ACTION_SECONDS) * 1000;
    const actionTimeMs = Math.max(1, finiteNumber(progress.actionTimeMs, fallbackActionMs));
    const totalAttempts = Math.max(0, Math.floor((ROOM_DURATION_SECONDS * 1000) / actionTimeMs + 1e-9));
    const actionCounter = progress.actionCounter;
    const attemptsLeft = Math.max(0, totalAttempts - actionCounter);
    if (attemptsLeft !== pre.attemptsLeft) return null;

    if (isEnhancing) {
      if (!Number.isInteger(progress.targetLevel) || !Number.isInteger(progress.currentEnhLevel)) return null;
      const targetLevel = progress.targetLevel;
      const currentLevel = progress.currentEnhLevel;
      if (targetLevel <= 0 || currentLevel < 0) return null;
      const key = buildSkillingPrecomputeKey(
        progress.timeoutAt,
        true,
        targetLevel,
        successChance,
        doubleChance,
        actionTimeMs,
        timing
      );
      if (key !== pre.key) return null;
      const hit = pre.byX.get(currentLevel);
      if (!hit) return null;
      return {
        isEnhancing: true,
        successChance,
        doubleChance,
        actionCounter,
        totalAttempts,
        attemptsLeft,
        targetLevel,
        currentLevel,
        clearChance: clamp01(hit.chance),
        precomputedHit: true,
        _precomputed: { pre, hit }
      };
    }

    const workPower = Math.max(0, finiteNumber(progress.progressPerAction, 0));
    const progressPerSuccess = getEffectiveSkillingProgressPerSuccess(workPower);
    const targetWorkValue = Math.max(0, finiteNumber(progress.targetWorkValue, 0));
    if (!(targetWorkValue > 0) || !(progressPerSuccess > 0)) return null;
    let currentWorkValue = Math.max(0, finiteNumber(progress.currentWorkValue, 0));
    if (currentWorkValue <= 0) {
      const progressRatio = clamp01(finiteNumber(progress.currentProgress, 0));
      if (progressRatio > 0) currentWorkValue = targetWorkValue * progressRatio;
    }
    const goal = Math.ceil(targetWorkValue / progressPerSuccess - 1e-9);
    const x = Math.round(currentWorkValue / progressPerSuccess);
    if (x < 0 || x > goal || Math.abs(x * progressPerSuccess - currentWorkValue) > 1e-5) return null;
    const key = buildSkillingPrecomputeKey(
      progress.timeoutAt,
      false,
      goal,
      successChance,
      doubleChance,
      actionTimeMs,
      timing
    );
    if (key !== pre.key) return null;
    const hit = pre.byX.get(x);
    if (!hit) return null;
    return {
      isEnhancing: false,
      successChance,
      doubleChance,
      actionCounter,
      totalAttempts,
      attemptsLeft,
      targetWorkValue,
      currentWorkValue,
      workPower,
      progressPerSuccess,
      clearChance: clamp01(hit.chance),
      precomputedHit: true,
      _precomputed: { pre, hit }
    };
  }

  function evaluateSkillingRestart(progress, estimate, nowMs = Date.now()) {
    if (!progress || !estimate) return null;
    const unavailable = (message) => {
      estimate.restartUnavailable = message;
      return null;
    };
    const timing = getEffectiveRestartTiming(getGameTravelTiming());
    if (!timing) return unavailable("正在等待游戏移动耗时，暂不建议撤离重开");
    const interval = Number(progress.actionTimeMs) / 1000;
    const counter = progress.actionCounter;
    const isFiniteField = (v) => v !== null && v !== undefined && v !== "" && Number.isFinite(Number(v));
    if (!(interval > 0) || !Number.isInteger(counter) || counter < 0 || counter > estimate.totalAttempts) {
      return unavailable("动作次数不完整，等待下一次进度更新");
    }
    const fields = estimate.isEnhancing
      ? [progress.targetLevel, progress.currentEnhLevel]
      : [progress.targetWorkValue, progress.progressPerAction, progress.currentWorkValue ?? progress.currentProgress];
    if (
      !fields.every(isFiniteField) ||
      fields.some((v) => Number(v) < 0) ||
      (estimate.isEnhancing && ![progress.targetLevel, progress.currentEnhLevel].every(Number.isInteger))
    ) {
      return unavailable("房间进度不完整，等待下一次进度更新");
    }
    const remaining = getAnchoredSkillingRemainingSeconds(progress, nowMs);
    if (!Number.isFinite(remaining)) return unavailable("缺少有效倒计时，暂不建议撤离重开");

    const goal = estimate.isEnhancing
      ? estimate.targetLevel
      : Math.ceil(estimate.targetWorkValue / estimate.progressPerSuccess - 1e-9);
    const timeoutAt = String(progress.timeoutAt || "");
    const modelKey = buildSkillingPrecomputeKey(
      timeoutAt,
      estimate.isEnhancing,
      goal,
      estimate.successChance,
      estimate.doubleChance,
      Math.max(1, finiteNumber(progress.actionTimeMs, interval * 1000)),
      timing
    );
    const preEntry = estimate._precomputed || null;
    delete estimate._precomputed;
    const cachedAction = estimate._cachedAction || null;
    delete estimate._cachedAction;

    let model = cachedAction?.model || preEntry?.pre?.model || null;
    if (!model && skillingModelCache.key === modelKey && skillingModelCache.model) {
      model = skillingModelCache.model;
    }
    if (!model) {
      model = solveSkillingModel({
        kind: estimate.isEnhancing ? "enhancing" : "skilling",
        goal,
        success: estimate.successChance,
        double: estimate.doubleChance,
        interval,
        duration: ROOM_DURATION_SECONDS,
        restart: timing.restart,
        retry: timing.retry
      });
      if (model) skillingModelCache = { key: modelKey, model };
    } else if (skillingModelCache.key !== modelKey) {
      skillingModelCache = { key: modelKey, model };
    }
    if (!model) return unavailable("当前参数无法可靠估算重开收益");

    const x = estimate.isEnhancing
      ? estimate.currentLevel
      : Math.round(estimate.currentWorkValue / estimate.progressPerSuccess);
    if (!estimate.isEnhancing && Math.abs(x * estimate.progressPerSuccess - estimate.currentWorkValue) > 1e-5) {
      return unavailable("进度与每次行动收益不一致，暂不建议撤离重开");
    }

    const ideal = estimate.attemptsLeft * interval + model.tail;
    const wsMatched = Boolean(
      skillingHealth.wsAnchored &&
      timeoutAt &&
      skillingHealth.timeoutAt === timeoutAt &&
      skillingHealth.actionCounter === counter
    );
    const jitterGrace =
      wsMatched && estimate.attemptsLeft > 0 ? Math.min(SKILLING_WS_JITTER_GRACE_MAX_SECONDS, interval * 0.45) : 0;
    const wait = estimate.attemptsLeft === 0 ? remaining : remaining - ideal + interval;
    if (remaining <= 0 || remaining > ideal + 0.25 || wait <= -jitterGrace || (!jitterGrace && wait <= 0)) {
      resetSkillingRestartLatch();
      return unavailable("正在等待新的动作结果，暂不建议撤离重开");
    }

    const defaultWait = estimate.attemptsLeft ? interval : model.tail;
    const clampedWait = Math.max(0, Math.min(wait, defaultWait));
    const clampedX = Math.min(goal, x);
    const useDirectPrecomputed = Boolean(preEntry?.hit && Math.abs(clampedWait - defaultWait) <= 0.05);
    const evaluated = useDirectPrecomputed
      ? preEntry.hit
      : model.evaluate(estimate.attemptsLeft, clampedX, clampedWait);
    if (!evaluated) return null;

    // 复用同次动作缓存的 nextOutcomes，避免每秒心跳重复跑 previewNext 和重建预计算表
    let nextOutcomes;
    if (cachedAction && cachedAction.modelKey === modelKey && cachedAction.clampedX === clampedX) {
      nextOutcomes = cachedAction.nextOutcomes;
    } else {
      nextOutcomes = annotateNextOutcomes(model.previewNext?.(estimate.attemptsLeft, clampedX));
      if (nextOutcomes) {
        const byX = new Map();
        for (const outcome of nextOutcomes) {
          if (!byX.has(outcome.nextX)) byX.set(outcome.nextX, outcome);
        }
        skillingPrecomputed = {
          key: modelKey,
          attemptsLeft: estimate.attemptsLeft - 1,
          model,
          byX
        };
      } else {
        skillingPrecomputed = null;
      }
      const { precomputedHit: _ignoredPreHit, ...baseEstimateSnapshot } = estimate;
      void _ignoredPreHit;
      skillingCurrentActionCache = {
        timeoutAt,
        actionCounter: counter,
        isEnhancing: estimate.isEnhancing,
        successRate: progress.successRate,
        doubleProgressChance: progress.doubleProgressChance,
        actionTimeMs: progress.actionTimeMs,
        progressPerAction: estimate.isEnhancing ? undefined : progress.progressPerAction,
        targetValue: estimate.isEnhancing ? progress.targetLevel : progress.targetWorkValue,
        currentValue: estimate.isEnhancing
          ? progress.currentEnhLevel
          : (progress.currentWorkValue ?? progress.currentProgress),
        restartEnabled: true,
        timingRestart: timing.restart,
        timingRetry: timing.retry,
        modelKey,
        clampedX,
        baseEstimate: baseEstimateSnapshot,
        model,
        nextOutcomes
      };
    }

    const progressKey = estimate.isEnhancing
      ? `enh:${estimate.currentLevel}/${estimate.targetLevel}`
      : `work:${Math.round(estimate.currentWorkValue)}/${Math.round(estimate.targetWorkValue)}`;
    const sameActionStep = Boolean(
      timeoutAt &&
      skillingRestartLatch.timeoutAt === timeoutAt &&
      skillingRestartLatch.actionCounter === counter &&
      skillingRestartLatch.progressKey === progressKey
    );
    const commitSaving = Number.isFinite(evaluated.commitSaving) ? evaluated.commitSaving : evaluated.saving;
    let decision = evaluated.decision;
    let latched = false;
    if (decision === "done") {
      resetSkillingRestartLatch();
    } else if (decision === "restart" && commitSaving > 2) {
      if (timeoutAt && estimate.attemptsLeft > 0) {
        skillingRestartLatch.timeoutAt = timeoutAt;
        skillingRestartLatch.actionCounter = counter;
        skillingRestartLatch.progressKey = progressKey;
        skillingRestartLatch.active = true;
      }
    } else if (
      sameActionStep &&
      skillingRestartLatch.active &&
      estimate.attemptsLeft > 0 &&
      commitSaving > 2 &&
      evaluated.saving >= -SKILLING_MID_ACTION_STAY_TOLERANCE_SECONDS
    ) {
      decision = "restart";
      latched = true;
    } else {
      resetSkillingRestartLatch();
    }

    return {
      ...evaluated,
      decision,
      latched,
      precomputedHit: useDirectPrecomputed,
      nextOutcomes,
      freshChance: clamp01(model.probability?.[model.count]?.[0] ?? 0)
    };
  }

  function tryMatchCurrentActionSkillingCache(progress, isAdviceOn) {
    const c = skillingCurrentActionCache;
    if (!c || c.restartEnabled !== isAdviceOn) return null;
    const isEnhancing = progress.targetLevel !== null && progress.targetLevel !== undefined;
    if (
      c.isEnhancing !== isEnhancing ||
      c.timeoutAt !== String(progress.timeoutAt || "") ||
      c.actionCounter !== progress.actionCounter ||
      c.successRate !== progress.successRate ||
      c.doubleProgressChance !== progress.doubleProgressChance ||
      c.actionTimeMs !== progress.actionTimeMs
    ) {
      return null;
    }
    const targetValue = isEnhancing ? progress.targetLevel : progress.targetWorkValue;
    const currentValue = isEnhancing
      ? progress.currentEnhLevel
      : (progress.currentWorkValue ?? progress.currentProgress);
    if (c.targetValue !== targetValue || c.currentValue !== currentValue) return null;
    if (!isEnhancing && c.progressPerAction !== progress.progressPerAction) return null;
    if (isAdviceOn) {
      const timing = getEffectiveRestartTiming(getGameTravelTiming());
      if (!timing || c.timingRestart !== timing.restart || c.timingRetry !== timing.retry) return null;
    }
    return { ...c.baseEstimate, _cachedAction: c };
  }

  function computeLiveSkillingEstimate(progress, nowMs = Date.now()) {
    const interval = Number(progress?.actionTimeMs);
    if (
      !(interval >= 100) ||
      !Number.isFinite(interval) ||
      [progress?.successRate, progress?.doubleProgressChance].some(
        (v) => v === null || v === undefined || v === "" || !Number.isFinite(Number(v))
      )
    ) {
      return null;
    }
    const isAdviceOn = restartEnabled();
    const estimate =
      tryMatchCurrentActionSkillingCache(progress, isAdviceOn) ||
      tryBuildPrecomputedSkillingEstimate(progress) ||
      computeLiveSkillingClearChance(progress, skillingMath);
    if (!estimate) return null;
    if (!estimate.isEnhancing) {
      estimate.progressPerSuccess = getEffectiveSkillingProgressPerSuccess(progress.progressPerAction);
    }
    if (isAdviceOn) {
      estimate.restart = evaluateSkillingRestart(progress, estimate, nowMs);
      if (estimate.restart && Number.isFinite(estimate.restart.freshChance)) {
        estimate.freshChance = estimate.restart.freshChance;
      }
    } else if (!estimate._cachedAction) {
      const isEnhancing = estimate.isEnhancing;
      skillingCurrentActionCache = {
        timeoutAt: String(progress.timeoutAt || ""),
        actionCounter: progress.actionCounter,
        isEnhancing,
        successRate: progress.successRate,
        doubleProgressChance: progress.doubleProgressChance,
        actionTimeMs: progress.actionTimeMs,
        progressPerAction: isEnhancing ? undefined : progress.progressPerAction,
        targetValue: isEnhancing ? progress.targetLevel : progress.targetWorkValue,
        currentValue: isEnhancing ? progress.currentEnhLevel : (progress.currentWorkValue ?? progress.currentProgress),
        restartEnabled: false,
        timingRestart: null,
        timingRetry: null,
        modelKey: "",
        clampedX: -1,
        baseEstimate: { ...estimate },
        model: null,
        nextOutcomes: null
      };
    } else {
      delete estimate._cachedAction;
    }
    return estimate;
  }

  // ---------- 战斗基线与 120ms 防抖 4000 场 WASM 续算 ----------

  function resolveLiveCombatBaseline(state, room, roomKey) {
    if (!state || !room || room.roomType !== LABYRINTH_COMBAT_ROOM_TYPE || !room.monsterHrid) {
      return { stats: null, loading: false, profile: null };
    }
    const roomLevel = Math.max(1, Math.floor(finiteNumber(room.recommendedLevel, 0)));
    const minPriorTrials = restartModel?.MIN_PRIOR_TRIALS || 200;
    const userTrials = Math.max(1, Math.floor(finiteNumber(getCombatSimTrials(), DEFAULT_COMBAT_SIM_TRIALS)));
    const lookupMinTrials = Math.min(minPriorTrials, userTrials);
    const initClientData = getInitClientData();

    let profile = null;
    if (initClientData && typeof fingerprintTracker?.extractCombatProfile === "function") {
      const cacheKey = `${getIdentity() || ""}|${room.monsterHrid}|${getInputRevision() || 0}`;
      if (combatProfileCache.key === cacheKey) {
        profile = combatProfileCache.profile;
      } else {
        try {
          const maxEnhancementByItem = buildMaxEnhancementByItem(state);
          profile =
            fingerprintTracker.extractCombatProfile(state, initClientData, room.monsterHrid, maxEnhancementByItem) ||
            null;
        } catch {
          profile = null;
        }
        combatProfileCache = { key: cacheKey, profile };
      }
      if (profile && typeof curveLookup?.lookupCombatLevelSync === "function") {
        const curveStats = curveLookup.lookupCombatLevelSync(profile, roomLevel, lookupMinTrials);
        if (isValidLiveCombatBaselineStats(curveStats)) {
          return { stats: curveStats, loading: false, source: "curve", profile };
        }
      }
    }

    resultsStore?.syncRoomResultScope?.(state);
    const saved = resultsStore?.getSavedRoomResult?.(state, roomKey);
    const savedBaseline = saved?.combatPreview?.liveCombatBaseline;
    const savedMonster = String(saved?.combatPreview?.monsterHrid || "");
    if (isValidLiveCombatBaselineStats(savedBaseline) && (!savedMonster || savedMonster === room.monsterHrid)) {
      return { stats: savedBaseline, loading: false, source: "saved", profile };
    }

    if (profile && typeof curveLookup?.ensureCombatLevelStats === "function") {
      const pendingKey = `${profile.profileHash}|${roomLevel}`;
      if (!combatPendingEnsureKeys.has(pendingKey)) {
        combatPendingEnsureKeys.add(pendingKey);
        const targetTrials = Math.max(minPriorTrials, DEFAULT_COMBAT_SIM_TRIALS, userTrials);
        Promise.resolve(curveLookup.ensureCombatLevelStats(profile, roomLevel, { targetTrials, priority: 1 }))
          .then(() => {
            if (destroyed) return;
            lastLiveToken = "";
            refresh(getGameState());
          })
          .catch(() => {
            /* Worker 取消或瞬态异常时保持实时面板可用 */
          })
          .finally(() => {
            combatPendingEnsureKeys.delete(pendingKey);
          });
      }
      return { stats: null, loading: true, profile };
    }

    return { stats: null, loading: false, profile };
  }

  function isCurrentResumeRequest(req, nowMs = Date.now()) {
    if (!req || destroyed || !liveLabyrinthContextActive || !inLiveCombat) return false;
    if (nowMs - finiteNumber(req.capturedAtMs, nowMs) > LIVE_COMBAT_RESUME_MAX_AGE_MS) return false;
    if (req.inputRevision !== undefined && req.inputRevision !== getInputRevision()) return false;
    const liveState = getGameState();
    if (!liveState?.characterLabyrinth) return false;
    const liveBattleId =
      liveState.battleId !== null && liveState.battleId !== undefined ? String(liveState.battleId) : "";
    if (liveBattleId && req.battleId && liveBattleId !== req.battleId) return false;
    const liveRoomKey = getCurrentPathRoomKey(liveState);
    if (liveRoomKey && req.roomKey && liveRoomKey !== req.roomKey) return false;
    return true;
  }

  function executeCombatResumeRequest(req) {
    if (destroyed || !combatWorkerPool) return;
    if (!isCurrentResumeRequest(req, Date.now())) return;
    const runSeq = ++combatResume.seq;
    combatResume.inFlight = true;
    combatResume.lastSolvedKey = req.key;
    combatResume.lastSolvedBattleElapsed = finiteNumber(req.resumeState?.elapsedSeconds, -1);
    Promise.resolve(
      runResumeSim({
        playerDto: req.playerDto,
        monsterHrid: req.monsterHrid,
        mazeDifficulty: req.roomLevel,
        mazeCrateItemHrids: req.mazeCrateItemHrids,
        trials: LIVE_COMBAT_RESUME_TRIALS,
        seed: DEFAULT_COMBAT_SIM_SEED,
        priority: 0,
        resumeState: req.resumeState
      })
    )
      .then((stats) => {
        if (destroyed || combatResume.seq !== runSeq) return;
        combatResume.inFlight = false;
        combatResume.lastSolvedAtMs = Date.now();
        if (!stats || !isCurrentResumeRequest(req, combatResume.lastSolvedAtMs)) return;
        combatResume.result = {
          seq: runSeq,
          battleId: req.battleId,
          roomKey: req.roomKey,
          monsterHrid: req.monsterHrid,
          roomLevel: req.roomLevel,
          profileHash: req.profileHash,
          capturedAtMs: finiteNumber(req.capturedAtMs, combatResume.lastSolvedAtMs),
          solvedAtMs: combatResume.lastSolvedAtMs,
          trackingCompleteness: req.resumeState?.trackingCompleteness || "partial",
          stats
        };
        lastLiveToken = "";
        refresh(getGameState(), null, { skipResumeSchedule: true });
      })
      .catch(() => {
        if (combatResume.seq === runSeq) {
          combatResume.inFlight = false;
          combatResume.lastSolvedAtMs = Date.now();
        }
        /* 保持实时战斗监控可用 */
      })
      .finally(() => {
        if (combatResume.seq !== runSeq) return;
        combatResume.inFlight = false;
        if (!destroyed && combatResume.pendingRequest) {
          const next = combatResume.pendingRequest;
          combatResume.pendingRequest = null;
          scheduleCombatResumeSolve(next, Date.now());
        }
      });
  }

  function scheduleCombatResumeSolve(req, nowMs = Date.now()) {
    if (destroyed || !combatWorkerPool) return;
    const key = buildLiveResumeRequestKey(req);
    const fullReq = { ...req, key };
    if (combatResume.inFlight) {
      combatResume.pendingRequest = fullReq;
      return;
    }

    const hasExistingForBattle = Boolean(
      combatResume.result &&
      combatResume.result.battleId === req.battleId &&
      combatResume.result.roomKey === req.roomKey &&
      combatResume.result.monsterHrid === req.monsterHrid
    );
    const elapsedInBattle = finiteNumber(req.resumeState?.elapsedSeconds, 0);
    const minIntervalMs =
      hasExistingForBattle && elapsedInBattle < LIVE_COMBAT_RESUME_WARMUP_SECONDS
        ? LIVE_COMBAT_RESUME_WARMUP_INTERVAL_MS
        : LIVE_COMBAT_RESUME_MIN_INTERVAL_MS;
    const sinceLastSolve =
      combatResume.lastSolvedAtMs > 0 ? Math.max(0, nowMs - combatResume.lastSolvedAtMs) : Infinity;
    const battleAdvancedMs =
      hasExistingForBattle && combatResume.lastSolvedBattleElapsed >= 0
        ? Math.max(0, (elapsedInBattle - combatResume.lastSolvedBattleElapsed) * 1000)
        : Infinity;
    const effectiveGapMs = Math.max(sinceLastSolve, battleAdvancedMs);

    if (key === combatResume.lastSolvedKey && effectiveGapMs < minIntervalMs) return;

    if (!hasExistingForBattle || combatResume.lastSolvedAtMs === 0 || effectiveGapMs >= minIntervalMs) {
      if (combatResume.debounceTimerId) {
        timers.clearTimeout(combatResume.debounceTimerId);
        combatResume.debounceTimerId = 0;
      }
      combatResume.pendingRequest = null;
      executeCombatResumeRequest(fullReq);
      return;
    }

    combatResume.pendingRequest = fullReq;
    if (combatResume.debounceTimerId) return;
    const delayMs = Math.max(LIVE_COMBAT_RESUME_DEBOUNCE_MS, minIntervalMs - effectiveGapMs);
    combatResume.debounceTimerId = timers.setTimeout(() => {
      combatResume.debounceTimerId = 0;
      if (destroyed || combatResume.inFlight || !combatResume.pendingRequest) return;
      const next = combatResume.pendingRequest;
      combatResume.pendingRequest = null;
      executeCombatResumeRequest(next);
    }, delayMs);
  }

  function computeLiveCombatEstimate(state, nowMs = Date.now(), options = {}) {
    if (!state?.characterLabyrinth) return null;
    const hp = readLiveCombatHpSnapshot(state);
    if (!hp) return null;
    const roomKey = getCurrentPathRoomKey(state);
    const room = roomKey ? getRoomAtKey(state, roomKey) : null;
    const combatContext = getCurrentCombatRoomContext?.(state) || null;
    const roomMonsterHrid = room?.roomType === LABYRINTH_COMBAT_ROOM_TYPE ? String(room.monsterHrid || "") : "";
    const battleMonsterHrid = String(hp.monsterHrid || "");
    const stateBattleId = state.battleId !== null && state.battleId !== undefined ? String(state.battleId) : "";
    const initClientData = getInitClientData();
    const roomName =
      combatContext?.skillName ||
      (roomMonsterHrid ? getCombatMonsterDisplayName?.(roomMonsterHrid, initClientData) : "") ||
      t("roomLogModeCombat");
    const roomLevel =
      combatContext?.recommendedLevel || Math.max(0, Math.floor(finiteNumber(room?.recommendedLevel, 0)));
    const isDryad = Boolean(restartModel?.isDryadMonsterHrid?.(roomMonsterHrid || battleMonsterHrid));

    const baseline = resolveLiveCombatBaseline(state, room, roomKey);
    const profile = baseline.profile || null;
    if (profile?.playerDto) {
      lastCombatContext = {
        roomKey,
        roomLevel,
        playerDto: profile.playerDto,
        characterId: state?.character?.id ?? null
      };
    }

    if (combatTracker.state.lastWsBattleId && stateBattleId && combatTracker.state.lastWsBattleId !== stateBattleId) {
      resetCombatGate("");
      return {
        mode: "combat",
        isCombat: true,
        roomKey,
        roomName,
        roomLevel,
        monsterHrid: roomMonsterHrid,
        battleMonsterHrid,
        battleId: stateBattleId,
        isDryad,
        remainingHpRatio: hp.remainingHpRatio,
        playerHpRatio: hp.playerHpRatio,
        playerMpRatio: hp.playerMpRatio,
        monsterCurrentHp: hp.monsterCurrentHp,
        monsterMaxHp: hp.monsterMaxHp,
        elapsedSeconds: 0,
        remainingSeconds: NaN,
        staleSeconds: 0,
        wsAnchored: false,
        loading: false,
        dataHealth: "mismatch",
        confidenceLevel: "unavailable",
        clearChance: null,
        freshChance: null,
        restart: null,
        restartUnavailable: "战斗编号与实时数据包不一致，等待状态同步"
      };
    }

    const synced = combatTracker.syncFromGameState(state, nowMs, {
      hp,
      initClientData,
      roomKey,
      roomLevel,
      roomMonsterHrid,
      monsterHrid: roomMonsterHrid,
      playerDto: profile?.playerDto || null
    });
    if (!synced) return null;
    if (synced.switched) {
      resetCombatGate(synced.gateKey);
      resetCombatResume();
    }

    const isStale = synced.staleMs > LIVE_COMBAT_STALE_MS;
    const commonFields = {
      mode: "combat",
      isCombat: true,
      roomKey,
      roomName,
      roomLevel,
      monsterHrid: roomMonsterHrid,
      battleMonsterHrid,
      battleId: stateBattleId,
      isDryad,
      remainingHpRatio: hp.remainingHpRatio,
      playerHpRatio: hp.playerHpRatio,
      playerMpRatio: hp.playerMpRatio,
      monsterCurrentHp: hp.monsterCurrentHp,
      monsterMaxHp: hp.monsterMaxHp,
      elapsedSeconds: synced.elapsedSeconds,
      remainingSeconds: synced.remainingSeconds,
      staleSeconds: synced.staleSeconds,
      wsAnchored: synced.wsAnchored
    };

    const monsterMismatch =
      !roomMonsterHrid ||
      (battleMonsterHrid && battleMonsterHrid !== roomMonsterHrid) ||
      hp.monsterHrids.some((hrid) => hrid && hrid !== roomMonsterHrid);
    if (monsterMismatch) {
      resetCombatGate(synced.gateKey);
      return {
        ...commonFields,
        loading: false,
        dataHealth: "mismatch",
        confidenceLevel: "unavailable",
        clearChance: null,
        freshChance: null,
        restart: null,
        restartUnavailable: "战斗怪物与当前路径头房间不一致，已撤下建议"
      };
    }

    if (combatTracker.state.lastWsBattleId && stateBattleId && combatTracker.state.lastWsBattleId !== stateBattleId) {
      resetCombatGate(synced.gateKey);
      return {
        ...commonFields,
        loading: false,
        dataHealth: "mismatch",
        confidenceLevel: "unavailable",
        clearChance: null,
        freshChance: null,
        restart: null,
        restartUnavailable: "战斗编号与实时数据包不一致，等待状态同步"
      };
    }

    if (!baseline.stats || !restartModel) {
      return {
        ...commonFields,
        loading: baseline.loading,
        dataHealth: isStale ? "stale" : "fresh",
        confidenceLevel: "unavailable",
        clearChance: null,
        freshChance: null,
        restart: null,
        restartUnavailable: baseline.loading ? "正在补算本房开局模拟数据..." : "缺少本房开局模拟数据，无法估算实时胜率"
      };
    }

    if (!synced.hasValidTimer) {
      const calibrated = restartModel.calibrateFromStats?.(baseline.stats, ROOM_DURATION_SECONDS);
      return {
        ...commonFields,
        loading: false,
        dataHealth: isStale ? "stale" : "fresh",
        confidenceLevel: calibrated?.lowConfidence || isDryad ? "low" : "normal",
        trials: calibrated?.stats?.trials || 0,
        lowConfidence: Boolean(calibrated?.lowConfidence),
        dominantFailure: calibrated?.dominantFailure || "",
        elapsedSeconds: 0,
        remainingSeconds: NaN,
        clearChance: calibrated ? calibrated.freshChance : null,
        freshChance: calibrated ? calibrated.freshChance : null,
        restart: null,
        restartUnavailable: "缺少有效战斗计时，暂不建议撤离重开"
      };
    }

    const resumeSnapshot = combatTracker.buildResumeSnapshot(nowMs, { elapsedSeconds: synced.elapsedSeconds });
    if (
      !options.skipResumeSchedule &&
      !isStale &&
      profile?.playerDto &&
      resumeSnapshot &&
      hp.remainingHpRatio > 0 &&
      hp.playerHpRatio > 0 &&
      combatWorkerPool
    ) {
      scheduleCombatResumeSolve(
        {
          battleId: synced.effectiveBattleId,
          roomKey,
          monsterHrid: roomMonsterHrid,
          roomLevel: Math.max(1, roomLevel || 1),
          profileHash: profile.profileHash || "",
          curveKey: profile.curveKey || "",
          inputRevision: getInputRevision(),
          capturedAtMs: nowMs,
          lastPacketLocalMs: combatTracker.state.lastPacketLocalMs || 0,
          playerDto: profile.playerDto,
          mazeCrateItemHrids: profile.mazeCrateItemHrids || [],
          resumeState: resumeSnapshot
        },
        nowMs
      );
    }

    const cachedResume = combatResume.result;
    const resumeValid = Boolean(
      cachedResume &&
      cachedResume.battleId === synced.effectiveBattleId &&
      cachedResume.roomKey === roomKey &&
      cachedResume.monsterHrid === roomMonsterHrid &&
      cachedResume.roomLevel === Math.max(1, roomLevel || 1) &&
      (!profile?.profileHash || !cachedResume.profileHash || cachedResume.profileHash === profile.profileHash) &&
      nowMs - finiteNumber(cachedResume.capturedAtMs, cachedResume.solvedAtMs) <= LIVE_COMBAT_RESUME_MAX_AGE_MS
    );

    const isAdviceOn = restartEnabled();
    const effectiveTiming = getEffectiveRestartTiming(getGameTravelTiming());

    if (resumeValid && typeof restartModel.evaluateResumedCombatState === "function") {
      const rawResumed = restartModel.evaluateResumedCombatState(baseline.stats, cachedResume.stats, {
        duration: ROOM_DURATION_SECONDS,
        restart: effectiveTiming?.restart,
        retry: effectiveTiming?.retry,
        remainingHpRatio: hp.remainingHpRatio,
        remainingSeconds: synced.remainingSeconds,
        elapsedSeconds: synced.elapsedSeconds,
        playerHpRatio: hp.playerHpRatio,
        monsterHrid: roomMonsterHrid,
        trackingCompleteness: cachedResume.trackingCompleteness
      });
      if (rawResumed) {
        if (isStale || !isAdviceOn || !effectiveTiming) {
          if (isStale || !isAdviceOn) resetCombatGate(synced.gateKey);
          return {
            ...commonFields,
            loading: false,
            engineMode: "wasm-resume",
            resumeTrials: rawResumed.resumeTrials,
            trackingCompleteness: rawResumed.trackingCompleteness,
            deathRate: rawResumed.deathRate,
            timeoutRate: rawResumed.timeoutRate,
            dataHealth: isStale ? "stale" : "fresh",
            confidenceLevel: rawResumed.confidenceLevel,
            trials: rawResumed.trials,
            lowConfidence: rawResumed.lowConfidence,
            dominantFailure: rawResumed.dominantFailure,
            clearChance: rawResumed.liveChance,
            freshChance: rawResumed.freshChance,
            baselineSource: baseline.source,
            restart: null,
            restartUnavailable: isStale
              ? `战斗数据已停更 ${Math.floor(synced.staleSeconds)} 秒（>3 秒），已撤下建议`
              : !isAdviceOn
                ? "已关闭实时重开建议，仅显示实时胜率"
                : "正在等待游戏移动耗时，暂不建议撤离重开"
          };
        }
        const evaluation = restartModel.applyRestartGate
          ? restartModel.applyRestartGate(combatGate, rawResumed, nowMs, synced.gateKey)
          : rawResumed;
        let restartUnavailable = "";
        if (evaluation.decision === "unavailable") restartUnavailable = "开局胜率过低（Wilson 上限 <1%），撤离重开无益";
        else if (evaluation.decision === "ended") restartUnavailable = "角色已阵亡，等待本场结算";
        else if (evaluation.suppressedReason === "low_confidence") {
          restartUnavailable = `先验样本仅 ${evaluation.trials} 场（<${restartModel.MIN_PRIOR_TRIALS || 200} 场），低置信，仅显示胜率`;
        }
        return {
          ...commonFields,
          loading: false,
          engineMode: "wasm-resume",
          resumeTrials: evaluation.resumeTrials,
          trackingCompleteness: evaluation.trackingCompleteness,
          deathRate: evaluation.deathRate,
          timeoutRate: evaluation.timeoutRate,
          dataHealth: "fresh",
          confidenceLevel: evaluation.confidenceLevel,
          trials: evaluation.trials,
          lowConfidence: evaluation.lowConfidence,
          dominantFailure: evaluation.dominantFailure,
          clearChance: evaluation.liveChance,
          freshChance: evaluation.freshChance,
          baselineSource: baseline.source,
          restart: evaluation,
          restartUnavailable
        };
      }
    }

    if (isStale || !isAdviceOn || !effectiveTiming) {
      if (isStale || !isAdviceOn) resetCombatGate(synced.gateKey);
      const calibrated = restartModel.calibrateFromStats?.(baseline.stats, ROOM_DURATION_SECONDS);
      if (!calibrated) return null;
      const liveChance =
        hp.remainingHpRatio <= 0
          ? 1
          : hp.playerHpRatio <= 0
            ? 0
            : restartModel.clearProbability(
                hp.remainingHpRatio,
                synced.remainingSeconds,
                calibrated.drift,
                calibrated.sigma,
                calibrated.deathHazard
              );
      const isDeathDominated = calibrated.dominantFailure === "death";
      return {
        ...commonFields,
        loading: false,
        engineMode: "analytic-fallback",
        dataHealth: isStale ? "stale" : "fresh",
        confidenceLevel: calibrated.lowConfidence || isDeathDominated || isDryad ? "low" : "normal",
        trials: calibrated.stats.trials,
        lowConfidence: calibrated.lowConfidence,
        dominantFailure: calibrated.dominantFailure,
        clearChance: liveChance,
        freshChance: calibrated.freshChance,
        baselineSource: baseline.source,
        restart: null,
        restartUnavailable: isStale
          ? `战斗数据已停更 ${Math.floor(synced.staleSeconds)} 秒（>3 秒），已撤下建议`
          : !isAdviceOn
            ? "已关闭实时重开建议，仅显示实时胜率"
            : "正在等待游戏移动耗时，暂不建议撤离重开"
      };
    }

    const model = restartModel.solveCombatRestart?.(baseline.stats, {
      duration: ROOM_DURATION_SECONDS,
      restart: effectiveTiming.restart,
      retry: effectiveTiming.retry
    });
    if (!model) return null;
    const rawEval = model.evaluate({
      remainingHpRatio: hp.remainingHpRatio,
      remainingSeconds: synced.remainingSeconds,
      elapsedSeconds: synced.elapsedSeconds,
      playerHpRatio: hp.playerHpRatio,
      monsterHrid: roomMonsterHrid
    });
    if (!rawEval) return null;
    const evaluation = restartModel.applyRestartGate
      ? restartModel.applyRestartGate(combatGate, rawEval, nowMs, synced.gateKey)
      : rawEval;

    let restartUnavailable = "";
    if (evaluation.decision === "unavailable") restartUnavailable = "开局胜率过低（Wilson 上限 <1%），撤离重开无益";
    else if (evaluation.decision === "ended") restartUnavailable = "角色已阵亡，等待本场结算";
    else if (evaluation.suppressedReason === "low_confidence") {
      restartUnavailable = `先验样本仅 ${evaluation.trials} 场（<${restartModel.MIN_PRIOR_TRIALS || 200} 场），低置信，仅显示胜率`;
    } else if (evaluation.suppressedReason === "death_dominated") {
      restartUnavailable = "死亡主导房（未计己方血量），仅显示胜率，不触发重开";
    } else if (evaluation.suppressedReason === "dryad_heal") {
      restartUnavailable = "怪物会回血，估算偏差较大；仅在超时必败时提示重开";
    }

    return {
      ...commonFields,
      loading: false,
      engineMode: "analytic-fallback",
      dataHealth: "fresh",
      confidenceLevel: evaluation.confidenceLevel,
      trials: evaluation.trials,
      lowConfidence: evaluation.lowConfidence,
      dominantFailure: evaluation.dominantFailure,
      clearChance: evaluation.liveChance,
      freshChance: evaluation.freshChance,
      baselineSource: baseline.source,
      restart: evaluation,
      restartUnavailable
    };
  }

  function buildCombatLiveToken(state, nowMs = Date.now()) {
    const hp = readLiveCombatHpSnapshot(state);
    if (!hp) return "";
    const roomKey = getCurrentPathRoomKey(state);
    const room = roomKey ? getRoomAtKey(state, roomKey) : null;
    const staleMs = Number.isFinite(combatTracker.state.lastPacketLocalMs)
      ? Math.max(0, nowMs - combatTracker.state.lastPacketLocalMs)
      : 0;
    return JSON.stringify([
      "combat",
      state?.battleId || "",
      combatTracker.state.lastWsBattleId || "",
      roomKey,
      room?.monsterHrid || "",
      hp.monsterHrid || "",
      state?.combatStartTime || "",
      Math.round(hp.monsterCurrentHp),
      Math.round(hp.monsterMaxHp),
      hp.playerCurrentHp !== null ? Math.round(hp.playerCurrentHp) : Math.round(hp.playerHpRatio * 100),
      hp.playerCurrentMp !== null ? Math.round(hp.playerCurrentMp) : -1,
      combatResume.result?.seq || 0,
      Math.floor(nowMs / 1000),
      Math.floor(staleMs / 1000),
      staleMs > LIVE_COMBAT_STALE_MS ? 1 : 0,
      restartEnabled() ? getGameTravelTiming() : null
    ]);
  }

  function emitLiveUpdate(estimate, token) {
    latestLiveEstimate = estimate;
    lastLiveToken = token;
    const isAdviceOn = restartEnabled();
    const effectiveTiming = getEffectiveRestartTiming(getGameTravelTiming());
    const presentation = {
      text: formatLiveEstimateText(estimate, { restartAdviceEnabled: isAdviceOn }),
      title: formatLiveEstimateTitle(estimate, { restartAdviceEnabled: isAdviceOn, effectiveTiming }),
      adviceState: getRestartAdviceState(estimate, isAdviceOn)
    };
    onLiveUpdate?.(estimate, presentation);
    return { estimate, presentation };
  }

  function refresh(stateOverride = null, roomProgressOverride = null, options = {}) {
    if (destroyed) return null;
    let resolvedProgressOverride = roomProgressOverride;
    let resolvedOptions = options;
    if (
      roomProgressOverride &&
      typeof roomProgressOverride === "object" &&
      (!options || Object.keys(options).length === 0) &&
      ("skipResumeSchedule" in roomProgressOverride ||
        "force" in roomProgressOverride ||
        "nowMs" in roomProgressOverride) &&
      !("actionCounter" in roomProgressOverride) &&
      !("timeoutAt" in roomProgressOverride) &&
      !("targetWorkValue" in roomProgressOverride) &&
      !("targetLevel" in roomProgressOverride)
    ) {
      resolvedProgressOverride = null;
      resolvedOptions = roomProgressOverride;
    }
    const nowMs = Number.isFinite(Number(resolvedOptions?.nowMs)) ? Number(resolvedOptions.nowMs) : Date.now();
    const resolvedState = stateOverride && typeof stateOverride === "object" ? stateOverride : getGameState();
    onQuickRestartNotify?.("state_sync", resolvedState);

    if (resolvedState && typeof resolvedState === "object") {
      inLiveCombat = Boolean(
        resolvedState.characterLabyrinth &&
        Array.isArray(resolvedState.labyrinthBattleMonsters) &&
        resolvedState.labyrinthBattleMonsters.length > 0
      );
      liveLabyrinthContextActive = isInActiveLabyrinthChallenge(resolvedState);
    }

    const stateRoomProgress =
      resolvedState && typeof resolvedState === "object" ? resolvedState.labyrinthRoomProgress || null : null;
    let roomProgress = resolvedProgressOverride || stateRoomProgress;
    if (
      !resolvedProgressOverride &&
      stateRoomProgress &&
      lastRoomProgressOverride &&
      String(stateRoomProgress.timeoutAt || "") &&
      String(stateRoomProgress.timeoutAt || "") === String(lastRoomProgressOverride.timeoutAt || "") &&
      Number.isInteger(lastRoomProgressOverride.actionCounter) &&
      Number.isInteger(stateRoomProgress.actionCounter) &&
      lastRoomProgressOverride.actionCounter > stateRoomProgress.actionCounter
    ) {
      roomProgress = lastRoomProgressOverride;
    }

    if (roomProgress) {
      if (latestLiveEstimate?.isCombat || inLiveCombat) {
        combatTracker.reset({ clearWsBattleId: true });
        resetCombatGate("");
        resetCombatResume();
      }
      lastRoomProgressOverride = resolvedProgressOverride || roomProgress;
      liveLabyrinthContextActive = true;
      inLiveCombat = false;
      if (restartEnabled() && !getGameTravelTiming()) void loadGameTravelTiming?.();
      const pathRoomKey = resolvedState ? getCurrentPathRoomKey(resolvedState) : "";
      const pathRoom = pathRoomKey ? getRoomAtKey(resolvedState, pathRoomKey) : null;
      const progressToken =
        buildLiveProgressToken(roomProgress) +
        `|${pathRoomKey}|${pathRoom?.roomType || ""}|${pathRoom?.skillHrid || ""}` +
        (restartEnabled() ? `|${Math.floor(nowMs / 1000)}|${JSON.stringify(getGameTravelTiming())}` : "|off");
      if (!progressToken) {
        clearLiveDisplay();
        return null;
      }
      if (
        !resolvedOptions?.force &&
        progressToken === lastLiveToken &&
        latestLiveEstimate &&
        !latestLiveEstimate.isCombat
      ) {
        return { estimate: latestLiveEstimate, unchanged: true };
      }

      const estimate = computeLiveSkillingEstimate(roomProgress, nowMs);
      if (!estimate) {
        clearLiveDisplay();
        return null;
      }
      const skillingContext = resolvedState ? getCurrentSkillingRoomContext?.(resolvedState) : null;
      estimate.mode = estimate.isEnhancing ? "enhancing" : "skilling";
      estimate.roomKey = skillingContext?.roomKey || pathRoomKey || "";
      estimate.roomName = skillingContext?.skillName || (estimate.isEnhancing ? "强化" : "生活");
      estimate.roomLevel = skillingContext?.recommendedLevel || 0;
      const anchoredRemaining = getAnchoredSkillingRemainingSeconds(roomProgress, nowMs);
      estimate.remainingSeconds = Number.isFinite(anchoredRemaining) ? Math.max(0, anchoredRemaining) : NaN;
      estimate.wsAnchored = Boolean(
        skillingHealth.wsAnchored && skillingHealth.timeoutAt === String(roomProgress.timeoutAt || "")
      );
      estimate.staleSeconds = Number.isFinite(skillingHealth.lastPacketLocalMs)
        ? Math.max(0, (nowMs - skillingHealth.lastPacketLocalMs) / 1000)
        : 0;

      if (pathRoom && resolvedState?.characterLabyrinth?.roomData) {
        const expectedEnhancing = pathRoom.skillHrid === "/skills/enhancing";
        const roomMismatch =
          pathRoom.roomType !== LABYRINTH_SKILLING_ROOM_TYPE ||
          (Boolean(pathRoom.skillHrid) && expectedEnhancing !== Boolean(estimate.isEnhancing));
        if (roomMismatch) {
          estimate.dataHealth = "mismatch";
          estimate.restart = null;
          estimate.restartUnavailable = "当前进度与路径头房间不一致，已撤下建议";
        } else {
          estimate.dataHealth = "fresh";
        }
      } else {
        estimate.dataHealth = "fresh";
      }
      return emitLiveUpdate(estimate, progressToken);
    }

    if (
      resolvedState?.characterLabyrinth &&
      Array.isArray(resolvedState.labyrinthBattleMonsters) &&
      resolvedState.labyrinthBattleMonsters.length > 0
    ) {
      liveLabyrinthContextActive = true;
      inLiveCombat = true;
      if (restartEnabled() && !getGameTravelTiming()) void loadGameTravelTiming?.();
      const combatToken = buildCombatLiveToken(resolvedState, nowMs);
      if (!combatToken) {
        clearLiveDisplay();
        return null;
      }
      if (!resolvedOptions?.force && combatToken === lastLiveToken && latestLiveEstimate?.isCombat) {
        return { estimate: latestLiveEstimate, unchanged: true };
      }
      const estimate = computeLiveCombatEstimate(resolvedState, nowMs, {
        skipResumeSchedule: Boolean(resolvedOptions?.skipResumeSchedule)
      });
      if (!estimate) {
        clearLiveDisplay();
        return null;
      }
      return emitLiveUpdate(estimate, combatToken);
    }

    if (latestLiveEstimate || lastLiveToken) clearLiveDisplay();
    return null;
  }

  function scheduleCombatRefresh() {
    if (destroyed || combatRefreshTimerId) return;
    combatRefreshTimerId = timers.setTimeout(() => {
      combatRefreshTimerId = 0;
      if (destroyed) return;
      const state = getGameState();
      if (state) refresh(state);
    }, 60);
  }

  // ---------- 统一 wsBus 订阅 ----------

  function handleWsMessage(packet) {
    if (destroyed || !packet?.msg || typeof packet.msg !== "object") return;
    const { type, msg, getState } = packet;
    const nowMs = Date.now();

    if (type === "actions_updated") {
      onQuickRestartNotify?.("action_packet", null);
      return;
    }

    if (type === "labyrinth_updated") {
      // 修复现役 Bug：服务端下发 msg.labyrinth（同时兼容 msg.characterLabyrinth）
      const hasLabyrinth = Object.prototype.hasOwnProperty.call(msg, "labyrinth");
      const hasCharLab = Object.prototype.hasOwnProperty.call(msg, "characterLabyrinth");
      if (hasLabyrinth || hasCharLab) {
        const labPayload = hasLabyrinth ? msg.labyrinth : msg.characterLabyrinth;
        const payloadActive = Boolean(labPayload && labPayload.isActive !== false);
        if (!payloadActive) {
          liveLabyrinthContextActive = false;
          inLiveCombat = false;
          resetCombatGate("");
          resetCombatResume();
        } else {
          const state = (getState ? getState() : null) || getGameState();
          const hasExplicitNonLabAction =
            Array.isArray(state?.characterActions) &&
            state.characterActions.length > 0 &&
            !isExploringLabyrinth(state) &&
            !state?.labyrinthRoomProgress &&
            !(Array.isArray(state?.labyrinthBattleMonsters) && state.labyrinthBattleMonsters.length > 0);
          liveLabyrinthContextActive = !hasExplicitNonLabAction;
        }
      }
      onQuickRestartNotify?.("action_packet", null);
      return;
    }

    if (type === "labyrinth_room_progress") {
      recordLiveSkillingPacket(msg, nowMs);
      const packetTimeoutAt = String(msg.timeoutAt || "");
      const runProgressUpdate = () => {
        if (destroyed) return;
        if (packetTimeoutAt && skillingHealth.timeoutAt && skillingHealth.timeoutAt !== packetTimeoutAt) return;
        const state = (getState ? getState() : null) || getGameState();
        refresh(state, msg, { nowMs });
        onRoomLogProgress?.(msg, state);
        onQuickRestartNotify?.("action_packet", null);
      };
      if (typeof queueMicrotask === "function") queueMicrotask(runProgressUpdate);
      else runProgressUpdate();
      return;
    }

    if (type === "new_battle") {
      const state = (getState ? getState() : null) || getGameState();
      if (!isLabyrinthNewBattle(msg, state)) {
        inLiveCombat = false;
        liveLabyrinthContextActive = isInActiveLabyrinthChallenge(state);
        if (combatRefreshTimerId) {
          timers.clearTimeout(combatRefreshTimerId);
          combatRefreshTimerId = 0;
        }
        combatTracker.reset({ clearWsBattleId: true });
        resetCombatGate("");
        resetCombatResume();
        if (latestLiveEstimate?.isCombat) clearLiveDisplay();
        return;
      }
      liveLabyrinthContextActive = true;
      inLiveCombat = true;
      const trackerCtx = {
        initClientData: getInitClientData(),
        roomKey: lastCombatContext?.roomKey || combatTracker.state.roomKey || "",
        roomLevel: lastCombatContext?.roomLevel || 0,
        playerDto: lastCombatContext?.playerDto || null,
        characterId: lastCombatContext?.characterId ?? null
      };
      combatTracker.observePacket(msg, nowMs, trackerCtx);
      resetCombatGate("");
      resetCombatResume();
      scheduleCombatRefresh();
      onQuickRestartNotify?.("action_packet", null);
      return;
    }

    if (!liveLabyrinthContextActive || !inLiveCombat) return;

    if (type === "battle_updated" || type === "battle_consumable_ability_updated") {
      const trackerCtx = {
        initClientData: getInitClientData(),
        roomKey: lastCombatContext?.roomKey || combatTracker.state.roomKey || "",
        roomLevel: lastCombatContext?.roomLevel || 0,
        playerDto: lastCombatContext?.playerDto || null,
        characterId: lastCombatContext?.characterId ?? null
      };
      combatTracker.observePacket(msg, nowMs, trackerCtx);
      scheduleCombatRefresh();
    }
  }

  if (wsBus && typeof wsBus.onMessage === "function") {
    unsubscribers.push(
      wsBus.onMessage(
        [
          "actions_updated",
          "labyrinth_updated",
          "labyrinth_room_progress",
          "new_battle",
          "battle_updated",
          "battle_consumable_ability_updated"
        ],
        handleWsMessage
      )
    );
  }

  // ---------- 已通关房间清理与新地块自动重算 ----------

  function isRoomKeyStillCalculable(state, roomKey) {
    return isCalculableRoom(getRoomAtKey(state, roomKey));
  }

  function syncCompletedRoomCleanup(state) {
    if (!state?.characterLabyrinth) {
      lastProgressRoomKey = "";
      wasRoomChallengeRunning = false;
      lastObservedPathRoomKey = "";
      return;
    }
    const currentKey = getCurrentPathRoomKey(state);
    const hasProgress = isRoomChallengeRunning(state);
    if (hasProgress) {
      if (!wasRoomChallengeRunning) {
        lastProgressRoomKey = currentKey || lastObservedPathRoomKey || lastProgressRoomKey;
      } else if (!lastProgressRoomKey && currentKey) {
        lastProgressRoomKey = currentKey;
      }
      wasRoomChallengeRunning = true;
      if (currentKey) lastObservedPathRoomKey = currentKey;
      return;
    }
    if (wasRoomChallengeRunning && lastProgressRoomKey) {
      if (!isRoomKeyStillCalculable(state, lastProgressRoomKey)) {
        onRoomCleared?.(lastProgressRoomKey, state);
      }
    } else if (
      !wasRoomChallengeRunning &&
      lastObservedPathRoomKey &&
      currentKey &&
      currentKey !== lastObservedPathRoomKey
    ) {
      if (!isRoomKeyStillCalculable(state, lastObservedPathRoomKey)) {
        onRoomCleared?.(lastObservedPathRoomKey, state);
      }
    }
    lastProgressRoomKey = "";
    wasRoomChallengeRunning = false;
    lastObservedPathRoomKey = currentKey || "";
  }

  function getDisplaySignatureCached(state) {
    const labyrinth = state?.characterLabyrinth;
    if (!labyrinth) return "";
    const identity = String(getIdentity() || "");
    const startedAt = String(labyrinth.startedAt || "");
    const floor = Math.max(0, Math.floor(finiteNumber(labyrinth.currentFloor, 0)));
    if (
      displaySigCache.identity === identity &&
      displaySigCache.startedAt === startedAt &&
      displaySigCache.floor === floor &&
      displaySigCache.sig
    ) {
      return displaySigCache.sig;
    }
    const sig = getLabyrinthDisplaySignature(state, identity);
    displaySigCache = { identity, startedAt, floor, sig };
    return sig;
  }

  function resetAutoRecalcState() {
    autoRecalcArmed = false;
    autoRecalcSignature = "";
    lastCalculableEntries = new Set();
    pendingAutoRecalcKeys.clear();
    autoRecalcBaselineVersion += 1;
    autoRecalcCache = null;
    if (autoRecalcTimerId) {
      timers.clearTimeout(autoRecalcTimerId);
      autoRecalcTimerId = 0;
    }
  }

  function updateAutoRecalcBaseline(state) {
    const snapshot = getCalculableRoomSnapshot(state);
    autoRecalcArmed = true;
    autoRecalcSignature = getDisplaySignatureCached(state);
    lastCalculableEntries = new Set(snapshot.entries);
    autoRecalcBaselineVersion += 1;
    autoRecalcCache = null;
  }

  function getNewCalculableRoomKeys(state) {
    if (!autoRecalcArmed || isManualUpdateRunning()) return [];
    const labyrinth = state?.characterLabyrinth;
    const roomData = labyrinth?.roomData;
    if (!labyrinth || !Array.isArray(roomData)) return [];
    const identity = String(getIdentity() || "");
    const startedAt = String(labyrinth.startedAt || "");
    const currentFloor = Math.max(0, Math.floor(finiteNumber(labyrinth.currentFloor, 0)));
    const resultsRevision =
      typeof resultsStore?.getRoomResultsRevision === "function" ? resultsStore.getRoomResultsRevision() : -1;

    if (
      autoRecalcCache &&
      autoRecalcCache.roomDataRef === roomData &&
      autoRecalcCache.identity === identity &&
      autoRecalcCache.startedAt === startedAt &&
      autoRecalcCache.currentFloor === currentFloor &&
      autoRecalcCache.baselineVersion === autoRecalcBaselineVersion &&
      autoRecalcCache.resultsRevision === resultsRevision
    ) {
      return autoRecalcCache.keys.slice();
    }

    const signature = getDisplaySignatureCached(state);
    if (!signature) return [];
    if (autoRecalcSignature && signature !== autoRecalcSignature) {
      resetAutoRecalcState();
      return [];
    }
    const snapshot = getCalculableRoomSnapshot(state);
    if (!snapshot.entries.length) {
      autoRecalcCache = {
        roomDataRef: roomData,
        identity,
        startedAt,
        currentFloor,
        baselineVersion: autoRecalcBaselineVersion,
        resultsRevision,
        keys: []
      };
      return [];
    }
    const added = [];
    const seen = new Set();
    for (const entry of snapshot.entries) {
      if (lastCalculableEntries.has(entry)) continue;
      const roomKey = String(entry).split("|")[0] || "";
      if (!roomKey || seen.has(roomKey)) continue;
      if (resultsStore?.hasSavedRoomResult?.(state, roomKey)) continue;
      if (resultsStore?.isRoomResultDisplayable && !resultsStore.isRoomResultDisplayable(state, roomKey)) continue;
      seen.add(roomKey);
      added.push(roomKey);
    }
    autoRecalcCache = {
      roomDataRef: roomData,
      identity,
      startedAt,
      currentFloor,
      baselineVersion: autoRecalcBaselineVersion,
      resultsRevision,
      keys: added
    };
    return added.slice();
  }

  function scheduleAutoRecalcIfNeeded(state) {
    if (destroyed || isManualUpdateRunning()) return;
    if (!autoRecalcArmed && state?.characterLabyrinth && getInitClientData()) {
      autoRecalcArmed = true;
      autoRecalcSignature = getDisplaySignatureCached(state);
      lastCalculableEntries = new Set();
      autoRecalcBaselineVersion += 1;
      autoRecalcCache = null;
    }
    const roomKeys = getNewCalculableRoomKeys(state);
    for (const key of roomKeys) pendingAutoRecalcKeys.add(key);
    if (!pendingAutoRecalcKeys.size || autoRecalcTimerId) return;
    autoRecalcTimerId = timers.setTimeout(() => {
      autoRecalcTimerId = 0;
      if (destroyed || isManualUpdateRunning()) return;
      const latestState = getGameState();
      for (const key of getNewCalculableRoomKeys(latestState)) pendingAutoRecalcKeys.add(key);
      const keysToRecalc = Array.from(pendingAutoRecalcKeys).filter(
        (key) => !resultsStore?.isRoomResultDisplayable || resultsStore.isRoomResultDisplayable(latestState, key)
      );
      pendingAutoRecalcKeys.clear();
      if (keysToRecalc.length) onAutoRecalcRooms?.(keysToRecalc);
    }, AUTO_RECALC_DEBOUNCE_MS);
  }

  // 合并原 markLabyrinthTransition 与 markLabyrinthTransitionPreserveTooltip，通过参数控制是否保留浮窗
  function markLabyrinthTransition(nextSignature = "", { preserveTooltip = false } = {}) {
    const normalized = String(nextSignature || "");
    lastProgressRoomKey = "";
    wasRoomChallengeRunning = false;
    lastObservedPathRoomKey = "";
    lastDisplaySignature = normalized;
    resetAutoRecalcState();
    onTransition?.(normalized, { preserveTooltip: Boolean(preserveTooltip) });
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    for (const off of unsubscribers) {
      try {
        off();
      } catch {
        /* 忽略 */
      }
    }
    unsubscribers.length = 0;
    if (combatRefreshTimerId) {
      timers.clearTimeout(combatRefreshTimerId);
      combatRefreshTimerId = 0;
    }
    resetCombatResume();
    resetAutoRecalcState();
    resetLiveRoomHealth();
    latestLiveEstimate = null;
    lastLiveToken = "";
    lastRoomProgressOverride = null;
  }

  return Object.freeze({
    combatTracker,
    refresh,
    handleWsMessage,
    recordLiveSkillingPacket,
    getAnchoredSkillingRemainingSeconds,
    computeLiveSkillingEstimate,
    computeLiveCombatEstimate,
    syncCompletedRoomCleanup,
    updateAutoRecalcBaseline,
    getNewCalculableRoomKeys,
    scheduleAutoRecalcIfNeeded,
    resetAutoRecalcState,
    markLabyrinthTransition,
    resetLiveRoomHealth,
    clearLiveDisplay,
    getLatestEstimate: () => latestLiveEstimate,
    getLastDisplaySignature: () => lastDisplaySignature,
    isLiveContextActive: () => liveLabyrinthContextActive,
    isInLiveCombat: () => inLiveCombat,
    destroy
  });
}
