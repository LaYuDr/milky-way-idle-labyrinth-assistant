// 仅静态解析客户端脚本中的旅行耗时常量，绝不执行下载源码

const MAX_SESSION_FAILURES = 3;
const VALUE_SLICE_RE = /^\s*:\s*(\d+(?:\.\d+)?(?:e[+-]?\d+)?)\s*[,}]/;

function isWordChar(code) {
  return (code >= 48 && code <= 57) || (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95;
}

export function parseGameTravelTiming(source) {
  const text = String(source ?? "");
  const read = (key) => {
    const keyLen = key.length;
    let from = 0;
    let matchedValue = null;
    while (from < text.length) {
      const idx = text.indexOf(key, from);
      if (idx < 0) break;
      from = idx + keyLen;
      if (idx > 0 && isWordChar(text.charCodeAt(idx - 1))) continue;
      if (from < text.length && isWordChar(text.charCodeAt(from))) continue;
      const match = VALUE_SLICE_RE.exec(text.slice(from, from + 48));
      if (!match) continue;
      if (matchedValue !== null) return null;
      matchedValue = Number(match[1]);
    }
    return matchedValue !== null && Number.isFinite(matchedValue) && matchedValue > 0 && matchedValue <= 60
      ? matchedValue
      : null;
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

  function recordFailure() {
    failureCount += 1;
    if (failureCount >= MAX_SESSION_FAILURES) {
      nextRetryAt = Number.POSITIVE_INFINITY;
    } else {
      nextRetryAt = Date.now() + Math.min(60000, 2000 * 2 ** (failureCount - 1));
    }
  }

  function load() {
    if (timing) return Promise.resolve(timing);
    if (loading) return loading;
    if (destroyed || failureCount >= MAX_SESSION_FAILURES || Date.now() < nextRetryAt || !doc) {
      return Promise.resolve(null);
    }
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
          recordFailure();
          return null;
        }
        const parsed = parseGameTravelTiming(await response.text());
        if (parsed) {
          failureCount = 0;
          nextRetryAt = 0;
          if (!destroyed) timing = parsed;
        } else {
          recordFailure();
        }
        return parsed;
      } catch {
        recordFailure();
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
