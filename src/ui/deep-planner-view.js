// Flat Gain Strategy panel content (shroud preference, unknown passability & yield, clickable multi-plan comparison,
// torch safety & stop-loss diagnostics, treasure marginal ledger, queue segment, concurrency toggle).
// Map markers and strategy controls live exclusively in planner-view.js (single RoutePlan renderer).
(function (root) {
  "use strict";

  const STORAGE_PREFIX = "mwi-labyrinth:deep-planner:";
  const CHAR_SUFFIX = ":v1:character:";
  const SHROUD_PREF_KEY = `${STORAGE_PREFIX}shroud-pref:v1`;

  const css = `
#mwi-labyrinth-planner .mwi-lab-deep-panel{display:flex;flex-direction:column;gap:6px;padding:7px 8px;border:1px solid #30344d;border-radius:8px;background:#171928;box-sizing:border-box;}
#mwi-labyrinth-planner .mwi-lab-deep-panel[hidden]{display:none;}
#mwi-labyrinth-planner .mwi-lab-deep-pref{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:2px;padding:2px;border-radius:6px;background:#24283f;}
#mwi-labyrinth-planner button.mwi-lab-deep-pref-btn{min-width:0;min-height:22px;height:22px;padding:0 4px;border:0;border-radius:4px;background:transparent;color:#9da6be;font-size:11px;font-weight:600;line-height:22px;white-space:nowrap;cursor:pointer;}
#mwi-labyrinth-planner button.mwi-lab-deep-pref-btn[aria-checked="true"]{background:#43c4ad;color:#10201f;}
#mwi-labyrinth-planner .mwi-lab-deep-warn{margin:0;padding:4px 6px;border-radius:5px;background:rgba(255,167,181,.12);border:1px solid rgba(255,167,181,.35);color:#ffa7b5;font-size:11px;line-height:1.3;}
#mwi-labyrinth-planner .mwi-lab-deep-unknown{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:4px 6px;border-radius:5px;background:#1e2236;border:1px solid #2e3350;font-size:11px;line-height:1.3;font-variant-numeric:tabular-nums;}
#mwi-labyrinth-planner .mwi-lab-deep-unknown-main{font-weight:600;color:#e6ecfa;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-deep-unknown-sub{color:#9da6be;font-size:10.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#mwi-labyrinth-planner .mwi-lab-deep-table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:11px;font-variant-numeric:tabular-nums;}
#mwi-labyrinth-planner .mwi-lab-deep-table th{padding:0 2px 4px;border-bottom:1px solid #282c42;color:#8c95b0;font-weight:500;text-align:right;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-deep-table td{padding:5px 2px;border-bottom:1px solid rgba(40,44,66,.65);color:#d7dcec;text-align:right;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#mwi-labyrinth-planner .mwi-lab-deep-table tbody tr:last-child td{border-bottom:0;padding-bottom:1px;}
#mwi-labyrinth-planner .mwi-lab-deep-table th:first-child,#mwi-labyrinth-planner .mwi-lab-deep-table td:first-child{text-align:left;width:36%;padding-left:5px;}
#mwi-labyrinth-planner .mwi-lab-deep-table th:nth-child(2),#mwi-labyrinth-planner .mwi-lab-deep-table td:nth-child(2){width:18%;}
#mwi-labyrinth-planner .mwi-lab-deep-table th:nth-child(3),#mwi-labyrinth-planner .mwi-lab-deep-table td:nth-child(3){width:14%;}
#mwi-labyrinth-planner .mwi-lab-deep-table th:nth-child(4),#mwi-labyrinth-planner .mwi-lab-deep-table td:nth-child(4){width:13%;}
#mwi-labyrinth-planner .mwi-lab-deep-table th:nth-child(5),#mwi-labyrinth-planner .mwi-lab-deep-table td:nth-child(5){width:19%;padding-right:4px;}
#mwi-labyrinth-planner .mwi-lab-deep-table tbody tr[data-clickable="true"]{cursor:pointer;}
#mwi-labyrinth-planner .mwi-lab-deep-table tbody tr[data-clickable="true"]:hover{background:rgba(145,216,228,.08);}
#mwi-labyrinth-planner .mwi-lab-deep-table tr[data-selected="true"]{background:rgba(67,196,173,.14);}
#mwi-labyrinth-planner .mwi-lab-deep-table tr[data-selected="true"] td:first-child{box-shadow:inset 2px 0 0 #43c4ad;color:#edf0fa;font-weight:700;}
#mwi-labyrinth-planner .mwi-lab-deep-table tr[data-selected="true"] td:nth-child(2){color:#91dfcb;font-weight:700;}
#mwi-labyrinth-planner .mwi-lab-deep-table tr[data-reachable="false"] td{color:#7c849f;}
#mwi-labyrinth-planner .mwi-lab-deep-ledger{display:flex;flex-direction:column;gap:2px;padding-top:4px;border-top:1px solid #282c42;font-size:10.5px;line-height:1.35;}
#mwi-labyrinth-planner .mwi-lab-deep-ledger-item{display:flex;align-items:baseline;justify-content:space-between;gap:6px;color:#8c95b0;}
#mwi-labyrinth-planner .mwi-lab-deep-ledger-item[data-included="true"]{color:#d7efe8;}
#mwi-labyrinth-planner .mwi-lab-deep-ledger-coord{color:#efc778;font-weight:600;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-deep-ledger-reason{text-align:right;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
`;

  function toPascalCase(key) {
    return String(key || "")
      .split("_")
      .filter(Boolean)
      .map((part) => part[0].toUpperCase() + part.slice(1))
      .join("");
  }

  function formatDurationShort(seconds) {
    if (!Number.isFinite(seconds) || seconds <= 0) return "—";
    if (seconds < 90) return `${Math.round(seconds)}s`;
    const mins = seconds / 60;
    return mins >= 10 ? `${Math.round(mins)}m` : `${mins.toFixed(1)}m`;
  }

  function parseDomTreasureCount(document, grid) {
    const scope = grid?.closest?.('[class*="LabyrinthPanel_activeRun"]')?.parentElement || document;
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

  // Extract read-only 20-room-type effectiveLevel and skipThreshold context from calculator/state.
  function readSkipContext(state, calculator) {
    const rules = root.MwiLabyrinthRules;
    if (!rules) return null;
    const calcCtx = calculator?.context || null;
    const panelInstance =
      typeof calcCtx?.getLabyrinthPanelInstance === "function" ? calcCtx.getLabyrinthPanelInstance() : null;
    const initClientData = typeof calcCtx?.getInitClientData === "function" ? calcCtx.getInitClientData() : null;
    const setting = state?.characterSetting || {};
    const effectiveLevels = {};
    const skipThresholds = {};
    let found = 0;

    const readSkillLevelFallback = (skillHrid) => {
      const map = state?.characterSkillMap;
      if (!map || !skillHrid) return 0;
      const entry = map instanceof Map ? map.get(skillHrid) : map[skillHrid];
      const lv = Number(typeof entry === "number" ? entry : (entry?.level ?? entry?.currentLevel));
      return Number.isFinite(lv) && lv > 0 ? lv : 0;
    };

    const readCombatLevelFallback = () => {
      if (typeof calcCtx?.getAutomationCombatBaseLevel === "function") {
        const base = Number(calcCtx.getAutomationCombatBaseLevel(state));
        const bonus =
          typeof calcCtx.getAutomationCombatCrateLevelBonus === "function" && initClientData
            ? Number(calcCtx.getAutomationCombatCrateLevelBonus(state, initClientData))
            : 0;
        if (Number.isFinite(base) && base > 0) return Math.floor(base + (Number.isFinite(bonus) ? bonus : 0));
      }
      const fromSkill = readSkillLevelFallback("/skills/combat");
      if (fromSkill > 0) return fromSkill;
      const fromChar = Number(state?.character?.combatLevel ?? state?.combatUnit?.combatLevel);
      return Number.isFinite(fromChar) && fromChar > 0 ? Math.floor(fromChar) : 0;
    };

    const allEntries = [
      ...rules.SKILL_ROOMS.map((s) => ({ key: s.key, isCombat: false, skillHrid: s.skillHrid })),
      ...rules.COMBAT_ROOMS.map((c) => ({ key: c.key, isCombat: true, monsterHrid: c.monsterHrid }))
    ];

    for (const entry of allEntries) {
      let eff = NaN;
      if (typeof calcCtx?.resolveAutomationEffectiveLevel === "function" && state) {
        eff = Number(
          calcCtx.resolveAutomationEffectiveLevel(panelInstance, entry, state, initClientData, {
            includePersonalBuffs: true
          })
        );
      } else if (state) {
        eff = entry.isCombat ? readCombatLevelFallback() : readSkillLevelFallback(entry.skillHrid);
      }

      let thr = NaN;
      if (typeof calcCtx?.resolveAutomationSkipThreshold === "function" && state) {
        thr = Number(calcCtx.resolveAutomationSkipThreshold(panelInstance, entry.key, state));
      } else {
        const settingKey = `labyrinthSkip${toPascalCase(entry.key)}`;
        if (Object.hasOwn(setting, settingKey)) thr = Number(setting[settingKey]);
      }

      if (Number.isFinite(eff) && eff > 0 && Number.isFinite(thr)) {
        effectiveLevels[entry.key] = eff;
        skipThresholds[entry.key] = Math.floor(thr);
        found += 1;
      }
    }

    return found > 0 ? { effectiveLevels, skipThresholds } : null;
  }

  // Build strictly read-only snapshot from visible DOM + allowed metadata + calculator getRoomEvaluations.
  function buildSnapshot(document, map, state, calculator, options = {}) {
    const size = map.size;
    const lab = state?.characterLabyrinth;
    const charId = state?.character?.id ?? state?.characterId ?? null;
    const floor = Number.isInteger(map.floor) && map.floor > 0 ? map.floor : Number(lab?.currentFloor) || 1;
    const stateRows =
      Array.isArray(lab?.roomData) &&
      lab.roomData.length === size &&
      lab.roomData.every((r) => Array.isArray(r) && r.length === size)
        ? lab.roomData
        : null;

    const domTreasure = parseDomTreasureCount(document, map.grid);
    const stateTotal = Number.isInteger(lab?.totalTreasureRooms) ? lab.totalTreasureRooms : null;
    const stateRem = Number.isInteger(lab?.remainingTreasureRooms) ? lab.remainingTreasureRooms : null;

    const treasureMismatch =
      Boolean(domTreasure) &&
      stateTotal !== null &&
      stateRem !== null &&
      (domTreasure.total !== stateTotal || domTreasure.remaining !== stateRem);

    const treasureTotal = domTreasure ? domTreasure.total : (stateTotal ?? Math.min(floor, 6));
    const treasureRemaining = domTreasure ? domTreasure.remaining : (stateRem ?? treasureTotal);
    const skipContext = readSkipContext(state, calculator);
    const roomEvaluations =
      calculator?.getRoomEvaluations?.(map.floorKey) || calculator?.context?.getRoomEvaluations?.(map.floorKey) || null;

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

    const obsHash = JSON.stringify([factsQueueSig, evalSig]);

    return {
      charId: charId !== null && charId !== undefined ? String(charId) : null,
      floorKey: map.floorKey,
      obs,
      obsHash,
      factsQueueSig,
      skipContext,
      roomEvalById,
      maxBeacons,
      treasureMismatch,
      needsRoomCalculation: missingWinRateCount > 0
    };
  }

  function create(document, options = {}) {
    const win = document.defaultView || globalThis;
    const style = document.createElement("style");
    style.id = "mwi-labyrinth-deep-planner-style";
    style.textContent = css;
    document.head.append(style);

    const workerHost = root.MwiLabyrinthDeepPlannerWorker.createHost({
      window: win
    });

    let shroudPreference = "balanced";
    try {
      const savedPref = win.localStorage?.getItem?.(SHROUD_PREF_KEY);
      if (savedPref === "save" || savedPref === "balanced" || savedPref === "greedy") shroudPreference = savedPref;
    } catch {
      /* Storage may be unavailable. */
    }

    const panel = document.createElement("section");
    panel.id = "mwi-labyrinth-deep-panel";
    panel.className = "mwi-lab-deep-panel";
    panel.setAttribute("aria-label", "收益规划详情");
    panel.hidden = true;

    // 3-tier shroud preference switch (save / balanced / greedy).
    const prefGroup = document.createElement("div");
    prefGroup.className = "mwi-lab-deep-pref";
    prefGroup.setAttribute("role", "radiogroup");
    prefGroup.setAttribute("aria-label", "斗篷策略倾向");
    const prefButtons = new Map();
    for (const [id, label, title] of [
      ["save", "省篷", "抬高斗篷价值，优先保篷进下层"],
      ["balanced", "均衡", "默认斗篷与宝箱收益平衡"],
      ["greedy", "贪箱", "压低斗篷价值，预算内尽量多拿宝箱"]
    ]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mwi-lab-deep-pref-btn";
      btn.dataset.pref = id;
      btn.setAttribute("role", "radio");
      btn.textContent = label;
      btn.title = title;
      btn.addEventListener("click", () => {
        if (shroudPreference === id) return;
        shroudPreference = id;
        try {
          win.localStorage?.setItem?.(SHROUD_PREF_KEY, shroudPreference);
        } catch {
          /* Ignore storage write failure. */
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

    const warnBox = document.createElement("p");
    warnBox.className = "mwi-lab-deep-warn";
    warnBox.hidden = true;

    const unknownBox = document.createElement("div");
    unknownBox.className = "mwi-lab-deep-unknown";
    unknownBox.hidden = true;
    const unknownMain = document.createElement("span");
    unknownMain.className = "mwi-lab-deep-unknown-main";
    const unknownSub = document.createElement("span");
    unknownSub.className = "mwi-lab-deep-unknown-sub";
    unknownBox.append(unknownMain, unknownSub);

    const table = document.createElement("table");
    table.className = "mwi-lab-deep-table";
    table.innerHTML =
      "<thead><tr><th>方案</th><th>价值</th><th>宝</th><th>篷</th><th>耗时</th></tr></thead><tbody></tbody>";
    const tbody = table.querySelector("tbody");

    const ledgerBox = document.createElement("div");
    ledgerBox.className = "mwi-lab-deep-ledger";
    ledgerBox.hidden = true;

    panel.append(prefGroup, warnBox, unknownBox, table, ledgerBox);

    let active = false;
    let currentCharId = null;
    let currentMap = null;
    let currentState = null;
    let currentCalculator = null;
    let lastObsHash = null;
    let lastFactsQueueSig = null;
    let committedPlan = null;
    let selectedPlanId = null;
    let importedValueTable = null;

    const valueTableKey = (charId) => (charId ? `${STORAGE_PREFIX}value-table${CHAR_SUFFIX}${charId}` : null);

    function loadCharacterStorage(charId) {
      currentCharId = charId;
      importedValueTable = null;
      const vKey = valueTableKey(charId);
      try {
        if (vKey) {
          const rawVt = win.localStorage.getItem(vKey);
          if (rawVt) importedValueTable = root.MwiLabyrinthValues.importValueTable(rawVt);
        }
      } catch {
        /* Storage unavailable or invalid -> fall back to default shadow prices. */
      }
    }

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
      const steps = (chosen.orderedSteps || []).map((s) => ({
        ...s,
        certainty: "known",
        known: true
      }));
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

      // Only show short actionable warnings when strictly needed (shroud shortage / tight torch / low-win white rooms).
      const warns = [];
      const diag = basePlan.exitDiagnostic;
      if (diag?.status === "shroud_shortage") {
        warns.push(`缺 ${diag.deficit} 篷（需 ${diag.minShroudsToExit}）`);
      }
      const torch = viewPlan?.torchSafety;
      if (torch && torch.insufficient) {
        warns.push(`火把紧 ${torch.expectedTorches.toFixed(1)}/${torch.torchCount}`);
      }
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

      const setTip = (node, spec) => {
        if (root.MwiLabyrinthTooltip?.set) root.MwiLabyrinthTooltip.set(node, spec);
        else if (typeof spec === "string") node.title = spec;
      };

      // Single-line compact unknown passability bar (detailed room-type breakdown & single-beacon yield on hover).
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
            const types = u.passableRoomTypes.map((t) => `${t.zh}${Math.round(t.passableRate * 100)}%`).join(" · ");
            notes.push(`白字：${types}`);
          } else if (u.skipContextKnown) {
            notes.push("20 房型均红字（仅宝箱可过）");
          }
          if (Array.isArray(u.calibrations) && u.calibrations.length > 0) {
            notes.push(`已实测校准 ${u.calibrations.length} 项`);
          }
          setTip(unknownBox, {
            title: "未知格",
            badge: `${Math.round(u.passableProb * 100)}% 可过`,
            tone: u.passableProb >= 0.5 ? "good" : "warn",
            rows,
            note: notes.join("\n")
          });
        } else {
          unknownMain.textContent = "全图已明";
          unknownSub.textContent = `剩宝 ${u.visibleUnclaimedTreasures}`;
          setTip(unknownBox, {
            title: "全图已明",
            rows: [["本层白字率", `${Math.round(u.challengePassableProb * 100)}%`]]
          });
        }
      } else {
        unknownBox.hidden = true;
      }

      // Clickable multi-plan comparison table (compact numbers, never truncated).
      tbody.textContent = "";
      for (const row of basePlan.comparison || []) {
        const tr = document.createElement("tr");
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
            options.onPlan?.(nextView);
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
        setTip(tr, {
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

        const vals = [row.label, row.reachable ? row.expectedValue.toFixed(1) : "—", treasText, shroudText, timeText];
        for (const text of vals) {
          const td = document.createElement("td");
          td.textContent = text;
          tr.append(td);
        }
        tbody.append(tr);
      }

      // Compact known treasure marginal ledger (only shown when known unclaimed treasures exist).
      const ledger = Array.isArray(basePlan.treasureLedger) ? basePlan.treasureLedger : [];
      if (ledger.length > 0) {
        ledgerBox.hidden = false;
        ledgerBox.textContent = "";
        for (const item of ledger) {
          const line = document.createElement("div");
          line.className = "mwi-lab-deep-ledger-item";
          line.dataset.included = String(Boolean(item.included));
          const coord = document.createElement("span");
          coord.className = "mwi-lab-deep-ledger-coord";
          coord.textContent = `${item.included ? "✓" : "·"} (${item.x},${item.y})`;
          const reason = document.createElement("span");
          reason.className = "mwi-lab-deep-ledger-reason";
          reason.textContent = item.included
            ? item.extraShrouds === 0
              ? "+0篷"
              : `+${item.extraShrouds}篷 +${Math.max(0, item.marginalNet).toFixed(1)}`
            : Number.isFinite(item.marginalNet)
              ? `+${item.extraShrouds}篷 ${item.marginalNet.toFixed(1)}`
              : "不可达";
          setTip(line, {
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

      options.onLayoutChange?.();
    }

    function triggerPlan(force = false) {
      if (!active || !currentMap) return;
      const snap = buildSnapshot(document, currentMap, currentState, currentCalculator, {
        maxBeacons: typeof options.getMaxBeacons === "function" ? options.getMaxBeacons() : undefined,
        shroudPreference
      });
      if (snap.charId !== currentCharId) loadCharacterStorage(snap.charId);

      if (snap.treasureMismatch) {
        workerHost.cancel();
        committedPlan = null;
        selectedPlanId = null;
        warnBox.textContent = "宝箱计数不同步";
        warnBox.hidden = false;
        unknownBox.hidden = true;
        ledgerBox.hidden = true;
        tbody.textContent = "";
        options.onPlan?.(null, { paused: true, message: "已暂停" });
        options.onLayoutChange?.();
        return;
      }

      const factsOrQueueChanged = snap.factsQueueSig !== lastFactsQueueSig;
      const fullHash = JSON.stringify([snap.obsHash, Boolean(importedValueTable)]);
      if (!force && !factsOrQueueChanged && fullHash === lastObsHash && committedPlan) {
        options.onPlan?.(resolveActiveViewPlan(committedPlan));
        return;
      }
      lastObsHash = fullHash;
      if (factsOrQueueChanged) {
        lastFactsQueueSig = snap.factsQueueSig;
        committedPlan = null;
        selectedPlanId = null;
      }

      panel.dataset.stage = "pending";
      if (!committedPlan) {
        options.onPlan?.(null, { pending: true });
      }

      const queueCap = Number(currentState?.characterLabyrinth?.maxQueueLength) || 7;
      workerHost.plan(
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
            mode: root.MwiLabyrinthValues.PRICING_MODE.TOKEN_EQUIVALENT,
            shroudPreference,
            lambdaTime: 0
          },
          valueTable: importedValueTable || null
        },
        {
          onResult(result) {
            if (!active) return;
            const candidatePlan = root.MwiLabyrinthRoutePlan.adaptGainResult(result, {
              size: currentMap?.size || result.size,
              queueCap
            });
            const accept = root.MwiLabyrinthRoutePlan.shouldReplaceGainPlan(committedPlan, candidatePlan, {
              factsOrQueueChanged
            });
            if (accept) {
              committedPlan = candidatePlan;
            }
            const viewPlan = resolveActiveViewPlan(committedPlan);
            renderPanel(committedPlan);
            options.onPlan?.(viewPlan);
          },
          onError(error) {
            if (!active) return;
            warnBox.textContent = `规划失败：${error.message}`;
            warnBox.hidden = false;
            options.onLayoutChange?.();
          }
        }
      );
    }

    function activate(map, state, calculator) {
      active = true;
      currentMap = map;
      currentState = state;
      currentCalculator = calculator;
      workerHost.setPanelActive(true);
      panel.hidden = false;
      triggerPlan(true);
    }

    function update(map, state, calculator, force = false) {
      currentMap = map;
      currentState = state;
      currentCalculator = calculator;
      if (!active) return;
      triggerPlan(force);
    }

    function deactivate() {
      active = false;
      lastObsHash = null;
      lastFactsQueueSig = null;
      committedPlan = null;
      selectedPlanId = null;
      delete panel.dataset.stage;
      workerHost.setPanelActive(false);
      panel.hidden = true;
      warnBox.hidden = true;
      unknownBox.hidden = true;
      ledgerBox.hidden = true;
    }

    function destroy() {
      deactivate();
      workerHost.destroy();
      panel.remove();
      style.remove();
    }

    return {
      element: panel,
      isActive: () => active,
      getLastPlan: () => resolveActiveViewPlan(committedPlan),
      getShroudPreference: () => shroudPreference,
      getWorkerHost: () => workerHost,
      activate,
      update,
      deactivate,
      destroy
    };
  }

  root.MwiLabyrinthDeepPlannerView = { create, buildSnapshot, parseDomTreasureCount, readSkipContext };
})(globalThis);
