/* global window, indexedDB, IDBObjectStore */
import fs from "node:fs";
import path from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { CHROME_EXECUTABLE_PATH, bundleEsmSnippet, loadRuntimeScript } from "./browser-common.mjs";
import { ROOT } from "./project.mjs";

// Isolated synthetic protocol + real IndexedDB. No game server or account access.
await loadRuntimeScript();
const archiveBundle = await bundleEsmSnippet(
  `
  export { createWsBus } from "./src/core/ws-bus.js";
  export {
    ARCHIVE_DB_NAME,
    ARCHIVE_DB_VERSION,
    ARCHIVE_CHUNKS_STORE,
    createArchiveSnapshot,
    reduceArchive,
    encodeArchiveBlock,
    decodeArchiveFloor,
    createArchiveStore,
    createArchiveController
  } from "./src/live/archive.js";
  `,
  "MwiBrowserArchiveHarness"
);
const html = `<!doctype html><meta charset="utf-8"><div id="mwi-labyrinth-calculation-slot"></div><script src="/archive.js"></script>`;
const directory = path.join(ROOT, ".workbench/archive");
fs.mkdirSync(directory, { recursive: true });
const browser = await chromium.launch({
  headless: true,
  executablePath: CHROME_EXECUTABLE_PATH
});
const reports = [];
try {
  for (const width of [1440, 390]) {
    const context = await browser.newContext({ viewport: { width, height: 900 } });
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      if (url.hostname !== "archive-fixture.invalid") return route.abort();
      return route.fulfill({
        contentType: url.pathname === "/archive.js" ? "text/javascript" : "text/html",
        body: url.pathname === "/archive.js" ? archiveBundle : html
      });
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    async function setup(target = page) {
      await target.evaluate(() => {
        const H = window.MwiBrowserArchiveHarness;
        const initial = {
          character: { id: "A" },
          characterActions: [{ id: 17, actionHrid: "/actions/labyrinth/explore" }],
          characterLabyrinth: {
            startedAt: "run-A",
            currentFloor: 1,
            isActive: true,
            pathData: [{ x: 1, y: 0 }],
            torchCount: 100,
            roomData: [
              [
                { roomType: "/labyrinth_room_types/start", isCleared: true },
                { roomType: "/labyrinth_room_types/skilling", recommendedLevel: 173, entryCount: 0, failCount: 0 }
              ],
              [{}, { roomType: "/labyrinth_room_types/descend" }]
            ]
          }
        };
        window.state = JSON.parse(sessionStorage.getItem("fixture-state") || "null") || initial;
        window.sent = [];
        class FixtureSocket extends EventTarget {
          send(data) {
            window.sent.push(data);
          }
        }
        window.WebSocket = FixtureSocket;
        window.originalSend = FixtureSocket.prototype.send;
        window.originalData = Object.getOwnPropertyDescriptor(MessageEvent.prototype, "data").get;
        window.archiveStatus = { pending: 0, error: "" };
        window.wsBus = H.createWsBus({ targetWindow: window, getGameState: () => window.state });
        window.archiveCtrl = H.createArchiveController({
          wsBus: window.wsBus,
          getGameState: () => window.state,
          onStatus: (next) => {
            window.archiveStatus = next;
          },
          indexedDB: window.indexedDB,
          win: window
        });
        window.archiveCtrl.start();
        window.socket = new FixtureSocket();
        window.socket.addEventListener("message", (event) => {
          const msg = JSON.parse(event.data);
          void event.data; // The same native MessageEvent getter is often read more than once.
          if (msg.type === "labyrinth_updated") window.state.characterLabyrinth = msg.labyrinth;
          sessionStorage.setItem("fixture-state", JSON.stringify(window.state));
        });
        window.emit = (msg) => window.socket.dispatchEvent(new MessageEvent("message", { data: JSON.stringify(msg) }));
        window.stop = async () => {
          const saved = await window.archiveCtrl.destroy();
          window.wsBus.destroy();
          return saved;
        };
        window.readArchive = () =>
          new Promise((resolve, reject) => {
            const req = indexedDB.open(H.ARCHIVE_DB_NAME);
            req.onerror = () => reject(req.error);
            req.onsuccess = () => {
              const db = req.result;
              const hasChunksStore = db.objectStoreNames.contains(H.ARCHIVE_CHUNKS_STORE);
              const stores = hasChunksStore ? ["runs", "floors", H.ARCHIVE_CHUNKS_STORE] : ["runs", "floors"];
              const tx = db.transaction(stores);
              const floorsReq = tx.objectStore("floors").getAll();
              const keysReq = tx.objectStore("floors").getAllKeys();
              const runsReq = tx.objectStore("runs").getAll();
              const chunksReq = hasChunksStore ? tx.objectStore(H.ARCHIVE_CHUNKS_STORE).getAll() : null;
              const chunkKeysReq = hasChunksStore ? tx.objectStore(H.ARCHIVE_CHUNKS_STORE).getAllKeys() : null;
              tx.oncomplete = async () => {
                db.close();
                try {
                  const chunksByFloor = new Map();
                  if (chunksReq && chunkKeysReq) {
                    for (let i = 0; i < chunkKeysReq.result.length; i += 1) {
                      const ck = chunkKeysReq.result[i];
                      const fk = JSON.stringify(ck.slice(0, 3));
                      let list = chunksByFloor.get(fk);
                      if (!list) {
                        list = [];
                        chunksByFloor.set(fk, list);
                      }
                      list.push({ idx: ck[3], chunk: chunksReq.result[i] });
                    }
                    for (const list of chunksByFloor.values()) list.sort((a, b) => a.idx - b.idx);
                  }
                  const decoded = await Promise.all(
                    floorsReq.result.map((r, idx) => {
                      const fk = JSON.stringify(keysReq.result[idx]);
                      const ext = (chunksByFloor.get(fk) || []).map((entry) => entry.chunk);
                      return H.decodeArchiveFloor(r, ext);
                    })
                  );
                  resolve({
                    floors: decoded,
                    records: floorsReq.result,
                    keys: keysReq.result,
                    runs: runsReq.result
                  });
                } catch (err) {
                  reject(err);
                }
              };
              tx.onabort = () => reject(tx.error);
            };
          });
      });
      assert.equal(await target.evaluate(() => window.archiveCtrl.flush()), true);
    }
    await page.goto("https://archive-fixture.invalid/");
    await setup();
    await page.evaluate(async () => {
      const lab = structuredClone(window.state.characterLabyrinth);
      window.socket.send(
        JSON.stringify({
          type: "update_labyrinth_path",
          updateLabyrinthPathData: { coords: [{ x: 1, y: 0 }], isUnqueue: false },
          credentials: "never-store"
        })
      );
      lab.roomData[0][1].entryCount = 1;
      window.emit({ type: "labyrinth_updated", labyrinth: lab });
      window.emit({ type: "labyrinth_room_progress", actionCounter: 1, currentWorkValue: 0 });
      window.emit({ type: "labyrinth_room_progress", actionCounter: 1, currentWorkValue: 0 });
      lab.roomData[0][1].failCount = 1;
      window.emit({ type: "labyrinth_updated", labyrinth: lab });
      window.socket.send(
        JSON.stringify({ type: "cancel_character_action", cancelCharacterActionData: { characterActionId: 17 } })
      );
      lab.roomData[0][1].entryCount = 2;
      lab.roomData[0][1].isCleared = true;
      window.emit({ type: "labyrinth_updated", labyrinth: lab });
      lab.roomData[1][0] = { roomType: "/labyrinth_room_types/combat", recommendedLevel: 201, isCleared: true };
      window.emit({ type: "labyrinth_updated", labyrinth: lab });
      await window.archiveCtrl.flush();
    });
    let archive = await page.evaluate(() => window.readArchive());
    assert.equal(archive.floors[0].events.filter((e) => e.type === "room_progress").length, 1);
    assert.deepEqual(
      archive.floors[0].events.filter((e) => e.type === "clears_observed").map((e) => e.rooms),
      [[[1, 0]], [[0, 1]]]
    );
    assert.equal(JSON.stringify(archive).includes("never-store"), false);

    // Explicit foreign identities must never change the current archive, even for removal.
    await page.evaluate(async () => {
      for (const message of [
        {
          type: "labyrinth_updated",
          characterId: "foreign",
          labyrinth: { ...window.state.characterLabyrinth, startedAt: "foreign-run" }
        },
        { type: "labyrinth_updated", labyrinth: { ...window.state.characterLabyrinth, characterId: "foreign" } },
        { type: "labyrinth_updated", characterId: "foreign", labyrinth: null },
        { type: "labyrinth_room_progress", characterId: "foreign", actionCounter: 500 }
      ])
        window.archiveCtrl.handleInbound({ msg: message, getState: () => window.state });
      await window.archiveCtrl.flush();
    });
    assert.deepEqual(await page.evaluate(() => window.readArchive()), archive);

    const count = archive.floors[0].events.length;
    await page.evaluate(() => window.stop());
    assert.equal(
      await page.evaluate(
        () =>
          window.WebSocket.prototype.send === window.originalSend &&
          Object.getOwnPropertyDescriptor(MessageEvent.prototype, "data").get === window.originalData
      ),
      true
    );

    await page.reload();
    await setup();
    archive = await page.evaluate(() => window.readArchive());
    assert.equal(archive.floors[0].events.length, count);

    // Two connections merge transactions; neither duplicate state nor overwrite the other's commands.
    await page.evaluate(async () => {
      const H = window.MwiBrowserArchiveHarness;
      const second = H.createArchiveStore({ indexedDB: window.indexedDB });
      const base = H.createArchiveSnapshot(window.state.characterLabyrinth, "A");
      second.append(base);
      const firstStore = window.archiveCtrl.getStore();
      for (let i = 0; i < 10; i++) {
        const item = {
          ...base,
          at: Date.now(),
          kind: "command",
          data: { type: "advance_labyrinth_floor" },
          room: [1, 1]
        };
        firstStore.append({ ...item, id: `one:${i}` });
        second.append({ ...item, id: `two:${i}` });
      }
      await Promise.all([window.archiveCtrl.flush(), second.flush()]);
      await second.close();
    });
    archive = await page.evaluate(() => window.readArchive());
    assert.equal(archive.floors[0].events.length, count + 20);
    assert.equal(new Set(archive.floors[0].events.map((e) => e.seq)).size, count + 20);

    // Database write failure keeps prior data and pending observations, then recovers.
    await page.evaluate(async () => {
      window.savedPut = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = () => {
        throw new DOMException("fixture quota", "QuotaExceededError");
      };
      const lab = structuredClone(window.state.characterLabyrinth);
      lab.roomData[1][1].isCleared = true;
      window.emit({ type: "labyrinth_updated", labyrinth: lab });
      await window.archiveCtrl.flush();
    });
    assert.ok(await page.evaluate(() => window.archiveStatus.pending > 0 && Boolean(window.archiveStatus.error)));
    assert.equal((await page.evaluate(() => window.readArchive())).floors[0].events.length, count + 20);
    assert.equal(
      await page.evaluate(async () => {
        IDBObjectStore.prototype.put = window.savedPut;
        return window.archiveCtrl.flush();
      }),
      true
    );
    assert.equal(await page.evaluate(() => window.archiveStatus.pending), 0);

    await page.evaluate(async () => {
      let lab = structuredClone(window.state.characterLabyrinth);
      lab.currentFloor = 2;
      lab.roomData = [
        [{ roomType: "/labyrinth_room_types/start", isCleared: true }, {}],
        [{}, { roomType: "/labyrinth_room_types/descend" }]
      ];
      window.emit({ type: "labyrinth_updated", labyrinth: lab });
      lab.startedAt = "run-B";
      lab.currentFloor = 1;
      window.emit({ type: "labyrinth_updated", labyrinth: lab });
      window.state.character.id = "B";
      window.emit({ type: "labyrinth_updated", labyrinth: lab });
      window.emit({ type: "labyrinth_updated", labyrinth: null });
      await window.archiveCtrl.flush();
    });
    archive = await page.evaluate(() => window.readArchive());
    assert.equal(archive.runs.length, 3);
    assert.equal(archive.floors.length, 4);
    assert.deepEqual(archive.runs.find((r) => r.identity === "A" && r.startedAt === "run-A").floors, [1, 2]);
    assert.ok(archive.runs.find((r) => r.identity === "B").removedObservedAt);

    // Migrate a legacy floor on append; batches and rollback preserve every event.
    const chunked = await page.evaluate(async () => {
      const H = window.MwiBrowserArchiveHarness;
      const store = H.createArchiveStore({ indexedDB: window.indexedDB });
      const lab = {
        startedAt: "legacy",
        currentFloor: 1,
        roomData: [[{ roomType: "start", isCleared: true }]],
        pathData: []
      };
      const base = H.createArchiveSnapshot(lab, "legacy-owner", 1);
      let expected = H.reduceArchive(null, null, base);
      for (let i = 0; i < 300; i++)
        expected = H.reduceArchive(expected.run, expected.floor, {
          ...base,
          kind: "progress",
          at: i + 2,
          data: { actionCounter: i },
          room: [0, 0]
        });
      const encodedInitial = await H.encodeArchiveBlock(expected.floor);
      await new Promise((resolve, reject) => {
        const req = indexedDB.open(H.ARCHIVE_DB_NAME);
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result,
            tx = db.transaction(["runs", "floors"], "readwrite");
          tx.objectStore("runs").put(expected.run, ["legacy-owner", "legacy"]);
          tx.objectStore("floors").put(encodedInitial, ["legacy-owner", "legacy", 1]);
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onabort = () => {
            db.close();
            reject(tx.error);
          };
        };
      });
      for (let i = 300; i < 500; i++) {
        const event = { ...base, kind: "progress", at: i + 2, data: { actionCounter: i }, room: [0, 0] };
        expected = H.reduceArchive(expected.run, expected.floor, event);
        store.append(event);
      }
      await store.flush();
      const saved = await window.readArchive();
      const floor = saved.floors.find((f) => f.events[0].at === 1);
      const index = saved.keys.findIndex((key) => key[0] === "legacy-owner");
      const before = JSON.stringify(saved.records[index]);
      const original = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) {
        if (this.name === "runs") throw new DOMException("fixture late failure", "QuotaExceededError");
        return original.apply(this, args);
      };
      store.append({ ...base, kind: "progress", at: 999, data: { actionCounter: 999 }, room: [0, 0] });
      const failed = await store.flush();
      IDBObjectStore.prototype.put = original;
      const after = await window.readArchive();
      const unchanged = before === JSON.stringify(after.records[index]);
      await store.flush();
      await store.close();
      const rec = saved.records[index];
      const chunkCount = Number.isInteger(rec?.sealedChunkCount)
        ? rec.sealedChunkCount
        : Array.isArray(rec?.chunks)
          ? rec.chunks.length
          : 0;
      return {
        matches: JSON.stringify(floor) === JSON.stringify(expected.floor),
        chunks: chunkCount,
        failed,
        unchanged
      };
    });
    assert.equal(chunked.matches, true);
    assert.ok(chunked.chunks >= 3);
    assert.equal(chunked.failed, false);
    assert.equal(chunked.unchanged, true);
    assert.deepEqual(errors, []);
    reports.push({
      width,
      chunked,
      checks: [
        "server-hook",
        "command-whitelist",
        "read-dedup",
        "ordered-clears",
        "reload",
        "concurrent-transactions",
        "quota-recovery",
        "floor-run-character-isolation",
        "teardown"
      ],
      errors
    });
    await page.evaluate(() => window.stop());
    await context.close();
  }
} finally {
  await browser.close();
}
fs.writeFileSync(path.join(directory, "browser-results.json"), JSON.stringify(reports, null, 2));
console.log(JSON.stringify(reports));
