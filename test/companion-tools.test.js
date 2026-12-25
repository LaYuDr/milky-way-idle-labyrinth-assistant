const test = require("node:test");
const assert = require("node:assert/strict");
const { STORAGE_KEYS } = require("../src/core/config.js");
const {
  PLANNER_PRIMARY_ORIGIN,
  PLANNER_BACKUP_ORIGIN,
  LOADOUT_ASSISTANT_TOOL,
  LOADOUT_TITLE_PROXY,
  LOADOUT_TITLE_GREASYFORK,
  GREASYFORK_PROBE_TTL_MS,
  validateCompanionUrl,
  loadCompanionPrefs,
  saveCompanionPrefs,
  resolveCompanionUrl,
  resolveLoadoutToolLink,
  probeGreasyForkReachable,
  evaluateCompanionAutomationContext,
  formatCompanionAutomationCopy
} = require("../src/features/external-bridge.js");
const { createCompanionTools } = require("../src/ui/companion-tools.js");

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return map.has(key) ? map.get(key) : null;
    },
    setItem(key, value) {
      map.set(key, String(value));
    },
    removeItem(key) {
      map.delete(key);
    },
    dump() {
      return Object.fromEntries(map.entries());
    }
  };
}

const COMBAT_MONSTERS = [
  "shadow_archer",
  "pyre_hunter",
  "frost_sniper",
  "siren",
  "salamander",
  "dryad",
  "giant_scorpion",
  "giant_mantis",
  "cyclops",
  "mimic"
];

test("外链 URL 白名单校验：放行 https 与本机 localhost，拒绝不安全协议", () => {
  assert.equal(
    validateCompanionUrl("https://planner.example.com/#labyrinth"),
    "https://planner.example.com/#labyrinth"
  );
  assert.equal(validateCompanionUrl("http://127.0.0.1:8769/#labyrinth"), "http://127.0.0.1:8769/#labyrinth");
  assert.equal(validateCompanionUrl("http://localhost:8769/"), "http://localhost:8769/");
  assert.equal(validateCompanionUrl("http://127.0.0.1:8769/", { allowLocalhost: false }), "");
  assert.equal(validateCompanionUrl("http://example.com/"), "");
  assert.equal(validateCompanionUrl("javascript:alert(1)"), "");
  assert.equal(validateCompanionUrl("data:text/html,hi"), "");
  assert.equal(validateCompanionUrl("https://user:pass@example.com/"), "");
  assert.equal(validateCompanionUrl("not-a-url"), "");
  assert.equal(validateCompanionUrl(""), "");
});

test("规划助手主备域解析与本地自定义地址覆盖", () => {
  const storage = memoryStorage();
  assert.equal(resolveCompanionUrl({ storage }), `${PLANNER_PRIMARY_ORIGIN}/#labyrinth`);

  const backupNet = { current: () => PLANNER_BACKUP_ORIGIN };
  assert.equal(resolveCompanionUrl({ storage, hostNetwork: backupNet }), `${PLANNER_BACKUP_ORIGIN}/#labyrinth`);

  saveCompanionPrefs({ customUrl: "http://127.0.0.1:8769/#labyrinth" }, storage);
  assert.equal(resolveCompanionUrl({ storage, hostNetwork: backupNet }), "http://127.0.0.1:8769/#labyrinth");

  saveCompanionPrefs({ customUrl: "" }, storage);
  assert.equal(resolveCompanionUrl({ storage }), `${PLANNER_PRIMARY_ORIGIN}/#labyrinth`);
});

test("偏好读写容错：损坏数据与存储异常不抛错", () => {
  const broken = memoryStorage({ [STORAGE_KEYS.COMPANION_HOST_PREF]: "{bad json" });
  assert.deepEqual(loadCompanionPrefs(broken), { schema: 1, bannerDismissed: false, customUrl: "" });

  const throwing = {
    getItem() {
      throw new Error("denied");
    },
    setItem() {
      throw new Error("quota");
    }
  };
  assert.deepEqual(loadCompanionPrefs(throwing), { schema: 1, bannerDismissed: false, customUrl: "" });
  const saved = saveCompanionPrefs({ bannerDismissed: true }, throwing);
  assert.equal(saved.ok, false);
  assert.equal(saved.prefs.bannerDismissed, true);
});

test("自动化页痛点场景判定：未达标优先、单一/无配装次之、正常态兜底", () => {
  const recMap = new Map([
    ["shadow_archer", { status: "error", message: "未达标" }],
    ["siren", { status: "ready", clearChance: 0.35 }],
    ["mimic", { status: "ready", clearChance: 0.92 }]
  ]);
  const missed = evaluateCompanionAutomationContext({
    showRecommend: true,
    recommendationMap: recMap
  });
  assert.equal(missed.scenario, "missed-target");
  assert.equal(missed.missedCount, 2);
  assert.match(formatCompanionAutomationCopy(missed), /2 个战斗房未达预期/);

  // 估算列出现无限耗时与低胜率同样识别为未达标
  const estMap = new Map([
    ["shadow_archer", { status: "ready", clearChance: 0.8, expectedSeconds: Infinity }],
    ["cyclops", { status: "ready", clearChance: 0.42, expectedSeconds: 200 }]
  ]);
  const estMissed = evaluateCompanionAutomationContext({
    showEstimate: true,
    estimateMap: estMap
  });
  assert.equal(estMissed.scenario, "missed-target");

  // 多数战斗房共用同一套配装
  const shared = evaluateCompanionAutomationContext({
    resolveLoadoutId: (key) => (key === "mimic" ? 2 : 1)
  });
  assert.equal(shared.scenario, "unconfigured-loadouts");
  assert.match(formatCompanionAutomationCopy(shared), /尚未分配独立配装/);

  // 配装分散且无异常时返回默认温和提示
  const normal = evaluateCompanionAutomationContext({
    resolveLoadoutId: (key) => COMBAT_MONSTERS.indexOf(key) + 1
  });
  assert.equal(normal.scenario, "default");
  assert.match(formatCompanionAutomationCopy(normal), /规划助手/);
});

test("配装助手链接解析：默认走免梯代理，支持向资源中心降级与 GreasyFork 切换", () => {
  assert.equal(
    LOADOUT_ASSISTANT_TOOL.installUrl,
    "https://js.nainai.eu.org/proxy/https://update.greasyfork.org/scripts/602254/%E9%85%8D%E8%A3%85%E5%8A%A9%E6%89%8B.user.js"
  );
  assert.equal(LOADOUT_ASSISTANT_TOOL.resourceCenterUrl, "https://js.nainai.eu.org/");
  assert.equal(LOADOUT_ASSISTANT_TOOL.homepageUrl, "https://greasyfork.org/zh-CN/scripts/602254");

  assert.deepEqual(resolveLoadoutToolLink(LOADOUT_ASSISTANT_TOOL, { probeState: "pending" }), {
    href: LOADOUT_ASSISTANT_TOOL.installUrl,
    text: "配装助手 ↗",
    title: LOADOUT_TITLE_PROXY,
    source: "proxy"
  });
  assert.deepEqual(resolveLoadoutToolLink(LOADOUT_ASSISTANT_TOOL, { probeState: "unreachable" }), {
    href: LOADOUT_ASSISTANT_TOOL.installUrl,
    text: "配装助手 ↗",
    title: LOADOUT_TITLE_PROXY,
    source: "proxy"
  });
  assert.deepEqual(resolveLoadoutToolLink(LOADOUT_ASSISTANT_TOOL, { probeState: "reachable" }), {
    href: LOADOUT_ASSISTANT_TOOL.homepageUrl,
    text: "配装助手 ↗",
    title: LOADOUT_TITLE_GREASYFORK,
    source: "greasyfork"
  });

  // 代理直装链缺失或非法时，优先回落至免梯资源中心而非 GreasyFork
  for (const badInstall of ["", "javascript:alert(1)"]) {
    assert.deepEqual(
      resolveLoadoutToolLink(
        {
          nameZh: "配装助手",
          installUrl: badInstall,
          resourceCenterUrl: "https://js.nainai.eu.org/",
          homepageUrl: "https://greasyfork.org/zh-CN/scripts/602254"
        },
        { probeState: "unreachable" }
      ),
      {
        href: "https://js.nainai.eu.org/",
        text: "配装助手 ↗",
        title: LOADOUT_TITLE_PROXY,
        source: "proxy"
      }
    );
  }
  assert.equal(
    resolveLoadoutToolLink({ nameZh: "配装助手", installUrl: "", resourceCenterUrl: "", homepageUrl: "" }).source,
    "none"
  );
});

test("GreasyFork 探测：覆盖 reachable / unreachable / 超时 / 并发去重 / 20 分钟缓存与隐私模式降级", async () => {
  // 1. reachable + sessionStorage 缓存命中 + 20 分钟过期重探
  let fakeNow = 1_000_000;
  let calls = 0;
  const session = memoryStorage();
  const reachable = await probeGreasyForkReachable({
    sessionStorage: session,
    now: () => fakeNow,
    probeFn: async ({ url, signal }) => {
      calls += 1;
      assert.equal(url, "https://greasyfork.org/favicon.ico");
      assert.ok(signal && typeof signal.aborted === "boolean");
      return { ok: true };
    }
  });
  assert.equal(reachable, true);
  assert.equal(calls, 1);

  fakeNow += GREASYFORK_PROBE_TTL_MS - 1;
  const cachedHit = await probeGreasyForkReachable({
    sessionStorage: session,
    now: () => fakeNow,
    probeFn: async () => {
      calls += 1;
      return false;
    }
  });
  assert.equal(cachedHit, true);
  assert.equal(calls, 1);

  fakeNow += 1;
  const expiredReprobe = await probeGreasyForkReachable({
    sessionStorage: session,
    now: () => fakeNow,
    probeFn: async () => {
      calls += 1;
      return { ok: false, status: 403 };
    }
  });
  assert.equal(expiredReprobe, false);
  assert.equal(calls, 2);

  // 2. 异常抛出判为 unreachable
  const errored = await probeGreasyForkReachable({
    sessionStorage: memoryStorage(),
    probeFn: async () => {
      throw new Error("network failed");
    }
  });
  assert.equal(errored, false);

  // 3. 超时自动 abort 并判为 unreachable
  let observedSignal = null;
  const timedOut = await probeGreasyForkReachable({
    sessionStorage: memoryStorage(),
    timeoutMs: 20,
    probeFn: ({ signal }) => {
      observedSignal = signal;
      return new Promise(() => {});
    }
  });
  assert.equal(timedOut, false);
  assert.equal(observedSignal?.aborted, true);

  // 4. 并发调用复用同一 Promise，只触发一次 probeFn
  const dedupSession = memoryStorage();
  let dedupCalls = 0;
  let releaseProbe;
  const gate = new Promise((resolve) => {
    releaseProbe = resolve;
  });
  const p1 = probeGreasyForkReachable({
    sessionStorage: dedupSession,
    probeFn: async () => {
      dedupCalls += 1;
      await gate;
      return true;
    }
  });
  const p2 = probeGreasyForkReachable({
    sessionStorage: dedupSession,
    probeFn: async () => {
      dedupCalls += 1;
      return false;
    }
  });
  assert.strictEqual(p1, p2);
  releaseProbe();
  assert.deepEqual(await Promise.all([p1, p2]), [true, true]);
  assert.equal(dedupCalls, 1);

  // 5. 隐私模式下 sessionStorage 抛错时降级到内存缓存，不抛异常
  let privateCalls = 0;
  const throwingSession = {
    getItem() {
      throw new Error("SecurityError");
    },
    setItem() {
      throw new Error("SecurityError");
    }
  };
  assert.equal(
    await probeGreasyForkReachable({
      sessionStorage: throwingSession,
      probeFn: async () => {
        privateCalls += 1;
        return true;
      }
    }),
    true
  );
  assert.equal(
    await probeGreasyForkReachable({
      sessionStorage: throwingSession,
      probeFn: async () => {
        privateCalls += 1;
        return false;
      }
    }),
    true
  );
  assert.equal(privateCalls, 1);

  // 6. 默认 fetch 参数使用 no-cors 探测并接受 opaque 响应
  const originalFetch = globalThis.fetch;
  const fetchCalls = [];
  globalThis.fetch = async (url, init) => {
    fetchCalls.push({ url, init });
    return { ok: false, status: 0, type: "opaque" };
  };
  try {
    const ok = await probeGreasyForkReachable({ sessionStorage: memoryStorage() });
    assert.equal(ok, true);
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, "https://greasyfork.org/favicon.ico");
    assert.equal(fetchCalls[0].init.method, "GET");
    assert.equal(fetchCalls[0].init.mode, "no-cors");
    assert.equal(fetchCalls[0].init.credentials, "omit");
    assert.equal(fetchCalls[0].init.cache, "no-store");
    assert.ok(fetchCalls[0].init.signal);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

function createFakeElement(tag) {
  const listeners = new Map();
  const attrs = new Map();
  const el = {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    className: "",
    id: "",
    type: "",
    href: "",
    target: "",
    rel: "",
    title: "",
    placeholder: "",
    value: "",
    hidden: false,
    textContent: "",
    innerHTML: "",
    dataset: {},
    style: {},
    parentElement: null,
    children: [],
    isConnected: true,
    classList: {
      add(...names) {
        el.className = [el.className, ...names].filter(Boolean).join(" ");
      }
    },
    setAttribute(name, value) {
      attrs.set(name, String(value));
    },
    getAttribute(name) {
      return attrs.has(name) ? attrs.get(name) : null;
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    append(...nodes) {
      for (const node of nodes) {
        if (node && typeof node === "object") node.parentElement = el;
        el.children.push(node);
      }
    },
    contains(target) {
      if (target === el) return true;
      return el.children.some((child) => typeof child === "object" && child?.contains?.(target));
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatch(type, event = {}) {
      const evt = { preventDefault() {}, stopPropagation() {}, target: el, ...event };
      for (const fn of [...(listeners.get(type) || [])]) fn(evt);
    },
    getBoundingClientRect() {
      return { left: 0, top: 0, width: 320, height: 220 };
    },
    focus() {},
    remove() {
      if (el.parentElement) {
        const idx = el.parentElement.children.indexOf(el);
        if (idx >= 0) el.parentElement.children.splice(idx, 1);
        el.parentElement = null;
      }
      el.isConnected = false;
    }
  };
  return el;
}

function createFakeDocAndWin(sessionStorage) {
  const head = createFakeElement("head");
  const body = createFakeElement("body");
  const winListeners = new Map();
  const win = {
    innerWidth: 1280,
    innerHeight: 800,
    sessionStorage,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    }
  };
  const doc = {
    head,
    body,
    documentElement: { clientWidth: 1280, clientHeight: 800 },
    activeElement: null,
    defaultView: win,
    createElement: (tag) => createFakeElement(tag),
    getElementById(id) {
      const find = (node) => {
        if (!node || typeof node !== "object") return null;
        if (node.id === id) return node;
        for (const c of node.children || []) {
          const hit = find(c);
          if (hit) return hit;
        }
        return null;
      };
      return find(body) || find(head);
    }
  };
  return { doc, win };
}

function findByClass(node, className) {
  if (!node || typeof node !== "object") return null;
  if (
    String(node.className || "")
      .split(/\s+/)
      .includes(className)
  ) {
    return node;
  }
  for (const child of node.children || []) {
    const match = findByClass(child, className);
    if (match) return match;
  }
  return null;
}

test("配套工具浮窗懒探测：打开前零请求，打开后无感切换配装助手 href/title，且横幅关闭后切入内联入口", async () => {
  // 场景 A：油猴官网可达 -> 打开浮窗触发懒探测并切到 GreasyFork 详情页
  const storageA = memoryStorage();
  const sessionA = memoryStorage();
  const { doc: docA, win: winA } = createFakeDocAndWin(sessionA);
  let probeCallsA = 0;
  let resolveProbeA;
  const toolsA = createCompanionTools({
    doc: docA,
    win: winA,
    storage: storageA,
    externalBridge: {
      probeGreasyForkReachable: (opts) =>
        probeGreasyForkReachable({
          ...opts,
          probeFn: () => {
            probeCallsA += 1;
            return new Promise((resolve) => {
              resolveProbeA = resolve;
            });
          }
        })
    }
  });

  // 横幅挂载与“不再提示”行为
  const container = docA.createElement("div");
  const inlineHost = docA.createElement("div");
  const { banner, inlineLink } = toolsA.ensureBanner(container, { inlineHost });
  assert.equal(banner.hidden, false);
  assert.equal(inlineLink.hidden, true);
  assert.equal(probeCallsA, 0);

  const dismissBtn = findByClass(banner, "mwi-labyrinth-calc-companion-dismiss");
  dismissBtn.dispatch("click");
  assert.equal(banner.hidden, true);
  assert.equal(inlineLink.hidden, false);

  // 打开浮窗后触发懒探测
  toolsA.openDialog();
  const subLinkA = findByClass(docA.body, "mwi-lab-companion-sublink");
  assert.equal(probeCallsA, 1);
  assert.equal(subLinkA.textContent, "配装助手 ↗");
  assert.equal(subLinkA.href, LOADOUT_ASSISTANT_TOOL.installUrl);
  assert.equal(subLinkA.title, LOADOUT_TITLE_PROXY);

  resolveProbeA(true);
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
  assert.equal(subLinkA.href, "https://greasyfork.org/zh-CN/scripts/602254");
  assert.equal(subLinkA.title, LOADOUT_TITLE_GREASYFORK);

  // 再次打开命中状态，不重复探测
  toolsA.closeDialog();
  toolsA.openDialog();
  assert.equal(probeCallsA, 1);
  toolsA.destroy();

  // 场景 B：油猴官网不可达 -> 保持代理直装链
  const storageB = memoryStorage();
  const sessionB = memoryStorage();
  const { doc: docB, win: winB } = createFakeDocAndWin(sessionB);
  let probeCallsB = 0;
  const toolsB = createCompanionTools({
    doc: docB,
    win: winB,
    storage: storageB,
    externalBridge: {
      probeGreasyForkReachable: async () => {
        probeCallsB += 1;
        return false;
      }
    }
  });
  assert.equal(probeCallsB, 0);
  toolsB.openDialog();
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
  const subLinkB = findByClass(docB.body, "mwi-lab-companion-sublink");
  assert.equal(probeCallsB, 1);
  assert.equal(subLinkB.textContent, "配装助手 ↗");
  assert.equal(subLinkB.href, LOADOUT_ASSISTANT_TOOL.installUrl);
  assert.equal(subLinkB.title, LOADOUT_TITLE_PROXY);
  toolsB.destroy();
});
