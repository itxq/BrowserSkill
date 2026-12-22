# PR #1 评审意见汇总

> 评审对象：itxq/BrowserSkill PR #1「ci(release): 发版配套——禁用 publish-cws、新增 Release Assets 收尾挂 Release」（head `ci/release-pipeline` → base `main`，2 文件 +75/-0）
> 评审日期：2026-12-22
> 评审方式：助手主审 + 本地剑庐双副审（锐鉴档：安全与致命正确性；幽明档：跨 workflow 隐蔽暗裂），三方独立走查
> **结论：request_changes（三方一致，零分歧，未召寒潭终裁）**

## 意见过滤表

| # | 意见 | 来源 | 定级 | 判定 |
| --- | --- | --- | --- | --- |
| 1 | `release-cli.yml:30` Tencent 硬编码 → fork 出包全链断 | 三方一致 | 阻塞 | 接受 |
| 2 | 产物缺 `version.json` + latest/prerelease 语义一刀切 | 三方一致 | 阻塞 | 接受 |
| 3 | dispatch 不校验源 run conclusion + dist 无集合强校验 → 残缺产物假成功 | 幽明独有 | 阻塞 | 接受 |
| 4 | `sources.rs` 自更新源硬编码上游，fork 用户 `bsk update` 拉上游版本 | 幽明 | 范围外 | 转 issue |
| 5 | MIGRATION.md:76「release-cli.yml 零改动直接用」口径错误 | 三方 | PR 外文件 | 随整改一并修 |

## 阻塞项详述

### 阻塞 1（P0）：release-cli.yml:30 存量守卫使 fork 出包全链断裂

**问题**：`.github/workflows/release-cli.yml:30-33`（存量，不在本 PR diff 内）硬编码：

```bash
if [[ "$GITHUB_REPOSITORY" != "Tencent/BrowserSkill" || "$GITHUB_REF" != refs/tags/cli-v* ]]; then
  echo "Run this workflow on an existing cli-v<version> tag."
  exit 1
fi
```

fork（`itxq/BrowserSkill`）上打任何 `cli-v*` tag 触发 Release CLI 时 resolve job 必然 `exit 1`；`guard`/`build-cli` 因 `needs` 全部 skip，run conclusion 恒为 failure、**零 artifact 产出**。

**触发条件与后果**（新 workflow 两条路径全死）：
- `workflow_run` 路径：`release-assets.yml:27` 只放行 `conclusion == 'success'`，fork 上永不满足 → job 静默 skip，绿 run 假成功、无告警、无 release；
- `workflow_dispatch` 路径：fork 上不存在 success run；传入失败 run 的 run_id 时，其 `head_branch` 仍是 `cli-v*` tag，`:38-41` 的 TAG 守卫**反而通过**，一路走到 `:53` `gh run download` 才因无 artifact 报错，失败面不干净。

**影响口径**：本 PR 宣称的「合并后升版 `0.7.1-fork.1` 打测试 tag 验证出包全链」必空转；2026-12-22 GH 迁移拍板「发版流程沿用上游零改动」对 release-cli.yml 不适用（该处恰是必须改的一处）；MIGRATION.md:76「release-cli.yml 零改动直接用」同错。

**修法**：本 PR 带上守卫最小修改——白名单放行 fork 仓库（如 `"$GITHUB_REPOSITORY" != "itxq/BrowserSkill"` 加入放行条件，或仅保留 tag 前缀检查）。注意 `guard` job 还要求 tag 版本与 Cargo.toml workspace version 一致，打 `0.7.1-fork.1` 前须同步升版（Cargo.toml / Cargo.lock 等三落点）。

### 阻塞 2（P0）：产物集合缺 version.json，install.sh 默认安装路径必死

**问题**：`release-assets.yml:52-56` 只收 4×tar.gz + 1×zip；上游收尾契约（`scripts/windows-release.py:316-317`）为 **4×tar.gz + 1×zip + version.json** 且对集合做硬校验（`require(sorted(...) == sorted(names))`）。

**触发条件与后果**：用户 `BSK_REPO=itxq/BrowserSkill` 走默认安装（不设 `BSK_VERSION`）时，`install.sh:141-143` 从 `${GITHUB}/releases/latest/download/version.json` 拉清单，404 → `die "could not fetch version.json"`——fork 发的每个 Release 默认路径装不上；pin `BSK_VERSION` 只剩「跳过 checksum 校验」的裸奔路径（`install.sh:159`），与安装脚本拒绝无校验 release 的约定相悖。

**附带（P1）**：`release-assets.yml:69-71` 对所有版本一刀切 `--latest=false` 且未设 `--prerelease`。上游语义（`windows-release.py:331`）：`'-' in version → prerelease + make_latest=false`，否则 `make_latest=true`。后果：`0.7.1-fork.1`（含 `-`）会被挂成正式 release；未来 fork 的正式版也恒不占 `releases/latest`。

**修法**：
1. Publish 前生成清单：`node scripts/render-version-json.mjs --version "$VERSION" --repo "$GITHUB_REPOSITORY" --dist dist --out dist/version.json`（fork 内已有现成脚本），并入 `dist/*` 一起上传；
2. create 参数按版本号分支：含 `-` 用 `--prerelease --latest=false`，不含用 `--latest=true`。

### 阻塞 3（P1）：dispatch 不校验源 run conclusion + dist 无集合强校验 → 残缺产物假成功挂 Release

**问题**：`release-assets.yml:37` 只取 `head_branch` 校验 `cli-v*` 前缀，不校验源 run 的 conclusion；`:55` 对 tar.gz 只 `find ... -exec cp`，数量/集合不校验。

**触发条件与后果**：`release-cli.yml` build-cli matrix `fail-fast: false`——部分 leg 失败（如 macOS 挂、Windows 成功）仍会上传残缺 artifact。dispatch 传该 run：head_branch 守卫通过 → `gh run download` 拿到残缺集 → 缺 1-2 个 unix 包无任何感知 → release 照常挂成、workflow 绿；重跑同一 run_id 也不收敛（缺的包永远收不到）。上游 `windows-release.py:317` 的集合强校验这层保护被 fork 整个丢掉。

**修法**：
1. Resolve 步骤改为 `--jq '.head_branch + "/" + .conclusion'` 并校验 conclusion == success；
2. Publish 前校验 dist 恰含应有文件集合（4 tar.gz + 1 zip + version.json），数不对即 fail。

## 已核查、无阻塞

- **注入面**：`inputs.run_id`/`SOURCE_RUN_ID`/`TAG`/`VERSION` 全部双引号内消费，无命令注入；TAG 有 `cli-v*` 前缀强制校验；dispatch 需仓库写权限。`permissions`（`actions: read` + `contents: write`）为最小必要集。
- **release-extension.yml `if: false`**：全文无任何 job `needs: publish-cws`，job 标记 skipped、整 workflow 仍 success；skipped job 不触发 environment 审批等待；resolve/build-extension 照常执行。
- **并发与时序**：`concurrency: release-assets` 全局串行 + per-run `GITHUB_ENV`，两 tag 连发排队执行不串值；`head -n 1` 取 exe 无差异（Windows matrix 单目标 `x86_64-pc-windows-msvc`）；zip 内容恰为 `['bsk.exe']` 与上游一致。
- **workflow_run 匹配**：`Release CLI` name 匹配成立；artifact 命名（unix `bsk-<target>-<run_id>-<run_attempt>` 内含 `bsk-v<版本>-<target>.tar.gz`、windows `bsk-windows-unsigned-*` 内含 `unsigned/bsk.exe`）与 find 模式吻合。

## 范围外建议（转 issue）

- `crates/bsk-cli/src/cli/update/sources.rs:9` GitHub 自更新源硬编码 `https://github.com/Tencent/BrowserSkill/releases/latest/download/version.json`——fork 用户 `bsk update` 会拉上游版本（CNB 时代已知约束「官方 bsk update 只拉官方源、升级须手动装」在 GH 时代依旧成立），与 `install.sh` 的 `BSK_REPO` 可配置口径不一致，建议单开 issue 统一。

## 复审（2026-12-22 第二轮：发版链实跑验证）

> 整改后实际发布 `cli-v0.7.1-fork.1` + `ext-v0.7.1-fork.1` 双 tag，Release CLI / Release Assets / Release Extension 全链 success。**首轮三条阻塞全部整改落位**，复审另发现 1 条新阻塞。

### 已验证闭环

- 首轮阻塞 1：`release-cli.yml:30` 守卫已去 Tencent 硬编码（仅保留 `cli-v*` 前缀检查），Release CLI 5 目标矩阵全绿；
- 首轮阻塞 2：CLI Release 六资产齐（4×tar.gz + 1×zip + version.json），version.json 内容抽验正确（版本/tag/五资产 URL + sha256 全指向 fork 仓）；`prerelease: true` 落位（含 `-` 版本语义正确）；
- 首轮阻塞 3：Release Assets 加固——源 run conclusion 统一校验、集合强校验（4+1）、`node scripts/render-version-json.mjs` 渲染、prerelease/latest 按版本号分支；
- Publish CLI 已手动禁用（`disabled_manually`），publish-cli 不会再自动触发红；
- guard 校验绿（tag ↔ Cargo.toml 版本一致）。

### 复审新阻塞（P0）：ext release 占据 /releases/latest，install.sh 默认安装路径 404

**事实链**（已实测实锤）：上游 release job 挂 ext release 用 `softprops/action-gh-release` 的 `make_latest: false` 但**无 prerelease 适配** → `ext-v0.7.1-fork.1`（含 `-`）挂成正式 release（`prerelease: false`）→ `GET /releases/latest` 实测返回 **ext release** → ext release 无 version.json → `install.sh`（`BSK_REPO` 指向 fork）默认路径 404 die。CLI release 上的 version.json 修好了，但 latest 通道指不到它。

**深层语义冲突**：fork 版本策略所有版本带 `-` 后缀 → CLI release 恒 prerelease（不参与 latest 竞争）；ext release 上游实现恒挂正式（抢占 latest）→ **install.sh 的 latest 发现机制在 fork 仓库结构性失效**，后续每个版本都会复现。

**修法（待拍板，推荐 A）**：
- **A**（workflow 侧最小改）：`release-assets.yml` 含 `-` 版本分支改 `--prerelease --latest=true`（fork 版显式占 latest，prerelease 徽章保留测试版语义）+ `release-extension.yml` release job 补 `prerelease: ${{ contains(needs.resolve.outputs.version, '-') }}`；存量两个 release 先直接 PATCH 即刻恢复通道（`gh release edit ext-v0.7.1-fork.1 --prerelease` + `gh release edit cli-v0.7.1-fork.1 --latest`，改完用 `/releases/latest` 验证解析到 CLI release）。
- **B**：`install.sh` 打 fork 补丁改发现逻辑（遍历 `/releases` 取最新 `cli-v*`），改动面大、动用户入口文件。

### 调整后复核（同日第二轮整改 fbbbf167 / 5ad0f744）

- **P0 阻塞解除（实测）**：`/releases/latest` 现解析到 CLI release（`bsk 0.7.1-fork.1`）；`releases/latest/download/version.json` 成功拉到清单——install.sh 默认通道恢复可用。
- **定案形态**：CLI release **恒挂正式占 latest**——放弃 prerelease 徽章，测试版语义由版本号 `-fork.n` 本身表达（`release-assets.yml` 注释已把「GitHub `/releases/latest` 排除 prerelease」声明为实测约束 SSOT）；ext release 补 `prerelease: contains(version,'-')` 退出 latest 竞争（`make_latest: false` 双保险）。workflow 代码与存量 Release 形态完全一致，fork.2+ 自动发版同形态自洽，无下版断链。
- **遗留**：main 头部两提交（fbbbf167 / 5ad0f744）CI 均 completed/cancelled 未验证（latest 绿 CI 停在 5e1ff229），上一轮脆测试（evaluate-abort.browser.test.ts）未复跑闭环——建议 re-run 确认；main 无分支保护口径项仍待拍板。

### 复审新发现（P2）：main CI 红一例——脆测试

`evaluate-abort.browser.test.ts:375` 断言失败（32 用例 1 败）；两次触发提交均 workflow-only 改动（不碰代码），同测试 15 分钟前的 run 全绿 → 时序脆测试，非 fork 改动引入。建议重跑定性；复现则对照上游同测试与 Chrome for Testing 版本漂移排查。

### 口径对账（v3「上游 5 个 workflow 一行不改」vs 实际改 2 文件 4 处）

| 改动 | 性质 | 容差判定 |
| --- | --- | --- |
| 守卫去 Tencent 硬编码 | 首轮评审阻塞 1 整改 | ✅ 评审闭环要求 |
| Windows 签名请求步移除 | fork 无内部签名服务 | ✅ v3 预留「签名步条件跳过并单独报备」 |
| darwin 双 target 改 `macos-15-intel` | 免费池系统性取消（4 轮 3 次 cancelled），实测驱动 | ⚠️ 新出现，超出 v3 预留，本条即报备 |
| publish-cws / publish-edge-addons / publish-amo 三 job `if: false` | 凭据未就位暂禁 | ⚠️ 与 v3「publish-cws 启用」方向相反，属阶段状态 |

### 状态项（v3 批次 gap，非缺陷）

- 三个附加 workflow（sync-cnb / refresh-store-crx / edge-publish）未建，CNB 纯镜像未接（批 5）；
- publish-cws 启用前置：GCP SA 注册入 secrets；且须验证 CWS 更新包形态——更新 gioaejde item 的 zip 需嵌商店签发 key，上游官方渠道 zip 不满足，`BSK_EXT_CHANNEL=store` 渠道适配要在启用前实测；
- 功能补丁批次未 cherry-pick：当前 fork.1 = 上游 0.7.1 基线 + workflow 改动，纯流程验证版（与测试版定位吻合）；
- main 无分支保护、整改直接 push main——CNB 时代「main 保护 + 版本提交走 PR」纪律未延续到 GH 侧，是否恢复待拍板。

## 待拍板

1. 评审结论落不落 GH PR 评论（按 bsk fork 判例由江湖哥拍板）；
2. 整改走法：三条阻塞均在 PR 宣称目标内，建议本 PR 内一并修；
3. 意见 4 是否单开 issue。

## 关联

- 记忆库：`代码评审/browserskill_gh_pr1`（评审明细卡）、`browserskill_ce`（12-22 GH 迁移拍板与口径修订）
- 上游参照：`publish-cli.yml`（被禁用的签名链收尾）、`scripts/windows-release.py`（产物契约与 release 语义 SSOT）、`install.sh`（version.json 消费方）
