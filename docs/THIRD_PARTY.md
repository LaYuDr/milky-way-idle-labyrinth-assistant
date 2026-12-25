# 第三方参考与依赖

## 迷宫胜率计算器

用户提供 `迷宫胜率计算器-1.6.0.txt`，脚本头部标注作者 dakonglong、版本 1.6.0、许可证 MIT。原件 SHA-256 为 `370a5e1a8b3b67c34908984602ebfbe19d22bcce0444838b1fea7db8c1807814`。

公开来源：[Greasy Fork 566829](https://greasyfork.org/zh-CN/scripts/566829)。来源地址、用途及原文件登记在 `references/README.md`。`src/calculator/` 的改编模块保留作者和许可证声明。按职责拆分后改为每实例 `ctx`，使用本项目独立命名与存储，另加生命周期清理、输入失效检查、推荐条件修正和动态重开模型。

0.10.0 之前的内嵌 Worker/WASM 来自该用户提供文件，已由下述固定版本替换；历史 WASM SHA-256 为 `21bc74f0f089376dd6e2a31807cb7007a597d403d05a2fb17b7ca0d744ea3dfa`。

## labyrinth-clear-rate 1.8.2 战斗内核

2026-11-09 按用户指定的 [Yinhaoran1128/labyrinth-clear-rate](https://github.com/Yinhaoran1128/labyrinth-clear-rate/tree/e30f758841ba28b2af117ee14e8d97764ab1c8b3) 导入固定提交 `e30f758841ba28b2af117ee14e8d97764ab1c8b3` 的内嵌资源。Worker、WASM 与数据直接取自生成脚本中的 JSON 资源，不执行或安装上游用户脚本。WASM 解压后保持原始字节。0.11.0 起 Worker 在结果出口增加 `experienceGained` 字段，不修改战斗计算。资源清单见 `references/combat-engine.json`。

- 上游脚本 SHA-256：`663ad862424fd424f54c03cdd9861cb153309d67a553914606651f7d9484c76c`。
- 原始 Worker SHA-256：`119a14f9e6828dd71f6843c0a679299b1aaf4b3c81ee85b263fb3ed2c92044a4`。
- 经验扩展 Worker SHA-256：`635869c4009a38d87ca4495496529625beb5f2ba8b30858f19e19a0b8487d986`；由导入工具验证唯一接入点后生成。
- WASM SHA-256：`57f444599979b2f6de7a23ccb21963acbfe6948b023c0eb40cf24a5c0b62308c`，与仓库 `comparison/assets/mwi_engine.wasm` 一致，运行时再次校验。
- 作者链：原计算器 dakonglong，Rust 核心 wow121/mwi-fastsim，迷宫适配 Yinhr。上游 README 自述沿用原版 MIT 与 mwi-fastsim 来源，生成脚本声明 MIT；保留来源及现有内联声明。2026-11-15 发布准备时核对：固定 1.8.2 安装包头部声明 MIT；wow121/mwi-fastsim 当前 LICENSE 为 MIT（Copyright (c) 2026 wow121），原 JS 模拟器 LICENSE 为 MIT（Copyright (c) 2024 AmVoidGuy）。固定 Rust 核心提交没有单独 LICENSE 文件，因此同时记录其上层分发声明和当前上游许可证，不把当前文件称为该旧提交自带。完整附带声明保存在 `src/vendor/notices.js` 并进入安装包。

同步引擎资产：运行 `node tools/sync-labyrinth-engine.mjs` 从规划助手同步最新编译的统一战斗模拟 WASM/Worker 与 4 张引擎专有元表至 `src/engine/combat-assets.js`（完整离线目录夹具写入 `test/fixtures/combat-game-data.json`），自动执行 0 差异黄金用例与 Wilson-95 校验。

## lz-string

内置版本 1.5.0 解压子集，作者 Pieroxy，MIT。来源为 [固定版本源码](https://cdn.jsdelivr.net/npm/lz-string@1.5.0/libs/lz-string.js) 和 [许可证](https://cdn.jsdelivr.net/npm/lz-string@1.5.0/LICENSE)。许可证声明保留在 `src/core/lz-decompress.js` 头部；仅保留 `decompressFromUTF16`/`decompressFromBase64`/`decompress` 供读取游戏 `initClientData` 与兼容历史挑战档案，新归档改用浏览器原生 `CompressionStream("gzip")`。

## 开发依赖

Rollup 与 Playwright 仅用于开发期可读打包与独立浏览器夹具测试，不进入用户脚本运行时依赖。测试请求由本地夹具响应或阻断，不使用真实账号数据。版本由 `package-lock.json` 固定。

## Rust 运行期依赖的附带声明

完整附带声明保存在 `src/vendor/notices.js` 并进入安装包（保留全部运行期依赖及完整 Apache-2.0 / MIT 正文，移除不进入 WASM 产物的编译期 proc-macro 依赖条目）。

上游许可证：[mwi-fastsim](https://github.com/wow121/mwi-fastsim/blob/main/LICENSE)、[MWICombatSimulatorTest](https://github.com/shykai/MWICombatSimulatorTest/blob/main/LICENSE)。原作者名称与贡献分别保留，不将依赖作者表述为迷宫助手的日常维护者。
