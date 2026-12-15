// Flat Gain Strategy panel content (comparison table, queue segment, methodology line, concurrency toggle).
// Map markers and strategy controls live exclusively in planner-view.js (single RoutePlan renderer, fix G6).
(function (root) {
  "use strict";

  const STORAGE_PREFIX = "mwi-labyrinth:deep-planner:";
  const CHAR_SUFFIX = ":v1:character:";
  const css = `
#mwi-labyrinth-planner .mwi-lab-deep-panel{display:flex;flex-direction:column;gap:6px;padding:7px 8px;border:1px solid #30344d;border-radius:8px;background:#171928;}
#mwi-labyrinth-planner .mwi-lab-deep-panel[hidden]{display:none;}
#mwi-labyrinth-planner .mwi-lab-deep-warn{margin:0;padding:5px 7px;border-radius:5px;background:rgba(255,167,181,.12);border:1px solid rgba(255,167,181,.35);color:#ffa7b5;font-size:11px;line-height:1.35;}
#mwi-labyrinth-planner .mwi-lab-deep-info{margin:0;padding:4px 7px;border-radius:5px;background:rgba(233,196,135,.1);border:1px solid rgba(233,196,135,.3);color:#e9c487;font-size:11px;line-height:1.35;}
#mwi-labyrinth-planner .mwi-lab-deep-batch{margin:0;font-size:11px;color:#91dfcb;line-height:1.35;}
#mwi-labyrinth-planner .mwi-lab-deep-table{width:100%;border-collapse:collapse;table-layout:fixed;font-size:11px;font-variant-numeric:tabular-nums;}
#mwi-labyrinth-planner .mwi-lab-deep-table th{padding:0 3px 5px;border-bottom:1px solid #282c42;color:#8c95b0;font-weight:500;text-align:right;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-deep-table td{padding:5px 3px;border-bottom:1px solid rgba(40,44,66,.65);color:#d7dcec;text-align:right;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-deep-table tbody tr:last-child td{border-bottom:0;padding-bottom:2px;}
#mwi-labyrinth-planner .mwi-lab-deep-table th:first-child,#mwi-labyrinth-planner .mwi-lab-deep-table td:first-child{text-align:left;width:34%;padding-left:5px;overflow:hidden;text-overflow:ellipsis;}
#mwi-labyrinth-planner .mwi-lab-deep-table th:nth-child(2),#mwi-labyrinth-planner .mwi-lab-deep-table td:nth-child(2){width:21%;}
#mwi-labyrinth-planner .mwi-lab-deep-table th:nth-child(3),#mwi-labyrinth-planner .mwi-lab-deep-table td:nth-child(3){width:14%;}
#mwi-labyrinth-planner .mwi-lab-deep-table th:nth-child(4),#mwi-labyrinth-planner .mwi-lab-deep-table td:nth-child(4){width:14%;}
#mwi-labyrinth-planner .mwi-lab-deep-table th:nth-child(5),#mwi-labyrinth-planner .mwi-lab-deep-table td:nth-child(5){width:17%;padding-right:4px;}
#mwi-labyrinth-planner .mwi-lab-deep-table tr[data-rec="true"]{background:rgba(67,196,173,.11);}
#mwi-labyrinth-planner .mwi-lab-deep-table tr[data-rec="true"] td:first-child{box-shadow:inset 2px 0 0 #43c4ad;color:#edf0fa;font-weight:600;}
#mwi-labyrinth-planner .mwi-lab-deep-table tr[data-rec="true"] td:nth-child(2){color:#91dfcb;font-weight:700;}
#mwi-labyrinth-planner .mwi-lab-deep-table tr[data-hint="true"]{background:rgba(233,196,135,.08);}
#mwi-labyrinth-planner .mwi-lab-deep-table tr[data-hint="true"] td:first-child{box-shadow:inset 2px 0 0 #e9c487;color:#e9c487;}
#mwi-labyrinth-planner .mwi-lab-deep-foot{display:flex;align-items:center;justify-content:flex-end;gap:6px;padding-top:4px;border-top:1px solid #282c42;font-size:11px;color:#9da6be;}
#mwi-labyrinth-planner button.mwi-lab-deep-cores{flex:0 0 auto;min-height:20px;height:20px;padding:0 6px;border:1px solid #383d5d;border-radius:4px;background:#24283f;color:#cbd5e1;font-size:10px;font-weight:600;line-height:18px;white-space:nowrap;}
`;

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

  // Build strictly read-only snapshot from visible DOM + allowed S1 metadata + calculator getRoomEvaluations (fix G3).
  function buildSnapshot(document, map, state, calculator, options = {}) {
    const size = map.size;
    const lab = state?.characterLabyrinth;
    const setting = state?.characterSetting || {};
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
    const manualPathIgnoreSkip = Boolean(setting.labyrinthManualPathIgnoreSkip);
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
          const wouldSkip = cell.passable === false || cached.queueable === false;
          roomEvalById[id] = {
            winRate: cached.p,
            avgClearSeconds: Number.isFinite(cached.t_s) ? cached.t_s : 55,
            avgFailSeconds: Number.isFinite(cached.t_f) ? cached.t_f : 120,
            shroudRate: cached.σ,
            queueable: manualPathIgnoreSkip || !wouldSkip,
            wouldSkip
          };
        } else if (!cell.visited) {
          // Uncalculated rooms fall back to the 20-room-type floor mixture prior (design §5.4).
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
      manualPathIgnoreSkip,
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
      roomEvalById,
      maxBeacons,
      manualPathIgnoreSkip,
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

    const panel = document.createElement("section");
    panel.id = "mwi-labyrinth-deep-panel";
    panel.className = "mwi-lab-deep-panel";
    panel.setAttribute("aria-label", "收益规划详情");
    panel.hidden = true;

    const warnBox = document.createElement("p");
    warnBox.className = "mwi-lab-deep-warn";
    warnBox.hidden = true;

    const infoBox = document.createElement("p");
    infoBox.className = "mwi-lab-deep-info";
    infoBox.hidden = true;

    const batchLine = document.createElement("p");
    batchLine.className = "mwi-lab-deep-batch";
    batchLine.hidden = true;

    const table = document.createElement("table");
    table.className = "mwi-lab-deep-table";
    table.innerHTML =
      "<thead><tr><th>方案</th><th>价值</th><th>宝箱</th><th>斗篷</th><th>出口</th></tr></thead><tbody></tbody>";
    const tbody = table.querySelector("tbody");

    const foot = document.createElement("div");
    foot.className = "mwi-lab-deep-foot";
    const coresButton = document.createElement("button");
    coresButton.type = "button";
    coresButton.className = "mwi-lab-deep-cores";
    foot.append(coresButton);

    panel.append(warnBox, infoBox, batchLine, table, foot);

    function syncCoresButton() {
      const mode = workerHost.getConcurrencyMode();
      coresButton.textContent = mode === "leave_one" ? "留一核" : "全核";
      coresButton.title =
        mode === "leave_one" ? "当前：留一核并行（点击切换全核）" : "当前：全核并行（点击切换留一核）";
      coresButton.setAttribute("aria-label", `收益规划并行模式：${coresButton.textContent}`);
    }
    syncCoresButton();

    coresButton.addEventListener("click", () => {
      const next = workerHost.getConcurrencyMode() === "leave_one" ? "all" : "leave_one";
      workerHost.setConcurrencyMode(next);
      syncCoresButton();
    });

    let active = false;
    let currentCharId = null;
    let currentMap = null;
    let currentState = null;
    let currentCalculator = null;
    let lastObsHash = null;
    let lastFactsQueueSig = null;
    let committedPlan = null;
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

    function renderPanel(plan) {
      if (!active || !plan) return;

      panel.dataset.stage = plan.stage || "coarse";
      warnBox.hidden = true;

      if (plan.meta?.needsRoomCalculation) {
        infoBox.textContent = "部分房间尚未计算胜率，先计算本层更准";
        infoBox.hidden = false;
      } else {
        infoBox.hidden = true;
      }

      const k = plan.segments?.firstBatchEnd || 0;
      if (k > 0) {
        batchLine.textContent = `本段可一次排入：1–${k}`;
        batchLine.hidden = false;
      } else {
        batchLine.hidden = true;
      }

      tbody.textContent = "";
      for (const row of plan.comparison || []) {
        const tr = document.createElement("tr");
        if (row.id === "recommended") tr.dataset.rec = "true";
        if (row.requiresSetting) {
          tr.dataset.hint = "true";
          if (row.title) tr.title = row.title;
        }
        const vals = [
          row.label,
          row.reachable ? row.expectedValue.toFixed(1) : "—",
          row.reachable ? row.expectedTreasures.toFixed(1) : "—",
          row.reachable ? row.expectedShrouds.toFixed(1) : "—",
          row.reachable ? `${Math.round(row.exitProb * 100)}%` : "0%"
        ];
        for (const text of vals) {
          const td = document.createElement("td");
          td.textContent = text;
          tr.append(td);
        }
        tbody.append(tr);
      }

      syncCoresButton();
      options.onLayoutChange?.();
    }

    function triggerPlan(force = false) {
      if (!active || !currentMap) return;
      const snap = buildSnapshot(document, currentMap, currentState, currentCalculator, {
        maxBeacons: typeof options.getMaxBeacons === "function" ? options.getMaxBeacons() : undefined
      });
      if (snap.charId !== currentCharId) loadCharacterStorage(snap.charId);

      if (snap.treasureMismatch) {
        workerHost.cancel();
        committedPlan = null;
        warnBox.textContent = "宝箱计数不同步，已暂停推荐";
        warnBox.hidden = false;
        infoBox.hidden = true;
        batchLine.hidden = true;
        tbody.textContent = "";
        options.onPlan?.(null, { paused: true, message: "已暂停" });
        options.onLayoutChange?.();
        return;
      }

      const factsOrQueueChanged = snap.factsQueueSig !== lastFactsQueueSig;
      const fullHash = JSON.stringify([snap.obsHash, Boolean(importedValueTable)]);
      if (!force && !factsOrQueueChanged && fullHash === lastObsHash && committedPlan) {
        options.onPlan?.(committedPlan);
        return;
      }
      lastObsHash = fullHash;
      if (factsOrQueueChanged) {
        lastFactsQueueSig = snap.factsQueueSig;
        committedPlan = null;
      }

      panel.dataset.stage = "pending";
      if (!committedPlan) {
        options.onPlan?.(null, { pending: true });
      }

      const queueCap = Number(currentState?.characterLabyrinth?.maxQueueLength) || 7;
      workerHost.plan(
        {
          obs: snap.obs,
          roomEvalById: snap.roomEvalById,
          maxBeacons: snap.maxBeacons,
          queueCap,
          manualPathIgnoreSkip: snap.manualPathIgnoreSkip,
          needsRoomCalculation: snap.needsRoomCalculation,
          pricing: {
            mode: root.MwiLabyrinthValues.PRICING_MODE.TOKEN_EQUIVALENT,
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
            // Anti-flicker (fix G7): replace established refined plan only when expected value > current CI high,
            // unless map facts or queue changed.
            const accept = root.MwiLabyrinthRoutePlan.shouldReplaceGainPlan(committedPlan, candidatePlan, {
              factsOrQueueChanged
            });
            if (accept) {
              committedPlan = candidatePlan;
            }
            renderPanel(committedPlan);
            options.onPlan?.(committedPlan);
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
      delete panel.dataset.stage;
      workerHost.setPanelActive(false);
      panel.hidden = true;
      warnBox.hidden = true;
      infoBox.hidden = true;
      batchLine.hidden = true;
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
      getLastPlan: () => committedPlan,
      getWorkerHost: () => workerHost,
      activate,
      update,
      deactivate,
      destroy
    };
  }

  root.MwiLabyrinthDeepPlannerView = { create, buildSnapshot, parseDomTreasureCount };
})(globalThis);
