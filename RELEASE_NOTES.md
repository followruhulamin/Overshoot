# Overshoot v0.1.0 — Initial Release & In-App Updates

The first public release of **Overshoot**, a macOS app for reviewing videos and saving structured feedback that AI agents can follow.

---

## ✨ What's New in v0.1.0

### 🎬 Frame-Accurate Video Review
- Open **MP4, M4V, and MOV** videos (including ProRes and 4K) by dropping them onto the window or pressing `⌘O`.
- Step frame-by-frame (`←` / `→`, or `⇧←` / `⇧→` for 10 frames) with exact frame table seeking and native macOS frame grabs.
- Click to point at a spot, drag to draw a box, press `C` to comment on the whole frame, or press `I` / `O` to mark a time range.
- Saves a complete review folder (`review.md`, `-full.png`, `-close.png`, `-frames.png`) and copies a ready-to-paste prompt for your AI agent.

### 🔄 Signed GitHub In-App Updater
- Automatically checks GitHub Releases for new versions on launch and on your chosen schedule (Daily, Weekly, Monthly, or Never).
- Includes a **Software Update** dialog and **Update Settings** window (`⌘,` or **Overshoot › Check for Updates…** / **Update Settings…**).
- Downloads, verifies the **Minisign** cryptographic signature, installs the update in place, and restarts Overshoot automatically with live progress tracking.
- Provides a 1-click **Download Manually (.zip)** fallback for direct browser downloads from GitHub Releases.

---

## 📦 Downloads & Verification

- **Version**: `v0.1.0`
- **Platform**: macOS 13.0+ (Apple silicon & Intel)
- **Bundle**: `Overshoot.app`
