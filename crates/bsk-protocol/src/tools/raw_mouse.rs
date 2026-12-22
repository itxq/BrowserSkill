//! Raw coordinate mouse input primitive (`tool.raw_mouse`).
//!
//! Bypasses the element/semantic layers entirely: every action is a viewport-
//! coordinate `Input.dispatchMouseEvent`. This is the escape hatch for canvas-
//! style challenges where the target region has no DOM/visual ref (no element
//! anchoring, no hit-test verification, no expect facts) — callers own the
//! coordinates and must verify outcomes from screenshots or page state.

use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

use super::{InputFidelity, JavaScriptDialogInfo, KeyModifier, MouseButton};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "kebab-case")]
pub enum RawMouseKind {
    Pressed,
    Moved,
    Released,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RawMouseAction {
    pub kind: RawMouseKind,
    /// Viewport CSS coordinates. Not measured displacement.
    pub x: f64,
    pub y: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub button: Option<MouseButton>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modifiers: Option<Vec<KeyModifier>>,
    /// Consecutive press count within one gesture (double-click = 2).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(range(min = 1))]
    pub click_count: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(deny_unknown_fields)]
pub struct RawMouseParams {
    pub session_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tab_id: Option<i64>,
    /// Ordered `Input.dispatchMouseEvent` payloads, executed sequentially.
    /// Unordered/truncated sequences leave the page in a half-gesture state —
    /// callers must send complete press/move/release gestures.
    #[schemars(length(min = 1, max = 64))]
    pub actions: Vec<RawMouseAction>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(range(min = 1))]
    pub timeout_ms: Option<u32>,
    /// Context actually returned by sync. Reusable for target-policy DOM actions;
    /// strict policy consumes it after one action. Never fill it from cached state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(with = "String")]
    pub context_id: Option<String>,
    /// Sync's single-use baseline for untargeted input under target policy.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(with = "String")]
    pub observation_id: Option<String>,
    /// Literal conditions checked before the first dispatch. Selectors search
    /// the main document; use observed refs for iframe/shadow-root targets.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(with = "Vec<super::ActionExpectation>", length(max = 16))]
    pub expect: Option<Vec<super::ActionExpectation>>,
    /// Strict policy only: observed decision regions. Target policy requires exact
    /// business facts in expect; regions cannot be translated to facts automatically.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schemars(with = "Vec<String>", length(max = 16))]
    pub depends_on: Option<Vec<String>>,
    /// Request trusted browser-level input (Firefox enhanced mode; ignored on Chromium).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trusted: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, JsonSchema)]
pub struct RawMouseResult {
    pub tab_id: i64,
    /// Number of actions actually dispatched before completion/failure.
    pub dispatched: u32,
    /// Input delivery completed; application acceptance must be observed separately.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub input_fidelity: Option<InputFidelity>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub dialogs: Vec<JavaScriptDialogInfo>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn actions_round_trip_and_reject_unknown_kind() {
        let wire = json!({
            "session_id": "s",
            "actions": [
                {"kind": "pressed", "x": 1.0, "y": 2.0, "button": "left"},
                {"kind": "moved", "x": 3.0, "y": 4.0},
                {"kind": "released", "x": 3.0, "y": 4.0},
            ],
            "depends_on": ["@e1"],
            "trusted": true,
        });
        let params: RawMouseParams = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(params.actions.len(), 3);
        assert_eq!(params.actions[0].kind, RawMouseKind::Pressed);
        assert_eq!(
            serde_json::to_value(params).unwrap(),
            wire,
            "round trip must preserve the action list"
        );
        let mut bad = wire.clone();
        bad["actions"][0]["kind"] = "exploded".into();
        assert!(serde_json::from_value::<RawMouseParams>(bad).is_err());
    }

    #[test]
    fn schema_requires_at_least_one_action() {
        let schema = schemars::schema_for!(RawMouseParams);
        let actions = schema
            .as_object()
            .and_then(|s| s.get("properties"))
            .and_then(|p| p.get("actions"))
            .expect("actions property in schema");
        let min_items = actions
            .get("minItems")
            .and_then(|v| v.as_u64())
            .expect("actions minItems");
        assert_eq!(
            min_items, 1,
            "empty action lists must fail schema validation"
        );
    }
}
