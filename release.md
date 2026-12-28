# Overshoot Release & In-App Update Guide

This document describes how to build, cryptographically sign, publish, and deliver in-app updates for **Overshoot** using GitHub Releases.

---

## Quick Release (`./release.sh`)

Run the automated release script from the repository root:

```bash
# Interactive (suggests the next patch version)
./release.sh

# Explicit version
./release.sh 0.1.1

# Non-interactive auto-confirm
./release.sh 0.1.1 -y
```

### What `release.sh` Does

1. **Verifies Minisign Keypair**: Confirms `~/.tauri/overshoot.key` and `~/.tauri/overshoot.key.pub` exist and match `plugins.updater.pubkey` in `src-tauri/tauri.conf.json`.
2. **Bumps Versions**: Updates `package.json`, `src-tauri/Cargo.toml`, `src-tauri/tauri.conf.json`, and `RELEASE_NOTES.md`.
3. **Cleans & Builds**: Cleans `src-tauri/target/release/bundle/macos/` and builds a fresh ad-hoc signed `Overshoot.app` with Tauri v2, verifying `Contents/Info.plist`.
4. **Packages Artifacts**:
   - `Overshoot_v<ver>.zip` (manual browser download via `ditto`)
   - `Overshoot_v<ver>.app.tar.gz` (Tauri v2 updater tarball stripped of `._*` and `.DS_Store`, verified via Python `tarfile`)
   - `release/Overshoot_<ver>.dmg` (disk image via `scripts/make-dmg.sh`)
5. **Signs with Minisign**: Generates `Overshoot_v<ver>.app.tar.gz.sig` and `Overshoot_v<ver>.zip.sig` bound to `--app-version <ver>`.
6. **Generates `latest.json`**: Builds the Tauri updater manifest with release notes from `RELEASE_NOTES.md`, signature, and download URLs.
7. **Commits & Tags**: Commits the version bump (never staging `Spark/`) and creates an annotated tag `v<ver>`.
8. **Publishes to GitHub Releases**: Pushes `main` and `v<ver>`, creates or updates the GitHub Release on `followruhulamin/Overshoot`, and uploads all 6 assets (`.zip`, `.app.tar.gz`, both `.sig` files, `.dmg`, and `latest.json`).

---

## How In-App Updates Work

### Client Endpoint

Configured in `src-tauri/tauri.conf.json`:

```json
"plugins": {
  "updater": {
    "pubkey": "...",
    "endpoints": [
      "https://github.com/followruhulamin/Overshoot/releases/latest/download/latest.json"
    ]
  }
}
```

All network requests run inside the Rust backend (`src-tauri/src/updater.rs`), keeping the webview CSP locked down (`connect-src: ipc: http://ipc.localhost`).

### Automatic & Manual Checks

- **Background Checks**: Runs 2.5 seconds after launch and every 30 minutes thereafter, respecting the user's configured frequency (`daily`, `weekly`, `monthly`, or `never`) saved in `<app_data_dir>/update-settings.json`.
- **Manual Check**: Click the version button in the header, press `⌘,`, or choose **Overshoot › Check for Updates…** / **Update Settings…**.
- **Fallback Check**: If `latest.json` cannot be reached or parsed, Overshoot falls back to the GitHub Releases API to detect newer tags and offer manual download.

### Verification & Installation

- Clicking **Update & Restart** downloads `Overshoot_v<ver>.app.tar.gz`, streams live progress events (`update-progress`), verifies the Minisign signature against the bundled public key, replaces `Overshoot.app`, and restarts Overshoot.
- Clicking **Download Manually** opens `https://github.com/followruhulamin/Overshoot/releases/download/v<ver>/Overshoot_v<ver>.zip` in the default browser.
