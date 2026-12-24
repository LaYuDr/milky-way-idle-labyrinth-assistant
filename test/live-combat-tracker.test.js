const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const zlib = require("node:zlib");

const sandbox = vm.createContext({});
vm.runInContext(fs.readFileSync(require.resolve("../src/calculator/live-combat-tracker.js"), "utf8"), sandbox);
const { createTracker, extractPlayerPassives } = sandbox.MwiLabyrinthLiveCombatTracker;

const engineSrc = fs.readFileSync(path.join(__dirname, "../src/calculator/combat-engine.js"), "utf8");
const embedded = JSON.parse(
  zlib.gunzipSync(Buffer.from(engineSrc.match(/ctx\.MWISIM_DATA_GZ_BASE64\s*=\s*"([^"]+)"/)[1], "base64"))
);
const initClientData = { ...embedded.fallbackData, ...embedded.originalMaps };

test("被动 WebSocket 状态追踪器：时钟偏差锚定、精确玩家冷却、怪物冷却/Buff/Debuff/DoT、CC 边沿与动作进度", () => {
  const tracker = createTracker();
  const localT0 = 1700000000000;
  // Server clock is +45s ahead of local clock.
  const serverOffsetMs = 45000;
  const serverIso = (localMs) => new Date(localMs + serverOffsetMs).toISOString();

  const playerDto = {
    hrid: "player1",
    defenseLevel: 100,
    equipment: {},
    abilities: [
      { hrid: "/abilities/quick_shot", level: 60 },
      { hrid: "/abilities/penetrating_shot", level: 60 }
    ]
  };
  const ctx = { initClientData, roomKey: "0,0", roomLevel: 100, characterId: 42, playerDto };

  // 1) new_battle anchors clock offset and sets trackingCompleteness = "full".
  tracker.observePacket(
    {
      type: "new_battle",
      battleId: "b-101",
      combatStartTime: serverIso(localT0),
      players: [
        {
          character: { id: 42 },
          currentHitpoints: 1200,
          maxHitpoints: 1200,
          currentManapoints: 800,
          maxManapoints: 800,
          attackAttemptCounter: 0,
          damageSplatCounter: 0,
          isPreparingAutoAttack: true,
          preparingAbilityHrid: "",
          attackOrCastInterval: 2_500_000_000,
          combatAbilities: [{ abilityHrid: "/abilities/quick_shot", level: 60, availableTime: serverIso(localT0) }]
        }
      ],
      monsters: [
        {
          combatMonsterHrid: "/monsters/cyclops",
          currentHitpoints: 4400,
          maxHitpoints: 4400,
          currentManapoints: 1000,
          maxManapoints: 1000,
          attackAttemptCounter: 0,
          damageSplatCounter: 0,
          isPreparingAutoAttack: false,
          preparingAbilityHrid: "/abilities/toughness",
          attackOrCastInterval: 300_000_000
        }
      ]
    },
    localT0,
    ctx
  );

  // 2) Player ability cooldown update uses anchored server clock offset cleanly.
  tracker.observePacket(
    {
      type: "battle_consumable_ability_updated",
      battleId: "b-101",
      ability: { abilityHrid: "/abilities/quick_shot", availableTime: serverIso(localT0 + 15000) }
    },
    localT0 + 1000,
    ctx
  );

  // 3) At t = +1s, monster finishes Toughness (switches to Stunning Blow), gains 20s Toughness buffs + 30s cooldown.
  tracker.observePacket(
    {
      type: "battle_updated",
      battleId: "b-101",
      pMap: {
        0: {
          cHP: 1200,
          mHP: 1200,
          cMP: 775,
          mMP: 800,
          atkCounter: 1,
          dmgCounter: 0,
          isAutoAtk: true,
          abilityHrid: "",
          int: 2_500_000_000
        }
      },
      mMap: {
        0: {
          cHP: 4100,
          mHP: 4400,
          cMP: 935,
          mMP: 1000,
          atkCounter: 0,
          dmgCounter: 1,
          isAutoAtk: false,
          abilityHrid: "/abilities/stunning_blow",
          int: 300_000_000
        }
      }
    },
    localT0 + 1000,
    ctx
  );

  // 4) At t = +1.3s, monster finishes Stunning Blow and stuns player (isStunned rising edge -> 3s stun).
  tracker.observePacket(
    {
      type: "battle_updated",
      battleId: "b-101",
      pMap: {
        0: {
          cHP: 950,
          mHP: 1200,
          cMP: 775,
          mMP: 800,
          isStunned: true,
          atkCounter: 1,
          dmgCounter: 1,
          isAutoAtk: false,
          abilityHrid: "",
          int: 0
        }
      },
      mMap: {
        0: {
          cHP: 4100,
          mHP: 4400,
          cMP: 880,
          mMP: 1000,
          atkCounter: 1,
          dmgCounter: 1,
          isAutoAtk: true,
          abilityHrid: "",
          int: 3_000_000_000
        }
      }
    },
    localT0 + 1300,
    ctx
  );

  const snap = tracker.buildResumeSnapshot(localT0 + 2300);
  assert.equal(snap.trackingCompleteness, "full");
  assert.equal(snap.wsAnchored, true);
  assert.ok(Math.abs(snap.elapsedSeconds - 2.3) < 1e-6);
  assert.equal(snap.nextRegenSeconds, 10);
  assert.equal(snap.player.currentHp, 950);
  assert.equal(snap.player.currentMp, 775);
  assert.equal(snap.monster.currentHp, 4100);
  // Player quick_shot cooldown should be 15s - 2.3s = 12.7s (immune to +45s server clock skew!).
  const pCd = snap.player.abilityCooldowns.find((c) => c.abilityHrid === "/abilities/quick_shot");
  assert.ok(pCd && Math.abs(pCd.remainingSeconds - 12.7) < 0.05, `pCd=${pCd?.remainingSeconds}`);
  // Monster toughness cooldown ~ 28.7s and toughness_armor buff ~ 18.7s.
  const mCd = snap.monster.abilityCooldowns.find((c) => c.abilityHrid === "/abilities/toughness");
  assert.ok(mCd && Math.abs(mCd.remainingSeconds - 28.7) < 0.05, `mCd=${mCd?.remainingSeconds}`);
  const toughBuff = snap.monster.buffs.find((b) => b.uniqueHrid === "/buff_uniques/toughness_armor");
  assert.ok(toughBuff && Math.abs(toughBuff.remainingSeconds - 18.7) < 0.05);
  // Player stun remaining: 3.0s - 1.0s = 2.0s.
  assert.ok(Math.abs(snap.player.stunRemainingSeconds - 2.0) < 0.05, `stun=${snap.player.stunRemainingSeconds}`);
  // Monster auto-attack started at +1.3s with 3.0s int -> at +2.3s remaining is 2.0s.
  assert.equal(snap.monster.action.kind, "autoAttack");
  assert.ok(Math.abs(snap.monster.action.remainingSeconds - 2.0) < 0.05);
});

test("被动状态追踪器：DoT 跳数推进与过期、被动叠层 Fury/Curse/Weaken 及中途刷新 partial 接管", () => {
  // Custom item with fury + curse + weaken passives.
  const customInit = {
    ...initClientData,
    itemDetailMap: {
      ...initClientData.itemDetailMap,
      "/items/_test_passive_charm": {
        equipmentDetail: {
          combatStats: { fury: 0.04, curse: 0.03, weaken: 0.02, abilityHaste: 10 },
          combatEnhancementBonuses: { fury: 0, curse: 0, weaken: 0, abilityHaste: 0 }
        }
      }
    }
  };
  const playerDto = {
    hrid: "player1",
    equipment: { "/equipment_types/charm": { hrid: "/items/_test_passive_charm", enhancementLevel: 0 } },
    abilities: []
  };
  const passives = extractPlayerPassives(playerDto, customInit);
  assert.equal(passives.fury, 0.04);
  assert.equal(passives.curse, 0.03);
  assert.equal(passives.weaken, 0.02);

  const tracker = createTracker();
  const t0 = 1700001000000;
  const ctx = { initClientData: customInit, roomKey: "1,1", roomLevel: 100, characterId: 7, playerDto };

  tracker.observePacket(
    {
      type: "new_battle",
      battleId: "b-202",
      combatStartTime: new Date(t0).toISOString(),
      players: [
        {
          character: { id: 7 },
          currentHitpoints: 1500,
          maxHitpoints: 1500,
          currentManapoints: 600,
          maxManapoints: 600,
          attackAttemptCounter: 0,
          damageSplatCounter: 0,
          isPreparingAutoAttack: true,
          attackOrCastInterval: 2_000_000_000
        }
      ],
      monsters: [
        {
          combatMonsterHrid: "/monsters/giant_mantis",
          currentHitpoints: 4400,
          maxHitpoints: 4400,
          currentManapoints: 1000,
          maxManapoints: 1000,
          attackAttemptCounter: 0,
          damageSplatCounter: 0,
          preparingAbilityHrid: "/abilities/maim",
          attackOrCastInterval: 300_000_000
        }
      ]
    },
    t0,
    ctx
  );

  // At +1s: monster completes Maim and hits player for 300 -> creates 3-tick (9s) DoT + Maim debuff + Weaken stack 1.
  // Player completes auto-attack and hits monster -> Fury=1, Curse=1.
  tracker.observePacket(
    {
      type: "battle_updated",
      battleId: "b-202",
      pMap: { 0: { cHP: 1200, mHP: 1500, atkCounter: 1, dmgCounter: 1, isAutoAtk: true, int: 2_000_000_000 } },
      mMap: { 0: { cHP: 4200, mHP: 4400, atkCounter: 1, dmgCounter: 1, isAutoAtk: true, int: 2_500_000_000 } }
    },
    t0 + 1000,
    ctx
  );

  let snap = tracker.buildResumeSnapshot(t0 + 1500);
  assert.equal(snap.player.furyStacks, 1);
  assert.equal(snap.monster.curseStacks, 1);
  assert.equal(snap.monster.weakenStacks, 1);
  assert.equal(snap.dots.length, 1);
  assert.equal(snap.dots[0].totalTicks, 3);
  assert.equal(snap.dots[0].currentTick, 1);
  assert.equal(snap.dots[0].totalDamage, 300);
  assert.ok(snap.player.buffs.some((b) => b.uniqueHrid === "/buff_uniques/maim"));

  // At +3s: player auto-attacks and misses (monster dmgCounter/HP unchanged) -> Fury halves to 0.5.
  tracker.observePacket(
    {
      type: "battle_updated",
      battleId: "b-202",
      pMap: { 0: { cHP: 1200, mHP: 1500, atkCounter: 2, dmgCounter: 1, isAutoAtk: true, int: 2_000_000_000 } },
      mMap: { 0: { cHP: 4200, mHP: 4400, atkCounter: 1, dmgCounter: 1, isAutoAtk: true, int: 2_500_000_000 } }
    },
    t0 + 3000,
    ctx
  );
  snap = tracker.buildResumeSnapshot(t0 + 5000);
  assert.equal(snap.player.furyStacks, 0.5);
  // 4s after DoT applied (t0+1s -> t0+5s): tick 1 (at +4s) passed -> now currentTick = 2, nextTickRemaining = 2s.
  assert.equal(snap.dots.length, 1);
  assert.equal(snap.dots[0].currentTick, 2);
  assert.ok(Math.abs(snap.dots[0].nextTickRemainingSeconds - 2.0) < 0.05);

  // At +20s: DoT expired & all passive stacks expired (>15s).
  snap = tracker.buildResumeSnapshot(t0 + 20000);
  assert.equal(snap.dots.length, 0);
  assert.equal(snap.player.furyStacks, 0);
  assert.equal(snap.monster.curseStacks, 0);
  assert.equal(snap.monster.weakenStacks, 0);

  // Mid-battle page refresh (never saw new_battle): trackingCompleteness stays "partial",
  // midpoint fallback applies to action/CC, and React state combatAbilities hydrates cooldowns.
  const midTracker = createTracker();
  const midNow = 1700002000000;
  midTracker.syncFromGameState(
    {
      battleId: "b-refresh",
      combatStartTime: new Date(midNow - 35000).toISOString(),
      combatUnitInBattle: {
        character: { id: 7 },
        currentHitpoints: 800,
        maxHitpoints: 1500,
        currentManapoints: 300,
        maxManapoints: 600,
        isSilenced: true,
        isPreparingAutoAttack: true,
        attackOrCastInterval: 3_000_000_000,
        combatAbilities: [
          { abilityHrid: "/abilities/quick_shot", availableTime: new Date(midNow + 8000).toISOString() }
        ]
      },
      labyrinthBattleMonsters: [
        {
          combatMonsterHrid: "/monsters/frost_sniper",
          currentHitpoints: 2600,
          maxHitpoints: 4400,
          isPreparingAutoAttack: true,
          attackOrCastInterval: 2_000_000_000
        }
      ]
    },
    midNow,
    ctx
  );
  const midSnap = midTracker.buildResumeSnapshot(midNow);
  assert.equal(midSnap.trackingCompleteness, "partial");
  assert.equal(midSnap.wsAnchored, false);
  assert.ok(Math.abs(midSnap.elapsedSeconds - 35) < 0.05);
  assert.ok(Math.abs(midSnap.player.silenceRemainingSeconds - 3.0) < 0.05, "midpoint fallback for 6s silence");
  assert.ok(Math.abs(midSnap.player.action.remainingSeconds - 1.5) < 0.05, "midpoint fallback for 3s auto-attack");
  const hydratedCd = midSnap.player.abilityCooldowns.find((c) => c.abilityHrid === "/abilities/quick_shot");
  assert.ok(hydratedCd && Math.abs(hydratedCd.remainingSeconds - 8.0) < 0.05);
});

test("被动状态追踪器：战斗符石词条按腰带威力缩放并随 slottedTalismans 变更失效缓存", () => {
  const beltHrid = "/items/orions_belt_refined";
  const beltDetail = initClientData.itemDetailMap[beltHrid].equipmentDetail;
  const enhLevel = 12;
  const enhMult = Number(initClientData.enhancementLevelTotalBonusMultiplierTable[enhLevel] || 0);
  const expectedPower =
    Number(beltDetail.combatStats.talismanPower || 0) +
    enhMult * Number(beltDetail.combatEnhancementBonuses.talismanPower || 0);

  const customInit = {
    ...initClientData,
    talismanModifierDetailMap: {
      ...initClientData.talismanModifierDetailMap,
      "/talisman_modifiers/_test_fury": {
        hrid: "/talisman_modifiers/_test_fury",
        talismanTypeHrid: "/talisman_types/combat",
        groupHrid: "/talisman_modifier_groups/special",
        targetHrid: "/talisman_modifier_targets/combat_stat",
        keys: ["Fury"],
        gradeValues: [0.01, 0.02, 0.03]
      },
      "/talisman_modifiers/_test_curse": {
        hrid: "/talisman_modifiers/_test_curse",
        talismanTypeHrid: "/talisman_types/combat",
        groupHrid: "/talisman_modifier_groups/offense",
        targetHrid: "/talisman_modifier_targets/combat_stat",
        keys: ["Curse"],
        gradeValues: [0.01, 0.02]
      },
      "/talisman_modifiers/_test_weaken": {
        hrid: "/talisman_modifiers/_test_weaken",
        talismanTypeHrid: "/talisman_types/combat",
        groupHrid: "/talisman_modifier_groups/defense",
        targetHrid: "/talisman_modifier_targets/combat_stat",
        keys: ["Weaken"],
        gradeValues: [0.015, 0.025]
      }
    }
  };

  const dragonBeltDto = {
    hrid: "player1",
    equipment: {
      "/equipment_types/belt": { hrid: "/items/dragon_belt", enhancementLevel: 0 }
    },
    slottedTalismans: [
      {
        slotIndex: 1,
        talismanTypeHrid: "/talisman_types/combat",
        modifiers: [{ hrid: "/talisman_modifiers/ability_haste", grade: 6 }]
      },
      {
        slotIndex: 3, // Exceeds dragon_belt talismanSlots (2) -> ignored.
        talismanTypeHrid: "/talisman_types/combat",
        modifiers: [{ hrid: "/talisman_modifiers/ability_haste", grade: 6 }]
      }
    ]
  };
  const dragonPassives = extractPlayerPassives(dragonBeltDto, customInit);
  assert.ok(Math.abs(dragonPassives.abilityHaste - 4 * 1.15) < 1e-9);

  const playerDto = {
    hrid: "player1",
    equipment: {
      "/equipment_types/belt": { hrid: beltHrid, enhancementLevel: enhLevel }
    },
    slottedTalismans: [
      {
        slotIndex: 1,
        talismanTypeHrid: "/talisman_types/combat",
        modifiers: [
          { hrid: "/talisman_modifiers/ability_haste", grade: 6 }, // 4
          { hrid: "/talisman_modifiers/ability_haste", grade: 6 }, // Duplicate on same talisman -> deduped
          { hrid: "/talisman_modifiers/_test_fury", grade: 1 }, // Special group: lower grade overridden by slot 2
          { hrid: "/talisman_modifiers/_test_curse", grade: 2 } // 0.02
        ]
      },
      {
        slotIndex: 2,
        talismanTypeHrid: "/talisman_types/combat",
        modifiers: [
          { hrid: "/talisman_modifiers/_test_fury", grade: 3 }, // 0.03 (highest special grade)
          { hrid: "/talisman_modifiers/_test_weaken", grade: 2 } // 0.025
        ]
      },
      {
        slotIndex: 3,
        talismanTypeHrid: "/talisman_types/skilling", // Non-combat talisman -> ignored
        modifiers: [{ hrid: "/talisman_modifiers/ability_haste", grade: 6 }]
      }
    ]
  };

  const passives = extractPlayerPassives(playerDto, customInit);
  const scale = 1 + expectedPower;
  assert.ok(Math.abs(passives.abilityHaste - 4 * scale) < 1e-9);
  assert.ok(Math.abs(passives.fury - 0.03 * scale) < 1e-9);
  assert.ok(Math.abs(passives.curse - 0.02 * scale) < 1e-9);
  assert.ok(Math.abs(passives.weaken - 0.025 * scale) < 1e-9);

  // Verify updatePassives invalidates cached passives when slottedTalismans changes.
  const tracker = createTracker();
  const t0 = 1700003000000;
  const mutableDto = {
    hrid: "player1",
    equipment: { "/equipment_types/belt": { hrid: beltHrid, enhancementLevel: enhLevel } },
    slottedTalismans: []
  };
  tracker.observePacket(
    {
      type: "new_battle",
      battleId: "b-talisman",
      combatStartTime: new Date(t0).toISOString(),
      players: [{ character: { id: 9 }, currentHitpoints: 1000, maxHitpoints: 1000 }],
      monsters: [{ combatMonsterHrid: "/monsters/cyclops", currentHitpoints: 2000, maxHitpoints: 2000 }]
    },
    t0,
    { initClientData: customInit, characterId: 9, playerDto: mutableDto }
  );
  assert.equal(tracker.state.passives.abilityHaste, 0);
  assert.equal(tracker.state.passives.fury, 0);

  // Equip talismans with identical hrid & equipment -> passivesKey must change and recompute.
  mutableDto.slottedTalismans = playerDto.slottedTalismans;
  tracker.observePacket(
    { type: "battle_updated", battleId: "b-talisman", pMap: { 0: { cHP: 1000, mHP: 1000 } }, mMap: {} },
    t0 + 500,
    { initClientData: customInit, characterId: 9, playerDto: mutableDto }
  );
  assert.ok(Math.abs(tracker.state.passives.abilityHaste - 4 * scale) < 1e-9);
  assert.ok(Math.abs(tracker.state.passives.fury - 0.03 * scale) < 1e-9);
  assert.ok(Math.abs(tracker.state.passives.curse - 0.02 * scale) < 1e-9);
  assert.ok(Math.abs(tracker.state.passives.weaken - 0.025 * scale) < 1e-9);

  // Upgrade/change modifier grade -> passivesKey must invalidate again.
  mutableDto.slottedTalismans = [
    {
      slotIndex: 1,
      talismanTypeHrid: "/talisman_types/combat",
      modifiers: [{ hrid: "/talisman_modifiers/ability_haste", grade: 1 }]
    }
  ];
  tracker.observePacket(
    { type: "battle_updated", battleId: "b-talisman", pMap: { 0: { cHP: 1000, mHP: 1000 } }, mMap: {} },
    t0 + 1000,
    { initClientData: customInit, characterId: 9, playerDto: mutableDto }
  );
  assert.ok(Math.abs(tracker.state.passives.abilityHaste - 1 * scale) < 1e-9);
  assert.equal(tracker.state.passives.fury, 0);
});
