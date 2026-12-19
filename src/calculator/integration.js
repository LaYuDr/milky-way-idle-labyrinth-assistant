(function (root) {
  "use strict";
  root.MwiLabyrinthCalculatorModules.integration = function (ctx) {
    ctx.skillingSuccessChance = (value) => Math.max(0.05, Math.min(1, Number(value) || 0));
    ctx.inputRevision = 0;
    ctx.UI_TEXT.zh.targetNotMet = "未达标";
    ctx.UI_TEXT.en.targetNotMet = "Not met";
    ctx.wilsonLower = (wins, trials) => {
      if (!(trials > 0) || !Number.isFinite(wins)) return 0;
      const p = Math.max(0, Math.min(1, wins / trials)),
        z = 1.96,
        z2 = z * z;
      return (
        (p + z2 / (2 * trials) - z * Math.sqrt((p * (1 - p)) / trials + z2 / (4 * trials * trials))) / (1 + z2 / trials)
      );
    };
    const SIGNATURE_DICT_KEYS = [
      "characterLoadoutDict",
      "abilityCombatTriggersDict",
      "characterAbilityMap",
      "characterHouseRoomDict",
      "characterAchievementMap",
      "guildBuildingLevelDict",
      "guildActionTypeBuffsDict",
      "communityBuffs",
      "mooPassBuffs",
      "equipmentActionTypeBuffsDict",
      "skillingActionTypeBuffsDict",
      "consumableActionTypeBuffsDict",
      "personalActionTypeBuffsDict",
      "communityActionTypeBuffsDict",
      "houseActionTypeBuffsDict",
      "achievementActionTypeBuffsDict",
      "mooPassActionTypeBuffsDict"
    ];
    const SIGNATURE_REF_KEYS = [
      ...SIGNATURE_DICT_KEYS,
      "characterSkillMap",
      "characterItemMap",
      "characterItemByLocationMap",
      "characterSetting",
      "characterLabyrinth",
      "characterInfo",
      "character",
      "characterGuildBuffDict"
    ];
    let lastSigRefs = null;
    let lastSigIdentity = "";
    let lastSigUpgrades = null;
    let lastSigFloorStartedAt = undefined;
    let lastSigFloorNumber = undefined;
    let lastSigResult = "";

    ctx.calculationSignature = (state, options = null) => {
      if (!state) return "";
      const identity = ctx.storageIdentity();
      const latestUpgrades = ctx.latestLabyrinthUpgradeLevels || null;
      const floorStartedAt = state.characterLabyrinth?.startedAt;
      const floorNumber = state.characterLabyrinth?.currentFloor;
      if (
        options?.allowRefShortCircuit &&
        lastSigRefs &&
        lastSigIdentity === identity &&
        lastSigUpgrades === latestUpgrades &&
        lastSigFloorStartedAt === floorStartedAt &&
        lastSigFloorNumber === floorNumber &&
        SIGNATURE_REF_KEYS.every((key, i) => state[key] === lastSigRefs[i])
      ) {
        return lastSigResult;
      }
      const data = { character: identity };
      for (const key of SIGNATURE_DICT_KEYS) data[key] = state[key];
      data.levels = ctx.getContainerEntries(state.characterSkillMap).map(([key, value]) => [key, value?.level]);
      const ownedEquipment = ctx.buildMaxEnhancementByItem(state);
      data.equipment =
        ownedEquipment?._ownedByItem instanceof Map
          ? Array.from(ownedEquipment._ownedByItem.entries())
              .map(([itemHrid, entries]) => [
                itemHrid,
                entries.map((entry) => `${entry.locationHrid}|${entry.enhancementLevel}`).sort()
              ])
              .sort((a, b) => a[0].localeCompare(b[0]))
          : ownedEquipment;
      data.equippedCombat = ctx
        .getCurrentEquippedCombatItems(state)
        .map((entry) => [entry.locationHrid, entry.itemHrid, entry.enhancementLevel]);
      data.settings = Object.fromEntries(
        // Skip thresholds select rooms; they do not change character performance or recommended levels.
        // The estimate table tracks each row's threshold separately.
        Object.entries(state.characterSetting || {}).filter(
          ([key]) => key.startsWith("labyrinth") && !key.startsWith("labyrinthSkip")
        )
      );
      data.crates = ctx.getLabyrinthCrateSelection(state);
      data.upgrades = ctx.mergeLabyrinthUpgradeLevels(
        latestUpgrades || ctx.loadStoredLabyrinthUpgradeLevels(),
        ctx.readLabyrinthUpgradeLevelsFromState(state)
      );
      data.guild = ctx.getActiveGuildCombatShrineLevels(state);
      data.community =
        typeof ctx.getActiveCombatCommunityBuffs === "function"
          ? ctx.getActiveCombatCommunityBuffs(state)
          : { mooPass: false, comExp: 0 };
      data.floor = [floorStartedAt, floorNumber];
      const result = ctx.hashString(ctx.stableStringify(data));
      lastSigRefs = SIGNATURE_REF_KEYS.map((key) => state[key]);
      lastSigIdentity = identity;
      lastSigUpgrades = latestUpgrades;
      lastSigFloorStartedAt = floorStartedAt;
      lastSigFloorNumber = floorNumber;
      lastSigResult = result;
      return result;
    };
    const refresh = ctx.refreshControlPanelPlacement;
    let previousSignature = null,
      previousIdentity = ctx.storageIdentity();
    ctx.refreshControlPanelPlacement = () => {
      if (ctx.destroyed) return null;
      const identity = ctx.storageIdentity();
      const identityChanged = identity !== previousIdentity;
      if (identityChanged) {
        previousIdentity = identity;
        ctx.resetProfileChangeTracker?.();
        ctx.resetControllerProfileCheck?.();
        ctx.stopBackgroundCurvePrecompute?.();
        ctx.automationEstimateByRoomTypeKey.clear();
        ctx.automationEstimateColumnEnabled = false;
        ctx.latestLabyrinthUpgradeLevels = null;
        ctx.initializeRoomLogState();
        ctx.resetAutoRecalcState();
        ctx.resetLiveRoomHealth?.();
        ctx.clearRoomDistributionSnapshot();
        document.getElementById("mwi-labyrinth-calc-dock")?.remove();
      }
      const signature = ctx.calculationSignature(ctx.getGameState(), { allowRefShortCircuit: true });
      const preserveAutomationRun = ctx.automationRunSnapshot?.identity === identity;
      if (
        identityChanged ||
        (previousSignature !== null && signature !== previousSignature && !preserveAutomationRun)
      ) {
        ctx.inputRevision++;
      }
      if (!preserveAutomationRun || identityChanged) previousSignature = signature;

      // A floor run owns a copy of the character inputs. Only losing its scope cancels it.
      const floorRun = ctx.activeFloorRun;
      const leftFloor = floorRun && !floorRun.cancelled && floorRun.isStale();
      if (leftFloor) floorRun.cancelled = true;
      if (identityChanged || (leftFloor && !preserveAutomationRun)) {
        ctx.resetCombatSimulatorWorker(new Error("角色或迷宫楼层已切换"));
      }
      const panel = refresh();
      const dock = document.getElementById("mwi-labyrinth-calc-dock");
      if (dock) dock.hidden = !panel;
      return panel;
    };
    ctx.loadRestartAdviceEnabled = () => {
      if (ctx.options.enableRestartAdvice === false) return false;
      try {
        return window.localStorage.getItem(ctx.RESTART_ADVICE_STORAGE_KEY) !== "false";
      } catch {
        return true;
      }
    };
    ctx.restartAdviceEnabled = ctx.loadRestartAdviceEnabled();
    ctx.syncRestartAdviceToggleState = () => {
      if (typeof document === "undefined") return;
      const panel = ctx.getControlPanel?.();
      const checkbox = panel?.querySelector?.(`.${ctx.CONTROL_RESTART_TOGGLE_CLASS} input[type="checkbox"]`);
      if (checkbox) checkbox.checked = Boolean(ctx.restartAdviceEnabled);
    };
    ctx.setRestartAdviceEnabled = (enabled) => {
      const next = Boolean(enabled);
      ctx.restartAdviceEnabled = next;
      try {
        window.localStorage.setItem(ctx.RESTART_ADVICE_STORAGE_KEY, String(next));
      } catch {
        /* Keep current session usable when localStorage is unavailable. */
      }
      ctx.syncRestartAdviceToggleState();
      if (next && !ctx.gameTravelTiming && typeof document !== "undefined") void ctx.loadGameTravelTiming?.();
      if (!next) {
        ctx.resetLiveCombatGate?.();
        ctx.resetLiveSkillingRestartLatch?.();
        ctx.clearLiveSkillingPrecomputed?.();
        ctx.cancelQuickRestart?.();
      }
      ctx.lastLiveActionRateToken = "";
      if (typeof document !== "undefined") {
        const state = ctx.getGameState?.() || null;
        const override =
          !state?.labyrinthRoomProgress && ctx.latestLiveRoomEstimate && !ctx.latestLiveRoomEstimate.isCombat
            ? ctx.lastLiveRoomProgressOverride
            : null;
        ctx.refreshLiveActionRateDisplay?.(state, override);
      }
      return next;
    };
    ctx.getEffectiveRestartTiming = () => {
      const timing = ctx.gameTravelTiming;
      if (!timing || !(Number(timing.restart) > 0) || !(Number(timing.retry) >= 0)) return null;
      const initialTravel = Number(timing.restart);
      const operationDelay = Number(ctx.RESTART_OPERATION_DELAY_SECONDS) || 0;
      return {
        initialTravel,
        operationDelay,
        restart: initialTravel + operationDelay,
        retry: Number(timing.retry)
      };
    };
    const SKILLING_WS_JITTER_GRACE_MAX_SECONDS = 1.25;
    const SKILLING_MID_ACTION_STAY_TOLERANCE_SECONDS = 1.45;
    ctx.liveSkillingRestartLatch = { timeoutAt: "", actionCounter: -1, progressKey: "", active: false };
    ctx.liveSkillingPrecomputed = null;
    ctx.clearLiveSkillingPrecomputed = () => {
      ctx.liveSkillingPrecomputed = null;
    };
    ctx.resetLiveSkillingRestartLatch = () => {
      ctx.liveSkillingRestartLatch.timeoutAt = "";
      ctx.liveSkillingRestartLatch.actionCounter = -1;
      ctx.liveSkillingRestartLatch.progressKey = "";
      ctx.liveSkillingRestartLatch.active = false;
    };
    const buildSkillingPrecomputeKey = (timeoutAt, isEnhancing, goal, success, double, actionTimeMs, timing) =>
      JSON.stringify([
        String(timeoutAt || ""),
        isEnhancing ? "enhancing" : "skilling",
        goal,
        success,
        double,
        actionTimeMs,
        timing ? timing.restart : null,
        timing ? timing.retry : null
      ]);
    const annotateNextOutcomes = (rawOutcomes) => {
      if (!Array.isArray(rawOutcomes) || !rawOutcomes.length) return null;
      return rawOutcomes.map((outcome) => {
        const commitSaving = Number.isFinite(outcome.commitSaving) ? outcome.commitSaving : outcome.saving;
        const advice =
          outcome.decision === "done"
            ? "done"
            : outcome.decision === "restart" && commitSaving > 2
              ? "restart"
              : "continue";
        return { ...outcome, advice };
      });
    };
    const tryBuildPrecomputedSkillingEstimate = (progress) => {
      const pre = ctx.liveSkillingPrecomputed;
      if (!pre || !ctx.restartAdviceEnabled || !progress || typeof progress !== "object") return null;
      if (!Number.isInteger(progress.actionCounter) || progress.actionCounter < 0) return null;
      const timing = ctx.getEffectiveRestartTiming();
      if (!timing) return null;
      const isEnhancing = progress.targetLevel !== null && progress.targetLevel !== undefined;
      const successChance = ctx.normalizeChance(progress.successRate);
      const doubleChance = ctx.normalizeChance(progress.doubleProgressChance);
      const fallbackActionMs = (isEnhancing ? ctx.BASE_ENHANCING_ACTION_SECONDS : ctx.BASE_ACTION_SECONDS) * 1000;
      const actionTimeMs = Math.max(1, ctx.finiteNumber(progress.actionTimeMs, fallbackActionMs));
      const totalAttempts = Math.max(0, Math.floor((ctx.ROOM_DURATION_SECONDS * 1000) / actionTimeMs + 1e-9));
      const actionCounter = progress.actionCounter;
      const attemptsLeft = Math.max(0, totalAttempts - actionCounter);
      if (attemptsLeft !== pre.attemptsLeft) return null;

      if (isEnhancing) {
        if (!Number.isInteger(progress.targetLevel) || !Number.isInteger(progress.currentEnhLevel)) return null;
        const targetLevel = progress.targetLevel;
        const currentLevel = progress.currentEnhLevel;
        if (targetLevel <= 0 || currentLevel < 0) return null;
        const key = buildSkillingPrecomputeKey(
          progress.timeoutAt,
          true,
          targetLevel,
          successChance,
          doubleChance,
          actionTimeMs,
          timing
        );
        if (key !== pre.key) return null;
        const hit = pre.byX.get(currentLevel);
        if (!hit) return null;
        return {
          isEnhancing: true,
          successChance,
          doubleChance,
          actionCounter,
          totalAttempts,
          attemptsLeft,
          targetLevel,
          currentLevel,
          clearChance: ctx.clamp01(hit.chance),
          precomputedHit: true,
          _precomputed: { pre, hit }
        };
      }

      const workPower = Math.max(0, ctx.finiteNumber(progress.progressPerAction, 0));
      const progressPerSuccess = ctx.getEffectiveSkillingProgressPerSuccess(workPower);
      const targetWorkValue = Math.max(0, ctx.finiteNumber(progress.targetWorkValue, 0));
      if (!(targetWorkValue > 0) || !(progressPerSuccess > 0)) return null;
      let currentWorkValue = Math.max(0, ctx.finiteNumber(progress.currentWorkValue, 0));
      if (currentWorkValue <= 0) {
        const progressRatio = ctx.clamp01(ctx.finiteNumber(progress.currentProgress, 0));
        if (progressRatio > 0) currentWorkValue = targetWorkValue * progressRatio;
      }
      const goal = Math.ceil(targetWorkValue / progressPerSuccess - 1e-9);
      const x = Math.round(currentWorkValue / progressPerSuccess);
      if (x < 0 || x > goal || Math.abs(x * progressPerSuccess - currentWorkValue) > 1e-5) return null;
      const key = buildSkillingPrecomputeKey(
        progress.timeoutAt,
        false,
        goal,
        successChance,
        doubleChance,
        actionTimeMs,
        timing
      );
      if (key !== pre.key) return null;
      const hit = pre.byX.get(x);
      if (!hit) return null;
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
        clearChance: ctx.clamp01(hit.chance),
        precomputedHit: true,
        _precomputed: { pre, hit }
      };
    };
    ctx.estimateRestart = (progress, estimate) => {
      if (!progress || !estimate) return null;
      const unavailable = (message) => {
        estimate.restartUnavailable = message;
        return null;
      };
      const timing = ctx.getEffectiveRestartTiming();
      if (!timing) return unavailable("正在等待游戏移动耗时，暂不建议撤离重开");
      const interval = Number(progress.actionTimeMs) / 1000;
      const counter = progress.actionCounter;
      const finite = (value) => value !== null && value !== undefined && value !== "" && Number.isFinite(Number(value));
      if (!(interval > 0) || !Number.isInteger(counter) || counter < 0 || counter > estimate.totalAttempts)
        return unavailable("动作次数不完整，等待下一次进度更新");
      const fields = estimate.isEnhancing
        ? [progress.targetLevel, progress.currentEnhLevel]
        : [progress.targetWorkValue, progress.progressPerAction, progress.currentWorkValue ?? progress.currentProgress];
      if (
        !fields.every(finite) ||
        fields.some((value) => Number(value) < 0) ||
        (estimate.isEnhancing && ![progress.targetLevel, progress.currentEnhLevel].every(Number.isInteger))
      )
        return unavailable("房间进度不完整，等待下一次进度更新");
      const remaining =
        typeof ctx.getAnchoredSkillingRemainingSeconds === "function"
          ? ctx.getAnchoredSkillingRemainingSeconds(progress, Date.now())
          : (Date.parse(progress.timeoutAt) - Date.now()) / 1000;
      if (!Number.isFinite(remaining)) return unavailable("缺少有效倒计时，暂不建议撤离重开");
      const goal = estimate.isEnhancing
        ? estimate.targetLevel
        : Math.ceil(estimate.targetWorkValue / estimate.progressPerSuccess - 1e-9);
      const preEntry = estimate._precomputed || null;
      delete estimate._precomputed;
      const model =
        preEntry?.pre?.model ||
        root.MwiLabyrinthRestart.solve({
          kind: estimate.isEnhancing ? "enhancing" : "skilling",
          goal,
          success: estimate.successChance,
          double: estimate.doubleChance,
          interval,
          duration: ctx.ROOM_DURATION_SECONDS,
          restart: timing.restart,
          retry: timing.retry
        });
      if (!model) return unavailable("当前参数无法可靠估算重开收益");
      const x = estimate.isEnhancing
        ? estimate.currentLevel
        : Math.round(estimate.currentWorkValue / estimate.progressPerSuccess);
      if (!estimate.isEnhancing && Math.abs(x * estimate.progressPerSuccess - estimate.currentWorkValue) > 1e-5)
        return unavailable("进度与每次行动收益不一致，暂不建议撤离重开");
      const ideal = estimate.attemptsLeft * interval + model.tail;
      const timeoutAt = String(progress.timeoutAt || "");
      const skillingHealth = ctx.liveSkillingHealth;
      const wsMatched = Boolean(
        skillingHealth?.wsAnchored &&
        timeoutAt &&
        skillingHealth.timeoutAt === timeoutAt &&
        skillingHealth.actionCounter === counter
      );
      const jitterGrace =
        wsMatched && estimate.attemptsLeft > 0 ? Math.min(SKILLING_WS_JITTER_GRACE_MAX_SECONDS, interval * 0.45) : 0;
      // Once the next result is overdue beyond brief WS jitter, the old state cannot tell us what happened.
      const wait = estimate.attemptsLeft === 0 ? remaining : remaining - ideal + interval;
      if (remaining <= 0 || remaining > ideal + 0.25 || wait <= -jitterGrace || (!jitterGrace && wait <= 0)) {
        ctx.resetLiveSkillingRestartLatch();
        return unavailable("正在等待新的动作结果，暂不建议撤离重开");
      }
      const defaultWait = estimate.attemptsLeft ? interval : model.tail;
      const clampedWait = Math.max(0, Math.min(wait, defaultWait));
      const clampedX = Math.min(goal, x);
      const useDirectPrecomputed = Boolean(preEntry?.hit && Math.abs(clampedWait - defaultWait) <= 0.05);
      const evaluated = useDirectPrecomputed
        ? preEntry.hit
        : model.evaluate(estimate.attemptsLeft, clampedX, clampedWait);
      if (!evaluated) return null;
      const nextOutcomes = annotateNextOutcomes(model.previewNext?.(estimate.attemptsLeft, clampedX));
      if (nextOutcomes) {
        const byX = new Map();
        for (const outcome of nextOutcomes) {
          if (!byX.has(outcome.nextX)) byX.set(outcome.nextX, outcome);
        }
        ctx.liveSkillingPrecomputed = {
          key: buildSkillingPrecomputeKey(
            timeoutAt,
            estimate.isEnhancing,
            goal,
            estimate.successChance,
            estimate.doubleChance,
            Math.max(1, ctx.finiteNumber(progress.actionTimeMs, interval * 1000)),
            timing
          ),
          attemptsLeft: estimate.attemptsLeft - 1,
          model,
          byX
        };
      } else {
        ctx.liveSkillingPrecomputed = null;
      }
      const latch = ctx.liveSkillingRestartLatch;
      const progressKey = estimate.isEnhancing
        ? `enh:${estimate.currentLevel}/${estimate.targetLevel}`
        : `work:${Math.round(estimate.currentWorkValue)}/${Math.round(estimate.targetWorkValue)}`;
      const sameActionStep = Boolean(
        timeoutAt &&
        latch.timeoutAt === timeoutAt &&
        latch.actionCounter === counter &&
        latch.progressKey === progressKey
      );
      const commitSaving = Number.isFinite(evaluated.commitSaving) ? evaluated.commitSaving : evaluated.saving;
      let decision = evaluated.decision;
      let latched = false;
      if (decision === "done") {
        ctx.resetLiveSkillingRestartLatch();
      } else if (decision === "restart" && commitSaving > 2) {
        if (timeoutAt && estimate.attemptsLeft > 0) {
          latch.timeoutAt = timeoutAt;
          latch.actionCounter = counter;
          latch.progressKey = progressKey;
          latch.active = true;
        }
      } else if (
        sameActionStep &&
        latch.active &&
        estimate.attemptsLeft > 0 &&
        commitSaving > 2 &&
        evaluated.saving >= -SKILLING_MID_ACTION_STAY_TOLERANCE_SECONDS
      ) {
        // Keep an already-triggered restart advice stable through the tail of the same action
        // unless waiting for this single action clearly beats restarting by > 1.45s.
        decision = "restart";
        latched = true;
      } else {
        ctx.resetLiveSkillingRestartLatch();
      }
      return {
        ...evaluated,
        decision,
        latched,
        precomputedHit: useDirectPrecomputed,
        nextOutcomes,
        freshChance: ctx.clamp01(model.probability[model.count]?.[0] ?? 0)
      };
    };
    const estimateLive = ctx.computeLabyrinthLiveSkillingEstimate;
    ctx.computeLabyrinthLiveSkillingEstimate = (progress) => {
      const interval = Number(progress?.actionTimeMs);
      if (
        !(interval >= 100) ||
        !Number.isFinite(interval) ||
        [progress?.successRate, progress?.doubleProgressChance].some(
          (value) => value === null || value === undefined || value === "" || !Number.isFinite(Number(value))
        )
      )
        return null;
      const estimate = tryBuildPrecomputedSkillingEstimate(progress) || estimateLive(progress);
      if (estimate) {
        estimate.progressPerSuccess = ctx.getEffectiveSkillingProgressPerSuccess(progress.progressPerAction);
        if (ctx.restartAdviceEnabled) {
          estimate.restart = ctx.estimateRestart(progress, estimate);
          if (estimate.restart && Number.isFinite(estimate.restart.freshChance)) {
            estimate.freshChance = estimate.restart.freshChance;
          }
        }
      }
      return estimate;
    };
    ctx.getRestartAdviceState = (estimate) => {
      if (estimate?.dataHealth === "stale") return "stale";
      if (estimate?.dataHealth === "mismatch") return "mismatch";
      if (!ctx.restartAdviceEnabled) return "unavailable";
      const r = estimate?.restart;
      if (!r) return "unavailable";
      if (r.decision === "done") return "done";
      if (r.decision === "ended" || r.decision === "unavailable") return "unavailable";
      if (estimate?.isCombat) {
        if (r.suppressedReason === "low_confidence") return "low-confidence";
        if (r.suppressedReason === "death_dominated") return "death-dominated";
        if (r.suppressedReason === "dryad_heal") return "dryad";
        if (r.decision === "warmup") return "warmup";
        return r.decision === "restart" ? "restart" : "continue";
      }
      const commitSaving = Number.isFinite(r.commitSaving) ? r.commitSaving : r.saving;
      // Optimal stopping (r.decision === "restart") verifies even waiting for the imminent action
      // has less value than restarting now; threshold uses commitSaving so fast actions (<= 2s wait)
      // inside a hopeless room do not flicker back to "continue" mid-action.
      return r.decision === "restart" && commitSaving > 2 ? "restart" : "continue";
    };
    const formatCombatPct = (value) => `${Math.round(ctx.clamp01(value) * 100)}%`;
    const formatSkillingPct = (value) => `${(ctx.clamp01(value) * 100).toFixed(1)}%`;
    const formatFreshnessLabel = (estimate) => {
      if (estimate?.dataHealth === "mismatch") return "数据：不一致";
      if (estimate?.dataHealth === "stale") {
        const sec = Math.max(3, Math.floor(Number(estimate.staleSeconds) || 0));
        return `数据：已停更 ${sec}s`;
      }
      const sec = Number(estimate?.staleSeconds);
      if (!Number.isFinite(sec) || sec < 1) return "数据：新鲜";
      return `数据：${Math.floor(sec)}s 前`;
    };
    const formatConfidenceLabel = (estimate) => {
      if (!estimate?.isCombat) return "置信：精确计算";
      if (estimate.dataHealth === "mismatch" || !Number.isFinite(estimate.clearChance)) return "置信：不可用";
      const trials = Math.floor(Number(estimate.trials ?? estimate.restart?.trials) || 0);
      if (estimate.lowConfidence || estimate.restart?.lowConfidence) {
        return trials > 0 ? `置信：低置信（${trials} 场）` : "置信：低置信";
      }
      if ((estimate.dominantFailure || estimate.restart?.dominantFailure) === "death") {
        return "置信：低置信（未计己方血量）";
      }
      if (estimate.isDryad || estimate.restart?.isDryad) {
        return "置信：低置信（树精回血）";
      }
      return trials > 0 ? `置信：常规（${trials} 场）` : "置信：常规";
    };
    const buildCombatReasonText = (estimate, adviceState) => {
      if (estimate.loading) return estimate.restartUnavailable || "正在补算本房开局模拟数据...";
      if (estimate.dataHealth === "mismatch" || estimate.dataHealth === "stale") {
        return estimate.restartUnavailable || "数据异常，已撤下重开建议";
      }
      if (!ctx.restartAdviceEnabled) {
        return "已关闭实时重开建议，仅显示实时胜率";
      }
      const r = estimate.restart;
      if (!r || r.decision === "unavailable" || r.decision === "ended") {
        return estimate.restartUnavailable || "重开建议需要完整、及时的战斗数据";
      }
      if (r.decision === "done") return "已击败怪物，等待游戏结算";
      if (adviceState === "low-confidence") {
        return estimate.restartUnavailable || "先验样本不足 200 场，低置信，仅显示胜率，不触发重开";
      }
      if (adviceState === "death-dominated") {
        return "死亡主导房（未计己方血量），仅显示胜率，不触发重开";
      }
      if (adviceState === "dryad") {
        return "怪物会回血，估算偏差较大；仅在超时必败时提示重开";
      }
      if (adviceState === "warmup") {
        return "开局前 8 秒波动较大，暂不触发重开建议";
      }
      const remSec = Number.isFinite(estimate.remainingSeconds) ? Math.ceil(estimate.remainingSeconds) : null;
      const needSec =
        Number.isFinite(r.expectedRemainingSeconds) && r.expectedRemainingSeconds < 999
          ? Math.round(r.expectedRemainingSeconds)
          : null;
      const pacePrefix =
        needSec !== null && remSec !== null
          ? `按当前进度还需约 ${needSec} 秒，剩余 ${remSec} 秒`
          : remSec !== null
            ? `本场剩余 ${remSec} 秒`
            : "";
      if (adviceState === "restart") {
        const dryadTag = r.isDryad ? "超时必败（怪物会回血，估算偏差较大）；" : "";
        const saveSec = Math.max(0, Math.floor(r.saving || 0));
        return `${dryadTag}${pacePrefix ? `${pacePrefix}；` : ""}建议撤离后重新开始，省约 ${saveSec} 秒`;
      }
      if (r.confirming) {
        return `${pacePrefix ? `${pacePrefix}；` : ""}已达悲观门槛，等待连续 2 次（≥1 秒）确认`;
      }
      return pacePrefix ? `${pacePrefix}，继续本场更省时` : "继续本场更省时";
    };
    const liveText = ctx.formatLabyrinthLiveEstimateText,
      liveTitle = ctx.formatLabyrinthLiveEstimateTitle;
    ctx.formatLabyrinthLiveEstimateText = (estimate) => {
      if (estimate?.isCombat) {
        if (estimate.loading) return " 战斗实时胜率计算中...";
        if (estimate.dataHealth === "mismatch") return " 怪物/战斗状态不一致，已撤下建议";
        if (!Number.isFinite(estimate.clearChance)) return "";
        const curText = `实时约 ${formatCombatPct(estimate.clearChance)}`;
        const freshPart = Number.isFinite(estimate.freshChance)
          ? `｜开局 ${formatCombatPct(estimate.freshChance)}`
          : "";
        if (!ctx.restartAdviceEnabled) return ` ${curText}${freshPart}`;
        const state = ctx.getRestartAdviceState(estimate);
        const suffix = {
          restart: `｜建议撤离后重新开始，省约 ${Math.max(0, Math.floor(estimate?.restart?.saving || 0))} 秒`,
          continue: "｜继续本场",
          warmup: "｜观察中",
          "low-confidence": "｜低置信",
          "death-dominated": "｜未计己方血量",
          dryad: "｜怪物会回血",
          stale: "｜数据已停更",
          mismatch: "｜状态不一致",
          done: "｜已击败目标",
          unavailable: ""
        }[state];
        return ` ${curText}${freshPart}${suffix || ""}`;
      }
      const state = ctx.getRestartAdviceState(estimate);
      const skillingSaving = Number.isFinite(estimate?.restart?.commitSaving)
        ? estimate.restart.commitSaving
        : estimate?.restart?.saving || 0;
      const suffix = {
        restart: ` · 建议撤离后重新开始，省约 ${Math.max(0, Math.floor(skillingSaving))} 秒`,
        continue: estimate?.attemptsLeft === 0 ? " · 等待本场结束" : " · 继续本场",
        done: " · 已达目标",
        mismatch: " · 房间不一致",
        unavailable: ""
      }[state];
      return liveText(estimate) + (suffix || "");
    };
    ctx.formatLabyrinthLiveEstimateTitle = (estimate) => {
      const timing = ctx.getEffectiveRestartTiming();
      if (estimate?.isCombat) {
        if (estimate.loading) return estimate.restartUnavailable || "正在补算本房开局模拟数据...";
        const lines = [];
        if (Number.isFinite(estimate.clearChance)) {
          const cur = formatCombatPct(estimate.clearChance);
          const fresh = Number.isFinite(estimate.freshChance)
            ? ` | 开局模拟 ${formatCombatPct(estimate.freshChance)}`
            : "";
          lines.push(`实时估算胜率 ${cur}${fresh}`);
        }
        const hpPct = `${Math.round(ctx.clamp01(estimate.remainingHpRatio) * 100)}%`;
        const playerPct = `${Math.round(ctx.clamp01(estimate.playerHpRatio) * 100)}%`;
        const rem = Number.isFinite(estimate.remainingSeconds) ? `${Math.ceil(estimate.remainingSeconds)} 秒` : "--";
        lines.push(`怪物剩余血量 ${hpPct} | 角色血量 ${playerPct} | 剩余 ${rem}`);
        const adviceState = ctx.getRestartAdviceState(estimate);
        lines.push(buildCombatReasonText(estimate, adviceState));
        const r = estimate.restart;
        if (
          ctx.restartAdviceEnabled &&
          r &&
          r.decision !== "done" &&
          r.decision !== "ended" &&
          r.decision !== "unavailable" &&
          Number.isFinite(r.continueSeconds) &&
          Number.isFinite(r.restartSeconds)
        ) {
          const commitPart = Number.isFinite(r.commitSeconds) ? `；打完本场约 ${Math.round(r.commitSeconds)} 秒` : "";
          lines.push(
            `继续一步约 ${Math.round(r.continueSeconds)} 秒${commitPart}；撤离后重新开始约 ${Math.round(r.restartSeconds)} 秒。`
          );
        }
        lines.push(`${formatConfidenceLabel(estimate)} | ${formatFreshnessLabel(estimate)}`);
        if (timing) {
          lines.push(
            `重开耗时 ${timing.restart} 秒（首次移动 ${timing.initialTravel} 秒 + 操作延迟 ${timing.operationDelay} 秒），自然重试 ${timing.retry} 秒。`
          );
        }
        lines.push("按本房完整模拟分布与当前血量/倒计时估算（不含隐藏冷却、增益到期与 DoT 剩余跳数）。");
        lines.push("仅以最短通关时间为目标，不会自动撤离或重新开始。");
        return lines.join("\n");
      }
      if (!ctx.restartAdviceEnabled) return liveTitle(estimate);
      const r = estimate?.restart;
      if (!r)
        return liveTitle(estimate) + "\n" + (estimate?.restartUnavailable || "重开建议需要完整、及时的动作数据。");
      if (r.decision === "done") return liveTitle(estimate) + "\n已达目标，等待游戏更新。";
      const freshLine = Number.isFinite(r.freshChance)
        ? `\n实时胜率 ${formatSkillingPct(estimate.clearChance)} vs 开局胜率 ${formatSkillingPct(r.freshChance)}。`
        : "";
      const commitPart = Number.isFinite(r.commitSeconds) ? `；打完本场约 ${Math.round(r.commitSeconds)} 秒` : "";
      const timingLine = timing
        ? `\n重开耗时 ${timing.restart} 秒（首次移动 ${timing.initialTravel} 秒 + 操作延迟 ${timing.operationDelay} 秒），自然重试 ${timing.retry} 秒。`
        : "";
      return (
        liveTitle(estimate) +
        freshLine +
        `\n预计通关：继续一步约 ${Math.round(r.continueSeconds)} 秒${commitPart}；撤离后重新开始约 ${Math.round(r.restartSeconds)} 秒。` +
        "\n均包含后续重试；继续后仍可根据新进度决策。预计节省不超过 2 秒时，保留本场。" +
        timingLine +
        "\n仅以最短通关时间为目标，不会自动撤离或重新开始。"
      );
    };

    ctx.LIVE_ROOM_CARD_ID = "mwi-labyrinth-calc-live-card";
    ctx.syncLiveRoomPanelCard = (estimate, stateOverride = null) => {
      const state = stateOverride && typeof stateOverride === "object" ? stateOverride : ctx.getGameState?.() || null;
      const qr = ctx.getQuickRestartView?.(state, estimate) || { visible: false };
      const dock = document.getElementById("mwi-labyrinth-calc-dock");
      let card = document.getElementById(ctx.LIVE_ROOM_CARD_ID);
      if (!dock || (!estimate && !qr.visible)) {
        if (card) card.hidden = true;
        return;
      }
      if (!card || card.parentElement !== dock) {
        card?.remove();
        card = document.createElement("section");
        card.id = ctx.LIVE_ROOM_CARD_ID;
        card.className = "mwi-labyrinth-calc-live-card";
        card.setAttribute("aria-label", "当前房间实时胜率");
        const body = document.createElement("div");
        body.className = "mwi-labyrinth-calc-live-card__body";
        const actions = document.createElement("div");
        actions.className = "mwi-labyrinth-calc-live-card__actions";
        actions.hidden = true;
        const actionRow = document.createElement("div");
        actionRow.className = "mwi-labyrinth-calc-live-card__action-row";
        const restartBtn = document.createElement("button");
        restartBtn.type = "button";
        restartBtn.className = "mwi-labyrinth-calc-live-card__restart-btn";
        restartBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          ctx.triggerQuickRestart?.();
        });
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button";
        cancelBtn.className = "mwi-labyrinth-calc-live-card__cancel-btn";
        cancelBtn.textContent = "取消";
        cancelBtn.hidden = true;
        cancelBtn.addEventListener("click", (event) => {
          event.stopPropagation();
          ctx.cancelQuickRestart?.();
        });
        actionRow.append(restartBtn);
        const metaRow = document.createElement("div");
        metaRow.className = "mwi-labyrinth-calc-live-card__action-meta";
        const hintEl = document.createElement("div");
        hintEl.className = "mwi-labyrinth-calc-live-card__action-hint";
        hintEl.setAttribute("role", "status");
        hintEl.setAttribute("aria-live", "polite");
        metaRow.append(hintEl, cancelBtn);
        actions.append(actionRow, metaRow);
        // Pin quick-restart controls at the top of the card so repeated clicks never suffer layout shift.
        card.append(actions, body);
        dock.prepend(card);
      }

      const body = card.querySelector(".mwi-labyrinth-calc-live-card__body");
      const actions = card.querySelector(".mwi-labyrinth-calc-live-card__actions");
      const restartBtn = card.querySelector(".mwi-labyrinth-calc-live-card__restart-btn");
      const cancelBtn = card.querySelector(".mwi-labyrinth-calc-live-card__cancel-btn");
      const hintEl = card.querySelector(".mwi-labyrinth-calc-live-card__action-hint");

      const syncActionBar = () => {
        if (!actions || !restartBtn || !cancelBtn || !hintEl) return;
        actions.hidden = !qr.visible;
        if (!qr.visible) return;
        const showPrimaryBtn = qr.phase !== "notice";
        restartBtn.hidden = !showPrimaryBtn;
        if (showPrimaryBtn) {
          if (restartBtn.textContent !== qr.buttonLabel) restartBtn.textContent = qr.buttonLabel;
          restartBtn.disabled = !qr.nextStep || Boolean(qr.inFlight);
          restartBtn.setAttribute("aria-busy", String(Boolean(qr.inFlight)));
          restartBtn.dataset.emphasis = qr.emphasized ? "primary" : "secondary";
          restartBtn.dataset.status = qr.status || "idle";
          restartBtn.title =
            qr.nextStep?.kind === "enqueue" || qr.totalSteps === 3
              ? "每次点击执行 1 步：添加迷宫队列 → 撤离当前房间 → 置顶重进，不清空已有队列"
              : "每次点击执行 1 步：第 1 下撤离当前房间，第 2 下重新开始探索";
        }
        cancelBtn.hidden = !qr.canDismiss;
        const nextHint = qr.hint || "";
        hintEl.hidden = !nextHint;
        if (hintEl.textContent !== nextHint) hintEl.textContent = nextHint;
        hintEl.dataset.warn = qr.isWarn ? "true" : "false";
        const metaRow = hintEl.parentElement;
        if (metaRow) metaRow.hidden = !nextHint && !qr.canDismiss;
      };

      card.hidden = false;
      if (!estimate) {
        const cardAdvice = qr.phase === "await_start" || qr.phase === "pending" ? "restart" : "unavailable";
        card.dataset.advice = cardAdvice;
        card.dataset.mode = "restart";
        const roomTitle = qr.roomTitle || "迷宫房间";
        const pillText =
          qr.phase === "reentering"
            ? "重返房间中"
            : qr.inFlight
              ? qr.buttonLabel
              : qr.phase === "await_start"
                ? "已撤离 · 待重进"
                : qr.phase === "cleared"
                  ? "已通关"
                  : "快速重开";
        const renderKey = `qr|${roomTitle}|${pillText}|${cardAdvice}`;
        if (body && card.dataset.renderKey !== renderKey) {
          card.dataset.renderKey = renderKey;
          body.textContent = "";
          const head = document.createElement("div");
          head.className = "mwi-labyrinth-calc-live-card__head";
          const titleEl = document.createElement("strong");
          titleEl.className = "mwi-labyrinth-calc-live-card__title";
          titleEl.textContent = roomTitle;
          const pill = document.createElement("span");
          pill.className = "mwi-labyrinth-calc-live-card__pill";
          pill.textContent = pillText;
          head.append(titleEl, pill);
          body.append(head);
        }
        card.title = qr.hint || "每次点击执行 1 步，不会自动撤离或重新开始。";
        syncActionBar();
        return;
      }

      const adviceState = ctx.getRestartAdviceState(estimate);
      card.dataset.advice = adviceState;
      card.dataset.mode = estimate.isCombat ? "combat" : estimate.isEnhancing ? "enhancing" : "skilling";

      const displaySaving = estimate?.isCombat
        ? estimate?.restart?.saving || 0
        : Number.isFinite(estimate?.restart?.commitSaving)
          ? estimate.restart.commitSaving
          : estimate?.restart?.saving || 0;
      const r = estimate.restart;
      const badgeLabelMap = {
        restart: `建议撤离重开 · 省 ${Math.max(0, Math.floor(displaySaving))}s`,
        continue:
          estimate?.isCombat && r?.confirming
            ? "重开确认中"
            : estimate?.attemptsLeft === 0 && !estimate?.isCombat
              ? "等待结束"
              : "继续本场",
        warmup: "观察中",
        "low-confidence": "低置信",
        "death-dominated": "未计己血",
        dryad: "怪物会回血",
        stale: "数据停更",
        mismatch: "状态不一致",
        done: estimate?.isCombat ? "已击败" : "已达目标",
        unavailable: estimate?.loading ? "计算中" : !ctx.restartAdviceEnabled ? "仅看胜率" : "实时监控"
      };
      const badgeLabel = badgeLabelMap[adviceState] || "实时监控";
      const roomTitle = `${estimate.roomName || (estimate.isCombat ? "战斗" : "试炼")}${
        estimate.roomLevel > 0 ? ` Lv.${estimate.roomLevel}` : ""
      }`;
      const livePct = Number.isFinite(estimate.clearChance)
        ? estimate.isCombat
          ? formatCombatPct(estimate.clearChance)
          : formatSkillingPct(estimate.clearChance)
        : "--";
      const freshVal = Number.isFinite(estimate.freshChance)
        ? estimate.freshChance
        : Number.isFinite(estimate?.restart?.freshChance)
          ? estimate.restart.freshChance
          : null;
      const freshText =
        freshVal !== null
          ? `开局 ${estimate.isCombat ? formatCombatPct(freshVal) : formatSkillingPct(freshVal)}`
          : "开局 --";

      const showEta =
        ctx.restartAdviceEnabled &&
        (adviceState === "restart" || adviceState === "continue") &&
        r &&
        Number.isFinite(r.restartSeconds) &&
        (Number.isFinite(r.commitSeconds) || Number.isFinite(r.continueSeconds));
      let etaText = "";
      if (showEta) {
        const keepSec = Math.round(Number.isFinite(r.commitSeconds) ? r.commitSeconds : r.continueSeconds);
        const keepLabel = !estimate.isCombat && estimate.attemptsLeft === 0 ? "等待约" : "打完约";
        etaText = `${keepLabel} ${keepSec}s · 重开约 ${Math.round(r.restartSeconds)}s`;
      }

      let noteText = "";
      if (adviceState === "restart") {
        if (estimate.isCombat && r?.isDryad) noteText = "超时必败（怪物回血）";
      } else if (adviceState === "low-confidence") {
        const trials = Math.floor(Number(estimate.trials ?? r?.trials) || 0);
        noteText = trials > 0 ? `样本 ${trials} 场 (<200)` : "样本不足 200 场";
      } else if (adviceState === "stale") {
        const sec = Math.max(3, Math.floor(Number(estimate.staleSeconds) || 0));
        noteText = `已停更 ${sec}s`;
      } else if (adviceState === "mismatch") {
        noteText = "房间状态不一致";
      } else if (adviceState === "unavailable" && estimate.loading) {
        noteText = "补算开局数据中…";
      }

      const renderKey = `${roomTitle}|${badgeLabel}|${livePct}|${freshText}|${etaText}|${noteText}|${adviceState}`;
      if (body && card.dataset.renderKey !== renderKey) {
        card.dataset.renderKey = renderKey;
        body.textContent = "";

        const head = document.createElement("div");
        head.className = "mwi-labyrinth-calc-live-card__head";
        const titleEl = document.createElement("strong");
        titleEl.className = "mwi-labyrinth-calc-live-card__title";
        titleEl.textContent = roomTitle;
        const pill = document.createElement("span");
        pill.className = "mwi-labyrinth-calc-live-card__pill";
        pill.textContent = badgeLabel;
        head.append(titleEl, pill);

        const metrics = document.createElement("div");
        metrics.className = "mwi-labyrinth-calc-live-card__metrics";
        const chanceEl = document.createElement("span");
        chanceEl.className = "mwi-labyrinth-calc-live-card__chance";
        chanceEl.textContent = `${estimate.isCombat ? "实时约 " : "实时 "}${livePct}`;
        const freshEl = document.createElement("span");
        freshEl.className = "mwi-labyrinth-calc-live-card__fresh";
        freshEl.textContent = freshText;
        metrics.append(chanceEl, freshEl);

        body.append(head, metrics);
        if (etaText) {
          const etaEl = document.createElement("div");
          etaEl.className = "mwi-labyrinth-calc-live-card__eta";
          etaEl.textContent = etaText;
          body.append(etaEl);
        }
        if (noteText) {
          const reasonEl = document.createElement("div");
          reasonEl.className = "mwi-labyrinth-calc-live-card__reason";
          reasonEl.textContent = noteText;
          body.append(reasonEl);
        }
      }
      card.title = ctx.formatLabyrinthLiveEstimateTitle(estimate);
      syncActionBar();
    };
    ctx.renderQuickRestartUi = (stateOverride = null) => {
      const state = stateOverride && typeof stateOverride === "object" ? stateOverride : ctx.getGameState?.() || null;
      const stillHasLiveData = Boolean(
        state?.labyrinthRoomProgress ||
        (Array.isArray(state?.labyrinthBattleMonsters) && state.labyrinthBattleMonsters.length > 0)
      );
      if (!stillHasLiveData && ctx.latestLiveRoomEstimate) {
        ctx.clearLiveActionRateDisplay?.();
      }
      ctx.syncLiveRoomPanelCard(ctx.latestLiveRoomEstimate, state);
    };
    const toggleDistribution = ctx.setRoomDistributionEnabled;
    ctx.setRoomDistributionEnabled = (enabled) => {
      toggleDistribution(enabled);
      if (enabled && !ctx.manualUpdateRunning) ctx.runManualUpdate({ trigger: "distribution" });
    };
    ctx.ensureControlPanel = (gridParent) => {
      if (!gridParent) return ctx.getControlPanel();
      const host = ctx.options.getControlHost?.(gridParent);
      if (!host) return null;
      let dock = document.getElementById("mwi-labyrinth-calc-dock");
      if (!dock) {
        dock = document.createElement("section");
        dock.id = "mwi-labyrinth-calc-dock";
        dock.setAttribute("aria-label", "房间计算");
        host.append(dock);
      }
      if (ctx.restartAdviceEnabled) void ctx.loadGameTravelTiming();
      dock.hidden = false;
      const panel = ctx.createControlPanel();
      if (panel.parentElement !== dock) dock.append(panel);
      if (ctx.latestLiveRoomEstimate || ctx.hasActiveQuickRestartSession?.()) {
        ctx.syncLiveRoomPanelCard(ctx.latestLiveRoomEstimate);
      }
      for (const input of panel.querySelectorAll('input[type="number"]'))
        if (!input.getAttribute("aria-label")) input.setAttribute("aria-label", "战斗模拟预算，每份为 120 秒模拟时长");
      return panel;
    };
    const style = ctx.ensureStyle;
    ctx.ensureStyle = () => {
      style();
      if (document.getElementById("mwi-labyrinth-calc-integration-style")) return;
      const el = document.createElement("style");
      el.id = "mwi-labyrinth-calc-integration-style";
      el.textContent = `
#mwi-labyrinth-calc-dock{position:static;margin-top:16px;padding-top:14px;border-top:1px solid #555979;}
#mwi-labyrinth-calc-dock h3{margin:0 0 8px;font-size:13px;font-weight:600;}
#mwi-labyrinth-calc-dock .${ctx.CONTROL_CLASS}{gap:6px;}
#mwi-labyrinth-calc-dock button,#mwi-labyrinth-calc-dock input[type="number"]{min-height:28px;font-size:12px;}
#mwi-labyrinth-calc-dock .${ctx.CONTROL_CLASS}__settings-label,#mwi-labyrinth-calc-dock .${ctx.CONTROL_DISTRIBUTION_TOGGLE_CLASS}{font-size:11px;line-height:1.4;}
#mwi-labyrinth-calc-dock .${ctx.CONTROL_RESTART_TOGGLE_CLASS}{font-size:12px;line-height:1.4;}
.${ctx.CONTROL_RESTART_TOGGLE_CLASS}{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:30px;padding:0 9px;border-radius:8px;background:#171928;border:1px solid #30344d;color:#cbd5e1;font-size:12px;font-weight:500;cursor:pointer;user-select:none;box-sizing:border-box;width:100%;transition:border-color .15s ease,background-color .15s ease;}
.${ctx.CONTROL_RESTART_TOGGLE_CLASS}:hover{border-color:#444b6e;}
.${ctx.CONTROL_RESTART_TOGGLE_CLASS} input{order:1;position:relative;appearance:none;-webkit-appearance:none;width:28px;height:16px;margin:0;border:1px solid #3e4466;border-radius:999px;background:#262b42;cursor:pointer;flex:0 0 auto;transition:background-color .15s ease,border-color .15s ease;}
.${ctx.CONTROL_RESTART_TOGGLE_CLASS} input::after{content:"";position:absolute;top:1px;left:1px;width:12px;height:12px;border-radius:50%;background:#9da6be;transition:transform .15s ease,background-color .15s ease;}
.${ctx.CONTROL_RESTART_TOGGLE_CLASS} input:checked{background:#43c4ad;border-color:#43c4ad;}
.${ctx.CONTROL_RESTART_TOGGLE_CLASS} input:checked::after{transform:translateX(12px);background:#10201f;}
.${ctx.CONTROL_CLASS}{flex-wrap:wrap;max-width:100%;background:transparent;border:0;padding:8px 0;}
.${ctx.LIVE_ACTION_RATE_CLASS}{white-space:normal;max-width:calc(100% - 6px);line-height:1.5;vertical-align:top;}
.${ctx.LIVE_ACTION_RATE_CLASS}[data-restart-advice="restart"]{font-weight:650;}
#${ctx.LIVE_ROOM_CARD_ID}{margin:0 0 8px;padding:8px;border-radius:8px;border:1px solid #30344d;background:#171928;color:#edf0fa;font-size:12px;line-height:1.4;font-variant-numeric:tabular-nums;box-sizing:border-box;max-width:100%;}
#${ctx.LIVE_ROOM_CARD_ID}[data-advice="restart"]{border-color:rgba(233,196,135,.55);background:linear-gradient(180deg,rgba(233,196,135,.09),rgba(233,196,135,.03)),#171928;}
#${ctx.LIVE_ROOM_CARD_ID}[data-advice="low-confidence"],#${ctx.LIVE_ROOM_CARD_ID}[data-advice="death-dominated"],#${ctx.LIVE_ROOM_CARD_ID}[data-advice="dryad"],#${ctx.LIVE_ROOM_CARD_ID}[data-advice="stale"],#${ctx.LIVE_ROOM_CARD_ID}[data-advice="mismatch"]{border-color:#3f4565;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__head{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px 6px;margin-bottom:4px;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__title{font-size:12px;font-weight:650;color:#edf0fa;min-width:0;overflow-wrap:anywhere;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__pill{flex:0 1 auto;max-width:100%;padding:1px 6px;border-radius:4px;font-size:11px;font-weight:600;background:rgba(145,223,203,.14);color:#91dfcb;white-space:normal;overflow-wrap:anywhere;}
#${ctx.LIVE_ROOM_CARD_ID}[data-advice="restart"] .mwi-labyrinth-calc-live-card__pill{background:rgba(233,196,135,.2);color:#e9c487;}
#${ctx.LIVE_ROOM_CARD_ID}[data-advice="warmup"] .mwi-labyrinth-calc-live-card__pill,#${ctx.LIVE_ROOM_CARD_ID}[data-advice="unavailable"] .mwi-labyrinth-calc-live-card__pill,#${ctx.LIVE_ROOM_CARD_ID}[data-advice="low-confidence"] .mwi-labyrinth-calc-live-card__pill,#${ctx.LIVE_ROOM_CARD_ID}[data-advice="death-dominated"] .mwi-labyrinth-calc-live-card__pill,#${ctx.LIVE_ROOM_CARD_ID}[data-advice="dryad"] .mwi-labyrinth-calc-live-card__pill,#${ctx.LIVE_ROOM_CARD_ID}[data-advice="stale"] .mwi-labyrinth-calc-live-card__pill,#${ctx.LIVE_ROOM_CARD_ID}[data-advice="mismatch"] .mwi-labyrinth-calc-live-card__pill{background:#24283f;color:#b7bfd4;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__metrics{display:flex;flex-wrap:wrap;align-items:baseline;justify-content:space-between;gap:4px 6px;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__chance{font-size:15px;font-weight:700;color:#91dfcb;}
#${ctx.LIVE_ROOM_CARD_ID}[data-advice="restart"] .mwi-labyrinth-calc-live-card__chance{color:#e9c487;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__fresh{font-size:11px;color:#9da6be;white-space:nowrap;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__eta{font-size:11px;color:#9da6be;margin-top:2px;overflow-wrap:anywhere;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__reason{font-size:11px;color:#b7bfd4;margin-top:2px;overflow-wrap:anywhere;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__actions{margin:0 0 7px;padding:0 0 7px;border-bottom:1px solid #262a40;display:flex;flex-direction:column;gap:5px;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__actions[hidden]{display:none;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__action-row{display:flex;align-items:center;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__restart-btn{width:100%;min-width:0;min-height:28px;height:28px;padding:0 10px;border-radius:6px;border:1px solid #383d5d;background:#24283f;color:#edf0fa;font:600 12px/1 inherit;cursor:pointer;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;transition:background-color .15s ease,border-color .15s ease;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__restart-btn:hover:not(:disabled){background:#34394f;border-color:#555e82;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__restart-btn[data-emphasis="primary"]{border-color:rgba(233,196,135,.6);background:rgba(233,196,135,.18);color:#f4d69c;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__restart-btn[data-emphasis="primary"]:hover:not(:disabled){background:rgba(233,196,135,.26);border-color:rgba(233,196,135,.8);}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__restart-btn:disabled{opacity:.6;cursor:not-allowed;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__action-meta{display:flex;align-items:center;justify-content:space-between;gap:6px;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__cancel-btn{flex:0 0 auto;margin-left:auto;min-height:20px;height:20px;padding:0 7px;border-radius:4px;border:1px solid #383d5d;background:#24283f;color:#b7bfd4;font:500 11px/1 inherit;cursor:pointer;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__cancel-btn:hover{background:#34394f;color:#edf0fa;border-color:#555e82;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__action-hint{flex:1 1 auto;min-width:0;font-size:11px;color:#b7bfd4;line-height:1.35;overflow-wrap:anywhere;}
#${ctx.LIVE_ROOM_CARD_ID} .mwi-labyrinth-calc-live-card__action-hint[data-warn="true"]{color:#e9c487;}
#${ctx.LIVE_ROOM_CARD_ID} [hidden]{display:none!important;}
[id^="mwi-labyrinth-calc-"] :focus-visible{outline:2px solid #9bdfe9;outline-offset:2px;}
.${ctx.PREVIEW_TOOLTIP_CLASS},.${ctx.ROOM_LOG_FLOAT_CLASS},.${ctx.ROOM_DISTRIBUTION_FLOAT_CLASS}{max-width:calc(100vw - 24px);max-height:75vh;overflow:auto;box-sizing:border-box;}
@media(max-width:700px){.mwi-labyrinth-calc-clear-rate-preview{font-size:12px;}}
@media(prefers-reduced-motion:reduce){[id^="mwi-labyrinth-calc-"] *{transition:none!important;}}
`;
      document.head.append(el);
    };
    // The reference disables distribution on touch devices. Its bounded panel now works there too.
    ctx.isRoomDistributionUnsupportedDevice = () => false;
  };
})(globalThis);
