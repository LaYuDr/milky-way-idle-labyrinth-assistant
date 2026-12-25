// Pure challenge-archive floor replayer for rule consistency verification (S7).
(function (root, factory) {
  const api = factory(
    typeof module === "object" && module.exports
      ? require("../../../src/planner/path-solver.js")
      : root.MwiLabyrinthCore,
    typeof module === "object" && module.exports
      ? { ...require("../../../src/planner/rules.js"), ...require("./rules-ext.js") }
      : root.MwiLabyrinthRules
  );
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MwiLabyrinthReplay = api;
})(globalThis, function (core, rules) {
  "use strict";

  const SNAPSHOT_EVENT_TYPES = new Set([
    "rooms_updated",
    "entries_observed",
    "failures_observed",
    "clears_observed",
    "path_observed",
    "resources_observed",
    "activity_observed"
  ]);

  function toId(x, y, width) {
    return y * width + x;
  }

  function toCoords(id, width) {
    return [id % width, Math.floor(id / width)];
  }

  function buildRoomGrid(flatRooms, width, height) {
    return Array.from({ length: height }, (_, y) =>
      Array.from({ length: width }, (_, x) => {
        const cell = flatRooms[y * width + x];
        return cell && typeof cell === "object" && Object.keys(cell).length > 0 ? { ...cell } : {};
      })
    );
  }

  function isCellVisible(cell) {
    return Boolean(cell && typeof cell === "object" && Object.keys(cell).length > 0);
  }

  // Group events into chronological units: single non-snapshot events, or atomic snapshot batches.
  function groupEvents(events) {
    const groups = [];
    let current = null;
    for (const ev of events || []) {
      if (!ev || !ev.type) continue;
      if (!SNAPSHOT_EVENT_TYPES.has(ev.type)) {
        if (current) {
          groups.push(current);
          current = null;
        }
        groups.push({ kind: "single", event: ev });
        continue;
      }
      if (current && current.at === ev.at && current.source === ev.source && !current.byType[ev.type]) {
        current.events.push(ev);
        current.byType[ev.type] = ev;
      } else {
        if (current) groups.push(current);
        current = {
          kind: "batch",
          seq: ev.seq,
          at: ev.at,
          source: ev.source,
          events: [ev],
          byType: { [ev.type]: ev }
        };
      }
    }
    if (current) groups.push(current);
    return groups;
  }

  function inferBeaconReveal(labState, bx, by, actualRevealedSet, width, preferredItem) {
    if (preferredItem) {
      const rooms = rules.getBeaconRevealRooms(labState, bx, by, { size: width, strict: true });
      return {
        item: preferredItem,
        ids: rooms.map((p) => toId(p.x, p.y, width))
      };
    }
    const tiers = ["/items/expert_beacon", "/items/advanced_beacon", "/items/basic_beacon"];
    let best = { item: tiers[0], ids: [], score: -Infinity };
    for (const tier of tiers) {
      const rooms = rules.getBeaconRevealRooms({ ...labState, beaconItemHrid: tier }, bx, by, {
        size: width,
        strict: true
      });
      const ids = rooms.map((p) => toId(p.x, p.y, width));
      let overlap = 0;
      let extra = 0;
      for (const id of ids) {
        if (actualRevealedSet.has(id)) overlap++;
        else extra++;
      }
      const score = overlap * 10 - extra * 3;
      if (score > best.score) best = { item: tier, ids, score };
    }
    return { item: best.item, ids: best.ids };
  }

  function replayFloorArchive(floorArchive, options = {}) {
    if (!floorArchive || typeof floorArchive !== "object") {
      throw new Error("层档案对象无效");
    }
    const width = Number(floorArchive.width) || rules.getGridSize(floorArchive.floor || 1);
    const height = Number(floorArchive.height) || width;
    if (width !== height || width < 2 || width > 64) {
      throw new Error("层档案地图尺寸无效");
    }
    const size = width;
    const exitId = size * size - 1;
    const floor = Number(floorArchive.floor) || 1;
    const variants = rules.normalizeVariants(options.variants);
    const skipCtx = options.skipContext || {};
    const events = Array.isArray(floorArchive.events) ? floorArchive.events : [];

    const baselineFlat = Array.isArray(floorArchive.baseline)
      ? floorArchive.baseline
      : Array.from({ length: size * size }, () => null);
    const roomData = buildRoomGrid(baselineFlat, size, size);

    const hasResourceEvents = events.some((ev) => ev?.type === "resources_observed");
    const hasPathEvents = events.some((ev) => ev?.type === "path_observed");
    let pathKnown = Array.isArray(options.initialPath) || !hasPathEvents;

    let currentPath = Array.isArray(options.initialPath)
      ? options.initialPath.map((p) => (Array.isArray(p) ? { x: p[0], y: p[1] } : { x: p.x, y: p.y }))
      : !hasPathEvents && Array.isArray(floorArchive.path)
        ? floorArchive.path.map(([x, y]) => ({ x, y }))
        : [];

    let currentResources = options.initialResources
      ? { ...options.initialResources }
      : !hasResourceEvents && floorArchive.resources
        ? { ...floorArchive.resources }
        : {};

    const checks = {
      reveal: { total: 0, matched: 0 },
      torch: { total: 0, matched: 0 },
      shroud: { total: 0, matched: 0 },
      beacon: { total: 0, matched: 0 },
      pathability: { total: 0, matched: 0 }
    };
    const mismatches = [];
    const stats = {
      steps: 0,
      eventsProcessed: events.length,
      torchChargeable: 0,
      torchSpent: 0,
      estimatedTorchPreserveRate: null,
      shroudClearsObserved: 0,
      shroudNeighborRevealsObserved: 0,
      beaconsObserved: 0,
      uncapturedBeaconsMatched: 0,
      skippedPreBaselinePathChecks: 0
    };

    const record = (category, ok, detail) => {
      checks[category].total += 1;
      if (ok) checks[category].matched += 1;
      else mismatches.push({ category, ...detail });
    };

    const makeLabState = () => ({
      currentFloor: floor,
      roomData,
      torchCount: currentResources.torchCount,
      shroudCount: currentResources.shroudCount,
      beaconCount: currentResources.beaconCount,
      shroudItemHrid: options.shroudItemHrid || "/items/expert_shroud",
      beaconItemHrid: options.beaconItemHrid || null
    });

    const pendingShrouds = [];
    const pendingBeacons = [];
    const groups = groupEvents(events);

    for (const group of groups) {
      stats.steps += 1;

      if (group.kind === "single") {
        const ev = group.event;
        if (ev.type === "command_sent" && ev.command) {
          const cmd = ev.command;
          const lab = makeLabState();
          if (cmd.type === "update_labyrinth_path" && !cmd.isUnqueue && Array.isArray(cmd.coords)) {
            if (!pathKnown) {
              stats.skippedPreBaselinePathChecks += cmd.coords.length;
            } else {
              const simPath = currentPath.slice();
              for (const coord of cmd.coords) {
                if (!Array.isArray(coord) || coord.length < 2) continue;
                const [x, y] = coord;
                if (simPath.some((p) => p.x === x && p.y === y)) continue;
                const ok = rules.isRoomPathable(x, y, lab, simPath, size, skipCtx);
                record("pathability", ok, {
                  seq: ev.seq,
                  at: ev.at,
                  message: `指令排队 (${x},${y}) 不满足 isRoomPathable`,
                  expected: true,
                  actual: ok,
                  coords: [x, y]
                });
                simPath.push({ x, y });
              }
            }
          } else if (cmd.type === "use_labyrinth_shroud" && Array.isArray(cmd.coords)) {
            const [x, y] = cmd.coords;
            const ok = rules.isValidShroudTarget(x, y, lab, { strict: Boolean(options.shroudItemHrid) });
            record("shroud", ok, {
              seq: ev.seq,
              at: ev.at,
              message: `斗篷目标 (${x},${y}) 不满足 isValidShroudTarget`,
              expected: true,
              actual: ok,
              coords: [x, y]
            });
            pendingShrouds.push({ x, y, id: toId(x, y, size), seq: ev.seq, at: ev.at });
          } else if (cmd.type === "use_labyrinth_beacon" && Array.isArray(cmd.coords)) {
            const [x, y] = cmd.coords;
            const ok = rules.isValidBeaconTarget(x, y, lab, size);
            record("beacon", ok, {
              seq: ev.seq,
              at: ev.at,
              message: `探照灯目标 (${x},${y}) 越界`,
              expected: true,
              actual: ok,
              coords: [x, y]
            });
            pendingBeacons.push({ x, y, id: toId(x, y, size), seq: ev.seq, at: ev.at });
          }
        }
        continue;
      }

      // Atomic snapshot update batch.
      const { byType, seq, at } = group;
      const prevLab = {
        currentFloor: floor,
        roomData: roomData.map((row) => row.map((cell) => ({ ...cell }))),
        torchCount: currentResources.torchCount,
        shroudCount: currentResources.shroudCount,
        beaconCount: currentResources.beaconCount,
        shroudItemHrid: options.shroudItemHrid || "/items/expert_shroud",
        beaconItemHrid: options.beaconItemHrid || null
      };
      const prevResources = { ...currentResources };
      const prevPath = currentPath.slice();

      // Identify room diffs before mutating roomData.
      const changes = byType.rooms_updated?.changes || [];
      const actualRevealed = new Set();
      const firstEnteredIds = [];
      const allEnteredIds = [];
      const clearedIds = [];

      for (const [index, nextRoom] of changes) {
        if (!Number.isInteger(index) || index < 0 || index >= size * size || !nextRoom) continue;
        const [x, y] = toCoords(index, size);
        const prevRoom = prevLab.roomData[y][x];
        const wasVisible = isCellVisible(prevRoom);
        const nowVisible = isCellVisible(nextRoom);
        if (!wasVisible && nowVisible && index !== exitId) {
          actualRevealed.add(index);
        }
        const prevEntry = Number(prevRoom.entryCount || 0);
        const nextEntry = Number(nextRoom.entryCount || 0);
        if (nextEntry > prevEntry) {
          allEnteredIds.push(index);
          if (prevEntry === 0) firstEnteredIds.push(index);
        }
        if (nextRoom.isCleared && !prevRoom.isCleared) {
          clearedIds.push(index);
        }
      }

      // Supplement from explicit observed events if rooms_updated omitted anything.
      if (byType.entries_observed?.rooms) {
        for (const item of byType.entries_observed.rooms) {
          const id = toId(item.coords[0], item.coords[1], size);
          if (!allEnteredIds.includes(id)) allEnteredIds.push(id);
          if ((item.from === 0 || item.from === null) && !firstEnteredIds.includes(id)) firstEnteredIds.push(id);
        }
      }
      if (byType.clears_observed?.rooms) {
        for (const [x, y] of byType.clears_observed.rooms) {
          const id = toId(x, y, size);
          if (!clearedIds.includes(id)) clearedIds.push(id);
        }
      }

      const nextResources = byType.resources_observed?.resources
        ? { ...currentResources, ...byType.resources_observed.resources }
        : currentResources;

      const hasPrevTorch = Number.isFinite(prevResources.torchCount) && Number.isFinite(nextResources.torchCount);
      const hasPrevShroud = Number.isFinite(prevResources.shroudCount) && Number.isFinite(nextResources.shroudCount);
      const hasPrevBeacon = Number.isFinite(prevResources.beaconCount) && Number.isFinite(nextResources.beaconCount);

      const torchDelta = hasPrevTorch ? prevResources.torchCount - nextResources.torchCount : null;
      const shroudDelta = hasPrevShroud ? prevResources.shroudCount - nextResources.shroudCount : null;
      const beaconDelta = hasPrevBeacon ? prevResources.beaconCount - nextResources.beaconCount : null;

      // Match pending shrouds & beacons to this batch.
      const shroudClearedIds = new Set();
      const consumedShrouds = [];
      if (pendingShrouds.length > 0 && (shroudDelta > 0 || clearedIds.some((id) => !allEnteredIds.includes(id)))) {
        while (pendingShrouds.length > 0) {
          const ps = pendingShrouds.shift();
          consumedShrouds.push(ps);
          if (clearedIds.includes(ps.id)) shroudClearedIds.add(ps.id);
        }
      } else if (shroudDelta > 0) {
        // Shroud used without prior captured command_sent (e.g. another tab or delayed capture).
        for (const cid of clearedIds) {
          const [cx, cy] = toCoords(cid, size);
          const nextRoom = changes.find(([idx]) => idx === cid)?.[1] || prevLab.roomData[cy][cx];
          if ((nextRoom.entryCount || 0) === 0) shroudClearedIds.add(cid);
        }
      }

      const consumedBeacons = [];
      if (
        pendingBeacons.length > 0 &&
        (beaconDelta > 0 || (actualRevealed.size > 0 && clearedIds.length === 0 && allEnteredIds.length === 0))
      ) {
        while (pendingBeacons.length > 0) consumedBeacons.push(pendingBeacons.shift());
      }

      // 1. Check shroud count change.
      if (hasPrevShroud && (consumedShrouds.length > 0 || shroudDelta !== 0)) {
        let expectedShroudDelta = 0;
        for (const ps of consumedShrouds) {
          const succeeded = shroudClearedIds.has(ps.id);
          expectedShroudDelta += succeeded || variants.shroudFailConsumes ? 1 : 0;
        }
        if (consumedShrouds.length === 0 && shroudClearedIds.size > 0) {
          expectedShroudDelta = shroudClearedIds.size;
        }
        const ok = shroudDelta === expectedShroudDelta;
        record("shroud", ok, {
          seq,
          at,
          message: `斗篷消耗不一致：期望减少 ${expectedShroudDelta}，实际减少 ${shroudDelta}`,
          expected: expectedShroudDelta,
          actual: shroudDelta
        });
      }

      // 2. Check beacon count change.
      let inferredUncapturedBeaconIds = null;
      const likelyUncapturedBeacon =
        consumedBeacons.length === 0 &&
        ((beaconDelta !== null && beaconDelta > 0) ||
          (!hasPrevBeacon && actualRevealed.size > 0 && clearedIds.length === 0 && allEnteredIds.length === 0));

      if (likelyUncapturedBeacon) {
        const tiers = options.beaconItemHrid
          ? [options.beaconItemHrid]
          : ["/items/expert_beacon", "/items/advanced_beacon", "/items/basic_beacon"];
        outerBeacon: for (const tier of tiers) {
          for (let by = 0; by < size; by++) {
            for (let bx = 0; bx < size; bx++) {
              const rooms = rules.getBeaconRevealRooms({ ...prevLab, beaconItemHrid: tier }, bx, by, {
                size,
                strict: true
              });
              const ids = rooms.map((p) => toId(p.x, p.y, size));
              if (ids.length === actualRevealed.size && ids.every((id) => actualRevealed.has(id))) {
                inferredUncapturedBeaconIds = ids;
                stats.uncapturedBeaconsMatched += 1;
                break outerBeacon;
              }
            }
          }
        }
      }

      if (hasPrevBeacon && (consumedBeacons.length > 0 || beaconDelta !== 0)) {
        const expectedBeaconDelta =
          consumedBeacons.length > 0 ? consumedBeacons.length : inferredUncapturedBeaconIds ? 1 : 0;
        const ok =
          beaconDelta === expectedBeaconDelta && (consumedBeacons.length > 0 || Boolean(inferredUncapturedBeaconIds));
        record("beacon", ok, {
          seq,
          at,
          message:
            consumedBeacons.length === 0 && !inferredUncapturedBeaconIds
              ? `探照灯减少 ${beaconDelta} 且揭示集合不匹配任何合法探照灯图案`
              : `探照灯消耗不一致：期望减少 ${expectedBeaconDelta}，实际减少 ${beaconDelta}`,
          expected: expectedBeaconDelta,
          actual: beaconDelta
        });
        if (beaconDelta > 0) stats.beaconsObserved += beaconDelta;
      }

      // 3. Check torch count change.
      // Live server does not increment entryCount on Treasure/Descend instant clears, nor on offline multi-clear catchups.
      const chargeableIds = new Set(firstEnteredIds);
      for (const cid of clearedIds) {
        if (shroudClearedIds.has(cid)) continue;
        const [x, y] = toCoords(cid, size);
        if ((prevLab.roomData[y][x].entryCount || 0) === 0) chargeableIds.add(cid);
      }
      if (
        hasPrevTorch &&
        (chargeableIds.size > 0 || torchDelta !== 0 || (variants.shroudConsumesTorch && shroudClearedIds.size > 0))
      ) {
        let chargeable = 0;
        for (const id of chargeableIds) {
          const [x, y] = toCoords(id, size);
          const room = changes.find(([idx]) => idx === id)?.[1] || prevLab.roomData[y][x];
          if (room.roomType === rules.ROOM_TYPE.TREASURE && !variants.treasureConsumesTorch) continue;
          if (room.roomType === rules.ROOM_TYPE.DESCEND && !variants.exitConsumesTorch) continue;
          chargeable += 1;
        }
        if (variants.shroudConsumesTorch) {
          for (const id of shroudClearedIds) {
            const [x, y] = toCoords(id, size);
            if ((prevLab.roomData[y][x].entryCount || 0) === 0) chargeable += 1;
          }
        }
        const preserveRate = options.torchItemHrid ? rules.getTorchPreserveRate(options.torchItemHrid) : 0.2; // Unknown torch tier: allow preservation [0, chargeable].
        const minExpected = preserveRate > 0 ? 0 : chargeable;
        const maxExpected = chargeable;
        const ok = torchDelta >= minExpected && torchDelta <= maxExpected;
        record("torch", ok, {
          seq,
          at,
          message: `火把消耗不一致：期望减少 [${minExpected}, ${maxExpected}]，实际减少 ${torchDelta}`,
          expected: [minExpected, maxExpected],
          actual: torchDelta,
          chargeableEntries: chargeable
        });
        if (chargeable > 0 && torchDelta >= 0 && torchDelta <= chargeable) {
          stats.torchChargeable += chargeable;
          stats.torchSpent += torchDelta;
        }
      }

      // 4. Check revealed set when any reveal-triggering event or actual reveal happened.
      const revealTriggerOccurred =
        actualRevealed.size > 0 ||
        clearedIds.length > 0 ||
        consumedBeacons.length > 0 ||
        consumedShrouds.length > 0 ||
        (variants.revealNeighborsOn === "enter" && allEnteredIds.length > 0);

      if (revealTriggerOccurred) {
        const expectedRevealed = new Set();
        const addIfHidden = (id) => {
          if (id === exitId) return;
          const [x, y] = toCoords(id, size);
          if (!isCellVisible(prevLab.roomData[y][x])) expectedRevealed.add(id);
        };
        const addNeighborsIfHidden = (id) => {
          for (const n of core.neighbors(id, size)) addIfHidden(n);
        };

        // Entering a hidden room reveals the room itself.
        for (const id of allEnteredIds) {
          addIfHidden(id);
          if (variants.revealNeighborsOn === "enter") addNeighborsIfHidden(id);
        }

        // Clears (normal vs shroud).
        for (const id of clearedIds) {
          const isShroud = shroudClearedIds.has(id);
          if (isShroud) {
            stats.shroudClearsObserved += 1;
            const neighborRevealedCount = core.neighbors(id, size).filter((n) => actualRevealed.has(n)).length;
            if (neighborRevealedCount > 0) stats.shroudNeighborRevealsObserved += 1;
            if (variants.shroudRevealsNeighbors) addNeighborsIfHidden(id);
          } else if (variants.revealNeighborsOn === "clear") {
            addNeighborsIfHidden(id);
          }
        }

        // Failed shrouds.
        for (const ps of consumedShrouds) {
          if (!shroudClearedIds.has(ps.id) && variants.shroudFailReveals) {
            addNeighborsIfHidden(ps.id);
          }
        }

        // Beacons.
        for (const pb of consumedBeacons) {
          const inferred = inferBeaconReveal(prevLab, pb.x, pb.y, actualRevealed, size, options.beaconItemHrid);
          for (const id of inferred.ids) addIfHidden(id);
        }
        if (inferredUncapturedBeaconIds) {
          for (const id of inferredUncapturedBeaconIds) addIfHidden(id);
        }

        const extra = [...actualRevealed].filter((id) => !expectedRevealed.has(id)).sort((a, b) => a - b);
        const missing = [...expectedRevealed].filter((id) => !actualRevealed.has(id)).sort((a, b) => a - b);
        const ok = extra.length === 0 && missing.length === 0;
        record("reveal", ok, {
          seq,
          at,
          message: `揭示集合不一致：多揭示 ${extra.length} 格，漏揭示 ${missing.length} 格`,
          expected: [...expectedRevealed].sort((a, b) => a - b).map((id) => toCoords(id, size)),
          actual: [...actualRevealed].sort((a, b) => a - b).map((id) => toCoords(id, size)),
          extra: extra.map((id) => toCoords(id, size)),
          missing: missing.map((id) => toCoords(id, size))
        });
      }

      // Apply room updates before checking observed path updates (server updates rooms & path together).
      for (const [index, nextRoom] of changes) {
        if (!Number.isInteger(index) || index < 0 || index >= size * size || !nextRoom) continue;
        const [x, y] = toCoords(index, size);
        roomData[y][x] = { ...roomData[y][x], ...nextRoom };
      }

      // 5. Check pathability of newly added path entries in path_observed.
      if (byType.path_observed && Array.isArray(byType.path_observed.path)) {
        const nextPath = byType.path_observed.path.map(([x, y]) => ({ x, y }));
        const prevKeys = new Set(prevPath.map((p) => `${p.x},${p.y}`));
        const postLab = makeLabState();
        const built = [];
        for (const step of nextPath) {
          const key = `${step.x},${step.y}`;
          if (!prevKeys.has(key)) {
            const ok = rules.isRoomPathable(step.x, step.y, postLab, built, size, skipCtx);
            record("pathability", ok, {
              seq,
              at,
              message: `快照路径新增 (${step.x},${step.y}) 不满足 isRoomPathable`,
              expected: true,
              actual: ok,
              coords: [step.x, step.y]
            });
          }
          built.push(step);
        }
        currentPath = nextPath;
        pathKnown = true;
      }

      currentResources = nextResources;
    }

    if (stats.torchChargeable > 0) {
      stats.estimatedTorchPreserveRate = 1 - stats.torchSpent / stats.torchChargeable;
    }

    const totalChecks = Object.values(checks).reduce((sum, c) => sum + c.total, 0);
    const matchedChecks = Object.values(checks).reduce((sum, c) => sum + c.matched, 0);
    const byCategory = {};
    for (const [cat, c] of Object.entries(checks)) {
      byCategory[cat] = {
        total: c.total,
        matched: c.matched,
        rate: c.total > 0 ? c.matched / c.total : 1
      };
    }

    return {
      floor,
      size,
      variants,
      totalChecks,
      matchedChecks,
      consistencyRate: totalChecks > 0 ? matchedChecks / totalChecks : 1,
      byCategory,
      mismatches,
      stats
    };
  }

  return {
    replayFloorArchive,
    groupEvents
  };
});
