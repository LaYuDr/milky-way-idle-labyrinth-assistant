"use strict";
// Unified MWI Labyrinth Combat Worker — executes the exact same mwi_labyrinth_engine.wasm
// binary, binary batch protocol, trigger sanitizer, buff folding, XP model, test-server
// rules (belt + combat talismans + overallResistance + shield_bash/provoke), and prefix-aligned
// per-trial Mulberry32 seeding as 规划助手 (#labyrinth & #simulator).
(function () {
  const REQ_MAGIC = 0x4d574942; // "MWIB"
  const REQ_RESUME_MAGIC = 0x4d57494c; // "MWIL"
  const RES_MAGIC = 0x4d574952; // "MWIR"
  const PROTOCOL_VERSION = 1;

  const OUTCOME_DEFEAT = 0;
  const OUTCOME_WIN = 1;
  const OUTCOME_TIMEOUT = 2;
  const FLAG_MUTUAL_KILL = 1 << 1;

  const DEFAULT_BASE_SEED = 88421001;
  const LABYRINTH_SHOP_UPGRADE_MAX_LEVEL = 12;
  const MAX_ENHANCEMENT_LEVEL = 20;
  const LABYRINTH_XP_PER_ROOM_LEVEL = 50;
  const SKILLS = ["stamina", "intelligence", "attack", "melee", "defense", "ranged", "magic"];
  const LAB_OPT_TEST_STATS = 1 << 3;
  const SPECIAL_MODIFIER_GROUP_HRID = "/talisman_modifier_groups/special";

  let NUMERIC_STAT_NAMES = [
    "attackInterval",
    "autoAttackDamage",
    "abilityDamage",
    "criticalRate",
    "criticalDamage",
    "stabAccuracy",
    "slashAccuracy",
    "smashAccuracy",
    "rangedAccuracy",
    "magicAccuracy",
    "stabDamage",
    "slashDamage",
    "smashDamage",
    "rangedDamage",
    "magicDamage",
    "defensiveDamage",
    "taskDamage",
    "physicalAmplify",
    "waterAmplify",
    "natureAmplify",
    "fireAmplify",
    "healingAmplify",
    "physicalThorns",
    "elementalThorns",
    "maxHitpoints",
    "maxManapoints",
    "stabEvasion",
    "slashEvasion",
    "smashEvasion",
    "rangedEvasion",
    "magicEvasion",
    "armor",
    "waterResistance",
    "natureResistance",
    "fireResistance",
    "lifeSteal",
    "hpRegenPer10",
    "mpRegenPer10",
    "combatDropRate",
    "combatDropQuantity",
    "combatRareFind",
    "combatExperience",
    "foodSlots",
    "drinkSlots",
    "armorPenetration",
    "waterPenetration",
    "naturePenetration",
    "firePenetration",
    "manaLeech",
    "castSpeed",
    "threat",
    "parry",
    "mayhem",
    "pierce",
    "curse",
    "ripple",
    "bloom",
    "blaze",
    "weaken",
    "fury",
    "foodHaste",
    "drinkConcentration",
    "damageTaken",
    "attackSpeed",
    "armorDamageRatio",
    "hpDrainRatio",
    "staminaExperience",
    "intelligenceExperience",
    "attackExperience",
    "defenseExperience",
    "meleeExperience",
    "rangedExperience",
    "magicExperience",
    "retaliation",
    "maxHitpointsRatio",
    "maxManapointsRatio",
    "tenacity",
    "abilityHaste"
  ];
  let STAT_INDEX = new Map(NUMERIC_STAT_NAMES.map((name, i) => [name, i]));

  let TEST_STAT_NAMES = [
    "overallResistance",
    "talismanSlots",
    "talismanPower",
    "finisher",
    "smite",
    "shatter",
    "overkill",
    "echo",
    "fortify",
    "consistency"
  ];
  let TEST_STAT_INDEX = new Map(TEST_STAT_NAMES.map((name, i) => [name, i]));

  let EQUIPMENT_COMBAT_STATS = [
    "stabAccuracy",
    "slashAccuracy",
    "smashAccuracy",
    "rangedAccuracy",
    "magicAccuracy",
    "stabDamage",
    "slashDamage",
    "smashDamage",
    "rangedDamage",
    "magicDamage",
    "defensiveDamage",
    "taskDamage",
    "physicalAmplify",
    "waterAmplify",
    "natureAmplify",
    "fireAmplify",
    "healingAmplify",
    "physicalThorns",
    "elementalThorns",
    "maxHitpoints",
    "maxManapoints",
    "stabEvasion",
    "slashEvasion",
    "smashEvasion",
    "rangedEvasion",
    "magicEvasion",
    "armor",
    "waterResistance",
    "natureResistance",
    "fireResistance",
    "lifeSteal",
    "hpRegenPer10",
    "mpRegenPer10",
    "combatDropRate",
    "combatDropQuantity",
    "combatRareFind",
    "combatExperience",
    "armorPenetration",
    "waterPenetration",
    "naturePenetration",
    "firePenetration",
    "manaLeech",
    "castSpeed",
    "threat",
    "parry",
    "mayhem",
    "pierce",
    "curse",
    "ripple",
    "bloom",
    "blaze",
    "weaken",
    "fury",
    "foodHaste",
    "drinkConcentration",
    "damageTaken",
    "attackSpeed",
    "armorDamageRatio",
    "hpDrainRatio",
    "staminaExperience",
    "intelligenceExperience",
    "attackExperience",
    "defenseExperience",
    "meleeExperience",
    "rangedExperience",
    "magicExperience",
    "retaliation",
    "maxHitpointsRatio",
    "maxManapointsRatio",
    "tenacity",
    "abilityHaste",
    "autoAttackDamage",
    "abilityDamage",
    "criticalRate",
    "criticalDamage"
  ];

  let MONSTER_OPTIONAL_STATS = [
    "physicalAmplify",
    "waterAmplify",
    "natureAmplify",
    "fireAmplify",
    "healingAmplify",
    "physicalThorns",
    "elementalThorns",
    "maxHitpoints",
    "maxManapoints",
    "maxHitpointsRatio",
    "maxManapointsRatio",
    "lifeSteal",
    "hpRegenPer10",
    "mpRegenPer10",
    "combatDropRate",
    "combatRareFind",
    "combatDropQuantity",
    "combatExperience",
    "armorPenetration",
    "waterPenetration",
    "naturePenetration",
    "firePenetration",
    "abilityHaste",
    "tenacity",
    "manaLeech",
    "castSpeed",
    "threat",
    "parry",
    "mayhem",
    "pierce",
    "curse",
    "ripple",
    "bloom",
    "blaze",
    "weaken",
    "fury",
    "foodHaste",
    "drinkConcentration",
    "damageTaken",
    "attackSpeed",
    "armorDamageRatio",
    "hpDrainRatio",
    "retaliation",
    "autoAttackDamage",
    "abilityDamage",
    "criticalRate",
    "criticalDamage",
    "stabAccuracy",
    "slashAccuracy",
    "smashAccuracy",
    "rangedAccuracy",
    "magicAccuracy",
    "stabDamage",
    "slashDamage",
    "smashDamage",
    "rangedDamage",
    "magicDamage",
    "defensiveDamage",
    "taskDamage",
    "stabEvasion",
    "slashEvasion",
    "smashEvasion",
    "rangedEvasion",
    "magicEvasion",
    "armor",
    "waterResistance",
    "natureResistance",
    "fireResistance",
    "overallResistance",
    "finisher",
    "smite",
    "shatter",
    "overkill",
    "echo",
    "fortify",
    "consistency"
  ];

  const BASE_PLAYER_EQUIPMENT_KEYS = [
    "/equipment_types/head",
    "/equipment_types/neck",
    "/equipment_types/earrings",
    "/equipment_types/body",
    "/equipment_types/legs",
    "/equipment_types/feet",
    "/equipment_types/hands",
    "/equipment_types/ring",
    "/equipment_types/main_hand",
    "/equipment_types/two_hand",
    "/equipment_types/off_hand",
    "/equipment_types/pouch",
    "/equipment_types/back",
    "/equipment_types/charm"
  ];

  const TEST_PLAYER_EQUIPMENT_KEYS = [...BASE_PLAYER_EQUIPMENT_KEYS, "/equipment_types/belt"];

  const BASE_EQUIPMENT_SLOT_SET = new Set([
    "head",
    "neck",
    "earrings",
    "body",
    "legs",
    "feet",
    "hands",
    "ring",
    "weapon",
    "off_hand",
    "pouch",
    "back",
    "charm"
  ]);

  const TEST_EQUIPMENT_SLOT_SET = new Set([...BASE_EQUIPMENT_SLOT_SET, "belt"]);

  const LABYRINTH_COMBAT_LEVEL_BUFF_TYPES = [
    "/buff_types/stamina_level",
    "/buff_types/intelligence_level",
    "/buff_types/attack_level",
    "/buff_types/melee_level",
    "/buff_types/defense_level",
    "/buff_types/ranged_level",
    "/buff_types/magic_level"
  ];

  const LABYRINTH_COMBAT_BUFF_TYPES = new Set([
    ...LABYRINTH_COMBAT_LEVEL_BUFF_TYPES,
    "/buff_types/evasion",
    "/buff_types/armor",
    "/buff_types/water_resistance",
    "/buff_types/nature_resistance",
    "/buff_types/fire_resistance",
    "/buff_types/max_hitpoints",
    "/buff_types/max_manapoints",
    "/buff_types/accuracy",
    "/buff_types/damage",
    "/buff_types/damage_taken",
    "/buff_types/physical_amplify",
    "/buff_types/water_amplify",
    "/buff_types/nature_amplify",
    "/buff_types/fire_amplify",
    "/buff_types/healing_amplify",
    "/buff_types/attack_speed",
    "/buff_types/hp_regen",
    "/buff_types/mp_regen",
    "/buff_types/life_steal",
    "/buff_types/physical_thorns",
    "/buff_types/elemental_thorns",
    "/buff_types/critical_rate",
    "/buff_types/critical_damage",
    "/buff_types/cast_speed",
    "/buff_types/threat",
    "/buff_types/retaliation",
    "/buff_types/tenacity",
    "/buff_types/overall_resistance"
  ]);

  const LABYRINTH_COFFEE_CRATE_SPECS = {
    "/items/basic_coffee_crate": {
      level: 5,
      attackSpeed: 0.05,
      castSpeed: 0.05,
      critRate: 0,
      critDamage: 0,
      wisdom: 0.05
    },
    "/items/advanced_coffee_crate": {
      level: 10,
      attackSpeed: 0.1,
      castSpeed: 0.1,
      critRate: 0.03,
      critDamage: 0.05,
      wisdom: 0.1
    },
    "/items/expert_coffee_crate": {
      level: 15,
      attackSpeed: 0.15,
      castSpeed: 0.15,
      critRate: 0.06,
      critDamage: 0.1,
      wisdom: 0.15
    }
  };

  const LABYRINTH_FOOD_CRATE_SPECS = {
    "/items/basic_food_crate": { regen: 0.02 },
    "/items/advanced_food_crate": { regen: 0.04 },
    "/items/expert_food_crate": { regen: 0.06 }
  };

  const COMBAT_LABYRINTH_SHOP_UPGRADES = [
    {
      key: "damage",
      buffUnique: "/buff_uniques/labyrinth_upgrade_combat_damage",
      characterInfoField: "labyrinthCombatDamageLevel",
      buffTypeHrid: "/buff_types/damage",
      boostField: "ratioBoost",
      perLevel: 0.01
    },
    {
      key: "attack_speed",
      buffUnique: "/buff_uniques/labyrinth_upgrade_attack_speed",
      characterInfoField: "labyrinthAttackSpeedLevel",
      buffTypeHrid: "/buff_types/attack_speed",
      boostField: "ratioBoost",
      perLevel: 0.01
    },
    {
      key: "cast_speed",
      buffUnique: "/buff_uniques/labyrinth_upgrade_cast_speed",
      characterInfoField: "labyrinthCastSpeedLevel",
      buffTypeHrid: "/buff_types/cast_speed",
      boostField: "flatBoost",
      perLevel: 0.01
    },
    {
      key: "critical_rate",
      buffUnique: "/buff_uniques/labyrinth_upgrade_critical_rate",
      characterInfoField: "labyrinthCriticalRateLevel",
      buffTypeHrid: "/buff_types/critical_rate",
      boostField: "flatBoost",
      perLevel: 0.01
    },
    {
      key: "experience",
      buffUnique: "/buff_uniques/labyrinth_upgrade_experience",
      characterInfoField: "labyrinthExperienceLevel",
      buffTypeHrid: "/buff_types/wisdom",
      boostField: "flatBoost",
      perLevel: 0.01
    }
  ];

  const SUPPLEMENTAL_ABILITIES = {
    "/abilities/blaze": {
      hrid: "/abilities/blaze",
      isSpecialAbility: false,
      manaCost: 0,
      cooldownDuration: 0,
      castDuration: 0,
      abilityEffects: [
        {
          targetType: "allEnemies",
          effectType: "/ability_effect_types/damage",
          combatStyleHrid: "/combat_styles/magic",
          damageType: "/damage_types/fire",
          baseDamageFlat: 0,
          baseDamageFlatLevelBonus: 0,
          baseDamageRatio: 0.3,
          baseDamageRatioLevelBonus: 0,
          bonusAccuracyRatio: 0,
          bonusAccuracyRatioLevelBonus: 0,
          damageOverTimeRatio: 0,
          damageOverTimeDuration: 0,
          armorDamageRatio: 0,
          armorDamageRatioLevelBonus: 0,
          hpDrainRatio: 0,
          pierceChance: 0,
          blindChance: 0,
          blindDuration: 0,
          silenceChance: 0,
          silenceDuration: 0,
          stunChance: 0,
          stunDuration: 0,
          spendHpRatio: 0,
          buffs: null
        }
      ],
      defaultCombatTriggers: [
        {
          dependencyHrid: "/combat_trigger_dependencies/all_enemies",
          conditionHrid: "/combat_trigger_conditions/number_of_active_units",
          comparatorHrid: "/combat_trigger_comparators/greater_than_equal",
          value: 1
        },
        {
          dependencyHrid: "/combat_trigger_dependencies/all_enemies",
          conditionHrid: "/combat_trigger_conditions/current_hp",
          comparatorHrid: "/combat_trigger_comparators/greater_than_equal",
          value: 1
        }
      ]
    },
    "/abilities/bloom": {
      hrid: "/abilities/bloom",
      isSpecialAbility: false,
      manaCost: 0,
      cooldownDuration: 0,
      castDuration: 0,
      abilityEffects: [
        {
          targetType: "lowestHpAlly",
          effectType: "/ability_effect_types/heal",
          combatStyleHrid: "/combat_styles/magic",
          damageType: "",
          baseDamageFlat: 10,
          baseDamageFlatLevelBonus: 0,
          baseDamageRatio: 0.15,
          baseDamageRatioLevelBonus: 0,
          bonusAccuracyRatio: 0,
          bonusAccuracyRatioLevelBonus: 0,
          damageOverTimeRatio: 0,
          damageOverTimeDuration: 0,
          armorDamageRatio: 0,
          armorDamageRatioLevelBonus: 0,
          hpDrainRatio: 0,
          pierceChance: 0,
          blindChance: 0,
          blindDuration: 0,
          silenceChance: 0,
          silenceDuration: 0,
          stunChance: 0,
          stunDuration: 0,
          spendHpRatio: 0,
          buffs: null
        }
      ],
      defaultCombatTriggers: [
        {
          dependencyHrid: "/combat_trigger_dependencies/all_allies",
          conditionHrid: "/combat_trigger_conditions/lowest_hp_percentage",
          comparatorHrid: "/combat_trigger_comparators/less_than_equal",
          value: 100
        }
      ]
    }
  };

  const textEncoder = new TextEncoder();
  const textDecoder = new TextDecoder();

  function deriveLabyrinthSeeds(baseSeed, count) {
    const s0 = Number(baseSeed) >>> 0 || 1;
    const n = Math.max(1, Math.floor(Number(count) || 1));
    const out = new Uint32Array(n);
    if (n > 1) {
      let state = s0 >>> 0;
      for (let i = 0; i < n; i++) {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state) >>> 0;
        t = (t ^ (t + Math.imul(t ^ (t >>> 7), 61 | t))) >>> 0;
        out[i] = (t ^ (t >>> 14)) >>> 0;
      }
      return out;
    }
    let state = (s0 + 0x9e3779b9) >>> 0;
    let z = state;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b) >>> 0;
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35) >>> 0;
    out[0] = (z ^ (z >>> 16)) >>> 0;
    return out;
  }

  function hashSceneKey(str) {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b1;
    let h3 = 0x85ebca6b;
    let h4 = 0xc2b2ae35;
    for (let i = 0; i < str.length; i++) {
      const c = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
      h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
      h3 = Math.imul(h3 ^ (c ^ (i >>> 1)), 0xc2b2ae35) >>> 0;
      h4 = Math.imul(h4 ^ ((c << 3) ^ i), 0x27d4eb2d) >>> 0;
    }
    const mix = (x) => {
      x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
      x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
      return ((x ^ (x >>> 16)) >>> 0).toString(16).padStart(8, "0");
    };
    return mix(h1 ^ h3) + mix(h2 ^ h4) + mix(h3 ^ h1) + mix(h4 ^ h2);
  }

  class ByteWriter {
    constructor(cap = 4096) {
      this.buf = new Uint8Array(cap);
      this.view = new DataView(this.buf.buffer);
      this.pos = 0;
    }
    ensure(extra) {
      if (this.pos + extra <= this.buf.length) return;
      let next = this.buf.length * 2;
      while (next < this.pos + extra) next *= 2;
      const grown = new Uint8Array(next);
      grown.set(this.buf.subarray(0, this.pos));
      this.buf = grown;
      this.view = new DataView(this.buf.buffer);
    }
    u8(v) {
      this.ensure(1);
      this.buf[this.pos++] = v & 0xff;
    }
    u16(v) {
      this.ensure(2);
      this.view.setUint16(this.pos, v, true);
      this.pos += 2;
    }
    u32(v) {
      this.ensure(4);
      this.view.setUint32(this.pos, v >>> 0, true);
      this.pos += 4;
    }
    i32(v) {
      this.ensure(4);
      this.view.setInt32(this.pos, v | 0, true);
      this.pos += 4;
    }
    f64(v) {
      this.ensure(8);
      this.view.setFloat64(this.pos, v, true);
      this.pos += 8;
    }
    bytes(arr) {
      this.ensure(arr.length);
      this.buf.set(arr, this.pos);
      this.pos += arr.length;
    }
    optF64(v) {
      if (v === undefined || v === null) {
        this.u8(0);
      } else {
        this.u8(1);
        this.f64(v);
      }
    }
    finish() {
      return this.buf.subarray(0, this.pos);
    }
  }

  function clampEnhancementLevel(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(MAX_ENHANCEMENT_LEVEL, Math.floor(n));
  }

  function computeTalismanCombatStats(slottedTalismans, talismanSlots, talismanPower, modifierMap) {
    const slotCap = Math.max(0, Math.floor(Number(talismanSlots) || 0));
    const power = Number.isFinite(Number(talismanPower)) ? Number(talismanPower) : 0;
    if (slotCap <= 0 || !Array.isArray(slottedTalismans) || !slottedTalismans.length) {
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
      (talisman.modifiers || []).forEach((modifier, modifierIndex) => {
        if (!modifier?.hrid || seenHrids.has(modifier.hrid)) return;
        seenHrids.add(modifier.hrid);
        const positionKey = `${listIndex}:${modifierIndex}`;
        const detail = modifierMap?.[modifier.hrid];
        if (!detail || detail.groupHrid !== SPECIAL_MODIFIER_GROUP_HRID) {
          activePositions.add(positionKey);
          return;
        }
        const grade = Number(modifier.grade ?? 1);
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
      (talisman.modifiers || []).forEach((modifier, modifierIndex) => {
        if (!activePositions.has(`${listIndex}:${modifierIndex}`)) return;
        const detail = modifierMap?.[modifier.hrid];
        if (!detail || detail.talismanTypeHrid !== tType) return;
        if (detail.targetHrid !== "/talisman_modifier_targets/combat_stat") return;
        const gradeValues = Array.isArray(detail.gradeValues) ? detail.gradeValues : [];
        if (!gradeValues.length) return;
        const grade = Math.min(Math.max(Number(modifier.grade ?? 1), 1), gradeValues.length);
        const value = Number(gradeValues[grade - 1] || 0) * (1 + power);
        for (const key of detail.keys || []) {
          const stat = key.charAt(0).toLowerCase() + key.slice(1);
          stats[stat] = (stats[stat] ?? 0) + value;
        }
      });
    });
    return stats;
  }

  function stripNonNumericStartTime(b) {
    return {
      uniqueHrid: b.uniqueHrid,
      typeHrid: b.typeHrid,
      ratioBoost: Number(b.ratioBoost || 0),
      flatBoost: Number(b.flatBoost || 0),
      duration: Number(b.duration || 0),
      ...(Number.isFinite(b.startTime) ? { startTime: b.startTime } : {}),
      ...(b.multiplierForSkillHrid ? { multiplierForSkillHrid: b.multiplierForSkillHrid } : {}),
      ...(Number(b.multiplierPerSkillLevel || 0) !== 0
        ? { multiplierPerSkillLevel: Number(b.multiplierPerSkillLevel) }
        : {})
    };
  }

  function foldCombatBuffList(buffList) {
    const byType = new Map();
    const passthrough = [];
    for (const buff of buffList) {
      if (!buff || !LABYRINTH_COMBAT_BUFF_TYPES.has(buff.typeHrid)) continue;
      if (buff.multiplierForSkillHrid && Number(buff.multiplierPerSkillLevel || 0) !== 0) {
        passthrough.push(stripNonNumericStartTime(buff));
        continue;
      }
      let cur = byType.get(buff.typeHrid);
      if (!cur) {
        cur = {
          uniqueHrid: `/buff_uniques/labyrinth_folded_${buff.typeHrid.split("/").pop()}`,
          typeHrid: buff.typeHrid,
          ratioBoost: 0,
          flatBoost: 0,
          duration: 0
        };
        byType.set(buff.typeHrid, cur);
      }
      cur.ratioBoost += Number(buff.ratioBoost || 0);
      cur.flatBoost += Number(buff.flatBoost || 0);
    }
    return [...byType.values(), ...passthrough];
  }

  function buildBuffInstance(raw, level = 1) {
    return {
      uniqueHrid: raw.uniqueHrid,
      typeHrid: raw.typeHrid,
      ratioBoost: (raw.ratioBoost || 0) + (level - 1) * (raw.ratioBoostLevelBonus || 0),
      flatBoost: (raw.flatBoost || 0) + (level - 1) * (raw.flatBoostLevelBonus || 0),
      duration: raw.duration || 0,
      multiplierForSkillHrid: raw.multiplierForSkillHrid ?? "",
      multiplierPerSkillLevel: raw.multiplierPerSkillLevel ?? 0
    };
  }

  function readShopUpgradeLevel(rawUp, spec) {
    if (!rawUp || typeof rawUp !== "object") return 0;
    const candidates = [rawUp[spec.key], rawUp[spec.buffUnique], rawUp[spec.characterInfoField]];
    for (const val of candidates) {
      if (val === undefined || val === null) continue;
      const n = Number(val);
      if (Number.isFinite(n) && n > 0) {
        return Math.min(LABYRINTH_SHOP_UPGRADE_MAX_LEVEL, Math.floor(n));
      }
    }
    return 0;
  }

  let wasmExports = null;
  let labMeta = null;
  let itemsMap = null;
  let abilitiesMap = null;
  let enhancementTable = null;
  let slotReqs = null;
  let isTestServer = true;
  let talismanModifierDetailMap = {};
  let extraTriggerConds = {};
  let blazeTemplate = null;
  let bloomTemplate = null;
  const baseAbilityCache = new Map();
  const itemSparseStatsCache = new Map();
  const preparedScenes = new Map();

  function allocCopyUtf8(str) {
    const bytes = textEncoder.encode(str);
    const ptr = wasmExports.alloc(bytes.length || 1);
    if (bytes.length > 0) {
      new Uint8Array(wasmExports.memory.buffer, ptr, bytes.length).set(bytes);
    }
    return [ptr, bytes.length];
  }

  function readLastError() {
    const ptr = wasmExports.error_ptr();
    const len = wasmExports.error_len();
    return len > 0 ? textDecoder.decode(new Uint8Array(wasmExports.memory.buffer, ptr, len)) : "WASM engine error";
  }

  function wasmHasScene(hash) {
    const [ptr, len] = allocCopyUtf8(hash);
    try {
      return wasmExports.has_scene(ptr, len) !== 0;
    } finally {
      wasmExports.dealloc(ptr, len || 1);
    }
  }

  function wasmPrepareScene(hash, json) {
    const [hPtr, hLen] = allocCopyUtf8(hash);
    const [jPtr, jLen] = allocCopyUtf8(json);
    try {
      if (wasmExports.prepare_scene(hPtr, hLen, jPtr, jLen) !== 0) {
        throw new Error(readLastError());
      }
    } finally {
      wasmExports.dealloc(hPtr, hLen || 1);
      wasmExports.dealloc(jPtr, jLen || 1);
    }
  }

  function wasmEvaluateBatch(hash, batchBytes) {
    const [hPtr, hLen] = allocCopyUtf8(hash);
    const bLen = batchBytes.byteLength;
    const bPtr = wasmExports.alloc(bLen || 1);
    if (bLen > 0) {
      new Uint8Array(wasmExports.memory.buffer, bPtr, bLen).set(batchBytes);
    }
    try {
      if (wasmExports.evaluate_batch(hPtr, hLen, bPtr, bLen, 0) !== 0) {
        throw new Error(readLastError());
      }
      const rPtr = wasmExports.result_ptr();
      const rLen = wasmExports.result_len();
      return new Uint8Array(wasmExports.memory.buffer, rPtr, rLen).slice();
    } finally {
      wasmExports.dealloc(hPtr, hLen || 1);
      wasmExports.dealloc(bPtr, bLen || 1);
    }
  }

  function wasmEvaluateResume(hash, reqBytes) {
    if (typeof wasmExports.evaluate_resume !== "function") {
      throw new Error("WASM engine missing evaluate_resume export");
    }
    const [hPtr, hLen] = allocCopyUtf8(hash);
    const bLen = reqBytes.byteLength;
    const bPtr = wasmExports.alloc(bLen || 1);
    if (bLen > 0) {
      new Uint8Array(wasmExports.memory.buffer, bPtr, bLen).set(reqBytes);
    }
    try {
      if (wasmExports.evaluate_resume(hPtr, hLen, bPtr, bLen) !== 0) {
        throw new Error(readLastError());
      }
      const rPtr = wasmExports.result_ptr();
      const rLen = wasmExports.result_len();
      return new Uint8Array(wasmExports.memory.buffer, rPtr, rLen).slice();
    } finally {
      wasmExports.dealloc(hPtr, hLen || 1);
      wasmExports.dealloc(bPtr, bLen || 1);
    }
  }

  function sanitizeTriggers(rawList) {
    if (!Array.isArray(rawList)) return [];
    const meta = labMeta.TRIGGER_META;
    const out = [];
    for (const raw of rawList.slice(0, 4)) {
      if (!raw || typeof raw !== "object") continue;
      const dependencyHrid = String(raw.dependencyHrid || "");
      const conditionHrid = String(raw.conditionHrid || "");
      const comparatorHrid = String(raw.comparatorHrid || "");
      const valNum = Number(raw.value);
      const value = Number.isFinite(valNum) ? valNum : 0;
      const dep = meta.deps[dependencyHrid];
      const rawCond = meta.conds[conditionHrid] || extraTriggerConds[conditionHrid];
      const cond = rawCond
        ? {
            isSingleTarget: Boolean(rawCond.isSingleTarget),
            isMultiTarget: Boolean(rawCond.isMultiTarget),
            allowed: rawCond.allowed || rawCond.allowedComparatorHrids || []
          }
        : null;
      if (!dep || !cond || !meta.cmps.includes(comparatorHrid)) continue;
      if (dep.isSingleTarget ? !cond.isSingleTarget : !cond.isMultiTarget) continue;
      if (!cond.allowed.includes(comparatorHrid)) continue;
      out.push({ dependencyHrid, conditionHrid, comparatorHrid, value, isSingleTarget: dep.isSingleTarget });
    }
    return out;
  }

  function resolveAbilityDef(hrid) {
    return abilitiesMap[hrid] || SUPPLEMENTAL_ABILITIES[hrid] || null;
  }

  function buildAbilityRecord(hrid, level, customTriggers = null) {
    const cacheKey = `${hrid}|${level}`;
    let base = baseAbilityCache.get(cacheKey);
    if (!base) {
      const def = resolveAbilityDef(hrid);
      if (!def) throw new Error(`Unknown ability: ${hrid}`);
      const defaultTriggers = sanitizeTriggers(def.defaultCombatTriggers || []);
      const abilityEffects = (def.abilityEffects || []).map((eff) => {
        const buffs = Array.isArray(eff.buffs)
          ? eff.buffs.map((b) => ({
              uniqueHrid: b.uniqueHrid,
              typeHrid: b.typeHrid,
              ratioBoost: (b.ratioBoost || 0) + (level - 1) * (b.ratioBoostLevelBonus || 0),
              flatBoost: (b.flatBoost || 0) + (level - 1) * (b.flatBoostLevelBonus || 0),
              duration: b.duration || 0,
              startTime: null,
              multiplierForSkillHrid: b.multiplierForSkillHrid ?? "",
              multiplierPerSkillLevel: b.multiplierPerSkillLevel ?? 0,
              ...(b.isPerDamageDealt ? { isPerDamageDealt: true } : {})
            }))
          : [];
        return {
          targetType: eff.targetType,
          effectType: eff.effectType,
          combatStyleHrid: eff.combatStyleHrid,
          damageType: eff.damageType,
          damageFlat: (eff.baseDamageFlat || 0) + (level - 1) * (eff.baseDamageFlatLevelBonus || 0),
          damageRatio: (eff.baseDamageRatio || 0) + (level - 1) * (eff.baseDamageRatioLevelBonus || 0),
          bonusAccuracyRatio: (eff.bonusAccuracyRatio || 0) + (level - 1) * (eff.bonusAccuracyRatioLevelBonus || 0),
          armorDamageRatio: (eff.armorDamageRatio || 0) + (level - 1) * (eff.armorDamageRatioLevelBonus || 0),
          ...(eff.overallResistanceDamageRatio != null
            ? {
                overallResistanceDamageRatio:
                  Number(eff.overallResistanceDamageRatio || 0) +
                  (level - 1) * Number(eff.overallResistanceDamageRatioLevelBonus || 0)
              }
            : {}),
          damageOverTimeRatio: eff.damageOverTimeRatio || 0,
          damageOverTimeDuration: eff.damageOverTimeDuration || 0,
          hpDrainRatio: eff.hpDrainRatio || 0,
          pierceChance: eff.pierceChance || 0,
          blindChance: eff.blindChance || 0,
          blindDuration: eff.blindDuration || 0,
          silenceChance: eff.silenceChance || 0,
          silenceDuration: eff.silenceDuration || 0,
          stunChance: eff.stunChance || 0,
          stunDuration: eff.stunDuration || 0,
          spendHpRatio: eff.spendHpRatio || 0,
          buffs
        };
      });
      base = {
        hrid: def.hrid,
        level,
        manaCost: def.manaCost || 0,
        cooldownDuration: def.cooldownDuration || 0,
        castDuration: def.castDuration || 0,
        isSpecialAbility: Boolean(def.isSpecialAbility),
        isCharged: Boolean(def.isCharged),
        abilityEffects,
        triggers: defaultTriggers,
        lastUsed: Number.MIN_SAFE_INTEGER
      };
      if (baseAbilityCache.size >= 1024) baseAbilityCache.delete(baseAbilityCache.keys().next().value);
      baseAbilityCache.set(cacheKey, base);
    }
    return customTriggers !== null ? { ...base, triggers: customTriggers } : base;
  }

  function buildStaticAndLabExtraBuffs(houseRooms, guildBuffs, achievements, crates, shopUpgrades) {
    const staticRaw = [];
    const houseDtos = Array.isArray(houseRooms)
      ? houseRooms
      : houseRooms && typeof houseRooms === "object"
        ? Object.entries(houseRooms).map(([hrid, level]) => ({ hrid, level }))
        : [];
    for (const dto of houseDtos) {
      const hrid = Array.isArray(dto) ? String(dto[0] ?? "") : String(dto?.hrid ?? "");
      const level = Array.isArray(dto) ? Number(dto[1] ?? 0) : Number(dto?.level ?? 0);
      if (!hrid || !(level > 0)) continue;
      const room = labMeta.HOUSE_ROOMS[hrid];
      if (!room) continue;
      for (const b of room.actionBuffs || []) staticRaw.push(buildBuffInstance(b, level));
      for (const b of room.globalBuffs || []) staticRaw.push(buildBuffInstance(b, level));
    }

    const guildDtos = Array.isArray(guildBuffs)
      ? guildBuffs
      : Object.entries(guildBuffs || {}).map(([hrid, level]) => ({ hrid, level }));
    for (const dto of guildDtos) {
      const hrid = Array.isArray(dto) ? String(dto[0] ?? "") : String(dto?.hrid || dto?.guildBuffHrid || "");
      const rawLevel = Array.isArray(dto) ? Number(dto[1] || 0) : Number(dto?.level || 0);
      const meta = labMeta.GUILD_BUFFS[hrid];
      if (!hrid || !(rawLevel > 0) || !meta) continue;
      const level = Math.min(Math.max(0, Math.floor(rawLevel)), meta.maxLevel);
      if (level > 0) {
        for (const b of meta.buffs) staticRaw.push(buildBuffInstance(b, level));
      }
    }

    if (achievements && typeof achievements === "object") {
      if (Array.isArray(achievements.buffs)) {
        for (const b of achievements.buffs) staticRaw.push(b);
      } else {
        for (const tier of Object.values(labMeta.ACH_TIERS)) {
          let allUnlocked = true;
          for (const req of tier.requirements) {
            if (!achievements[req]) {
              allUnlocked = false;
              break;
            }
          }
          if (allUnlocked) staticRaw.push(buildBuffInstance(tier.buff, 1));
        }
      }
    }

    const foldedStatic = foldCombatBuffList(staticRaw);

    const dyn = [];
    let coffeeHrid = "";
    let foodHrid = "";
    if (Array.isArray(crates)) {
      for (const h of crates) {
        if (LABYRINTH_COFFEE_CRATE_SPECS[h]) coffeeHrid = h;
        if (LABYRINTH_FOOD_CRATE_SPECS[h]) foodHrid = h;
      }
    } else if (crates && typeof crates === "object") {
      coffeeHrid = String(crates.coffee || crates.coffeeCrateItemHrid || "");
      foodHrid = String(crates.food || crates.foodCrateItemHrid || "");
    }
    const coffee = LABYRINTH_COFFEE_CRATE_SPECS[coffeeHrid];
    if (coffee) {
      for (const typeHrid of LABYRINTH_COMBAT_LEVEL_BUFF_TYPES) {
        dyn.push({
          uniqueHrid: `/buff_uniques/labyrinth_coffee_crate_${typeHrid.split("/").pop()}`,
          typeHrid,
          ratioBoost: 0,
          flatBoost: coffee.level,
          duration: 0
        });
      }
      if (coffee.attackSpeed > 0)
        dyn.push({
          uniqueHrid: "/buff_uniques/labyrinth_coffee_crate_attack_speed",
          typeHrid: "/buff_types/attack_speed",
          ratioBoost: coffee.attackSpeed,
          flatBoost: 0,
          duration: 0
        });
      if (coffee.castSpeed > 0)
        dyn.push({
          uniqueHrid: "/buff_uniques/labyrinth_coffee_crate_cast_speed",
          typeHrid: "/buff_types/cast_speed",
          ratioBoost: 0,
          flatBoost: coffee.castSpeed,
          duration: 0
        });
      if (coffee.critRate > 0)
        dyn.push({
          uniqueHrid: "/buff_uniques/labyrinth_coffee_crate_critical_rate",
          typeHrid: "/buff_types/critical_rate",
          ratioBoost: 0,
          flatBoost: coffee.critRate,
          duration: 0
        });
      if (coffee.critDamage > 0)
        dyn.push({
          uniqueHrid: "/buff_uniques/labyrinth_coffee_crate_critical_damage",
          typeHrid: "/buff_types/critical_damage",
          ratioBoost: 0,
          flatBoost: coffee.critDamage,
          duration: 0
        });
      if (coffee.wisdom > 0)
        dyn.push({
          uniqueHrid: "/buff_uniques/labyrinth_coffee_crate_wisdom",
          typeHrid: "/buff_types/wisdom",
          ratioBoost: 0,
          flatBoost: coffee.wisdom,
          duration: 0
        });
    }
    const food = LABYRINTH_FOOD_CRATE_SPECS[foodHrid];
    if (food && food.regen > 0) {
      dyn.push({
        uniqueHrid: "/buff_uniques/labyrinth_food_crate_hp_regen",
        typeHrid: "/buff_types/hp_regen",
        ratioBoost: 0,
        flatBoost: food.regen,
        duration: 0
      });
      dyn.push({
        uniqueHrid: "/buff_uniques/labyrinth_food_crate_mp_regen",
        typeHrid: "/buff_types/mp_regen",
        ratioBoost: 0,
        flatBoost: food.regen,
        duration: 0
      });
    }

    for (const u of COMBAT_LABYRINTH_SHOP_UPGRADES) {
      const clamped = readShopUpgradeLevel(shopUpgrades, u);
      if (clamped <= 0) continue;
      const boost = clamped * u.perLevel;
      dyn.push({
        uniqueHrid: `/buff_uniques/labyrinth_shop_${u.key}`,
        typeHrid: u.buffTypeHrid,
        ratioBoost: u.boostField === "ratioBoost" ? boost : 0,
        flatBoost: u.boostField === "flatBoost" ? boost : 0,
        duration: 0
      });
    }

    return foldCombatBuffList([...foldedStatic, ...dyn]);
  }

  function buildMonsterTemplate(monsterHrid, roomLevel) {
    const gm = labMeta.LAB_MONSTERS[monsterHrid];
    if (!gm) throw new Error(`Invalid labyrinth monster: ${monsterHrid}`);
    const resolvedRoomLevel = Math.max(
      1,
      Math.floor(Number.isFinite(Number(roomLevel)) && Number(roomLevel) > 0 ? Number(roomLevel) : 100)
    );
    const scale = resolvedRoomLevel / 100;
    const cd = gm.combatDetails;
    const levels = {
      staminaLevel: 1.0 * (cd.staminaLevel + 0.0) * scale,
      intelligenceLevel: 1.0 * (cd.intelligenceLevel + 0.0) * scale,
      attackLevel: 1.0 * (cd.attackLevel + 0.0) * scale,
      meleeLevel: 1.0 * (cd.meleeLevel + 0.0) * scale,
      defenseLevel: 1.0 * (cd.defenseLevel + 0.0) * scale,
      rangedLevel: 1.0 * (cd.rangedLevel + 0.0) * scale,
      magicLevel: 1.0 * (cd.magicLevel + 0.0) * scale
    };

    const rawStats = {
      attackInterval: 3000000000,
      foodSlots: 1,
      drinkSlots: 1,
      combatStyleHrid: cd.combatStats.combatStyleHrids[0],
      ...cd.combatStats
    };
    rawStats.armor *= scale;
    rawStats.waterResistance *= scale;
    rawStats.natureResistance *= scale;
    rawStats.fireResistance *= scale;
    for (const stat of MONSTER_OPTIONAL_STATS) {
      if (rawStats[stat] == null) rawStats[stat] = 0;
    }
    if (rawStats.attackInterval === 0) {
      rawStats.attackInterval = cd.attackInterval;
    }

    const combatStats = [];
    const combatStatsStrings = [];
    for (const [k, v] of Object.entries(rawStats)) {
      if (v === undefined || v === null) continue;
      if (typeof v === "string") combatStatsStrings.push([k, v]);
      else if (typeof v === "number") combatStats.push([k, v]);
    }

    const abilities = [];
    for (let i = 0; i < gm.abilities.length; i++) {
      const a = gm.abilities[i];
      if (a.minDifficultyTier > 0) continue;
      abilities[i] = buildAbilityRecord(a.abilityHrid, Math.max(1, Math.floor(a.level * scale)));
    }
    for (let i = 0; i < abilities.length; i++) {
      if (abilities[i] === undefined) abilities[i] = null;
    }

    const monsterMaxHp =
      10 * (10 + levels.staminaLevel) * (1 + (rawStats.maxHitpointsRatio || 0)) + (rawStats.maxHitpoints || 0);
    return {
      resolvedRoomLevel,
      monsterMaxHp,
      monsterTemplate: {
        hrid: gm.hrid,
        difficultyTier: 0,
        spec: {
          hrid: gm.hrid,
          isPlayer: false,
          classOwnedStats: true,
          levels,
          combatStats,
          combatStatsStrings,
          enrageTime: gm.enrageTime || 0,
          experience: 0,
          debuffOnLevelGap: 0,
          houseRooms: [],
          guildBuffs: [],
          achievements: null,
          zoneBuffs: [],
          extraBuffs: [],
          permanentBuffs: [],
          abilities,
          food: [null, null, null],
          drinks: [null, null, null],
          combatScrolls: []
        }
      }
    };
  }

  function getItemStat(eq, stat) {
    const raw = eq.detail.combatStats?.[stat];
    if (!raw) return 0;
    const bonus = eq.detail.combatEnhancementBonuses?.[stat] || 0;
    return raw + eq.mult * bonus;
  }

  function getItemSparseStats(eq) {
    const key = `${eq.hrid}|${eq.enhLevel}`;
    let vec = itemSparseStatsCache.get(key);
    if (!vec) {
      vec = [];
      const cs = eq.detail.combatStats;
      if (cs) {
        const bonuses = eq.detail.combatEnhancementBonuses;
        for (let i = 0; i < EQUIPMENT_COMBAT_STATS.length; i++) {
          const stat = EQUIPMENT_COMBAT_STATS[i];
          const raw = cs[stat];
          if (!raw) continue;
          const val = raw + eq.mult * (bonuses?.[stat] || 0);
          if (val !== 0) vec.push(STAT_INDEX.get(stat), val);
        }
      }
      if (itemSparseStatsCache.size >= 4096) itemSparseStatsCache.delete(itemSparseStatsCache.keys().next().value);
      itemSparseStatsCache.set(key, vec);
    }
    return vec;
  }

  function extractLevels(playerDto) {
    const l = playerDto?.levels && typeof playerDto.levels === "object" ? playerDto.levels : null;
    const readLevel = (direct, nested) => {
      const n = Number(direct ?? nested);
      return Number.isFinite(n) ? n : 1;
    };
    return {
      staminaLevel: readLevel(playerDto?.staminaLevel, l?.stamina),
      intelligenceLevel: readLevel(playerDto?.intelligenceLevel, l?.intelligence),
      attackLevel: readLevel(playerDto?.attackLevel, l?.attack),
      meleeLevel: readLevel(playerDto?.meleeLevel, l?.melee),
      defenseLevel: readLevel(playerDto?.defenseLevel, l?.defense),
      rangedLevel: readLevel(playerDto?.rangedLevel, l?.ranged),
      magicLevel: readLevel(playerDto?.magicLevel, l?.magic)
    };
  }

  function prepareCandidate(playerDto, baseIntel) {
    const rawEq = playerDto?.equipment && typeof playerDto.equipment === "object" ? playerDto.equipment : {};
    const equipKeys = isTestServer ? TEST_PLAYER_EQUIPMENT_KEYS : BASE_PLAYER_EQUIPMENT_KEYS;
    const allowedSlots = isTestServer ? TEST_EQUIPMENT_SLOT_SET : BASE_EQUIPMENT_SLOT_SET;
    const equipSlots = Object.fromEntries(equipKeys.map((k) => [k, null]));

    for (const [rawKey, entry] of Object.entries(rawEq)) {
      if (!entry) continue;
      const itemHrid = String(entry.itemHrid || entry.hrid || "");
      if (!itemHrid || itemHrid.includes("task_badge")) continue;
      const stripped = rawKey.replace(/^\/equipment_types\//, "").replace(/^\/item_locations\//, "");
      const slot = stripped === "main_hand" || stripped === "two_hand" ? "weapon" : stripped;
      if (!allowedSlots.has(slot)) continue;
      const item = itemsMap[itemHrid];
      if (!item || !item.equipmentDetail) {
        throw new Error(`No equipment found for hrid: ${itemHrid}`);
      }
      const enhLevel = clampEnhancementLevel(entry.enhancementLevel ?? 0);
      const mult = Number(enhancementTable[enhLevel] || 0);
      const itemRec = { hrid: itemHrid, detail: item.equipmentDetail, enhLevel, mult };
      if (slot === "weapon") {
        const eqType = String(item.equipmentDetail.type || "");
        if (eqType === "/equipment_types/main_hand" || eqType === "/equipment_types/two_hand") {
          equipSlots[eqType] = itemRec;
        }
      } else {
        equipSlots[`/equipment_types/${slot}`] = itemRec;
      }
    }

    if (equipSlots["/equipment_types/two_hand"]) {
      equipSlots["/equipment_types/main_hand"] = null;
      equipSlots["/equipment_types/off_hand"] = null;
    }

    const mainOrTwo = equipSlots["/equipment_types/main_hand"] || equipSlots["/equipment_types/two_hand"];
    const combatStyleHrid = mainOrTwo
      ? String(mainOrTwo.detail.combatStats?.combatStyleHrids?.[0] || "/combat_styles/smash")
      : "/combat_styles/smash";
    const damageType = mainOrTwo
      ? String(mainOrTwo.detail.combatStats?.damageType || "/damage_types/physical")
      : "/damage_types/physical";
    const attackInterval = mainOrTwo ? getItemStat(mainOrTwo, "attackInterval") : 3000000000;
    const primaryTraining = mainOrTwo
      ? String(mainOrTwo.detail.combatStats?.primaryTraining || "/skills/melee")
      : "/skills/melee";
    const charm = equipSlots["/equipment_types/charm"];
    const focusTraining = charm ? String(charm.detail.combatStats?.focusTraining || "") : "";
    const twoHandHrid = equipSlots["/equipment_types/two_hand"]?.hrid || null;

    const stats = new Float64Array(NUMERIC_STAT_NAMES.length);
    stats[STAT_INDEX.get("attackInterval")] = attackInterval;

    for (const eq of Object.values(equipSlots)) {
      if (!eq) continue;
      const sparse = getItemSparseStats(eq);
      for (let i = 0; i < sparse.length; i += 2) {
        stats[sparse[i]] += sparse[i + 1];
      }
    }

    let optMask = 0x03;
    let testStats = null;
    if (isTestServer) {
      testStats = new Float64Array(TEST_STAT_NAMES.length);
      for (const eq of Object.values(equipSlots)) {
        if (!eq) continue;
        for (let i = 0; i < TEST_STAT_NAMES.length; i++) {
          const val = getItemStat(eq, TEST_STAT_NAMES[i]);
          if (val) testStats[i] += val;
        }
      }
      const slottedTalismans = Array.isArray(playerDto?.slottedTalismans)
        ? playerDto.slottedTalismans
        : Array.isArray(playerDto?.talismans?.slots)
          ? playerDto.talismans.slots
          : null;
      if (slottedTalismans && slottedTalismans.length > 0) {
        const talismanStats = computeTalismanCombatStats(
          slottedTalismans,
          testStats[TEST_STAT_INDEX.get("talismanSlots")],
          testStats[TEST_STAT_INDEX.get("talismanPower")],
          talismanModifierDetailMap
        );
        for (const [stat, val] of Object.entries(talismanStats)) {
          if (!val) continue;
          if (STAT_INDEX.has(stat)) {
            stats[STAT_INDEX.get(stat)] += val;
          } else if (TEST_STAT_INDEX.has(stat)) {
            testStats[TEST_STAT_INDEX.get(stat)] += val;
          }
        }
      }
      optMask |= LAB_OPT_TEST_STATS;
    }

    stats[STAT_INDEX.get("taskDamage")] = 0;

    const pouch = equipSlots["/equipment_types/pouch"];
    stats[STAT_INDEX.get("foodSlots")] = pouch ? 1 + getItemStat(pouch, "foodSlots") : 1;
    stats[STAT_INDEX.get("drinkSlots")] = pouch ? 1 + getItemStat(pouch, "drinkSlots") : 1;

    const triggerMap = {};
    if (playerDto?.triggerMap && typeof playerDto.triggerMap === "object") {
      for (const [k, v] of Object.entries(playerDto.triggerMap)) {
        const key = String(k || "");
        if (!key || key.startsWith("/items/")) continue;
        triggerMap[key] = sanitizeTriggers(v);
      }
    }

    const abilityEntries = [null, null, null, null, null];
    for (let i = 0; i < 5; i++) {
      const ab = playerDto?.abilities?.[i];
      if (!ab) continue;
      const abilityHrid = String(ab.abilityHrid || ab.hrid || "");
      const abilityLevel = Number(ab.level ?? 1);
      if (abilityHrid && Number.isFinite(abilityLevel) && abilityLevel > 0 && baseIntel >= (slotReqs[i + 1] ?? 1)) {
        let customTriggers = null;
        if (Array.isArray(ab.triggers)) {
          customTriggers = sanitizeTriggers(ab.triggers);
        } else if (Object.prototype.hasOwnProperty.call(triggerMap, abilityHrid)) {
          customTriggers = triggerMap[abilityHrid];
        }
        abilityEntries[i] = { hrid: abilityHrid, level: abilityLevel, customTriggers };
      }
    }

    return {
      hrid: playerDto?.hrid ? String(playerDto.hrid) : "player1",
      twoHandHrid,
      combatStyleHrid,
      damageType,
      primaryTraining,
      focusTraining,
      optMask,
      stats,
      testStats,
      abilityEntries
    };
  }

  function resolveCommunityWisdom(communityBuffs) {
    const src = communityBuffs && typeof communityBuffs === "object" ? communityBuffs : null;
    if (!src) return 0;
    let total = src.mooPass ? 0.05 : 0;
    let comExp = 0;
    if (src.experience && typeof src.experience === "object") {
      const lv = Number(src.experience.level ?? 0);
      if (src.experience.enabled !== false && Number.isFinite(lv) && lv > 0) {
        comExp = Math.min(20, Math.max(1, Math.round(lv)));
      }
    } else if (Array.isArray(src.buffs)) {
      const hit = src.buffs.find((b) => b?.hrid === "/community_buff_types/experience");
      const lv = Number(hit?.level ?? 0);
      if (Number.isFinite(lv) && lv > 0) comExp = Math.min(20, Math.max(1, Math.round(lv)));
    } else {
      const lv = Number(src.comExp ?? 0);
      const enabled = src.comExpEnabled !== undefined ? Boolean(src.comExpEnabled) : lv > 0;
      if (enabled && Number.isFinite(lv) && lv > 0) comExp = Math.min(20, Math.max(1, Math.round(lv)));
    }
    if (comExp > 0) total += 0.2 + 0.005 * (comExp - 1);
    return total;
  }

  function computeXpContext(playerDto, cand, crates, shopUpgrades, roomLevel) {
    let coffeeHrid = "";
    if (Array.isArray(crates)) {
      for (const h of crates) {
        if (LABYRINTH_COFFEE_CRATE_SPECS[h]) coffeeHrid = h;
      }
    } else if (crates && typeof crates === "object") {
      coffeeHrid = String(crates.coffee || crates.coffeeCrateItemHrid || "");
    }
    const coffeeWisdom = LABYRINTH_COFFEE_CRATE_SPECS[coffeeHrid]?.wisdom || 0;
    const expSpec = COMBAT_LABYRINTH_SHOP_UPGRADES[4];
    const expShopLv = readShopUpgradeLevel(shopUpgrades, expSpec);
    let wisdom = coffeeWisdom + expShopLv * expSpec.perLevel + resolveCommunityWisdom(playerDto?.communityBuffs);

    const addWisdom = (buffs, level) => {
      if (!(level > 0)) return;
      for (const b of buffs || []) {
        if (b.typeHrid === "/buff_types/wisdom") {
          wisdom += (b.flatBoost || 0) + (level - 1) * (b.flatBoostLevelBonus || 0);
        }
      }
    };
    for (const [id, lv] of Object.entries(playerDto?.houseRooms || {})) {
      const level = Math.max(0, Math.floor(Number(lv) || 0));
      addWisdom(labMeta.HOUSE_ROOMS[id]?.globalBuffs, level);
    }
    for (const [id, lv] of Object.entries(playerDto?.guildBuffs || {})) {
      const meta = labMeta.GUILD_BUFFS[id];
      if (!meta) continue;
      const level = Math.min(meta.maxLevel, Math.max(0, Math.floor(Number(lv) || 0)));
      addWisdom(meta.buffs, level);
    }
    const achievements = playerDto?.achievements || {};
    for (const t of Object.values(labMeta.ACH_TIERS)) {
      if (t.requirements.every((id) => achievements[id])) addWisdom([t.buff], 1);
    }

    const primary = String(cand.primaryTraining || "/skills/melee")
      .split("/")
      .at(-1);
    const styleEntry = labMeta.COMBAT_STYLE_EXP_MAP.find(([k]) => k === cand.combatStyleHrid);
    const styleSkills = styleEntry ? styleEntry[1] : ["/skills/attack", "/skills/melee"];
    const focusHrid = String(cand.focusTraining || "");
    const focusInStyle = Boolean(focusHrid && styleSkills.includes(focusHrid));
    const focusSkill = focusInStyle ? focusHrid.split("/").at(-1) : "";

    const combatExp = cand.stats[STAT_INDEX.get("combatExperience")] || 0;
    const resolvedRoomLevel = Math.max(1, Math.floor(Number(roomLevel) || 100));
    const baseUnit = resolvedRoomLevel * LABYRINTH_XP_PER_ROOM_LEVEL * (1 + wisdom + combatExp);
    const skillRates = new Float64Array(SKILLS.length);
    for (let i = 0; i < SKILLS.length; i++) {
      const sk = SKILLS[i];
      const share =
        (sk === primary ? 0.3 : 0) +
        (focusInStyle
          ? sk === focusSkill
            ? 0.7
            : 0
          : styleSkills.includes(`/skills/${sk}`)
            ? 0.7 / styleSkills.length
            : 0);
      const skillExp = cand.stats[STAT_INDEX.get(`${sk}Experience`)] || 0;
      skillRates[i] = share * (1 + skillExp);
    }
    return { baseUnit, skillRates };
  }

  function encodeBatch(cand, seeds, resumeState = null) {
    const strList = [];
    const strMap = new Map();
    const intern = (s) => {
      const text = String(s ?? "");
      let idx = strMap.get(text);
      if (idx === undefined) {
        idx = strList.length;
        strMap.set(text, idx);
        strList.push(text);
      }
      return idx;
    };
    const optIntern = (s) => (s === undefined || s === null || s === "" ? -1 : intern(s));

    const abilityList = [];
    const abilityMap = new Map();
    const internAbility = (entry) => {
      if (!entry) return -1;
      const key = `${entry.hrid}|${entry.level}|${entry.customTriggers ? JSON.stringify(entry.customTriggers) : "DEF"}`;
      let idx = abilityMap.get(key);
      if (idx === undefined) {
        const rec = buildAbilityRecord(entry.hrid, entry.level, entry.customTriggers);
        idx = abilityList.length;
        abilityMap.set(key, idx);
        abilityList.push(rec);
        intern(rec.hrid);
        for (const eff of rec.abilityEffects) {
          intern(eff.targetType);
          intern(eff.effectType);
          optIntern(eff.combatStyleHrid);
          optIntern(eff.damageType);
          for (const b of eff.buffs) {
            intern(b.uniqueHrid);
            intern(b.typeHrid);
            intern(b.multiplierForSkillHrid);
          }
        }
        for (const t of rec.triggers) {
          intern(t.dependencyHrid);
          intern(t.conditionHrid);
          intern(t.comparatorHrid);
        }
      }
      return idx;
    };

    const ref = {
      hridIdx: optIntern(cand.hrid),
      twoHandIdx: optIntern(cand.twoHandHrid),
      styleIdx: intern(cand.combatStyleHrid),
      dmgIdx: intern(cand.damageType),
      primIdx: intern(cand.primaryTraining),
      focusIdx: intern(cand.focusTraining),
      abIndices: cand.abilityEntries.map(internAbility),
      cand
    };

    const internResumeUnit = (u) => {
      if (!u) return;
      if (u.action?.kind === "abilityCast" && u.action.abilityHrid) intern(u.action.abilityHrid);
      for (const cd of u.abilityCooldowns || []) {
        if (cd?.abilityHrid) intern(cd.abilityHrid);
      }
      for (const b of u.buffs || []) {
        if (b?.uniqueHrid && b?.typeHrid) {
          intern(b.uniqueHrid);
          intern(b.typeHrid);
        }
      }
    };
    if (resumeState) {
      internResumeUnit(resumeState.player);
      internResumeUnit(resumeState.monster);
      for (const d of resumeState.dots || []) {
        if (d?.combatStyleHrid) intern(d.combatStyleHrid);
      }
    }

    const w = new ByteWriter(1024 + seeds.length * 4 + strList.length * 32 + abilityList.length * 256);
    w.u32(resumeState ? REQ_RESUME_MAGIC : REQ_MAGIC);
    w.u16(PROTOCOL_VERSION);
    w.u16(0);
    w.u32(1);
    w.u32(seeds.length);
    for (let i = 0; i < seeds.length; i++) w.u32(seeds[i]);

    w.u32(strList.length);
    for (const s of strList) {
      const encoded = textEncoder.encode(s);
      w.u16(encoded.length);
      w.bytes(encoded);
    }

    w.u32(abilityList.length);
    for (const ab of abilityList) {
      w.u32(intern(ab.hrid));
      w.f64(ab.level);
      w.f64(ab.manaCost);
      w.f64(ab.cooldownDuration);
      w.f64(ab.castDuration);
      w.u8((ab.isSpecialAbility ? 1 : 0) | (ab.isCharged ? 2 : 0));
      w.optF64(ab.lastUsed);
      w.u16(ab.abilityEffects.length);
      for (const eff of ab.abilityEffects) {
        w.u32(intern(eff.targetType));
        w.u32(intern(eff.effectType));
        w.i32(optIntern(eff.combatStyleHrid));
        w.i32(optIntern(eff.damageType));
        w.f64(eff.damageFlat);
        w.f64(eff.damageRatio);
        w.f64(eff.bonusAccuracyRatio);
        w.f64(eff.armorDamageRatio);
        let optMask = 0;
        const opts = [
          eff.damageOverTimeRatio,
          eff.damageOverTimeDuration,
          eff.hpDrainRatio,
          eff.pierceChance,
          eff.blindChance,
          eff.blindDuration,
          eff.silenceChance,
          eff.silenceDuration,
          eff.stunChance,
          eff.stunDuration,
          eff.spendHpRatio
        ];
        for (let b = 0; b < opts.length; b++) {
          if (opts[b] !== undefined && opts[b] !== null) optMask |= 1 << b;
        }
        const hasOverallResRatio =
          eff.overallResistanceDamageRatio != null && Number(eff.overallResistanceDamageRatio) !== 0;
        if (hasOverallResRatio) optMask |= 1 << 11;
        const hasBuffFlags = eff.buffs.some((buf) => Boolean(buf.isPerDamageDealt));
        if (hasBuffFlags) optMask |= 1 << 12;
        w.u16(optMask);
        for (let b = 0; b < opts.length; b++) {
          if (optMask & (1 << b)) w.f64(opts[b]);
        }
        if (hasOverallResRatio) w.f64(Number(eff.overallResistanceDamageRatio));
        w.u16(eff.buffs.length);
        for (const buf of eff.buffs) {
          w.u32(intern(buf.uniqueHrid));
          w.u32(intern(buf.typeHrid));
          w.f64(buf.ratioBoost);
          w.f64(buf.flatBoost);
          w.optF64(buf.duration);
          w.optF64(buf.startTime);
          w.u32(intern(buf.multiplierForSkillHrid));
          w.f64(buf.multiplierPerSkillLevel);
          if (hasBuffFlags) w.u8(buf.isPerDamageDealt ? 1 : 0);
        }
      }
      w.u16(ab.triggers.length);
      for (const t of ab.triggers) {
        w.u32(intern(t.dependencyHrid));
        w.u32(intern(t.conditionHrid));
        w.u32(intern(t.comparatorHrid));
        w.f64(t.value);
        w.u8(t.isSingleTarget ? 1 : 0);
      }
    }

    w.u32(0);
    w.u32(seeds.length);
    w.i32(ref.hridIdx);
    w.i32(ref.twoHandIdx);
    w.u32(ref.styleIdx);
    w.u32(ref.dmgIdx);
    w.u32(ref.primIdx);
    w.u32(ref.focusIdx);
    for (let s = 0; s < 5; s++) w.i32(ref.abIndices[s]);
    w.u8(ref.cand.optMask);
    const st = ref.cand.stats;
    for (let s = 0; s < st.length; s++) w.f64(st[s]);
    if (ref.cand.testStats) {
      for (let s = 0; s < ref.cand.testStats.length; s++) w.f64(ref.cand.testStats[s]);
    }

    if (resumeState) {
      const writeResumeUnit = (u) => {
        const curHp =
          u?.currentHp !== null && u?.currentHp !== undefined && Number.isFinite(Number(u.currentHp))
            ? Number(u.currentHp)
            : null;
        const curMp =
          u?.currentMp !== null && u?.currentMp !== undefined && Number.isFinite(Number(u.currentMp))
            ? Number(u.currentMp)
            : null;
        w.optF64(curHp);
        w.optF64(curMp);
        w.f64(Math.max(0, Number(u?.stunRemainingSeconds || 0)) * 1e9);
        w.f64(Math.max(0, Number(u?.blindRemainingSeconds || 0)) * 1e9);
        w.f64(Math.max(0, Number(u?.silenceRemainingSeconds || 0)) * 1e9);
        w.f64(Math.max(0, Number(u?.furyStacks || 0)));
        w.f64(Math.max(0, Number(u?.furyRemainingSeconds || 0)) * 1e9);
        w.f64(Math.max(0, Number(u?.curseStacks || 0)));
        w.f64(Math.max(0, Number(u?.curseRemainingSeconds || 0)) * 1e9);
        w.f64(Math.max(0, Number(u?.weakenStacks || 0)));
        w.f64(Math.max(0, Number(u?.weakenRemainingSeconds || 0)) * 1e9);
        const act = u?.action;
        if (act?.kind === "autoAttack" && Number.isFinite(Number(act.remainingSeconds))) {
          w.u8(1);
          w.f64(Math.max(0, Number(act.remainingSeconds)) * 1e9);
        } else if (act?.kind === "abilityCast" && act.abilityHrid && Number.isFinite(Number(act.remainingSeconds))) {
          w.u8(2);
          w.u32(intern(act.abilityHrid));
          w.f64(Math.max(0, Number(act.remainingSeconds)) * 1e9);
        } else {
          w.u8(0);
        }
        const cds = (u?.abilityCooldowns || []).filter(
          (c) => c?.abilityHrid && Number.isFinite(Number(c.remainingSeconds))
        );
        w.u16(cds.length);
        for (const c of cds) {
          w.u32(intern(c.abilityHrid));
          w.f64(Math.max(0, Number(c.remainingSeconds)) * 1e9);
        }
        const buffs = (u?.buffs || []).filter(
          (b) =>
            b?.uniqueHrid &&
            b?.typeHrid &&
            Number.isFinite(Number(b.remainingSeconds)) &&
            Number(b.remainingSeconds) > 0
        );
        w.u16(buffs.length);
        for (const b of buffs) {
          w.u32(intern(b.uniqueHrid));
          w.u32(intern(b.typeHrid));
          w.f64(Number(b.ratioBoost || 0));
          w.f64(Number(b.flatBoost || 0));
          w.f64(Number(b.remainingSeconds) * 1e9);
        }
      };

      w.f64(Math.max(0, Number(resumeState.elapsedSeconds || 0)) * 1e9);
      const nextRegenSec =
        resumeState.nextRegenSeconds !== null &&
        resumeState.nextRegenSeconds !== undefined &&
        Number.isFinite(Number(resumeState.nextRegenSeconds))
          ? Number(resumeState.nextRegenSeconds) * 1e9
          : null;
      w.optF64(nextRegenSec);
      writeResumeUnit(resumeState.player);
      writeResumeUnit(resumeState.monster);
      const dots = (resumeState.dots || []).filter(
        (d) => d && Number(d.totalDamage) > 0 && Number(d.totalTicks) >= Number(d.currentTick || 1)
      );
      w.u16(dots.length);
      for (const d of dots) {
        w.u8((d.sourceIsPlayer ? 1 : 0) | (d.targetIsPlayer ? 2 : 0));
        w.f64(Math.max(0, Number(d.nextTickRemainingSeconds || 0)) * 1e9);
        w.f64(Number(d.totalDamage));
        w.f64(Number(d.totalTicks));
        w.f64(Number(d.currentTick || 1));
        w.i32(optIntern(d.combatStyleHrid));
      }
    }
    return w.finish();
  }

  function ensureScene(monsterHrid, roomLevel, playerDto, crates, shopUpgrades) {
    const playerLevels = extractLevels(playerDto);
    const foldedExtraBuffs = buildStaticAndLabExtraBuffs(
      playerDto?.houseRooms,
      playerDto?.guildBuffs,
      playerDto?.achievements,
      crates,
      shopUpgrades
    );
    const { resolvedRoomLevel, monsterMaxHp, monsterTemplate } = buildMonsterTemplate(monsterHrid, roomLevel);
    const sceneSpec = {
      monsterHrid,
      roomLevel: resolvedRoomLevel,
      monsterMaxHp,
      defaultPlayerHrid: playerDto?.hrid ? String(playerDto.hrid) : "player1",
      playerLevels,
      foldedExtraBuffs,
      monsterTemplate,
      blazeAbility: blazeTemplate,
      bloomAbility: bloomTemplate,
      combatStyleSkillExpMap: labMeta.COMBAT_STYLE_EXP_MAP,
      ...(isTestServer ? { testRules: true } : {})
    };
    const sceneJson = JSON.stringify(sceneSpec);
    const sceneHash = hashSceneKey(sceneJson);
    if (!preparedScenes.has(sceneHash) || !wasmHasScene(sceneHash)) {
      wasmPrepareScene(sceneHash, sceneJson);
      if (preparedScenes.size >= 64) preparedScenes.delete(preparedScenes.keys().next().value);
      preparedScenes.set(sceneHash, { baseIntel: playerLevels.intelligenceLevel });
    }
    return { sceneHash, baseIntel: playerLevels.intelligenceLevel };
  }

  function runSingleSimulation(params) {
    const playerDto = params.playerDto || {};
    const monsterHrid = String(params.monsterHrid || "");
    const roomLevel = Math.max(1, Math.floor(Number(params.mazeDifficulty ?? params.roomLevel) || 1));
    const trials = Math.max(1, Math.min(3000, Math.floor(Number(params.trials) || 1)));
    const baseSeed = Number.isSafeInteger(params.seed) ? params.seed : DEFAULT_BASE_SEED;
    const startIndex = Math.max(0, Math.floor(Number(params.startIndex) || 0));
    const crates = params.mazeCrateItemHrids ?? params.crates ?? [];
    const shopUpgrades = params.shopUpgrades ?? playerDto.labyrinthUpgrades ?? {};

    const trialSeeds =
      Array.isArray(params.seeds) && params.seeds.length === trials
        ? Uint32Array.from(params.seeds, (x) => Number(x) >>> 0)
        : deriveLabyrinthSeeds(baseSeed, Math.max(2, startIndex + trials)).subarray(startIndex, startIndex + trials);

    const { sceneHash, baseIntel } = ensureScene(monsterHrid, roomLevel, playerDto, crates, shopUpgrades);
    const cand = prepareCandidate(playerDto, baseIntel);
    const reqBytes = encodeBatch(cand, trialSeeds);
    const resBytes = wasmEvaluateBatch(sceneHash, reqBytes);

    const view = new DataView(resBytes.buffer, resBytes.byteOffset, resBytes.byteLength);
    const magic = view.getUint32(0, true);
    if (magic !== RES_MAGIC) throw new Error(`Invalid WASM response magic: 0x${magic.toString(16)}`);
    const completedTrials = view.getUint32(12, true);
    if (completedTrials !== trials) throw new Error("战斗引擎未完成请求场数");

    let off = 24;
    const outcomes = new Uint8Array(resBytes.buffer, resBytes.byteOffset + off, completedTrials);
    off += completedTrials;
    if (off & 1) off += 1;
    const flags = new Uint16Array(completedTrials);
    for (let i = 0; i < completedTrials; i++, off += 2) flags[i] = view.getUint16(off, true);
    if (off & 7) off += 8 - (off & 7);
    const durationsSec = new Float64Array(completedTrials);
    for (let i = 0; i < completedTrials; i++, off += 8) durationsSec[i] = view.getFloat64(off, true) / 1e9;

    const { baseUnit, skillRates } = computeXpContext(playerDto, cand, crates, shopUpgrades, roomLevel);
    const xpTotals = new Float64Array(SKILLS.length);

    let successes = 0;
    let failedByDeath = 0;
    let failedByTimeout = 0;
    let totalSpentSeconds = 0;
    let minElapsedSeconds = Infinity;
    let maxElapsedSeconds = 0;
    const isWinArr = new Uint8Array(completedTrials);

    for (let i = 0; i < completedTrials; i++) {
      const o = outcomes[i];
      const f = flags[i];
      const isWin = o === OUTCOME_WIN || (f & FLAG_MUTUAL_KILL) !== 0;
      const dur = durationsSec[i];
      totalSpentSeconds += dur;
      if (dur < minElapsedSeconds) minElapsedSeconds = dur;
      if (dur > maxElapsedSeconds) maxElapsedSeconds = dur;
      if (isWin) {
        isWinArr[i] = 1;
        successes += 1;
        for (let s = 0; s < SKILLS.length; s++) {
          xpTotals[s] += baseUnit * skillRates[s];
        }
      } else if (o === OUTCOME_DEFEAT) {
        failedByDeath += 1;
      } else {
        failedByTimeout += 1;
      }
    }

    const meanT = totalSpentSeconds / completedTrials;
    const meanY = successes / completedTrials;
    let durationM2SecondsSquared = 0;
    let durationSuccessComomentSeconds = 0;
    for (let i = 0; i < completedTrials; i++) {
      const dt = durationsSec[i] - meanT;
      durationM2SecondsSquared += dt * dt;
      durationSuccessComomentSeconds += dt * (isWinArr[i] - meanY);
    }

    const xpBySkill = {};
    for (let s = 0; s < SKILLS.length; s++) xpBySkill[SKILLS[s]] = xpTotals[s];

    return {
      trials: completedTrials,
      completedTrials,
      successes,
      failedByDeath,
      failedByTimeout,
      clearChance: completedTrials > 0 ? successes / completedTrials : 0,
      totalSpentSeconds,
      minElapsedSeconds: completedTrials > 0 ? minElapsedSeconds : 0,
      maxElapsedSeconds: completedTrials > 0 ? maxElapsedSeconds : 0,
      durationM2SecondsSquared,
      durationSuccessComomentSeconds,
      expectedSecondsPerClear: successes > 0 ? totalSpentSeconds / successes : Infinity,
      experienceGained: { [cand.hrid]: xpBySkill },
      firstRunDebug: null
    };
  }

  function runResumeSimulation(params) {
    const playerDto = params.playerDto || {};
    const monsterHrid = String(params.monsterHrid || "");
    const roomLevel = Math.max(1, Math.floor(Number(params.mazeDifficulty ?? params.roomLevel) || 1));
    const trials = Math.max(1, Math.min(10000, Math.floor(Number(params.trials) || 4000)));
    const baseSeed = Number.isSafeInteger(params.seed) ? params.seed : DEFAULT_BASE_SEED;
    const startIndex = Math.max(0, Math.floor(Number(params.startIndex) || 0));
    const crates = params.mazeCrateItemHrids ?? params.crates ?? [];
    const shopUpgrades = params.shopUpgrades ?? playerDto.labyrinthUpgrades ?? {};
    const resumeState = params.resumeState && typeof params.resumeState === "object" ? params.resumeState : {};
    const elapsedSeconds = Math.max(0, Math.min(120, Number(resumeState.elapsedSeconds || 0)));

    const trialSeeds =
      Array.isArray(params.seeds) && params.seeds.length === trials
        ? Uint32Array.from(params.seeds, (x) => Number(x) >>> 0)
        : deriveLabyrinthSeeds(baseSeed, Math.max(2, startIndex + trials)).subarray(startIndex, startIndex + trials);

    const { sceneHash, baseIntel } = ensureScene(monsterHrid, roomLevel, playerDto, crates, shopUpgrades);
    const cand = prepareCandidate(playerDto, baseIntel);
    const reqBytes = encodeBatch(cand, trialSeeds, resumeState);
    const resBytes = wasmEvaluateResume(sceneHash, reqBytes);

    const view = new DataView(resBytes.buffer, resBytes.byteOffset, resBytes.byteLength);
    const magic = view.getUint32(0, true);
    if (magic !== RES_MAGIC) throw new Error(`Invalid WASM response magic: 0x${magic.toString(16)}`);
    const completedTrials = view.getUint32(12, true);
    if (completedTrials !== trials) throw new Error("战斗引擎未完成续算场数");

    let off = 24;
    const outcomes = new Uint8Array(resBytes.buffer, resBytes.byteOffset + off, completedTrials);
    off += completedTrials;
    if (off & 1) off += 1;
    const flags = new Uint16Array(completedTrials);
    for (let i = 0; i < completedTrials; i++, off += 2) flags[i] = view.getUint16(off, true);
    if (off & 7) off += 8 - (off & 7);
    const durationsSec = new Float64Array(completedTrials);
    for (let i = 0; i < completedTrials; i++, off += 8) durationsSec[i] = view.getFloat64(off, true) / 1e9;

    let successes = 0;
    let failedByDeath = 0;
    let failedByTimeout = 0;
    let totalSpentSeconds = 0;
    let totalRemainingSpentSeconds = 0;
    let totalWinRemainingSeconds = 0;
    let minElapsedSeconds = Infinity;
    let maxElapsedSeconds = 0;
    const isWinArr = new Uint8Array(completedTrials);
    const remArr = new Float64Array(completedTrials);

    for (let i = 0; i < completedTrials; i++) {
      const o = outcomes[i];
      const f = flags[i];
      const isWin = o === OUTCOME_WIN || (f & FLAG_MUTUAL_KILL) !== 0;
      const dur = durationsSec[i];
      const rem = Math.max(0, dur - elapsedSeconds);
      remArr[i] = rem;
      totalSpentSeconds += dur;
      totalRemainingSpentSeconds += rem;
      if (dur < minElapsedSeconds) minElapsedSeconds = dur;
      if (dur > maxElapsedSeconds) maxElapsedSeconds = dur;
      if (isWin) {
        isWinArr[i] = 1;
        successes += 1;
        totalWinRemainingSeconds += rem;
      } else if (o === OUTCOME_DEFEAT) {
        failedByDeath += 1;
      } else {
        failedByTimeout += 1;
      }
    }

    const meanT = totalSpentSeconds / completedTrials;
    const meanRem = totalRemainingSpentSeconds / completedTrials;
    const meanY = successes / completedTrials;
    let durationM2SecondsSquared = 0;
    let durationSuccessComomentSeconds = 0;
    let remainingM2SecondsSquared = 0;
    for (let i = 0; i < completedTrials; i++) {
      const dt = durationsSec[i] - meanT;
      durationM2SecondsSquared += dt * dt;
      durationSuccessComomentSeconds += dt * (isWinArr[i] - meanY);
      const dr = remArr[i] - meanRem;
      remainingM2SecondsSquared += dr * dr;
    }

    return {
      trials: completedTrials,
      completedTrials,
      successes,
      failedByDeath,
      failedByTimeout,
      clearChance: completedTrials > 0 ? successes / completedTrials : 0,
      deathRate: completedTrials > 0 ? failedByDeath / completedTrials : 0,
      timeoutRate: completedTrials > 0 ? failedByTimeout / completedTrials : 0,
      elapsedSeconds,
      totalSpentSeconds,
      totalRemainingSpentSeconds,
      meanRemainingSpentSeconds: meanRem,
      meanWinRemainingSeconds: successes > 0 ? totalWinRemainingSeconds / successes : Math.max(0, 120 - elapsedSeconds),
      remainingM2SecondsSquared,
      minElapsedSeconds: completedTrials > 0 ? minElapsedSeconds : 0,
      maxElapsedSeconds: completedTrials > 0 ? maxElapsedSeconds : 0,
      durationM2SecondsSquared,
      durationSuccessComomentSeconds
    };
  }

  function hasNonEmptyMap(map) {
    return Boolean(map && typeof map === "object" && Object.keys(map).length > 0);
  }

  function mergeFallbackMaps(gameData, originalMaps) {
    const base = originalMaps || {};
    const live = gameData || {};
    itemsMap = { ...(base.itemDetailMap || {}), ...(live.itemDetailMap || {}) };
    abilitiesMap = { ...(base.abilityDetailMap || {}), ...(live.abilityDetailMap || {}) };
    enhancementTable =
      live.enhancementLevelTotalBonusMultiplierTable || base.enhancementLevelTotalBonusMultiplierTable || [];
    slotReqs = live.abilitySlotsLevelRequirementList || base.abilitySlotsLevelRequirementList || [0, 1, 1, 20, 50, 90];
    labMeta = base.LAB_META;
    if (!labMeta) throw new Error("Missing embedded LAB_META");
    if (base.ENGINE_STAT_LISTS && typeof base.ENGINE_STAT_LISTS === "object") {
      if (
        Array.isArray(base.ENGINE_STAT_LISTS.NUMERIC_STAT_NAMES) &&
        base.ENGINE_STAT_LISTS.NUMERIC_STAT_NAMES.length
      ) {
        NUMERIC_STAT_NAMES = base.ENGINE_STAT_LISTS.NUMERIC_STAT_NAMES.slice();
        STAT_INDEX = new Map(NUMERIC_STAT_NAMES.map((name, i) => [name, i]));
      }
      if (Array.isArray(base.ENGINE_STAT_LISTS.TEST_STAT_NAMES) && base.ENGINE_STAT_LISTS.TEST_STAT_NAMES.length) {
        TEST_STAT_NAMES = base.ENGINE_STAT_LISTS.TEST_STAT_NAMES.slice();
        TEST_STAT_INDEX = new Map(TEST_STAT_NAMES.map((name, i) => [name, i]));
      }
      if (
        Array.isArray(base.ENGINE_STAT_LISTS.EQUIPMENT_COMBAT_STATS) &&
        base.ENGINE_STAT_LISTS.EQUIPMENT_COMBAT_STATS.length
      ) {
        EQUIPMENT_COMBAT_STATS = base.ENGINE_STAT_LISTS.EQUIPMENT_COMBAT_STATS.slice();
      }
      if (
        Array.isArray(base.ENGINE_STAT_LISTS.MONSTER_OPTIONAL_STATS) &&
        base.ENGINE_STAT_LISTS.MONSTER_OPTIONAL_STATS.length
      ) {
        MONSTER_OPTIONAL_STATS = base.ENGINE_STAT_LISTS.MONSTER_OPTIONAL_STATS.slice();
      }
    }

    const hasLiveMaps = Boolean(live.itemDetailMap || live.combatMonsterDetailMap || live.abilityDetailMap);
    if (typeof live.testRules === "boolean") {
      isTestServer = live.testRules;
    } else if (live.testServer === true) {
      isTestServer = true;
    } else if (hasLiveMaps) {
      const hasLiveV2 = Boolean(
        (live.talismanInfo && typeof live.talismanInfo === "object") ||
        hasNonEmptyMap(live.talismanModifierDetailMap) ||
        live.itemDetailMap?.["/items/talisman_belt"] ||
        live.combatTriggerConditionDetailMap?.["/combat_trigger_conditions/boss_status"]
      );
      isTestServer = hasLiveV2 || !live.itemDetailMap;
    } else {
      isTestServer = base.testRules !== false;
    }

    talismanModifierDetailMap = isTestServer
      ? { ...(base.talismanModifierDetailMap || {}), ...(live.talismanModifierDetailMap || {}) }
      : {};
    extraTriggerConds = isTestServer
      ? { ...(base.triggerConditions || {}), ...(live.combatTriggerConditionDetailMap || {}) }
      : {};

    // Upgrade embedded LAB_META defaults to live v1.20261223.0 and refresh from initClientData when present.
    const nextMonsters = { ...(labMeta.LAB_MONSTERS || {}) };
    if (isTestServer) {
      if (nextMonsters["/monsters/mimic"]?.combatDetails?.combatStats) {
        const m = nextMonsters["/monsters/mimic"];
        const cd = m.combatDetails;
        nextMonsters["/monsters/mimic"] = {
          ...m,
          combatDetails: {
            ...cd,
            currentHitpoints: 4400,
            maxHitpoints: 4400,
            attackInterval: 1428571428,
            stabMaxDamage: 110,
            combatStats: {
              ...cd.combatStats,
              attackInterval: 1500000000,
              maxHitpointsRatio: 3,
              stabDamage: 0
            }
          }
        };
      }
      for (const hrid of ["/monsters/siren", "/monsters/salamander", "/monsters/dryad"]) {
        const m = nextMonsters[hrid];
        if (m?.combatDetails?.combatStats && m.combatDetails.combatStats.autoAttackDamage == null) {
          nextMonsters[hrid] = {
            ...m,
            combatDetails: {
              ...m.combatDetails,
              combatStats: {
                ...m.combatDetails.combatStats,
                autoAttackDamage: -0.5
              }
            }
          };
        }
      }
    }
    if (live.combatMonsterDetailMap && typeof live.combatMonsterDetailMap === "object") {
      for (const hrid of Object.keys(nextMonsters)) {
        const liveMon = live.combatMonsterDetailMap[hrid];
        if (liveMon && liveMon.combatDetails) nextMonsters[hrid] = liveMon;
      }
    }

    const nextAchTiers = {};
    for (const [tierHrid, tierDef] of Object.entries(labMeta.ACH_TIERS || {})) {
      nextAchTiers[tierHrid] = {
        buff: tierDef?.buff ? { ...tierDef.buff } : null,
        requirements: Array.isArray(tierDef?.requirements) ? tierDef.requirements.slice() : []
      };
    }
    const appendAchReqs = (tierHrid, reqs) => {
      const tier = nextAchTiers[tierHrid];
      if (!tier) return;
      const set = new Set(tier.requirements);
      for (const r of reqs) set.add(r);
      tier.requirements = [...set].sort();
    };
    if (isTestServer) {
      appendAchReqs("/achievement_tiers/elite", [
        "/achievements/create_talisman",
        "/achievements/equip_belt",
        "/achievements/gather_level_100_resource"
      ]);
      appendAchReqs("/achievement_tiers/champion", [
        "/achievements/clear_constellation_temple",
        "/achievements/defeat_elder_dragon",
        "/achievements/equip_explorers_equipment",
        "/achievements/upgrade_talisman_to_4_modifiers"
      ]);
    }
    if (hasNonEmptyMap(live.achievementDetailMap) || hasNonEmptyMap(live.achievementTierDetailMap)) {
      const byTier = new Map();
      if (hasNonEmptyMap(live.achievementDetailMap)) {
        for (const ach of Object.values(live.achievementDetailMap)) {
          if (!ach?.hrid || !ach?.tierHrid) continue;
          if (!byTier.has(ach.tierHrid)) byTier.set(ach.tierHrid, []);
          byTier.get(ach.tierHrid).push(ach.hrid);
        }
      }
      const tierHrids = new Set([
        ...Object.keys(nextAchTiers),
        ...Object.keys(live.achievementTierDetailMap || {}),
        ...byTier.keys()
      ]);
      for (const tierHrid of tierHrids) {
        const liveTier = live.achievementTierDetailMap?.[tierHrid];
        const prevTier = nextAchTiers[tierHrid];
        const reqs = byTier.has(tierHrid) ? [...new Set(byTier.get(tierHrid))].sort() : prevTier?.requirements || [];
        const buff = liveTier?.buff || prevTier?.buff || null;
        if (buff) {
          nextAchTiers[tierHrid] = { buff, requirements: reqs };
        }
      }
    }

    const nextGuildBuffs = { ...(labMeta.GUILD_BUFFS || {}) };
    if (isTestServer && nextGuildBuffs["/guild_buffs/rarity_combat"]?.buffs?.length) {
      nextGuildBuffs["/guild_buffs/rarity_combat"] = {
        ...nextGuildBuffs["/guild_buffs/rarity_combat"],
        buffs: nextGuildBuffs["/guild_buffs/rarity_combat"].buffs.map((b) => ({
          ...b,
          flatBoost: 0.015,
          flatBoostLevelBonus: 0.015
        }))
      };
    }

    const nextConds = { ...(labMeta.TRIGGER_META?.conds || {}) };
    if (isTestServer) {
      const stateAllowed = ["/combat_trigger_comparators/is_active", "/combat_trigger_comparators/is_inactive"];
      for (const hrid of [
        "/combat_trigger_conditions/boss_status",
        "/combat_trigger_conditions/charging_status",
        "/combat_trigger_conditions/dragon_scale_coffee"
      ]) {
        if (!nextConds[hrid]) {
          nextConds[hrid] = { isSingleTarget: true, isMultiTarget: false, allowed: stateAllowed };
        }
      }
    }

    const nextStyleExpMap = Array.isArray(labMeta.COMBAT_STYLE_EXP_MAP) ? labMeta.COMBAT_STYLE_EXP_MAP.slice() : [];
    if (!nextStyleExpMap.some(([k]) => k === "/combat_styles/dragonbreath")) {
      nextStyleExpMap.push(["/combat_styles/dragonbreath", []]);
    }

    labMeta = {
      ...labMeta,
      LAB_MONSTERS: nextMonsters,
      ACH_TIERS: nextAchTiers,
      GUILD_BUFFS: nextGuildBuffs,
      TRIGGER_META: { ...(labMeta.TRIGGER_META || {}), conds: nextConds },
      COMBAT_STYLE_EXP_MAP: nextStyleExpMap
    };
    baseAbilityCache.clear();
    itemSparseStatsCache.clear();
    preparedScenes.clear();
    blazeTemplate = buildAbilityRecord("/abilities/blaze", 1);
    bloomTemplate = buildAbilityRecord("/abilities/bloom", 1);
  }

  self.onmessage = async function (event) {
    const msg = event && event.data;
    if (!msg) return;
    try {
      if (msg.type === "init") {
        const imports = { env: { mwi_is_cancelled: () => 0 } };
        let instance;
        if (msg.wasm instanceof WebAssembly.Module) {
          instance = await WebAssembly.instantiate(msg.wasm, imports);
        } else {
          const res = await WebAssembly.instantiate(msg.wasm, imports);
          instance = res.instance;
        }
        wasmExports = instance.exports;
        mergeFallbackMaps(msg.gameData, msg.originalMaps);
        self.postMessage({
          id: msg.id,
          type: "ready",
          capabilities: {
            batch: true,
            throttledProgress: true,
            resume: typeof wasmExports.evaluate_resume === "function",
            testRules: isTestServer
          }
        });
        return;
      }
      if (!wasmExports) throw new Error("战斗引擎尚未初始化");

      if (msg.type === "run") {
        const result = runSingleSimulation(msg.params || {});
        self.postMessage({ id: msg.id, type: "progress", completed: result.trials, target: result.trials });
        self.postMessage({ id: msg.id, type: "result", result });
        return;
      }

      if (msg.type === "runResume") {
        const result = runResumeSimulation(msg.params || {});
        self.postMessage({ id: msg.id, type: "resumeResult", result });
        return;
      }

      if (msg.type === "runBatch") {
        const jobs = Array.isArray(msg.jobs) ? msg.jobs : [];
        const baseParams = msg.baseParams || {};
        const stride = 16;
        const out = new Float64Array(jobs.length * stride);
        let totalTarget = 0;
        for (let k = 0; k < jobs.length; k++) totalTarget += jobs[k].trials || 0;
        let done = 0;
        let lastProgAt = performance.now();
        for (let i = 0; i < jobs.length; i++) {
          const job = jobs[i];
          const r = runSingleSimulation({
            playerDto: baseParams.playerDto,
            monsterHrid: baseParams.monsterHrid,
            mazeCrateItemHrids: baseParams.mazeCrateItemHrids || [],
            mazeDifficulty: job.level,
            trials: job.trials,
            seed: job.seed,
            startIndex: job.startIndex || 0
          });
          const off = i * stride;
          out[off + 0] = r.trials;
          out[off + 1] = r.successes;
          out[off + 2] = r.failedByDeath;
          out[off + 3] = r.failedByTimeout;
          out[off + 4] = r.totalSpentSeconds;
          out[off + 5] = r.minElapsedSeconds;
          out[off + 6] = r.maxElapsedSeconds;
          out[off + 7] = r.durationM2SecondsSquared;
          out[off + 8] = r.durationSuccessComomentSeconds;
          const xpMap = Object.values(r.experienceGained)[0] || {};
          for (let s = 0; s < SKILLS.length; s++) {
            out[off + 9 + s] = Number.isFinite(xpMap[SKILLS[s]]) ? xpMap[SKILLS[s]] : 0;
          }
          done += r.trials;
          const now = performance.now();
          if (i === jobs.length - 1 || now - lastProgAt >= 100) {
            lastProgAt = now;
            self.postMessage({ id: msg.id, type: "batchProgress", completed: done, target: totalTarget });
          }
        }
        self.postMessage({ id: msg.id, type: "batchResult", count: jobs.length, buffer: out.buffer }, [out.buffer]);
        return;
      }
    } catch (err) {
      self.postMessage({ id: msg.id, type: "error", error: err && err.message ? err.message : String(err) });
    }
  };
})();
