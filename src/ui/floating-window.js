// 通用可拖动浮窗原语（纯 ESM）：
// - P1 性能优化：拖拽起手一次读取宽/高与视口尺寸，pointermove 期间零 getBoundingClientRect，
//   在 requestAnimationFrame 内统一写 style.left / style.top，彻底消除强制同步回流。

import { finiteNumber } from "../core/utils.js";
import { ensureThemeStyle } from "./theme.js";

const VIEWPORT_MARGIN = 8;

function clampPoint(left, top, width, height, viewportWidth, viewportHeight) {
  const maxLeft = Math.max(VIEWPORT_MARGIN, viewportWidth - width - VIEWPORT_MARGIN);
  const maxTop = Math.max(VIEWPORT_MARGIN, viewportHeight - height - VIEWPORT_MARGIN);
  return {
    left: Math.min(maxLeft, Math.max(VIEWPORT_MARGIN, Math.floor(finiteNumber(left, VIEWPORT_MARGIN)))),
    top: Math.min(maxTop, Math.max(VIEWPORT_MARGIN, Math.floor(finiteNumber(top, VIEWPORT_MARGIN))))
  };
}

export function createFloatingWindow({
  id = "",
  className = "",
  title = "",
  storage = null,
  positionStorageKey = "",
  doc = globalThis.document,
  win = doc?.defaultView || globalThis.window || globalThis,
  headerActions = [],
  onClose = null
} = {}) {
  ensureThemeStyle(doc);

  const element = doc.createElement("div");
  if (id) element.id = id;
  element.className = className ? `mwi-lab-float ${className}` : "mwi-lab-float";
  element.setAttribute("role", "region");
  if (title) element.setAttribute("aria-label", title);
  element.hidden = true;

  const header = doc.createElement("div");
  header.className = "mwi-lab-float__header";

  const titleNode = doc.createElement("div");
  titleNode.className = "mwi-lab-float__title";
  titleNode.textContent = String(title || "");

  const actionsWrap = doc.createElement("div");
  actionsWrap.className = "mwi-lab-float__actions";

  for (const action of Array.isArray(headerActions) ? headerActions : []) {
    if (!action) continue;
    if (typeof action === "object" && action.nodeType === 1) {
      actionsWrap.append(action);
      continue;
    }
    const btn = doc.createElement("button");
    btn.type = "button";
    if (action.className) btn.className = action.className;
    btn.textContent = String(action.label ?? "");
    if (action.title) btn.title = action.title;
    if (action.ariaLabel) btn.setAttribute("aria-label", action.ariaLabel);
    if (typeof action.onClick === "function") {
      btn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        action.onClick(event);
      });
    }
    actionsWrap.append(btn);
  }

  const closeButton = doc.createElement("button");
  closeButton.type = "button";
  closeButton.className = "mwi-lab-float__close";
  closeButton.setAttribute("aria-label", "关闭");
  closeButton.title = "关闭";
  closeButton.textContent = "×";
  actionsWrap.append(closeButton);

  header.append(titleNode, actionsWrap);

  const body = doc.createElement("div");
  body.className = "mwi-lab-float__body";

  element.append(header, body);
  doc.body?.append(element);

  let destroyed = false;
  let positioned = false;
  let currentLeft = VIEWPORT_MARGIN;
  let currentTop = VIEWPORT_MARGIN;
  let drag = null;
  let dragListenersBound = false;
  let dragRafId = null;
  let resizeRafId = null;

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

  function viewportSize() {
    return {
      width: Math.max(320, Number(win?.innerWidth) || doc.documentElement?.clientWidth || 1280),
      height: Math.max(240, Number(win?.innerHeight) || doc.documentElement?.clientHeight || 720)
    };
  }

  function measureSize() {
    const rect = element.getBoundingClientRect?.() || null;
    return {
      width: Math.max(220, Math.ceil(rect?.width || 380)),
      height: Math.max(120, Math.ceil(rect?.height || 260))
    };
  }

  function loadPosition() {
    if (!storage || !positionStorageKey || typeof storage.getItem !== "function") return null;
    try {
      const raw = storage.getItem(positionStorageKey);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      const left = Number(parsed.left ?? parsed.x);
      const top = Number(parsed.top ?? parsed.y);
      if (!Number.isFinite(left) || !Number.isFinite(top)) return null;
      return { left: Math.floor(left), top: Math.floor(top) };
    } catch {
      return null;
    }
  }

  function savePosition(left, top) {
    if (!storage || !positionStorageKey || typeof storage.setItem !== "function") return;
    try {
      storage.setItem(
        positionStorageKey,
        JSON.stringify({ left: Math.floor(finiteNumber(left, 0)), top: Math.floor(finiteNumber(top, 0)) })
      );
    } catch {
      /* 存储受限时保持当前会话有效 */
    }
  }

  function writePosition(left, top) {
    currentLeft = left;
    currentTop = top;
    positioned = true;
    element.style.left = `${left}px`;
    element.style.top = `${top}px`;
    element.style.right = "auto";
  }

  function clampToViewport({ persist = false } = {}) {
    if (destroyed) return { left: currentLeft, top: currentTop };
    const { width, height } = measureSize();
    const vp = viewportSize();
    const clamped = clampPoint(currentLeft, currentTop, width, height, vp.width, vp.height);
    writePosition(clamped.left, clamped.top);
    if (persist) savePosition(clamped.left, clamped.top);
    return clamped;
  }

  function centerOrRestore() {
    if (destroyed) return { left: currentLeft, top: currentTop };
    const { width, height } = measureSize();
    const vp = viewportSize();
    const saved = loadPosition();
    const targetLeft = saved ? saved.left : Math.round((vp.width - width) / 2);
    const targetTop = saved ? saved.top : Math.round(Math.max(24, (vp.height - height) / 3));
    const clamped = clampPoint(targetLeft, targetTop, width, height, vp.width, vp.height);
    writePosition(clamped.left, clamped.top);
    return clamped;
  }

  function flushDragFrame() {
    if (dragRafId !== null) {
      win?.cancelAnimationFrame?.(dragRafId);
      dragRafId = null;
    }
    if (drag && drag.moved) {
      writePosition(drag.pendingLeft, drag.pendingTop);
    }
  }

  function cancelDrag(persist = true) {
    unbindDragListeners();
    if (!drag) return;
    flushDragFrame();
    const shouldSave = persist && drag.moved;
    const finalLeft = drag.pendingLeft;
    const finalTop = drag.pendingTop;
    drag = null;
    delete element.dataset.mwiLabDragging;
    if (shouldSave) savePosition(finalLeft, finalTop);
  }

  function onHeaderPointerDown(event) {
    if (destroyed || event.button !== 0 || event.isPrimary === false) return;
    if (event.target?.closest?.('button,input,select,a,[role="button"]')) return;
    event.preventDefault();
    // 拖拽开始前一次性读取元素与视口几何，后续 pointermove 零 DOM 读取
    const rect = element.getBoundingClientRect?.() || { left: currentLeft, top: currentTop, width: 380, height: 260 };
    const vp = viewportSize();
    const width = Math.max(220, Math.ceil(rect.width || 380));
    const height = Math.max(120, Math.ceil(rect.height || 260));
    drag = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startLeft: rect.left,
      startTop: rect.top,
      width,
      height,
      vpWidth: vp.width,
      vpHeight: vp.height,
      pendingLeft: Math.floor(rect.left),
      pendingTop: Math.floor(rect.top),
      moved: false
    };
    element.dataset.mwiLabDragging = "true";
    bindDragListeners();
    if (typeof header.setPointerCapture === "function" && event.pointerId != null) {
      try {
        header.setPointerCapture(event.pointerId);
      } catch {
        /* 合成事件无活跃 pointerId 时静默忽略 */
      }
    }
  }

  function onWindowPointerMove(event) {
    if (!drag || (drag.pointerId != null && event.pointerId !== drag.pointerId)) return;
    const rawLeft = drag.startLeft + (event.clientX - drag.startX);
    const rawTop = drag.startTop + (event.clientY - drag.startY);
    const clamped = clampPoint(rawLeft, rawTop, drag.width, drag.height, drag.vpWidth, drag.vpHeight);
    drag.pendingLeft = clamped.left;
    drag.pendingTop = clamped.top;
    drag.moved = true;

    if (typeof win?.requestAnimationFrame === "function") {
      if (dragRafId === null) {
        dragRafId = win.requestAnimationFrame(() => {
          dragRafId = null;
          if (!destroyed && drag) writePosition(drag.pendingLeft, drag.pendingTop);
        });
      }
    } else {
      writePosition(drag.pendingLeft, drag.pendingTop);
    }
  }

  function onWindowPointerUp(event) {
    if (!drag || (drag.pointerId != null && event.pointerId !== drag.pointerId)) return;
    cancelDrag(true);
  }

  function onWindowBlur() {
    if (drag) cancelDrag(true);
  }

  function onWindowResize() {
    if (destroyed || element.hidden) return;
    if (typeof win?.requestAnimationFrame === "function") {
      if (resizeRafId !== null) return;
      resizeRafId = win.requestAnimationFrame(() => {
        resizeRafId = null;
        if (!destroyed && !element.hidden) clampToViewport({ persist: true });
      });
    } else {
      clampToViewport({ persist: true });
    }
  }

  function hide() {
    cancelDrag(true);
    element.hidden = true;
  }

  function show() {
    if (destroyed) return element;
    if (!element.isConnected && doc.body) doc.body.append(element);
    const wasHidden = element.hidden;
    element.hidden = false;
    if (!positioned || wasHidden) centerOrRestore();
    else clampToViewport({ persist: false });
    return element;
  }

  function isVisible() {
    return Boolean(!destroyed && element.isConnected && !element.hidden);
  }

  function setTitle(nextTitle) {
    const text = String(nextTitle || "");
    if (titleNode.textContent !== text) titleNode.textContent = text;
    if (text) element.setAttribute("aria-label", text);
  }

  const onCloseClick = (event) => {
    event?.preventDefault?.();
    event?.stopPropagation?.();
    hide();
    onClose?.();
  };

  closeButton.addEventListener("click", onCloseClick);
  header.addEventListener("pointerdown", onHeaderPointerDown);
  win?.addEventListener?.("resize", onWindowResize);

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    cancelDrag(false);
    if (resizeRafId !== null) {
      win?.cancelAnimationFrame?.(resizeRafId);
      resizeRafId = null;
    }
    closeButton.removeEventListener("click", onCloseClick);
    header.removeEventListener("pointerdown", onHeaderPointerDown);
    win?.removeEventListener?.("resize", onWindowResize);
    element.remove();
  }

  return Object.freeze({
    element,
    body,
    titleNode,
    show,
    hide,
    isVisible,
    setTitle,
    centerOrRestore,
    clampToViewport,
    destroy
  });
}
