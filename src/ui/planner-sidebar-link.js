// Keep this module identical across the assistants so each script can run independently.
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
  const plannerUrl = "https://layu.love/";

  // Only a random rendezvous ID appears in the address. The new tab cannot navigate the game tab.
  function openPlanner(route, kind, readPayload) {
    const id = window.crypto.randomUUID();
    const target = new URL(plannerUrl);
    target.hash = route;
    if (kind === "bundle") target.searchParams.set("mwi_entry", route);
    target.searchParams.set("handoff", id);
    const tab = window.open("about:blank", "_blank");
    if (!tab) return false;
    tab.opener = null;
    const payload = readPayload();
    function stop() {
      window.clearInterval(timer);
      window.removeEventListener("message", ready);
    }
    async function ready(event) {
      if (
        event.origin !== target.origin ||
        event.source !== tab ||
        event.data?.type !== "mwi-planner-ready" ||
        event.data.id !== id
      )
        return;
      stop();
      tab.postMessage({ type: "mwi-planner-delivery", id, kind, payload: await payload }, target.origin);
    }
    const deadline = Date.now() + 60000;
    const timer = window.setInterval(() => {
      if (tab.closed || Date.now() > deadline) return stop();
      tab.postMessage({ type: "mwi-planner-offer", id }, target.origin);
    }, 300);
    window.addEventListener("message", ready);
    tab.location.replace(target.href);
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
    if (!root.hasAttribute(clickOwner)) {
      root.setAttribute(clickOwner, "");
      const onLinkClick = (event) => {
        if (!event.isTrusted || event.defaultPrevented || event.button !== (event.type === "auxclick" ? 1 : 0)) return;
        const route = event.target.closest?.(`a[${linkAttribute}]`)?.getAttribute(linkAttribute);
        if (!["labyrinth", "simulator"].includes(route)) return;
        if (openPlanner(route, "bundle", captureBundle)) event.preventDefault();
      };
      document.addEventListener("click", onLinkClick, true);
      document.addEventListener("auxclick", onLinkClick, true);
    }
    if (root.hasAttribute(ownerAttribute)) {
      if (!root.hasAttribute("data-layu-planner-sidebar-arrival")) {
        root.setAttribute("data-layu-planner-sidebar-arrival", "");
        const upgrade = () => {
          for (const link of root.querySelectorAll("a[" + linkAttribute + "]")) {
            const route = link.getAttribute(linkAttribute);
            if (["labyrinth", "simulator"].includes(route))
              link.href = plannerUrl + "?mwi_entry=" + route + "#" + route;
          }
        };
        new MutationObserver(upgrade).observe(root, { childList: true, subtree: true });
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

    function localize() {
      let savedLocale;
      try {
        savedLocale = window.localStorage.getItem("i18nextLng");
      } catch {
        // The browser may block access to local storage.
      }
      const locale = savedLocale || window.navigator.language || root.lang || "en";
      const [hint, ...names] = /^zh-(?:tw|hk|mo|hant)(?:-|$)/i.test(locale)
        ? ["在新分頁開啟", "迷宮配裝優化 LAYU", "超級戰鬥模擬器 LAYU"]
        : /^zh(?:-|$)/i.test(locale)
          ? ["在新标签页打开", "迷宫配装优化 LAYU", "超级战斗模拟器 LAYU"]
          : ["opens in a new tab", "Labyrinth Gear Optimizer LAYU", "Super Combat Simulator LAYU"];
      entries.forEach((link, index) => {
        const name = names[index];
        if (link.textContent === name) return;
        link.textContent = name;
        link.setAttribute("aria-label", `${name} (${hint})`);
      });
    }

    const localeObserver = new MutationObserver(localize);

    function mount() {
      const nextSidebar = sidebar?.isConnected ? sidebar : document.querySelector(sidebarSelector);
      if (nextSidebar !== sidebar) {
        localeObserver.disconnect();
        if (nextSidebar) localeObserver.observe(nextSidebar, { characterData: true, childList: true, subtree: true });
        sidebar = nextSidebar;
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

    const sidebarObserver = new MutationObserver((records) => {
      if (!sidebar?.isConnected || records.some((record) => record.target === sidebar)) mount();
    });
    sidebarObserver.observe(root, { childList: true, subtree: true });
    mount();
  }

  if (document.documentElement) start();
  else document.addEventListener("DOMContentLoaded", start, { once: true });
})();
