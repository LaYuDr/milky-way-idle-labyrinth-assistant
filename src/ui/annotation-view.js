// 迷宫地图手工标记视图（纯 ESM）：
// - 接入 src/features/annotations.js，删除独立 <style>；
// - P1 性能修复：
//   1. 缓存格网 rects 与中心点（仅在网格/窗口尺寸或滚动变化时失效），消除 pointermove 扫描 64 格 getBoundingClientRect()；
//   2. 脏格增量更新 + 复用持久化 SVG <path> 节点仅写 d 属性，消除拖拽每跨 1 格删除重建全盘 DOM。

import {
  TOOLS,
  applySticker,
  beaconPreviewCells,
  clone,
  createEmpty,
  interpolateCells,
  isEmpty,
  loadFloor,
  normalize,
  saveFloor,
  stepPath,
  summarize
} from "../features/annotations.js";
import { setElementTooltip } from "./tooltip.js";

const SVG_NS = "http://www.w3.org/2000/svg";
const MAX_HISTORY = 40;
const FALLBACK_UNIT = 60;

const ICONS = Object.freeze({
  path: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="5" r="2.5"/><path d="M7 17l5-5 2 2 4-7"/></svg>',
  star: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="m12 2.5 2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.3 6.1 20.5l1.2-6.5-4.8-4.6 6.6-.9z"/></svg>',
  shroud:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 5 7v5c0 5 3 8.5 7 9.5 4-1 7-4.5 7-9.5V7z" fill="currentColor" fill-opacity="0.22"/></svg>',
  beacon:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="currentColor" fill-opacity="0.25"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1"/></svg>',
  avoid:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
  maybe:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M9.5 9a2.8 2.8 0 0 1 5.2 1.3c0 2-2.7 2.4-2.7 4.2"/><circle cx="12" cy="18.5" r="1" fill="currentColor"/></svg>',
  eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>'
});

function buildSmoothPath(points, radius = 9) {
  if (!points.length) return "";
  if (points.length === 1) return `M ${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`;
  if (points.length === 2) {
    return `M ${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)} L ${points[1][0].toFixed(1)} ${points[1][1].toFixed(1)}`;
  }
  const parts = [`M ${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`];
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1];
    const curr = points[i];
    const next = points[i + 1];
    const vx1 = prev[0] - curr[0];
    const vy1 = prev[1] - curr[1];
    const vx2 = next[0] - curr[0];
    const vy2 = next[1] - curr[1];
    const len1 = Math.hypot(vx1, vy1);
    const len2 = Math.hypot(vx2, vy2);
    const r = Math.min(radius, len1 * 0.45, len2 * 0.45);
    if (r < 1) {
      parts.push(`L ${curr[0].toFixed(1)} ${curr[1].toFixed(1)}`);
      continue;
    }
    const ax = curr[0] + (vx1 / len1) * r;
    const ay = curr[1] + (vy1 / len1) * r;
    const bx = curr[0] + (vx2 / len2) * r;
    const by = curr[1] + (vy2 / len2) * r;
    parts.push(
      `L ${ax.toFixed(1)} ${ay.toFixed(1)} Q ${curr[0].toFixed(1)} ${curr[1].toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)}`
    );
  }
  const end = points[points.length - 1];
  parts.push(`L ${end[0].toFixed(1)} ${end[1].toFixed(1)}`);
  return parts.join(" ");
}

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

export function createAnnotationView({
  doc = globalThis.document,
  win = doc?.defaultView || globalThis.window || globalThis,
  storage = null,
  onLayoutChange = null
} = {}) {
  const store = resolveGlobalStorage(win, storage);
  const toolMap = Object.fromEntries(TOOLS.map((tool) => [tool.id, tool]));

  const container = doc.createElement("section");
  container.className = "mwi-lab-card mwi-lab-marks";
  container.setAttribute("aria-label", "地图标记");

  const head = doc.createElement("div");
  head.className = "mwi-lab-marks-head";
  const headInfo = doc.createElement("div");
  headInfo.className = "mwi-lab-marks-title";
  const heading = doc.createElement("strong");
  heading.textContent = "地图标记";
  const countPill = doc.createElement("span");
  countPill.className = "mwi-lab-marks-count";
  headInfo.append(heading, countPill);

  const headActions = doc.createElement("div");
  headActions.className = "mwi-lab-marks-actions";
  const eyeButton = doc.createElement("button");
  eyeButton.type = "button";
  eyeButton.className = "mwi-lab-marks-eye";
  eyeButton.innerHTML = ICONS.eye;
  const editButton = doc.createElement("button");
  editButton.type = "button";
  editButton.className = "mwi-lab-marks-toggle";
  headActions.append(eyeButton, editButton);
  head.append(headInfo, headActions);

  const body = doc.createElement("div");
  body.className = "mwi-lab-marks-body";
  body.hidden = true;

  const toolGrid = doc.createElement("div");
  toolGrid.className = "mwi-lab-marks-tools";
  const toolButtons = new Map();
  for (const tool of TOOLS) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "mwi-lab-marks-tool";
    btn.dataset.tool = tool.id;
    btn.dataset.tone = tool.tone;
    setElementTooltip(btn, `${tool.label}（快捷键 ${tool.key}）`);
    btn.innerHTML = `<span class="mwi-lab-marks-tool-icon" style="color:${tool.color}">${ICONS[tool.id]}</span><span>${tool.label}</span>`;
    btn.addEventListener("click", () => {
      activeTool = tool.id;
      invalidateRectsCache();
      renderPanel();
      renderHover();
    });
    toolButtons.set(tool.id, btn);
    toolGrid.append(btn);
  }

  const routeRow = doc.createElement("div");
  routeRow.className = "mwi-lab-marks-route-row";
  const routeLabel = doc.createElement("span");
  routeLabel.textContent = "路线槽位";
  const slotGroup = doc.createElement("div");
  slotGroup.className = "mwi-lab-marks-slots";
  const slotButtons = new Map();
  for (const [slotId, label] of [
    ["primary", "主线(青)"],
    ["alt", "备选(紫)"]
  ]) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "mwi-lab-marks-slot";
    btn.dataset.slot = slotId;
    btn.textContent = label;
    btn.addEventListener("click", () => {
      routeSlot = slotId;
      activeTool = "path";
      invalidateRectsCache();
      renderPanel();
      renderHover();
    });
    slotButtons.set(slotId, btn);
    slotGroup.append(btn);
  }
  routeRow.append(routeLabel, slotGroup);

  const utilRow = doc.createElement("div");
  utilRow.className = "mwi-lab-marks-utils";
  const rangeLabel = doc.createElement("label");
  rangeLabel.className = "mwi-lab-marks-range-toggle";
  const rangeCheck = doc.createElement("input");
  rangeCheck.type = "checkbox";
  rangeCheck.checked = true;
  const rangeText = doc.createElement("span");
  rangeText.textContent = "显示灯标范围";
  rangeLabel.append(rangeCheck, rangeText);

  const utilButtons = doc.createElement("div");
  utilButtons.className = "mwi-lab-marks-util-buttons";
  const undoButton = doc.createElement("button");
  undoButton.type = "button";
  undoButton.className = "mwi-lab-marks-util";
  undoButton.textContent = "撤销";
  setElementTooltip(undoButton, "撤销上一步（Ctrl/Cmd+Z）");
  const clearButton = doc.createElement("button");
  clearButton.type = "button";
  clearButton.className = "mwi-lab-marks-util mwi-lab-marks-clear";
  clearButton.textContent = "清空";
  setElementTooltip(clearButton, "清空本层全部标记");
  utilButtons.append(undoButton, clearButton);
  utilRow.append(rangeLabel, utilButtons);

  const summaryBox = doc.createElement("div");
  summaryBox.className = "mwi-lab-marks-summary";
  const summaryRow1 = doc.createElement("div");
  summaryRow1.className = "mwi-lab-marks-summary-row";
  const summaryPrimaryWrap = doc.createElement("span");
  const summaryPrimaryVal = doc.createElement("b");
  summaryPrimaryVal.className = "mwi-lab-marks-c-primary";
  const summaryFogVal = doc.createElement("span");
  summaryPrimaryWrap.append("主线 ", summaryPrimaryVal, summaryFogVal);
  const summaryAltWrap = doc.createElement("span");
  const summaryAltVal = doc.createElement("b");
  summaryAltVal.className = "mwi-lab-marks-c-alt";
  summaryAltWrap.append("备选 ", summaryAltVal);
  summaryRow1.append(summaryPrimaryWrap, summaryAltWrap);

  const summaryRow2 = doc.createElement("div");
  summaryRow2.className = "mwi-lab-marks-summary-row";
  const summaryShroudWrap = doc.createElement("span");
  const summaryShroudVal = doc.createElement("b");
  summaryShroudVal.className = "mwi-lab-marks-c-shroud";
  summaryShroudWrap.append("斗篷 ", summaryShroudVal);
  const summaryBeaconWrap = doc.createElement("span");
  const summaryBeaconVal = doc.createElement("b");
  summaryBeaconVal.className = "mwi-lab-marks-c-beacon";
  const summaryBeaconExtra = doc.createElement("span");
  summaryBeaconWrap.append("灯 ", summaryBeaconVal, summaryBeaconExtra);
  summaryRow2.append(summaryShroudWrap, summaryBeaconWrap);
  summaryBox.append(summaryRow1, summaryRow2);

  const hint = doc.createElement("p");
  hint.className = "mwi-lab-marks-hint";
  hint.textContent = "左键标记/连线 · 右键擦除 · Shift+右键快标";

  const storageError = doc.createElement("p");
  storageError.className = "mwi-lab-marks-error";
  storageError.setAttribute("role", "status");
  storageError.hidden = true;

  body.append(toolGrid, routeRow, utilRow, summaryBox, hint, storageError);
  container.append(head, body);

  const shield = doc.createElement("div");
  shield.className = "mwi-lab-mark-shield";
  shield.dataset.mwiLabMark = "true";
  shield.setAttribute("aria-label", "迷宫地图标记画布，点击或拖拽进行标记，不会进入游戏房间");

  const quickMenu = doc.createElement("div");
  quickMenu.className = "mwi-lab-mark-menu";
  quickMenu.dataset.mwiLabMark = "true";
  quickMenu.hidden = true;

  // 持久化复用的主路线 SVG 与 4 条 <path>（拖拽时仅改 d 属性，零重建）
  const routeSvg = doc.createElementNS(SVG_NS, "svg");
  routeSvg.setAttribute("class", "mwi-lab-mark-svg");
  routeSvg.dataset.mwiLabMark = "true";
  routeSvg.setAttribute("preserveAspectRatio", "none");
  routeSvg.setAttribute("aria-hidden", "true");
  routeSvg.innerHTML =
    `<defs>` +
    `<marker id="mwi-lab-mark-arrow-p" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#91d8e4"/></marker>` +
    `<marker id="mwi-lab-mark-arrow-a" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#c084fc"/></marker>` +
    `</defs>`;

  function makeSvgPath(attrs) {
    const p = doc.createElementNS(SVG_NS, "path");
    p.setAttribute("fill", "none");
    p.setAttribute("stroke-linecap", "round");
    p.setAttribute("stroke-linejoin", "round");
    for (const [k, v] of Object.entries(attrs)) p.setAttribute(k, v);
    return p;
  }

  const altShadowPath = makeSvgPath({ stroke: "#0d0f18", "stroke-width": "5.5", opacity: "0.55" });
  const altLinePath = makeSvgPath({
    stroke: "#c084fc",
    "stroke-width": "2.8",
    "stroke-dasharray": "6 4",
    opacity: "0.86",
    "marker-end": "url(#mwi-lab-mark-arrow-a)"
  });
  const primaryShadowPath = makeSvgPath({ stroke: "#0d0f18", "stroke-width": "5.5", opacity: "0.55" });
  const primaryLinePath = makeSvgPath({
    stroke: "#91d8e4",
    "stroke-width": "2.8",
    opacity: "0.86",
    "marker-end": "url(#mwi-lab-mark-arrow-p)"
  });

  // 持久化复用的悬停框与悬停虚线 SVG
  const hoverBox = doc.createElement("span");
  hoverBox.className = "mwi-lab-mark-hover";
  hoverBox.dataset.mwiLabMark = "true";
  hoverBox.dataset.mwiLabMarkHover = "true";
  hoverBox.setAttribute("aria-hidden", "true");

  const hoverSvg = doc.createElementNS(SVG_NS, "svg");
  hoverSvg.setAttribute("class", "mwi-lab-mark-hover-svg");
  hoverSvg.dataset.mwiLabMark = "true";
  hoverSvg.dataset.mwiLabMarkHover = "true";
  hoverSvg.setAttribute("preserveAspectRatio", "none");
  hoverSvg.setAttribute("aria-hidden", "true");
  const hoverPath = doc.createElementNS(SVG_NS, "path");
  hoverPath.setAttribute("fill", "none");
  hoverPath.setAttribute("stroke-width", "2.4");
  hoverPath.setAttribute("stroke-dasharray", "4 4");
  hoverPath.setAttribute("stroke-linecap", "round");
  hoverPath.setAttribute("stroke-linejoin", "round");
  hoverPath.setAttribute("opacity", "0.6");
  hoverSvg.append(hoverPath);
  const hoverBeaconPool = [];
  let activeHoverBeaconCount = 0;

  let currentMap = null;
  let currentFloorKey = null;
  let boundGrid = null;
  let data = createEmpty();
  let history = [];
  let redoHistory = [];
  let marking = false;
  let visible = true;
  let activeTool = "path";
  let routeSlot = "primary";
  let showBeaconRange = true;
  let dragState = null;
  let hoverId = null;
  let hoverRafId = null;
  let pendingHoverX = 0;
  let pendingHoverY = 0;
  let resizeRafId = null;
  let lastPanelSig = "";

  // P1 几何与脏格缓存
  let cachedRects = null;
  let cachedGridOrigin = null;
  let cachedCenters = null;
  let cachedGridSize = null;
  let lastSvgViewBox = "";
  let lastPrimarySig = "";
  let lastAltSig = "";
  const cellLayers = new Map();
  const EMPTY_SET = new Set();

  function cancelHoverRaf() {
    if (hoverRafId !== null) {
      win?.cancelAnimationFrame?.(hoverRafId);
      hoverRafId = null;
    }
  }

  function hideHoverBeacons() {
    for (let i = 0; i < activeHoverBeaconCount; i += 1) {
      if (hoverBeaconPool[i].parentElement) hoverBeaconPool[i].remove();
    }
    activeHoverBeaconCount = 0;
  }

  function hasAnyBeaconSticker() {
    for (const kind of Object.values(data.stickers)) {
      if (kind === "beacon") return true;
    }
    return false;
  }

  function invalidateRectsCache() {
    cachedRects = null;
    cachedGridOrigin = null;
  }

  function invalidateGeometryCache() {
    cachedRects = null;
    cachedGridOrigin = null;
    cachedCenters = null;
    cachedGridSize = null;
  }

  function ensureRectsCache({ skipOriginCheck = false } = {}) {
    if (!currentMap?.nodes?.length) return [];
    if (cachedRects && skipOriginCheck) return cachedRects;
    const grid = currentMap.grid;
    const gridRect = grid && typeof grid.getBoundingClientRect === "function" ? grid.getBoundingClientRect() : null;
    if (
      cachedRects &&
      (!gridRect ||
        (cachedGridOrigin &&
          Math.abs(gridRect.left - cachedGridOrigin.left) < 0.5 &&
          Math.abs(gridRect.top - cachedGridOrigin.top) < 0.5 &&
          Math.abs(gridRect.width - cachedGridOrigin.width) < 0.5 &&
          Math.abs(gridRect.height - cachedGridOrigin.height) < 0.5))
    ) {
      return cachedRects;
    }
    cachedGridOrigin = gridRect
      ? { left: gridRect.left, top: gridRect.top, width: gridRect.width, height: gridRect.height }
      : null;
    cachedRects = currentMap.nodes.map((node) =>
      node && typeof node.getBoundingClientRect === "function" ? node.getBoundingClientRect() : null
    );
    return cachedRects;
  }

  function ensureCenterGeometry() {
    if (cachedCenters && cachedGridSize) return { centers: cachedCenters, size: cachedGridSize };
    const grid = currentMap?.grid;
    const size = currentMap?.size || 8;
    const width = grid?.clientWidth || size * FALLBACK_UNIT;
    const height = grid?.clientHeight || size * FALLBACK_UNIT;
    const centers = currentMap.nodes.map((node, id) => {
      if (node && node.offsetWidth > 0 && node.offsetHeight > 0) {
        return [node.offsetLeft + node.offsetWidth / 2, node.offsetTop + node.offsetHeight / 2];
      }
      return [((id % size) + 0.5) * FALLBACK_UNIT, (Math.floor(id / size) + 0.5) * FALLBACK_UNIT];
    });
    cachedCenters = centers;
    cachedGridSize = { width, height };
    return { centers, size: cachedGridSize };
  }

  function hitCellId(clientX, clientY, options = undefined) {
    const rects = ensureRectsCache(options);
    if (!rects.length) return null;
    let nearestId = null;
    let nearestDist = 8;
    for (let i = 0; i < rects.length; i += 1) {
      const rect = rects[i];
      if (!rect || rect.width <= 0 || rect.height <= 0) continue;
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) return i;
      const dx = clientX < rect.left ? rect.left - clientX : clientX > rect.right ? clientX - rect.right : 0;
      const dy = clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
      const dist = Math.hypot(dx, dy);
      if (dist <= nearestDist) {
        nearestDist = dist;
        nearestId = i;
      }
    }
    return nearestId;
  }

  function pushHistory() {
    history.push(clone(data));
    if (history.length > MAX_HISTORY) history.shift();
    redoHistory = [];
  }

  function persist() {
    if (typeof currentFloorKey !== "string" || !currentFloorKey || !currentMap) return;
    const ok = saveFloor(store, currentFloorKey, data, currentMap.cells.length);
    if (ok) {
      storageError.hidden = true;
      storageError.textContent = "";
    } else {
      storageError.textContent = "标记已在本次生效，但未能保存，刷新后将丢失。";
      storageError.hidden = false;
    }
  }

  function closeQuickMenu() {
    quickMenu.hidden = true;
    if (quickMenu.parentElement) quickMenu.remove();
  }

  function clearHover() {
    cancelHoverRaf();
    hoverId = null;
    if (hoverBox.parentElement) hoverBox.remove();
    if (hoverSvg.parentElement) hoverSvg.remove();
    hideHoverBeacons();
  }

  function clearCellLayer(entry) {
    entry.beaconEl?.remove();
    entry.veilEl?.remove();
    entry.ringEl?.remove();
    entry.badgeEl?.remove();
    entry.stepEl?.remove();
  }

  function clearAllCellLayers() {
    for (const entry of cellLayers.values()) clearCellLayer(entry);
    cellLayers.clear();
  }

  function clearGridOverlays(grid = boundGrid) {
    closeQuickMenu();
    clearHover();
    clearAllCellLayers();
    if (routeSvg.parentElement) routeSvg.remove();
    if (shield.parentElement) shield.remove();
    lastSvgViewBox = "";
    lastPrimarySig = "";
    lastAltSig = "";
    if (grid) delete grid.dataset.mwiLabMarking;
  }

  function unbindGrid() {
    if (!boundGrid) return;
    boundGrid.removeEventListener("contextmenu", onGridContextMenu, true);
    clearGridOverlays(boundGrid);
    boundGrid = null;
    invalidateGeometryCache();
  }

  function bindGrid(grid) {
    if (grid === boundGrid) return;
    unbindGrid();
    boundGrid = grid || null;
    if (boundGrid) {
      boundGrid.dataset.mwiLabGrid = "true";
      boundGrid.addEventListener("contextmenu", onGridContextMenu, true);
    }
  }

  function setMarking(nextMarking) {
    const target = Boolean(nextMarking && currentMap && !currentMap.beaconMode && !currentMap.shroudMode);
    if (marking === target) return;
    if (dragState?.dirty) persist();
    marking = target;
    dragState = null;
    clearHover();
    if (marking) {
      visible = true;
      closeQuickMenu();
      invalidateRectsCache();
    }
    renderAll();
    onLayoutChange?.();
  }

  function applyDataChange(nextData, changed, { deferPersist = false } = {}) {
    if (!changed) return;
    data = nextData;
    if (!deferPersist) persist();
    renderAll();
  }

  function renderHover() {
    if (hoverSvg.parentElement) hoverSvg.remove();

    const grid = currentMap?.grid;
    if (!grid || !marking || dragState || hoverId === null || !currentMap.nodes[hoverId]) {
      hideHoverBeacons();
      if (hoverBox.parentElement) hoverBox.remove();
      return;
    }

    const node = currentMap.nodes[hoverId];
    const tool = toolMap[activeTool];
    hoverBox.style.color = activeTool === "path" && routeSlot === "alt" ? "#c084fc" : tool?.color || "#91dfcb";
    if (hoverBox.parentElement !== node) node.append(hoverBox);

    if (activeTool === "beacon" && showBeaconRange) {
      const previewCells = beaconPreviewCells({ stickers: { [hoverId]: "beacon" } }, currentMap);
      let idx = 0;
      for (const targetId of previewCells) {
        const targetNode = currentMap.nodes[targetId];
        if (!targetNode) continue;
        let glow = hoverBeaconPool[idx];
        if (!glow) {
          glow = doc.createElement("span");
          glow.className = "mwi-lab-mark-hover-beacon";
          glow.dataset.mwiLabMark = "true";
          glow.dataset.mwiLabMarkHover = "true";
          glow.setAttribute("aria-hidden", "true");
          hoverBeaconPool.push(glow);
        }
        if (glow.parentElement !== targetNode) targetNode.append(glow);
        idx += 1;
      }
      for (let i = idx; i < activeHoverBeaconCount; i += 1) {
        if (hoverBeaconPool[i].parentElement) hoverBeaconPool[i].remove();
      }
      activeHoverBeaconCount = idx;
    } else {
      hideHoverBeacons();
      if (activeTool === "path") {
        const currentRoute = data.routes[routeSlot];
        if (currentRoute.length >= 1) {
          const preview = stepPath(data, routeSlot, hoverId, true, currentMap.size);
          const nextRoute = preview.data.routes[routeSlot];
          if (preview.changed && nextRoute.length > currentRoute.length) {
            const added = nextRoute.slice(currentRoute.length - 1);
            const { centers, size: gridDim } = ensureCenterGeometry();
            const offset = routeSlot === "alt" ? 3 : 0;
            const pts = added.map((id) => {
              const [x, y] = centers[id];
              return [x + offset, y + offset];
            });
            hoverSvg.setAttribute("viewBox", `0 0 ${gridDim.width} ${gridDim.height}`);
            hoverPath.setAttribute("stroke", routeSlot === "alt" ? "#c084fc" : "#91d8e4");
            hoverPath.setAttribute("d", buildSmoothPath(pts));
            if (hoverSvg.parentElement !== grid) grid.append(hoverSvg);
          }
        }
      }
    }
  }

  function updateHover(clientX, clientY, hitOptions = { skipOriginCheck: true }) {
    if (!marking || dragState || !currentMap) return;
    const nextHover = hitCellId(clientX, clientY, hitOptions);
    if (nextHover === hoverId) return;
    hoverId = nextHover;
    renderHover();
  }

  function onShieldBlock(event) {
    event.preventDefault();
    event.stopPropagation();
  }

  function onShieldPointerDown(event) {
    event.preventDefault();
    event.stopPropagation();
    if (!marking || !currentMap) return;
    // 每次拖拽起手检查缓存，保证滚动或缩放后命中依然精确，拖拽中零额外测量
    const id = hitCellId(event.clientX, event.clientY);
    if (id === null) return;
    clearHover();
    if (typeof shield.setPointerCapture === "function" && event.pointerId != null) {
      try {
        shield.setPointerCapture(event.pointerId);
      } catch {
        /* 合成事件忽略 */
      }
    }
    if (event.button === 2) {
      const result = applySticker(data, id, null, "erase", currentMap.cells.length);
      if (result.changed) pushHistory();
      dragState = {
        kind: "erase",
        lastId: id,
        lastX: event.clientX,
        lastY: event.clientY,
        snapshotTaken: result.changed,
        dirty: result.changed
      };
      applyDataChange(result.data, result.changed, { deferPersist: true });
      return;
    }
    if (event.button !== 0) return;
    if (activeTool === "path") {
      const result = stepPath(data, routeSlot, id, true, currentMap.size);
      if (result.changed) pushHistory();
      dragState = {
        kind: "path",
        lastId: id,
        lastX: event.clientX,
        lastY: event.clientY,
        snapshotTaken: result.changed,
        dirty: result.changed
      };
      applyDataChange(result.data, result.changed, { deferPersist: true });
      return;
    }
    const mode = data.stickers[id] === activeTool ? "remove" : "add";
    const result = applySticker(data, id, activeTool, mode, currentMap.cells.length);
    if (result.changed) pushHistory();
    dragState = {
      kind: mode,
      tool: activeTool,
      lastId: id,
      lastX: event.clientX,
      lastY: event.clientY,
      snapshotTaken: result.changed,
      dirty: result.changed
    };
    applyDataChange(result.data, result.changed, { deferPersist: true });
  }

  function onShieldPointerMove(event) {
    if (!marking || !currentMap) return;
    if (!dragState) {
      pendingHoverX = event.clientX;
      pendingHoverY = event.clientY;
      if (typeof win?.requestAnimationFrame === "function") {
        if (hoverRafId === null) {
          hoverRafId = win.requestAnimationFrame(() => {
            hoverRafId = null;
            if (!marking || dragState || !currentMap) return;
            updateHover(pendingHoverX, pendingHoverY, { skipOriginCheck: true });
          });
        }
      } else {
        updateHover(pendingHoverX, pendingHoverY, { skipOriginCheck: true });
      }
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    const rawSamples = typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : null;
    const samples = rawSamples && rawSamples.length ? rawSamples : [event];
    let nextData = data;
    let anyChanged = false;

    for (const sample of samples) {
      const id = hitCellId(sample.clientX, sample.clientY, { skipOriginCheck: true });
      if (id === null || id === dragState.lastId) continue;
      const preferHorizontal = Math.abs(sample.clientX - dragState.lastX) >= Math.abs(sample.clientY - dragState.lastY);
      const prevId = dragState.lastId;
      dragState.lastId = id;
      dragState.lastX = sample.clientX;
      dragState.lastY = sample.clientY;

      if (dragState.kind === "path") {
        const result = stepPath(nextData, routeSlot, id, false, currentMap.size, { preferHorizontal });
        if (result.changed) {
          if (!dragState.snapshotTaken) {
            pushHistory();
            dragState.snapshotTaken = true;
          }
          nextData = result.data;
          anyChanged = true;
        }
      } else {
        const cells = interpolateCells(prevId, id, currentMap.size, { preferHorizontal });
        const targets = cells.length ? cells : [id];
        for (const targetId of targets) {
          const result =
            dragState.kind === "erase"
              ? applySticker(nextData, targetId, null, "erase", currentMap.cells.length)
              : applySticker(nextData, targetId, dragState.tool, dragState.kind, currentMap.cells.length);
          if (result.changed) {
            if (!dragState.snapshotTaken) {
              pushHistory();
              dragState.snapshotTaken = true;
            }
            nextData = result.data;
            anyChanged = true;
          }
        }
      }
    }

    if (anyChanged) {
      dragState.dirty = true;
      applyDataChange(nextData, true, { deferPersist: true });
    }
  }

  function onShieldPointerUp(event) {
    if (!dragState) return;
    event.preventDefault();
    event.stopPropagation();
    const wasDirty = dragState.dirty;
    dragState = null;
    if (wasDirty) persist();
    if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
      updateHover(event.clientX, event.clientY);
    }
  }

  function onShieldPointerLeave() {
    if (!dragState) clearHover();
  }

  shield.addEventListener("pointerdown", onShieldPointerDown);
  shield.addEventListener("pointermove", onShieldPointerMove);
  shield.addEventListener("pointerup", onShieldPointerUp);
  shield.addEventListener("pointercancel", onShieldPointerUp);
  shield.addEventListener("pointerleave", onShieldPointerLeave);
  shield.addEventListener("click", onShieldBlock);
  shield.addEventListener("mousedown", onShieldBlock);
  shield.addEventListener("contextmenu", onShieldBlock);

  function openQuickMenu(id, node) {
    if (!currentMap?.grid || !node) return;
    quickMenu.textContent = "";
    for (const tool of TOOLS) {
      if (tool.id === "path") continue;
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.style.color = tool.color;
      setElementTooltip(btn, tool.label);
      btn.setAttribute("aria-label", `标记为${tool.label}`);
      btn.innerHTML = ICONS[tool.id];
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const result = applySticker(data, id, tool.id, "toggle", currentMap.cells.length);
        if (result.changed) {
          pushHistory();
          visible = true;
          applyDataChange(result.data, true);
        }
        closeQuickMenu();
      });
      quickMenu.append(btn);
    }
    const clearBtn = doc.createElement("button");
    clearBtn.type = "button";
    clearBtn.dataset.clear = "true";
    setElementTooltip(clearBtn, "清除该格标记");
    clearBtn.setAttribute("aria-label", "清除该格标记");
    clearBtn.textContent = "清";
    clearBtn.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      const result = applySticker(data, id, null, "erase", currentMap.cells.length);
      if (result.changed) {
        pushHistory();
        applyDataChange(result.data, true);
      }
      closeQuickMenu();
    });
    quickMenu.append(clearBtn);
    quickMenu.hidden = false;
    currentMap.grid.append(quickMenu);
    const gridW = currentMap.grid.clientWidth || 300;
    const menuW = quickMenu.offsetWidth || 176;
    const menuH = quickMenu.offsetHeight || 34;
    quickMenu.style.left = `${Math.max(2, Math.min(node.offsetLeft || 0, gridW - menuW - 2))}px`;
    quickMenu.style.top = `${Math.max(2, (node.offsetTop || 0) - menuH - 4)}px`;
  }

  function onGridContextMenu(event) {
    if (marking || !event.shiftKey || !currentMap || currentMap.beaconMode || currentMap.shroudMode) return;
    const cellNode = event.target?.closest?.("[data-room-x][data-room-y]");
    if (!cellNode) return;
    const id = currentMap.nodes.indexOf(cellNode);
    if (id < 0) return;
    event.preventDefault();
    event.stopPropagation();
    openQuickMenu(id, cellNode);
  }

  function onDocumentPointerDown(event) {
    if (!quickMenu.hidden && !quickMenu.contains(event.target)) closeQuickMenu();
  }

  function undo() {
    if (!history.length) return;
    redoHistory.push(clone(data));
    if (redoHistory.length > MAX_HISTORY) redoHistory.shift();
    data = history.pop();
    persist();
    renderAll();
  }

  function redo() {
    if (!redoHistory.length) return;
    history.push(clone(data));
    if (history.length > MAX_HISTORY) history.shift();
    data = redoHistory.pop();
    persist();
    renderAll();
  }

  function clearFloor() {
    if (isEmpty(data)) return;
    pushHistory();
    data = createEmpty();
    persist();
    renderAll();
  }

  function onWindowKeyDown(event) {
    const target = event.target;
    if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) return;
    if (event.key === "Escape") {
      if (!quickMenu.hidden) {
        closeQuickMenu();
        return;
      }
      if (marking) {
        event.preventDefault();
        setMarking(false);
      }
      return;
    }
    if (!marking) return;
    const lower = event.key.toLowerCase();
    if ((event.metaKey || event.ctrlKey) && lower === "z") {
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
      return;
    }
    if ((event.metaKey || event.ctrlKey) && lower === "y") {
      event.preventDefault();
      redo();
      return;
    }
    const matched = TOOLS.find((tool) => tool.key === event.key);
    if (matched) {
      event.preventDefault();
      activeTool = matched.id;
      invalidateRectsCache();
      renderPanel();
      renderHover();
    }
  }

  const onViewportScrollOrResize = (event) => {
    if (event?.type === "resize") {
      if (typeof win?.requestAnimationFrame === "function") {
        if (resizeRafId !== null) return;
        resizeRafId = win.requestAnimationFrame(() => {
          resizeRafId = null;
          invalidateGeometryCache();
          if (currentMap && visible) syncSvgPaths(true);
        });
      } else {
        invalidateGeometryCache();
        if (currentMap && visible) syncSvgPaths(true);
      }
      return;
    }
    if (!boundGrid) return;
    const target = event?.target;
    if (
      target &&
      target !== doc &&
      target !== win &&
      typeof target.contains === "function" &&
      !target.contains(boundGrid)
    ) {
      return;
    }
    invalidateRectsCache();
  };

  eyeButton.addEventListener("click", () => {
    visible = !visible;
    renderAll();
  });
  editButton.addEventListener("click", () => setMarking(!marking));
  rangeCheck.addEventListener("change", () => {
    showBeaconRange = rangeCheck.checked;
    lastPanelSig = "";
    renderGrid();
  });
  undoButton.addEventListener("click", undo);
  clearButton.addEventListener("click", clearFloor);

  doc.addEventListener("pointerdown", onDocumentPointerDown);
  win?.addEventListener?.("keydown", onWindowKeyDown);
  win?.addEventListener?.("resize", onViewportScrollOrResize);
  win?.addEventListener?.("scroll", onViewportScrollOrResize, { capture: true, passive: true });

  function buildSummaryWithBeacons(precomputedBeaconCells) {
    if (precomputedBeaconCells) {
      const primary = data.routes.primary;
      const alt = data.routes.alt;
      let shrouds = 0;
      let beacons = 0;
      let stickerCount = 0;
      for (const kind of Object.values(data.stickers)) {
        stickerCount += 1;
        if (kind === "shroud") shrouds += 1;
        else if (kind === "beacon") beacons += 1;
      }
      const cells = Array.isArray(currentMap?.cells) ? currentMap.cells : [];
      let fogInPrimary = 0;
      for (const id of primary) {
        const cell = cells[id];
        if (cell && !cell.revealed && !cell.visited && cell.type !== "exit") fogInPrimary += 1;
      }
      return {
        primarySteps: primary.length,
        altSteps: alt.length,
        fogInPrimary,
        shrouds,
        beacons,
        stickerCount,
        beaconRevealCount: precomputedBeaconCells.size,
        shroudRemaining: Number.isInteger(currentMap?.shroudCount) ? currentMap.shroudCount : null,
        beaconRemaining: Number.isInteger(currentMap?.beaconAdvice?.remaining)
          ? currentMap.beaconAdvice.remaining
          : null
      };
    }
    return summarize(data, currentMap);
  }

  function renderPanel(precomputedBeaconCells = null) {
    const disabled = !currentMap;
    const hasAny = !isEmpty(data);
    const editDisabled = disabled || Boolean(currentMap?.beaconMode || currentMap?.shroudMode);

    if (!marking) {
      const stickerCount = Object.keys(data.stickers).length;
      const primarySteps = data.routes.primary.length;
      const altSteps = data.routes.alt.length;
      const panelSig = `collapsed|${disabled ? 1 : 0}|${editDisabled ? 1 : 0}|${visible ? 1 : 0}|${
        hasAny ? 1 : 0
      }|${stickerCount}|${primarySteps}|${altSteps}`;
      if (panelSig === lastPanelSig) return;
      lastPanelSig = panelSig;

      if (container.dataset.editing !== "false") container.dataset.editing = "false";
      if (!body.hidden) body.hidden = true;

      if (editButton.disabled !== editDisabled) editButton.disabled = editDisabled;
      if (editButton.textContent !== "开始标记") editButton.textContent = "开始标记";
      if (editButton.getAttribute("aria-pressed") !== "false") editButton.setAttribute("aria-pressed", "false");

      const eyeDisabled = disabled || !hasAny;
      if (eyeButton.disabled !== eyeDisabled) eyeButton.disabled = eyeDisabled;
      const visStr = String(visible);
      if (eyeButton.getAttribute("aria-pressed") !== visStr) eyeButton.setAttribute("aria-pressed", visStr);
      const eyeLabel = visible ? "隐藏地图标记" : "显示地图标记";
      setElementTooltip(eyeButton, eyeLabel);
      if (eyeButton.getAttribute("aria-label") !== eyeLabel) eyeButton.setAttribute("aria-label", eyeLabel);
      if (eyeButton.dataset.visible !== visStr) eyeButton.dataset.visible = visStr;

      if (!hasAny) {
        if (countPill.textContent !== "未标记") countPill.textContent = "未标记";
        if (countPill.dataset.empty !== "true") countPill.dataset.empty = "true";
      } else {
        const parts = [];
        if (stickerCount) parts.push(`${stickerCount}贴纸`);
        if (primarySteps) parts.push(`${primarySteps}步`);
        if (!primarySteps && altSteps) parts.push(`备选${altSteps}步`);
        const pillText = parts.join(" · ");
        if (countPill.textContent !== pillText) countPill.textContent = pillText;
        if (countPill.dataset.empty !== "false") countPill.dataset.empty = "false";
      }
      return;
    }

    const summary = buildSummaryWithBeacons(precomputedBeaconCells);
    const panelSig = `open|${disabled ? 1 : 0}|${editDisabled ? 1 : 0}|${visible ? 1 : 0}|${hasAny ? 1 : 0}|${activeTool}|${routeSlot}|${
      showBeaconRange ? 1 : 0
    }|${history.length}|${summary.stickerCount}|${summary.primarySteps}|${summary.altSteps}|${summary.fogInPrimary}|${summary.shrouds}|${
      summary.beacons
    }|${summary.beaconRevealCount}|${summary.shroudRemaining ?? ""}|${summary.beaconRemaining ?? ""}`;
    if (panelSig === lastPanelSig) return;
    lastPanelSig = panelSig;

    if (container.dataset.editing !== "true") container.dataset.editing = "true";
    if (body.hidden) body.hidden = false;

    if (editButton.disabled !== editDisabled) editButton.disabled = editDisabled;
    if (editButton.textContent !== "完成标记") editButton.textContent = "完成标记";
    if (editButton.getAttribute("aria-pressed") !== "true") editButton.setAttribute("aria-pressed", "true");

    const eyeDisabled = disabled || !hasAny;
    if (eyeButton.disabled !== eyeDisabled) eyeButton.disabled = eyeDisabled;
    const visStr = String(visible);
    if (eyeButton.getAttribute("aria-pressed") !== visStr) eyeButton.setAttribute("aria-pressed", visStr);
    const eyeLabel = visible ? "隐藏地图标记" : "显示地图标记";
    setElementTooltip(eyeButton, eyeLabel);
    if (eyeButton.getAttribute("aria-label") !== eyeLabel) eyeButton.setAttribute("aria-label", eyeLabel);
    if (eyeButton.dataset.visible !== visStr) eyeButton.dataset.visible = visStr;

    if (!hasAny) {
      if (countPill.textContent !== "未标记") countPill.textContent = "未标记";
      if (countPill.dataset.empty !== "true") countPill.dataset.empty = "true";
    } else {
      const parts = [];
      if (summary.stickerCount) parts.push(`${summary.stickerCount}贴纸`);
      if (summary.primarySteps) parts.push(`${summary.primarySteps}步`);
      if (!summary.primarySteps && summary.altSteps) parts.push(`备选${summary.altSteps}步`);
      const pillText = parts.join(" · ");
      if (countPill.textContent !== pillText) countPill.textContent = pillText;
      if (countPill.dataset.empty !== "false") countPill.dataset.empty = "false";
    }

    for (const [id, btn] of toolButtons.entries()) {
      const activeStr = String(activeTool === id);
      if (btn.dataset.active !== activeStr) btn.dataset.active = activeStr;
      if (btn.getAttribute("aria-pressed") !== activeStr) btn.setAttribute("aria-pressed", activeStr);
    }
    if (shield.dataset.tool !== activeTool) shield.dataset.tool = activeTool;

    const nextRouteHidden = activeTool !== "path";
    if (routeRow.hidden !== nextRouteHidden) routeRow.hidden = nextRouteHidden;
    for (const [slotId, btn] of slotButtons.entries()) {
      const activeStr = String(routeSlot === slotId);
      if (btn.dataset.active !== activeStr) btn.dataset.active = activeStr;
      if (btn.getAttribute("aria-pressed") !== activeStr) btn.setAttribute("aria-pressed", activeStr);
    }

    if (rangeCheck.checked !== showBeaconRange) rangeCheck.checked = showBeaconRange;
    const undoDisabled = !history.length;
    if (undoButton.disabled !== undoDisabled) undoButton.disabled = undoDisabled;
    const clearDisabled = !hasAny;
    if (clearButton.disabled !== clearDisabled) clearButton.disabled = clearDisabled;

    const shroudSuffix = summary.shroudRemaining !== null ? `/余${summary.shroudRemaining}` : "";
    const beaconSuffix = summary.beaconRemaining !== null ? `/余${summary.beaconRemaining}` : "";
    const shroudOver = summary.shroudRemaining !== null && summary.shrouds > summary.shroudRemaining;
    const beaconOver = summary.beaconRemaining !== null && summary.beacons > summary.beaconRemaining;

    const nextPrimaryText = `${summary.primarySteps}格`;
    if (summaryPrimaryVal.textContent !== nextPrimaryText) summaryPrimaryVal.textContent = nextPrimaryText;
    const nextFogText = summary.fogInPrimary ? `(暗${summary.fogInPrimary})` : "";
    if (summaryFogVal.textContent !== nextFogText) summaryFogVal.textContent = nextFogText;
    const nextAltText = `${summary.altSteps}格`;
    if (summaryAltVal.textContent !== nextAltText) summaryAltVal.textContent = nextAltText;

    const nextShroudCls = shroudOver ? "mwi-lab-marks-c-warn" : "mwi-lab-marks-c-shroud";
    if (summaryShroudVal.className !== nextShroudCls) summaryShroudVal.className = nextShroudCls;
    const nextShroudText = `${summary.shrouds}${shroudSuffix}`;
    if (summaryShroudVal.textContent !== nextShroudText) summaryShroudVal.textContent = nextShroudText;

    const nextBeaconCls = beaconOver ? "mwi-lab-marks-c-warn" : "mwi-lab-marks-c-beacon";
    if (summaryBeaconVal.className !== nextBeaconCls) summaryBeaconVal.className = nextBeaconCls;
    const nextBeaconText = `${summary.beacons}${beaconSuffix}`;
    if (summaryBeaconVal.textContent !== nextBeaconText) summaryBeaconVal.textContent = nextBeaconText;
    const nextBeaconExtra = summary.beaconRevealCount > 0 ? ` (+${summary.beaconRevealCount}格)` : "";
    if (summaryBeaconExtra.textContent !== nextBeaconExtra) summaryBeaconExtra.textContent = nextBeaconExtra;
  }

  function syncSvgPaths(forceRedraw = false) {
    const grid = currentMap?.grid;
    const primary = data.routes.primary;
    const alt = data.routes.alt;
    if (!grid || !visible || (primary.length < 2 && alt.length < 2)) {
      if (routeSvg.parentElement) routeSvg.remove();
      lastPrimarySig = "";
      lastAltSig = "";
      return;
    }

    const { centers, size: gridDim } = ensureCenterGeometry();
    const viewBox = `0 0 ${gridDim.width} ${gridDim.height}`;
    const viewBoxChanged = viewBox !== lastSvgViewBox;
    if (viewBoxChanged) {
      routeSvg.setAttribute("viewBox", viewBox);
      lastSvgViewBox = viewBox;
    }
    if (routeSvg.parentElement !== grid) grid.append(routeSvg);

    if (alt.length >= 2) {
      const altSig = alt.join(",");
      if (forceRedraw || viewBoxChanged || altSig !== lastAltSig) {
        lastAltSig = altSig;
        const d = buildSmoothPath(
          alt.map((id) => {
            const [x, y] = centers[id];
            return [x + 3, y + 3];
          })
        );
        altShadowPath.setAttribute("d", d);
        altLinePath.setAttribute("d", d);
      }
      const beforePrimary = primaryShadowPath.parentElement === routeSvg ? primaryShadowPath : null;
      if (altShadowPath.parentElement !== routeSvg) routeSvg.insertBefore(altShadowPath, beforePrimary);
      if (altLinePath.parentElement !== routeSvg) routeSvg.insertBefore(altLinePath, beforePrimary);
    } else {
      lastAltSig = "";
      if (altShadowPath.parentElement) altShadowPath.remove();
      if (altLinePath.parentElement) altLinePath.remove();
    }

    if (primary.length >= 2) {
      const primarySig = primary.join(",");
      if (forceRedraw || viewBoxChanged || primarySig !== lastPrimarySig) {
        lastPrimarySig = primarySig;
        const d = buildSmoothPath(primary.map((id) => centers[id]));
        primaryShadowPath.setAttribute("d", d);
        primaryLinePath.setAttribute("d", d);
      }
      if (primaryShadowPath.parentElement !== routeSvg) routeSvg.append(primaryShadowPath);
      if (primaryLinePath.parentElement !== routeSvg) routeSvg.append(primaryLinePath);
    } else {
      lastPrimarySig = "";
      if (primaryShadowPath.parentElement) primaryShadowPath.remove();
      if (primaryLinePath.parentElement) primaryLinePath.remove();
    }
  }

  // P1 脏格增量更新：逐格比对 stateKey，未变化的格零 DOM 写入
  function syncCellLayer(id, node, state) {
    let entry = cellLayers.get(id);
    if (entry && entry.node !== node) {
      clearCellLayer(entry);
      cellLayers.delete(id);
      entry = null;
    }
    if (!state.active) {
      if (entry) {
        clearCellLayer(entry);
        cellLayers.delete(id);
      }
      return;
    }
    if (entry && entry.key === state.key) return;
    if (!entry) {
      entry = { node, key: "", beaconEl: null, veilEl: null, ringEl: null, badgeEl: null, stepEl: null };
      cellLayers.set(id, entry);
    }

    if (state.hasBeacon) {
      if (!entry.beaconEl) {
        const glow = doc.createElement("span");
        glow.className = "mwi-lab-mark-beacon";
        glow.dataset.mwiLabMark = "true";
        glow.setAttribute("aria-hidden", "true");
        node.append(glow);
        entry.beaconEl = glow;
      }
    } else if (entry.beaconEl) {
      entry.beaconEl.remove();
      entry.beaconEl = null;
    }

    if (state.sticker === "avoid") {
      if (!entry.veilEl) {
        const veil = doc.createElement("span");
        veil.className = "mwi-lab-mark-veil";
        veil.dataset.mwiLabMark = "true";
        veil.setAttribute("aria-hidden", "true");
        node.append(veil);
        entry.veilEl = veil;
      }
      if (entry.ringEl) {
        entry.ringEl.remove();
        entry.ringEl = null;
      }
    } else if (state.sticker && toolMap[state.sticker]) {
      if (entry.veilEl) {
        entry.veilEl.remove();
        entry.veilEl = null;
      }
      if (!entry.ringEl) {
        const ring = doc.createElement("span");
        ring.className = "mwi-lab-mark-ring";
        ring.dataset.mwiLabMark = "true";
        ring.setAttribute("aria-hidden", "true");
        node.append(ring);
        entry.ringEl = ring;
      }
      entry.ringEl.style.boxShadow = `inset 0 0 0 1.5px ${toolMap[state.sticker].color}88`;
    } else {
      if (entry.veilEl) {
        entry.veilEl.remove();
        entry.veilEl = null;
      }
      if (entry.ringEl) {
        entry.ringEl.remove();
        entry.ringEl = null;
      }
    }

    if (state.sticker && toolMap[state.sticker]) {
      if (!entry.badgeEl) {
        const badge = doc.createElement("span");
        badge.className = "mwi-lab-mark-badge";
        badge.dataset.mwiLabMark = "true";
        badge.setAttribute("aria-hidden", "true");
        node.append(badge);
        entry.badgeEl = badge;
      }
      if (entry.badgeEl.dataset.sticker !== state.sticker) {
        entry.badgeEl.dataset.sticker = state.sticker;
        entry.badgeEl.style.color = toolMap[state.sticker].color;
        entry.badgeEl.innerHTML = ICONS[state.sticker];
      }
      entry.badgeEl.dataset.done = String(state.isVisited);
    } else if (entry.badgeEl) {
      entry.badgeEl.remove();
      entry.badgeEl = null;
    }

    if (state.stepSlot) {
      if (!entry.stepEl) {
        const step = doc.createElement("span");
        step.className = "mwi-lab-mark-step";
        step.dataset.mwiLabMark = "true";
        step.setAttribute("aria-hidden", "true");
        node.append(step);
        entry.stepEl = step;
      }
      entry.stepEl.dataset.slot = state.stepSlot;
      entry.stepEl.dataset.done = String(state.stepDone);
      if (entry.stepEl.textContent !== state.stepText) entry.stepEl.textContent = state.stepText;
    } else if (entry.stepEl) {
      entry.stepEl.remove();
      entry.stepEl = null;
    }

    entry.key = state.key;
  }

  function renderGrid(precomputedBeaconCells = null) {
    const grid = currentMap?.grid;
    if (!grid) return;
    grid.dataset.mwiLabGrid = "true";

    if (marking) grid.dataset.mwiLabMarking = "true";
    else delete grid.dataset.mwiLabMarking;

    if (!visible) {
      clearAllCellLayers();
      if (routeSvg.parentElement) routeSvg.remove();
      lastPrimarySig = "";
      lastAltSig = "";
    } else {
      const beaconCells = !showBeaconRange
        ? EMPTY_SET
        : precomputedBeaconCells || (hasAnyBeaconSticker() ? beaconPreviewCells(data, currentMap) : EMPTY_SET);
      const primaryIndex = new Map(data.routes.primary.map((id, idx) => [id, idx]));
      const altIndex = new Map(data.routes.alt.map((id, idx) => [id, idx]));
      const primaryStartsAtZero = data.routes.primary[0] === 0;

      for (let id = 0; id < currentMap.nodes.length; id += 1) {
        const node = currentMap.nodes[id];
        const cell = currentMap.cells[id];
        if (!node || !cell) continue;
        const isVisited = Boolean(cell.visited);
        const hasBeacon = beaconCells.has(id);
        const sticker = data.stickers[id] || "";
        let stepSlot = "";
        let stepText = "";
        let stepDone = false;
        if (primaryIndex.has(id)) {
          const idx = primaryIndex.get(id);
          stepSlot = "primary";
          stepText = id === 0 && idx === 0 ? "起" : String(primaryStartsAtZero ? idx : idx + 1);
          stepDone = isVisited && id !== 0;
        } else if (altIndex.has(id)) {
          const idx = altIndex.get(id);
          stepSlot = "alt";
          stepText = `B${idx + 1}`;
          stepDone = isVisited && id !== 0;
        }
        const active = Boolean(hasBeacon || sticker || stepSlot);
        const key = active ? `${hasBeacon ? 1 : 0}|${sticker}|${stepSlot}|${stepText}|${isVisited ? 1 : 0}` : "";
        syncCellLayer(id, node, { active, key, hasBeacon, sticker, isVisited, stepSlot, stepText, stepDone });
      }
      // 清理超界旧格缓存（例如楼层网格尺寸缩小）
      for (const [id, entry] of cellLayers.entries()) {
        if (id >= currentMap.nodes.length) {
          clearCellLayer(entry);
          cellLayers.delete(id);
        }
      }
      syncSvgPaths(false);
    }

    if (marking) {
      if (shield.parentElement !== grid) grid.append(shield);
      renderHover();
    } else if (shield.parentElement) {
      shield.remove();
    }
  }

  function renderAll() {
    const nativeAiming = Boolean(currentMap && (currentMap.beaconMode || currentMap.shroudMode));
    const sharedBeacons =
      currentMap && !nativeAiming && (marking || (visible && showBeaconRange)) && hasAnyBeaconSticker()
        ? beaconPreviewCells(data, currentMap)
        : EMPTY_SET;
    renderPanel(sharedBeacons);
    renderGrid(sharedBeacons);
  }

  function update(map) {
    if (!map) {
      hide();
      return;
    }
    const nextKey = map.floorKey ?? map.grid;
    const gridChanged = map.grid !== currentMap?.grid || map.size !== currentMap?.size;
    if (nextKey !== currentFloorKey) {
      currentFloorKey = nextKey;
      history = [];
      redoHistory = [];
      marking = false;
      dragState = null;
      hoverId = null;
      storageError.hidden = true;
      storageError.textContent = "";
      data = typeof nextKey === "string" ? loadFloor(store, nextKey, map.cells.length) : createEmpty();
    } else {
      data = normalize(data, map.cells.length);
    }
    currentMap = map;
    if (gridChanged) invalidateGeometryCache();
    bindGrid(map.grid);
    if (marking && (map.beaconMode || map.shroudMode)) {
      marking = false;
      dragState = null;
    }
    renderAll();
  }

  function layout() {
    invalidateGeometryCache();
    if (!currentMap || !visible) return;
    syncSvgPaths(true);
  }

  function hide() {
    marking = false;
    dragState = null;
    currentMap = null;
    unbindGrid();
    renderPanel();
  }

  function destroy() {
    hide();
    if (resizeRafId !== null) {
      win?.cancelAnimationFrame?.(resizeRafId);
      resizeRafId = null;
    }
    cancelHoverRaf();
    doc.removeEventListener("pointerdown", onDocumentPointerDown);
    win?.removeEventListener?.("keydown", onWindowKeyDown);
    win?.removeEventListener?.("resize", onViewportScrollOrResize);
    win?.removeEventListener?.("scroll", onViewportScrollOrResize, true);
    shield.removeEventListener("pointerdown", onShieldPointerDown);
    shield.removeEventListener("pointermove", onShieldPointerMove);
    shield.removeEventListener("pointerup", onShieldPointerUp);
    shield.removeEventListener("pointercancel", onShieldPointerUp);
    shield.removeEventListener("pointerleave", onShieldPointerLeave);
    shield.removeEventListener("click", onShieldBlock);
    shield.removeEventListener("mousedown", onShieldBlock);
    shield.removeEventListener("contextmenu", onShieldBlock);
    container.remove();
  }

  renderPanel();

  return Object.freeze({
    element: container,
    update,
    layout,
    hide,
    isMarking: () => marking,
    destroy
  });
}
