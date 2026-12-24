// Unified custom dark-glass tooltip engine for all Labyrinth Assistant surfaces.
// Replaces native browser title tooltips across every assistant element with fast, crisp, viewport-aware popups.
(function (root) {
  "use strict";

  const TOOLTIP_ID = "mwi-labyrinth-tooltip";
  const STYLE_ID = "mwi-labyrinth-tooltip-style";
  const ASSISTANT_SELECTOR =
    '#mwi-labyrinth-planner, #mwi-labyrinth-sidebar, [id^="mwi-labyrinth-"], [class*="mwi-labyrinth-"], [class*="mwi-lab-"], [data-mwi-lab-tip]';

  const OPEN_DELAY_MS = 65;
  const WARM_WINDOW_MS = 220;
  const GAP_PX = 8;
  const VIEWPORT_MARGIN_PX = 8;

  const css = `
#${TOOLTIP_ID}{
  position:fixed;
  left:-9999px;
  top:-9999px;
  z-index:2147483647;
  max-width:252px;
  min-width:0;
  padding:6px 8px;
  border-radius:7px;
  border:1px solid rgba(116,130,174,.45);
  background:rgba(20,23,38,.96);
  -webkit-backdrop-filter:blur(8px);
  backdrop-filter:blur(8px);
  color:#edf0fa;
  font:11.5px/1.4 system-ui,-apple-system,"PingFang SC","Microsoft YaHei",sans-serif;
  font-variant-numeric:tabular-nums;
  box-shadow:0 10px 26px rgba(5,7,14,.56),0 2px 6px rgba(5,7,14,.36),inset 0 1px 0 rgba(255,255,255,.06);
  pointer-events:none;
  user-select:none;
  box-sizing:border-box;
  opacity:0;
  transform:translateY(3px) scale(.985);
  transition:opacity .11s cubic-bezier(.2,.9,.2,1),transform .11s cubic-bezier(.2,.9,.2,1);
  --ml-tip-arrow-x:50%;
}
#${TOOLTIP_ID}[data-placement="bottom"]{transform:translateY(-3px) scale(.985);}
#${TOOLTIP_ID}[data-open="true"]{opacity:1;transform:translateY(0) scale(1);}
#${TOOLTIP_ID}[data-tone="good"]{border-color:rgba(145,223,203,.42);}
#${TOOLTIP_ID}[data-tone="warn"]{border-color:rgba(233,196,135,.46);}
#${TOOLTIP_ID}[data-tone="danger"]{border-color:rgba(255,167,181,.48);}
#${TOOLTIP_ID}::after{
  content:"";
  position:absolute;
  left:var(--ml-tip-arrow-x);
  width:7px;
  height:7px;
  background:rgba(20,23,38,.96);
  border-right:1px solid rgba(116,130,174,.45);
  border-bottom:1px solid rgba(116,130,174,.45);
  transform:translateX(-50%) rotate(45deg);
  pointer-events:none;
}
#${TOOLTIP_ID}[data-placement="top"]::after{bottom:-4.5px;}
#${TOOLTIP_ID}[data-placement="bottom"]::after{top:-4.5px;transform:translateX(-50%) rotate(225deg);}
#${TOOLTIP_ID}[data-tone="good"]::after{border-color:rgba(145,223,203,.42);}
#${TOOLTIP_ID}[data-tone="warn"]::after{border-color:rgba(233,196,135,.46);}
#${TOOLTIP_ID}[data-tone="danger"]::after{border-color:rgba(255,167,181,.48);}
#${TOOLTIP_ID} .mwi-lab-tip-head{display:flex;align-items:center;justify-content:space-between;gap:8px;}
#${TOOLTIP_ID} .mwi-lab-tip-title{font-size:11.5px;font-weight:700;color:#f3f6ff;white-space:nowrap;}
#${TOOLTIP_ID} .mwi-lab-tip-badge{font-size:10px;font-weight:700;line-height:1.25;padding:1px 5px;border-radius:4px;background:rgba(145,223,203,.14);color:#91dfcb;white-space:nowrap;}
#${TOOLTIP_ID}[data-tone="warn"] .mwi-lab-tip-badge{background:rgba(233,196,135,.15);color:#f3d7a3;}
#${TOOLTIP_ID}[data-tone="danger"] .mwi-lab-tip-badge{background:rgba(255,167,181,.15);color:#ffc2cc;}
#${TOOLTIP_ID} .mwi-lab-tip-rows{display:flex;flex-direction:column;gap:2px;margin-top:4px;padding-top:4px;border-top:1px solid rgba(90,100,140,.28);}
#${TOOLTIP_ID} .mwi-lab-tip-row{display:flex;align-items:baseline;justify-content:space-between;gap:10px;font-size:10.5px;line-height:1.35;}
#${TOOLTIP_ID} .mwi-lab-tip-row span{color:#9da6be;white-space:nowrap;}
#${TOOLTIP_ID} .mwi-lab-tip-row b{color:#e6ecfa;font-weight:600;text-align:right;white-space:nowrap;}
#${TOOLTIP_ID} .mwi-lab-tip-row[data-tone="good"] b{color:#91dfcb;}
#${TOOLTIP_ID} .mwi-lab-tip-row[data-tone="warn"] b{color:#f3d7a3;}
#${TOOLTIP_ID} .mwi-lab-tip-row[data-tone="danger"] b{color:#ffc2cc;}
#${TOOLTIP_ID} .mwi-lab-tip-note{margin:3px 0 0;font-size:10.5px;line-height:1.38;color:#c7cfe2;white-space:pre-line;overflow-wrap:anywhere;}
#${TOOLTIP_ID} .mwi-lab-tip-plain{font-size:11px;line-height:1.38;color:#e6ecfa;white-space:pre-line;overflow-wrap:anywhere;}
#${TOOLTIP_ID} .mwi-lab-tip-lines{display:flex;flex-direction:column;gap:2px;margin-top:3px;font-size:10.5px;line-height:1.35;color:#c7cfe2;}
@media(prefers-reduced-motion:reduce){#${TOOLTIP_ID}{transition:none!important;}}
`;

  const specStore = new WeakMap();
  const instances = new WeakMap();

  function isElementNode(node) {
    return Boolean(node && typeof node === "object" && node.nodeType === 1);
  }

  function matchesSelector(node, selector) {
    if (!isElementNode(node) || typeof node.matches !== "function") return false;
    try {
      return node.matches(selector);
    } catch {
      return false;
    }
  }

  function isAssistantElement(node) {
    if (!isElementNode(node)) return false;
    if (typeof node.closest === "function") {
      try {
        return Boolean(node.closest(ASSISTANT_SELECTOR));
      } catch {
        return false;
      }
    }
    let cur = node;
    while (cur && cur.nodeType === 1) {
      if (matchesSelector(cur, ASSISTANT_SELECTOR)) return true;
      cur = cur.parentElement;
    }
    return false;
  }

  function normalizeSpec(input) {
    if (!input) return null;
    if (typeof input === "string") {
      const trimmed = input.trim();
      if (!trimmed) return null;
      return parsePlainText(trimmed);
    }
    if (typeof input === "object") {
      const title = typeof input.title === "string" ? input.title.trim() : "";
      const badge = typeof input.badge === "string" ? input.badge.trim() : "";
      const note = typeof input.note === "string" ? input.note.trim() : "";
      const tone = input.tone === "good" || input.tone === "warn" || input.tone === "danger" ? input.tone : "";
      const rows = Array.isArray(input.rows)
        ? input.rows
            .filter((r) => r && (r.label || r.value || Array.isArray(r)))
            .map((r) =>
              Array.isArray(r)
                ? { label: String(r[0] ?? ""), value: String(r[1] ?? ""), tone: r[2] || "" }
                : { label: String(r.label ?? ""), value: String(r.value ?? ""), tone: r.tone || "" }
            )
            .filter((r) => r.label || r.value)
        : [];
      if (!title && !badge && !rows.length && !note) return null;
      return { title, badge, tone, rows, note };
    }
    return null;
  }

  // Convert plain multi-line / colon-separated title strings into clean compact tooltip layout.
  function parsePlainText(raw) {
    const lines = String(raw)
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!lines.length) return null;
    if (lines.length === 1) {
      const line = lines[0];
      // Short single-line text renders as a compact plain pill.
      if (line.length <= 36 && !line.includes(" · ")) {
        return { plain: line };
      }
      const parts = line
        .split(/\s*·\s*/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length >= 2) {
        return { title: parts[0], lines: parts.slice(1) };
      }
      return { plain: line };
    }
    return { title: lines[0], lines: lines.slice(1) };
  }

  function findTooltipTarget(startNode, tooltipEl) {
    let cur = startNode;
    if (cur && cur.nodeType !== 1) cur = cur.parentElement;
    while (cur && cur.nodeType === 1) {
      if (cur === tooltipEl) return null;
      if (specStore.has(cur)) return cur;
      const rawTitle =
        (typeof cur.getAttribute === "function" && cur.getAttribute("title")) || cur.dataset?.mwiLabStashedTitle || "";
      if (rawTitle && String(rawTitle).trim() && isAssistantElement(cur)) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function install(document) {
    if (!document || typeof document.createElement !== "function") return null;
    const existing = instances.get(document);
    if (existing && !existing.destroyed) return existing;

    const win = document.defaultView || globalThis;
    let style = document.getElementById?.(STYLE_ID) || null;
    if (!style) {
      style = document.createElement("style");
      style.id = STYLE_ID;
      style.textContent = css;
      document.head?.append?.(style);
    }

    let box = document.getElementById?.(TOOLTIP_ID) || null;
    if (!box) {
      box = document.createElement("div");
      box.id = TOOLTIP_ID;
      box.setAttribute("role", "tooltip");
      box.hidden = true;
      document.body?.append?.(box);
    }

    let activeTarget = null;
    let stashedTarget = null;
    let openTimer = null;
    let lastClosedAt = 0;
    let isOpen = false;
    let destroyed = false;

    function clearOpenTimer() {
      if (openTimer !== null) {
        win.clearTimeout?.(openTimer);
        openTimer = null;
      }
    }

    function stashNativeTitle(el) {
      if (!el || stashedTarget === el) return;
      restoreNativeTitle();
      if (typeof el.getAttribute !== "function") return;
      const raw = el.getAttribute("title");
      if (raw !== null && raw !== "") {
        el.dataset.mwiLabStashedTitle = raw;
        el.removeAttribute("title");
        stashedTarget = el;
      }
    }

    function restoreNativeTitle() {
      const el = stashedTarget;
      stashedTarget = null;
      if (!el) return;
      const saved = el.dataset?.mwiLabStashedTitle;
      if (saved !== undefined) {
        delete el.dataset.mwiLabStashedTitle;
        // Only restore if caller hasn't written a newer title in the meantime and hasn't upgraded to a rich spec.
        if (!specStore.has(el) && !el.getAttribute?.("title")) {
          el.setAttribute?.("title", saved);
        }
      }
    }

    function resolveSpec(el) {
      if (!el) return null;
      if (specStore.has(el)) return normalizeSpec(specStore.get(el));
      const liveTitle = typeof el.getAttribute === "function" ? el.getAttribute("title") : "";
      if (liveTitle && liveTitle.trim()) {
        // Caller updated title while hovered: re-stash immediately.
        if (stashedTarget === el) {
          el.dataset.mwiLabStashedTitle = liveTitle;
          el.removeAttribute("title");
        }
        return normalizeSpec(liveTitle);
      }
      const stashed = el.dataset?.mwiLabStashedTitle || "";
      return stashed ? normalizeSpec(stashed) : null;
    }

    function renderContent(spec) {
      box.textContent = "";
      if (spec.tone) box.dataset.tone = spec.tone;
      else delete box.dataset.tone;

      if (spec.plain) {
        const plain = document.createElement("div");
        plain.className = "mwi-lab-tip-plain";
        plain.textContent = spec.plain;
        box.append(plain);
        return;
      }

      if (spec.title || spec.badge) {
        const head = document.createElement("div");
        head.className = "mwi-lab-tip-head";
        if (spec.title) {
          const titleEl = document.createElement("span");
          titleEl.className = "mwi-lab-tip-title";
          titleEl.textContent = spec.title;
          head.append(titleEl);
        }
        if (spec.badge) {
          const badgeEl = document.createElement("span");
          badgeEl.className = "mwi-lab-tip-badge";
          badgeEl.textContent = spec.badge;
          head.append(badgeEl);
        }
        box.append(head);
      }

      if (Array.isArray(spec.rows) && spec.rows.length > 0) {
        const rowsWrap = document.createElement("div");
        rowsWrap.className = "mwi-lab-tip-rows";
        for (const row of spec.rows) {
          const rowEl = document.createElement("div");
          rowEl.className = "mwi-lab-tip-row";
          if (row.tone) rowEl.dataset.tone = row.tone;
          const lbl = document.createElement("span");
          lbl.textContent = row.label;
          const val = document.createElement("b");
          val.textContent = row.value;
          rowEl.append(lbl, val);
          rowsWrap.append(rowEl);
        }
        box.append(rowsWrap);
      }

      if (Array.isArray(spec.lines) && spec.lines.length > 0) {
        const linesWrap = document.createElement("div");
        linesWrap.className = "mwi-lab-tip-lines";
        for (const text of spec.lines) {
          const lineEl = document.createElement("div");
          lineEl.textContent = text;
          linesWrap.append(lineEl);
        }
        box.append(linesWrap);
      }

      if (spec.note) {
        const noteEl = document.createElement("p");
        noteEl.className = "mwi-lab-tip-note";
        noteEl.textContent = spec.note;
        box.append(noteEl);
      }
    }

    function positionBox(target) {
      if (!target || typeof target.getBoundingClientRect !== "function") return;
      if (!box.parentElement && document.body) document.body.append(box);
      box.hidden = false;

      const anchor = target.getBoundingClientRect();
      const tipRect = box.getBoundingClientRect();
      const tipW = tipRect.width || box.offsetWidth || 160;
      const tipH = tipRect.height || box.offsetHeight || 32;
      const vw = Number(win.innerWidth) || document.documentElement?.clientWidth || 1280;
      const vh = Number(win.innerHeight) || document.documentElement?.clientHeight || 800;

      const anchorCenterX = anchor.left + anchor.width / 2;
      const spaceAbove = anchor.top - VIEWPORT_MARGIN_PX;
      const spaceBelow = vh - anchor.bottom - VIEWPORT_MARGIN_PX;
      const placement = spaceAbove >= tipH + GAP_PX || spaceAbove >= spaceBelow ? "top" : "bottom";

      let top = placement === "top" ? anchor.top - tipH - GAP_PX : anchor.bottom + GAP_PX;
      top = Math.max(VIEWPORT_MARGIN_PX, Math.min(vh - tipH - VIEWPORT_MARGIN_PX, top));

      let left = anchorCenterX - tipW / 2;
      left = Math.max(VIEWPORT_MARGIN_PX, Math.min(vw - tipW - VIEWPORT_MARGIN_PX, left));

      const arrowOffset = Math.max(12, Math.min(tipW - 12, anchorCenterX - left));

      box.dataset.placement = placement;
      box.style.left = `${Math.round(left)}px`;
      box.style.top = `${Math.round(top)}px`;
      box.style.setProperty?.("--ml-tip-arrow-x", `${Math.round(arrowOffset)}px`);
    }

    function showNow(target) {
      if (destroyed || !target || target.isConnected === false) {
        hide();
        return;
      }
      const spec = resolveSpec(target);
      if (!spec) {
        hide();
        return;
      }
      renderContent(spec);
      positionBox(target);
      box.dataset.open = "true";
      isOpen = true;
    }

    function hide() {
      clearOpenTimer();
      restoreNativeTitle();
      activeTarget = null;
      if (isOpen) {
        lastClosedAt = Date.now();
        isOpen = false;
      }
      delete box.dataset.open;
      box.hidden = true;
      box.style.left = "-9999px";
      box.style.top = "-9999px";
    }

    function activate(target, immediate = false) {
      if (destroyed || !target) return;
      if (target === activeTarget && isOpen) {
        showNow(target);
        return;
      }
      clearOpenTimer();
      stashNativeTitle(target);
      activeTarget = target;

      const warm = isOpen || Date.now() - lastClosedAt <= WARM_WINDOW_MS;
      if (immediate || warm || typeof win.setTimeout !== "function") {
        showNow(target);
      } else {
        openTimer = win.setTimeout(() => {
          openTimer = null;
          if (activeTarget === target) showNow(target);
        }, OPEN_DELAY_MS);
      }
    }

    function onPointerOver(event) {
      const target = findTooltipTarget(event?.target, box);
      if (!target) {
        if (activeTarget) hide();
        return;
      }
      activate(target, false);
    }

    function onPointerOut(event) {
      if (!activeTarget) return;
      const related = event?.relatedTarget;
      if (related && typeof activeTarget.contains === "function" && activeTarget.contains(related)) return;
      const nextTarget = related ? findTooltipTarget(related, box) : null;
      if (nextTarget === activeTarget) return;
      if (nextTarget) {
        activate(nextTarget, true);
      } else {
        hide();
      }
    }

    function onFocusIn(event) {
      const target = findTooltipTarget(event?.target, box);
      if (!target) return;
      activate(target, true);
    }

    function onFocusOut(event) {
      if (!activeTarget) return;
      const next = event?.relatedTarget;
      if (next && typeof activeTarget.contains === "function" && activeTarget.contains(next)) return;
      hide();
    }

    function onPointerDown() {
      if (activeTarget || isOpen) hide();
    }

    function onKeyDown(event) {
      if (event?.key === "Escape" && (activeTarget || isOpen)) hide();
    }

    function onScrollOrResize() {
      if (activeTarget || isOpen) hide();
    }

    document.addEventListener?.("pointerover", onPointerOver, true);
    document.addEventListener?.("pointerout", onPointerOut, true);
    document.addEventListener?.("focusin", onFocusIn, true);
    document.addEventListener?.("focusout", onFocusOut, true);
    document.addEventListener?.("pointerdown", onPointerDown, true);
    document.addEventListener?.("keydown", onKeyDown, true);
    document.addEventListener?.("scroll", onScrollOrResize, true);
    win.addEventListener?.("resize", onScrollOrResize);
    win.addEventListener?.("blur", onScrollOrResize);

    const controller = {
      get destroyed() {
        return destroyed;
      },
      element: box,
      hide,
      refresh(target) {
        if (target && target === activeTarget && isOpen) showNow(target);
      },
      destroy() {
        if (destroyed) return;
        destroyed = true;
        hide();
        document.removeEventListener?.("pointerover", onPointerOver, true);
        document.removeEventListener?.("pointerout", onPointerOut, true);
        document.removeEventListener?.("focusin", onFocusIn, true);
        document.removeEventListener?.("focusout", onFocusOut, true);
        document.removeEventListener?.("pointerdown", onPointerDown, true);
        document.removeEventListener?.("keydown", onKeyDown, true);
        document.removeEventListener?.("scroll", onScrollOrResize, true);
        win.removeEventListener?.("resize", onScrollOrResize);
        win.removeEventListener?.("blur", onScrollOrResize);
        box.remove?.();
        style.remove?.();
        if (instances.get(document) === controller) instances.delete(document);
      }
    };

    instances.set(document, controller);
    return controller;
  }

  function set(element, spec) {
    if (!element) return;
    const normalized = normalizeSpec(spec);
    if (!normalized) {
      clear(element);
      return;
    }
    specStore.set(element, normalized);
    if (element.dataset) {
      element.dataset.mwiLabTip = "1";
      delete element.dataset.mwiLabStashedTitle;
    }
    element.removeAttribute?.("title");
    const doc = element.ownerDocument || (typeof document !== "undefined" ? document : null);
    instances.get(doc)?.refresh(element);
  }

  function clear(element) {
    if (!element) return;
    specStore.delete(element);
    if (element.dataset) {
      delete element.dataset.mwiLabTip;
      delete element.dataset.mwiLabStashedTitle;
    }
    element.removeAttribute?.("title");
  }

  function hide(doc) {
    const targetDoc = doc || (typeof document !== "undefined" ? document : null);
    instances.get(targetDoc)?.hide();
  }

  function destroy(doc) {
    const targetDoc = doc || (typeof document !== "undefined" ? document : null);
    instances.get(targetDoc)?.destroy();
  }

  const api = {
    TOOLTIP_ID,
    STYLE_ID,
    install,
    set,
    clear,
    hide,
    destroy,
    parsePlainText
  };

  root.MwiLabyrinthTooltip = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(globalThis);
