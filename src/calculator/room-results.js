(function (root) {
  "use strict";
  root.MwiLabyrinthCalculatorModules["room-results"] = function (ctx) {
    const key = "mwi-labyrinth:calculator:room-results:v1";
    const encode = (value) => JSON.stringify(value, (_key, v) => (v === Infinity ? { mwiLabNumber: "Infinity" } : v));
    const decode = (value) =>
      JSON.parse(value, (_key, v) =>
        v && typeof v === "object" && Object.keys(v).length === 1 && v.mwiLabNumber === "Infinity" ? Infinity : v
      );
    const savedAtFormatter = typeof Intl?.DateTimeFormat === "function" ? new Intl.DateTimeFormat() : null;
    const formatSavedAt = (ts) => (savedAtFormatter ? savedAtFormatter.format(ts) : new Date(ts).toLocaleString());
    let scope = "",
      records = new Map(),
      recordsRevision = 0,
      writeRevision = 0,
      lastRestoreSig = "",
      lastRestoreCells = null,
      dirty = false,
      saveTimer = null;
    const pending = new Map();
    ctx.roomResultsStorageError = false;
    function normalizeFloorKey(raw) {
      if (typeof raw !== "string" || !raw) return "";
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length === 3) {
          return JSON.stringify([String(parsed[0] ?? ""), String(parsed[1] ?? ""), Number(parsed[2])]);
        }
      } catch {
        /* Keep raw key when non-JSON. */
      }
      return raw;
    }
    ctx.getRoomEvaluations = (floorKey) => {
      const state = ctx.getGameState?.() || null;
      const liveScope = ctx.roomResultScope(state);
      const activeScope = scope || liveScope;
      if (floorKey && activeScope && normalizeFloorKey(floorKey) !== normalizeFloorKey(activeScope)) return {};
      if (floorKey && !activeScope) return {};

      const rows = Array.isArray(state?.characterLabyrinth?.roomData) ? state.characterLabyrinth.roomData : null;
      const shroudItemHrid = state?.characterLabyrinth?.shroudItemHrid || null;
      const manualIgnoreSkip = Boolean(state?.characterSetting?.labyrinthManualPathIgnoreSkip);
      const out = {};

      const toEval = (roomKey, clearChance, expectedSecondsPerClear) => {
        if (!Number.isFinite(clearChance)) return null;
        const p = Math.min(1, Math.max(0, Number(clearChance)));
        const t_f = 120;
        let t_s = 120;
        if (p > 0 && Number.isFinite(expectedSecondsPerClear)) {
          const derived = expectedSecondsPerClear - ((1 - p) * t_f + 1) / p;
          t_s = Math.min(120, Math.max(1, derived));
        }
        const [x, y] = roomKey.split(",").map(Number);
        const room = rows?.[y]?.[x] || null;
        const lv = Number(room?.recommendedLevel);
        const rawSigma =
          shroudItemHrid && Number.isFinite(lv) ? root.MwiLabyrinthShrouds?.success?.(shroudItemHrid, lv) : null;
        const sigma = Number.isFinite(rawSigma) ? rawSigma : null;
        let queueable = true;
        if (room && !manualIgnoreSkip && typeof root.MwiLabyrinthRules?.getRoomTypeKey === "function") {
          const typeKey = root.MwiLabyrinthRules.getRoomTypeKey(room);
          if (typeKey && typeof ctx.resolveAutomationSkipThreshold === "function" && Number.isFinite(lv)) {
            const threshold = ctx.resolveAutomationSkipThreshold(null, typeKey, state);
            const effLevel =
              room.roomType === ctx.LABYRINTH_COMBAT_ROOM_TYPE
                ? ctx.getAutomationCombatBaseLevel?.(state)
                : ctx.getSkillLevel?.(state?.characterSkillMap, room.skillHrid);
            if (Number.isFinite(threshold) && Number.isFinite(effLevel) && effLevel > 0) {
              queueable = lv - effLevel < threshold;
            }
          }
        }
        return { p, t_s, t_f, σ: sigma, queueable };
      };

      for (const [roomKey, entry] of records.entries()) {
        const r = entry?.result;
        if (!r || !Number.isFinite(r.clearChance)) continue;
        const ev = toEval(roomKey, r.clearChance, r.expectedSecondsPerClear);
        if (ev) out[roomKey] = ev;
      }
      if (ctx.latestRoomEstimateByRoomKey instanceof Map) {
        for (const [roomKey, est] of ctx.latestRoomEstimateByRoomKey.entries()) {
          if (Object.hasOwn(out, roomKey) || !est) continue;
          const ev = toEval(roomKey, est.clearChance, est.expectedSeconds ?? est.expectedSecondsPerClear);
          if (ev) out[roomKey] = ev;
        }
      }
      return out;
    };
    ctx.flushRoomResults = () => {
      if (saveTimer !== null) ctx.clearTimeout(saveTimer);
      saveTimer = null;
      if (dirty && scope) {
        const owner = JSON.parse(scope)[0];
        pending.set(owner, { schema: 1, scope, rooms: [...records.values()], rev: ++writeRevision });
        dirty = false;
      }
      for (const [owner, payload] of pending) {
        try {
          const raw = encode(payload);
          if (raw.length > 2000000) continue;
          ctx.storage.setItem(key, raw, owner);
          const stored = ctx.storage.getItem(key, owner);
          if (stored && stored.length === raw.length && stored.slice(-32) === raw.slice(-32)) {
            pending.delete(owner);
          }
        } catch {
          // Keep the pending snapshot for retry; never write it under the live owner.
        }
      }
      ctx.roomResultsStorageError = pending.has(ctx.storageIdentity());
      return pending.size === 0;
    };
    if (typeof document !== "undefined") {
      ctx.listen(ctx.window, "pagehide", ctx.flushRoomResults);
      ctx.listen(document, "visibilitychange", () => {
        if (document.hidden) ctx.flushRoomResults();
      });
    }
    ctx.roomResultScope = (state) => {
      const labyrinth = state?.characterLabyrinth,
        identity = ctx.storageIdentity();
      return identity && labyrinth?.startedAt && Number.isInteger(labyrinth.currentFloor)
        ? JSON.stringify([identity, String(labyrinth.startedAt), labyrinth.currentFloor])
        : "";
    };
    ctx.syncRoomResultScope = (state) => {
      const next = ctx.roomResultScope(state);
      // Loading, temporary navigation and missing identity must not erase the saved floor.
      if (!next || next === scope) return next;
      ctx.flushRoomResults();
      scope = next;
      records = new Map();
      ctx.roomResultsStorageError = false;
      ctx.clearDisplayedRoomData();
      const raw = ctx.storage.getItem(key);
      if (!raw) return next;
      try {
        if (raw.length > 2000000) throw new Error("Room results too large");
        const data = decode(raw);
        if (data.schema !== 1 || data.scope !== scope || !Array.isArray(data.rooms) || data.rooms.length > 4096)
          throw new Error("Room results scope or schema mismatch");
        for (const entry of data.rooms) {
          if (!/^\d{1,2},\d{1,2}$/.test(entry?.key) || !Number.isFinite(entry.savedAt)) continue;
          const r = entry.result;
          if (
            r &&
            (!Number.isFinite(r.clearChance) ||
              r.clearChance < 0 ||
              r.clearChance > 1 ||
              !(
                r.expectedSecondsPerClear === Infinity ||
                (Number.isFinite(r.expectedSecondsPerClear) && r.expectedSecondsPerClear >= 0)
              ))
          )
            continue;
          if (!r && !entry.skillingPreview && !entry.combatPreview) continue;
          records.set(entry.key, entry);
        }
      } catch {
        ctx.storage.removeItem(key);
      }
      return next;
    };
    ctx.resetSavedRoomResults = (state) => {
      if (!ctx.syncRoomResultScope(state)) return;
      if (saveTimer !== null) ctx.clearTimeout(saveTimer);
      saveTimer = null;
      dirty = false;
      pending.delete(ctx.storageIdentity());
      records.clear();
      ctx.storage.removeItem(key);
      ctx.roomResultsStorageError = ctx.storage.getItem(key) !== null;
      ctx.clearDisplayedRoomData();
    };
    ctx.saveRoomResult = (state, roomKey, result, cell) => {
      // Do not let an old asynchronous simulation write into a different floor or character.
      if (!scope || ctx.roomResultScope(state) !== scope || ctx.roomResultScope(ctx.getGameState()) !== scope) return;
      const skillingPreview = ctx.skillingPreviewByCell.get(cell) || null;
      const combatPreview = ctx.combatPreviewByCell.get(cell) || null;
      if (!result && !skillingPreview && !combatPreview) return;
      const cloneValue = (val) => {
        if (val === null || val === undefined) return null;
        try {
          return structuredClone(val);
        } catch {
          return decode(encode(val));
        }
      };
      const entry = {
        key: roomKey,
        savedAt: Date.now(),
        result: result
          ? {
              clearChance: result.clearChance,
              expectedSecondsPerClear: result.expectedSecondsPerClear ?? Infinity,
              debug: String(result.debug || "")
            }
          : null,
        skillingPreview: cloneValue(skillingPreview),
        combatPreview: cloneValue(combatPreview)
      };
      records.set(roomKey, entry);
      recordsRevision += 1;
      lastRestoreSig = "";
      dirty = true;
      if (saveTimer === null) saveTimer = ctx.setTimeout(ctx.flushRoomResults, 250);
    };
    ctx.isRoomResultDisplayable = (state, roomKey, cell) => {
      const [x, y] = roomKey.split(",").map(Number);
      const room = state?.characterLabyrinth?.roomData?.[y]?.[x];
      return (
        ctx.isCalculableRoom(room) &&
        room.isCleared !== true &&
        !String(cell?.className || "").includes("LabyrinthPanel_clearedRoom")
      );
    };
    ctx.invalidateSavedRoomKeys = (state, roomKeys) => {
      if (!Array.isArray(roomKeys) || !roomKeys.length) return;
      if (!scope || ctx.roomResultScope(state) !== scope) return;
      let removed = false;
      for (const roomKey of roomKeys) {
        if (records.delete(roomKey)) removed = true;
      }
      if (removed) {
        recordsRevision += 1;
        lastRestoreSig = "";
        dirty = true;
        if (saveTimer === null) saveTimer = ctx.setTimeout(ctx.flushRoomResults, 250);
      }
    };
    ctx.getSavedRoomResult = (state, roomKey) => {
      if (!roomKey || !scope || ctx.roomResultScope(state) !== scope) return null;
      return records.get(roomKey) || null;
    };
    ctx.hasSavedRoomResult = (state, roomKey) => {
      if (ctx.roomResultScope(state) !== scope || !records.has(roomKey)) return false;
      const record = records.get(roomKey);
      if (record.combatPreview) {
        if (record.combatPreview.combatModelSignature !== ctx.COMBAT_MODEL_SIGNATURE) return false;
        const [rx, ry] = roomKey.split(",").map(Number);
        const monsterHrid =
          record.combatPreview.monsterHrid || state?.characterLabyrinth?.roomData?.[ry]?.[rx]?.monsterHrid;
        const expectedProfileHash = ctx.getLatestCombatProfileHash?.(monsterHrid);
        if (expectedProfileHash && record.combatPreview.profileHash !== expectedProfileHash) return false;
        const impact = record.combatPreview.upgradeImpact;
        if (impact) {
          if (Object.values(impact).some((item) => item?.cost !== null && !Number.isFinite(item?.experiencePerHour))) {
            return false;
          }
        } else if (!ctx.COMBAT_UPGRADE_ON_HOVER) {
          return false;
        }
      }
      const preview = record.skillingPreview;
      if (preview && preview.type !== "reward-only") {
        const [rx, ry] = roomKey.split(",").map(Number);
        const skillHrid =
          (preview.skillId ? `/skills/${preview.skillId}` : "") ||
          state?.characterLabyrinth?.roomData?.[ry]?.[rx]?.skillHrid;
        const expectedSkillKey = ctx.getLatestSkillProfileKey?.(skillHrid);
        if (expectedSkillKey && preview.profileKey !== expectedSkillKey) return false;
      }
      // Keep older badges visible while the normal incremental calculation fills new preview fields.
      return !preview || preview.type === "reward-only" || preview.upgradePreviewVersion === 1;
    };
    ctx.restoreSavedRoomResults = (state) => {
      ctx.bindFloorExitPreview(state);
      if (!ctx.roomResultScope(state) || ctx.roomResultScope(state) !== scope) return;
      const rows = state.characterLabyrinth.roomData;
      if (!Array.isArray(rows) || !rows.length || !rows[0]?.length) return;
      const width = rows[0].length;
      const flatRooms = rows.flat();
      const cells = ctx.findRoomGridCells(flatRooms.length);
      if (cells.length !== flatRooms.length) return;
      for (let index = 0; index < flatRooms.length; index++) {
        const room = flatRooms[index];
        if (
          !room?.roomType ||
          (room.roomType !== ctx.LABYRINTH_TREASURE_ROOM_TYPE && room.roomType !== ctx.LABYRINTH_DESCEND_ROOM_TYPE)
        )
          continue;
        const roomKey = `${index % width},${Math.floor(index / width)}`;
        if (records.has(roomKey)) continue;
        const preview = ctx.buildRewardOnlyPreview(state, room);
        if (preview) {
          ctx.setCellSkillingPreview(cells[index], preview);
          ctx.saveRoomResult(state, roomKey, null, cells[index]);
        }
      }
      const sameCells =
        Array.isArray(lastRestoreCells) &&
        lastRestoreCells.length === cells.length &&
        cells.every((cell, i) => cell === lastRestoreCells[i]);
      let displaySig = `${scope}|${recordsRevision}|${records.size}`;
      for (const entry of records.values()) {
        const [x, y] = entry.key.split(",").map(Number);
        const cell = x < width && y < rows.length ? cells[y * width + x] : null;
        if (!cell) continue;
        const displayable = entry.result ? ctx.isRoomResultDisplayable(state, entry.key, cell) : true;
        const hasBadge = entry.result ? Boolean(cell.querySelector(`.${ctx.BADGE_CLASS}`)) : true;
        displaySig += `|${entry.key}:${displayable ? 1 : 0}:${hasBadge ? 1 : 0}`;
      }
      if (sameCells && displaySig === lastRestoreSig) return;
      for (const entry of records.values()) {
        const [x, y] = entry.key.split(",").map(Number),
          cell = x < width && y < rows.length ? cells[y * width + x] : null;
        if (!cell) continue;
        if (entry.result && !ctx.isRoomResultDisplayable(state, entry.key, cell)) {
          ctx.removeBadge(cell);
          ctx.clearCellSkillingPreview(cell);
          ctx.clearCellCombatPreview(cell);
          ctx.clearRoomEstimate(entry.key);
          continue;
        }
        if (entry.result && !cell.querySelector(`.${ctx.BADGE_CLASS}`)) {
          const r = entry.result;
          ctx.upsertBadge(
            cell,
            r.clearChance,
            r.expectedSecondsPerClear,
            `${r.debug}\n上次计算：${formatSavedAt(entry.savedAt)}`
          );
        }
        if (entry.result && !ctx.latestRoomEstimateByRoomKey.has(entry.key))
          ctx.updateRoomEstimate(entry.key, entry.result);
        if (entry.skillingPreview && !ctx.skillingPreviewByCell.has(cell))
          ctx.setCellSkillingPreview(cell, entry.skillingPreview);
        if (entry.combatPreview && !ctx.combatPreviewByCell.has(cell))
          ctx.setCellCombatPreview(cell, entry.combatPreview);
      }
      lastRestoreCells = cells;
      lastRestoreSig = displaySig;
    };
    const refresh = ctx.refreshControlPanelPlacement;
    ctx.refreshControlPanelPlacement = () => {
      if (ctx.destroyed) return null;
      ctx.syncRoomResultScope(ctx.getGameState());
      const panel = refresh();
      ctx.restoreSavedRoomResults(ctx.getGameState());
      return panel;
    };
    const signature = ctx.getLabyrinthDisplaySignature;
    ctx.getLabyrinthDisplaySignature = (state) => ctx.roomResultScope(state) || signature(state);
    const newRooms = ctx.getNewCalculableRoomKeys;
    ctx.getNewCalculableRoomKeys = (state) =>
      newRooms(state).filter(
        (roomKey) => !ctx.hasSavedRoomResult(state, roomKey) && ctx.isRoomResultDisplayable(state, roomKey)
      );
    const schedule = ctx.scheduleAutoRecalcIfNeeded;
    ctx.scheduleAutoRecalcIfNeeded = (state) => {
      if (ctx.destroyed || ctx.manualUpdateRunning || !ctx.roomResultScope(state) || !ctx.getInitClientData()) return;
      if (!ctx.autoRecalcArmed) {
        // An empty baseline discovers all currently revealed rooms; persisted rooms are filtered above.
        ctx.autoRecalcArmed = true;
        ctx.autoRecalcLabyrinthSignature = ctx.getLabyrinthDisplaySignature(state);
        ctx.lastCalculatedCalculableRoomEntries = new Set();
      }
      schedule(state);
    };
    const manual = ctx.runManualUpdate;
    ctx.runManualUpdate = async (options = {}) => {
      if (ctx.destroyed || ctx.manualUpdateRunning) return;
      const state = ctx.getGameState();
      ctx.syncRoomResultScope(state);
      if ((options.trigger || "manual") === "manual") ctx.resetSavedRoomResults(state);
      try {
        await manual(options);
      } finally {
        ctx.flushRoomResults();
      }
      if (!ctx.destroyed && ctx.roomResultsStorageError)
        ctx.setControlStatus({ running: false, message: "结果仅保留在本页，本机保存失败。请检查浏览器存储空间。" });
    };
  };
})(globalThis);
