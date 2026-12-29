// 配套工具提示条与浮窗对话框（纯 ESM）：
// - 复用 src/features/external-bridge.js 的统一主备域探活与设置读写，删除零调用旧函数与重复 2500ms 探活；
// - 复用 src/ui/floating-window.js 统一拖拽浮窗，不再在各处维护自定义弹出层定位。

import {
  LOADOUT_ASSISTANT_TOOL,
  PLANNER_PRIMARY_ORIGIN,
  evaluateCompanionAutomationContext,
  formatCompanionAutomationCopy,
  loadCompanionPrefs,
  probeGreasyForkReachable,
  resolveCompanionUrl,
  resolveLoadoutToolLink,
  saveCompanionPrefs,
  validateCompanionUrl
} from "../features/external-bridge.js";
import { createFloatingWindow } from "./floating-window.js";
import { ensureThemeStyle } from "./theme.js";

const DIALOG_ID = "mwi-labyrinth-companion-dialog";
const DIALOG_CLASS = "mwi-lab-companion-popover";

function createRawStorageAdapter(storage, win) {
  return {
    getItem(key) {
      try {
        if (typeof storage?.rawGet === "function") return storage.rawGet(key);
        if (typeof storage?.getItem === "function") return storage.getItem(key);
        return win?.localStorage?.getItem?.(key) ?? null;
      } catch {
        return null;
      }
    },
    setItem(key, value) {
      try {
        if (typeof storage?.rawSet === "function") {
          storage.rawSet(key, value);
          return;
        }
        if (typeof storage?.setItem === "function") {
          storage.setItem(key, value);
          return;
        }
        win?.localStorage?.setItem?.(key, value);
      } catch {
        /* 浏览器存储受限时忽略 */
      }
    }
  };
}

function setExternalLinkAttributes(anchor, href) {
  anchor.href = href || "#";
  anchor.target = "_blank";
  anchor.rel = "noopener noreferrer external";
}

export function createCompanionTools({
  doc = globalThis.document,
  win = globalThis.window || globalThis,
  externalBridge = null,
  storage = null
} = {}) {
  const rawStorage = createRawStorageAdapter(storage, win);
  const hostNetwork = externalBridge?.hostNetwork || null;
  const loadoutTool = externalBridge?.LOADOUT_ASSISTANT_TOOL || LOADOUT_ASSISTANT_TOOL;
  const resolveUrlFn = externalBridge?.resolveCompanionUrl || resolveCompanionUrl;
  const loadPrefsFn = externalBridge?.loadCompanionPrefs || loadCompanionPrefs;
  const savePrefsFn = externalBridge?.saveCompanionPrefs || saveCompanionPrefs;
  const validateUrlFn = externalBridge?.validateCompanionUrl || validateCompanionUrl;
  const resolveLoadoutLinkFn = externalBridge?.resolveLoadoutToolLink || resolveLoadoutToolLink;
  const probeGreasyForkFn = externalBridge?.probeGreasyForkReachable || probeGreasyForkReachable;
  const evaluateContextFn = externalBridge?.evaluateCompanionAutomationContext || evaluateCompanionAutomationContext;
  const formatCopyFn = externalBridge?.formatCompanionAutomationCopy || formatCompanionAutomationCopy;

  let destroyed = false;
  let bannerState = null;
  let dialogState = null;
  let loadoutProbeState = "pending";
  let probeInFlight = false;
  const listeners = new Set();

  function getActivePlannerUrl() {
    return resolveUrlFn({ storage: rawStorage, hostNetwork, hash: "#labyrinth" });
  }

  function notifyPrefsChanged() {
    for (const fn of [...listeners]) {
      try {
        fn();
      } catch {
        /* 隔离订阅异常 */
      }
    }
  }

  const unwatchNetwork = hostNetwork?.watch?.(() => {
    if (!destroyed) notifyPrefsChanged();
  });

  // ---------- 自动化页配套工具横幅与内联入口 ----------

  function createBannerElements() {
    const inlineLink = doc.createElement("a");
    inlineLink.className = "mwi-labyrinth-calc-companion-inline";
    inlineLink.textContent = "配装规划 ↗";
    inlineLink.title = "打开「规划助手」网页版，优化迷宫 10 怪配装与预算";
    inlineLink.hidden = true;

    const banner = doc.createElement("div");
    banner.className = "mwi-labyrinth-calc-companion-bar";
    banner.setAttribute("role", "note");
    banner.hidden = true;

    const copyNode = doc.createElement("span");
    copyNode.className = "mwi-labyrinth-calc-companion-text";

    const actions = doc.createElement("span");
    actions.className = "mwi-labyrinth-calc-companion-actions";

    const openLink = doc.createElement("a");
    openLink.className = "mwi-labyrinth-calc-companion-link";
    openLink.textContent = "打开规划助手 ↗";

    const dismissButton = doc.createElement("button");
    dismissButton.type = "button";
    dismissButton.className = "mwi-labyrinth-calc-companion-dismiss";
    dismissButton.textContent = "不再提示";

    actions.append(openLink, dismissButton);
    banner.append(copyNode, actions);

    const state = {
      banner,
      inlineLink,
      copyNode,
      openLink,
      dismissButton,
      lastCopy: "",
      lastSig: "",
      lastUrl: "",
      lastOptions: {}
    };

    const syncBanner = (nextOptions = null) => {
      if (destroyed) return;
      if (nextOptions && typeof nextOptions === "object") {
        state.lastOptions = nextOptions;
      }
      const prefs = loadPrefsFn(rawStorage);
      const url = externalBridge?.resolveCompanionUrl
        ? resolveUrlFn({ storage: rawStorage, hostNetwork, hash: "#labyrinth" })
        : prefs.customUrl || `${hostNetwork?.current?.() || PLANNER_PRIMARY_ORIGIN}/#labyrinth`;

      if (!url) {
        if (state.lastSig === "empty") return;
        state.lastSig = "empty";
        if (!banner.hidden) banner.hidden = true;
        if (!inlineLink.hidden) inlineLink.hidden = true;
        return;
      }

      if (prefs.bannerDismissed) {
        const sig = `dismissed|${url}`;
        if (state.lastSig === sig) return;
        state.lastSig = sig;
        if (state.lastUrl !== url) {
          state.lastUrl = url;
          setExternalLinkAttributes(openLink, url);
          setExternalLinkAttributes(inlineLink, url);
        }
        if (!banner.hidden) banner.hidden = true;
        if (inlineLink.hidden) inlineLink.hidden = false;
        return;
      }

      const opts = state.lastOptions || {};
      if (!opts.isRunning || !state.lastCopy) {
        const evaluation = evaluateContextFn(opts.evaluationContext || opts);
        state.lastCopy = formatCopyFn(evaluation);
      }
      const sig = `shown|${url}|${state.lastCopy}`;
      if (state.lastSig === sig) return;
      state.lastSig = sig;
      if (state.lastUrl !== url) {
        state.lastUrl = url;
        setExternalLinkAttributes(openLink, url);
        setExternalLinkAttributes(inlineLink, url);
      }
      if (!inlineLink.hidden) inlineLink.hidden = true;
      if (banner.hidden) banner.hidden = false;
      if (copyNode.textContent !== state.lastCopy) {
        copyNode.textContent = state.lastCopy;
      }
    };

    const onDismiss = (event) => {
      event?.preventDefault();
      event?.stopPropagation();
      savePrefsFn({ bannerDismissed: true }, rawStorage);
      notifyPrefsChanged();
    };
    dismissButton.addEventListener("click", onDismiss);
    listeners.add(syncBanner);

    state.sync = syncBanner;
    state.cleanup = () => {
      listeners.delete(syncBanner);
      dismissButton.removeEventListener("click", onDismiss);
      inlineLink.remove();
      banner.remove();
    };
    return state;
  }

  function ensureBanner(containerOrOptions, maybeOptions = {}) {
    if (destroyed || !doc) return null;
    ensureThemeStyle(doc);

    let container = containerOrOptions;
    let options = maybeOptions;
    if (
      containerOrOptions &&
      typeof containerOrOptions === "object" &&
      containerOrOptions.nodeType !== 1 &&
      "container" in containerOrOptions
    ) {
      container = containerOrOptions.container;
      options = containerOrOptions;
    }

    if (!bannerState) {
      bannerState = createBannerElements();
    }
    if (container && bannerState.banner.parentElement !== container) {
      container.append(bannerState.banner);
    }
    if (options?.inlineHost && bannerState.inlineLink.parentElement !== options.inlineHost) {
      options.inlineHost.append(bannerState.inlineLink);
    }
    bannerState.sync(options);
    return {
      banner: bannerState.banner,
      inlineLink: bannerState.inlineLink,
      sync: bannerState.sync
    };
  }

  // ---------- 配套工具独立浮窗对话框（基于 createFloatingWindow） ----------

  function ensureDialog() {
    if (dialogState || destroyed || !doc) return dialogState;
    ensureThemeStyle(doc);

    const floating = createFloatingWindow({
      id: DIALOG_ID,
      className: DIALOG_CLASS,
      title: "配套工具",
      storage,
      positionStorageKey: null,
      doc,
      win,
      onClose: () => {
        if (dialogState) {
          dialogState.configBox.hidden = true;
          dialogState.clearError();
        }
      }
    });

    const bodyWrap = doc.createElement("div");
    bodyWrap.className = "mwi-lab-companion-popover-body";

    const item = doc.createElement("div");
    item.className = "mwi-lab-companion-item";

    const name = doc.createElement("div");
    name.className = "mwi-lab-companion-name";
    name.textContent = "规划助手（网页版）";

    const desc = doc.createElement("p");
    desc.className = "mwi-lab-companion-desc";
    desc.textContent = "自动计算迷宫 10 怪配装与预算优化，配好后回到「自动化」页验证跳过等级。";

    const row = doc.createElement("div");
    row.className = "mwi-lab-companion-row";

    const openLink = doc.createElement("a");
    openLink.className = "mwi-lab-companion-open";
    openLink.textContent = "打开规划助手 ↗";

    const configToggle = doc.createElement("button");
    configToggle.type = "button";
    configToggle.className = "mwi-lab-companion-config-toggle";
    configToggle.textContent = "设置地址";

    row.append(openLink, configToggle);

    const configBox = doc.createElement("div");
    configBox.className = "mwi-lab-companion-config";
    configBox.hidden = true;

    const urlInput = doc.createElement("input");
    urlInput.type = "url";
    urlInput.className = "mwi-lab-companion-url";
    urlInput.placeholder = `${PLANNER_PRIMARY_ORIGIN}/#labyrinth`;
    urlInput.setAttribute("aria-label", "自定义规划助手网址");

    const configActions = doc.createElement("div");
    configActions.className = "mwi-lab-companion-config-actions";

    const saveBtn = doc.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "mwi-lab-companion-action";
    saveBtn.dataset.companionAction = "save";
    saveBtn.textContent = "保存";

    const resetBtn = doc.createElement("button");
    resetBtn.type = "button";
    resetBtn.className = "mwi-lab-companion-action";
    resetBtn.dataset.companionAction = "reset";
    resetBtn.textContent = "恢复默认";

    configActions.append(saveBtn, resetBtn);

    const errorNode = doc.createElement("p");
    errorNode.className = "mwi-lab-companion-config-error";
    errorNode.setAttribute("role", "alert");
    errorNode.hidden = true;

    configBox.append(urlInput, configActions, errorNode);
    item.append(name, desc, row, configBox);

    const foot = doc.createElement("div");
    foot.className = "mwi-lab-companion-foot";
    let subLink = null;
    const initialLoadout = resolveLoadoutLinkFn(loadoutTool, { probeState: loadoutProbeState });
    if (initialLoadout.href) {
      subLink = doc.createElement("a");
      subLink.className = "mwi-lab-companion-sublink";
      setExternalLinkAttributes(subLink, initialLoadout.href);
      subLink.textContent = initialLoadout.text;
      subLink.title = initialLoadout.title;
      subLink.dataset.source = initialLoadout.source;
      foot.append("建议搭配：", subLink, "（导入子方案/虚拟配装，高亮指引手动切装）");
    } else {
      foot.textContent = "建议搭配：配装助手（导入子方案/虚拟配装，高亮指引手动切装）";
    }

    bodyWrap.append(item, foot);
    floating.body.append(bodyWrap);

    function applyLoadoutLink() {
      if (!subLink) return;
      const resolved = resolveLoadoutLinkFn(loadoutTool, { probeState: loadoutProbeState });
      if (!resolved.href) return;
      setExternalLinkAttributes(subLink, resolved.href);
      subLink.textContent = resolved.text;
      subLink.title = resolved.title;
      subLink.dataset.source = resolved.source;
    }

    function clearError() {
      errorNode.textContent = "";
      errorNode.hidden = true;
      urlInput.removeAttribute("aria-invalid");
    }

    function syncDialog() {
      if (destroyed) return;
      const url = getActivePlannerUrl();
      setExternalLinkAttributes(openLink, url);
      const prefs = loadPrefsFn(rawStorage);
      resetBtn.hidden = !prefs.customUrl;
      if (doc.activeElement !== urlInput) {
        urlInput.value = prefs.customUrl || "";
      }
      applyLoadoutLink();
    }

    const onConfigToggle = (event) => {
      event?.preventDefault();
      event?.stopPropagation();
      configBox.hidden = !configBox.hidden;
      clearError();
      if (!configBox.hidden) {
        const prefs = loadPrefsFn(rawStorage);
        urlInput.value = prefs.customUrl || "";
        resetBtn.hidden = !prefs.customUrl;
        urlInput.focus();
      }
    };

    const onSave = (event) => {
      event?.preventDefault();
      event?.stopPropagation();
      const raw = urlInput.value.trim();
      if (!raw) {
        savePrefsFn({ customUrl: "" }, rawStorage);
        configBox.hidden = true;
        clearError();
        notifyPrefsChanged();
        return;
      }
      const valid = validateUrlFn(raw, { allowLocalhost: true });
      if (!valid) {
        errorNode.textContent = "请输入有效的 https:// 或本机 http://localhost 地址";
        errorNode.hidden = false;
        urlInput.setAttribute("aria-invalid", "true");
        return;
      }
      const { ok } = savePrefsFn({ customUrl: valid }, rawStorage);
      if (!ok) {
        errorNode.textContent = "地址未能保存到浏览器存储，请检查存储权限。";
        errorNode.hidden = false;
        return;
      }
      configBox.hidden = true;
      clearError();
      notifyPrefsChanged();
    };

    const onReset = (event) => {
      event?.preventDefault();
      event?.stopPropagation();
      savePrefsFn({ customUrl: "" }, rawStorage);
      urlInput.value = "";
      configBox.hidden = true;
      clearError();
      notifyPrefsChanged();
    };

    const onKeydown = (event) => {
      if (event.key === "Enter") {
        event.preventDefault();
        onSave(event);
      }
    };

    configToggle.addEventListener("click", onConfigToggle);
    saveBtn.addEventListener("click", onSave);
    resetBtn.addEventListener("click", onReset);
    urlInput.addEventListener("keydown", onKeydown);
    listeners.add(syncDialog);

    dialogState = {
      floating,
      configBox,
      clearError,
      syncDialog,
      applyLoadoutLink,
      cleanup() {
        listeners.delete(syncDialog);
        configToggle.removeEventListener("click", onConfigToggle);
        saveBtn.removeEventListener("click", onSave);
        resetBtn.removeEventListener("click", onReset);
        urlInput.removeEventListener("keydown", onKeydown);
        floating.destroy();
      }
    };
    syncDialog();
    return dialogState;
  }

  function triggerLoadoutProbe() {
    if (destroyed || probeInFlight || loadoutProbeState !== "pending") return;
    if (!validateUrlFn(loadoutTool?.homepageUrl, { allowLocalhost: false })) return;
    probeInFlight = true;
    Promise.resolve(
      probeGreasyForkFn({
        sessionStorage: win?.sessionStorage
      })
    )
      .then((reachable) => {
        probeInFlight = false;
        if (destroyed) return;
        loadoutProbeState = reachable ? "reachable" : "unreachable";
        dialogState?.applyLoadoutLink?.();
      })
      .catch(() => {
        probeInFlight = false;
      });
  }

  function openDialog() {
    if (destroyed || !doc) return;
    const dialog = ensureDialog();
    if (!dialog) return;
    hostNetwork?.resolve?.();
    dialog.syncDialog();
    dialog.floating.show();
    triggerLoadoutProbe();
  }

  function closeDialog() {
    if (!dialogState) return;
    dialogState.configBox.hidden = true;
    dialogState.clearError();
    dialogState.floating.hide();
  }

  function destroy() {
    if (destroyed) return;
    destroyed = true;
    unwatchNetwork?.();
    bannerState?.cleanup?.();
    bannerState = null;
    dialogState?.cleanup?.();
    dialogState = null;
    listeners.clear();
  }

  return Object.freeze({
    ensureBanner,
    openDialog,
    closeDialog,
    destroy
  });
}
