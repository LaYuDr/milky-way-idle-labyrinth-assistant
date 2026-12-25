// 仅静态解析客户端脚本中的旅行耗时常量，绝不执行下载源码

export function parseGameTravelTiming(source) {
  const read = (key) => {
    const hits = [
      ...String(source).matchAll(new RegExp(`\\b${key}\\s*:\\s*(\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)\\s*[,}]`, "g"))
    ];
    if (hits.length !== 1) return null;
    const value = Number(hits[0][1]);
    return Number.isFinite(value) && value > 0 && value <= 60 ? value : null;
  };
  const restart = read("LabyrinthInitialTravelTimeSeconds");
  const retry = read("LabyrinthTravelTimeSeconds");
  return restart !== null && retry !== null ? Object.freeze({ restart, retry }) : null;
}

export function createGameTimingLoader({ doc = globalThis.document, win = globalThis.window || globalThis } = {}) {
  let timing = null;
  let loading = null;
  let nextRetryAt = 0;
  let failureCount = 0;
  let destroyed = false;

  function load() {
    if (timing) return Promise.resolve(timing);
    if (loading) return loading;
    if (destroyed || Date.now() < nextRetryAt || !doc) return Promise.resolve(null);
    const script = [...doc.querySelectorAll("script[src]")].find((node) => {
      try {
        const url = new URL(node.src, win.location.href);
        return url.origin === win.location.origin && /^\/static\/js\/main\.[\w-]+\.chunk\.js$/.test(url.pathname);
      } catch {
        return false;
      }
    });
    if (!script) return Promise.resolve(null);

    const request = (async () => {
      const controller = new AbortController();
      const timer = win.setTimeout(() => controller.abort(), 10000);
      try {
        const response = await win.fetch(script.src, {
          credentials: "omit",
          cache: "force-cache",
          signal: controller.signal
        });
        if (!response.ok) {
          failureCount = Math.min(failureCount + 1, 5);
          nextRetryAt = Date.now() + Math.min(60000, 2000 * 2 ** (failureCount - 1));
          return null;
        }
        const parsed = parseGameTravelTiming(await response.text());
        if (parsed) {
          failureCount = 0;
          nextRetryAt = 0;
          if (!destroyed) timing = parsed;
        } else {
          failureCount = Math.min(failureCount + 1, 5);
          nextRetryAt = Date.now() + Math.min(60000, 2000 * 2 ** (failureCount - 1));
        }
        return parsed;
      } catch {
        failureCount = Math.min(failureCount + 1, 5);
        nextRetryAt = Date.now() + Math.min(60000, 2000 * 2 ** (failureCount - 1));
        return null;
      } finally {
        win.clearTimeout(timer);
        if (loading === request && !timing) loading = null;
      }
    })();
    loading = request;
    return request;
  }

  return Object.freeze({
    load,
    get: () => timing,
    set: (val) => {
      timing = val;
    },
    destroy: () => {
      destroyed = true;
      loading = null;
    }
  });
}
