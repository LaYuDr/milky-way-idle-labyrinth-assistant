const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const pathSolver = require("../src/planner/path-solver.js");
const beacons = require("../src/planner/beacons.js");
const rules = require("../src/planner/rules.js");
const rulesExt = require("../tools/harness/sandbox/rules-ext.js");
const {
  createArchiveSnapshot,
  parseArchiveCommand,
  reduceArchive,
  encodeArchiveAppend,
  decodeArchiveFloor
} = require("../src/live/archive.js");

function loadHarnessModule(relPath, globalKey) {
  try {
    return require(relPath);
  } catch {
    const mergedRules = { ...rules, ...rulesExt };
    const ctx = vm.createContext({
      MwiLabyrinthCore: pathSolver,
      MwiLabyrinthBeacons: beacons,
      MwiLabyrinthShrouds: {
        apply: rules.applyShrouds,
        successRate: rules.shroudSuccessRate
      },
      MwiLabyrinthRules: mergedRules
    });
    vm.runInContext(fs.readFileSync(require.resolve(relPath), "utf8"), ctx, { filename: relPath });
    return ctx[globalKey];
  }
}

const S = loadHarnessModule("../tools/harness/sandbox/engine.js", "MwiLabyrinthSandbox");
const R = loadHarnessModule("../tools/harness/sandbox/replay.js", "MwiLabyrinthReplay");

function toArchiveLabyrinth(run, startedAt = "2026-12-13T00:00:00Z") {
  const view = S.toClientView(run);
  return {
    startedAt,
    currentFloor: view.currentFloor,
    isActive: view.isActive,
    torchCount: view.torchCount,
    shroudCount: view.shroudCount,
    beaconCount: view.beaconCount,
    pathData: JSON.stringify(view.pathData),
    roomData: view.roomData
  };
}

test("档案回放器：通过 src/live/archive.js 录制的完整单层轨迹（进入/通关/探照灯/斗篷/队列孤岛）达到 100% 一致", async () => {
  const profile = S.createDefaultProfile("balanced");
  const run = S.createRun({
    startFloor: 5,
    seed: 202612,
    torchItemHrid: "/items/basic_torch",
    torchCount: 30,
    shroudItemHrid: "/items/expert_shroud",
    shroudCount: 4,
    beaconItemHrid: "/items/expert_beacon",
    beaconCount: 3,
    profile
  });

  // Make (1,0) a treasure room so it clears deterministically and reveals (2,0), (1,1).
  S.roomAt(run, 1, 0).roomType = rules.ROOM_TYPE.TREASURE;
  delete S.roomAt(run, 1, 0).skillHrid;
  delete S.roomAt(run, 1, 0).monsterHrid;
  delete S.roomAt(run, 1, 0).recommendedLevel;

  let t = 1000;
  let seqId = 0;
  let state = reduceArchive(null, null, createArchiveSnapshot(toArchiveLabyrinth(run), "char-1", t++, "server"));

  const recordCommand = (msg) => {
    const cmd = parseArchiveCommand(msg, {});
    assert.ok(cmd);
    state = reduceArchive(state.run, state.floor, {
      identity: "char-1",
      startedAt: "2026-12-13T00:00:00Z",
      floor: run.currentFloor,
      at: t++,
      source: "client",
      kind: "command",
      id: `cmd-${++seqId}`,
      data: cmd
    });
  };
  const recordSnapshot = () => {
    const next = reduceArchive(
      state.run,
      state.floor,
      createArchiveSnapshot(toArchiveLabyrinth(run), "char-1", t++, "server")
    );
    if (next) state = next;
  };

  // Step 1: Queue (1,0) then enter and clear it.
  recordCommand({
    type: "update_labyrinth_path",
    updateLabyrinthPathData: { coords: [{ x: 1, y: 0 }], isUnqueue: false }
  });
  S.updatePath(run, [{ x: 1, y: 0 }]);
  recordSnapshot();

  assert.equal(S.enterRoom(run, 1).cleared, true);
  recordSnapshot();

  // Step 2: Use expert beacon at (4,4) -> reveals 13 cells.
  recordCommand({ type: "use_labyrinth_beacon", useLabyrinthBeaconData: { x: 4, y: 4 } });
  const beaconRes = S.useBeacon(run, 4 * run.size + 4);
  assert.equal(beaconRes.ok, true);
  assert.equal(beaconRes.revealed.length, 13);
  recordSnapshot();

  // Step 3: Pick a remote visible challenge room from beacon reveal and shroud-clear it.
  const remoteChallenge = beaconRes.revealed
    .map((id) => S.roomById(run, id))
    .find((r) => r.roomType === rules.ROOM_TYPE.SKILLING || r.roomType === rules.ROOM_TYPE.COMBAT);
  assert.ok(remoteChallenge);
  recordCommand({
    type: "use_labyrinth_shroud",
    useLabyrinthShroudData: { x: remoteChallenge.x, y: remoteChallenge.y }
  });
  assert.equal(S.useShroud(run, remoteChallenge.id).succeeded, true);
  recordSnapshot();

  // Replay decoded floor archive (gzip-chunks-v2 round-trip)!
  const packed = await encodeArchiveAppend(state.floor);
  const decodedFloor = await decodeArchiveFloor(packed);
  const report = R.replayFloorArchive(decodedFloor, {
    torchItemHrid: "/items/basic_torch",
    shroudItemHrid: "/items/expert_shroud",
    beaconItemHrid: "/items/expert_beacon",
    initialResources: { torchCount: 30, shroudCount: 4, beaconCount: 3 },
    initialPath: []
  });

  assert.equal(report.consistencyRate, 1, JSON.stringify(report.mismatches, null, 2));
  assert.equal(report.mismatches.length, 0);
  assert.ok(report.byCategory.reveal.total >= 3);
  assert.ok(report.byCategory.torch.total >= 1);
  assert.ok(report.byCategory.shroud.total >= 2);
  assert.ok(report.byCategory.beacon.total >= 2);
  assert.ok(report.byCategory.pathability.total >= 2);
  assert.equal(report.stats.shroudClearsObserved, 1);
  assert.equal(report.stats.beaconsObserved, 1);
});

test("档案回放器：能准确检出揭示集合、斗篷变体、火把消耗与非法排队的差异明细", () => {
  const run = S.createRun({
    startFloor: 5,
    seed: 99,
    torchItemHrid: "/items/basic_torch",
    torchCount: 10,
    shroudItemHrid: "/items/expert_shroud",
    shroudCount: 2,
    beaconItemHrid: "/items/basic_beacon",
    beaconCount: 2
  });

  // Force (1,0) to a challenge room and shroud it (sandbox reveals neighbors by default).
  const r10 = S.roomAt(run, 1, 0);
  r10.roomType = rules.ROOM_TYPE.SKILLING;
  r10.skillHrid = "/skills/milking";
  r10.recommendedLevel = 100;

  let t = 500;
  let state = reduceArchive(null, null, createArchiveSnapshot(toArchiveLabyrinth(run), "char-2", t++, "server"));

  // Send an illegal path queue to disconnected (3,3).
  state = reduceArchive(state.run, state.floor, {
    identity: "char-2",
    startedAt: "2026-12-13T00:00:00Z",
    floor: 5,
    at: t++,
    source: "client",
    kind: "command",
    id: "bad-path",
    data: { type: "update_labyrinth_path", coords: [[3, 3]], isUnqueue: false }
  });

  // Shroud (1,0) -> reveals (2,0) and (1,1), consumes 1 shroud.
  state = reduceArchive(state.run, state.floor, {
    identity: "char-2",
    startedAt: "2026-12-13T00:00:00Z",
    floor: 5,
    at: t++,
    source: "client",
    kind: "command",
    id: "shroud-10",
    data: { type: "use_labyrinth_shroud", coords: [1, 0] }
  });
  S.useShroud(run, r10.id);
  // Corrupt torch count by -2 to simulate an unexpected torch discrepancy.
  run.supplies.torchCount -= 2;
  state = reduceArchive(
    state.run,
    state.floor,
    createArchiveSnapshot(toArchiveLabyrinth(run), "char-2", t++, "server")
  );

  // Replay with variant shroudRevealsNeighbors=false -> MUST flag reveal mismatch, torch mismatch, and pathability mismatch!
  const report = R.replayFloorArchive(state.floor, {
    torchItemHrid: "/items/basic_torch",
    shroudItemHrid: "/items/expert_shroud",
    initialResources: { torchCount: 10, shroudCount: 2, beaconCount: 2 },
    variants: { shroudRevealsNeighbors: false }
  });

  assert.ok(report.consistencyRate < 1);
  const categories = new Set(report.mismatches.map((m) => m.category));
  assert.ok(categories.has("pathability"), "should flag disconnected path queue");
  assert.ok(categories.has("reveal"), "should flag shroud neighbor reveal mismatch under shroudRevealsNeighbors=false");
  assert.ok(categories.has("torch"), "should flag unexpected torch decrease");
});

test("档案回放器：专家火把触发保留（消耗 0）时判定一致并统计保留率", () => {
  const run = S.createRun({
    startFloor: 1,
    seed: 1,
    torchItemHrid: "/items/expert_torch",
    torchCount: 20
  });
  S.roomAt(run, 1, 0).roomType = rules.ROOM_TYPE.TREASURE;
  delete S.roomAt(run, 1, 0).skillHrid;
  delete S.roomAt(run, 1, 0).monsterHrid;

  let t = 10;
  let state = reduceArchive(null, null, createArchiveSnapshot(toArchiveLabyrinth(run), "char-3", t++, "server"));

  const beforeTorch = run.supplies.torchCount;
  S.enterRoom(run, 1);
  // Force preserved outcome (0 torches spent on first entry).
  run.supplies.torchCount = beforeTorch;
  state = reduceArchive(
    state.run,
    state.floor,
    createArchiveSnapshot(toArchiveLabyrinth(run), "char-3", t++, "server")
  );

  const report = R.replayFloorArchive(state.floor, {
    torchItemHrid: "/items/expert_torch",
    initialResources: { torchCount: 20, shroudCount: 12, beaconCount: 10 }
  });
  assert.equal(report.consistencyRate, 1);
  assert.equal(report.stats.torchChargeable, 1);
  assert.equal(report.stats.torchSpent, 0);
  assert.equal(report.stats.estimatedTorchPreserveRate, 1);
});
