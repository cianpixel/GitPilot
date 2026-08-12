//! Workspace root stub crate.
//!
//! This crate exists only so the `cargo` CLI and the Tauri toolchain
//! can read a top-level `[package]` section from the workspace manifest.
//! It carries no real code — the actual application lives in the
//! `gitpilot-app` crate under `crates/app`.

// No runtime items — this stub just needs to be compilable so cargo's
// workspace metadata is valid.
#[doc(hidden)]
pub const GITPILOT_WORKSPACE_STUB: &str = env!("CARGO_PKG_NAME");
