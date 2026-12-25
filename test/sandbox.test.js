const test = require("node:test");
const assert = require("node:assert/strict");
const S = require("../tools/harness/sandbox/engine.js");

test("各楼层尺寸、宝箱数、等级区间、入口出口与初始视野符合官方规则", () => {
  const expectedSizes = [4, 5, 6, 7, 8, 8, 8, 8];
  const expectedChests = [1, 2, 3, 4, 5, 6, 6, 6];
  for (let floor = 1; floor <= 8; floor++) {
    const f = S.generateFloor(floor, 1000 + floor);
    assert.equal(f.size, expectedSizes[floor - 1]);
    assert.equal(f.treasureTotal, expectedChests[floor - 1]);
    const rooms = f.roomData.flat();
    assert.equal(rooms[0].roomType, S.ROOM_TYPE.START);
    assert.equal(rooms[0].isCleared, true);
    assert.equal(rooms.at(-1).roomType, S.ROOM_TYPE.DESCEND);
    assert.equal(rooms.at(-1).isCleared, false);

    const treasures = rooms.filter((r) => r.roomType === S.ROOM_TYPE.TREASURE);
    const skilling = rooms.filter((r) => r.roomType === S.ROOM_TYPE.SKILLING);
    const combat = rooms.filter((r) => r.roomType === S.ROOM_TYPE.COMBAT);
    assert.equal(treasures.length, expectedChests[floor - 1]);
    assert.equal(treasures.length + skilling.length + combat.length + 2, f.size * f.size);
    assert.ok(Math.abs(skilling.length - combat.length) <= 1);

    for (const r of [...skilling, ...combat]) {
      assert.ok(r.recommendedLevel >= floor * 20 && r.recommendedLevel <= floor * 20 + 20);
    }
    // Only start, exit, (1,0), and (0,1) are initially revealed.
    const revealedIds = rooms
      .filter((r) => r.revealed)
      .map((r) => r.id)
      .sort((a, b) => a - b);
    assert.deepEqual(revealedIds, [0, 1, f.size, f.size * f.size - 1]);
  }
  // Same seed reproduces identical floor.
  assert.deepEqual(S.generateFloor(11, 202611), S.generateFloor(11, 202611));
});

test("客户端视图与规划板绝不泄露迷雾内隐藏房间信息", () => {
  const run = S.createRun({ startFloor: 11, seed: 42 });
  const clientView = S.toClientView(run);
  const board = S.toPlannerBoard(run);
  for (let y = 0; y < run.size; y++) {
    for (let x = 0; x < run.size; x++) {
      const id = y * run.size + x;
      const room = run.roomData[y][x];
      if (!room.revealed) {
        assert.deepEqual(clientView.roomData[y][x], {});
        assert.equal(board.cells[id].type, "unknown");
        assert.equal(board.cells[id].revealed, false);
        assert.equal(board.cells[id].label, "");
      }
    }
  }
});

test("探照灯按 5/9/13 格揭示且排除出口与已揭示格；斗篷支持远程已揭示挑战房并揭示四邻", () => {
  const run = S.createRun({
    startFloor: 11,
    seed: 202611,
    beaconItemHrid: "/items/expert_beacon",
    beaconCount: 3,
    shroudItemHrid: "/items/expert_shroud",
    shroudCount: 3
  });
  // Center (4,4) on 8x8 has all 13 diamond cells inside bounds and unrevealed.
  const centerId = 4 * run.size + 4;
  const preview = S.getBeaconTargets(run, centerId);
  assert.equal(preview.targets.length, 13);
  const bRes = S.useBeacon(run, centerId);
  assert.equal(bRes.ok, true);
  assert.equal(bRes.revealed.length, 13);
  assert.equal(run.supplies.beaconCount, 2);

  // Pick a non-adjacent visible challenge room revealed by the beacon and shroud it.
  const remoteChallenge = bRes.revealed
    .map((id) => S.roomById(run, id))
    .find((r) => r.roomType === S.ROOM_TYPE.SKILLING || r.roomType === S.ROOM_TYPE.COMBAT);
  assert.ok(remoteChallenge);
  assert.equal(S.canEnterRoom(run, remoteChallenge.id).ok, false);
  const sCheck = S.canUseShroud(run, remoteChallenge.id);
  assert.equal(sCheck.ok, true);
  assert.equal(sCheck.rate, 1);

  const tokensBefore = run.loot.tokens;
  const torchesBefore = run.supplies.torchCount;
  const sRes = S.useShroud(run, remoteChallenge.id);
  assert.equal(sRes.ok, true);
  assert.equal(sRes.succeeded, true);
  assert.equal(remoteChallenge.isCleared, true);
  assert.equal(remoteChallenge.clearedByShroud, true);
  assert.equal(run.supplies.torchCount, torchesBefore);
  assert.equal(run.loot.tokens, tokensBefore);
  assert.equal(run.loot.xp, 0);
  // Shroud clears must reveal all 4 orthogonal neighbors.
  for (const n of [
    remoteChallenge.id - 1,
    remoteChallenge.id + 1,
    remoteChallenge.id - run.size,
    remoteChallenge.id + run.size
  ]) {
    const nr = S.roomById(run, n);
    if (nr) assert.equal(nr.revealed, true);
  }
});

test("斗篷按基础50/高级100上限计算失败率，超限降为0时禁止使用", () => {
  const run = S.createRun({
    startFloor: 11,
    seed: 202611,
    shroudItemHrid: "/items/basic_shroud",
    shroudCount: 2
  });
  // Force (1,0) to a Lv.220 challenge room -> basic shroud rate is 0%.
  const r = S.roomById(run, 1);
  r.roomType = S.ROOM_TYPE.SKILLING;
  r.skillHrid = "/skills/milking";
  r.recommendedLevel = 220;
  assert.equal(S.canUseShroud(run, 1).ok, false);

  run.supplies.shroudItemHrid = "/items/advanced_shroud";
  r.recommendedLevel = 125; // 1 - 0.02 * 25 = 0.50
  const check = S.canUseShroud(run, 1);
  assert.equal(check.ok, true);
  assert.ok(Math.abs(check.rate - 0.5) < 1e-9);
});

test("首次进房消耗火把，失败后重试不重复消耗火把；出口通关后可下层", () => {
  const run = S.createRun({
    startFloor: 1,
    seed: 7,
    torchItemHrid: "/items/basic_torch",
    torchCount: 1
  });
  // Set (1,0) to an unwinnable combat room with ignoreSkip enabled so we test torch retry.
  run.profile.manualPathIgnoreSkip = true;
  const r1 = S.roomById(run, 1);
  r1.roomType = S.ROOM_TYPE.COMBAT;
  r1.monsterHrid = "/monsters/mimic";
  r1.recommendedLevel = 999;
  run.profile.rooms.mimic.maxClearLevel = 10;

  const first = S.enterRoom(run, 1, { retryUntilClear: false });
  assert.equal(first.ok, true);
  assert.equal(first.cleared, false);
  assert.equal(first.torchSpent, true);
  assert.equal(run.supplies.torchCount, 0);

  // Even with 0 torches left, already-entered room can be retried for free.
  assert.equal(S.canEnterRoom(run, 1).ok, true);
  const retry = S.enterRoom(run, 1, { retryUntilClear: false });
  assert.equal(retry.ok, true);
  assert.equal(retry.torchSpent, false);
  assert.equal(r1.failCount, 2);

  // Unentered room (0,1) cannot be entered with 0 torches.
  assert.equal(S.canEnterRoom(run, run.size).ok, false);

  // Advance floor requires exit cleared.
  assert.equal(S.advanceFloor(run).ok, false);
  S.roomById(run, run.size * run.size - 1).isCleared = true;
  const adv = S.advanceFloor(run);
  assert.equal(adv.ok, true);
  assert.equal(run.currentFloor, 2);
  assert.equal(run.size, 5);
});

test("官方期望奖励公式（宝箱、出口、精炼宝箱）与网页配置导入一致", () => {
  const exit11 = S.expectedRewardsForRoom(S.ROOM_TYPE.DESCEND, 11);
  assert.equal(exit11.tokens, 55);
  assert.equal(exit11.skillingBoxes, 4);
  assert.equal(exit11.combatBoxes, 4);
  assert.equal(exit11.refinementChests, 3.5);

  const chest11 = S.expectedRewardsForRoom(S.ROOM_TYPE.TREASURE, 11);
  assert.equal(chest11.tokens, 10);
  assert.equal(chest11.skillingBoxes, 0.5);
  assert.equal(chest11.combatBoxes, 0.5);

  const exit3 = S.expectedRewardsForRoom(S.ROOM_TYPE.DESCEND, 3);
  assert.equal(exit3.skillingBoxes, 0);
  assert.equal(exit3.refinementChests, 0);

  const imported = S.importProfile({
    name: "测试玩家",
    maxAttemptsPerRoom: 8,
    rooms: { milking: { effectiveLevel: 160, skipThreshold: 95 } }
  });
  assert.equal(imported.name, "测试玩家");
  assert.equal(imported.maxAttemptsPerRoom, 8);
  assert.equal(imported.rooms.milking.effectiveLevel, 160);
  assert.equal(imported.rooms.milking.skipThreshold, 95);
});

test("构建生成独立单文件沙盒 HTML 且不含占位符", async () => {
  const { outputs } = await import("../tools/build.mjs");
  const html = (await outputs())["sandbox.html"];
  assert.ok(html.startsWith("<!doctype html>"));
  assert.doesNotMatch(html, /CORE_SOURCE|BEACONS_SOURCE|SHROUDS_SOURCE|RULES_SOURCE|ENGINE_SOURCE|APP_SOURCE/);
  assert.match(html, /MwiLabyrinthRules/);
  assert.match(html, /MwiLabyrinthSandbox/);
});
