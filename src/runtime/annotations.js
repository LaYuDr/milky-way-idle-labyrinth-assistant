(function (root, factory) {
  const api = factory(root);
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.MwiLabyrinthAnnotations = api;
})(globalThis, function (root) {
  "use strict";

  const STORAGE_KEY = "mwi-labyrinth:map-annotations:v1";
  const MAX_FLOORS = 6;

  const TOOLS = Object.freeze([
    Object.freeze({ id: "path", label: "画路线", key: "1", tone: "teal", color: "#91d8e4" }),
    Object.freeze({ id: "star", label: "必去", key: "2", tone: "gold", color: "#efc778" }),
    Object.freeze({ id: "shroud", label: "斗篷", key: "3", tone: "orange", color: "#ffad66" }),
    Object.freeze({ id: "beacon", label: "探照灯", key: "4", tone: "sky", color: "#7dd3fc" }),
    Object.freeze({ id: "avoid", label: "避开", key: "5", tone: "rose", color: "#fb7185" }),
    Object.freeze({ id: "maybe", label: "备选", key: "6", tone: "purple", color: "#c084fc" })
  ]);

  const STICKER_IDS = new Set(["star", "shroud", "beacon", "avoid", "maybe"]);
  const ROUTE_SLOTS = new Set(["primary", "alt"]);
  const DEFAULT_BEACON_PATTERN = [
    [-1, -1],
    [0, -1],
    [1, -1],
    [-1, 0],
    [0, 0],
    [1, 0],
    [-1, 1],
    [0, 1],
    [1, 1]
  ];

  function createEmpty() {
    return {
      routes: { primary: [], alt: [] },
      stickers: {}
    };
  }

  function clone(data) {
    return {
      routes: {
        primary: Array.isArray(data?.routes?.primary) ? [...data.routes.primary] : [],
        alt: Array.isArray(data?.routes?.alt) ? [...data.routes.alt] : []
      },
      stickers: data?.stickers && typeof data.stickers === "object" ? { ...data.stickers } : {}
    };
  }

  function validCellId(id, maxCells) {
    return Number.isInteger(id) && id >= 0 && (maxCells == null || id < maxCells);
  }

  function normalizeRoute(list, maxCells) {
    if (!Array.isArray(list)) return [];
    const seen = new Set();
    const out = [];
    for (const raw of list) {
      if (!validCellId(raw, maxCells) || seen.has(raw)) continue;
      seen.add(raw);
      out.push(raw);
    }
    return out;
  }

  function normalize(raw, maxCells = null) {
    const empty = createEmpty();
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return empty;
    const routes = {
      primary: normalizeRoute(raw.routes?.primary, maxCells),
      alt: normalizeRoute(raw.routes?.alt, maxCells)
    };
    const stickers = {};
    if (raw.stickers && typeof raw.stickers === "object" && !Array.isArray(raw.stickers)) {
      for (const [key, value] of Object.entries(raw.stickers)) {
        if (!/^\d+$/.test(key) || !STICKER_IDS.has(value)) continue;
        const id = Number(key);
        if (!validCellId(id, maxCells)) continue;
        stickers[id] = value;
      }
    }
    return { routes, stickers };
  }

  function isEmpty(data) {
    if (!data) return true;
    return !data.routes?.primary?.length && !data.routes?.alt?.length && Object.keys(data.stickers || {}).length === 0;
  }

  function isAdjacent(a, b, size) {
    if (!Number.isInteger(size) || size < 1) return false;
    const ax = a % size;
    const ay = Math.floor(a / size);
    const bx = b % size;
    const by = Math.floor(b / size);
    return Math.abs(ax - bx) + Math.abs(ay - by) === 1;
  }

  // Orthogonal grid interpolation from a (exclusive) to b (inclusive) so fast drags and corners never drop cells.
  function interpolateCells(fromId, toId, size, { preferHorizontal = true, avoid = null } = {}) {
    const maxCells = Number.isInteger(size) && size > 0 ? size * size : 0;
    if (!validCellId(fromId, maxCells) || !validCellId(toId, maxCells) || fromId === toId) return [];
    let cx = fromId % size;
    let cy = Math.floor(fromId / size);
    const tx = toId % size;
    const ty = Math.floor(toId / size);
    const totalDx = Math.abs(tx - cx);
    const totalDy = Math.abs(ty - cy);
    const out = [];
    const maxSteps = totalDx + totalDy;
    for (let step = 0; step < maxSteps; step++) {
      const remX = tx - cx;
      const remY = ty - cy;
      let moveX;
      if (remX === 0) moveX = false;
      else if (remY === 0) moveX = true;
      else {
        const candX = cy * size + (cx + Math.sign(remX));
        const candY = (cy + Math.sign(remY)) * size + cx;
        const avoidX = Boolean(avoid && avoid.has(candX));
        const avoidY = Boolean(avoid && avoid.has(candY));
        if (avoidX !== avoidY) {
          moveX = !avoidX;
        } else {
          // Stay close to the geometric diagonal between start and target; break exact ties via pointer axis bias.
          const nx = Math.abs(remX) * totalDy;
          const ny = Math.abs(remY) * totalDx;
          moveX = nx === ny ? preferHorizontal : nx > ny;
        }
      }
      if (moveX) cx += Math.sign(remX);
      else cy += Math.sign(remY);
      out.push(cy * size + cx);
    }
    return out;
  }

  function stepPath(data, slot, id, isStart, size, options = {}) {
    const maxCells = Number.isInteger(size) && size > 0 ? size * size : 0;
    if (!ROUTE_SLOTS.has(slot) || !validCellId(id, maxCells)) return { data, changed: false };
    const next = clone(data);
    const arr = next.routes[slot];
    if (isStart) {
      if (arr.length && arr[arr.length - 1] === id) {
        arr.pop();
        return { data: next, changed: true };
      }
      const existing = arr.indexOf(id);
      if (existing >= 0) {
        next.routes[slot] = arr.slice(0, existing + 1);
        return { data: next, changed: existing + 1 !== arr.length };
      }
      if (!arr.length) {
        arr.push(id);
        return { data: next, changed: true };
      }
      const last = arr[arr.length - 1];
      if (isAdjacent(last, id, size)) {
        arr.push(id);
        return { data: next, changed: true };
      }
      // Same row or column: auto-connect straight segment if it does not cross existing path.
      const sameAxis = last % size === id % size || Math.floor(last / size) === Math.floor(id / size);
      if (sameAxis) {
        const segment = interpolateCells(last, id, size);
        const occupied = new Set(arr);
        if (segment.length && segment.every((cellId) => !occupied.has(cellId))) {
          arr.push(...segment);
          return { data: next, changed: true };
        }
      }
      next.routes[slot] = [id];
      return { data: next, changed: true };
    }
    if (!arr.length) {
      arr.push(id);
      return { data: next, changed: true };
    }
    const last = arr[arr.length - 1];
    if (last === id) return { data, changed: false };
    // Smooth multi-step backtrack when dragging back onto any earlier node in the current route.
    const existing = arr.indexOf(id);
    if (existing >= 0) {
      next.routes[slot] = arr.slice(0, existing + 1);
      return { data: next, changed: true };
    }
    const occupied = new Set(arr);
    const segment = interpolateCells(last, id, size, {
      preferHorizontal: options.preferHorizontal !== false,
      avoid: occupied
    });
    let changed = false;
    for (const cellId of segment) {
      if (occupied.has(cellId)) break;
      arr.push(cellId);
      occupied.add(cellId);
      changed = true;
    }
    return { data: changed ? next : data, changed };
  }

  function applySticker(data, id, tool, mode, maxCells = null) {
    if (!validCellId(id, maxCells)) return { data, changed: false };
    const next = clone(data);
    if (mode === "erase") {
      let changed = false;
      if (Object.hasOwn(next.stickers, id)) {
        delete next.stickers[id];
        changed = true;
      }
      for (const slot of ROUTE_SLOTS) {
        const idx = next.routes[slot].indexOf(id);
        if (idx >= 0) {
          next.routes[slot] = next.routes[slot].slice(0, idx);
          changed = true;
        }
      }
      return { data: changed ? next : data, changed };
    }
    if (!STICKER_IDS.has(tool)) return { data, changed: false };
    const current = next.stickers[id];
    if (mode === "add") {
      if (current === tool) return { data, changed: false };
      next.stickers[id] = tool;
      return { data: next, changed: true };
    }
    if (mode === "remove") {
      if (current !== tool) return { data, changed: false };
      delete next.stickers[id];
      return { data: next, changed: true };
    }
    // Default toggle
    if (current === tool) delete next.stickers[id];
    else next.stickers[id] = tool;
    return { data: next, changed: true };
  }

  function readStore(storage) {
    if (!storage || typeof storage.getItem !== "function") return { order: [], floors: {} };
    try {
      const parsed = JSON.parse(storage.getItem(STORAGE_KEY));
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { order: [], floors: {} };
      const floors =
        parsed.floors && typeof parsed.floors === "object" && !Array.isArray(parsed.floors) ? parsed.floors : {};
      const order = Array.isArray(parsed.order)
        ? parsed.order.filter((key) => typeof key === "string" && Object.hasOwn(floors, key))
        : Object.keys(floors);
      return { order, floors };
    } catch {
      return { order: [], floors: {} };
    }
  }

  function loadFloor(storage, floorKey, maxCells = null) {
    if (typeof floorKey !== "string" || !floorKey) return createEmpty();
    const store = readStore(storage);
    return normalize(store.floors[floorKey], maxCells);
  }

  function saveFloor(storage, floorKey, data, maxCells = null) {
    if (!storage || typeof storage.setItem !== "function" || typeof floorKey !== "string" || !floorKey) return false;
    const store = readStore(storage);
    const cleaned = normalize(data, maxCells);
    const order = store.order.filter((key) => key !== floorKey);
    const floors = { ...store.floors };
    if (isEmpty(cleaned)) {
      delete floors[floorKey];
    } else {
      floors[floorKey] = cleaned;
      order.push(floorKey);
      while (order.length > MAX_FLOORS) {
        const oldest = order.shift();
        delete floors[oldest];
      }
    }
    try {
      storage.setItem(STORAGE_KEY, JSON.stringify({ order, floors }));
      return true;
    } catch {
      return false;
    }
  }

  function beaconPreviewCells(data, map, patternsMap = root.MwiLabyrinthBeacons?.patterns) {
    const out = new Set();
    if (!data?.stickers || !map || !Number.isInteger(map.size) || !Array.isArray(map.cells)) return out;
    const item = map.beaconAdvice?.item;
    const pattern = (patternsMap && item && patternsMap[item]) || DEFAULT_BEACON_PATTERN;
    const size = map.size;
    const exitId = map.cells.length - 1;
    for (const [idStr, kind] of Object.entries(data.stickers)) {
      if (kind !== "beacon") continue;
      const id = Number(idStr);
      if (!validCellId(id, map.cells.length)) continue;
      const cx = id % size;
      const cy = Math.floor(id / size);
      for (const [dx, dy] of pattern) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (nx < 0 || ny < 0 || nx >= size || ny >= size) continue;
        const target = ny * size + nx;
        const cell = map.cells[target];
        if (!cell || target === 0 || target === exitId || cell.revealed || cell.visited) continue;
        out.add(target);
      }
    }
    return out;
  }

  function summarize(data, map, patternsMap = root.MwiLabyrinthBeacons?.patterns) {
    const primary = data?.routes?.primary || [];
    const alt = data?.routes?.alt || [];
    const stickers = data?.stickers || {};
    let shrouds = 0;
    let beacons = 0;
    let stars = 0;
    let avoids = 0;
    let maybes = 0;
    for (const kind of Object.values(stickers)) {
      if (kind === "shroud") shrouds++;
      else if (kind === "beacon") beacons++;
      else if (kind === "star") stars++;
      else if (kind === "avoid") avoids++;
      else if (kind === "maybe") maybes++;
    }
    const cells = Array.isArray(map?.cells) ? map.cells : [];
    const fogInPrimary = primary.filter((id) => {
      const cell = cells[id];
      return Boolean(cell && !cell.revealed && !cell.visited && cell.type !== "exit");
    }).length;
    const beaconCells = beaconPreviewCells(data, map, patternsMap);
    return {
      primarySteps: primary.length,
      altSteps: alt.length,
      fogInPrimary,
      shrouds,
      beacons,
      stars,
      avoids,
      maybes,
      stickerCount: shrouds + beacons + stars + avoids + maybes,
      beaconRevealCount: beaconCells.size,
      shroudRemaining: Number.isInteger(map?.shroudCount) ? map.shroudCount : null,
      beaconRemaining: Number.isInteger(map?.beaconAdvice?.remaining) ? map.beaconAdvice.remaining : null
    };
  }

  return {
    STORAGE_KEY,
    MAX_FLOORS,
    TOOLS,
    STICKER_IDS,
    ROUTE_SLOTS,
    createEmpty,
    clone,
    normalize,
    isEmpty,
    isAdjacent,
    interpolateCells,
    stepPath,
    applySticker,
    loadFloor,
    saveFloor,
    beaconPreviewCells,
    summarize
  };
});
