// Keep this module identical across the assistants so each script can run independently.
/* global GM_setClipboard */
(function () {
  "use strict";

  if (
    typeof window === "undefined" ||
    window.top !== window.self ||
    window.location.protocol !== "https:" ||
    !/^(?:(?:www|test)\.)?milkywayidle(?:cn)?\.com$/i.test(window.location?.hostname ?? "")
  )
    return;

  const ownerAttribute = "data-layu-planner-sidebar-owner";
  const linkAttribute = "data-layu-planner-sidebar-link";
  const sidebarSelector = '[class*="NavigationBar_minorNavigationLinks__"]';
  const rowPrefix = "NavigationBar_minorNavigationLink__";
  function createPlannerNetwork(win, preferred = "https://layu.love") {
    const primary = "https://layu.love";
    const backup = "https://layu.shapez.ltd";
    const requested = String(preferred).replace(/\/+$/, "");
    const custom = ![primary, backup].includes(requested);
    let selected = custom ? requested : primary;
    let expires = 0;
    let pending;
    const listeners = new Set();

    function probe() {
      return new Promise((resolve) => {
        let image;
        let timer;
        let done = false;
        const finish = (ok) => {
          if (done) return;
          done = true;
          win.clearTimeout?.(timer);
          if (image) {
            image.onload = image.onerror = null;
            image.removeAttribute("src");
          }
          resolve(ok);
        };
        try {
          image = new win.Image();
          image.referrerPolicy = "no-referrer";
          image.onload = () => finish(image.naturalWidth > 0);
          image.onerror = () => finish(false);
          timer = win.setTimeout(() => finish(false), 2500);
          image.src = primary + "/favicon.ico?mwi_net=" + Date.now();
        } catch {
          finish(false);
        }
      });
    }

    function resolve() {
      if (custom || Date.now() < expires) return Promise.resolve(selected);
      if (pending) return pending;
      pending = probe().then((ok) => {
        selected = ok ? primary : backup;
        expires = Date.now() + (ok ? 60000 : 15000);
        pending = null;
        for (const listener of listeners) {
          try {
            listener(selected);
          } catch {
            /* A removed sidebar must not block navigation. */
          }
        }
        return selected;
      });
      return pending;
    }

    function watch(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    }

    return {
      resolve,
      watch,
      current: () => selected,
      isFresh: () => custom || Date.now() < expires,
      invalidate: () => {
        expires = 0;
      }
    };
  }
  const network = createPlannerNetwork(window);
  let plannerUrl = network.current() + "/";
  network.watch((origin) => {
    plannerUrl = origin + "/";
    for (const link of document.querySelectorAll("a[" + linkAttribute + "]")) {
      try {
        const target = new URL(link.href);
        if (!["https://layu.love", "https://layu.shapez.ltd"].includes(target.origin)) continue;
        const next = origin + target.pathname + target.search + target.hash;
        if (link.href !== next) link.href = next;
      } catch {
        // Ignore malformed hrefs.
      }
    }
  });

  function readLocale() {
    let savedLocale;
    try {
      savedLocale = window.localStorage.getItem("i18nextLng");
    } catch {
      // The browser may block access to local storage.
    }
    return savedLocale || window.navigator?.language || document.documentElement?.lang || "en";
  }

  function isDesktopClient() {
    return (
      /\b(?:Electron|Valve Steam)\b/i.test(window.navigator?.userAgent || "") ||
      Boolean(window.process?.versions?.electron)
    );
  }

  function copyTextSync(text) {
    try {
      if (typeof GM_setClipboard === "function") {
        GM_setClipboard(text, "text");
        return true;
      }
    } catch {
      // Fall through to DOM and Clipboard API fallbacks.
    }
    let copied = false;
    const prevActive = document.activeElement;
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.setAttribute("readonly", "");
      ta.style.cssText = "position:fixed;top:-9999px;left:-9999px;opacity:0";
      (document.body || document.documentElement)?.appendChild(ta);
      try {
        ta.focus({ preventScroll: true });
      } catch {
        ta.focus();
      }
      ta.select();
      copied = Boolean(document.execCommand?.("copy"));
      ta.remove();
    } catch {
      // Fall through to Clipboard API fallback.
    } finally {
      try {
        if (prevActive && prevActive.isConnected !== false && typeof prevActive.focus === "function") {
          prevActive.focus({ preventScroll: true });
        }
      } catch {
        // Ignore focus restoration errors.
      }
    }
    if (!copied) {
      try {
        if (typeof window.navigator?.clipboard?.writeText === "function") {
          window.navigator.clipboard.writeText(text).catch(() => {});
          return true;
        }
      } catch {
        // Ignore clipboard errors.
      }
    }
    return copied;
  }

  function copySnapshotForExternalBrowser() {
    try {
      const snap = globalThis.MwiPlannerCaptureSnapshotSync?.();
      if (!snap || !(Number(snap.characterId) > 0) || !snap.name) return false;
      return copyTextSync(JSON.stringify(snap));
    } catch {
      return false;
    }
  }

  function flashCopiedHint(link) {
    if (!link) return;
    const locale = readLocale();
    const hint = /^zh-(?:tw|hk|mo|hant)(?:-|$)/i.test(locale)
      ? "已複製，去瀏覽器貼上"
      : /^zh(?:-|$)/i.test(locale)
        ? "已复制，去浏览器粘贴"
        : "Copied, paste in browser";
    const original = link.dataset?.layuOrigText || link.textContent;
    if (link.dataset) link.dataset.layuOrigText = original;
    link.textContent = `${original} (${hint})`;
    window.clearTimeout(Number(link.dataset?.layuHintTimer || 0));
    const timer = window.setTimeout(() => {
      if (link.textContent.includes(hint)) link.textContent = link.dataset?.layuOrigText || original;
      if (link.dataset) delete link.dataset.layuHintTimer;
    }, 4500);
    if (link.dataset) link.dataset.layuHintTimer = String(timer);
  }

  function prepareClipboardFallback(link, route) {
    const copied = copySnapshotForExternalBrowser();
    if (copied && link) {
      link.href = `${plannerUrl}?mwi_entry=${route}&mwi_clip=1#${route}`;
      flashCopiedHint(link);
      window.clearTimeout(Number(link.dataset?.layuClipTimer || 0));
      const clipTimer = window.setTimeout(() => {
        if (link.dataset) delete link.dataset.layuClipTimer;
        if (link.href.includes("mwi_clip=1")) {
          try {
            const target = new URL(link.href);
            target.searchParams.delete("mwi_clip");
            link.href = target.href;
          } catch {
            // Ignore malformed hrefs.
          }
        }
      }, 5000);
      if (link.dataset) link.dataset.layuClipTimer = String(clipTimer);
    }
    return copied;
  }

  // Only a random rendezvous ID appears in the address. The new tab cannot navigate the game tab.
  function openPlanner(route, kind, readPayload) {
    const id = window.crypto.randomUUID();
    let target;
    const tab = window.open("about:blank", "_blank");
    if (!tab) return false;
    tab.opener = null;
    const payload = Promise.resolve()
      .then(readPayload)
      .catch(() => null);
    function stop() {
      window.clearInterval(timer);
      window.removeEventListener("message", ready);
    }
    async function ready(event) {
      if (
        !target ||
        event.origin !== target.origin ||
        event.source !== tab ||
        event.data?.type !== "mwi-planner-ready" ||
        event.data.id !== id
      )
        return;
      stop();
      const data = await payload;
      if (data && !tab.closed) {
        try {
          tab.postMessage({ type: "mwi-planner-delivery", id, kind, payload: data }, target.origin);
        } catch {
          // Ignore closed or unreachable target tab.
        }
      }
    }
    const deadline = Date.now() + 60000;
    const timer = window.setInterval(() => {
      if (tab.closed || Date.now() > deadline) return stop();
      if (target) {
        try {
          tab.postMessage({ type: "mwi-planner-offer", id }, target.origin);
        } catch {
          stop();
        }
      }
    }, 300);
    window.addEventListener("message", ready);
    network
      .resolve()
      .then((origin) => {
        if (tab.closed) return stop();
        target = new URL(origin);
        target.hash = route;
        if (kind === "bundle") target.searchParams.set("mwi_entry", route);
        target.searchParams.set("handoff", id);
        tab.location.replace(target.href);
      })
      .catch(() => stop());
    return true;
  }

  // Each isolated userscript world can launch its own room, even when another owns the sidebar.
  globalThis.MwiPlannerOpenLabyrinthRoom = (room) => openPlanner("simulator", "room", () => room);

  globalThis.MwiPlannerOpenRoomInOptimizer = (room) => openPlanner("labyrinth", "room", () => room);

  async function captureBundle() {
    const bundle = { schema: "mwi-planner-sync-v2", snapshots: [], teammates: [] };
    try {
      const capture = globalThis.MwiPlannerCaptureForLink;
      if (capture) return await capture();
    } catch {
      /* A game in transition may still have a cached snapshot on the planner side. */
    }
    return bundle;
  }

  function start() {
    const root = document.documentElement;
    // The DOM is shared even when the userscript manager gives each script its own sandbox.
    const clickOwner = "data-layu-planner-sidebar-handoff";
    const fallbackOwner = "data-layu-planner-sidebar-clip-fallback";
    if (!root.hasAttribute(fallbackOwner)) {
      root.setAttribute(fallbackOwner, "");
      const ownsHandoff = !root.hasAttribute(clickOwner);
      if (ownsHandoff) root.setAttribute(clickOwner, "");
      network.resolve();
      window.addEventListener("online", () => {
        network.invalidate();
        network.resolve();
      });
      window.addEventListener("focus", () => network.resolve());
      const followNativeLink = (event, link) => {
        if (network.isFresh()) return;
        event.preventDefault();
        network.resolve().then((origin) => {
          try {
            const target = new URL(link.href);
            link.href = origin + target.pathname + target.search + target.hash;
          } catch {
            // Keep existing href if malformed.
          }
          link.click();
        });
      };
      const onLinkClick = (event) => {
        if (!event.isTrusted || event.defaultPrevented || event.button !== (event.type === "auxclick" ? 1 : 0)) return;
        const link = event.target.closest?.(`a[${linkAttribute}]`);
        const route = link?.getAttribute(linkAttribute);
        if (!["labyrinth", "simulator"].includes(route)) return;
        if (isDesktopClient()) {
          if (event.type === "click") {
            prepareClipboardFallback(link, route);
            event.stopImmediatePropagation?.();
          }
          followNativeLink(event, link);
          return;
        }
        if (!ownsHandoff) return;
        if (openPlanner(route, "bundle", captureBundle)) {
          event.preventDefault();
        } else if (event.type === "click") {
          prepareClipboardFallback(link, route);
          followNativeLink(event, link);
        }
      };
      document.addEventListener("click", onLinkClick, true);
      document.addEventListener("auxclick", onLinkClick, true);
    }
    if (root.hasAttribute(ownerAttribute)) {
      if (!root.hasAttribute("data-layu-planner-sidebar-arrival")) {
        root.setAttribute("data-layu-planner-sidebar-arrival", "");
        const linkSel = "a[" + linkAttribute + "]";
        let upgradeQueued = false;
        const upgrade = () => {
          upgradeQueued = false;
          for (const link of root.querySelectorAll(linkSel)) {
            const route = link.getAttribute(linkAttribute);
            if (!["labyrinth", "simulator"].includes(route)) continue;
            if (link.href.includes("mwi_clip=1")) continue;
            const next = plannerUrl + "?mwi_entry=" + route + "#" + route;
            if (link.href !== next) link.href = next;
          }
        };
        const scheduleUpgrade = () => {
          if (upgradeQueued) return;
          upgradeQueued = true;
          if (typeof window.requestAnimationFrame === "function") {
            window.requestAnimationFrame(upgrade);
          } else {
            Promise.resolve().then(upgrade);
          }
        };
        const hasPlannerLink = (nodes) => {
          if (!nodes || !nodes.length) return false;
          for (let i = 0; i < nodes.length; i++) {
            const node = nodes[i];
            if (node?.nodeType === 1 && (node.matches?.(linkSel) || node.querySelector?.(linkSel))) {
              return true;
            }
          }
          return false;
        };
        new MutationObserver((records) => {
          for (let i = 0; i < records.length; i++) {
            if (hasPlannerLink(records[i].addedNodes) || hasPlannerLink(records[i].removedNodes)) {
              scheduleUpgrade();
              return;
            }
          }
        }).observe(root, { childList: true, subtree: true });
        upgrade();
      }
      return;
    }
    root.setAttribute("data-layu-planner-sidebar-arrival", "");
    root.setAttribute(ownerAttribute, "");

    let sidebar;
    const entries = ["labyrinth", "simulator"].map((route) => {
      const link = document.createElement("a");
      link.setAttribute(linkAttribute, route);
      link.href = `${plannerUrl}?mwi_entry=${route}#${route}`;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.style.cssText = "color:#ffadc9;text-decoration:none;overflow-wrap:anywhere";
      return link;
    });
    const [labyrinth, simulator] = entries;

    let lastLocale = "";
    function localize() {
      const locale = readLocale();
      if (locale === lastLocale) return;
      lastLocale = locale;
      const [hint, ...names] = /^zh-(?:tw|hk|mo|hant)(?:-|$)/i.test(locale)
        ? ["在新分頁開啟", "迷宮配裝優化 LAYU", "超級戰鬥模擬器 LAYU"]
        : /^zh(?:-|$)/i.test(locale)
          ? ["在新标签页打开", "迷宫配装优化 LAYU", "超级战斗模拟器 LAYU"]
          : ["opens in a new tab", "Labyrinth Gear Optimizer LAYU", "Super Combat Simulator LAYU"];
      entries.forEach((link, index) => {
        const name = names[index];
        if (link.dataset) link.dataset.layuOrigText = name;
        if (!link.dataset?.layuHintTimer && link.textContent !== name) {
          link.textContent = name;
        }
        const ariaLabel = `${name} (${hint})`;
        if (link.getAttribute?.("aria-label") !== ariaLabel) {
          link.setAttribute("aria-label", ariaLabel);
        }
      });
    }

    const isOwnEntry = (node) => {
      const el = node?.nodeType === 1 ? node : node?.parentElement;
      return Boolean(el && entries.some((entry) => entry === el || entry.contains?.(el)));
    };
    const localeObserver = new MutationObserver((records) => {
      if (records.every((record) => isOwnEntry(record.target))) return;
      localize();
    });

    let observingRoot = false;
    const sidebarObserver = new MutationObserver((records) => {
      if (!sidebar?.isConnected || records.some((record) => record.target === sidebar)) mount();
    });

    function watchSidebar() {
      if (sidebar?.isConnected) {
        if (observingRoot) {
          sidebarObserver.disconnect();
          observingRoot = false;
        } else {
          sidebarObserver.disconnect();
        }
        sidebarObserver.observe(sidebar, { childList: true });
        for (let ancestor = sidebar.parentElement; ancestor; ancestor = ancestor.parentElement) {
          sidebarObserver.observe(ancestor, { childList: true });
        }
      } else if (!observingRoot) {
        sidebarObserver.disconnect();
        sidebarObserver.observe(root, { childList: true, subtree: true });
        observingRoot = true;
      }
    }

    function mount() {
      const nextSidebar = sidebar?.isConnected ? sidebar : document.querySelector(sidebarSelector);
      if (nextSidebar !== sidebar) {
        localeObserver.disconnect();
        if (nextSidebar) localeObserver.observe(nextSidebar, { characterData: true, childList: true, subtree: true });
        sidebar = nextSidebar;
        watchSidebar();
      }
      if (!sidebar) return;

      for (const row of sidebar.children) {
        if (row.hasAttribute(linkAttribute)) continue;
        const rowClass = [...row.classList].find((name) => name.startsWith(rowPrefix));
        if (!rowClass) continue;

        localize();
        for (const link of entries) {
          if (link.className !== rowClass) link.className = rowClass;
        }
        // Third-party tools may prepend their own rows after this module starts.
        if (sidebar.firstElementChild !== labyrinth) sidebar.prepend(labyrinth);
        if (labyrinth.nextElementSibling !== simulator) labyrinth.after(simulator);
        return;
      }
    }

    watchSidebar();
    mount();
  }

  if (document.documentElement) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();
