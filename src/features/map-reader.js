// 可见迷宫地图 DOM 读取器与超轻量指纹签名：
// - 复用 src/core/utils.js 的 matchRoomDataGrid；
// - 严格只读取可见 DOM 格（绝不偷读隐藏房间内容），按游戏原生红白等级标记判断可通性，保留原生排队顺序；
// - 新增 computeMapFingerprint(map) 字符串拼接签名，取代原先每秒 3 次 JSON.stringify(map.cells)。

import { matchRoomDataGrid } from "../core/utils.js";

const LOOT_RESOURCE_RE = /(?:#|\/)loot(?:\.|$|\s)/i;
const QUEUE_ORDER_RE = /^[1-9]\d*$/;
const BEACON_SUPPLY_RE = /(?:#|\/)[a-z_]+_beacon(?:\.|$)/;
const SHROUD_SUPPLY_RE = /(?:#|\/)[a-z_]+_shroud(?:\.|$)/;

function getClassString(el) {
  const cls = el?.className;
  if (typeof cls === "string") return cls;
  if (cls && typeof cls.baseVal === "string") return cls.baseVal;
  return el?.getAttribute?.("class") || "";
}

function collectIconResources(node, out, depth = 0) {
  if (!node || depth > 6) return;
  const children = node.children;
  if (!children) {
    if (typeof node.querySelectorAll === "function") {
      const list = node.querySelectorAll("use,image,img");
      for (let i = 0; i < list.length; i += 1) {
        const e = list[i];
        out.push(e.getAttribute("href") || e.getAttribute("xlink:href") || e.getAttribute("src") || "");
      }
    }
    return;
  }
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    const tag = child.tagName ? child.tagName.toLowerCase() : "";
    if (tag === "use" || tag === "image" || tag === "img") {
      out.push(child.getAttribute?.("href") || child.getAttribute?.("xlink:href") || child.getAttribute?.("src") || "");
    }
    if (child.children && child.children.length > 0) {
      collectIconResources(child, out, depth + 1);
    }
  }
}

function scanCellChildren(parent, out, depth) {
  const children = parent.children;
  if (!children || !children.length) return;
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    const cls = getClassString(child);
    if (cls) {
      if (cls.includes("mwi-lab")) continue;
      if (cls.includes("LabyrinthPanel_")) {
        if (!out.icon && cls.includes("LabyrinthPanel_roomIcon")) out.icon = child;
        if (!out.levelNode && cls.includes("LabyrinthPanel_roomLevel")) out.levelNode = child;
        if (!out.failed && cls.includes("LabyrinthPanel_roomFailCount")) out.failed = true;
        if (!out.enteredNode && cls.includes("LabyrinthPanel_roomEntered")) out.enteredNode = true;
        if (!out.queueNode && cls.includes("LabyrinthPanel_queueNumber")) out.queueNode = child;
      }
    }
    if (depth < 3 && child.children && child.children.length > 0) {
      const tag = child.tagName;
      if (tag !== "svg" && tag !== "SVG") {
        scanCellChildren(child, out, depth + 1);
      }
    }
  }
}

function readCellParts(element) {
  const out = { icon: null, levelNode: null, failed: false, enteredNode: false, queueNode: null };
  if (element.children) {
    scanCellChildren(element, out, 0);
  } else if (typeof element.querySelector === "function") {
    out.icon = element.querySelector('[class*="LabyrinthPanel_roomIcon"]');
    out.levelNode = element.querySelector('[class*="LabyrinthPanel_roomLevel"]');
    out.failed = Boolean(element.querySelector('[class*="LabyrinthPanel_roomFailCount"]'));
    out.enteredNode = Boolean(element.querySelector('[class*="LabyrinthPanel_roomEntered"]'));
    out.queueNode = element.querySelector('[class*="LabyrinthPanel_queueNumber"]');
  }
  return out;
}

export function readMap(doc, state = null, gridOverride = null) {
  if (!gridOverride && (!doc || typeof doc.querySelector !== "function")) return null;
  const grid = gridOverride || doc.querySelector('[class*="LabyrinthPanel_roomGrid"]');
  if (!grid) return null;
  const elements = grid.querySelectorAll("[data-room-x][data-room-y]");
  const size = Math.sqrt(elements.length);
  if (!Number.isInteger(size) || size < 2 || size > 20) throw new Error("迷宫网格结构不完整");

  const total = size * size;
  const cells = Array(total);
  const nodes = Array(total);
  const selections = [];
  const orderCounts = new Map();
  let filledCount = 0;
  let previewCount = 0;
  let validPreviewCount = 0;
  let hoverId = -1;

  for (let i = 0; i < elements.length; i += 1) {
    const element = elements[i];
    const x = Number(element.dataset.roomX);
    const y = Number(element.dataset.roomY);
    const id = y * size + x;
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= size || y < 0 || y >= size || cells[id]) {
      throw new Error("迷宫格子坐标无效");
    }
    const className = getClassString(element);
    const visited = className.includes("LabyrinthPanel_clearedRoom");
    const parts = readCellParts(element);
    const icon = parts.icon;
    let resource = "";
    if (icon) {
      const refs = [];
      collectIconResources(icon, refs);
      resource = refs.join(" ");
    }
    const levelNode = parts.levelNode;
    const level = levelNode?.textContent || "";
    const trimmedLevel = level.trim();
    const blocked = getClassString(levelNode).includes("LabyrinthPanel_roomLevelWarning");
    const revealed = visited || id === 0 || Boolean(level) || Boolean(icon && id !== total - 1);
    const type =
      id === 0
        ? "start"
        : id === total - 1
          ? "exit"
          : LOOT_RESOURCE_RE.test(resource)
            ? "treasure"
            : level || icon
              ? "challenge"
              : "unknown";
    const failed = parts.failed;
    cells[id] = {
      type,
      visited,
      revealed,
      entered: visited || failed || parts.enteredNode,
      failed,
      passable:
        visited || type === "start" || type === "exit" || type === "treasure" ? true : trimmedLevel ? !blocked : null,
      label: trimmedLevel,
      resource
    };
    nodes[id] = element;
    filledCount += 1;

    // 仅读取带唯一正整数序号的原生队列选择，保留原生顺序
    if (parts.queueNode) {
      const raw = parts.queueNode.textContent.trim() || "";
      if (QUEUE_ORDER_RE.test(raw)) {
        const order = Number(raw);
        if (Number.isSafeInteger(order)) {
          selections.push({ id, order });
          orderCounts.set(order, (orderCounts.get(order) || 0) + 1);
        }
      }
    }

    if (className.includes("LabyrinthPanel_supplyHover") && (hoverId < 0 || id < hoverId)) {
      hoverId = id;
    }
    if (className.includes("LabyrinthPanel_beaconPreview")) {
      previewCount += 1;
      if (!revealed && id !== total - 1) validPreviewCount += 1;
    }
  }

  if (filledCount !== total || !cells[0]?.visited) throw new Error("尚未读取到完整迷宫");

  const queue = selections
    .filter((entry) => orderCounts.get(entry.order) === 1)
    .sort((a, b) => a.order - b.order)
    .map((entry) => entry.id);

  const hovering = hoverId >= 0;

  const scope = grid.closest?.('[class*="LabyrinthPanel_activeRun"]')?.parentElement || doc;
  let beaconMode = false;
  let shroudMode = false;
  const supplies = scope?.querySelectorAll?.('[class*="LabyrinthPanel_supplyWithButton"]') || [];
  for (let i = 0; i < supplies.length; i += 1) {
    const supply = supplies[i];
    const buttons = supply.querySelectorAll?.("button") || [];
    let hasCancel = false;
    for (let j = 0; j < buttons.length; j += 1) {
      const btn = buttons[j];
      const cls = getClassString(btn);
      if (btn.textContent.trim() === "X" || cls.includes("Button_warning")) {
        hasCancel = true;
        break;
      }
    }
    if (!hasCancel) continue;
    const icons = supply.querySelectorAll?.("use,image,img") || [];
    for (let j = 0; j < icons.length; j += 1) {
      const ref =
        icons[j].getAttribute("href") || icons[j].getAttribute("xlink:href") || icons[j].getAttribute("src") || "";
      if (!beaconMode && BEACON_SUPPLY_RE.test(ref)) beaconMode = true;
      if (!shroudMode && SHROUD_SUPPLY_RE.test(ref)) shroudMode = true;
    }
    if (beaconMode && shroudMode) break;
  }
  if (!beaconMode && previewCount > 0) beaconMode = true;

  const beaconPreviewCount = beaconMode && previewCount > 0 ? validPreviewCount : beaconMode && hovering ? 0 : null;

  const labyrinth = state?.characterLabyrinth;
  const matched = matchRoomDataGrid(labyrinth?.roomData, size);
  const floor =
    matched && Number.isSafeInteger(labyrinth.currentFloor) && labyrinth.currentFloor > 0
      ? labyrinth.currentFloor
      : null;
  const floorKey =
    floor === null
      ? null
      : JSON.stringify([state?.character?.id ?? state?.characterId ?? "", labyrinth.startedAt ?? "", floor]);

  return {
    grid,
    nodes,
    size,
    cells,
    queue,
    floor,
    floorKey,
    beaconPreviewCount,
    beaconMode,
    shroudMode,
    beaconHover: beaconMode && hovering ? hoverId : null
  };
}

// 超轻量字符串拼接地图指纹（剥离悬停态与原生道具瞄准态，进入/退出瞄准走超轻悬停路径，零寻路重算）
export function computeMapFingerprint(map) {
  if (!map || !Array.isArray(map.cells)) return "";
  let sig = `${map.size}|${map.floor ?? ""}|${map.floorKey ?? ""}|q:${Array.isArray(map.queue) ? map.queue.join(",") : ""}|c:`;
  const cells = map.cells;
  for (let i = 0; i < cells.length; i += 1) {
    const c = cells[i];
    if (!c) {
      sig += ";";
      continue;
    }
    const flags =
      (c.visited ? 1 : 0) |
      (c.revealed ? 2 : 0) |
      (c.entered ? 4 : 0) |
      (c.failed ? 8 : 0) |
      (c.passable === true ? 16 : c.passable === false ? 32 : 0);
    const force = c.forceChance == null ? "" : `~${Math.round(c.forceChance * 1000)}`;
    sig += `${c.type[0] || "?"}${flags}:${c.label || ""}:${c.resource || ""}${force};`;
  }
  return sig;
}

export function computeMapHoverFingerprint(map) {
  return `${map?.beaconMode ? 1 : 0}${map?.shroudMode ? 1 : 0}|${map?.beaconHover ?? ""}|${map?.beaconPreviewCount ?? ""}`;
}

export const read = readMap;
