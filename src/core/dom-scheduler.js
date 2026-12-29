// 统一 DOM 观测总线与自适应心跳调度器：
// - 全应用仅维护 1 个 MutationObserver + 1 个自适应心跳定时器（取代旧版 8 Observer + 4 定时器）；
// - 非迷宫态仅轻量监听根节点路由挂载；迷宫态切入精准子树 + rAF 帧合批；
// - 统一忽略自有 DOM 节点，支持 pauseWhile() 防自激递归，隐藏标签页自动休眠。

const OWNED_SELECTOR =
  '[id^="mwi-labyrinth-"], .mwi-lab-route, .mwi-lab-entered-tick, .mwi-lab-beacon-range, .mwi-lab-beacon-pin, .mwi-lab-float, [data-mwi-lab-mark], [class*="mwi-labyrinth-calc-"], [data-mwi-planner-sidebar-link]';

const IGNORED_SUBTREE_SELECTOR = '[class*="LabyrinthPanel_roomTab"]';

const RELEVANT_CONTAINER_SELECTOR =
  '[class*="LabyrinthPanel_labyrinthPanel"], [class*="LabyrinthPanel_roomGrid"], [class*="LabyrinthPanel_automationTable"], [class*="LabyrinthPanel_supplyWithButton"], [class*="LabyrinthPanel_labyrinthShopTab"], [class*="LabyrinthPanel_shop"], [class*="Header_actionName"]';

export function createDomScheduler({
  doc = globalThis.document,
  win = globalThis.window || globalThis,
  activeIntervalMs = 1000,
  idleIntervalMs = 2500
} = {}) {
  const domListeners = new Set();
  const tickListeners = new Set();
  const visibilityListeners = new Set();
  const abortController = typeof AbortController === "function" ? new AbortController() : null;

  let observer = null;
  let observedTarget = null;
  let observedMode = "";
  let frameHandle = null;
  let tickTimer = null;
  let wakeTimer = null;
  let tickDelay = idleIntervalMs;
  let isActiveMode = false;
  let pauseDepth = 0;
  let destroyed = false;
  let pendingFlags = { childList: false, attributes: false, characterData: false, header: false };

  const activeObservation = {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class", "hidden", "aria-hidden", "href", "xlink:href", "src"]
  };
  const idleObservation = {
    childList: true,
    subtree: true
  };

  function isOwnedNode(node) {
    if (!node) return false;
    const el = node.nodeType === 1 ? node : node.parentElement;
    return Boolean(el && typeof el.closest === "function" && el.closest(OWNED_SELECTOR));
  }

  function classifyRecords(records) {
    let relevant = false;
    let sawChild = false;
    let sawAttr = false;
    let sawChar = false;
    let sawHeader = false;
    for (let i = 0; i < records.length; i += 1) {
      const rec = records[i];
      const target = rec.target?.nodeType === 1 ? rec.target : rec.target?.parentElement;
      if (!target || isOwnedNode(target) || target.closest?.(IGNORED_SUBTREE_SELECTOR)) continue;

      if (rec.type === "childList") {
        const targetInContainer = Boolean(target.closest?.(RELEVANT_CONTAINER_SELECTOR));
        let hasExternalNode = false;
        let hitsContainer = false;
        const added = rec.addedNodes;
        const removed = rec.removedNodes;
        for (let j = 0; j < added.length; j += 1) {
          const n = added[j];
          if (n.nodeType !== 1 || !n.matches?.(OWNED_SELECTOR)) {
            hasExternalNode = true;
            if (targetInContainer) break;
            if (
              n.nodeType === 1 &&
              (n.matches?.(RELEVANT_CONTAINER_SELECTOR) ||
                (n.firstElementChild && n.querySelector?.(RELEVANT_CONTAINER_SELECTOR)))
            ) {
              hitsContainer = true;
              break;
            }
          }
        }
        if ((!hasExternalNode || (!targetInContainer && !hitsContainer)) && removed.length > 0) {
          for (let j = 0; j < removed.length; j += 1) {
            const n = removed[j];
            if (n.nodeType !== 1 || !n.matches?.(OWNED_SELECTOR)) {
              hasExternalNode = true;
              if (targetInContainer) break;
              if (
                n.nodeType === 1 &&
                (n.matches?.(RELEVANT_CONTAINER_SELECTOR) ||
                  (n.firstElementChild && n.querySelector?.(RELEVANT_CONTAINER_SELECTOR)))
              ) {
                hitsContainer = true;
                break;
              }
            }
          }
        }
        if (!hasExternalNode) continue;
        if (target.closest?.('div[class*="Header_actionName"]')) {
          sawHeader = true;
          relevant = true;
        }
        if (hitsContainer || targetInContainer) {
          relevant = true;
          sawChild = true;
        }
      } else if (isActiveMode) {
        if (target.closest?.(RELEVANT_CONTAINER_SELECTOR)) {
          relevant = true;
          if (rec.type === "attributes") sawAttr = true;
          else if (rec.type === "characterData") sawChar = true;
        }
      }

      if (relevant && (!isActiveMode || (sawChild && sawHeader))) break;
    }
    return { relevant, sawChild, sawAttr, sawChar, sawHeader };
  }

  function cancelPendingFrame() {
    if (frameHandle !== null) {
      if (typeof win?.cancelAnimationFrame === "function") win.cancelAnimationFrame(frameHandle);
      else win.clearTimeout(frameHandle);
      frameHandle = null;
    }
  }

  function stopTick() {
    if (tickTimer !== null) {
      win.clearInterval(tickTimer);
      tickTimer = null;
    }
    if (wakeTimer !== null) {
      const clearTo = typeof win?.clearTimeout === "function" ? win.clearTimeout.bind(win) : globalThis.clearTimeout;
      clearTo(wakeTimer);
      wakeTimer = null;
    }
  }

  function runTickListeners() {
    if (destroyed || doc?.hidden) return;
    pauseWhile(() => {
      for (const fn of tickListeners) {
        try {
          fn();
        } catch {
          /* 隔离异常 */
        }
      }
    });
  }

  function wake(delayMs = 100) {
    if (destroyed || doc?.hidden || wakeTimer !== null) return;
    if (typeof win?.setTimeout !== "function") return;
    wakeTimer = win.setTimeout(
      () => {
        wakeTimer = null;
        runTickListeners();
      },
      Math.max(0, delayMs)
    );
  }

  function disconnectObserver() {
    observer?.disconnect();
    observedTarget = null;
    observedMode = "";
  }

  function flushDomCallbacks() {
    frameHandle = null;
    if (destroyed || doc?.hidden) return;
    const flags = { ...pendingFlags };
    pendingFlags = { childList: false, attributes: false, characterData: false, header: false };
    pauseWhile(() => {
      for (const fn of domListeners) {
        try {
          fn(flags);
        } catch {
          /* 隔离回调错误 */
        }
      }
    });
  }

  function scheduleDomFlush(flags) {
    if (destroyed || doc?.hidden) return;
    if (flags) {
      pendingFlags.childList ||= Boolean(flags.sawChild);
      pendingFlags.attributes ||= Boolean(flags.sawAttr);
      pendingFlags.characterData ||= Boolean(flags.sawChar);
      pendingFlags.header ||= Boolean(flags.sawHeader);
    }
    if (frameHandle !== null) return;
    const raf = typeof win?.requestAnimationFrame === "function" ? win.requestAnimationFrame.bind(win) : null;
    frameHandle = raf ? raf(flushDomCallbacks) : win.setTimeout(flushDomCallbacks, 16);
  }

  function attachObserver() {
    if (!observer || destroyed || pauseDepth > 0 || !doc || doc.hidden) return;
    const target = doc.body || doc.documentElement;
    const mode = isActiveMode ? "active" : "idle";
    if (!target || (observedTarget === target && observedMode === mode && target.isConnected)) return;
    observer.disconnect();
    observedTarget = target;
    observedMode = mode;
    observer.observe(target, isActiveMode ? activeObservation : idleObservation);
  }

  function pauseWhile(fn) {
    const useTakeRecords = typeof observer?.takeRecords === "function";
    pauseDepth += 1;
    if (pauseDepth === 1 && observer && !useTakeRecords) {
      disconnectObserver();
    }
    try {
      return fn();
    } finally {
      pauseDepth -= 1;
      if (pauseDepth === 0) {
        if (useTakeRecords) {
          observer.takeRecords();
        }
        if (!destroyed) {
          attachObserver();
        }
      }
    }
  }

  function rescheduleTick() {
    if (destroyed || doc?.hidden) return;
    const nextDelay = isActiveMode ? activeIntervalMs : idleIntervalMs;
    if (tickTimer !== null && tickDelay === nextDelay) return;
    stopTick();
    tickDelay = nextDelay;
    tickTimer = win.setInterval(runTickListeners, tickDelay);
  }

  function setActive(active) {
    const next = Boolean(active);
    if (isActiveMode === next) return;
    isActiveMode = next;
    attachObserver();
    rescheduleTick();
  }

  function start() {
    if (destroyed || !doc) return;
    const ObserverCtor = win?.MutationObserver || globalThis.MutationObserver;
    if (!observer && typeof ObserverCtor === "function") {
      observer = new ObserverCtor((records) => {
        if (destroyed || pauseDepth > 0 || doc.hidden) return;
        const result = classifyRecords(records);
        if (result.relevant) scheduleDomFlush(result);
      });
    }
    attachObserver();
    rescheduleTick();
    if (typeof doc.addEventListener === "function") {
      doc.addEventListener(
        "visibilitychange",
        () => {
          if (destroyed) return;
          const visible = !doc.hidden;
          if (!visible) {
            disconnectObserver();
            stopTick();
            cancelPendingFrame();
          }
          for (const fn of visibilityListeners) {
            try {
              fn(visible);
            } catch {
              /* 忽略 */
            }
          }
          if (visible) {
            attachObserver();
            rescheduleTick();
            scheduleDomFlush({ sawChild: true });
            wake(100);
          }
        },
        abortController ? { signal: abortController.signal } : undefined
      );
    }
    if (typeof win?.addEventListener === "function") {
      win.addEventListener(
        "focus",
        () => {
          if (!destroyed && !doc?.hidden) wake(100);
        },
        abortController ? { signal: abortController.signal } : undefined
      );
    }
  }

  function onDomChange(listener) {
    if (typeof listener !== "function") return () => {};
    domListeners.add(listener);
    return () => domListeners.delete(listener);
  }

  function onTick(listener) {
    if (typeof listener !== "function") return () => {};
    tickListeners.add(listener);
    return () => tickListeners.delete(listener);
  }

  function onVisibilityChange(listener) {
    if (typeof listener !== "function") return () => {};
    visibilityListeners.add(listener);
    return () => visibilityListeners.delete(listener);
  }

  function listen(target, type, listener, options = {}) {
    if (!target || typeof target.addEventListener !== "function") return;
    const settings = typeof options === "boolean" ? { capture: options } : options;
    target.addEventListener(
      type,
      listener,
      abortController ? { ...settings, signal: abortController.signal } : settings
    );
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    cancelPendingFrame();
    stopTick();
    disconnectObserver();
    observer = null;
    abortController?.abort();
    domListeners.clear();
    tickListeners.clear();
    visibilityListeners.clear();
  }

  return Object.freeze({
    start,
    setActive,
    pauseWhile,
    wake,
    scheduleNow: () => scheduleDomFlush({ sawChild: true }),
    onDomChange,
    onTick,
    onVisibilityChange,
    listen,
    destroy
  });
}
