// Minimal always-visible Torch Endurance & Next-Floor Forecast card with self-explanatory labels.
(function (root) {
  "use strict";

  const css = `
#mwi-labyrinth-planner .mwi-lab-torch{display:flex;flex-direction:column;gap:5px;padding:7px 8px;font-size:11px;line-height:1.35;font-variant-numeric:tabular-nums;}
#mwi-labyrinth-planner .mwi-lab-torch[hidden]{display:none;}
#mwi-labyrinth-planner .mwi-lab-torch-row{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;}
#mwi-labyrinth-planner .mwi-lab-torch-head strong{font-size:12px;font-weight:700;color:#edf0fa;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-torch-badge{font-size:10.5px;font-weight:600;padding:1px 6px;border-radius:4px;background:#24283f;color:#e9c487;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-torch-box{display:flex;align-items:baseline;justify-content:space-between;gap:6px;padding:4px 6px;border-radius:5px;background:#1e2236;border:1px solid #2c314d;font-size:11px;}
#mwi-labyrinth-planner .mwi-lab-torch-box-left{display:flex;align-items:baseline;gap:5px;min-width:0;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-torch-box-label{font-size:10.5px;color:#9da6be;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-torch-box-val{font-size:12px;font-weight:700;color:#91dfcb;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-torch-box-right{font-size:10.5px;color:#cbd3e6;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#mwi-labyrinth-planner .mwi-lab-torch-status[data-tone="go"]{border-color:rgba(145,223,203,.35);background:rgba(67,196,173,.09);}
#mwi-labyrinth-planner .mwi-lab-torch-status[data-tone="tight"]{border-color:rgba(233,196,135,.4);background:rgba(233,196,135,.09);}
#mwi-labyrinth-planner .mwi-lab-torch-status[data-tone="stop"]{border-color:rgba(255,167,181,.45);background:rgba(255,167,181,.12);}
#mwi-labyrinth-planner .mwi-lab-torch-status[data-tone="go"] .mwi-lab-torch-status-right{color:#91dfcb;font-weight:600;}
#mwi-labyrinth-planner .mwi-lab-torch-status[data-tone="tight"] .mwi-lab-torch-status-right{color:#e9c487;font-weight:600;}
#mwi-labyrinth-planner .mwi-lab-torch-status[data-tone="stop"] .mwi-lab-torch-status-right{color:#ffa7b5;font-weight:600;}
#mwi-labyrinth-planner .mwi-lab-torch-divider{height:1px;background:#282c42;margin:1px 0;}
#mwi-labyrinth-planner .mwi-lab-torch-tabs{display:inline-flex;gap:2px;padding:1px;border-radius:4px;background:#24283f;flex-shrink:0;}
#mwi-labyrinth-planner button.mwi-lab-torch-tab{min-width:0;min-height:19px;height:19px;padding:0 5px;border:0;border-radius:3px;background:transparent;color:#9da6be;font-size:10px;font-weight:600;line-height:19px;white-space:nowrap;cursor:pointer;}
#mwi-labyrinth-planner button.mwi-lab-torch-tab[aria-checked="true"]{background:#43c4ad;color:#10201f;}
#mwi-labyrinth-planner .mwi-lab-torch-next-title{font-size:11px;font-weight:700;color:#edf0fa;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-torch-next-stat{display:flex;align-items:baseline;justify-content:space-between;gap:6px;font-size:11px;}
#mwi-labyrinth-planner .mwi-lab-torch-next-need{color:#edf0fa;font-weight:600;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-torch-next-pass{color:#91dfcb;font-weight:600;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-torch-next-pass[data-tone="warn"]{color:#e9c487;}
#mwi-labyrinth-planner .mwi-lab-torch-next-pass[data-tone="danger"]{color:#ffa7b5;}
#mwi-labyrinth-planner .mwi-lab-torch-red-list{display:flex;flex-direction:column;gap:4px;}
#mwi-labyrinth-planner .mwi-lab-torch-red-row{display:flex;align-items:flex-start;gap:5px;}
#mwi-labyrinth-planner .mwi-lab-torch-red-tag{flex:0 0 auto;font-size:10px;font-weight:600;line-height:1.45;padding-top:1px;color:#9da6be;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-torch-red-tag[data-kind="red"]{color:#ffa7b5;}
#mwi-labyrinth-planner .mwi-lab-torch-red-tag[data-kind="partial"]{color:#e9c487;}
#mwi-labyrinth-planner .mwi-lab-torch-chips{display:flex;flex-wrap:wrap;gap:3px;min-width:0;}
#mwi-labyrinth-planner .mwi-lab-torch-chip{display:inline-flex;align-items:center;gap:3px;font-size:10px;line-height:1.25;padding:2px 5px;border-radius:4px;border:1px solid #353b59;background:#23273e;color:#9da6be;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-torch-chip[data-icon-only="true"]{padding:2px 4px;}
#mwi-labyrinth-planner .mwi-lab-torch-chip[data-kind="red"]{background:rgba(255,167,181,.12);border-color:rgba(255,167,181,.35);color:#ffc2cc;}
#mwi-labyrinth-planner .mwi-lab-torch-chip[data-kind="partial"]{background:rgba(233,196,135,.12);border-color:rgba(233,196,135,.35);color:#f3d7a3;}
#mwi-labyrinth-planner .mwi-lab-torch-icon{width:16px;height:16px;flex:0 0 16px;display:block;}
#mwi-labyrinth-planner .mwi-lab-torch-chip[data-kind="partial"] .mwi-lab-torch-icon{width:14px;height:14px;flex:0 0 14px;}
`;

  const SVG_NS = "http://www.w3.org/2000/svg";
  const SKILL_SPRITE_RE = /([^\s"']*\/skills_sprite[^/#\s"']*\.svg)#/;
  const MONSTER_SPRITE_RE = /([^\s"']*\/combat_monsters_sprite[^/#\s"']*\.svg)#/;

  function fmt1(value) {
    if (!Number.isFinite(value)) return "—";
    return Math.abs(value - Math.round(value)) < 0.05 ? String(Math.round(value)) : value.toFixed(1);
  }

  function fmtPct(value) {
    if (!Number.isFinite(value)) return "—";
    return `${Math.round(value * 100)}%`;
  }

  function summarizeActiveRoute(map, { strategy, speedResult, gainPlan }) {
    if (!map || !Array.isArray(map.cells)) {
      return { billedRooms: 0, routeShrouds: 0, swappableWhiteRooms: 0, exitCleared: false };
    }
    const cells = map.cells;
    const exitId = cells.length - 1;
    if (cells[exitId]?.visited) {
      return { billedRooms: 0, routeShrouds: 0, swappableWhiteRooms: 0, exitCleared: true };
    }

    if (strategy === "gain" && gainPlan && Array.isArray(gainPlan.steps) && gainPlan.steps.length > 0) {
      const seen = new Set();
      let billedRooms = 0;
      let routeShrouds = 0;
      let swappableWhiteRooms = 0;
      for (const step of gainPlan.steps) {
        const id = step?.id;
        if (!Number.isInteger(id) || id <= 0 || id >= cells.length || seen.has(id)) continue;
        seen.add(id);
        const cell = cells[id];
        if (!cell || cell.visited) continue;
        if (step.action === "shroud") {
          routeShrouds += 1;
          continue;
        }
        if (cell.entered) continue;
        billedRooms += 1;
        if (cell.type === "challenge" && cell.revealed && cell.passable === true && (cell.forceChance ?? 0) >= 0.9) {
          swappableWhiteRooms += 1;
        }
      }
      return { billedRooms, routeShrouds, swappableWhiteRooms, exitCleared: false };
    }

    const route = speedResult?.main || speedResult?.breakthrough || null;
    if (route && Array.isArray(route.path) && route.path.length > 0) {
      const forcedSet = new Set(Array.isArray(route.forcedRooms) ? route.forcedRooms : []);
      const seen = new Set();
      let billedRooms = 0;
      let routeShrouds = 0;
      let swappableWhiteRooms = 0;
      for (const id of route.path) {
        if (!Number.isInteger(id) || id <= 0 || id >= cells.length || id === route.source || seen.has(id)) continue;
        seen.add(id);
        const cell = cells[id];
        if (!cell || cell.visited) continue;
        if (forcedSet.has(id)) {
          routeShrouds += 1;
          continue;
        }
        if (cell.entered) continue;
        billedRooms += 1;
        if (cell.type === "challenge" && cell.revealed && cell.passable === true && (cell.forceChance ?? 0) >= 0.9) {
          swappableWhiteRooms += 1;
        }
      }
      return { billedRooms, routeShrouds, swappableWhiteRooms, exitCleared: false };
    }

    return { billedRooms: 0, routeShrouds: 0, swappableWhiteRooms: 0, exitCleared: false };
  }

  function resolveCalibratedSkipContext(map, state, calculator) {
    const rawSkip = root.MwiLabyrinthDeepPlannerView?.readSkipContext?.(state, calculator) || null;
    if (!rawSkip) return null;
    const belief = root.MwiLabyrinthBelief;
    if (!belief || !map || !Array.isArray(map.cells)) return rawSkip;
    const size = map.size;
    const lab = state?.characterLabyrinth;
    const stateRows =
      Array.isArray(lab?.roomData) &&
      lab.roomData.length === size &&
      lab.roomData.every((r) => Array.isArray(r) && r.length === size)
        ? lab.roomData
        : null;
    if (!stateRows) return rawSkip;

    const roomData = Array.from({ length: size }, (_, y) =>
      Array.from({ length: size }, (_, x) => {
        const id = y * size + x;
        const cell = map.cells[id];
        if (!cell?.revealed || cell.visited || cell.type !== "challenge") return {};
        const st = stateRows[y][x];
        const lvMatch = String(cell.label || "").match(/(\d+)/);
        const recommendedLevel = lvMatch ? Number(lvMatch[1]) : Number(st?.recommendedLevel) || 0;
        return {
          roomType: st?.roomType || "/labyrinth_room_types/skilling",
          ...(st?.skillHrid ? { skillHrid: st.skillHrid } : {}),
          ...(st?.monsterHrid ? { monsterHrid: st.monsterHrid } : {}),
          recommendedLevel,
          isCleared: false,
          revealed: true,
          passable: cell.passable
        };
      })
    );
    const calibrated = belief.calibrateSkipContextFromVisibleRooms({ size, roomData }, rawSkip);
    return calibrated?.skipContext || rawSkip;
  }

  function create(document, options = {}) {
    const forecast = root.MwiLabyrinthTorchForecast;
    const style = document.createElement("style");
    style.id = "mwi-labyrinth-torch-style";
    style.textContent = css;
    document.head.append(style);

    const el = (tag, className, text) => {
      const node = document.createElement(tag);
      if (className) node.className = className;
      if (text !== undefined) node.textContent = text;
      return node;
    };

    const container = el("section", "mwi-lab-card mwi-lab-torch");
    container.id = "mwi-labyrinth-torch-panel";
    container.setAttribute("aria-label", "火把与下层预测");
    container.hidden = true;

    // 1. Header
    const head = el("div", "mwi-lab-torch-row mwi-lab-torch-head");
    const badge = el("span", "mwi-lab-torch-badge");
    head.append(el("strong", "", "火把"), badge);

    // 2. Enterable rooms row
    const enduranceBar = el("div", "mwi-lab-torch-box");
    const endLeft = el("div", "mwi-lab-torch-box-left");
    endLeft.append(el("span", "mwi-lab-torch-box-label", "可进房间"));
    const endVal = el("span", "mwi-lab-torch-box-val", "—");
    endLeft.append(endVal);
    const endRight = el("span", "mwi-lab-torch-box-right", "");
    enduranceBar.append(endLeft, endRight);

    // 3. Post-floor carryover & next-floor feasibility row
    const statusRow = el("div", "mwi-lab-torch-box mwi-lab-torch-status");
    const statusLeft = el("span", "mwi-lab-torch-box-label", "");
    const statusRight = el("span", "mwi-lab-torch-box-right mwi-lab-torch-status-right", "");
    statusRow.append(statusLeft, statusRight);

    const divider = el("div", "mwi-lab-torch-divider");

    // 4. Next-floor forecast header + concrete floor tabs (e.g. 10层 / 11层 / 12层)
    const nextHead = el("div", "mwi-lab-torch-row");
    const nextTitle = el("span", "mwi-lab-torch-next-title", "下层预测");
    const floorTabs = el("div", "mwi-lab-torch-tabs");
    floorTabs.setAttribute("role", "radiogroup");
    floorTabs.setAttribute("aria-label", "选择预测楼层");
    const offsetButtons = new Map();
    for (const offset of [1, 2, 3]) {
      const btn = el("button", "mwi-lab-torch-tab", `+${offset}`);
      btn.type = "button";
      btn.dataset.offset = String(offset);
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", String(offset === 1));
      btn.addEventListener("click", () => {
        if (previewOffset === offset) return;
        previewOffset = offset;
        render(true);
      });
      offsetButtons.set(offset, btn);
      floorTabs.append(btn);
    }
    nextHead.append(nextTitle, floorTabs);

    // 5. Next-floor expected torches + passable probability
    const nextStat = el("div", "mwi-lab-torch-next-stat");
    const nextNeed = el("span", "mwi-lab-torch-next-need", "");
    const nextPass = el("span", "mwi-lab-torch-next-pass", "");
    nextStat.append(nextNeed, nextPass);

    // 6. Red rooms only, clearly tagged as 必红 / 可能
    const redList = el("div", "mwi-lab-torch-red-list");

    container.append(head, enduranceBar, statusRow, divider, nextHead, nextStat, redList);

    const tracker = forecast?.createRunTorchTracker ? forecast.createRunTorchTracker() : null;
    const spriteCache = { skill: "", monster: "" };
    let previewOffset = 1;
    let lastContext = null;
    let lastRenderSig = null;

    function resolveSpriteBases(map, calculator) {
      const calcCache = calculator?.context?.__experienceSpriteBaseCache;
      if (!spriteCache.skill && calcCache?.skill) spriteCache.skill = calcCache.skill;
      if (!spriteCache.monster && calcCache?.monster) spriteCache.monster = calcCache.monster;

      if ((!spriteCache.skill || !spriteCache.monster) && Array.isArray(map?.cells)) {
        for (const cell of map.cells) {
          const res = cell?.resource;
          if (!res) continue;
          if (!spriteCache.skill) {
            const m = String(res).match(SKILL_SPRITE_RE);
            if (m) spriteCache.skill = m[1];
          }
          if (!spriteCache.monster) {
            const m = String(res).match(MONSTER_SPRITE_RE);
            if (m) spriteCache.monster = m[1];
          }
          if (spriteCache.skill && spriteCache.monster) break;
        }
      }

      if ((!spriteCache.skill || !spriteCache.monster) && typeof document.querySelectorAll === "function") {
        const uses = document.querySelectorAll("svg use");
        for (const node of uses) {
          if (typeof container.contains === "function" && container.contains(node)) continue;
          const href = node.getAttribute?.("href") || node.getAttribute?.("xlink:href") || "";
          if (!href) continue;
          if (!spriteCache.skill) {
            const m = href.match(SKILL_SPRITE_RE);
            if (m) spriteCache.skill = m[1];
          }
          if (!spriteCache.monster) {
            const m = href.match(MONSTER_SPRITE_RE);
            if (m) spriteCache.monster = m[1];
          }
          if (spriteCache.skill && spriteCache.monster) break;
        }
      }

      return { skill: spriteCache.skill, monster: spriteCache.monster };
    }

    function createRoomIcon(item, spriteBases) {
      const base = item.isCombat ? spriteBases.monster : spriteBases.skill;
      if (!base || typeof document.createElementNS !== "function") return null;
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("aria-hidden", "true");
      svg.setAttribute("focusable", "false");
      svg.setAttribute("class", "mwi-lab-torch-icon");
      const use = document.createElementNS(SVG_NS, "use");
      use.setAttribute("href", `${base}#${item.key}`);
      use.setAttribute("width", "100%");
      use.setAttribute("height", "100%");
      svg.append(use);
      return svg;
    }

    function setTip(node, spec) {
      if (root.MwiLabyrinthTooltip?.set) {
        root.MwiLabyrinthTooltip.set(node, spec);
      } else if (spec?.title) {
        node.title = spec.badge ? `${spec.title} · ${spec.badge}` : spec.title;
      } else {
        node.removeAttribute?.("title");
      }
    }

    function buildRedRow(kind, label, items, spriteBases) {
      if (!items.length) return null;
      const row = el("div", "mwi-lab-torch-red-row");
      const tag = el("span", "mwi-lab-torch-red-tag", label);
      tag.dataset.kind = kind;
      const chips = el("div", "mwi-lab-torch-chips");
      for (const item of items) {
        const chip = el("span", "mwi-lab-torch-chip");
        chip.dataset.kind = kind;
        const passPct = fmtPct(item.passableRate);
        const icon = createRoomIcon(item, spriteBases);
        if (icon) {
          chip.append(icon);
          if (kind === "partial") {
            chip.append(el("span", "", passPct));
          } else {
            chip.dataset.iconOnly = "true";
          }
          chip.setAttribute("aria-label", kind === "partial" ? `${item.zh} ${passPct}可过` : `${item.zh} 0%可过`);
        } else {
          chip.textContent = kind === "partial" ? `${item.zh} ${passPct}` : item.zh;
        }
        const maxWhite = item.cutoffLevel != null ? Math.max(0, item.cutoffLevel - 1) : null;
        setTip(chip, {
          title: item.zh,
          badge: kind === "red" ? "0% 可过" : `${passPct} 可过`,
          tone: kind === "red" ? "danger" : "warn",
          rows: maxWhite !== null ? [["白字上限", `≤ ${maxWhite} 级`]] : []
        });
        chips.append(chip);
      }
      row.append(tag, chips);
      return row;
    }

    function render(force = false) {
      if (!forecast || !lastContext?.map) {
        container.hidden = true;
        return;
      }
      const { map, state, calculator, strategy, speedResult, gainPlan } = lastContext;
      const lab = state?.characterLabyrinth;
      const currentFloor =
        Number.isInteger(map.floor) && map.floor > 0
          ? map.floor
          : Number.isInteger(lab?.currentFloor) && lab.currentFloor > 0
            ? lab.currentFloor
            : null;
      const hasTorchCount = Number.isInteger(lab?.torchCount) && lab.torchCount >= 0;
      if (currentFloor === null && !hasTorchCount) {
        container.hidden = true;
        return;
      }

      const floor = currentFloor || 1;
      const torchCount = hasTorchCount ? lab.torchCount : 0;
      const torchItemHrid = lab?.torchItemHrid || "/items/expert_torch";
      const shroudCount = Number.isInteger(map.shroudCount)
        ? map.shroudCount
        : Number.isInteger(lab?.shroudCount)
          ? lab.shroudCount
          : 0;
      const shroudItemHrid = lab?.shroudItemHrid || "/items/expert_shroud";
      const beaconCount = Number.isInteger(map.beaconAdvice?.remaining)
        ? map.beaconAdvice.remaining
        : Number.isInteger(lab?.beaconCount)
          ? lab.beaconCount
          : 0;

      const routeInfo = summarizeActiveRoute(map, { strategy, speedResult, gainPlan });
      let freeRetryRooms = 0;
      let visibleUnclaimedTreasures = 0;
      for (let id = 1; id < map.cells.length; id++) {
        const cell = map.cells[id];
        if (!cell) continue;
        if (cell.entered && !cell.visited) freeRetryRooms += 1;
        if (cell.type === "treasure" && cell.revealed && !cell.visited) visibleUnclaimedTreasures += 1;
      }

      const runStats = tracker ? tracker.observe(map, state) : null;
      const skipContext = resolveCalibratedSkipContext(map, state, calculator);
      const spriteBases = resolveSpriteBases(map, calculator);
      const previewFloor = floor + previewOffset;

      const renderSig = JSON.stringify([
        floor,
        previewFloor,
        hasTorchCount,
        torchCount,
        torchItemHrid,
        shroudCount,
        shroudItemHrid,
        beaconCount,
        routeInfo,
        freeRetryRooms,
        visibleUnclaimedTreasures,
        runStats,
        spriteBases.skill,
        spriteBases.monster,
        skipContext?.effectiveLevels || null,
        skipContext?.skipThresholds || null
      ]);
      if (!force && renderSig === lastRenderSig && !container.hidden) return;
      lastRenderSig = renderSig;

      const plan = forecast.evaluateCrossFloorPlan({
        currentFloor: floor,
        previewFloor,
        torchCount,
        torchItemHrid,
        shroudCount,
        shroudItemHrid,
        beaconCount,
        currentRouteBilledRooms: routeInfo.billedRooms,
        currentRouteShrouds: routeInfo.routeShrouds,
        swappableWhiteRooms: routeInfo.swappableWhiteRooms,
        freeRetryRooms,
        currentVisibleUnclaimedTreasures: visibleUnclaimedTreasures,
        skipContext
      });

      container.hidden = false;
      const end = plan.endurance;
      badge.textContent = hasTorchCount
        ? `${end.shortZh} ${end.torchCount} (${Math.round(end.preserveRate * 100)}%省把)`
        : "未读到";

      // Endurance row
      endVal.textContent = hasTorchCount ? `期望 ${fmt1(end.expectedRooms)} 间` : "—";
      const rightBits = [];
      if (runStats && runStats.totalSaved > 0) rightBits.push(`已省 ${runStats.totalSaved}`);
      if (freeRetryRooms > 0) rightBits.push(`续打 ${freeRetryRooms}`);
      endRight.textContent = rightBits.join(" · ");
      endRight.hidden = rightBits.length === 0;
      if (hasTorchCount) {
        const endRows = [
          ["90% 稳妥", `${end.p90Rooms} 间`],
          ["期望可进", `${end.expectedRooms.toFixed(1)} 间`, "good"],
          ["10% 欧皇", `${end.p10Rooms} 间`]
        ];
        if (runStats && runStats.totalBilled > 0) {
          endRows.push([
            "本局省把",
            `${runStats.totalSaved}/${runStats.totalBilled} (${fmtPct(runStats.observedPreserveRate)})`
          ]);
        }
        setTip(enduranceBar, {
          title: "火把续航",
          badge: `${end.shortZh} ${end.torchCount}把`,
          tone: "good",
          rows: endRows
        });
      } else {
        setTip(enduranceBar, null);
      }

      // Post-floor carryover & next-floor feasibility row
      const cf = plan.crossFloor;
      statusRow.dataset.tone = cf.verdict;
      if (plan.currentRoute.enterProb < 0.7) {
        statusLeft.textContent = "本层火把告急";
        statusRight.textContent = plan.shroudSwapAdvice.recommended
          ? `斗篷替${plan.shroudSwapAdvice.swapCount}白房 → 够${fmtPct(plan.shroudSwapAdvice.afterProb)}`
          : `够把率 ${fmtPct(plan.currentRoute.enterProb)}`;
      } else {
        statusLeft.textContent = routeInfo.exitCleared
          ? `出口已通 · 余 ${fmt1(plan.carryover.expectedTorches)} 把`
          : `过本层余 ${fmt1(plan.carryover.expectedTorches)} 把`;
        if (cf.verdict === "go") {
          statusRight.textContent = `下层够把 ${fmtPct(cf.nextFloorRushProb)}`;
        } else if (cf.verdict === "tight") {
          statusRight.textContent = `下层偏紧 ${fmtPct(cf.nextFloorRushProb)}`;
        } else {
          statusRight.textContent =
            visibleUnclaimedTreasures > 0
              ? `下层仅${fmtPct(cf.nextFloorRushProb)} · 吃本层${visibleUnclaimedTreasures}宝`
              : `下层仅${fmtPct(cf.nextFloorRushProb)} · 建议收尾`;
        }
      }
      const statusRows = [
        ["本层计费", `${routeInfo.billedRooms} 格 · 够${fmtPct(plan.currentRoute.enterProb)}`],
        ["带入下层", `${plan.carryover.expectedTorches.toFixed(1)} 把`]
      ];
      if (cf.additionalReachableFloors >= 2) {
        statusRows.push(["预计可达", `第 ${cf.estimatedMaxFloor} 层`, "good"]);
      }
      setTip(statusRow, {
        title: "本层 → 下层",
        badge: cf.verdictLabel,
        tone: cf.verdict === "go" ? "good" : cf.verdict === "tight" ? "warn" : "danger",
        rows: statusRows
      });

      // Next-floor concrete tabs
      for (const [offset, btn] of offsetButtons.entries()) {
        btn.textContent = `${floor + offset}层`;
        btn.setAttribute("aria-checked", String(offset === previewOffset));
      }
      const pRed = plan.preview.red;
      const pDem = plan.preview.demand;
      nextTitle.textContent = `第 ${pRed.floor} 层预测`;
      const shroudNote = pDem.rush.expectedShrouds >= 0.5 ? ` · 约 ${fmt1(pDem.rush.expectedShrouds)} 篷` : "";
      nextNeed.textContent = `预计火把 ${fmt1(pDem.rush.expectedTorches)} 把${shroudNote}`;
      if (pRed.knownRoomTypeCount > 0) {
        nextPass.textContent = `通过率 ${fmtPct(pRed.challengePassableProb)}`;
        nextPass.dataset.tone =
          pRed.challengePassableProb >= 0.7 ? "good" : pRed.challengePassableProb >= 0.4 ? "warn" : "danger";
      } else {
        nextPass.textContent = "通过率 —";
        delete nextPass.dataset.tone;
      }
      const nextRows = [
        ["直冲", `${pDem.rush.expectedTorches.toFixed(1)} 把 (稳${pDem.rush.p90Torches})`],
        ["拿宝", `${pDem.balanced.expectedTorches.toFixed(1)} 把 (稳${pDem.balanced.p90Torches})`]
      ];
      if (pRed.knownRoomTypeCount > 0) {
        nextRows.push(["生活 / 战斗可过", `${fmtPct(1 - pRed.skillingRedProb)} / ${fmtPct(1 - pRed.combatRedProb)}`]);
      }
      setTip(nextStat, {
        title: `第 ${pRed.floor} 层`,
        badge: `${pRed.levelRange.min}–${pRed.levelRange.max}级`,
        rows: nextRows
      });

      // Only 0%-passable (always red) and partial-passable rooms are listed; 100%-passable rooms are omitted.
      redList.textContent = "";
      if (pRed.knownRoomTypeCount === 0) {
        const row = el("div", "mwi-lab-torch-chips");
        row.append(el("span", "mwi-lab-torch-chip", "待读取角色跳过阈值"));
        redList.append(row);
      } else if (pRed.alwaysRed.length === 20) {
        const row = el("div", "mwi-lab-torch-chips");
        const chip = el("span", "mwi-lab-torch-chip", "全部 20 种房型不可过");
        chip.dataset.kind = "red";
        row.append(chip);
        redList.append(row);
      } else if (pRed.alwaysRed.length === 0 && pRed.partialRed.length === 0) {
        const row = el("div", "mwi-lab-torch-chips");
        row.append(el("span", "mwi-lab-torch-chip", "全部可过"));
        redList.append(row);
      } else {
        const alwaysRow = buildRedRow("red", "必红", pRed.alwaysRed, spriteBases);
        const partialRow = buildRedRow("partial", "概率", pRed.partialRed, spriteBases);
        redList.append(...[alwaysRow, partialRow].filter(Boolean));
      }

      options.onLayoutChange?.();
    }

    function update(context) {
      lastContext = context || null;
      render(false);
    }

    function hide() {
      lastContext = null;
      lastRenderSig = null;
      container.hidden = true;
    }

    function destroy() {
      hide();
      tracker?.reset();
      container.remove();
      style.remove();
    }

    return {
      element: container,
      update,
      hide,
      destroy,
      getTrackerSnapshot: () => tracker?.snapshot?.() || null
    };
  }

  root.MwiLabyrinthTorchView = { create, summarizeActiveRoute, resolveCalibratedSkipContext };
  if (typeof module === "object" && module.exports) module.exports = root.MwiLabyrinthTorchView;
})(globalThis);
