(function (root) {
  "use strict";
  const css = `
.mwi-labyrinth-map-group{display:flex!important;justify-content:safe center!important;align-items:flex-start!important;gap:20px!important;width:100%;box-sizing:border-box;overflow-x:auto;}
.mwi-labyrinth-map-group > [class*="LabyrinthPanel_roomGrid"]{flex:none;margin:0!important;}
.mwi-labyrinth-map-group > #mwi-labyrinth-planner{position:static!important;flex:0 0 280px;width:280px;max-width:100%;margin:0;}
.mwi-labyrinth-map-group > #mwi-labyrinth-planner .mwi-lab-content{max-height:none;overflow:visible;}
.mwi-labyrinth-map-group[data-mwi-labyrinth-stacked="true"]{flex-direction:column;align-items:safe center!important;}
.mwi-labyrinth-map-group[data-mwi-labyrinth-stacked="true"] > #mwi-labyrinth-planner{flex:none;}

#mwi-labyrinth-planner { position:fixed; z-index:25; width:264px; max-width:calc(100vw - 16px); color:#eeeef5; background:#23243a; border:1px solid #555979; border-radius:6px; text-align:left; padding:10px; font:13px/1.5 system-ui,sans-serif; font-variant-numeric:tabular-nums; box-sizing:border-box; }
#mwi-labyrinth-planner .mwi-lab-launcher { display:flex; align-items:center; justify-content:space-between; gap:24px; width:100%; color:inherit; background:transparent; border:0; padding:2px 0; font:inherit; cursor:pointer; text-align:left; }
#mwi-labyrinth-planner .mwi-lab-launcher strong { font-size:14px; }
#mwi-labyrinth-planner .mwi-lab-content { max-height:65vh; overflow:auto; padding-top:16px; scrollbar-color:#747b9c #23243a; }
#mwi-labyrinth-planner .mwi-lab-route-section h3 { margin:0 0 8px; font-size:13px; }
#mwi-labyrinth-planner .mwi-lab-route-section p { margin:0 0 8px; overflow-wrap:anywhere; }
#mwi-labyrinth-planner [hidden] { display:none; }
#mwi-labyrinth-planner .mwi-lab-muted { color:#c1c4d8; font-size:12px; }
#mwi-labyrinth-planner .mwi-lab-route-section label { display:flex; align-items:center; gap:6px; margin-top:12px; font-size:12px; }
#mwi-labyrinth-planner input { accent-color:#91d8e4; }
#mwi-labyrinth-planner :focus-visible { outline:2px solid #9bdfe9; outline-offset:2px; }
[data-mwi-lab-grid="true"] { position:relative!important; }
.mwi-lab-path-svg { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; z-index:3; transition:opacity .16s ease; }
[data-mwi-lab-native-yield="true"] :is(.mwi-lab-route, .mwi-lab-path-svg, .mwi-lab-beacon-range, .mwi-lab-beacon-pin, .mwi-lab-entered-tick) { opacity:.22!important; }
[data-mwi-lab-native-yield="true"] [data-mwi-lab-beacon-center]::before { opacity:.22!important; }
.mwi-lab-route { position:absolute; inset:1px; grid-area:auto; color:#6de2d6; border-radius:3px; border:1.5px dashed rgba(109,226,214,.85); pointer-events:none; z-index:4; box-sizing:border-box; transition:opacity .14s ease; }
.mwi-lab-route[data-known="true"] { border-style:solid; border-color:currentColor; box-shadow:inset 0 0 6px rgba(109,226,214,.10); }
.mwi-lab-route[data-batch-later="true"] { opacity:.68; }
.mwi-lab-route[data-treasure="true"] { color:#f2c96d; border-color:#f2c96d; box-shadow:inset 0 0 8px rgba(242,201,109,.14); }
.mwi-lab-route[data-treasure="true"][data-known="false"] { border-style:dashed; box-shadow:none; }
.mwi-lab-route[data-force="true"] { color:#ff9e4f; border-style:solid; border-color:#ff9e4f; background:repeating-linear-gradient(-45deg,rgba(255,158,79,.15) 0 3px,rgba(255,158,79,.03) 3px 6px); box-shadow:inset 0 0 8px rgba(255,158,79,.14); }
.mwi-lab-route[data-force-ref="true"] { color:#f47a7a; border-style:dashed; border-color:#f47a7a; background:repeating-linear-gradient(-45deg,rgba(244,122,122,.14) 0 3px,transparent 3px 6px); box-shadow:none; }
.mwi-lab-route[data-grind="true"] { color:#e8b85a; border-style:solid; border-color:#e8b85a; box-shadow:inset 2px 0 0 rgba(239,75,75,.7); }
.mwi-lab-route[data-next-focus="true"] { border-width:2px; box-shadow:0 0 0 1px rgba(67,196,173,.45),inset 0 0 10px rgba(109,226,214,.24); animation:mwiLabNextPulse 2.2s ease-in-out infinite; }
.mwi-lab-route[data-force="true"][data-next-focus="true"] { box-shadow:0 0 0 1px rgba(255,158,79,.5),inset 0 0 10px rgba(255,158,79,.26); }
@keyframes mwiLabNextPulse { 0%,100%{filter:brightness(1);} 50%{filter:brightness(1.26);} }
@media (prefers-reduced-motion: reduce) { .mwi-lab-route[data-next-focus="true"] { animation:none; } }
.mwi-lab-route b { position:absolute; left:0; top:0; z-index:6; min-width:13px; height:13px; padding:0 2.5px; box-sizing:border-box; border:1px solid currentColor; border-radius:3px; background:#131624; color:inherit; font:800 9px/11px system-ui,-apple-system,sans-serif; text-align:center; white-space:nowrap; box-shadow:0 1px 2px rgba(0,0,0,.65); }
.mwi-lab-route b[data-center="true"] { min-width:20px; height:20px; padding:0 5px; border-radius:10px; font-size:12px; line-height:18px; }
.mwi-lab-route[data-next-focus="true"] b { background:#6de2d6; color:#0e1d1c; border-color:#b7f6ef; }
.mwi-lab-route[data-force="true"] b { background:#331f10; color:#ffd09e; border-color:#ff9e4f; border-radius:2px 5px 2px 5px; padding:0 2px; font-size:8.5px; }
.mwi-lab-route[data-force="true"][data-next-focus="true"] b { background:#ff9e4f; color:#1f1206; border-color:#ffd3a3; }
.mwi-lab-route[data-force-ref="true"] b { background:#2f1418; color:#ffb0b0; border-color:#f47a7a; border-style:dashed; border-radius:2px 5px 2px 5px; }
.mwi-lab-route[data-treasure="true"] b { background:#2b2312; color:#f2c96d; border-color:#f2c96d; }
.mwi-lab-route[data-treasure="true"][data-strategy="gain"] b { background:#f2c96d; color:#1e1608; }
.mwi-lab-route b[hidden] { display:none; }
.mwi-lab-route[data-overflow="true"]::after { content:""; position:absolute; top:1px; right:1px; width:5px; height:5px; border-radius:50%; background:currentColor; }
.mwi-lab-entered-tick { position:absolute; left:1px; top:16px; grid-area:auto; width:2.5px; height:12px; border-radius:2px; z-index:5; pointer-events:none; background:rgba(215,224,245,.82); transition:opacity .14s ease; }
.mwi-lab-entered-tick[data-failed="true"] { background:#ff7a8a; box-shadow:0 0 4px rgba(255,122,138,.5); }
[data-mwi-lab-beacon-center] > .mwi-lab-entered-tick { display:none; }
#mwi-labyrinth-planner .mwi-lab-beacon-advice { color:#efc778; }
#mwi-labyrinth-planner .mwi-lab-route-card{flex-direction:column;align-items:stretch;gap:7px;}
#mwi-labyrinth-planner .mwi-lab-route-row{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;}
#mwi-labyrinth-planner .mwi-lab-strategy-row{display:flex;align-items:center;justify-content:space-between;gap:6px;min-width:0;}
#mwi-labyrinth-planner .mwi-lab-strategy-label{font-size:12px;color:#9da6be;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-strategy-group{display:flex;align-items:center;background:#24283f;border-radius:6px;padding:2px;gap:2px;flex:1 1 auto;min-width:0;}
#mwi-labyrinth-planner .mwi-lab-strategy-btn{flex:1 1 0;min-width:0;min-height:24px;height:24px;padding:0 4px;border:0;border-radius:4px;background:transparent;color:#9da6be;font-size:12px;font-weight:600;line-height:24px;white-space:nowrap;}
#mwi-labyrinth-planner .mwi-lab-strategy-btn:hover:not(:disabled){background:#343b55;color:#edf0fa;border:0;}
#mwi-labyrinth-planner .mwi-lab-strategy-btn[aria-checked="true"]{background:#43c4ad;color:#10201f;}
#mwi-labyrinth-planner .mwi-lab-strategy-btn[data-strategy="off"][aria-checked="true"]{background:#3a415d;color:#edf0fa;}
#mwi-labyrinth-planner .mwi-lab-gain-suggest{margin:0;padding:4px 7px;border-radius:5px;background:rgba(233,196,135,.12);border:1px solid rgba(233,196,135,.35);color:#e9c487;font-size:11px;line-height:1.35;}
#mwi-labyrinth-planner .mwi-lab-next-action{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 8px;border-radius:6px;background:rgba(67,196,173,.12);border:1px solid rgba(67,196,173,.3);font-size:12px;}
#mwi-labyrinth-planner .mwi-lab-next-action strong{font-size:12px;font-weight:700;color:#91dfcb;line-height:1.25;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
#mwi-labyrinth-planner .mwi-lab-next-gain{flex:0 0 auto;padding:1px 6px;border-radius:4px;background:rgba(67,196,173,.2);color:#91dfcb;font-size:11px;font-weight:700;line-height:1.4;}
`;

  function fallbackMigrate(rawV2, rawV1) {
    const parse = (raw) => {
      if (typeof raw !== "string" || !raw.trim()) return null;
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
      } catch {
        return null;
      }
    };
    const v2 = parse(rawV2);
    if (v2) {
      const automatic = typeof v2.automatic === "boolean" ? v2.automatic : true;
      const ov = v2.override;
      const valid = ov && typeof ov.key === "string" && ["off", "speed", "gain"].includes(ov.value);
      return { automatic, override: valid ? { key: ov.key, value: ov.value } : null, migratedFromV1: false };
    }
    const v1 = parse(rawV1);
    if (v1) {
      const automatic = typeof v1.automatic === "boolean" ? v1.automatic : true;
      const ov = v1.override;
      const valid = ov && typeof ov.key === "string" && typeof ov.value === "boolean";
      return {
        automatic,
        override: valid ? { key: ov.key, value: ov.value ? "speed" : "off" } : null,
        migratedFromV1: true
      };
    }
    return { automatic: true, override: null, migratedFromV1: false };
  }

  function fallbackResolveStrategy({ automatic = true, stopBeforeFloor = null, floor = null, override = null }) {
    if (override === "off" || override === "speed" || override === "gain") return override;
    if (!automatic) return "off";
    if (stopBeforeFloor === null || (Number.isSafeInteger(floor) && floor > 0 && floor < stopBeforeFloor))
      return "speed";
    return "off";
  }

  function fallbackAdaptSpeed(map, coreResult) {
    const size = map?.size || 8;
    const route = coreResult?.main || coreResult?.breakthrough || null;
    const steps = [];
    if (route && Array.isArray(route.path)) {
      let number = 0;
      const seen = new Set();
      for (const id of route.path) {
        const cell = map.cells[id];
        const forced = Boolean(route.forcedRooms?.includes(id));
        if (!cell || id === route.source || cell.visited || (cell.entered && !forced) || seen.has(id)) continue;
        seen.add(id);
        if (!cell.entered) number++;
        const known = Boolean(cell.revealed && cell.passable === true);
        steps.push({
          id,
          order: cell.entered ? null : number,
          action: forced ? "shroud" : "clear",
          certainty: known ? "known" : "branch",
          known,
          entered: Boolean(cell.entered),
          forceChance: forced ? cell.forceChance : undefined
        });
      }
    }
    const treasures = (coreResult?.treasures || []).map((tr, i) => ({
      id: tr.target,
      included: i === 0,
      source: tr.source,
      path: tr.path,
      cost: tr.cost
    }));
    const first = steps[0] || null;
    return {
      strategy: "speed",
      stage: "instant",
      steps,
      treasures,
      beacon: null,
      next: first
        ? {
            type: first.action === "shroud" ? "shroud" : "enter",
            id: first.id,
            label:
              first.action === "shroud"
                ? `斗篷 (${first.id % size},${Math.floor(first.id / size)})`
                : `下一格 (${first.id % size},${Math.floor(first.id / size)})`
          }
        : null,
      meta: {
        forceStatus: coreResult?.forceStatus || "",
        source: route?.source ?? null,
        rawPath: Array.isArray(route?.path) ? route.path : []
      }
    };
  }

  function create(document) {
    const routePlanApi = root.MwiLabyrinthRoutePlan || null;
    const style = document.createElement("style");
    style.id = "mwi-labyrinth-style";
    style.textContent =
      css +
      `
#mwi-labyrinth-planner .mwi-lab-map-zoom{display:flex;align-items:center;gap:8px;margin:10px 0;}
#mwi-labyrinth-planner .mwi-lab-map-zoom > span{white-space:nowrap;font-size:12px;margin:0;}
#mwi-labyrinth-planner .mwi-lab-map-zoom > span{margin-right:auto;}
#mwi-labyrinth-planner .mwi-lab-map-zoom button{min-width:50px;padding:4px;font-variant-numeric:tabular-nums;}
`;
    document.head.append(style);
    root.MwiLabyrinthTheme.install(document);
    const panel = document.createElement("section");
    panel.id = "mwi-labyrinth-planner";
    panel.setAttribute("aria-label", "迷宫助手：路径规划与房间计算");

    const toggleLabel = document.createElement("label"),
      toggle = document.createElement("input"),
      toggleText = document.createElement("span");
    toggle.type = "checkbox";
    toggle.checked = true;
    toggleText.textContent = "自动路线";
    toggleLabel.className = "mwi-lab-pill-toggle";
    toggleLabel.dataset.checked = "true";
    toggleLabel.append(toggle, toggleText);

    const floorLabel = document.createElement("label"),
      floorInput = document.createElement("input"),
      floorHelp = document.createElement("p"),
      displayError = document.createElement("p");
    floorLabel.className = "mwi-lab-floor-setting";
    floorInput.type = "number";
    floorInput.min = "1";
    floorInput.step = "1";
    floorInput.placeholder = "不限";
    floorInput.id = "mwi-labyrinth-route-stop-floor";
    floorHelp.id = "mwi-labyrinth-route-floor-help";
    floorHelp.className = "mwi-lab-muted";
    floorInput.setAttribute("aria-describedby", floorHelp.id);
    floorLabel.append("速通至第", floorInput, "层");
    floorInput.setAttribute("aria-label", "快速通过至第几层");
    displayError.className = "mwi-lab-display-error";
    displayError.setAttribute("role", "status");
    displayError.hidden = true;

    const topRow = document.createElement("div");
    topRow.className = "mwi-lab-route-row";
    topRow.append(toggleLabel, floorLabel);

    // Three-way per-floor strategy selector (replaces old "本层" toggle and "深层规划" button).
    const strategyRow = document.createElement("div");
    strategyRow.className = "mwi-lab-strategy-row";
    const strategyLabel = document.createElement("span");
    strategyLabel.className = "mwi-lab-strategy-label";
    strategyLabel.textContent = "本层策略";
    const strategyGroup = document.createElement("div");
    strategyGroup.className = "mwi-lab-strategy-group";
    strategyGroup.setAttribute("role", "radiogroup");
    strategyGroup.setAttribute("aria-label", "本层策略");

    const strategyButtons = new Map();
    for (const [value, text] of [
      ["off", "隐藏"],
      ["speed", "速通"],
      ["gain", "收益"]
    ]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mwi-lab-strategy-btn";
      btn.dataset.strategy = value;
      btn.textContent = text;
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", "false");
      strategyGroup.append(btn);
      strategyButtons.set(value, btn);
    }
    strategyRow.append(strategyLabel, strategyGroup);

    const routeCard = document.createElement("div");
    routeCard.className = "mwi-lab-card mwi-lab-route-card";
    routeCard.append(topRow, strategyRow);

    const suggestBox = document.createElement("p");
    suggestBox.className = "mwi-lab-gain-suggest";
    suggestBox.setAttribute("role", "status");
    suggestBox.hidden = true;
    suggestBox.textContent = "建议：本层可能需要收益规划";

    const nextBox = document.createElement("div");
    nextBox.className = "mwi-lab-next-action";
    nextBox.hidden = true;
    const nextTitle = document.createElement("strong");
    const nextGain = document.createElement("span");
    nextGain.className = "mwi-lab-next-gain";
    nextGain.hidden = true;
    nextBox.append(nextTitle, nextGain);
    // Numbers that found no free spot inside their room are listed here instead.
    const hiddenOrderBox = document.createElement("p");
    hiddenOrderBox.className = "mwi-lab-muted mwi-lab-route-hidden-order";
    hiddenOrderBox.hidden = true;

    const note = document.createElement("p");
    note.className = "mwi-lab-muted mwi-lab-route-notice";
    const content = document.createElement("div"),
      launcher = document.createElement("header");
    content.className = "mwi-lab-content";
    content.id = "mwi-labyrinth-content";
    const routeSection = document.createElement("section"),
      calculationSlot = document.createElement("div"),
      launcherTitle = document.createElement("strong");
    routeSection.className = "mwi-lab-route-section";
    routeSection.append(routeCard, floorHelp, displayError, suggestBox, nextBox, hiddenOrderBox, note);

    const zoomKey = "mwi-labyrinth:map-zoom:v1";
    let zoomPercent = 100,
      zoomGrid = null,
      originalZoom = "",
      originalZoomPriority = "";
    try {
      const saved = Number(document.defaultView.localStorage.getItem(zoomKey));
      if (Number.isInteger(saved) && saved >= 50 && saved <= 200) zoomPercent = saved;
    } catch {
      /* Storage may be unavailable; zoom still works for this session. */
    }
    const zoomControls = document.createElement("div"),
      zoomLabel = document.createElement("span"),
      zoomMinus = document.createElement("button"),
      zoomPlus = document.createElement("button"),
      zoomReset = document.createElement("button");
    zoomControls.className = "mwi-lab-map-zoom";
    zoomLabel.className = "mwi-lab-zoom-label";
    zoomLabel.textContent = "地图大小";
    zoomControls.setAttribute("role", "group");
    zoomControls.setAttribute("aria-label", "地图大小");
    for (const [button, label, symbol] of [
      [zoomMinus, "缩小地图", "−"],
      [zoomPlus, "放大地图", "+"]
    ]) {
      button.type = "button";
      button.textContent = symbol;
      button.setAttribute("aria-label", label);
      button.title = `${label} 10%`;
    }
    zoomReset.type = "button";
    zoomReset.title = "恢复 100%";
    zoomReset.setAttribute("aria-label", "恢复地图大小至 100%");
    function syncZoom() {
      zoomMinus.disabled = !zoomGrid || zoomPercent <= 50;
      zoomPlus.disabled = !zoomGrid || zoomPercent >= 200;
      zoomReset.disabled = !zoomGrid;
      zoomReset.textContent = `${zoomPercent}%`;
      if (zoomGrid) {
        if (zoomPercent === 100) {
          if (originalZoom) zoomGrid.style.setProperty("zoom", originalZoom, originalZoomPriority);
          else zoomGrid.style.removeProperty("zoom");
        } else zoomGrid.style.setProperty("zoom", `${zoomPercent}%`);
      }
    }
    function attachZoom(grid) {
      if (grid === zoomGrid) return;
      if (zoomGrid) {
        if (originalZoom) zoomGrid.style.setProperty("zoom", originalZoom, originalZoomPriority);
        else zoomGrid.style.removeProperty("zoom");
      }
      zoomGrid = grid || null;
      originalZoom = zoomGrid?.style.getPropertyValue("zoom") || "";
      originalZoomPriority = zoomGrid?.style.getPropertyPriority("zoom") || "";
      syncZoom();
    }
    function setZoom(value) {
      zoomPercent = Math.max(50, Math.min(200, value));
      syncZoom();
      schedulePosition();
      try {
        document.defaultView.localStorage.setItem(zoomKey, String(zoomPercent));
      } catch {
        zoomReset.title = "恢复 100%（当前缩放仅在本次页面有效）";
      }
    }
    zoomMinus.addEventListener("click", () => setZoom(zoomPercent - 10));
    zoomPlus.addEventListener("click", () => setZoom(zoomPercent + 10));
    zoomReset.addEventListener("click", () => setZoom(100));
    zoomControls.append(zoomLabel, zoomMinus, zoomReset, zoomPlus);
    syncZoom();

    let lastMap,
      lastResult,
      lastState = null,
      lastCalculator = null,
      activeGainPlan = null,
      gainStatus = null,
      anchor,
      layoutHost = null,
      frame = null;

    const beaconView = root.MwiLabyrinthBeaconView.create(document, schedulePosition, {
      onQuantityChange() {
        if (effectiveStrategy() === "gain" && lastMap) {
          deepView?.update(lastMap, lastState, lastCalculator, true);
        }
      }
    });

    const deepView = root.MwiLabyrinthDeepPlannerView
      ? root.MwiLabyrinthDeepPlannerView.create(document, {
          onLayoutChange: schedulePosition,
          getMaxBeacons: () => beaconView.getPlannedQuantity?.(),
          onPlan(plan, status = null) {
            activeGainPlan = plan;
            gainStatus = status;
            if (effectiveStrategy() === "gain") {
              beaconView.setGainBeacon?.(plan?.beacon || null);
              draw();
              position();
            }
          }
        })
      : null;

    if (deepView) {
      routeSection.append(deepView.element);
    }
    routeSection.append(beaconView.element);
    calculationSlot.id = "mwi-labyrinth-calculation-slot";
    content.append(routeSection, calculationSlot);

    const launcherHead = document.createElement("div");
    launcherHead.className = "mwi-lab-launcher-head";
    launcher.className = "mwi-lab-launcher";
    launcherTitle.textContent = "迷宫助手";
    launcherHead.append(launcherTitle);
    const companionLauncher = root.MwiLabyrinthCompanion?.createLauncherIntegration?.(document) || null;
    if (companionLauncher?.button) launcherHead.append(companionLauncher.button);
    launcher.append(launcherHead, zoomControls);
    if (companionLauncher?.popover) launcher.append(companionLauncher.popover);
    panel.append(launcher, content);

    const win = document.defaultView;
    const displayKey = "mwi-labyrinth:route-stop-before-floor:v1";
    let stopBeforeFloor = null,
      floorOverride = null,
      currentFloorKey = null;
    try {
      const stored = Number(win.localStorage.getItem(displayKey));
      if (Number.isSafeInteger(stored) && stored >= 1) stopBeforeFloor = stored;
    } catch {
      /* The current session remains usable when storage is unavailable. */
    }

    const routeKeyV1 = "mwi-labyrinth:route-display:v1";
    const routeKeyV2 = "mwi-labyrinth:route-display:v2";
    let savedRoute = { automatic: true, override: null };
    try {
      const migrated = (routePlanApi?.migrateRouteDisplayStorage || fallbackMigrate)(
        win.localStorage.getItem(routeKeyV2),
        win.localStorage.getItem(routeKeyV1)
      );
      savedRoute = { automatic: migrated.automatic, override: migrated.override };
      if (migrated.migratedFromV1) {
        try {
          win.localStorage.setItem(routeKeyV2, JSON.stringify(savedRoute));
        } catch {
          /* Ignore write error during migration. */
        }
      }
    } catch {
      /* Invalid or unavailable storage keeps defaults. */
    }
    toggle.checked = savedRoute.automatic;
    toggleLabel.dataset.checked = String(toggle.checked);

    function saveRoute() {
      savedRoute = {
        automatic: toggle.checked,
        override:
          typeof currentFloorKey === "string" &&
          (floorOverride === "off" || floorOverride === "speed" || floorOverride === "gain")
            ? { key: currentFloorKey, value: floorOverride }
            : null
      };
      try {
        win.localStorage.setItem(routeKeyV2, JSON.stringify(savedRoute));
      } catch {
        displayError.textContent = "设置未能保存，刷新后需重新设置。";
        displayError.hidden = false;
      }
    }
    floorInput.value = stopBeforeFloor === null ? "" : String(stopBeforeFloor);

    const panelLayout = root.MwiLabyrinthPanelLayout.create(document, {
      panel,
      launcher,
      content,
      reposition: position,
      closePopover: () => companionLauncher?.close?.()
    });
    function position() {
      if (!root.MwiLabyrinthSidebar.enabled && !anchor?.isConnected) return;
      panelLayout.position();
      if (root.MwiLabyrinthSidebar.enabled) {
        panel.hidden = false;
        return;
      }
      if (!anchor?.isConnected || !panel.isConnected) return;
      panel.hidden = anchor.getClientRects().length === 0;
      if (panelLayout.floating()) {
        layoutHost.dataset.mwiLabyrinthStacked = "false";
        return;
      }
      if (panel.parentElement !== layoutHost) layoutHost.prepend(panel);
      const width = anchor.getBoundingClientRect().width;
      layoutHost.dataset.mwiLabyrinthStacked = String(width + 300 > layoutHost.clientWidth);
    }

    function schedulePosition() {
      if (frame !== null) return;
      frame = win.requestAnimationFrame(() => {
        frame = null;
        position();
      });
    }
    function onScroll(event) {
      if (!anchor?.isConnected) return;
      const target = event?.target;
      if (
        target &&
        target !== document &&
        target !== win &&
        typeof target.contains === "function" &&
        !target.contains(anchor)
      ) {
        return;
      }
      schedulePosition();
    }
    win.addEventListener("resize", schedulePosition);
    win.addEventListener("scroll", onScroll, true);
    function mount(grid, { reposition = true } = {}) {
      anchor = grid;
      if (!root.MwiLabyrinthSidebar.enabled) {
        const nextHost = grid?.parentElement;
        if (nextHost && layoutHost !== nextHost) {
          releaseLayout();
          layoutHost = nextHost;
          layoutHost.classList.add("mwi-labyrinth-map-group");
          resizeObserver?.observe(layoutHost);
          resizeObserver?.observe(grid);
          resizeObserver?.observe(panel);
        }
        if (layoutHost && !panelLayout.floating() && panel.parentElement !== layoutHost) layoutHost.prepend(panel);
        if (reposition) position();
        return;
      }
      const sidebar = root.MwiLabyrinthSidebar.ensure(document);
      sidebar.mount();
      if (panel.parentElement !== sidebar.slots.planner) sidebar.slots.planner.append(panel);
      if (reposition) position();
    }
    const resizeObserver = typeof win.ResizeObserver === "function" ? new win.ResizeObserver(schedulePosition) : null;
    function releaseLayout() {
      resizeObserver?.disconnect();
      layoutHost?.classList.remove("mwi-labyrinth-map-group");
      if (layoutHost) delete layoutHost.dataset.mwiLabyrinthStacked;
      layoutHost = null;
    }
    function detach() {
      panelLayout.cancelDrag();
      releaseLayout();
      anchor = null;
      panel.remove();
    }

    function clear() {
      document.querySelectorAll(".mwi-lab-route, .mwi-lab-path-svg").forEach((e) => e.remove());
      hiddenOrderBox.hidden = true;
      beaconView.setNextFocus?.(null);
    }
    function clearEnteredTicks() {
      document.querySelectorAll(".mwi-lab-entered-tick").forEach((e) => e.remove());
    }
    function clearGridAttrs() {
      document.querySelectorAll("[data-mwi-lab-grid],[data-mwi-lab-native-yield]").forEach((g) => {
        g.removeAttribute("data-mwi-lab-grid");
        g.removeAttribute("data-mwi-lab-native-yield");
      });
    }
    function syncGridState(map) {
      if (!map?.grid) return;
      map.grid.setAttribute("data-mwi-lab-grid", "true");
      if (map.beaconMode || map.shroudMode) map.grid.setAttribute("data-mwi-lab-native-yield", "true");
      else map.grid.removeAttribute("data-mwi-lab-native-yield");
    }
    function syncEnteredTicks(map) {
      if (!map?.nodes || !map?.cells) {
        clearEnteredTicks();
        return;
      }
      const activeNodes = new Set(map.nodes);
      for (const stale of document.querySelectorAll(".mwi-lab-entered-tick")) {
        if (!activeNodes.has(stale.parentElement)) stale.remove();
      }
      for (let id = 0; id < map.cells.length; id++) {
        const cell = map.cells[id],
          node = map.nodes[id];
        if (!node?.isConnected) continue;
        const existing = [...node.children].find((c) => c.classList?.contains("mwi-lab-entered-tick"));
        const want = Boolean(cell && !cell.visited && cell.revealed && cell.entered);
        if (!want) {
          existing?.remove();
          continue;
        }
        const failed = String(Boolean(cell.failed));
        if (existing) {
          if ((existing.dataset.failed || "false") !== failed) existing.dataset.failed = failed;
          continue;
        }
        const tick = document.createElement("span");
        tick.className = "mwi-lab-entered-tick";
        tick.setAttribute("aria-hidden", "true");
        tick.dataset.failed = failed;
        node.append(tick);
      }
    }

    const routeLayoutKeys = new WeakMap();
    function isNonBlockingOverlay(node) {
      return (
        Boolean(node.closest?.(".mwi-lab-route")) ||
        node.classList?.contains("mwi-lab-beacon-range") ||
        node.classList?.contains("mwi-lab-entered-tick")
      );
    }
    // Leaf content (level, icon, win-rate badge, native labels, beacon pins) the chip must not cover.
    function routeLayoutKey(cell) {
      let leaves = 0,
        text = 0;
      for (const n of cell.querySelectorAll("*"))
        if (!isNonBlockingOverlay(n) && n.childElementCount === 0) {
          leaves++;
          text += n.textContent.length;
        }
      const centerFlag = cell.hasAttribute("data-mwi-lab-beacon-center") ? "1" : "0";
      return `${leaves}|${text}|${centerFlag}|${cell.offsetWidth}|${lastMap?.grid?.style?.zoom || ""}`;
    }
    // Batch DOM reads before writes across all route chips to avoid per-chip layout thrashing.
    function layoutRouteChips(force = false) {
      const markers = [...document.querySelectorAll(".mwi-lab-route")];
      const work = [];
      const placedByMarker = new Map();

      // Phase 0: Check keys (read) and collect markers requiring layout.
      for (const marker of markers) {
        const cell = marker.parentElement;
        const chip = marker.firstElementChild;
        if (!cell || !chip) {
          placedByMarker.set(marker, true);
          continue;
        }
        const key = routeLayoutKey(cell);
        if (!force && routeLayoutKeys.get(marker) === key) {
          placedByMarker.set(marker, marker.dataset.overflow !== "true");
          continue;
        }
        routeLayoutKeys.set(marker, key);
        const hiddenByQueue = !chip.textContent || Boolean(cell.querySelector('[class*="LabyrinthPanel_queueNumber"]'));
        work.push({ marker, cell, chip, hiddenByQueue });
      }

      // Phase 1: Batch prep writes (reset overflow/center/hidden).
      const active = [];
      for (const item of work) {
        item.marker.dataset.overflow = "false";
        delete item.chip.dataset.center;
        item.chip.hidden = item.hiddenByQueue;
        if (item.hiddenByQueue) {
          placedByMarker.set(item.marker, true);
        } else {
          active.push(item);
        }
      }

      // Phase 2: Batch geometry reads for cells & occupied elements.
      const measurable = [];
      for (const item of active) {
        const { cell } = item;
        const rect = cell.getBoundingClientRect();
        const ow = cell.offsetWidth;
        const oh = cell.offsetHeight;
        if (!rect.width || !rect.height || !ow || !oh) {
          placedByMarker.set(item.marker, true);
          continue;
        }
        const sx = rect.width / ow,
          sy = rect.height / oh,
          ox = rect.left + cell.clientLeft * sx,
          oy = rect.top + cell.clientTop * sy,
          W = cell.clientWidth,
          H = cell.clientHeight;
        const occupied = [...cell.querySelectorAll("*")]
          .filter((n) => !isNonBlockingOverlay(n) && (n.childElementCount === 0 || n.matches("svg,img,canvas")))
          .map((n) => {
            const r = n.getBoundingClientRect();
            if (!r.width || !r.height) return null;
            const isIcon = n.matches("svg,img,canvas") || Boolean(n.closest?.('[class*="LabyrinthPanel_roomIcon"]'));
            const pad = isIcon && W <= 56 ? Math.min(4.5, (r.width / sx) * 0.24) : 0;
            return {
              isIcon,
              left: (r.left - ox) / sx + pad,
              right: (r.right - ox) / sx - pad,
              top: (r.top - oy) / sy + pad,
              bottom: (r.bottom - oy) / sy - pad
            };
          })
          .filter((r) => r && r.right > r.left && r.bottom > r.top);
        const canCenter = !occupied.length && !cell.hasAttribute("data-mwi-lab-beacon-center");
        item.W = W;
        item.H = H;
        item.occupied = occupied;
        item.canCenter = canCenter;
        measurable.push(item);
      }

      // Phase 3: Batch data-center writes before reading chip sizes.
      for (const item of measurable) {
        if (item.canCenter) item.chip.dataset.center = "true";
      }

      // Phase 4: Batch chip dimension reads.
      for (const item of measurable) {
        item.cw = item.chip.offsetWidth;
        item.ch = item.chip.offsetHeight;
      }

      // Phase 5: Pure slot calculation & batched position/overflow writes.
      const inset = 1; // .mwi-lab-route sits 1px inside the cell.
      const m = 2;
      for (const item of measurable) {
        const { W, H, cw, ch, occupied, canCenter, chip, marker } = item;
        // Deterministic TR -> MR single-axis priority before other fallback slots.
        const slots = canCenter
          ? [[(W - cw) / 2, (H - ch) / 2]]
          : [
              [W - cw - m, m],
              [W - cw - m, Math.max(14, (H - ch) / 2)],
              [m, Math.max(m, H - ch - 15)],
              [m, (H - ch) / 2],
              [m, m],
              [m, H - ch - m],
              [(W - cw) / 2, H - ch - m],
              [(W - cw) / 2, m],
              [W - cw - m, H - ch - m]
            ];
        const gap = W <= 56 ? 0 : 1;
        const fits = (list) =>
          slots.find(
            ([x, y]) =>
              x >= 0 &&
              y >= 0 &&
              x + cw <= W &&
              y + ch <= H &&
              !list.some(
                (r) => x < r.right + gap && x + cw > r.left - gap && y < r.bottom + gap && y + ch > r.top - gap
              )
          );
        // Pass 1: avoid all content including icons. Pass 2 (compact 46px cells): keep text/badges clear over hiding.
        const slot = fits(occupied) || (W <= 56 ? fits(occupied.filter((r) => !r.isIcon)) : null);
        if (!slot) {
          chip.hidden = true;
          marker.dataset.overflow = "true";
          placedByMarker.set(marker, false);
        } else {
          chip.style.left = `${slot[0] - inset}px`;
          chip.style.top = `${slot[1] - inset}px`;
          placedByMarker.set(marker, true);
        }
      }

      const hidden = [];
      for (const marker of markers) {
        const placed = placedByMarker.get(marker) !== false;
        const id = Number(marker.dataset.cellId);
        if (!placed && Number.isInteger(id) && lastMap?.size)
          hidden.push(
            `${marker.firstElementChild.textContent} (${id % lastMap.size},${Math.floor(id / lastMap.size)})`
          );
      }
      hiddenOrderBox.textContent = hidden.length ? `序号未显示：${hidden.join(" · ")}` : "";
      hiddenOrderBox.hidden = !hidden.length;
    }

    function effectiveStrategy() {
      const resolve = routePlanApi?.resolveFloorStrategy || fallbackResolveStrategy;
      const chosen = resolve({
        automatic: toggle.checked,
        stopBeforeFloor,
        floor: lastMap?.floor ?? null,
        override: floorOverride
      });
      if (chosen === "gain" && !deepView) return "speed";
      return chosen;
    }

    function updateDisplayControls() {
      const strategy = effectiveStrategy();
      const hasMap = Boolean(lastMap && lastResult);
      for (const [val, btn] of strategyButtons.entries()) {
        const selected = strategy === val;
        btn.setAttribute("aria-checked", String(selected));
        btn.dataset.active = String(selected);
        btn.disabled = !hasMap || (val === "gain" && !deepView);
      }
      floorHelp.hidden = !(lastMap && stopBeforeFloor !== null && lastMap.floor == null);
      floorHelp.textContent = floorHelp.hidden ? "" : "暂未识别当前层，可手动选择本层策略";

      // Conditional read-only gain suggestion (design §4.1; never auto-enables).
      if (hasMap && deepView && routePlanApi?.shouldSuggestGainStrategy && strategy !== "gain") {
        const roomEvaluations =
          lastCalculator?.getRoomEvaluations?.(lastMap.floorKey) ||
          lastCalculator?.context?.getRoomEvaluations?.(lastMap.floorKey) ||
          null;
        const domTreasure = root.MwiLabyrinthDeepPlannerView?.parseDomTreasureCount?.(document, lastMap.grid) || null;
        const labRem = lastState?.characterLabyrinth?.remainingTreasureRooms;
        const treasureRemaining = domTreasure ? domTreasure.remaining : Number.isInteger(labRem) ? labRem : null;
        const check = routePlanApi.shouldSuggestGainStrategy({
          strategy,
          speedResult: lastResult,
          map: lastMap,
          treasureRemaining,
          roomEvaluations
        });
        suggestBox.hidden = !check.suggest;
      } else {
        suggestBox.hidden = true;
      }
    }

    function syncStrategyLifecycle() {
      const strategy = effectiveStrategy();
      if (strategy === "gain" && deepView && lastMap) {
        beaconView.setStrategy?.("gain", activeGainPlan?.beacon || null);
        if (!deepView.isActive()) {
          activeGainPlan = null;
          gainStatus = { pending: true };
          deepView.activate(lastMap, lastState, lastCalculator);
        } else {
          deepView.update(lastMap, lastState, lastCalculator);
        }
      } else {
        if (deepView?.isActive()) {
          deepView.deactivate();
        }
        activeGainPlan = null;
        gainStatus = null;
        beaconView.setStrategy?.("speed", null);
      }
    }

    // Grid-level SVG continuous path spine with icon avoidance mask and gap directional chevrons.
    function renderPathSvg(plan, stepById, treasureById) {
      const grid = lastMap?.grid;
      if (!grid?.isConnected || !lastMap?.nodes?.length || !lastMap?.size) return;
      const W = grid.clientWidth,
        H = grid.clientHeight;
      if (!W || !H) return;
      const size = lastMap.size;
      const isAdj = (a, b) =>
        Math.abs((a % size) - (b % size)) + Math.abs(Math.floor(a / size) - Math.floor(b / size)) === 1;
      const centerOf = (id) => {
        const node = lastMap.nodes[id];
        if (!node || !node.offsetWidth || !node.offsetHeight) return null;
        return [node.offsetLeft + node.offsetWidth / 2, node.offsetTop + node.offsetHeight / 2];
      };
      const segments = [];
      const seenEdge = new Set();
      const pushSeg = (from, to, kind, dashed, dim) => {
        if (!Number.isInteger(from) || !Number.isInteger(to) || from === to || !isAdj(from, to)) return;
        const k = `${from}->${to}`;
        if (seenEdge.has(k)) return;
        seenEdge.add(k);
        segments.push({ from, to, kind, dashed, dim });
      };
      const isForceRef = plan.meta?.forceStatus === "insufficient";
      const firstBatchEnd = plan.strategy === "gain" ? Number(plan.segments?.firstBatchEnd) || 0 : 0;
      const kindForStep = (st) => {
        if (!st) return "main";
        if (st.action === "shroud") return isForceRef ? "shroud-ref" : "shroud";
        if (plan.strategy === "gain" && treasureById.get(st.id)?.included) return "treasure";
        return "main";
      };

      if (plan.strategy === "speed" && Array.isArray(plan.meta?.rawPath) && plan.meta.rawPath.length > 1) {
        const raw = plan.meta.rawPath;
        for (let i = 1; i < raw.length; i++) {
          const from = raw[i - 1],
            to = raw[i],
            st = stepById.get(to),
            cell = lastMap.cells[to];
          const known = st ? Boolean(st.known) : Boolean(cell?.visited || (cell?.revealed && cell?.passable === true));
          const kind = kindForStep(st);
          pushSeg(from, to, kind, !known || kind === "shroud-ref", false);
        }
      } else {
        const connected = new Set();
        for (let i = 0; i < lastMap.cells.length; i++) {
          if (lastMap.cells[i]?.visited) connected.add(i);
        }
        for (const qid of lastMap.queue || []) connected.add(qid);
        let prev = Number.isInteger(plan.meta?.source) ? plan.meta.source : null;
        for (const st of plan.steps || []) {
          let from = null;
          if (prev !== null && isAdj(prev, st.id)) from = prev;
          else {
            const neighbors = [st.id - 1, st.id + 1, st.id - size, st.id + size].filter(
              (nid) => nid >= 0 && nid < lastMap.cells.length && isAdj(nid, st.id) && connected.has(nid)
            );
            if (neighbors.length) from = neighbors[0];
          }
          const kind = kindForStep(st);
          const dim = Boolean(firstBatchEnd > 0 && Number.isInteger(st.order) && st.order > firstBatchEnd);
          if (from !== null) pushSeg(from, st.id, kind, !st.known || kind === "shroud-ref", dim);
          connected.add(st.id);
          prev = st.id;
        }
      }

      if (plan.strategy === "speed") {
        const primary = (plan.treasures || []).find((t) => t.included && Array.isArray(t.path) && t.path.length > 1);
        if (primary) {
          for (let i = 1; i < primary.path.length; i++) {
            const from = primary.path[i - 1],
              to = primary.path[i],
              cell = lastMap.cells[to];
            const known = Boolean(cell?.visited || (cell?.revealed && cell?.passable === true));
            pushSeg(from, to, "treasure", !known, false);
          }
        }
      }
      if (!segments.length) return;

      const ns = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(ns, "svg");
      svg.id = "mwi-labyrinth-path-svg";
      svg.setAttribute("class", "mwi-lab-path-svg");
      svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
      svg.setAttribute("aria-hidden", "true");

      const defs = document.createElementNS(ns, "defs");
      const mask = document.createElementNS(ns, "mask");
      const maskId = "mwi-labyrinth-icon-cut";
      mask.setAttribute("id", maskId);
      const rect = document.createElementNS(ns, "rect");
      rect.setAttribute("width", String(W));
      rect.setAttribute("height", String(H));
      rect.setAttribute("fill", "#fff");
      mask.append(rect);
      for (let id = 0; id < lastMap.nodes.length; id++) {
        const node = lastMap.nodes[id],
          cell = lastMap.cells[id];
        if (!node || !cell) continue;
        const hasIcon =
          Boolean(node.querySelector('[class*="LabyrinthPanel_roomIcon"], svg')) ||
          (cell.revealed && cell.type !== "unknown");
        if (!hasIcon) continue;
        const pt = centerOf(id);
        if (!pt) continue;
        const circle = document.createElementNS(ns, "circle");
        circle.setAttribute("cx", String(pt[0]));
        circle.setAttribute("cy", String(pt[1]));
        circle.setAttribute("r", String(Math.min(node.offsetWidth, node.offsetHeight) * 0.29));
        circle.setAttribute("fill", "#262626");
        mask.append(circle);
      }
      defs.append(mask);
      svg.append(defs);

      const colors = { main: "#6de2d6", treasure: "#f2c96d", shroud: "#ff9e4f", "shroud-ref": "#f47a7a" };
      for (const seg of segments) {
        const p1 = centerOf(seg.from),
          p2 = centerOf(seg.to);
        if (!p1 || !p2) continue;
        const color = colors[seg.kind] || colors.main;
        const line = document.createElementNS(ns, "line");
        line.setAttribute("x1", String(p1[0]));
        line.setAttribute("y1", String(p1[1]));
        line.setAttribute("x2", String(p2[0]));
        line.setAttribute("y2", String(p2[1]));
        line.setAttribute("stroke", color);
        line.setAttribute("stroke-width", "2.2");
        line.setAttribute("stroke-linecap", "round");
        if (seg.dashed) line.setAttribute("stroke-dasharray", "3.5 3");
        line.setAttribute("opacity", seg.dim ? "0.45" : "0.82");
        line.setAttribute("mask", `url(#${maskId})`);
        svg.append(line);

        const mx = (p1[0] + p2[0]) / 2,
          my = (p1[1] + p2[1]) / 2,
          angle = (Math.atan2(p2[1] - p1[1], p2[0] - p1[0]) * 180) / Math.PI;
        const arrow = document.createElementNS(ns, "path");
        arrow.setAttribute("d", "M-2.5,-2.6 L2.8,0 L-2.5,2.6 Z");
        arrow.setAttribute("fill", color);
        arrow.setAttribute("opacity", seg.dim ? "0.6" : "0.95");
        arrow.setAttribute("transform", `translate(${mx},${my}) rotate(${angle})`);
        svg.append(arrow);
      }
      grid.append(svg);
    }

    // Single unified map renderer reading only RoutePlan (fix G6; unified tactical visual layer).
    function renderRoutePlan(plan) {
      clear();
      if (!plan || !lastMap?.nodes) return;

      const treasureById = new Map();
      for (const tr of plan.treasures || []) {
        if (tr && Number.isInteger(tr.id)) treasureById.set(tr.id, tr);
      }
      const stepById = new Map();
      const isForceRef = plan.meta?.forceStatus === "insufficient";
      const firstBatchEnd = plan.strategy === "gain" ? Number(plan.segments?.firstBatchEnd) || 0 : 0;
      const nextStepId = plan.next?.type !== "beacon" && Number.isInteger(plan.next?.id) ? plan.next.id : null;
      beaconView.setNextFocus?.(plan.next?.type === "beacon" && Number.isInteger(plan.next?.id) ? plan.next.id : null);

      const markedIds = new Set();
      for (const step of plan.steps || []) {
        const node = lastMap.nodes[step.id];
        if (!node || markedIds.has(step.id)) continue;
        markedIds.add(step.id);
        stepById.set(step.id, step);

        const forced = step.action === "shroud";
        const trInfo = plan.strategy === "gain" ? treasureById.get(step.id) : null;
        const isTreasureStep = Boolean(trInfo?.included);
        const cell = lastMap.cells[step.id];
        const isGrind = Boolean(!forced && cell && cell.revealed && !cell.visited && cell.passable === false);

        const marker = document.createElement("span");
        marker.className = "mwi-lab-route";
        marker.setAttribute("aria-hidden", "true");
        marker.dataset.known = String(Boolean(step.known));
        marker.dataset.treasure = String(isTreasureStep);
        marker.dataset.force = String(forced);
        if (forced && isForceRef) marker.dataset.forceRef = "true";
        if (isGrind) marker.dataset.grind = "true";
        if (firstBatchEnd > 0 && Number.isInteger(step.order) && step.order > firstBatchEnd) {
          marker.dataset.batchLater = "true";
        }
        if (nextStepId === step.id) marker.dataset.nextFocus = "true";
        marker.dataset.strategy = plan.strategy;

        if (forced) {
          const chance = Number.isFinite(step.forceChance) ? Math.round(step.forceChance * 100) : null;
          marker.title = chance !== null ? `需手动使用斗篷，成功率 ${chance}%` : "需手动使用斗篷";
        } else if (isTreasureStep && Number.isFinite(trInfo.marginalCost) && Number.isFinite(trInfo.value)) {
          marker.title = `边际成本 ${trInfo.marginalCost.toFixed(1)} / 价值 ${trInfo.value.toFixed(1)}`;
        }

        const text = document.createElement("b");
        if (forced) {
          text.textContent = step.order != null ? `${step.order}篷` : "篷";
        } else if (isTreasureStep) {
          text.textContent = step.order != null ? String(step.order) : "宝";
        } else {
          text.textContent = step.order != null ? String(step.order) : "";
        }
        marker.append(text);
        marker.dataset.cellId = String(step.id);
        node.append(marker);
      }

      // Render treasure markers not already covered by main-route steps.
      if (plan.strategy === "speed") {
        const primary = (plan.treasures || []).find((t) => t.included && Array.isArray(t.path));
        if (primary) {
          const seen = new Set();
          for (const id of primary.path) {
            const cell = lastMap.cells[id];
            if (!cell || id === primary.source || cell.visited || cell.entered || seen.has(id) || markedIds.has(id))
              continue;
            seen.add(id);
            const node = lastMap.nodes[id];
            if (!node) continue;
            const marker = document.createElement("span");
            marker.className = "mwi-lab-route";
            marker.setAttribute("aria-hidden", "true");
            marker.dataset.known = String(Boolean(cell.revealed && cell.passable === true));
            marker.dataset.treasure = "true";
            marker.dataset.force = "false";
            marker.dataset.strategy = "speed";
            const text = document.createElement("b");
            text.textContent = id === primary.id ? "宝" : "·";
            marker.append(text);
            marker.dataset.cellId = String(id);
            node.append(marker);
          }
        }
      } else {
        for (const tr of plan.treasures || []) {
          if (!tr.included || markedIds.has(tr.id)) continue;
          const node = lastMap.nodes[tr.id];
          if (!node) continue;
          const marker = document.createElement("span");
          marker.className = "mwi-lab-route";
          marker.setAttribute("aria-hidden", "true");
          marker.dataset.known = "true";
          marker.dataset.treasure = "true";
          marker.dataset.force = "false";
          marker.dataset.strategy = "gain";
          if (Number.isFinite(tr.marginalCost) && Number.isFinite(tr.value)) {
            marker.title = `边际成本 ${tr.marginalCost.toFixed(1)} / 价值 ${tr.value.toFixed(1)}`;
          }
          const text = document.createElement("b");
          text.textContent = "宝";
          marker.append(text);
          marker.dataset.cellId = String(tr.id);
          node.append(marker);
        }
      }
      renderPathSvg(plan, stepById, treasureById);
      layoutRouteChips(true);
    }

    function updateNextActionBar(strategy, plan) {
      if (strategy === "off" || !lastMap || !lastResult) {
        nextBox.hidden = true;
        return;
      }
      if (strategy === "gain") {
        if (gainStatus?.paused) {
          nextTitle.textContent = `下一步：${gainStatus.message || "已暂停"}`;
          nextGain.hidden = true;
          nextBox.hidden = false;
          return;
        }
        if (!plan) {
          nextTitle.textContent = "下一步：计算中…";
          nextGain.hidden = true;
          nextBox.hidden = false;
          return;
        }
        nextTitle.textContent = `下一步：${plan.next?.label || "等待"}`;
        if (Number(plan.next?.gain) > 0.05) {
          nextGain.textContent = `+${plan.next.gain.toFixed(1)}`;
          nextGain.hidden = false;
        } else {
          nextGain.hidden = true;
        }
        nextBox.hidden = false;
        return;
      }
      if (plan?.next?.label) {
        nextTitle.textContent = `下一步：${plan.next.label}`;
        nextGain.hidden = true;
        nextBox.hidden = false;
      } else {
        nextBox.hidden = true;
      }
    }

    function updateNotices(strategy) {
      if (!lastMap || !lastResult) return;
      const m = lastResult.main,
        forced = lastResult.breakthrough;
      const notices = [];
      if (strategy === "speed") {
        if (!m && !forced) notices.push("暂无可行路线");
        if (forced?.forceSuccess < 1) notices.push("斗篷可能失败，失败后重新规划");
        const forceMessages = {
          insufficient: "道具不足，参考路线当前无法执行",
          "unknown-count": "未读到剩余道具数，请先核对",
          "unknown-item": "未识别当前道具，无法判断可突破房间",
          ineligible: "当前道具无法突破已知障碍"
        };
        if (forceMessages[lastResult.forceStatus]) notices.push(forceMessages[lastResult.forceStatus]);
      }
      if (m && !m.explorationOptimal && strategy === "speed")
        routeSection.title = m.forceCount
          ? "最少斗篷与新格路线已找到；同成本成功率及探索收益未穷尽。"
          : "路线已找到；顺路探索收益未穷尽。";
      else routeSection.removeAttribute("title");
      note.textContent = notices.join(" · ");
      note.hidden = !notices.length;
    }

    function draw() {
      updateDisplayControls();
      const strategy = effectiveStrategy();
      updateNotices(strategy);
      if (strategy === "off" || !lastMap || !lastResult) {
        clear();
        updateNextActionBar("off", null);
        return;
      }
      if (strategy === "gain") {
        renderRoutePlan(activeGainPlan);
        updateNextActionBar("gain", activeGainPlan);
        return;
      }
      const speedPlan = (routePlanApi?.adaptSpeedResult || fallbackAdaptSpeed)(lastMap, lastResult);
      renderRoutePlan(speedPlan);
      updateNextActionBar("speed", speedPlan);
    }

    function selectStrategy(next) {
      if (next === "gain" && !deepView) return;
      floorOverride = next;
      saveRoute();
      syncStrategyLifecycle();
      draw();
      position();
    }

    for (const [val, btn] of strategyButtons.entries()) {
      btn.addEventListener("click", () => selectStrategy(val));
    }

    toggle.addEventListener("change", () => {
      toggleLabel.dataset.checked = String(toggle.checked);
      floorOverride = null;
      saveRoute();
      syncStrategyLifecycle();
      draw();
      position();
    });

    floorInput.addEventListener("change", () => {
      const raw = floorInput.value.trim(),
        value = raw === "" ? null : Number(raw);
      if (floorInput.validity.badInput || (value !== null && (!Number.isSafeInteger(value) || value < 1))) {
        displayError.textContent = "请输入大于等于 1 的整数，或留空表示不限。";
        displayError.hidden = false;
        floorInput.setAttribute("aria-invalid", "true");
        position();
        return;
      }
      floorInput.removeAttribute("aria-invalid");
      stopBeforeFloor = value;
      floorOverride = null;
      displayError.hidden = true;
      saveRoute();
      try {
        if (value === null) win.localStorage.removeItem(displayKey);
        else win.localStorage.setItem(displayKey, String(value));
      } catch {
        displayError.textContent = "设置已在本次生效，但未能保存，刷新后需重新设置。";
        displayError.hidden = false;
      }
      syncStrategyLifecycle();
      draw();
      position();
    });

    function clearBeacons() {
      beaconView.hide();
    }
    function updateReveal(map, { reposition = true } = {}) {
      attachZoom(map.grid);
      syncGridState(map);
      syncEnteredTicks(map);
      beaconView.update(map, lastResult);
      // Win-rate badges and native labels arrive after drawing; move chips out of their way.
      layoutRouteChips();
      if (reposition) position();
    }

    return {
      position,
      updateReveal,
      calculationHost(grid) {
        mount(grid);
        return calculationSlot;
      },
      update(map, result, state, calculator) {
        const key = map.floorKey ?? map.grid;
        if (key !== currentFloorKey) {
          if (deepView?.isActive()) deepView.deactivate();
          activeGainPlan = null;
          gainStatus = null;
          floorOverride =
            typeof key === "string" &&
            savedRoute.override?.key === key &&
            ["off", "speed", "gain"].includes(savedRoute.override.value)
              ? savedRoute.override.value
              : null;
          if (typeof key === "string" && savedRoute.override && savedRoute.override.key !== key) {
            savedRoute.override = null;
          }
        }
        currentFloorKey = key;
        lastMap = map;
        lastResult = result;
        if (state !== undefined) lastState = state;
        if (calculator !== undefined) lastCalculator = calculator;
        mount(map.grid, { reposition: false });
        updateReveal(map, { reposition: false });
        syncStrategyLifecycle();
        draw();
        beaconView.layout();
        companionLauncher?.sync?.();
        position();
      },
      error(message, grid) {
        clear();
        clearEnteredTicks();
        clearGridAttrs();
        clearBeacons();
        if (deepView?.isActive()) deepView.deactivate();
        activeGainPlan = null;
        gainStatus = null;
        if (grid) mount(grid);
        note.textContent = `${message}。地图恢复后自动重试`;
        note.hidden = false;
        nextBox.hidden = true;
        suggestBox.hidden = true;
        routeSection.removeAttribute("title");
        lastMap = lastResult = null;
        floorOverride = null;
        updateDisplayControls();
      },
      hide() {
        if (deepView?.isActive()) deepView.deactivate();
        activeGainPlan = null;
        gainStatus = null;
        attachZoom(null);
        clear();
        clearEnteredTicks();
        clearGridAttrs();
        clearBeacons();
        companionLauncher?.close?.();
        if (root.MwiLabyrinthSidebar.enabled) mount();
        else detach();
        note.textContent = "打开迷宫地图后，可查看路线并计算房间。";
        note.hidden = false;
        nextBox.hidden = true;
        suggestBox.hidden = true;
        if (!lastMap?.floorKey) {
          floorOverride = null;
          currentFloorKey = null;
        }
        lastMap = null;
        updateDisplayControls();
      },
      destroy() {
        if (deepView?.isActive()) deepView.deactivate();
        deepView?.destroy();
        attachZoom(null);
        clear();
        clearEnteredTicks();
        clearGridAttrs();
        beaconView.destroy();
        companionLauncher?.destroy?.();
        panelLayout.destroy();
        detach();
        style.remove();
        win.removeEventListener("resize", schedulePosition);
        win.removeEventListener("scroll", onScroll, true);
        if (frame !== null) win.cancelAnimationFrame(frame);
      }
    };
  }
  root.MwiLabyrinthView = { create };
})(globalThis);
