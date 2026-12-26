#!/usr/bin/env bash
# Builds the Android App Bundle (.aab) to upload to Google Play.
#
#   EXPO_PUBLIC_API_URL=https://your-server.example.com/api npm run build:aab
#
# It refuses to build when:
#   - the server address is missing, not https, or points at this computer;
#   - the upload key's details are missing (they live outside the repo, in
#     ~/.invento/keys/upload-key.properties, or the file named by
#     INVENTO_UPLOAD_PROPERTIES);
#   - the finished bundle is not signed with that upload key.
# Raise "versionCode" in app.json before every upload: Play refuses a number it has seen.
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "✗ $*" >&2; exit 1; }

API_URL="${EXPO_PUBLIC_API_URL:-}"
[[ -n "$API_URL" ]] || fail "Set EXPO_PUBLIC_API_URL to the production server, e.g. https://your-server.example.com/api"
[[ "$API_URL" == https://* ]] || fail "EXPO_PUBLIC_API_URL must start with https:// (got $API_URL)"
[[ "$API_URL" != *localhost* && "$API_URL" != *127.0.0.1* && "$API_URL" != *10.0.2.2* ]] || fail "EXPO_PUBLIC_API_URL points at this computer ($API_URL)"

KEY_PROPERTIES="${INVENTO_UPLOAD_PROPERTIES:-$HOME/.invento/keys/upload-key.properties}"
[[ -f "$KEY_PROPERTIES" ]] || fail "Upload key details not found at $KEY_PROPERTIES"
# Hand the key to Gradle as project properties without writing them anywhere.
while IFS='=' read -r name value; do
  [[ "$name" =~ ^INVENTO_UPLOAD_[A-Z_]+$ ]] && export "ORG_GRADLE_PROJECT_${name}=${value}"
done < "$KEY_PROPERTIES"
[[ -f "${ORG_GRADLE_PROJECT_INVENTO_UPLOAD_STORE_FILE:-}" ]] || fail "Upload keystore missing: ${ORG_GRADLE_PROJECT_INVENTO_UPLOAD_STORE_FILE:-not set}"

export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
export NODE_ENV=production
export EXPO_PUBLIC_API_URL="$API_URL"

VERSION=$(node -p "require('./app.json').expo.version")
CODE=$(node -p "require('./app.json').expo.android.versionCode")
echo "→ Invento $VERSION (versionCode $CODE) for $API_URL"

npx expo prebuild --platform android --clean --no-install
(cd android && ./gradlew --no-daemon bundleRelease)

BUNDLE=android/app/build/outputs/bundle/release/app-release.aab
[[ -f "$BUNDLE" ]] || fail "No bundle at $BUNDLE"

# The bundle must carry the upload key, never the debug key (Play refuses that).
EXPECTED=$(keytool -list -v -keystore "$ORG_GRADLE_PROJECT_INVENTO_UPLOAD_STORE_FILE" -storepass:env ORG_GRADLE_PROJECT_INVENTO_UPLOAD_STORE_PASSWORD -alias "$ORG_GRADLE_PROJECT_INVENTO_UPLOAD_KEY_ALIAS" 2>/dev/null | awk '/SHA256:/{print $2; exit}')
SIGNED=$(keytool -printcert -jarfile "$BUNDLE" 2>/dev/null | awk '/SHA256:/{print $2; exit}')
[[ -n "$EXPECTED" && "$SIGNED" == "$EXPECTED" ]] || fail "The bundle is not signed with the upload key (signed with: ${SIGNED:-nothing})"

mkdir -p dist
OUT="dist/invento-$VERSION-$CODE.aab"
cp "$BUNDLE" "$OUT"
echo "✓ $OUT ($(du -h "$OUT" | cut -f1)), signed with the upload key"
