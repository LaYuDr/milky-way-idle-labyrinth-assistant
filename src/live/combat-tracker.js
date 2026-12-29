// 被动 WebSocket 战斗状态追踪器：
// - 合并原 live-combat-tracker.js 与 live-progress.js 重复维护的 7 项实时战斗状态与血蓝读取；
// - 直接复用 character-snapshot.js 的 computeTalismanStats，消除重复符石属性计算与零调用函数；
// - 仅被动观察 new_battle、battle_updated、battle_consumable_ability_updated 及 React 状态，绝不发送请求或修改游戏对象。

import { ROOM_DURATION_SECONDS } from "../core/config.js";
import { clamp01, finiteNumber } from "../core/utils.js";
import { computeTalismanStats } from "../game/character-snapshot.js";

const DOT_TICK_MS = 3000;
const REGEN_TICK_SECONDS = 10;
const PASSIVE_STACK_MS = 15000;
const MAX_PASSIVE_STACKS = 5;
const DEFAULT_CC_MS = Object.freeze({ stun: 3000, blind: 6000, silence: 6000 });
const PASSIVE_KEYS = Object.freeze(["fury", "curse", "weaken", "abilityHaste"]);

function finiteNum(value, fallback = NaN) {
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function parseTsMs(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : NaN;
  if (typeof raw === "string" && raw) return Date.parse(raw);
  return NaN;
}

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

// 从游戏 React 状态读取当前战斗双方实时血蓝快照（统一单一数据源）
export function readLiveCombatHpSnapshot(state) {
  const monsters = Array.isArray(state?.labyrinthBattleMonsters) ? state.labyrinthBattleMonsters : [];
  if (!monsters.length) return null;
  let monsterCur = 0;
  let monsterMax = 0;
  const monsterHrids = [];
  for (const unit of monsters) {
    if (!unit) continue;
    const hrid = String(unit.combatMonsterHrid || unit.monsterHrid || unit.hrid || "");
    if (hrid && !monsterHrids.includes(hrid)) monsterHrids.push(hrid);
    const rawCur = unit.currentHitpoints ?? unit.combatDetails?.currentHitpoints;
    const rawMax = unit.maxHitpoints ?? unit.combatDetails?.maxHitpoints;
    if (rawCur === null || rawCur === undefined || rawCur === "") return null;
    if (rawMax === null || rawMax === undefined || rawMax === "") return null;
    const cur = Number(rawCur);
    const max = Number(rawMax);
    if (!Number.isFinite(cur) || !Number.isFinite(max) || max <= 0) return null;
    monsterCur += Math.max(0, cur);
    monsterMax += max;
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
    Number.isFinite(playerCur) && Number.isFinite(playerMax) && playerMax > 0 ? clamp01(playerCur / playerMax) : 1;
  const playerMpRatio =
    Number.isFinite(playerCurMp) && Number.isFinite(playerMaxMp) && playerMaxMp > 0
      ? clamp01(playerCurMp / playerMaxMp)
      : null;

  return {
    monsterHrid: monsterHrids[0] || "",
    monsterHrids,
    monsterCurrentHp: monsterCur,
    monsterMaxHp: monsterMax,
    remainingHpRatio: clamp01(monsterCur / monsterMax),
    playerCurrentHp: Number.isFinite(playerCur) ? Math.max(0, playerCur) : null,
    playerMaxHp: Number.isFinite(playerMax) ? Math.max(0, playerMax) : null,
    playerHpRatio,
    playerCurrentMp: Number.isFinite(playerCurMp) ? Math.max(0, playerCurMp) : null,
    playerMaxMp: Number.isFinite(playerMaxMp) ? Math.max(0, playerMaxMp) : null,
    playerMpRatio
  };
}

// 汇总装备与符石的狂暴/诅咒/虚弱/技能急速被动（直接复用 character-snapshot.computeTalismanStats）
export function extractPlayerPassives(playerDto, initClientData) {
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
    const enhLevel = Math.max(0, Math.min(20, Math.floor(finiteNumber(entry.enhancementLevel, 0))));
    const mult = Number(enhTable[enhLevel] || 0);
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
    const { stats: talismanStats } = computeTalismanStats(slottedTalismans, talismanSlots, talismanPower, modifierMap, {
      talismanTypeHrid: "/talisman_types/combat",
      targetHrid: "/talisman_modifier_targets/combat_stat"
    });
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
    ? Math.max(1, Math.floor(finiteNumber(monAb.level, 1) * (Math.max(1, finiteNumber(roomLevel, 100)) / 100)))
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
        ? finiteNumber(playerDto?.[field], finiteNumber(playerDto?.levels?.[sk], 1))
        : finiteNumber(monsterDetail?.combatDetails?.[field], 1) * (Math.max(1, finiteNumber(roomLevel, 100)) / 100);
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

export function createCombatTracker() {
  const tracker = {
    battleId: "",
    lastWsBattleId: "",
    roomKey: "",
    monsterHrid: "",
    roomMonsterHrid: "",
    roomLevel: 0,
    playerIndex: "0",
    monsterIndex: "0",
    combatStartTimeIso: "",
    battleStartLocalMs: NaN,
    clockOffsetMs: null,
    wsAnchored: false,
    trackingCompleteness: "partial",
    lastPacketLocalMs: NaN,
    lastHpKey: "",
    player: createUnitTracker(),
    monster: createUnitTracker(),
    playerAbilitiesSnapshot: [],
    dots: [],
    passives: { fury: 0, curse: 0, weaken: 0, abilityHaste: 0 },
    passivesKey: ""
  };
  let lastPlayerDtoRef = null;
  let lastPassivesInitRef = null;
  let lastPlayerEquipmentRef = null;
  let lastPlayerTalismansRef = null;
  let lastPlayerHrid = "";

  function resetBattle(nextBattleId = "", options = {}) {
    tracker.battleId = String(nextBattleId || "");
    if (options.clearWsBattleId) tracker.lastWsBattleId = "";
    if (options.clearClockOffset) tracker.clockOffsetMs = null;
    tracker.roomKey = "";
    tracker.monsterHrid = "";
    tracker.roomMonsterHrid = "";
    tracker.roomLevel = 0;
    tracker.playerIndex = "0";
    tracker.monsterIndex = "0";
    tracker.combatStartTimeIso = "";
    tracker.battleStartLocalMs = NaN;
    tracker.wsAnchored = false;
    tracker.trackingCompleteness = "partial";
    tracker.lastPacketLocalMs = NaN;
    tracker.lastHpKey = "";
    tracker.player = createUnitTracker();
    tracker.monster = createUnitTracker();
    tracker.playerAbilitiesSnapshot = [];
    tracker.dots = [];
  }

  function updatePassives(playerDto, initClientData) {
    if (!playerDto || !initClientData) return;
    const talismansRef = playerDto.slottedTalismans ?? playerDto.talismans?.slots ?? null;
    const hrid = playerDto.hrid || "";
    if (
      playerDto === lastPlayerDtoRef &&
      initClientData === lastPassivesInitRef &&
      playerDto.equipment === lastPlayerEquipmentRef &&
      talismansRef === lastPlayerTalismansRef &&
      hrid === lastPlayerHrid
    ) {
      return;
    }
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
    const key = `${hrid}|${eqKey}|${talismanKey}`;
    lastPlayerDtoRef = playerDto;
    lastPassivesInitRef = initClientData;
    lastPlayerEquipmentRef = playerDto.equipment;
    lastPlayerTalismansRef = talismansRef;
    lastPlayerHrid = hrid;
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
    const offset = Number.isFinite(tracker.clockOffsetMs) ? tracker.clockOffsetMs : 0;
    const expireLocalMs = Math.min(nowMs + maxCdMs, availServerMs + offset);
    tracker.player.cooldowns.set(hrid, {
      expireMs: Math.max(nowMs, expireLocalMs),
      exact: true,
      updatedAtMs: nowMs
    });
  }

  function applyAbilityCompletion(isPlayerCaster, abilityHrid, nowMs, oppFields, prevOppHp, context) {
    const initClientData = context?.initClientData;
    const abDef = initClientData?.abilityDetailMap?.[abilityHrid];
    if (!abDef) return { ccDurations: null, isDamage: true };
    const caster = isPlayerCaster ? tracker.player : tracker.monster;
    const target = isPlayerCaster ? tracker.monster : tracker.player;
    const monsterDetail = initClientData?.combatMonsterDetailMap?.[tracker.monsterHrid] || null;
    const roomLevel = Math.max(1, finiteNumber(context?.roomLevel ?? tracker.roomLevel, 100));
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
        if (rawBuff?.isPerDamageDealt && !(oppHpDrop > 0)) continue;
        const s = scaleBuffForAbility(
          rawBuff,
          level,
          abDef,
          isPlayerCaster,
          context?.playerDto,
          monsterDetail,
          roomLevel
        );
        const dmgScale = rawBuff?.isPerDamageDealt ? oppHpDrop : 1;
        if (s.uniqueHrid && s.typeHrid && s.durationMs > 0) {
          dest.buffs.set(s.uniqueHrid, {
            uniqueHrid: s.uniqueHrid,
            typeHrid: s.typeHrid,
            ratioBoost: s.ratioBoost * dmgScale,
            flatBoost: s.flatBoost * dmgScale,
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

    const ccSpecs = [
      ["isStunned", "stunExpireMs", prevStunned, ccDurations?.stun || 0, DEFAULT_CC_MS.stun],
      ["isBlinded", "blindExpireMs", prevBlinded, ccDurations?.blind || 0, DEFAULT_CC_MS.blind],
      ["isSilenced", "silenceExpireMs", prevSilenced, ccDurations?.silence || 0, DEFAULT_CC_MS.silence]
    ];
    for (const [flag, expKey, wasOn, candDur, defDur] of ccSpecs) {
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
    if (!msg || typeof msg !== "object") return { newBattle: false };
    const now = finiteNum(nowMs, Date.now());
    const packetBattleId = msg.battleId !== null && msg.battleId !== undefined ? String(msg.battleId) : "";
    if (context?.playerDto && context?.initClientData) updatePassives(context.playerDto, context.initClientData);

    if (msg.type === "new_battle") {
      resetBattle(packetBattleId);
      if (packetBattleId) tracker.lastWsBattleId = packetBattleId;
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
      return { newBattle: true, battleId: packetBattleId };
    }

    if (msg.type === "battle_consumable_ability_updated") {
      if (packetBattleId) {
        if (tracker.battleId && packetBattleId !== tracker.battleId) return { newBattle: false };
        tracker.lastWsBattleId = packetBattleId;
        if (!tracker.battleId) tracker.battleId = packetBattleId;
      }
      tracker.lastPacketLocalMs = now;
      if (msg.ability?.abilityHrid) recordPlayerAvailableTime(msg.ability, now, context?.initClientData);
      return { newBattle: false };
    }

    if (msg.type === "battle_updated") {
      if (packetBattleId) {
        tracker.lastWsBattleId = packetBattleId;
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

    return { newBattle: false };
  }

  // 合并状态切换判定、新鲜度与双方血蓝同步（消除原 live-progress.liveCombatHealth 7 项重复字段）
  function syncFromGameState(state, nowMs = Date.now(), context = null) {
    if (!state || typeof state !== "object") return null;
    const now = finiteNum(nowMs, Date.now());
    const hp = context?.hp || readLiveCombatHpSnapshot(state);
    const stateBattleId = state.battleId !== null && state.battleId !== undefined ? String(state.battleId) : "";
    const roomKey = String(context?.roomKey || "");
    const roomMonsterHrid = String(context?.roomMonsterHrid || context?.monsterHrid || "");
    const stateCombatStartTime = String(state.combatStartTime || "");

    const playerHpPart = hp
      ? hp.playerCurrentHp !== null
        ? Math.round(hp.playerCurrentHp)
        : Math.round(hp.playerHpRatio * 100)
      : -1;
    const hpKey = hp ? `${Math.round(hp.monsterCurrentHp)}/${Math.round(hp.monsterMaxHp)}/${playerHpPart}` : "";

    const battleIdSwitched = Boolean(stateBattleId && tracker.battleId && stateBattleId !== tracker.battleId);
    const roomSwitched = Boolean(
      (roomKey && tracker.roomKey && roomKey !== tracker.roomKey) ||
      (roomMonsterHrid && tracker.roomMonsterHrid && roomMonsterHrid !== tracker.roomMonsterHrid)
    );
    const unanchoredStartSwitched = Boolean(
      !tracker.wsAnchored &&
      stateCombatStartTime &&
      tracker.combatStartTimeIso &&
      stateCombatStartTime !== tracker.combatStartTimeIso
    );
    const switched = battleIdSwitched || roomSwitched || unanchoredStartSwitched;
    const effectiveBattleId = battleIdSwitched
      ? stateBattleId
      : stateBattleId || tracker.battleId || tracker.lastWsBattleId || "";

    if (switched) {
      resetBattle(stateBattleId);
      tracker.roomKey = roomKey;
      tracker.roomMonsterHrid = roomMonsterHrid;
      tracker.combatStartTimeIso = stateCombatStartTime;
      tracker.lastPacketLocalMs = now;
      tracker.lastHpKey = hpKey;
    } else {
      if (stateBattleId && !tracker.battleId) tracker.battleId = stateBattleId;
      if (roomKey && !tracker.roomKey) tracker.roomKey = roomKey;
      if (roomMonsterHrid && !tracker.roomMonsterHrid) tracker.roomMonsterHrid = roomMonsterHrid;
      if (stateCombatStartTime && !tracker.combatStartTimeIso) tracker.combatStartTimeIso = stateCombatStartTime;
      if (!Number.isFinite(tracker.lastPacketLocalMs)) {
        tracker.lastPacketLocalMs = now;
        tracker.lastHpKey = hpKey;
      } else if (hpKey && hpKey !== tracker.lastHpKey) {
        tracker.lastHpKey = hpKey;
        tracker.lastPacketLocalMs = now;
      }
    }

    if (context?.roomLevel > 0) tracker.roomLevel = Math.floor(context.roomLevel);
    if (roomMonsterHrid && !tracker.monsterHrid) tracker.monsterHrid = roomMonsterHrid;
    if (context?.playerDto && context?.initClientData) updatePassives(context.playerDto, context.initClientData);

    if (stateCombatStartTime && !tracker.wsAnchored) {
      const parsed = parseTsMs(stateCombatStartTime);
      if (Number.isFinite(parsed)) {
        const offset = Number.isFinite(tracker.clockOffsetMs) ? tracker.clockOffsetMs : 0;
        tracker.battleStartLocalMs = parsed + offset;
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

    const staleMs = Number.isFinite(tracker.lastPacketLocalMs) ? Math.max(0, now - tracker.lastPacketLocalMs) : 0;
    const staleSeconds = staleMs / 1000;
    let startMs = NaN;
    if (tracker.wsAnchored && Number.isFinite(tracker.battleStartLocalMs)) {
      startMs = tracker.battleStartLocalMs;
    } else if (stateCombatStartTime) {
      const parsedStart = parseTsMs(stateCombatStartTime);
      const offset = Number.isFinite(tracker.clockOffsetMs) ? tracker.clockOffsetMs : 0;
      startMs = Number.isFinite(parsedStart) ? parsedStart + offset : NaN;
    }
    const hasValidTimer = Number.isFinite(startMs);
    const elapsedSeconds = hasValidTimer ? Math.max(0, Math.min(ROOM_DURATION_SECONDS, (now - startMs) / 1000)) : 0;
    const remainingSeconds = hasValidTimer ? Math.max(0, ROOM_DURATION_SECONDS - elapsedSeconds) : NaN;

    return {
      hp,
      switched,
      effectiveBattleId,
      gateKey: `${effectiveBattleId}|${roomKey}|${roomMonsterHrid}`,
      staleMs,
      staleSeconds,
      startMs,
      hasValidTimer,
      elapsedSeconds,
      remainingSeconds,
      wsAnchored: tracker.wsAnchored
    };
  }

  function serializeUnit(unit, nowMs) {
    const buffs = [];
    for (const [k, b] of unit.buffs.entries()) {
      const remMs = b.expireMs - nowMs;
      if (remMs > 20) {
        buffs.push({
          uniqueHrid: b.uniqueHrid,
          typeHrid: b.typeHrid,
          ratioBoost: b.ratioBoost,
          flatBoost: b.flatBoost,
          remainingSeconds: remMs / 1000
        });
      } else {
        unit.buffs.delete(k);
      }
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
      if (unit.abilityHrid && !unit.isSilenced) {
        action = { kind: "abilityCast", abilityHrid: unit.abilityHrid, remainingSeconds: remSec };
      } else if (unit.isAutoAtk && !unit.isBlinded) {
        action = { kind: "autoAttack", abilityHrid: "", remainingSeconds: remSec };
      }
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

  return Object.freeze({
    state: tracker,
    reset: (options) => resetBattle("", options),
    observePacket,
    syncFromGameState,
    buildResumeSnapshot,
    getClockOffsetMs: () => tracker.clockOffsetMs,
    setClockOffsetMs: (offsetMs) => {
      tracker.clockOffsetMs = Number.isFinite(offsetMs) ? offsetMs : null;
    }
  });
}
