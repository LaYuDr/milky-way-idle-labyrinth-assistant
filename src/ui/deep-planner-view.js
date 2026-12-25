// 收益规划详情面板视图（纯 ESM）：
// - 接入 src/planner/worker-host.js 与 src/planner/route-plan.js；
// - 删除独立 <style>、重复 setTip（直接复用 setElementTooltip）与无 UI 入口的 value-table:v1 读取；
// - 保留 3 档斗篷偏好切换（省篷冲层/均衡/贪箱）、多档预设对比表点击切换地图预览、队列分段与已知宝箱边际账本。

import { positiveNumber, skillHridToSkillId, toPascalCase } from "../core/utils.js";
import { getAutomationCombatBaseLevel, getAutomationCombatCrateLevelBonus } from "../features/automation-solver.js";
import {
  getCrateBuffs,
  getLabyrinthCrateSelection,
  getSkillLevel,
  getSkillingBuffMetrics
} from "../game/character-snapshot.js";
import {
  PRICING_MODE,
  SHROUD_PREFERENCES,
  adaptGainResult,
  normalizeShroudPreference,
  shouldReplaceGainPlan
} from "../planner/route-plan.js";
import { COMBAT_ROOMS, SKILL_ROOMS } from "../planner/rules.js";
import { createDeepPlannerHost } from "../planner/worker-host.js";
import { setElementTooltip } from "./tooltip.js";

const SHROUD_PREF_KEY = "mwi-labyrinth:deep-planner:shroud-pref:v1";

const PREF_DESCRIPTIONS = Object.freeze({
  save: "抬高斗篷价值，优先保篷进下层",
  balanced: "默认斗篷与宝箱收益平衡",
  greedy: "压低斗篷价值，预算内尽量多拿宝箱"
});

function formatDurationShort(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  if (seconds < 90) return `${Math.round(seconds)}s`;
  const mins = seconds / 60;
  return mins >= 10 ? `${Math.round(mins)}m` : `${mins.toFixed(1)}m`;
}

function parseDomTreasureCount(doc, grid) {
  const scope = grid?.closest?.('[class*="LabyrinthPanel_activeRun"]')?.parentElement || doc;
  const text = scope?.textContent || "";
  const match =
    text.match(/宝箱\s*[:：]?\s*(\d+)\s*\/\s*(\d+)/) || text.match(/Treasures?\s*[:：]?\s*(\d+)\s*\/\s*(\d+)/i);
  if (!match) return null;
  const remaining = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isInteger(remaining) || !Number.isInteger(total) || remaining < 0 || total < 0 || remaining > total) {
    return null;
  }
  return { remaining, total };
}

function readSkipContext(state, initClientData = null) {
  if (!state) return null;
  const setting = state.characterSetting || {};
  const teaCrateHrid = String(getLabyrinthCrateSelection(state)?.teaCrateItemHrid || "");
  const combatBase = getAutomationCombatBaseLevel(state);
  const combatBonus = initClientData ? getAutomationCombatCrateLevelBonus(state, initClientData) : 0;
  const combatEff = Math.max(0, Math.floor(combatBase + combatBonus));

  const effectiveLevels = {};
  const skipThresholds = {};
  let found = 0;

  for (const room of SKILL_ROOMS) {
    const base = positiveNumber(getSkillLevel(state.characterSkillMap, room.skillHrid), 0);
    const crateBonus =
      initClientData && teaCrateHrid
        ? getSkillingBuffMetrics(skillHridToSkillId(room.skillHrid), getCrateBuffs(initClientData, teaCrateHrid))
            .skillLevelBonus
        : 0;
    const eff = Math.max(0, base + crateBonus);
    const settingKey = `labyrinthSkip${toPascalCase(room.key)}`;
    const thr = Object.hasOwn(setting, settingKey) ? Number(setting[settingKey]) : NaN;
    if (Number.isFinite(eff) && eff > 0 && Number.isFinite(thr)) {
      effectiveLevels[room.key] = eff;
      skipThresholds[room.key] = Math.floor(thr);
      found += 1;
    }
  }

  for (const room of COMBAT_ROOMS) {
    const settingKey = `labyrinthSkip${toPascalCase(room.key)}`;
    const thr = Object.hasOwn(setting, settingKey) ? Number(setting[settingKey]) : NaN;
    if (combatEff > 0 && Number.isFinite(thr)) {
      effectiveLevels[room.key] = combatEff;
      skipThresholds[room.key] = Math.floor(thr);
      found += 1;
    }
  }

  return found > 0 ? { effectiveLevels, skipThresholds } : null;
}

function buildSnapshot(doc, map, state, options = {}) {
  const size = map.size;
  const lab = state?.characterLabyrinth;
  const floor = Number.isInteger(map.floor) && map.floor > 0 ? map.floor : Number(lab?.currentFloor) || 1;
  const stateRows =
    Array.isArray(lab?.roomData) &&
    lab.roomData.length === size &&
    lab.roomData.every((r) => Array.isArray(r) && r.length === size)
      ? lab.roomData
      : null;

  const domTreasure = parseDomTreasureCount(doc, map.grid);
  const stateTotal = Number.isInteger(lab?.totalTreasureRooms) ? lab.totalTreasureRooms : null;
  const stateRem = Number.isInteger(lab?.remainingTreasureRooms) ? lab.remainingTreasureRooms : null;
  const treasureMismatch =
    Boolean(domTreasure) &&
    stateTotal !== null &&
    stateRem !== null &&
    (domTreasure.total !== stateTotal || domTreasure.remaining !== stateRem);

  const treasureTotal = domTreasure ? domTreasure.total : (stateTotal ?? Math.min(floor, 6));
  const treasureRemaining = domTreasure ? domTreasure.remaining : (stateRem ?? treasureTotal);
  const skipContext = options.skipContext ?? readSkipContext(state, options.initClientData || null);
  const roomEvaluations = options.roomEvaluations ?? null;

  const roomEvalById = {};
  let missingWinRateCount = 0;

  const roomData = Array.from({ length: size }, (_, y) =>
    Array.from({ length: size }, (_, x) => {
      const id = y * size + x;
      const cell = map.cells[id];
      if (id === 0) {
        return {
          x,
          y,
          id,
          roomType: "/labyrinth_room_types/start",
          isCleared: true,
          revealed: true,
          entryCount: 0,
          failCount: 0
        };
      }
      if (id === size * size - 1) {
        return {
          x,
          y,
          id,
          roomType: "/labyrinth_room_types/descend",
          isCleared: Boolean(cell.visited),
          revealed: true,
          entryCount: cell.entered ? 1 : 0,
          failCount: 0
        };
      }
      if (!cell.revealed) return {};
      if (cell.type === "treasure") {
        return {
          x,
          y,
          id,
          roomType: "/labyrinth_room_types/treasure",
          isCleared: Boolean(cell.visited),
          revealed: true,
          entryCount: cell.entered ? 1 : 0,
          failCount: 0
        };
      }

      const stateCell = stateRows ? stateRows[y][x] : null;
      const lvMatch = String(cell.label || "").match(/(\d+)/);
      const recLv = lvMatch ? Number(lvMatch[1]) : Number(stateCell?.recommendedLevel) || floor * 20 + 10;
      const roomType =
        stateCell?.roomType === "/labyrinth_room_types/combat" ||
        stateCell?.roomType === "/labyrinth_room_types/skilling"
          ? stateCell.roomType
          : "/labyrinth_room_types/skilling";

      const coordKey = `${x},${y}`;
      const cached =
        roomEvaluations instanceof Map
          ? (roomEvaluations.get(coordKey) ?? roomEvaluations.get(id) ?? null)
          : (roomEvaluations?.[coordKey] ?? roomEvaluations?.[id] ?? null);
      if (cached && Number.isFinite(cached.p)) {
        const wouldSkip = cell.passable === false;
        roomEvalById[id] = {
          winRate: cached.p,
          avgClearSeconds: Number.isFinite(cached.t_s) ? cached.t_s : 55,
          avgFailSeconds: Number.isFinite(cached.t_f) ? cached.t_f : 120,
          shroudRate: cached.σ,
          queueable: !wouldSkip,
          wouldSkip,
          fromCalculator: true
        };
      } else if (!cell.visited && cell.passable !== false) {
        missingWinRateCount += 1;
      }

      return {
        x,
        y,
        id,
        roomType,
        ...(stateCell?.skillHrid ? { skillHrid: stateCell.skillHrid } : {}),
        ...(stateCell?.monsterHrid ? { monsterHrid: stateCell.monsterHrid } : {}),
        recommendedLevel: recLv,
        isCleared: Boolean(cell.visited),
        revealed: true,
        passable: cell.passable,
        entryCount: Number(stateCell?.entryCount) || (cell.entered ? 1 : 0),
        failCount: Number(stateCell?.failCount) || 0
      };
    })
  );

  const queue = Array.isArray(map.queue) ? [...map.queue] : [];
  const remainingBeacons = Number.isInteger(map.beaconAdvice?.remaining)
    ? map.beaconAdvice.remaining
    : Number.isInteger(lab?.beaconCount)
      ? lab.beaconCount
      : 0;
  const maxBeacons =
    Number.isInteger(options.maxBeacons) && options.maxBeacons >= 0 ? options.maxBeacons : remainingBeacons;

  const obs = {
    isActive: true,
    currentFloor: floor,
    size,
    treasureTotal,
    treasureRemaining,
    torchItemHrid: lab?.torchItemHrid || "/items/expert_torch",
    torchCount: Number.isInteger(lab?.torchCount) ? lab.torchCount : 40,
    shroudItemHrid: lab?.shroudItemHrid || "/items/expert_shroud",
    shroudCount: Number.isInteger(map.shroudCount)
      ? map.shroudCount
      : Number.isInteger(lab?.shroudCount)
        ? lab.shroudCount
        : 0,
    beaconItemHrid: map.beaconAdvice?.item || lab?.beaconItemHrid || "/items/expert_beacon",
    beaconCount: remainingBeacons,
    queue,
    roomData
  };

  const factsQueueSig = JSON.stringify([
    map.floorKey,
    floor,
    size,
    treasureTotal,
    treasureRemaining,
    obs.torchCount,
    obs.shroudCount,
    obs.beaconCount,
    maxBeacons,
    obs.shroudItemHrid,
    obs.beaconItemHrid,
    options.shroudPreference || "balanced",
    skipContext,
    queue,
    map.cells.map((c) => [c.type, c.revealed, c.visited, c.passable, c.label])
  ]);

  const evalSig = Object.keys(roomEvalById)
    .sort((a, b) => Number(a) - Number(b))
    .map((id) => {
      const e = roomEvalById[id];
      return [id, Math.round(e.winRate * 10000), Math.round(e.avgClearSeconds), e.wouldSkip ? 1 : 0];
    });

  return {
    obs,
    obsHash: JSON.stringify([factsQueueSig, evalSig]),
    factsQueueSig,
    skipContext,
    roomEvalById,
    maxBeacons,
    treasureMismatch,
    needsRoomCalculation: missingWinRateCount > 0
  };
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

export function createDeepPlannerView({
  doc = globalThis.document,
  win = doc?.defaultView || globalThis.window || globalThis,
  storage = null,
  plannerHost = null,
  onPlanChange = null
} = {}) {
  const store = resolveGlobalStorage(win, storage);
  const ownsHost = !plannerHost;
  const host = plannerHost || createDeepPlannerHost({ window: win });

  let shroudPreference = "balanced";
  try {
    shroudPreference = normalizeShroudPreference(store?.getItem?.(SHROUD_PREF_KEY));
  } catch {
    /* 存储受限时保持均衡档 */
  }

  const panel = doc.createElement("section");
  panel.id = "mwi-labyrinth-deep-panel";
  panel.className = "mwi-lab-deep-panel";
  panel.setAttribute("aria-label", "收益规划详情");
  panel.hidden = true;

  // 3 档斗篷偏好切换（省篷冲层 / 均衡 / 贪箱）
  const prefGroup = doc.createElement("div");
  prefGroup.className = "mwi-lab-deep-pref";
  prefGroup.setAttribute("role", "radiogroup");
  prefGroup.setAttribute("aria-label", "斗篷策略倾向");

  const prefButtons = new Map();
  for (const id of ["save", "balanced", "greedy"]) {
    const pref = SHROUD_PREFERENCES[id];
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "mwi-lab-deep-pref-btn";
    btn.dataset.pref = id;
    btn.setAttribute("role", "radio");
    btn.textContent = pref.label;
    setElementTooltip(btn, PREF_DESCRIPTIONS[id]);
    btn.addEventListener("click", () => {
      if (shroudPreference === id) return;
      shroudPreference = id;
      try {
        store?.setItem?.(SHROUD_PREF_KEY, shroudPreference);
      } catch {
        /* 忽略存储异常 */
      }
      syncPrefButtons();
      triggerPlan(true);
    });
    prefButtons.set(id, btn);
    prefGroup.append(btn);
  }

  function syncPrefButtons() {
    for (const [id, btn] of prefButtons.entries()) {
      btn.setAttribute("aria-checked", String(id === shroudPreference));
    }
  }
  syncPrefButtons();

  const warnBox = doc.createElement("p");
  warnBox.className = "mwi-lab-deep-warn";
  warnBox.hidden = true;

  const unknownBox = doc.createElement("div");
  unknownBox.className = "mwi-lab-deep-unknown";
  unknownBox.hidden = true;
  const unknownMain = doc.createElement("span");
  unknownMain.className = "mwi-lab-deep-unknown-main";
  const unknownSub = doc.createElement("span");
  unknownSub.className = "mwi-lab-deep-unknown-sub";
  unknownBox.append(unknownMain, unknownSub);

  const table = doc.createElement("table");
  table.className = "mwi-lab-deep-table";
  const thead = doc.createElement("thead");
  const headRow = doc.createElement("tr");
  for (const heading of ["方案", "价值", "宝", "篷", "耗时"]) {
    const th = doc.createElement("th");
    th.textContent = heading;
    headRow.append(th);
  }
  thead.append(headRow);
  const tbody = doc.createElement("tbody");
  table.append(thead, tbody);

  const segmentsBox = doc.createElement("div");
  segmentsBox.className = "mwi-lab-deep-segments";
  segmentsBox.hidden = true;

  const ledgerBox = doc.createElement("div");
  ledgerBox.className = "mwi-lab-deep-ledger";
  ledgerBox.hidden = true;

  panel.append(prefGroup, warnBox, unknownBox, table, segmentsBox, ledgerBox);

  let active = false;
  let currentMap = null;
  let currentState = null;
  let currentOptions = {};
  let lastObsHash = null;
  let lastFactsQueueSig = null;
  let committedPlan = null;
  let selectedPlanId = null;

  function resolveActiveViewPlan(basePlan) {
    if (!basePlan) return null;
    const presets = Array.isArray(basePlan.plans) ? basePlan.plans : [];
    const chosen =
      (selectedPlanId && presets.find((p) => p.id === selectedPlanId && p.reachable)) ||
      presets.find((p) => p.id === basePlan.defaultPlanId && p.reachable) ||
      presets.find((p) => p.reachable) ||
      null;
    if (!chosen) return basePlan;
    selectedPlanId = chosen.id;
    const size = currentMap?.size || 8;
    const steps = (chosen.orderedSteps || []).map((s) => ({ ...s, certainty: "known", known: true }));
    const first = steps[0] || null;
    const next =
      chosen.id === basePlan.defaultPlanId && basePlan.next
        ? basePlan.next
        : first
          ? {
              type: first.action === "shroud" ? "shroud" : "enter",
              id: first.id,
              label:
                first.action === "shroud"
                  ? `斗篷 (${first.id % size},${Math.floor(first.id / size)})`
                  : `进入 (${first.id % size},${Math.floor(first.id / size)})`
            }
          : basePlan.next;
    return {
      ...basePlan,
      steps,
      next,
      activePlanId: chosen.id,
      torchSafety: chosen.torchSafety || basePlan.torchSafety,
      segments: {
        queueCap: basePlan.segments?.queueCap || 7,
        firstBatchEnd: chosen.firstBatchEnd ?? 0,
        ranges: chosen.segments || []
      }
    };
  }

  function renderPanel(basePlan) {
    if (!active || !basePlan) return;
    const viewPlan = resolveActiveViewPlan(basePlan);
    panel.dataset.stage = basePlan.stage || "coarse";
    syncPrefButtons();

    const warns = [];
    const diag = basePlan.exitDiagnostic;
    if (diag?.status === "shroud_shortage") warns.push(`缺 ${diag.deficit} 篷（需 ${diag.minShroudsToExit}）`);
    const torch = viewPlan?.torchSafety;
    if (torch && torch.insufficient) warns.push(`火把紧 ${torch.expectedTorches.toFixed(1)}/${torch.torchCount}`);
    const lowWhites = Array.isArray(basePlan.lowWinWhiteRooms) ? basePlan.lowWinWhiteRooms : [];
    if (lowWhites.length > 0) {
      const preview = lowWhites
        .slice(0, 2)
        .map((r) => `(${r.x},${r.y}) ${Math.round(r.winRate * 100)}%`)
        .join(" ");
      warns.push(`低胜白房 ${preview}`);
    }
    warnBox.textContent = warns.join(" · ");
    warnBox.hidden = warns.length === 0;

    const u = basePlan.unknownStats;
    if (u) {
      unknownBox.hidden = false;
      if (u.unknownCount > 0) {
        unknownMain.textContent = `未知通过 ${Math.round(u.passableProb * 100)}%`;
        unknownSub.textContent = `隐宝 ${u.hiddenTreasures}/${u.unknownCount}`;
        const rows = [
          ["新房白字", `${(u.challengePassableProb * 100).toFixed(1)}%`],
          ["隐藏宝箱", `${u.hiddenTreasures}/${u.unknownCount}`]
        ];
        if (u.singleBeaconExpected?.maxRevealCount > 0) {
          const sb = u.singleBeaconExpected;
          rows.push([
            `满覆单灯(+${sb.maxRevealCount})`,
            `${sb.expectedTreasures.toFixed(1)}宝 + ${sb.expectedWhiteRooms.toFixed(1)}白`
          ]);
        }
        const notes = [];
        if (u.passableRoomTypes?.length > 0) {
          notes.push(
            `白字：${u.passableRoomTypes.map((t) => `${t.zh}${Math.round(t.passableRate * 100)}%`).join(" · ")}`
          );
        } else if (u.skipContextKnown) {
          notes.push("20 房型均红字（仅宝箱可过）");
        }
        if (Array.isArray(u.calibrations) && u.calibrations.length > 0) {
          notes.push(`已实测校准 ${u.calibrations.length} 项`);
        }
        setElementTooltip(unknownBox, {
          title: "未知格",
          badge: `${Math.round(u.passableProb * 100)}% 可过`,
          tone: u.passableProb >= 0.5 ? "good" : "warn",
          rows,
          note: notes.join("\n")
        });
      } else {
        unknownMain.textContent = "全图已明";
        unknownSub.textContent = `剩宝 ${u.visibleUnclaimedTreasures}`;
        setElementTooltip(unknownBox, {
          title: "全图已明",
          rows: [["本层白字率", `${Math.round(u.challengePassableProb * 100)}%`]]
        });
      }
    } else {
      unknownBox.hidden = true;
    }

    tbody.textContent = "";
    for (const row of basePlan.comparison || []) {
      const tr = doc.createElement("tr");
      const isSelected = row.id === selectedPlanId;
      tr.dataset.planId = row.id;
      tr.dataset.reachable = String(Boolean(row.reachable));
      if (isSelected) tr.dataset.selected = "true";
      if (row.id === "recommended") tr.dataset.rec = "true";
      if (row.reachable) {
        tr.dataset.clickable = "true";
        tr.addEventListener("click", () => {
          if (selectedPlanId === row.id) return;
          selectedPlanId = row.id;
          const nextView = resolveActiveViewPlan(committedPlan);
          renderPanel(committedPlan);
          onPlanChange?.(nextView);
        });
      }

      const planRows = [];
      if (row.reachable) {
        if (row.revealUnknownCount > 0) {
          planRows.push(["顺路揭格", `${row.revealUnknownCount} 格 (+${(row.opportunityValue || 0).toFixed(1)})`]);
        }
        if (row.torchSafety) {
          const safeTone =
            row.torchSafety.status === "safe" ? "good" : row.torchSafety.status === "warn" ? "warn" : "danger";
          planRows.push([
            "火把",
            `${row.torchSafety.expectedTorches.toFixed(1)}/${row.torchSafety.torchCount} (${Math.round(row.torchSafety.safeProb * 100)}%)`,
            safeTone
          ]);
        }
      }
      setElementTooltip(tr, {
        title: row.label,
        badge: row.reachable ? `价值 ${row.expectedValue.toFixed(1)}` : "不可达",
        tone: row.reachable ? (row.torchSafety?.insufficient ? "warn" : "good") : "danger",
        rows: planRows,
        note: row.note || ""
      });

      const treasText = !row.reachable
        ? "—"
        : Math.abs(row.expectedTreasures - Math.round(row.expectedTreasures)) < 0.05
          ? String(Math.round(row.expectedTreasures))
          : row.expectedTreasures.toFixed(1);
      const shroudText = row.reachable ? String(Math.round(row.expectedShrouds)) : row.note || "—";
      const timeText = row.reachable ? (row.exitProb > 0 ? formatDurationShort(row.expectedSeconds) : "未达") : "—";

      for (const text of [
        row.label,
        row.reachable ? row.expectedValue.toFixed(1) : "—",
        treasText,
        shroudText,
        timeText
      ]) {
        const td = doc.createElement("td");
        td.textContent = text;
        tr.append(td);
      }
      tbody.append(tr);
    }

    // 队列分段展示（按原生队列上限拆分，不折叠直接展示）
    const seg = viewPlan?.segments;
    const ranges = Array.isArray(seg?.ranges) ? seg.ranges : [];
    if (ranges.length > 0) {
      segmentsBox.hidden = false;
      const rangeText = ranges.map((r) => (r.start === r.end ? `${r.start}` : `${r.start}-${r.end}`)).join(" · ");
      const batchNote = seg.firstBatchEnd > 0 ? `首批连排 ${seg.firstBatchEnd} 格` : "需先用斗篷";
      segmentsBox.innerHTML = `<span>分段(${seg.queueCap || 7}) <b>${rangeText}</b></span><span>${batchNote}</span>`;
    } else {
      segmentsBox.hidden = true;
    }

    // 已知宝箱边际账本
    const ledger = Array.isArray(basePlan.treasureLedger) ? basePlan.treasureLedger : [];
    if (ledger.length > 0) {
      ledgerBox.hidden = false;
      ledgerBox.textContent = "";
      for (const item of ledger) {
        const line = doc.createElement("div");
        line.className = "mwi-lab-deep-ledger-item";
        line.dataset.included = String(Boolean(item.included));
        const coord = doc.createElement("span");
        coord.className = "mwi-lab-deep-ledger-coord";
        coord.textContent = `${item.included ? "✓" : "·"} (${item.x},${item.y})`;
        const reason = doc.createElement("span");
        reason.className = "mwi-lab-deep-ledger-reason";
        reason.textContent = item.included
          ? item.extraShrouds === 0
            ? "+0篷"
            : `+${item.extraShrouds}篷 +${Math.max(0, item.marginalNet).toFixed(1)}`
          : Number.isFinite(item.marginalNet)
            ? `+${item.extraShrouds}篷 ${item.marginalNet.toFixed(1)}`
            : "不可达";
        setElementTooltip(line, {
          title: `宝箱 (${item.x},${item.y})`,
          badge: item.included ? "纳入" : "跳过",
          tone: item.included ? "good" : "warn",
          note: item.reason
        });
        line.append(coord, reason);
        ledgerBox.append(line);
      }
    } else {
      ledgerBox.hidden = true;
    }

    currentOptions.onLayoutChange?.();
  }

  function triggerPlan(force = false) {
    if (!active || !currentMap) return;
    const roomEvaluations =
      currentOptions.roomEvaluations ??
      currentOptions.resultsStore?.getRoomEvaluations?.(currentMap.floorKey) ??
      currentOptions.calculator?.getRoomEvaluations?.(currentMap.floorKey) ??
      null;
    const snap = buildSnapshot(doc, currentMap, currentState, {
      maxBeacons: currentOptions.maxBeacons,
      roomEvaluations,
      initClientData: currentOptions.initClientData || null,
      skipContext: currentOptions.skipContext ?? null,
      shroudPreference
    });

    if (snap.treasureMismatch) {
      host.cancel();
      committedPlan = null;
      selectedPlanId = null;
      warnBox.textContent = "宝箱计数不同步";
      warnBox.hidden = false;
      unknownBox.hidden = true;
      segmentsBox.hidden = true;
      ledgerBox.hidden = true;
      tbody.textContent = "";
      onPlanChange?.(null, { paused: true, message: "已暂停" });
      currentOptions.onLayoutChange?.();
      return;
    }

    const factsOrQueueChanged = snap.factsQueueSig !== lastFactsQueueSig;
    if (!force && !factsOrQueueChanged && snap.obsHash === lastObsHash && committedPlan) {
      onPlanChange?.(resolveActiveViewPlan(committedPlan));
      return;
    }
    lastObsHash = snap.obsHash;
    if (factsOrQueueChanged) {
      lastFactsQueueSig = snap.factsQueueSig;
      committedPlan = null;
      selectedPlanId = null;
    }

    panel.dataset.stage = "pending";
    if (!committedPlan) onPlanChange?.(null, { pending: true });

    const queueCap = Number(currentState?.characterLabyrinth?.maxQueueLength) || 7;
    host.plan(
      {
        obs: snap.obs,
        skipContext: snap.skipContext,
        roomEvalById: snap.roomEvalById,
        shroudPreference,
        strictRedRule: true,
        knownOnly: true,
        maxBeacons: snap.maxBeacons,
        queueCap,
        needsRoomCalculation: snap.needsRoomCalculation,
        pricing: {
          mode: PRICING_MODE.TOKEN_EQUIVALENT,
          shroudPreference,
          lambdaTime: 0
        }
      },
      {
        onResult(result) {
          if (!active) return;
          const candidatePlan = adaptGainResult(result, {
            size: currentMap?.size || result.size,
            queueCap
          });
          if (shouldReplaceGainPlan(committedPlan, candidatePlan, { factsOrQueueChanged })) {
            committedPlan = candidatePlan;
          }
          const viewPlan = resolveActiveViewPlan(committedPlan);
          renderPanel(committedPlan);
          onPlanChange?.(viewPlan);
        },
        onError(err) {
          if (!active) return;
          warnBox.textContent = `规划失败：${err?.message || err}`;
          warnBox.hidden = false;
          currentOptions.onLayoutChange?.();
        }
      }
    );
  }

  function update(map, state = null, options = {}) {
    if (!map) {
      hide();
      return;
    }
    const wasActive = active;
    active = true;
    currentMap = map;
    currentState = state;
    currentOptions = options || {};
    if (!wasActive) host.setPanelActive(true);
    panel.hidden = false;
    triggerPlan(Boolean(options?.force || !wasActive));
  }

  function hide() {
    active = false;
    lastObsHash = null;
    lastFactsQueueSig = null;
    committedPlan = null;
    selectedPlanId = null;
    delete panel.dataset.stage;
    host.setPanelActive(false);
    panel.hidden = true;
    warnBox.hidden = true;
    unknownBox.hidden = true;
    segmentsBox.hidden = true;
    ledgerBox.hidden = true;
  }

  function destroy() {
    hide();
    if (ownsHost) host.destroy();
    panel.remove();
  }

  return Object.freeze({
    element: panel,
    update,
    hide,
    destroy
  });
}
