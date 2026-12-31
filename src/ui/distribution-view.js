// 迷宫当层房间胜率分布浮窗（纯 ESM）：
// - 复用 src/ui/floating-window.js（彻底删除 8.3 KB 重复拖拽/视口钳制代码）；
// - 删除恒假 isRoomDistributionUnsupportedDevice 分支；
// - 保留按分档宽度统计、无打断多位数输入与柱状分布视图，支持由外部样本直接更新或异步计算当前层全样本。

import {
  AUTOMATION_RECOMMEND_COMBAT_TRIALS,
  DOM_CLASSES,
  DOM_IDS,
  LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES,
  LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES,
  ROOM_DISTRIBUTION_DEFAULT_STEP,
  ROOM_DISTRIBUTION_LEVEL_SPAN,
  ROOM_DISTRIBUTION_MAX_STEP,
  ROOM_DISTRIBUTION_MIN_STEP,
  STORAGE_KEYS,
  normalizeCombatSimTrials,
  t
} from "../core/config.js";
import { clamp01, finiteNumber } from "../core/utils.js";
import { createAutomationRoomFromEntry } from "../features/automation-solver.js";
import { buildMaxEnhancementByItem, resolveUpgradeLevelsWithStorage } from "../game/character-snapshot.js";
import { getLabyrinthDisplaySignature } from "../live/progress-tracker.js";
import { createFloatingWindow } from "./floating-window.js";
import { ensureThemeStyle } from "./theme.js";

const BODY_CLASS = "mwi-labyrinth-calc-room-distribution-floating__body";
const STEP_LABEL_CLASS = "mwi-labyrinth-calc-clear-rate-control__distribution-step";
const STEP_INPUT_CLASS = "mwi-labyrinth-calc-clear-rate-control__distribution-step-input";
const META_CLASS = "mwi-labyrinth-calc-room-distribution-floating__meta";
const LIST_CLASS = "mwi-labyrinth-calc-room-distribution-floating__list";
const ROW_CLASS = "mwi-labyrinth-calc-room-distribution-floating__row";
const BAR_CLASS = "mwi-labyrinth-calc-room-distribution-floating__bar";
const ENABLED_STORAGE_KEY = "mwi-labyrinth:calculator:distribution-enabled:v1";

export function normalizeDistributionStep(value) {
  const parsed =
    value === null || value === undefined || (typeof value === "string" && !value.trim()) ? NaN : Number(value);
  const numeric = Math.floor(finiteNumber(parsed, ROOM_DISTRIBUTION_DEFAULT_STEP));
  return Math.min(ROOM_DISTRIBUTION_MAX_STEP, Math.max(ROOM_DISTRIBUTION_MIN_STEP, numeric));
}

export function summarizeRoomDistribution(chances, stepValue = ROOM_DISTRIBUTION_DEFAULT_STEP) {
  const step = normalizeDistributionStep(stepValue);
  const source = Array.isArray(chances) ? chances : [];
  const binCount = Math.max(1, Math.ceil(100 / step));
  const bins = Array.from({ length: binCount }, (_unused, index) => ({
    min: index * step,
    max: Math.min(100, (index + 1) * step),
    count: 0
  }));
  for (const chanceValue of source) {
    const chance = clamp01(finiteNumber(chanceValue, 0));
    const chancePercent = chance * 100;
    const index = chance >= 1 ? bins.length - 1 : Math.min(bins.length - 1, Math.floor(chancePercent / step));
    bins[index].count += 1;
  }
  return bins.map((bin) => ({
    ...bin,
    ratio: source.length > 0 ? bin.count / source.length : 0
  }));
}

function parseInRangeStep(raw) {
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < ROOM_DISTRIBUTION_MIN_STEP || parsed > ROOM_DISTRIBUTION_MAX_STEP) {
    return null;
  }
  return parsed;
}

function getAllDistributionEntries() {
  return [
    ...LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES.map((entry) => ({ ...entry, isCombat: false })),
    ...LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES.map((entry) => ({ ...entry, isCombat: true }))
  ];
}

export function createDistributionView({
  doc = globalThis.document,
  win = globalThis.window || globalThis,
  storage = null,
  stateReader = null,
  combatRunner = null,
  skillingSolver = null,
  fingerprintTracker = null,
  onVisibilityChange = null
} = {}) {
  let floating = null;
  let stepInput = null;
  let metaEl = null;
  let listEl = null;
  let selectedStep = ROOM_DISTRIBUTION_DEFAULT_STEP;
  let enabledState = false;
  let enabledIdentity;
  let snapshot = null;
  let progress = null;
  let runToken = 0;
  let running = false;
  let destroyed = false;

  function getFloorContext(stateOverride = null) {
    const state = stateOverride || stateReader?.getGameState?.() || null;
    const labyrinth = state?.characterLabyrinth;
    const identity = String(state?.character?.id ?? state?.characterId ?? "");
    const labyrinthSignature = getLabyrinthDisplaySignature(state, identity);
    if (!labyrinth || !labyrinthSignature) return null;
    const floor = Math.max(1, Math.floor(finiteNumber(labyrinth.currentFloor, 1)));
    const minLevel = floor * ROOM_DISTRIBUTION_LEVEL_SPAN;
    return {
      labyrinthSignature,
      floor,
      minLevel,
      maxLevel: minLevel + ROOM_DISTRIBUTION_LEVEL_SPAN
    };
  }

  function persistEnabled(enabled) {
    enabledState = Boolean(enabled);
    try {
      storage?.setItem?.(ENABLED_STORAGE_KEY, String(enabledState));
    } catch {
      /* 忽略存储受限 */
    }
  }

  function restoreEnabled(stateOverride = null) {
    const state = stateOverride || stateReader?.getGameState?.() || null;
    const identity = String(state?.character?.id ?? state?.characterId ?? "");
    if (identity === enabledIdentity) return enabledState;
    enabledIdentity = identity;
    try {
      enabledState = storage?.getItem?.(ENABLED_STORAGE_KEY) === "true";
    } catch {
      enabledState = false;
    }
    return enabledState;
  }

  function ensureWindow() {
    if (floating || destroyed || !doc) return floating;
    ensureThemeStyle(doc);

    floating = createFloatingWindow({
      id: DOM_IDS.ROOM_DISTRIBUTION_FLOAT,
      className: DOM_CLASSES.ROOM_DISTRIBUTION_FLOAT,
      title: t("roomDistribution"),
      storage,
      positionStorageKey: STORAGE_KEYS.ROOM_DISTRIBUTION_POSITION,
      doc,
      win,
      onClose: () => {
        runToken += 1;
        progress = null;
        persistEnabled(false);
        onVisibilityChange?.(false);
      }
    });

    const wrap = doc.createElement("div");
    wrap.className = BODY_CLASS;

    const stepLabel = doc.createElement("label");
    stepLabel.className = STEP_LABEL_CLASS;
    const stepCaption = doc.createElement("span");
    stepCaption.textContent = t("roomDistributionStep");
    stepInput = doc.createElement("input");
    stepInput.type = "number";
    stepInput.className = STEP_INPUT_CLASS;
    stepInput.min = String(ROOM_DISTRIBUTION_MIN_STEP);
    stepInput.max = String(ROOM_DISTRIBUTION_MAX_STEP);
    stepInput.step = "1";
    stepInput.value = String(selectedStep);
    stepInput.inputMode = "numeric";
    const stepUnit = doc.createElement("span");
    stepUnit.textContent = "%";
    stepLabel.append(stepCaption, stepInput, stepUnit);

    metaEl = doc.createElement("div");
    metaEl.className = META_CLASS;

    listEl = doc.createElement("div");
    listEl.className = LIST_CLASS;

    wrap.append(stepLabel, metaEl, listEl);
    floating.body.append(wrap);

    const syncStep = (finalize = false) => {
      const raw = String(stepInput.value ?? "").trim();
      if (!finalize) {
        const parsed = parseInRangeStep(raw);
        if (parsed !== null && parsed !== selectedStep) {
          selectedStep = parsed;
          render();
        }
        return;
      }
      const normalized = normalizeDistributionStep(raw);
      const nextVal = String(normalized);
      const changed = stepInput.value !== nextVal || selectedStep !== normalized;
      selectedStep = normalized;
      if (stepInput.value !== nextVal) stepInput.value = nextVal;
      if (changed) render();
    };
    stepInput.addEventListener("input", () => syncStep(false));
    stepInput.addEventListener("change", () => syncStep(true));
    stepInput.addEventListener("blur", () => syncStep(true));
    stepInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") syncStep(true);
    });

    return floating;
  }

  function render(forceRender = false) {
    if (destroyed || !floating || (!forceRender && !floating.isVisible())) return;
    const context = getFloorContext();
    const fixedTrials = normalizeCombatSimTrials(AUTOMATION_RECOMMEND_COMBAT_TRIALS);
    const activeFloor = snapshot?.floor ?? context?.floor ?? null;
    floating.setTitle?.(activeFloor ? t("roomDistributionTitleFmt", { floor: activeFloor }) : t("roomDistribution"));

    listEl.textContent = "";

    if (progress && (!context || progress.labyrinthSignature === context.labyrinthSignature)) {
      const minLv = progress.minLevel ?? context?.minLevel ?? 0;
      const maxLv = progress.maxLevel ?? context?.maxLevel ?? 0;
      metaEl.textContent = `${t("roomDistributionCalculatingFmt", {
        current: progress.current,
        total: progress.total
      })} · Lv.${minLv}～${maxLv} · ${t("roomDistributionTrialsFmt", { trials: fixedTrials })}`;
      return;
    }

    const activeSnapshot =
      snapshot &&
      (!context || !snapshot.labyrinthSignature || snapshot.labyrinthSignature === context.labyrinthSignature)
        ? snapshot
        : null;

    if (!activeSnapshot) {
      metaEl.textContent = context
        ? `Lv.${context.minLevel}～${context.maxLevel} · ${t("roomDistributionWaiting")} · ${t(
            "roomDistributionTrialsFmt",
            { trials: fixedTrials }
          )}`
        : t("roomDistributionWaiting");
      return;
    }

    const validCount = Array.isArray(activeSnapshot.chances) ? activeSnapshot.chances.length : 0;
    const totalCount = activeSnapshot.totalCount ?? validCount + (activeSnapshot.failedCount || 0);
    const failedCount = activeSnapshot.failedCount || 0;
    metaEl.textContent = t("roomDistributionMetaFmt", {
      min: activeSnapshot.minLevel ?? context?.minLevel ?? 0,
      max: activeSnapshot.maxLevel ?? context?.maxLevel ?? 0,
      valid: validCount,
      total: totalCount,
      failed: failedCount
    });
    metaEl.title = t("roomDistributionTrialsFmt", { trials: fixedTrials });

    if (validCount === 0) {
      const empty = doc.createElement("div");
      empty.className = META_CLASS;
      empty.textContent = t("roomDistributionNoSamples");
      listEl.append(empty);
      return;
    }

    const bins = summarizeRoomDistribution(activeSnapshot.chances, selectedStep);
    const frag = doc.createDocumentFragment();
    for (const bin of bins) {
      const row = doc.createElement("div");
      row.className = ROW_CLASS;

      const label = doc.createElement("span");
      label.className = `${ROW_CLASS}__label`;
      label.textContent = `${bin.min}%-${bin.max}%`;

      const bar = doc.createElement("span");
      bar.className = BAR_CLASS;
      const fill = doc.createElement("span");
      fill.style.width = `${(bin.ratio * 100).toFixed(1)}%`;
      bar.append(fill);

      const value = doc.createElement("span");
      value.className = `${ROW_CLASS}__value`;
      value.textContent = `${(bin.ratio * 100).toFixed(1)}%`;

      row.append(label, bar, value);
      frag.append(row);
    }
    listEl.append(frag);
  }

  function isVisible() {
    return Boolean(floating?.isVisible?.());
  }

  function open() {
    if (destroyed) return;
    const handle = ensureWindow();
    if (!handle) return;
    persistEnabled(true);
    render(true);
    handle.show();
    onVisibilityChange?.(true);
  }

  function close() {
    runToken += 1;
    progress = null;
    floating?.hide?.();
    persistEnabled(false);
    onVisibilityChange?.(false);
  }

  function toggle() {
    if (isVisible()) {
      close();
      return false;
    }
    open();
    return true;
  }

  function setStep(value) {
    const normalized = normalizeDistributionStep(value);
    selectedStep = normalized;
    if (stepInput && doc.activeElement !== stepInput) {
      stepInput.value = String(normalized);
    }
    render();
    return normalized;
  }

  // 支持两种调用模式：
  // 1) 直接传入样本数组（数字或含 clearChance 的房间结果）或完整快照对象；
  // 2) 传入楼层计算选项/无参，使用 skillingSolver + combatRunner 计算当前楼层全量 20×21 样本分布。
  async function updateFromRooms(source = null, options = {}) {
    if (destroyed) return false;

    if (Array.isArray(source)) {
      const context = getFloorContext(options.state || null);
      const chances = [];
      let failedCount = 0;
      for (const item of source) {
        const raw = typeof item === "number" ? item : item?.clearChance;
        if (Number.isFinite(Number(raw))) chances.push(clamp01(Number(raw)));
        else failedCount += 1;
      }
      snapshot = {
        labyrinthSignature: options.labyrinthSignature ?? context?.labyrinthSignature ?? "",
        inputSignature: options.inputSignature ?? "",
        floor: options.floor ?? context?.floor ?? 1,
        minLevel: options.minLevel ?? context?.minLevel ?? 0,
        maxLevel: options.maxLevel ?? context?.maxLevel ?? 0,
        chances,
        failedCount,
        totalCount: source.length,
        calculatedAt: Date.now()
      };
      progress = null;
      render();
      return true;
    }

    if (source && typeof source === "object" && Array.isArray(source.chances)) {
      snapshot = {
        ...source,
        chances: source.chances.map((v) => clamp01(finiteNumber(v, 0))),
        failedCount: Math.max(0, Math.floor(finiteNumber(source.failedCount, 0))),
        totalCount: Math.max(source.chances.length, Math.floor(finiteNumber(source.totalCount, source.chances.length))),
        calculatedAt: source.calculatedAt || Date.now()
      };
      progress = null;
      render();
      return true;
    }

    const opts = source && typeof source === "object" ? { ...source, ...options } : options;
    if (running) return false;
    if (opts.onlyWhenVisible !== false && !isVisible()) return false;

    const state = opts.snapshot?.state || opts.state || stateReader?.getGameState?.() || null;
    const initClientData = opts.initClientData || stateReader?.getInitClientData?.() || null;
    const context = getFloorContext(state);
    if (!state || !context || !initClientData || !skillingSolver || !combatRunner) {
      render();
      return false;
    }

    const inputSignature = String(opts.inputSignature || opts.snapshot?.inputSignature || "");
    if (
      snapshot?.labyrinthSignature === context.labyrinthSignature &&
      (!inputSignature || snapshot.inputSignature === inputSignature)
    ) {
      render();
      return true;
    }

    const entries = getAllDistributionEntries();
    const levels = [];
    for (let lv = context.minLevel; lv <= context.maxLevel; lv += 1) levels.push(lv);
    const totalCount = entries.length * levels.length;
    const maxEnhancementByItem = buildMaxEnhancementByItem(state);
    const labyrinthUpgradeLevels =
      opts.snapshot?.labyrinthUpgradeLevels || resolveUpgradeLevelsWithStorage(state, storage);
    const combatTrials = normalizeCombatSimTrials(AUTOMATION_RECOMMEND_COMBAT_TRIALS);
    const tracker = opts.fingerprintTracker || fingerprintTracker;

    const chances = [];
    let failedCount = 0;
    let completedCount = 0;
    const myRunToken = ++runToken;
    running = true;
    progress = {
      labyrinthSignature: context.labyrinthSignature,
      minLevel: context.minLevel,
      maxLevel: context.maxLevel,
      current: 0,
      total: totalCount
    };
    render();

    const isRunStale = (checkContext = true) =>
      destroyed ||
      Boolean(opts.snapshot?.isStale?.()) ||
      myRunToken !== runToken ||
      (opts.onlyWhenVisible !== false && !isVisible()) ||
      (checkContext && getFloorContext()?.labyrinthSignature !== context.labyrinthSignature);

    try {
      let lastUiAt = 0;
      const clearStatsCache = new Map();
      const syncUi = (force = false) => {
        const now = win?.performance?.now?.() ?? Date.now();
        if (!force && now - lastUiAt < 80) return;
        lastUiAt = now;
        progress = {
          labyrinthSignature: context.labyrinthSignature,
          minLevel: context.minLevel,
          maxLevel: context.maxLevel,
          current: completedCount,
          total: totalCount
        };
        opts.onProgress?.(completedCount, totalCount);
        render();
      };

      const combatTasks = [];
      let sliceStart = win?.performance?.now?.() ?? Date.now();
      const yieldMainThread = () =>
        new Promise((resolve) => {
          (win?.setTimeout || setTimeout)(resolve, 0);
        });

      for (const entry of entries) {
        if (isRunStale(true)) return false;
        if (!entry.isCombat) {
          const skProfile = tracker?.extractSkillingProfile?.(
            state,
            initClientData,
            entry.skillHrid,
            maxEnhancementByItem,
            { labyrinthUpgradeLevels }
          );
          for (const roomLevel of levels) {
            if (isRunStale(false)) return false;
            const room = createAutomationRoomFromEntry(entry, roomLevel);
            try {
              const result = skillingSolver.evaluateSkillingRoom(state, initClientData, room, maxEnhancementByItem, {
                labyrinthUpgradeLevels,
                summaryOnly: true,
                profile: skProfile || null,
                clearStatsCache
              });
              if (result && Number.isFinite(Number(result.clearChance))) {
                chances.push(clamp01(Number(result.clearChance)));
              } else {
                failedCount += 1;
              }
            } catch {
              if (isRunStale(false)) return false;
              failedCount += 1;
            }
            completedCount += 1;
            const sliceNow = win?.performance?.now?.() ?? Date.now();
            if (sliceNow - sliceStart >= 12) {
              syncUi();
              await yieldMainThread();
              if (isRunStale(true)) return false;
              sliceStart = win?.performance?.now?.() ?? Date.now();
            }
          }
          syncUi();
          continue;
        }

        const cbProfile = tracker?.extractCombatProfile?.(
          state,
          initClientData,
          entry.monsterHrid,
          maxEnhancementByItem,
          { labyrinthUpgradeLevels }
        );
        for (const roomLevel of levels) {
          combatTasks.push({ entry, roomLevel, cbProfile: cbProfile || null });
        }
      }

      if (combatTasks.length > 0 && !isRunStale()) {
        let nextTask = 0;
        const lanes = Math.max(1, Math.min(combatTasks.length, Math.floor(opts.parallelism || 1)));
        await Promise.all(
          Array.from({ length: lanes }, async () => {
            while (nextTask < combatTasks.length && !isRunStale()) {
              const { entry, roomLevel, cbProfile } = combatTasks[nextTask++];
              const room = createAutomationRoomFromEntry(entry, roomLevel);
              try {
                const result = await combatRunner.evaluateCombatRoom(
                  state,
                  initClientData,
                  room,
                  maxEnhancementByItem,
                  null,
                  combatTrials,
                  `distribution:${context.labyrinthSignature}:${entry.key}:${roomLevel}`,
                  {
                    labyrinthUpgradeLevels,
                    profile: cbProfile,
                    parallel: true,
                    allowBaseCurveHit: true,
                    priority: 1,
                    isRunStale
                  }
                );
                if (isRunStale()) return;
                if (result && Number.isFinite(Number(result.clearChance))) {
                  chances.push(clamp01(Number(result.clearChance)));
                } else {
                  failedCount += 1;
                }
              } catch {
                if (isRunStale()) return;
                failedCount += 1;
              }
              completedCount += 1;
              syncUi();
            }
          })
        );
      }

      if (isRunStale()) return false;
      syncUi(true);
      snapshot = {
        inputSignature,
        labyrinthSignature: context.labyrinthSignature,
        floor: context.floor,
        minLevel: context.minLevel,
        maxLevel: context.maxLevel,
        chances,
        failedCount,
        totalCount,
        calculatedAt: Date.now()
      };
      return true;
    } finally {
      running = false;
      progress = null;
      render();
    }
  }

  function resetForCharacterSwitch() {
    if (destroyed) return;
    runToken += 1;
    running = false;
    progress = null;
    snapshot = null;
    enabledIdentity = undefined;
    if (isVisible()) render(true);
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    runToken += 1;
    running = false;
    progress = null;
    snapshot = null;
    floating?.destroy?.();
    floating = null;
    stepInput = null;
    metaEl = null;
    listEl = null;
  }

  return Object.freeze({
    open,
    close,
    toggle,
    isVisible,
    isEnabled: () => enabledState,
    restoreEnabled,
    updateFromRooms,
    setStep,
    resetForCharacterSwitch,
    destroy
  });
}
