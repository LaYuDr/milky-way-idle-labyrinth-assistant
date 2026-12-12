// Generated from the planning assistant's web/game-reader.js by scripts/sync-plugin-game-reader.mjs.
/* eslint-disable no-unused-vars */
(function () {
  "use strict";
  const userscriptPage = typeof unsafeWindow === "undefined" ? globalThis : unsafeWindow;
  const pageWindow = userscriptPage.wrappedJSObject || userscriptPage;
  function mixedCombatSlots(rows, category) {
    const result = { food: Array(3).fill(null), drinks: Array(3).fill(null) };
    const pending = [];
    for (const item of rows) {
      const id = typeof item === "string" ? item : (item?.itemHrid ?? item?.hrid);
      const field = category(id);
      if (!field) continue;
      const slots = result[field];
      const index = item?.slotIndex;
      if (Number.isInteger(index) && index >= 0 && index < 3) slots[index] = id;
      else pending.push({ slots, id });
    }
    for (const { slots, id } of pending) {
      const index = slots.indexOf(null);
      if (index >= 0) slots[index] = id;
    }
    return result;
  }
  function plannerCharacterName(character) {
    return (
      [
        character?.characterName,
        character?.name,
        character?.displayName,
        character?.playerName,
        character?.character?.name,
        character?.character?.characterName,
        character?.player?.name
      ]
        .find((name) => typeof name === "string" && name.trim())
        ?.trim()
        .slice(0, 64) || ""
    );
  }

  function gameFibers(element) {
    const node = element?.wrappedJSObject || element;
    return node
      ? Object.getOwnPropertyNames(node)
          .filter((key) => /^__react(?:Fiber|Container|InternalInstance)\$/.test(key))
          .map((key) => node[key])
      : [];
  }

  function findMwiGameState(lang = globalThis.document?.documentElement?.lang) {
    const english = /^en(?:-|$)/i.test(lang || "");
    const host = String(location.hostname || "")
      .toLowerCase()
      .replace(/^www\./, "");
    if (
      location.protocol !== "https:" ||
      !["milkywayidle.com", "milkywayidlecn.com", "test.milkywayidle.com", "test.milkywayidlecn.com"].includes(host)
    )
      throw Error(english ? "Open this bookmark on a Milky Way Idle game page." : "请在银河奶牛游戏页面读取。");
    const doc = pageWindow.document || document;
    const characterOf = (s) => s?.character ?? s?.characterDTO ?? s?.characterInfo;
    const valid = (fiber) => {
      const s = fiber?.stateNode?.state;
      return characterOf(s)?.id &&
        !s.isLoading &&
        !s.isFullDisconnected &&
        s.characterItemMap &&
        (s.characterSkillMap || s.characterSkills)
        ? s
        : null;
    };
    let state;
    for (const node of doc.querySelectorAll('[class*="GamePage_gamePage"], [class^="GamePage"]')) {
      for (let f of gameFibers(node)) {
        for (let depth = 0; f && depth < 64; depth++, f = f.return) if ((state = valid(f))) break;
        if (state) break;
      }
      if (state) break;
    }
    for (const game of state ? [] : [pageWindow.mwiHelper?.game, pageWindow.mwi?.game]) {
      state = valid({ stateNode: { state: game?.state ?? game } });
      if (state) break;
    }
    if (!state) {
      const root = doc.getElementById("root"),
        rawRoot = root?.wrappedJSObject || root,
        seen = new Set();
      const queue = [
        ...gameFibers(root),
        rawRoot?._reactRootContainer,
        rawRoot?._reactRootContainer?._internalRoot,
        ...Array.from(doc.querySelectorAll("div"), (el) => (el?.wrappedJSObject || el)?._reactRootContainer).filter(
          Boolean
        )
      ];
      while (queue.length && seen.size < 50000) {
        const f = queue.pop();
        if (!f || seen.has(f)) continue;
        seen.add(f);
        if ((state = valid(f))) break;
        queue.push(f.child, f.sibling, f.current, f.stateNode?.current);
      }
    }
    if (!state)
      throw Error(
        english
          ? "Wait until your character and inventory are visible on the game page, then try again."
          : "角色数据还没加载好。进入游戏主页，等人物和背包显示后再读取。"
      );
    return { host, state, character: characterOf(state) };
  }

  function isGameMap(value) {
    return typeof value?.get === "function" && typeof value?.entries === "function";
  }

  function hasGameEntries(value) {
    return isGameMap(value) ? value.size > 0 : Object.keys(value || {}).length > 0;
  }

  function gameEntry(value, key) {
    return isGameMap(value) ? (value.get(key) ?? value.get(String(key))) : value?.[key];
  }

  function gameEntries(value, numericKeys = false) {
    if (isGameMap(value)) return [...value.entries()];
    if (numericKeys && Array.isArray(value)) return value.map((v, i) => [i, v]);
    return Object.entries(value || {});
  }

  function extractLiveCommunityBuffs(state, character) {
    const num = (v) => {
      if (typeof v === "number" && Number.isFinite(v)) return v;
      if (typeof v === "string" && /^\d+(?:\.\d+)?$/.test(v.trim())) return Number(v.trim());
      return null;
    };
    const KNOWN_HRIDS = {
      experience: "/community_buff_types/experience",
      combat_drop_quantity: "/community_buff_types/combat_drop_quantity",
      gathering_quantity: "/community_buff_types/gathering_quantity",
      production_efficiency: "/community_buff_types/production_efficiency",
      enhancing_speed: "/community_buff_types/enhancing_speed"
    };
    const UNIQUE_TO_BUFF = {
      "/buff_uniques/experience_community_buff": { hrid: KNOWN_HRIDS.experience, base: 0.2, step: 0.005 },
      "/buff_uniques/combat_community_buff": { hrid: KNOWN_HRIDS.combat_drop_quantity, base: 0.2, step: 0.005 },
      "/buff_uniques/gathering_community_buff": { hrid: KNOWN_HRIDS.gathering_quantity, base: 0.2, step: 0.005 },
      "/buff_uniques/production_community_buff": { hrid: KNOWN_HRIDS.production_efficiency, base: 0.14, step: 0.003 },
      "/buff_uniques/enhancing_community_buff": { hrid: KNOWN_HRIDS.enhancing_speed, base: 0.2, step: 0.005 }
    };
    const byHrid = new Map();
    const record = (rawHrid, level, expireTime = null) => {
      const tail = String(rawHrid || "")
        .split("/")
        .pop();
      const hrid = KNOWN_HRIDS[tail] || (String(rawHrid || "").startsWith("/community_buff_types/") ? rawHrid : null);
      const lv = num(level);
      if (!hrid || !(lv > 0)) return;
      const prev = byHrid.get(hrid);
      if (!prev || lv > prev.level) {
        byHrid.set(hrid, {
          hrid,
          level: Math.min(20, Math.round(lv)),
          expireTime: expireTime || prev?.expireTime || null
        });
      }
    };

    for (const key of ["communityBuffs", "activeCommunityBuffs", "communityBuffMap", "communityBuffDict"]) {
      const src = state?.[key];
      if (!src) continue;
      for (const [k, v] of gameEntries(src, true)) {
        if (!v) continue;
        if (typeof v === "number") {
          record(k, v);
        } else if (typeof v === "object") {
          const exp = v.expireTime || v.expiresAt || v.endTime || null;
          if (exp && typeof exp === "string") {
            const ts = Date.parse(exp);
            if (Number.isFinite(ts) && ts <= Date.now()) continue;
          }
          record(v.hrid || v.communityBuffTypeHrid || v.typeHrid || k, v.level ?? v.currentLevel ?? v.buffLevel, exp);
        }
      }
    }

    const actMap = state?.communityActionTypeBuffsMap || state?.communityActionTypeBuffs;
    if (actMap) {
      for (const [, list] of gameEntries(actMap, true)) {
        for (const b of Array.isArray(list) ? list : []) {
          if (!b || typeof b !== "object") continue;
          const spec = UNIQUE_TO_BUFF[b.uniqueHrid];
          if (!spec) continue;
          if (b.level > 0) {
            record(spec.hrid, b.level, b.expireTime || null);
          } else {
            const boost = num(b.flatBoost) ?? num(b.ratioBoost) ?? 0;
            if (boost >= spec.base - 1e-4) {
              const derived = Math.max(1, Math.min(20, Math.round((boost - spec.base) / spec.step) + 1));
              record(spec.hrid, derived, b.expireTime || null);
            }
          }
        }
      }
    }

    let mooPass = null;
    const mpMap = state?.mooPassActionTypeBuffsMap || state?.mooPassBuffsMap;
    if (mpMap != null) {
      const vals = gameEntries(mpMap, true).map(([, v]) => v);
      mooPass = vals.some((list) => Array.isArray(list) && list.length > 0);
    }
    if (mooPass === null) {
      for (const src of [state, character, state?.user, state?.account]) {
        const exp = src?.mooPassExpireTime || src?.mooPassExpiresAt;
        if (typeof exp === "string" && exp) {
          const ts = Date.parse(exp);
          if (Number.isFinite(ts)) {
            mooPass = ts > Date.now();
            break;
          }
        } else if (typeof src?.hasMooPass === "boolean") {
          mooPass = src.hasMooPass;
          break;
        }
      }
    }

    if (
      (byHrid.size === 0 || mooPass === null) &&
      typeof document !== "undefined" &&
      typeof document.querySelectorAll === "function"
    ) {
      const icons = document.querySelectorAll("svg use[href], svg use[xlink\\:href]") || [];
      for (const useEl of icons) {
        if (typeof useEl?.getAttribute !== "function") continue;
        const href = String(useEl.getAttribute("href") || useEl.getAttribute("xlink:href") || "");
        const container =
          (typeof useEl.closest === "function" &&
            useEl.closest('[class*="Buff"], [class*="buff"], [class*="Header_"]')) ||
          useEl.parentElement?.parentElement;
        if (!container) continue;
        const text = (container.textContent || "").trim();
        if (mooPass === null && /moo_pass/i.test(href)) {
          if (
            /\d+\s*[dhm秒分时天]/i.test(text) ||
            (typeof container.closest === "function" && container.closest('[class*="Header"]'))
          ) {
            mooPass = true;
          }
        }
        const lvMatch = text.match(/Lv\.?\s*(\d{1,2})/i);
        if (lvMatch) {
          for (const [key, hrid] of Object.entries(KNOWN_HRIDS)) {
            if (href.includes("#" + key) || href.endsWith("/" + key)) {
              record(hrid, Number(lvMatch[1]));
            }
          }
        }
      }
    }

    return {
      schema: "mwi-community-buffs-live-v1",
      observedAt: Date.now(),
      mooPass: mooPass === null ? false : Boolean(mooPass),
      buffs: [...byHrid.values()]
    };
  }

  function parseGameWearable(raw) {
    if (typeof raw === "string") {
      const parts = raw.split("::");
      if (parts.length < 4) return null;
      return { locationHrid: parts[1], itemHrid: parts[2], enhancementLevel: Number(parts[3]) || 0 };
    }
    if (raw?.itemHrid)
      return {
        locationHrid: raw.itemLocationHrid,
        itemHrid: raw.itemHrid,
        enhancementLevel: Number(raw.enhancementLevel) || 0
      };
    return null;
  }

  function copyGameTriggers(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((t) => t?.dependencyHrid && t.conditionHrid && t.comparatorHrid)
      .map((t) => ({
        dependencyHrid: String(t.dependencyHrid),
        conditionHrid: String(t.conditionHrid),
        comparatorHrid: String(t.comparatorHrid),
        value: Number.isFinite(Number(t.value)) ? Number(t.value) : 0
      }));
  }

  function isGameItemHrid(value) {
    return /^\/items\/[a-z0-9_]+$/.test(value);
  }

  function readCombatSlots(abilityAt, food, drinks, abilityRules, supplyRules, preset = false) {
    const setup = {},
      triggerMap = {};
    const hasRuleMap = (map) => Boolean(map && typeof map === "object" && !Array.isArray(map));
    const saveRules = (id, map) => {
      const rules = gameEntry(map, id);
      if (preset || hasRuleMap(map) || Array.isArray(rules)) triggerMap[id] = copyGameTriggers(rules);
    };
    if (abilityAt) {
      setup.abilities = Array.from({ length: 5 }, (_, i) => {
        const ability = abilityAt(i + 1);
        const id = ability?.abilityHrid;
        if (!/^\/abilities\/[a-z0-9_]+$/.test(id)) return null;
        saveRules(id, abilityRules);
        return ability;
      });
    }
    for (const [field, rows] of [
      ["food", food],
      ["drinks", drinks]
    ]) {
      if (!rows) continue;
      setup[field] = Array.from({ length: 3 }, (_, i) => {
        const row = gameEntry(rows, i);
        const id = typeof row === "string" ? row : row?.itemHrid;
        if (!isGameItemHrid(id)) return null;
        saveRules(id, supplyRules);
        return id;
      });
    }
    if (setup.abilities || setup.food || setup.drinks) {
      return preset || abilityRules || supplyRules || Object.keys(triggerMap).length ? { ...setup, triggerMap } : setup;
    }
  }

  function readNativeLoadoutPanel(characterId) {
    const doc = pageWindow.document || document;
    let empty;
    for (const element of doc.querySelectorAll('[class*="LoadoutsPanel"], [class*="SkillActionDetail"]')) {
      for (const first of gameFibers(element)) {
        for (let fiber = first, depth = 0; fiber && depth < 80; fiber = fiber.return, depth++) {
          const { stateNode, memoizedProps } = fiber;
          for (const source of [stateNode?.state, stateNode?.props, memoizedProps]) {
            const owner =
              source?.character?.id ?? source?.characterInfo?.characterID ?? source?.characterInfo?.characterId;
            const loadouts = source?.characterLoadoutDict ?? source?.characterLoadoutMap;
            if (Number(owner) !== Number(characterId) || source?.isLoading || source?.isFullDisconnected || !loadouts)
              continue;
            if (hasGameEntries(loadouts)) return loadouts;
            empty = loadouts;
          }
        }
      }
    }
    return empty;
  }

  function extractGameLoadouts(source, items, abilities) {
    if (!source || typeof source !== "object") return undefined;
    const ca = "/action_types/combat";
    const lv = new Map((abilities || []).map((r) => [r.abilityHrid, r.level]));
    const ks = new Set(
      "head,body,legs,feet,hands,weapon,off_hand,pouch,back,neck,earrings,ring,charm,trinket".split(",")
    );
    const best = new Map();
    for (const { itemHrid: h, itemLocationHrid: l, enhancementLevel: e, count: c } of items) {
      if (c > 0 && !String(l).includes("market")) best.set(h, Math.max(best.get(h) || 0, e || 0));
    }
    const ord = (e) => {
      const v = e?.ordinal ?? e?.sortIndex ?? e?.order ?? e?.displayOrder;
      const s = typeof v === "string" ? v.trim() : v;
      if (s == null || s === "" || typeof s === "boolean") return;
      const n = +s;
      return Number.isFinite(n) ? n : String(s);
    };
    const picked = [];
    let rec = false;
    const rr = gameEntries(source),
      doc = pageWindow.document || document,
      da = "data-loadout-id";
    const dm = !rr.some(([, e]) => ord(e) !== undefined) && doc?.querySelectorAll ? new Map() : null;
    if (dm)
      for (const el of doc.querySelectorAll("[" + da + "]")) {
        const i = +(el.getAttribute?.(da) ?? el.dataset?.loadoutId);
        if (i > 0 && !dm.has(i)) dm.set(i, dm.size);
      }
    const rows = rr.sort(([ak, a], [bk, b]) => {
      const ai = +(a?.id ?? ak),
        bi = +(b?.id ?? bk);
      const dp = dm?.size ? (dm.get(ai) ?? 1e9) - (dm.get(bi) ?? 1e9) : 0;
      if (dp) return dp;
      const ao = ord(a) ?? 0,
        bo = ord(b) ?? 0;
      return ao !== bo ? (Number.isFinite(ao - bo) ? ao - bo : ao < bo ? -1 : 1) : ai - bi;
    });
    for (const [k, e] of rows) {
      const id = +(e?.id ?? k),
        name = typeof e?.name === "string" ? e.name.trim().slice(0, 80) : "";
      if (!Number.isSafeInteger(id) || id <= 0 || !name || !e.wearableMap || typeof e.wearableMap !== "object")
        continue;
      rec = true;
      if (e.actionTypeHrid !== ca) continue;
      const eq = {};
      let th = false;
      for (const [loc, ref] of gameEntries(e.wearableMap)) {
        const it = parseGameWearable(ref);
        if (!it || !isGameItemHrid(it.itemHrid)) continue;
        const sn = String(loc || it.locationHrid || "")
          .split("/")
          .pop();
        const sl = sn === "main_hand" || sn === "two_hand" ? "weapon" : sn;
        if (!ks.has(sl) || (sl === "weapon" && th)) continue;
        const el = e.useExactEnhancement ? it.enhancementLevel : (best.get(it.itemHrid) ?? it.enhancementLevel);
        eq[sl] = { itemHrid: it.itemHrid, enhancementLevel: Math.max(0, Math.min(20, Math.floor(el))) };
        if (sn === "two_hand") th = true;
      }
      if (th) delete eq.off_hand;
      const abAt =
        e.abilityMap &&
        ((i) => {
          const h = gameEntry(e.abilityMap, i);
          return { abilityHrid: h, level: Math.max(1, lv.get(h) || 1) };
        });
      const setup = readCombatSlots(
        abAt,
        e.foodItemHrids,
        e.drinkItemHrids,
        e.abilityCombatTriggersMap,
        e.consumableCombatTriggersMap,
        true
      );
      const o = ord(e),
        n = typeof o === "number" ? o : o !== undefined || dm?.size ? picked.length : undefined;
      const preset = {
        id,
        name,
        ...(Number.isFinite(n) ? { ordinal: n } : {}),
        actionTypeHrid: ca,
        equipment: eq,
        ...setup
      };
      if (Object.keys(eq).length || [preset.abilities, preset.food, preset.drinks].some((l) => l?.some(Boolean)))
        picked.push(preset);
      if (picked.length === 100) break;
    }
    return rec || !rows.length ? picked : undefined;
  }

  function extractLabyrinthProfile(state, character, items, abilities) {
    const MONSTER_TAILS =
      "cyclops,dryad,frost_sniper,giant_mantis,giant_scorpion,mimic,pyre_hunter,salamander,shadow_archer,siren".split(
        ","
      );
    const ALLOWED_SLOTS = new Set(
      "head,body,legs,feet,hands,weapon,off_hand,pouch,back,neck,earrings,ring,charm".split(",")
    );
    const num = (v) => {
      if (typeof v === "number" && Number.isFinite(v)) return v;
      if (typeof v === "string" && /^[+-]?\d+(?:\.\d+)?$/.test(v.trim())) return Number(v.trim());
      return null;
    };
    const toPascal = (tail) =>
      String(tail || "")
        .split("_")
        .filter(Boolean)
        .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
        .join("");
    const clampUpgrade = (v) => {
      const n = num(v);
      return n === null ? null : Math.max(0, Math.min(12, Math.floor(n)));
    };

    let detected = false;
    const info =
      state?.characterInfo && typeof state.characterInfo === "object"
        ? state.characterInfo
        : character && typeof character === "object"
          ? character
          : {};
    const upgrades = {
      damage: 0,
      attack_speed: 0,
      cast_speed: 0,
      critical_rate: 0,
      experience: 0
    };
    const upgradeFieldMap = [
      ["damage", "labyrinthCombatDamageLevel"],
      ["attack_speed", "labyrinthAttackSpeedLevel"],
      ["cast_speed", "labyrinthCastSpeedLevel"],
      ["critical_rate", "labyrinthCriticalRateLevel"],
      ["experience", "labyrinthExperienceLevel"]
    ];
    for (const [key, field] of upgradeFieldMap) {
      const val = clampUpgrade(info?.[field] ?? character?.[field]);
      if (val !== null) {
        upgrades[key] = val;
        detected = true;
      }
    }

    const lab =
      state?.characterLabyrinth && typeof state.characterLabyrinth === "object" ? state.characterLabyrinth : null;
    const setting =
      state?.characterSetting && typeof state.characterSetting === "object" ? state.characterSetting : null;
    const runActive = Boolean(
      lab &&
      ((Array.isArray(lab.roomData) && lab.roomData.length > 0) ||
        (typeof lab.pathData === "string" && lab.pathData.trim().length > 2) ||
        (Array.isArray(lab.pathData) && lab.pathData.length > 0) ||
        state?.labyrinthRoomProgress ||
        (Array.isArray(state?.labyrinthBattleMonsters) && state.labyrinthBattleMonsters.length > 0))
    );
    const hasSettingCrates = Boolean(
      setting &&
      (Object.hasOwn(setting, "labyrinthCoffeeCrateHrid") || Object.hasOwn(setting, "labyrinthFoodCrateHrid"))
    );
    const hasLabCrates = Boolean(
      lab && (Object.hasOwn(lab, "coffeeCrateItemHrid") || Object.hasOwn(lab, "foodCrateItemHrid"))
    );
    let coffeeCrate = "";
    let foodCrate = "";
    let cratesDetected = false;
    if (!runActive && hasSettingCrates) {
      coffeeCrate = String(setting.labyrinthCoffeeCrateHrid || "");
      foodCrate = String(setting.labyrinthFoodCrateHrid || "");
      cratesDetected = true;
      detected = true;
    } else if (hasLabCrates) {
      coffeeCrate = String(lab.coffeeCrateItemHrid || "");
      foodCrate = String(lab.foodCrateItemHrid || "");
      cratesDetected = true;
      if (coffeeCrate || foodCrate) detected = true;
    } else if (hasSettingCrates) {
      coffeeCrate = String(setting.labyrinthCoffeeCrateHrid || "");
      foodCrate = String(setting.labyrinthFoodCrateHrid || "");
      cratesDetected = true;
      detected = true;
    }
    const crates = { coffee: coffeeCrate, food: foodCrate };

    const maxEnhByItem = new Map();
    for (const it of Array.isArray(items) ? items : []) {
      if (!it?.itemHrid || !(Number(it.count) > 0)) continue;
      const enh = Math.max(0, Math.floor(Number(it.enhancementLevel || 0)));
      const prev = maxEnhByItem.get(it.itemHrid);
      if (prev === undefined || enh > prev) maxEnhByItem.set(it.itemHrid, enh);
    }
    const abilityLevelByHrid = new Map();
    for (const ab of Array.isArray(abilities) ? abilities : []) {
      if (!ab?.abilityHrid) continue;
      const lv = num(ab.level);
      if (lv !== null && lv > 0) abilityLevelByHrid.set(ab.abilityHrid, Math.floor(lv));
    }
    for (const [k, v] of gameEntries(state?.characterAbilityMap ?? state?.characterAbilityDict, true)) {
      const hrid = String(v?.abilityHrid || k || "");
      const lv = num(typeof v === "number" ? v : (v?.level ?? v?.currentLevel));
      if (hrid && lv !== null && lv > 0 && !abilityLevelByHrid.has(hrid)) {
        abilityLevelByHrid.set(hrid, Math.floor(lv));
      }
    }

    const lookupLoadout = (dict, id) => {
      if (!dict || !(id > 0)) return null;
      if (isGameMap(dict)) return gameEntry(dict, id) || null;
      if (dict[id]) return dict[id];
      if (dict[String(id)]) return dict[String(id)];
      for (const val of Object.values(dict)) {
        if (Number(val?.id) === id) return val;
      }
      return null;
    };
    const loadoutDict = state?.characterLoadoutDict ?? state?.characterLoadoutMap ?? null;
    const globalTriggerDict = state?.abilityCombatTriggersDict ?? state?.abilityCombatTriggersMap ?? null;
    const loadouts = {};
    const assignedLoadoutIds = new Set();
    const skipThresholds = {};

    if (setting) {
      for (const tail of MONSTER_TAILS) {
        const monsterHrid = "/monsters/" + tail;
        const suffix = toPascal(tail);
        const skipKey = "labyrinthSkip" + suffix;
        if (Object.hasOwn(setting, skipKey)) {
          const sk = num(setting[skipKey]);
          if (sk !== null) {
            skipThresholds[monsterHrid] = Math.floor(sk);
            detected = true;
          }
        }
        const loadoutKey = "labyrinthLoadout" + suffix;
        const loadoutId = Number(setting[loadoutKey] || 0);
        if (!(loadoutId > 0)) continue;
        const rawLoadout = loadoutDict ? lookupLoadout(loadoutDict, loadoutId) : null;
        if (rawLoadout && rawLoadout.actionTypeHrid !== "/action_types/combat" && rawLoadout.actionTypeHrid !== "") {
          continue;
        }
        assignedLoadoutIds.add(Math.floor(loadoutId));
        detected = true;
        if (!rawLoadout) continue;
        const equipment = {};
        for (const [locKey, rawRef] of gameEntries(rawLoadout.wearableMap, true)) {
          const parsed = parseGameWearable(rawRef);
          if (!parsed || typeof parsed.itemHrid !== "string" || !parsed.itemHrid) continue;
          if (parsed.itemHrid.includes("task_badge")) continue;
          const rawSlot = String(locKey || parsed.locationHrid || "")
            .replace(/^\/item_locations\//, "")
            .replace(/^\/equipment_types\//, "");
          const slot = rawSlot === "main_hand" || rawSlot === "two_hand" ? "weapon" : rawSlot;
          if (!ALLOWED_SLOTS.has(slot)) continue;
          const enh = rawLoadout.useExactEnhancement
            ? parsed.enhancementLevel
            : (maxEnhByItem.get(parsed.itemHrid) ?? parsed.enhancementLevel);
          equipment[slot] = { itemHrid: parsed.itemHrid, enhancementLevel: Math.max(0, Math.floor(enh)) };
        }
        const rawAbMap = rawLoadout.abilityMap || {};
        const useCurrentAbilities = rawLoadout.actionTypeHrid === "" && gameEntries(rawAbMap, true).length === 0;
        const abMap = useCurrentAbilities ? {} : rawAbMap;
        if (useCurrentAbilities) {
          const rawCur = state?.characterAbilityMap ?? state?.characterAbilityDict ?? state?.characterAbilities;
          for (const [, v] of gameEntries(rawCur, true)) {
            const sn = Number(v?.slotNumber || 0);
            if (sn >= 1 && sn <= 5 && v?.abilityHrid) abMap[sn] = String(v.abilityHrid);
          }
        }
        const abList = [];
        for (let slot = 1; slot <= 5; slot += 1) {
          const abHrid = String(abMap[slot] || abMap[String(slot)] || "");
          if (!abHrid) {
            abList.push({ abilityHrid: "", level: 1 });
          } else {
            abList.push({ abilityHrid: abHrid, level: abilityLevelByHrid.get(abHrid) || 1 });
          }
        }
        const rawTrigMap = useCurrentAbilities ? null : rawLoadout.abilityCombatTriggersMap;
        const rawTrigEntries = gameEntries(rawTrigMap, true);
        const triggerMap = {};
        if (rawTrigEntries.length > 0) {
          for (const [k, v] of rawTrigEntries) {
            if (!String(k).startsWith("/abilities/")) continue;
            triggerMap[String(k)] = copyGameTriggers(v);
          }
          for (const ab of abList) {
            if (!ab.abilityHrid) continue;
            if (!Object.hasOwn(triggerMap, ab.abilityHrid)) {
              triggerMap[ab.abilityHrid] = [];
            }
          }
        } else if (globalTriggerDict) {
          for (const ab of abList) {
            if (!ab.abilityHrid) continue;
            const gVal = gameEntry(globalTriggerDict, ab.abilityHrid);
            if (Array.isArray(gVal)) {
              triggerMap[ab.abilityHrid] = copyGameTriggers(gVal);
            }
          }
        }
        loadouts[monsterHrid] = {
          loadoutId: Math.floor(loadoutId),
          name: String(rawLoadout.name || ""),
          equipment,
          abilities: abList,
          triggerMap
        };
      }
    }

    if (!detected) return null;
    return {
      source: "game-live",
      upgrades,
      crates,
      ...(cratesDetected ? { cratesDetected: true } : {}),
      loadouts,
      ...(assignedLoadoutIds.size > 0 ? { assignedLoadoutCount: Math.min(10, assignedLoadoutIds.size) } : {}),
      skipThresholds
    };
  }

  function extractCharacterAchievements(state, character) {
    const TIER_KEYS = ["beginner", "novice", "adept", "veteran", "elite", "champion"];
    const achievements = {};
    const achievementTiers = {};
    let foundAnySource = false;

    const sources = [
      state?.characterAchievementMap,
      state?.characterAchievementDict,
      state?.characterAchievements,
      state?.completedAchievements,
      state?.achievementMap,
      character?.achievements
    ];
    for (const src of sources) {
      if (!src) continue;
      foundAnySource = true;
      if (Array.isArray(src)) {
        for (const item of src) {
          if (typeof item === "string" && item.startsWith("/achievements/")) {
            achievements[item] = true;
          } else if (item && typeof item === "object") {
            const hrid = String(item.achievementHrid || item.hrid || "");
            const done =
              item.isCompleted === true || item.completed === true || Boolean(item.completedTime || item.completedAt);
            if (hrid.startsWith("/achievements/") && done) achievements[hrid] = true;
          }
        }
      } else {
        for (const [k, v] of gameEntries(src, true)) {
          if (v === true || v === 1) {
            if (String(k).startsWith("/achievements/")) achievements[String(k)] = true;
          } else if (v && typeof v === "object") {
            const hrid = String(v.achievementHrid || v.hrid || k || "");
            const done = v.isCompleted === true || v.completed === true || Boolean(v.completedTime || v.completedAt);
            if (hrid.startsWith("/achievements/") && done) achievements[hrid] = true;
          }
        }
      }
    }

    for (const mapKey of ["achievementActionTypeBuffsMap", "achievementBuffsMap"]) {
      const buffMap = state?.[mapKey];
      if (!buffMap) continue;
      foundAnySource = true;
      for (const [, list] of gameEntries(buffMap, true)) {
        for (const b of Array.isArray(list) ? list : []) {
          const u = String(b?.uniqueHrid || "");
          const m = u.match(/^\/buff_uniques\/achievement_(beginner|novice|adept|veteran|elite|champion)_/);
          if (m) achievementTiers[m[1]] = true;
        }
      }
    }

    for (const tierKey of ["characterAchievementTierMap", "achievementTierMap", "achievementTiers"]) {
      const tMap = state?.[tierKey];
      if (!tMap) continue;
      foundAnySource = true;
      for (const [k, v] of gameEntries(tMap, true)) {
        const tail = String(v?.achievementTierHrid || v?.tierHrid || k || "")
          .replace(/^\/achievement_tiers\//, "")
          .toLowerCase();
        if (!TIER_KEYS.includes(tail)) continue;
        if (v === true || v === 1 || v?.isCompleted === true || v?.completed === true || v?.enabled === true) {
          achievementTiers[tail] = true;
        }
      }
    }

    if (!foundAnySource) return null;
    const fullTiers = {};
    for (const t of TIER_KEYS) fullTiers[t] = Boolean(achievementTiers[t]);
    return {
      achievements,
      achievementTiers: fullTiers
    };
  }

  function mwiSha256Hex(input) {
    const str = String(input ?? "");
    let bytes;
    if (typeof TextEncoder === "function") {
      bytes = new TextEncoder().encode(str);
    } else {
      const utf8 = unescape(encodeURIComponent(str));
      bytes = new Uint8Array(utf8.length);
      for (let i = 0; i < utf8.length; i++) bytes[i] = utf8.charCodeAt(i);
    }
    const K = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
      0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
      0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
      0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
      0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
      0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
      0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
      0xc67178f2
    ];
    let h0 = 0x6a09e667,
      h1 = 0xbb67ae85,
      h2 = 0x3c6ef372,
      h3 = 0xa54ff53a;
    let h4 = 0x510e527f,
      h5 = 0x9b05688c,
      h6 = 0x1f83d9ab,
      h7 = 0x5be0cd19;
    const bitLen = bytes.length * 8;
    const paddedLen = ((bytes.length + 9 + 63) >> 6) << 6;
    const buf = new Uint8Array(paddedLen);
    buf.set(bytes);
    buf[bytes.length] = 0x80;
    const view = new DataView(buf.buffer);
    view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
    view.setUint32(paddedLen - 4, bitLen >>> 0, false);
    const W = new Uint32Array(64);
    for (let off = 0; off < paddedLen; off += 64) {
      for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4, false);
      for (let i = 16; i < 64; i++) {
        const s0 =
          ((W[i - 15] >>> 7) | (W[i - 15] << 25)) ^ ((W[i - 15] >>> 18) | (W[i - 15] << 14)) ^ (W[i - 15] >>> 3);
        const s1 = ((W[i - 2] >>> 17) | (W[i - 2] << 15)) ^ ((W[i - 2] >>> 19) | (W[i - 2] << 13)) ^ (W[i - 2] >>> 10);
        W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
      }
      let a = h0,
        b = h1,
        c = h2,
        d = h3,
        e = h4,
        f = h5,
        g = h6,
        h = h7;
      for (let i = 0; i < 64; i++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) >>> 0;
        h = g;
        g = f;
        f = e;
        e = (d + t1) >>> 0;
        d = c;
        c = b;
        b = a;
        a = (t1 + t2) >>> 0;
      }
      h0 = (h0 + a) >>> 0;
      h1 = (h1 + b) >>> 0;
      h2 = (h2 + c) >>> 0;
      h3 = (h3 + d) >>> 0;
      h4 = (h4 + e) >>> 0;
      h5 = (h5 + f) >>> 0;
      h6 = (h6 + g) >>> 0;
      h7 = (h7 + h) >>> 0;
    }
    return [h0, h1, h2, h3, h4, h5, h6, h7].map((n) => n.toString(16).padStart(8, "0")).join("");
  }

  function computeOwnerProof(host, state, character, account = false) {
    const charId = Number(character?.id);
    const rawUid =
      character?.userID ?? character?.userId ?? state?.user?.id ?? state?.userInfo?.userID ?? state?.userInfo?.userId;
    const userId = Number(rawUid);
    const userCreatedAt = typeof state?.user?.createdAt === "string" ? state.user.createdAt.trim() : "";
    if (
      !Number.isSafeInteger(charId) ||
      charId <= 0 ||
      !Number.isSafeInteger(userId) ||
      userId <= 0 ||
      !userCreatedAt
    ) {
      return null;
    }
    const env = host.startsWith("test.") ? "test" : "live";
    const scope = account ? "account-proof-v1|" + env : "owner-proof-v1|" + env + "|" + charId;
    return "v1:" + mwiSha256Hex("mwi-" + scope + "|" + userId + "|" + userCreatedAt);
  }

  function capturePlannerCharacter(lang, game = findMwiGameState(lang)) {
    const { host, state, character } = game;
    const number = (value) =>
      typeof value === "number"
        ? value
        : typeof value === "string" && /^\d+(?:\.\d+)?$/.test(value)
          ? Number(value)
          : null;
    function levels(source, key) {
      return source == null
        ? null
        : gameEntries(source).map(([id, v]) => ({
            [key]: v?.[key] || v?.hrid || id,
            level: number(typeof v === "number" ? v : (v?.level ?? v?.currentLevel))
          }));
    }
    let buffs;
    for (const source of [state, character, state.guild]) {
      for (const k of [
        "characterGuildBuffMap",
        "characterGuildBuffDict",
        "characterGuildBuffs",
        "characterGuildBuffLevelMap",
        "characterGuildBuffLevelDict",
        "guildBuffLevelMap",
        "guildBuffLevelDict",
        "guildBuffLevels",
        "guildBuffMap",
        "guildBuffDict"
      ])
        if (source?.[k] != null) {
          buffs = source[k];
          break;
        }
      if (buffs != null) break;
    }
    const items = gameEntries(state.characterItemMap).map(([key, i]) => ({
      stackKey: String(key),
      id: i.id,
      itemHrid: i.itemHrid,
      itemLocationHrid: i.itemLocationHrid,
      count: number(i.count),
      enhancementLevel: number(i.enhancementLevel ?? 0)
    }));
    const rawAbilities = state.characterAbilityMap ?? state.characterAbilityDict ?? state.characterAbilities;
    const abilityRows =
      rawAbilities == null
        ? null
        : gameEntries(rawAbilities).map(([id, v]) => {
            const row = {
              abilityHrid: v?.abilityHrid || v?.hrid || id,
              level: number(typeof v === "number" ? v : (v?.level ?? v?.currentLevel)),
              slotNumber: number(v?.slotNumber)
            };
            const xp = typeof v === "object" && v !== null ? number(v.experience ?? v.xp ?? v.totalExperience) : null;
            if (xp !== null && Number.isFinite(xp) && xp >= 0) {
              row.experience = xp;
            }
            return row;
          });
    const abilities = abilityRows?.map(({ slotNumber: _slotNumber, ...row }) => row) ?? null;
    const equippedAbilities = new Map(
      abilityRows
        ?.filter((row) => row.level > 0)
        .map(({ slotNumber, abilityHrid, level }) => [slotNumber, { abilityHrid, level }])
    );
    const combatAction = "/action_types/combat";
    const foodSlots = state.actionTypeFoodSlotsDict ?? state.actionTypeFoodSlotsMap;
    const drinkSlots = state.actionTypeDrinkSlotsDict ?? state.actionTypeDrinkSlotsMap;
    const currentCombat = readCombatSlots(
      abilityRows && ((slot) => equippedAbilities.get(slot)),
      foodSlots && (gameEntry(foodSlots, combatAction) ?? []),
      drinkSlots && (gameEntry(drinkSlots, combatAction) ?? []),
      state.abilityCombatTriggersDict ?? state.abilityCombatTriggersMap,
      state.consumableCombatTriggersDict ?? state.consumableCombatTriggersMap
    );
    const labyrinth = extractLabyrinthProfile(state, character, items, abilities);
    const native = state.characterLoadoutDict ?? state.characterLoadoutMap;
    const source = hasGameEntries(native) ? native : (readNativeLoadoutPanel(character.id) ?? native);
    const loadouts = extractGameLoadouts(source, items, abilities);
    const ach = extractCharacterAchievements(state, character);
    const ownerProof = computeOwnerProof(host, state, character);
    const rawGameMode =
      character?.gameMode ?? character?.gameModeHrid ?? state?.gameMode ?? state?.characterInfo?.gameMode ?? null;
    const cleanedGameMode =
      typeof rawGameMode === "string"
        ? rawGameMode
            .trim()
            .toLowerCase()
            .replace(/^\/game_modes\//, "")
        : "";
    const gameMode =
      cleanedGameMode === "standard" || cleanedGameMode === "ironcow" || cleanedGameMode === "legacy_ironcow"
        ? cleanedGameMode
        : null;
    return {
      schema: "mwi-planner-character-v1",
      server: "api." + host,
      characterId: character.id,
      name: plannerCharacterName(character),
      observedAt: Date.now(),
      ...(gameMode ? { gameMode } : {}),
      ...(ownerProof ? { ownerProof } : {}),
      skills: gameEntries(state.characterSkillMap || state.characterSkills).map(([key, s]) => ({
        id: s.skillHrid || s.hrid || key,
        level: number(s.level),
        xp: number(s.experience)
      })),
      items,
      ...(loadouts ? { loadouts } : {}),
      ...(currentCombat ? { currentCombat } : {}),
      abilities,
      rooms: levels(state.characterHouseRoomDict ?? state.characterHouseRoomMap, "houseRoomHrid"),
      shrines: levels(buffs ?? ([null, 0].includes(character.guildId) ? [] : null), "guildBuffHrid"),
      ...(ach ? { achievements: ach.achievements, achievementTiers: ach.achievementTiers } : {}),
      communityBuffs: extractLiveCommunityBuffs(state, character),
      ...(labyrinth ? { labyrinth } : {})
    };
  }

  function isCombatStockItem(item, id = item?.hrid) {
    return Boolean(
      item?.consumableDetail?.usableInActionTypeMap?.["/action_types/combat"] ||
      (item?.categoryHrid === "/item_categories/scroll" &&
        /^\/items\/seal_of_(?:combat_drop|attack_speed|cast_speed|damage|critical_rate|wisdom|rare_find)$/.test(id))
    );
  }

  function capturePlannerCharacterMinimized(lang, itemKinds, forSync, game = findMwiGameState(lang)) {
    const { items, ...full } = capturePlannerCharacter(lang, game);
    const itemDetailMap =
      game.state.initClientData?.itemDetailMap ||
      game.state.clientData?.itemDetailMap ||
      game.state.itemDetailMap ||
      pageWindow.mwiHelper?.initClientData?.itemDetailMap ||
      pageWindow.mwi?.initClientData?.itemDetailMap ||
      game.state.itemDetailDict;
    const hasItemCatalog = Boolean(itemDetailMap || game.state.itemDetailDict || itemKinds);
    const consumableStock = Object.create(null);
    const dedup = new Map();
    let strippedCount = 0;
    for (const { itemHrid, itemLocationHrid, count, enhancementLevel } of items) {
      if (!itemHrid || !Number.isSafeInteger(count) || count <= 0 || String(itemLocationHrid).includes("market")) {
        strippedCount++;
        continue;
      }
      const meta = gameEntry(itemDetailMap, itemHrid) ?? gameEntry(game.state.itemDetailDict, itemHrid);
      const kind = itemKinds?.[itemHrid];
      if (meta ? isCombatStockItem(meta, itemHrid) : kind === "consumable") {
        const total = (consumableStock[itemHrid] || 0) + count;
        if (Number.isSafeInteger(total)) consumableStock[itemHrid] = total;
        continue;
      }
      const worn = /^\/item_locations\/(?!inventory$|market$)[a-z_]+$/.test(itemLocationHrid || "");
      if (
        !(meta
          ? meta.equipmentDetail || meta.categoryHrid === "/item_categories/equipment"
          : kind === "equipment" || (!hasItemCatalog && (worn || Number(enhancementLevel) > 0)))
      ) {
        strippedCount++;
        continue;
      }
      const enh = Math.max(0, Math.floor(Number(enhancementLevel || 0)));
      const key = itemHrid + "@" + enh;
      const prev = dedup.get(key);
      const loc = /^\/item_locations\/[a-z_]+$/.test(itemLocationHrid) ? itemLocationHrid : "/item_locations/inventory";
      if (prev) {
        prev.count += count;
        if (loc !== "/item_locations/inventory") prev.itemLocationHrid = loc;
      } else {
        dedup.set(key, { stackKey: "eq:" + key, itemHrid, itemLocationHrid: loc, count, enhancementLevel: enh });
      }
    }
    const accountProof = forSync && computeOwnerProof(game.host, game.state, game.character, true);
    return {
      ...full,
      ...(accountProof ? { accountProof } : {}),
      privacyMinimized: true,
      items: [...dedup.values()],
      ...(itemDetailMap || itemKinds ? { consumableStock } : {}),
      _localStrippedCount: strippedCount
    };
  }

  // The game mounts this dialog for profile_shared and loadout_shared responses.
  // Read the mounted props so closing the dialog or a different reply cannot change its owner.
  function captureViewedPlannerTeammate(game = findMwiGameState()) {
    const doc = pageWindow.document || document;
    const modal = doc.querySelector?.('[class*="SharableProfile_modalContainer"]');
    for (const fiber of gameFibers(modal)) {
      for (let f = fiber; f; f = f.return) {
        const props = f.stateNode?.props ?? f.memoizedProps;
        const raw = props?.profile || props?.loadout;
        if (!raw?.sharableCharacter) continue;
        const visible = game.state.sharableProfile || game.state.sharableLoadout;
        if (visible && visible !== raw) continue;
        return plannerViewedFragment(game, raw, Boolean(props.loadout), Date.now(), linkReaderOptions());
      }
    }
    return null;
  }

  // GamePage sets partyInfo from the current session's initialization and party_updated messages.
  function plannerPartyInfo(game) {
    if ("partyInfo" in game.state) return game.state.partyInfo;
    const doc = pageWindow.document || document;
    const panel = doc.querySelector?.('[class^="Party_party__"], [class*=" Party_party__"]');
    for (const root of gameFibers(panel)) {
      for (let f = root; f; f = f.return) {
        const props = f.stateNode?.props || f.memoizedProps;
        if (props?.partyInfo?.partySlotMap && Number(props.character?.id) === Number(game.character.id))
          return props.partyInfo;
      }
    }
  }

  function plannerCurrentParty(game, info = plannerPartyInfo(game)) {
    const id = Number(info?.party?.id);
    const ownerId = Number(game.character.id);
    const slotEntries = gameEntries(info?.partySlotMap);
    const slots = slotEntries.map(([, slot]) => slot);
    if (
      !Number.isSafeInteger(id) ||
      id <= 0 ||
      !slots.some((slot) => Number(slot?.characterID ?? slot?.characterId) === ownerId)
    ) {
      return { id: 0, members: [] };
    }
    const members = new Map();
    for (const [slotKey, slot] of slotEntries) {
      const characterId = Number(slot?.characterID ?? slot?.characterId);
      if (!Number.isSafeInteger(characterId) || characterId <= 0 || characterId === ownerId) continue;
      const peer = gameEntry(info.sharableCharacterMap, characterId);
      const name = plannerCharacterName(peer) || plannerCharacterName(slot);
      members.set(characterId, {
        characterId,
        name,
        slotId: Number(slot.id ?? slot.slotId ?? slot.slotID ?? slotKey) || 0,
        loadoutId: Number(slot.characterLoadoutID ?? slot.characterLoadoutId) || 0
      });
    }
    const rawAction = [
      info?.party?.actionHrid,
      info?.party?.actionHRID,
      info?.party?.combatActionHrid,
      info?.actionHrid
    ].find((v) => typeof v === "string" && /^\/actions\/combat\/[a-z0-9_]+$/.test(v));
    const actionHrid = rawAction || undefined;
    const rawTierCandidate = info?.party?.difficultyTier ?? info?.party?.tier ?? info?.difficultyTier;
    const rawTier = rawTierCandidate == null || rawTierCandidate === "" ? NaN : Number(rawTierCandidate);
    const difficultyTier = Number.isInteger(rawTier) && rawTier >= 0 && rawTier <= 5 ? rawTier : undefined;
    return {
      id,
      members: [...members.values()].slice(0, 4),
      ...(actionHrid && { actionHrid }),
      ...(difficultyTier != null && { difficultyTier })
    };
  }

  // The popups for party and guild-trial loadouts use the same reply slot.
  // Normalize already viewed game records using the same identity and field checks as the mounted dialog.
  function plannerViewedFragment(
    game,
    raw,
    isLoadout = false,
    observedAt = Date.now(),
    { itemKinds, supplyFields } = {}
  ) {
    if (!raw?.sharableCharacter) return null;
    const char = raw.sharableCharacter;
    const skillRows = gameEntries(raw.characterSkills).map(([, row]) => row);
    const wearables = gameEntries(raw.wearableItemMap).map(([, row]) => row);
    const ids = new Set(
      [
        char.id,
        char.characterID,
        char.characterId,
        raw.characterId,
        ...[...skillRows, ...wearables].map((row) => row?.characterID ?? row?.characterId)
      ]
        .filter((id) => id != null && Number(id) > 0)
        .map(Number)
    );
    if (ids.size !== 1) return null;
    const [characterId] = ids;
    const name =
      plannerCharacterName(char) ||
      plannerCurrentParty(game).members.find((row) => row.characterId === characterId)?.name;
    if (!Number.isSafeInteger(characterId) || characterId <= 0 || characterId === Number(game.character.id) || !name)
      return null;
    const env = game.host.startsWith("test.") ? "test" : "live";
    const meta = { ownerKey: env + ":" + game.character.id, characterId, name, observedAt };
    const items = wearables.filter(
      (i) =>
        isGameItemHrid(i?.itemHrid) &&
        (!itemKinds || itemKinds[i.itemHrid] === "equipment") &&
        (!isLoadout || !gameEntry(raw.missingItemLocationHridMap, i.itemLocationHrid))
    );
    const worn = Object.fromEntries(items.map((i) => [i.itemLocationHrid, i]));
    const equipment =
      extractGameLoadouts(
        { 1: { name: "1", actionTypeHrid: "/action_types/combat", wearableMap: worn, useExactEnhancement: true } },
        [],
        []
      )?.[0]?.equipment || {};
    const bySlot = new Map(
      (Array.isArray(raw.equippedAbilities) ? raw.equippedAbilities : [])
        .filter((a) => Number.isInteger(a?.level) && a.level > 0)
        .map((a) => [Number(a.slotNumber), { abilityHrid: a.abilityHrid, level: a.level }])
    );
    const detailMap =
      game.state.itemDetailDict ??
      game.state.itemDetailMap ??
      game.state.initClientData?.itemDetailMap ??
      pageWindow.mwiHelper?.initClientData?.itemDetailMap ??
      pageWindow.mwi?.initClientData?.itemDetailMap;
    const combatAction = "/action_types/combat";
    const supplyCategory = (id) => {
      if (!isGameItemHrid(id)) return null;
      const detail = gameEntry(detailMap, id);
      if (itemKinds && itemKinds[id] !== "consumable" && (Object.hasOwn(itemKinds, id) || !detail?.consumableDetail))
        return null;
      if (detail?.consumableDetail && !detail.consumableDetail.usableInActionTypeMap?.[combatAction]) return null;
      const field = supplyFields?.[id] || detail?.categoryHrid?.split("/").pop();
      return field === "food" ? "food" : field === "drinks" || field === "drink" ? "drinks" : null;
    };
    const readTypedSlots = (rows, expected) =>
      Array.from({ length: 3 }, (_, i) => {
        const row = gameEntry(rows, i);
        const id = typeof row === "string" ? row : row?.itemHrid;
        return supplyCategory(id) === expected ? id : null;
      });
    const actionSlot = (map, dict) => {
      const src = map ?? dict;
      return src && typeof src === "object" ? gameEntry(src, combatAction) : null;
    };
    const rawFood = [
      raw.foodItemHrids,
      raw.combatConsumables?.foodItemHrids,
      raw.foodHrids,
      actionSlot(raw.actionTypeFoodSlotsMap, raw.actionTypeFoodSlotsDict),
      Array.isArray(raw.food) ? raw.food : raw.food?.[combatAction]
    ].find(Array.isArray);
    const rawDrinks = [
      raw.drinkItemHrids,
      raw.combatConsumables?.drinkItemHrids,
      raw.drinkHrids,
      actionSlot(raw.actionTypeDrinkSlotsMap, raw.actionTypeDrinkSlotsDict),
      Array.isArray(raw.drinks) ? raw.drinks : raw.drinks?.[combatAction]
    ].find(Array.isArray);
    let food = rawFood ? readTypedSlots(rawFood, "food") : null;
    let drinks = rawDrinks ? readTypedSlots(rawDrinks, "drinks") : null;
    if (Array.isArray(raw.combatConsumables)) {
      const mixed = mixedCombatSlots(raw.combatConsumables, supplyCategory);
      if (!food || (!food.some(Boolean) && mixed.food.some(Boolean))) food = mixed.food;
      if (!drinks || (!drinks.some(Boolean) && mixed.drinks.some(Boolean))) drinks = mixed.drinks;
    }
    const generalLoadout = isLoadout && raw.actionTypeHrid !== combatAction;
    if (generalLoadout) {
      if (food && !food.some(Boolean)) food = null;
      if (drinks && !drinks.some(Boolean)) drinks = null;
    }
    const combatRules = !generalLoadout;
    const isCombatLoadout = isLoadout && raw.actionTypeHrid === combatAction;
    const hasNullMap = (keys) =>
      combatRules && keys.some((k) => Object.prototype.hasOwnProperty.call(raw, k) && raw[k] === null);
    const abilityRules =
      (combatRules &&
        (raw.abilityCombatTriggersMap ??
          raw.abilityCombatTriggersDict ??
          raw.combatAbilities?.abilityCombatTriggersMap ??
          raw.triggerMap)) ||
      (hasNullMap(["abilityCombatTriggersMap", "abilityCombatTriggersDict"]) ? {} : false);
    const supplyRules =
      (combatRules &&
        (raw.consumableCombatTriggersMap ??
          raw.consumableCombatTriggersDict ??
          raw.combatConsumables?.consumableCombatTriggersMap ??
          raw.triggerMap)) ||
      (hasNullMap(["consumableCombatTriggersMap", "consumableCombatTriggersDict"]) ? {} : false);
    const setup = readCombatSlots(
      Array.isArray(raw.equippedAbilities) && ((i) => bySlot.get(i)),
      food,
      drinks,
      abilityRules,
      supplyRules,
      isCombatLoadout
    );
    if (isLoadout) {
      if (!raw.hasLoadout || !["/action_types/combat", ""].includes(raw.actionTypeHrid)) return null;
      const config = { ...(raw.wearableItemMap && { equipment }), ...setup };
      if (!Object.keys(config).length) return null;
      const digest = mwiSha256Hex(JSON.stringify(config)).slice(0, 12);
      const id = String(raw.characterLoadoutId || raw.characterLoadoutID || raw.id || raw.name || digest);
      return {
        ...meta,
        preset: { ...config, id, characterName: name, name: String(raw.name || raw.loadoutName || "").slice(0, 80) }
      };
    }
    const levels = {};
    for (const row of skillRows) {
      const skill = String(row?.skillHrid || "")
        .split("/")
        .pop();
      if (
        ["stamina", "intelligence", "attack", "melee", "defense", "ranged", "magic"].includes(skill) &&
        Number.isInteger(row?.level) &&
        row.level > 0
      )
        levels[skill] = row.level;
    }
    const mapLevels = (map, prefix) =>
      Object.fromEntries(
        gameEntries(map)
          .filter(([key]) => String(key).startsWith(prefix))
          .map(([key, row]) => [key, Number(row?.level ?? row) || 0])
      );
    const player = { ...setup, name };
    if (raw.wearableItemMap) player.equipment = equipment;
    if (raw.characterSkills) player.levels = levels;
    if (raw.characterHouseRoomMap) player.houseRooms = mapLevels(raw.characterHouseRoomMap, "/house_rooms/");
    if (raw.guildBuffLevelMap) player.guildBuffs = mapLevels(raw.guildBuffLevelMap, "/guild_buffs/");
    if (Array.isArray(raw.characterAchievements))
      player.achievements = Object.fromEntries(
        raw.characterAchievements
          .filter((a) => a?.isCompleted && a.achievementHrid?.startsWith("/achievements/"))
          .map((a) => [a.achievementHrid, true])
      );
    return { ...meta, player };
  }

  function findMwiAccountState(host = location.hostname) {
    const cleanHost = String(host || location.hostname || "")
      .toLowerCase()
      .replace(/^www\./, "");
    const root = (pageWindow.document || document).getElementById("root");
    const start =
      root && Object.keys(root).find((k) => k.startsWith("__reactContainer") || k.startsWith("__reactFiber"));
    const queue = start ? [root[start]] : [];
    const seen = new Set();
    let user = null;
    let characters = null;
    const pickUser = (obj) => {
      const u = obj?.user;
      if (
        u &&
        typeof u === "object" &&
        Number.isSafeInteger(Number(u.id)) &&
        Number(u.id) > 0 &&
        typeof u.createdAt === "string" &&
        u.createdAt.trim()
      )
        return u;
      return null;
    };
    const pickChars = (obj) => {
      for (const key of ["characters", "characterList", "accountCharacters"]) {
        const list = obj?.[key];
        if (!Array.isArray(list) || !list.length) continue;
        const valid = list.filter(
          (c) => c && typeof c === "object" && Number.isSafeInteger(Number(c.id)) && Number(c.id) > 0
        );
        if (valid.length) return valid;
      }
      return null;
    };
    while (queue.length && seen.size < 2500 && (!user || !characters)) {
      const f = queue.pop();
      if (!f || seen.has(f)) continue;
      seen.add(f);
      for (const bag of [f.stateNode?.state, f.stateNode?.props, f.memoizedProps, f.memoizedState]) {
        if (!bag || typeof bag !== "object") continue;
        if (!user) user = pickUser(bag);
        if (!characters) characters = pickChars(bag);
        if (bag.memoizedState && typeof bag.memoizedState === "object") {
          if (!user) user = pickUser(bag.memoizedState);
          if (!characters) characters = pickChars(bag.memoizedState);
        }
      }
      queue.push(f.child, f.sibling, f.current, f.stateNode?.current);
    }
    return user ? { host: cleanHost, user, characters } : null;
  }

  // Observe /characterSelect (or /v1/characters) to bind all characters on the same account.
  async function plannerCharacterSelectProofs(host = location.hostname, fetchCharacters = globalThis.fetch) {
    const account = findMwiAccountState(host);
    if (!account?.user?.createdAt) return null;
    const userId = Number(account.user.id);
    let chars = Array.isArray(account.characters) ? account.characters : [];
    if (!chars.length && fetchCharacters) {
      const test = account.host.startsWith("test.");
      const domain = account.host.replace(/^test\./, "");
      const response = await fetchCharacters("https://" + (test ? "api-test." : "api.") + domain + "/v1/characters", {
        credentials: "include"
      });
      if (response.ok) {
        const body = await response.json();
        if (Array.isArray(body?.characters)) chars = body.characters;
      }
    }
    const valid = chars
      .filter((c) => {
        const id = Number(c?.id);
        const uid = c?.userID ?? c?.userId;
        return Number.isSafeInteger(id) && id > 0 && (!uid || Number(uid) === userId);
      })
      .slice(0, 4);
    if (!valid.length) return null;
    const state = { user: account.user };
    const accountProof = computeOwnerProof(account.host, state, { id: Number(valid[0].id), userID: userId }, true);
    if (!accountProof) return null;
    const proofs = Object.fromEntries(
      valid
        .map((c) => [Number(c.id), computeOwnerProof(account.host, state, { id: Number(c.id), userID: userId })])
        .filter(([, proof]) => Boolean(proof))
    );
    if (!Object.keys(proofs).length) return null;
    return {
      accountProof,
      proofs,
      env: account.host.startsWith("test.") ? "test" : "live",
      characterIds: Object.keys(proofs).map(Number)
    };
  }

  // Only the game's own character-selection endpoint is used for legacy account verification.
  async function plannerSiblingProofs(game, fetchCharacters = globalThis.fetch) {
    if (!fetchCharacters || !game.state.user?.createdAt) return {};
    const test = game.host.startsWith("test.");
    const domain = game.host.replace(/^test\./, "");
    const response = await fetchCharacters("https://" + (test ? "api-test." : "api.") + domain + "/v1/characters", {
      credentials: "include"
    });
    if (!response.ok) return {};
    const { characters } = await response.json();
    if (!Array.isArray(characters) || !characters.some((c) => Number(c.id) === Number(game.character.id))) return {};
    return Object.fromEntries(
      characters
        .slice(0, 4)
        .filter((c) => Number.isSafeInteger(c.id) && c.id > 0)
        .map((c) => [c.id, computeOwnerProof(game.host, game.state, { ...game.character, id: c.id })])
    );
  }

  const PLANNER_COMBAT_ACTION_RE = /^\/actions\/combat\/[a-z0-9_]+$/;
  const PLANNER_COMBAT_SLOTS = new Set([
    "head",
    "body",
    "legs",
    "feet",
    "hands",
    "weapon",
    "off_hand",
    "pouch",
    "back",
    "neck",
    "earrings",
    "ring",
    "charm",
    "trinket"
  ]);
  const PLANNER_COMBAT_SKILLS = new Set(["stamina", "intelligence", "attack", "melee", "defense", "ranged", "magic"]);

  function plannerNormalizeTier(raw) {
    if (raw == null || raw === "") return null;
    const n = Number(raw);
    return Number.isInteger(n) && n >= 0 && n <= 5 ? n : null;
  }

  function plannerExtractBattleUnits(players) {
    const list = Array.isArray(players) ? players : gameEntries(players).map(([, v]) => v);
    const out = [];
    for (const unit of list) {
      if (!unit || typeof unit !== "object") continue;
      const cid = Number(unit.character?.id ?? unit.characterId ?? unit.characterID ?? unit.id);
      const name = plannerCharacterName(unit.character || unit);
      if (!(Number.isSafeInteger(cid) && cid > 0) && !name) continue;
      const maxHp = Math.floor(Number(unit.maxHitpoints ?? unit.combatDetails?.maxHitpoints));
      const maxMp = Math.floor(Number(unit.maxManapoints ?? unit.combatDetails?.maxManapoints));
      const combatLevel = Math.floor(Number(unit.combatDetails?.combatStats?.combatLevel ?? unit.combatLevel));
      const rawAbilities = Array.isArray(unit.combatAbilities) ? unit.combatAbilities : unit.abilities;
      const abilities = Array.isArray(rawAbilities)
        ? rawAbilities
            .map((a) => {
              const hrid = typeof a === "string" ? a : a?.abilityHrid;
              if (typeof hrid !== "string" || !hrid.startsWith("/abilities/")) return null;
              const lv = Math.floor(Number(a?.level));
              return Number.isFinite(lv) && lv > 0 ? { abilityHrid: hrid, level: lv } : { abilityHrid: hrid };
            })
            .filter(Boolean)
            .slice(0, 5)
        : [];
      out.push({
        ...(Number.isSafeInteger(cid) && cid > 0 ? { characterId: cid } : {}),
        ...(name ? { name } : {}),
        ...(Number.isFinite(maxHp) && maxHp > 0 ? { maxHitpoints: maxHp } : {}),
        ...(Number.isFinite(maxMp) && maxMp > 0 ? { maxManapoints: maxMp } : {}),
        ...(Number.isFinite(combatLevel) && combatLevel > 0 ? { combatLevel } : {}),
        ...(abilities.length ? { abilities } : {})
      });
    }
    return out;
  }

  function plannerActiveCombatAction(game, recentActions) {
    const sources = [
      game?.state?.characterActions,
      recentActions,
      game?.state?.currentActions,
      game?.state?.currentAction ? [game.state.currentAction] : null
    ];
    for (const src of sources) {
      const rows = Array.isArray(src) ? src : gameEntries(src).map(([, v]) => v);
      const active = rows.find((row) => row && typeof row === "object" && row.isDone !== true);
      if (!active) continue;
      const actionHrid = typeof active.actionHrid === "string" ? active.actionHrid : "";
      if (!PLANNER_COMBAT_ACTION_RE.test(actionHrid)) return null;
      const difficultyTier = plannerNormalizeTier(active.difficultyTier ?? active.tier);
      const partyId = Number(active.partyId ?? active.partyID ?? 0);
      return {
        actionHrid,
        difficultyTier,
        partyId: Number.isSafeInteger(partyId) && partyId > 0 ? partyId : 0
      };
    }
    return null;
  }

  // Only returns a result when the player has genuinely started combat (never idle or draft party lobby).
  function plannerActiveCombat(game, { battleEvent = null, recentActions = null, partyInfo = undefined } = {}) {
    if (!game?.character?.id) return null;
    const ownerId = Number(game.character.id);
    const ownerName = plannerCharacterName(game.character);
    const info = partyInfo !== undefined ? partyInfo : plannerPartyInfo(game);
    const party = info ? plannerCurrentParty(game, info) : { id: 0, members: [] };
    const activeAction = plannerActiveCombatAction(game, recentActions);
    const isBattleMsg = battleEvent?.type === "new_battle";
    const battleAction = isBattleMsg
      ? [battleEvent?.actionHrid, battleEvent?.combatActionHrid, battleEvent?.zoneHrid].find(
          (v) => typeof v === "string" && PLANNER_COMBAT_ACTION_RE.test(v)
        )
      : undefined;
    const battleMatchesAction = !activeAction || !battleAction || battleAction === activeAction.actionHrid;
    const battleUnits = isBattleMsg && battleMatchesAction ? plannerExtractBattleUnits(battleEvent.players) : [];
    const ownerInBattle =
      isBattleMsg &&
      battleMatchesAction &&
      (!battleUnits.length ||
        battleUnits.some((u) => (u.characterId && u.characterId === ownerId) || (ownerName && u.name === ownerName)));
    if (!activeAction && !ownerInBattle) return null;

    const partyStatus = String(info?.party?.status || info?.party?.partyStatus || "").toLowerCase();
    const partyInCombat = Boolean(
      party.id > 0 &&
      (activeAction?.partyId === party.id ||
        (activeAction &&
          !activeAction.partyId &&
          party.actionHrid &&
          party.actionHrid === activeAction.actionHrid &&
          (battleUnits.length > 1 || info?.party?.isInCombat === true || partyStatus.includes("combat"))) ||
        (ownerInBattle &&
          (battleUnits.length > 1 || info?.party?.isInCombat === true || partyStatus.includes("combat"))))
    );

    const actionHrid = activeAction?.actionHrid || battleAction || (partyInCombat ? party.actionHrid : "");
    if (!PLANNER_COMBAT_ACTION_RE.test(actionHrid || "")) return null;

    const difficultyTier =
      activeAction?.difficultyTier ??
      (battleMatchesAction ? plannerNormalizeTier(battleEvent?.difficultyTier ?? battleEvent?.tier) : null) ??
      (partyInCombat ? plannerNormalizeTier(party.difficultyTier) : null) ??
      0;

    return {
      roomType: partyInCombat || battleUnits.length > 1 ? "party" : "solo",
      partyId: partyInCombat ? party.id : activeAction?.partyId || 0,
      actionHrid,
      difficultyTier,
      trigger: ownerInBattle ? "new_battle" : "active_action",
      battleUnits
    };
  }

  function plannerExtractWornEquipmentFromSnapshot(snap) {
    const eq = {};
    let twoHand = false;
    for (const row of Array.isArray(snap?.items) ? snap.items : []) {
      const loc = String(row?.itemLocationHrid || "");
      if (!loc.startsWith("/item_locations/") || loc === "/item_locations/inventory" || loc.includes("market"))
        continue;
      const rawSlot = loc.slice("/item_locations/".length);
      const slot = rawSlot === "main_hand" || rawSlot === "two_hand" ? "weapon" : rawSlot;
      if (!PLANNER_COMBAT_SLOTS.has(slot)) continue;
      if (!isGameItemHrid(row.itemHrid) || !(Number(row.count) > 0)) continue;
      if (rawSlot === "two_hand") twoHand = true;
      eq[slot] = {
        itemHrid: row.itemHrid,
        enhancementLevel: Math.max(0, Math.min(20, Math.floor(Number(row.enhancementLevel) || 0)))
      };
    }
    if (twoHand) delete eq.off_hand;
    return eq;
  }

  function plannerCanonicalObject(obj) {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return obj;
    const out = {};
    for (const key of Object.keys(obj).sort()) out[key] = plannerCanonicalObject(obj[key]);
    return out;
  }

  function plannerCombatRoomRecord(game, snap, partyRecord, activeCombat, now = Date.now()) {
    if (!snap || !activeCombat || !PLANNER_COMBAT_ACTION_RE.test(activeCombat.actionHrid || "")) return null;
    const env = /test[.-]/.test(String(snap.server || game?.host || "")) ? "test" : "live";
    const characterId = Number(snap.characterId);
    if (!Number.isSafeInteger(characterId) || characterId <= 0) return null;
    const ownerKey = env + ":" + characterId;

    const levels = {};
    for (const row of Array.isArray(snap.skills) ? snap.skills : []) {
      const sk = String(row?.id || "")
        .split("/")
        .pop();
      const lv = Math.floor(Number(row?.level));
      if (PLANNER_COMBAT_SKILLS.has(sk) && Number.isFinite(lv) && lv > 0) levels[sk] = lv;
    }
    if (!Object.keys(levels).length) return null;

    const abilityLevels = {};
    for (const row of Array.isArray(snap.abilities) ? snap.abilities : []) {
      const lv = Math.floor(Number(row?.level));
      if (typeof row?.abilityHrid === "string" && row.abilityHrid.startsWith("/abilities/") && lv > 0) {
        abilityLevels[row.abilityHrid] = lv;
      }
    }
    const houseRooms = {};
    for (const row of Array.isArray(snap.rooms) ? snap.rooms : []) {
      const lv = Math.floor(Number(row?.level));
      if (typeof row?.houseRoomHrid === "string" && row.houseRoomHrid.startsWith("/house_rooms/") && lv >= 0) {
        houseRooms[row.houseRoomHrid] = lv;
      }
    }
    const guildBuffs = {};
    for (const row of Array.isArray(snap.shrines) ? snap.shrines : []) {
      const lv = Math.floor(Number(row?.level));
      if (typeof row?.guildBuffHrid === "string" && row.guildBuffHrid.endsWith("_combat") && lv >= 0) {
        guildBuffs[row.guildBuffHrid] = lv;
      }
    }
    const achievements =
      snap.achievements && typeof snap.achievements === "object"
        ? Object.fromEntries(
            Object.entries(snap.achievements).filter(([k, v]) => k.startsWith("/achievements/") && v === true)
          )
        : {};

    const equipment = plannerExtractWornEquipmentFromSnapshot(snap);
    const currentCombat = snap.currentCombat && typeof snap.currentCombat === "object" ? snap.currentCombat : {};

    const membersById = new Map();
    if (activeCombat.roomType === "party") {
      const partyMembers =
        partyRecord?.ownerKey === ownerKey &&
        (!activeCombat.partyId || partyRecord.id === activeCombat.partyId) &&
        Array.isArray(partyRecord.members)
          ? partyRecord.members
          : [];
      for (const row of partyMembers) {
        const cid = Number(row?.characterId);
        if (!Number.isSafeInteger(cid) || cid <= 0 || cid === characterId) continue;
        membersById.set(cid, {
          characterId: cid,
          name: String(row.name || "")
            .trim()
            .slice(0, 64),
          loadoutId: Number(row.loadoutId) || 0,
          expectsSelectedLoadout: Number(row.loadoutId) > 0,
          ...(row.loadoutStatus ? { loadoutStatus: row.loadoutStatus } : {}),
          observed: {
            hasProfile: Boolean(row.profile?.player),
            hasLoadout: Boolean(row.loadout?.preset),
            inBattle: false
          },
          ...(row.profile?.player
            ? { profile: { observedAt: row.profile.observedAt || now, player: row.profile.player } }
            : {}),
          ...(row.loadout?.preset
            ? {
                loadout: {
                  observedAt: row.loadoutViewedAt || row.loadout.observedAt || now,
                  preset: row.loadout.preset
                }
              }
            : {})
        });
      }
      for (const unit of Array.isArray(activeCombat.battleUnits) ? activeCombat.battleUnits : []) {
        const cid =
          Number(unit.characterId) ||
          [...membersById.values()].find((m) => unit.name && m.name === unit.name)?.characterId ||
          0;
        if (!Number.isSafeInteger(cid) || cid <= 0 || cid === characterId) continue;
        const existing = membersById.get(cid) || {
          characterId: cid,
          name: String(unit.name || "")
            .trim()
            .slice(0, 64),
          loadoutId: 0,
          expectsSelectedLoadout: false,
          observed: { hasProfile: false, hasLoadout: false, inBattle: true }
        };
        existing.name =
          existing.name ||
          String(unit.name || "")
            .trim()
            .slice(0, 64);
        existing.observed.inBattle = true;
        const { characterId: _dropCid, ...safeUnit } = unit;
        if (Object.keys(safeUnit).length) existing.battleUnit = safeUnit;
        membersById.set(cid, existing);
      }
    }
    const members = [...membersById.values()].sort((a, b) => a.characterId - b.characterId).slice(0, 4);
    const roomType =
      activeCombat.roomType === "party" || members.length > 0 || activeCombat.partyId > 0 ? "party" : "solo";

    const signature = JSON.stringify(
      plannerCanonicalObject({
        ownerKey,
        roomType,
        actionHrid: activeCombat.actionHrid,
        difficultyTier: activeCombat.difficultyTier,
        equipment,
        currentCombat,
        levels,
        members: members.map((m) => ({ characterId: m.characterId, loadoutId: m.loadoutId }))
      })
    );
    const id = "cr_" + mwiSha256Hex(signature).slice(0, 20);

    return {
      schema: "mwi-combat-room-v1",
      id,
      ownerKey,
      server: snap.server,
      characterId,
      characterName: snap.name,
      roomType,
      partyId: activeCombat.partyId || 0,
      actionHrid: activeCombat.actionHrid,
      difficultyTier: activeCombat.difficultyTier,
      trigger: activeCombat.trigger,
      firstSeenAt: now,
      lastSeenAt: now,
      battleCount: 1,
      ...(snap.communityBuffs ? { communityBuffs: snap.communityBuffs } : {}),
      self: {
        gameMode: snap.gameMode || "standard",
        levels,
        abilityLevels,
        equipment,
        currentCombat,
        houseRooms,
        guildBuffs,
        achievements
      },
      members
    };
  }

  // Invite history also contains passive roster observations. Only read confirmed profile views.
  function plannerInviteFragment(game, row, readFragment) {
    const viewed = row.requestedView === true || row.source === "chat" || row.source === "leaderboard";
    const p = row.progressSnapshot;
    const observedAt = Date.parse(row.viewedAt);
    if (!viewed || !p || !Number.isFinite(observedAt) || !/^character:\d+$/.test(row.playerKey)) return null;
    const raw = {
      sharableCharacter: { id: Number(row.playerKey.slice("character:".length)), name: row.characterName },
      characterSkills: p.skills,
      equippedAbilities: p.equippedAbilities,
      characterAchievements: p.achievements?.map((a) => ({ ...a, isCompleted: a.completed })),
      wearableItemMap:
        p.equipment && Object.fromEntries(p.equipment.map((i) => [i.slotHrid, { ...i, itemLocationHrid: i.slotHrid }])),
      characterHouseRoomMap: p.houseRooms && Object.fromEntries(p.houseRooms.map((r) => [r.roomHrid, r.level])),
      guildBuffLevelMap: p.guildBuffLevelMap ?? p.guildBuffs ?? row.guildBuffLevelMap,
      combatConsumables: p.combatConsumables ?? row.combatConsumables,
      foodItemHrids: p.foodItemHrids ?? row.foodItemHrids,
      drinkItemHrids: p.drinkItemHrids ?? row.drinkItemHrids,
      actionTypeFoodSlotsMap: p.actionTypeFoodSlotsMap ?? row.actionTypeFoodSlotsMap,
      actionTypeDrinkSlotsMap: p.actionTypeDrinkSlotsMap ?? row.actionTypeDrinkSlotsMap,
      abilityCombatTriggersMap: p.abilityCombatTriggersMap ?? row.abilityCombatTriggersMap,
      consumableCombatTriggersMap: p.consumableCombatTriggersMap ?? row.consumableCombatTriggersMap,
      triggerMap: p.triggerMap ?? row.triggerMap
    };
    return readFragment(game, raw, false, observedAt);
  }

  async function readPlannerInviteViews(game, idb, readFragment = globalThis.MwiPlannerViewedFragment) {
    const dbName = "mwi-guild-invite-tracker";
    if (!idb?.databases) return [];
    const namespace = location.hostname.toLowerCase() + "|character:" + game.character.id;
    return new Promise((resolve) => {
      let db,
        tx,
        settled = false;
      const latest = new Map();
      const timer = setTimeout(() => {
        try {
          tx?.abort();
        } catch {
          /* Already completed. */
        }
        finish();
      }, 3000);
      function finish() {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        db?.close();
        resolve([...latest.values()]);
      }
      function readCursor() {
        if (!db.objectStoreNames.contains("profileObservations")) return finish();
        tx = db.transaction("profileObservations", "readonly");
        tx.oncomplete = tx.onerror = tx.onabort = finish;
        const store = tx.objectStore("profileObservations");
        if (!store.indexNames.contains("namespace_viewed")) return finish();
        const range = IDBKeyRange.bound([namespace, ""], [namespace, []]);
        const cursor = store.index("namespace_viewed").openCursor(range);
        cursor.onsuccess = () => {
          const entry = cursor.result;
          if (settled || !entry) return;
          try {
            const fragment = plannerInviteFragment(game, entry.value, readFragment);
            if (fragment) {
              // The index visits ISO timestamps in order. Refresh the insertion order along with the fields.
              fragment.player = { ...latest.get(fragment.characterId)?.player, ...fragment.player };
              latest.delete(fragment.characterId);
              latest.set(fragment.characterId, fragment);
            }
          } catch {
            /* Skip one malformed old observation. */
          }
          entry.continue();
        };
      }
      Promise.resolve()
        .then(() => idb.databases())
        .then((names) => {
          if (settled || !names.some((entry) => entry.name === dbName)) return finish();
          const open = idb.open(dbName);
          open.onupgradeneeded = () => open.transaction.abort();
          open.onerror = finish;
          open.onsuccess = () => {
            db = open.result;
            if (settled) return db.close();
            try {
              readCursor();
            } catch {
              finish();
            }
          };
        })
        .catch(finish);
    });
  }

  let readerOptions;
  function linkReaderOptions() {
    if (readerOptions) return readerOptions;
    const itemKinds = Object.create(null),
      supplyFields = Object.create(null);
    for (const id of "/items/apple_gummy /items/apple_yogurt /items/attack_coffee /items/blackberry_cake /items/blackberry_donut /items/blueberry_cake /items/blueberry_donut /items/channeling_coffee /items/critical_coffee /items/cupcake /items/defense_coffee /items/donut /items/dragon_fruit_gummy /items/dragon_fruit_yogurt /items/gummy /items/intelligence_coffee /items/lucky_coffee /items/magic_coffee /items/marsberry_cake /items/marsberry_donut /items/melee_coffee /items/mooberry_cake /items/mooberry_donut /items/orange_gummy /items/orange_yogurt /items/peach_gummy /items/peach_yogurt /items/plum_gummy /items/plum_yogurt /items/ranged_coffee /items/seal_of_attack_speed /items/seal_of_cast_speed /items/seal_of_combat_drop /items/seal_of_critical_rate /items/seal_of_damage /items/seal_of_rare_find /items/seal_of_wisdom /items/spaceberry_cake /items/spaceberry_donut /items/stamina_coffee /items/star_fruit_gummy /items/star_fruit_yogurt /items/strawberry_cake /items/strawberry_donut /items/super_attack_coffee /items/super_defense_coffee /items/super_intelligence_coffee /items/super_magic_coffee /items/super_melee_coffee /items/super_ranged_coffee /items/super_stamina_coffee /items/swiftness_coffee /items/ultra_attack_coffee /items/ultra_defense_coffee /items/ultra_intelligence_coffee /items/ultra_magic_coffee /items/ultra_melee_coffee /items/ultra_ranged_coffee /items/ultra_stamina_coffee /items/wisdom_coffee /items/yogurt".split(
      " "
    ))
      itemKinds[id] = "consumable";
    for (const id of "/items/acrobatic_hood /items/acrobatic_hood_refined /items/advanced_alchemy_charm /items/advanced_attack_charm /items/advanced_brewing_charm /items/advanced_cheesesmithing_charm /items/advanced_cooking_charm /items/advanced_crafting_charm /items/advanced_defense_charm /items/advanced_enhancing_charm /items/advanced_foraging_charm /items/advanced_intelligence_charm /items/advanced_magic_charm /items/advanced_melee_charm /items/advanced_milking_charm /items/advanced_ranged_charm /items/advanced_stamina_charm /items/advanced_tailoring_charm /items/advanced_task_badge /items/advanced_woodcutting_charm /items/alchemists_bottoms /items/alchemists_top /items/anchorbound_plate_body /items/anchorbound_plate_body_refined /items/anchorbound_plate_legs /items/anchorbound_plate_legs_refined /items/arcane_bow /items/arcane_crossbow /items/arcane_fire_staff /items/arcane_nature_staff /items/arcane_shield /items/arcane_water_staff /items/artificer_cape /items/artificer_cape_refined /items/azure_alembic /items/azure_boots /items/azure_brush /items/azure_buckler /items/azure_bulwark /items/azure_chisel /items/azure_enhancer /items/azure_gauntlets /items/azure_hammer /items/azure_hatchet /items/azure_helmet /items/azure_mace /items/azure_needle /items/azure_plate_body /items/azure_plate_legs /items/azure_pot /items/azure_shears /items/azure_spatula /items/azure_spear /items/azure_sword /items/bamboo_boots /items/bamboo_gloves /items/bamboo_hat /items/bamboo_robe_bottoms /items/bamboo_robe_top /items/basic_alchemy_charm /items/basic_attack_charm /items/basic_brewing_charm /items/basic_cheesesmithing_charm /items/basic_cooking_charm /items/basic_crafting_charm /items/basic_defense_charm /items/basic_enhancing_charm /items/basic_foraging_charm /items/basic_intelligence_charm /items/basic_magic_charm /items/basic_melee_charm /items/basic_milking_charm /items/basic_ranged_charm /items/basic_stamina_charm /items/basic_tailoring_charm /items/basic_task_badge /items/basic_woodcutting_charm /items/beast_boots /items/beast_bracers /items/beast_chaps /items/beast_hood /items/beast_tunic /items/birch_bow /items/birch_crossbow /items/birch_fire_staff /items/birch_nature_staff /items/birch_shield /items/birch_water_staff /items/bishops_codex /items/bishops_codex_refined /items/black_bear_shoes /items/blazing_trident /items/blazing_trident_refined /items/blooming_trident /items/blooming_trident_refined /items/brewers_bottoms /items/brewers_top /items/burble_alembic /items/burble_boots /items/burble_brush /items/burble_buckler /items/burble_bulwark /items/burble_chisel /items/burble_enhancer /items/burble_gauntlets /items/burble_hammer /items/burble_hatchet /items/burble_helmet /items/burble_mace /items/burble_needle /items/burble_plate_body /items/burble_plate_legs /items/burble_pot /items/burble_shears /items/burble_spatula /items/burble_spear /items/burble_sword /items/cedar_bow /items/cedar_crossbow /items/cedar_fire_staff /items/cedar_nature_staff /items/cedar_shield /items/cedar_water_staff /items/celestial_alembic /items/celestial_brush /items/celestial_chisel /items/celestial_enhancer /items/celestial_hammer /items/celestial_hatchet /items/celestial_needle /items/celestial_pot /items/celestial_shears /items/celestial_spatula /items/centaur_boots /items/chance_cape /items/chance_cape_refined /items/chaotic_flail /items/chaotic_flail_refined /items/cheese_alembic /items/cheese_boots /items/cheese_brush /items/cheese_buckler /items/cheese_bulwark /items/cheese_chisel /items/cheese_enhancer /items/cheese_gauntlets /items/cheese_hammer /items/cheese_hatchet /items/cheese_helmet /items/cheese_mace /items/cheese_needle /items/cheese_plate_body /items/cheese_plate_legs /items/cheese_pot /items/cheese_shears /items/cheese_spatula /items/cheese_spear /items/cheese_sword /items/cheesemakers_bottoms /items/cheesemakers_top /items/chefs_bottoms /items/chefs_top /items/chimerical_quiver /items/chimerical_quiver_refined /items/chrono_gloves /items/collectors_boots /items/colossus_plate_body /items/colossus_plate_legs /items/corsair_helmet /items/corsair_helmet_refined /items/cotton_boots /items/cotton_gloves /items/cotton_hat /items/cotton_robe_bottoms /items/cotton_robe_top /items/crafters_bottoms /items/crafters_top /items/crimson_alembic /items/crimson_boots /items/crimson_brush /items/crimson_buckler /items/crimson_bulwark /items/crimson_chisel /items/crimson_enhancer /items/crimson_gauntlets /items/crimson_hammer /items/crimson_hatchet /items/crimson_helmet /items/crimson_mace /items/crimson_needle /items/crimson_plate_body /items/crimson_plate_legs /items/crimson_pot /items/crimson_shears /items/crimson_spatula /items/crimson_spear /items/crimson_sword /items/culinary_cape /items/culinary_cape_refined /items/cursed_bow /items/cursed_bow_refined /items/dairyhands_bottoms /items/dairyhands_top /items/demonic_plate_body /items/demonic_plate_legs /items/dodocamel_gauntlets /items/dodocamel_gauntlets_refined /items/earrings_of_armor /items/earrings_of_critical_strike /items/earrings_of_essence_find /items/earrings_of_gathering /items/earrings_of_rare_find /items/earrings_of_regeneration /items/earrings_of_resistance /items/enchanted_cloak /items/enchanted_cloak_refined /items/enchanted_gloves /items/enhancers_bottoms /items/enhancers_top /items/expert_alchemy_charm /items/expert_attack_charm /items/expert_brewing_charm /items/expert_cheesesmithing_charm /items/expert_cooking_charm /items/expert_crafting_charm /items/expert_defense_charm /items/expert_enhancing_charm /items/expert_foraging_charm /items/expert_intelligence_charm /items/expert_magic_charm /items/expert_melee_charm /items/expert_milking_charm /items/expert_ranged_charm /items/expert_stamina_charm /items/expert_tailoring_charm /items/expert_task_badge /items/expert_woodcutting_charm /items/eye_watch /items/fighter_necklace /items/flaming_robe_bottoms /items/flaming_robe_top /items/fluffy_red_hat /items/foragers_bottoms /items/foragers_top /items/frost_staff /items/furious_spear /items/furious_spear_refined /items/gatherer_cape /items/gatherer_cape_refined /items/gator_vest /items/giant_pouch /items/ginkgo_bow /items/ginkgo_crossbow /items/ginkgo_fire_staff /items/ginkgo_nature_staff /items/ginkgo_shield /items/ginkgo_water_staff /items/gluttonous_pouch /items/gobo_boomstick /items/gobo_boots /items/gobo_bracers /items/gobo_chaps /items/gobo_defender /items/gobo_hood /items/gobo_shooter /items/gobo_slasher /items/gobo_smasher /items/gobo_stabber /items/gobo_tunic /items/grandmaster_alchemy_charm /items/grandmaster_attack_charm /items/grandmaster_brewing_charm /items/grandmaster_cheesesmithing_charm /items/grandmaster_cooking_charm /items/grandmaster_crafting_charm /items/grandmaster_defense_charm /items/grandmaster_enhancing_charm /items/grandmaster_foraging_charm /items/grandmaster_intelligence_charm /items/grandmaster_magic_charm /items/grandmaster_melee_charm /items/grandmaster_milking_charm /items/grandmaster_ranged_charm /items/grandmaster_stamina_charm /items/grandmaster_tailoring_charm /items/grandmaster_woodcutting_charm /items/granite_bludgeon /items/griffin_bulwark /items/griffin_bulwark_refined /items/griffin_chaps /items/griffin_tunic /items/grizzly_bear_shoes /items/guzzling_pouch /items/holy_alembic /items/holy_boots /items/holy_brush /items/holy_buckler /items/holy_bulwark /items/holy_chisel /items/holy_enhancer /items/holy_gauntlets /items/holy_hammer /items/holy_hatchet /items/holy_helmet /items/holy_mace /items/holy_needle /items/holy_plate_body /items/holy_plate_legs /items/holy_pot /items/holy_shears /items/holy_spatula /items/holy_spear /items/holy_sword /items/icy_robe_bottoms /items/icy_robe_top /items/infernal_battlestaff /items/jackalope_staff /items/knights_aegis /items/knights_aegis_refined /items/kraken_chaps /items/kraken_chaps_refined /items/kraken_tunic /items/kraken_tunic_refined /items/large_pouch /items/linen_boots /items/linen_gloves /items/linen_hat /items/linen_robe_bottoms /items/linen_robe_top /items/lumberjacks_bottoms /items/lumberjacks_top /items/luna_robe_bottoms /items/luna_robe_top /items/maelstrom_plate_body /items/maelstrom_plate_body_refined /items/maelstrom_plate_legs /items/maelstrom_plate_legs_refined /items/magicians_hat /items/magicians_hat_refined /items/magnetic_gloves /items/manticore_shield /items/marine_chaps /items/marine_tunic /items/marksman_bracers /items/marksman_bracers_refined /items/master_alchemy_charm /items/master_attack_charm /items/master_brewing_charm /items/master_cheesesmithing_charm /items/master_cooking_charm /items/master_crafting_charm /items/master_defense_charm /items/master_enhancing_charm /items/master_foraging_charm /items/master_intelligence_charm /items/master_magic_charm /items/master_melee_charm /items/master_milking_charm /items/master_ranged_charm /items/master_stamina_charm /items/master_tailoring_charm /items/master_woodcutting_charm /items/medium_pouch /items/necklace_of_efficiency /items/necklace_of_speed /items/necklace_of_wisdom /items/panda_gloves /items/pathbreaker_boots /items/pathbreaker_boots_refined /items/pathfinder_boots /items/pathfinder_boots_refined /items/pathseeker_boots /items/pathseeker_boots_refined /items/philosophers_earrings /items/philosophers_necklace /items/philosophers_ring /items/pincer_gloves /items/polar_bear_shoes /items/purpleheart_bow /items/purpleheart_crossbow /items/purpleheart_fire_staff /items/purpleheart_nature_staff /items/purpleheart_shield /items/purpleheart_water_staff /items/radiant_boots /items/radiant_gloves /items/radiant_hat /items/radiant_robe_bottoms /items/radiant_robe_top /items/rainbow_alembic /items/rainbow_boots /items/rainbow_brush /items/rainbow_buckler /items/rainbow_bulwark /items/rainbow_chisel /items/rainbow_enhancer /items/rainbow_gauntlets /items/rainbow_hammer /items/rainbow_hatchet /items/rainbow_helmet /items/rainbow_mace /items/rainbow_needle /items/rainbow_plate_body /items/rainbow_plate_legs /items/rainbow_pot /items/rainbow_shears /items/rainbow_spatula /items/rainbow_spear /items/rainbow_sword /items/ranger_necklace /items/red_culinary_hat /items/redwood_bow /items/redwood_crossbow /items/redwood_fire_staff /items/redwood_nature_staff /items/redwood_shield /items/redwood_water_staff /items/regal_sword /items/regal_sword_refined /items/reptile_boots /items/reptile_bracers /items/reptile_chaps /items/reptile_hood /items/reptile_tunic /items/revenant_chaps /items/revenant_tunic /items/ring_of_armor /items/ring_of_critical_strike /items/ring_of_essence_find /items/ring_of_gathering /items/ring_of_rare_find /items/ring_of_regeneration /items/ring_of_resistance /items/rippling_trident /items/rippling_trident_refined /items/rough_boots /items/rough_bracers /items/rough_chaps /items/rough_hood /items/rough_tunic /items/royal_fire_robe_bottoms /items/royal_fire_robe_bottoms_refined /items/royal_fire_robe_top /items/royal_fire_robe_top_refined /items/royal_nature_robe_bottoms /items/royal_nature_robe_bottoms_refined /items/royal_nature_robe_top /items/royal_nature_robe_top_refined /items/royal_water_robe_bottoms /items/royal_water_robe_bottoms_refined /items/royal_water_robe_top /items/royal_water_robe_top_refined /items/shoebill_shoes /items/sighted_bracers /items/silk_boots /items/silk_gloves /items/silk_hat /items/silk_robe_bottoms /items/silk_robe_top /items/sinister_cape /items/sinister_cape_refined /items/small_pouch /items/snail_shell_helmet /items/snake_fang_dirk /items/sorcerer_boots /items/soul_hunter_crossbow /items/spiked_bulwark /items/stalactite_spear /items/sundering_crossbow /items/sundering_crossbow_refined /items/tailors_bottoms /items/tailors_top /items/tome_of_healing /items/tome_of_the_elements /items/trainee_alchemy_charm /items/trainee_attack_charm /items/trainee_brewing_charm /items/trainee_cheesesmithing_charm /items/trainee_cooking_charm /items/trainee_crafting_charm /items/trainee_defense_charm /items/trainee_enhancing_charm /items/trainee_foraging_charm /items/trainee_intelligence_charm /items/trainee_magic_charm /items/trainee_melee_charm /items/trainee_milking_charm /items/trainee_ranged_charm /items/trainee_stamina_charm /items/trainee_tailoring_charm /items/trainee_woodcutting_charm /items/treant_shield /items/turtle_shell_body /items/turtle_shell_legs /items/umbral_boots /items/umbral_bracers /items/umbral_chaps /items/umbral_hood /items/umbral_tunic /items/vampire_fang_dirk /items/vampiric_bow /items/verdant_alembic /items/verdant_boots /items/verdant_brush /items/verdant_buckler /items/verdant_bulwark /items/verdant_chisel /items/verdant_enhancer /items/verdant_gauntlets /items/verdant_hammer /items/verdant_hatchet /items/verdant_helmet /items/verdant_mace /items/verdant_needle /items/verdant_plate_body /items/verdant_plate_legs /items/verdant_pot /items/verdant_shears /items/verdant_spatula /items/verdant_spear /items/verdant_sword /items/vision_helmet /items/vision_shield /items/watchful_relic /items/werewolf_slasher /items/wizard_necklace /items/wooden_bow /items/wooden_crossbow /items/wooden_fire_staff /items/wooden_nature_staff /items/wooden_shield /items/wooden_water_staff".split(
      " "
    ))
      itemKinds[id] = "equipment";
    for (const id of "/items/apple_gummy /items/apple_yogurt /items/blackberry_cake /items/blackberry_donut /items/blueberry_cake /items/blueberry_donut /items/cupcake /items/donut /items/dragon_fruit_gummy /items/dragon_fruit_yogurt /items/gummy /items/marsberry_cake /items/marsberry_donut /items/mooberry_cake /items/mooberry_donut /items/orange_gummy /items/orange_yogurt /items/peach_gummy /items/peach_yogurt /items/plum_gummy /items/plum_yogurt /items/spaceberry_cake /items/spaceberry_donut /items/star_fruit_gummy /items/star_fruit_yogurt /items/strawberry_cake /items/strawberry_donut /items/yogurt".split(
      " "
    ))
      supplyFields[id] = "food";
    for (const id of "/items/attack_coffee /items/channeling_coffee /items/critical_coffee /items/defense_coffee /items/intelligence_coffee /items/lucky_coffee /items/magic_coffee /items/melee_coffee /items/ranged_coffee /items/stamina_coffee /items/super_attack_coffee /items/super_defense_coffee /items/super_intelligence_coffee /items/super_magic_coffee /items/super_melee_coffee /items/super_ranged_coffee /items/super_stamina_coffee /items/swiftness_coffee /items/ultra_attack_coffee /items/ultra_defense_coffee /items/ultra_intelligence_coffee /items/ultra_magic_coffee /items/ultra_melee_coffee /items/ultra_ranged_coffee /items/ultra_stamina_coffee /items/wisdom_coffee".split(
      " "
    ))
      supplyFields[id] = "drinks";
    readerOptions = { itemKinds, supplyFields };
    return readerOptions;
  }
  globalThis.MwiPlannerViewedFragment = (game, raw, loadout, at) =>
    plannerViewedFragment(game, raw, loadout, at, linkReaderOptions());
  function captureStableLinkGame() {
    const game = findMwiGameState();
    const chosen = new URLSearchParams(location.search).get("characterId");
    const userId = game.character.userID ?? game.character.userId;
    if (
      !["/game", "/game/"].includes(location.pathname) ||
      (chosen && Number(chosen) !== Number(game.character.id)) ||
      (userId && game.state.user?.id && Number(userId) !== Number(game.state.user.id))
    ) {
      throw Error("The selected character is changing");
    }
    const snapshot = capturePlannerCharacterMinimized(undefined, linkReaderOptions().itemKinds, true, game);
    delete snapshot.consumableStock;
    return { game, snapshot };
  }
  globalThis.MwiPlannerCaptureSnapshotSync = function () {
    const { snapshot } = captureStableLinkGame();
    delete snapshot.accountProof;
    return snapshot;
  };
  globalThis.MwiPlannerCaptureForLink = async function () {
    const { game, snapshot } = captureStableLinkGame();
    let teammate;
    try {
      teammate = captureViewedPlannerTeammate(game);
    } catch {
      /* The dialog may have closed. */
    }
    const teammates = teammate ? [teammate] : [];
    let party;
    if ("partyInfo" in game.state) {
      const current = plannerCurrentParty(game);
      const ownerKey = (game.host.startsWith("test.") ? "test:" : "live:") + game.character.id;
      const members = current.members.map((row) => {
        const member = {
          characterId: row.characterId,
          name: row.name,
          loadoutId: row.loadoutId,
          expectsSelectedLoadout: row.loadoutId > 0
        };
        if (teammate?.characterId === row.characterId && (!row.name || row.name === teammate.name)) {
          if (teammate.player) member.profile = teammate;
          if (teammate.preset)
            member.loadout = {
              ...teammate,
              selected: row.loadoutId > 0 && Number(teammate.preset.id) === row.loadoutId
            };
        }
        return member;
      });
      party = {
        ownerKey,
        id: current.id,
        observedAt: Date.now(),
        members,
        actionHrid: current.actionHrid,
        difficultyTier: current.difficultyTier
      };
    }
    // The guild reader only returns minimized records belonging to this character.
    try {
      teammates.push(...(pageWindow.__mwiGuildCreditBridge?.viewedForPlanner?.(game.character.id) || []));
    } catch {
      /* Optional assistant. */
    }
    const inviteRecords = Promise.resolve()
      .then(() => readPlannerInviteViews(game, pageWindow.indexedDB))
      .catch(() => []);
    if (snapshot.accountProof) {
      try {
        const proofs = await plannerSiblingProofs(game, (url, options) =>
          pageWindow.fetch(url, { ...options, signal: AbortSignal.timeout(3000) })
        );
        if (Object.keys(proofs).length) snapshot.siblingProofs = proofs;
      } catch {
        /* The current character still has its own proof. */
      }
    }
    return {
      schema: "mwi-planner-sync-v2",
      snapshots: [snapshot],
      teammates: teammates.concat(await inviteRecords),
      party
    };
  };
})();
