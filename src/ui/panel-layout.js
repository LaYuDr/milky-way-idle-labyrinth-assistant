(function (root) {
  "use strict";
  const STORAGE_KEY = "mwi-labyrinth:panel-layout:v1";
  function normalize(value) {
    const position = value?.position;
    return {
      collapsed: value?.collapsed === true,
      position:
        position && Number.isFinite(position.x) && Number.isFinite(position.y) ? { x: position.x, y: position.y } : null
    };
  }
  function clamp(position, size, viewport) {
    return {
      x: Math.max(8, Math.min(position.x, viewport.width - size.width - 8)),
      y: Math.max(8, Math.min(position.y, viewport.height - size.height - 8))
    };
  }
  function create(document, { panel, launcher, content, reposition, closePopover }) {
    const win = document.defaultView;
    let state = normalize(null);
    try {
      state = normalize(JSON.parse(win.localStorage.getItem(STORAGE_KEY)));
    } catch {
      /* Unavailable or damaged storage keeps the default expanded layout. */
    }
    let drag = null;
    const collapse = document.createElement("button");
    collapse.type = "button";
    collapse.className = "mwi-lab-panel-collapse";
    collapse.setAttribute("aria-controls", content.id);
    collapse.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m4 10 4-4 4 4"/></svg>';
    launcher.append(collapse);
    launcher.tabIndex = 0;
    launcher.title = "拖动移动面板，双击恢复原位；也可用方向键移动、Home 恢复原位";
    launcher.setAttribute("aria-label", "移动迷宫助手面板：方向键移动，Home 恢复原位");
    function save() {
      try {
        win.localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
      } catch {
        collapse.title += "（位置和折叠状态仅本次有效）";
      }
    }
    function sync() {
      panel.dataset.expanded = String(!state.collapsed);
      content.hidden = state.collapsed;
      collapse.setAttribute("aria-expanded", String(!state.collapsed));
      const label = state.collapsed ? "展开迷宫助手" : "收起迷宫助手";
      collapse.setAttribute("aria-label", label);
      collapse.title = label;
    }
    function floating() {
      return Boolean(state.position) && !root.MwiLabyrinthSidebar.enabled;
    }
    function position() {
      sync();
      panel.dataset.mwiLabFloating = String(floating());
      if (!floating()) {
        panel.style.removeProperty("left");
        panel.style.removeProperty("top");
        return;
      }
      if (panel.parentElement !== document.body) document.body.append(panel);
      const rect = panel.getBoundingClientRect();
      // Clamp the rendered position without discarding the user's position on a smaller viewport.
      const point = clamp(state.position, rect, { width: win.innerWidth, height: win.innerHeight });
      panel.style.left = `${point.x}px`;
      panel.style.top = `${point.y}px`;
    }
    function cancelDrag() {
      if (!drag) return;
      if (drag.moved) save();
      drag = null;
      delete panel.dataset.mwiLabDragging;
    }
    function reset() {
      cancelDrag();
      state.position = null;
      save();
      reposition();
    }
    const interactive = (target) => target.closest("button,input,select,a,[role=dialog]");
    function pointerDown(event) {
      if (
        event.button !== 0 ||
        event.isPrimary === false ||
        interactive(event.target) ||
        root.MwiLabyrinthSidebar.enabled
      )
        return;
      const rect = panel.getBoundingClientRect();
      drag = { id: event.pointerId, x: event.clientX, y: event.clientY, left: rect.x, top: rect.y, moved: false };
      event.preventDefault();
      launcher.focus({ preventScroll: true });
    }
    function pointerMove(event) {
      if (!drag || event.pointerId !== drag.id) return;
      const dx = event.clientX - drag.x,
        dy = event.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 4) return;
      drag.moved = true;
      closePopover();
      panel.dataset.mwiLabDragging = "true";
      state.position = clamp({ x: drag.left + dx, y: drag.top + dy }, panel.getBoundingClientRect(), {
        width: win.innerWidth,
        height: win.innerHeight
      });
      reposition();
    }
    function pointerUp(event) {
      if (event.pointerId === drag?.id) cancelDrag();
    }
    function doubleClick(event) {
      if (!interactive(event.target)) reset();
    }
    function keyDown(event) {
      if (event.target !== launcher || root.MwiLabyrinthSidebar.enabled) return;
      if (event.key === "Home") {
        event.preventDefault();
        reset();
        return;
      }
      const delta = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[event.key];
      if (!delta) return;
      event.preventDefault();
      const rect = panel.getBoundingClientRect(),
        step = event.shiftKey ? 40 : 10;
      state.position = clamp({ x: rect.x + delta[0] * step, y: rect.y + delta[1] * step }, rect, {
        width: win.innerWidth,
        height: win.innerHeight
      });
      closePopover();
      reposition();
      launcher.focus({ preventScroll: true });
      save();
    }
    collapse.addEventListener("click", () => {
      state.collapsed = !state.collapsed;
      closePopover();
      sync();
      reposition();
      save();
    });
    launcher.addEventListener("pointerdown", pointerDown);
    launcher.addEventListener("dblclick", doubleClick);
    launcher.addEventListener("keydown", keyDown);
    win.addEventListener("pointermove", pointerMove);
    win.addEventListener("pointerup", pointerUp);
    win.addEventListener("pointercancel", pointerUp);
    win.addEventListener("blur", cancelDrag);
    sync();
    return {
      floating,
      position,
      cancelDrag,
      destroy() {
        cancelDrag();
        launcher.removeEventListener("pointerdown", pointerDown);
        launcher.removeEventListener("dblclick", doubleClick);
        launcher.removeEventListener("keydown", keyDown);
        win.removeEventListener("pointermove", pointerMove);
        win.removeEventListener("pointerup", pointerUp);
        win.removeEventListener("pointercancel", pointerUp);
        win.removeEventListener("blur", cancelDrag);
        collapse.remove();
      }
    };
  }
  const api = { STORAGE_KEY, normalize, clamp, create };
  root.MwiLabyrinthPanelLayout = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(globalThis);
