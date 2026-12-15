# 架构说明

当前不引入运行时 npm 依赖。构建按 `tools/runtime-sources.mjs` 的显式顺序拼接源码；没有构建时间戳，同样的输入生成相同字节。
`package.json` 是版本来源，锁文件与其保持一致。脚本名为“迷宫助手”，包名为 `milky-way-idle-labyrinth-assistant`，全局实例为 `__mwiLabyrinthAssistant`。

路径规划使用 `src/core.js`、`src/runtime/map-reader.js` 和 `src/ui/planner-view.js`。每秒读取当前可见地图，数据或节点改变时才计算和绘制；隐藏页面暂停读取。`core.js` 的 `planningOrigins` 统一筛选连通已通关区、有序队列及相邻白房，供主路、道具破局和宝箱支线使用；`map-reader.js` 保留原生队列顺序，不读取隐藏房间。

房间计算在 `src/calculator/` 中按功能拆分：配置与文案、游戏数据适配、生活概率、战斗引擎和角色适配、实时进度、推荐等级、悬浮详情、日志、胜率分布、外部模拟器桥接与生命周期。各模块注册初始化函数，共用单个实例的 `ctx`；源码可单独解析和静态检查，不通过动态代码生成拼接模块。`simulation-cache.js` 管理有容量上限的本地战斗样本数据库；`combat-engine.js` 按完整输入指纹复用并校验样本，展示快照仍由原有结果模块管理。`restart.js` 为独立纯计算，不依赖页面或存储。`integration.js` 负责与本项目的状态失效、侧栏中的计算区域和重开提示衔接。

`src/vendor/compression.js` 是内置压缩库。`src/userscript.js` 最后执行，统一启动及销毁路径规划和房间计算。房间计算读取 React 状态和 `initClientData`，被动拦截已有进度消息；不会发起游戏请求。销毁时清理 Worker、待处理 Promise、定时器、监听器、自有节点；只有原型 getter 仍是本实例安装的版本时才恢复它，不覆盖后来安装的第三方钩子。

路径规划与胜率估算保持独立：估算结果不会改变红白房间的路线判断，也不会替用户修改游戏队列。外部模拟器入口遵循用户 2026-11-08 的明确授权，详见房间计算说明。

新增存储时使用独立前缀，并按服务器和角色隔离；未知、空值和零值需要区分。读取失败不能伪造等级或库存。只复用已确认的数据来源，不引入第二条竞争性的 WebSocket 拦截路径。

`references/`、`.workbench/` 和旧插件都不属于构建输入。正式产物不包含本机服务地址；开发加载器单独申请本机读取权限。

`ui/sidebar.js` 识别右侧原生页签栏，提供路线与计算、房间推荐两个内容槽（同页上下排列），并管理页签选择、其他助手激活通知及销毁恢复。`planner-view.js` 通过 `calculationHost(grid)` 提供计算区挂载位置；`userscript.js` 将这个接口传给计算实例。控制区在侧栏内正常排版，日志和分布详情窗仍按需打开。

`experience-policy.js` 提供无 DOM 的经验效率公式与非单调等级区间扫描；`experience.js` 负责角色隔离的经验目标、界面及与原推荐流程的衔接。普通房间预览和批量扫描使用同一公式，扫描只计算必要统计量。

推荐预填由 `src/ui/recommendation-prefill.js` 处理点击编辑及一次性草稿写入，`src/calculator/prefill.js` 适配三种推荐值、开关存储及生命周期，不保存游戏设置。

`ui/theme.js` 提供所有自有窗口的共享样式，限定命名空间，不修改原生游戏操作。`calculator/presentation.js` 负责房间推荐平铺布局、主窗口设置折叠和预览信息层次；保留原计算事件与状态控制，销毁后不再访问 DOM。

`calculator/archive-model.js` 是独立的字段筛选、事件合并和压缩模型；`archive-store.js` 按层写入 IndexedDB，通过同一事务合并挑战元数据和压缩记录；`archive.js` 负责角色识别、采集和生命周期。接收消息复用 `live-progress.js` 的现有钩子，发送方向仅增加白名单命令的被动观察，不改变消息。页面隐藏时仍保留后台采集；销毁时停止采集、恢复自有钩子并尝试提交待写队列。该档案不依赖旧房间日志，不向计算和推荐提供输入。

代币功能由 `tokens/model.js` 提供成本、预算和收入合并的纯计算，`tokens/store.js` 用独立 IndexedDB 原子保存角色方案与收入；`calculator/tokens.js` 读取现有游戏状态、复用接收消息钩子并管理保存重试。`ui/token-view.js` 直接挂载在游戏原生“迷宫商店”页中，提供底部吸底紧凑预算条、已选清单及原商品卡片上的加减小按钮，不修改 React 状态、不触发商店购买，不设独立页签。详见 `TOKENS.md`。

## 当前布局（2026-11-11 撤回页签迁移）

默认恢复原位置：路线与计算在地图旁，房间推荐在原生自动化页，代币规划轻量内联在原生迷宫商店内。右侧布局实现保留，`src/ui/sidebar.js` 的 `enabled` 默认是 `false`；改为 `true` 后重建即可切回。`tools/browser-layout-restore.mjs` 检查默认布局，`tools/browser-sidebar.mjs` 显式开启右侧布局进行回归。此说明替代前文的默认右侧布局描述。

0.12.5：档案保持原数据库与键，压缩值改为兼容读取旧格式的事件分块，合并过程只处理尾部数据；单事务合并相邻同层队列，提交后才移除。房间结果以所属角色快照合批保存，底层存储接口可显式指定角色供延迟提交使用。经验设置保存失败保留各角色草稿并支持读回校验与重试。代币视图提供可见性与打开通知，目录缓存按角色、升级、商店数据和原生标签变化更新；计算面板监听过滤迷宫外变动，隐藏且空闲时不执行完整刷新。

## 1~300 级曲线表与高性能计算引擎

新增四个独立计算模块并列入 `tools/runtime-sources.mjs`：

- `src/calculator/combat-stats.js`：无 DOM 纯计算模块，定义 16 × Float64（128 字节/级）的紧凑曲线二进制布局、确定性子种子分块计划、Chan 并行二阶矩与协矩精确合并公式，以及过渡区（`±15` 级缓冲与异常跳变）自适应精化区间选择。
- `src/calculator/curve-store.js`：独立本地 IndexedDB 仓库 `mwi-labyrinth:curve-store:v1`，按角色与怪物配装指纹直接存取整张 `ArrayBuffer` 曲线表，支持防抖合批写入、LRU 淘汰与损坏回退。
- `src/calculator/profile-fingerprint.js`：按 10 种生活技能与 10 种迷宫怪物独立提取规范化能力快照并计算同步 128 位指纹，实现局部属性变更检测（无关技能升级、经验条小数增长、楼层切换与跳过线变化均不触发重算）。
- `src/calculator/curve-engine.js`：统一生活与战斗 1~300+ 级曲线表管理、P0/P1/P2 三级优先级调度器、迷宫页门控的后台两阶段自适应预计算，以及战斗房四项升级收益的悬停按需多核分块计算。

`skilling.js` 升级为零分配双缓冲精确 DP 与强化 +5 标量展开求解器，并维护 1~300+ 级内存生活曲线表；`combat-engine.js` 在不改动固定上游资产字节的前提下，通过前置 Worker 垫片实现进度消息节流（80ms）、`WebAssembly.Module` 主线程共享预编译、`runBatch` 零拷贝批处理、优先级队列抢占与 60 秒热保活线程池。

## 统一路线规划（速通 / 收益）

路线规划将旧版速通寻路（`src/core.js`）与收益规划（`src/planner/*`）整合为单一入口与单一渲染管线，并列入 `tools/runtime-sources.mjs`（详见 `docs/PATH_PLANNING.md` 与 `docs/DEEP_PLANNER.md`）：

- `src/core.js`：保持速通寻路算法不变，导出 `planningOrigins` 作为速通与收益两条引擎的唯一连通起点/队列规则来源。
- `src/planner/route-plan.js`：无 DOM 纯函数模块，定义统一结果结构 `RoutePlan`、速通/收益适配器、收益策略四级执行顺序推导与队列分段、本层默认策略四规则、`route-display:v1 → v2` 存储迁移、条件建议提示判定及置信上界防抖动判定。
- `src/planner/rules.js`：无 DOM 共享规则内核（移植客户端 `isRoomPathable` 含孤岛吸收、`isValidShroudTarget`、`getShroudSuccessRate`、`getBeaconRevealRooms`、`wouldRoomBeSkipped`、`canMakeAdditionalProgress`、`getGridSize`），内置 16 项服务端变体开关与计数器式随机流，同时供运行时与本地沙盒共用。
- `src/planner/steiner.js`：A 层节点加权、带奖励、带斗篷预算维度的 Dreyfus–Wagner Steiner 树 DP，支持根节点外必选节点 `requiredIds` 与支配规则。
- `src/planner/belief.js`：粒子信念模块，支持按索引零跳步采样 `sampleParticleAt`，以精确隐藏宝箱计数为约束，按 20 种房型在 `U[20F, 20F+20]` 上的离散混合分布查表并输出四类房间判定。
- `src/planner/rollout.js`：B 层共同随机数 Rollout、粒子块分片评估、精确 Chan 并行矩合并、连续减半与探照灯信息价值（遵守探照灯菜单规划数量上限）。
- `src/planner/values.js`：代币当量口径折算、火把期望消耗 `1 − 保留率`、3D 保序单调化跨层价值表与影子价格兜底。
- `src/runtime/deep-planner-worker.js`：全核 Blob Web Worker 池宿主与共享调度器 `MwiLabyrinthScheduler`（与 `combat-engine.js` 协同：收益规划优先、单步卡顿降档、60 秒空闲释放、可转移 `ArrayBuffer` 回传与规范序 Chan 合并，保证 1/4/全核逐位一致）。
- `src/ui/planner-view.js` / `src/ui/deep-planner-view.js` / `src/ui/beacon-view.js`：`planner-view.js` 承载“隐藏 / 速通 / 收益”三选一控件、条件提示、下一步栏与唯一 `.mwi-lab-route` 地图渲染器（斗篷统一为“篷”）；`deep-planner-view.js` 仅负责平铺收益面板内容（分段、对比表、口径与全核/留一核切换），从 `calculator.getRoomEvaluations(floorKey)` 只读获取胜率；`beacon-view.js` 保持常显并按策略切换揭示数 / 信息价值双口径。

离线实验与回测工具位于 `tools/harness/sandbox/`（`engine.js`、`replay.js`）及 `tools/sandbox-cli.mjs` / `tools/sandbox-worker.mjs` / `tools/bench-route-planner.mjs`，不进入运行时清单。
