// 探照灯规划卡片与地图覆盖视图（纯 ESM）：
// - 接入 src/planner/beacons.js；清除 off 按钮、quantityLabel、setSuppressed、nextFocus、activePoint、dot 与独立样式；
// - P1 性能修复：悬停提示 placeHover 使用固定 32×20 尺寸先读后写（零强制回流），layout(force) 非强制模式仅在尺寸/缩放变化时重算。

import { STORAGE_KEYS } from "../core/config.js";
import { analyze, plan } from "../planner/beacons.js";
import { setElementTooltip } from "./tooltip.js";

const LEGACY_BEACON_KEY = "mwi-labyrinth:beacon-quantity:v1";
const HOVER_WIDTH = 32;
const HOVER_HEIGHT = 20;
const PIN_SIZE = 16;

const TIER_NAMES = Object.freeze({
  "/items/basic_beacon": "初级",
  "/items/advanced_beacon": "高级",
  "/items/expert_beacon": "专家"
});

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

export function createBeaconView({
  doc = globalThis.document,
  win = doc?.defaultView || globalThis.window || globalThis,
  storage = null,
  onCountChange = null,
  managedLayout = false
} = {}) {
  const store = resolveGlobalStorage(win, storage);

  const el = (tag, className, text) => {
    const node = doc.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const container = el("section", "mwi-lab-beacons mwi-lab-beacon-container");
  container.setAttribute("aria-label", "探照灯规划");
  container.hidden = true;

  const header = el("header");
  const meta = el("small");
  header.append(el("strong", "", "探照灯"), meta);

  const total = el("p", "mwi-lab-beacon-preview");
  total.setAttribute("aria-live", "polite");

  const info = el("div", "mwi-lab-beacon-info");
  info.append(header, total);

  const minus = el("button", "", "−");
  minus.type = "button";
  minus.setAttribute("aria-label", "减少一盏");

  const plus = el("button", "", "＋");
  plus.type = "button";
  plus.setAttribute("aria-label", "增加一盏");

  const input = el("input", "mwi-lab-beacon-quantity");
  input.id = "mwi-lab-beacon-quantity";
  input.setAttribute("aria-label", "规划使用数量");
  input.type = "number";
  input.min = "0";
  input.step = "1";

  const error = el("small", "mwi-lab-beacon-error");
  error.id = "mwi-lab-beacon-quantity-error";
  error.setAttribute("role", "alert");
  error.hidden = true;
  input.setAttribute("aria-describedby", error.id);

  const stepper = el("div", "mwi-lab-beacon-stepper");
  stepper.append(minus, input, plus);

  const controls = el("div", "mwi-lab-beacon-actions");
  controls.append(stepper);

  const card = el("div", "mwi-lab-card mwi-lab-beacon-card");
  card.append(info, controls);

  const hoverPreview = el("span", "mwi-lab-beacon-hover-preview");
  hoverPreview.id = "mwi-labyrinth-beacon-hover";
  hoverPreview.setAttribute("aria-live", "polite");
  hoverPreview.hidden = true;

  container.append(card, error);

  let map = null;
  let analysis = null;
  let analysisKey = "";
  let lastUsedAnalysisRef = null;
  let strategy = "speed";
  let gainBeacon = null;
  let currentPlan = null;

  let quantity = 1;
  let preferredQuantity = 1;
  let floorQuantity = 1;
  let savedUnlockScope = null;
  let unlocked = false;
  let unlockPending = false;
  let scopeKey = null;
  let lastRemaining = null;

  let lastLayoutGrid = null;
  let lastGridWidth = -1;
  let lastGridHeight = -1;
  let lastPinZoom = "";
  let lastBeaconMode = false;
  let resizeRafId = null;

  const pinMap = new Map();
  const fillMap = new Map();
  const planCache = new Map();
  let hoverState = {
    cell: null,
    id: null,
    count: null,
    zoom: "",
    cellWidth: -1,
    cellHeight: -1,
    siblingCount: -1,
    pinMarker: null,
    placed: false
  };

  try {
    const raw = store?.getItem?.(STORAGE_KEYS.BEACON_COUNT) ?? store?.getItem?.(LEGACY_BEACON_KEY);
    if (raw) {
      const saved = JSON.parse(raw);
      if (Number.isSafeInteger(saved?.quantity) && saved.quantity >= 0) preferredQuantity = saved.quantity;
      if (typeof saved?.unlockScope === "string") savedUnlockScope = saved.unlockScope;
    }
  } catch {
    /* 存储不可用时沿用默认值 */
  }
  quantity = preferredQuantity;
  floorQuantity = preferredQuantity;

  function saveQuantity() {
    savedUnlockScope = unlocked && map?.floorKey ? scopeKey : null;
    try {
      store?.setItem?.(
        STORAGE_KEYS.BEACON_COUNT,
        JSON.stringify({ quantity: preferredQuantity, unlockScope: savedUnlockScope })
      );
    } catch {
      error.textContent = "数量未能保存，刷新后需重新设置。";
      error.hidden = false;
    }
  }

  function knownInventory() {
    const remaining = map?.beaconAdvice?.remaining;
    return Number.isInteger(remaining) && remaining >= 0;
  }

  function quantityLimit() {
    if (!map) return 0;
    return unlocked ? map.cells.length : Math.min(map.beaconAdvice?.remaining ?? 0, map.cells.length);
  }

  function isBeaconOverlayNode(node) {
    return (
      node === hoverPreview ||
      node.classList.contains("mwi-lab-beacon-pin") ||
      node.classList.contains("mwi-lab-entered-tick")
    );
  }

  function nonBeaconChildCount(cell) {
    let count = 0;
    for (const child of cell.children) {
      if (!isBeaconOverlayNode(child)) count += 1;
    }
    return count;
  }

  function clearFills() {
    for (const cell of fillMap.values()) cell?.removeAttribute?.("data-mwi-lab-beacon-fill");
    fillMap.clear();
  }

  function clearPins() {
    for (const entry of pinMap.values()) entry.marker?.remove?.();
    pinMap.clear();
    lastPinZoom = "";
  }

  function clearHover() {
    if (hoverPreview.parentElement) hoverPreview.remove();
    hoverPreview.hidden = true;
    hoverState = {
      cell: null,
      id: null,
      count: null,
      zoom: "",
      cellWidth: -1,
      cellHeight: -1,
      siblingCount: -1,
      pinMarker: null,
      placed: false
    };
  }

  function clearMarkers() {
    clearFills();
    clearPins();
  }

  function syncFills() {
    const desired = new Set();
    if (currentPlan && map && !map.beaconMode) {
      for (const point of currentPlan.points) {
        const targets = Array.isArray(point.targets) ? point.targets : analysis?.candidates?.[point.id]?.targets || [];
        for (const target of targets) desired.add(target);
      }
    }
    for (const [id, prevCell] of fillMap.entries()) {
      const nextCell = map?.nodes?.[id];
      if (!desired.has(id) || prevCell !== nextCell) {
        prevCell?.removeAttribute?.("data-mwi-lab-beacon-fill");
        fillMap.delete(id);
      }
    }
    for (const target of desired) {
      const cell = map?.nodes?.[target];
      if (!cell?.isConnected) continue;
      if (fillMap.get(target) !== cell || cell.getAttribute("data-mwi-lab-beacon-fill") !== "preview") {
        cell.setAttribute("data-mwi-lab-beacon-fill", "preview");
        fillMap.set(target, cell);
      }
    }
  }

  function measurePinPlacement(id) {
    const cell = map?.nodes?.[id];
    if (!cell?.isConnected) return null;
    const rect = cell.getBoundingClientRect();
    if (!cell.offsetWidth || !cell.offsetHeight || !rect.width || !rect.height) return null;
    const scaleX = rect.width / cell.offsetWidth;
    const scaleY = rect.height / cell.offsetHeight;
    const localWidth = cell.clientWidth;
    const localHeight = cell.clientHeight;
    const originX = rect.left + cell.clientLeft * scaleX;
    const originY = rect.top + cell.clientTop * scaleY;

    const occupied = [...cell.querySelectorAll("*")]
      .filter((n) => !isBeaconOverlayNode(n) && (n.childElementCount === 0 || n.matches("svg,img,canvas")))
      .map((n) => n.getBoundingClientRect())
      .filter((r) => r.width && r.height)
      .map((r) => ({
        left: (r.left - originX) / scaleX,
        right: (r.right - originX) / scaleX,
        top: (r.top - originY) / scaleY,
        bottom: (r.bottom - originY) / scaleY
      }));

    const slots = [
      [localWidth - PIN_SIZE - 2, localHeight - PIN_SIZE - 2],
      [2, localHeight - PIN_SIZE - 2],
      [localWidth - PIN_SIZE - 2, 2],
      [localWidth - PIN_SIZE - 2, localHeight / 2 - PIN_SIZE / 2],
      [2, localHeight / 2 - PIN_SIZE / 2]
    ];
    const slot = slots.find(
      ([x, y]) =>
        x >= 0 &&
        y >= 0 &&
        x + PIN_SIZE <= localWidth &&
        y + PIN_SIZE <= localHeight &&
        !occupied.some(
          (r) => x < r.right + 1 && x + PIN_SIZE > r.left - 1 && y < r.bottom + 1 && y + PIN_SIZE > r.top - 1
        )
    );
    return slot ? { cell, slot } : null;
  }

  function applyPinPlacement(id, label, placement, existingMarker = null) {
    if (!placement) {
      existingMarker?.remove?.();
      return null;
    }
    const { cell, slot } = placement;
    const marker =
      existingMarker && existingMarker.parentElement === cell
        ? existingMarker
        : el("span", "mwi-lab-beacon-pin", label);
    marker.id = `mwi-labyrinth-beacon-pin-${id}`;
    marker.setAttribute("aria-hidden", "true");
    if (marker.textContent !== label) marker.textContent = label;
    marker.style.left = `${slot[0]}px`;
    marker.style.top = `${slot[1]}px`;
    marker.style.right = "auto";
    if (marker.parentElement !== cell) cell.append(marker);
    return marker;
  }

  function preparePinsRead(points, forceLayout = false) {
    const gridZoom = map?.grid?.style?.zoom || "";
    const zoomChanged = gridZoom !== lastPinZoom;
    const desired = new Map(points.map((point, i) => [point.id, String(i + 1)]));

    const toRemove = [];
    for (const [id, entry] of pinMap.entries()) {
      const nextCell = map?.nodes?.[id];
      if (!desired.has(id) || entry.cell !== nextCell || (entry.marker && !entry.marker.isConnected)) {
        toRemove.push(id);
      }
    }

    const toMeasure = [];
    const unchanged = [];
    for (const [id, label] of desired.entries()) {
      const cell = map?.nodes?.[id];
      if (!cell?.isConnected) continue;
      const siblingCount = nonBeaconChildCount(cell);
      const existing = pinMap.get(id);
      if (
        existing &&
        !forceLayout &&
        !zoomChanged &&
        existing.cell === cell &&
        existing.siblingCount === siblingCount &&
        (!existing.marker || existing.marker.isConnected)
      ) {
        unchanged.push({ existing, label });
      } else {
        toMeasure.push({ id, cell, label, existing, siblingCount, placement: measurePinPlacement(id) });
      }
    }
    return { gridZoom, toRemove, unchanged, toMeasure };
  }

  function commitPinsWrite({ gridZoom, toRemove, unchanged, toMeasure }) {
    for (const id of toRemove) {
      const entry = pinMap.get(id);
      entry?.marker?.remove?.();
      pinMap.delete(id);
    }
    for (const { existing, label } of unchanged) {
      if (existing.marker && existing.label !== label) existing.marker.textContent = label;
      existing.label = label;
    }
    for (const { id, cell, label, existing, siblingCount, placement } of toMeasure) {
      const marker = applyPinPlacement(id, label, placement, existing?.marker || null);
      pinMap.set(id, { marker, cell, label, siblingCount });
    }
    lastPinZoom = gridZoom;
  }

  // 严格读写分离：先完成全部悬停几何读取，再统一提交 DOM 写入
  function measureHoverPlacement(forceLayout = false, nextPinIds = null) {
    const id = map?.beaconHover;
    const count = map?.beaconPreviewCount;
    const cell = Number.isInteger(id) ? map?.nodes?.[id] : null;
    if (!map?.beaconMode || !cell?.isConnected || !Number.isInteger(count) || count < 0) {
      return { action: "clear" };
    }

    const gridZoom = map.grid?.style?.zoom || "";
    const cellClientW = cell.clientWidth;
    const cellClientH = cell.clientHeight;
    const siblingCount = nonBeaconChildCount(cell);
    const pinMarker = nextPinIds
      ? nextPinIds.has(id)
        ? pinMap.get(id)?.marker || true
        : null
      : pinMap.get(id)?.marker || null;
    if (
      !forceLayout &&
      hoverState.cell === cell &&
      hoverState.zoom === gridZoom &&
      hoverState.cellWidth === cellClientW &&
      hoverState.cellHeight === cellClientH &&
      hoverState.siblingCount === siblingCount &&
      hoverState.pinMarker === pinMarker &&
      (!hoverState.placed || (hoverPreview.parentElement === cell && !hoverPreview.hidden))
    ) {
      return { action: "reuse", count };
    }

    const rect = cell.getBoundingClientRect();
    const cellOffsetW = cell.offsetWidth;
    const cellOffsetH = cell.offsetHeight;
    if (!rect.width || !rect.height || !cellOffsetW || !cellOffsetH) {
      return {
        action: "unplaced",
        state: {
          cell,
          id,
          count,
          zoom: gridZoom,
          cellWidth: cellClientW,
          cellHeight: cellClientH,
          siblingCount,
          pinMarker,
          placed: false
        }
      };
    }

    const sx = rect.width / cellOffsetW;
    const sy = rect.height / cellOffsetH;
    const ox = rect.left + cell.clientLeft * sx;
    const oy = rect.top + cell.clientTop * sy;
    const occupied = [];
    if (typeof doc.createTreeWalker === "function" && typeof doc.createRange === "function") {
      const walker = doc.createTreeWalker(cell, 4);
      while (walker.nextNode()) {
        if (!walker.currentNode.textContent.trim()) continue;
        if (walker.currentNode.parentElement && isBeaconOverlayNode(walker.currentNode.parentElement)) continue;
        const range = doc.createRange();
        range.selectNodeContents(walker.currentNode);
        occupied.push(...range.getClientRects());
      }
    }
    for (const n of cell.querySelectorAll("svg,img,canvas,progress,[role=progressbar]")) {
      occupied.push(n.getBoundingClientRect());
    }

    const pad = cellClientW < HOVER_WIDTH + 6 || cellClientH < HOVER_HEIGHT + 6 ? 1 : 3;
    const effW = Math.min(HOVER_WIDTH, Math.max(20, cellClientW - pad * 2));
    const effH = Math.min(HOVER_HEIGHT, Math.max(16, cellClientH - pad * 2));
    const right = cellClientW - effW - pad;
    const bottom = cellClientH - effH - pad;
    const slots = [
      [right, pad],
      [right, (cellClientH - effH) / 2],
      [right, bottom],
      [pad, bottom],
      [pad, pad],
      [(cellClientW - effW) / 2, (cellClientH - effH) / 2]
    ];
    const slot = slots.find(
      ([x, y]) =>
        x >= 0 &&
        y >= 0 &&
        x + effW <= cellClientW &&
        y + effH <= cellClientH &&
        !occupied.some(
          (r) =>
            r.width &&
            r.height &&
            ox + x * sx < r.right + sx &&
            ox + (x + effW) * sx > r.left - sx &&
            oy + y * sy < r.bottom + sy &&
            oy + (y + effH) * sy > r.top - sy
        )
    );

    if (!slot) {
      return {
        action: "unplaced",
        state: {
          cell,
          id,
          count,
          zoom: gridZoom,
          cellWidth: cellClientW,
          cellHeight: cellClientH,
          siblingCount,
          pinMarker,
          placed: false
        }
      };
    }

    return {
      action: "place",
      cell,
      id,
      count,
      slot,
      gridZoom,
      cellClientW,
      cellClientH,
      siblingCount
    };
  }

  function applyHoverPlacement(measured) {
    if (!measured || measured.action === "clear") {
      clearHover();
      return;
    }
    if (measured.action === "reuse") {
      if (hoverState.placed && hoverState.count !== measured.count) {
        hoverPreview.textContent = `+${measured.count}`;
        hoverPreview.setAttribute("aria-label", `本次可新揭示 ${measured.count} 格`);
        hoverState.count = measured.count;
      }
      return;
    }
    if (measured.action === "unplaced") {
      if (hoverPreview.parentElement) hoverPreview.remove();
      hoverPreview.hidden = true;
      hoverState = measured.state;
      return;
    }
    const { cell, id, count, slot, gridZoom, cellClientW, cellClientH, siblingCount } = measured;
    hoverPreview.textContent = `+${count}`;
    hoverPreview.setAttribute("aria-label", `本次可新揭示 ${count} 格`);
    hoverPreview.style.left = `${slot[0]}px`;
    hoverPreview.style.top = `${slot[1]}px`;
    hoverPreview.hidden = false;
    if (hoverPreview.parentElement !== cell) cell.append(hoverPreview);
    hoverState = {
      cell,
      id,
      count,
      zoom: gridZoom,
      cellWidth: cellClientW,
      cellHeight: cellClientH,
      siblingCount,
      pinMarker: pinMap.get(id)?.marker || null,
      placed: true
    };
  }

  function readGridGeometry() {
    const grid = map?.grid || null;
    return {
      grid,
      width: grid?.clientWidth ?? -1,
      height: grid?.clientHeight ?? -1,
      zoom: grid?.style?.zoom || ""
    };
  }

  function storeGridGeometry(geom) {
    lastLayoutGrid = geom.grid;
    lastGridWidth = geom.width;
    lastGridHeight = geom.height;
    lastPinZoom = geom.zoom;
  }

  function computePlanAndText(supply, available) {
    let nextPlan = null;
    let nextTotalText = "";
    if (quantity === 0) {
      nextTotalText = "未启用";
    } else {
      const native = analysis?.candidates?.[map.beaconHover];
      const mismatch =
        map.beaconMode && native && map.beaconPreviewCount != null && native.count !== map.beaconPreviewCount;
      if (!analysis || !knownInventory() || (!unlocked && available === 0) || mismatch) {
        nextTotalText = mismatch ? "范围不一致" : !analysis ? "未识别" : supply.remaining === 0 ? "已用完" : "未知余量";
      } else if (strategy === "gain") {
        if (!gainBeacon) {
          nextTotalText = "评估中…";
        } else if (gainBeacon.recommended && Array.isArray(gainBeacon.centers) && gainBeacon.centers.length > 0) {
          const clampedCenters = gainBeacon.centers.slice(0, quantity);
          const targetSet = new Set();
          for (const c of clampedCenters) {
            const tList = Array.isArray(c.targets) ? c.targets : analysis?.candidates?.[c.id]?.targets || [];
            for (const target of tList) targetSet.add(target);
          }
          const revealTotal = targetSet.size || Number(gainBeacon.total) || 0;
          const valText = Number.isFinite(gainBeacon.value) ? gainBeacon.value.toFixed(1) : "0.0";
          const savedText = Number.isFinite(gainBeacon.savedShrouds)
            ? Math.max(0, gainBeacon.savedShrouds).toFixed(2)
            : "0.00";
          nextPlan = {
            total: revealTotal,
            points: clampedCenters.map((c) => ({
              id: c.id,
              added: c.added ?? (Array.isArray(c.targets) ? c.targets.length : 0),
              targets: c.targets
            })),
            targets: [...targetSet]
          };
          nextTotalText =
            clampedCenters.length > 1
              ? `+${revealTotal}格 · 首灯价值 ≈ ${valText} · 省 ${savedText} 篷`
              : `+${revealTotal}格 · 价值 ≈ ${valText} · 预计省 ${savedText} 篷`;
        } else if (
          gainBeacon.timing === "after_step" &&
          Array.isArray(gainBeacon.standbyCenters) &&
          gainBeacon.standbyCenters.length > 0
        ) {
          const valText = Number.isFinite(gainBeacon.value) ? gainBeacon.value.toFixed(1) : "0.0";
          nextTotalText = `建议先走一步 · 备选首灯 ≈ ${valText}`;
        } else {
          nextTotalText = "本层不建议用灯";
        }
      } else {
        if (!planCache.has(quantity)) planCache.set(quantity, plan(analysis, quantity));
        nextPlan = planCache.get(quantity);
        nextTotalText = `+${nextPlan.total}格揭示`;
      }
    }
    return { nextPlan, nextTotalText };
  }

  function render({ forceLayout = false } = {}) {
    if (!map || container.hidden) {
      currentPlan = null;
      lastBeaconMode = false;
      clearHover();
      clearMarkers();
      return;
    }

    const supply = map.beaconAdvice || {};
    const available = Number.isInteger(supply.remaining) ? supply.remaining : 0;
    const previousQuantity = quantity;
    quantity = Math.min(floorQuantity, quantityLimit());
    const { nextPlan, nextTotalText } = computePlanAndText(supply, available);
    const nextPoints = nextPlan ? nextPlan.points : [];

    // ===== Phase 1: 纯读阶段（在任何 DOM 写入前一次性完成所有几何测量，零连锁强制回流） =====
    const needGeomRecord = forceLayout || map.grid !== lastLayoutGrid;
    const gridGeom = needGeomRecord ? readGridGeometry() : null;
    const pinOps = preparePinsRead(nextPoints, forceLayout);
    const nextPinIds = new Set(nextPoints.map((p) => p.id));
    const hoverMeasured = measureHoverPlacement(forceLayout, nextPinIds);

    // ===== Phase 2: 纯写阶段 =====
    const nextMeta = `${quantity}/${supply.remaining ?? "—"}`;
    if (meta.textContent !== nextMeta) meta.textContent = nextMeta;
    const tierName = TIER_NAMES[supply.item];
    if (tierName) setElementTooltip(meta, `${tierName}探照灯 · 剩余 ${supply.remaining ?? "—"}`);

    const nextMax = String(quantityLimit());
    if (input.max !== nextMax) input.max = nextMax;
    if (doc.activeElement !== input || quantity !== previousQuantity) {
      const nextValue = String(quantity);
      if (input.value !== nextValue) input.value = nextValue;
    }
    const nextInputDisabled = !analysis || !knownInventory();
    if (input.disabled !== nextInputDisabled) input.disabled = nextInputDisabled;
    const nextMinusDisabled = quantity === 0;
    if (minus.disabled !== nextMinusDisabled) minus.disabled = nextMinusDisabled;
    const nextPlusDisabled = !analysis || !knownInventory() || quantity >= map.cells.length;
    if (plus.disabled !== nextPlusDisabled) plus.disabled = nextPlusDisabled;
    const limitStr = String(unlockPending);
    if (plus.dataset.limit !== limitStr) plus.dataset.limit = limitStr;
    const unlockedStr = String(unlocked);
    if (stepper.dataset.unlocked !== unlockedStr) stepper.dataset.unlocked = unlockedStr;
    const overstockStr = String(quantity > available);
    if (input.dataset.overstock !== overstockStr) input.dataset.overstock = overstockStr;
    const nextDesc = unlockPending ? "再次激活可超出库存规划" : "到库存上限后，激活两次可解除限制";
    if (plus.getAttribute("aria-description") !== nextDesc) plus.setAttribute("aria-description", nextDesc);

    if (total.textContent !== nextTotalText) total.textContent = nextTotalText;
    currentPlan = nextPlan;
    lastBeaconMode = Boolean(map.beaconMode);
    commitPinsWrite(pinOps);
    syncFills();
    applyHoverPlacement(hoverMeasured);
    if (gridGeom) storeGridGeometry(gridGeom);
  }

  function setQuantity(value) {
    quantity = value;
    preferredQuantity = value;
    floorQuantity = value;
    if (knownInventory() && quantity <= map.beaconAdvice.remaining) unlocked = false;
    unlockPending = false;
    error.hidden = true;
    input.removeAttribute("aria-invalid");
    saveQuantity();
    render({ forceLayout: false });
    onCountChange?.(quantity);
  }

  const onInputChange = () => {
    const value = Number(input.value);
    const max = quantityLimit();
    if (!input.value.trim() || !Number.isInteger(value) || value < 0 || value > max) {
      error.textContent = `请输入 0—${max} 之间的整数`;
      error.hidden = false;
      input.setAttribute("aria-invalid", "true");
      return;
    }
    setQuantity(value);
  };
  const onMinusClick = () => setQuantity(Math.max(0, quantity - 1));
  const onPlusBlur = () => {
    if (!unlockPending) return;
    unlockPending = false;
    render({ forceLayout: false });
  };
  const onPlusKeyDown = (event) => {
    if (event.repeat && (event.key === "Enter" || event.key === " ")) event.preventDefault();
  };
  const onPlusClick = () => {
    if (!analysis || !knownInventory()) return;
    if (!unlocked && quantity >= quantityLimit()) {
      if (!unlockPending) {
        unlockPending = true;
        render({ forceLayout: false });
        return;
      }
      unlocked = true;
    }
    setQuantity(Math.min(quantityLimit(), quantity + 1));
  };

  input.addEventListener("change", onInputChange);
  minus.addEventListener("click", onMinusClick);
  plus.addEventListener("blur", onPlusBlur);
  plus.addEventListener("keydown", onPlusKeyDown);
  plus.addEventListener("click", onPlusClick);

  function getCount() {
    if (!map) return preferredQuantity;
    if (!knownInventory()) return 0;
    return Math.min(floorQuantity, quantityLimit());
  }

  function updateHover(nextMap) {
    if (!nextMap || container.hidden) {
      clearHover();
      return;
    }
    map = nextMap;
    const nextBeaconMode = Boolean(map.beaconMode);
    const hoverMeasured = measureHoverPlacement(false);
    if (nextBeaconMode !== lastBeaconMode) {
      lastBeaconMode = nextBeaconMode;
      syncFills();
    }
    applyHoverPlacement(hoverMeasured);
    if (quantity > 0 && analysis && knownInventory()) {
      const native = analysis?.candidates?.[map.beaconHover];
      const mismatch =
        map.beaconMode && native && map.beaconPreviewCount != null && native.count !== map.beaconPreviewCount;
      if (mismatch) {
        if (currentPlan) {
          currentPlan = null;
          clearMarkers();
        }
        if (total.textContent !== "范围不一致") total.textContent = "范围不一致";
      } else if (total.textContent === "范围不一致") {
        render({ forceLayout: false });
      }
    }
  }

  function update(nextMap, options = {}) {
    if (options.strategy !== undefined) {
      strategy = options.strategy === "gain" ? "gain" : "speed";
    }
    if (options.gainBeacon !== undefined) {
      gainBeacon = options.gainBeacon || null;
    }
    if (!nextMap) {
      hide();
      return;
    }

    map = nextMap;
    container.hidden = false;
    const nextScope = JSON.stringify([map.floorKey, map.size, map.beaconAdvice?.item]);
    const remaining = map.beaconAdvice?.remaining;
    const used =
      map.floorKey && nextScope === scopeKey && knownInventory() && Number.isInteger(lastRemaining)
        ? Math.max(0, lastRemaining - remaining)
        : 0;
    if (used > 0) {
      // 仅递减本层剩余规划盏数，绝不把跨层用户偏好 preferredQuantity 永久清零覆盖
      floorQuantity = Math.max(0, quantity - used);
      if (floorQuantity <= remaining) unlocked = false;
      unlockPending = false;
      error.hidden = true;
      input.removeAttribute("aria-invalid");
    }
    if (nextScope !== scopeKey || !knownInventory()) {
      floorQuantity = preferredQuantity;
      unlocked = Boolean(map.floorKey && knownInventory() && savedUnlockScope === nextScope);
      unlockPending = false;
      error.hidden = true;
      input.removeAttribute("aria-invalid");
    }
    if (lastRemaining !== remaining) unlockPending = false;
    scopeKey = nextScope;
    lastRemaining = remaining;

    const nextKey = JSON.stringify([
      map.floorKey,
      map.size,
      map.beaconAdvice?.item,
      map.cells.map((c) => Boolean(c.revealed || c.visited))
    ]);
    const keyChanged = nextKey !== analysisKey;
    if (keyChanged) {
      analysisKey = nextKey;
      planCache.clear();
      const attached = map.beaconAnalysis;
      if (
        attached &&
        attached !== lastUsedAnalysisRef &&
        attached.candidates &&
        (!attached.item || attached.item === map.beaconAdvice?.item)
      ) {
        analysis = attached;
        lastUsedAnalysisRef = attached;
      } else {
        analysis = analyze(map, map.beaconAdvice?.item);
      }
    }
    render({ forceLayout: Boolean(options.forceLayout || keyChanged) });
  }

  // P1 修复：支持非强制模式，仅当网格对象、尺寸或缩放变化时才重算 pin 位置，避免击穿缓存
  function layout(force = false) {
    if (!map || container.hidden) return;
    const grid = map.grid || null;
    const nextW = grid?.clientWidth ?? -1;
    const nextH = grid?.clientHeight ?? -1;
    const nextZoom = grid?.style?.zoom || "";
    const changed =
      Boolean(force) ||
      grid !== lastLayoutGrid ||
      nextW !== lastGridWidth ||
      nextH !== lastGridHeight ||
      nextZoom !== lastPinZoom;
    if (!changed) return;
    render({ forceLayout: true });
  }

  function hide() {
    container.hidden = true;
    clearHover();
    clearMarkers();
    map = null;
    unlocked = false;
    unlockPending = false;
    scopeKey = null;
    currentPlan = null;
    analysisKey = "";
    lastUsedAnalysisRef = null;
    lastBeaconMode = false;
    lastLayoutGrid = null;
    lastGridWidth = -1;
    lastGridHeight = -1;
    planCache.clear();
  }

  const onWindowResize = () => {
    if (typeof win?.requestAnimationFrame === "function") {
      if (resizeRafId !== null) return;
      resizeRafId = win.requestAnimationFrame(() => {
        resizeRafId = null;
        layout(false);
      });
    } else {
      layout(false);
    }
  };
  if (!managedLayout) {
    win?.addEventListener?.("resize", onWindowResize);
  }

  function destroy() {
    hide();
    if (resizeRafId !== null) {
      win?.cancelAnimationFrame?.(resizeRafId);
      resizeRafId = null;
    }
    if (!managedLayout) {
      win?.removeEventListener?.("resize", onWindowResize);
    }
    input.removeEventListener("change", onInputChange);
    minus.removeEventListener("click", onMinusClick);
    plus.removeEventListener("blur", onPlusBlur);
    plus.removeEventListener("keydown", onPlusKeyDown);
    plus.removeEventListener("click", onPlusClick);
    container.remove();
  }

  return Object.freeze({
    element: container,
    getCount,
    update,
    updateHover,
    layout,
    hide,
    destroy
  });
}
