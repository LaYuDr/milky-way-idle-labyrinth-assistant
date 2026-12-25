const test = require("node:test");
const assert = require("node:assert/strict");
const {
  ARCHIVE_CHUNK_SIZE,
  createArchiveSnapshot,
  parseArchiveCommand,
  reduceArchive,
  encodeArchiveBlock,
  decodeArchiveBlock,
  readArchiveAppend,
  encodeArchiveAppend,
  decodeArchiveFloor,
  createArchiveController
} = require("../src/live/archive.js");
const { createWsBus } = require("../src/core/ws-bus.js");

const plain = (v) => JSON.parse(JSON.stringify(v));

function fnv1aHex(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(i), 16777619);
  }
  return (hash >>> 0).toString(16);
}

// Minimal LZ-String UTF16 encoder for legacy compatibility tests (matches Pieroxy lz-string 1.5.0).
function compressToUTF16ForTest(uncompressed) {
  const bitsPerChar = 15;
  const getCharFromInt = (a) => String.fromCharCode(a + 32);
  let i;
  let value;
  const dict = Object.create(null);
  const dictToCreate = Object.create(null);
  let c = "";
  let wc = "";
  let w = "";
  let enlargeIn = 2;
  let dictSize = 3;
  let numBits = 2;
  const data = [];
  let dataVal = 0;
  let dataPos = 0;

  const pushBits = (val, count) => {
    let v = val;
    for (let k = 0; k < count; k += 1) {
      dataVal = (dataVal << 1) | (v & 1);
      if (dataPos === bitsPerChar - 1) {
        dataPos = 0;
        data.push(getCharFromInt(dataVal));
        dataVal = 0;
      } else {
        dataPos += 1;
      }
      v >>= 1;
    }
  };

  for (let ii = 0; ii < uncompressed.length; ii += 1) {
    c = uncompressed.charAt(ii);
    if (!Object.prototype.hasOwnProperty.call(dict, c)) {
      dict[c] = dictSize++;
      dictToCreate[c] = true;
    }
    wc = w + c;
    if (Object.prototype.hasOwnProperty.call(dict, wc)) {
      w = wc;
    } else {
      if (Object.prototype.hasOwnProperty.call(dictToCreate, w)) {
        if (w.charCodeAt(0) < 256) {
          pushBits(0, numBits);
          pushBits(w.charCodeAt(0), 8);
        } else {
          pushBits(1, numBits);
          pushBits(w.charCodeAt(0), 16);
        }
        enlargeIn -= 1;
        if (enlargeIn === 0) {
          enlargeIn = Math.pow(2, numBits);
          numBits += 1;
        }
        delete dictToCreate[w];
      } else {
        pushBits(dict[w], numBits);
      }
      enlargeIn -= 1;
      if (enlargeIn === 0) {
        enlargeIn = Math.pow(2, numBits);
        numBits += 1;
      }
      dict[wc] = dictSize++;
      w = String(c);
    }
  }
  if (w !== "") {
    if (Object.prototype.hasOwnProperty.call(dictToCreate, w)) {
      if (w.charCodeAt(0) < 256) {
        pushBits(0, numBits);
        pushBits(w.charCodeAt(0), 8);
      } else {
        pushBits(1, numBits);
        pushBits(w.charCodeAt(0), 16);
      }
      enlargeIn -= 1;
      if (enlargeIn === 0) {
        enlargeIn = Math.pow(2, numBits);
        numBits += 1;
      }
      delete dictToCreate[w];
    } else {
      pushBits(dict[w], numBits);
    }
    enlargeIn -= 1;
    if (enlargeIn === 0) {
      enlargeIn = Math.pow(2, numBits);
      numBits += 1;
    }
  }
  pushBits(2, numBits);
  while (true) {
    dataVal <<= 1;
    if (dataPos === bitsPerChar - 1) {
      data.push(getCharFromInt(dataVal));
      break;
    }
    dataPos += 1;
  }
  // Suppress unused locals check
  void i;
  void value;
  return `${data.join("")} `;
}

function createFakeIndexedDB() {
  const stores = new Map();
  const db = {
    objectStoreNames: {
      contains: (name) => stores.has(name)
    },
    createObjectStore(name) {
      if (!stores.has(name)) stores.set(name, new Map());
    },
    transaction(storeNames) {
      const names = Array.isArray(storeNames) ? storeNames : [storeNames];
      const tx = {
        oncomplete: null,
        onabort: null,
        onerror: null,
        error: null,
        abort() {
          this.onabort?.();
        },
        objectStore(name) {
          if (!names.includes(name)) throw new Error(`Unknown store ${name}`);
          const map = stores.get(name);
          return {
            get(key) {
              const req = { result: undefined, onsuccess: null, onerror: null };
              const k = JSON.stringify(key);
              queueMicrotask(() => {
                req.result = map.has(k) ? map.get(k) : undefined;
                req.onsuccess?.();
              });
              return req;
            },
            put(value, key) {
              const req = { result: key, onsuccess: null, onerror: null };
              const k = JSON.stringify(key);
              map.set(k, value);
              queueMicrotask(() => {
                req.onsuccess?.();
              });
              return req;
            }
          };
        }
      };
      setTimeout(() => tx.oncomplete?.(), 0);
      return tx;
    },
    close() {}
  };

  return {
    stores,
    open() {
      const req = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      queueMicrotask(() => {
        if (stores.size === 0) req.onupgradeneeded?.({ oldVersion: 0 });
        req.onsuccess?.();
      });
      return req;
    }
  };
}

function labyrinth() {
  return {
    startedAt: "run-1",
    currentFloor: 1,
    isActive: true,
    torchCount: 100,
    pathData: '[{"x":1,"y":0}]',
    roomData: [
      [
        { roomType: "/labyrinth_room_types/start", isCleared: true },
        {
          roomType: "/labyrinth_room_types/skilling",
          skillHrid: "/skills/milking",
          recommendedLevel: 173,
          entryCount: 0,
          failCount: 0
        }
      ],
      [{}, { roomType: "/labyrinth_room_types/descend", recommendedLevel: 0 }]
    ]
  };
}

test("档案只选取迷宫字段，未知等级留空，零等级保留，身份不明不记", () => {
  const source = labyrinth();
  source.credentials = "never-store";
  source.roomData[0][1].secret = "never-store";
  const s = createArchiveSnapshot(source, "A", 10);
  assert.equal(s.rooms[2], null);
  assert.equal(s.rooms[3].recommendedLevel, 0);
  assert.equal(JSON.stringify(s).includes("never-store"), false);
  assert.equal(createArchiveSnapshot(source, "", 10), null);
  delete source.startedAt;
  assert.equal(createArchiveSnapshot(source, "A", 10), null);
});

test("基线不伪造历史通关；按实际更新保存进入失败和通关顺序", () => {
  const source = labyrinth();
  let state = reduceArchive(null, null, createArchiveSnapshot(source, "A", 10));
  assert.deepEqual(plain(state.floor.events.map((e) => e.type)), ["floor_observed"]);
  assert.equal(reduceArchive(state.run, state.floor, createArchiveSnapshot(source, "A", 11)), null);
  source.roomData[0][1].entryCount = 1;
  state = reduceArchive(state.run, state.floor, createArchiveSnapshot(source, "A", 12));
  assert.equal(state.floor.events.at(-1).type, "entries_observed");
  source.roomData[0][1].failCount = 1;
  state = reduceArchive(state.run, state.floor, createArchiveSnapshot(source, "A", 13));
  assert.equal(state.floor.events.at(-1).type, "failures_observed");
  source.roomData[0][1].isCleared = true;
  state = reduceArchive(state.run, state.floor, createArchiveSnapshot(source, "A", 14));
  source.roomData[1][1].isCleared = true;
  state = reduceArchive(state.run, state.floor, createArchiveSnapshot(source, "A", 15));
  const clears = state.floor.events.filter((e) => e.type === "clears_observed");
  assert.deepEqual(plain(clears.map((e) => e.rooms)), [[[1, 0]], [[1, 1]]]);
  assert.ok(clears[1].seq > clears[0].seq);
  assert.equal(reduceArchive(state.run, state.floor, createArchiveSnapshot(source, "A", 15)), null);
  assert.equal(state.floor.rooms[1].recommendedLevel, 173);
});

test("离线补回多个通关不猜内部顺序；清空字段和旧计数不抹掉已知信息", () => {
  const source = labyrinth();
  let state = reduceArchive(null, null, createArchiveSnapshot(source, "A", 10));
  source.roomData[0][1].isCleared = true;
  source.roomData[0][1].entryCount = 3;
  source.roomData[1][1].isCleared = true;
  state = reduceArchive(state.run, state.floor, createArchiveSnapshot(source, "A", 20));
  assert.equal(state.floor.events.find((e) => e.type === "clears_observed").orderKnown, false);
  assert.equal(state.floor.events.find((e) => e.type === "entries_observed").orderKnown, false);
  source.roomData[0][1] = { entryCount: 0, isCleared: false };
  assert.equal(reduceArchive(state.run, state.floor, createArchiveSnapshot(source, "A", 21)), null);
  assert.equal(reduceArchive(state.run, state.floor, createArchiveSnapshot(labyrinth(), "A", 19)), null);
});

test("跨层沿用挑战序号；gzip-v2 压缩还原后可继续写，进度消息去重", async () => {
  const source = labyrinth();
  let state = reduceArchive(null, null, createArchiveSnapshot(source, "A", 10));
  const event = {
    identity: "A",
    startedAt: "run-1",
    floor: 1,
    at: 11,
    source: "server",
    kind: "progress",
    room: [1, 0],
    data: { actionCounter: 1, currentWorkValue: 0 }
  };
  const encoded = await encodeArchiveBlock(state.floor);
  assert.equal(encoded.codec, "gzip-v2");
  assert.equal(encoded.version, 2);
  const decoded = await decodeArchiveFloor(encoded);
  state = reduceArchive(state.run, decoded, event);
  assert.equal(reduceArchive(state.run, state.floor, event), null);
  source.currentFloor = 2;
  const next = reduceArchive(state.run, null, createArchiveSnapshot(source, "A", 12));
  assert.deepEqual(plain(next.run.floors), [1, 2]);
  assert.equal(next.floor.events[0].seq, 3);
  assert.equal(state.run.nextSeq, 3);
});

test("gzip-v2 压缩无损且兼容历史 lz-string-utf16，损坏不能覆盖原档案", async () => {
  const source = labyrinth();
  const { floor } = reduceArchive(null, null, createArchiveSnapshot(source, "A", 10));
  for (let i = 0; i < 1000; i += 1) {
    floor.events.push({
      type: "room_progress",
      seq: i + 2,
      at: 11 + i,
      room: [1, 0],
      progress: { actionCounter: i, currentWorkValue: i % 10 },
      label: "测试中文"
    });
  }
  const packed = await encodeArchiveBlock(floor);
  assert.equal(packed.codec, "gzip-v2");
  assert.deepEqual(plain(await decodeArchiveFloor(packed)), plain(floor));
  assert.ok(packed.data.byteLength < packed.length / 2);
  await assert.rejects(() => decodeArchiveBlock({ ...packed, checksum: "bad" }), /校验失败/);
  await assert.rejects(() => decodeArchiveBlock({ ...packed, version: 9 }), /格式/);

  // Legacy lz-string-utf16 v1 record remains readable without migration loss
  const legacyFloor = reduceArchive(null, null, createArchiveSnapshot(labyrinth(), "A", 10)).floor;
  const legacyJson = JSON.stringify(legacyFloor);
  const legacyRecord = {
    codec: "lz-string-utf16",
    version: 1,
    length: legacyJson.length,
    checksum: fnv1aHex(legacyJson),
    data: compressToUTF16ForTest(legacyJson)
  };
  assert.deepEqual(plain(await decodeArchiveFloor(legacyRecord)), plain(legacyFloor));
});

test("只记录迷宫操作白名单，发送请求不等同通关", () => {
  assert.equal(parseArchiveCommand({ type: "send_chat_message", text: "secret" }), null);
  assert.equal(
    parseArchiveCommand({
      type: "new_character_action",
      newCharacterActionData: { actionHrid: "/actions/milking/cow" }
    }),
    null
  );
  assert.deepEqual(
    plain(
      parseArchiveCommand({
        type: "new_character_action",
        newCharacterActionData: { actionHrid: "/actions/labyrinth/explore", isStartNow: true }
      })
    ),
    { type: "start_labyrinth_action", isStartNow: true }
  );
  assert.equal(
    parseArchiveCommand(
      { type: "cancel_character_action", cancelCharacterActionData: { characterActionId: 1 } },
      { characterActions: [{ id: 1, actionHrid: "/actions/other" }] }
    ),
    null
  );
  const s = createArchiveSnapshot(labyrinth(), "A", 10);
  let state = reduceArchive(null, null, s);
  const command = { ...s, at: 11, kind: "command", id: "tab:1", data: { type: "advance_labyrinth_floor" } };
  state = reduceArchive(state.run, state.floor, command);
  assert.equal(state.floor.events.at(-1).type, "command_sent");
  assert.equal(reduceArchive(state.run, state.floor, command), null);
  assert.equal(state.floor.rooms[1].isCleared, undefined);
  // Delayed command from another tab still appends without rolling back lastObservedAt
  const delayed = reduceArchive(state.run, state.floor, { ...command, at: 9, id: "tab:2" });
  assert.equal(delayed.floor.events.at(-1).type, "command_sent");
  assert.equal(delayed.floor.events.at(-1).at, 9);
  assert.equal(delayed.floor.lastObservedAt, 11);
});

test("分块追加与逐事件合并完全一致，历史块复用且损坏不能覆盖", async () => {
  const baseline = createArchiveSnapshot(labyrinth(), "A", 1);
  let expected = reduceArchive(null, null, baseline);
  let record = await encodeArchiveBlock(expected.floor);
  let run = expected.run;
  for (let i = 0; i < 400; i += 1) {
    const event = {
      identity: "A",
      startedAt: "run-1",
      floor: 1,
      at: i + 2,
      source: "server",
      kind: "progress",
      room: [1, 0],
      data: { actionCounter: i, currentWorkValue: i % 20 }
    };
    expected = reduceArchive(expected.run, expected.floor, event);
    const prior = await readArchiveAppend(record);
    const next = reduceArchive(run, prior.floor, event, true);
    const packed = await encodeArchiveAppend(next.floor, prior.chunks);
    if (prior.chunks.length) assert.equal(packed.chunks[0], prior.chunks[0]);
    run = next.run;
    record = packed;
  }
  assert.equal(record.codec, "gzip-chunks-v2");
  assert.deepEqual(plain(await decodeArchiveFloor(record)), plain(expected.floor));
  assert.deepEqual(plain(run), plain(expected.run));
  assert.ok((await readArchiveAppend(record)).floor.events.length < ARCHIVE_CHUNK_SIZE);
  assert.equal(record.chunks.length, 3);

  const tamperedChunk = {
    ...record,
    chunks: [{ ...record.chunks[0], data: new Uint8Array([...record.chunks[0].data, 0xff]) }, ...record.chunks.slice(1)]
  };
  await assert.rejects(() => readArchiveAppend(tamperedChunk), /校验失败/);

  const tamperedHead = {
    ...record,
    head: { ...record.head, checksum: "wrong" }
  };
  await assert.rejects(() => decodeArchiveFloor(tamperedHead), /校验失败/);
});

test("档案控制器通过 wsBus 拒绝异角色消息，当前角色与无身份旧协议正常写入 IDB", async () => {
  const state = { character: { id: "B" }, characterLabyrinth: labyrinth() };
  const wsBus = createWsBus({ targetWindow: {}, getGameState: () => state });
  const fakeIdb = createFakeIndexedDB();
  const controller = createArchiveController({
    wsBus,
    getGameState: () => state,
    indexedDB: fakeIdb,
    progressDebounceMs: 10,
    pollIntervalMs: 60_000,
    timers: {
      setTimeout: (fn) => {
        queueMicrotask(fn);
        return 1;
      },
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {}
    }
  });

  controller.start();
  await controller.flush();
  const baselineFloor = await controller.getStore().readFloor("B", "run-1", 1);
  assert.equal(baselineFloor.events.length, 1);

  for (const msg of [
    { type: "labyrinth_updated", characterId: "A", labyrinth: { ...labyrinth(), startedAt: "foreign" } },
    { type: "labyrinth_updated", labyrinth: { ...labyrinth(), characterId: "A" } },
    { type: "labyrinth_updated", characterId: "A", labyrinth: null },
    { type: "labyrinth_room_progress", characterId: "A", actionCounter: 9 }
  ]) {
    wsBus.injectInboundForTest(JSON.stringify(msg));
  }
  await controller.flush();
  const afterForeign = await controller.getStore().readFloor("B", "run-1", 1);
  assert.equal(afterForeign.events.length, 1);

  wsBus.injectInboundForTest(JSON.stringify({ type: "labyrinth_room_progress", characterId: "B", actionCounter: 10 }));
  wsBus.injectInboundForTest(JSON.stringify({ type: "labyrinth_room_progress", actionCounter: 11 }));
  wsBus.injectInboundForTest(JSON.stringify({ type: "labyrinth_updated", characterId: "B", labyrinth: null }));
  await controller.flush();

  const savedFloor = await controller.getStore().readFloor("B", "run-1", 1);
  const progressEvents = savedFloor.events.filter((e) => e.type === "room_progress");
  assert.deepEqual(
    progressEvents.map((e) => e.progress.actionCounter),
    [10, 11]
  );
  assert.equal(savedFloor.events.at(-1).type, "run_removed");

  await controller.destroy();
  wsBus.destroy();
});
