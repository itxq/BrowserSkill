#!/usr/bin/env node

/**
 * GH → CNB mirror core（CNB 流水线内执行，CNB_TOKEN 为本仓 rw 临时令牌）。
 *
 * v3：git-only 镜像——零 GitHub API 依赖。CNB runner 出口为共享腾讯云 IP，
 * 匿名 GH API（60/h/IP）限流配额不可控（实测 403 概率性出现），故全部信息
 * 从 git 通道获取：
 * - git ls-remote 探测 tags（cli-v* / ext-v*），附件清单按发布命名规则推断
 * - Release 镜像：CNB 侧缺名即下载上传（附件发布后不可变，名字在=已同步）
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
const GH_DOWNLOAD_BASE = `https://github.com/${GH_REPO}/releases/download`;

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

async function download(url) {
  const res = await fetch(url, { headers: { "User-Agent": "browserskill-cnb-mirror" } });
  if (!res.ok) throw new Error(`download ${url} → ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

/** GH tags → fork 版本线 release 清单（git-only 推断，零 API） */
function discoverReleases() {
  const raw = sh(`git ls-remote --tags "${GH_REPO_URL}"`);
  const tags = [
    ...new Set(
      raw
        .split("\n")
        .map((line) => line.match(/refs\/tags\/(cli-v[\w.+-]+|ext-v[\w.+-]+)$/)?.[1])
        .filter(Boolean),
    ),
  ];
  const releases = tags.map((tag) => {
    const version = tag.replace(/^(cli|ext)-v/, "");
    const assets = tag.startsWith("cli-v")
      ? [
          `bsk-v${version}-aarch64-apple-darwin.tar.gz`,
          `bsk-v${version}-x86_64-apple-darwin.tar.gz`,
          `bsk-v${version}-aarch64-unknown-linux-musl.tar.gz`,
          `bsk-v${version}-x86_64-unknown-linux-musl.tar.gz`,
          `bsk-v${version}-x86_64-pc-windows-msvc.zip`,
          "version.json",
        ]
      : [
          `browser-skill-extension-v${version}-chrome.zip`,
          `browser-skill-extension-v${version}-firefox.zip`,
        ];
    // ext 先行排序：CNB latest 语义排除 prerelease，cli 正式版保持在列表尾部被
    // 最后镜像时仍以 make_latest=true 收口（顺序对 CNB make_latest 无实质影响，
    // 此处仅保持稳定输出）
    return { tag, version, assets, prerelease: tag.startsWith("ext-v") };
  });
  return releases.sort(
    (a, b) => Number(b.prerelease) - Number(a.prerelease) || a.tag.localeCompare(b.tag),
  );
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

/** Release 镜像：CNB 侧缺名的附件从 GH 下载补齐（发布后附件不可变，名字在=已同步） */
async function syncRelease(rel) {
  const { tag, version, assets, prerelease } = rel;
  console.log(`=== ${tag} (prerelease=${prerelease}) ===`);

  let cnb;
  try {
    cnb = await cnb("GET", `/-/releases/tags/${tag}`);
  } catch {
    cnb = await cnb("POST", `/-/releases`, {
      tag_name: tag,
      name: tag.startsWith("cli-v") ? `bsk ${version}` : `BrowserSkill Extension ${version}`,
      body: `Mirrored from GitHub release ${tag}.`,
      prerelease,
      make_latest: tag.startsWith("cli-v") ? "true" : "false",
    });
    console.log("  CNB release created");
  }

  const existing = new Set((cnb.assets || []).map((a) => a.name));
  for (const name of assets) {
    if (existing.has(name)) {
      console.log(`  asset ok: ${name}`);
      continue;
    }
    console.log(`  asset missing: ${name} → downloading from GH`);
    const buf = await download(`${GH_DOWNLOAD_BASE}/${tag}/${name}`);
    const upload = await cnb("POST", `/-/releases/${cnb.id}/asset-upload-url`, {
      asset_name: name,
      size: buf.length,
      overwrite: true,
      ttl: 0,
    });
    const put = await fetch(upload.upload_url, {
      method: "PUT",
      body: buf,
      headers: { "Content-Type": "application/octet-stream" },
    });
    if (!put.ok) throw new Error(`asset PUT ${name} → ${put.status}`);
    const parsed = new URL(upload.verify_url);
    const token = parsed.pathname.split("/asset-upload-confirmation/")[1].split("/")[0];
    const assetPath = decodeURIComponent(
      parsed.pathname.split("/asset-upload-confirmation/")[1].split("/").slice(1).join("/"),
    );
    await cnb(
      "POST",
      `/-/releases/${cnb.id}/asset-upload-confirmation/${token}/${assetPath}?ttl=0`,
    );
    console.log(`  asset uploaded: ${name} (${buf.length} bytes)`);
  }
}

await gitMirrorViaPR();
for (const rel of discoverReleases()) {
  await syncRelease(rel);
}
console.log("mirror done");
