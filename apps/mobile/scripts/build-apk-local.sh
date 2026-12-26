#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export EXPO_PUBLIC_LOCAL_ONLY=true
export CI=1
if [[ -z "${ANDROID_HOME:-${ANDROID_SDK_ROOT:-}}" ]]; then
  echo 'Set ANDROID_HOME to your Android SDK directory before building.' >&2
  exit 1
fi
# Sign with the upload key when its details exist (same file as build-release-aab.sh).
# Otherwise the release build stops, unless a debug-signed sideload APK is asked
# for explicitly with INVENTO_ALLOW_DEBUG_SIGNED=1.
KEY_PROPERTIES="${INVENTO_UPLOAD_PROPERTIES:-$HOME/.invento/keys/upload-key.properties}"
SIGNING=()
if [[ -f "$KEY_PROPERTIES" ]]; then
  while IFS='=' read -r name value; do
    [[ "$name" =~ ^INVENTO_UPLOAD_[A-Z_]+$ ]] && export "ORG_GRADLE_PROJECT_${name}=${value}"
  done < "$KEY_PROPERTIES"
  if [[ ! -f "${ORG_GRADLE_PROJECT_INVENTO_UPLOAD_STORE_FILE:-}" ]]; then
    echo "Upload keystore missing: ${ORG_GRADLE_PROJECT_INVENTO_UPLOAD_STORE_FILE:-not set}" >&2
    exit 1
  fi
elif [[ "${INVENTO_ALLOW_DEBUG_SIGNED:-}" == "1" ]]; then
  echo '!! No upload key: this APK is signed with the DEBUG key. Sideload only; never distribute it.' >&2
  SIGNING=(-PINVENTO_ALLOW_DEBUG_SIGNED_RELEASE=true)
else
  echo "Upload key details not found at $KEY_PROPERTIES." >&2
  echo 'Add them, or set INVENTO_ALLOW_DEBUG_SIGNED=1 for a debug-signed APK to sideload.' >&2
  exit 1
fi
npx expo prebuild --platform android --no-install
(
  cd android
  ./gradlew :app:assembleRelease --no-daemon --max-workers=4 -PreactNativeArchitectures=arm64-v8a,armeabi-v7a ${SIGNING[@]+"${SIGNING[@]}"}
)
mkdir -p ../../builds
cp android/app/build/outputs/apk/release/app-release.apk ../../builds/invento-local-only.apk
shasum -a 256 ../../builds/invento-local-only.apk
