# 架构说明

当前运行时零 npm 依赖；开发期仅使用 Rollup（`minify: false`，扁平可读 IIFE，自动 Tree-shaking）与 ESLint / Prettier / Playwright。构建按静态 ESM 依赖图确定性输出，不含时间戳，同样输入生成相同字节。`package.json` 是版本来源，锁文件与其保持一致；全局只读实例句柄为 `globalThis.__mwiLabyrinthAssistant`。

## 7 层单向分层目录（`src/`）

- `src/core/`：基础设施与共享原语（零业务）
  - `config.js`：统一常量、存储键、DOM ID/类名与简体中文文案。
  - `utils.js`：数值、容器、128 位哈希、网格邻域、二项分布、路径键与角色隔离存储。
  - `lz-decompress.js`：精简 LZString 解压子集（兼容游戏 `initClientData` 与历史挑战档案）与浏览器原生 `CompressionStream("gzip")` 辅助。
  - `idb-client.js`：统一 IndexedDB 并发打开、版本变更与事务包装。
  - `ws-bus.js`：唯一被动 WebSocket 收/发观察总线（单次 `JSON.parse` + 单次状态快照分发，销毁时不覆盖第三方后装钩子，绝不主动发送请求）。
  - `dom-scheduler.js`：唯一 `MutationObserver` 与自适应心跳调度器（非迷宫态降频休眠，rAF 帧合批，忽略自有 DOM 节点，`pauseWhile` 防自激）。
- `src/game/`：单一权威游戏数据层
  - `state-reader.js`：唯一 React Fiber 遍历（含短时负缓存）、`initClientData` 解压缓存与 `buildCombatGameDataSubset()` 战斗最小子集裁剪。
  - `character-snapshot.js`：统一共享角色、配装（缺件保留当前穿戴槽位、双手与主副手互斥）、符石、补给箱、升级、房屋、成就、公会祭坛与社区 Buff 快照。
  - `fingerprint.js`：基于共享快照的 128 位分域局部指纹与变更追踪器。
  - `game-timing.js`：仅静态解析客户端旅行耗时常量，不执行下载源码。
- `src/engine/`：纯计算与模拟引擎（零 DOM）
  - `combat-assets.js`：固定 WASM、Worker 与仅 4 张引擎专有元表（与游戏 `initClientData` 重复的静态目录已剥离，离线测试夹具位于 `test/fixtures/combat-game-data.json`）。
  - `combat-worker-pool.js`：原生 `runBatch` Transferable 零拷贝线程池、`WebAssembly.Module` 共享预编译、自适应并发退避与 60s 空闲释放。
  - `combat-stats.js`：16×Float64 曲线布局、Chan 并行矩合并、Wilson 区间、自适应精化与战斗经验汇总。
  - `skilling-solver.js`：零分配双缓冲精确 DP 与强化 +5 标量展开求解器。
  - `curve-store.js` / `curve-engine.js`：复用 `idb-client` 的 `mwi-labyrinth:curve-store:v1` 曲线仓库与 P0/P1/P2 跨怪共享流水线调度器。
  - `combat-runner.js` / `experience-policy.js` / `restart-model.js`：战斗曲线评估、经验效率区间扫描、生活精确重开 DP 与战斗 WASM 续算更新理论决策（含 8s 宽限、Wilson <1%、迟滞与连续 2 次确认护栏）。
- `src/planner/`：路径与收益规划域（零 DOM、纯函数）
  - `path-solver.js`：速通寻路与唯一 `planningOrigins`（$O(1)$ 节点位置表与预计算排序键）。
  - `rules.js` / `beacons.js` / `steiner.js` / `belief.js` / `rollout.js` / `route-plan.js` / `plan-helpers.js`：共享运行时规则核（吸收斗篷公式）、无堆分配 8×8 探照灯分支定界、带自动内存收缩的 Steiner DP、rollout 零 UI 统计快路径信念状态、并行分片 Rollout & VOI 与统一 `RoutePlan` 适配。
  - `worker-entry.js` / `worker-source.js` / `worker-host.js`：由 `tools/build.mjs` 独立编译为多行可读 Worker IIFE 模板注入宿主，`prepareContext` 下沉 Worker 执行，取消改软中断不杀热线程，保留共享调度器与规范序 Chan 合并。
- `src/live/`：实时状态、日志与档案
  - `combat-tracker.js` / `progress-tracker.js`：统一被动 WS 战斗与生活/强化实时状态追踪、3 种下轮结果前置缓存与 120ms 防抖 4000 场 WASM 续算。
  - `quick-restart.js`：单次点击 1 步安全快速重开循环（绝不自动连发）。
  - `room-log.js` / `archive.js`：分离进行中会话与历史日志；挑战档案新档使用原生 `gzip-v2` 并在读取时双兼容历史 `lz-string-utf16`。
- `src/features/`：业务功能域
  - `map-reader.js`（含轻量 `computeMapFingerprint`）、`annotations.js`、`automation-solver.js`、`tokens.js`（仅保留现役迷宫商店预算条核心）、`external-bridge.js`（统一主备域探活、`postMessage` 握手、只读已查看队友导出与侧栏双入口）、`results-store.js`（250ms 防抖合批落盘并剥离 `detailPreview`）。
- `src/ui/` 与 `src/main.js`：声明式视图与唯一组装入口
  - `theme.js`：全仓唯一统一样式表（合并全部有效样式、消除覆写冲突）。
  - `floating-window.js`（rAF 读写分离拖拽基件）、`tooltip.js`（结构化房间详情直渲与轻量委托）、`planner-panel.js`、`beacon-view.js`、`annotation-view.js`（脏格增量更新 + SVG 路径复用）、`deep-planner-view.js`、`automation-view.js`（直出最终平铺控制条 + 点击“编辑”预填）、`distribution-view.js`、`history-view.js`（按 `renderRevision` 增量刷新且全明细展开不折叠）、`token-view.js`、`companion-tools.js`。
  - `main.js`：唯一入口组装、重复加载防重入与完整销毁清理。

## 构建门禁与离线工具

- `tools/verify-repository.mjs` 在常规产物与历史哈希校验基础上，强制检查：**无未参与 Rollup 构建的孤儿源码**、**正式脚本严格低于 Greasy Fork 2 MiB（`2,097,152` 字符/字节）硬上限**、**无触发 Greasy Fork 压缩代码拦截的超长 `function` 行**。
- 仅离线沙盒与回测使用的扩展规则及 3D 价值表位于 `tools/harness/sandbox/rules-ext.js`，不进入运行时脚本。
