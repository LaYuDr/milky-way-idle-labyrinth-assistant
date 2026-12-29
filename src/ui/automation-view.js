// 迷宫自动化页估算与推荐控制视图（纯 ESM）：
// - 彻底消灭先建旧 DOM 再删改重排：一次性构建最终平铺推荐控制条、经验目标区与预填开关；
// - 合并估算列与推荐列的事件绑定与单元格渲染（单表委托 contextmenu + 统一 setElementTooltip 浮窗）；
// - 删除空桩 applyAutomationWideLayout / clearAutomationWideLayout / updateAutomationSkipHeaderText；
// - 整合 recommendation-prefill.js：不再自建全文档 MutationObserver，随统一调度器 refresh() 同步；
//   仅在用户点击当前行原生“编辑”按钮时写入本地推荐值，绝不自动保存或提交。

import { PHONE_MEDIA } from "./theme.js";
import {
  DEFAULT_AUTOMATION_COMBAT_SIM_TRIALS,
  DEFAULT_AUTOMATION_TARGET_SECONDS,
  DEFAULT_AUTOMATION_TARGET_WIN_RATE,
  DOM_CLASSES,
  DOM_IDS,
  ETA_INFINITE_TEXT,
  LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES,
  LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES,
  MAX_AUTOMATION_TARGET_SECONDS,
  STORAGE_KEYS,
  normalizeAutomationTargetSeconds,
  normalizeAutomationTargetWinRate,
  t
} from "../core/config.js";
import { clamp01, finiteNumber, toPascalCase } from "../core/utils.js";
import {
  computeAutomationMaxFloorByRoomLevel,
  computeAutomationTargetRoomLevel,
  createAutomationRoomFromEntry,
  formatAutomationSignedDelta,
  getAutomationRoomLabel,
  getAutomationRoomTypeEntries,
  resolveAutomationEffectiveLevel,
  resolveAutomationRoomLoadoutId,
  resolveAutomationSkipThreshold
} from "../features/automation-solver.js";
import {
  adaptRecommendationForPrefill,
  experienceInputToTarget,
  experienceTargetToInput,
  parsePrefillSettingText
} from "../features/results-store.js";
import { getSkillNameByHrid } from "../live/room-log.js";
import { ensureThemeStyle } from "./theme.js";

const TABLE_SELECTOR = 'table[class*="LabyrinthPanel_automationTable"]';
const THRESHOLD_SELECTOR = '[class*="LabyrinthPanel_skipThreshold"]';
const THRESHOLD_INPUT_SELECTOR = '[class*="LabyrinthPanel_thresholdInputContainer"] input';
const EXPERIENCE_FORM_ID = "mwi-labyrinth-calc-experience-goals";
const PREFILL_TOGGLE_CLASS = "mwi-labyrinth-calc-prefill-toggle";
const CONTROL_CLASS = DOM_CLASSES.AUTO_ESTIMATE_CONTROL;
const ROOM_KEY_ATTR = "data-mwi-labyrinth-calc-auto-room-key";
const ESTIMATE_TOKEN_ATTR = "data-mwi-labyrinth-calc-auto-estimate-token";
const RECOMMEND_TOKEN_ATTR = "data-mwi-labyrinth-calc-auto-recommend-token";
const RECOMMEND_SETTING_ATTR = "data-mwi-labyrinth-calc-recommend-setting";
const ADJUST_ATTR = "data-mwi-labyrinth-adjust";
const GROUP_START_ATTR = "data-mwi-labyrinth-combat-start";
const ROOM_GROUP_ATTR = "data-mwi-labyrinth-room-group";

const ALL_ROOM_TYPES = Object.freeze([
  ...LABYRINTH_AUTOMATION_SKILL_ROOM_TYPES.map((entry) => ({ ...entry, isCombat: false })),
  ...LABYRINTH_AUTOMATION_COMBAT_ROOM_TYPES.map((entry) => ({ ...entry, isCombat: true }))
]);

const NOT_MET_MESSAGES = new Set([
  "未达标",
  "扫描范围内未达标",
  "未找到达到目标的等级",
  "No level in range exceeds goal",
  "No level meets the target"
]);

function isLabyrinthPanelInstance(value) {
  return Boolean(
    value &&
    typeof value === "object" &&
    typeof value.getSkillingRoomTypes === "function" &&
    typeof value.getCombatRoomTypes === "function"
  );
}

function findLabyrinthPanelInstanceFromFiber(rootFiber) {
  if (!rootFiber || typeof rootFiber !== "object") return null;
  let ancestor = rootFiber;
  for (let depth = 0; ancestor && typeof ancestor === "object" && depth < 16; depth += 1) {
    if (isLabyrinthPanelInstance(ancestor.stateNode)) return ancestor.stateNode;
    ancestor = ancestor.return;
  }
  const queue = [rootFiber];
  const visited = new Set();
  let steps = 0;
  for (let head = 0; head < queue.length && steps < 12000; head += 1) {
    const fiber = queue[head];
    if (!fiber || typeof fiber !== "object" || visited.has(fiber)) continue;
    visited.add(fiber);
    steps += 1;
    if (isLabyrinthPanelInstance(fiber.stateNode)) return fiber.stateNode;
    if (fiber.child) queue.push(fiber.child);
    if (fiber.sibling) queue.push(fiber.sibling);
  }
  return null;
}

export function getAutomationAdjustment(current, recommendation) {
  const target = recommendation?.levelDelta + 1;
  if (
    recommendation?.status !== "ready" ||
    !Number.isSafeInteger(current) ||
    !Number.isSafeInteger(target) ||
    target < -999 ||
    target > 999 ||
    current === target
  ) {
    return null;
  }
  return { target, difference: target - current, direction: target > current ? "up" : "down" };
}

function parseSkipThresholdFromRow(row) {
  if (!row) return NaN;
  const cell = row.cells?.[2] ?? row.children?.[2] ?? row.querySelectorAll("td")?.[2];
  const rawText = String(cell?.textContent || "");
  const match = rawText.match(/-?\d+/);
  return match ? Math.floor(finiteNumber(Number(match[0]), NaN)) : NaN;
}

function formatCurveActionLabel(status) {
  const total = Math.max(1, Number(status?.totalMonsters) || 10);
  const ready = Math.max(0, Math.min(total, Number(status?.readyMonsters) || 0));
  if (status?.running) return `曲线表 ${ready}/${total} · 暂停`;
  if (status?.stage === "ready" && ready >= total) return `曲线表 ${ready}/${total} 已就绪`;
  if (status?.paused) return `曲线表 ${ready}/${total} · 继续`;
  return `预建曲线表 (${ready}/${total})`;
}

export function readRowRecommendationForPrefill(row) {
  const cells = row.querySelectorAll(`td.${DOM_CLASSES.AUTO_RECOMMEND_CELL}`);
  if (cells.length !== 1) return null;
  const cell = cells[0];
  if (typeof cell.getClientRects === "function" && !cell.getClientRects().length) return null;
  const text = (cell.querySelector("strong") || cell).textContent.trim();
  const setting = cell.getAttribute(RECOMMEND_SETTING_ATTR);
  const token = cell.getAttribute(RECOMMEND_TOKEN_ATTR);
  if (!setting || !token) return null;
  const parsed = parsePrefillSettingText(text, setting);
  if (!parsed) return null;
  return {
    value: parsed.value,
    text: parsed.text,
    token,
    key: cell.getAttribute(ROOM_KEY_ATTR)
  };
}

export function createAutomationView({
  doc = globalThis.document,
  win = globalThis.window || globalThis,
  stateReader = null,
  automationSolver = null,
  resultsStore = null,
  previewTooltip = null,
  externalBridge = null,
  companionTools = null,
  storage = null,
  curveEngine = null,
  getIdentity = null,
  combatTrials = DEFAULT_AUTOMATION_COMBAT_SIM_TRIALS
} = {}) {
  const abortController = typeof AbortController === "function" ? new AbortController() : null;
  const estimateByKey = new Map();
  const savedThresholds = new WeakMap();
  const boundTables = new WeakSet();
  const boundPreviewMeta = new WeakMap();
  const spriteCache = { skill: "", monster: "" };

  let cachedTableEl = null;
  let cachedPanelEl = null;
  let cachedPanelFiberKey = "";
  let cachedPanelInstance = null;
  let cachedPanelFailEl = null;
  let cachedPanelFailUntil = 0;
  let lastSpriteFallbackScanAt = 0;
  let lastCurveBtnSig = "";
  let lastStatusSig = "";
  let lastStatusPaintAt = 0;

  let estimateColumnEnabled = false;
  let recommendColumnEnabled = false;
  let running = false;
  let runningMode = "";
  let recommendBasis = "winRate";
  let statusMessage = t("pending");
  let lastEntries = [];
  let controlRoot = null;
  let prefillToggleLabel = null;
  let prefillEnabled = resultsStore?.getPrefillEnabled ? resultsStore.getPrefillEnabled() : true;
  let pendingPrefill = null;
  let destroyed = false;

  // 控制条内部关键节点引用（一次性创建，免重复 querySelector）
  let ui = null;

  const resolveIdentity = () => {
    if (typeof getIdentity === "function") return String(getIdentity() || "");
    const state = stateReader?.getGameState?.();
    return String(state?.character?.id ?? state?.characterId ?? "");
  };

  function listen(target, type, handler, capture = false) {
    if (!target || typeof target.addEventListener !== "function") return;
    target.addEventListener(type, handler, abortController ? { capture, signal: abortController.signal } : capture);
  }

  function getLabyrinthPanelInstance() {
    let panelEl = cachedPanelEl && cachedPanelEl.isConnected ? cachedPanelEl : null;
    if (panelEl && isLabyrinthPanelInstance(cachedPanelInstance)) {
      return cachedPanelInstance;
    }
    if (!panelEl) {
      panelEl = doc?.querySelector?.('div[class*="LabyrinthPanel_labyrinthPanel"]') || null;
      cachedPanelEl = panelEl;
      cachedPanelFiberKey = "";
      cachedPanelInstance = null;
    }
    if (!panelEl) return null;
    const now = Date.now();
    if (panelEl === cachedPanelFailEl && now < cachedPanelFailUntil) {
      return null;
    }
    let reactKey = cachedPanelFiberKey;
    if (!reactKey || !(reactKey in panelEl)) {
      reactKey = Object.keys(panelEl).find((k) => k.startsWith("__reactFiber$")) || "";
      cachedPanelFiberKey = reactKey;
    }
    if (!reactKey) {
      cachedPanelFailEl = panelEl;
      cachedPanelFailUntil = now + 2000;
      return null;
    }
    cachedPanelInstance = findLabyrinthPanelInstanceFromFiber(panelEl[reactKey]);
    if (!cachedPanelInstance) {
      cachedPanelFailEl = panelEl;
      cachedPanelFailUntil = now + 2000;
      return null;
    }
    cachedPanelFailEl = null;
    cachedPanelFailUntil = 0;
    return cachedPanelInstance;
  }

  function getAutomationTable() {
    if (!doc) return null;
    if (cachedTableEl?.isConnected && cachedTableEl.matches?.(TABLE_SELECTOR)) return cachedTableEl;
    const direct = doc.querySelector(TABLE_SELECTOR);
    if (direct) {
      cachedTableEl = direct;
      return direct;
    }
    const panel = doc.querySelector('div[class*="LabyrinthPanel_labyrinthPanel"]');
    if (!panel) {
      cachedTableEl = null;
      return null;
    }
    for (const table of panel.querySelectorAll("table")) {
      const headers = [...table.querySelectorAll("thead th")].map((th) => String(th.textContent || "").trim());
      if (!headers.length) continue;
      const hasRoomType = headers.some((txt) => /房间类型|room\s*type/i.test(txt));
      const hasSkip = headers.some((txt) => /跳过如果高出等级|跳过等级|skip.*level|skip\s*if/i.test(txt));
      if (hasRoomType && hasSkip) {
        cachedTableEl = table;
        return table;
      }
    }
    cachedTableEl = null;
    return null;
  }

  function getAutomationSection(table) {
    if (!table) return null;
    return table.closest?.('[class*="LabyrinthPanel_automationSection"]') || table.parentElement || null;
  }

  // ---------- 持久化设置读写（胜率% / 耗时秒） ----------

  function loadTargetWinRate() {
    try {
      const raw = storage?.getItem?.(STORAGE_KEYS.AUTO_TARGET_WIN_RATE);
      if (raw !== null && raw !== undefined && raw !== "") {
        return normalizeAutomationTargetWinRate(Number(raw));
      }
    } catch {
      /* 忽略 */
    }
    return DEFAULT_AUTOMATION_TARGET_WIN_RATE;
  }

  function saveTargetWinRate(value) {
    const normalized = normalizeAutomationTargetWinRate(value);
    try {
      storage?.setItem?.(STORAGE_KEYS.AUTO_TARGET_WIN_RATE, String(normalized));
    } catch {
      /* 忽略 */
    }
    return normalized;
  }

  function loadTargetSeconds() {
    try {
      const raw = storage?.getItem?.(STORAGE_KEYS.AUTO_TARGET_SECONDS);
      if (raw !== null && raw !== undefined && raw !== "") {
        return normalizeAutomationTargetSeconds(Number(raw));
      }
    } catch {
      /* 忽略 */
    }
    return DEFAULT_AUTOMATION_TARGET_SECONDS;
  }

  function saveTargetSeconds(value) {
    const normalized = normalizeAutomationTargetSeconds(value);
    try {
      storage?.setItem?.(STORAGE_KEYS.AUTO_TARGET_SECONDS, String(normalized));
    } catch {
      /* 忽略 */
    }
    return normalized;
  }

  // ---------- 推荐等级预填写（整合 recommendation-prefill.js，零全文档 Observer） ----------

  function cancelPendingPrefill() {
    if (!pendingPrefill) return;
    pendingPrefill.observer.disconnect();
    win.clearTimeout?.(pendingPrefill.timer);
    pendingPrefill = null;
  }

  function attemptPrefillRow() {
    if (!pendingPrefill) return;
    if (!prefillEnabled) {
      cancelPendingPrefill();
      return;
    }
    const { row, recommendation } = pendingPrefill;
    const current = readRowRecommendationForPrefill(row);
    if (
      !row.isConnected ||
      !current ||
      current.value !== recommendation.value ||
      current.token !== recommendation.token ||
      current.key !== recommendation.key
    ) {
      cancelPendingPrefill();
      return;
    }
    const inputs = row.querySelectorAll(THRESHOLD_INPUT_SELECTOR);
    if (inputs.length !== 1) return;
    const input = inputs[0];
    // 单次点击仅写入一次，立即释放观察器，后续用户输入或重新计算绝不覆盖
    cancelPendingPrefill();
    if (input.disabled || input.readOnly || input.type !== "number") return;
    const numeric = Number(recommendation.value);
    if ((input.min !== "" && numeric < Number(input.min)) || (input.max !== "" && numeric > Number(input.max))) {
      return;
    }
    // 仅更新原生未保存草稿输入值并通知 React onChange，绝不调用保存句柄或提交接口
    const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, "value")?.set;
    if (!setter) return;
    setter.call(input, recommendation.value);
    input.dispatchEvent(new win.Event("input", { bubbles: true }));
  }

  function onDocumentClickForPrefill(event) {
    cancelPendingPrefill();
    if (destroyed || !prefillEnabled) return;
    const button = event.target?.closest?.('button, [role="button"], [class*="Button_button__"]');
    if (!button || button.disabled || button.getAttribute("aria-disabled") === "true") return;
    if (!/^(编辑|Edit)$/i.test(button.textContent.trim())) return;
    const threshold = button.closest(THRESHOLD_SELECTOR);
    const row = threshold?.closest("tr");
    if (!row?.closest(TABLE_SELECTOR) || row.querySelector(THRESHOLD_INPUT_SELECTOR)) return;
    const recommendation = readRowRecommendationForPrefill(row);
    if (!recommendation) return;
    if (typeof win.MutationObserver !== "function") return;
    const rowObserver = new win.MutationObserver(attemptPrefillRow);
    pendingPrefill = {
      row,
      recommendation,
      observer: rowObserver,
      timer: win.setTimeout(cancelPendingPrefill, 1000)
    };
    rowObserver.observe(row, { childList: true, subtree: true, characterData: true, attributes: true });
  }

  function onDocumentInputForPrefill(event) {
    if (pendingPrefill?.row.contains(event.target)) cancelPendingPrefill();
  }

  listen(doc, "click", onDocumentClickForPrefill, true);
  listen(doc, "input", onDocumentInputForPrefill, true);

  function ensurePrefillToggle(table) {
    if (!table || destroyed) return;
    prefillEnabled = resultsStore?.getPrefillEnabled ? resultsStore.getPrefillEnabled() : prefillEnabled;
    if (!prefillToggleLabel) {
      const label = doc.createElement("label");
      label.className = PREFILL_TOGGLE_CLASS;
      label.title = "仅在推荐等级列可见时预填。同屏编辑沿用已保存的跳过等级。修改后需手动保存。";
      const checkbox = doc.createElement("input");
      checkbox.type = "checkbox";
      checkbox.checked = prefillEnabled;
      const caption = doc.createElement("span");
      caption.textContent = "编辑时自动预填推荐等级";
      label.append(checkbox, caption);
      listen(checkbox, "change", () => {
        prefillEnabled = checkbox.checked;
        cancelPendingPrefill();
        const saved = resultsStore?.setPrefillEnabled ? resultsStore.setPrefillEnabled(prefillEnabled) : true;
        label.title =
          saved === false
            ? "预填开关保存失败，本次会话仍有效。"
            : "仅在推荐等级列可见时预填。同屏编辑沿用已保存的跳过等级。修改后需手动保存。";
      });
      prefillToggleLabel = label;
    }
    const checkbox = prefillToggleLabel.querySelector("input");
    if (checkbox && checkbox.checked !== prefillEnabled) checkbox.checked = prefillEnabled;
    if (table.previousElementSibling !== prefillToggleLabel) {
      table.before(prefillToggleLabel);
    }
  }

  // ---------- 一次性平铺控制条构建（无二次删改重排） ----------

  function syncCurveActionButton(status = curveEngine?.getPrecomputeStatus?.()) {
    if (!ui?.curveButton) return;
    const label = formatCurveActionLabel(status);
    const stage = String(status?.stage || "idle");
    const sig = `${label}|${stage}`;
    if (sig === lastCurveBtnSig) return;
    lastCurveBtnSig = sig;
    ui.curveButton.textContent = label;
    ui.curveButton.dataset.stage = stage;
  }

  const unsubCurveStatus = curveEngine?.onStatusChange?.((nextStatus) => {
    if (!destroyed) syncCurveActionButton(nextStatus);
  });

  function syncExperienceSpriteIcons(form) {
    if (!form || !doc) return;
    if (
      spriteCache.skill &&
      spriteCache.monster &&
      form.dataset.skillSpriteBase === spriteCache.skill &&
      form.dataset.monsterSpriteBase === spriteCache.monster
    ) {
      return;
    }
    const specs = [
      ["skill", /\/skills_sprite[^/#]*\.svg#/],
      ["monster", /\/combat_monsters_sprite[^/#]*\.svg#/]
    ];
    let panelUses = null;
    let docUses = null;
    const findInList = (list, pattern) =>
      list.find((node) => {
        const href = node.getAttribute("href") || node.getAttribute("xlink:href") || "";
        return !form.contains(node) && pattern.test(href);
      });

    for (const [kind, pattern] of specs) {
      let base = spriteCache[kind];
      if (!base) {
        if (!panelUses) {
          const panelRoot =
            (cachedPanelEl && cachedPanelEl.isConnected ? cachedPanelEl : null) ||
            doc.querySelector?.('div[class*="LabyrinthPanel_labyrinthPanel"]') ||
            null;
          panelUses = panelRoot ? [...panelRoot.querySelectorAll("svg use")] : [];
        }
        let nativeIcon = findInList(panelUses, pattern);
        if (!nativeIcon) {
          const now = Date.now();
          if (docUses === null && now - lastSpriteFallbackScanAt >= 5000) {
            lastSpriteFallbackScanAt = now;
            docUses = [...doc.querySelectorAll("svg use")];
          }
          if (docUses) nativeIcon = findInList(docUses, pattern);
        }
        if (!nativeIcon) continue;
        const href = nativeIcon.getAttribute("href") || nativeIcon.getAttribute("xlink:href") || "";
        base = href.slice(0, href.indexOf("#"));
        spriteCache[kind] = base;
      }
      const attr = kind === "skill" ? "skillSpriteBase" : "monsterSpriteBase";
      if (form.dataset[attr] === base) continue;
      for (const use of form.querySelectorAll(`use[data-${kind}]`)) {
        const nextHref = `${base}#${use.dataset[kind]}`;
        if (use.getAttribute("href") !== nextHref) use.setAttribute("href", nextHref);
        use.parentElement?.style?.removeProperty("display");
      }
      form.dataset[attr] = base;
    }
  }

  function syncExperienceSettingsUi() {
    if (!ui || destroyed) return;
    const currentId = resolveIdentity();
    const targets = resultsStore?.getExperienceTargets?.() || {};
    if (ui.experienceForm.dataset.character !== currentId) {
      ui.experienceForm.dataset.character = currentId;
      for (const input of ui.experienceInputs) {
        input.value = experienceTargetToInput(targets[input.dataset.skill]);
      }
    }
    const mode = resultsStore?.getExperienceScanMode?.() || "quick";
    ui.scanCheckbox.checked = mode === "full";
    const scanTip =
      mode === "full" ? "战斗：扫描全部等级（耗时较长）" : "战斗：连续 6 级未达标即停（可能漏掉后续达标等级）";
    if (ui.scanLabel.title !== scanTip) {
      ui.scanLabel.title = scanTip;
      ui.scanCheckbox.title = scanTip;
    }
    if (ui.precisionCheckbox && curveEngine?.getFullPrecisionSetting) {
      ui.precisionCheckbox.checked = Boolean(curveEngine.getFullPrecisionSetting());
    }
    ui.expSaveWarning.hidden = !Boolean(resultsStore?.hasExperienceStorageError?.());
  }

  function syncCompanionBanner() {
    if (!companionTools || !controlRoot || !ui) return;
    const state = stateReader?.getGameState?.() || null;
    const panel = getLabyrinthPanelInstance();
    companionTools.ensureBanner(controlRoot, {
      inlineHost: ui.titleGroup,
      isRunning: running,
      evaluationContext: {
        recommendationMap: resultsStore?.getRecommendationMap?.() || null,
        estimateMap: estimateByKey,
        showRecommend: recommendColumnEnabled,
        showEstimate: estimateColumnEnabled,
        resolveLoadoutId: state ? (key) => resolveAutomationRoomLoadoutId(panel, key, state) : null
      }
    });
  }

  function buildControlOnce() {
    const root = doc.createElement("div");
    root.id = DOM_IDS.AUTO_ESTIMATE_CONTROL;
    root.className = CONTROL_CLASS;

    // 1. 顶部标题与操作栏
    const heading = doc.createElement("div");
    heading.className = "mwi-labyrinth-calc-auto-heading";

    const titleGroup = doc.createElement("div");
    titleGroup.className = "mwi-labyrinth-calc-auto-title-group";
    const title = doc.createElement("h3");
    title.textContent = "房间推荐";
    titleGroup.append(title);

    const actions = doc.createElement("div");
    actions.className = "mwi-labyrinth-calc-auto-actions";

    let curveButton = null;
    let precisionCheckbox = null;
    if (curveEngine) {
      curveButton = doc.createElement("button");
      curveButton.type = "button";
      curveButton.className = "mwi-labyrinth-calc-curve-action";
      curveButton.title = "1~300 级战斗曲线本地缓存：建好后走迷宫与推荐直接查表，仅改配装或属性时重算受影响的怪物";
      listen(curveButton, "click", () => {
        if (curveEngine.getPrecomputeStatus?.()?.running) curveEngine.pauseBackgroundPrecompute?.();
        else curveEngine.triggerBackgroundPrecompute?.();
        syncCurveActionButton();
      });

      const precisionLabel = doc.createElement("label");
      precisionLabel.className = "mwi-labyrinth-calc-curve-precision";
      precisionLabel.title = "后台 1~300 级战斗曲线表全部按满场数精算；默认仅精算胜率过渡区（±15 级）。";
      precisionCheckbox = doc.createElement("input");
      precisionCheckbox.type = "checkbox";
      precisionCheckbox.dataset.curveFullPrecision = "";
      precisionCheckbox.title = precisionLabel.title;
      const precisionCaption = doc.createElement("span");
      precisionCaption.textContent = "曲线全精算";
      precisionLabel.append(precisionCheckbox, precisionCaption);
      listen(precisionCheckbox, "change", () => {
        curveEngine.setFullPrecisionSetting?.(precisionCheckbox.checked);
        const liveState = stateReader?.getGameState?.();
        if (liveState?.characterLabyrinth) curveEngine.scheduleBackgroundPrecompute?.(liveState);
      });
      actions.append(curveButton, precisionLabel);
    }

    const calcButton = doc.createElement("button");
    calcButton.type = "button";
    calcButton.className = `${CONTROL_CLASS}__button`;
    calcButton.textContent = t("calcChance");
    listen(calcButton, "click", () => void runEstimate());

    const stopButton = doc.createElement("button");
    stopButton.type = "button";
    stopButton.className = "mwi-labyrinth-calc-experience-stop";
    stopButton.textContent = "停止";
    stopButton.hidden = true;
    listen(stopButton, "click", () => {
      automationSolver?.cancel?.();
      stopButton.disabled = true;
    });

    actions.append(calcButton, stopButton);
    heading.append(titleGroup, actions);

    // 2. 胜率% / 耗时秒平铺推荐工具条
    const toolbar = doc.createElement("div");
    toolbar.className = "mwi-labyrinth-calc-auto-toolbar";

    const rateMethod = doc.createElement("div");
    rateMethod.className = "mwi-labyrinth-calc-auto-method";
    const rateGroup = doc.createElement("div");
    rateGroup.className = `${CONTROL_CLASS}__settings mwi-labyrinth-calc-auto-target`;
    const rateLabel = doc.createElement("span");
    rateLabel.className = `${CONTROL_CLASS}__target-rate-label`;
    rateLabel.textContent = t("targetWinRate");
    const rateInput = doc.createElement("input");
    rateInput.type = "number";
    rateInput.className = `${CONTROL_CLASS}__target-rate-input`;
    rateInput.min = "0";
    rateInput.max = "100";
    rateInput.step = "0.1";
    rateInput.inputMode = "decimal";
    rateInput.value = String(loadTargetWinRate());
    rateInput.setAttribute("aria-label", "目标胜率 (%)");
    rateGroup.append(rateLabel, rateInput);

    const rateButton = doc.createElement("button");
    rateButton.type = "button";
    rateButton.className = `${CONTROL_CLASS}__button ${CONTROL_CLASS}__recommend-button mwi-labyrinth-calc-auto-primary`;
    rateButton.dataset.mwiLabMode = "winRate";
    rateButton.textContent = t("recommendDelta");
    listen(rateButton, "click", () => void runRecommend("winRate"));
    rateMethod.append(rateGroup, rateButton);

    const syncTargetRate = (finalize) => {
      const raw = String(rateInput.value ?? "").trim();
      const parsed = raw ? Number(raw) : NaN;
      if (!Number.isFinite(parsed)) {
        if (finalize) rateInput.value = String(saveTargetWinRate(DEFAULT_AUTOMATION_TARGET_WIN_RATE));
        return;
      }
      const normalized = saveTargetWinRate(parsed);
      if (finalize) rateInput.value = String(normalized);
    };
    listen(rateInput, "input", () => syncTargetRate(false));
    listen(rateInput, "change", () => syncTargetRate(true));
    listen(rateInput, "blur", () => syncTargetRate(true));

    const secMethod = doc.createElement("div");
    secMethod.className = "mwi-labyrinth-calc-auto-method";
    const secGroup = doc.createElement("div");
    secGroup.className = `${CONTROL_CLASS}__settings mwi-labyrinth-calc-auto-target`;
    const secLabel = doc.createElement("span");
    secLabel.className = `${CONTROL_CLASS}__target-seconds-label`;
    secLabel.textContent = t("targetSeconds");
    const secInput = doc.createElement("input");
    secInput.type = "number";
    secInput.className = `${CONTROL_CLASS}__target-seconds-input`;
    secInput.min = "1";
    secInput.max = String(MAX_AUTOMATION_TARGET_SECONDS);
    secInput.step = "1";
    secInput.inputMode = "numeric";
    secInput.value = String(loadTargetSeconds());
    secInput.title = t("targetSecondsHint");
    secInput.setAttribute("aria-label", "目标耗时 (秒)");
    secGroup.append(secLabel, secInput);

    const secButton = doc.createElement("button");
    secButton.type = "button";
    secButton.className = `${CONTROL_CLASS}__button ${CONTROL_CLASS}__recommend-seconds-button mwi-labyrinth-calc-auto-primary`;
    secButton.dataset.mwiLabMode = "seconds";
    secButton.textContent = t("recommendBySeconds");
    listen(secButton, "click", () => void runRecommend("seconds"));
    secMethod.append(secGroup, secButton);

    listen(secInput, "input", () => {
      const raw = String(secInput.value ?? "").trim();
      if (raw && Number.isFinite(Number(raw)) && Number(raw) > 0) saveTargetSeconds(Number(raw));
    });
    const finalizeSeconds = () => {
      const raw = String(secInput.value ?? "").trim();
      secInput.value = String(saveTargetSeconds(raw === "" ? NaN : Number(raw)));
    };
    listen(secInput, "change", finalizeSeconds);
    listen(secInput, "blur", finalizeSeconds);

    toolbar.append(rateMethod, secMethod);

    // 3. 经验目标区（直接展开，不折叠）
    const experienceForm = doc.createElement("section");
    experienceForm.id = EXPERIENCE_FORM_ID;
    experienceForm.setAttribute("aria-labelledby", `${EXPERIENCE_FORM_ID}-title`);

    const expHeading = doc.createElement("div");
    expHeading.className = "mwi-labyrinth-calc-experience-heading";
    const expTitle = doc.createElement("h4");
    expTitle.id = `${EXPERIENCE_FORM_ID}-title`;
    expTitle.textContent = "经验目标 (K/h)";

    const expTools = doc.createElement("div");
    expTools.className = "mwi-labyrinth-calc-experience-tools";

    const scanLabel = doc.createElement("label");
    scanLabel.className = "mwi-labyrinth-calc-experience-scan";
    const scanCheckbox = doc.createElement("input");
    scanCheckbox.type = "checkbox";
    scanCheckbox.dataset.experienceFullScan = "";
    const scanCaption = doc.createElement("span");
    scanCaption.textContent = "完整扫描";
    scanLabel.append(scanCheckbox, scanCaption);
    listen(scanCheckbox, "change", () => {
      resultsStore?.saveExperienceScanMode?.(scanCheckbox.checked ? "full" : "quick");
      syncExperienceSettingsUi();
    });

    const expButton = doc.createElement("button");
    expButton.type = "button";
    expButton.className = "mwi-labyrinth-calc-experience-recommend mwi-labyrinth-calc-auto-primary";
    expButton.dataset.mwiLabMode = "experience";
    expButton.textContent = "按经验推荐";
    listen(expButton, "click", () => void runRecommend("experience"));

    expTools.append(scanLabel, expButton);
    expHeading.append(expTitle, expTools);

    const expSaveWarning = doc.createElement("div");
    expSaveWarning.dataset.experienceSaveError = "";
    expSaveWarning.className = "mwi-labyrinth-calc-experience-save-error";
    expSaveWarning.setAttribute("role", "status");
    expSaveWarning.hidden = true;
    const warnMsg = doc.createElement("span");
    warnMsg.textContent = "经验设置保存失败，修改已保留。";
    const retrySaveBtn = doc.createElement("button");
    retrySaveBtn.type = "button";
    retrySaveBtn.textContent = "重试保存";
    listen(retrySaveBtn, "click", () => {
      resultsStore?.persistExperienceSettings?.();
      syncExperienceSettingsUi();
    });
    expSaveWarning.append(warnMsg, retrySaveBtn);

    const expGrid = doc.createElement("div");
    expGrid.className = "mwi-labyrinth-calc-experience-inputs";
    const buildGroup = (kind, headingText, titleTip = "") => {
      const group = doc.createElement("div");
      group.className = "mwi-labyrinth-calc-experience-group";
      group.dataset.group = kind;
      const head = doc.createElement("div");
      head.className =
        kind === "life" ? "mwi-labyrinth-calc-life-goals-heading" : "mwi-labyrinth-calc-combat-goals-heading";
      head.textContent = headingText;
      if (titleTip) head.title = titleTip;
      const list = doc.createElement("div");
      list.className = "mwi-labyrinth-calc-experience-list";
      group.append(head, list);
      expGrid.append(group);
      return list;
    };

    const lifeList = buildGroup("life", "生活");
    const combatList = buildGroup("combat", "战斗", "七项战斗技能总经验（K/h），含失败与入场耗时");
    const initClientData = stateReader?.getInitClientData?.() || null;
    const experienceInputs = [];

    for (const entry of ALL_ROOM_TYPES) {
      const label = doc.createElement("label");
      const name = doc.createElement("span");
      name.className = "mwi-labyrinth-calc-experience-skill";
      const skillName = entry.isCombat
        ? getAutomationRoomLabel(entry, initClientData)
        : getSkillNameByHrid(entry.skillHrid);
      name.textContent = skillName;

      const icon = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
      icon.setAttribute("aria-hidden", "true");
      icon.setAttribute("focusable", "false");
      icon.classList.add("mwi-labyrinth-calc-experience-icon");
      icon.style.display = "none";
      const use = doc.createElementNS("http://www.w3.org/2000/svg", "use");
      if (entry.isCombat) use.dataset.monster = entry.key;
      else use.dataset.skill = entry.key;
      use.setAttribute("width", "100%");
      use.setAttribute("height", "100%");
      icon.append(use);
      name.prepend(icon);

      const input = doc.createElement("input");
      input.type = "number";
      input.min = "0";
      input.step = "any";
      input.placeholder = "—";
      input.inputMode = "decimal";
      input.dataset.skill = entry.key;
      input.setAttribute("aria-label", `${skillName} 目标经验 (K/h)`);
      listen(input, "input", () => {
        const target = experienceInputToTarget(input.value);
        resultsStore?.saveExperienceTarget?.(entry.key, target);
        input.setCustomValidity(
          input.validity.badInput || (input.value && target === null) ? "请输入不小于 0 的数值（K/h）" : ""
        );
        syncExperienceSettingsUi();
      });

      experienceInputs.push(input);
      label.append(name, input);
      (entry.isCombat ? combatList : lifeList).append(label);
    }

    experienceForm.append(expHeading, expSaveWarning, expGrid);

    // 4. 状态提示行
    const statusNode = doc.createElement("span");
    statusNode.className = `${CONTROL_CLASS}__status mwi-labyrinth-calc-auto-status`;
    statusNode.setAttribute("role", "status");
    statusNode.textContent = t("pending");
    statusNode.hidden = true;

    root.append(heading, toolbar, experienceForm, statusNode);

    ui = {
      titleGroup,
      curveButton,
      precisionCheckbox,
      calcButton,
      stopButton,
      rateInput,
      rateButton,
      secInput,
      secButton,
      experienceForm,
      experienceInputs,
      scanLabel,
      scanCheckbox,
      expButton,
      expSaveWarning,
      statusNode
    };

    return root;
  }

  function ensureControl(section, table) {
    if (!section || destroyed) return null;
    ensureThemeStyle(doc);
    if (!controlRoot) {
      controlRoot = buildControlOnce();
    }
    let anchor = table;
    while (anchor && anchor.parentElement !== section) anchor = anchor.parentElement;
    if (anchor?.previousElementSibling?.classList?.contains(PREFILL_TOGGLE_CLASS)) {
      anchor = anchor.previousElementSibling;
    }
    if (controlRoot.parentElement !== section) {
      section.insertBefore(controlRoot, anchor || null);
    }
    syncExperienceSpriteIcons(ui.experienceForm);
    syncExperienceSettingsUi();
    return controlRoot;
  }

  // ---------- 合并后的表格列渲染与统一预览/右键绑定 ----------

  function resolveRoomForCell(roomTypeKey, record) {
    const entry =
      lastEntries.find((item) => item.key === roomTypeKey) || ALL_ROOM_TYPES.find((item) => item.key === roomTypeKey);
    if (!entry) return null;
    const state = stateReader?.getGameState?.() || null;
    const initClientData = stateReader?.getInitClientData?.() || null;
    let roomLevel = Number(record?.roomLevel);
    if (!Number.isFinite(roomLevel) || roomLevel < 1) {
      const panel = getLabyrinthPanelInstance();
      const eff = resolveAutomationEffectiveLevel(panel, entry, state, initClientData, {
        includePersonalBuffs: false
      });
      const skip = resolveAutomationSkipThreshold(panel, entry.key, state);
      roomLevel = Math.max(1, computeAutomationTargetRoomLevel(eff, skip));
    }
    return createAutomationRoomFromEntry(entry, roomLevel);
  }

  function bindAutomationCellPreview(cell, key, record, tokenChanged = false) {
    if (!cell || !previewTooltip?.bindCellPreview) return;
    if (!key && !record) {
      boundPreviewMeta.delete(cell);
      previewTooltip.unbindCellPreview?.(cell);
      return;
    }
    const prev = boundPreviewMeta.get(cell);
    if (!tokenChanged && prev && prev.key === key && prev.record === record) {
      return;
    }
    boundPreviewMeta.set(cell, { key, record });
    previewTooltip.bindCellPreview(
      cell,
      record ? { type: "automation", estimate: record, skipped: record.status === "skipped" } : null,
      { getRoom: () => resolveRoomForCell(key, record) }
    );
  }

  function bindTableFallbackContextMenu(table) {
    if (!table || previewTooltip?.bindCellPreview || boundTables.has(table)) return;
    boundTables.add(table);
    listen(table, "contextmenu", (event) => {
      const cell = event.target?.closest?.(
        `td.${DOM_CLASSES.AUTO_ESTIMATE_CELL}, td.${DOM_CLASSES.AUTO_RECOMMEND_CELL}`
      );
      if (!cell || !table.contains(cell)) return;
      const roomTypeKey = String(cell.getAttribute(ROOM_KEY_ATTR) || "");
      if (!roomTypeKey) return;

      const isRecommend = cell.classList.contains(DOM_CLASSES.AUTO_RECOMMEND_CELL);
      const record = isRecommend
        ? resultsStore?.getRecommendationResult?.(roomTypeKey)
        : estimateByKey.get(roomTypeKey);
      const room = resolveRoomForCell(roomTypeKey, record);
      if (!room) return;

      event.preventDefault();
      event.stopPropagation();
      if (record?.status === "skipped") {
        externalBridge?.openRoomInOptimizer?.({ skipped: true });
        return;
      }
      externalBridge?.openRoomInOptimizer?.({
        room,
        state: stateReader?.getGameState?.() || null,
        initClientData: stateReader?.getInitClientData?.() || null
      });
    });
  }

  function removeColumn(table, headerClasses, cellClasses) {
    if (!table) return;
    for (const cls of headerClasses) {
      table.querySelector(`thead th.${cls}`)?.remove();
    }
    for (const cls of cellClasses) {
      for (const cell of table.querySelectorAll(`tbody td.${cls}`)) {
        previewTooltip?.unbindCellPreview?.(cell);
        cell.remove();
      }
    }
  }

  function ensureHeader(table, cls, text, beforeCls = "") {
    const headRow = table?.querySelector("thead tr");
    if (!headRow) return;
    const existing = headRow.querySelector(`.${cls}`);
    if (existing) {
      if (existing.textContent !== text) existing.textContent = text;
      return;
    }
    const th = doc.createElement("th");
    th.className = cls;
    th.textContent = text;
    const anchor = beforeCls ? headRow.querySelector(`.${beforeCls}`) : null;
    if (anchor) headRow.insertBefore(th, anchor);
    else headRow.append(th);
  }

  function renderEstimateCell(cell, estimate) {
    const token = !estimate
      ? "none"
      : estimate.status !== "ready"
        ? `status:${estimate.status || ""}:${estimate.message || ""}`
        : `ready:${Math.max(1, Math.floor(finiteNumber(estimate.roomLevel, 1)))}:${Math.round(
            clamp01(estimate.clearChance) * 100
          )}:${estimate.etaText || ETA_INFINITE_TEXT}`;
    if (cell.getAttribute(ESTIMATE_TOKEN_ATTR) === token) return false;
    cell.setAttribute(ESTIMATE_TOKEN_ATTR, token);
    cell.removeAttribute("title");
    cell.textContent = "";

    if (!estimate || estimate.status !== "ready") {
      const span = doc.createElement("span");
      span.className = `${DOM_CLASSES.AUTO_ESTIMATE_CELL}__text`;
      span.textContent = estimate ? String(estimate.message || t("pending")) : "--";
      cell.append(span);
      return true;
    }

    const chanceNode = doc.createElement("span");
    chanceNode.className = DOM_CLASSES.AUTO_ESTIMATE_CHANCE;
    chanceNode.textContent = `${Math.round(clamp01(estimate.clearChance) * 100)}%`;

    const etaNode = doc.createElement("span");
    etaNode.className = DOM_CLASSES.AUTO_ESTIMATE_ETA;
    const etaText = String(estimate.etaText || ETA_INFINITE_TEXT);
    etaNode.textContent = ` / ${etaText}`;

    const isDanger = etaText === ETA_INFINITE_TEXT || finiteNumber(estimate.expectedSeconds, Infinity) > 999;
    chanceNode.classList.toggle(DOM_CLASSES.AUTO_ESTIMATE_ETA_DANGER, isDanger);
    etaNode.classList.toggle(DOM_CLASSES.AUTO_ESTIMATE_ETA_DANGER, isDanger);
    cell.append(chanceNode, etaNode);
    return true;
  }

  function renderRecommendCell(cell, rec) {
    const isExp = rec?.basis === "experience";
    const a = rec?.experienceAnalysis;
    const token = !rec
      ? "none"
      : isExp
        ? JSON.stringify([
            "experience",
            rec.status,
            rec.message,
            rec.levelDelta,
            a?.target,
            a?.ranges,
            a?.peak?.experiencePerHour,
            a?.best?.experiencePerHour,
            a?.minLevel,
            a?.maxLevel,
            a?.stopReason,
            a?.scanMode
          ])
        : rec.status !== "ready"
          ? `status:${rec.status || ""}:${rec.message || ""}`
          : `ready:${Math.floor(finiteNumber(rec.levelDelta, 0))}:${Math.max(
              1,
              Math.floor(finiteNumber(rec.roomLevel, 1))
            )}:${Math.round(clamp01(finiteNumber(rec.clearChance, 0)) * 1000) / 10}`;

    if (cell.getAttribute(RECOMMEND_TOKEN_ATTR) === token) return false;
    cell.setAttribute(RECOMMEND_TOKEN_ATTR, token);
    cell.removeAttribute("title");
    cell.textContent = "";

    const prefill = adaptRecommendationForPrefill(rec);
    if (prefill) cell.setAttribute(RECOMMEND_SETTING_ATTR, prefill.text);
    else cell.removeAttribute(RECOMMEND_SETTING_ATTR);

    if (!rec) {
      cell.textContent = "--";
      return true;
    }

    if (isExp) {
      const strong = doc.createElement("strong");
      const rawMessage = String(rec.message || "");
      strong.textContent =
        rec.status === "ready"
          ? formatAutomationSignedDelta(rec.levelDelta + 1)
          : rec.status === "excluded"
            ? "-"
            : rec.status === "error" && NOT_MET_MESSAGES.has(rawMessage)
              ? "未达标"
              : rawMessage;
      cell.append(strong);
      if (a) {
        const stopNote = a.stoppedEarly
          ? a.stopReason === "certified-upper-bound"
            ? " · 后续等级均不达标"
            : " · 连续六级未达标，后续未检查"
          : a.atSearchLimit
            ? " · 已到扫描上限"
            : "";
        cell.title = `${rec.status === "error" ? "扫描范围内未达标 · " : ""}${
          a.scanMode === "quick" ? "快速扫描" : "完整扫描"
        } · 已检查 Lv.${a.minLevel}–${a.maxLevel}${stopNote}`;
      }
      return true;
    }

    if (rec.status !== "ready") {
      const rawMessage = String(rec.message || t("pending"));
      const isNotMet = rec.status === "error" && NOT_MET_MESSAGES.has(rawMessage);
      cell.textContent = isNotMet ? "未达标" : rawMessage;
      if (isNotMet) cell.title = "扫描范围内未达到目标";
      return true;
    }
    cell.textContent = prefill
      ? prefill.text
      : formatAutomationSignedDelta(Math.floor(finiteNumber(rec.levelDelta, 0)) + 1);
    return true;
  }

  function renderMaxFloorCell(cell, estimate) {
    let text = "--";
    if (estimate) {
      if (estimate.status === "skipped") text = t("skipRoom");
      else {
        const lv = finiteNumber(estimate.roomLevel, NaN);
        const floor = Number.isFinite(lv) && lv > 0 ? computeAutomationMaxFloorByRoomLevel(lv) : 0;
        text = floor >= 1 ? String(floor) : t("skipRoom");
      }
    }
    if (cell.textContent !== text) cell.textContent = text;
  }

  function setAttr(node, name, value) {
    if (!node) return;
    if (value === null) {
      if (node.hasAttribute(name)) node.removeAttribute(name);
    } else if (node.getAttribute(name) !== value) {
      node.setAttribute(name, value);
    }
  }

  function renderSingleRow(row, i, entry, prevEntry, state, panel) {
    if (!row) return;
    const key = entry?.key || "";

    setAttr(row, GROUP_START_ATTR, entry?.isCombat && i > 0 && prevEntry?.isCombat === false ? "true" : null);
    const firstInGroup = entry && (i === 0 || Boolean(entry.isCombat) !== Boolean(prevEntry?.isCombat));
    setAttr(row.children[0], ROOM_GROUP_ATTR, firstInGroup ? (entry.isCombat ? "战斗" : "生活") : null);

    if (estimateColumnEnabled) {
      const estimate = key ? estimateByKey.get(key) || null : null;
      let estCell = row.querySelector(`td.${DOM_CLASSES.AUTO_ESTIMATE_CELL}`);
      let floorCell = row.querySelector(`td.${DOM_CLASSES.AUTO_MAX_FLOOR_CELL}`);
      if (!floorCell) {
        floorCell = doc.createElement("td");
        floorCell.className = DOM_CLASSES.AUTO_MAX_FLOOR_CELL;
        if (estCell) row.insertBefore(floorCell, estCell);
        else row.append(floorCell);
      }
      if (!estCell) {
        estCell = doc.createElement("td");
        estCell.className = DOM_CLASSES.AUTO_ESTIMATE_CELL;
        row.append(estCell);
      }
      renderMaxFloorCell(floorCell, estimate);
      setAttr(estCell, ROOM_KEY_ATTR, key);
      const tokenChanged = renderEstimateCell(estCell, estimate);
      bindAutomationCellPreview(estCell, key, estimate, tokenChanged);
    }

    let currentThreshold = NaN;
    const editingInput = row.children[2]?.querySelector("input");
    if (!editingInput) {
      currentThreshold = parseSkipThresholdFromRow(row);
    } else {
      const rawVal =
        panel?.getSkipThresholdForRoomType?.(key) ?? state?.characterSetting?.[`labyrinthSkip${toPascalCase(key)}`];
      if (rawVal !== null && rawVal !== undefined && String(rawVal).trim() !== "" && Number.isFinite(Number(rawVal))) {
        currentThreshold = Number(rawVal);
      } else if (savedThresholds.get(row)?.key === key) {
        currentThreshold = savedThresholds.get(row).value;
      }
    }
    if (Number.isSafeInteger(currentThreshold)) {
      savedThresholds.set(row, { key, value: currentThreshold });
    }

    if (recommendColumnEnabled) {
      const rec = key ? resultsStore?.getRecommendationResult?.(key) || null : null;
      let recCell = row.querySelector(`td.${DOM_CLASSES.AUTO_RECOMMEND_CELL}`);
      if (!recCell) {
        recCell = doc.createElement("td");
        recCell.className = DOM_CLASSES.AUTO_RECOMMEND_CELL;
        row.append(recCell);
      }
      setAttr(recCell, ROOM_KEY_ATTR, key);
      const tokenChanged = renderRecommendCell(recCell, rec);
      bindAutomationCellPreview(recCell, key, rec, tokenChanged);

      const adjustment = !running ? getAutomationAdjustment(currentThreshold, rec) : null;
      setAttr(row, ADJUST_ATTR, adjustment?.direction || null);
      const hintLabel = adjustment
        ? `当前 ${currentThreshold} → 推荐 ${adjustment.target}（${adjustment.direction === "up" ? "+" : "-"}${Math.abs(
            adjustment.difference
          )}）`
        : null;
      setAttr(recCell, "data-mwi-labyrinth-adjust-hint", hintLabel);
      setAttr(recCell, "aria-label", hintLabel);
    } else {
      setAttr(row, ADJUST_ATTR, null);
    }
  }

  function renderTableRowByKey(table, entries, roomKey) {
    if (!table || !entries.length) return;
    const idx = entries.findIndex((e) => e.key === roomKey);
    if (idx < 0) return;
    const hasExpectedHeader = estimateColumnEnabled
      ? Boolean(table.querySelector(`thead th.${DOM_CLASSES.AUTO_ESTIMATE_HEADER}`))
      : recommendColumnEnabled
        ? Boolean(table.querySelector(`thead th.${DOM_CLASSES.AUTO_RECOMMEND_HEADER}`))
        : true;
    if (!hasExpectedHeader) {
      renderTable(table, entries);
      return;
    }
    const rows = table.querySelectorAll("tbody tr");
    const row = rows[idx];
    if (!row) return;
    renderSingleRow(
      row,
      idx,
      entries[idx],
      idx > 0 ? entries[idx - 1] : null,
      stateReader?.getGameState?.() || null,
      getLabyrinthPanelInstance()
    );
  }

  function renderTable(table, entries) {
    if (!table) return;
    table.classList.add("mwi-labyrinth-auto-table");
    bindTableFallbackContextMenu(table);

    if (!estimateColumnEnabled) {
      removeColumn(
        table,
        [DOM_CLASSES.AUTO_MAX_FLOOR_HEADER, DOM_CLASSES.AUTO_ESTIMATE_HEADER],
        [DOM_CLASSES.AUTO_MAX_FLOOR_CELL, DOM_CLASSES.AUTO_ESTIMATE_CELL]
      );
    }
    if (!recommendColumnEnabled) {
      removeColumn(table, [DOM_CLASSES.AUTO_RECOMMEND_HEADER], [DOM_CLASSES.AUTO_RECOMMEND_CELL]);
    }
    if ((!estimateColumnEnabled && !recommendColumnEnabled) || !entries.length) {
      return;
    }

    if (estimateColumnEnabled) {
      ensureHeader(table, DOM_CLASSES.AUTO_MAX_FLOOR_HEADER, t("maxFloor"), DOM_CLASSES.AUTO_ESTIMATE_HEADER);
      ensureHeader(table, DOM_CLASSES.AUTO_ESTIMATE_HEADER, t("chanceEta"));
    }
    if (recommendColumnEnabled) {
      ensureHeader(table, DOM_CLASSES.AUTO_RECOMMEND_HEADER, t("recommendSettingLevel"));
    }

    const state = stateReader?.getGameState?.() || null;
    const panel = getLabyrinthPanelInstance();
    const rows = [...table.querySelectorAll("tbody tr")];

    for (let i = 0; i < rows.length; i += 1) {
      renderSingleRow(rows[i], i, entries[i] || null, i > 0 ? entries[i - 1] : null, state, panel);
    }
  }

  // ---------- 状态同步与估算/推荐任务触发 ----------

  function setStatus(status = {}) {
    if (destroyed) return;
    const prevRunning = running;
    const prevMode = runningMode;
    const prevBasis = recommendBasis;

    if (Object.prototype.hasOwnProperty.call(status, "running")) {
      running = Boolean(status.running);
    }
    if (typeof status.mode === "string") {
      runningMode = status.mode;
    } else if (!running) {
      runningMode = "";
    }
    if (typeof status.basis === "string" && status.basis) {
      recommendBasis = status.basis;
    }
    if (typeof status.message === "string") {
      statusMessage = status.message;
    }

    let shownMessage = statusMessage;
    if (!running && resultsStore?.hasRecommendationStorageError?.() && recommendColumnEnabled) {
      shownMessage = "推荐值保留在本页，未能保存到浏览器。";
    }

    if (!ui) return;

    const statusSig = `${running ? 1 : 0}|${runningMode}|${recommendBasis}|${shownMessage}|${
      recommendColumnEnabled ? 1 : 0
    }`;
    const isProgressOnly =
      running && prevRunning && runningMode === prevMode && recommendBasis === prevBasis && !status.force;
    const now = win?.performance?.now?.() ?? Date.now();
    if (statusSig === lastStatusSig) {
      syncCurveActionButton();
      syncCompanionBanner();
      return;
    }
    if (isProgressOnly && now - lastStatusPaintAt < 80) {
      return;
    }
    lastStatusSig = statusSig;
    lastStatusPaintAt = now;

    const isEstimateRunning = running && runningMode === "estimate";
    const isRecommendRunning = running && runningMode === "recommend";

    if (ui.calcButton.disabled !== running) ui.calcButton.disabled = running;
    const calcText = isEstimateRunning ? t("calculating") : t("calcChance");
    if (ui.calcButton.textContent !== calcText) ui.calcButton.textContent = calcText;
    if (ui.stopButton.hidden !== !running) ui.stopButton.hidden = !running;
    if (!running && ui.stopButton.disabled) ui.stopButton.disabled = false;

    if (ui.rateInput.disabled !== running) ui.rateInput.disabled = running;
    if (ui.secInput.disabled !== running) ui.secInput.disabled = running;
    for (const input of ui.experienceInputs) {
      if (input.disabled !== running) input.disabled = running;
    }
    if (ui.scanCheckbox.disabled !== running) ui.scanCheckbox.disabled = running;

    if (ui.rateButton.disabled !== running) ui.rateButton.disabled = running;
    const rateBtnText = isRecommendRunning && recommendBasis === "winRate" ? t("calculating") : t("recommendDelta");
    if (ui.rateButton.textContent !== rateBtnText) ui.rateButton.textContent = rateBtnText;

    if (ui.secButton.disabled !== running) ui.secButton.disabled = running;
    const secBtnText = isRecommendRunning && recommendBasis === "seconds" ? t("calculating") : t("recommendBySeconds");
    if (ui.secButton.textContent !== secBtnText) ui.secButton.textContent = secBtnText;

    if (ui.expButton.disabled !== running) ui.expButton.disabled = running;
    const expBtnText = isRecommendRunning && recommendBasis === "experience" ? t("calculating") : "按经验推荐";
    if (ui.expButton.textContent !== expBtnText) ui.expButton.textContent = expBtnText;

    if (ui.statusNode.textContent !== shownMessage) {
      ui.statusNode.textContent = shownMessage;
    }
    const statusHidden = !running && ["", t("pending"), t("calcDone")].includes(shownMessage);
    if (ui.statusNode.hidden !== statusHidden) ui.statusNode.hidden = statusHidden;

    syncCurveActionButton();
    syncCompanionBanner();
  }

  function readSkipThresholdOverrides(table, entries) {
    const overrides = new Map();
    if (!table || !entries.length) return overrides;
    const rows = [...table.querySelectorAll("tbody tr")];
    const count = Math.min(entries.length, rows.length);
    for (let i = 0; i < count; i += 1) {
      const parsed = parseSkipThresholdFromRow(rows[i]);
      if (Number.isFinite(parsed)) overrides.set(entries[i].key, parsed);
    }
    return overrides;
  }

  async function runEstimate() {
    if (destroyed || running || !automationSolver) return;
    const table = getAutomationTable();
    const panel = getLabyrinthPanelInstance();
    if (!table) {
      setStatus({ running: false, message: t("automationListNotFound") });
      return;
    }
    const entries = getAutomationRoomTypeEntries(panel);
    lastEntries = entries;
    recommendColumnEnabled = false;
    estimateColumnEnabled = true;
    resultsStore?.hideSavedRecommendations?.();
    estimateByKey.clear();
    renderTable(table, entries);

    const overrides = readSkipThresholdOverrides(table, entries);
    await automationSolver.runEstimate({
      entries,
      panelInstance: panel,
      combatTrials,
      skipThresholdOverrides: overrides,
      onRowResult: (entry, record) => {
        if (destroyed) return;
        estimateByKey.set(entry.key, record);
        const liveTable = getAutomationTable();
        if (liveTable) renderTableRowByKey(liveTable, entries, entry.key);
      },
      onStatus: (next) => setStatus(next)
    });
    if (!destroyed) {
      const liveTable = getAutomationTable();
      if (liveTable) renderTable(liveTable, entries);
    }
  }

  async function runRecommend(basis = "winRate") {
    if (destroyed || running || !automationSolver) return;
    const table = getAutomationTable();
    const panel = getLabyrinthPanelInstance();
    if (!table) {
      setStatus({ running: false, message: t("automationListNotFound") });
      return;
    }
    const entries = getAutomationRoomTypeEntries(panel);
    lastEntries = entries;
    recommendBasis = basis;
    estimateColumnEnabled = false;
    recommendColumnEnabled = true;
    resultsStore?.beginRecommendationSnapshot?.(basis);
    renderTable(table, entries);

    const targetWinRate = saveTargetWinRate(ui?.rateInput ? Number(ui.rateInput.value) : loadTargetWinRate());
    const rawSec = ui?.secInput ? String(ui.secInput.value ?? "").trim() : "";
    const targetSeconds = basis === "seconds" ? saveTargetSeconds(rawSec === "" ? NaN : Number(rawSec)) : 0;

    await automationSolver.runRecommend({
      basis,
      entries,
      panelInstance: panel,
      combatTrials,
      targetWinRate,
      targetSeconds,
      experienceTargets: basis === "experience" ? resultsStore?.getExperienceTargets?.() || {} : {},
      scanMode: resultsStore?.getExperienceScanMode?.() || "quick",
      onRowResult: (entry, record) => {
        if (destroyed) return;
        resultsStore?.setRecommendationResult?.(entry.key, record);
        const liveTable = getAutomationTable();
        if (liveTable) renderTableRowByKey(liveTable, entries, entry.key);
      },
      onStatus: (next) => setStatus(next)
    });
    if (!destroyed) {
      const liveTable = getAutomationTable();
      if (liveTable) renderTable(liveTable, entries);
    }
  }

  // ---------- 统一刷新入口（由单一 domScheduler 驱动） ----------

  const phoneQuery = typeof win?.matchMedia === "function" ? win.matchMedia(PHONE_MEDIA) : null;
  const mountedMobileFolds = new Set();

  function ensureMobileFold(key, label, target, insertBefore = false) {
    if (!target || !doc) return null;
    const selector = `button.mwi-lab-mobile-fold[data-mwi-lab-fold="${key}"]`;
    const host = insertBefore ? target.parentElement : target;
    if (!host) return null;
    let button = host.querySelector?.(selector) || null;
    if (!button) {
      button = doc.createElement("button");
      button.type = "button";
      button.className = "mwi-lab-mobile-fold";
      button.dataset.mwiLabFold = key;
      button.textContent = label;
      const storageKey = `mwi-labyrinth:mobile-fold:${key}`;
      let expanded = false;
      try {
        expanded = win?.localStorage?.getItem?.(storageKey) === "true";
      } catch {
        /* 忽略存储受限 */
      }
      button.setAttribute("aria-expanded", String(expanded));
      listen(button, "click", () => {
        const next = button.getAttribute("aria-expanded") !== "true";
        button.setAttribute("aria-expanded", String(next));
        try {
          win?.localStorage?.setItem?.(storageKey, String(next));
        } catch {
          /* 忽略 */
        }
      });
      if (insertBefore) target.before(button);
      else target.append(button);
      mountedMobileFolds.add(button);
    }
    return button;
  }

  function syncMobileFolds(table) {
    if (!phoneQuery?.matches) return;
    const autoTab = table?.closest?.('div[class*="LabyrinthPanel_automationTab"]');
    if (autoTab) ensureMobileFold("rooms", "跳过等级", autoTab, true);
    const goalsHeading = doc?.querySelector?.(
      "#mwi-labyrinth-calc-experience-goals .mwi-labyrinth-calc-experience-heading"
    );
    if (goalsHeading) ensureMobileFold("goals", "经验目标", goalsHeading, false);
  }

  if (phoneQuery && typeof phoneQuery.addEventListener === "function") {
    listen(phoneQuery, "change", () => {
      if (!destroyed && phoneQuery.matches) {
        const table = getAutomationTable();
        if (table) syncMobileFolds(table);
      }
    });
  }

  function refresh() {
    if (destroyed || !doc) return false;
    const state = stateReader?.getGameState?.() || null;
    const table = getAutomationTable();

    if (!state?.characterLabyrinth) {
      if (table) {
        removeColumn(
          table,
          [DOM_CLASSES.AUTO_MAX_FLOOR_HEADER, DOM_CLASSES.AUTO_ESTIMATE_HEADER, DOM_CLASSES.AUTO_RECOMMEND_HEADER],
          [DOM_CLASSES.AUTO_MAX_FLOOR_CELL, DOM_CLASSES.AUTO_ESTIMATE_CELL, DOM_CLASSES.AUTO_RECOMMEND_CELL]
        );
      }
      return false;
    }

    if (resultsStore?.syncRecommendationOwner) {
      const hasOwner = resultsStore.syncRecommendationOwner();
      if (
        hasOwner &&
        resultsStore.isRecommendationVisible?.() &&
        resultsStore.getRecommendationMap?.().size > 0 &&
        !estimateColumnEnabled
      ) {
        recommendColumnEnabled = true;
        recommendBasis = resultsStore.getRecommendationBasis?.() || recommendBasis;
      }
    }

    if (!table) {
      cancelPendingPrefill();
      return false;
    }

    const panel = getLabyrinthPanelInstance();
    const entries = getAutomationRoomTypeEntries(panel);
    lastEntries = entries;
    const section = getAutomationSection(table);

    ensurePrefillToggle(table);
    ensureControl(section, table);
    syncMobileFolds(table);
    setStatus({ running, mode: runningMode, basis: recommendBasis, message: statusMessage });
    renderTable(table, entries);
    return true;
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    cancelPendingPrefill();
    unsubCurveStatus?.();
    abortController?.abort();

    const table = getAutomationTable();
    if (table) {
      removeColumn(
        table,
        [DOM_CLASSES.AUTO_MAX_FLOOR_HEADER, DOM_CLASSES.AUTO_ESTIMATE_HEADER, DOM_CLASSES.AUTO_RECOMMEND_HEADER],
        [DOM_CLASSES.AUTO_MAX_FLOOR_CELL, DOM_CLASSES.AUTO_ESTIMATE_CELL, DOM_CLASSES.AUTO_RECOMMEND_CELL]
      );
      table.classList.remove("mwi-labyrinth-auto-table");
      for (const node of table.querySelectorAll(`[${ROOM_GROUP_ATTR}]`)) node.removeAttribute(ROOM_GROUP_ATTR);
      for (const row of table.querySelectorAll(`[${ADJUST_ATTR}],[${GROUP_START_ATTR}]`)) {
        row.removeAttribute(ADJUST_ATTR);
        row.removeAttribute(GROUP_START_ATTR);
      }
    }
    controlRoot?.remove();
    controlRoot = null;
    prefillToggleLabel?.remove();
    prefillToggleLabel = null;
    for (const btn of mountedMobileFolds) btn.remove();
    mountedMobileFolds.clear();
    ui = null;
    estimateByKey.clear();
    cachedPanelEl = null;
    cachedPanelInstance = null;
    cachedPanelFailEl = null;
    cachedPanelFailUntil = 0;
    lastCurveBtnSig = "";
    lastStatusSig = "";
  }

  return Object.freeze({
    refresh,
    setStatus,
    destroy
  });
}
