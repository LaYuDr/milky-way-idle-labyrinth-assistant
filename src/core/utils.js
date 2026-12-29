// 共享无状态基础设施工具：数值、容器、哈希、网格邻域、二项分布、路径解析与角色隔离存储

export function clamp01(value) {
  if (!Number.isFinite(value) || value < 0) return 0;
  return value > 1 ? 1 : value;
}

export function finiteNumber(value, fallback = 0) {
  return Number.isFinite(value) ? Number(value) : fallback;
}

export function positiveNumber(value, fallback = 0) {
  const n = finiteNumber(value, fallback);
  return n > 0 ? n : fallback;
}

export function normalizeChance(value) {
  return clamp01(finiteNumber(value, 0));
}

export function quantize(value, scale = 1e9) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.round(n * scale) : 0;
}

export function isMapObject(value) {
  return Boolean(value && (value instanceof Map || Object.prototype.toString.call(value) === "[object Map]"));
}

export function getContainerValue(container, key) {
  if (!container || key === undefined || key === null) return undefined;
  return isMapObject(container) ? container.get(key) : container[key];
}

export function getContainerEntries(container) {
  if (!container) return [];
  if (isMapObject(container)) return Array.from(container.entries());
  return typeof container === "object" ? Object.entries(container) : [];
}

export function hasContainerKey(container, key) {
  const k = String(key || "");
  if (!k || !container) return false;
  return isMapObject(container)
    ? container.has(k)
    : typeof container === "object" && Object.prototype.hasOwnProperty.call(container, k);
}

export function hasAnyContainerEntries(container) {
  if (!container) return false;
  if (isMapObject(container)) return container.size > 0;
  return typeof container === "object" && Object.keys(container).length > 0;
}

export function toPascalCase(text) {
  return String(text || "")
    .split("_")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

export function skillHridToSkillId(skillHrid) {
  if (!skillHrid || typeof skillHrid !== "string") return "";
  const idx = skillHrid.lastIndexOf("/");
  return idx >= 0 ? skillHrid.slice(idx + 1) : skillHrid;
}

export function skillIdToActionTypeHrid(skillId) {
  return skillId ? `/action_types/${skillId}` : "";
}

export function isGatheringSkillId(skillId) {
  return skillId === "milking" || skillId === "foraging" || skillId === "woodcutting";
}

export function deepCloneJson(value) {
  if (value === null || value === undefined || typeof value !== "object") return value;
  if (typeof structuredClone === "function") return structuredClone(value);
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return value;
  }
}

export function stableStringify(value) {
  if (value === null || value === undefined) return String(value);
  const type = typeof value;
  if (type === "number" || type === "boolean" || type === "string") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  if (isMapObject(value)) {
    const entries = Array.from(value.entries()).sort((a, b) => {
      const ka = String(a[0]);
      const kb = String(b[0]);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
    return stableStringify(entries);
  }
  if (type === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(String(value));
}

export function hashString(text) {
  const source = String(text || "");
  let hash = 2166136261;
  for (let i = 0; i < source.length; i += 1) {
    hash ^= source.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

// 128 位同步确定性哈希（4 路独立 32 位混合通道）
export function hash128(text) {
  const str = String(text || "");
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b1;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < str.length; i += 1) {
    const c = str.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (c + i), 0x85ebca6b) >>> 0;
    h3 = Math.imul(h3 ^ (c ^ (i >>> 1)), 0xc2b2ae35) >>> 0;
    h4 = Math.imul(h4 ^ ((c << 3) ^ i), 0x27d4eb2d) >>> 0;
  }
  const mix = (x) => {
    x = Math.imul(x ^ (x >>> 16), 0x85ebca6b) >>> 0;
    x = Math.imul(x ^ (x >>> 13), 0xc2b2ae35) >>> 0;
    return ((x ^ (x >>> 16)) >>> 0).toString(16).padStart(8, "0");
  };
  return (
    mix(h1 ^ h3) +
    mix(h2 ^ h4) +
    mix(Math.imul(h3, 0x9e3779b1) ^ (h1 >>> 16)) +
    mix(Math.imul(h4, 0x85ebca6b) ^ (h2 >>> 16))
  );
}

export async function sha256Hex(input, cryptoObj = globalThis.crypto) {
  if (!cryptoObj?.subtle) return null;
  const bytes = typeof input === "string" ? new TextEncoder().encode(input) : new Uint8Array(input);
  const digest = await cryptoObj.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, "0")).join("");
}

// 统一房间网格匹配校验（取代 5 处重复实现）
export function matchRoomDataGrid(roomData, size) {
  return (
    Array.isArray(roomData) &&
    roomData.length === size &&
    roomData.every((row) => Array.isArray(row) && row.length === size)
  );
}

export function gridNeighbors(id, size) {
  const row = (id / size) | 0;
  const col = id % size;
  const out = [];
  if (row > 0) out.push(id - size);
  if (row + 1 < size) out.push(id + size);
  if (col > 0) out.push(id - 1);
  if (col + 1 < size) out.push(id + 1);
  return out;
}

// 对数阶乘表与精确二项分布 CDF P(Binomial(n, p) <= k)
const LOG_FACT_CACHE = [0];
export function logFactorial(n) {
  for (let i = LOG_FACT_CACHE.length; i <= n; i += 1) {
    LOG_FACT_CACHE[i] = LOG_FACT_CACHE[i - 1] + Math.log(i);
  }
  return LOG_FACT_CACHE[n];
}

export function binomialCdf(n, p, k) {
  if (k < 0) return 0;
  if (k >= n) return 1;
  if (p <= 0) return 1;
  if (p >= 1) return 0;
  const logP = Math.log(p);
  const logQ = Math.log(1 - p);
  const lfN = logFactorial(n);
  let sum = 0;
  for (let i = 0; i <= k; i += 1) {
    sum += Math.exp(lfN - logFactorial(i) - logFactorial(n - i) + i * logP + (n - i) * logQ);
  }
  return sum > 1 ? 1 : sum;
}

// 统一迷宫路径与房间键工具
export function toRoomKey(x, y) {
  return `${x},${y}`;
}

export function parseLabyrinthPathData(pathData) {
  if (!pathData) return [];
  if (Array.isArray(pathData)) return pathData;
  if (typeof pathData === "string") {
    try {
      const parsed = JSON.parse(pathData);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function getRoomAt(roomData, x, y) {
  if (!Array.isArray(roomData)) return null;
  const row = roomData[y];
  return Array.isArray(row) ? row[x] || null : null;
}

export function getRunKey(labyrinth) {
  if (!labyrinth || typeof labyrinth !== "object") return "";
  return String(labyrinth.startedAt || labyrinth.id || "");
}

// 角色隔离 localStorage 适配器（带 mwi-labyrinth: 前缀隔离，保留原存储键兼容性）
export function createCharacterStorage(getIdentity, storageProvider = () => globalThis.localStorage) {
  const scopeKey = (key, identity) => {
    if (!key.startsWith("mwi-labyrinth:")) return key;
    const owner = identity === undefined ? String(getIdentity?.() || "") : String(identity || "");
    return owner ? `${key}:character:${owner}` : null;
  };
  return Object.freeze({
    getItem(key, identity) {
      try {
        const scoped = scopeKey(key, identity);
        return scoped ? (storageProvider()?.getItem(scoped) ?? null) : null;
      } catch {
        return null;
      }
    },
    setItem(key, value, identity) {
      try {
        const scoped = scopeKey(key, identity);
        if (!scoped) return false;
        const store = storageProvider();
        if (!store) return false;
        store.setItem(scoped, value);
        return true;
      } catch {
        return false;
      }
    },
    removeItem(key, identity) {
      try {
        const scoped = scopeKey(key, identity);
        if (scoped) storageProvider()?.removeItem(scoped);
      } catch {
        /* 忽略清理异常 */
      }
    },
    rawGet(key) {
      try {
        return storageProvider()?.getItem(key) ?? null;
      } catch {
        return null;
      }
    },
    rawSet(key, value) {
      try {
        storageProvider()?.setItem(key, value);
      } catch {
        /* 保持会话可用 */
      }
    }
  });
}

// 规范 JSON 编解码（支持 Infinity/-Infinity，供 room-results 与 recommendation-results 复用）
export function encodeFiniteSafeJson(value) {
  return JSON.stringify(value, (_k, v) => {
    if (v === Number.POSITIVE_INFINITY) return "__MWI_POS_INF__";
    if (v === Number.NEGATIVE_INFINITY) return "__MWI_NEG_INF__";
    return v;
  });
}

export function decodeFiniteSafeJson(text) {
  return JSON.parse(text, (_k, v) => {
    if (v === "__MWI_POS_INF__") return Number.POSITIVE_INFINITY;
    if (v === "__MWI_NEG_INF__") return Number.NEGATIVE_INFINITY;
    return v;
  });
}
