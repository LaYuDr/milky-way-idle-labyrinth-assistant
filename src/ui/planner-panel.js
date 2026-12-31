// 迷宫助手主规划面板（纯 ESM，合并原 planner-view.js + panel-layout.js）：
// - 彻底删除火把卡片死接线、sidebar.js 恒假分支、3.4 KB 不可达 fallback 函数与独立 <style>；
// - 保留面板拖动移动/收起记忆/Home 复位、地图缩放、经典底部折线+步号+斗篷“篷”标记、“隐藏/速通”二选一、
//   配套工具浮层入口、实时房间卡槽位 liveRoomHost() 与房间计算槽位 calculationHost(grid)；
// - P1 性能修复：update() 仅在网格尺寸/缩放/对象变化时触发 beaconView/annotationView 重排，
//   position() 严格分离 DOM 读与写，拖拽阶段复用缓存尺寸 + rAF 节流彻底消除强制同步回流。

import { DOM_IDS, STORAGE_KEYS } from "../core/config.js";
import {
  LOADOUT_ASSISTANT_TOOL,
  PLANNER_PRIMARY_ORIGIN,
  loadCompanionPrefs,
  probeGreasyForkReachable,
  resolveCompanionUrl,
  resolveLoadoutToolLink,
  saveCompanionPrefs,
  validateCompanionUrl
} from "../features/external-bridge.js";
import {
  ROUTE_DISPLAY_STORAGE_KEY,
  STRATEGIES,
  adaptSpeedResult,
  parseRouteDisplayState,
  resolveFloorStrategy
} from "../planner/route-plan.js";
import { createAnnotationView } from "./annotation-view.js";
import { createBeaconView } from "./beacon-view.js";
import { createDeepPlannerView } from "./deep-planner-view.js";
import { ensureThemeStyle } from "./theme.js";
import { installTooltipDelegate, setElementTooltip } from "./tooltip.js";

const MAP_ZOOM_KEY = "mwi-labyrinth:map-zoom:v1";
const STOP_FLOOR_KEY = "mwi-labyrinth:route-stop-before-floor:v1";
const LEGACY_ROUTE_DISPLAY_V1_KEY = "mwi-labyrinth:route-display:v1";
const COMPANION_POPOVER_ID = "mwi-labyrinth-companion-popover";

function resolveGlobalStorage(win, storage) {
  const isScopedAdapter = Boolean(
    storage && typeof storage.rawGet === "function" && typeof storage.rawSet === "function"
  );
  if (storage && !isScopedAdapter) return storage;
  try {
    return win?.localStorage || null;
  } catch {
    return null;
  }
}

export function clampPanelPoint(point, size, viewport) {
  return {
    x: Math.max(8, Math.min(point.x, viewport.width - size.width - 8)),
    y: Math.max(8, Math.min(point.y, viewport.height - size.height - 8))
  };
}

export function normalizeLayoutState(raw) {
  const pos = raw?.position;
  return {
    collapsed: raw?.collapsed === true,
    position: pos && Number.isFinite(pos.x) && Number.isFinite(pos.y) ? { x: pos.x, y: pos.y } : null
  };
}

function loadRouteDisplayState(store) {
  try {
    const rawV2 = store?.getItem?.(ROUTE_DISPLAY_STORAGE_KEY);
    if (rawV2) return parseRouteDisplayState(rawV2);
    const rawV1 = store?.getItem?.(LEGACY_ROUTE_DISPLAY_V1_KEY);
    if (rawV1) {
      const parsed = JSON.parse(rawV1);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const automatic = typeof parsed.automatic === "boolean" ? parsed.automatic : true;
        const ov = parsed.override;
        const override =
          ov && typeof ov === "object" && typeof ov.key === "string" && typeof ov.value === "boolean"
            ? { key: ov.key, value: ov.value ? STRATEGIES.SPEED : STRATEGIES.OFF }
            : null;
        const migrated = { automatic, override };
        try {
          store?.setItem?.(ROUTE_DISPLAY_STORAGE_KEY, JSON.stringify(migrated));
        } catch {
          /* 忽略迁移写失败 */
        }
        return migrated;
      }
    }
  } catch {
    /* 损坏的旧存储回退默认配置 */
  }
  return { automatic: true, override: null };
}

function createCompanionPopover({ doc, win, storage, onExternalOpen = null }) {
  const button = doc.createElement("button");
  button.type = "button";
  button.className = "mwi-lab-companion-trigger";
  button.dataset.open = "false";
  button.setAttribute("aria-haspopup", "dialog");
  button.setAttribute("aria-controls", COMPANION_POPOVER_ID);
  button.setAttribute("aria-label", "配套工具");
  setElementTooltip(button, "配套工具：规划助手");
  button.innerHTML =
    '<svg class="mwi-lab-companion-trigger-svg" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M6.5 3.5H3.5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1v-3"/><path d="M9.5 2.5h4v4"/><path d="M13.5 2.5L7.5 8.5"/></svg>';

  let popoverHost = null;
  let internal = null;
  let open = false;
  let disposed = false;

  function ensureInternalPopover() {
    if (internal || disposed) return internal;

    const popover = doc.createElement("div");
    popover.id = COMPANION_POPOVER_ID;
    popover.className = "mwi-lab-companion-popover";
    popover.setAttribute("role", "dialog");
    popover.setAttribute("aria-label", "配套工具");
    popover.hidden = true;

    const head = doc.createElement("div");
    head.className = "mwi-lab-companion-popover-head";
    const title = doc.createElement("span");
    title.className = "mwi-lab-companion-title";
    title.textContent = "配套工具";
    const closeBtn = doc.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "mwi-lab-companion-close";
    closeBtn.setAttribute("aria-label", "关闭");
    closeBtn.textContent = "×";
    head.append(title, closeBtn);

    const body = doc.createElement("div");
    body.className = "mwi-lab-companion-popover-body";

    const item = doc.createElement("div");
    const name = doc.createElement("div");
    name.className = "mwi-lab-companion-name";
    name.textContent = "规划助手（网页版）";
    const desc = doc.createElement("p");
    desc.className = "mwi-lab-companion-desc";
    desc.textContent = "自动计算迷宫 10 怪配装与预算优化，配好后回到「自动化」页验证跳过等级。";

    const row = doc.createElement("div");
    row.className = "mwi-lab-companion-row";
    const openLink = doc.createElement("a");
    openLink.className = "mwi-lab-companion-open";
    openLink.textContent = "打开规划助手 ↗";
    openLink.target = "_blank";
    openLink.rel = "noopener noreferrer external";
    const configToggle = doc.createElement("button");
    configToggle.type = "button";
    configToggle.className = "mwi-lab-companion-config-toggle";
    configToggle.textContent = "设置地址";
    row.append(openLink, configToggle);

    const configBox = doc.createElement("div");
    configBox.className = "mwi-lab-companion-config";
    configBox.hidden = true;
    const urlInput = doc.createElement("input");
    urlInput.type = "url";
    urlInput.className = "mwi-lab-companion-url";
    urlInput.placeholder = `${PLANNER_PRIMARY_ORIGIN}/#labyrinth`;
    urlInput.setAttribute("aria-label", "自定义规划助手网址");

    const configActions = doc.createElement("div");
    configActions.className = "mwi-lab-companion-config-actions";
    const saveBtn = doc.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "mwi-lab-companion-action";
    saveBtn.textContent = "保存";
    const resetBtn = doc.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "mwi-lab-companion-action";
    resetBtn.textContent = "恢复默认";
    configActions.append(saveBtn, resetBtn);

    const errorNode = doc.createElement("p");
    errorNode.className = "mwi-lab-companion-config-error";
    errorNode.setAttribute("role", "alert");
    errorNode.hidden = true;

    configBox.append(urlInput, configActions, errorNode);
    item.append(name, desc, row, configBox);

    const foot = doc.createElement("div");
    foot.className = "mwi-lab-companion-foot";
    const subLink = doc.createElement("a");
    subLink.className = "mwi-lab-companion-sublink";
    subLink.target = "_blank";
    subLink.rel = "noopener noreferrer external";
    let probeState = "pending";
    let probePending = false;

    function applySubLink() {
      const link = resolveLoadoutToolLink(LOADOUT_ASSISTANT_TOOL, { probeState });
      if (!link.href) return;
      subLink.href = link.href;
      subLink.textContent = link.text;
      setElementTooltip(subLink, link.title);
      subLink.dataset.source = link.source;
    }
    applySubLink();
    foot.append("建议搭配：", subLink, "（导入子方案/虚拟配装，高亮指引手动切装）");
    body.append(item, foot);
    popover.append(head, body);

    function clearError() {
      errorNode.textContent = "";
      errorNode.hidden = true;
      urlInput.removeAttribute("aria-invalid");
    }

    function syncInternal() {
      if (disposed) return;
      const prefs = loadCompanionPrefs(storage);
      openLink.href = resolveCompanionUrl({ storage });
      resetBtn.hidden = !prefs.customUrl;
      if (doc.activeElement !== urlInput) urlInput.value = prefs.customUrl || "";
    }

    const onStopProp = (event) => event.stopPropagation();
    const onClose = (event) => {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    };
    const onConfigToggle = (event) => {
      event.preventDefault();
      event.stopPropagation();
      configBox.hidden = !configBox.hidden;
      clearError();
      if (!configBox.hidden) {
        syncInternal();
        urlInput.focus();
      }
    };
    const onSave = (event) => {
      event.preventDefault();
      event.stopPropagation();
      const raw = urlInput.value.trim();
      if (!raw) {
        saveCompanionPrefs({ customUrl: "" }, storage);
        configBox.hidden = true;
        clearError();
        syncInternal();
        return;
      }
      const valid = validateCompanionUrl(raw, { allowLocalhost: true });
      if (!valid) {
        errorNode.textContent = "请输入有效的 https:// 或本机 http://localhost 地址";
        errorNode.hidden = false;
        urlInput.setAttribute("aria-invalid", "true");
        return;
      }
      const { ok } = saveCompanionPrefs({ customUrl: valid }, storage);
      if (!ok) {
        errorNode.textContent = "地址未能保存到浏览器存储，请检查存储权限。";
        errorNode.hidden = false;
        return;
      }
      configBox.hidden = true;
      clearError();
      syncInternal();
    };
    const onReset = (event) => {
      event.preventDefault();
      event.stopPropagation();
      saveCompanionPrefs({ customUrl: "" }, storage);
      urlInput.value = "";
      configBox.hidden = true;
      clearError();
      syncInternal();
    };
    const onUrlKeyDown = (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        onSave(event);
      }
    };
    const onDocClick = (event) => {
      if (open && event.target && !button.contains(event.target) && !popover.contains(event.target)) close(false);
    };
    const onDocKeyDown = (event) => {
      if (open && event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        close(true);
      }
    };

    popover.addEventListener("click", onStopProp);
    closeBtn.addEventListener("click", onClose);
    configToggle.addEventListener("click", onConfigToggle);
    saveBtn.addEventListener("click", onSave);
    resetBtn.addEventListener("click", onReset);
    urlInput.addEventListener("keydown", onUrlKeyDown);
    doc.addEventListener("click", onDocClick);
    doc.addEventListener("keydown", onDocKeyDown);
    if (popoverHost && popover.parentElement !== popoverHost) popoverHost.append(popover);
    syncInternal();

    internal = {
      popover,
      configBox,
      clearError,
      sync: syncInternal,
      maybeProbe() {
        if (!probePending && probeState === "pending") {
          probePending = true;
          void probeGreasyForkReachable({ sessionStorage: win?.sessionStorage }).then((ok) => {
            probePending = false;
            if (disposed) return;
            probeState = ok ? "reachable" : "unreachable";
            applySubLink();
          });
        }
      },
      destroy() {
        popover.removeEventListener("click", onStopProp);
        closeBtn.removeEventListener("click", onClose);
        configToggle.removeEventListener("click", onConfigToggle);
        saveBtn.removeEventListener("click", onSave);
        resetBtn.removeEventListener("click", onReset);
        urlInput.removeEventListener("keydown", onUrlKeyDown);
        doc.removeEventListener("click", onDocClick);
        doc.removeEventListener("keydown", onDocKeyDown);
        popover.remove();
      }
    };
    return internal;
  }

  function close(restoreFocus = false) {
    if (!open) return;
    open = false;
    if (internal) {
      internal.popover.hidden = true;
      internal.configBox.hidden = true;
      internal.clearError();
    }
    button.dataset.open = "false";
    if (restoreFocus && button.isConnected) button.focus();
  }

  const onTrigger = (event) => {
    event.preventDefault();
    event.stopPropagation();
    if (typeof onExternalOpen === "function" && onExternalOpen()) {
      close(false);
      return;
    }
    const ui = ensureInternalPopover();
    if (!ui) return;
    open = !open;
    ui.popover.hidden = !open;
    button.dataset.open = String(open);
    if (!open) {
      ui.configBox.hidden = true;
      ui.clearError();
      return;
    }
    ui.sync();
    ui.maybeProbe();
  };

  button.addEventListener("click", onTrigger);
  // 未传入外部弹窗回调时才预建内置弹层；传入 onExternalOpen 时零弹层 DOM 与文档监听开销
  if (typeof onExternalOpen !== "function") {
    ensureInternalPopover();
  }

  return {
    button,
    get popover() {
      return internal?.popover || null;
    },
    attachHost(host) {
      popoverHost = host || null;
      if (internal && popoverHost && internal.popover.parentElement !== popoverHost) {
        popoverHost.append(internal.popover);
      }
    },
    sync() {
      internal?.sync();
    },
    close: () => close(false),
    destroy() {
      disposed = true;
      close(false);
      button.removeEventListener("click", onTrigger);
      internal?.destroy();
      internal = null;
      button.remove();
    }
  };
}

export function createPlannerPanel({
  doc = globalThis.document,
  win = doc?.defaultView || globalThis.window || globalThis,
  storage = null,
  plannerHost = null,
  onStrategyChange = null,
  onManualPathIgnoreSkipChange = null
} = {}) {
  const store = resolveGlobalStorage(win, storage);
  ensureThemeStyle(doc);
  const tooltipDelegate = installTooltipDelegate(doc);

  const panel = doc.createElement("section");
  panel.id = DOM_IDS.PLANNER_PANEL;
  panel.setAttribute("aria-label", "迷宫助手：路径规划与房间计算");

  const content = doc.createElement("div");
  content.className = "mwi-lab-content";
  content.id = "mwi-labyrinth-content";

  // 路线策略控制卡
  const toggleLabel = doc.createElement("label");
  toggleLabel.className = "mwi-lab-pill-toggle";
  const toggle = doc.createElement("input");
  toggle.type = "checkbox";
  const toggleText = doc.createElement("span");
  toggleText.textContent = "自动路线";
  toggleLabel.append(toggle, toggleText);

  const floorLabel = doc.createElement("label");
  floorLabel.className = "mwi-lab-floor-setting";
  const floorInput = doc.createElement("input");
  floorInput.type = "number";
  floorInput.min = "1";
  floorInput.step = "1";
  floorInput.placeholder = "不限";
  floorInput.id = "mwi-labyrinth-route-stop-floor";
  floorInput.setAttribute("aria-label", "快速通过至第几层");
  const floorHelp = doc.createElement("p");
  floorHelp.id = "mwi-labyrinth-route-floor-help";
  floorHelp.className = "mwi-lab-muted";
  floorInput.setAttribute("aria-describedby", floorHelp.id);
  floorLabel.append("速通", floorInput, "层");

  const displayError = doc.createElement("p");
  displayError.className = "mwi-lab-display-error";
  displayError.setAttribute("role", "status");
  displayError.hidden = true;

  const routeTop = doc.createElement("div");
  routeTop.className = "mwi-lab-route-top";
  const routeSegment = doc.createElement("div");
  routeSegment.className = "mwi-lab-segmented";
  routeSegment.append(toggleLabel);
  routeTop.append(routeSegment, floorLabel);

  const strategyGroup = doc.createElement("div");
  strategyGroup.className = "mwi-lab-strategy-group";
  strategyGroup.setAttribute("role", "radiogroup");
  strategyGroup.setAttribute("aria-label", "本层路线策略");
  const strategyButtons = new Map();
  for (const [id, label] of [
    [STRATEGIES.OFF, "隐藏"],
    [STRATEGIES.SPEED, "速通"]
  ]) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "mwi-lab-strategy-btn";
    btn.dataset.strategy = id;
    btn.setAttribute("role", "radio");
    btn.setAttribute("aria-checked", "false");
    btn.textContent = label;
    strategyButtons.set(id, btn);
    strategyGroup.append(btn);
  }

  const routeCard = doc.createElement("div");
  routeCard.className = "mwi-lab-card mwi-lab-route-card";
  routeCard.append(routeTop, strategyGroup);

  const note = doc.createElement("p");
  note.className = "mwi-lab-muted mwi-lab-route-notice";

  const routeSection = doc.createElement("section");
  routeSection.className = "mwi-lab-route-section";
  routeSection.append(routeCard, floorHelp, displayError, note);

  // 地图缩放控制
  let zoomPercent = 100;
  let zoomGrid = null;
  let originalZoom = "";
  let originalZoomPriority = "";
  try {
    const saved = Number(store?.getItem?.(MAP_ZOOM_KEY));
    if (Number.isInteger(saved) && saved >= 50 && saved <= 200) zoomPercent = saved;
  } catch {
    /* 忽略存储受限 */
  }

  const zoomControls = doc.createElement("div");
  zoomControls.className = "mwi-lab-map-zoom";
  zoomControls.setAttribute("role", "group");
  zoomControls.setAttribute("aria-label", "地图大小");
  const zoomLabel = doc.createElement("span");
  zoomLabel.className = "mwi-lab-zoom-label";
  zoomLabel.textContent = "地图大小";
  const zoomMinus = doc.createElement("button");
  zoomMinus.type = "button";
  zoomMinus.textContent = "−";
  zoomMinus.setAttribute("aria-label", "缩小地图");
  setElementTooltip(zoomMinus, "缩小地图 10%");
  const zoomReset = doc.createElement("button");
  zoomReset.type = "button";
  zoomReset.setAttribute("aria-label", "恢复地图大小至 100%");
  setElementTooltip(zoomReset, "恢复 100%");
  const zoomPlus = doc.createElement("button");
  zoomPlus.type = "button";
  zoomPlus.textContent = "+";
  zoomPlus.setAttribute("aria-label", "放大地图");
  setElementTooltip(zoomPlus, "放大地图 10%");
  zoomControls.append(zoomLabel, zoomMinus, zoomReset, zoomPlus);

  // 顶部拖动手柄与收起按钮（合并 panel-layout.js）
  const launcher = doc.createElement("header");
  launcher.className = "mwi-lab-launcher";
  launcher.tabIndex = 0;
  setElementTooltip(launcher, "拖动移动 · 双击或按 Home 复原");
  launcher.setAttribute("aria-label", "移动迷宫助手面板：方向键移动，Home 恢复原位");

  const launcherHead = doc.createElement("div");
  launcherHead.className = "mwi-lab-launcher-head";
  const launcherTitle = doc.createElement("strong");
  launcherTitle.textContent = "迷宫助手";
  const companion = createCompanionPopover({
    doc,
    win,
    storage: store,
    onExternalOpen() {
      const openDialog =
        typeof lastExtras?.openCompanionDialog === "function"
          ? lastExtras.openCompanionDialog
          : typeof lastExtras?.companionTools?.openDialog === "function"
            ? () => lastExtras.companionTools.openDialog()
            : null;
      if (!openDialog) return false;
      openDialog();
      return true;
    }
  });
  launcherHead.append(launcherTitle, companion.button);

  const collapseBtn = doc.createElement("button");
  collapseBtn.type = "button";
  collapseBtn.className = "mwi-lab-panel-collapse";
  collapseBtn.setAttribute("aria-controls", content.id);
  collapseBtn.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 10 4-4 4 4"/></svg>';

  launcher.append(launcherHead, zoomControls, collapseBtn);
  companion.attachHost(launcher);

  // 状态
  let lastMap = null;
  let lastResult = null;
  let lastState = null;
  let lastExtras = {};
  let activeGainPlan = null;
  let lastEmittedStrategy = null;
  let anchor = null;
  let layoutHost = null;
  let positionFrame = null;
  let inBatchUpdate = false;
  const routeMarkers = new Map();

  let lastLayoutGrid = null;
  let lastLayoutWidth = -1;
  let lastLayoutHeight = -1;
  let lastLayoutZoom = "";

  // 面板布局持久化状态（合并自 panel-layout.js）
  let layoutState = normalizeLayoutState(null);
  try {
    layoutState = normalizeLayoutState(JSON.parse(store?.getItem?.(STORAGE_KEYS.PANEL_LAYOUT) || "null"));
  } catch {
    /* 保持默认展开停靠态 */
  }
  let drag = null;
  let dragListenersBound = false;
  let dragFrame = null;

  // 持久化路线策略配置
  let stopBeforeFloor = null;
  let floorOverride = null;
  let currentFloorKey = null;
  try {
    const storedFloor = Number(store?.getItem?.(STOP_FLOOR_KEY));
    if (Number.isSafeInteger(storedFloor) && storedFloor >= 1) stopBeforeFloor = storedFloor;
  } catch {
    /* 忽略 */
  }
  let savedRoute = loadRouteDisplayState(store);
  toggle.checked = savedRoute.automatic;
  toggleLabel.dataset.checked = String(toggle.checked);
  floorInput.value = stopBeforeFloor === null ? "" : String(stopBeforeFloor);

  // 子视图组合
  const beaconView = createBeaconView({
    doc,
    win,
    storage: store,
    managedLayout: true,
    onCountChange() {
      if (effectiveStrategy() === STRATEGIES.GAIN && lastMap) {
        updateDeepView(true);
      }
      schedulePosition();
    }
  });

  const deepView = createDeepPlannerView({
    doc,
    win,
    storage: store,
    plannerHost,
    onPlanChange(plan) {
      activeGainPlan = plan;
      if (inBatchUpdate) return;
      if (effectiveStrategy() === STRATEGIES.GAIN) {
        if (lastMap) beaconView.update(lastMap, { strategy: STRATEGIES.GAIN, gainBeacon: plan?.beacon || null });
        drawRoute();
        position();
      }
    }
  });

  const annotationView = createAnnotationView({
    doc,
    win,
    storage: store,
    onLayoutChange: schedulePosition
  });

  const manualSkipCard = doc.createElement("div");
  manualSkipCard.className = "mwi-lab-card mwi-lab-manual-skip-card";
  manualSkipCard.dataset.enabled = "false";
  manualSkipCard.dataset.pending = "false";
  manualSkipCard.hidden = true;

  const manualSkipLabel = doc.createElement("span");
  manualSkipLabel.className = "mwi-lab-manual-skip-label";
  manualSkipLabel.textContent = "手动路径忽略跳过阈值";

  const manualSkipGroup = doc.createElement("div");
  manualSkipGroup.className = "mwi-lab-manual-skip-group";
  manualSkipGroup.setAttribute("role", "radiogroup");
  manualSkipGroup.setAttribute("aria-label", "手动路径忽略跳过阈值");
  manualSkipGroup.setAttribute("aria-busy", "false");

  const manualSkipNoBtn = doc.createElement("button");
  manualSkipNoBtn.type = "button";
  manualSkipNoBtn.className = "mwi-lab-manual-skip-btn";
  manualSkipNoBtn.dataset.value = "no";
  manualSkipNoBtn.setAttribute("role", "radio");
  manualSkipNoBtn.setAttribute("aria-checked", "true");
  manualSkipNoBtn.textContent = "否";

  const manualSkipYesBtn = doc.createElement("button");
  manualSkipYesBtn.type = "button";
  manualSkipYesBtn.className = "mwi-lab-manual-skip-btn";
  manualSkipYesBtn.dataset.value = "yes";
  manualSkipYesBtn.setAttribute("role", "radio");
  manualSkipYesBtn.setAttribute("aria-checked", "false");
  manualSkipYesBtn.textContent = "是";

  manualSkipGroup.append(manualSkipNoBtn, manualSkipYesBtn);
  manualSkipCard.append(manualSkipLabel, manualSkipGroup);

  let manualSkipAvailable = false;
  let manualSkipEnabled = false;
  let manualSkipPending = null;
  let manualSkipPendingTimer = null;
  let lastManualSkipSig = "";

  function clearManualSkipPendingTimer() {
    if (manualSkipPendingTimer !== null) {
      win?.clearTimeout?.(manualSkipPendingTimer);
      manualSkipPendingTimer = null;
    }
  }

  function renderManualSkipCard() {
    const isPending = manualSkipPending !== null;
    const displayed = isPending ? manualSkipPending : manualSkipEnabled;
    const sig = `${manualSkipAvailable ? 1 : 0}|${displayed ? 1 : 0}|${isPending ? 1 : 0}|${manualSkipEnabled ? 1 : 0}`;
    if (sig === lastManualSkipSig) return;
    lastManualSkipSig = sig;

    const wasHidden = manualSkipCard.hidden;
    manualSkipCard.hidden = !manualSkipAvailable;
    manualSkipCard.dataset.enabled = String(displayed);
    manualSkipCard.dataset.pending = String(isPending);
    manualSkipGroup.setAttribute("aria-busy", String(isPending));
    manualSkipNoBtn.setAttribute("aria-checked", String(!displayed));
    manualSkipYesBtn.setAttribute("aria-checked", String(displayed));
    manualSkipNoBtn.disabled = !manualSkipAvailable || isPending;
    manualSkipYesBtn.disabled = !manualSkipAvailable || isPending;
    setElementTooltip(manualSkipCard, {
      title: "手动路径忽略跳过阈值",
      badge: isPending ? "保存中" : displayed ? "已开启" : "已关闭",
      tone: displayed ? "good" : undefined,
      note: "开启后，手动点击地图可排队超过跳过阈值的红字房间；与游戏「自动化」页设置实时同步。"
    });
    if (wasHidden !== manualSkipCard.hidden && anchor?.isConnected) {
      schedulePosition();
    }
  }

  function syncManualPathIgnoreSkip({ available = false, enabled = false } = {}) {
    manualSkipAvailable = Boolean(available);
    manualSkipEnabled = Boolean(enabled);
    if (!manualSkipAvailable || (manualSkipPending !== null && manualSkipEnabled === manualSkipPending)) {
      clearManualSkipPendingTimer();
      manualSkipPending = null;
    }
    renderManualSkipCard();
  }

  function handleManualSkipSelect(nextValue) {
    const target = Boolean(nextValue);
    if (!manualSkipAvailable || manualSkipPending !== null || target === manualSkipEnabled) return;
    if (typeof onManualPathIgnoreSkipChange !== "function") return;
    clearManualSkipPendingTimer();
    manualSkipPending = target;
    renderManualSkipCard();
    let ok = false;
    try {
      ok = onManualPathIgnoreSkipChange(target) !== false;
    } catch {
      ok = false;
    }
    if (!ok) {
      manualSkipPending = null;
      renderManualSkipCard();
      return;
    }
    if (manualSkipPending !== null && typeof win?.setTimeout === "function") {
      manualSkipPendingTimer = win.setTimeout(() => {
        manualSkipPendingTimer = null;
        if (manualSkipPending !== null) {
          manualSkipPending = null;
          renderManualSkipCard();
        }
      }, 2500);
    }
  }

  manualSkipNoBtn.addEventListener("click", () => handleManualSkipSelect(false));
  manualSkipYesBtn.addEventListener("click", () => handleManualSkipSelect(true));

  const liveRoomSlot = doc.createElement("div");
  liveRoomSlot.id = "mwi-labyrinth-live-room-slot";

  const calculationSlot = doc.createElement("div");
  calculationSlot.id = "mwi-labyrinth-calculation-slot";

  routeSection.append(deepView.element, manualSkipCard, annotationView.element, beaconView.element);
  content.append(routeSection, liveRoomSlot, calculationSlot);
  panel.append(launcher, content);

  // ---------- 布局持久化与零回流拖拽 ----------

  function isFloating() {
    return Boolean(layoutState.position);
  }

  function saveLayoutState() {
    try {
      store?.setItem?.(STORAGE_KEYS.PANEL_LAYOUT, JSON.stringify(layoutState));
    } catch {
      /* 仅本次会话有效 */
    }
  }

  function syncCollapseUi() {
    const expanded = !layoutState.collapsed;
    panel.dataset.expanded = String(expanded);
    content.hidden = layoutState.collapsed;
    collapseBtn.setAttribute("aria-expanded", String(expanded));
    const label = layoutState.collapsed ? "展开迷宫助手" : "收起迷宫助手";
    collapseBtn.setAttribute("aria-label", label);
    setElementTooltip(collapseBtn, label);
  }

  // P1 修复：严格分离 DOM 读阶段与 DOM 写阶段，将 grid.clientWidth/Height 读取前移，彻底消除第 3 次强制回流
  function position() {
    if (!anchor?.isConnected && !isFloating()) return;

    // Phase 1: 纯读阶段
    const floatingNow = isFloating();
    const anchorConnected = Boolean(anchor?.isConnected);
    const panelConnected = Boolean(panel.isConnected);
    const anchorVisible = anchorConnected ? anchor.getClientRects().length > 0 : false;
    const anchorWidth = !floatingNow && anchorVisible ? anchor.getBoundingClientRect().width : 0;
    const hostClientWidth = !floatingNow && layoutHost ? layoutHost.clientWidth : 0;
    const anchorClientWidth = anchorConnected ? (anchor.clientWidth ?? -1) : -1;
    const anchorClientHeight = anchorConnected ? (anchor.clientHeight ?? -1) : -1;
    const anchorZoom = anchorConnected ? anchor.style?.zoom || "" : "";
    const vpWidth = Number(win?.innerWidth) || doc.documentElement?.clientWidth || 1280;
    const vpHeight = Number(win?.innerHeight) || doc.documentElement?.clientHeight || 720;
    const panelRect = floatingNow && panelConnected ? panel.getBoundingClientRect() : null;

    // Phase 2: 纯写阶段
    syncCollapseUi();
    const floatingStr = String(floatingNow);
    if (panel.dataset.mwiLabFloating !== floatingStr) panel.dataset.mwiLabFloating = floatingStr;

    if (anchorConnected) {
      const nextHidden = !anchorVisible;
      if (panel.hidden !== nextHidden) panel.hidden = nextHidden;
    }

    if (floatingNow) {
      if (layoutHost && layoutHost.dataset.mwiLabyrinthStacked !== "false") {
        layoutHost.dataset.mwiLabyrinthStacked = "false";
      }
      if (panel.parentElement !== doc.body && doc.body) doc.body.append(panel);
      const size = panelRect && panelRect.width > 0 ? panelRect : { width: 270, height: 180 };
      const pt = clampPanelPoint(layoutState.position, size, { width: vpWidth, height: vpHeight });
      const leftPx = `${Math.round(pt.x)}px`;
      const topPx = `${Math.round(pt.y)}px`;
      if (panel.style.left !== leftPx) panel.style.left = leftPx;
      if (panel.style.top !== topPx) panel.style.top = topPx;
      if (anchorConnected) {
        syncGridOverlayLayout(anchor, {
          width: anchorClientWidth,
          height: anchorClientHeight,
          zoom: anchorZoom
        });
      }
      return;
    }

    if (panel.style.left) panel.style.removeProperty("left");
    if (panel.style.top) panel.style.removeProperty("top");
    if (layoutHost) {
      if (panel.parentElement !== layoutHost) layoutHost.prepend(panel);
      const stacked = String(anchorWidth + 300 > hostClientWidth);
      if (layoutHost.dataset.mwiLabyrinthStacked !== stacked) layoutHost.dataset.mwiLabyrinthStacked = stacked;
    }
    syncGridOverlayLayout(anchor, {
      width: anchorClientWidth,
      height: anchorClientHeight,
      zoom: anchorZoom
    });
  }

  function syncGridOverlayLayout(grid, measured = null) {
    if (!grid?.isConnected) return;
    const nextW = measured ? measured.width : (grid.clientWidth ?? -1);
    const nextH = measured ? measured.height : (grid.clientHeight ?? -1);
    const nextZoom = measured ? measured.zoom : grid.style?.zoom || "";
    if (
      grid === lastLayoutGrid &&
      nextW === lastLayoutWidth &&
      nextH === lastLayoutHeight &&
      nextZoom === lastLayoutZoom
    ) {
      return;
    }
    lastLayoutGrid = grid;
    lastLayoutWidth = nextW;
    lastLayoutHeight = nextH;
    lastLayoutZoom = nextZoom;
    annotationView.layout();
    beaconView.layout(true);
  }

  function schedulePosition() {
    if (positionFrame !== null) return;
    if (typeof win?.requestAnimationFrame === "function") {
      positionFrame = win.requestAnimationFrame(() => {
        positionFrame = null;
        position();
      });
    } else {
      position();
    }
  }

  function flushDragFrame() {
    if (dragFrame !== null) {
      win?.cancelAnimationFrame?.(dragFrame);
      dragFrame = null;
    }
    if (drag && drag.moved && layoutState.position) {
      if (panel.parentElement !== doc.body && doc.body) doc.body.append(panel);
      panel.dataset.mwiLabFloating = "true";
      if (layoutHost) layoutHost.dataset.mwiLabyrinthStacked = "false";
      panel.style.left = `${Math.round(layoutState.position.x)}px`;
      panel.style.top = `${Math.round(layoutState.position.y)}px`;
    }
  }

  function bindDragListeners() {
    if (dragListenersBound) return;
    dragListenersBound = true;
    win?.addEventListener?.("pointermove", onWindowPointerMove);
    win?.addEventListener?.("pointerup", onWindowPointerUp);
    win?.addEventListener?.("pointercancel", onWindowPointerUp);
    win?.addEventListener?.("blur", onWindowBlur);
  }

  function unbindDragListeners() {
    if (!dragListenersBound) return;
    dragListenersBound = false;
    win?.removeEventListener?.("pointermove", onWindowPointerMove);
    win?.removeEventListener?.("pointerup", onWindowPointerUp);
    win?.removeEventListener?.("pointercancel", onWindowPointerUp);
    win?.removeEventListener?.("blur", onWindowBlur);
  }

  function cancelDrag(persist = true) {
    unbindDragListeners();
    if (!drag) return;
    flushDragFrame();
    const moved = drag.moved;
    drag = null;
    delete panel.dataset.mwiLabDragging;
    if (persist && moved) saveLayoutState();
  }

  function resetPanelPosition() {
    cancelDrag(false);
    layoutState.position = null;
    saveLayoutState();
    position();
  }

  const isInteractive = (target) => Boolean(target?.closest?.("button,input,select,a,[role=dialog]"));

  function onLauncherPointerDown(event) {
    if (event.button !== 0 || event.isPrimary === false || isInteractive(event.target)) return;
    const rect = panel.getBoundingClientRect();
    const vpWidth = Number(win?.innerWidth) || doc.documentElement?.clientWidth || 1280;
    const vpHeight = Number(win?.innerHeight) || doc.documentElement?.clientHeight || 720;
    drag = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      left: rect.left,
      top: rect.top,
      width: Math.max(200, rect.width || 270),
      height: Math.max(42, rect.height || 180),
      vpWidth,
      vpHeight,
      moved: false
    };
    bindDragListeners();
    event.preventDefault();
    launcher.focus({ preventScroll: true });
  }

  function onWindowPointerMove(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) < 4) return;
    if (!drag.moved) {
      drag.moved = true;
      companion.close();
      panel.dataset.mwiLabDragging = "true";
      panel.dataset.mwiLabFloating = "true";
      if (layoutHost) layoutHost.dataset.mwiLabyrinthStacked = "false";
      if (panel.parentElement !== doc.body && doc.body) doc.body.append(panel);
    }
    layoutState.position = clampPanelPoint(
      { x: drag.left + dx, y: drag.top + dy },
      { width: drag.width, height: drag.height },
      { width: drag.vpWidth, height: drag.vpHeight }
    );
    if (typeof win?.requestAnimationFrame === "function") {
      if (dragFrame === null) {
        dragFrame = win.requestAnimationFrame(() => {
          dragFrame = null;
          if (!drag || !layoutState.position) return;
          panel.style.left = `${Math.round(layoutState.position.x)}px`;
          panel.style.top = `${Math.round(layoutState.position.y)}px`;
        });
      }
    } else {
      panel.style.left = `${Math.round(layoutState.position.x)}px`;
      panel.style.top = `${Math.round(layoutState.position.y)}px`;
    }
  }

  function onWindowPointerUp(event) {
    if (drag && event.pointerId === drag.id) cancelDrag(true);
  }

  function onWindowBlur() {
    if (drag) cancelDrag(true);
  }

  function onLauncherDblClick(event) {
    if (!isInteractive(event.target)) resetPanelPosition();
  }

  function onLauncherKeyDown(event) {
    if (event.target !== launcher) return;
    if (event.key === "Home") {
      event.preventDefault();
      resetPanelPosition();
      return;
    }
    const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
    if (!delta) return;
    event.preventDefault();
    const rect = panel.getBoundingClientRect();
    const step = event.shiftKey ? 40 : 10;
    layoutState.position = clampPanelPoint({ x: rect.left + delta[0] * step, y: rect.top + delta[1] * step }, rect, {
      width: Number(win?.innerWidth) || doc.documentElement?.clientWidth || 1280,
      height: Number(win?.innerHeight) || doc.documentElement?.clientHeight || 720
    });
    companion.close();
    position();
    launcher.focus({ preventScroll: true });
    saveLayoutState();
  }

  function onCollapseClick() {
    layoutState.collapsed = !layoutState.collapsed;
    companion.close();
    syncCollapseUi();
    position();
    saveLayoutState();
  }

  collapseBtn.addEventListener("click", onCollapseClick);
  launcher.addEventListener("pointerdown", onLauncherPointerDown);
  launcher.addEventListener("dblclick", onLauncherDblClick);
  launcher.addEventListener("keydown", onLauncherKeyDown);
  syncCollapseUi();

  // ---------- 地图缩放 ----------

  function syncZoom() {
    zoomMinus.disabled = !zoomGrid || zoomPercent <= 50;
    zoomPlus.disabled = !zoomGrid || zoomPercent >= 200;
    zoomReset.disabled = !zoomGrid;
    zoomReset.textContent = `${zoomPercent}%`;
    if (zoomGrid) {
      if (zoomPercent === 100) {
        if (originalZoom) zoomGrid.style.setProperty("zoom", originalZoom, originalZoomPriority);
        else zoomGrid.style.removeProperty("zoom");
      } else {
        zoomGrid.style.setProperty("zoom", `${zoomPercent}%`);
      }
    }
  }

  function attachZoom(grid) {
    if (grid === zoomGrid) return;
    if (zoomGrid) {
      if (originalZoom) zoomGrid.style.setProperty("zoom", originalZoom, originalZoomPriority);
      else zoomGrid.style.removeProperty("zoom");
    }
    zoomGrid = grid || null;
    originalZoom = zoomGrid?.style.getPropertyValue("zoom") || "";
    originalZoomPriority = zoomGrid?.style.getPropertyPriority("zoom") || "";
    syncZoom();
  }

  function setZoom(value) {
    zoomPercent = Math.max(50, Math.min(200, value));
    syncZoom();
    annotationView.layout();
    beaconView.layout(true);
    schedulePosition();
    try {
      store?.setItem?.(MAP_ZOOM_KEY, String(zoomPercent));
    } catch {
      setElementTooltip(zoomReset, "恢复 100%（当前缩放仅在本次页面有效）");
    }
  }

  zoomMinus.addEventListener("click", () => setZoom(zoomPercent - 10));
  zoomPlus.addEventListener("click", () => setZoom(zoomPercent + 10));
  zoomReset.addEventListener("click", () => setZoom(100));
  syncZoom();

  // ---------- 挂载与窗口监听 ----------

  const resizeObserver = typeof win?.ResizeObserver === "function" ? new win.ResizeObserver(schedulePosition) : null;

  function releaseLayout() {
    resizeObserver?.disconnect();
    layoutHost?.classList.remove("mwi-labyrinth-map-group");
    if (layoutHost) delete layoutHost.dataset.mwiLabyrinthStacked;
    layoutHost = null;
  }

  function mount(grid, { reposition = true } = {}) {
    const previousAnchor = anchor;
    anchor = grid || null;
    const nextHost = grid?.parentElement || null;
    if (nextHost && layoutHost !== nextHost) {
      releaseLayout();
      layoutHost = nextHost;
      layoutHost.classList.add("mwi-labyrinth-map-group");
      resizeObserver?.observe(layoutHost);
      resizeObserver?.observe(grid);
      resizeObserver?.observe(panel);
    } else if (nextHost && previousAnchor !== grid) {
      if (previousAnchor) resizeObserver?.unobserve(previousAnchor);
      if (grid) resizeObserver?.observe(grid);
    }
    if (layoutHost && !isFloating() && panel.parentElement !== layoutHost) layoutHost.prepend(panel);
    if (reposition) position();
  }

  function detach() {
    cancelDrag(true);
    releaseLayout();
    anchor = null;
    panel.remove();
  }

  function onScroll(event) {
    if (!isFloating() || !anchor?.isConnected) return;
    const target = event?.target;
    if (
      target &&
      target !== doc &&
      target !== win &&
      typeof target.contains === "function" &&
      !target.contains(anchor)
    ) {
      return;
    }
    schedulePosition();
  }

  win?.addEventListener?.("resize", schedulePosition);
  win?.addEventListener?.("scroll", onScroll, { capture: true, passive: true });

  // ---------- 路线策略与经典地图覆层 ----------

  function effectiveStrategy() {
    const resolved = resolveFloorStrategy({
      automatic: toggle.checked,
      stopBeforeFloor,
      floor: lastMap?.floor ?? null,
      override: floorOverride
    });
    return strategyButtons.has(resolved) ? resolved : STRATEGIES.OFF;
  }

  function notifyStrategyIfChanged(strategy) {
    if (strategy === lastEmittedStrategy) return;
    lastEmittedStrategy = strategy;
    onStrategyChange?.(strategy, { floorKey: currentFloorKey, map: lastMap });
  }

  function saveRoute() {
    savedRoute = {
      automatic: toggle.checked,
      override:
        typeof currentFloorKey === "string" && strategyButtons.has(floorOverride)
          ? { key: currentFloorKey, value: floorOverride }
          : null
    };
    try {
      store?.setItem?.(ROUTE_DISPLAY_STORAGE_KEY, JSON.stringify(savedRoute));
    } catch {
      displayError.textContent = "设置未能保存，刷新后需重新设置。";
      displayError.hidden = false;
    }
  }

  function clearRouteMarkers() {
    for (const entry of routeMarkers.values()) entry.marker.remove();
    routeMarkers.clear();
  }

  function updateDisplayControls(strategy) {
    const disabled = !lastMap || !lastResult;
    for (const [id, btn] of strategyButtons.entries()) {
      const checkedStr = String(strategy === id);
      if (btn.getAttribute("aria-checked") !== checkedStr) btn.setAttribute("aria-checked", checkedStr);
      if (btn.disabled !== disabled) btn.disabled = disabled;
    }
    const nextHelpHidden = !(lastMap && stopBeforeFloor !== null && lastMap.floor == null);
    if (floorHelp.hidden !== nextHelpHidden) floorHelp.hidden = nextHelpHidden;
    const nextHelpText = nextHelpHidden ? "" : "暂未识别当前层，可手动切换本层策略";
    if (floorHelp.textContent !== nextHelpText) floorHelp.textContent = nextHelpText;
  }

  function updateDeepView(force = false) {
    if (!lastMap) return;
    deepView.update(lastMap, lastState, {
      maxBeacons: beaconView.getCount(),
      roomEvaluations: lastExtras.roomEvaluations ?? null,
      resultsStore: lastExtras.resultsStore ?? null,
      calculator: lastExtras.calculator ?? null,
      initClientData: lastExtras.initClientData ?? null,
      skipContext: lastExtras.skipContext ?? null,
      batchCalculating: Boolean(lastExtras.batchCalculating),
      onLayoutChange: schedulePosition,
      force
    });
  }

  function syncStrategyLifecycle({ updateBeacons = true } = {}) {
    const strategy = effectiveStrategy();
    notifyStrategyIfChanged(strategy);
    // 先同步探照灯视图更新当前楼层余量与数量，再驱动收益规划读取最新 maxBeacons，杜绝时序倒置读旧值
    if (updateBeacons && lastMap) {
      beaconView.update(lastMap, {
        strategy: strategy === STRATEGIES.GAIN ? STRATEGIES.GAIN : STRATEGIES.SPEED,
        gainBeacon: strategy === STRATEGIES.GAIN ? activeGainPlan?.beacon || null : null
      });
    }
    const prevBatch = inBatchUpdate;
    inBatchUpdate = true;
    try {
      if (strategy === STRATEGIES.GAIN && lastMap) {
        updateDeepView(false);
      } else {
        deepView.hide();
        activeGainPlan = null;
      }
    } finally {
      inBatchUpdate = prevBatch;
    }
  }

  function renderRoutePlan(plan) {
    if (!plan || !lastMap?.nodes) {
      clearRouteMarkers();
      return;
    }

    const desired = new Map();
    for (const step of plan.steps || []) {
      const node = lastMap.nodes[step.id];
      if (!node || desired.has(step.id)) continue;

      const cell = lastMap.cells[step.id];
      const forced = step.action === "shroud";
      const isTreasure = Boolean(cell && cell.type === "treasure" && !cell.visited);
      const tooltip = forced
        ? Number.isFinite(step.forceChance)
          ? `需手动使用斗篷，成功率 ${Math.round(step.forceChance * 100)}%`
          : "需手动使用斗篷"
        : null;
      const text = forced
        ? step.order != null
          ? `${step.order}篷`
          : "篷"
        : isTreasure
          ? step.order != null
            ? `${step.order}宝`
            : "宝"
          : step.order != null
            ? String(step.order)
            : "";

      desired.set(step.id, {
        node,
        known: Boolean(step.known),
        treasure: isTreasure,
        force: forced,
        text,
        tooltip
      });
    }

    const primaryTreasure = (plan.treasures || []).find((tr) => tr.included && Array.isArray(tr.path));
    if (primaryTreasure) {
      for (const id of primaryTreasure.path) {
        const cell = lastMap.cells[id];
        if (!cell || id === primaryTreasure.source || cell.visited || cell.entered || desired.has(id)) {
          continue;
        }
        const node = lastMap.nodes[id];
        if (!node) continue;
        desired.set(id, {
          node,
          known: Boolean(cell.revealed && cell.passable === true),
          treasure: true,
          force: false,
          text: id === primaryTreasure.id ? "宝" : "·",
          tooltip: null
        });
      }
    }

    // 差量 diff：移除多余/换格旧标记，复用未变格，仅创建/更新变化格
    for (const [id, entry] of routeMarkers.entries()) {
      const next = desired.get(id);
      if (!next || entry.node !== next.node || !entry.marker.isConnected) {
        entry.marker.remove();
        routeMarkers.delete(id);
      }
    }

    for (const [id, spec] of desired.entries()) {
      const sig = `${spec.known ? 1 : 0}|${spec.treasure ? 1 : 0}|${spec.force ? 1 : 0}|${spec.text}|${spec.tooltip || ""}`;
      let entry = routeMarkers.get(id);
      if (entry && entry.sig === sig && entry.marker.parentElement === spec.node) {
        continue;
      }
      if (!entry) {
        const marker = doc.createElement("span");
        marker.className = "mwi-lab-route";
        marker.setAttribute("aria-hidden", "true");
        const textEl = doc.createElement("b");
        marker.append(textEl);
        entry = { node: spec.node, marker, textEl, sig: "" };
        routeMarkers.set(id, entry);
      }
      const { marker, textEl } = entry;
      const knownStr = String(spec.known);
      if (marker.dataset.known !== knownStr) marker.dataset.known = knownStr;
      const treasureStr = String(spec.treasure);
      if (marker.dataset.treasure !== treasureStr) marker.dataset.treasure = treasureStr;
      const forceStr = String(spec.force);
      if (marker.dataset.force !== forceStr) marker.dataset.force = forceStr;
      if (textEl.textContent !== spec.text) textEl.textContent = spec.text;
      setElementTooltip(marker, spec.tooltip);
      if (marker.parentElement !== spec.node) spec.node.append(marker);
      entry.node = spec.node;
      entry.sig = sig;
    }
  }

  function updateNotices(strategy) {
    if (!lastMap || !lastResult) return;
    const main = lastResult.main;
    const forced = lastResult.breakthrough;
    const notices = [];
    if (strategy === STRATEGIES.SPEED) {
      if (!main && !forced) notices.push("暂无可行路线");
      if (forced?.forceSuccess < 1) notices.push("斗篷可能失败，失败后重新规划");
      const forceMessages = {
        insufficient: "道具不足，参考路线当前无法执行",
        "unknown-count": "未读到剩余道具数，请先核对",
        "unknown-item": "未识别当前道具，无法判断可突破房间",
        ineligible: "当前道具无法突破已知障碍"
      };
      if (forceMessages[lastResult.forceStatus]) notices.push(forceMessages[lastResult.forceStatus]);
    }
    if (main && !main.explorationOptimal && strategy === STRATEGIES.SPEED) {
      setElementTooltip(
        routeSection,
        main.forceCount
          ? "最少斗篷与新格路线已找到；同成本成功率及探索收益未穷尽。"
          : "路线已找到；顺路探索收益未穷尽。"
      );
    } else {
      setElementTooltip(routeSection, null);
    }
    note.textContent = notices.join(" · ");
    note.hidden = !notices.length;
  }

  function drawRoute() {
    const strategy = effectiveStrategy();
    updateDisplayControls(strategy);
    updateNotices(strategy);
    if (strategy === STRATEGIES.OFF || !lastMap || !lastResult) {
      clearRouteMarkers();
      return;
    }
    if (strategy === STRATEGIES.GAIN) {
      renderRoutePlan(activeGainPlan);
      return;
    }
    renderRoutePlan(adaptSpeedResult(lastMap, lastResult));
  }

  for (const [id, btn] of strategyButtons.entries()) {
    btn.addEventListener("click", () => {
      if (floorOverride === id && effectiveStrategy() === id) return;
      floorOverride = id;
      saveRoute();
      syncStrategyLifecycle();
      drawRoute();
      position();
    });
  }

  toggle.addEventListener("change", () => {
    toggleLabel.dataset.checked = String(toggle.checked);
    floorOverride = null;
    saveRoute();
    syncStrategyLifecycle();
    drawRoute();
    position();
  });

  floorInput.addEventListener("change", () => {
    const raw = floorInput.value.trim();
    const value = raw === "" ? null : Number(raw);
    if (floorInput.validity.badInput || (value !== null && (!Number.isSafeInteger(value) || value < 1))) {
      displayError.textContent = "请输入大于等于 1 的整数，或留空表示不限。";
      displayError.hidden = false;
      floorInput.setAttribute("aria-invalid", "true");
      position();
      return;
    }
    floorInput.removeAttribute("aria-invalid");
    stopBeforeFloor = value;
    floorOverride = null;
    displayError.hidden = true;
    saveRoute();
    try {
      if (value === null) store?.removeItem?.(STOP_FLOOR_KEY);
      else store?.setItem?.(STOP_FLOOR_KEY, String(value));
    } catch {
      displayError.textContent = "设置已在本次生效，但未能保存，刷新后需重新设置。";
      displayError.hidden = false;
    }
    syncStrategyLifecycle();
    drawRoute();
    position();
  });

  function normalizeExtras(extras) {
    if (!extras || typeof extras !== "object") return {};
    if (typeof extras.getRoomEvaluations === "function" && !extras.calculator) {
      return { ...extras, calculator: extras };
    }
    return extras;
  }

  function updateHover(map, state) {
    if (state !== undefined) lastState = state;
    if (!map) return;
    if (lastMap) {
      lastMap.beaconMode = map.beaconMode;
      lastMap.shroudMode = map.shroudMode;
      lastMap.beaconHover = map.beaconHover;
      lastMap.beaconPreviewCount = map.beaconPreviewCount;
    }
    annotationView.update(map);
    beaconView.updateHover(map);
  }

  function updateReveal(map, extras = {}) {
    const opts = normalizeExtras(extras);
    lastMap = map;
    if (opts.state !== undefined) lastState = opts.state;
    if (Object.keys(opts).length) lastExtras = { ...lastExtras, ...opts };
    attachZoom(map.grid);
    annotationView.update(map);
    const strategy = effectiveStrategy();
    beaconView.update(map, {
      strategy: strategy === STRATEGIES.GAIN ? STRATEGIES.GAIN : STRATEGIES.SPEED,
      gainBeacon: strategy === STRATEGIES.GAIN ? activeGainPlan?.beacon || null : null
    });
    if (opts.reposition !== false) {
      const prevBatch = inBatchUpdate;
      inBatchUpdate = true;
      try {
        if (strategy === STRATEGIES.GAIN && lastMap) updateDeepView(false);
      } finally {
        inBatchUpdate = prevBatch;
      }
    }
    if (opts.reposition !== false) {
      position();
    }
  }

  function update(map, speedResult, state, extras = {}) {
    const key = map.floorKey ?? map.grid;
    if (key !== currentFloorKey) {
      deepView.hide();
      activeGainPlan = null;
      floorOverride =
        typeof key === "string" && savedRoute.override?.key === key && strategyButtons.has(savedRoute.override.value)
          ? savedRoute.override.value
          : null;
      if (
        typeof key === "string" &&
        savedRoute.override &&
        (savedRoute.override.key !== key || !strategyButtons.has(savedRoute.override.value))
      ) {
        savedRoute.override = null;
      }
    }
    currentFloorKey = key;
    lastMap = map;
    lastResult = speedResult;
    if (state !== undefined) lastState = state;
    lastExtras = normalizeExtras(extras);

    // 合并为单趟执行：先绘路线标记，再绘探照灯标点以首帧即完成路线避让，零首帧撞车
    mount(map.grid, { reposition: false });
    attachZoom(map.grid);
    annotationView.update(map);
    drawRoute();
    syncStrategyLifecycle({ updateBeacons: true });
    companion.sync();
    position();
  }

  function error(message, anchorGrid = null) {
    clearRouteMarkers();
    beaconView.hide();
    annotationView.hide();
    deepView.hide();
    tooltipDelegate?.hide?.();
    activeGainPlan = null;
    if (anchorGrid) mount(anchorGrid);
    note.textContent = `${message}。地图恢复后自动重试`;
    note.hidden = false;
    setElementTooltip(routeSection, null);
    lastMap = null;
    lastResult = null;
    floorOverride = null;
    updateDisplayControls(effectiveStrategy());
  }

  function hide() {
    clearManualSkipPendingTimer();
    manualSkipPending = null;
    renderManualSkipCard();
    deepView.hide();
    activeGainPlan = null;
    attachZoom(null);
    clearRouteMarkers();
    beaconView.hide();
    annotationView.hide();
    tooltipDelegate?.hide?.();
    companion.close();
    detach();
    lastLayoutGrid = null;
    lastLayoutWidth = -1;
    lastLayoutHeight = -1;
    lastLayoutZoom = "";
    note.textContent = "打开迷宫地图后，可查看路线并计算房间。";
    note.hidden = false;
    if (!lastMap?.floorKey) {
      floorOverride = null;
      currentFloorKey = null;
    }
    lastMap = null;
    updateDisplayControls(effectiveStrategy());
  }

  function destroy() {
    clearManualSkipPendingTimer();
    manualSkipPending = null;
    deepView.destroy();
    annotationView.destroy();
    beaconView.destroy();
    companion.destroy();
    attachZoom(null);
    clearRouteMarkers();
    tooltipDelegate?.hide?.();
    cancelDrag(false);
    collapseBtn.removeEventListener("click", onCollapseClick);
    launcher.removeEventListener("pointerdown", onLauncherPointerDown);
    launcher.removeEventListener("dblclick", onLauncherDblClick);
    launcher.removeEventListener("keydown", onLauncherKeyDown);
    win?.removeEventListener?.("resize", schedulePosition);
    win?.removeEventListener?.("scroll", onScroll, true);
    if (positionFrame !== null) {
      win?.cancelAnimationFrame?.(positionFrame);
      positionFrame = null;
    }
    detach();
  }

  return Object.freeze({
    element: panel,
    calculationHost(grid) {
      mount(grid);
      return calculationSlot;
    },
    liveRoomHost() {
      return liveRoomSlot;
    },
    update,
    updateReveal,
    updateHover,
    syncManualPathIgnoreSkip,
    error,
    hide,
    destroy
  });
}
