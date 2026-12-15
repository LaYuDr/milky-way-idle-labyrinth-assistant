(function (root) {
  "use strict";
  // Read named constants only; never execute downloaded client code.
  function parse(source) {
    const read = (key) => {
      const hits = [
        ...String(source).matchAll(new RegExp(`\\b${key}\\s*:\\s*(\\d+(?:\\.\\d+)?(?:e[+-]?\\d+)?)\\s*[,}]`, "g"))
      ];
      if (hits.length !== 1) return null;
      const value = Number(hits[0][1]);
      return Number.isFinite(value) && value > 0 && value <= 60 ? value : null;
    };
    const restart = read("LabyrinthInitialTravelTimeSeconds"),
      retry = read("LabyrinthTravelTimeSeconds");
    return restart !== null && retry !== null ? Object.freeze({ restart, retry }) : null;
  }
  root.MwiLabyrinthGameTiming = Object.freeze({ parse });
  root.MwiLabyrinthCalculatorModules["game-timing"] = (ctx) => {
    let loading = null;
    let nextRetryAt = 0;
    let failureCount = 0;
    ctx.gameTravelTiming = null;
    ctx.loadGameTravelTiming = () => {
      if (ctx.gameTravelTiming) return Promise.resolve(ctx.gameTravelTiming);
      if (loading) return loading;
      if (Date.now() < nextRetryAt) return Promise.resolve(null);
      const script = [...document.querySelectorAll("script[src]")].find((node) => {
        try {
          const url = new URL(node.src, ctx.window.location.href);
          return (
            url.origin === ctx.window.location.origin && /^\/static\/js\/main\.[\w-]+\.chunk\.js$/.test(url.pathname)
          );
        } catch {
          return false;
        }
      });
      if (!script) return Promise.resolve(null);
      const request = (async () => {
        const controller = new AbortController();
        const timer = ctx.setTimeout(() => controller.abort(), 10000);
        try {
          const response = await ctx.window.fetch(script.src, {
            credentials: "omit",
            cache: "force-cache",
            signal: controller.signal
          });
          if (!response.ok) {
            failureCount = Math.min(failureCount + 1, 5);
            nextRetryAt = Date.now() + Math.min(60000, 2000 * 2 ** (failureCount - 1));
            return null;
          }
          const timing = parse(await response.text());
          if (timing) {
            failureCount = 0;
            nextRetryAt = 0;
            if (!ctx.destroyed) {
              ctx.gameTravelTiming = timing;
              ctx.lastLiveActionRateToken = "";
            }
          } else {
            failureCount = Math.min(failureCount + 1, 5);
            nextRetryAt = Date.now() + Math.min(60000, 2000 * 2 ** (failureCount - 1));
          }
          return timing;
        } catch {
          failureCount = Math.min(failureCount + 1, 5);
          nextRetryAt = Date.now() + Math.min(60000, 2000 * 2 ** (failureCount - 1));
          return null;
        } finally {
          ctx.clearTimeout(timer);
          if (loading === request && !ctx.gameTravelTiming) loading = null;
        }
      })();
      loading = request;
      return request;
    };
  };
})(globalThis);
