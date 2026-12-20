// Adapted from 迷宫胜率计算器 1.6.0, dakonglong, MIT. See docs/THIRD_PARTY.md.
(function (root) {
  "use strict";
  root.MwiLabyrinthCalculatorModules ||= {};
  root.MwiLabyrinthCalculatorModules["live-progress"] = function (ctx) {
    ctx.findRoomGridParent = function findRoomGridParent(totalCells) {
      const allCells = Array.from(document.querySelectorAll('div[class*="LabyrinthPanel_roomCell"]'));
      if (!allCells.length) {
        return null;
      }

      const parentCount = new Map();
      for (const cell of allCells) {
        const parent = cell.parentElement;
        if (!parent) {
          continue;
        }
        parentCount.set(parent, (parentCount.get(parent) || 0) + 1);
      }

      const candidates = [];
      for (const [parent, count] of parentCount.entries()) {
        if (count === totalCells) {
          candidates.push(parent);
        }
      }
      if (!candidates.length) {
        return null;
      }

      return (
        candidates.find((parent) =>
          parent.querySelector('svg[aria-label="Exit"], use[href$="#flag"], use[xlink\\:href$="#flag"]')
        ) || candidates[0]
      );
    };

    ctx.findRoomGridCells = function findRoomGridCells(totalCells) {
      const preferredParent = ctx.findRoomGridParent(totalCells);
      if (!preferredParent) {
        return [];
      }
      return Array.from(preferredParent.children).filter((el) =>
        String(el.className || "").includes("LabyrinthPanel_roomCell")
      );
    };

    ctx.toRoomKey = function toRoomKey(x, y) {
      return `${x},${y}`;
    };

    ctx.parseRoomKey = function parseRoomKey(roomKey) {
      if (!roomKey) {
        return null;
      }
      const [xRaw, yRaw] = String(roomKey).split(",");
      const x = Number(xRaw);
      const y = Number(yRaw);
      if (!Number.isInteger(x) || !Number.isInteger(y)) {
        return null;
      }
      return { x, y };
    };

    ctx.getRoomKeyFromCell = function getRoomKeyFromCell(cell) {
      if (!cell) {
        return "";
      }
      const x = Number(cell.getAttribute("data-room-x"));
      const y = Number(cell.getAttribute("data-room-y"));
      if (!Number.isInteger(x) || !Number.isInteger(y)) {
        return "";
      }
      return ctx.toRoomKey(x, y);
    };

    ctx.clearDisplayedRoomData = function clearDisplayedRoomData() {
      ctx.hidePreviewTooltip();
      ctx.skillingPreviewByCell = new WeakMap();
      ctx.combatPreviewByCell = new WeakMap();
      ctx.latestRoomEstimateByRoomKey.clear();
      const roomCells = Array.from(document.querySelectorAll('div[class*="LabyrinthPanel_roomCell"]'));
      for (const cell of roomCells) {
        ctx.removeBadge(cell);
      }
    };

    ctx.parseLabyrinthPathData = function parseLabyrinthPathData(pathData) {
      if (Array.isArray(pathData)) {
        return pathData;
      }
      if (typeof pathData === "string" && pathData) {
        try {
          const parsed = JSON.parse(pathData);
          return Array.isArray(parsed) ? parsed : [];
        } catch (_error) {
          return [];
        }
      }
      return [];
    };

    ctx.getCurrentPathRoomKey = function getCurrentPathRoomKey(state) {
      const labyrinth = state?.characterLabyrinth;
      if (!labyrinth) {
        return "";
      }
      const path = ctx.parseLabyrinthPathData(labyrinth.pathData);
      const point = path[0];
      if (!point) {
        return "";
      }
      const x = Number(point.x);
      const y = Number(point.y);
      if (!Number.isInteger(x) || !Number.isInteger(y)) {
        return "";
      }
      return `${x},${y}`;
    };

    ctx.getLiveActionRateHost = function getLiveActionRateHost() {
      const actionName = document.querySelector("div[class*='Header_actionName']");
      if (!actionName) {
        return null;
      }
      return actionName.querySelector("div[class*='Header_displayName']") || actionName;
    };

    ctx.LIVE_COMBAT_STALE_MS = 3000;
    ctx.LIVE_COMBAT_RESUME_TRIALS = 4000;
    ctx.LIVE_COMBAT_RESUME_DEBOUNCE_MS = 120;
    ctx.LIVE_COMBAT_RESUME_MAX_AGE_MS = 3500;
    ctx.latestLiveRoomEstimate = null;
    ctx.lastLiveRoomProgressOverride = null;
    ctx.liveCombatProfileCache = { key: "", profile: null };
    ctx.liveCombatPendingEnsureKeys = new Set();
    ctx.liveCombatRefreshTimerId = 0;
    ctx.liveLabyrinthContextActive = false;
    ctx.liveServerClockOffsetMs = null;
    ctx.liveCombatLastContext = null;
    ctx.liveCombatTracker = root.MwiLabyrinthLiveCombatTracker?.createTracker?.() || null;
    ctx.liveCombatResume = {
      seq: 0,
      inFlight: false,
      debounceTimerId: 0,
      pendingRequest: null,
      lastSolvedKey: "",
      lastSolvedAtMs: 0,
      result: null
    };
    ctx.liveCombatHealth = {
      battleId: "",
      roomKey: "",
      roomMonsterHrid: "",
      stateCombatStartTime: "",
      localStartMs: NaN,
      lastPacketLocalMs: NaN,
      lastWsBattleId: "",
      lastHpKey: "",
      wsAnchored: false,
      gate: root.MwiLabyrinthLiveCombat?.createRestartGate?.() || null
    };
    ctx.liveSkillingHealth = {
      timeoutAt: "",
      actionCounter: -1,
      actionTimeMs: NaN,
      anchoredDeadlineMs: NaN,
      lastPacketLocalMs: NaN,
      wsAnchored: false
    };

    ctx.resetLiveCombatResume = function resetLiveCombatResume() {
      const r = ctx.liveCombatResume;
      if (!r) return;
      r.seq += 1;
      if (r.debounceTimerId) {
        ctx.clearTimeout(r.debounceTimerId);
        r.debounceTimerId = 0;
      }
      r.pendingRequest = null;
      r.lastSolvedKey = "";
      r.lastSolvedAtMs = 0;
      r.result = null;
    };

    ctx.resetLiveCombatGate = function resetLiveCombatGate(key = "") {
      if (ctx.liveCombatHealth.gate && root.MwiLabyrinthLiveCombat?.resetRestartGate) {
        root.MwiLabyrinthLiveCombat.resetRestartGate(ctx.liveCombatHealth.gate, key);
      }
    };

    ctx.resetLiveRoomHealth = function resetLiveRoomHealth() {
      ctx.liveLabyrinthContextActive = false;
      ctx.liveServerClockOffsetMs = null;
      ctx.liveCombatLastContext = null;
      ctx.liveCombatTracker?.reset?.();
      ctx.resetLiveCombatResume();
      ctx.liveCombatHealth.battleId = "";
      ctx.liveCombatHealth.roomKey = "";
      ctx.liveCombatHealth.roomMonsterHrid = "";
      ctx.liveCombatHealth.stateCombatStartTime = "";
      ctx.liveCombatHealth.localStartMs = NaN;
      ctx.liveCombatHealth.lastPacketLocalMs = NaN;
      ctx.liveCombatHealth.lastWsBattleId = "";
      ctx.liveCombatHealth.lastHpKey = "";
      ctx.liveCombatHealth.wsAnchored = false;
      ctx.resetLiveCombatGate("");
      ctx.liveSkillingHealth.timeoutAt = "";
      ctx.liveSkillingHealth.actionCounter = -1;
      ctx.liveSkillingHealth.actionTimeMs = NaN;
      ctx.liveSkillingHealth.anchoredDeadlineMs = NaN;
      ctx.liveSkillingHealth.lastPacketLocalMs = NaN;
      ctx.liveSkillingHealth.wsAnchored = false;
      ctx.resetLiveSkillingRestartLatch?.();
      ctx.clearLiveSkillingPrecomputed?.();
    };

    ctx.recordLiveSkillingPacket = function recordLiveSkillingPacket(msg, nowMs = Date.now()) {
      if (!msg || typeof msg !== "object") return;
      const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
      ctx.liveLabyrinthContextActive = true;
      const timeoutAt = String(msg.timeoutAt || "");
      const timeoutAtMs = Date.parse(timeoutAt);
      const isEnhancing = msg.targetLevel !== null && msg.targetLevel !== undefined;
      const fallbackActionMs = (isEnhancing ? ctx.BASE_ENHANCING_ACTION_SECONDS : ctx.BASE_ACTION_SECONDS) * 1000;
      const actionTimeMs = Math.max(1, ctx.finiteNumber(msg.actionTimeMs, fallbackActionMs));
      const actionCounter = Math.max(0, Math.floor(ctx.finiteNumber(msg.actionCounter, 0)));
      const expectedRemainingMs = Math.max(0, ctx.ROOM_DURATION_SECONDS * 1000 - actionCounter * actionTimeMs);
      const prev = ctx.liveSkillingHealth;
      const sameRun = Boolean(timeoutAt && prev.timeoutAt === timeoutAt);
      const counterChanged = !sameRun || actionCounter !== prev.actionCounter;
      const rawRemainingMs = Number.isFinite(timeoutAtMs) ? timeoutAtMs - now : NaN;
      const obviousClockSkew =
        Number.isFinite(rawRemainingMs) &&
        (rawRemainingMs > expectedRemainingMs + 200 || rawRemainingMs < expectedRemainingMs - actionTimeMs - 500);

      if (counterChanged && (sameRun || actionCounter === 0 || obviousClockSkew || !Number.isFinite(timeoutAtMs))) {
        // Anchor room deadline to local receipt moment to cancel client/server clock skew.
        const anchoredDeadlineMs = now + expectedRemainingMs;
        if (Number.isFinite(timeoutAtMs)) {
          ctx.liveServerClockOffsetMs = anchoredDeadlineMs - timeoutAtMs;
        }
        prev.timeoutAt = timeoutAt;
        prev.actionCounter = actionCounter;
        prev.actionTimeMs = actionTimeMs;
        prev.anchoredDeadlineMs = anchoredDeadlineMs;
        prev.lastPacketLocalMs = now;
        prev.wsAnchored = true;
        return;
      }

      if (sameRun) {
        prev.lastPacketLocalMs = now;
        return;
      }

      prev.timeoutAt = timeoutAt;
      prev.actionCounter = actionCounter;
      prev.actionTimeMs = actionTimeMs;
      prev.anchoredDeadlineMs = Number.isFinite(timeoutAtMs)
        ? timeoutAtMs + (Number.isFinite(ctx.liveServerClockOffsetMs) ? ctx.liveServerClockOffsetMs : 0)
        : NaN;
      prev.lastPacketLocalMs = now;
      prev.wsAnchored = Number.isFinite(ctx.liveServerClockOffsetMs);
    };

    ctx.getAnchoredSkillingRemainingSeconds = function getAnchoredSkillingRemainingSeconds(
      progress,
      nowMs = Date.now()
    ) {
      if (!progress || typeof progress !== "object") return NaN;
      const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
      const timeoutAt = String(progress.timeoutAt || "");
      const health = ctx.liveSkillingHealth;
      if (timeoutAt && health.timeoutAt === timeoutAt && Number.isFinite(health.anchoredDeadlineMs)) {
        const progressCounter = Number(progress.actionCounter);
        if (
          Number.isInteger(progressCounter) &&
          Number.isInteger(health.actionCounter) &&
          health.actionCounter >= 0 &&
          progressCounter !== health.actionCounter
        ) {
          const stepMs = Number(progress.actionTimeMs) || Number(health.actionTimeMs);
          if (Number.isFinite(stepMs) && stepMs > 0) {
            // Compensate if React state still holds a slightly older actionCounter than the latest WS anchor.
            return (health.anchoredDeadlineMs + (health.actionCounter - progressCounter) * stepMs - now) / 1000;
          }
        }
        return (health.anchoredDeadlineMs - now) / 1000;
      }
      const deadlineMs = Date.parse(timeoutAt);
      if (!Number.isFinite(deadlineMs)) return NaN;
      const offset = Number.isFinite(ctx.liveServerClockOffsetMs) ? ctx.liveServerClockOffsetMs : 0;
      return (deadlineMs + offset - now) / 1000;
    };

    ctx.recordLiveCombatPacket = function recordLiveCombatPacket(msg, nowMs = Date.now()) {
      if (!msg || typeof msg !== "object") return;
      const now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
      const packetBattleId = msg.battleId !== null && msg.battleId !== undefined ? String(msg.battleId) : "";
      const health = ctx.liveCombatHealth;
      const trackerCtx = {
        initClientData: ctx.getInitClientData?.() || null,
        roomKey: ctx.liveCombatLastContext?.roomKey || health.roomKey || "",
        roomLevel: ctx.liveCombatLastContext?.roomLevel || 0,
        playerDto: ctx.liveCombatLastContext?.playerDto || null,
        characterId: ctx.liveCombatLastContext?.characterId ?? null
      };
      if (msg.type === "new_battle") {
        const serverStartMs = Date.parse(msg.combatStartTime);
        if (packetBattleId) health.lastWsBattleId = packetBattleId;
        health.battleId = packetBattleId;
        health.roomKey = "";
        health.roomMonsterHrid = "";
        health.stateCombatStartTime = "";
        health.localStartMs = now;
        health.lastPacketLocalMs = now;
        health.lastHpKey = "";
        health.wsAnchored = true;
        if (Number.isFinite(serverStartMs)) {
          ctx.liveServerClockOffsetMs = now - serverStartMs;
        }
        ctx.resetLiveCombatGate("");
        ctx.resetLiveCombatResume();
        ctx.liveCombatTracker?.observePacket?.(msg, now, trackerCtx);
        return;
      }
      if (msg.type === "battle_updated" || msg.type === "battle_consumable_ability_updated") {
        if (packetBattleId) {
          health.lastWsBattleId = packetBattleId;
          if (!health.battleId || health.battleId === packetBattleId) {
            health.battleId = packetBattleId;
            health.lastPacketLocalMs = now;
          }
        } else {
          health.lastPacketLocalMs = now;
        }
        ctx.liveCombatTracker?.observePacket?.(msg, now, trackerCtx);
      }
    };

    ctx.clearLiveActionRateDisplay = function clearLiveActionRateDisplay() {
      const existing = document.getElementById(ctx.LIVE_ACTION_RATE_ID);
      if (existing) {
        existing.remove();
      }
      ctx.lastLiveActionRateToken = "";
      ctx.latestLiveRoomEstimate = null;
      ctx.lastLiveRoomProgressOverride = null;
      ctx.resetLiveCombatGate("");
      ctx.resetLiveCombatResume();
      ctx.resetLiveSkillingRestartLatch?.();
      ctx.clearLiveSkillingPrecomputed?.();
      ctx.syncLiveRoomPanelCard?.(null);
    };

    ctx.upsertLiveActionRateDisplay = function upsertLiveActionRateDisplay(text, title, adviceState = "unavailable") {
      const host = ctx.getLiveActionRateHost();
      if (!host) {
        return false;
      }
      let node = document.getElementById(ctx.LIVE_ACTION_RATE_ID);
      if (!node || node.parentElement !== host) {
        if (node) {
          node.remove();
        }
        node = document.createElement("span");
        node.id = ctx.LIVE_ACTION_RATE_ID;
        node.className = ctx.LIVE_ACTION_RATE_CLASS;
        host.appendChild(node);
      }
      // Avoid generating child-list mutations on every unchanged polling pass.
      if (node.textContent !== text) node.textContent = text;
      node.dataset.restartAdvice = adviceState;
      node.style.color = adviceState === "restart" ? "#e9c487" : ctx.LIVE_ACTION_RATE_MWITOOLS_COLOR;
      node.style.fontSize = ctx.LIVE_ACTION_RATE_MWITOOLS_FONT_SIZE;
      node.title = title || "";
      return true;
    };

    ctx.buildLabyrinthLiveProgressToken = function buildLabyrinthLiveProgressToken(roomProgress) {
      if (!roomProgress || typeof roomProgress !== "object") {
        return "";
      }
      // Keep raw fields: rounding or defaulting here can hide a repaired packet.
      return JSON.stringify([
        roomProgress.targetLevel,
        roomProgress.currentEnhLevel,
        roomProgress.actionCounter,
        roomProgress.currentProgress,
        roomProgress.currentWorkValue,
        roomProgress.targetWorkValue,
        roomProgress.progressPerAction,
        roomProgress.successRate,
        roomProgress.doubleProgressChance,
        roomProgress.actionTimeMs,
        roomProgress.timeoutAt
      ]);
    };

    ctx.computeLabyrinthLiveSkillingEstimate = function computeLabyrinthLiveSkillingEstimate(roomProgress) {
      if (!roomProgress || typeof roomProgress !== "object") {
        return null;
      }
      const isEnhancing = roomProgress.targetLevel !== null && roomProgress.targetLevel !== undefined;
      const successChance = ctx.normalizeChance(roomProgress.successRate);
      const doubleChance = ctx.normalizeChance(roomProgress.doubleProgressChance);
      const fallbackActionMs = (isEnhancing ? ctx.BASE_ENHANCING_ACTION_SECONDS : ctx.BASE_ACTION_SECONDS) * 1000;
      const actionTimeMs = Math.max(1, ctx.finiteNumber(roomProgress.actionTimeMs, fallbackActionMs));
      const totalAttempts = Math.max(0, Math.floor((ctx.ROOM_DURATION_SECONDS * 1000) / actionTimeMs + 1e-9));
      const actionCounter = Math.max(0, Math.floor(ctx.finiteNumber(roomProgress.actionCounter, 0)));
      const attemptsLeft = Math.max(0, totalAttempts - actionCounter);

      if (isEnhancing) {
        const targetLevel = Math.max(0, Math.floor(ctx.finiteNumber(roomProgress.targetLevel, 0)));
        if (targetLevel <= 0) {
          return null;
        }
        const currentLevel = Math.max(0, Math.floor(ctx.finiteNumber(roomProgress.currentEnhLevel, 0)));
        const clearStats = ctx.computeEnhancingClearStats({
          attempts: attemptsLeft,
          successChance,
          doubleChance,
          targetLevel,
          startLevel: currentLevel
        });
        return {
          isEnhancing: true,
          successChance,
          doubleChance,
          actionCounter,
          totalAttempts,
          attemptsLeft,
          targetLevel,
          currentLevel,
          clearChance: ctx.clamp01(ctx.finiteNumber(clearStats?.clearChance, 0))
        };
      }

      const workPower = Math.max(0, ctx.finiteNumber(roomProgress.progressPerAction, 0));
      const progressPerSuccess = ctx.getEffectiveSkillingProgressPerSuccess(workPower);
      const targetWorkValue = Math.max(0, ctx.finiteNumber(roomProgress.targetWorkValue, 0));
      if (targetWorkValue <= 0) {
        return null;
      }
      let currentWorkValue = Math.max(0, ctx.finiteNumber(roomProgress.currentWorkValue, 0));
      if (targetWorkValue > 0 && currentWorkValue <= 0) {
        const progressRatio = ctx.clamp01(ctx.finiteNumber(roomProgress.currentProgress, 0));
        if (progressRatio > 0) {
          currentWorkValue = targetWorkValue * progressRatio;
        }
      }
      const remainingWorkValue = Math.max(0, targetWorkValue - currentWorkValue);
      const clearStats = ctx.computeNonEnhancingClearStats({
        attempts: attemptsLeft,
        successChance,
        doubleChance,
        progressPerSuccess,
        targetProgress: remainingWorkValue
      });
      return {
        isEnhancing: false,
        successChance,
        doubleChance,
        actionCounter,
        totalAttempts,
        attemptsLeft,
        targetWorkValue,
        currentWorkValue,
        workPower,
        progressPerSuccess,
        clearChance: ctx.clamp01(ctx.finiteNumber(clearStats?.clearChance, 0))
      };
    };

    ctx.formatLabyrinthLiveEstimateText = function formatLabyrinthLiveEstimateText(estimate) {
      const chanceText = (ctx.clamp01(estimate?.clearChance) * 100).toFixed(1);
      if (estimate?.isEnhancing) {
        return ctx.t("liveEnhFmt", {
          chance: chanceText,
          current: estimate.currentLevel,
          target: estimate.targetLevel,
          left: estimate.attemptsLeft
        });
      }
      return ctx.t("liveBasicFmt", {
        chance: chanceText,
        left: estimate?.attemptsLeft || 0
      });
    };

    ctx.formatLabyrinthLiveEstimateTitle = function formatLabyrinthLiveEstimateTitle(estimate) {
      if (!estimate) {
        return "";
      }
      const parts = [
        ctx.t("liveSuccessFmt", { chance: (ctx.clamp01(estimate.successChance) * 100).toFixed(1) }),
        ctx.t("liveDoubleFmt", { chance: (ctx.clamp01(estimate.doubleChance) * 100).toFixed(1) }),
        ctx.t("liveActionsFmt", { current: estimate.actionCounter, total: estimate.totalAttempts })
      ];
      if (estimate.isEnhancing) {
        parts.push(ctx.t("liveEnhTitleFmt", { current: estimate.currentLevel, target: estimate.targetLevel }));
      } else {
        parts.push(
          ctx.t("liveProgressFmt", {
            current: Math.round(ctx.finiteNumber(estimate.currentWorkValue, 0)),
            target: Math.round(ctx.finiteNumber(estimate.targetWorkValue, 0))
          })
        );
      }
      return parts.join(" | ");
    };

    ctx.readLiveCombatHpSnapshot = function readLiveCombatHpSnapshot(state) {
      const monsters = Array.isArray(state?.labyrinthBattleMonsters) ? state.labyrinthBattleMonsters : [];
      if (!monsters.length) return null;
      let monsterCur = 0;
      let monsterMax = 0;
      const monsterHrids = [];
      for (const unit of monsters) {
        if (!unit) continue;
        const hrid = String(unit.combatMonsterHrid || unit.monsterHrid || unit.hrid || "");
        if (hrid && !monsterHrids.includes(hrid)) monsterHrids.push(hrid);
        const cur = Number(unit.currentHitpoints ?? unit.combatDetails?.currentHitpoints);
        const max = Number(unit.maxHitpoints ?? unit.combatDetails?.maxHitpoints);
        if (Number.isFinite(cur)) monsterCur += Math.max(0, cur);
        if (Number.isFinite(max)) monsterMax += Math.max(0, max);
      }
      if (!(monsterMax > 0)) return null;
      const characterId = state?.character?.id;
      const players = Array.isArray(state?.battlePlayers) ? state.battlePlayers : [];
      const player =
        state?.combatUnitInBattle ||
        (characterId != null ? players.find((p) => p?.character?.id === characterId) : null) ||
        players[0] ||
        null;
      const playerCur = Number(player?.currentHitpoints ?? player?.combatDetails?.currentHitpoints);
      const playerMax = Number(player?.maxHitpoints ?? player?.combatDetails?.maxHitpoints);
      const playerCurMp = Number(player?.currentManapoints ?? player?.combatDetails?.currentManapoints);
      const playerMaxMp = Number(player?.maxManapoints ?? player?.combatDetails?.maxManapoints);
      const playerHpRatio =
        Number.isFinite(playerCur) && Number.isFinite(playerMax) && playerMax > 0
          ? ctx.clamp01(playerCur / playerMax)
          : 1;
      const playerMpRatio =
        Number.isFinite(playerCurMp) && Number.isFinite(playerMaxMp) && playerMaxMp > 0
          ? ctx.clamp01(playerCurMp / playerMaxMp)
          : null;
      return {
        monsterHrid: monsterHrids[0] || "",
        monsterHrids,
        monsterCurrentHp: monsterCur,
        monsterMaxHp: monsterMax,
        remainingHpRatio: ctx.clamp01(monsterCur / monsterMax),
        playerCurrentHp: Number.isFinite(playerCur) ? Math.max(0, playerCur) : null,
        playerMaxHp: Number.isFinite(playerMax) ? Math.max(0, playerMax) : null,
        playerHpRatio,
        playerCurrentMp: Number.isFinite(playerCurMp) ? Math.max(0, playerCurMp) : null,
        playerMaxMp: Number.isFinite(playerMaxMp) ? Math.max(0, playerMaxMp) : null,
        playerMpRatio
      };
    };

    function isValidLiveCombatBaselineStats(raw) {
      if (!raw || typeof raw !== "object") return false;
      const trials = Number(raw.trials ?? raw.completedTrials);
      const successes = Number(raw.successes);
      const totalSpentSeconds = Number(raw.totalSpentSeconds);
      return (
        Number.isFinite(trials) &&
        trials >= 1 &&
        Number.isFinite(successes) &&
        successes >= 0 &&
        successes <= trials + 1e-6 &&
        Number.isFinite(totalSpentSeconds) &&
        totalSpentSeconds > 0
      );
    }

    let cachedLiveUserTrials = { owner: "", rev: -1, value: 400, at: 0 };
    function getCachedLiveCombatTrials() {
      const owner = ctx.storageIdentity?.() || "";
      const rev = ctx.combatSimTrialsRevision || 0;
      const now = Date.now();
      if (
        cachedLiveUserTrials.owner === owner &&
        cachedLiveUserTrials.rev === rev &&
        now - cachedLiveUserTrials.at < 2000
      ) {
        return cachedLiveUserTrials.value;
      }
      const defaultTrials = Math.max(400, Math.floor(ctx.finiteNumber(ctx.DEFAULT_COMBAT_SIM_TRIALS, 400)));
      const value = Math.max(1, Math.floor(ctx.finiteNumber(ctx.loadCombatSimTrialsSetting?.(), defaultTrials)));
      cachedLiveUserTrials = { owner, rev, value, at: now };
      return value;
    }

    ctx.resolveLiveCombatBaseline = function resolveLiveCombatBaseline(state, room, roomKey) {
      if (!state || !room || room.roomType !== ctx.LABYRINTH_COMBAT_ROOM_TYPE || !room.monsterHrid) {
        return { stats: null, loading: false, profile: null };
      }
      const roomLevel = Math.max(1, Math.floor(ctx.finiteNumber(room.recommendedLevel, 0)));
      const minPriorTrials = root.MwiLabyrinthLiveCombat?.MIN_PRIOR_TRIALS || 200;
      const userTrials = getCachedLiveCombatTrials();
      const lookupMinTrials = Math.min(minPriorTrials, userTrials);
      const initClientData = ctx.getInitClientData?.();
      let profile = null;
      if (initClientData && typeof ctx.extractCombatProfile === "function") {
        const cacheKey = `${ctx.storageIdentity?.() || ""}|${room.monsterHrid}|${ctx.inputRevision || 0}`;
        if (ctx.liveCombatProfileCache.key === cacheKey) {
          profile = ctx.liveCombatProfileCache.profile;
        } else {
          try {
            const maxEnhancementByItem = ctx.buildMaxEnhancementByItem?.(state) || new Map();
            profile = ctx.extractCombatProfile(state, initClientData, room.monsterHrid, maxEnhancementByItem) || null;
          } catch {
            profile = null;
          }
          ctx.liveCombatProfileCache = { key: cacheKey, profile };
        }
        if (profile && typeof ctx.lookupCombatLevelSync === "function") {
          const curveStats = ctx.lookupCombatLevelSync(profile, roomLevel, lookupMinTrials);
          if (isValidLiveCombatBaselineStats(curveStats)) {
            return { stats: curveStats, loading: false, source: "curve", profile };
          }
        }
      }

      const saved = ctx.getSavedRoomResult?.(state, roomKey);
      const savedBaseline = saved?.combatPreview?.liveCombatBaseline;
      const savedMonster = String(saved?.combatPreview?.monsterHrid || "");
      if (isValidLiveCombatBaselineStats(savedBaseline) && (!savedMonster || savedMonster === room.monsterHrid)) {
        return { stats: savedBaseline, loading: false, source: "saved", profile };
      }

      // Never fabricate trials, spent time, or variance from summary/estimate fallbacks.
      if (profile && typeof ctx.ensureCombatLevelStats === "function") {
        const pendingKey = `${profile.profileHash}|${roomLevel}`;
        if (!ctx.liveCombatPendingEnsureKeys.has(pendingKey)) {
          ctx.liveCombatPendingEnsureKeys.add(pendingKey);
          const defaultTarget = Math.max(400, Math.floor(ctx.finiteNumber(ctx.DEFAULT_COMBAT_SIM_TRIALS, 400)));
          const targetTrials = Math.max(minPriorTrials, defaultTarget, userTrials);
          void ctx
            .ensureCombatLevelStats(profile, roomLevel, { targetTrials, priority: 1 })
            .then(() => {
              if (ctx.destroyed) return;
              ctx.lastLiveActionRateToken = "";
              ctx.refreshLiveActionRateDisplay(ctx.getGameState?.());
            })
            .catch(() => {
              // Keep live progress resilient if worker calculation fails or cancels.
            })
            .finally(() => {
              ctx.liveCombatPendingEnsureKeys.delete(pendingKey);
            });
        }
        return { stats: null, loading: true, profile };
      }

      return { stats: null, loading: false, profile };
    };

    function buildLiveResumeRequestKey(req) {
      const s = req.resumeState || {};
      const p = s.player || {};
      const m = s.monster || {};
      return JSON.stringify([
        req.battleId,
        req.roomKey,
        req.monsterHrid,
        req.roomLevel,
        req.profileHash,
        Math.floor((s.elapsedSeconds || 0) * 2),
        Math.round(m.currentHp ?? -1),
        Math.round(p.currentHp ?? -1),
        Math.round(p.currentMp ?? -1),
        p.action?.kind || "",
        p.action?.abilityHrid || "",
        m.action?.kind || "",
        m.action?.abilityHrid || "",
        p.stunRemainingSeconds > 0 ? 1 : 0,
        p.blindRemainingSeconds > 0 ? 1 : 0,
        p.silenceRemainingSeconds > 0 ? 1 : 0,
        m.stunRemainingSeconds > 0 ? 1 : 0,
        (p.buffs || []).length,
        (m.buffs || []).length,
        (s.dots || []).length
      ]);
    }

    function executeLiveCombatResumeRequest(req) {
      const state = ctx.liveCombatResume;
      if (!state || ctx.destroyed || typeof ctx.simulateLiveCombatResumeWithWorker !== "function") return;
      const runSeq = ++state.seq;
      state.inFlight = true;
      state.lastSolvedKey = req.key;
      state.lastSolvedAtMs = Date.now();
      void ctx
        .simulateLiveCombatResumeWithWorker({
          playerDto: req.playerDto,
          monsterHrid: req.monsterHrid,
          mazeDifficulty: req.roomLevel,
          mazeCrateItemHrids: req.mazeCrateItemHrids,
          trials: ctx.LIVE_COMBAT_RESUME_TRIALS || 4000,
          seed: ctx.DEFAULT_COMBAT_SIM_SEED ?? 88421001,
          priority: 0,
          resumeState: req.resumeState
        })
        .then((stats) => {
          if (ctx.destroyed || state.seq !== runSeq) return;
          state.result = {
            seq: runSeq,
            battleId: req.battleId,
            roomKey: req.roomKey,
            monsterHrid: req.monsterHrid,
            roomLevel: req.roomLevel,
            profileHash: req.profileHash,
            solvedAtMs: Date.now(),
            trackingCompleteness: req.resumeState?.trackingCompleteness || "partial",
            stats
          };
          ctx.lastLiveActionRateToken = "";
          ctx.refreshLiveActionRateDisplay(ctx.getGameState?.());
        })
        .catch(() => {
          // Keep live combat UI resilient on worker cancellation or transient error.
        })
        .finally(() => {
          state.inFlight = false;
          if (!ctx.destroyed && state.pendingRequest) {
            const next = state.pendingRequest;
            state.pendingRequest = null;
            if (next.key !== state.lastSolvedKey || Date.now() - state.lastSolvedAtMs >= 900) {
              executeLiveCombatResumeRequest(next);
            }
          }
        });
    }

    ctx.scheduleLiveCombatResumeSolve = function scheduleLiveCombatResumeSolve(req, nowMs = Date.now()) {
      const state = ctx.liveCombatResume;
      if (!state || ctx.destroyed || typeof ctx.simulateLiveCombatResumeWithWorker !== "function") return;
      const key = buildLiveResumeRequestKey(req);
      const fullReq = { ...req, key };
      if (state.inFlight) {
        state.pendingRequest = fullReq;
        return;
      }
      if (key === state.lastSolvedKey && nowMs - state.lastSolvedAtMs < 900) {
        return;
      }
      const hasExistingForBattle = Boolean(
        state.result &&
        state.result.battleId === req.battleId &&
        state.result.roomKey === req.roomKey &&
        state.result.monsterHrid === req.monsterHrid
      );
      if (!hasExistingForBattle) {
        if (state.debounceTimerId) {
          ctx.clearTimeout(state.debounceTimerId);
          state.debounceTimerId = 0;
        }
        executeLiveCombatResumeRequest(fullReq);
        return;
      }
      state.pendingRequest = fullReq;
      if (state.debounceTimerId) return;
      const delay = Math.max(0, Math.floor(ctx.finiteNumber(ctx.LIVE_COMBAT_RESUME_DEBOUNCE_MS, 120)));
      state.debounceTimerId = ctx.setTimeout(() => {
        state.debounceTimerId = 0;
        if (ctx.destroyed || state.inFlight || !state.pendingRequest) return;
        const next = state.pendingRequest;
        state.pendingRequest = null;
        executeLiveCombatResumeRequest(next);
      }, delay);
    };

    ctx.computeLabyrinthLiveCombatEstimate = function computeLabyrinthLiveCombatEstimate(state) {
      if (!state?.characterLabyrinth) return null;
      const nowMs = Date.now();
      const hp = ctx.readLiveCombatHpSnapshot(state);
      if (!hp) return null;
      const roomKey = ctx.getCurrentPathRoomKey(state);
      const room = roomKey ? ctx.getRoomAtKey(state, roomKey) : null;
      const combatContext = ctx.getCurrentCombatRoomContext?.(state) || null;
      const roomMonsterHrid = room?.roomType === ctx.LABYRINTH_COMBAT_ROOM_TYPE ? String(room.monsterHrid || "") : "";
      const battleMonsterHrid = String(hp.monsterHrid || "");
      const stateBattleId = state?.battleId !== null && state?.battleId !== undefined ? String(state.battleId) : "";
      const roomName =
        combatContext?.skillName ||
        (roomMonsterHrid ? ctx.getCombatMonsterDisplayName?.(roomMonsterHrid, ctx.getInitClientData?.()) : "") ||
        ctx.t("roomLogModeCombat");
      const roomLevel =
        combatContext?.recommendedLevel || Math.max(0, Math.floor(ctx.finiteNumber(room?.recommendedLevel, 0)));
      const liveCombatMod = root.MwiLabyrinthLiveCombat;
      const isDryad = Boolean(liveCombatMod?.isDryadMonsterHrid?.(roomMonsterHrid || battleMonsterHrid));

      // Maintain per-battle freshness and clock anchor state.
      const health = ctx.liveCombatHealth;
      const stateCombatStartTime = String(state?.combatStartTime || "");
      const playerHpPart =
        hp.playerCurrentHp !== null ? Math.round(hp.playerCurrentHp) : Math.round(hp.playerHpRatio * 100);
      const hpKey = `${Math.round(hp.monsterCurrentHp)}/${Math.round(hp.monsterMaxHp)}/${playerHpPart}`;
      const battleIdSwitched = Boolean(stateBattleId && health.battleId && stateBattleId !== health.battleId);
      const roomSwitched = Boolean(
        (roomKey && health.roomKey && roomKey !== health.roomKey) ||
        (roomMonsterHrid && health.roomMonsterHrid && roomMonsterHrid !== health.roomMonsterHrid)
      );
      const unanchoredStartSwitched = Boolean(
        !health.wsAnchored &&
        stateCombatStartTime &&
        health.stateCombatStartTime &&
        stateCombatStartTime !== health.stateCombatStartTime
      );
      const effectiveBattleId = battleIdSwitched
        ? stateBattleId
        : stateBattleId || health.battleId || health.lastWsBattleId || "";
      const gateKey = `${effectiveBattleId}|${roomKey}|${roomMonsterHrid}`;
      if (battleIdSwitched || roomSwitched || unanchoredStartSwitched) {
        health.battleId = stateBattleId || (battleIdSwitched ? stateBattleId : "");
        health.roomKey = roomKey;
        health.roomMonsterHrid = roomMonsterHrid;
        health.stateCombatStartTime = stateCombatStartTime;
        health.localStartMs = NaN;
        health.wsAnchored = false;
        health.lastPacketLocalMs = nowMs;
        health.lastHpKey = hpKey;
        ctx.resetLiveCombatGate(gateKey);
        ctx.resetLiveCombatResume();
      } else {
        if (stateBattleId && !health.battleId) {
          health.battleId = stateBattleId;
        }
        if (roomKey && !health.roomKey) health.roomKey = roomKey;
        if (roomMonsterHrid && !health.roomMonsterHrid) health.roomMonsterHrid = roomMonsterHrid;
        if (stateCombatStartTime && !health.stateCombatStartTime) health.stateCombatStartTime = stateCombatStartTime;
        if (!Number.isFinite(health.lastPacketLocalMs)) {
          health.lastPacketLocalMs = nowMs;
          health.lastHpKey = hpKey;
        } else if (hpKey !== health.lastHpKey) {
          health.lastHpKey = hpKey;
          health.lastPacketLocalMs = nowMs;
        }
      }

      const staleMs = Math.max(0, nowMs - health.lastPacketLocalMs);
      const staleSeconds = staleMs / 1000;
      const isStale = staleMs > ctx.LIVE_COMBAT_STALE_MS;

      // Resolve battle start time using local receipt anchor (immune to client/server clock skew).
      let startMs = NaN;
      if (health.wsAnchored && Number.isFinite(health.localStartMs)) {
        startMs = health.localStartMs;
      } else {
        const parsedStart = Date.parse(state.combatStartTime);
        const offset = Number.isFinite(ctx.liveServerClockOffsetMs) ? ctx.liveServerClockOffsetMs : 0;
        startMs = Number.isFinite(parsedStart) ? parsedStart + offset : NaN;
      }
      const hasValidTimer = Number.isFinite(startMs);
      const elapsedSeconds = hasValidTimer
        ? Math.max(0, Math.min(ctx.ROOM_DURATION_SECONDS, (nowMs - startMs) / 1000))
        : 0;
      const remainingSeconds = hasValidTimer ? Math.max(0, ctx.ROOM_DURATION_SECONDS - elapsedSeconds) : NaN;

      const commonFields = {
        mode: "combat",
        isCombat: true,
        roomKey,
        roomName,
        roomLevel,
        monsterHrid: roomMonsterHrid,
        battleMonsterHrid,
        battleId: stateBattleId,
        isDryad,
        remainingHpRatio: hp.remainingHpRatio,
        playerHpRatio: hp.playerHpRatio,
        playerMpRatio: hp.playerMpRatio,
        monsterCurrentHp: hp.monsterCurrentHp,
        monsterMaxHp: hp.monsterMaxHp,
        elapsedSeconds,
        remainingSeconds,
        staleSeconds,
        wsAnchored: health.wsAnchored
      };

      // Consistency guard: battle monster hrid must match path head room monsterHrid.
      const monsterMismatch =
        !roomMonsterHrid ||
        (battleMonsterHrid && battleMonsterHrid !== roomMonsterHrid) ||
        hp.monsterHrids.some((hrid) => hrid && hrid !== roomMonsterHrid);
      if (monsterMismatch) {
        ctx.resetLiveCombatGate(gateKey);
        return {
          ...commonFields,
          loading: false,
          dataHealth: "mismatch",
          confidenceLevel: "unavailable",
          clearChance: null,
          freshChance: null,
          restart: null,
          restartUnavailable: "战斗怪物与当前路径头房间不一致，已撤下建议"
        };
      }

      // Consistency guard: battleId must match latest WS battleId when known.
      if (health.lastWsBattleId && stateBattleId && health.lastWsBattleId !== stateBattleId) {
        ctx.resetLiveCombatGate(gateKey);
        return {
          ...commonFields,
          loading: false,
          dataHealth: "mismatch",
          confidenceLevel: "unavailable",
          clearChance: null,
          freshChance: null,
          restart: null,
          restartUnavailable: "战斗编号与实时数据包不一致，等待状态同步"
        };
      }

      const baseline = ctx.resolveLiveCombatBaseline(state, room, roomKey);
      const initClientData = ctx.getInitClientData?.() || null;
      const profile = baseline.profile || null;
      if (profile?.playerDto) {
        ctx.liveCombatLastContext = {
          roomKey,
          roomLevel,
          playerDto: profile.playerDto,
          characterId: state?.character?.id ?? null
        };
      }
      if (ctx.liveCombatTracker) {
        ctx.liveCombatTracker.syncFromGameState(state, nowMs, {
          initClientData,
          roomKey,
          roomLevel,
          monsterHrid: roomMonsterHrid,
          playerDto: profile?.playerDto || null
        });
      }

      if (!baseline.stats || !liveCombatMod) {
        return {
          ...commonFields,
          loading: baseline.loading,
          dataHealth: isStale ? "stale" : "fresh",
          confidenceLevel: "unavailable",
          clearChance: null,
          freshChance: null,
          restart: null,
          restartUnavailable: baseline.loading
            ? "正在补算本房开局模拟数据..."
            : "缺少本房开局模拟数据，无法估算实时胜率"
        };
      }

      if (!hasValidTimer) {
        const calibrated = liveCombatMod.calibrateFromStats(baseline.stats, ctx.ROOM_DURATION_SECONDS);
        return {
          ...commonFields,
          loading: false,
          dataHealth: isStale ? "stale" : "fresh",
          confidenceLevel: calibrated?.lowConfidence || isDryad ? "low" : "normal",
          trials: calibrated?.stats?.trials || 0,
          lowConfidence: Boolean(calibrated?.lowConfidence),
          dominantFailure: calibrated?.dominantFailure || "",
          elapsedSeconds: 0,
          remainingSeconds: NaN,
          clearChance: calibrated ? calibrated.freshChance : null,
          freshChance: calibrated ? calibrated.freshChance : null,
          restart: null,
          restartUnavailable: "缺少有效战斗计时，暂不建议撤离重开"
        };
      }

      const resumeSnapshot = ctx.liveCombatTracker?.buildResumeSnapshot?.(nowMs, { elapsedSeconds }) || null;
      if (
        !isStale &&
        profile?.playerDto &&
        resumeSnapshot &&
        hp.remainingHpRatio > 0 &&
        hp.playerHpRatio > 0 &&
        typeof ctx.simulateLiveCombatResumeWithWorker === "function"
      ) {
        ctx.scheduleLiveCombatResumeSolve(
          {
            battleId: effectiveBattleId,
            roomKey,
            monsterHrid: roomMonsterHrid,
            roomLevel: Math.max(1, roomLevel || 1),
            profileHash: profile.profileHash || "",
            playerDto: profile.playerDto,
            mazeCrateItemHrids: profile.mazeCrateItemHrids || [],
            resumeState: resumeSnapshot
          },
          nowMs
        );
      }

      const cachedResume = ctx.liveCombatResume?.result || null;
      const resumeValid = Boolean(
        cachedResume &&
        cachedResume.battleId === effectiveBattleId &&
        cachedResume.roomKey === roomKey &&
        cachedResume.monsterHrid === roomMonsterHrid &&
        cachedResume.roomLevel === Math.max(1, roomLevel || 1) &&
        (!profile?.profileHash || !cachedResume.profileHash || cachedResume.profileHash === profile.profileHash) &&
        nowMs - cachedResume.solvedAtMs <= (ctx.LIVE_COMBAT_RESUME_MAX_AGE_MS || 3500)
      );

      const effectiveTiming = ctx.getEffectiveRestartTiming?.();
      if (resumeValid && typeof liveCombatMod.evaluateResumedCombatState === "function") {
        const rawResumed = liveCombatMod.evaluateResumedCombatState(baseline.stats, cachedResume.stats, {
          duration: ctx.ROOM_DURATION_SECONDS,
          restart: effectiveTiming?.restart,
          retry: effectiveTiming?.retry,
          remainingHpRatio: hp.remainingHpRatio,
          remainingSeconds,
          elapsedSeconds,
          playerHpRatio: hp.playerHpRatio,
          monsterHrid: roomMonsterHrid,
          trackingCompleteness: cachedResume.trackingCompleteness
        });
        if (rawResumed) {
          if (isStale || !ctx.restartAdviceEnabled || !effectiveTiming) {
            if (isStale || !ctx.restartAdviceEnabled) ctx.resetLiveCombatGate(gateKey);
            return {
              ...commonFields,
              loading: false,
              engineMode: "wasm-resume",
              resumeTrials: rawResumed.resumeTrials,
              trackingCompleteness: rawResumed.trackingCompleteness,
              deathRate: rawResumed.deathRate,
              timeoutRate: rawResumed.timeoutRate,
              dataHealth: isStale ? "stale" : "fresh",
              confidenceLevel: rawResumed.confidenceLevel,
              trials: rawResumed.trials,
              lowConfidence: rawResumed.lowConfidence,
              dominantFailure: rawResumed.dominantFailure,
              clearChance: rawResumed.liveChance,
              freshChance: rawResumed.freshChance,
              baselineSource: baseline.source,
              restart: null,
              restartUnavailable: isStale
                ? `战斗数据已停更 ${Math.floor(staleSeconds)} 秒（>3 秒），已撤下建议`
                : !ctx.restartAdviceEnabled
                  ? "已关闭实时重开建议，仅显示实时胜率"
                  : "正在等待游戏移动耗时，暂不建议撤离重开"
            };
          }

          const evaluation = liveCombatMod.applyRestartGate(health.gate, rawResumed, nowMs, gateKey);
          let restartUnavailable = "";
          if (evaluation.decision === "unavailable") {
            restartUnavailable = "开局胜率过低（Wilson 上限 <1%），撤离重开无益";
          } else if (evaluation.decision === "ended") {
            restartUnavailable = "角色已阵亡，等待本场结算";
          } else if (evaluation.suppressedReason === "low_confidence") {
            restartUnavailable = `先验样本仅 ${evaluation.trials} 场（<${liveCombatMod.MIN_PRIOR_TRIALS} 场），低置信，仅显示胜率`;
          }
          return {
            ...commonFields,
            loading: false,
            engineMode: "wasm-resume",
            resumeTrials: evaluation.resumeTrials,
            trackingCompleteness: evaluation.trackingCompleteness,
            deathRate: evaluation.deathRate,
            timeoutRate: evaluation.timeoutRate,
            dataHealth: "fresh",
            confidenceLevel: evaluation.confidenceLevel,
            trials: evaluation.trials,
            lowConfidence: evaluation.lowConfidence,
            dominantFailure: evaluation.dominantFailure,
            clearChance: evaluation.liveChance,
            freshChance: evaluation.freshChance,
            baselineSource: baseline.source,
            restart: evaluation,
            restartUnavailable
          };
        }
      }

      if (isStale || !ctx.restartAdviceEnabled || !effectiveTiming) {
        if (isStale || !ctx.restartAdviceEnabled) ctx.resetLiveCombatGate(gateKey);
        const calibrated = liveCombatMod.calibrateFromStats(baseline.stats, ctx.ROOM_DURATION_SECONDS);
        if (!calibrated) return null;
        const liveChance =
          hp.remainingHpRatio <= 0
            ? 1
            : hp.playerHpRatio <= 0
              ? 0
              : liveCombatMod.clearProbability(
                  hp.remainingHpRatio,
                  remainingSeconds,
                  calibrated.drift,
                  calibrated.sigma,
                  calibrated.deathHazard
                );
        const isDeathDominated = calibrated.dominantFailure === "death";
        return {
          ...commonFields,
          loading: false,
          engineMode: "analytic-fallback",
          dataHealth: isStale ? "stale" : "fresh",
          confidenceLevel: calibrated.lowConfidence || isDeathDominated || isDryad ? "low" : "normal",
          trials: calibrated.stats.trials,
          lowConfidence: calibrated.lowConfidence,
          dominantFailure: calibrated.dominantFailure,
          clearChance: liveChance,
          freshChance: calibrated.freshChance,
          baselineSource: baseline.source,
          restart: null,
          restartUnavailable: isStale
            ? `战斗数据已停更 ${Math.floor(staleSeconds)} 秒（>3 秒），已撤下建议`
            : !ctx.restartAdviceEnabled
              ? "已关闭实时重开建议，仅显示实时胜率"
              : "正在等待游戏移动耗时，暂不建议撤离重开"
        };
      }

      const model = liveCombatMod.solveCombatRestart(baseline.stats, {
        duration: ctx.ROOM_DURATION_SECONDS,
        restart: effectiveTiming.restart,
        retry: effectiveTiming.retry
      });
      if (!model) return null;
      const rawEval = model.evaluate({
        remainingHpRatio: hp.remainingHpRatio,
        remainingSeconds,
        elapsedSeconds,
        playerHpRatio: hp.playerHpRatio,
        monsterHrid: roomMonsterHrid
      });
      if (!rawEval) return null;
      const evaluation = liveCombatMod.applyRestartGate(health.gate, rawEval, nowMs, gateKey);

      let restartUnavailable = "";
      if (evaluation.decision === "unavailable") {
        restartUnavailable = "开局胜率过低（Wilson 上限 <1%），撤离重开无益";
      } else if (evaluation.decision === "ended") {
        restartUnavailable = "角色已阵亡，等待本场结算";
      } else if (evaluation.suppressedReason === "low_confidence") {
        restartUnavailable = `先验样本仅 ${evaluation.trials} 场（<${liveCombatMod.MIN_PRIOR_TRIALS} 场），低置信，仅显示胜率`;
      } else if (evaluation.suppressedReason === "death_dominated") {
        restartUnavailable = "死亡主导房（未计己方血量），仅显示胜率，不触发重开";
      } else if (evaluation.suppressedReason === "dryad_heal") {
        restartUnavailable = "怪物会回血，估算偏差较大；仅在超时必败时提示重开";
      }

      return {
        ...commonFields,
        loading: false,
        engineMode: "analytic-fallback",
        dataHealth: "fresh",
        confidenceLevel: evaluation.confidenceLevel,
        trials: evaluation.trials,
        lowConfidence: evaluation.lowConfidence,
        dominantFailure: evaluation.dominantFailure,
        clearChance: evaluation.liveChance,
        freshChance: evaluation.freshChance,
        baselineSource: baseline.source,
        restart: evaluation,
        restartUnavailable
      };
    };

    ctx.buildLabyrinthLiveCombatToken = function buildLabyrinthLiveCombatToken(state) {
      const hp = ctx.readLiveCombatHpSnapshot(state);
      if (!hp) return "";
      const roomKey = ctx.getCurrentPathRoomKey(state);
      const room = roomKey ? ctx.getRoomAtKey(state, roomKey) : null;
      const nowMs = Date.now();
      const staleMs = Number.isFinite(ctx.liveCombatHealth.lastPacketLocalMs)
        ? Math.max(0, nowMs - ctx.liveCombatHealth.lastPacketLocalMs)
        : 0;
      return JSON.stringify([
        "combat",
        state?.battleId || "",
        ctx.liveCombatHealth.lastWsBattleId || "",
        roomKey,
        room?.monsterHrid || "",
        hp.monsterHrid || "",
        state?.combatStartTime || "",
        Math.round(hp.monsterCurrentHp),
        Math.round(hp.monsterMaxHp),
        hp.playerCurrentHp !== null ? Math.round(hp.playerCurrentHp) : Math.round(hp.playerHpRatio * 100),
        hp.playerCurrentMp !== null ? Math.round(hp.playerCurrentMp) : -1,
        ctx.liveCombatResume?.result?.seq || 0,
        Math.floor(nowMs / 1000),
        Math.floor(staleMs / 1000),
        staleMs > ctx.LIVE_COMBAT_STALE_MS ? 1 : 0,
        ctx.restartAdviceEnabled ? ctx.gameTravelTiming : null
      ]);
    };

    ctx.scheduleLiveCombatRefresh = function scheduleLiveCombatRefresh() {
      if (ctx.destroyed || ctx.liveCombatRefreshTimerId) return;
      ctx.liveCombatRefreshTimerId = ctx.setTimeout(() => {
        ctx.liveCombatRefreshTimerId = 0;
        if (ctx.destroyed) return;
        const state = ctx.getGameState?.();
        if (state) ctx.refreshLiveActionRateDisplay(state);
      }, 60);
    };

    ctx.refreshLiveActionRateDisplay = function refreshLiveActionRateDisplay(state, roomProgressOverride = null) {
      const resolvedState = state && typeof state === "object" ? state : ctx.getGameState?.() || null;
      ctx.syncQuickRestartOnState?.(resolvedState);
      if (resolvedState && typeof resolvedState === "object") {
        ctx.liveLabyrinthContextActive = Boolean(
          resolvedState.characterLabyrinth || resolvedState.labyrinthRoomProgress
        );
      }
      const stateRoomProgress =
        resolvedState && typeof resolvedState === "object" ? resolvedState.labyrinthRoomProgress || null : null;
      let roomProgress = roomProgressOverride || stateRoomProgress;
      if (
        !roomProgressOverride &&
        stateRoomProgress &&
        ctx.lastLiveRoomProgressOverride &&
        String(stateRoomProgress.timeoutAt || "") &&
        String(stateRoomProgress.timeoutAt || "") === String(ctx.lastLiveRoomProgressOverride.timeoutAt || "") &&
        Number.isInteger(ctx.lastLiveRoomProgressOverride.actionCounter) &&
        Number.isInteger(stateRoomProgress.actionCounter) &&
        ctx.lastLiveRoomProgressOverride.actionCounter > stateRoomProgress.actionCounter
      ) {
        roomProgress = ctx.lastLiveRoomProgressOverride;
      }
      if (roomProgress) {
        ctx.lastLiveRoomProgressOverride = roomProgressOverride || roomProgress;
        ctx.liveLabyrinthContextActive = true;
        if (ctx.restartAdviceEnabled && !ctx.gameTravelTiming) void ctx.loadGameTravelTiming?.();
        const pathRoomKey = resolvedState ? ctx.getCurrentPathRoomKey(resolvedState) : "";
        const pathRoom = pathRoomKey ? ctx.getRoomAtKey(resolvedState, pathRoomKey) : null;
        const progressToken =
          ctx.buildLabyrinthLiveProgressToken(roomProgress) +
          `|${pathRoomKey}|${pathRoom?.roomType || ""}|${pathRoom?.skillHrid || ""}` +
          (ctx.restartAdviceEnabled
            ? `|${Math.floor(Date.now() / 1000)}|${JSON.stringify(ctx.gameTravelTiming)}`
            : "|off");
        if (!progressToken) {
          ctx.clearLiveActionRateDisplay();
          return;
        }
        const existing = document.getElementById(ctx.LIVE_ACTION_RATE_ID);
        if (
          progressToken === ctx.lastLiveActionRateToken &&
          existing?.parentElement === ctx.getLiveActionRateHost() &&
          ctx.latestLiveRoomEstimate &&
          !ctx.latestLiveRoomEstimate.isCombat
        ) {
          ctx.syncLiveRoomPanelCard?.(ctx.latestLiveRoomEstimate);
          return;
        }
        const estimate = ctx.computeLabyrinthLiveSkillingEstimate(roomProgress);
        if (!estimate) {
          ctx.clearLiveActionRateDisplay();
          return;
        }
        const skillingContext = resolvedState ? ctx.getCurrentSkillingRoomContext?.(resolvedState) : null;
        estimate.mode = estimate.isEnhancing ? "enhancing" : "skilling";
        estimate.roomKey = skillingContext?.roomKey || pathRoomKey || "";
        estimate.roomName = skillingContext?.skillName || (estimate.isEnhancing ? "强化" : "生活");
        estimate.roomLevel = skillingContext?.recommendedLevel || 0;
        const anchoredRemaining = ctx.getAnchoredSkillingRemainingSeconds(roomProgress, Date.now());
        estimate.remainingSeconds = Number.isFinite(anchoredRemaining) ? Math.max(0, anchoredRemaining) : NaN;
        estimate.wsAnchored = Boolean(
          ctx.liveSkillingHealth.wsAnchored && ctx.liveSkillingHealth.timeoutAt === String(roomProgress.timeoutAt || "")
        );
        estimate.staleSeconds = Number.isFinite(ctx.liveSkillingHealth.lastPacketLocalMs)
          ? Math.max(0, (Date.now() - ctx.liveSkillingHealth.lastPacketLocalMs) / 1000)
          : 0;
        // Cross-check path head room type when labyrinth roomData is available.
        if (pathRoom && resolvedState?.characterLabyrinth?.roomData) {
          const expectedEnhancing = pathRoom.skillHrid === "/skills/enhancing";
          const roomMismatch =
            pathRoom.roomType !== ctx.LABYRINTH_SKILLING_ROOM_TYPE ||
            (Boolean(pathRoom.skillHrid) && expectedEnhancing !== Boolean(estimate.isEnhancing));
          if (roomMismatch) {
            estimate.dataHealth = "mismatch";
            estimate.restart = null;
            estimate.restartUnavailable = "当前进度与路径头房间不一致，已撤下建议";
          } else {
            estimate.dataHealth = "fresh";
          }
        } else {
          estimate.dataHealth = "fresh";
        }
        ctx.latestLiveRoomEstimate = estimate;
        const text = ctx.formatLabyrinthLiveEstimateText(estimate);
        const title = ctx.formatLabyrinthLiveEstimateTitle(estimate);
        const adviceState = ctx.getRestartAdviceState(estimate);
        const rendered = ctx.upsertLiveActionRateDisplay(text, title, adviceState);
        ctx.syncLiveRoomPanelCard?.(estimate);
        if (rendered) {
          ctx.lastLiveActionRateToken = progressToken;
        }
        return;
      }

      if (
        resolvedState?.characterLabyrinth &&
        Array.isArray(resolvedState.labyrinthBattleMonsters) &&
        resolvedState.labyrinthBattleMonsters.length > 0
      ) {
        if (ctx.restartAdviceEnabled && !ctx.gameTravelTiming) void ctx.loadGameTravelTiming?.();
        const combatToken = ctx.buildLabyrinthLiveCombatToken(resolvedState);
        if (!combatToken) {
          ctx.clearLiveActionRateDisplay();
          return;
        }
        const existing = document.getElementById(ctx.LIVE_ACTION_RATE_ID);
        if (
          combatToken === ctx.lastLiveActionRateToken &&
          existing?.parentElement === ctx.getLiveActionRateHost() &&
          ctx.latestLiveRoomEstimate?.isCombat
        ) {
          ctx.syncLiveRoomPanelCard?.(ctx.latestLiveRoomEstimate);
          return;
        }
        const estimate = ctx.computeLabyrinthLiveCombatEstimate(resolvedState);
        if (!estimate) {
          ctx.clearLiveActionRateDisplay();
          return;
        }
        ctx.latestLiveRoomEstimate = estimate;
        const text = ctx.formatLabyrinthLiveEstimateText(estimate);
        const title = ctx.formatLabyrinthLiveEstimateTitle(estimate);
        const adviceState = ctx.getRestartAdviceState(estimate);
        const rendered = ctx.upsertLiveActionRateDisplay(text, title, adviceState);
        ctx.syncLiveRoomPanelCard?.(estimate);
        if (rendered) {
          ctx.lastLiveActionRateToken = combatToken;
        }
        return;
      }

      ctx.clearLiveActionRateDisplay();
    };

    ctx.handleLiveActionRateWsMessage = function handleLiveActionRateWsMessage(rawData) {
      if (typeof rawData !== "string") {
        return;
      }
      if (rawData.includes('"actions_updated"')) {
        if (ctx.hasActiveQuickRestartSession?.()) {
          ctx.notifyQuickRestartActionPacket?.();
        } else if (ctx.latestLiveRoomEstimate && ctx.restartAdviceEnabled) {
          ctx.setTimeout(() => {
            if (!ctx.destroyed && ctx.latestLiveRoomEstimate) {
              ctx.renderQuickRestartUi?.();
            }
          }, 0);
        }
        return;
      }
      if (rawData.includes('"labyrinth_updated"')) {
        try {
          const msg = JSON.parse(rawData);
          if (msg && msg.type === "labyrinth_updated") {
            if (Object.prototype.hasOwnProperty.call(msg, "characterLabyrinth")) {
              ctx.liveLabyrinthContextActive = Boolean(msg.characterLabyrinth);
              if (!ctx.liveLabyrinthContextActive) {
                ctx.resetLiveCombatGate("");
              }
            }
            ctx.notifyQuickRestartActionPacket?.();
          }
        } catch (_error) {
          // Ignore malformed message payloads.
        }
        return;
      }
      if (rawData.includes('"labyrinth_room_progress"')) {
        try {
          const msg = JSON.parse(rawData);
          if (!msg || msg.type !== "labyrinth_room_progress") {
            return;
          }
          ctx.recordLiveSkillingPacket(msg, Date.now());
          ctx.refreshLiveActionRateDisplay(null, msg);
          ctx.handleRoomLogProgressMessage(msg);
          ctx.notifyQuickRestartActionPacket?.();
        } catch (_error) {
          // Ignore malformed message payloads.
        }
        return;
      }
      if (rawData.includes('"new_battle"')) {
        try {
          const msg = JSON.parse(rawData);
          if (!msg || msg.type !== "new_battle") return;
          if (!ctx.liveLabyrinthContextActive) {
            ctx.liveLabyrinthContextActive = Boolean(ctx.getGameState?.()?.characterLabyrinth);
          }
          if (!ctx.liveLabyrinthContextActive) return;
          ctx.recordLiveCombatPacket(msg, Date.now());
          ctx.scheduleLiveCombatRefresh();
          ctx.notifyQuickRestartActionPacket?.();
        } catch (_error) {
          // Ignore malformed message payloads.
        }
        return;
      }
      // Cheap pre-filter: never traverse React fiber via getGameState() on battle_updated ticks.
      if (!ctx.liveLabyrinthContextActive) {
        return;
      }
      if (rawData.includes('"battle_updated"') || rawData.includes('"battle_consumable_ability_updated"')) {
        try {
          const msg = JSON.parse(rawData);
          if (!msg || (msg.type !== "battle_updated" && msg.type !== "battle_consumable_ability_updated")) {
            return;
          }
          ctx.recordLiveCombatPacket(msg, Date.now());
          ctx.scheduleLiveCombatRefresh();
        } catch (_error) {
          // Ignore malformed message payloads.
        }
      }
    };

    ctx.installLiveActionRateWsHook = function installLiveActionRateWsHook() {
      if (ctx.liveActionRateWsHookInstalled) {
        return;
      }
      const descriptor = Object.getOwnPropertyDescriptor(MessageEvent.prototype, "data");
      if (!descriptor || typeof descriptor.get !== "function") {
        return;
      }
      const originalGetter = descriptor.get;
      const seenMessages = new WeakSet();
      try {
        const getter = function () {
          const data = originalGetter.call(this);
          if (
            !ctx.destroyed &&
            this.currentTarget instanceof WebSocket &&
            typeof data === "string" &&
            !seenMessages.has(this)
          ) {
            seenMessages.add(this);
            ctx.observeArchiveMessage?.(data, this);
            ctx.observeTokenMessage?.(data, this);
            ctx.handleLiveActionRateWsMessage(data);
          }
          return data;
        };
        Object.defineProperty(MessageEvent.prototype, "data", { ...descriptor, get: getter });
        ctx.restoreProgressHook = () => {
          if (Object.getOwnPropertyDescriptor(MessageEvent.prototype, "data")?.get === getter)
            Object.defineProperty(MessageEvent.prototype, "data", descriptor);
        };
        ctx.liveActionRateWsHookInstalled = true;
      } catch (error) {
        console.warn("[Lab Clear Rate] Failed to install live action WS hook:", error);
      }
    };

    ctx.isRoomChallengeRunning = function isRoomChallengeRunning(state) {
      if (!state?.characterLabyrinth) {
        return false;
      }
      if (state.labyrinthRoomProgress) {
        return true;
      }
      return Array.isArray(state.labyrinthBattleMonsters) && state.labyrinthBattleMonsters.length > 0;
    };

    ctx.isLiveLabyrinthChallengeActive = function isLiveLabyrinthChallengeActive(state) {
      return ctx.isRoomChallengeRunning(state || ctx.getGameState?.());
    };

    ctx.clearSingleRoomDisplay = function clearSingleRoomDisplay(state, roomKey) {
      if (!roomKey) {
        return;
      }
      const labyrinth = state?.characterLabyrinth;
      if (!labyrinth || !Array.isArray(labyrinth.roomData) || labyrinth.roomData.length === 0) {
        return;
      }
      const [xRaw, yRaw] = String(roomKey).split(",");
      const x = Number(xRaw);
      const y = Number(yRaw);
      if (!Number.isInteger(x) || !Number.isInteger(y)) {
        return;
      }
      const rowCount = labyrinth.roomData.length;
      const colCount = Array.isArray(labyrinth.roomData[0]) ? labyrinth.roomData[0].length : 0;
      if (!colCount || x < 0 || y < 0 || x >= colCount || y >= rowCount) {
        return;
      }
      const roomCells = ctx.findRoomGridCells(rowCount * colCount);
      if (!roomCells.length) {
        return;
      }
      const cell = roomCells[y * colCount + x];
      if (!cell) {
        return;
      }
      ctx.removeBadge(cell);
      ctx.clearCellSkillingPreview(cell);
      ctx.clearCellCombatPreview(cell);
      ctx.clearRoomEstimate(roomKey);
    };

    ctx.getRoomAtKey = function getRoomAtKey(state, roomKey) {
      if (!state?.characterLabyrinth || !Array.isArray(state.characterLabyrinth.roomData)) {
        return null;
      }
      const point = ctx.parseRoomKey(roomKey);
      if (!point) {
        return null;
      }
      const row = state.characterLabyrinth.roomData[point.y];
      if (!Array.isArray(row)) {
        return null;
      }
      return row[point.x] || null;
    };

    ctx.isRoomKeyStillCalculable = function isRoomKeyStillCalculable(state, roomKey) {
      return ctx.isCalculableRoom(ctx.getRoomAtKey(state, roomKey));
    };

    ctx.pruneInvalidRoomDisplays = function pruneInvalidRoomDisplays(state) {
      if (!state?.characterLabyrinth) {
        return;
      }
      if (!(ctx.latestRoomEstimateByRoomKey instanceof Map) || ctx.latestRoomEstimateByRoomKey.size === 0) {
        return;
      }
      for (const roomKey of Array.from(ctx.latestRoomEstimateByRoomKey.keys())) {
        if (ctx.isRoomKeyStillCalculable(state, roomKey)) {
          continue;
        }
        ctx.clearSingleRoomDisplay(state, roomKey);
      }
    };

    ctx.syncCompletedRoomCleanup = function syncCompletedRoomCleanup(state) {
      if (!state?.characterLabyrinth) {
        ctx.lastProgressRoomKey = "";
        ctx.wasRoomChallengeRunning = false;
        ctx.lastObservedPathRoomKey = "";
        return;
      }

      const currentKey = ctx.getCurrentPathRoomKey(state);
      const hasProgress = ctx.isRoomChallengeRunning(state);

      if (hasProgress) {
        if (!ctx.wasRoomChallengeRunning) {
          ctx.lastProgressRoomKey = currentKey || ctx.lastObservedPathRoomKey || ctx.lastProgressRoomKey;
        } else if (!ctx.lastProgressRoomKey && currentKey) {
          ctx.lastProgressRoomKey = currentKey;
        }
        ctx.wasRoomChallengeRunning = true;
        if (currentKey) {
          ctx.lastObservedPathRoomKey = currentKey;
        }
        return;
      }

      if (ctx.wasRoomChallengeRunning && ctx.lastProgressRoomKey) {
        if (!ctx.isRoomKeyStillCalculable(state, ctx.lastProgressRoomKey)) {
          ctx.clearSingleRoomDisplay(state, ctx.lastProgressRoomKey);
        }
      } else if (
        !ctx.wasRoomChallengeRunning &&
        ctx.lastObservedPathRoomKey &&
        currentKey &&
        currentKey !== ctx.lastObservedPathRoomKey
      ) {
        // Fallback: if a very short room run did not get sampled while active, clear the previous head cell on path shift.
        if (!ctx.isRoomKeyStillCalculable(state, ctx.lastObservedPathRoomKey)) {
          ctx.clearSingleRoomDisplay(state, ctx.lastObservedPathRoomKey);
        }
      }

      ctx.lastProgressRoomKey = "";
      ctx.wasRoomChallengeRunning = false;
      ctx.lastObservedPathRoomKey = currentKey || "";
    };

    ctx.getLabyrinthDisplaySignature = function getLabyrinthDisplaySignature(state) {
      const labyrinth = state?.characterLabyrinth;
      if (!labyrinth) {
        return "";
      }
      return ctx.hashString(
        ctx.stableStringify({
          identity: ctx.storageIdentity(),
          startedAt: String(labyrinth.startedAt || ""),
          currentFloor: Math.max(0, Math.floor(ctx.finiteNumber(labyrinth.currentFloor, 0)))
        })
      );
    };

    ctx.getCalculableRoomSnapshot = function getCalculableRoomSnapshot(state) {
      const roomData = state?.characterLabyrinth?.roomData;
      if (!Array.isArray(roomData) || roomData.length === 0) {
        return {
          count: 0,
          signature: ""
        };
      }
      const parts = [];
      for (let y = 0; y < roomData.length; y += 1) {
        const row = roomData[y];
        if (!Array.isArray(row)) {
          continue;
        }
        for (let x = 0; x < row.length; x += 1) {
          const room = row[x];
          const roomType = String(room?.roomType || "");
          if (roomType !== ctx.LABYRINTH_COMBAT_ROOM_TYPE && roomType !== ctx.LABYRINTH_SKILLING_ROOM_TYPE) {
            continue;
          }
          parts.push(
            `${x},${y}|${roomType}|${String(room?.monsterHrid || "")}|${String(room?.skillHrid || "")}|${Math.max(
              0,
              Math.floor(ctx.finiteNumber(room?.recommendedLevel, 0))
            )}`
          );
        }
      }
      parts.sort();
      return {
        count: parts.length,
        signature: parts.length > 0 ? ctx.hashString(parts.join("||")) : "",
        entries: parts
      };
    };

    ctx.resetAutoRecalcState = function resetAutoRecalcState() {
      ctx.autoRecalcArmed = false;
      ctx.autoRecalcLabyrinthSignature = "";
      ctx.lastCalculatedCalculableRoomSignature = "";
      ctx.lastCalculatedCalculableRoomCount = 0;
      ctx.lastCalculatedCalculableRoomEntries = new Set();
      ctx.pendingAutoRecalcRoomKeys = new Set();
      if (ctx.autoRecalcTimerId) {
        ctx.window.clearTimeout(ctx.autoRecalcTimerId);
        ctx.autoRecalcTimerId = 0;
      }
    };

    ctx.updateAutoRecalcBaseline = function updateAutoRecalcBaseline(state) {
      const snapshot = ctx.getCalculableRoomSnapshot(state);
      ctx.autoRecalcArmed = true;
      ctx.autoRecalcLabyrinthSignature = ctx.getLabyrinthDisplaySignature(state);
      ctx.lastCalculatedCalculableRoomSignature = snapshot.signature;
      ctx.lastCalculatedCalculableRoomCount = snapshot.count;
      ctx.lastCalculatedCalculableRoomEntries = new Set(snapshot.entries || []);
    };

    ctx.getNewCalculableRoomKeys = function getNewCalculableRoomKeys(state) {
      if (!ctx.autoRecalcArmed || ctx.manualUpdateRunning) {
        return [];
      }
      if (!state?.characterLabyrinth || !Array.isArray(state.characterLabyrinth.roomData)) {
        return [];
      }
      const signature = ctx.getLabyrinthDisplaySignature(state);
      if (!signature) {
        return [];
      }
      if (ctx.autoRecalcLabyrinthSignature && signature !== ctx.autoRecalcLabyrinthSignature) {
        ctx.resetAutoRecalcState();
        return [];
      }
      const snapshot = ctx.getCalculableRoomSnapshot(state);
      if (!Array.isArray(snapshot.entries) || snapshot.entries.length === 0) {
        return [];
      }
      const addedRoomKeys = [];
      const seenRoomKeys = new Set();
      for (const entry of snapshot.entries) {
        if (ctx.lastCalculatedCalculableRoomEntries.has(entry)) {
          continue;
        }
        const roomKey = String(entry).split("|")[0] || "";
        if (!roomKey || seenRoomKeys.has(roomKey)) {
          continue;
        }
        seenRoomKeys.add(roomKey);
        addedRoomKeys.push(roomKey);
      }
      return addedRoomKeys;
    };

    ctx.scheduleAutoRecalcIfNeeded = function scheduleAutoRecalcIfNeeded(state) {
      if (ctx.destroyed || ctx.manualUpdateRunning) {
        return;
      }
      const roomKeys = ctx.getNewCalculableRoomKeys(state);
      for (const roomKey of roomKeys) {
        ctx.pendingAutoRecalcRoomKeys.add(roomKey);
      }
      if (!ctx.pendingAutoRecalcRoomKeys.size) {
        return;
      }
      if (ctx.autoRecalcTimerId) {
        return;
      }
      ctx.autoRecalcTimerId = ctx.window.setTimeout(() => {
        ctx.autoRecalcTimerId = 0;
        if (ctx.destroyed || ctx.manualUpdateRunning) {
          return;
        }
        const latestState = ctx.getGameState();
        const latestRoomKeys = ctx.getNewCalculableRoomKeys(latestState);
        for (const roomKey of latestRoomKeys) {
          ctx.pendingAutoRecalcRoomKeys.add(roomKey);
        }
        const keysToRecalc = Array.from(ctx.pendingAutoRecalcRoomKeys);
        ctx.pendingAutoRecalcRoomKeys.clear();
        if (!keysToRecalc.length) {
          return;
        }
        ctx.runManualUpdate({ trigger: "auto-new-tiles", roomKeys: keysToRecalc });
      }, ctx.AUTO_RECALC_DEBOUNCE_MS);
    };

    ctx.markLabyrinthTransition = function markLabyrinthTransition(nextSignature = "") {
      const normalizedSignature = String(nextSignature || "");
      ctx.clearDisplayedRoomData();
      ctx.lastProgressRoomKey = "";
      ctx.wasRoomChallengeRunning = false;
      ctx.lastObservedPathRoomKey = "";
      ctx.lastLabyrinthDisplaySignature = normalizedSignature;
      ctx.resetAutoRecalcState();
      ctx.handleRoomDistributionLabyrinthTransition(normalizedSignature);
    };

    ctx.markLabyrinthTransitionPreserveTooltip = function markLabyrinthTransitionPreserveTooltip(nextSignature = "") {
      const normalizedSignature = String(nextSignature || "");
      ctx.skillingPreviewByCell = new WeakMap();
      ctx.combatPreviewByCell = new WeakMap();
      ctx.latestRoomEstimateByRoomKey.clear();
      const roomCells = Array.from(document.querySelectorAll('div[class*="LabyrinthPanel_roomCell"]'));
      for (const cell of roomCells) {
        ctx.removeBadge(cell);
      }
      ctx.lastProgressRoomKey = "";
      ctx.wasRoomChallengeRunning = false;
      ctx.lastObservedPathRoomKey = "";
      ctx.lastLabyrinthDisplaySignature = normalizedSignature;
      ctx.resetAutoRecalcState();
      ctx.handleRoomDistributionLabyrinthTransition(normalizedSignature);
    };

    ctx.removeBadge = function removeBadge(cell) {
      const badge = cell.querySelector(`.${ctx.BADGE_CLASS}`);
      if (badge) {
        badge.remove();
      }
    };

    ctx.formatEtaText = function formatEtaText(expectedSeconds, _shownPercent) {
      if (expectedSeconds === Infinity) {
        return ctx.ETA_INFINITE_TEXT;
      }
      if (!Number.isFinite(expectedSeconds)) {
        return "--";
      }
      const roundedSeconds = Math.max(0, Math.ceil(expectedSeconds));
      if (roundedSeconds > 999) {
        return "999+";
      }
      return `${roundedSeconds}s`;
    };

    ctx.upsertBadge = function upsertBadge(cell, probability, expectedSeconds, details) {
      let badge = cell.querySelector(`.${ctx.BADGE_CLASS}`);
      if (!badge) {
        badge = document.createElement("div");
        badge.className = ctx.BADGE_CLASS;
        cell.appendChild(badge);
      }
      let chanceNode = badge.querySelector(`.${ctx.BADGE_CLASS}__chance`);
      if (!chanceNode) {
        chanceNode = document.createElement("div");
        chanceNode.className = `${ctx.BADGE_CLASS}__chance`;
        badge.appendChild(chanceNode);
      }

      let etaNode = badge.querySelector(`.${ctx.BADGE_CLASS}__eta`);
      if (!etaNode) {
        etaNode = document.createElement("div");
        etaNode.className = `${ctx.BADGE_CLASS}__eta`;
        badge.appendChild(etaNode);
      }

      const shownPercent = Math.round(probability * 100);
      chanceNode.textContent = `${shownPercent}%`;
      etaNode.textContent = ctx.formatEtaText(expectedSeconds, shownPercent);
      badge.style.backgroundColor = ctx.getBadgeColor(probability);
      delete badge.dataset.tier;
      badge.title = details;
    };

    ctx.clearRoomEstimate = function clearRoomEstimate(roomKey) {
      if (!roomKey) {
        return;
      }
      ctx.latestRoomEstimateByRoomKey.delete(roomKey);
    };

    ctx.updateRoomEstimate = function updateRoomEstimate(roomKey, result) {
      if (!roomKey || !result) {
        return;
      }
      const clearChance = ctx.clamp01(ctx.finiteNumber(result.clearChance, 0));
      const expectedSeconds = ctx.finiteNumber(result.expectedSecondsPerClear, Infinity);
      const shownPercent = Math.round(clearChance * 100);
      const etaText = ctx.formatEtaText(expectedSeconds, shownPercent);
      ctx.latestRoomEstimateByRoomKey.set(roomKey, {
        clearChance,
        expectedSeconds,
        shownPercent,
        etaText,
        isImpassable: etaText === ctx.ETA_INFINITE_TEXT
      });
    };
  };
})(globalThis);
