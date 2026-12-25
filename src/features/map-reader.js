// 可见迷宫地图 DOM 读取器与超轻量指纹签名：
// - 复用 src/core/utils.js 的 matchRoomDataGrid；
// - 严格只读取可见 DOM 格（绝不偷读隐藏房间内容），按游戏原生红白等级标记判断可通性，保留原生排队顺序；
// - 新增 computeMapFingerprint(map) 字符串拼接签名，取代原先每秒 3 次 JSON.stringify(map.cells)。

import { matchRoomDataGrid } from "../core/utils.js";

export function readMap(doc, state = null) {
  if (!doc || typeof doc.querySelector !== "function") return null;
  const grid = doc.querySelector('[class*="LabyrinthPanel_roomGrid"]');
  if (!grid) return null;
  const elements = [...grid.querySelectorAll("[data-room-x][data-room-y]")];
  const size = Math.sqrt(elements.length);
  if (!Number.isInteger(size) || size < 2 || size > 20) throw new Error("迷宫网格结构不完整");

  const total = size * size;
  const cells = Array(total);
  const nodes = Array(total);

  for (let i = 0; i < elements.length; i += 1) {
    const element = elements[i];
    const x = Number(element.dataset.roomX);
    const y = Number(element.dataset.roomY);
    const id = y * size + x;
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= size || y < 0 || y >= size || cells[id]) {
      throw new Error("迷宫格子坐标无效");
    }
    const className = String(element.className || "");
    const visited = className.includes("LabyrinthPanel_clearedRoom");
    const icon = element.querySelector('[class*="LabyrinthPanel_roomIcon"]');
    const resource = icon
      ? [...icon.querySelectorAll("use,image,img")]
          .map((e) => e.getAttribute("href") || e.getAttribute("xlink:href") || e.getAttribute("src") || "")
          .join(" ")
      : "";
    const levelNode = element.querySelector('[class*="LabyrinthPanel_roomLevel"]');
    const level = levelNode?.textContent || "";
    const trimmedLevel = level.trim();
    const blocked = String(levelNode?.className || "").includes("LabyrinthPanel_roomLevelWarning");
    const revealed = visited || id === 0 || Boolean(level) || Boolean(icon && id !== total - 1);
    const type =
      id === 0
        ? "start"
        : id === total - 1
          ? "exit"
          : /(?:#|\/)loot(?:\.|$|\s)/i.test(resource)
            ? "treasure"
            : level || icon
              ? "challenge"
              : "unknown";
    const failed = Boolean(element.querySelector('[class*="LabyrinthPanel_roomFailCount"]'));
    cells[id] = {
      type,
      visited,
      revealed,
      entered: visited || failed || Boolean(element.querySelector('[class*="LabyrinthPanel_roomEntered"]')),
      failed,
      passable:
        visited || type === "start" || type === "exit" || type === "treasure" ? true : trimmedLevel ? !blocked : null,
      label: trimmedLevel,
      resource
    };
    nodes[id] = element;
  }

  if (cells.some((c) => !c) || !cells[0]?.visited) throw new Error("尚未读取到完整迷宫");

  // 仅读取带唯一正整数序号的原生队列选择，保留原生顺序
  const selections = [];
  const orderCounts = new Map();
  for (let id = 0; id < nodes.length; id += 1) {
    const raw = nodes[id].querySelector('[class*="LabyrinthPanel_queueNumber"]')?.textContent.trim() || "";
    if (/^[1-9]\d*$/.test(raw)) {
      const order = Number(raw);
      if (Number.isSafeInteger(order)) {
        selections.push({ id, order });
        orderCounts.set(order, (orderCounts.get(order) || 0) + 1);
      }
    }
  }
  const queue = selections
    .filter((entry) => orderCounts.get(entry.order) === 1)
    .sort((a, b) => a.order - b.order)
    .map((entry) => entry.id);

  let previewCount = 0;
  let hoverId = -1;
  for (let id = 0; id < nodes.length; id += 1) {
    const cls = String(nodes[id].className || "");
    if (hoverId < 0 && cls.includes("LabyrinthPanel_supplyHover")) hoverId = id;
    if (cls.includes("LabyrinthPanel_beaconPreview")) previewCount += 1;
  }
  const hovering = hoverId >= 0;

  const scope = grid.closest?.('[class*="LabyrinthPanel_activeRun"]')?.parentElement || doc;
  const hasSupplyCancel = (pattern) =>
    [...(scope.querySelectorAll?.('[class*="LabyrinthPanel_supplyWithButton"]') || [])].some(
      (supply) =>
        [...supply.querySelectorAll("use,image,img")].some((icon) =>
          pattern.test(icon.getAttribute("href") || icon.getAttribute("xlink:href") || icon.getAttribute("src") || "")
        ) && [...supply.querySelectorAll("button")].some((button) => button.textContent.trim() === "X")
    );
  const beaconMode = hasSupplyCancel(/(?:#|\/)[a-z_]+_beacon(?:\.|$)/);
  const shroudMode = hasSupplyCancel(/(?:#|\/)[a-z_]+_shroud(?:\.|$)/);

  let beaconPreviewCount = null;
  if (beaconMode && previewCount > 0) {
    let validPreview = 0;
    for (let id = 0; id < nodes.length; id += 1) {
      if (
        String(nodes[id].className || "").includes("LabyrinthPanel_beaconPreview") &&
        !cells[id].revealed &&
        id !== total - 1
      ) {
        validPreview += 1;
      }
    }
    beaconPreviewCount = validPreview;
  } else if (beaconMode && hovering) {
    beaconPreviewCount = 0;
  }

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

// 超轻量字符串拼接地图指纹（取代高频 JSON.stringify(map.cells)）
export function computeMapFingerprint(map) {
  if (!map || !Array.isArray(map.cells)) return "";
  let sig = `${map.size}|${map.floor ?? ""}|${map.floorKey ?? ""}|${map.beaconMode ? 1 : 0}${map.shroudMode ? 1 : 0}|${map.beaconHover ?? ""}|${map.beaconPreviewCount ?? ""}|q:${Array.isArray(map.queue) ? map.queue.join(",") : ""}|c:`;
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

export const read = readMap;
