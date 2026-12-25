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
      refresh() {},
      hide() {},
      destroy() {}
    });
  }
  let data = null;
  let owner = "";
  let shopTab = null;
  let undo = null;
  let undoTimer = null;
  let flashTimer = null;
  let flashedCard = null;
  let inputError = "";
  let destroyed = false;
  let cardById = new Map();
  const chipById = new Map();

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
    card.removeAttribute(PLANNED_ATTR);
    card.removeAttribute(FLASH_ATTR);
    card.querySelector(`:scope > .${CTRL_CLASS}`)?.remove();
  }

  function cleanCards(rootNode) {
    if (!rootNode) return;
    for (const ctrl of rootNode.querySelectorAll(`.${CTRL_CLASS}`)) ctrl.remove();
    for (const node of rootNode.querySelectorAll(`[${PLANNED_ATTR}], [${FLASH_ATTR}]`)) {
      node.removeAttribute(PLANNED_ATTR);
      node.removeAttribute(FLASH_ATTR);
    }
  }

  function detach() {
    clearFlash();
    cleanCards(shopTab);
    bar.remove();
    shopTab = null;
    cardById = new Map();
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

    // 阻止点击卡片上的加减小按钮冒泡到游戏原生商品卡，绝不触发购买
    for (const type of ["mousedown", "mouseup", "pointerdown", "pointerup", "touchstart"]) {
      ctrl.addEventListener(type, (event) => event.stopPropagation());
    }
    ctrl.addEventListener("click", (event) => {
      event.stopPropagation();
      const button = event.target?.closest?.("[data-token-action]");
      if (!button || button.disabled) return;
      const action = button.dataset.tokenAction;
      if (action === "inc") stepItem(ctrl.dataset.id, 1, button);
      else if (action === "dec") stepItem(ctrl.dataset.id, -1, button);
    });
    ctrl.addEventListener("keydown", (event) => {
      event.stopPropagation();
      if (event.target === num && event.key === "Escape") {
        num.value = num.dataset.committed || "";
        num.blur();
      } else if (event.target === num && event.key === "Enter") {
        num.blur();
      }
    });
    num.addEventListener("focus", () => num.select());
    num.addEventListener("change", () => {
      const raw = num.value.trim();
      if (!raw || !/^\d+$/.test(raw)) {
        num.value = num.dataset.committed || "";
        return;
      }
      const value = Number(raw);
      if (!Number.isSafeInteger(value)) {
        num.value = num.dataset.committed || "";
        return;
      }
      updateQuantity(ctrl.dataset.id, value);
    });

    card.append(ctrl);
    return ctrl;
  }

  function syncCards() {
    if (!shopTab || !data) return;
    const nextCardById = new Map();
    const catalog = Array.isArray(data.catalog) ? data.catalog : [];
    const byId = new Map(catalog.map((item) => [item.id, item]));
    const entriesById = new Map(getActivePlan().entries.map((entry) => [entry.id, entry]));

    for (const card of shopTab.querySelectorAll('[class*="LabyrinthPanel_upgrade"], [class*="LabyrinthPanel_item"]')) {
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

      let ctrl = card.querySelector(`:scope > .${CTRL_CLASS}`);
      if (!ctrl) ctrl = buildCardControl(card, id);
      ctrl.dataset.id = id;

      const name = getCardDisplayName(card, item);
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
      const editable = Boolean(data.loaded && item.current !== null);

      ctrl.dataset.planned = String(planned);
      if (planned) card.setAttribute(PLANNED_ATTR, "true");
      else card.removeAttribute(PLANNED_ATTR);

      const dec = ctrl.querySelector('[data-token-action="dec"]');
      const num = ctrl.querySelector("[data-token-qty]");
      const inc = ctrl.querySelector('[data-token-action="inc"]');

      dec.dataset.id = id;
      dec.hidden = !planned;
      dec.disabled = !editable;
      dec.setAttribute("aria-label", `减少${name}`);

      num.dataset.tokenQty = id;
      num.dataset.committed = String(count);
      num.hidden = !planned;
      num.disabled = !editable;
      num.max = String(limit);
      num.setAttribute("aria-label", `${name}${item.kind === "upgrade" ? "计划升级数" : "计划兑换次数"}`);
      if (doc.activeElement !== num) num.value = String(count);
      num.style.width = `${Math.min(46, Math.max(22, String(count).length * 8 + 6))}px`;

      inc.dataset.id = id;
      inc.disabled = !editable || count >= limit;
      inc.setAttribute("aria-label", `增加${name}`);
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

  function render() {
    if (!data || !shopTab || destroyed) return;
    ensureThemeStyle(doc);
    if (bar.parentElement !== shopTab || shopTab.lastElementChild !== bar) {
      shopTab.append(bar);
    }

    const plan = getActivePlan();
    budgetInput.placeholder = formatNumber(data.balance);
    budgetInput.disabled = !data.loaded;
    if (doc.activeElement !== budgetInput) {
      budgetInput.value = plan.budget ?? "";
    }

    syncCards();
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
    if (destroyed || !doc) return;
    if (nextSnapshot && typeof nextSnapshot === "object") {
      const nextOwner = String(nextSnapshot.owner || "");
      if (owner !== nextOwner) {
        owner = nextOwner;
        inputError = "";
        clearUndo();
        clearFlash();
      }
      data = nextOwner ? nextSnapshot : null;
    }

    const nextShop = findVisibleShopTab(doc);
    if (!nextShop) {
      if (shopTab) detach();
      return;
    }

    if (!owner) {
      if (!nextSnapshot && tokenController?.refresh && tokenController.getOwner?.()) {
        tokenController.refresh(true);
      }
      if (!owner) {
        if (shopTab) detach();
        return;
      }
    }

    const tabChanged = shopTab !== nextShop;
    if (tabChanged) {
      detach();
      shopTab = nextShop;
      ensureThemeStyle(doc);
      shopTab.append(bar);
      if (!nextSnapshot) {
        tokenController?.refresh?.(true);
      }
    } else if (bar.parentElement !== shopTab || shopTab.lastElementChild !== bar) {
      shopTab.append(bar);
    }

    if (data) render();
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
