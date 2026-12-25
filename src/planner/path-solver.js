// 纯 ESM 迷宫基础寻路引擎：速通最短新格路线、斗篷破局与宝箱支线求解

export function neighbors(id, size) {
  const x = id % size;
  const y = (id / size) | 0;
  const out = [];
  if (x + 1 < size) out.push(id + 1);
  if (y + 1 < size) out.push(id + size);
  if (x > 0) out.push(id - 1);
  if (y > 0) out.push(id - size);
  return out;
}

export function normalize(input) {
  const { size, cells } = input;
  if (!Number.isInteger(size) || size < 2 || size > 20 || !Array.isArray(cells) || cells.length !== size * size) {
    throw new Error("地图尺寸或格子数量无效");
  }
  const types = ["unknown", "challenge", "treasure", "start", "exit"];
  const normalized = cells.map((c, id) => {
    if (!c || !types.includes(c.type) || ![true, false, null].includes(c.passable)) {
      throw new Error(`房间 ${id} 状态无效`);
    }
    if (typeof c.revealed !== "boolean" || typeof c.visited !== "boolean") {
      throw new Error("探索状态缺失");
    }
    if (c.visited && (!c.revealed || c.passable === false)) {
      throw new Error("已通关房间状态冲突");
    }
    return { ...c, entered: c.visited || c.entered === true };
  });
  if (!normalized[0].visited) throw new Error("尚未确认入口状态");
  return { size, cells: normalized };
}

const BITS = Array.from({ length: 400 }, (_, i) => 1n << BigInt(i));
const bit = (i) => (i < BITS.length ? BITS[i] : 1n << BigInt(i));

function popcountBigInt(mask) {
  let n = 0;
  while (mask) {
    mask &= mask - 1n;
    n += 1;
  }
  return n;
}

function distances(adj, costs, source, reverse = false) {
  const n = adj.length;
  const d = Array(n).fill(Infinity);
  const starts = Array.isArray(source) ? source : [source];
  const heapDist = [];
  const heapNode = [];

  const push = (dist, node) => {
    let i = heapDist.length;
    heapDist.push(dist);
    heapNode.push(node);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapDist[p] <= dist) break;
      heapDist[i] = heapDist[p];
      heapNode[i] = heapNode[p];
      i = p;
    }
    heapDist[i] = dist;
    heapNode[i] = node;
  };

  const pop = () => {
    const topNode = heapNode[0];
    const topDist = heapDist[0];
    const lastDist = heapDist.pop();
    const lastNode = heapNode.pop();
    const len = heapDist.length;
    if (len > 0) {
      let i = 0;
      const half = len >> 1;
      while (i < half) {
        let c = (i << 1) + 1;
        const r = c + 1;
        if (r < len && heapDist[r] < heapDist[c]) c = r;
        if (lastDist <= heapDist[c]) break;
        heapDist[i] = heapDist[c];
        heapNode[i] = heapNode[c];
        i = c;
      }
      heapDist[i] = lastDist;
      heapNode[i] = lastNode;
    }
    return [topDist, topNode];
  };

  for (const id of starts) {
    if (d[id] > 0) {
      d[id] = 0;
      push(0, id);
    }
  }

  while (heapDist.length) {
    const [du, u] = pop();
    if (du > d[u]) continue;
    for (const v of adj[u]) {
      const nd = du + (reverse ? costs[u] : costs[v]);
      if (nd < d[v]) {
        d[v] = nd;
        push(nd, v);
      }
    }
  }
  return d;
}

const canForce = (cell) =>
  cell.passable === false &&
  cell.type === "challenge" &&
  cell.revealed &&
  Number.isFinite(cell.forceChance) &&
  cell.forceChance > 0 &&
  cell.forceChance <= 1;

// 将连通零成本区域缩成单顶点，避免免费通行回路
function buildGraph(board, knownOnly, force = false) {
  const { size, cells } = board;
  const nodeOf = Array(cells.length).fill(-1);
  const nodes = [];

  const allowed = (id) =>
    (cells[id].passable !== false || (force && canForce(cells[id]))) &&
    (!knownOnly ||
      (cells[id].revealed &&
        (cells[id].visited ||
          cells[id].passable === true ||
          cells[id].type === "start" ||
          cells[id].type === "exit" ||
          cells[id].type === "treasure")));

  for (let id = 0; id < cells.length; id += 1) {
    if (nodeOf[id] !== -1 || !allowed(id)) continue;
    const index = nodes.length;
    const members = [id];
    nodeOf[id] = index;
    if (cells[id].entered && cells[id].passable !== false) {
      for (let k = 0; k < members.length; k += 1) {
        for (const v of neighbors(members[k], size)) {
          if (nodeOf[v] === -1 && allowed(v) && cells[v].entered && cells[v].passable !== false) {
            nodeOf[v] = index;
            members.push(v);
          }
        }
      }
    }
    nodes.push(members);
  }

  const adj = nodes.map(() => new Set());
  // 单次强行突破代价高于任意无斗篷简单路径的新开格总数
  const costs = nodes.map(
    (n) => (cells[n[0]].entered ? 0 : 1) + (cells[n[0]].passable === false ? cells.length + 1 : 0)
  );
  for (let id = 0; id < cells.length; id += 1) {
    if (nodeOf[id] >= 0) {
      for (const v of neighbors(id, size)) {
        if (nodeOf[v] >= 0 && nodeOf[v] !== nodeOf[id]) {
          adj[nodeOf[id]].add(nodeOf[v]);
        }
      }
    }
  }
  return { nodeOf, nodes, costs, adj: adj.map((s) => [...s]) };
}

// 预建 Int16Array 映射将节点位次查询由 O(L) 降为 O(1)
function expand(nodePath, g, board, target, source = 0) {
  const nodePos = new Int16Array(g.nodes.length);
  nodePos.fill(-1);
  for (let i = 0; i < nodePath.length; i += 1) {
    nodePos[nodePath[i]] = i;
  }

  const previous = new Int16Array(board.cells.length);
  previous.fill(-2);
  previous[source] = -1;
  const queue = [source];

  for (let k = 0; k < queue.length && previous[target] === -2; k += 1) {
    const u = queue[k];
    const a = nodePos[g.nodeOf[u]];
    for (const v of neighbors(u, board.size)) {
      if (previous[v] !== -2) continue;
      const nv = g.nodeOf[v];
      if (nv < 0) continue;
      const b = nodePos[nv];
      if (b >= 0 && (a === b || b === a + 1)) {
        previous[v] = u;
        queue.push(v);
      }
    }
  }

  if (previous[target] === -2) throw new Error("路线展开失败");
  const path = [];
  for (let u = target; u !== -1; u = previous[u]) path.push(u);
  return path.reverse();
}

function coverageMasks(board, path) {
  let direct = 0n;
  let opportunity = 0n;
  for (const id of path) {
    const nbrs = neighbors(id, board.size);
    if (!board.cells[id].revealed) direct |= bit(id);
    for (let i = 0; i < nbrs.length; i += 1) {
      const side = nbrs[i];
      const cell = board.cells[side];
      if (!cell.revealed) direct |= bit(side);
      // 未知格可能是宝箱；已知非宝箱挑战房不计为顺路外扩收获机会
      if (
        cell.passable === false ||
        cell.visited ||
        (cell.revealed && cell.type !== "treasure" && cell.type !== "unknown")
      ) {
        continue;
      }
      const outers = neighbors(side, board.size);
      for (let j = 0; j < outers.length; j += 1) {
        const outer = outers[j];
        if (!board.cells[outer].revealed) opportunity |= bit(outer);
      }
    }
  }
  return { direct, opportunity: opportunity | direct };
}

export function scoreRoute(board, path) {
  const { direct, opportunity } = coverageMasks(board, path);
  return {
    newRevealed: popcountBigInt(direct),
    opportunityReach: popcountBigInt(opportunity),
    extraOpportunity: popcountBigInt(opportunity & ~direct)
  };
}

export function planningOrigins(board, queue) {
  const { cells, size } = board;
  const connected = new Set();

  function connect(id) {
    const pending = [id];
    connected.add(id);
    for (let i = 0; i < pending.length; i += 1) {
      for (const next of neighbors(pending[i], size)) {
        if (!connected.has(next) && cells[next].visited) {
          connected.add(next);
          pending.push(next);
        }
      }
    }
  }

  connect(0);
  // 原生队列顺序生效：靠后的格子无法修补前面的断链；仅进入未通关不连通已清区域
  const planned = new Set();
  for (const id of Array.isArray(queue) ? queue : []) {
    if (!Number.isInteger(id) || !cells[id] || cells[id].passable === false || planned.has(id)) continue;
    if (!connected.has(id) && !neighbors(id, size).some((next) => connected.has(next))) continue;
    planned.add(id);
    connect(id);
  }

  // 一旦队列已有待处理房间，未排队的相邻白房不再作为免费起点
  const hasPendingQueue = [...planned].some((id) => !cells[id].visited);
  const sources = cells.flatMap((cell, id) =>
    connected.has(id) ||
    (!hasPendingQueue &&
      cell.type === "challenge" &&
      cell.revealed &&
      cell.passable === true &&
      neighbors(id, size).some((next) => connected.has(next)))
      ? [id]
      : []
  );
  return { sources, planned };
}

function solve(board, target, knownOnly, maxStates, source = 0, force = false, options = {}) {
  const committed = options.committed || [];
  const baseline = coverageMasks(board, committed);
  const sources = Array.isArray(source) ? source : [source];
  if (sources.includes(target)) {
    return {
      path: [target],
      source: target,
      newCells: [],
      cost: 0,
      ...scoreRoute(board, [...committed, target]),
      explorationOptimal: true,
      searchedStates: 1,
      uncertain: !board.cells[target].revealed,
      next: null
    };
  }

  const g = buildGraph(board, knownOnly, force);
  const starts = [...new Set(sources.map((id) => g.nodeOf[id]).filter((id) => id >= 0))];
  const end = g.nodeOf[target];
  if (!starts.length || end < 0) return null;

  const from = distances(g.adj, g.costs, starts);
  const to = distances(g.adj, g.costs, end, true);
  const cost = from[end];
  if (!Number.isFinite(cost)) return null;

  const coverage = g.nodes.map((members) => coverageMasks(board, members));
  const masks = coverage.map((c) => c.direct);
  const opportunities = coverage.map((c) => c.opportunity);
  const next = g.adj.map((list, u) => list.filter((v) => from[u] + g.costs[v] === from[v] && from[v] + to[v] === cost));

  const reliability = (path) =>
    path.reduce(
      (value, node) =>
        value * (board.cells[g.nodes[node][0]].passable === false ? board.cells[g.nodes[node][0]].forceChance : 1),
      1
    );

  let best = null;
  let bestReliability = -1;
  let bestScore = -1;
  let bestOpportunity = -1;
  let states = 0;
  let complete = true;

  function consider(path, direct, opportunity) {
    const score = popcountBigInt(direct);
    const potentialScore = popcountBigInt(opportunity);
    const chance = reliability(path);
    if (
      chance > bestReliability ||
      (chance === bestReliability &&
        (potentialScore > bestOpportunity || (potentialScore === bestOpportunity && score > bestScore)))
    ) {
      bestReliability = chance;
      bestOpportunity = potentialScore;
      bestScore = score;
      best = [...path];
    }
  }

  function seed(ids) {
    if (
      !Array.isArray(ids) ||
      !ids.length ||
      ids.at(-1) !== target ||
      ids.some(
        (id, i) =>
          !Number.isInteger(id) || !board.cells[id] || (i > 0 && !neighbors(ids[i - 1], board.size).includes(id))
      )
    ) {
      return;
    }
    const nodePath = [];
    for (const id of ids) {
      if (g.nodeOf[id] !== nodePath.at(-1)) nodePath.push(g.nodeOf[id]);
    }
    const originIndex = nodePath.findLastIndex((node) => starts.includes(node) && to[node] === cost);
    if (originIndex < 0) return;
    nodePath.splice(0, originIndex);
    if (
      nodePath.some((v) => v < 0) ||
      new Set(nodePath).size !== nodePath.length ||
      nodePath.some((v, i) => i > 0 && !next[nodePath[i - 1]].includes(v))
    ) {
      return;
    }
    let direct = baseline.direct;
    let potential = baseline.opportunity;
    for (const node of nodePath) {
      direct |= masks[node];
      potential |= opportunities[node];
    }
    consider(nodePath, direct, potential);
  }

  // 上一次路线可在完全打平时优先保留，但绝不覆盖连通性、成本或更优探索收益
  seed(options.preferredPath);

  const inPath = new Uint8Array(g.nodes.length);
  const candOppKey = new Int16Array(g.nodes.length);
  const candDirKey = new Int16Array(g.nodes.length);
  const dfsPath = [];

  function visit(u, mask, opportunity) {
    if (states >= maxStates) {
      complete = false;
      return;
    }
    states += 1;
    const combined = mask | masks[u];
    const potential = opportunity | opportunities[u];
    if (u === end) {
      consider(dfsPath, combined, potential);
      return;
    }

    const rawNext = next[u];
    const candidates = [];
    for (let i = 0; i < rawNext.length; i += 1) {
      const v = rawNext[i];
      if (!inPath[v]) candidates.push(v);
    }

    // 预计算排序键，避免比较器内重复执行 BigInt popcount
    if (candidates.length === 2) {
      const a = candidates[0];
      const b = candidates[1];
      const oa = popcountBigInt(opportunities[a] & ~potential);
      const ob = popcountBigInt(opportunities[b] & ~potential);
      let swap = ob > oa;
      if (ob === oa) {
        const da = popcountBigInt(masks[a] & ~combined);
        const db = popcountBigInt(masks[b] & ~combined);
        swap = db > da || (db === da && a > b);
      }
      if (swap) {
        candidates[0] = b;
        candidates[1] = a;
      }
    } else if (candidates.length > 2) {
      for (let i = 0; i < candidates.length; i += 1) {
        const v = candidates[i];
        candOppKey[v] = popcountBigInt(opportunities[v] & ~potential);
        candDirKey[v] = popcountBigInt(masks[v] & ~combined);
      }
      candidates.sort((a, b) => candOppKey[b] - candOppKey[a] || candDirKey[b] - candDirKey[a] || a - b);
    }

    for (let i = 0; i < candidates.length; i += 1) {
      const v = candidates[i];
      inPath[v] = 1;
      dfsPath.push(v);
      visit(v, combined, potential);
      dfsPath.pop();
      inPath[v] = 0;
      if (!complete) break;
    }
  }

  // 在有限状态 DFS 前预置内部走廊种子，避免大图把预算耗尽在贴边分支上
  if (!knownOnly && sources.includes(0) && target === board.cells.length - 1) {
    const n = board.size;
    for (let x = 1; x < n - 1; x += 1) {
      for (let y = 1; y < n - 1; y += 1) {
        for (const transpose of [false, true]) {
          const points = [
            [0, 0],
            [x, 0],
            [x, y],
            [n - 2, y],
            [n - 2, n - 1],
            [n - 1, n - 1]
          ];
          const ids = [0];
          for (let k = 1; k < points.length; k += 1) {
            let [a, b] = points[k - 1];
            const [c, d] = points[k];
            while (a !== c || b !== d) {
              if (a !== c) a += Math.sign(c - a);
              else b += Math.sign(d - b);
              ids.push(transpose ? a * n + b : b * n + a);
            }
          }
          seed(ids);
        }
      }
    }
  }

  for (const start of starts) {
    if (to[start] === cost) {
      inPath[start] = 1;
      dfsPath.push(start);
      visit(start, baseline.direct, baseline.opportunity);
      dfsPath.pop();
      inPath[start] = 0;
    }
  }

  // 即使 DFS 达到上限，仍通过最短 DAG BFS 兜底返回一条最小成本路线
  if (!best) {
    const queue = starts.filter((id) => to[id] === cost).map((id) => [id]);
    const seen = new Set(queue.map(([id]) => id));
    for (let head = 0; head < queue.length; head += 1) {
      const p = queue[head];
      const u = p.at(-1);
      if (u === end) {
        best = p;
        break;
      }
      for (const v of next[u]) {
        if (!seen.has(v)) {
          seen.add(v);
          queue.push([...p, v]);
        }
      }
    }
  }

  const origin = sources.find((id) => g.nodeOf[id] === best[0]);
  const path = expand(best, g, board, target, origin);
  const score = scoreRoute(board, [...committed, ...best.flatMap((node) => g.nodes[node])]);
  const newCells = path.slice(1).filter((id) => !board.cells[id].entered);
  return {
    path,
    source: origin,
    newCells,
    cost: newCells.length,
    ...score,
    explorationOptimal: complete,
    searchedStates: states,
    uncertain: path.some(
      (id) =>
        !board.cells[id].revealed ||
        (board.cells[id].type === "challenge" && !board.cells[id].visited && board.cells[id].passable !== true)
    ),
    next: path.slice(1).find((id) => !board.cells[id].visited) ?? null
  };
}

export function plan(input, options = {}) {
  const board = normalize(input);
  const limit = options.maxStates ?? 20000;
  if (!Number.isInteger(limit) || limit < 1 || limit > 200000) throw new Error("搜索上限无效");

  const { sources, planned } = planningOrigins(board, input.queue);
  const scoring = { committed: [...planned], preferredPath: options.preferredPath };
  let main = solve(board, board.cells.length - 1, false, limit, sources, false, scoring);
  let breakthrough = null;
  let forceStatus = "";

  if (!main && input.forcePlanningEnabled) {
    breakthrough = solve(board, board.cells.length - 1, false, limit, sources, true, scoring);
    if (breakthrough) {
      const forcedRooms = [...new Set(breakthrough.path.filter((id) => board.cells[id].passable === false))];
      Object.assign(breakthrough, {
        forcedRooms,
        forceCount: forcedRooms.length,
        forceSuccess: forcedRooms.reduce((chance, id) => chance * board.cells[id].forceChance, 1),
        availableShrouds: Number.isInteger(input.shroudCount) && input.shroudCount >= 0 ? input.shroudCount : null
      });
      if (breakthrough.availableShrouds !== null && breakthrough.forceCount <= breakthrough.availableShrouds) {
        main = breakthrough;
        forceStatus = "ready";
      } else {
        forceStatus = breakthrough.availableShrouds === null ? "unknown-count" : "insufficient";
      }
    } else {
      forceStatus = input.shroudInfoKnown ? "ineligible" : "unknown-item";
    }
  }

  if (main && main !== breakthrough) {
    Object.assign(main, { forcedRooms: [], forceCount: 0, forceSuccess: 1 });
  }

  const treasures = [];
  board.cells.forEach((c, id) => {
    if (c.type === "treasure" && c.revealed && !c.visited && !planned.has(id) && !main?.path.includes(id)) {
      const route = solve(board, id, true, 1, sources);
      if (route) treasures.push({ target: id, ...route });
    }
  });
  treasures.sort((a, b) => a.cost - b.cost || a.target - b.target);
  return { main, treasures, breakthrough, forceStatus };
}
