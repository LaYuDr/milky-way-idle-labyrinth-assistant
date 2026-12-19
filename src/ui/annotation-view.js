(function (root) {
  "use strict";

  const SVG_NS = "http://www.w3.org/2000/svg";
  const ICONS = {
    path: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="5" cy="19" r="2.5"/><circle cx="19" cy="5" r="2.5"/><path d="M7 17l5-5 2 2 4-7"/></svg>',
    star: '<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="m12 2.5 2.9 6 6.6.9-4.8 4.6 1.2 6.5L12 17.3 6.1 20.5l1.2-6.5-4.8-4.6 6.6-.9z"/></svg>',
    shroud:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round" aria-hidden="true"><path d="M12 3 5 7v5c0 5 3 8.5 7 9.5 4-1 7-4.5 7-9.5V7z" fill="currentColor" fill-opacity="0.22"/></svg>',
    beacon:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4" fill="currentColor" fill-opacity="0.25"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M19.1 4.9 17 7M7 17l-2.1 2.1"/></svg>',
    avoid:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
    maybe:
      '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M9.5 9a2.8 2.8 0 0 1 5.2 1.3c0 2-2.7 2.4-2.7 4.2"/><circle cx="12" cy="18.5" r="1" fill="currentColor"/></svg>',
    eye: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>'
  };

  const overlayCss = `
[data-mwi-lab-grid="true"] > [data-room-x][data-room-y]{position:relative;}
[data-mwi-lab-marking="true"]{outline:2px solid #43c4ad!important;outline-offset:-2px!important;}
.mwi-lab-mark-svg{position:absolute!important;left:0!important;top:0!important;width:100%!important;height:100%!important;pointer-events:none!important;z-index:5!important;overflow:visible!important;grid-area:auto!important;}
.mwi-lab-mark-hover-svg{position:absolute!important;left:0!important;top:0!important;width:100%!important;height:100%!important;pointer-events:none!important;z-index:6!important;overflow:visible!important;grid-area:auto!important;}
.mwi-lab-mark-shield{position:absolute!important;inset:0!important;z-index:12!important;pointer-events:auto!important;cursor:crosshair!important;touch-action:none!important;grid-area:auto!important;background:transparent!important;}
.mwi-lab-mark-shield:not([data-tool="path"]){cursor:pointer!important;}
.mwi-lab-mark-hover{position:absolute!important;inset:0!important;border-radius:3px!important;border:2px dashed currentColor!important;background:rgba(255,255,255,.06)!important;pointer-events:none!important;z-index:7!important;box-sizing:border-box!important;grid-area:auto!important;}
.mwi-lab-mark-hover-beacon{position:absolute!important;inset:0!important;border-radius:3px!important;background:rgba(125,211,252,.1)!important;border:1px dashed rgba(125,211,252,.45)!important;pointer-events:none!important;z-index:3!important;box-sizing:border-box!important;grid-area:auto!important;}
.mwi-lab-mark-beacon{position:absolute!important;inset:0!important;border-radius:3px!important;background:rgba(125,211,252,.15)!important;border:1px dashed rgba(125,211,252,.6)!important;pointer-events:none!important;z-index:3!important;box-sizing:border-box!important;grid-area:auto!important;}
.mwi-lab-mark-veil{position:absolute!important;inset:0!important;border-radius:3px!important;background:repeating-linear-gradient(-45deg,rgba(10,11,18,.55),rgba(10,11,18,.55) 5px,rgba(38,16,24,.5) 5px,rgba(38,16,24,.5) 10px)!important;pointer-events:none!important;z-index:4!important;grid-area:auto!important;}
.mwi-lab-mark-ring{position:absolute!important;inset:0!important;border-radius:3px!important;pointer-events:none!important;z-index:4!important;box-sizing:border-box!important;grid-area:auto!important;}
.mwi-lab-mark-badge{position:absolute!important;top:15px!important;right:2px!important;width:17px!important;height:17px!important;border-radius:4px!important;display:flex!important;align-items:center!important;justify-content:center!important;background:rgba(18,20,32,.92)!important;border:1.5px solid currentColor!important;pointer-events:none!important;z-index:8!important;box-sizing:border-box!important;grid-area:auto!important;}
.mwi-lab-mark-badge svg{width:11px!important;height:11px!important;display:block!important;}
.mwi-lab-mark-badge[data-done="true"]{opacity:.45!important;}
.mwi-lab-mark-step{position:absolute!important;top:15px!important;left:2px!important;min-width:15px!important;height:15px!important;padding:0 3px!important;border-radius:999px!important;display:flex!important;align-items:center!important;justify-content:center!important;font:800 9px/1 system-ui,sans-serif!important;pointer-events:none!important;z-index:8!important;box-sizing:border-box!important;grid-area:auto!important;}
.mwi-lab-mark-step[data-slot="primary"]{background:#91d8e4!important;color:#102026!important;}
.mwi-lab-mark-step[data-slot="alt"]{background:#c084fc!important;color:#1c102b!important;}
.mwi-lab-mark-step[data-done="true"]{opacity:.45!important;text-decoration:line-through!important;}
.mwi-lab-mark-menu{position:absolute!important;z-index:20!important;display:flex!important;align-items:center!important;gap:3px!important;padding:4px!important;border-radius:6px!important;background:#202336!important;border:1px solid #525978!important;grid-area:auto!important;pointer-events:auto!important;}
.mwi-lab-mark-menu[hidden]{display:none!important;}
.mwi-lab-mark-menu button{width:24px!important;height:24px!important;min-width:24px!important;min-height:24px!important;padding:0!important;margin:0!important;border-radius:4px!important;border:1px solid #454d6e!important;background:#2a2f47!important;display:inline-flex!important;align-items:center!important;justify-content:center!important;cursor:pointer!important;font:600 11px/1 system-ui,sans-serif!important;}
.mwi-lab-mark-menu button:hover{background:#3a4161!important;border-color:#727ca3!important;}
.mwi-lab-mark-menu button svg{width:13px!important;height:13px!important;display:block!important;}
.mwi-lab-mark-menu button[data-clear="true"]{color:#ffa7b5!important;background:#3a222b!important;border-color:#6e3a4a!important;}
.mwi-lab-mark-menu button[data-clear="true"]:hover{background:#522c39!important;}
`;

  function create(document, options = {}) {
    const model = root.MwiLabyrinthAnnotations;
    const onLayoutChange = typeof options === "function" ? options : options?.onLayoutChange || null;
    const win = document.defaultView;

    const style = document.createElement("style");
    style.id = "mwi-labyrinth-annotation-style";
    style.textContent = overlayCss;
    document.head.append(style);

    const toolMap = Object.fromEntries(model.TOOLS.map((tool) => [tool.id, tool]));

    const container = document.createElement("section");
    container.className = "mwi-lab-card mwi-lab-marks";
    container.setAttribute("aria-label", "地图标记");

    const head = document.createElement("div");
    head.className = "mwi-lab-marks-head";
    const headInfo = document.createElement("div");
    headInfo.className = "mwi-lab-marks-title";
    const heading = document.createElement("strong");
    heading.textContent = "地图标记";
    const countPill = document.createElement("span");
    countPill.className = "mwi-lab-marks-count";
    headInfo.append(heading, countPill);

    const headActions = document.createElement("div");
    headActions.className = "mwi-lab-marks-actions";
    const eyeButton = document.createElement("button");
    eyeButton.type = "button";
    eyeButton.className = "mwi-lab-marks-eye";
    eyeButton.innerHTML = ICONS.eye;
    const editButton = document.createElement("button");
    editButton.type = "button";
    editButton.className = "mwi-lab-marks-toggle";
    headActions.append(eyeButton, editButton);
    head.append(headInfo, headActions);

    const body = document.createElement("div");
    body.className = "mwi-lab-marks-body";
    body.hidden = true;

    const toolGrid = document.createElement("div");
    toolGrid.className = "mwi-lab-marks-tools";
    const toolButtons = new Map();
    for (const tool of model.TOOLS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mwi-lab-marks-tool";
      btn.dataset.tool = tool.id;
      btn.dataset.tone = tool.tone;
      btn.title = `${tool.label}（快捷键 ${tool.key}）`;
      btn.innerHTML = `<span class="mwi-lab-marks-tool-icon" style="color:${tool.color}">${ICONS[tool.id]}</span><span>${tool.label}</span>`;
      btn.addEventListener("click", () => {
        activeTool = tool.id;
        renderPanel();
      });
      toolButtons.set(tool.id, btn);
      toolGrid.append(btn);
    }

    const routeRow = document.createElement("div");
    routeRow.className = "mwi-lab-marks-route-row";
    const routeLabel = document.createElement("span");
    routeLabel.textContent = "路线槽位";
    const slotGroup = document.createElement("div");
    slotGroup.className = "mwi-lab-marks-slots";
    const slotButtons = new Map();
    for (const [slotId, label] of [
      ["primary", "主线(青)"],
      ["alt", "备选(紫)"]
    ]) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "mwi-lab-marks-slot";
      btn.dataset.slot = slotId;
      btn.textContent = label;
      btn.addEventListener("click", () => {
        routeSlot = slotId;
        activeTool = "path";
        renderPanel();
      });
      slotButtons.set(slotId, btn);
      slotGroup.append(btn);
    }
    routeRow.append(routeLabel, slotGroup);

    const utilRow = document.createElement("div");
    utilRow.className = "mwi-lab-marks-utils";
    const rangeLabel = document.createElement("label");
    rangeLabel.className = "mwi-lab-marks-range-toggle";
    const rangeCheck = document.createElement("input");
    rangeCheck.type = "checkbox";
    rangeCheck.checked = true;
    const rangeText = document.createElement("span");
    rangeText.textContent = "显示灯标范围";
    rangeLabel.append(rangeCheck, rangeText);

    const utilButtons = document.createElement("div");
    utilButtons.className = "mwi-lab-marks-util-buttons";
    const undoButton = document.createElement("button");
    undoButton.type = "button";
    undoButton.className = "mwi-lab-marks-util";
    undoButton.textContent = "撤销";
    undoButton.title = "撤销上一步（Ctrl/Cmd+Z）";
    const clearButton = document.createElement("button");
    clearButton.type = "button";
    clearButton.className = "mwi-lab-marks-util mwi-lab-marks-clear";
    clearButton.textContent = "清空";
    clearButton.title = "清空本层全部标记";
    utilButtons.append(undoButton, clearButton);
    utilRow.append(rangeLabel, utilButtons);

    const summaryBox = document.createElement("div");
    summaryBox.className = "mwi-lab-marks-summary";

    const hint = document.createElement("p");
    hint.className = "mwi-lab-marks-hint";
    hint.textContent = "左键标记/连线 · 右键擦除 · Shift+右键快标";

    const storageError = document.createElement("p");
    storageError.className = "mwi-lab-display-error";
    storageError.setAttribute("role", "status");
    storageError.hidden = true;

    body.append(toolGrid, routeRow, utilRow, summaryBox, hint, storageError);
    container.append(head, body);

    const shield = document.createElement("div");
    shield.className = "mwi-lab-mark-shield";
    shield.dataset.mwiLabMark = "true";
    shield.setAttribute("aria-label", "迷宫地图标记画布，点击或拖拽进行标记，不会进入游戏房间");

    const quickMenu = document.createElement("div");
    quickMenu.className = "mwi-lab-mark-menu";
    quickMenu.dataset.mwiLabMark = "true";
    quickMenu.hidden = true;

    let currentMap = null;
    let currentFloorKey = null;
    let boundGrid = null;
    let data = model.createEmpty();
    let history = [];
    let redoHistory = [];
    let editing = false;
    let visible = true;
    let activeTool = "path";
    let routeSlot = "primary";
    let showBeaconRange = true;
    let dragState = null;
    let hoverId = null;
    let svgEl = null;

    function storage() {
      try {
        return win?.localStorage || null;
      } catch {
        return null;
      }
    }

    function pushHistory() {
      history.push(model.clone(data));
      if (history.length > 40) history.shift();
      redoHistory = [];
    }

    function persist() {
      if (typeof currentFloorKey !== "string" || !currentFloorKey || !currentMap) return;
      const ok = model.saveFloor(storage(), currentFloorKey, data, currentMap.cells.length);
      if (ok) {
        storageError.hidden = true;
        storageError.textContent = "";
      } else {
        storageError.textContent = "标记已在本次生效，但未能保存，刷新后将丢失。";
        storageError.hidden = false;
      }
    }

    function closeQuickMenu() {
      quickMenu.hidden = true;
      if (quickMenu.parentElement) quickMenu.remove();
    }

    function clearHover(grid = currentMap?.grid || boundGrid) {
      hoverId = null;
      if (grid) {
        grid.querySelectorAll('[data-mwi-lab-mark-hover="true"]').forEach((node) => node.remove());
      }
    }

    function clearGridOverlays(grid = boundGrid) {
      closeQuickMenu();
      clearHover(grid);
      if (svgEl) {
        svgEl.remove();
        svgEl = null;
      }
      if (shield.parentElement) shield.remove();
      if (grid) {
        delete grid.dataset.mwiLabMarking;
        grid.querySelectorAll('[data-mwi-lab-mark="true"]').forEach((node) => node.remove());
      }
    }

    function unbindGrid() {
      if (!boundGrid) return;
      boundGrid.removeEventListener("contextmenu", onGridContextMenu, true);
      clearGridOverlays(boundGrid);
      boundGrid = null;
    }

    function bindGrid(grid) {
      if (grid === boundGrid) return;
      unbindGrid();
      boundGrid = grid || null;
      if (boundGrid) {
        boundGrid.dataset.mwiLabGrid = "true";
        boundGrid.addEventListener("contextmenu", onGridContextMenu, true);
      }
    }

    function setEditing(nextEditing) {
      const target = Boolean(nextEditing && currentMap && !currentMap.beaconMode && !currentMap.shroudMode);
      if (editing === target) return;
      if (dragState?.dirty) persist();
      editing = target;
      dragState = null;
      clearHover();
      if (editing) {
        visible = true;
        closeQuickMenu();
      }
      renderAll();
      onLayoutChange?.();
    }

    function snapshotRects() {
      if (!currentMap?.nodes?.length) return [];
      return currentMap.nodes.map((node) =>
        node && typeof node.getBoundingClientRect === "function" ? node.getBoundingClientRect() : null
      );
    }

    // Exact hit first; if pointer falls in the 2-3px gap between cells, snap to nearest cell within 8px.
    function hitCellId(clientX, clientY, rects = null) {
      const nodes = currentMap?.nodes;
      if (!nodes?.length) return null;
      let nearestId = null;
      let nearestDist = 8;
      for (let i = 0; i < nodes.length; i++) {
        const rect = rects ? rects[i] : nodes[i]?.getBoundingClientRect?.();
        if (!rect || rect.width <= 0 || rect.height <= 0) continue;
        if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
          return i;
        }
        const dx = clientX < rect.left ? rect.left - clientX : clientX > rect.right ? clientX - rect.right : 0;
        const dy = clientY < rect.top ? rect.top - clientY : clientY > rect.bottom ? clientY - rect.bottom : 0;
        const dist = Math.hypot(dx, dy);
        if (dist <= nearestDist) {
          nearestDist = dist;
          nearestId = i;
        }
      }
      return nearestId;
    }

    function applyDataChange(nextData, changed, { deferPersist = false } = {}) {
      if (!changed) return;
      data = nextData;
      if (!deferPersist) persist();
      renderAll();
    }

    function renderHover() {
      const grid = currentMap?.grid;
      if (!grid) return;
      grid.querySelectorAll('[data-mwi-lab-mark-hover="true"]').forEach((node) => node.remove());
      if (!editing || dragState || hoverId === null || !currentMap.nodes[hoverId]) return;

      const node = currentMap.nodes[hoverId];
      const tool = toolMap[activeTool];
      const box = document.createElement("span");
      box.className = "mwi-lab-mark-hover";
      box.dataset.mwiLabMark = "true";
      box.dataset.mwiLabMarkHover = "true";
      box.style.color = activeTool === "path" && routeSlot === "alt" ? "#c084fc" : tool?.color || "#91dfcb";
      box.setAttribute("aria-hidden", "true");
      node.append(box);

      if (activeTool === "beacon" && showBeaconRange) {
        const previewCells = model.beaconPreviewCells({ stickers: { [hoverId]: "beacon" } }, currentMap);
        for (const targetId of previewCells) {
          const targetNode = currentMap.nodes[targetId];
          if (!targetNode) continue;
          const glow = document.createElement("span");
          glow.className = "mwi-lab-mark-hover-beacon";
          glow.dataset.mwiLabMark = "true";
          glow.dataset.mwiLabMarkHover = "true";
          glow.setAttribute("aria-hidden", "true");
          targetNode.append(glow);
        }
      } else if (activeTool === "path") {
        const currentRoute = data.routes[routeSlot];
        if (currentRoute.length >= 1) {
          const preview = model.stepPath(data, routeSlot, hoverId, true, currentMap.size);
          const nextRoute = preview.data.routes[routeSlot];
          if (preview.changed && nextRoute.length > currentRoute.length) {
            const added = nextRoute.slice(currentRoute.length - 1);
            const fallbackUnit = 60;
            const width = grid.clientWidth || currentMap.size * fallbackUnit;
            const height = grid.clientHeight || currentMap.size * fallbackUnit;
            const offset = routeSlot === "alt" ? 3 : 0;
            const pts = added.map((id) => {
              const [x, y] = cellCenter(id, currentMap.size, fallbackUnit);
              return [x + offset, y + offset];
            });
            const svg = document.createElementNS(SVG_NS, "svg");
            svg.setAttribute("class", "mwi-lab-mark-hover-svg");
            svg.dataset.mwiLabMark = "true";
            svg.dataset.mwiLabMarkHover = "true";
            svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
            svg.setAttribute("preserveAspectRatio", "none");
            svg.setAttribute("aria-hidden", "true");
            const color = routeSlot === "alt" ? "#c084fc" : "#91d8e4";
            svg.innerHTML = `<path d="${buildSmoothPath(pts)}" fill="none" stroke="${color}" stroke-width="2.4" stroke-dasharray="4 4" stroke-linecap="round" stroke-linejoin="round" opacity="0.6"/>`;
            grid.append(svg);
          }
        }
      }
    }

    function updateHover(clientX, clientY) {
      if (!editing || dragState || !currentMap) return;
      const nextHover = hitCellId(clientX, clientY);
      if (nextHover === hoverId) return;
      hoverId = nextHover;
      renderHover();
    }

    function onShieldBlock(event) {
      event.preventDefault();
      event.stopPropagation();
    }

    function onShieldPointerDown(event) {
      event.preventDefault();
      event.stopPropagation();
      if (!editing || !currentMap) return;
      const rects = snapshotRects();
      const id = hitCellId(event.clientX, event.clientY, rects);
      if (id === null) return;
      clearHover();
      if (typeof shield.setPointerCapture === "function" && event.pointerId != null) {
        try {
          shield.setPointerCapture(event.pointerId);
        } catch {
          /* Ignore synthetic pointer events without active pointerId. */
        }
      }
      if (event.button === 2) {
        const result = model.applySticker(data, id, null, "erase", currentMap.cells.length);
        if (result.changed) pushHistory();
        dragState = {
          kind: "erase",
          lastId: id,
          lastX: event.clientX,
          lastY: event.clientY,
          rects,
          snapshotTaken: result.changed,
          dirty: result.changed
        };
        applyDataChange(result.data, result.changed, { deferPersist: true });
        return;
      }
      if (event.button !== 0) return;
      if (activeTool === "path") {
        const result = model.stepPath(data, routeSlot, id, true, currentMap.size);
        if (result.changed) pushHistory();
        dragState = {
          kind: "path",
          lastId: id,
          lastX: event.clientX,
          lastY: event.clientY,
          rects,
          snapshotTaken: result.changed,
          dirty: result.changed
        };
        applyDataChange(result.data, result.changed, { deferPersist: true });
        return;
      }
      const mode = data.stickers[id] === activeTool ? "remove" : "add";
      const result = model.applySticker(data, id, activeTool, mode, currentMap.cells.length);
      if (result.changed) pushHistory();
      dragState = {
        kind: mode,
        tool: activeTool,
        lastId: id,
        lastX: event.clientX,
        lastY: event.clientY,
        rects,
        snapshotTaken: result.changed,
        dirty: result.changed
      };
      applyDataChange(result.data, result.changed, { deferPersist: true });
    }

    function onShieldPointerMove(event) {
      if (!editing || !currentMap) return;
      if (!dragState) {
        updateHover(event.clientX, event.clientY);
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      const rawSamples = typeof event.getCoalescedEvents === "function" ? event.getCoalescedEvents() : null;
      const samples = rawSamples && rawSamples.length ? rawSamples : [event];
      let nextData = data;
      let anyChanged = false;

      for (const sample of samples) {
        const id = hitCellId(sample.clientX, sample.clientY, dragState.rects);
        if (id === null || id === dragState.lastId) continue;
        const preferHorizontal =
          Math.abs(sample.clientX - dragState.lastX) >= Math.abs(sample.clientY - dragState.lastY);
        const prevId = dragState.lastId;
        dragState.lastId = id;
        dragState.lastX = sample.clientX;
        dragState.lastY = sample.clientY;

        if (dragState.kind === "path") {
          const result = model.stepPath(nextData, routeSlot, id, false, currentMap.size, { preferHorizontal });
          if (result.changed) {
            if (!dragState.snapshotTaken) {
              pushHistory();
              dragState.snapshotTaken = true;
            }
            nextData = result.data;
            anyChanged = true;
          }
        } else {
          const cells = model.interpolateCells(prevId, id, currentMap.size, { preferHorizontal });
          const targets = cells.length ? cells : [id];
          for (const targetId of targets) {
            const result =
              dragState.kind === "erase"
                ? model.applySticker(nextData, targetId, null, "erase", currentMap.cells.length)
                : model.applySticker(nextData, targetId, dragState.tool, dragState.kind, currentMap.cells.length);
            if (result.changed) {
              if (!dragState.snapshotTaken) {
                pushHistory();
                dragState.snapshotTaken = true;
              }
              nextData = result.data;
              anyChanged = true;
            }
          }
        }
      }

      if (anyChanged) {
        dragState.dirty = true;
        applyDataChange(nextData, true, { deferPersist: true });
      }
    }

    function onShieldPointerUp(event) {
      if (!dragState) return;
      event.preventDefault();
      event.stopPropagation();
      const wasDirty = dragState.dirty;
      dragState = null;
      if (wasDirty) persist();
      if (Number.isFinite(event.clientX) && Number.isFinite(event.clientY)) {
        updateHover(event.clientX, event.clientY);
      }
    }

    function onShieldPointerLeave() {
      if (!dragState) clearHover();
    }

    shield.addEventListener("pointerdown", onShieldPointerDown);
    shield.addEventListener("pointermove", onShieldPointerMove);
    shield.addEventListener("pointerup", onShieldPointerUp);
    shield.addEventListener("pointercancel", onShieldPointerUp);
    shield.addEventListener("pointerleave", onShieldPointerLeave);
    shield.addEventListener("click", onShieldBlock);
    shield.addEventListener("mousedown", onShieldBlock);
    shield.addEventListener("contextmenu", onShieldBlock);

    function openQuickMenu(id, node) {
      if (!currentMap?.grid || !node) return;
      quickMenu.innerHTML = "";
      for (const tool of model.TOOLS) {
        if (tool.id === "path") continue;
        const btn = document.createElement("button");
        btn.type = "button";
        btn.style.color = tool.color;
        btn.title = tool.label;
        btn.setAttribute("aria-label", `标记为${tool.label}`);
        btn.innerHTML = ICONS[tool.id];
        btn.addEventListener("click", (event) => {
          event.preventDefault();
          event.stopPropagation();
          const result = model.applySticker(data, id, tool.id, "toggle", currentMap.cells.length);
          if (result.changed) {
            pushHistory();
            visible = true;
            applyDataChange(result.data, true);
          }
          closeQuickMenu();
        });
        quickMenu.append(btn);
      }
      const clearBtn = document.createElement("button");
      clearBtn.type = "button";
      clearBtn.dataset.clear = "true";
      clearBtn.title = "清除该格标记";
      clearBtn.setAttribute("aria-label", "清除该格标记");
      clearBtn.textContent = "清";
      clearBtn.addEventListener("click", (event) => {
        event.preventDefault();
        event.stopPropagation();
        const result = model.applySticker(data, id, null, "erase", currentMap.cells.length);
        if (result.changed) {
          pushHistory();
          applyDataChange(result.data, true);
        }
        closeQuickMenu();
      });
      quickMenu.append(clearBtn);
      quickMenu.hidden = false;
      currentMap.grid.append(quickMenu);
      const gridW = currentMap.grid.clientWidth || 300;
      const menuW = quickMenu.offsetWidth || 176;
      const menuH = quickMenu.offsetHeight || 34;
      const left = Math.max(2, Math.min(node.offsetLeft || 0, gridW - menuW - 2));
      const top = Math.max(2, (node.offsetTop || 0) - menuH - 4);
      quickMenu.style.left = `${left}px`;
      quickMenu.style.top = `${top}px`;
    }

    function onGridContextMenu(event) {
      // Reserve plain right-click in play mode for the simulator/planner handoff in previews.js.
      if (editing || !event.shiftKey || !currentMap || currentMap.beaconMode || currentMap.shroudMode) return;
      const cellNode = event.target?.closest?.("[data-room-x][data-room-y]");
      if (!cellNode) return;
      const id = currentMap.nodes.indexOf(cellNode);
      if (id < 0) return;
      event.preventDefault();
      event.stopPropagation();
      openQuickMenu(id, cellNode);
    }

    function onDocumentPointerDown(event) {
      if (quickMenu.hidden) return;
      if (quickMenu.contains(event.target)) return;
      closeQuickMenu();
    }

    function onWindowKeyDown(event) {
      const target = event.target;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) {
        return;
      }
      if (event.key === "Escape") {
        if (!quickMenu.hidden) {
          closeQuickMenu();
          return;
        }
        if (editing) {
          event.preventDefault();
          setEditing(false);
        }
        return;
      }
      if (!editing) return;
      const lower = event.key.toLowerCase();
      if ((event.metaKey || event.ctrlKey) && lower === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if ((event.metaKey || event.ctrlKey) && lower === "y") {
        event.preventDefault();
        redo();
        return;
      }
      const matched = model.TOOLS.find((tool) => tool.key === event.key);
      if (matched) {
        event.preventDefault();
        activeTool = matched.id;
        renderPanel();
        renderHover();
      }
    }

    function undo() {
      if (!history.length) return;
      redoHistory.push(model.clone(data));
      if (redoHistory.length > 40) redoHistory.shift();
      data = history.pop();
      persist();
      renderAll();
    }

    function redo() {
      if (!redoHistory.length) return;
      history.push(model.clone(data));
      if (history.length > 40) history.shift();
      data = redoHistory.pop();
      persist();
      renderAll();
    }

    function clearFloor() {
      if (model.isEmpty(data)) return;
      pushHistory();
      data = model.createEmpty();
      persist();
      renderAll();
    }

    eyeButton.addEventListener("click", () => {
      visible = !visible;
      renderAll();
    });
    editButton.addEventListener("click", () => setEditing(!editing));
    rangeCheck.addEventListener("change", () => {
      showBeaconRange = rangeCheck.checked;
      renderGrid();
    });
    undoButton.addEventListener("click", undo);
    clearButton.addEventListener("click", clearFloor);

    document.addEventListener("pointerdown", onDocumentPointerDown);
    win?.addEventListener("keydown", onWindowKeyDown);

    function renderPanel() {
      const disabled = !currentMap;
      const summary = model.summarize(data, currentMap);
      const hasAny = !model.isEmpty(data);

      container.dataset.editing = String(editing);
      body.hidden = !editing;

      editButton.disabled = disabled || Boolean(currentMap?.beaconMode || currentMap?.shroudMode);
      editButton.textContent = editing ? "完成标记" : "开始标记";
      editButton.setAttribute("aria-pressed", String(editing));

      eyeButton.disabled = disabled || !hasAny;
      eyeButton.setAttribute("aria-pressed", String(visible));
      eyeButton.title = visible ? "隐藏地图标记" : "显示地图标记";
      eyeButton.setAttribute("aria-label", eyeButton.title);
      eyeButton.dataset.visible = String(visible);

      if (!hasAny) {
        countPill.textContent = "未标记";
        countPill.dataset.empty = "true";
      } else {
        const parts = [];
        if (summary.stickerCount) parts.push(`${summary.stickerCount}贴纸`);
        if (summary.primarySteps) parts.push(`${summary.primarySteps}步`);
        if (!summary.primarySteps && summary.altSteps) parts.push(`备选${summary.altSteps}步`);
        countPill.textContent = parts.join(" · ");
        countPill.dataset.empty = "false";
      }

      for (const [id, btn] of toolButtons.entries()) {
        const active = activeTool === id;
        btn.dataset.active = String(active);
        btn.setAttribute("aria-pressed", String(active));
      }
      shield.dataset.tool = activeTool;

      routeRow.hidden = activeTool !== "path";
      for (const [slotId, btn] of slotButtons.entries()) {
        const active = routeSlot === slotId;
        btn.dataset.active = String(active);
        btn.setAttribute("aria-pressed", String(active));
      }

      rangeCheck.checked = showBeaconRange;
      undoButton.disabled = !history.length;
      clearButton.disabled = !hasAny;

      const shroudSuffix = summary.shroudRemaining !== null ? `/余${summary.shroudRemaining}` : "";
      const beaconSuffix = summary.beaconRemaining !== null ? `/余${summary.beaconRemaining}` : "";
      const shroudOver = summary.shroudRemaining !== null && summary.shrouds > summary.shroudRemaining;
      const beaconOver = summary.beaconRemaining !== null && summary.beacons > summary.beaconRemaining;
      const beaconExtra = summary.beaconRevealCount > 0 ? ` (+${summary.beaconRevealCount}格)` : "";

      summaryBox.innerHTML =
        `<div class="mwi-lab-marks-summary-row">` +
        `<span>主线 <b class="mwi-lab-marks-c-primary">${summary.primarySteps}格</b>${summary.fogInPrimary ? `(暗${summary.fogInPrimary})` : ""}</span>` +
        `<span>备选 <b class="mwi-lab-marks-c-alt">${summary.altSteps}格</b></span>` +
        `</div>` +
        `<div class="mwi-lab-marks-summary-row">` +
        `<span>斗篷 <b class="${shroudOver ? "mwi-lab-marks-c-warn" : "mwi-lab-marks-c-shroud"}">${summary.shrouds}${shroudSuffix}</b></span>` +
        `<span>灯 <b class="${beaconOver ? "mwi-lab-marks-c-warn" : "mwi-lab-marks-c-beacon"}">${summary.beacons}${beaconSuffix}</b>${beaconExtra}</span>` +
        `</div>`;
    }

    function cellCenter(id, size, fallbackUnit) {
      const node = currentMap?.nodes?.[id];
      if (node && node.offsetWidth > 0 && node.offsetHeight > 0) {
        return [node.offsetLeft + node.offsetWidth / 2, node.offsetTop + node.offsetHeight / 2];
      }
      return [((id % size) + 0.5) * fallbackUnit, (Math.floor(id / size) + 0.5) * fallbackUnit];
    }

    function buildSmoothPath(points, radius = 9) {
      if (!points.length) return "";
      if (points.length === 1) return `M ${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`;
      if (points.length === 2) {
        return `M ${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)} L ${points[1][0].toFixed(1)} ${points[1][1].toFixed(1)}`;
      }
      const parts = [`M ${points[0][0].toFixed(1)} ${points[0][1].toFixed(1)}`];
      for (let i = 1; i < points.length - 1; i++) {
        const prev = points[i - 1];
        const curr = points[i];
        const next = points[i + 1];
        const vx1 = prev[0] - curr[0];
        const vy1 = prev[1] - curr[1];
        const vx2 = next[0] - curr[0];
        const vy2 = next[1] - curr[1];
        const len1 = Math.hypot(vx1, vy1);
        const len2 = Math.hypot(vx2, vy2);
        const r = Math.min(radius, len1 * 0.45, len2 * 0.45);
        if (r < 1) {
          parts.push(`L ${curr[0].toFixed(1)} ${curr[1].toFixed(1)}`);
          continue;
        }
        const ax = curr[0] + (vx1 / len1) * r;
        const ay = curr[1] + (vy1 / len1) * r;
        const bx = curr[0] + (vx2 / len2) * r;
        const by = curr[1] + (vy2 / len2) * r;
        parts.push(
          `L ${ax.toFixed(1)} ${ay.toFixed(1)} Q ${curr[0].toFixed(1)} ${curr[1].toFixed(1)} ${bx.toFixed(1)} ${by.toFixed(1)}`
        );
      }
      const end = points[points.length - 1];
      parts.push(`L ${end[0].toFixed(1)} ${end[1].toFixed(1)}`);
      return parts.join(" ");
    }

    function renderSvgPaths() {
      if (!currentMap?.grid || !visible) return;
      const primary = data.routes.primary;
      const alt = data.routes.alt;
      if (primary.length < 2 && alt.length < 2) return;

      const grid = currentMap.grid;
      const fallbackUnit = 60;
      const width = grid.clientWidth || currentMap.size * fallbackUnit;
      const height = grid.clientHeight || currentMap.size * fallbackUnit;

      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("class", "mwi-lab-mark-svg");
      svg.dataset.mwiLabMark = "true";
      svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
      svg.setAttribute("preserveAspectRatio", "none");
      svg.setAttribute("aria-hidden", "true");

      const drawPath = (ids, color, dashed, markerId, offset) => {
        if (ids.length < 2) return "";
        const pts = ids.map((id) => {
          const [x, y] = cellCenter(id, currentMap.size, fallbackUnit);
          return [x + offset, y + offset];
        });
        const d = buildSmoothPath(pts);
        return (
          `<path d="${d}" fill="none" stroke="#0d0f18" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.55"/>` +
          `<path d="${d}" fill="none" stroke="${color}" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" ` +
          `${dashed ? 'stroke-dasharray="6 4" ' : ""}opacity="0.86" marker-end="url(#${markerId})"/>`
        );
      };

      svg.innerHTML =
        `<defs>` +
        `<marker id="mwi-lab-mark-arrow-p" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#91d8e4"/></marker>` +
        `<marker id="mwi-lab-mark-arrow-a" viewBox="0 0 10 10" refX="7" refY="5" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path d="M 0 1 L 10 5 L 0 9 z" fill="#c084fc"/></marker>` +
        `</defs>` +
        drawPath(alt, "#c084fc", true, "mwi-lab-mark-arrow-a", 3) +
        drawPath(primary, "#91d8e4", false, "mwi-lab-mark-arrow-p", 0);

      grid.append(svg);
      svgEl = svg;
    }

    function renderGrid() {
      if (!currentMap?.grid) return;
      const grid = currentMap.grid;
      grid.dataset.mwiLabGrid = "true";
      grid.querySelectorAll('[data-mwi-lab-mark="true"]').forEach((node) => {
        if (node !== quickMenu) node.remove();
      });
      svgEl = null;

      if (editing) {
        grid.dataset.mwiLabMarking = "true";
      } else {
        delete grid.dataset.mwiLabMarking;
      }

      if (visible) {
        const beaconCells = showBeaconRange ? model.beaconPreviewCells(data, currentMap) : new Set();
        const primaryIndex = new Map(data.routes.primary.map((id, idx) => [id, idx]));
        const altIndex = new Map(data.routes.alt.map((id, idx) => [id, idx]));
        const primaryStartsAtZero = data.routes.primary[0] === 0;

        for (let id = 0; id < currentMap.nodes.length; id++) {
          const node = currentMap.nodes[id];
          const cell = currentMap.cells[id];
          if (!node || !cell) continue;
          const isVisited = Boolean(cell.visited);

          if (beaconCells.has(id)) {
            const glow = document.createElement("span");
            glow.className = "mwi-lab-mark-beacon";
            glow.dataset.mwiLabMark = "true";
            glow.setAttribute("aria-hidden", "true");
            node.append(glow);
          }

          const sticker = data.stickers[id];
          if (sticker === "avoid") {
            const veil = document.createElement("span");
            veil.className = "mwi-lab-mark-veil";
            veil.dataset.mwiLabMark = "true";
            veil.setAttribute("aria-hidden", "true");
            node.append(veil);
          } else if (sticker && toolMap[sticker]) {
            const ring = document.createElement("span");
            ring.className = "mwi-lab-mark-ring";
            ring.dataset.mwiLabMark = "true";
            ring.style.boxShadow = `inset 0 0 0 1.5px ${toolMap[sticker].color}88`;
            ring.setAttribute("aria-hidden", "true");
            node.append(ring);
          }

          if (sticker && toolMap[sticker]) {
            const badge = document.createElement("span");
            badge.className = "mwi-lab-mark-badge";
            badge.dataset.mwiLabMark = "true";
            badge.dataset.sticker = sticker;
            badge.dataset.done = String(isVisited);
            badge.style.color = toolMap[sticker].color;
            badge.innerHTML = ICONS[sticker];
            badge.setAttribute("aria-hidden", "true");
            node.append(badge);
          }

          if (primaryIndex.has(id)) {
            const idx = primaryIndex.get(id);
            const step = document.createElement("span");
            step.className = "mwi-lab-mark-step";
            step.dataset.mwiLabMark = "true";
            step.dataset.slot = "primary";
            step.dataset.done = String(isVisited && id !== 0);
            step.textContent = id === 0 && idx === 0 ? "起" : String(primaryStartsAtZero ? idx : idx + 1);
            step.setAttribute("aria-hidden", "true");
            node.append(step);
          } else if (altIndex.has(id)) {
            const idx = altIndex.get(id);
            const step = document.createElement("span");
            step.className = "mwi-lab-mark-step";
            step.dataset.mwiLabMark = "true";
            step.dataset.slot = "alt";
            step.dataset.done = String(isVisited && id !== 0);
            step.textContent = `B${idx + 1}`;
            step.setAttribute("aria-hidden", "true");
            node.append(step);
          }
        }

        renderSvgPaths();
      }

      if (editing) {
        grid.append(shield);
        renderHover();
      }
    }

    function renderAll() {
      renderPanel();
      renderGrid();
    }

    function update(map) {
      if (!map) {
        hide();
        return;
      }
      const nextKey = map.floorKey ?? map.grid;
      if (nextKey !== currentFloorKey) {
        currentFloorKey = nextKey;
        history = [];
        redoHistory = [];
        editing = false;
        dragState = null;
        hoverId = null;
        storageError.hidden = true;
        storageError.textContent = "";
        data =
          typeof nextKey === "string" ? model.loadFloor(storage(), nextKey, map.cells.length) : model.createEmpty();
      } else {
        data = model.normalize(data, map.cells.length);
      }
      currentMap = map;
      bindGrid(map.grid);
      if (editing && (map.beaconMode || map.shroudMode)) {
        editing = false;
        dragState = null;
      }
      renderAll();
    }

    function layout() {
      if (!currentMap || !visible) return;
      if (svgEl) {
        svgEl.remove();
        svgEl = null;
      }
      renderSvgPaths();
    }

    function hide() {
      editing = false;
      dragState = null;
      currentMap = null;
      unbindGrid();
      renderPanel();
    }

    function destroy() {
      hide();
      document.removeEventListener("pointerdown", onDocumentPointerDown);
      win?.removeEventListener("keydown", onWindowKeyDown);
      shield.removeEventListener("pointerdown", onShieldPointerDown);
      shield.removeEventListener("pointermove", onShieldPointerMove);
      shield.removeEventListener("pointerup", onShieldPointerUp);
      shield.removeEventListener("pointercancel", onShieldPointerUp);
      shield.removeEventListener("pointerleave", onShieldPointerLeave);
      shield.removeEventListener("click", onShieldBlock);
      shield.removeEventListener("mousedown", onShieldBlock);
      shield.removeEventListener("contextmenu", onShieldBlock);
      style.remove();
      container.remove();
    }

    renderPanel();

    return {
      element: container,
      update,
      layout,
      hide,
      destroy,
      isEditing: () => editing
    };
  }

  root.MwiLabyrinthAnnotationView = { create };
})(globalThis);
