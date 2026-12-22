#!/usr/bin/env node

/**
 * GH → CNB mirror core（CNB 流水线内执行）。
 *
 * - CNB_TOKEN：流水线内置本仓 rw 临时令牌（CNB 侧全部写操作）
 * - GH_TOKEN：imports 密钥仓注入（api-key/env-github.yml）——GitHub API
 *   认证调用（限流 5000/h/账号，匿名共享 IP 配额不可控的问题就此消除），
 *   Release 清单按实际 assets 精确对齐（不靠命名规则推断）
 * - git 同步走 PR 形态（force push mirror/main → PR → merge，main 直推保护零接触）
 */

import { execSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CNB_SLUG = process.env.CNB_SLUG || "xqitw/BrowserSkill";
const GH_REPO = process.env.GH_REPO || "itxq/BrowserSkill";
const GH_REPO_URL = process.env.GH_REPO_URL || `https://github.com/${GH_REPO}.git`;
const CNB_TOKEN = process.env.CNB_TOKEN;
const CNB_TOKEN_USER = process.env.CNB_TOKEN_USER_NAME || "itxq";
const CNB_API_BASE = `https://api.cnb.cool/${CNB_SLUG}`;
const CNB_PUSH_URL = `https://${CNB_TOKEN_USER}:${CNB_TOKEN}@cnb.cool/${CNB_SLUG}.git`;
const GH_TOKEN = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;

if (!CNB_TOKEN) {
  console.error("CNB_TOKEN is required");
  process.exit(1);
}

function sh(cmd, opts = {}) {
  return execSync(cmd, { stdio: "pipe", ...opts })
    .toString()
    .trim();
}

async function cnb(method, path, body) {
  const res = await fetch(`${CNB_API_BASE}${path}`, {
    method,
    headers: { Authorization: `Bearer ${CNB_TOKEN}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return {};
  const text = await res.text();
  let data = {};
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text.slice(0, 200) };
  }
  if (!res.ok) throw new Error(`CNB ${method} ${path} → ${res.status}: ${text.slice(0, 200)}`);
  return data;
}

async function gh(path) {
  const headers = {
    "User-Agent": "browserskill-cnb-mirror",
    Accept: "application/vnd.github+json",
  };
  if (GH_TOKEN) headers.Authorization = `Bearer ${GH_TOKEN}`;
  const res = await fetch(`https://api.github.com/repos/${GH_REPO}${path}`, { headers });
  if (!res.ok) throw new Error(`GH ${path} → ${res.status}`);
  return res.json();
}

async function download(url) {
  const res = await fetch(url, { headers: { "User-Agent": "browserskill-cnb-mirror" } });
  if (!res.ok) throw new Error(`download ${url} → ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** Git 镜像（PR 形态）：mirror/main 工作分支 → PR → 自动合并 */
async function gitMirrorViaPR() {
  const work = mkdtempSync(join(tmpdir(), "ghmirror-"));
  const ghGit = join(work, "gh.git");
  execSync(`git clone --bare "${GH_REPO_URL}" "${ghGit}"`, { stdio: "pipe" });
  execSync(
    `git -C "${ghGit}" push --force "${CNB_PUSH_URL}" "refs/heads/main:refs/heads/mirror/main"`,
    { stdio: "pipe" },
  );
  console.log("mirror/main force pushed");

  // 树对比：内容一致则跳过（Git 树 sha 跨仓库可比）
  const ghTree = sh(`git -C "${ghGit}" rev-parse main^{tree}`);
  let cnbTree = null;
  try {
    const branch = await cnb("GET", `/git/branches/main`);
    cnbTree = branch?.commit?.commit?.tree?.sha ?? branch?.commit?.tree?.sha ?? null;
  } catch (err) {
    console.log(`CNB main tree 查询失败（保守建 PR）: ${String(err).slice(0, 120)}`);
  }
  if (cnbTree && cnbTree === ghTree) {
    console.log("CNB main 与 GH main 内容一致，无需同步");
    return;
  }

  const pr = await cnb("POST", "/pulls", {
    base: "main",
    head: "mirror/main",
    title: `mirror: sync from GitHub main (${ghTree.slice(0, 10)})`,
    body: "自动镜像：对齐 GitHub main 的最新内容（robot PR，合并即完成同步）。",
  });
  const number = pr.number ?? pr.pull_request?.number;
  console.log(`PR #${number} created`);

  // fast_forward 依赖线性历史（镜像侧与 main 历史分叉），用 merge 合并
  const mergeRes = await fetch(`${CNB_API_BASE}/pulls/${number}/merge`, {
    method: "PUT",
    headers: { Authorization: `Bearer ${CNB_TOKEN}`, "Content-Type": "application/json" },
    body: JSON.stringify({ merge_style: "merge" }),
  });
  const mergeText = await mergeRes.text();
  if (!mergeRes.ok)
    throw new Error(`merge PR #${number} → ${mergeRes.status}: ${mergeText.slice(0, 200)}`);
  console.log(`PR #${number} merged`);
}

/** Release 镜像：按 GH 实际 assets 精确对齐（按名+大小幂等） */
async function syncRelease(rel) {
  const tag = rel.tag_name;
  console.log(`=== ${tag} (prerelease=${rel.prerelease}) ===`);

  let cnb;
  try {
    cnb = await cnb("GET", `/-/releases/tags/${tag}`);
  } catch {
    cnb = await cnb("POST", `/-/releases`, {
      tag_name: tag,
      name: rel.name || tag,
      body: rel.body || "",
      prerelease: rel.prerelease,
      make_latest: tag.startsWith("cli-v") ? "true" : "false",
    });
    console.log("  CNB release created");
  }

  const existing = new Map((cnb.assets || []).map((a) => [a.name, a]));
  for (const asset of rel.assets) {
    const have = existing.get(asset.name);
    if (have && have.size === asset.size) {
      console.log(`  asset ok: ${asset.name}`);
      continue;
    }
    console.log(`  asset to sync: ${asset.name}`);
    const buf = await download(asset.browser_download_url);
    if (buf.length !== asset.size) {
      throw new Error(`downloaded ${asset.name} size ${buf.length} != ${asset.size}`);
    }
    const upload = await cnb("POST", `/-/releases/${cnb.id}/asset-upload-url`, {
      asset_name: asset.name,
      size: buf.length,
      overwrite: true,
      ttl: 0,
    });
    const put = await fetch(upload.upload_url, {
      method: "PUT",
      body: buf,
      headers: { "Content-Type": "application/octet-stream" },
    });
    if (!put.ok) throw new Error(`asset PUT ${asset.name} → ${put.status}`);
    const parsed = new URL(upload.verify_url);
    const token = parsed.pathname.split("/asset-upload-confirmation/")[1].split("/")[0];
    const assetPath = decodeURIComponent(
      parsed.pathname.split("/asset-upload-confirmation/")[1].split("/").slice(1).join("/"),
    );
    await cnb(
      "POST",
      `/-/releases/${cnb.id}/asset-upload-confirmation/${token}/${assetPath}?ttl=0`,
    );
    console.log(`  asset uploaded: ${asset.name} (${buf.length} bytes)`);
  }
}

const releases = (await gh("/releases?per_page=30")).filter((r) => !r.draft);
await gitMirrorViaPR();
for (const rel of releases) {
  await syncRelease(rel);
}
console.log("mirror done");
