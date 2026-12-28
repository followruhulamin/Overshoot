#!/usr/bin/env bash
# ==============================================================================
# Overshoot Automated Release Script
# 1. Verifies local Minisign keypair matches src-tauri/tauri.conf.json
# 2. Bumps version across package.json, Cargo.toml, tauri.conf.json, RELEASE_NOTES.md
# 3. Compiles production macOS app bundle (Overshoot.app) via Tauri v2
# 4. Packages Overshoot_v<ver>.zip, Overshoot_v<ver>.app.tar.gz, and Overshoot_<ver>.dmg
# 5. Signs updater archive and zip with Minisign and generates latest.json
# 6. Commits, creates annotated git tag, pushes main + tag, and uploads release assets
# ==============================================================================

set -euo pipefail

cd "$(dirname "$0")"

RED='\033[0;31m'
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
BOLD='\033[1m'
NC='\033[0m'

GITHUB_REPO="followruhulamin/Overshoot"
KEY_PATH="$HOME/.tauri/overshoot.key"
PUBKEY_PATH="$HOME/.tauri/overshoot.key.pub"

echo -e "${BOLD}${BLUE}Overshoot Release Automation${NC}\n"

# Parse CLI arguments
AUTO_CONFIRM=false
TARGET_VERSION=""

for arg in "$@"; do
  if [ "$arg" = "-y" ] || [ "$arg" = "--yes" ]; then
    AUTO_CONFIRM=true
  elif [ -z "$TARGET_VERSION" ]; then
    TARGET_VERSION="$arg"
  fi
done

# 1. Determine Current and Target Version
CURRENT_VERSION=$(node -p "require('./package.json').version")
echo -e "Current version: ${YELLOW}${CURRENT_VERSION}${NC}"

if [ -z "$TARGET_VERSION" ]; then
  IFS='.' read -r major minor patch <<< "$CURRENT_VERSION"
  NEXT_PATCH="${major}.${minor}.$((patch + 1))"

  echo -e "\nEnter new release version (default: ${BOLD}${NEXT_PATCH}${NC}):"
  read -r input_version
  TARGET_VERSION="${input_version:-$NEXT_PATCH}"
fi

CLEAN_VERSION="${TARGET_VERSION#v}"
TAG_NAME="v${CLEAN_VERSION}"

echo -e "\nTarget release version: ${GREEN}${BOLD}${CLEAN_VERSION}${NC} (Git tag: ${BOLD}${TAG_NAME}${NC})\n"

# 1b. Pre-flight check: verify local Minisign keypair matches tauri.conf.json pubkey
if [ ! -f "$KEY_PATH" ] || [ ! -f "$PUBKEY_PATH" ]; then
  echo -e "${RED}Error: Minisign keypair missing. Expected both $KEY_PATH and $PUBKEY_PATH.${NC}"
  exit 1
fi

EXPECTED_PUBKEY=$(tr -d '\r\n' < "$PUBKEY_PATH")
CONF_PUBKEY=$(node -e "
  const fs = require('fs');
  const conf = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  process.stdout.write((conf.plugins?.updater?.pubkey || '').trim());
")

if [ "$EXPECTED_PUBKEY" != "$CONF_PUBKEY" ]; then
  echo -e "${RED}Error: Updater pubkey in src-tauri/tauri.conf.json does not match $PUBKEY_PATH!${NC}"
  exit 1
fi
echo -e "${GREEN}✓ Verified updater pubkey matches $PUBKEY_PATH${NC}"

# 2. Check if git tag already exists locally
TAG_EXISTS=false
if git rev-parse "$TAG_NAME" >/dev/null 2>&1; then
  TAG_EXISTS=true
  echo -e "${YELLOW}Notice: Git tag '${TAG_NAME}' already exists locally.${NC}"
fi

# 3. Update version numbers in project configuration
echo -e "${BLUE}Updating version numbers in project configuration...${NC}"

node -e "
  const fs = require('fs');
  const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'));
  pkg.version = '${CLEAN_VERSION}';
  fs.writeFileSync('package.json', JSON.stringify(pkg, null, 2) + '\n');
"

sed -i '' "s/^version = \"${CURRENT_VERSION}\"/version = \"${CLEAN_VERSION}\"/" src-tauri/Cargo.toml

node -e "
  const fs = require('fs');
  const conf = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'));
  conf.version = '${CLEAN_VERSION}';
  fs.writeFileSync('src-tauri/tauri.conf.json', JSON.stringify(conf, null, 2) + '\n');
"

sed -i '' "s/v[0-9]*\.[0-9]*\.[0-9]*/v${CLEAN_VERSION}/g" RELEASE_NOTES.md

echo -e "${GREEN}✓ Version updated to ${CLEAN_VERSION} in config files and RELEASE_NOTES.md${NC}\n"

# 4. Clean Previous Production Bundle Artifacts
echo -e "${BLUE}Cleaning previous bundle artifacts...${NC}"
rm -rf src-tauri/target/release/bundle/macos
rm -f src-tauri/target/release/overshoot
mkdir -p src-tauri/target/release/bundle/macos
echo -e "${GREEN}✓ Cleaned bundle directory${NC}\n"

# 5. Compile Fresh Production macOS Application Bundle
echo -e "${BLUE}Compiling fresh production macOS application bundle with Tauri v2...${NC}"

RESTORE_ARTIFACTS=false
restore_updater_artifacts() {
  if [ "$RESTORE_ARTIFACTS" = true ]; then
    node -e "
      const fs = require('fs');
      const conf = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'));
      conf.bundle.createUpdaterArtifacts = true;
      fs.writeFileSync('src-tauri/tauri.conf.json', JSON.stringify(conf, null, 2) + '\n');
    "
    RESTORE_ARTIFACTS=false
  fi
}
trap restore_updater_artifacts EXIT

if [ -z "${TAURI_SIGNING_PRIVATE_KEY:-}" ]; then
  RESTORE_ARTIFACTS=true
  node -e "
    const fs = require('fs');
    const conf = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'));
    conf.bundle.createUpdaterArtifacts = false;
    fs.writeFileSync('src-tauri/tauri.conf.json', JSON.stringify(conf, null, 2) + '\n');
  "
  npm run tauri:build
  restore_updater_artifacts
else
  npm run tauri:build
fi

APP_PATH="src-tauri/target/release/bundle/macos/Overshoot.app"
BUNDLE_DIR="src-tauri/target/release/bundle/macos"
ZIP_NAME="Overshoot_${TAG_NAME}.zip"
TAR_NAME="Overshoot_${TAG_NAME}.app.tar.gz"
DMG_NAME="Overshoot_${CLEAN_VERSION}.dmg"
DMG_PATH="release/${DMG_NAME}"

if [ ! -d "$APP_PATH" ]; then
  echo -e "${RED}Error: Fresh production bundle was not created at $APP_PATH${NC}"
  exit 1
fi

BUILT_VER=$(plutil -p "${APP_PATH}/Contents/Info.plist" | grep "CFBundleShortVersionString" | awk -F'"' '{print $4}' || true)
echo -e "${GREEN}✓ Verified newly compiled Overshoot.app version: ${BUILT_VER}${NC}"

if [ "$BUILT_VER" != "$CLEAN_VERSION" ]; then
  echo -e "${RED}Error: Built Info.plist version (${BUILT_VER}) does not match target (${CLEAN_VERSION}).${NC}"
  exit 1
fi

echo -e "\n${BLUE}Packaging ${ZIP_NAME}, ${TAR_NAME}, and ${DMG_NAME}...${NC}"
cd "$BUNDLE_DIR"
rm -f "$ZIP_NAME" "${ZIP_NAME}.sig" "$TAR_NAME" "${TAR_NAME}.sig" "latest.json"

# Standard zip for manual download
ditto -c -k --sequesterRsrc --keepParent Overshoot.app "$ZIP_NAME"

# Updater tarball required by Tauri v2 macOS updater without AppleDouble (._*) entries
COPYFILE_DISABLE=1 tar --no-xattrs --no-mac-metadata --exclude='._*' --exclude='.DS_Store' -czf "$TAR_NAME" Overshoot.app
python3 -c "
import os, sys, tarfile
with tarfile.open('${TAR_NAME}', 'r:gz') as tf:
    bad = [m.name for m in tf.getmembers() if os.path.basename(m.name).startswith('._') or os.path.basename(m.name) == '.DS_Store']
    if bad:
        print('Error: unexpected macOS metadata entries in tarball:', bad, file=sys.stderr)
        sys.exit(1)
"
cd - > /dev/null

sh scripts/make-dmg.sh

ls -lh "$BUNDLE_DIR/$ZIP_NAME" "$BUNDLE_DIR/$TAR_NAME" "$DMG_PATH"
echo ""

# 6. Sign updater tarball and zip with Minisign
echo -e "${BLUE}Signing ${TAR_NAME} and ${ZIP_NAME} with ${KEY_PATH}...${NC}"
npx tauri signer sign -f "$KEY_PATH" "$BUNDLE_DIR/$TAR_NAME" -p "" --app-version "${CLEAN_VERSION}"
if [ ! -f "$BUNDLE_DIR/${TAR_NAME}.sig" ]; then
  echo -e "${RED}Error: Failed to generate signature for ${TAR_NAME}.${NC}"
  exit 1
fi
SIGNATURE=$(tr -d '\r\n' < "$BUNDLE_DIR/${TAR_NAME}.sig")
if [ -z "$SIGNATURE" ]; then
  echo -e "${RED}Error: Generated signature for ${TAR_NAME} is empty.${NC}"
  exit 1
fi
echo -e "${GREEN}✓ Generated Minisign signature for ${TAR_NAME}${NC}"

npx tauri signer sign -f "$KEY_PATH" "$BUNDLE_DIR/$ZIP_NAME" -p "" --app-version "${CLEAN_VERSION}"
echo -e "${GREEN}✓ Generated Minisign signature for ${ZIP_NAME}${NC}\n"

# Generate latest.json updater manifest using Python for proper JSON escaping
LATEST_JSON_PATH="$BUNDLE_DIR/latest.json"
PUB_DATE=$(date -u +"%Y-%m-%dT%H:%M:%SZ")
TAR_URL="https://github.com/${GITHUB_REPO}/releases/download/${TAG_NAME}/${TAR_NAME}"

python3 - "$LATEST_JSON_PATH" "$CLEAN_VERSION" "$PUB_DATE" "$SIGNATURE" "$TAR_URL" <<'PYEOF'
import json, sys

out_path, version, pub_date, signature, tar_url = sys.argv[1:6]
with open("RELEASE_NOTES.md", "r", encoding="utf-8") as f:
    notes = f.read().strip()

manifest = {
    "version": version,
    "notes": notes,
    "pub_date": pub_date,
    "platforms": {
        "darwin-aarch64": {"signature": signature, "url": tar_url},
        "darwin-x86_64": {"signature": signature, "url": tar_url},
    },
}

with open(out_path, "w", encoding="utf-8") as f:
    json.dump(manifest, f, indent=2)
    f.write("\n")
PYEOF
echo -e "${GREEN}✓ Generated ${LATEST_JSON_PATH}${NC}\n"

# 7. Git Stage, Commit & Tag (never stage Spark/)
echo -e "${BLUE}Staging Overshoot release files...${NC}"
git add package.json src-tauri/Cargo.toml src-tauri/tauri.conf.json RELEASE_NOTES.md .gitignore
git add -A src/ src-tauri/src/ src-tauri/Cargo.lock package-lock.json 2>/dev/null || true

if ! git diff --cached --quiet; then
  git commit -m "chore(release): bump version to ${TAG_NAME}"
fi

if [ "$TAG_EXISTS" = false ]; then
  git tag -a "${TAG_NAME}" -m "Release ${TAG_NAME}"
  echo -e "${GREEN}✓ Created git tag: ${TAG_NAME}${NC}\n"
else
  echo -e "${YELLOW}Using existing git tag: ${TAG_NAME}${NC}\n"
fi

# 8. Push to GitHub & Upload Release Assets
if [ "$AUTO_CONFIRM" = true ]; then
  confirm="y"
else
  echo -e "${YELLOW}Ready to push to GitHub and publish ${TAG_NAME} release assets? (y/n)${NC}"
  read -r -p "> " confirm
fi

if [[ ! "$confirm" =~ ^[Yy]$ ]]; then
  echo -e "\n${YELLOW}Skipped upload. Built artifacts are at:${NC}"
  echo -e "  $BUNDLE_DIR/$ZIP_NAME"
  echo -e "  $BUNDLE_DIR/$TAR_NAME"
  echo -e "  $DMG_PATH"
  exit 0
fi

echo -e "\n${BLUE}Pushing main branch and tag ${TAG_NAME} to GitHub...${NC}"
git push origin main
git push origin "${TAG_NAME}"

echo -e "\n${BLUE}Connecting to GitHub API for release publication...${NC}"
GH_TOKEN=$(printf "protocol=https\nhost=github.com\n" | git credential fill 2>/dev/null | grep "^password=" | cut -d= -f2 || true)

if [ -z "$GH_TOKEN" ]; then
  echo -e "${YELLOW}Notice: No GitHub token found in git credentials.${NC}"
  echo -e "Upload the assets manually at: https://github.com/${GITHUB_REPO}/releases/tag/${TAG_NAME}"
  exit 1
fi

RELEASE_DATA=$(curl -sS -H "Authorization: token $GH_TOKEN" -H "Accept: application/vnd.github+json" "https://api.github.com/repos/${GITHUB_REPO}/releases/tags/${TAG_NAME}")
RELEASE_ID=$(printf '%s' "$RELEASE_DATA" | python3 -c "import sys, json; print(json.load(sys.stdin).get('id', ''))" 2>/dev/null || true)

if [ -z "$RELEASE_ID" ] || [ "$RELEASE_ID" = "None" ]; then
  echo -e "${BLUE}Creating GitHub Release for ${TAG_NAME}...${NC}"
  PAYLOAD=$(python3 - "$TAG_NAME" <<'PYEOF'
import json, sys
tag = sys.argv[1]
with open("RELEASE_NOTES.md", "r", encoding="utf-8") as f:
    body = f.read()
print(json.dumps({
    "tag_name": tag,
    "name": f"Overshoot {tag}",
    "body": body,
    "draft": False,
    "prerelease": False,
}))
PYEOF
)
  RELEASE_DATA=$(curl -sS -X POST \
    -H "Authorization: token $GH_TOKEN" \
    -H "Accept: application/vnd.github+json" \
    -H "Content-Type: application/json" \
    -d "$PAYLOAD" \
    "https://api.github.com/repos/${GITHUB_REPO}/releases")
  RELEASE_ID=$(printf '%s' "$RELEASE_DATA" | python3 -c "import sys, json; print(json.load(sys.stdin).get('id', ''))" 2>/dev/null || true)
fi

if [ -z "$RELEASE_ID" ] || [ "$RELEASE_ID" = "None" ]; then
  echo -e "${RED}Error: Could not create or fetch GitHub Release for ${TAG_NAME}.${NC}"
  printf '%s\n' "$RELEASE_DATA"
  exit 1
fi

upload_asset() {
  local file_path="$1"
  local content_type="$2"
  local asset_name
  asset_name=$(basename "$file_path")

  local existing_id
  existing_id=$(printf '%s' "$RELEASE_DATA" | python3 -c "
import sys, json
assets = json.load(sys.stdin).get('assets', [])
for a in assets:
    if a.get('name') == '${asset_name}':
        print(a.get('id', ''))
        break
" 2>/dev/null || true)

  if [ -n "$existing_id" ] && [ "$existing_id" != "None" ]; then
    echo -e "${YELLOW}Replacing existing asset ${asset_name}...${NC}"
    curl -fsS -X DELETE \
      -H "Authorization: token $GH_TOKEN" \
      -H "Accept: application/vnd.github+json" \
      "https://api.github.com/repos/${GITHUB_REPO}/releases/assets/${existing_id}" >/dev/null
  fi

  echo -e "${BLUE}Uploading ${asset_name}...${NC}"
  local resp
  resp=$(curl -fsS -X POST \
    -H "Authorization: token $GH_TOKEN" \
    -H "Accept: application/vnd.github+json" \
    -H "Content-Type: ${content_type}" \
    --data-binary @"${file_path}" \
    "https://uploads.github.com/repos/${GITHUB_REPO}/releases/${RELEASE_ID}/assets?name=${asset_name}")
  local state
  state=$(printf '%s' "$resp" | python3 -c "import sys, json; print(json.load(sys.stdin).get('state', ''))" 2>/dev/null || true)
  if [ "$state" != "uploaded" ]; then
    echo -e "${RED}Error uploading ${asset_name} (state: ${state})${NC}"
    exit 1
  fi
  echo -e "${GREEN}✓ Uploaded ${asset_name}${NC}"
}

upload_asset "$BUNDLE_DIR/$ZIP_NAME" "application/zip"
upload_asset "$BUNDLE_DIR/$TAR_NAME" "application/gzip"
upload_asset "$BUNDLE_DIR/${TAR_NAME}.sig" "text/plain"
upload_asset "$BUNDLE_DIR/${ZIP_NAME}.sig" "text/plain"
upload_asset "$DMG_PATH" "application/x-apple-diskimage"
upload_asset "$LATEST_JSON_PATH" "application/json"

echo -e "\n${GREEN}${BOLD}🎉 Release ${TAG_NAME} is live!${NC}"
echo -e "Direct download URL: ${BLUE}https://github.com/${GITHUB_REPO}/releases/download/${TAG_NAME}/${ZIP_NAME}${NC}"
echo -e "Updater manifest:    ${BLUE}https://github.com/${GITHUB_REPO}/releases/latest/download/latest.json${NC}"
echo -e "Release overview:    ${BLUE}https://github.com/${GITHUB_REPO}/releases/tag/${TAG_NAME}${NC}\n"
