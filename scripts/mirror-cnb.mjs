#!/usr/bin/env node
/**
 * GH → CNB mirror core: releases/assets + update-manifest orphan branch.
 *
 * Runs inside the CNB pipeline (CNB_TOKEN = repo-scoped temp token).
 * - CNB release per GH release (missing → create; assets aligned by name+size)
 * - version.json (CLI release asset) pushed to the `update-manifest` orphan
 *   branch — stable raw URL consumed by `bsk update` domestic source
 * - assets already present with same size are skipped (idempotent)
 */

import { createHash } from "node:crypto";
import { execSync } from "node:child_process";
import { writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const CNB_SLUG = process.env.CNB_SLUG || "xqitw/BrowserSkill";
const GH_REPO = process.env.GH_REPO || "itxq/BrowserSkill";
const CNB_TOKEN = process.env.CNB_TOKEN;
const CNB_TOKEN_USER = process.env.CNB_TOKEN_USER_NAME || "itxq";
const CNB_API = `https://api.cnb.cool/${CNB_SLUG}/-/releases`;
const GH_API = `https://api.github.com/repos/${GH_REPO}`;

if (!CNB_TOKEN) {
  console.error("CNB_TOKEN is required");
  process.exit(1);
}

const cnbHeaders = {
  Authorization: `Bearer ${CNB_TOKEN}`,
  "Content-Type": "application/json",
};

async function cnb(method, path, body) {
  const res = await fetch(`${CNB_API}${path}`, {
    method,
    headers: cnbHeaders,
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
  const res = await fetch(`${GH_API}${path}`, {
    headers: { "User-Agent": "browserskill-cnb-mirror", Accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`GH ${path} → ${res.status}`);
  return res.json();
}

async function download(url) {
  const res = await fetch(url, { headers: { "User-Agent": "browserskill-cnb-mirror" } });
  if (!res.ok) throw new Error(`download ${url} → ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");

async function cnbAssetUpload(releaseId, name, buf) {
  const resp = await cnb("POST", `/${releaseId}/asset-upload-url`, {
    asset_name: name,
    size: buf.length,
    overwrite: true,
    ttl: 0,
  });
  const put = await fetch(resp.upload_url, {
    method: "PUT",
    body: buf,
    headers: { "Content-Type": "application/octet-stream" },
  });
  if (!put.ok) throw new Error(`asset PUT ${name} → ${put.status}`);
  const parsed = new URL(resp.verify_url);
  const token = parsed.pathname.split("/asset-upload-confirmation/")[1].split("/")[0];
  const assetPath = decodeURIComponent(
    parsed.pathname.split("/asset-upload-confirmation/")[1].split("/").slice(1).join("/"),
  );
  await cnb(
    "POST",
    `/${releaseId}/asset-upload-confirmation/${token}/${assetPath}?ttl=0`,
  );
  console.log(`  asset uploaded: ${name} (${buf.length} bytes)`);
}

async function syncRelease(rel) {
  const tag = rel.tag_name;
  console.log(`=== ${tag} (prerelease=${rel.prerelease}) ===`);

  // CNB release: find by tag, create when missing
  let cnb;
  try {
    cnb = await cnb("GET", `/tags/${tag}`);
  } catch {
    cnb = await cnb("POST", "", {
      tag_name: tag,
      name: rel.name || tag,
      body: rel.body || "",
      prerelease: rel.prerelease,
      make_latest: tag.startsWith("cli-v") ? "true" : "false",
    });
    console.log(`  CNB release created`);
  }

  // Align assets by name+size (skip when identical — idempotent)
  const existing = new Map((cnb.assets || []).map((a) => [a.name, a]));
  for (const asset of rel.assets) {
    const have = existing.get(asset.name);
    if (have && have.size === asset.size) {
      console.log(`  asset ok: ${asset.name}`);
      continue;
    }
    const buf = await download(asset.browser_download_url);
    if (buf.length !== asset.size) {
      throw new Error(`downloaded ${asset.name} size ${buf.length} != ${asset.size}`);
    }
    if (sha256(buf) !== asset.digest?.slice?.("sha256:".length)) {
      // GH asset.digest 形如 "sha256:..."，非必需校验——失败不阻断（仅日志）
      console.log(`  note: digest mismatch on ${asset.name} (uploading anyway)`);
    }
    await cnbAssetUpload(cnb.id, asset.name, buf);
  }

  return rel.assets.find((a) => a.name === "version.json") || null;
}

function pushManifestBranch(manifestBuf, tag) {
  const orphan = mkdtempSync(join(tmpdir(), "manifest-"));
  const git = (cmd) => execSync(cmd, { cwd: orphan, stdio: "pipe" });
  writeFileSync(join(orphan, "version.json"), manifestBuf);
  git("git init -q -b update-manifest");
  git("git add version.json");
  execSync(
    `git -c user.name=itxq -c user.email=itxq@xqitw.cn commit -qm "sync update manifest (${tag})"`,
    { cwd: orphan, stdio: "pipe" },
  );
  git(`git remote add cnb https://${CNB_TOKEN_USER}:${CNB_TOKEN}@cnb.cool/${CNB_SLUG}.git`);
  git(`git push -q cnb HEAD:refs/heads/update-manifest --force`);
  console.log(`update-manifest branch synced (manifest from ${tag})`);
}

const releases = (await gh("/releases?per_page=30")).filter((r) => !r.draft);
if (releases.length === 0) {
  console.log("no published GH releases to mirror");
  process.exit(0);
}

let manifestAsset = null;
let manifestTag = "";
for (const rel of releases) {
  const m = await syncRelease(rel);
  if (m && !manifestAsset) {
    manifestAsset = m;
    manifestTag = rel.tag_name;
  }
}

if (manifestAsset) {
  const buf = await download(manifestAsset.browser_download_url);
  pushManifestBranch(buf, manifestTag);
} else {
  console.log("no version.json found in any release (CLI release missing?)");
}
console.log("mirror done");
