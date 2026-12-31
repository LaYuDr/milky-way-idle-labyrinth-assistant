import path from "node:path";
import { pathToFileURL } from "node:url";
import { rollup } from "rollup";
import { ROOT, ARTIFACT, json, read, write, versionParts, validateChannel } from "./project.mjs";

const WORKER_SOURCE_MARKER = path.normalize("src/planner/worker-source.js");

function normalizeRel(root, filePath) {
  return path.relative(root, filePath).split(path.sep).join("/");
}

async function bundleIife({ input, name = undefined, plugins = [], root = ROOT, banner = "" }) {
  const bundle = await rollup({
    input,
    plugins,
    treeshake: {
      moduleSideEffects: (id) =>
        id.startsWith("\0") || id.endsWith("src/main.js") || id.endsWith("src/planner/worker-entry.js"),
      propertyReadSideEffects: false
    },
    onwarn(warning, warn) {
      if (warning.code === "CIRCULAR_DEPENDENCY") {
        throw new Error(`发现循环依赖：${warning.message}`);
      }
      if (warning.code === "UNRESOLVED_IMPORT") {
        throw new Error(`发现未解析依赖：${warning.message}`);
      }
      warn(warning);
    }
  });
  try {
    const { output } = await bundle.generate({
      format: "iife",
      name,
      compact: false,
      indent: false,
      generatedCode: "es2015"
    });
    const chunk = output[0];
    const usedFiles = Object.keys(chunk.modules)
      .filter((id) => !id.startsWith("\0") && path.isAbsolute(id))
      .map((id) => normalizeRel(root, id));
    const body = stripDevLineComments(chunk.code);
    return { code: banner ? `${banner}${body}` : body, usedFiles };
  } finally {
    await bundle.close();
  }
}

function stripDevLineComments(code) {
  return code
    .split("\n")
    .filter((line) => !/^[ \t]*\/\/(?! ==| @| MWI_LABYRINTH_RUNTIME)/.test(line))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n");
}

function escapeTemplateLiteral(text) {
  return text.replace(/\\/g, "\\\\").replace(/`/g, "\\`").replace(/\$\{/g, "\\${");
}

function workerSourcePlugin(root, workerCode) {
  const target = path.resolve(root, WORKER_SOURCE_MARKER);
  return {
    name: "inject-planner-worker-source",
    load(id) {
      if (path.resolve(id) === target) {
        // 使用多行模板字面量保持 100% 人类可读，避免超长单行触发 Greasy Fork 压缩代码检测
        const literal = "`" + escapeTemplateLiteral(workerCode) + "`";
        return `export const PLANNER_WORKER_SOURCE = ${literal};\nexport default PLANNER_WORKER_SOURCE;\n`;
      }
      return null;
    }
  };
}

function virtualEntryPlugin(entries) {
  return {
    name: "virtual-entries",
    resolveId(source) {
      if (Object.prototype.hasOwnProperty.call(entries, source)) return `\0${source}`;
      return null;
    },
    load(id) {
      if (id.startsWith("\0")) {
        const key = id.slice(1);
        if (Object.prototype.hasOwnProperty.call(entries, key)) return entries[key];
      }
      return null;
    }
  };
}

export async function buildRuntimeBundle(root = ROOT) {
  const pkg = json(root, "package.json");
  versionParts(pkg.version);

  // 1. 独立编译收益规划 Worker（扁平可读 IIFE，完全摆脱脆弱的 .__factory.toString()）
  const workerEntryPath = path.join(root, "src/planner/worker-entry.js");
  const workerBundle = await bundleIife({
    input: "virtual:planner-worker-entry",
    root,
    plugins: [
      virtualEntryPlugin({
        "virtual:planner-worker-entry": `import ${JSON.stringify(workerEntryPath)};\n`
      })
    ]
  });
  const workerBootstrap = `${workerBundle.code.trimEnd()}\n`;

  // 2. 编译主运行时（注入独立打包好的 Worker 多行可读模板，保留清晰人类可读格式与自动 Tree-shaking）
  const notices = read(root, "src/vendor/notices.js").trimEnd();
  const mainEntryPath = path.join(root, "src/main.js");
  const mainBundle = await bundleIife({
    input: "virtual:main-entry",
    root,
    plugins: [
      virtualEntryPlugin({
        "virtual:main-entry": `import ${JSON.stringify(mainEntryPath)};\n`
      }),
      workerSourcePlugin(root, workerBootstrap)
    ],
    banner: `// MWI_LABYRINTH_RUNTIME\n${notices}\n`
  });

  const runtime = mainBundle.code.replaceAll("__BUILD_VERSION__", pkg.version);
  const usedSources = new Set(["src/vendor/notices.js", ...workerBundle.usedFiles, ...mainBundle.usedFiles]);
  return { runtime, workerCode: workerBootstrap, usedSources };
}

async function buildHarnessBundles(root = ROOT) {
  const pathSolver = path.join(root, "src/planner/path-solver.js");
  const beacons = path.join(root, "src/planner/beacons.js");
  const rules = path.join(root, "src/planner/rules.js");
  const rulesExt = path.join(root, "tools/harness/sandbox/rules-ext.js");

  const [coreBundle, beaconsBundle, rulesBundle] = await Promise.all([
    bundleIife({ input: pathSolver, name: "MwiLabyrinthCore", root }),
    bundleIife({ input: beacons, name: "MwiLabyrinthBeacons", root }),
    bundleIife({
      input: "virtual:sandbox-rules",
      name: "MwiLabyrinthRules",
      root,
      plugins: [
        virtualEntryPlugin({
          "virtual:sandbox-rules": `export * from ${JSON.stringify(rules)};\nexport * from ${JSON.stringify(rulesExt)};\n`
        })
      ]
    })
  ]);

  const shroudsShim = `var MwiLabyrinthShrouds = { CAPS: MwiLabyrinthRules.SHROUD_CAPS, success: MwiLabyrinthRules.shroudSuccessRate, apply: MwiLabyrinthRules.applyShrouds };`;
  return {
    coreCode: coreBundle.code,
    beaconsCode: beaconsBundle.code,
    shroudsCode: shroudsShim,
    rulesCode: rulesBundle.code
  };
}

export async function outputsWithMeta(root = ROOT) {
  const pkg = json(root, "package.json");
  const config = json(root, "release.config.json");
  versionParts(pkg.version);
  validateChannel(config);
  if (!Number.isInteger(config.devPort) || config.devPort < 1024 || config.devPort > 65535) {
    throw new Error("开发端口无效");
  }

  const [{ runtime, usedSources }, harness] = await Promise.all([buildRuntimeBundle(root), buildHarnessBundles(root)]);

  const common = `// @namespace    https://www.milkywayidle.com/\n// @version      ${pkg.version}\n// @author       dakonglong, 柆雨\n// @license      MIT\n// @match        https://www.milkywayidle.com/*\n// @match        https://milkywayidle.com/*\n// @match        https://www.milkywayidlecn.com/*\n// @match        https://milkywayidlecn.com/*\n// @match        https://test.milkywayidle.com/*\n// @match        https://test.milkywayidlecn.com/*\n// @noframes\n// @run-at       document-idle\n`;
  const channel = config.repository
    ? `// @homepageURL  ${config.repository}\n// @downloadURL  ${config.downloadURL}\n// @updateURL    ${config.updateURL}\n`
    : "";
  const bundle = `// ==UserScript==\n// @name         迷宫助手\n// @description  银河奶牛迷宫助手：规划迷宫路线，估算房间胜率与通关耗时，提供推荐等级。\n${common}${channel}// @grant        GM_addElement\n// @grant        unsafeWindow\n// @sandbox      raw\n// ==/UserScript==\n\n${runtime}`;
  const loader = `// ==UserScript==\n// @name         A迷宫助手 开发加载器\n// @description  从本机加载迷宫助手，仅用于开发。\n${common}// @grant        GM_xmlhttpRequest\n// @grant        unsafeWindow\n// @connect      127.0.0.1\n// ==/UserScript==\n(function () {\n  GM_xmlhttpRequest({\n    method: "GET",\n    url: "http://127.0.0.1:${config.devPort}/runtime.js?t=" + Date.now(),\n    timeout: 10000,\n    onload(response) {\n      if (response.status !== 200 || !response.responseText.startsWith("// MWI_LABYRINTH_RUNTIME\\n")) {\n        console.error("[迷宫助手] 开发运行时响应无效"); return;\n      }\n      try { unsafeWindow.Function(response.responseText)(); }\n      catch (error) { console.error("[迷宫助手] 开发运行时执行失败", error); }\n    },\n    onerror() { console.error("[迷宫助手] 无法连接本机开发服务"); },\n    ontimeout() { console.error("[迷宫助手] 本机开发服务响应超时"); }\n  });\n})();\n`;

  const files = {
    [ARTIFACT]: bundle,
    "runtime.js": runtime,
    "milky-way-idle-labyrinth-dev-loader.user.js": loader,
    "test-harness.html": read(root, "tools/test-harness.html"),
    "route-lab.html": read(root, "tools/harness/route-lab/page.html")
      .replace("/* CORE_SOURCE */", () => harness.coreCode)
      .replace("/* MODEL_SOURCE */", () => read(root, "tools/harness/route-lab/model.js"))
      .replace("/* APP_SOURCE */", () => read(root, "tools/harness/route-lab/app.js")),
    "sandbox.html": read(root, "tools/harness/sandbox/page.html")
      .replace("/* CORE_SOURCE */", () => harness.coreCode)
      .replace("/* BEACONS_SOURCE */", () => harness.beaconsCode)
      .replace("/* SHROUDS_SOURCE */", () => harness.shroudsCode)
      .replace("/* RULES_SOURCE */", () => harness.rulesCode)
      .replace("/* ENGINE_SOURCE */", () => read(root, "tools/harness/sandbox/engine.js"))
      .replace("/* APP_SOURCE */", () => read(root, "tools/harness/sandbox/app.js"))
  };

  return { files, usedSources };
}

export async function outputs(root = ROOT) {
  const { files } = await outputsWithMeta(root);
  return files;
}

export async function build(root = ROOT) {
  const { files } = await outputsWithMeta(root);
  for (const [name, bytes] of Object.entries(files)) write(root, `dist/${name}`, bytes);
  return files;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const files = await build();
  const artifact = files[ARTIFACT];
  const bytes = Buffer.byteLength(artifact, "utf8");
  console.log(
    `已生成迷宫助手当前构建（${bytes.toLocaleString("en-US")} B / ${artifact.length.toLocaleString("en-US")} 字符）。`
  );
}
