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
.mwi-lab-route { position:absolute; left:3px; right:3px; bottom:2px; height:14px; border:0; border-bottom:3px dashed #91d8e4; pointer-events:none; z-index:2; box-sizing:border-box; }
.mwi-lab-route[data-known="true"] { border-bottom-style:solid; }
.mwi-lab-route b { position:absolute; right:0; bottom:1px; padding:0 2px; color:#91d8e4; background:#161722; font:700 10px/11px sans-serif; }
.mwi-lab-route[data-treasure="true"] { border-color:#efc778; }
.mwi-lab-route[data-treasure="true"] b { color:#efc778; }
.mwi-lab-route[data-force="true"] { border-color:#ffad66; border-bottom-style:double; border-bottom-width:4px; }
.mwi-lab-route[data-force="true"] b { color:#ffad66; }
#mwi-labyrinth-planner .mwi-lab-beacon-advice { color:#efc778; }
`;
  const GAIN_ROUTE_UI_ENABLED = true;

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
#mwi-labyrinth-planner .mwi-lab-route-section .mwi-lab-route-card{display:flex;flex-direction:column;align-items:stretch;justify-content:flex-start;gap:6px;min-height:0;padding:7px 8px;}
#mwi-labyrinth-planner .mwi-lab-route-top{display:flex;align-items:center;justify-content:space-between;gap:6px;width:100%;}
#mwi-labyrinth-planner .mwi-lab-strategy-group{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));width:100%;background:#24283f;border-radius:6px;padding:2px;gap:2px;box-sizing:border-box;}
#mwi-labyrinth-planner button.mwi-lab-strategy-btn{min-width:0;min-height:22px;height:22px;padding:0 6px;border:0;border-radius:4px;background:transparent;color:#9da6be;font-size:11px;font-weight:600;line-height:22px;white-space:nowrap;cursor:pointer;}
#mwi-labyrinth-planner button.mwi-lab-strategy-btn[aria-checked="true"]{background:#43c4ad;color:#10201f;}
`;
    root.MwiLabyrinthTheme.install(document);
    document.head.append(style);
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
    floorLabel.append("速通", floorInput, "层");
    floorInput.setAttribute("aria-label", "快速通过至第几层");
    displayError.className = "mwi-lab-display-error";
    displayError.setAttribute("role", "status");
    displayError.hidden = true;

    const routeTop = document.createElement("div");
    routeTop.className = "mwi-lab-route-top";
    const routeSegment = document.createElement("div");
    routeSegment.className = "mwi-lab-segmented";
    routeSegment.append(toggleLabel);
    routeTop.append(routeSegment, floorLabel);

    const strategyGroup = document.createElement("div");
    strategyGroup.className = "mwi-lab-strategy-group";
    strategyGroup.setAttribute("role", "radiogroup");
    strategyGroup.setAttribute("aria-label", "本层路线策略");
    const strategyButtons = new Map();
    for (const [id, label] of [
      ["off", "隐藏"],
      ["speed", "速通"],
      ["gain", "收益"]
    ]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mwi-lab-strategy-btn";
      btn.dataset.strategy = id;
      btn.setAttribute("role", "radio");
      btn.setAttribute("aria-checked", "false");
      btn.textContent = label;
      strategyButtons.set(id, btn);
      strategyGroup.append(btn);
    }

    const routeCard = document.createElement("div");
    routeCard.className = "mwi-lab-card mwi-lab-route-card";
    routeCard.append(routeTop, strategyGroup);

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
    routeSection.append(routeCard, floorHelp, displayError, note);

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
      annotationView?.layout();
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

    const deepView =
      GAIN_ROUTE_UI_ENABLED && root.MwiLabyrinthDeepPlannerView
        ? root.MwiLabyrinthDeepPlannerView.create(document, {
            onLayoutChange: schedulePosition,
            getMaxBeacons: () => beaconView.getPlannedQuantity?.(),
            onPlan(plan) {
              activeGainPlan = plan;
              if (effectiveStrategy() === "gain") {
                beaconView.setGainBeacon?.(plan?.beacon || null);
                draw();
                position();
              }
            }
          })
        : null;

    const torchView = root.MwiLabyrinthTorchView
      ? root.MwiLabyrinthTorchView.create(document, { onLayoutChange: schedulePosition })
      : null;

    const annotationView = root.MwiLabyrinthAnnotationView
      ? root.MwiLabyrinthAnnotationView.create(document, { onLayoutChange: schedulePosition })
      : null;

    if (deepView) {
      routeSection.append(deepView.element);
    }
    if (torchView) {
      routeSection.append(torchView.element);
    }
    if (annotationView) {
      routeSection.append(annotationView.element);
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
      beaconView.setNextFocus?.(null);
    }

    function effectiveStrategy() {
      const resolve = routePlanApi?.resolveFloorStrategy || fallbackResolveStrategy;
      const chosen = resolve({
        automatic: toggle.checked,
        stopBeforeFloor,
        floor: lastMap?.floor ?? null,
        override: floorOverride
      });
      if (chosen === "gain" && (!GAIN_ROUTE_UI_ENABLED || !deepView)) return "speed";
      return chosen;
    }

    function updateDisplayControls() {
      const strategy = effectiveStrategy();
      const disabled = !lastMap || !lastResult;
      for (const [id, btn] of strategyButtons.entries()) {
        btn.setAttribute("aria-checked", String(strategy === id));
        btn.disabled = disabled;
      }
      floorHelp.hidden = !(lastMap && stopBeforeFloor !== null && lastMap.floor == null);
      floorHelp.textContent = floorHelp.hidden ? "" : "暂未识别当前层，可手动切换本层策略";
    }

    function syncStrategyLifecycle() {
      const strategy = effectiveStrategy();
      if (GAIN_ROUTE_UI_ENABLED && strategy === "gain" && deepView && lastMap) {
        beaconView.setStrategy?.("gain", activeGainPlan?.beacon || null);
        if (!deepView.isActive()) {
          activeGainPlan = null;
          deepView.activate(lastMap, lastState, lastCalculator);
        } else {
          deepView.update(lastMap, lastState, lastCalculator);
        }
      } else {
        if (deepView?.isActive()) {
          deepView.deactivate();
        }
        activeGainPlan = null;
        beaconView.setStrategy?.("speed", null);
      }
    }

    // Classic compact map overlay: bottom route underline + bottom-right step chip.
    function renderRoutePlan(plan) {
      clear();
      if (!plan || !lastMap?.nodes) return;

      const markedIds = new Set();
      for (const step of plan.steps || []) {
        const node = lastMap.nodes[step.id];
        if (!node || markedIds.has(step.id)) continue;
        markedIds.add(step.id);

        const cell = lastMap.cells[step.id];
        const forced = step.action === "shroud";
        const isTreasure = Boolean(cell && cell.type === "treasure" && !cell.visited);
        const marker = document.createElement("span");
        marker.className = "mwi-lab-route";
        marker.setAttribute("aria-hidden", "true");
        marker.dataset.known = String(Boolean(step.known));
        marker.dataset.treasure = String(isTreasure);
        marker.dataset.force = String(forced);

        if (forced) {
          const chance = Number.isFinite(step.forceChance) ? Math.round(step.forceChance * 100) : null;
          marker.title = chance !== null ? `需手动使用斗篷，成功率 ${chance}%` : "需手动使用斗篷";
        }

        const text = document.createElement("b");
        text.textContent = forced
          ? step.order != null
            ? `${step.order}篷`
            : "篷"
          : isTreasure
            ? step.order != null
              ? `${step.order}宝`
              : "宝"
            : step.order != null
              ? String(step.order)
              : "";
        marker.append(text);
        node.append(marker);
      }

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
          const text = document.createElement("b");
          text.textContent = id === primary.id ? "宝" : "·";
          marker.append(text);
          node.append(marker);
        }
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

    function syncTorchView() {
      if (!torchView) return;
      if (!lastMap) {
        torchView.hide();
        return;
      }
      torchView.update({
        map: lastMap,
        state: lastState,
        calculator: lastCalculator,
        strategy: effectiveStrategy(),
        speedResult: lastResult,
        gainPlan: activeGainPlan
      });
    }

    function draw() {
      updateDisplayControls();
      const strategy = effectiveStrategy();
      updateNotices(strategy);
      syncTorchView();

      if (strategy === "off" || !lastMap || !lastResult) {
        clear();
        return;
      }
      if (GAIN_ROUTE_UI_ENABLED && strategy === "gain") {
        renderRoutePlan(activeGainPlan);
        return;
      }
      const speedPlan = (routePlanApi?.adaptSpeedResult || fallbackAdaptSpeed)(lastMap, lastResult);
      renderRoutePlan(speedPlan);
    }

    for (const [id, btn] of strategyButtons.entries()) {
      btn.addEventListener("click", () => {
        if (floorOverride === id && effectiveStrategy() === id) return;
        floorOverride = id;
        saveRoute();
        syncStrategyLifecycle();
        draw();
        position();
      });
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
    function updateReveal(map, { reposition = true, state, calculator } = {}) {
      if (state !== undefined) lastState = state;
      if (calculator !== undefined) lastCalculator = calculator;
      attachZoom(map.grid);
      annotationView?.update(map);
      beaconView.update(map, lastResult);
      syncTorchView();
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
        annotationView?.layout();
        beaconView.layout();
        companionLauncher?.sync?.();
        position();
      },
      error(message, grid) {
        clear();
        clearBeacons();
        annotationView?.hide();
        torchView?.hide();
        root.MwiLabyrinthTooltip?.hide?.(document);
        if (deepView?.isActive()) deepView.deactivate();
        activeGainPlan = null;
        if (grid) mount(grid);
        note.textContent = `${message}。地图恢复后自动重试`;
        note.hidden = false;
        routeSection.removeAttribute("title");
        lastMap = lastResult = null;
        floorOverride = null;
        updateDisplayControls();
      },
      hide() {
        if (deepView?.isActive()) deepView.deactivate();
        activeGainPlan = null;
        attachZoom(null);
        clear();
        clearBeacons();
        annotationView?.hide();
        torchView?.hide();
        root.MwiLabyrinthTooltip?.hide?.(document);
        companionLauncher?.close?.();
        if (root.MwiLabyrinthSidebar.enabled) mount();
        else detach();
        note.textContent = "打开迷宫地图后，可查看路线并计算房间。";
        note.hidden = false;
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
        torchView?.destroy();
        root.MwiLabyrinthTooltip?.destroy?.(document);
        attachZoom(null);
        clear();
        annotationView?.destroy();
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
