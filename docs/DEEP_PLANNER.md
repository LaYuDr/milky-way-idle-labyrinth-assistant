# 收益规划（路线规划 · 收益策略）

收益规划作为路线规划的“收益”策略面向迷宫高层（尤其是第 9 层及以上），在“只读、只建议”的边界下综合决策探照灯落点、斗篷使用、宝箱绕路与出口路线。与“速通”策略共用同一套输入、共享起点/队列规则（`core.planningOrigins`）、统一结果结构 `RoutePlan`（`src/planner/route-plan.js`）、单一路径标记（`.mwi-lab-route`）和探照灯菜单上限；默认不自动开启，由玩家在路线卡的“隐藏 / 速通 / 收益”三选一中手动选择，仅作用于当前层。

## 一、规则依据与真实档案校准

核心规则提取自公开客户端源码（`.workbench/game-readable.js`）与官方指南原文，并由共享纯模块 [src/planner/rules.js](file:///Users/layu/Documents/银河奶牛/迷宫助手/src/planner/rules.js) 统一供运行时规划器与本地沙盒复用，避免两套规则分叉。

### 1.1 已确认并经真实档案核对的机制

基于 20 场真实挑战、106 层楼档案的逐事件回放（8,032 / 8,032 项校验 100.000% 一致，报告留存于本地 `.workbench/real-archive-replay-report.md`）：

- **网格与范围**：第 1–4 层为 4×4 至 7×7，第 5 层起 8×8；入口 `(0,0)`、出口 `(N−1,N−1)`；宝箱数 `min(F, 6)`；层内等级严格落入 `[20F, 20F+20]`（1,639 个未通关挑战房 0 越界，纯探照灯无偏样本均匀性检验 χ²=26.12 < 31.41）。
- **可排队性与孤岛吸收**：严格移植 `isRoomPathable`，支持队列链经 BFS 吸收相邻已通关孤岛；迷雾格可排队；红房能否手动排队取决于游戏设置“手动路径忽略跳过阈值”。
- **揭示触发**：仅通关后揭示四邻（1,246 次进入未通关事件 0 次揭示四邻）；**斗篷清除必定揭示四邻**（20/20 实证确认），且**斗篷不消耗火把**（0/76 实证确认）。
- **火把规则**：首次进入挑战房、宝箱房和出口房均计 1 个火把，享受保留率（基础 0%、进阶 10%、专家 20%；1,978 次计费进入经验保留率 19.11%）；服务端对宝箱/出口不递增 `entryCount`；失败重试不重复消耗火把（0/271 实证确认）。
- **斗篷规则**：目标须可见、未通关且为生活/战斗房，不要求相邻；成功率 `1 − min(0.02·(L − cap), 1)`，上限基础 50 / 进阶 100 / 专家 999。第 11 层（220–240）仅专家斗篷有效且成功率为 100%。
- **探照灯规则**：基础十字 5 格 / 进阶 3×3 共 9 格 / 专家菱形 13 格；裁边并排除出口与已可见格。
- **房型与奖励公式**：生活/战斗实测 48.66% / 51.34%，20 房型均匀性检验通过；官方指南末尾 `<heading>Formulas</heading>` 明确给出挑战房、宝箱与出口的代币/紫盒/精炼宝箱期望公式。

### 1.2 变体开关及当前默认值

所有未公开或尚缺实测样本的服务端细节均在 `src/planner/rules.js` 的 `DEFAULT_VARIANTS` 中参数化：

| 变体开关                     | 当前默认值           | 校准状态                                      |
| ---------------------------- | -------------------- | --------------------------------------------- |
| `shroudRevealsNeighbors`     | `true`               | 已由真实档案确认（20/20）                     |
| `shroudConsumesTorch`        | `false`              | 已由真实档案确认（0/76）                      |
| `shroudFailConsumes`         | `true`               | 未核实（真实档案 76 次斗篷 0 失败样本）       |
| `shroudFailReveals`          | `false`              | 未核实（无失败样本）                          |
| `treasureConsumesTorch`      | `true`               | 已由真实档案确认（296 次宝箱）                |
| `exitConsumesTorch`          | `true`               | 已由真实档案确认（81 次出口）                 |
| `revealNeighborsOn`          | `"clear"`            | 已由真实档案确认（1,246 次进入未通关 0 揭示） |
| `levelDistribution`          | `"uniform"`          | 与无偏探照灯样本 χ² 检验一致                  |
| `skillingCombatRatio`        | `0.5`                | 与实测 48.66% / 51.34% 一致                   |
| `roomTypeWeights`            | `null`（均匀）       | 与 10 生活/10 战斗卡方检验一致                |
| `treasurePlacement`          | `"uniform"`          | 无偏探照灯样本未见明显偏斜                    |
| `guaranteePathWithoutShroud` | `false`              | 保守默认，未核实                              |
| `treasureBoxesCoupled`       | `true`               | 宝箱双紫盒是否同掷，未核实                    |
| `refundUnusedSupplies`       | `false`              | 未用补给离场是否返还，未核实（双口径支持）    |
| `manualRetryCap`             | `Infinity`           | 真实档案观察到单房最高失败 17 次，未见硬上限  |
| `fullAutoTieBreak`           | `"distance_then_id"` | 全自动同类房间平局顺序，待进一步校准          |

## 二、核心算法

1. **A 层与共享起点（`src/planner/steiner.js`、`src/planner/route-plan.js`）**：复用 `core.planningOrigins` 将已通关连通区与合法原生队列收缩为根节点，支持根节点外必选节点 `requiredIds`，已清孤岛视为零权节点。以节点加权、带奖励、带斗篷预算维度的 Dreyfus–Wagner DP 求解 `dp[S][v][k]`，在 Dijkstra 松弛阶段加入单调 Pareto 剪枝，内置三条支配规则、终点边际成本计算 `dp[S∪{t}] − dp[S]` 及执行顺序推导（按队列上限分段并展示“本段可一次排入：1–k”）。
2. **信念模型与胜率接口（`src/planner/belief.js`、`src/calculator/room-results.js`）**：通过房间计算只读接口 `getRoomEvaluations(floorKey)` 直接读取缓存的 `{p, t_s, t_f, σ, queueable}`（不再解析胜率角标 DOM）；未计算房间回退 20 种房型在 `U[20F, 20F+20]` 上的离散混合先验，结合界面宝箱剩余数做精确隐藏宝箱计数约束 `H = 剩余 − 已见未领`。
3. **B 层并行 Rollout 与探照灯 VOI（`src/planner/rollout.js`）**：按粒子索引确定性分片执行共同随机数（CRN）Rollout、连续减半与 Chan 精确并行方差合并，确保 1 路 / 4 路 / 全核结果逐位一致；探照灯遵循“筛选决策相关落点 → 粒子粗估 → Rollout 精估”，严格遵守探照灯菜单“规划数量”上限（支持超库存解锁），仅在 `VOI > κ_b + μ_b` 时推荐使用；非地图/队列变化场景下新推荐期望值须超过当前置信区间上界才替换（防抖动）。
4. **C 层价值折算与跨层价值表（`src/planner/values.js`）**：统一使用代币当量口径、火把期望消耗 `1 − 保留率`、3D 保序回归单调化的跨层价值表 `V_f(s, b, t)` 及差分影子价格 `μ`。

## 三、口径、交互与安全边界

- **价格口径**：默认且仅使用**预算内纯奖励（代币当量）**。
- **时间价值 `λ_time`**：默认 `0`（仅看奖励与资源）。
- **可磨红房**：仅当读到游戏设置“手动路径忽略跳过阈值 = 是”时纳入主推荐；否则在对比表单独列一行“开忽略跳过”供参考，绝不修改游戏设置。
- **跨层价值表**：由沙盒 CLI（`node tools/sandbox-cli.mjs --mode value-table`）离线逆推并导出 JSON；若角色存储中存在对应价值表则自动读取，否则使用默认影子价格兜底。
- **沙盒网页导出命令说明**：`tools/harness/sandbox/engine.js` 保留供用户在浏览器控制台手动运行的只读 `WEBPAGE_EXPORT_SNIPPET`（仅读取角色属性与白名单设置并复制 JSON 供本地沙盒导入）；助手内不提供导出功能，也不扩展 `challenge-archive` 白名单字段。
- **只读、全核池与隔离**：计算全部放在 Blob Web Worker 全核池（`src/runtime/deep-planner-worker.js`，大小默认取 `navigator.hardwareConcurrency`，支持界面切换“全核 / 留一核”，保留内存档位上限与卡顿每次降 1 路），与战斗计算共用 `MwiLabyrinthScheduler` 调度器（收益规划优先、暂停新战斗任务派发，面板关闭 60 秒后释放空闲线程）；默认在 1 秒时间预算内按波次精化粒子并支持代号作废。界面渲染全部由 `planner-view.js` 读取 `RoutePlan` 统一绘制（单一 `.mwi-lab-route` 样式），探照灯菜单保持常显并按策略展示对应口径。策略覆盖保存于 `mwi-labyrinth:route-display:v2`，并发模式保存于 `mwi-labyrinth:planner-concurrency:v1`，价值表按角色隔离存储于 `mwi-labyrinth:deep-planner:value-table:v1:character:<角色ID>`；宝箱计数交叉校验不一致时暂停推荐；规划期间不点击页面、不改队列、发送 WebSocket 消息数为 0。

## 四、已知局限

- 离线沙盒与浏览器矩阵均为夹具验收，不替代真实游戏对局验收。
- 中低阶斗篷失败语义、宝箱是否额外掉落补给/增益、离场未用补给是否返还，以及真实战斗胜率曲线偏差，仍有待后续实测样本进一步校准。
- 若本层房间胜率尚未通过“计算迷宫”算出，规划器将暂按红白先验估算并提示用户先计算本层。
