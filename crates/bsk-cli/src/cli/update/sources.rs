//! CNB (domestic-first) downloads with a version-pinned GitHub fallback.
//! Explicit manifest overrides remain isolated from the built-in public sources.
//!
//! Fork: the upstream domestic source is Tencent's own COS bucket, which the
//! fork cannot publish to — querying it would hand fork users upstream
//! builds and silently drop every fork patch. The fork mirror publishes the
//! same manifest + same-named assets on cnb.cool (domestic-first) and GitHub
//! Releases (fallback).

use super::*;

pub const DEFAULT_MANIFEST_URL: &str =
    "https://cnb.cool/xqitw/BrowserSkill/-/git/raw/update-manifest/version.json";
const DOMESTIC_DOWNLOAD_BASE: &str = "https://cnb.cool/xqitw/BrowserSkill/-/releases/download";
const GITHUB_MANIFEST_URL: &str =
    "https://github.com/itxq/BrowserSkill/releases/latest/download/version.json";
const GITHUB_RELEASE_BASE: &str = "https://github.com/itxq/BrowserSkill/releases/download";
const RECOVERY_HINT: &str = "Check your network/proxy settings and retry `bsk update`.";

#[derive(Debug, thiserror::Error)]
#[error("{message}")]
struct SourcesFailed {
    message: String,
}

pub(crate) fn recovery_hint(error: &anyhow::Error) -> Option<&'static str> {
    error.downcast_ref::<SourcesFailed>().map(|_| RECOVERY_HINT)
}

#[cfg(test)]
mod tests;

struct Sources<'a> {
    domestic_manifest: &'a str,
    domestic_base: &'a str,
    github_manifest: &'a str,
}

pub(super) fn fetch_update_manifest() -> Result<UpdateManifest> {
    let client = update_http_client(FETCH_TIMEOUT)?;
    Sources {
        domestic_manifest: DEFAULT_MANIFEST_URL,
        domestic_base: DOMESTIC_DOWNLOAD_BASE,
        github_manifest: GITHUB_MANIFEST_URL,
    }
    .fetch_manifest(
        &client,
        std::env::var("BSK_UPDATE_MANIFEST_URL").ok().as_deref(),
        env!("CARGO_PKG_VERSION"),
        current_platform_key()?,
    )
}

impl Sources<'_> {
    fn fetch_manifest(
        &self,
        client: &reqwest::blocking::Client,
        override_url: Option<&str>,
        current_version: &str,
        platform: &str,
    ) -> Result<UpdateManifest> {
        if let Some(url) = override_url {
            return try_sources("fetch the bsk update manifest", [("custom", url)], |url| {
                fetch_manifest_with_client(client, url)
            });
        }

        try_sources(
            "fetch the bsk update manifest",
            [
                ("domestic", self.domestic_manifest),
                ("GitHub fallback", self.github_manifest),
            ],
            |url| {
                let mut manifest = fetch_manifest_with_client(client, url)?;
                // The CNB manifest mirrors the GitHub one unchanged, so its
                // asset URLs still point to GitHub. The CNB release carries
                // the same-named assets, so rewrite each URL to the domestic
                // release attachment (tag/version-pinned) and pin the GitHub
                // fallback to this manifest's release — never combine
                // latest-version bytes with another release's hash.
                for (key, target, suffix) in [
                    ("darwin-arm64", "aarch64-apple-darwin", "tar.gz"),
                    ("darwin-x64", "x86_64-apple-darwin", "tar.gz"),
                    ("linux-arm64", "aarch64-unknown-linux-musl", "tar.gz"),
                    ("linux-x64", "x86_64-unknown-linux-musl", "tar.gz"),
                    ("windows-x64", "x86_64-pc-windows-msvc", "zip"),
                ] {
                    if let Some(asset) = manifest.assets.get_mut(key) {
                        asset.url = format!(
                            "{}/{}/bsk-v{}-{target}.{suffix}",
                            self.domestic_base, manifest.tag, manifest.version
                        );
                        asset.fallback_url = Some(format!(
                            "{GITHUB_RELEASE_BASE}/{}/bsk-v{}-{target}.{suffix}",
                            manifest.tag, manifest.version
                        ));
                    }
                }
                if let Some(candidate) = manifest.update_candidate(current_version, platform)? {
                    anyhow::ensure!(
                        candidate.asset.sha256.as_ref().is_some_and(|sha| {
                            sha.len() == 64 && sha.bytes().all(|byte| byte.is_ascii_hexdigit())
                        }),
                        "release {} has no valid SHA256 checksum for platform `{platform}`",
                        manifest.tag
                    );
                }
                Ok(manifest)
            },
        )
    }
}

/// Keep every source's URL and complete cause chain in the final error, for
/// both human and JSON CLI output and the daemon's update-state record.
pub(super) fn try_sources<'a, T>(
    action: &str,
    sources: impl IntoIterator<Item = (&'a str, &'a str)>,
    mut attempt: impl FnMut(&str) -> Result<T>,
) -> Result<T> {
    let mut failures = Vec::new();
    for (name, url) in sources {
        match attempt(url) {
            Ok(value) => return Ok(value),
            Err(err) => {
                tracing::warn!(source = name, url, error = %format_args!("{err:#}"), "update source failed");
                failures.push(format!("{name} ({url}): {err:#}"));
            }
        }
    }
    Err(anyhow::Error::new(SourcesFailed {
        message: format!(
            "could not {action}; all configured sources failed:\n{}\n{RECOVERY_HINT}",
            failures.join("\n")
        ),
    }))
}
