import fs from "node:fs";
import path from "node:path";
import { rollup } from "rollup";
import { outputs } from "./build.mjs";
import { ROOT } from "./project.mjs";

export const CHROME_EXECUTABLE_PATH =
  process.env.MWI_TEST_CHROME || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

const SKILL_SPRITE_SYMBOLS = [
  "milking",
  "foraging",
  "woodcutting",
  "cheesesmithing",
  "crafting",
  "tailoring",
  "cooking",
  "brewing",
  "alchemy",
  "enhancing",
  "shadow_archer",
  "pyre_hunter",
  "frost_sniper",
  "siren",
  "salamander",
  "dryad",
  "giant_scorpion",
  "giant_mantis",
  "cyclops",
  "mimic"
];

let cachedRuntimePromise = null;
let cachedClientDataJson = null;

export async function loadRuntimeScript(root = ROOT) {
  if (root === ROOT) {
    cachedRuntimePromise ??= outputs(ROOT).then((files) => files["runtime.js"]);
    return cachedRuntimePromise;
  }
  const files = await outputs(root);
  return files["runtime.js"];
}

export function loadOfflineClientDataJson(root = ROOT) {
  if (root === ROOT && cachedClientDataJson !== null) return cachedClientDataJson;
  const raw = fs.readFileSync(path.join(root, "test/fixtures/combat-game-data.json"), "utf8");
  if (root === ROOT) cachedClientDataJson = raw;
  return raw;
}

export function loadOfflineClientData(root = ROOT) {
  return JSON.parse(loadOfflineClientDataJson(root));
}

export function loadSkillSpriteSvg(root = ROOT) {
  const spritePath = path.join(root, ".workbench/skills-sprite.svg");
  if (fs.existsSync(spritePath)) return fs.readFileSync(spritePath, "utf8");
  return (
    '<svg xmlns="http://www.w3.org/2000/svg">' +
    SKILL_SPRITE_SYMBOLS.map(
      (key) => `<symbol id="${key}" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#a9baff"/></symbol>`
    ).join("") +
    "</svg>"
  );
}

// 为直调内部 ESM 模块（如并发池、曲线引擎、档案存储、预览排版）的离线浏览器验证提供 Rollup IIFE 打包辅助
export async function bundleEsmSnippet(sourceCode, globalName, root = ROOT) {
  const virtualId = "\0browser-harness-entry.js";
  const bundle = await rollup({
    input: virtualId,
    plugins: [
      {
        name: "browser-harness-virtual-entry",
        resolveId(source, importer) {
          if (source === virtualId) return virtualId;
          if ((!importer || importer === virtualId) && (source.startsWith("./") || source.startsWith("../"))) {
            return path.resolve(root, source);
          }
          return null;
        },
        load(id) {
          if (id === virtualId) return sourceCode;
          return null;
        }
      }
    ],
    onwarn(warning, warn) {
      if (warning.code === "CIRCULAR_DEPENDENCY") throw new Error(warning.message);
      warn(warning);
    }
  });
  try {
    const { output } = await bundle.generate({
      format: "iife",
      name: globalName,
      compact: false,
      generatedCode: "es2015"
    });
    return output[0].code;
  } finally {
    await bundle.close();
  }
}
