//! `bsk raw-mouse` — dispatch raw viewport-coordinate mouse events in order.
//!
//! Escape hatch for canvas-style surfaces that have no DOM/visual refs: the
//! actions map 1:1 to CDP `Input.dispatchMouseEvent` payloads. Callers own
//! the coordinates and must verify outcomes from screenshots or page state.

use anyhow::Context;
use bsk_protocol::Method;
use bsk_protocol::tools::{RawMouseAction, RawMouseParams, RawMouseResult};
use clap::Args;

use crate::cli::business_rpc::ipc_timeout;
use crate::cli::dialogs::print_dialog_summaries;
use crate::cli::ensure_daemon::ensure_daemon_optimistic as ensure_daemon;
use crate::cli::error::{CliError, Format};
use crate::cli::navigate::parse_timeout_ms;

#[derive(Debug, Clone, Args)]
pub struct RawMouseArgs {
    /// Ordered actions as a JSON array of CDP mouse payloads
    /// (`[{"kind":"pressed","x":100,"y":200},...]`). Kinds:
    /// `pressed` / `moved` / `released`.
    #[arg(long)]
    pub actions_json: Option<String>,
    /// Read the actions JSON from a file instead of the command line.
    #[arg(long)]
    pub actions_file: Option<String>,
    #[arg(long)]
    pub session: Option<String>,
    #[arg(long)]
    pub scope: Option<String>,
    #[arg(long = "tab-id")]
    pub tab_id: Option<i64>,
    #[arg(long, default_value = "30s", value_parser = parse_timeout_ms)]
    pub timeout: u32,
    /// Dispatch trusted browser-level input (Firefox enhanced mode; ignored on Chromium).
    #[arg(long)]
    pub trusted: bool,
}

pub fn dispatch(
    args: RawMouseArgs,
    ctx: &crate::cli::business_rpc::ClientContext,
    format: Format,
) -> Result<(), CliError> {
    let raw = match args.actions_file.as_deref() {
        Some(path) => std::fs::read_to_string(path)
            .map_err(|e| CliError::Local(anyhow::anyhow!("--actions-file: {e}")))?,
        None => args.actions_json.clone().ok_or_else(|| {
            CliError::Local(anyhow::anyhow!("--actions-json 或 --actions-file 必填其一"))
        })?,
    };
    let actions: Vec<RawMouseAction> = serde_json::from_str(&raw)
        .map_err(|e| CliError::Local(anyhow::anyhow!("--actions 解析失败: {e}")))?;
    validate(&actions)?;
    let op_ctx = ctx.with_scope(args.scope.as_deref());
    let info = ensure_daemon().context("ensure daemon is running")?;
    let params = RawMouseParams {
        session_id: args.session.unwrap_or_default(),
        tab_id: args.tab_id,
        actions,
        // 全局 --observation 旗标经 ctx.observation_id 注入（ cooperate 模态必需）
        timeout_ms: Some(args.timeout),
        observation_id: ctx.observation_id.clone(),
        context_id: None,
        expect: None,
        depends_on: None,
        trusted: args.trusted.then_some(true),
    };
    let reply: RawMouseResult = op_ctx.call(
        info.sock_path,
        "raw-mouse-1",
        Method::ToolRawMouse,
        Some(params),
        ipc_timeout(args.timeout),
    )?;
    match format {
        Format::Json => println!(
            "{}",
            serde_json::to_string_pretty(&reply)
                .map_err(|e| CliError::Local(e.into()))?
        ),
        Format::Human => {
            let fidelity = crate::cli::interaction::synthetic_fidelity_suffix(reply.input_fidelity);
            println!(
                "raw-mouse ok tab={} dispatched={} action{}; observe to verify{fidelity}",
                reply.tab_id,
                reply.dispatched,
                if reply.dispatched == 1 { "" } else { "s" },
            );
            print_dialog_summaries(&reply.dialogs);
        }
    }
    Ok(())
}

fn validate(actions: &[RawMouseAction]) -> Result<(), CliError> {
    if actions.is_empty() {
        return Err(CliError::Local(anyhow::anyhow!(
            "actions 不能为空（完整 press→move→release 手势才能交付）"
        )));
    }
    if actions.len() > 64 {
        return Err(CliError::Local(anyhow::anyhow!(
            "actions 最多 64 条（长序列拆多次调用）"
        )));
    }
    for (index, action) in actions.iter().enumerate() {
        if !action.x.is_finite() || !action.y.is_finite() || action.x < 0.0 || action.y < 0.0 {
            return Err(CliError::Local(anyhow::anyhow!(
                "actions[{index}] 坐标必须为非负有限数"
            )));
        }
    }
    Ok(())
}
