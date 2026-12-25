import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { outputsWithMeta } from "./build.mjs";
import { ROOT, ARTIFACT, read, json, digest, archivePath, versionParts } from "./project.mjs";

// Greasy Fork 源码校验硬上限：app/models/script_version.rb MAX_CODE_LENGTH = 2.megabytes (2,097,152)
export const GREASYFORK_MAX_CODE_LENGTH = 2 * 1024 * 1024;

export async function verify(root = ROOT) {
  const pkg = json(root, "package.json");
  const lock = json(root, "package-lock.json");
  if (
    pkg.name !== "milky-way-idle-labyrinth-assistant" ||
    lock.name !== pkg.name ||
    lock.version !== pkg.version ||
    lock.packages[""].version !== pkg.version
  ) {
    throw new Error("包名或锁文件版本不一致");
  }

  const { files, usedSources } = await outputsWithMeta(root);

  // 检查 src/ 下是否存在未参与构建的孤儿 .js 文件（杜绝死文件回流）
  const actualSources = fs
    .readdirSync(path.join(root, "src"), { recursive: true })
    .filter((f) => f.endsWith(".js"))
    .map((f) => `src/${String(f).split(path.sep).join("/")}`)
    .sort();
  const orphanSources = actualSources.filter((file) => !usedSources.has(file));
  if (orphanSources.length) {
    throw new Error(`存在未参与构建的孤儿源码：${orphanSources.join(", ")}`);
  }

  for (const [name, expected] of Object.entries(files)) {
    if (read(root, `dist/${name}`) !== expected) throw new Error(`产物过期：${name}`);
  }

  // Greasy Fork 2 MiB 硬上限 & 禁止压缩代码门禁
  const artifact = files[ARTIFACT];
  const artifactBytes = Buffer.byteLength(artifact, "utf8");
  if (artifact.length > GREASYFORK_MAX_CODE_LENGTH || artifactBytes > GREASYFORK_MAX_CODE_LENGTH) {
    throw new Error(
      `正式脚本超出 Greasy Fork 2 MiB 限制：${artifactBytes} B / ${artifact.length} 字符（上限 ${GREASYFORK_MAX_CODE_LENGTH}）`
    );
  }
  const lines = artifact.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].length > 5000 && lines[i].includes("function")) {
      throw new Error(`产物第 ${i + 1} 行超过 5000 字符且包含 function，会触发 Greasy Fork 压缩代码拦截`);
    }
  }

  const manifest = json(root, "releases/manifest.json");
  if (manifest.schemaVersion !== 1 || !Array.isArray(manifest.releases)) throw new Error("历史清单结构无效");
  const seen = new Set();
  let previous = null;
  for (const entry of manifest.releases) {
    const parts = versionParts(entry.version);
    if (previous && compare(parts, previous) <= 0) throw new Error("历史版本必须递增且唯一");
    previous = parts;
    if (entry.path !== archivePath(entry.version)) throw new Error("历史路径不匹配");
    seen.add(entry.path);
    const bytes = fs.readFileSync(path.join(root, entry.path));
    if (bytes.length !== entry.sizeBytes || digest(bytes) !== entry.sha256) {
      throw new Error(`历史归档损坏：${entry.path}`);
    }
    if (!bytes.toString().includes(`// @version      ${entry.version}\n`)) throw new Error("历史脚本版本不匹配");
  }
  const archives = fs
    .readdirSync(path.join(root, "releases"), { recursive: true })
    .filter((f) => f.endsWith(".user.js"));
  if (archives.some((f) => !seen.has(`releases/${String(f).split(path.sep).join("/")}`))) {
    throw new Error("存在未登记的历史归档");
  }
  const current = manifest.releases.find((entry) => entry.version === pkg.version);
  if (current && read(root, current.path) !== read(root, `dist/${ARTIFACT}`)) {
    throw new Error("当前版本已归档，修改后必须提升版本");
  }
}

function compare(a, b) {
  for (let i = 0; i < 3; i += 1) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  await verify();
  console.log("仓库、产物与 Greasy Fork 2 MiB 门禁检查通过。");
}
