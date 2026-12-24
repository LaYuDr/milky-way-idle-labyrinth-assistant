// Passive WebSocket combat state tracker for mid-fight WASM labyrinth continuation.
// Strictly read-only: observes new_battle, battle_updated, battle_consumable_ability_updated,
// and React state without sending requests or mutating game objects.
(function (root) {
  "use strict";

  const ROOM_DURATION_SECONDS = 120;
  const DOT_TICK_MS = 3000;
  const REGEN_TICK_SECONDS = 10;
  const PASSIVE_STACK_MS = 15000;
  const MAX_PASSIVE_STACKS = 5;
  const DEFAULT_CC_MS = { stun: 3000, blind: 6000, silence: 6000 };
  const SPECIAL_TALISMAN_MODIFIER_GROUP_HRID = "/talisman_modifier_groups/special";
  const PASSIVE_KEYS = ["fury", "curse", "weaken", "abilityHaste"];

  const finiteNum = (v, fb = NaN) => {
    const n = Number(v);
    return Number.isFinite(n) ? n : fb;
  };
  const parseTsMs = (raw) =>
    typeof raw === "number"
      ? Number.isFinite(raw)
        ? raw
        : NaN
      : typeof raw === "string" && raw
        ? Date.parse(raw)
        : NaN;

  function createUnitTracker() {
    return {
      initialized: false,
      currentHp: NaN,
      maxHp: NaN,
      currentMp: NaN,
      maxMp: NaN,
      isStunned: false,
      isBlinded: false,
      isSilenced: false,
      stunExpireMs: 0,
      blindExpireMs: 0,
      silenceExpireMs: 0,
      atkCounter: NaN,
      dmgCounter: NaN,
      critCounter: NaN,
      isAutoAtk: false,
      abilityHrid: "",
      intervalNs: 0,
      actionStartMs: NaN,
      actionDurationMs: 0,
      cooldowns: new Map(),
      buffs: new Map(),
      furyStacks: 0,
      furyExpireMs: 0,
      curseStacks: 0,
      curseExpireMs: 0,
      weakenStacks: 0,
      weakenExpireMs: 0
    };
  }

  function getSlottedTalismans(playerDto) {
    if (Array.isArray(playerDto?.slottedTalismans)) return playerDto.slottedTalismans;
    if (Array.isArray(playerDto?.talismans?.slots)) return playerDto.talismans.slots;
    return [];
  }

  function computeCombatTalismanStats(slottedTalismans, talismanSlots, talismanPower, modifierMap) {
    const slotCap = Math.max(0, Math.floor(finiteNum(talismanSlots, 0)));
    const power = finiteNum(talismanPower, 0);
    if (slotCap <= 0 || !Array.isArray(slottedTalismans) || !slottedTalismans.length || !modifierMap) {
      return {};
    }
    const activeTalismans = slottedTalismans.filter(
      (t) =>
        t &&
        Number(t.slotIndex) >= 1 &&
        Number(t.slotIndex) <= slotCap &&
        (t.talismanTypeHrid || "/talisman_types/combat") === "/talisman_types/combat"
    );

    const activePositions = new Set();
    const bestSpecialPositions = new Map();
    activeTalismans.forEach((talisman, listIndex) => {
      const seenHrids = new Set();
      (Array.isArray(talisman.modifiers) ? talisman.modifiers : []).forEach((modifier, modifierIndex) => {
        if (!modifier?.hrid || seenHrids.has(modifier.hrid)) return;
        seenHrids.add(modifier.hrid);
        const positionKey = `${listIndex}:${modifierIndex}`;
        const detail = modifierMap[modifier.hrid];
        if (!detail || detail.groupHrid !== SPECIAL_TALISMAN_MODIFIER_GROUP_HRID) {
          activePositions.add(positionKey);
          return;
        }
        const grade = finiteNum(modifier.grade, 1);
        const best = bestSpecialPositions.get(modifier.hrid);
        if (!best || grade > best.grade) {
          bestSpecialPositions.set(modifier.hrid, { positionKey, grade });
        }
      });
    });
    for (const best of bestSpecialPositions.values()) {
      activePositions.add(best.positionKey);
    }

    const stats = {};
    activeTalismans.forEach((talisman, listIndex) => {
      const tType = talisman.talismanTypeHrid || "/talisman_types/combat";
      (Array.isArray(talisman.modifiers) ? talisman.modifiers : []).forEach((modifier, modifierIndex) => {
        if (!activePositions.has(`${listIndex}:${modifierIndex}`)) return;
        const detail = modifierMap[modifier.hrid];
        if (!detail || detail.talismanTypeHrid !== tType) return;
        if (detail.targetHrid !== "/talisman_modifier_targets/combat_stat") return;
        const gradeValues = Array.isArray(detail.gradeValues) ? detail.gradeValues : [];
        if (!gradeValues.length) return;
        const grade = Math.min(Math.max(Math.floor(finiteNum(modifier.grade, 1)), 1), gradeValues.length);
        const value = finiteNum(gradeValues[grade - 1], 0) * (1 + power);
        for (const key of Array.isArray(detail.keys) ? detail.keys : []) {
          if (!key) continue;
          const stat = key.charAt(0).toLowerCase() + key.slice(1);
          stats[stat] = (stats[stat] || 0) + value;
        }
      });
    });
    return stats;
  }

  function extractPlayerPassives(playerDto, initClientData) {
    const out = { fury: 0, curse: 0, weaken: 0, abilityHaste: 0 };
    const eq = playerDto?.equipment;
    const items = initClientData?.itemDetailMap;
    const enhTable = initClientData?.enhancementLevelTotalBonusMultiplierTable || [];
    if (!eq || !items) return out;
    let talismanSlots = 0;
    let talismanPower = 0;
    for (const entry of Object.values(eq)) {
      const detail = items[String(entry?.hrid || entry?.itemHrid || "")]?.equipmentDetail;
      const cs = detail?.combatStats;
      if (!cs) continue;
      const mult = Number(enhTable[Math.max(0, Math.min(20, Math.floor(finiteNum(entry.enhancementLevel, 0))))] || 0);
      const bonus = detail.combatEnhancementBonuses || {};
      for (const k of PASSIVE_KEYS) {
        if (cs[k]) out[k] += Number(cs[k]) + mult * Number(bonus[k] || 0);
      }
      if (cs.talismanSlots) talismanSlots += Number(cs.talismanSlots) + mult * Number(bonus.talismanSlots || 0);
      if (cs.talismanPower || bonus.talismanPower) {
        talismanPower += Number(cs.talismanPower || 0) + mult * Number(bonus.talismanPower || 0);
      }
    }
    const slottedTalismans = getSlottedTalismans(playerDto);
    const modifierMap = initClientData?.talismanModifierDetailMap || initClientData?.talismanModifierDetailDict;
    if (slottedTalismans.length && talismanSlots > 0 && modifierMap) {
      const talismanStats = computeCombatTalismanStats(slottedTalismans, talismanSlots, talismanPower, modifierMap);
      for (const k of PASSIVE_KEYS) {
        if (talismanStats[k]) out[k] += Number(talismanStats[k]);
      }
    }
    return out;
  }

  function resolveAbilityLevel(isPlayer, hrid, playerDto, monsterDetail, roomLevel, unitAbilities) {
    if (isPlayer) {
      const hit =
        (Array.isArray(unitAbilities) && unitAbilities.find((a) => (a?.abilityHrid || a?.hrid) === hrid)) ||
        (Array.isArray(playerDto?.abilities) && playerDto.abilities.find((a) => (a?.hrid || a?.abilityHrid) === hrid));
      return hit && Number.isFinite(Number(hit.level)) ? Math.max(1, Number(hit.level)) : 1;
    }
    const monAb = monsterDetail?.abilities?.find((a) => a && !(a.minDifficultyTier > 0) && a.abilityHrid === hrid);
    return monAb
      ? Math.max(1, Math.floor(finiteNum(monAb.level, 1) * (Math.max(1, finiteNum(roomLevel, 100)) / 100)))
      : 1;
  }

  function scaleBuffForAbility(rawBuff, level, abDef, isPlayer, playerDto, monsterDetail, roomLevel) {
    let ratioBoost = Number(rawBuff.ratioBoost || 0) + (level - 1) * Number(rawBuff.ratioBoostLevelBonus || 0);
    let flatBoost = Number(rawBuff.flatBoost || 0) + (level - 1) * Number(rawBuff.flatBoostLevelBonus || 0);
    if (abDef?.isSpecialAbility && rawBuff.multiplierForSkillHrid && Number(rawBuff.multiplierPerSkillLevel) > 0) {
      const sk = String(rawBuff.multiplierForSkillHrid).split("/")[2] || "";
      const field = sk ? `${sk}Level` : "";
      const skillLv = !field
        ? 1
        : isPlayer
          ? finiteNum(playerDto?.[field], finiteNum(playerDto?.levels?.[sk], 1))
          : finiteNum(monsterDetail?.combatDetails?.[field], 1) * (Math.max(1, finiteNum(roomLevel, 100)) / 100);
      const mult = 1 + skillLv * Number(rawBuff.multiplierPerSkillLevel);
      ratioBoost *= mult;
      flatBoost *= mult;
    }
    return {
      uniqueHrid: String(rawBuff.uniqueHrid || ""),
      typeHrid: String(rawBuff.typeHrid || ""),
      ratioBoost,
      flatBoost,
      durationMs: Math.max(0, Number(rawBuff.duration || 0) / 1e6)
    };
  }

  function hasDamageEffect(abDef) {
    return !abDef?.abilityEffects || abDef.abilityEffects.some((e) => e?.effectType === "/ability_effect_types/damage");
  }

  function extractUnitFields(src, isDelta) {
    if (!src || typeof src !== "object") return null;
    if (isDelta) {
      return {
        cHP: finiteNum(src.cHP),
        mHP: finiteNum(src.mHP),
        cMP: finiteNum(src.cMP),
        mMP: finiteNum(src.mMP),
        isStunned: Boolean(src.isStunned),
        isBlinded: Boolean(src.isBlinded),
        isSilenced: Boolean(src.isSilenced),
        atkCounter: finiteNum(src.atkCounter),
        isAutoAtk: Boolean(src.isAutoAtk),
        abilityHrid: String(src.abilityHrid || ""),
        int: finiteNum(src.int, 0),
        dmgCounter: finiteNum(src.dmgCounter),
        critCounter: finiteNum(src.critCounter)
      };
    }
    const cd = src.combatDetails || {};
    return {
      cHP: finiteNum(src.currentHitpoints ?? cd.currentHitpoints),
      mHP: finiteNum(src.maxHitpoints ?? cd.maxHitpoints),
      cMP: finiteNum(src.currentManapoints ?? cd.currentManapoints),
      mMP: finiteNum(src.maxManapoints ?? cd.maxManapoints),
      isStunned: Boolean(src.isStunned),
      isBlinded: Boolean(src.isBlinded),
      isSilenced: Boolean(src.isSilenced),
      atkCounter: finiteNum(src.attackAttemptCounter),
      isAutoAtk: Boolean(src.isPreparingAutoAttack),
      abilityHrid: String(src.preparingAbilityHrid || ""),
      int: finiteNum(src.attackOrCastInterval, 0),
      dmgCounter: finiteNum(src.damageSplatCounter),
      critCounter: finiteNum(src.criticalDamageSplatCounter)
    };
  }

  function createTracker() {
    const tracker = {
      battleId: "",
      roomKey: "",
      monsterHrid: "",
      roomLevel: 0,
      playerIndex: "0",
      monsterIndex: "0",
      combatStartTimeIso: "",
      battleStartLocalMs: NaN,
      clockOffsetMs: null,
      wsAnchored: false,
      trackingCompleteness: "partial",
      lastPacketLocalMs: NaN,
      player: createUnitTracker(),
      monster: createUnitTracker(),
      playerAbilitiesSnapshot: [],
      dots: [],
      passives: { fury: 0, curse: 0, weaken: 0, abilityHaste: 0 },
      passivesKey: ""
    };

    function resetBattle(nextBattleId = "") {
      tracker.battleId = String(nextBattleId || "");
      tracker.roomKey = "";
      tracker.monsterHrid = "";
      tracker.roomLevel = 0;
      tracker.playerIndex = "0";
      tracker.monsterIndex = "0";
      tracker.combatStartTimeIso = "";
      tracker.battleStartLocalMs = NaN;
      tracker.wsAnchored = false;
      tracker.trackingCompleteness = "partial";
      tracker.lastPacketLocalMs = NaN;
      tracker.player = createUnitTracker();
      tracker.monster = createUnitTracker();
      tracker.playerAbilitiesSnapshot = [];
      tracker.dots = [];
    }

    function updatePassives(playerDto, initClientData) {
      if (!playerDto || !initClientData) return;
      const eqKey = Object.entries(playerDto.equipment || {})
        .map(([k, v]) => `${k}:${v?.hrid || v?.itemHrid || ""}+${v?.enhancementLevel || 0}`)
        .sort()
        .join(",");
      const talismanKey = getSlottedTalismans(playerDto)
        .map((t) => {
          const mods = (Array.isArray(t?.modifiers) ? t.modifiers : [])
            .map((m) => `${m?.hrid || ""}@${m?.grade ?? 1}`)
            .join(";");
          return `${t?.slotIndex ?? 0}:${t?.talismanTypeHrid || ""}:${mods}`;
        })
        .sort()
        .join(",");
      const key = `${playerDto.hrid || ""}|${eqKey}|${talismanKey}`;
      if (key === tracker.passivesKey) return;
      tracker.passivesKey = key;
      tracker.passives = extractPlayerPassives(playerDto, initClientData);
    }

    function recordPlayerAvailableTime(ability, nowMs, initClientData) {
      if (!ability?.abilityHrid) return;
      const hrid = String(ability.abilityHrid);
      const availServerMs = parseTsMs(ability.availableTime);
      if (!Number.isFinite(availServerMs)) return;
      const abDef = initClientData?.abilityDetailMap?.[hrid];
      const maxCdMs = abDef?.cooldownDuration > 0 ? abDef.cooldownDuration / 1e6 + 1000 : Infinity;
      const expireLocalMs = Math.min(
        nowMs + maxCdMs,
        availServerMs + (Number.isFinite(tracker.clockOffsetMs) ? tracker.clockOffsetMs : 0)
      );
      tracker.player.cooldowns.set(hrid, { expireMs: Math.max(nowMs, expireLocalMs), exact: true, updatedAtMs: nowMs });
    }

    function applyAbilityCompletion(isPlayerCaster, abilityHrid, nowMs, oppFields, prevOppHp, context) {
      const initClientData = context?.initClientData;
      const abDef = initClientData?.abilityDetailMap?.[abilityHrid];
      if (!abDef) return { ccDurations: null, isDamage: true };
      const caster = isPlayerCaster ? tracker.player : tracker.monster;
      const target = isPlayerCaster ? tracker.monster : tracker.player;
      const monsterDetail = initClientData?.combatMonsterDetailMap?.[tracker.monsterHrid] || null;
      const roomLevel = Math.max(1, finiteNum(context?.roomLevel ?? tracker.roomLevel, 100));
      const level = resolveAbilityLevel(
        isPlayerCaster,
        abilityHrid,
        context?.playerDto,
        monsterDetail,
        roomLevel,
        tracker.playerAbilitiesSnapshot
      );

      const rawCdMs = Number(abDef.cooldownDuration || 0) / 1e6;
      if (rawCdMs > 0) {
        if (!isPlayerCaster) {
          caster.cooldowns.set(abilityHrid, { expireMs: nowMs + rawCdMs, exact: true, updatedAtMs: nowMs });
        } else {
          const cur = caster.cooldowns.get(abilityHrid);
          if (!cur || !cur.exact || nowMs - (cur.updatedAtMs || 0) > 250) {
            const haste = Math.max(0, tracker.passives.abilityHaste || 0);
            caster.cooldowns.set(abilityHrid, {
              expireMs: nowMs + (haste > 0 ? (rawCdMs * 100) / (100 + haste) : rawCdMs),
              exact: false,
              updatedAtMs: nowMs
            });
          }
        }
      }

      const oppDmgDelta =
        oppFields && Number.isFinite(oppFields.dmgCounter) && Number.isFinite(target.dmgCounter)
          ? oppFields.dmgCounter - target.dmgCounter
          : 0;
      const oppHpDrop =
        oppFields && Number.isFinite(oppFields.cHP) && Number.isFinite(prevOppHp)
          ? Math.max(0, prevOppHp - oppFields.cHP)
          : 0;
      const opponentHit = oppDmgDelta > 0 || oppHpDrop > 0;
      const ccDurations = { stun: 0, blind: 0, silence: 0 };
      let isDamage = false;
      const pushBuffs = (dest, rawList) => {
        for (const rawBuff of rawList || []) {
          const s = scaleBuffForAbility(
            rawBuff,
            level,
            abDef,
            isPlayerCaster,
            context?.playerDto,
            monsterDetail,
            roomLevel
          );
          if (s.uniqueHrid && s.typeHrid && s.durationMs > 0) {
            dest.buffs.set(s.uniqueHrid, {
              uniqueHrid: s.uniqueHrid,
              typeHrid: s.typeHrid,
              ratioBoost: s.ratioBoost,
              flatBoost: s.flatBoost,
              expireMs: nowMs + s.durationMs
            });
          }
        }
      };

      for (const eff of abDef.abilityEffects || []) {
        if (!eff) continue;
        if (eff.effectType === "/ability_effect_types/buff") {
          pushBuffs(caster, eff.buffs);
        } else if (eff.effectType === "/ability_effect_types/damage") {
          isDamage = true;
          if (eff.stunChance > 0 && eff.stunDuration > 0) ccDurations.stun = eff.stunDuration / 1e6;
          if (eff.blindChance > 0 && eff.blindDuration > 0) ccDurations.blind = eff.blindDuration / 1e6;
          if (eff.silenceChance > 0 && eff.silenceDuration > 0) ccDurations.silence = eff.silenceDuration / 1e6;
          if (opponentHit) {
            pushBuffs(target, eff.buffs);
            const dotRatio = Number(eff.damageOverTimeRatio || 0);
            const dotDurMs = Number(eff.damageOverTimeDuration || 0) / 1e6;
            if (dotRatio > 0 && dotDurMs >= DOT_TICK_MS && oppHpDrop > 0) {
              tracker.dots.push({
                sourceIsPlayer: isPlayerCaster,
                targetIsPlayer: !isPlayerCaster,
                nextTickAtMs: nowMs + DOT_TICK_MS,
                totalDamage: oppHpDrop * dotRatio,
                totalTicks: Math.max(1, Math.round(dotDurMs / DOT_TICK_MS)),
                currentTick: 1,
                combatStyleHrid: eff.combatStyleHrid ? String(eff.combatStyleHrid) : null
              });
              if (tracker.dots.length > 24) tracker.dots.shift();
            }
          }
        }
      }
      return { ccDurations, isDamage };
    }

    function detectActionResolution(unit, fields, nowMs) {
      if (!fields || !unit.initialized) return { completedAbility: "", completedAuto: false };
      const atkAdvanced =
        Number.isFinite(fields.atkCounter) && Number.isFinite(unit.atkCounter) && fields.atkCounter > unit.atkCounter;
      const switched = fields.abilityHrid !== unit.abilityHrid || fields.isAutoAtk !== unit.isAutoAtk;
      const interrupted =
        (!unit.isStunned && fields.isStunned) || (unit.abilityHrid && !unit.isSilenced && fields.isSilenced);
      if (unit.abilityHrid && !interrupted) {
        const mpDropped = Number.isFinite(fields.cMP) && Number.isFinite(unit.currentMp) && fields.cMP < unit.currentMp;
        const elapsed = Number.isFinite(unit.actionStartMs) ? nowMs - unit.actionStartMs : Infinity;
        if (
          atkAdvanced ||
          (switched && (mpDropped || !(unit.actionDurationMs > 0) || elapsed >= unit.actionDurationMs * 0.5))
        ) {
          return { completedAbility: unit.abilityHrid, completedAuto: false };
        }
      } else if (atkAdvanced && !unit.abilityHrid) {
        return { completedAbility: "", completedAuto: true };
      }
      return { completedAbility: "", completedAuto: false };
    }

    function applyUnitUpdate(unit, fields, nowMs, ccDurations) {
      if (!fields) return;
      const hadPrev = unit.initialized;
      const atkAdvanced =
        hadPrev &&
        Number.isFinite(fields.atkCounter) &&
        Number.isFinite(unit.atkCounter) &&
        fields.atkCounter > unit.atkCounter;
      const switched = hadPrev && (fields.abilityHrid !== unit.abilityHrid || fields.isAutoAtk !== unit.isAutoAtk);
      const prevStunned = unit.isStunned;
      const prevBlinded = unit.isBlinded;
      const prevSilenced = unit.isSilenced;
      const prevInt = unit.intervalNs;

      if (Number.isFinite(fields.cHP)) unit.currentHp = Math.max(0, fields.cHP);
      if (Number.isFinite(fields.mHP) && fields.mHP > 0) unit.maxHp = fields.mHP;
      if (Number.isFinite(fields.cMP)) unit.currentMp = Math.max(0, fields.cMP);
      if (Number.isFinite(fields.mMP) && fields.mMP > 0) unit.maxMp = fields.mMP;
      if (Number.isFinite(fields.atkCounter)) unit.atkCounter = fields.atkCounter;
      if (Number.isFinite(fields.dmgCounter)) unit.dmgCounter = fields.dmgCounter;
      if (Number.isFinite(fields.critCounter)) unit.critCounter = fields.critCounter;

      unit.isStunned = fields.isStunned;
      unit.isBlinded = fields.isBlinded;
      unit.isSilenced = fields.isSilenced;
      unit.isAutoAtk = fields.isAutoAtk;
      unit.abilityHrid = fields.abilityHrid;
      unit.intervalNs = fields.int > 0 ? fields.int : unit.intervalNs;
      unit.initialized = true;

      if (fields.isStunned) {
        unit.actionStartMs = NaN;
        unit.actionDurationMs = 0;
      } else if (
        !hadPrev ||
        atkAdvanced ||
        switched ||
        (prevStunned && !fields.isStunned) ||
        !Number.isFinite(unit.actionStartMs) ||
        (fields.int > 0 && fields.int !== prevInt)
      ) {
        unit.actionDurationMs = fields.int > 0 ? fields.int / 1e6 : 0;
        unit.actionStartMs =
          !hadPrev && tracker.trackingCompleteness === "partial" && unit.actionDurationMs > 0
            ? nowMs - unit.actionDurationMs * 0.5
            : nowMs;
      }

      for (const [flag, expKey, wasOn, candDur, defDur] of [
        ["isStunned", "stunExpireMs", prevStunned, ccDurations?.stun || 0, DEFAULT_CC_MS.stun],
        ["isBlinded", "blindExpireMs", prevBlinded, ccDurations?.blind || 0, DEFAULT_CC_MS.blind],
        ["isSilenced", "silenceExpireMs", prevSilenced, ccDurations?.silence || 0, DEFAULT_CC_MS.silence]
      ]) {
        if (!unit[flag]) {
          unit[expKey] = 0;
        } else {
          const dur = candDur > 0 ? candDur : defDur;
          if (!hadPrev) unit[expKey] = nowMs + (tracker.trackingCompleteness === "partial" ? dur * 0.5 : dur);
          else if (!wasOn || candDur > 0) unit[expKey] = nowMs + dur;
          else if (unit[expKey] <= nowMs) unit[expKey] = nowMs + 500;
        }
      }
    }

    function syncUnitVitals(unit, rawUnit, nowMs) {
      const f = extractUnitFields(rawUnit, false);
      if (!f) return;
      if (!unit.initialized) {
        applyUnitUpdate(unit, f, nowMs, null);
        return;
      }
      if (Number.isFinite(f.cHP)) unit.currentHp = Math.max(0, f.cHP);
      if (Number.isFinite(f.mHP) && f.mHP > 0) unit.maxHp = f.mHP;
      if (Number.isFinite(f.cMP)) unit.currentMp = Math.max(0, f.cMP);
      if (Number.isFinite(f.mMP) && f.mMP > 0) unit.maxMp = f.mMP;
      unit.isStunned = f.isStunned;
      unit.isBlinded = f.isBlinded;
      unit.isSilenced = f.isSilenced;
      if (!f.isStunned) unit.stunExpireMs = 0;
      if (!f.isBlinded) unit.blindExpireMs = 0;
      if (!f.isSilenced) unit.silenceExpireMs = 0;
    }

    function observePacket(msg, nowMs = Date.now(), context = null) {
      if (!msg || typeof msg !== "object") return;
      const now = finiteNum(nowMs, Date.now());
      const packetBattleId = msg.battleId !== null && msg.battleId !== undefined ? String(msg.battleId) : "";
      if (context?.playerDto && context?.initClientData) updatePassives(context.playerDto, context.initClientData);

      if (msg.type === "new_battle") {
        resetBattle(packetBattleId);
        tracker.combatStartTimeIso = String(msg.combatStartTime || "");
        const serverStartMs = parseTsMs(tracker.combatStartTimeIso);
        if (Number.isFinite(serverStartMs)) tracker.clockOffsetMs = now - serverStartMs;
        tracker.battleStartLocalMs = now;
        tracker.wsAnchored = true;
        tracker.trackingCompleteness = "full";
        tracker.lastPacketLocalMs = now;
        if (context?.roomKey) tracker.roomKey = String(context.roomKey);
        if (context?.roomLevel > 0) tracker.roomLevel = Math.floor(context.roomLevel);

        const players = Array.isArray(msg.players) ? msg.players : [];
        const pIdx =
          context?.characterId != null
            ? Math.max(
                0,
                players.findIndex((p) => p?.character?.id === context.characterId)
              )
            : 0;
        tracker.playerIndex = String(pIdx);
        const pUnit = players[pIdx] || null;
        if (pUnit) {
          applyUnitUpdate(tracker.player, extractUnitFields(pUnit, false), now, null);
          if (Array.isArray(pUnit.combatAbilities)) {
            tracker.playerAbilitiesSnapshot = pUnit.combatAbilities.slice();
            for (const ab of pUnit.combatAbilities) recordPlayerAvailableTime(ab, now, context?.initClientData);
          }
        }
        const mUnit = Array.isArray(msg.monsters) ? msg.monsters[0] || null : null;
        if (mUnit) {
          tracker.monsterHrid = String(mUnit.combatMonsterHrid || mUnit.monsterHrid || mUnit.hrid || "");
          applyUnitUpdate(tracker.monster, extractUnitFields(mUnit, false), now, null);
        }
        return;
      }

      if (msg.type === "battle_consumable_ability_updated") {
        if (packetBattleId && tracker.battleId && packetBattleId !== tracker.battleId) return;
        tracker.lastPacketLocalMs = now;
        if (msg.ability?.abilityHrid) recordPlayerAvailableTime(msg.ability, now, context?.initClientData);
        return;
      }

      if (msg.type === "battle_updated") {
        if (packetBattleId) {
          if (tracker.battleId && packetBattleId !== tracker.battleId) resetBattle(packetBattleId);
          else if (!tracker.battleId) tracker.battleId = packetBattleId;
        }
        tracker.lastPacketLocalMs = now;
        const pFields = extractUnitFields(
          msg.pMap ? (msg.pMap[tracker.playerIndex] ?? Object.values(msg.pMap)[0]) : null,
          true
        );
        const mFields = extractUnitFields(
          msg.mMap ? (msg.mMap[tracker.monsterIndex] ?? Object.values(msg.mMap)[0]) : null,
          true
        );

        const prevPlayerHp = tracker.player.currentHp;
        const prevMonsterHp = tracker.monster.currentHp;
        const prevPlayerDmg = tracker.player.dmgCounter;
        const prevMonsterDmg = tracker.monster.dmgCounter;

        const pAct = detectActionResolution(tracker.player, pFields, now);
        const mAct = detectActionResolution(tracker.monster, mFields, now);
        const pRes = pAct.completedAbility
          ? applyAbilityCompletion(true, pAct.completedAbility, now, mFields, prevMonsterHp, context)
          : null;
        const mRes = mAct.completedAbility
          ? applyAbilityCompletion(false, mAct.completedAbility, now, pFields, prevPlayerHp, context)
          : null;

        const monsterHit = Boolean(
          mFields &&
          ((Number.isFinite(mFields.dmgCounter) &&
            Number.isFinite(prevMonsterDmg) &&
            mFields.dmgCounter > prevMonsterDmg) ||
            (Number.isFinite(mFields.cHP) && Number.isFinite(prevMonsterHp) && mFields.cHP < prevMonsterHp))
        );
        const playerHit = Boolean(
          pFields &&
          ((Number.isFinite(pFields.dmgCounter) &&
            Number.isFinite(prevPlayerDmg) &&
            pFields.dmgCounter > prevPlayerDmg) ||
            (Number.isFinite(pFields.cHP) && Number.isFinite(prevPlayerHp) && pFields.cHP < prevPlayerHp))
        );

        if (pAct.completedAuto || pRes?.isDamage) {
          if (tracker.passives.curse > 0 && monsterHit) {
            if (tracker.monster.curseExpireMs <= now) tracker.monster.curseStacks = 0;
            tracker.monster.curseStacks = Math.min(MAX_PASSIVE_STACKS, tracker.monster.curseStacks + 1);
            tracker.monster.curseExpireMs = now + PASSIVE_STACK_MS;
          }
          if (tracker.passives.fury > 0) {
            if (tracker.player.furyExpireMs <= now) tracker.player.furyStacks = 0;
            tracker.player.furyStacks = monsterHit
              ? Math.min(MAX_PASSIVE_STACKS, tracker.player.furyStacks + 1)
              : tracker.player.furyStacks / 2;
            tracker.player.furyExpireMs = tracker.player.furyStacks > 0 ? now + PASSIVE_STACK_MS : 0;
          }
        }
        if ((mAct.completedAuto || mRes?.isDamage) && tracker.passives.weaken > 0 && playerHit) {
          if (tracker.monster.weakenExpireMs <= now) tracker.monster.weakenStacks = 0;
          tracker.monster.weakenStacks = Math.min(MAX_PASSIVE_STACKS, tracker.monster.weakenStacks + 1);
          tracker.monster.weakenExpireMs = now + PASSIVE_STACK_MS;
        }

        if (pFields) applyUnitUpdate(tracker.player, pFields, now, mRes?.ccDurations || null);
        if (mFields) applyUnitUpdate(tracker.monster, mFields, now, pRes?.ccDurations || null);
      }
    }

    function syncFromGameState(state, nowMs = Date.now(), context = null) {
      if (!state || typeof state !== "object") return;
      const now = finiteNum(nowMs, Date.now());
      const stateBattleId = state.battleId !== null && state.battleId !== undefined ? String(state.battleId) : "";
      if (stateBattleId && tracker.battleId && stateBattleId !== tracker.battleId) resetBattle(stateBattleId);
      else if (stateBattleId && !tracker.battleId) tracker.battleId = stateBattleId;
      if (context?.roomKey) tracker.roomKey = String(context.roomKey);
      if (context?.roomLevel > 0) tracker.roomLevel = Math.floor(context.roomLevel);
      if (context?.monsterHrid && !tracker.monsterHrid) tracker.monsterHrid = String(context.monsterHrid);
      if (context?.playerDto && context?.initClientData) updatePassives(context.playerDto, context.initClientData);

      const startIso = String(state.combatStartTime || "");
      if (startIso) {
        if (!tracker.wsAnchored && tracker.combatStartTimeIso && tracker.combatStartTimeIso !== startIso)
          resetBattle(stateBattleId);
        tracker.combatStartTimeIso = startIso;
        if (!tracker.wsAnchored) {
          const parsed = parseTsMs(startIso);
          if (Number.isFinite(parsed))
            tracker.battleStartLocalMs = parsed + (Number.isFinite(tracker.clockOffsetMs) ? tracker.clockOffsetMs : 0);
        }
      }

      const players = Array.isArray(state.battlePlayers) ? state.battlePlayers : [];
      const playerUnit =
        state.combatUnitInBattle ||
        (state.character?.id != null ? players.find((p) => p?.character?.id === state.character.id) : null) ||
        players[0] ||
        null;
      if (playerUnit) {
        syncUnitVitals(tracker.player, playerUnit, now);
        if (Array.isArray(playerUnit.combatAbilities) && playerUnit.combatAbilities.length) {
          tracker.playerAbilitiesSnapshot = playerUnit.combatAbilities.slice();
          for (const ab of playerUnit.combatAbilities) recordPlayerAvailableTime(ab, now, context?.initClientData);
        }
      }
      const monUnit = Array.isArray(state.labyrinthBattleMonsters) ? state.labyrinthBattleMonsters[0] || null : null;
      if (monUnit) {
        const mh = String(monUnit.combatMonsterHrid || monUnit.monsterHrid || monUnit.hrid || "");
        if (mh) tracker.monsterHrid = mh;
        syncUnitVitals(tracker.monster, monUnit, now);
      }
    }

    function serializeUnit(unit, nowMs) {
      const buffs = [];
      for (const [k, b] of unit.buffs.entries()) {
        const remMs = b.expireMs - nowMs;
        if (remMs > 20)
          buffs.push({
            uniqueHrid: b.uniqueHrid,
            typeHrid: b.typeHrid,
            ratioBoost: b.ratioBoost,
            flatBoost: b.flatBoost,
            remainingSeconds: remMs / 1000
          });
        else unit.buffs.delete(k);
      }
      const abilityCooldowns = [];
      for (const [hrid, cd] of unit.cooldowns.entries()) {
        const remMs = cd.expireMs - nowMs;
        if (remMs > 20) abilityCooldowns.push({ abilityHrid: hrid, remainingSeconds: remMs / 1000 });
        else unit.cooldowns.delete(hrid);
      }
      let action = { kind: "auto", abilityHrid: "", remainingSeconds: 0 };
      if (!unit.isStunned && unit.actionDurationMs > 0 && Number.isFinite(unit.actionStartMs)) {
        const remSec = Math.max(0, (unit.actionStartMs + unit.actionDurationMs - nowMs) / 1000);
        if (unit.abilityHrid && !unit.isSilenced)
          action = { kind: "abilityCast", abilityHrid: unit.abilityHrid, remainingSeconds: remSec };
        else if (unit.isAutoAtk && !unit.isBlinded)
          action = { kind: "autoAttack", abilityHrid: "", remainingSeconds: remSec };
      }
      return {
        currentHp: Number.isFinite(unit.currentHp) ? unit.currentHp : null,
        maxHp: Number.isFinite(unit.maxHp) ? unit.maxHp : null,
        currentMp: Number.isFinite(unit.currentMp) ? unit.currentMp : null,
        maxMp: Number.isFinite(unit.maxMp) ? unit.maxMp : null,
        stunRemainingSeconds: unit.isStunned && unit.stunExpireMs > nowMs ? (unit.stunExpireMs - nowMs) / 1000 : 0,
        blindRemainingSeconds: unit.isBlinded && unit.blindExpireMs > nowMs ? (unit.blindExpireMs - nowMs) / 1000 : 0,
        silenceRemainingSeconds:
          unit.isSilenced && unit.silenceExpireMs > nowMs ? (unit.silenceExpireMs - nowMs) / 1000 : 0,
        furyStacks: unit.furyExpireMs > nowMs ? unit.furyStacks : 0,
        furyRemainingSeconds: unit.furyExpireMs > nowMs ? (unit.furyExpireMs - nowMs) / 1000 : 0,
        curseStacks: unit.curseExpireMs > nowMs ? unit.curseStacks : 0,
        curseRemainingSeconds: unit.curseExpireMs > nowMs ? (unit.curseExpireMs - nowMs) / 1000 : 0,
        weakenStacks: unit.weakenExpireMs > nowMs ? unit.weakenStacks : 0,
        weakenRemainingSeconds: unit.weakenExpireMs > nowMs ? (unit.weakenExpireMs - nowMs) / 1000 : 0,
        action,
        abilityCooldowns,
        buffs
      };
    }

    function buildResumeSnapshot(nowMs = Date.now(), overrides = null) {
      const now = finiteNum(nowMs, Date.now());
      const elapsedSeconds = Number.isFinite(overrides?.elapsedSeconds)
        ? Math.max(0, Math.min(ROOM_DURATION_SECONDS, overrides.elapsedSeconds))
        : Number.isFinite(tracker.battleStartLocalMs)
          ? Math.max(0, Math.min(ROOM_DURATION_SECONDS, (now - tracker.battleStartLocalMs) / 1000))
          : 0;
      const activeDots = [];
      const keptDots = [];
      for (const dot of tracker.dots) {
        let nextAt = dot.nextTickAtMs;
        let curTick = dot.currentTick;
        while (nextAt <= now && curTick <= dot.totalTicks) {
          nextAt += DOT_TICK_MS;
          curTick += 1;
        }
        if (curTick <= dot.totalTicks && dot.totalDamage > 0) {
          dot.nextTickAtMs = nextAt;
          dot.currentTick = curTick;
          keptDots.push(dot);
          activeDots.push({
            sourceIsPlayer: dot.sourceIsPlayer,
            targetIsPlayer: dot.targetIsPlayer,
            nextTickRemainingSeconds: Math.max(0, (nextAt - now) / 1000),
            totalDamage: dot.totalDamage,
            totalTicks: dot.totalTicks,
            currentTick: curTick,
            combatStyleHrid: dot.combatStyleHrid
          });
        }
      }
      tracker.dots = keptDots;
      return {
        battleId: tracker.battleId,
        roomKey: tracker.roomKey,
        monsterHrid: tracker.monsterHrid,
        elapsedSeconds,
        remainingSeconds: Math.max(0, ROOM_DURATION_SECONDS - elapsedSeconds),
        nextRegenSeconds: (Math.floor(elapsedSeconds / REGEN_TICK_SECONDS) + 1) * REGEN_TICK_SECONDS,
        trackingCompleteness: tracker.trackingCompleteness,
        wsAnchored: tracker.wsAnchored,
        player: serializeUnit(tracker.player, now),
        monster: serializeUnit(tracker.monster, now),
        dots: activeDots
      };
    }

    return { state: tracker, reset: () => resetBattle(""), observePacket, syncFromGameState, buildResumeSnapshot };
  }

  root.MwiLabyrinthLiveCombatTracker = Object.freeze({ createTracker, extractPlayerPassives, hasDamageEffect });
})(globalThis);
