// 迷宫商店代币预算条与卡片数量步进视图（纯 ESM）：
// - 删除 6.3 KB 重复内联 CSS（统一样式归入 src/ui/theme.js 变量体系）；
// - 删除重复图标 slug 正则与卡片识别代码（直接导入 src/features/tokens.js）；
// - 增量更新已选 chip 列表，避免每次刷新 replaceChildren() 全量重建；
// - 严格只读展示与本地预算规划，不改 React 状态、绝不触发购买。

import { DOM_IDS } from "../core/config.js";
import { evaluateTokenPlan, getCardDisplayName, identifyShopCard, validateTokenPlan } from "../features/tokens.js";
import { ensureThemeStyle } from "./theme.js";

const BAR_ID = DOM_IDS.TOKEN_BAR;
const CTRL_CLASS = "mwi-labyrinth-calc-token-ctrl";
const PLANNED_ATTR = "data-mwi-labyrinth-token-planned";
const FLASH_ATTR = "data-mwi-labyrinth-token-flash";

const ICON_PATHS = Object.freeze({
  plus: '<path d="M6 2.25v7.5M2.25 6h7.5"/>',
  minus: '<path d="M2.5 6h7"/>',
  close: '<path d="M3.25 3.25l5.5 5.5M8.75 3.25l-5.5 5.5"/>'
});

const zhNumberFormatter =
  typeof Intl?.NumberFormat === "function" ? new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }) : null;

function formatNumber(n) {
  if (typeof n !== "number" || !Number.isFinite(n)) return "—";
  return zhNumberFormatter ? zhNumberFormatter.format(n) : n.toLocaleString("zh-CN", { maximumFractionDigits: 1 });
}

function createGlyph(doc, name) {
  const svg = doc.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 12 12");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add("mwi-labyrinth-calc-token-svg");
  svg.innerHTML = ICON_PATHS[name] || "";
  return svg;
}

function findVisibleShopTab(doc) {
  if (!doc?.querySelectorAll) return null;
  for (const node of doc.querySelectorAll('[class*="LabyrinthPanel_labyrinthShopTab"]')) {
    if (node.isConnected && node.getClientRects().length > 0) return node;
  }
  return null;
}

export function createTokenView({
  doc = globalThis.document,
  win = globalThis.window || globalThis,
  tokenController = null
} = {}) {
  if (!doc || typeof doc.createElement !== "function") {
    return Object.freeze({
      refresh() {
        return false;
      },
      hide() {},
      destroy() {}
    });
  }
  let data = null;
  let owner = "";
  let shopTab = null;
  let boundShopTab = null;
  let undo = null;
  let undoTimer = null;
  let flashTimer = null;
  let flashedCard = null;
  let inputError = "";
  let destroyed = false;
  let cardById = new Map();
  const chipById = new Map();
  const cardRecords = new WeakMap();
  const catalogIds = new WeakMap();
  const handledClickEvents = new WeakSet();
  let nextCatalogRefId = 1;
  let lastRenderSig = "";
  let lastRenderedShopTab = null;
  let lastCardCount = -1;
  let lastFirstCard = null;
  let lastLastCard = null;

  const bar = doc.createElement("section");
  bar.id = BAR_ID;
  bar.className = "mwi-labyrinth-token-bar";
  bar.setAttribute("aria-label", "代币规划");
  bar.innerHTML = `<div class="mwi-labyrinth-calc-token-bar"><label class="mwi-labyrinth-calc-token-field"><span>预算</span><input type="number" min="0" step="1" data-token-budget aria-label="规划代币预算，留空跟随当前代币"></label><span class="mwi-labyrinth-calc-token-divider" aria-hidden="true"></span><span class="mwi-labyrinth-calc-token-metric"><span>合计</span><strong data-token-total>0</strong></span><span class="mwi-labyrinth-calc-token-metric" data-token-remaining-box><span>剩余</span><strong data-token-remaining>—</strong></span><span class="mwi-labyrinth-calc-token-end"><span class="mwi-labyrinth-calc-token-error" role="alert" hidden></span><button type="button" class="mwi-labyrinth-calc-token-link" data-token-action="retry" hidden>重试</button><button type="button" class="mwi-labyrinth-calc-token-link" data-token-action="undo" hidden>撤销</button><button type="button" class="mwi-labyrinth-calc-token-link mwi-labyrinth-calc-token-clear" data-token-action="clear" hidden>清空</button></span></div><div class="mwi-labyrinth-calc-token-list" hidden></div>`;

  const $ = (selector) => bar.querySelector(selector);
  const budgetInput = $("[data-token-budget]");
  const totalEl = $("[data-token-total]");
  const remainingBox = $("[data-token-remaining-box]");
  const remainingEl = $("[data-token-remaining]");
  const errorEl = $(".mwi-labyrinth-calc-token-error");
  const retryBtn = $('[data-token-action="retry"]');
  const undoBtn = $('[data-token-action="undo"]');
  const clearBtn = $('[data-token-action="clear"]');
  const listEl = $(".mwi-labyrinth-calc-token-list");

  function invalidateRenderCache() {
    lastRenderSig = "";
    lastRenderedShopTab = null;
    lastCardCount = -1;
    lastFirstCard = null;
    lastLastCard = null;
  }

  function getCatalogRefId(catalog) {
    if (!Array.isArray(catalog)) return 0;
    let id = catalogIds.get(catalog);
    if (!id) {
      id = nextCatalogRefId++;
      catalogIds.set(catalog, id);
    }
    return id;
  }

  function computeRenderSig(cards) {
    if (!data) return "";
    const plan = getActivePlan();
    const entries = Array.isArray(plan.entries) ? plan.entries : [];
    const entriesSig = entries.length ? entries.map((e) => `${e.id}:${e.target}`).join(",") : "";
    const catalogSig = data.catalogDigest ?? `${getCatalogRefId(data.catalog)}:${data.catalog?.length || 0}`;
    return `${owner}|${data.loaded ? 1 : 0}|${data.balance ?? ""}|${plan.budget ?? ""}|${entriesSig}|${catalogSig}|${
      data.saveError ? String(data.saveError) : ""
    }|${inputError}|${undo ? undo.length : 0}|${cards ? cards.length : -1}`;
  }

  function getActivePlan() {
    return data?.plan || data?.profile?.plan || { entries: [], budget: null };
  }

  function clearUndo() {
    undo = null;
    if (undoTimer !== null) {
      win.clearTimeout?.(undoTimer);
      undoTimer = null;
    }
  }

  function clearFlash() {
    if (flashTimer !== null) {
      win.clearTimeout?.(flashTimer);
      flashTimer = null;
    }
    flashedCard?.removeAttribute(FLASH_ATTR);
    flashedCard = null;
  }

  function cleanCard(card) {
    cardRecords.delete(card);
    card.removeAttribute(PLANNED_ATTR);
    card.removeAttribute(FLASH_ATTR);
    card.querySelector(`:scope > .${CTRL_CLASS}`)?.remove();
  }

  function cleanCards(rootNode) {
    if (!rootNode) return;
    for (const ctrl of rootNode.querySelectorAll(`.${CTRL_CLASS}`)) {
      if (ctrl.parentElement) cardRecords.delete(ctrl.parentElement);
      ctrl.remove();
    }
    for (const node of rootNode.querySelectorAll(`[${PLANNED_ATTR}], [${FLASH_ATTR}]`)) {
      cardRecords.delete(node);
      node.removeAttribute(PLANNED_ATTR);
      node.removeAttribute(FLASH_ATTR);
    }
  }

  const POINTER_BLOCK_EVENTS = ["mousedown", "mouseup", "pointerdown", "pointerup", "touchstart"];

  const onShopPointerBlock = (event) => {
    if (event.target?.closest?.(`.${CTRL_CLASS}`)) {
      event.stopPropagation();
    }
  };

  const onShopClick = (event) => {
    const ctrl = event.target?.closest?.(`.${CTRL_CLASS}`);
    if (!ctrl) return;
    event.stopPropagation();
    if (handledClickEvents.has(event)) return;
    handledClickEvents.add(event);
    const button = event.target?.closest?.("[data-token-action]");
    if (!button || button.disabled) return;
    const action = button.dataset.tokenAction;
    if (action === "inc") stepItem(ctrl.dataset.id, 1, button);
    else if (action === "dec") stepItem(ctrl.dataset.id, -1, button);
  };

  const onShopKeydown = (event) => {
    const ctrl = event.target?.closest?.(`.${CTRL_CLASS}`);
    if (!ctrl) return;
    event.stopPropagation();
    const target = event.target;
    if (!target || !("tokenQty" in (target.dataset || {}))) return;
    if (event.key === "Escape") {
      target.value = target.dataset.committed || "";
      target.blur?.();
    } else if (event.key === "Enter") {
      target.blur?.();
    }
  };

  const onShopFocus = (event) => {
    const target = event.target;
    if (!target || !("tokenQty" in (target.dataset || {}))) return;
    if (!target.closest?.(`.${CTRL_CLASS}`)) return;
    target.select?.();
  };

  const onShopChange = (event) => {
    const target = event.target;
    if (!target || !("tokenQty" in (target.dataset || {}))) return;
    const ctrl = target.closest?.(`.${CTRL_CLASS}`);
    if (!ctrl) return;
    event.stopPropagation();
    const raw = String(target.value ?? "").trim();
    if (!raw || !/^\d+$/.test(raw)) {
      target.value = target.dataset.committed || "";
      return;
    }
    const value = Number(raw);
    if (!Number.isSafeInteger(value)) {
      target.value = target.dataset.committed || "";
      return;
    }
    updateQuantity(ctrl.dataset.id, value);
  };

  function bindShopTabEvents(tab) {
    if (!tab || boundShopTab === tab) return;
    unbindShopTabEvents();
    boundShopTab = tab;
    for (const type of POINTER_BLOCK_EVENTS) {
      tab.addEventListener?.(type, onShopPointerBlock, true);
    }
    tab.addEventListener?.("click", onShopClick, true);
    tab.addEventListener?.("keydown", onShopKeydown, true);
    tab.addEventListener?.("focus", onShopFocus, true);
    tab.addEventListener?.("change", onShopChange, true);
  }

  function unbindShopTabEvents() {
    const tab = boundShopTab;
    if (!tab) return;
    boundShopTab = null;
    for (const type of POINTER_BLOCK_EVENTS) {
      tab.removeEventListener?.(type, onShopPointerBlock, true);
    }
    tab.removeEventListener?.("click", onShopClick, true);
    tab.removeEventListener?.("keydown", onShopKeydown, true);
    tab.removeEventListener?.("focus", onShopFocus, true);
    tab.removeEventListener?.("change", onShopChange, true);
  }

  function detach() {
    clearFlash();
    unbindShopTabEvents();
    cleanCards(shopTab);
    bar.remove();
    shopTab = null;
    cardById = new Map();
    invalidateRenderCache();
  }

  function computeResult(planOverride = null) {
    const plan = planOverride || getActivePlan();
    return evaluateTokenPlan(plan, data?.catalog || [], data?.balance ?? null);
  }

  function commit(nextPlan, keepUndo = false) {
    if (!data?.loaded || !tokenController?.setPlan) return false;
    try {
      const normalized = validateTokenPlan(nextPlan);
      if (!keepUndo) clearUndo();
      inputError = "";
      tokenController.setPlan(normalized);
      return true;
    } catch (error) {
      inputError = error?.message || "输入无效";
      renderSummary(computeResult());
      return false;
    }
  }

  function updateQuantity(id, nextCount) {
    if (!data?.loaded) return;
    const item = (data.catalog || []).find((entry) => entry.id === id);
    if (!item || item.current === null) return;
    const limit = item.kind === "upgrade" ? Math.max(0, item.max - item.current) : item.max;
    const clamped = Math.max(0, Math.min(limit, nextCount));
    const plan = structuredClone(getActivePlan());
    const index = plan.entries.findIndex((entry) => entry.id === id);
    if (clamped === 0) {
      if (index >= 0) plan.entries.splice(index, 1);
    } else {
      const target = item.kind === "upgrade" ? item.current + clamped : clamped;
      if (index >= 0) plan.entries[index].target = target;
      else plan.entries.push({ id, target });
    }
    commit(plan);
  }

  function stepItem(id, delta, trigger) {
    if (!data?.loaded) return;
    const item = (data.catalog || []).find((entry) => entry.id === id);
    if (!item || item.current === null) return;
    const plan = getActivePlan();
    const existing = plan.entries.find((entry) => entry.id === id);
    const currentCount = existing
      ? item.kind === "upgrade"
        ? Math.max(0, existing.target - item.current)
        : existing.target
      : 0;
    const limit = item.kind === "upgrade" ? Math.max(0, item.max - item.current) : item.max;
    const nextCount = Math.max(0, Math.min(limit, currentCount + delta));
    updateQuantity(id, nextCount);
    if (nextCount === 0 && trigger?.dataset.tokenAction === "dec") {
      trigger.closest(`.${CTRL_CLASS}`)?.querySelector('[data-token-action="inc"]')?.focus({ preventScroll: true });
    }
  }

  function renderSummary(result) {
    const plan = getActivePlan();
    const totalText = formatNumber(result.total);
    if (totalEl.textContent !== totalText) totalEl.textContent = totalText;
    const remainingText = formatNumber(result.remaining);
    if (remainingEl.textContent !== remainingText) remainingEl.textContent = remainingText;
    remainingBox.dataset.state =
      result.remaining === null ? "" : result.remaining < 0 ? "over" : result.total > 0 ? "ok" : "";

    const hasSaveError = Boolean(data?.saveError);
    const errorText = inputError || (hasSaveError ? (data.loaded ? "未保存" : "读取失败") : "");
    if (errorEl.textContent !== errorText) errorEl.textContent = errorText;
    errorEl.title = hasSaveError ? String(data.saveError) : "";
    errorEl.hidden = !errorText;
    retryBtn.hidden = !hasSaveError;
    undoBtn.hidden = !undo;
    clearBtn.hidden = !plan.entries.length || Boolean(undo);
    clearBtn.disabled = !data?.loaded;
    undoBtn.disabled = !data?.loaded;
  }

  function buildCardControl(card, id) {
    const ctrl = doc.createElement("div");
    ctrl.className = CTRL_CLASS;
    ctrl.dataset.id = id;
    ctrl.dataset.planned = "false";

    const dec = doc.createElement("button");
    dec.type = "button";
    dec.className = "mwi-labyrinth-calc-token-btn";
    dec.dataset.tokenAction = "dec";
    dec.dataset.id = id;
    dec.append(createGlyph(doc, "minus"));
    dec.hidden = true;

    const num = doc.createElement("input");
    num.type = "number";
    num.className = "mwi-labyrinth-calc-token-num";
    num.dataset.tokenQty = id;
    num.min = "0";
    num.step = "1";
    num.hidden = true;

    const inc = doc.createElement("button");
    inc.type = "button";
    inc.className = "mwi-labyrinth-calc-token-btn mwi-labyrinth-calc-token-add";
    inc.dataset.tokenAction = "inc";
    inc.dataset.id = id;
    inc.append(createGlyph(doc, "plus"));

    ctrl.append(dec, num, inc);

    // 真实浏览器中所有事件由 shopTab 捕获阶段单套委托处理（每卡零监听器）；
    // 仅对不支持捕获阶段的轻量单元测试模拟 DOM 挂单一共享 click 回退
    if (typeof win?.EventTarget !== "function" || !(shopTab instanceof win.EventTarget)) {
      ctrl.addEventListener("click", onShopClick);
    }

    card.append(ctrl);
    const record = {
      id,
      displayName: "",
      ctrl,
      dec,
      num,
      inc,
      lastQty: null,
      lastMax: null,
      lastDisabled: null,
      lastIncDisabled: null,
      lastPlanned: null,
      lastWidth: "",
      lastKind: ""
    };
    cardRecords.set(card, record);
    return record;
  }

  function resolveCardRecord(card, id) {
    const cached = cardRecords.get(card);
    if (cached && cached.ctrl.parentElement === card) return cached;
    const existingCtrl = card.querySelector(`:scope > .${CTRL_CLASS}`);
    if (existingCtrl) {
      const dec = existingCtrl.querySelector('[data-token-action="dec"]');
      const num = existingCtrl.querySelector("[data-token-qty]");
      const inc = existingCtrl.querySelector('[data-token-action="inc"]');
      if (dec && num && inc) {
        const record = {
          id: existingCtrl.dataset.id || id,
          displayName: "",
          ctrl: existingCtrl,
          dec,
          num,
          inc,
          lastQty: null,
          lastMax: null,
          lastDisabled: null,
          lastIncDisabled: null,
          lastPlanned: null,
          lastWidth: "",
          lastKind: ""
        };
        cardRecords.set(card, record);
        return record;
      }
      existingCtrl.remove();
    }
    return buildCardControl(card, id);
  }

  function syncCards(cardsOverride = null) {
    if (!shopTab || !data) return;
    const nextCardById = new Map();
    const catalog = Array.isArray(data.catalog) ? data.catalog : [];
    const byId = new Map(catalog.map((item) => [item.id, item]));
    const entriesById = new Map(getActivePlan().entries.map((entry) => [entry.id, entry]));
    const cards =
      cardsOverride || shopTab.querySelectorAll('[class*="LabyrinthPanel_upgrade"], [class*="LabyrinthPanel_item"]');

    for (const card of cards) {
      const id = identifyShopCard(card, catalog, byId);
      const item = id ? byId.get(id) : null;
      if (!item) {
        cleanCard(card);
        continue;
      }
      nextCardById.set(id, card);
      const maxed =
        item.kind === "upgrade" &&
        ((item.current !== null && item.current >= item.max) ||
          Boolean(card.querySelector('[class*="LabyrinthPanel_maxed"]')));
      if (maxed) {
        cleanCard(card);
        continue;
      }

      const rec = resolveCardRecord(card, id);
      const { ctrl, dec, num, inc } = rec;
      const idChanged = rec.id !== id;
      const name = idChanged || !rec.displayName ? getCardDisplayName(card, item) : rec.displayName;
      const entry = entriesById.get(id);
      const count =
        entry && item.current !== null
          ? item.kind === "upgrade"
            ? Math.max(0, entry.target - item.current)
            : entry.target
          : 0;
      const limit =
        item.current === null ? 0 : item.kind === "upgrade" ? Math.max(0, item.max - item.current) : item.max;
      const planned = count > 0;
      const disabled = !(data.loaded && item.current !== null);
      const incDisabled = disabled || count >= limit;
      const widthPx = `${Math.min(46, Math.max(22, String(count).length * 8 + 6))}px`;

      if (idChanged) {
        ctrl.dataset.id = id;
        dec.dataset.id = id;
        num.dataset.tokenQty = id;
        inc.dataset.id = id;
        rec.id = id;
      }

      if (idChanged || rec.displayName !== name || rec.lastKind !== item.kind) {
        dec.setAttribute("aria-label", `减少${name}`);
        num.setAttribute("aria-label", `${name}${item.kind === "upgrade" ? "计划升级数" : "计划兑换次数"}`);
        inc.setAttribute("aria-label", `增加${name}`);
        rec.displayName = name;
        rec.lastKind = item.kind;
      }

      if (rec.lastPlanned !== planned) {
        ctrl.dataset.planned = String(planned);
        if (planned) card.setAttribute(PLANNED_ATTR, "true");
        else card.removeAttribute(PLANNED_ATTR);
        dec.hidden = !planned;
        num.hidden = !planned;
        rec.lastPlanned = planned;
      }

      if (rec.lastDisabled !== disabled) {
        dec.disabled = disabled;
        num.disabled = disabled;
        rec.lastDisabled = disabled;
      }

      if (rec.lastIncDisabled !== incDisabled) {
        inc.disabled = incDisabled;
        rec.lastIncDisabled = incDisabled;
      }

      if (rec.lastMax !== limit) {
        num.max = String(limit);
        rec.lastMax = limit;
      }

      if (rec.lastQty !== count) {
        const countStr = String(count);
        num.dataset.committed = countStr;
        if (doc.activeElement !== num) num.value = countStr;
        rec.lastQty = count;
      } else if (doc.activeElement !== num && num.value !== String(count)) {
        num.value = String(count);
      }

      if (rec.lastWidth !== widthPx) {
        num.style.width = widthPx;
        rec.lastWidth = widthPx;
      }
    }

    cardById = nextCardById;
  }

  // 增量 diff 更新已选 chip，消除 replaceChildren() 全量重建
  function createChipRecord(id) {
    const chip = doc.createElement("span");
    chip.className = "mwi-labyrinth-calc-token-chip";
    chip.dataset.id = id;

    const locate = doc.createElement("button");
    locate.type = "button";
    locate.className = "mwi-labyrinth-calc-token-locate";
    locate.dataset.tokenAction = "locate";
    locate.dataset.id = id;

    const nameEl = doc.createElement("span");
    nameEl.className = "mwi-labyrinth-calc-token-name";

    const qtyEl = doc.createElement("span");
    qtyEl.className = "mwi-labyrinth-calc-token-qty";
    locate.append(nameEl, qtyEl);

    const costEl = doc.createElement("strong");
    costEl.className = "mwi-labyrinth-calc-token-cost";

    const remove = doc.createElement("button");
    remove.type = "button";
    remove.className = "mwi-labyrinth-calc-token-remove";
    remove.dataset.tokenAction = "remove";
    remove.dataset.id = id;
    remove.append(createGlyph(doc, "close"));

    chip.append(locate, costEl, remove);
    return { el: chip, locate, nameEl, qtyEl, costEl, remove };
  }

  function renderListIncremental(result) {
    const groups = Array.isArray(result?.groups) ? result.groups : [];
    listEl.hidden = groups.length === 0;

    const activeIds = new Set(groups.map((g) => g.id));
    for (const [id, rec] of chipById.entries()) {
      if (!activeIds.has(id)) {
        rec.el.remove();
        chipById.delete(id);
      }
    }

    for (let i = 0; i < groups.length; i += 1) {
      const group = groups[i];
      let rec = chipById.get(group.id);
      if (!rec) {
        rec = createChipRecord(group.id);
        chipById.set(group.id, rec);
      }

      const item = group.item;
      const card = cardById.get(group.id);
      const name = getCardDisplayName(card, item) || group.id;

      const doneStr = String(group.budgetState === "complete");
      if (rec.el.dataset.done !== doneStr) rec.el.dataset.done = doneStr;
      if (rec.nameEl.textContent !== name) rec.nameEl.textContent = name;

      let qtyText;
      if (item?.kind === "item") {
        qtyText =
          item.output > 1 ? `×${group.target}(${formatNumber(group.target * item.output)})` : `×${group.target}`;
      } else if (group.budgetState === "complete") {
        qtyText = "已达";
      } else if (item?.current != null) {
        qtyText = `${item.current}→${group.target}`;
      } else {
        qtyText = `→${group.target}`;
      }
      if (rec.qtyEl.textContent !== qtyText) rec.qtyEl.textContent = qtyText;

      const costText = formatNumber(group.cost);
      if (rec.costEl.textContent !== costText) rec.costEl.textContent = costText;

      const removeDisabled = !data?.loaded;
      if (rec.remove.disabled !== removeDisabled) rec.remove.disabled = removeDisabled;
      const removeLabel = `移除${name}`;
      if (rec.remove.getAttribute("aria-label") !== removeLabel) {
        rec.remove.setAttribute("aria-label", removeLabel);
      }

      const currentAtPos = listEl.children[i] || null;
      if (currentAtPos !== rec.el) {
        listEl.insertBefore(rec.el, currentAtPos);
      }
    }
  }

  function render(cardsOverride = null) {
    if (!data || !shopTab || destroyed) return;
    ensureThemeStyle(doc);
    if (bar.parentElement !== shopTab || shopTab.lastElementChild !== bar) {
      shopTab.append(bar);
    }

    const plan = getActivePlan();
    const nextPlaceholder = formatNumber(data.balance);
    if (budgetInput.placeholder !== nextPlaceholder) budgetInput.placeholder = nextPlaceholder;
    const nextBudgetDisabled = !data.loaded;
    if (budgetInput.disabled !== nextBudgetDisabled) budgetInput.disabled = nextBudgetDisabled;
    if (doc.activeElement !== budgetInput) {
      const nextVal = plan.budget ?? "";
      if (String(budgetInput.value) !== String(nextVal)) budgetInput.value = nextVal;
    }

    syncCards(cardsOverride);
    const result = computeResult();
    renderSummary(result);
    renderListIncremental(result);
  }

  const onBudgetInput = () => {
    if (!data?.loaded) return;
    const raw = budgetInput.value.trim();
    const plan = getActivePlan();
    if (raw === "") {
      inputError = "";
      renderSummary(computeResult({ ...plan, budget: null }));
      return;
    }
    if (/^\d+$/.test(raw) && Number.isSafeInteger(Number(raw))) {
      inputError = "";
      renderSummary(computeResult({ ...plan, budget: Number(raw) }));
    }
  };

  const onBudgetChange = () => {
    if (!data?.loaded) return;
    const plan = structuredClone(getActivePlan());
    const raw = budgetInput.value.trim();
    plan.budget = budgetInput.validity.badInput ? NaN : raw === "" ? null : Number(raw);
    commit(plan);
  };

  const onBudgetKeydown = (event) => {
    if (event.key === "Enter") budgetInput.blur();
  };

  const onBarClick = (event) => {
    const button = event.target?.closest?.("[data-token-action]");
    if (!button || button.disabled || !data) return;
    const action = button.dataset.tokenAction;
    const id = button.dataset.id;

    if (action === "retry") {
      inputError = "";
      tokenController?.retry?.();
      return;
    }
    if (action === "locate") {
      const card = cardById.get(id);
      if (!card) return;
      const reduced = win?.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches;
      card.scrollIntoView?.({ block: "nearest", behavior: reduced ? "auto" : "smooth" });
      clearFlash();
      flashedCard = card;
      card.setAttribute(FLASH_ATTR, "true");
      flashTimer = win.setTimeout(clearFlash, 800);
      return;
    }
    if (!data.loaded) return;

    if (action === "remove") {
      const chips = [...listEl.querySelectorAll('[data-token-action="remove"]')];
      const removeIndex = chips.indexOf(button);
      const plan = structuredClone(getActivePlan());
      plan.entries = plan.entries.filter((entry) => entry.id !== id);
      if (commit(plan)) {
        const remainingButtons = listEl.querySelectorAll('[data-token-action="remove"]');
        const nextFocus = remainingButtons[Math.min(removeIndex, remainingButtons.length - 1)] || budgetInput;
        nextFocus?.focus({ preventScroll: true });
      }
    } else if (action === "clear") {
      clearUndo();
      const plan = structuredClone(getActivePlan());
      undo = structuredClone(plan.entries);
      plan.entries = [];
      if (commit(plan, true)) {
        undoTimer = win.setTimeout(() => {
          clearUndo();
          invalidateRenderCache();
          render();
        }, 8000);
        undoBtn.focus({ preventScroll: true });
      } else {
        clearUndo();
      }
    } else if (action === "undo" && undo) {
      const plan = structuredClone(getActivePlan());
      plan.entries = undo;
      clearUndo();
      commit(plan);
    }
  };

  budgetInput.addEventListener("input", onBudgetInput);
  budgetInput.addEventListener("change", onBudgetChange);
  budgetInput.addEventListener("keydown", onBudgetKeydown);
  bar.addEventListener("click", onBarClick);

  function refresh(nextSnapshot = null) {
    if (destroyed || !doc) return false;
    if (nextSnapshot && typeof nextSnapshot === "object") {
      const nextOwner = String(nextSnapshot.owner || "");
      if (owner !== nextOwner) {
        owner = nextOwner;
        inputError = "";
        clearUndo();
        clearFlash();
        invalidateRenderCache();
      }
      data = nextOwner ? nextSnapshot : null;
    }

    const nextShop = findVisibleShopTab(doc);
    if (!nextShop) {
      if (shopTab) detach();
      return false;
    }

    if (!owner) {
      if (!nextSnapshot && tokenController?.refresh && tokenController.getOwner?.()) {
        tokenController.refresh(true);
      }
      if (!owner) {
        if (shopTab) detach();
        return true;
      }
    }

    const tabChanged = shopTab !== nextShop;
    if (tabChanged) {
      detach();
      shopTab = nextShop;
      bindShopTabEvents(shopTab);
      ensureThemeStyle(doc);
      shopTab.append(bar);
      if (!nextSnapshot) {
        tokenController?.refresh?.(true);
      }
    } else if (bar.parentElement !== shopTab || shopTab.lastElementChild !== bar) {
      shopTab.append(bar);
    }

    if (data) {
      const cards = shopTab.querySelectorAll('[class*="LabyrinthPanel_upgrade"], [class*="LabyrinthPanel_item"]');
      const firstCard = cards.length ? cards[0] : null;
      const lastCard = cards.length ? cards[cards.length - 1] : null;
      const nextSig = computeRenderSig(cards);
      if (
        !tabChanged &&
        shopTab === lastRenderedShopTab &&
        nextSig === lastRenderSig &&
        cards.length === lastCardCount &&
        firstCard === lastFirstCard &&
        lastCard === lastLastCard
      ) {
        return true;
      }
      render(cards);
      lastRenderSig = nextSig;
      lastRenderedShopTab = shopTab;
      lastCardCount = cards.length;
      lastFirstCard = firstCard;
      lastLastCard = lastCard;
    }
    return true;
  }

  function hide() {
    detach();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    clearUndo();
    detach();
    chipById.clear();
    budgetInput.removeEventListener("input", onBudgetInput);
    budgetInput.removeEventListener("change", onBudgetChange);
    budgetInput.removeEventListener("keydown", onBudgetKeydown);
    bar.removeEventListener("click", onBarClick);
  }

  return Object.freeze({
    refresh,
    hide,
    destroy
  });
}
