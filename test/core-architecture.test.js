const test = require("node:test");
const assert = require("node:assert/strict");
const zlib = require("node:zlib");
const { createWsBus } = require("../src/core/ws-bus.js");
const { createDomScheduler } = require("../src/core/dom-scheduler.js");
const { createIdbClient, idbRequest } = require("../src/core/idb-client.js");
const {
  decompressFromBase64,
  decompressFromUTF16,
  decompress,
  gzipCompressString,
  gzipDecompressToString,
  gunzipBase64ToArrayBuffer
} = require("../src/core/lz-decompress.js");
const { createProgressTracker } = require("../src/live/progress-tracker.js");

// ======================== 1. src/core/ws-bus.js ========================

test("ws-bus：单条消息仅 JSON.parse 一次分发给多订阅者，同一 MessageEvent 去重，状态快照至多读取一次", () => {
  class FakeMessageEvent {
    constructor(data) {
      this._data = data;
    }
    get data() {
      return this._data;
    }
  }
  class FakeWebSocket {
    send() {}
  }

  let stateReads = 0;
  const fakeWindow = { MessageEvent: FakeMessageEvent, WebSocket: FakeWebSocket };
  const bus = createWsBus({
    targetWindow: fakeWindow,
    getGameState: () => {
      stateReads += 1;
      return { character: { id: 7 } };
    }
  });

  const receivedA = [];
  const receivedB = [];
  const receivedWildcard = [];
  bus.onMessage("labyrinth_updated", (pkt) => {
    receivedA.push({ msg: pkt.msg, state: pkt.getState() });
  });
  bus.onMessage("labyrinth_updated", (pkt) => {
    receivedB.push({ msg: pkt.msg, state: pkt.getState() });
  });
  bus.onMessage("*", (pkt) => {
    receivedWildcard.push({ msg: pkt.msg, state: pkt.getState() });
  });

  const origParse = JSON.parse;
  let parseCalls = 0;
  JSON.parse = (...args) => {
    parseCalls += 1;
    return origParse(...args);
  };
  try {
    const raw = JSON.stringify({ type: "labyrinth_updated", labyrinth: { currentFloor: 5, isActive: true } });
    const ev = new FakeMessageEvent(raw);
    // Reading event.data multiple times must dispatch only ONCE via WeakSet dedup
    assert.equal(ev.data, raw);
    assert.equal(ev.data, raw);
    assert.equal(ev.data, raw);

    assert.equal(parseCalls, 1, "single inbound message must be JSON.parse'd exactly once");
    assert.equal(stateReads, 1, "getGameState must be cached across all subscribers for the same packet");
    assert.equal(receivedA.length, 1);
    assert.equal(receivedB.length, 1);
    assert.equal(receivedWildcard.length, 1);
    assert.strictEqual(receivedA[0].msg, receivedB[0].msg);
    assert.strictEqual(receivedA[0].msg, receivedWildcard[0].msg);
  } finally {
    JSON.parse = origParse;
    bus.destroy();
  }
});

test("ws-bus：battle_consumable_ability_updated 与 labyrinth_updated (msg.labyrinth) 准确送达 progressTracker", () => {
  const bus = createWsBus({ targetWindow: {} });
  const now = 1700000000000;
  const pt = createProgressTracker({
    wsBus: bus,
    getGameState: () => ({ characterLabyrinth: { isActive: true } }),
    getInitClientData: () => ({
      abilityDetailMap: {
        "/abilities/quick_shot": { cooldownDuration: 15_000_000_000 }
      }
    }),
    timers: { setTimeout: () => 1, clearTimeout() {} }
  });

  // labyrinth_updated with msg.labyrinth activates live context
  bus.injectInboundForTest(JSON.stringify({ type: "labyrinth_updated", labyrinth: { isActive: true } }));
  assert.equal(pt.isLiveContextActive(), true);

  // new_battle + battle_consumable_ability_updated propagate cooldown into combatTracker
  bus.injectInboundForTest(
    JSON.stringify({
      type: "new_battle",
      battleId: "b-9",
      combatStartTime: new Date(now).toISOString(),
      players: [{ character: { id: 1 }, currentHitpoints: 1000, maxHitpoints: 1000 }],
      monsters: [{ combatMonsterHrid: "/monsters/cyclops", currentHitpoints: 2000, maxHitpoints: 2000 }]
    })
  );
  const availIso = new Date(Date.now() + 10_000).toISOString();
  bus.injectInboundForTest(
    JSON.stringify({
      type: "battle_consumable_ability_updated",
      battleId: "b-9",
      ability: { abilityHrid: "/abilities/quick_shot", availableTime: availIso }
    })
  );
  assert.ok(pt.combatTracker.state.player.cooldowns.has("/abilities/quick_shot"));

  // labyrinth_updated with msg.labyrinth === null cleanly deactivates live context
  bus.injectInboundForTest(JSON.stringify({ type: "labyrinth_updated", labyrinth: null }));
  assert.equal(pt.isLiveContextActive(), false);

  pt.destroy();
  bus.destroy();
});

test("ws-bus：出站白名单观察仅放行迷宫与动作指令，销毁时不覆盖第三方后装钩子", () => {
  class FakeMessageEvent {
    constructor(data) {
      this._data = data;
    }
    get data() {
      return this._data;
    }
  }
  const sentRaw = [];
  class FakeWebSocket {
    send(payload) {
      sentRaw.push(payload);
      return "ok";
    }
  }
  const origDesc = Object.getOwnPropertyDescriptor(FakeMessageEvent.prototype, "data");
  const origSend = FakeWebSocket.prototype.send;
  const fakeWindow = { MessageEvent: FakeMessageEvent, WebSocket: FakeWebSocket };

  // Part A: clean install & destroy restores originals when no third-party hooked after us
  const busA = createWsBus({ targetWindow: fakeWindow });
  const observedOut = [];
  busA.onMessage("labyrinth_updated", () => {});
  busA.onSend((pkt) => observedOut.push(pkt.type));

  const ws = new FakeWebSocket();
  const allowed1 = JSON.stringify({ type: "update_labyrinth_path", updateLabyrinthPathData: { coords: [] } });
  const allowed2 = JSON.stringify({ type: "use_labyrinth_beacon", useLabyrinthBeaconData: { x: 1, y: 1 } });
  const blocked = JSON.stringify({ type: "send_chat_message", text: "secret" });

  assert.equal(ws.send(allowed1), "ok");
  assert.equal(ws.send(blocked), "ok");
  assert.equal(ws.send(allowed2), "ok");
  assert.deepEqual(sentRaw, [allowed1, blocked, allowed2], "outbound payloads must never be altered");
  assert.deepEqual(observedOut, ["update_labyrinth_path", "use_labyrinth_beacon"]);

  busA.destroy();
  assert.strictEqual(Object.getOwnPropertyDescriptor(FakeMessageEvent.prototype, "data").get, origDesc.get);
  assert.strictEqual(FakeWebSocket.prototype.send, origSend);

  // Part B: third-party hooks installed AFTER busB must NOT be overwritten on busB.destroy()
  const busB = createWsBus({ targetWindow: fakeWindow });
  busB.onMessage("labyrinth_updated", () => {});
  busB.onSend(() => {});

  const prevGetter = Object.getOwnPropertyDescriptor(FakeMessageEvent.prototype, "data").get;
  const thirdPartyGetter = function thirdPartyDataGetter() {
    return prevGetter.call(this);
  };
  Object.defineProperty(FakeMessageEvent.prototype, "data", {
    configurable: true,
    get: thirdPartyGetter
  });
  const prevSend = FakeWebSocket.prototype.send;
  const thirdPartySend = function thirdPartyWsSend(data) {
    return prevSend.call(this, data);
  };
  FakeWebSocket.prototype.send = thirdPartySend;

  busB.destroy();
  assert.strictEqual(
    Object.getOwnPropertyDescriptor(FakeMessageEvent.prototype, "data").get,
    thirdPartyGetter,
    "destroy must not overwrite third-party MessageEvent.data getter"
  );
  assert.strictEqual(
    FakeWebSocket.prototype.send,
    thirdPartySend,
    "destroy must not overwrite third-party WebSocket.send hook"
  );
});

// ======================== 2. src/core/dom-scheduler.js ========================

test("dom-scheduler：非迷宫态自动降频、pauseWhile 防自激、隐藏页休眠与销毁全清理", () => {
  const observerInstances = [];
  class MockMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.active = false;
      this.target = null;
      this.options = null;
      this.disconnectCount = 0;
      observerInstances.push(this);
    }
    observe(target, options) {
      this.active = true;
      this.target = target;
      this.options = options;
    }
    disconnect() {
      this.active = false;
      this.disconnectCount += 1;
    }
    trigger(records) {
      if (this.active) this.cb(records);
    }
  }

  let nextId = 1;
  const intervals = new Map();
  const frames = new Map();
  const docListeners = new Map();

  function makeEl(className = "", id = "") {
    return {
      nodeType: 1,
      id,
      className,
      isConnected: true,
      parentElement: null,
      matches(sel) {
        if (
          sel.includes("mwi-labyrinth-") &&
          (id.startsWith("mwi-labyrinth-") || className.includes("mwi-labyrinth-"))
        ) {
          return true;
        }
        if (sel.includes("LabyrinthPanel_roomGrid") && className.includes("LabyrinthPanel_roomGrid")) return true;
        return false;
      },
      closest(sel) {
        return this.matches(sel) ? this : null;
      },
      querySelector() {
        return null;
      }
    };
  }

  const body = makeEl("App_body");
  const doc = {
    body,
    hidden: false,
    addEventListener(type, fn, opts) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      const entry = { fn, opts };
      docListeners.get(type).add(entry);
      opts?.signal?.addEventListener("abort", () => docListeners.get(type)?.delete(entry));
    },
    emit(type) {
      for (const entry of [...(docListeners.get(type) || [])]) entry.fn();
    }
  };
  const win = {
    MutationObserver: MockMutationObserver,
    setInterval(fn, ms) {
      const id = nextId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    requestAnimationFrame(fn) {
      const id = nextId++;
      frames.set(id, fn);
      return id;
    },
    cancelAnimationFrame(id) {
      frames.delete(id);
    }
  };

  const scheduler = createDomScheduler({ doc, win, activeIntervalMs: 1000, idleIntervalMs: 2500 });
  let domCalls = 0;
  let tickCalls = 0;
  const visEvents = [];
  scheduler.onDomChange(() => {
    domCalls += 1;
  });
  scheduler.onTick(() => {
    tickCalls += 1;
  });
  scheduler.onVisibilityChange((visible) => visEvents.push(visible));

  scheduler.start();
  const obs = observerInstances[0];
  assert.ok(obs);
  // Idle mode uses 2500ms tick & lightweight childList-only observation
  assert.equal([...intervals.values()][0].ms, 2500);
  assert.equal(obs.options.attributes, undefined);
  assert.equal(obs.options.childList, true);

  // Owned DOM mutations are ignored
  const owned = makeEl("mwi-labyrinth-calc-badge", "mwi-labyrinth-planner");
  obs.trigger([{ type: "childList", target: owned, addedNodes: [owned], removedNodes: [] }]);
  assert.equal(frames.size, 0);

  // Switch to active labyrinth mode -> speeds up tick to 1000ms and enables attributeFilter
  scheduler.setActive(true);
  assert.equal([...intervals.values()][0].ms, 1000);
  assert.equal(obs.options.attributes, true);
  assert.ok(Array.isArray(obs.options.attributeFilter));

  // pauseWhile disconnects observer during self-mutations (even on nested calls / throw) and reconnects cleanly
  assert.throws(() => {
    scheduler.pauseWhile(() => {
      assert.equal(obs.active, false);
      scheduler.pauseWhile(() => {
        assert.equal(obs.active, false);
      });
      assert.equal(obs.active, false);
      throw new Error("boom");
    });
  }, /boom/);
  assert.equal(obs.active, true, "observer reconnected in finally after throw");

  // Relevant mutation schedules ONE rAF flush
  const gridEl = makeEl("LabyrinthPanel_roomGrid__1");
  obs.trigger([{ type: "childList", target: gridEl, addedNodes: [makeEl("cell")], removedNodes: [] }]);
  obs.trigger([{ type: "attributes", target: gridEl, addedNodes: [], removedNodes: [] }]);
  assert.equal(frames.size, 1);
  for (const [id, fn] of [...frames.entries()]) {
    frames.delete(id);
    fn();
  }
  assert.equal(domCalls, 1);

  // Hidden tab hibernation: disconnects observer and stops tick timer completely while doc.hidden = true
  doc.hidden = true;
  doc.emit("visibilitychange");
  assert.deepEqual(visEvents, [false]);
  assert.equal(intervals.size, 0, "tick timer must be cleared while hidden");
  assert.equal(obs.active, false, "MutationObserver must be disconnected while hidden");
  obs.trigger([{ type: "childList", target: gridEl, addedNodes: [makeEl("cell")], removedNodes: [] }]);
  assert.equal(frames.size, 0);
  assert.equal(tickCalls, 0);

  // Returning to visible notifies listeners, reconnects observer/timer, and schedules immediate catch-up flush
  doc.hidden = false;
  doc.emit("visibilitychange");
  assert.deepEqual(visEvents, [false, true]);
  assert.equal(obs.active, true, "MutationObserver must reconnect when visible");
  assert.equal(intervals.size, 1, "tick timer must resume when visible");
  assert.equal(frames.size, 1);
  [...intervals.values()][0].fn();
  assert.equal(tickCalls, 1);

  // destroy() clears timers, pending rAF, observer, and AbortController listeners
  scheduler.destroy();
  assert.equal(obs.active, false);
  assert.equal(intervals.size, 0);
  assert.equal(frames.size, 0);
  assert.equal(docListeners.get("visibilitychange").size, 0);
});

// ======================== 3. src/core/idb-client.js ========================

test("idb-client：并发 open 复用、升级回调、事务读写/异常中止与 close 生命周期", async () => {
  const data = new Map();
  let openCount = 0;
  let closeCount = 0;
  let upgradedFrom = null;

  const fakeIdb = {
    open(_name, _ver) {
      openCount += 1;
      const db = {
        onversionchange: null,
        onclose: null,
        close() {
          closeCount += 1;
        },
        transaction(_stores, _mode) {
          const tx = {
            oncomplete: null,
            onabort: null,
            onerror: null,
            error: null,
            aborted: false,
            abort() {
              this.aborted = true;
              this.error = new Error("aborted");
              queueMicrotask(() => this.onabort?.());
            },
            objectStore() {
              return {
                put(v, k) {
                  data.set(k, v);
                  const req = { result: k, onsuccess: null, onerror: null };
                  queueMicrotask(() => req.onsuccess?.());
                  return req;
                },
                get(k) {
                  const req = { result: data.get(k), onsuccess: null, onerror: null };
                  queueMicrotask(() => req.onsuccess?.());
                  return req;
                }
              };
            }
          };
          setTimeout(() => {
            if (!tx.aborted) tx.oncomplete?.();
          }, 0);
          return tx;
        }
      };
      const req = { result: db, onupgradeneeded: null, onsuccess: null, onerror: null, onblocked: null };
      queueMicrotask(() => {
        req.onupgradeneeded?.({ oldVersion: 0 });
        req.onsuccess?.();
      });
      return req;
    }
  };

  const client = createIdbClient({
    dbName: "test-db",
    version: 1,
    indexedDB: fakeIdb,
    onUpgrade(_db, oldVersion) {
      upgradedFrom = oldVersion;
    }
  });

  // Concurrent open() calls share single DB open
  const [db1, db2] = await Promise.all([client.open(), client.open()]);
  assert.strictEqual(db1, db2);
  assert.equal(openCount, 1);
  assert.equal(upgradedFrom, 0);

  // Write and read via withTransaction & idbRequest
  const written = await client.withTransaction("kv", "readwrite", (tx) => {
    tx.objectStore("kv").put({ ok: true }, "k1");
    return "saved";
  });
  assert.equal(written, "saved");

  const readVal = await idbRequest(db1.transaction("kv", "readonly").objectStore("kv").get("k1"));
  assert.deepEqual(readVal, { ok: true });

  // Throwing inside worker aborts transaction and rejects promise
  await assert.rejects(
    () =>
      client.withTransaction("kv", "readwrite", () => {
        throw new Error("worker failed");
      }),
    /worker failed/
  );

  // close() closes DB and blocks subsequent open()
  client.close();
  assert.equal(client.isClosed(), true);
  assert.equal(await client.open(), null);
  await Promise.resolve();
  assert.equal(closeCount, 1);

  // Missing indexedDB returns null gracefully
  const noIdb = createIdbClient({ dbName: "none", indexedDB: null });
  assert.equal(await noIdb.open(), null);
});

// ======================== 4. src/core/lz-decompress.js ========================

test("lz-decompress：LZ-String Base64/UTF16 解压与原生 gzipCompressString/gzipDecompressToString 往返", async () => {
  // Boundary inputs
  assert.equal(decompressFromBase64(null), "");
  assert.equal(decompressFromBase64(""), null);
  assert.equal(decompressFromUTF16(null), "");
  assert.equal(decompressFromUTF16(""), null);
  assert.equal(decompress(null), "");
  assert.equal(decompress(""), null);

  // Valid LZ-String Base64 literal ("A" = firstBits 0 (2b), 65 (8b), EOF 2 (3b) -> 00 10000010 010)
  // Verify known Pieroxy lz-string Base64 vector for '{"a":1}' -> "N4IgdghgtgpiBcIAqB7A" or verify via exact bit encoder:
  const keyStrBase64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=";
  const encodeBase64Literal = (text) => {
    let val = 0;
    let pos = 0;
    const out = [];
    const pushBits = (v, n) => {
      let x = v;
      for (let i = 0; i < n; i += 1) {
        val = (val << 1) | (x & 1);
        if (pos === 5) {
          pos = 0;
          out.push(keyStrBase64.charAt(val));
          val = 0;
        } else pos += 1;
        x >>= 1;
      }
    };
    // Emit single char "Z" (90) then EOF (2) using fresh 2-bit/3-bit header
    assert.equal(text.length, 1);
    pushBits(0, 2);
    pushBits(text.charCodeAt(0), 8);
    pushBits(2, 3);
    while (pos > 0) {
      val <<= 1;
      if (pos === 5) {
        out.push(keyStrBase64.charAt(val));
        break;
      }
      pos += 1;
    }
    return out.join("");
  };
  assert.equal(decompressFromBase64(encodeBase64Literal("Z")), "Z");

  // Native gzipCompressString + gzipDecompressToString round-trip with Unicode/Chinese payload
  const payload = JSON.stringify({
    name: "迷宫助手",
    rooms: Array.from({ length: 64 }, (_, i) => ({ id: i, skill: "挤奶", level: 100 + i }))
  });
  const compressed = await gzipCompressString(payload);
  assert.equal(compressed.codec, "gzip-v2");
  assert.ok(compressed.bytes instanceof Uint8Array);
  assert.ok(compressed.bytes.byteLength < payload.length / 2);
  const restored = await gzipDecompressToString(compressed.bytes);
  assert.equal(restored, payload);

  // gunzipBase64ToArrayBuffer matches Node zlib.gzipSync
  const gzBase64 = zlib.gzipSync(Buffer.from("银河奶牛迷宫助手-gzip", "utf8")).toString("base64");
  const ab = await gunzipBase64ToArrayBuffer(gzBase64);
  assert.equal(new TextDecoder().decode(new Uint8Array(ab)), "银河奶牛迷宫助手-gzip");

  // Fallback to utf8-raw when CompressionStream/DecompressionStream are unavailable
  const origCS = globalThis.CompressionStream;
  const origDS = globalThis.DecompressionStream;
  try {
    globalThis.CompressionStream = undefined;
    globalThis.DecompressionStream = undefined;
    const rawFallback = await gzipCompressString("hello-中文");
    assert.equal(rawFallback.codec, "utf8-raw");
    assert.equal(await gzipDecompressToString(rawFallback.bytes), "hello-中文");
  } finally {
    globalThis.CompressionStream = origCS;
    globalThis.DecompressionStream = origDS;
  }
});
