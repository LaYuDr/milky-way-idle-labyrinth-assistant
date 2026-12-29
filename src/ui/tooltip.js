// 统一暗色玻璃 Tooltip 委托引擎 + 结构化房间悬停详情浮窗（纯 ESM）：
// - 彻底拆除原 previews -> experience -> presentation -> preview-layout 4 层装饰与先建 DOM 再 .remove() 9 行；
// - 删除不再展示的战斗详细属性与怪物技能列表采集；
// - 优化 pointerover/pointerout 委托判定：先查 WeakMap/属性再轻量回溯前缀，零 closest() 扫描；
// - 保留原生 title 抑制、视口防溢出翻转、战斗悬停按需升级收益计算与右键跳转配装优化器。

import {
  COMBAT_STAT_UPGRADES,
  COMBAT_UPGRADE_ON_HOVER,
  DOM_CLASSES,
  DOM_IDS,
  LABYRINTH_COMBAT_ROOM_TYPE,
  LABYRINTH_DESCEND_ROOM_TYPE,
  LABYRINTH_MONSTER_NAME_ZH_BY_TAIL,
  LABYRINTH_MONSTER_NAME_ZH_MAP,
  LABYRINTH_SKILLING_ROOM_TYPE,
  LABYRINTH_TREASURE_ROOM_TYPE,
  t
} from "../core/config.js";
import { clamp01, finiteNumber, positiveNumber } from "../core/utils.js";
import { getCombatStyleHrid, getDamageTypeHrid } from "../engine/combat-runner.js";
import { createRoomRewardPreview, getBadgeColor } from "../engine/skilling-solver.js";
import { openRoomInOptimizer } from "../features/external-bridge.js";
import { computeNextLevelTime, experienceTargetToInput, formatNextLevelTime } from "../features/results-store.js";
import { getCombatUpgradeOptions, resolveUpgradeLevelsWithStorage } from "../game/character-snapshot.js";
import { ensureThemeStyle } from "./theme.js";

const TOOLTIP_ID = "mwi-labyrinth-tooltip";
const OPEN_DELAY_MS = 65;
const WARM_WINDOW_MS = 220;
const HOVER_UPGRADE_DELAY_MS = 280;
const GAP_PX = 8;
const VIEWPORT_MARGIN_PX = 8;

const PREVIEW_ID = DOM_IDS.PREVIEW_TOOLTIP;
const PREVIEW_CLS = DOM_CLASSES.PREVIEW_TOOLTIP;
const PREVIEW_PREFIX = "mwi-labyrinth-calc-preview";

const MONSTER_WEAKNESS_ZH = Object.freeze({
  shadow_archer: "刺击、劈砍近战",
  pyre_hunter: "劈砍、钝击近战",
  frost_sniper: "钝击、刺击近战",
  siren: "远程",
  salamander: "远程",
  dryad: "远程",
  giant_scorpion: "水系、自然系魔法",
  giant_mantis: "自然系、火系魔法",
  cyclops: "火系、水系魔法",
  mimic: "荆棘、反击"
});

const COMBAT_STYLE_ZH = Object.freeze({
  "/combat_styles/stab": "刺击",
  "/combat_styles/slash": "斩击",
  "/combat_styles/smash": "钝击",
  "/combat_styles/ranged": "远程",
  "/combat_styles/magic": "魔法"
});

const DAMAGE_TYPE_ZH = Object.freeze({
  "/damage_types/water": "水系",
  "/damage_types/nature": "自然系",
  "/damage_types/fire": "火系",
  "/damage_types/physical": "物理"
});

const COMBAT_SKILL_NAME_ZH = Object.freeze({
  stamina: "耐力",
  intelligence: "智力",
  attack: "攻击",
  melee: "近战",
  defense: "防御",
  ranged: "远程",
  magic: "魔法"
});

const CHANCE_TONE_BY_COLOR = Object.freeze({
  "#1fbf60": "excellent",
  "#77b82a": "good",
  "#d2ac19": "fair",
  "#d27a1f": "low",
  "#d84b4b": "poor"
});

// ---------- 一、全局暗色玻璃 Tooltip 委托 ----------

const specStore = new WeakMap();
const delegateInstances = new WeakMap();

function parsePlainText(raw) {
  const lines = String(raw)
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (!lines.length) return null;
  if (lines.length === 1) {
    const line = lines[0];
    if (line.length <= 36 && !line.includes(" · ")) return { plain: line };
    const parts = line
      .split(/\s*·\s*/)
      .map((s) => s.trim())
      .filter(Boolean);
    return parts.length >= 2 ? { title: parts[0], lines: parts.slice(1) } : { plain: line };
  }
  return { title: lines[0], lines: lines.slice(1) };
}

function normalizeSpec(input) {
  if (!input) return null;
  if (typeof input === "string") {
    const trimmed = input.trim();
    return trimmed ? parsePlainText(trimmed) : null;
  }
  if (typeof input !== "object") return null;
  if (typeof input.plain === "string" && input.plain.trim()) return { plain: input.plain.trim() };
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const badge = typeof input.badge === "string" ? input.badge.trim() : "";
  const note = typeof input.note === "string" ? input.note.trim() : "";
  const tone = input.tone === "good" || input.tone === "warn" || input.tone === "danger" ? input.tone : "";
  const lines = Array.isArray(input.lines) ? input.lines.map((s) => String(s || "").trim()).filter(Boolean) : [];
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
  if (!title && !badge && !rows.length && !lines.length && !note) return null;
  return { title, badge, tone, rows, lines, note };
}

function isAssistantOwnedNode(node) {
  if (!node || node.nodeType !== 1) return false;
  if (node.dataset?.mwiLabTip) return true;
  const id = node.id;
  if (typeof id === "string" && id.startsWith("mwi-labyrinth-")) return true;
  const cls = typeof node.className === "string" ? node.className : "";
  return cls.includes("mwi-lab-") || cls.includes("mwi-labyrinth-");
}

// 轻量快速委托判定：先查 WeakMap / data-mwi-lab-tip，对非助手元素尽早剪枝，零 closest() 扫描
function findTooltipTarget(startNode, tooltipEl) {
  let cur = startNode && startNode.nodeType !== 1 ? startNode.parentElement : startNode;
  if (!cur || cur === tooltipEl) return null;
  let titleCandidate = null;
  let insideAssistant = false;
  while (cur && cur.nodeType === 1) {
    if (cur === tooltipEl) return null;
    if (specStore.has(cur)) return cur;
    if (!insideAssistant && isAssistantOwnedNode(cur)) insideAssistant = true;
    if (!titleCandidate) {
      const rawTitle =
        (typeof cur.getAttribute === "function" && cur.getAttribute("title")) || cur.dataset?.mwiLabStashedTitle || "";
      if (rawTitle && String(rawTitle).trim()) {
        if (insideAssistant) return cur;
        titleCandidate = cur;
      }
    } else if (insideAssistant) {
      return titleCandidate;
    }
    const tag = cur.tagName;
    if (tag === "BODY" || tag === "HTML") break;
    if (!insideAssistant && !titleCandidate) {
      const cls = typeof cur.className === "string" ? cur.className : "";
      if (tag === "MAIN" || cls.includes("GamePage_") || cls.includes("LabyrinthPanel_roomGrid")) {
        return null;
      }
    }
    cur = cur.parentElement;
  }
  return titleCandidate && insideAssistant ? titleCandidate : null;
}

export function installTooltipDelegate(doc = globalThis.document) {
  if (!doc || typeof doc.createElement !== "function") return null;
  const existing = delegateInstances.get(doc);
  if (existing && !existing.destroyed) return existing;

  ensureThemeStyle(doc);
  const win = doc.defaultView || globalThis.window || globalThis;
  let box = doc.getElementById?.(TOOLTIP_ID) || null;
  if (!box) {
    box = doc.createElement("div");
    box.id = TOOLTIP_ID;
    box.setAttribute("role", "tooltip");
    box.hidden = true;
    doc.body?.append(box);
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

  function restoreNativeTitle() {
    const el = stashedTarget;
    stashedTarget = null;
    if (!el) return;
    const saved = el.dataset?.mwiLabStashedTitle;
    if (saved !== undefined) {
      delete el.dataset.mwiLabStashedTitle;
      if (!specStore.has(el) && !el.getAttribute?.("title")) {
        el.setAttribute?.("title", saved);
      }
    }
  }

  function stashNativeTitle(el) {
    if (!el || stashedTarget === el) return;
    restoreNativeTitle();
    const raw = typeof el.getAttribute === "function" ? el.getAttribute("title") : null;
    if (raw !== null && raw !== "") {
      if (el.dataset) el.dataset.mwiLabStashedTitle = raw;
      el.removeAttribute("title");
      stashedTarget = el;
    }
  }

  function resolveSpec(el) {
    if (!el) return null;
    if (specStore.has(el)) return normalizeSpec(specStore.get(el));
    const liveTitle = typeof el.getAttribute === "function" ? el.getAttribute("title") : "";
    if (liveTitle && liveTitle.trim()) {
      if (stashedTarget === el && el.dataset) {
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
      const plain = doc.createElement("div");
      plain.className = "mwi-lab-tip-plain";
      plain.textContent = spec.plain;
      box.append(plain);
      return;
    }
    if (spec.title || spec.badge) {
      const head = doc.createElement("div");
      head.className = "mwi-lab-tip-head";
      if (spec.title) {
        const titleEl = doc.createElement("span");
        titleEl.className = "mwi-lab-tip-title";
        titleEl.textContent = spec.title;
        head.append(titleEl);
      }
      if (spec.badge) {
        const badgeEl = doc.createElement("span");
        badgeEl.className = "mwi-lab-tip-badge";
        badgeEl.textContent = spec.badge;
        head.append(badgeEl);
      }
      box.append(head);
    }
    if (spec.rows?.length) {
      const wrap = doc.createElement("div");
      wrap.className = "mwi-lab-tip-rows";
      for (const row of spec.rows) {
        const rowEl = doc.createElement("div");
        rowEl.className = "mwi-lab-tip-row";
        if (row.tone) rowEl.dataset.tone = row.tone;
        const lbl = doc.createElement("span");
        lbl.textContent = row.label;
        const val = doc.createElement("b");
        val.textContent = row.value;
        rowEl.append(lbl, val);
        wrap.append(rowEl);
      }
      box.append(wrap);
    }
    if (spec.lines?.length) {
      const wrap = doc.createElement("div");
      wrap.className = "mwi-lab-tip-lines";
      for (const text of spec.lines) {
        const lineEl = doc.createElement("div");
        lineEl.textContent = text;
        wrap.append(lineEl);
      }
      box.append(wrap);
    }
    if (spec.note) {
      const noteEl = doc.createElement("p");
      noteEl.className = "mwi-lab-tip-note";
      noteEl.textContent = spec.note;
      box.append(noteEl);
    }
  }

  function positionBox(target) {
    if (!target || typeof target.getBoundingClientRect !== "function") return;
    if (!box.parentElement && doc.body) doc.body.append(box);
    box.hidden = false;

    const anchor = target.getBoundingClientRect();
    const tipRect = box.getBoundingClientRect();
    const tipW = tipRect.width || box.offsetWidth || 160;
    const tipH = tipRect.height || box.offsetHeight || 32;
    const vw = Number(win.innerWidth) || doc.documentElement?.clientWidth || 1280;
    const vh = Number(win.innerHeight) || doc.documentElement?.clientHeight || 800;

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

  const onPointerOver = (event) => {
    const target = findTooltipTarget(event?.target, box);
    if (!target) {
      if (activeTarget) hide();
      return;
    }
    activate(target, false);
  };
  const onPointerOut = (event) => {
    if (!activeTarget) return;
    const related = event?.relatedTarget;
    if (related && typeof activeTarget.contains === "function" && activeTarget.contains(related)) return;
    const nextTarget = related ? findTooltipTarget(related, box) : null;
    if (nextTarget === activeTarget) return;
    if (nextTarget) activate(nextTarget, true);
    else hide();
  };
  const onFocusIn = (event) => {
    const target = findTooltipTarget(event?.target, box);
    if (target) activate(target, true);
  };
  const onFocusOut = (event) => {
    if (!activeTarget) return;
    const next = event?.relatedTarget;
    if (next && typeof activeTarget.contains === "function" && activeTarget.contains(next)) return;
    hide();
  };
  const onDismiss = () => {
    if (activeTarget || isOpen) hide();
  };
  const onKeyDown = (event) => {
    if (event?.key === "Escape" && (activeTarget || isOpen)) hide();
  };

  doc.addEventListener?.("pointerover", onPointerOver, true);
  doc.addEventListener?.("pointerout", onPointerOut, true);
  doc.addEventListener?.("focusin", onFocusIn, true);
  doc.addEventListener?.("focusout", onFocusOut, true);
  doc.addEventListener?.("pointerdown", onDismiss, true);
  doc.addEventListener?.("keydown", onKeyDown, true);
  doc.addEventListener?.("scroll", onDismiss, { capture: true, passive: true });
  win.addEventListener?.("resize", onDismiss);
  win.addEventListener?.("blur", onDismiss);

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
      doc.removeEventListener?.("pointerover", onPointerOver, true);
      doc.removeEventListener?.("pointerout", onPointerOut, true);
      doc.removeEventListener?.("focusin", onFocusIn, true);
      doc.removeEventListener?.("focusout", onFocusOut, true);
      doc.removeEventListener?.("pointerdown", onDismiss, true);
      doc.removeEventListener?.("keydown", onKeyDown, true);
      doc.removeEventListener?.("scroll", onDismiss, true);
      win.removeEventListener?.("resize", onDismiss);
      win.removeEventListener?.("blur", onDismiss);
      box.remove?.();
      if (delegateInstances.get(doc) === controller) delegateInstances.delete(doc);
    }
  };
  delegateInstances.set(doc, controller);
  return controller;
}

export function destroyTooltipDelegate(doc = globalThis.document) {
  delegateInstances.get(doc)?.destroy();
}

export function setElementTooltip(el, spec) {
  if (!el) return;
  const normalized = normalizeSpec(spec);
  if (!normalized) {
    specStore.delete(el);
    if (el.dataset) {
      delete el.dataset.mwiLabTip;
      delete el.dataset.mwiLabStashedTitle;
    }
    el.removeAttribute?.("title");
    return;
  }
  specStore.set(el, normalized);
  if (el.dataset) {
    el.dataset.mwiLabTip = "1";
    delete el.dataset.mwiLabStashedTitle;
  }
  el.removeAttribute?.("title");
  const ownerDoc = el.ownerDocument || globalThis.document || null;
  delegateInstances.get(ownerDoc)?.refresh(el);
}

// ---------- 二、结构化房间悬停详情浮窗（零多余构建与 .remove()） ----------

function formatPercent(value) {
  return `${(clamp01(value) * 100).toFixed(1)}%`;
}

function formatDeltaPercent(value, digits = 2) {
  if (!Number.isFinite(value)) return "--";
  return `+${(Math.max(0, finiteNumber(value, 0)) * 100).toFixed(Math.max(0, Math.floor(digits)))}%`;
}

function formatExp(value) {
  const n = Math.max(0, finiteNumber(value, 0));
  return Math.abs(n - Math.round(n)) < 1e-9 ? `${Math.round(n)}` : n.toFixed(1).replace(/\.0$/, "");
}

function formatExpK(value) {
  return `${(Math.max(0, finiteNumber(value, 0)) / 1000).toFixed(1)} K/h`;
}

function formatSecondsText(seconds) {
  if (seconds === Infinity) return "∞";
  return Number.isFinite(seconds) && seconds >= 0 ? `${Math.round(seconds)}s` : "—";
}

function computeDeltaPp(current, next) {
  if (!Number.isFinite(current) || !Number.isFinite(next)) return { text: "—", direction: "" };
  const change = (Math.round(clamp01(next) * 1000) - Math.round(clamp01(current) * 1000)) / 10;
  return {
    text: `${change > 0 ? "+" : ""}${change.toFixed(1)}`,
    direction: change > 0 ? "up" : change < 0 ? "down" : "same"
  };
}

function resolveMonsterName(monsterHrid, initClientData) {
  const hrid = String(monsterHrid || "");
  const tail = hrid.split("/").pop() || "";
  return String(
    LABYRINTH_MONSTER_NAME_ZH_BY_TAIL[tail] ||
      LABYRINTH_MONSTER_NAME_ZH_MAP[hrid] ||
      initClientData?.combatMonsterDetailMap?.[hrid]?.name ||
      tail ||
      "--"
  );
}

function resolveCellEnteredBadge(cell) {
  if (!cell || typeof cell.querySelector !== "function") return "";
  const failNode = cell.querySelector('[class*="LabyrinthPanel_roomFailCount"]');
  const enteredNode = cell.querySelector('[class*="LabyrinthPanel_roomEntered"]');
  if (!failNode && !enteredNode) return "";
  const failText = String(failNode?.textContent || "").trim();
  return failText ? `进入过 · ${failText}` : "进入过";
}

function resolveRoomFromCell(state, cell) {
  if (!state?.characterLabyrinth?.roomData || !cell?.dataset) return null;
  const x = Number(cell.dataset.roomX);
  const y = Number(cell.dataset.roomY);
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null;
  return state.characterLabyrinth.roomData[y]?.[x] || null;
}

export function createRoomPreviewTooltip({
  doc = globalThis.document,
  win = doc?.defaultView || globalThis.window || globalThis,
  stateReader = null,
  skillingSolver = null,
  combatRunner = null,
  combatWorkerPool = null,
  experiencePolicy = null,
  resultsStore = null,
  externalBridge = null,
  getLatestCombatProfileHash = null,
  onStaleCombatPreview = null,
  onCombatHoverUpgradeApplied = null
} = {}) {
  ensureThemeStyle(doc);

  let destroyed = false;
  let hoveredCell = null;
  let renderedSpecKey = null;
  let pointer = null;
  let moveFrame = null;
  let cachedLayout = null;
  let hoverUpgradeTimer = null;
  let hoverUpgradeCell = null;

  const cellBindings = new WeakMap();
  const unsavedSkillingCache = new WeakMap();
  const trackedCells = new Set();

  function cancelMoveFrame() {
    if (moveFrame !== null) {
      win?.cancelAnimationFrame?.(moveFrame);
      moveFrame = null;
    }
  }

  function cancelPendingHoverUpgrade(cancelQueued = true) {
    if (hoverUpgradeTimer !== null) {
      win?.clearTimeout?.(hoverUpgradeTimer);
      hoverUpgradeTimer = null;
    }
    hoverUpgradeCell = null;
    if (cancelQueued) {
      combatWorkerPool?.cancelByTag?.("hover-upgrade");
      combatRunner?.cancelByTag?.("hover-upgrade");
    }
  }

  function pruneDisconnectedCells(excludeCell = null) {
    for (const cell of trackedCells) {
      if (cell === excludeCell) continue;
      if (!cell || cell.isConnected === false) {
        unbindCellPreview(cell);
      }
    }
  }

  function getTooltipEl() {
    return doc?.getElementById?.(PREVIEW_ID) || null;
  }

  function ensureTooltipEl() {
    let el = getTooltipEl();
    if (el) return el;
    el = doc.createElement("div");
    el.id = PREVIEW_ID;
    el.className = PREVIEW_CLS;
    el.addEventListener("mouseleave", hide);
    el.addEventListener("focusout", hide);
    doc.body?.append(el);
    return el;
  }

  function getExperienceTarget(roomKey) {
    if (!roomKey) return undefined;
    const targets = resultsStore?.getExperienceTargets?.();
    const rawKey = String(roomKey);
    const shortKey = rawKey.replace(/^\/skills\//, "");
    const val = targets?.[rawKey] ?? targets?.[shortKey];
    return Number.isFinite(val) ? val : undefined;
  }

  function resolveHourlyExp(data) {
    if (Number.isFinite(data?.experiencePerHour)) return data.experiencePerHour;
    if (
      typeof experiencePolicy?.rate === "function" &&
      Number.isFinite(data?.clearChance) &&
      Number.isFinite(data?.experiencePerRoom)
    ) {
      return experiencePolicy.rate({
        chance: data.clearChance,
        successSeconds: data.expectedSecondsPerClear,
        experience: data.experiencePerRoom
      });
    }
    return undefined;
  }

  function formatSkillingPreviewSpec(data, options = {}) {
    if (!data || typeof data !== "object") return null;
    const forAutomation = Boolean(options.forAutomation);
    const isEnhancing = data.type === "enhancing";
    const hourly = resolveHourlyExp(data);
    const target = getExperienceTarget(data.skillId);
    const hasTarget = Number.isFinite(target);
    const showUpgradeExp = hasTarget && Number.isFinite(hourly) && hourly <= target;

    const summaryRows = [];
    if (Number.isFinite(data.clearChance)) {
      summaryRows.push({
        label: "通关胜率",
        value: formatPercent(data.clearChance),
        emphasis: true,
        chanceTone: CHANCE_TONE_BY_COLOR[getBadgeColor(data.clearChance)] || ""
      });
    }
    if (Number.isFinite(hourly)) {
      summaryRows.push({
        label: t("experiencePerHour"),
        value: formatExpK(hourly),
        emphasis: true,
        experienceTone: hasTarget ? (hourly > target ? "good" : "warn") : ""
      });
    }

    const goalRows = [
      { label: "期望通关时长", value: formatSecondsText(data.expectedSecondsPerClear) },
      hasTarget
        ? { label: "目标经验", value: `${experienceTargetToInput(target)} K/h` }
        : { label: t("experiencePerRoom"), value: formatExp(data.experiencePerRoom) }
    ];

    const sections = [];
    if (summaryRows.length) sections.push({ kind: "summary", rows: summaryRows });
    sections.push({ kind: "goals", rows: goalRows });
    if (hasTarget && Number.isFinite(data.experiencePerRoom)) {
      sections.push({
        kind: "life-yield",
        rows: [{ label: t("experiencePerRoom"), value: formatExp(data.experiencePerRoom) }]
      });
    }

    // 升级收益表（直接组装，零回溯删行）
    const upgradeRows = [];
    const buildUpgradeRow = ({
      label,
      requirement,
      requirementTitle,
      nextChance,
      nextHourly,
      optimalValue = false
    }) => {
      const delta = computeDeltaPp(data.clearChance, nextChance);
      upgradeRows.push({
        label,
        requirement,
        requirementTitle,
        value: Number.isFinite(nextChance) ? formatPercent(nextChance) : optimalValue ? t("alreadyOptimal") : "--",
        deltaText: delta.text,
        deltaDirection: delta.direction,
        upgradeExperience: showUpgradeExp
          ? Number.isFinite(nextHourly) && nextHourly >= 0
            ? formatExpK(nextHourly)
            : "—"
          : null,
        upgradeExperienceTone: showUpgradeExp && Number.isFinite(nextHourly) && nextHourly > target ? "good" : ""
      });
    };

    const nextLevelEst =
      typeof resultsStore?.getNextLevelTime === "function"
        ? resultsStore.getNextLevelTime(data.skillId)
        : computeNextLevelTime({
            skillId: data.skillId,
            targets: resultsStore?.getExperienceTargets?.(),
            state: stateReader?.getGameState?.(),
            initClientData: stateReader?.getInitClientData?.()
          });
    buildUpgradeRow({
      label: t("nextLevelClearChance"),
      requirement: formatNextLevelTime(nextLevelEst?.hours),
      requirementTitle: nextLevelEst
        ? `预计升级耗时：剩余 ${formatExp(nextLevelEst.remaining)} 经验 ÷ 目标 ${formatExpK(nextLevelEst.target)}`
        : "需设置大于 0 的目标经验，并读取有效的角色经验与下一级门槛",
      nextChance: data.nextLevelClearChance,
      nextHourly: data.nextLevelExperiencePerHour
    });

    if (!isEnhancing) {
      const effReq =
        data.efficiencyDeltaForOneLessProgressUnit === null
          ? t("alreadyOptimal")
          : formatDeltaPercent(data.efficiencyDeltaForOneLessProgressUnit, 2);
      buildUpgradeRow({
        label: t("efficiencyTierClearChance"),
        requirement: effReq,
        requirementTitle: `${t("needEfficiencyForOneLessProgress")}：${effReq}`,
        nextChance: data.efficiencyTierClearChance,
        nextHourly: data.efficiencyTierExperiencePerHour,
        optimalValue: true
      });
    }

    const speedReq = formatDeltaPercent(data.speedDeltaForOneMoreAttempt, 2);
    buildUpgradeRow({
      label: t("speedTierClearChance"),
      requirement: speedReq,
      requirementTitle: `${t("needSpeedForOneMoreAction")}：${speedReq}`,
      nextChance: data.speedTierClearChance,
      nextHourly: data.speedTierExperiencePerHour
    });

    if (Number.isFinite(data.nextSkillingSuccessClearChance) && data.nextSkillingSuccessCost !== null) {
      const cost = data.nextSkillingSuccessCost;
      const hasCost = Number.isSafeInteger(cost) && cost > 0;
      buildUpgradeRow({
        label: t("nextSkillingSuccessClearChance"),
        requirement: hasCost ? `${cost} 代币` : "—",
        requirementTitle: hasCost ? `升一档需 ${cost} 迷宫代币` : "",
        nextChance: data.nextSkillingSuccessClearChance,
        nextHourly: data.nextSkillingSuccessExperiencePerHour
      });
    }

    if (Number.isFinite(data.nextSkillingDoubleProgressClearChance) && data.nextSkillingDoubleProgressCost !== null) {
      const cost = data.nextSkillingDoubleProgressCost;
      const hasCost = Number.isSafeInteger(cost) && cost > 0;
      buildUpgradeRow({
        label: t("nextSkillingDoubleProgressClearChance"),
        requirement: hasCost ? `${cost} 代币` : "—",
        requirementTitle: hasCost ? `升一档需 ${cost} 迷宫代币` : "",
        nextChance: data.nextSkillingDoubleProgressClearChance,
        nextHourly: data.nextSkillingDoubleProgressExperiencePerHour
      });
    }

    if (upgradeRows.length) {
      sections.push({
        kind: "upgrades",
        title: "升级收益",
        costColumnTitle: "门槛/花费",
        deltaTitle: "通关胜率变化（百分点）",
        showUpgradeExperience: showUpgradeExp,
        rows: upgradeRows
      });
    }

    const rewardRows = !forAutomation ? data.rewardPreview?.rows || [] : [];
    if (rewardRows.length) {
      sections.push({
        kind: "pairs",
        title: "奖励期望",
        rows: rewardRows.map((r) => ({ label: String(r.label), value: String(r.value ?? "--") }))
      });
    }

    const noteRows = [];
    if (finiteNumber(data.challengeSuccess, 0) > 0) {
      noteRows.push({ label: t("challengeSuccess"), value: formatPercent(data.challengeSuccess) });
    }
    if (finiteNumber(data.challengeDouble, 0) > 0) {
      noteRows.push({ label: t("challengeDouble"), value: formatPercent(data.challengeDouble) });
    }
    if (forAutomation && Number.isFinite(options.roomLevel)) {
      noteRows.push({ label: t("level"), value: `Lv.${Math.max(1, Math.floor(options.roomLevel))}` });
    }
    noteRows.push({ label: t("operation"), value: t("rightClickOpenSimulator") });
    sections.push({ kind: "notes", title: "说明", rows: noteRows });

    return {
      layout: "skilling",
      title: isEnhancing ? "强化试炼" : t("skillingRoomPreview"),
      upgradeExperience: showUpgradeExp,
      sections
    };
  }

  function formatCombatPreviewSpec(data, options = {}) {
    if (!data || typeof data !== "object") return null;
    const forAutomation = Boolean(options.forAutomation);
    const initClientData = stateReader?.getInitClientData?.() || null;
    const monsterHrid = String(data.monsterHrid || "");
    const tail = monsterHrid.split("/").pop() || "";
    const monsterStats = initClientData?.combatMonsterDetailMap?.[monsterHrid]?.combatDetails?.combatStats || null;

    const styleLabel = data.styleLabel || COMBAT_STYLE_ZH[getCombatStyleHrid(monsterStats)] || "--";
    const damageTypeLabel = data.damageTypeLabel || DAMAGE_TYPE_ZH[getDamageTypeHrid(monsterStats)] || "--";
    const weakness = MONSTER_WEAKNESS_ZH[tail] || "";

    const xp = data.combatExperience || null;
    const hourly = Number.isFinite(xp?.experiencePerHour) ? xp.experiencePerHour : resolveHourlyExp(data);
    const roomExp = xp ? xp.experiencePerRoom : data.experiencePerRoom;
    const target = getExperienceTarget(tail);
    const hasTarget = Number.isFinite(target);
    const showUpgradeExp = hasTarget && Number.isFinite(hourly) && hourly <= target;

    const summaryRows = [];
    if (Number.isFinite(data.clearChance)) {
      summaryRows.push({
        label: "通关胜率",
        value: formatPercent(data.clearChance),
        emphasis: true,
        chanceTone: CHANCE_TONE_BY_COLOR[getBadgeColor(data.clearChance)] || ""
      });
    }
    if (Number.isFinite(hourly)) {
      summaryRows.push({
        label: t("experiencePerHour"),
        value: formatExpK(hourly),
        emphasis: true,
        experienceTone: hasTarget ? (hourly > target ? "good" : "warn") : ""
      });
    }

    const metricRows = [
      { label: "预计耗时", value: formatSecondsText(data.expectedSecondsPerClear) },
      hasTarget
        ? { label: "目标经验", value: `${experienceTargetToInput(target)} K/h` }
        : {
            label: t("experiencePerRoom"),
            value: roomExp === null || !Number.isFinite(roomExp) ? "—" : formatExp(roomExp)
          }
    ];
    if (data.failureReason) {
      metricRows.push({
        label: t("failureReason"),
        value: String(data.failureReason),
        tone: "warn",
        className: `${PREVIEW_PREFIX}-failure`
      });
    }
    if (hasTarget && (roomExp === null || Number.isFinite(roomExp))) {
      metricRows.push({
        label: t("experiencePerRoom"),
        value: roomExp === null ? "—" : formatExp(roomExp),
        className: `${PREVIEW_PREFIX}-room-experience`
      });
    }

    const sections = [];
    if (summaryRows.length) sections.push({ kind: "summary", rows: summaryRows });
    sections.push({ kind: "combat-metrics", rows: metricRows });

    const skillExpEntries = Object.entries(xp?.bySkill || {}).filter(
      ([, v]) => Number.isFinite(v?.experiencePerHour) && v.experiencePerHour > 0
    );
    if (skillExpEntries.length >= 2) {
      sections.push({
        kind: "pairs",
        title: "技能经验 · K/h",
        rows: skillExpEntries.map(([k, v]) => ({
          label: COMBAT_SKILL_NAME_ZH[k] || k,
          value: formatExpK(v.experiencePerHour)
        }))
      });
    }

    const statRows = [];
    if (weakness) statRows.push({ label: "弱点", value: weakness, className: `${PREVIEW_PREFIX}-weakness` });
    statRows.push({ label: "战斗风格", value: String(styleLabel) });
    statRows.push({ label: "伤害类型", value: String(damageTypeLabel) });
    sections.push({ kind: "pairs", title: "战斗属性", rows: statRows });

    if (data.upgradeImpact) {
      const upgradeRows = [];
      for (const { key, zh } of COMBAT_STAT_UPGRADES) {
        const impact = data.upgradeImpact[key];
        if (!impact || impact.cost === null) continue;
        const delta = computeDeltaPp(data.clearChance, impact.clearChance);
        upgradeRows.push({
          label: zh,
          requirement: `${impact.cost} 代币`,
          requirementTitle: `升一档需 ${impact.cost} 迷宫代币`,
          value: Number.isFinite(impact.clearChance) ? formatPercent(impact.clearChance) : "—",
          deltaText: delta.text,
          deltaDirection: delta.direction,
          upgradeExperience: showUpgradeExp
            ? Number.isFinite(impact.experiencePerHour) && impact.experiencePerHour >= 0
              ? formatExpK(impact.experiencePerHour)
              : "—"
            : null,
          upgradeExperienceTone:
            showUpgradeExp && Number.isFinite(impact.experiencePerHour) && impact.experiencePerHour > target
              ? "good"
              : ""
        });
      }
      if (upgradeRows.length) {
        sections.push({
          kind: "upgrades",
          title: "升级收益",
          costColumnTitle: "花费",
          deltaTitle: "与当前模拟胜率相差的百分点，结果有抽样波动",
          showUpgradeExperience: showUpgradeExp,
          rows: upgradeRows
        });
      }
    } else if (data.upgradeImpactLoading) {
      sections.push({
        kind: "upgrades-loading",
        title: "升级收益",
        text: "正在按需多核计算升级收益…"
      });
    }

    let rewardRows = !forAutomation ? data.rewardPreview?.rows || [] : [];
    if (!forAutomation && !rewardRows.length) {
      const state = stateReader?.getGameState?.() || null;
      rewardRows = createRoomRewardPreview(state, { roomType: LABYRINTH_COMBAT_ROOM_TYPE })?.rows || [];
    }
    if (rewardRows.length) {
      sections.push({
        kind: "pairs",
        title: "奖励期望",
        rows: rewardRows.map((r) => ({ label: String(r.label), value: String(r.value ?? "--") }))
      });
    }

    const footerRows = [];
    if (forAutomation && Number.isFinite(options.roomLevel)) {
      footerRows.push({ label: t("level"), value: `Lv.${Math.max(1, Math.floor(options.roomLevel))}` });
    }
    footerRows.push({ label: t("operation"), value: t("rightClickOpenSimulator") });
    sections.push({ kind: "footer", rows: footerRows });

    return {
      layout: "combat",
      title: String(data.monsterName || resolveMonsterName(monsterHrid, initClientData)),
      upgradeExperience: showUpgradeExp,
      sections
    };
  }

  function formatTreasurePreviewSpec(data = null) {
    const state = stateReader?.getGameState?.() || null;
    const reward =
      data?.rewardPreview || createRoomRewardPreview(data?.state || state, { roomType: LABYRINTH_TREASURE_ROOM_TYPE });
    return {
      layout: "reward",
      title: String(data?.title || t("treasureRoomPreview")),
      upgradeExperience: false,
      sections: reward?.rows?.length
        ? [
            {
              kind: "plain",
              rows: reward.rows.map((r) => ({ label: String(r.label), value: String(r.value ?? "--") }))
            }
          ]
        : []
    };
  }

  function formatExitPreviewSpec(data = null) {
    const state = data?.state || stateReader?.getGameState?.() || null;
    const rawFloor = data?.floor ?? data?.rewardPreview?.floor ?? state?.characterLabyrinth?.currentFloor;
    const floor = Number.isSafeInteger(Number(rawFloor)) && Number(rawFloor) >= 1 ? Number(rawFloor) : null;
    const reward =
      data?.rewardPreview ||
      createRoomRewardPreview(floor !== null ? { characterLabyrinth: { currentFloor: floor } } : state, {
        roomType: LABYRINTH_DESCEND_ROOM_TYPE
      });
    return {
      layout: "reward",
      title: String(data?.title || (floor !== null ? t("floorRewardPreviewFmt", { floor }) : t("floorExitPreview"))),
      upgradeExperience: false,
      sections: reward?.rows?.length
        ? [
            {
              kind: "plain",
              rows: reward.rows.map((r) => ({ label: String(r.label), value: String(r.value ?? "--") }))
            }
          ]
        : []
    };
  }

  function formatAutomationPreviewSpec(estimate) {
    if (!estimate || estimate.status !== "ready") {
      return {
        layout: "automation",
        title: String(estimate?.roomLabel || t("automationPreview")),
        upgradeExperience: false,
        sections: [{ kind: "plain", rows: [{ label: t("status"), value: String(estimate?.message || t("pending")) }] }]
      };
    }
    const roomLevel = Math.max(1, Math.floor(finiteNumber(estimate.roomLevel, 1)));
    if (estimate.detailPreview) {
      return estimate.detailPreview.type === "combat"
        ? formatCombatPreviewSpec(estimate.detailPreview, { forAutomation: true, roomLevel })
        : formatSkillingPreviewSpec(estimate.detailPreview, { forAutomation: true, roomLevel });
    }
    const rows = [{ label: t("level"), value: `Lv.${roomLevel}` }];
    if (Number.isFinite(estimate.clearChance))
      rows.push({ label: "通关胜率", value: formatPercent(estimate.clearChance) });
    if (Number.isFinite(estimate.expectedSeconds) || estimate.expectedSeconds === Infinity) {
      rows.push({ label: "预计耗时", value: formatSecondsText(estimate.expectedSeconds) });
    }
    if (estimate.isCombat && estimate.failureReason) {
      rows.push({ label: t("failureReason"), value: String(estimate.failureReason), tone: "warn" });
    }
    return {
      layout: "automation",
      title: String(estimate.roomLabel || t("automationPreview")),
      upgradeExperience: false,
      sections: [{ kind: "plain", rows }]
    };
  }

  function createRowEl(row) {
    const rowEl = doc.createElement("div");
    rowEl.className = `${PREVIEW_CLS}__row${row.className ? ` ${row.className}` : ""}`;
    if (row.emphasis) rowEl.dataset.emphasis = "true";
    if (row.tone) rowEl.dataset.tone = row.tone;
    if (row.chanceTone) rowEl.dataset.chanceTone = row.chanceTone;
    if (row.experienceTone) rowEl.dataset.experienceTone = row.experienceTone;

    const lbl = doc.createElement("span");
    lbl.className = `${PREVIEW_CLS}__label`;
    lbl.textContent = String(row.label ?? "");

    const val = doc.createElement("span");
    val.className = `${PREVIEW_CLS}__value`;
    val.textContent = String(row.value ?? "--");

    rowEl.append(lbl, val);
    return rowEl;
  }

  function renderSpecToDom(spec, enteredBadgeText) {
    const tooltip = ensureTooltipEl();
    tooltip.textContent = "";

    if (spec.layout === "skilling" || spec.layout === "combat") {
      tooltip.dataset.layout = spec.layout;
      tooltip.dataset.upgradeExperience = String(Boolean(spec.upgradeExperience));
    } else {
      delete tooltip.dataset.layout;
      delete tooltip.dataset.upgradeExperience;
    }

    const titleNode = doc.createElement("div");
    titleNode.className = `${PREVIEW_CLS}__title`;
    titleNode.textContent = String(spec.title || t("roomPreview"));
    if (enteredBadgeText) {
      const badge = doc.createElement("span");
      badge.className = `${PREVIEW_CLS}__entered-badge`;
      badge.textContent = enteredBadgeText;
      titleNode.append(badge);
    }
    tooltip.append(titleNode);

    if (spec.layout !== "skilling" && spec.layout !== "combat") {
      for (const sec of spec.sections || []) {
        for (const row of sec.rows || []) tooltip.append(createRowEl(row));
      }
      return tooltip;
    }

    const body = doc.createElement("div");
    body.className = `${PREVIEW_PREFIX}-body`;

    for (const sec of spec.sections || []) {
      const sectionEl = doc.createElement("section");
      sectionEl.className = `${PREVIEW_PREFIX}-section`;
      if (sec.title) {
        const h4 = doc.createElement("h4");
        h4.textContent = sec.title;
        sectionEl.append(h4);
      }

      const group = doc.createElement("div");
      if (sec.kind === "summary") {
        group.className = `${PREVIEW_PREFIX}-group ${PREVIEW_PREFIX}-summary`;
        for (const row of sec.rows) group.append(createRowEl(row));
      } else if (sec.kind === "goals") {
        group.className = `${PREVIEW_PREFIX}-group ${PREVIEW_PREFIX}-goals`;
        for (const row of sec.rows) group.append(createRowEl(row));
      } else if (sec.kind === "combat-metrics") {
        group.className = `${PREVIEW_PREFIX}-group ${PREVIEW_PREFIX}-goals ${PREVIEW_PREFIX}-combat-metrics`;
        for (const row of sec.rows) group.append(createRowEl(row));
      } else if (sec.kind === "life-yield") {
        group.className = `${PREVIEW_PREFIX}-group ${PREVIEW_PREFIX}-pairs ${PREVIEW_PREFIX}-yield ${PREVIEW_PREFIX}-life-yield`;
        for (const row of sec.rows) group.append(createRowEl(row));
      } else if (sec.kind === "pairs") {
        group.className = `${PREVIEW_PREFIX}-group ${PREVIEW_PREFIX}-pairs`;
        for (const row of sec.rows) group.append(createRowEl(row));
      } else if (sec.kind === "notes") {
        group.className = `${PREVIEW_PREFIX}-group ${PREVIEW_PREFIX}-notes`;
        for (const row of sec.rows) group.append(createRowEl(row));
      } else if (sec.kind === "footer") {
        group.className = `${PREVIEW_PREFIX}-group ${PREVIEW_PREFIX}-notes ${PREVIEW_PREFIX}-footer`;
        for (const row of sec.rows) group.append(createRowEl(row));
      } else if (sec.kind === "upgrades-loading") {
        group.className = `${PREVIEW_PREFIX}-group ${PREVIEW_PREFIX}-upgrades`;
        const note = doc.createElement("div");
        note.className = `${PREVIEW_PREFIX}-loading`;
        note.textContent = sec.text;
        group.append(note);
      } else if (sec.kind === "upgrades") {
        group.className = `${PREVIEW_PREFIX}-group ${PREVIEW_PREFIX}-upgrades`;
        group.tabIndex = 0;

        const head = doc.createElement("div");
        head.className = `${PREVIEW_PREFIX}-upgrade-head`;
        const cols = [
          ["项目", ""],
          [sec.costColumnTitle || "花费", "升级耗时、属性门槛或代币花费"],
          ["胜率", ""],
          ["百分点", sec.deltaTitle || "通关胜率变化（百分点）"],
          ...(sec.showUpgradeExperience ? [["经验/h", "升级后每小时经验"]] : [])
        ];
        for (const [text, tip] of cols) {
          const span = doc.createElement("span");
          span.textContent = text;
          if (tip) setElementTooltip(span, tip);
          head.append(span);
        }
        group.append(head);

        for (const row of sec.rows) {
          const rowEl = doc.createElement("div");
          rowEl.className = `${PREVIEW_CLS}__row ${PREVIEW_PREFIX}-upgrade`;

          const lbl = doc.createElement("span");
          lbl.className = `${PREVIEW_CLS}__label`;
          lbl.textContent = row.label;

          const req = doc.createElement("span");
          req.className = `${PREVIEW_PREFIX}-requirement`;
          req.textContent = row.requirement || "—";
          if (row.requirementTitle) setElementTooltip(req, row.requirementTitle);

          const val = doc.createElement("span");
          val.className = `${PREVIEW_CLS}__value`;
          val.textContent = row.value;

          const delta = doc.createElement("span");
          delta.className = `${PREVIEW_PREFIX}-delta`;
          delta.textContent = row.deltaText;
          if (row.deltaDirection) delta.dataset.direction = row.deltaDirection;

          rowEl.append(lbl, req, val, delta);
          if (sec.showUpgradeExperience) {
            const exp = doc.createElement("span");
            exp.className = `${PREVIEW_PREFIX}-upgrade-experience`;
            exp.textContent = row.upgradeExperience ?? "—";
            if (row.upgradeExperienceTone) exp.dataset.tone = row.upgradeExperienceTone;
            rowEl.append(exp);
          }
          group.append(rowEl);
        }
      }

      sectionEl.append(group);
      body.append(sectionEl);
    }

    tooltip.append(body);
    return tooltip;
  }

  function positionTooltip(tooltip, x, y, { useCache = false } = {}) {
    const offset = 12;
    const margin = VIEWPORT_MARGIN_PX;
    const vw = Number(win?.innerWidth) || doc.documentElement?.clientWidth || 1280;
    const vh = Number(win?.innerHeight) || doc.documentElement?.clientHeight || 800;

    let width;
    let height;
    const canReuse = Boolean(useCache && cachedLayout && cachedLayout.vw === vw && cachedLayout.vh === vh);
    if (canReuse) {
      width = cachedLayout.width;
      height = cachedLayout.height;
    } else {
      tooltip.style.display = "block";
      tooltip.style.maxHeight = `${Math.max(32, vh - margin * 2)}px`;
      width = tooltip.offsetWidth || 220;
      height = tooltip.offsetHeight || 120;
    }

    const fitsRight = x + offset + width + margin <= vw;
    const fitsLeft = x - offset - width >= margin;
    const left = fitsRight ? x + offset : fitsLeft ? x - width - offset : margin;
    let top = y + offset;

    if (!fitsRight && !fitsLeft) {
      const below = vh - y - offset - margin;
      const above = y - offset - margin;
      const clampedMaxH = Math.max(32, Math.max(below, above));
      if (!canReuse || cachedLayout.maxHeight !== clampedMaxH) {
        tooltip.style.maxHeight = `${clampedMaxH}px`;
        height = tooltip.offsetHeight || height;
      }
      top = below >= above ? y + offset : y - height - offset;
    } else if (top + height + margin > vh) {
      top = Math.max(margin, y - height - offset);
    }

    if (!canReuse) {
      const scrollable =
        tooltip.scrollHeight > tooltip.clientHeight + 1 || tooltip.scrollWidth > tooltip.clientWidth + 1;
      tooltip.dataset.scrollable = String(scrollable);
      if (scrollable) tooltip.setAttribute("tabindex", "0");
      else tooltip.removeAttribute("tabindex");
      cachedLayout = {
        width,
        height,
        scrollable,
        maxHeight: Math.max(32, vh - margin * 2),
        vw,
        vh
      };
    }

    tooltip.style.left = `${Math.max(margin, Math.min(left, vw - width - margin))}px`;
    tooltip.style.top = `${Math.max(margin, Math.min(top, vh - height - margin))}px`;
  }

  function toSpec(raw) {
    if (!raw) return null;
    if (Array.isArray(raw.sections)) return raw;
    if (raw.type === "combat") return formatCombatPreviewSpec(raw);
    if (raw.type === "skilling" || raw.type === "enhancing") return formatSkillingPreviewSpec(raw);
    if (raw.type === "treasure") return formatTreasurePreviewSpec(raw);
    if (raw.type === "exit") return formatExitPreviewSpec(raw);
    if (raw.type === "automation") return formatAutomationPreviewSpec(raw.estimate ?? raw);
    if (raw.type === "reward-only") {
      return {
        layout: "reward",
        title: String(raw.title || t("roomPreview")),
        upgradeExperience: false,
        sections: raw.rewardPreview?.rows?.length
          ? [
              {
                kind: "plain",
                rows: raw.rewardPreview.rows.map((r) => ({ label: String(r.label), value: String(r.value ?? "--") }))
              }
            ]
          : []
      };
    }
    return null;
  }

  function resolveRawPreview(cell, override = null) {
    if (override) return override;
    const binding = cellBindings.get(cell);
    if (binding) {
      const val = typeof binding.source === "function" ? binding.source(cell) : binding.source;
      if (val) return val;
    }
    const state = stateReader?.getGameState?.() || null;
    if (!state || !cell?.dataset) return null;
    const room = resolveRoomFromCell(state, cell);
    if (room?.roomType === LABYRINTH_TREASURE_ROOM_TYPE) return { type: "treasure", state };
    if (room?.roomType === LABYRINTH_DESCEND_ROOM_TYPE) return { type: "exit", state };
    const x = Number(cell.dataset.roomX);
    const y = Number(cell.dataset.roomY);
    if (Number.isInteger(x) && Number.isInteger(y)) {
      const roomKey = `${x},${y}`;
      const saved = resultsStore?.getSavedRoomResult?.(state, roomKey);
      if (saved?.combatPreview) return saved.combatPreview;
      if (saved?.skillingPreview) return saved.skillingPreview;
      if (
        room?.roomType === LABYRINTH_SKILLING_ROOM_TYPE &&
        typeof skillingSolver?.evaluateSkillingRoom === "function"
      ) {
        const initClientData = stateReader?.getInitClientData?.() || null;
        if (initClientData) {
          const skillEntry =
            state.characterSkillMap instanceof Map
              ? state.characterSkillMap.get(room.skillHrid)
              : state.characterSkillMap?.[room.skillHrid];
          const cacheKey = `${roomKey}|${room.skillHrid || ""}|${room.recommendedLevel ?? ""}|${
            skillEntry?.level ?? ""
          }|${state.characterLabyrinth?.currentFloor ?? ""}|${resultsStore?.getRoomResultsRevision?.() ?? ""}`;
          const cached = unsavedSkillingCache.get(cell);
          if (cached && cached.key === cacheKey) return cached.preview;
          const preview = skillingSolver.evaluateSkillingRoom(state, initClientData, room)?.skillingPreview || null;
          unsavedSkillingCache.set(cell, { key: cacheKey, preview });
          return preview;
        }
      }
    }
    return null;
  }

  function maybeRequestCombatHoverUpgrades(cell, raw) {
    if (
      !COMBAT_UPGRADE_ON_HOVER ||
      raw?.type !== "combat" ||
      raw.upgradeImpact !== undefined ||
      raw.upgradeImpactLoading ||
      typeof combatRunner?.evaluateCombatUpgradesOnHover !== "function"
    ) {
      return;
    }
    const state = stateReader?.getGameState?.() || null;
    const initClientData = stateReader?.getInitClientData?.() || null;
    if (!state || !initClientData) return;
    const room = resolveRoomFromCell(state, cell) || {
      roomType: LABYRINTH_COMBAT_ROOM_TYPE,
      monsterHrid: raw.monsterHrid,
      recommendedLevel: positiveNumber(raw.baseCombatLevel ?? raw.roomLevel, 1)
    };
    if (!room?.monsterHrid) return;
    const latestHash = getLatestCombatProfileHash?.(room.monsterHrid) || "";
    if (latestHash && raw.profileHash && raw.profileHash !== latestHash) {
      onStaleCombatPreview?.(raw.roomKey, cell, raw);
      return;
    }
    const upgrades = getCombatUpgradeOptions(resolveUpgradeLevelsWithStorage(state));
    if (!upgrades.some((u) => u.cost !== null)) {
      raw.upgradeImpact = {};
      return;
    }

    if (hoverUpgradeCell === cell && hoverUpgradeTimer !== null) return;
    cancelPendingHoverUpgrade(true);

    const dispatchHoverUpgrade = () => {
      if (destroyed || hoveredCell !== cell || cell.isConnected === false) return;
      if (raw.upgradeImpact !== undefined || raw.upgradeImpactLoading) return;
      if (raw.upgradeRetryAfter && Date.now() < raw.upgradeRetryAfter) return;
      const liveState = stateReader?.getGameState?.() || state;
      const liveInit = stateReader?.getInitClientData?.() || initClientData;
      const checkHash = getLatestCombatProfileHash?.(room.monsterHrid) || "";
      if (checkHash && raw.profileHash && raw.profileHash !== checkHash) {
        onStaleCombatPreview?.(raw.roomKey, cell, raw);
        return;
      }
      raw.upgradeImpactLoading = true;
      renderedSpecKey = null;
      cachedLayout = null;
      if (hoveredCell === cell && pointer) renderCellTooltip(cell, raw);

      const priorTrials = Number(raw.liveCombatBaseline?.trials) || 0;
      void combatRunner
        .evaluateCombatUpgradesOnHover(liveState, liveInit, room, {
          roomKey: raw.roomKey,
          minTrials: priorTrials,
          tag: "hover-upgrade"
        })
        .then((outcome) => {
          raw.upgradeImpactLoading = false;
          if (destroyed) return;
          if (!outcome?.upgradeImpact) {
            raw.upgradeRetryAfter = Date.now() + 3000;
            return;
          }
          const afterHash = getLatestCombatProfileHash?.(room.monsterHrid) || "";
          if (
            (outcome.profileHash && raw.profileHash && outcome.profileHash !== raw.profileHash) ||
            (afterHash && outcome.profileHash && outcome.profileHash !== afterHash)
          ) {
            onStaleCombatPreview?.(raw.roomKey, cell, raw);
            return;
          }
          const base = outcome.baseResult;
          if (base && Number.isFinite(base.clearChance)) {
            raw.clearChance = base.clearChance;
            raw.expectedSecondsPerClear = base.expectedSecondsPerClear;
            raw.experiencePerHour = base.experiencePerHour;
            raw.experiencePerRoom = base.experiencePerRoom;
            raw.combatExperience = base.combatExperience;
            raw.failureReason = String(base.combatMeta?.failureReason || "");
            if (base.combatPreview?.liveCombatBaseline) {
              raw.liveCombatBaseline = base.combatPreview.liveCombatBaseline;
            }
          }
          if (Number.isFinite(outcome.trials) && outcome.trials > 0) {
            raw.upgradeTrials = outcome.trials;
          }
          raw.upgradeImpact = outcome.upgradeImpact;
          delete raw.upgradeRetryAfter;
          if (base && raw.roomKey && !outcome.failedUpgrades?.length) {
            resultsStore?.saveRoomResult?.(stateReader?.getGameState?.() || liveState, raw.roomKey, base, {
              combatPreview: raw
            });
          }
          onCombatHoverUpgradeApplied?.(cell, raw, base, outcome);
          renderedSpecKey = null;
          cachedLayout = null;
          if (hoveredCell === cell && pointer) showForCell(cell, pointer);
        })
        .catch(() => {
          raw.upgradeImpactLoading = false;
          raw.upgradeRetryAfter = Date.now() + 3000;
          if (destroyed) return;
          renderedSpecKey = null;
          cachedLayout = null;
          if (hoveredCell === cell && pointer) renderCellTooltip(cell, raw);
        });
    };

    if (typeof win?.setTimeout === "function") {
      hoverUpgradeCell = cell;
      hoverUpgradeTimer = win.setTimeout(() => {
        hoverUpgradeTimer = null;
        hoverUpgradeCell = null;
        dispatchHoverUpgrade();
      }, HOVER_UPGRADE_DELAY_MS);
    } else {
      dispatchHoverUpgrade();
    }
  }

  function hide() {
    cancelPendingHoverUpgrade(true);
    hoveredCell = null;
    renderedSpecKey = null;
    cachedLayout = null;
    pointer = null;
    cancelMoveFrame();
    if (trackedCells.size > 64) pruneDisconnectedCells();
    const tooltip = getTooltipEl();
    if (!tooltip) return;
    tooltip.style.display = "none";
    tooltip.style.left = "-9999px";
    tooltip.style.top = "-9999px";
    tooltip.textContent = "";
  }

  function renderCellTooltip(cell, previewOverride = null) {
    if (destroyed || !cell || cell.isConnected === false) {
      hide();
      return null;
    }
    const raw = resolveRawPreview(cell, previewOverride);
    if (!raw) {
      hide();
      return null;
    }
    if (hoveredCell && hoveredCell !== cell) {
      cancelPendingHoverUpgrade(true);
    }
    const prevHovered = hoveredCell;
    hoveredCell = cell;
    maybeRequestCombatHoverUpgrades(cell, raw);
    const spec = toSpec(raw);
    if (!spec) {
      hide();
      return null;
    }

    const enteredBadge = resolveCellEnteredBadge(cell);
    const existing = getTooltipEl();
    const scrollTop = prevHovered === cell ? existing?.scrollTop || 0 : 0;
    const specKey = `${enteredBadge}|${JSON.stringify(spec)}`;

    let tooltip = existing;
    if (renderedSpecKey !== specKey || !existing?.childElementCount) {
      tooltip = renderSpecToDom(spec, enteredBadge);
      renderedSpecKey = specKey;
      cachedLayout = null;
    }

    if (pointer) {
      positionTooltip(tooltip, pointer.clientX, pointer.clientY, { useCache: Boolean(cachedLayout) });
    }
    tooltip.scrollTop = scrollTop;
    return tooltip;
  }

  function showForCell(cell, event = null, previewOverride = null) {
    if (destroyed || !cell || cell.isConnected === false) {
      hide();
      return null;
    }
    let clientX = Number(event?.clientX);
    let clientY = Number(event?.clientY);
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY)) {
      const rect = cell.getBoundingClientRect?.();
      clientX = rect ? rect.left + rect.width / 2 : 120;
      clientY = rect ? rect.top + rect.height / 2 : 120;
    }
    pointer = { clientX, clientY };
    return renderCellTooltip(cell, previewOverride);
  }

  function handleCellContextMenu(cell, event) {
    // 保留 Shift+右键 给地图标记快捷菜单
    if (event.shiftKey) return;
    const binding = cellBindings.get(cell);
    const raw = resolveRawPreview(cell);
    const state = stateReader?.getGameState?.() || null;
    const initClientData = stateReader?.getInitClientData?.() || null;
    const liveRoom = resolveRoomFromCell(state, cell);
    const room =
      liveRoom || (typeof binding?.getRoom === "function" ? binding.getRoom(cell) : null) || raw?.room || null;

    const isCombat = liveRoom
      ? liveRoom.roomType === LABYRINTH_COMBAT_ROOM_TYPE && Boolean(liveRoom.monsterHrid)
      : raw?.type === "combat" || (room?.roomType === LABYRINTH_COMBAT_ROOM_TYPE && Boolean(room?.monsterHrid));
    const isSkilling = liveRoom
      ? liveRoom.roomType === LABYRINTH_SKILLING_ROOM_TYPE && Boolean(liveRoom.skillHrid)
      : raw?.type === "skilling" ||
        raw?.type === "enhancing" ||
        (room?.roomType === LABYRINTH_SKILLING_ROOM_TYPE && Boolean(room?.skillHrid));

    if (!isCombat && !isSkilling) return;
    event.preventDefault();
    event.stopPropagation();

    const targetRoom =
      room ||
      (isCombat
        ? {
            roomType: LABYRINTH_COMBAT_ROOM_TYPE,
            monsterHrid: raw.monsterHrid,
            recommendedLevel: positiveNumber(raw.baseCombatLevel ?? raw.roomLevel, 1)
          }
        : {
            roomType: LABYRINTH_SKILLING_ROOM_TYPE,
            skillHrid: raw.skillHrid || (raw.skillId ? `/skills/${raw.skillId}` : ""),
            recommendedLevel: positiveNumber(raw.roomLevel, 1)
          });

    const opener =
      typeof externalBridge?.openRoomInOptimizer === "function"
        ? externalBridge.openRoomInOptimizer
        : openRoomInOptimizer;
    opener(
      { room: targetRoom, state, initClientData, skipped: Boolean(raw?.skipped) },
      {
        getGameState: () => stateReader?.getGameState?.() || null,
        getInitClientData: () => stateReader?.getInitClientData?.() || null,
        hostNetwork: externalBridge?.hostNetwork || null,
        win
      }
    );
  }

  function bindCellPreview(cell, source, options = {}) {
    if (!cell) return;
    const existing = cellBindings.get(cell);
    if (existing) {
      const sourceChanged = existing.source !== source;
      existing.source = source;
      if (options.getRoom !== undefined) existing.getRoom = options.getRoom;
      if (sourceChanged && hoveredCell === cell && pointer) {
        renderedSpecKey = null;
        cachedLayout = null;
        renderCellTooltip(cell);
      }
      return;
    }

    if (trackedCells.size >= 32) {
      pruneDisconnectedCells(cell);
    }

    const onMouseEnter = (event) => {
      hide();
      if (!destroyed && cell.isConnected) showForCell(cell, event);
    };
    const onMouseMove = (event) => {
      if (hoveredCell !== cell) return;
      pointer = { clientX: event.clientX, clientY: event.clientY };
      if (moveFrame !== null) return;
      const moveOnly = () => {
        if (destroyed || hoveredCell !== cell || !pointer) return;
        const tooltip = getTooltipEl();
        if (tooltip && tooltip.style.display === "block" && cachedLayout) {
          positionTooltip(tooltip, pointer.clientX, pointer.clientY, { useCache: true });
        } else {
          showForCell(cell, pointer);
        }
      };
      if (typeof win?.requestAnimationFrame === "function") {
        moveFrame = win.requestAnimationFrame(() => {
          moveFrame = null;
          moveOnly();
        });
      } else {
        moveOnly();
      }
    };
    const onMouseLeave = () => {
      if (hoveredCell === cell) hide();
    };
    const onContextMenu = (event) => handleCellContextMenu(cell, event);

    cell.addEventListener("mouseenter", onMouseEnter);
    cell.addEventListener("mousemove", onMouseMove);
    cell.addEventListener("mouseleave", onMouseLeave);
    cell.addEventListener("contextmenu", onContextMenu);

    cellBindings.set(cell, {
      source,
      getRoom: options.getRoom || null,
      handlers: { onMouseEnter, onMouseMove, onMouseLeave, onContextMenu }
    });
    trackedCells.add(cell);
  }

  function unbindCellPreview(cell) {
    if (!cell) return;
    const existing = cellBindings.get(cell);
    if (!existing) {
      trackedCells.delete(cell);
      return;
    }
    const { onMouseEnter, onMouseMove, onMouseLeave, onContextMenu } = existing.handlers;
    cell.removeEventListener("mouseenter", onMouseEnter);
    cell.removeEventListener("mousemove", onMouseMove);
    cell.removeEventListener("mouseleave", onMouseLeave);
    cell.removeEventListener("contextmenu", onContextMenu);
    cellBindings.delete(cell);
    unsavedSkillingCache.delete(cell);
    trackedCells.delete(cell);
    if (hoveredCell === cell) hide();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    hide();
    for (const cell of [...trackedCells]) unbindCellPreview(cell);
    trackedCells.clear();
    const tooltip = getTooltipEl();
    if (tooltip) {
      tooltip.removeEventListener("mouseleave", hide);
      tooltip.removeEventListener("focusout", hide);
      tooltip.remove();
    }
  }

  return Object.freeze({
    showForCell,
    hide,
    formatSkillingPreviewSpec,
    formatCombatPreviewSpec,
    formatTreasurePreviewSpec,
    formatExitPreviewSpec,
    formatAutomationPreviewSpec,
    bindCellPreview,
    unbindCellPreview,
    destroy
  });
}
