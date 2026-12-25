// 统一 IndexedDB 客户端封装（替代多模块重复的 open 锁、升级、阻塞与事务样板）

export function createIdbClient({ dbName, version = 1, onUpgrade, indexedDB: idbOverride } = {}) {
  let dbPromise = null;
  let closed = false;

  const getIdb = () => idbOverride ?? globalThis.indexedDB ?? null;

  function open() {
    if (closed) return Promise.resolve(null);
    if (dbPromise) return dbPromise;
    const idb = getIdb();
    if (!idb || typeof idb.open !== "function") return Promise.resolve(null);

    dbPromise = new Promise((resolve) => {
      let settled = false;
      const done = (value) => {
        if (settled) return;
        settled = true;
        if (!value) dbPromise = null;
        resolve(value);
      };
      let req;
      try {
        req = idb.open(dbName, version);
      } catch {
        done(null);
        return;
      }
      req.onupgradeneeded = (event) => {
        try {
          onUpgrade?.(req.result, event.oldVersion, req.transaction);
        } catch {
          /* 升级异常交由 onerror 收口 */
        }
      };
      req.onblocked = () => done(null);
      req.onerror = () => done(null);
      req.onsuccess = () => {
        const db = req.result;
        if (closed) {
          try {
            db.close();
          } catch {
            /* 忽略 */
          }
          done(null);
          return;
        }
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            /* 忽略 */
          }
          dbPromise = null;
        };
        db.onclose = () => {
          dbPromise = null;
        };
        done(db);
      };
    });
    return dbPromise;
  }

  async function withTransaction(storeNames, mode, worker) {
    const db = await open();
    if (!db || closed) return null;
    return new Promise((resolve, reject) => {
      let tx;
      try {
        tx = db.transaction(storeNames, mode);
      } catch (error) {
        reject(error);
        return;
      }
      let resultValue;
      let hasResult = false;
      tx.oncomplete = () => resolve(hasResult ? resultValue : undefined);
      tx.onabort = () => reject(tx.error || new Error("IndexedDB transaction aborted"));
      tx.onerror = () => reject(tx.error || new Error("IndexedDB transaction error"));
      try {
        const ret = worker(tx, (val) => {
          resultValue = val;
          hasResult = true;
        });
        if (ret !== undefined && !hasResult) {
          resultValue = ret;
          hasResult = true;
        }
      } catch (error) {
        try {
          tx.abort();
        } catch {
          /* 忽略 */
        }
        reject(error);
      }
    });
  }

  function close() {
    closed = true;
    const pending = dbPromise;
    dbPromise = null;
    if (!pending) return;
    pending.then((db) => {
      if (!db) return;
      try {
        db.close();
      } catch {
        /* 忽略 */
      }
    });
  }

  return Object.freeze({
    open,
    withTransaction,
    close,
    isClosed: () => closed
  });
}

export function idbRequest(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error("IndexedDB request failed"));
  });
}
