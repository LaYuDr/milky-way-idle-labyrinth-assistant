(function () {
  "use strict";
  const S = globalThis.MwiLabyrinthSandbox;
  const $ = (id) => document.getElementById(id);

  let mode = "enter"; // "enter" | "shroud" | "beacon"
  let godView = false;
  let hoverId = null;
  let statusMessage = "";
  let currentProfile = S.createDefaultProfile("floor11-rush");
  let run = S.createRun({
    startFloor: 11,
    seed: 202611,
    torchItemHrid: "/items/expert_torch",
    torchCount: 40,
    shroudItemHrid: "/items/expert_shroud",
    shroudCount: 12,
    beaconItemHrid: "/items/expert_beacon",
    beaconCount: 10,
    profile: currentProfile
  });

  function setStatus(text, isError = false) {
    statusMessage = text;
    const el = $("status-bar");
    el.textContent = text;
    el.className = isError ? "status error" : "status";
  }

  function startNewRun(seedOverride) {
    const startFloor = Math.max(1, Math.min(30, Math.floor(Number($("cfg-floor").value) || 11)));
    const seed =
      seedOverride !== undefined ? seedOverride >>> 0 : Math.floor(Number($("cfg-seed").value)) >>> 0 || 202611;
    $("cfg-floor").value = String(startFloor);
    $("cfg-seed").value = String(seed);
    currentProfile.teaCrateItemHrid = $("cfg-tea").value;
    currentProfile.coffeeCrateItemHrid = $("cfg-coffee").value;
    currentProfile.maxAttemptsPerRoom = Math.max(1, Math.min(99, Math.floor(Number($("cfg-attempts").value) || 5)));
    run = S.createRun({
      startFloor,
      seed,
      torchItemHrid: $("cfg-torch-tier").value,
      torchCount: Math.max(0, Math.floor(Number($("cfg-torch-count").value) || 0)),
      shroudItemHrid: $("cfg-shroud-tier").value,
      shroudCount: Math.max(0, Math.floor(Number($("cfg-shroud-count").value) || 0)),
      beaconItemHrid: $("cfg-beacon-tier").value,
      beaconCount: Math.max(0, Math.floor(Number($("cfg-beacon-count").value) || 0)),
      profile: currentProfile
    });
    hoverId = null;
    setStatus(`已按种子 ${seed} 生成第 ${startFloor} 层 1:1 迷宫沙盒`);
    render();
  }

  function formatPct(value) {
    return `${(Math.max(0, Math.min(1, value)) * 100).toFixed(0)}%`;
  }

  function renderGrid() {
    const grid = $("map-grid");
    grid.style.setProperty("--n", String(run.size));
    const connected = S.getConnectedClearedSet(run);
    const beaconPreview =
      mode === "beacon" && hoverId !== null ? new Set(S.getBeaconTargets(run, hoverId).targets) : new Set();

    const fragment = document.createDocumentFragment();
    for (let y = 0; y < run.size; y++) {
      for (let x = 0; x < run.size; x++) {
        const id = y * run.size + x;
        const room = run.roomData[y][x];
        const visible = room.revealed || godView;
        const ev = visible ? S.evaluateRoom(room, run.profile) : null;
        const enterCheck = S.canEnterRoom(run, id);
        const shroudCheck = S.canUseShroud(run, id);

        const btn = document.createElement("button");
        btn.type = "button";
        btn.dataset.id = String(id);
        const classes = ["cell"];
        if (!room.revealed) classes.push("hidden-cell");
        if (!room.revealed && godView) classes.push("god-peek");
        if (room.isCleared) classes.push("cleared");
        if (room.clearedByShroud) classes.push("shrouded");
        if (room.roomType === S.ROOM_TYPE.START) classes.push("start");
        if (room.roomType === S.ROOM_TYPE.DESCEND) classes.push("exit");
        if (visible && room.roomType === S.ROOM_TYPE.TREASURE) classes.push("treasure");
        if (visible && (room.roomType === S.ROOM_TYPE.SKILLING || room.roomType === S.ROOM_TYPE.COMBAT)) {
          classes.push(ev?.wouldSkip ? "blocked" : "passable");
        }
        if (mode === "enter" && enterCheck.ok) classes.push("actionable");
        if (mode === "shroud" && shroudCheck.ok) classes.push("shroud-target");
        if (beaconPreview.has(id)) classes.push("beacon-preview");
        if (connected.has(id)) classes.push("connected");
        btn.className = classes.join(" ");

        let html = `<span class="coord">${x},${y}</span>`;
        if (mode === "beacon" && hoverId === id) {
          html += `<span class="beacon-badge">+${beaconPreview.size}</span>`;
        }
        if (visible) {
          html += `<span class="room-name">${S.roomLabel(room)}</span>`;
          if (room.roomType === S.ROOM_TYPE.SKILLING || room.roomType === S.ROOM_TYPE.COMBAT) {
            html += `<span class="room-lv ${ev?.wouldSkip ? "warn" : ""}">Lv.${room.recommendedLevel}</span>`;
            html += `<span class="room-rate">${formatPct(ev?.winRate || 0)}</span>`;
          } else if (room.roomType === S.ROOM_TYPE.TREASURE) {
            html += `<span class="room-tag">${room.isCleared ? "已领" : "宝箱"}</span>`;
          } else if (room.roomType === S.ROOM_TYPE.DESCEND) {
            html += `<span class="room-tag">${room.isCleared ? "可下层" : "出口"}</span>`;
          }
          if (room.clearedByShroud) html += `<span class="room-flag">斗篷</span>`;
          else if (room.failCount > 0 && !room.isCleared)
            html += `<span class="room-flag fail">败${room.failCount}</span>`;
          else if (room.entryCount > 0 && !room.isCleared) html += `<span class="room-flag">已进</span>`;
        } else {
          html += `<span class="room-name muted">?</span>`;
        }
        btn.innerHTML = html;
        fragment.appendChild(btn);
      }
    }
    grid.replaceChildren(fragment);
  }

  function renderStats() {
    const view = S.toClientView(run);
    const exitRoom = S.roomById(run, run.size * run.size - 1);
    const exitExp = S.expectedRewardsForRoom(S.ROOM_TYPE.DESCEND, run.currentFloor);
    const chestExp = S.expectedRewardsForRoom(S.ROOM_TYPE.TREASURE, run.currentFloor);
    const range = S.floorLevelRange(run.currentFloor);
    const hiddenCount = run.roomData.flat().filter((r) => !r.revealed).length;

    $("floor-summary").textContent =
      `第 ${run.currentFloor} 层 · ${run.size}×${run.size} · 等级 ${range.min}–${range.max} · 未揭示 ${hiddenCount} 格 · 剩余宝箱 ${view.treasureRemaining}/${view.treasureTotal}`;

    $("supplies-summary").innerHTML = `
      <div><strong>火把：</strong>${run.supplies.torchCount}（已耗 ${run.usedSupplies.torchesSpent}，保留 ${run.usedSupplies.torchesPreserved}）</div>
      <div><strong>斗篷：</strong>${run.supplies.shroudCount}（已用 ${run.usedSupplies.shroudsUsed}，失败 ${run.usedSupplies.shroudsFailed}）</div>
      <div><strong>探照灯：</strong>${run.supplies.beaconCount}（已用 ${run.usedSupplies.beaconsUsed}）</div>
      <div><strong>耗时 / 积分：</strong>${Math.round(run.elapsedSeconds)} 秒 / ${run.loot.points} 分</div>
    `;

    $("loot-summary").innerHTML = `
      <div><strong>迷宫代币：</strong>${run.loot.tokens}</div>
      <div><strong>生活 / 战斗紫盒：</strong>${run.loot.skillingBoxes} / ${run.loot.combatBoxes}</div>
      <div><strong>精炼宝箱：</strong>${run.loot.refinementChests}</div>
      <div><strong>宝箱 / 通关房：</strong>${run.loot.treasuresClaimed} 宝 / ${run.loot.roomsCleared} 房</div>
      <div><strong>本层单宝箱期望：</strong>${chestExp.tokens} 代币 + 各 ${chestExp.skillingBoxes.toFixed(2)} 紫盒</div>
      <div><strong>本层出口期望：</strong>${exitExp.tokens} 代币 + 各 ${exitExp.skillingBoxes.toFixed(2)} 紫盒 + ${exitExp.refinementChests.toFixed(2)} 精炼箱</div>
    `;

    $("btn-next-floor").disabled = !exitRoom?.isCleared;
    $("btn-god-view").setAttribute("aria-pressed", String(godView));
    $("btn-god-view").textContent = godView ? "上帝视角：开（可透视迷雾）" : "上帝视角：关（真实迷雾）";
    for (const m of ["enter", "shroud", "beacon"]) {
      const btn = $(`mode-${m}`);
      if (btn) btn.setAttribute("aria-pressed", String(mode === m));
    }
  }

  function renderProfileTable() {
    const tbody = $("profile-tbody");
    const range = S.floorLevelRange(run.currentFloor);
    const rows = [
      ...S.SKILL_ROOMS.map((s) => ({ ...s, isCombat: false })),
      ...S.COMBAT_ROOMS.map((c) => ({ ...c, isCombat: true }))
    ];
    const html = rows
      .map((item) => {
        const cfg = run.profile.rooms[item.key];
        const sampleLow = item.isCombat
          ? { roomType: S.ROOM_TYPE.COMBAT, monsterHrid: item.monsterHrid, recommendedLevel: range.min }
          : { roomType: S.ROOM_TYPE.SKILLING, skillHrid: item.skillHrid, recommendedLevel: range.min };
        const sampleHigh = { ...sampleLow, recommendedLevel: range.max };
        const evLow = S.evaluateRoom(sampleLow, run.profile);
        const evHigh = S.evaluateRoom(sampleHigh, run.profile);
        const status =
          evLow.wouldSkip && evHigh.wouldSkip
            ? "全红跳过"
            : evLow.winRate >= 0.7 && evHigh.winRate >= 0.7
              ? "稳过"
              : evLow.winRate >= 0.25
                ? "部分可过"
                : "难/需斗篷";
        const extraCol = item.isCombat
          ? `<input type="number" class="mini-input" data-room="${item.key}" data-field="maxClearLevel" value="${cfg.maxClearLevel ?? 200}" />`
          : `<input type="number" class="mini-input" step="0.05" data-room="${item.key}" data-field="efficiency" value="${cfg.efficiency ?? 0}" />`;
        return `<tr>
          <td>${item.zh}</td>
          <td>${item.isCombat ? "战斗" : "生活"}</td>
          <td><input type="number" class="mini-input" data-room="${item.key}" data-field="effectiveLevel" value="${cfg.effectiveLevel}" /></td>
          <td><input type="number" class="mini-input" data-room="${item.key}" data-field="skipThreshold" value="${cfg.skipThreshold}" /></td>
          <td>${extraCol}</td>
          <td>${formatPct(evLow.winRate)} – ${formatPct(evHigh.winRate)}</td>
          <td>${status}</td>
        </tr>`;
      })
      .join("");
    tbody.innerHTML = html;
  }

  function renderLog() {
    const list = $("action-log");
    list.innerHTML = run.log
      .slice()
      .reverse()
      .map((entry) => `<li><span class="log-floor">F${entry.floor}</span> ${entry.text}</li>`)
      .join("");
  }

  function render() {
    renderGrid();
    renderStats();
    renderProfileTable();
    renderLog();
  }

  function handleCellClick(id) {
    if (mode === "beacon") {
      const res = S.useBeacon(run, id);
      if (!res.ok) setStatus(res.reason, true);
      else setStatus(`探照灯已揭示 ${res.revealed.length} 格`);
      render();
      return;
    }
    if (mode === "shroud") {
      const res = S.useShroud(run, id);
      if (!res.ok) setStatus(res.reason, true);
      else
        setStatus(
          res.succeeded ? `斗篷成功清除，并揭示周围 ${res.revealed.length} 格` : "斗篷使用失败（已消耗 1 个）",
          !res.succeeded
        );
      render();
      return;
    }
    const res = S.enterRoom(run, id, { retryUntilClear: $("cfg-retry").checked });
    if (!res.ok) setStatus(res.reason, true);
    else setStatus(res.cleared ? "房间已通关" : `本次挑战失败（可继续重试，不重复扣火把）`, !res.cleared);
    render();
  }

  function bindEvents() {
    $("map-grid").addEventListener("click", (event) => {
      const btn = event.target.closest("button.cell");
      if (!btn) return;
      handleCellClick(Number(btn.dataset.id));
    });
    $("map-grid").addEventListener("pointerover", (event) => {
      const btn = event.target.closest("button.cell");
      const nextHover = btn ? Number(btn.dataset.id) : null;
      if (nextHover !== hoverId) {
        hoverId = nextHover;
        if (mode === "beacon") renderGrid();
      }
    });
    $("map-grid").addEventListener("pointerleave", () => {
      if (hoverId !== null) {
        hoverId = null;
        if (mode === "beacon") renderGrid();
      }
    });

    for (const m of ["enter", "shroud", "beacon"]) {
      $(`mode-${m}`).addEventListener("click", () => {
        mode = m;
        render();
      });
    }
    $("btn-god-view").addEventListener("click", () => {
      godView = !godView;
      render();
    });
    $("btn-start-run").addEventListener("click", () => startNewRun());
    $("btn-random-seed").addEventListener("click", () => startNewRun(Math.floor(Math.random() * 1e9) + 1));
    $("btn-next-floor").addEventListener("click", () => {
      const res = S.advanceFloor(run);
      if (!res.ok) setStatus(res.reason, true);
      else setStatus(`已进入第 ${res.floor} 层`);
      render();
    });

    $("btn-preset-f11").addEventListener("click", () => {
      currentProfile = S.createDefaultProfile("floor11-rush");
      $("cfg-floor").value = "11";
      startNewRun();
    });
    $("btn-preset-balanced").addEventListener("click", () => {
      currentProfile = S.createDefaultProfile("balanced");
      $("cfg-floor").value = "6";
      startNewRun();
    });

    $("btn-copy-snippet").addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(S.WEBPAGE_EXPORT_SNIPPET);
        setStatus("已复制只读网页导出脚本：切到游戏标签页 F12 控制台粘贴运行即可导出角色 JSON");
      } catch (_err) {
        $("import-json").value = S.WEBPAGE_EXPORT_SNIPPET;
        setStatus("剪贴板不可用，已把导出脚本填入下方文本框，可手动复制");
      }
    });

    $("btn-import-json").addEventListener("click", () => {
      try {
        const parsed = JSON.parse($("import-json").value);
        currentProfile = S.importProfile(parsed);
        if (parsed.supplies) {
          if (parsed.supplies.torchItemHrid) $("cfg-torch-tier").value = parsed.supplies.torchItemHrid;
          if (Number.isFinite(Number(parsed.supplies.torchCount)))
            $("cfg-torch-count").value = String(parsed.supplies.torchCount);
          if (parsed.supplies.shroudItemHrid) $("cfg-shroud-tier").value = parsed.supplies.shroudItemHrid;
          if (Number.isFinite(Number(parsed.supplies.shroudCount)))
            $("cfg-shroud-count").value = String(parsed.supplies.shroudCount);
          if (parsed.supplies.beaconItemHrid) $("cfg-beacon-tier").value = parsed.supplies.beaconItemHrid;
          if (Number.isFinite(Number(parsed.supplies.beaconCount)))
            $("cfg-beacon-count").value = String(parsed.supplies.beaconCount);
        }
        if (Number.isFinite(Number(parsed.currentFloor)) && parsed.currentFloor >= 1) {
          $("cfg-floor").value = String(Math.floor(Number(parsed.currentFloor)));
        }
        $("cfg-tea").value = currentProfile.teaCrateItemHrid;
        $("cfg-coffee").value = currentProfile.coffeeCrateItemHrid;
        $("cfg-attempts").value = String(currentProfile.maxAttemptsPerRoom);
        startNewRun();
        setStatus(`已成功导入角色「${currentProfile.name}」并重置沙盒`);
      } catch (error) {
        setStatus(`导入失败：${error.message}`, true);
      }
    });

    $("btn-export-json").addEventListener("click", () => {
      $("import-json").value = JSON.stringify(
        {
          ...run.profile,
          supplies: run.supplies,
          currentFloor: run.currentFloor
        },
        null,
        2
      );
      setStatus("已将当前角色配置导出到文本框");
    });

    $("profile-tbody").addEventListener("change", (event) => {
      const input = event.target.closest("input[data-room]");
      if (!input) return;
      const key = input.dataset.room;
      const field = input.dataset.field;
      const val = Number(input.value);
      if (Number.isFinite(val) && run.profile.rooms[key]) {
        run.profile.rooms[key][field] = val;
        currentProfile.rooms[key][field] = val;
        render();
      }
    });
  }

  bindEvents();
  setStatus(statusMessage || "已就绪：可直接点击相邻格挑战，或切换斗篷 / 探照灯模式模拟高层探索");
  render();
})();
