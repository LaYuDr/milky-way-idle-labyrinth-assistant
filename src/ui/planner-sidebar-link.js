// Keep this module identical across the assistants so each script can run independently.
(function () {
  "use strict";

  if (
    typeof window === "undefined" ||
    window.top !== window.self ||
    !/^(?:(?:www|test)\.)?milkywayidle(?:cn)?\.com$/i.test(window.location?.hostname ?? "")
  )
    return;

  const ownerAttribute = "data-layu-planner-sidebar-owner";
  const linkAttribute = "data-layu-planner-sidebar-link";
  const sidebarSelector = '[class*="NavigationBar_minorNavigationLinks__"]';
  const rowPrefix = "NavigationBar_minorNavigationLink__";
  const plannerUrl = "https://layu.love/";

  function start() {
    const root = document.documentElement;
    // The DOM is shared even when the userscript manager gives each script its own sandbox.
    if (root.hasAttribute(ownerAttribute)) return;
    root.setAttribute(ownerAttribute, "");

    let sidebar;
    const entries = ["labyrinth", "simulator"].map((route) => {
      const link = document.createElement("a");
      link.setAttribute(linkAttribute, route);
      link.href = `${plannerUrl}#${route}`;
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
