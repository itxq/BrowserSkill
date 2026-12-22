# BrowserSkill CE · GitHub 迁移计划（v3 终版）

> 2026-12-22 拍板（最终形态）：
> ① **只打功能补丁，不改变任何发版流程，沿用原有上游双 tag**（`cli-v*` / `ext-v*`）——上游 5 个 workflow 原样保留零改动。
> ② **版本号沿用补丁位 0.7.1-fork.n**（四段数字非法 semver，故用 pre-release 后缀形态：Cargo/npm 合法）：Cargo.toml / package.json = `0.7.1-fork.3`，**构建配置层转译** manifest `version=0.7.1.3` + `version_name=0.7.1-fork.3`（转译是构建配置补丁、workflow 文件零改动）；CWS 递增 0.7.1.2 → 0.7.1.3 ✓；tag `cli-v0.7.1-fork.3` / `ext-v0.7.1-fork.3`（上游守卫字符串相等 ✓）。
> ③ **自托管链全部退役**：无自有密钥产 crx、无 updates.xml、无 install-extension/Forcelist。
> ④ **ID 终局**：只剩谷歌商店 ID（gioaejdegoglfckapedmlckghpdjgbbe）+ Edge 商店 ID（pbnmojgopkgkkbgnendalgnlgenhggmi）。
> ⑤ 只出无签名 zip 上传商店；crx 一律来自商店签发（Chrome crx 回取挂 Release 供拖装；Edge 用户在线装）。
> ⑥ CNB 暂不同步（镜像机制延后，需要时再建独立 workflow）；CNB 仓库与 Release 保持现状。

## 一、基线状态（2026-12-22 已核实）

- GH fork main = e311bc6d = 上游 cli-v0.7.1/ext-v0.7.1，与 CNB 侧 `cli-v0.7.1` tag 同一 commit——基线零漂移
- 上游 main 零演进；CNB main 之上 105 个提交全为 fork 自有
- CNB 侧 `fix/chrome-input-delivery-window` 3 个提交（投递窗修复）作为 0.7.2 发版内容；工作区 12 行诊断增量不带过

## 二、迁移策略

- **净效果重放**：cherry-pick 保序、跳过试错-回退对与废弃链路提交；merge commit 跳过
- **只迁功能补丁**：自托管相关（update XML / install-extension / selfhost 渠道 / pem 签名 / 自有 ID 对齐）一律不迁
- **品牌补丁保留**（CE 定名/隐私政策是商店 listing 与代码一致性的必需）
- **分批 PR**：每批一个 PR → GH Actions CI（上游 ci.yml 原生）绿 → 合并

## 三、迁移批次

### 批 1｜扩展品牌面（低冲突）

| 提交 | 内容 |
| --- | --- |
| 6cfa111d | #32 定名 BrowserSkill CE |
| 11baa261 | #33 隐私政策页（中英双语，listing 用） |
| 1f2ef680 → 84e76656 | #36 UI 品牌名全面对齐 CE（EXTENSION_ID 段按「无自有 ID」处理：回上游形态，实现时定） |
| （自 cb5f93aa 摘取） | 构建期版本转译：version_name=0.7.1-fork.n / manifest version=0.7.1.n（wxt 构建配置补丁） |

验证：`pnpm ext:test` + 构建冒烟（manifest name=BrowserSkill CE、无 update_url、无 key）。

### 批 2｜功能面 raw-mouse + MCP + drag capture（中高冲突，唯一重活）

| 提交 | 内容 |
| --- | --- |
| 6cc6ef0f | vom canvas 剪裁盒包含块放行 |
| 534b2f61 → 265a572c | drag 坐标锚定源点 |
| 41e7dbf9 → 26370227 | vom incomplete 族诊断 |
| c87a0378 → 216583ad → 797a42cf → 4d735a87 | raw-mouse 原生鼠标输入 + 通道接通 |
| d2387d85 → fbb86ac0 → 02281a77 | raw-mouse 三轮评审整改 |
| ba08646b → 1fb0868f → 1c7ef43a → d5869166 | 观察透传/格式化/时序对齐整改 |
| 457909bf → d75d24bf → 911488f4 | #12 capture drag 摘要 + skill 清单 |
| 6d4a274d → d47089ca → 3acbec77 → 700909dc | MCP view/plan/interact 增强 |
| 5ed3f695 | #13 MCP 功能参数面三项 |

冲突参考：CNB 侧 0a7e4e1c（上游 0.7.1 首次同场合并时的解法）。
验证：`cargo test --workspace` + `pnpm vom:test` + `pnpm ext:test`。

### 批 3｜测试修复三件套（低冲突，可反哺上游）

| 提交 | 内容 |
| --- | --- |
| 83327a8f → 314e6504 → 80ed2574 | #15 skill_install root 容器 euid 守卫 + 探针 TempDir 绑定 |
| 6c54f8bb → 0b7dbc67 | #16 recipe_cli root 跳过守卫 |
| 1a01db32 / fe373076 | idle_exit 时序窗加宽 / unused_port TOCTOU 重试 |
| （自 #18 摘取） | bsk upgrade 升级守卫：fork 同基线候选拒绝（防 upgrade 覆盖丢补丁）、跨基线放行——与自托管链无关、对 GH fork 仍有效 |

验证：`cargo test --workspace` 全绿。

### 批 4｜发版配套（手动上架；产物 = CLI 五包 + 扩展 zip）

**上架先手动**（延续 fork.2 的 CWS 后台 Web 上传做法），发布凭据从零注册一事整体延后，不阻塞迁移。

**上游 workflow 适配（PR #1 评审整改后全貌）**：

| 适配点 | 方式 |
| --- | --- |
| `release-cli.yml` resolve 守卫 | **去 upstream 硬编码**（原 `GITHUB_REPOSITORY != "Tencent/BrowserSkill"` 使 fork 打 tag 必死、零产物——PR #1 评审阻塞 1、实测实锤），仅保留 cli-v* tag 前缀检查 |
| `release-extension.yml` 三个商店上传 job | `publish-cws` / `publish-edge-addons` / `publish-amo` 各加一行 `if: false`（凭据未配会红；后台上传手动替代）——实测 Edge/AMO 两个 job 也会触发报红，评审文件未覆盖、实跑抓出 |
| `Publish CLI`（publish-cli.yml） | GitHub **disable**（state=disabled_manually）——链路为「等腾讯内部 Windows 签名 → 验签 → 验 Mac notarization → 挂 Release」，fork 无签名无证书必然挂死 |

**`release-cli.yml` 其余零改动**：unix 四包（darwin ×2 / linux musl ×2）在构建 job 里已是最终 `bsk-v<版本>-<target>.tar.gz`；windows 产出 unsigned exe artifact。

**新增独立 workflow（1 个文件，不触碰上游）**：

1. `release-assets.yml`：workflow_run on Release CLI **success**（源 run conclusion 强校验，拒残缺集）→ 收 artifacts → **Windows exe 打包 `bsk-v<版本>-x86_64-pc-windows-msvc.zip`**（跳过签名请求文件）→ **集合强校验（4 tar.gz + 1 zip，对齐上游 windows-release.py 契约）** → **生成 version.json**（install.sh 默认路径清单，缺它 fork 用户装不上）→ 挂 CLI GH Release（含 `-` 版本按 prerelease 挂、不占 latest，对齐上游 release 语义）。**Windows 目标从 CNB 时代的 gnu 变为 msvc**（GH windows runner 本地构建，上游正统形态，用户无感）

**产物清单定局**：CLI `bsk-v<版本>-{aarch64,x86_64}-apple-darwin.tar.gz`、`-{x86_64,aarch64}-unknown-linux-musl.tar.gz`、`-x86_64-pc-windows-msvc.zip`（无签名，Win SmartScreen / Mac Gatekeeper 提示属预期）+ 扩展 chrome zip（上游链顺手产出 firefox zip/sources，留存无害）。~~SHA256SUMS~~ 不再产（按需后续加）。

### 批 5｜0.7.1-fork.3 端到端验收（首批发版）

- 内容：CNB `fix/chrome-input-delivery-window` 3 个提交迁为 GH 侧提交 + 版本升至 `0.7.1-fork.3`（Cargo.toml / package.json，构建转译出 manifest 0.7.1.3）
- 打 `cli-v0.7.1-fork.3` + `ext-v0.7.1-fork.3` 双 tag → 验收链：CI/构建 → GH Release ×2（CLI 五包 / 扩展 zip）→ **手动上架**（chrome zip 手动传 CWS 与 Edge 后台；过审后商店 crx 按需手动挂 Release）

## 四、CNB 侧处置（暂缓）

| 项 | 处置 |
| --- | --- |
| `.cnb.yml` | 冻结（不再触发任何流水线） |
| CNB Release / 代码同步 | **暂不做**（镜像机制延后）；CNB 仓库与 Release 保持 fork.2 时代现状 |
| updates.xml（cnb raw） | 废弃；已按自托管方式安装的机器切商店在线装 / 商店 crx 重拖 |
| install-extension 命令 | 不迁移（随自托管链退役）；企业机走商店在线装 |
| 家庭 darwin runner | 退役 |
| 开发协作 | PR 全转 GitHub；评审用本地剑庐 agent，结论贴 GH PR |

## 五、风险与如实告知

- **批 2 冲突**是唯一重活；解法参考 CNB 侧 0a7e4e1c
- Windows 产物无代码签名：SmartScreen 提示属预期（上游 publish-cli 签名链不适用，已 disable）
- CWS / Edge 上架手动执行（后台 Web 上传 zip）；CWS 覆盖上传重新进审（debugger 权限几天~两周）：商店停留 0.7.1-fork.2 至过审，拒审≠下架旧版；Edge item（pbnmojg）仍在审、过审后手动上传即生效
- **版本线区分**：`0.7.1-fork.n` 后缀与上游 `0.7.x` 语义天然区分，无撞号问题；上游发 0.7.2 时合并其内容后我们的版本升 `0.7.2-fork.1`（基线-fork.n 策略续用）
- 上架自动化（CWS API 凭据注册、publish-cws 启用、crx 回取/Edge 自动上传）整体延后：先手动替代，走稳后再议
- `crates/bsk-cli/src/cli/update/sources.rs` 自更新源硬编码上游 Tencent/BrowserSkill——fork 用户 `bsk update` 拉上游版本（PR #1 评审范围外建议，待单开 issue 统一口径）
- 双仓漂移纪律：GH 唯一真源，CNB 只读镜像，任何改动先落 GH

## 六、执行检查单

- [ ] 批 1 扩展品牌面 → PR → CI → 合并
- [x] 批 2 raw-mouse/MCP/drag → PR #10 → CI（11/12 + cooperation 脆测同点二连挂 admin 合并，#11 诊断）→ 合并 2a67a838
- [x] 批 3 测试修复 + #18 摘取 upgrade 守卫 → PR #12 → CI（同点脆测三连命中 #11）→ admin 合并 79881a9e
- [x] 批 4 发版配套（2026-12-23 收敛为零改动）：上游 0.7.1 发版链本就只发 zip（release-extension/publish-cli），无 publish-cws、无 crx 回取；江湖哥拍板 publish 不接、手动发布谷歌/Edge 双商店、crx 回取链不做（上游也没有此功能）；release-assets.yml 已随批 1.5 就位
- [ ] 批 5 0.7.1-fork.3 端到端验收（双 tag → 双 Release → 手动上架）
- [ ] （延后）CNB 镜像 workflow 与侧处置
- [ ] 迁移完成后：本归档进 docs/ 或删除
