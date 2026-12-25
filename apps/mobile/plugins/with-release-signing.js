const { withAppBuildGradle } = require('@expo/config-plugins');

// Signs release builds (the AAB uploaded to Google Play) with the upload key,
// read from Gradle properties so the key and its passwords never live in the
// repo. Put them in ~/.gradle/gradle.properties (or pass them as
// ORG_GRADLE_PROJECT_<name> environment variables):
//   INVENTO_UPLOAD_STORE_FILE=/absolute/path/upload.keystore
//   INVENTO_UPLOAD_STORE_PASSWORD=…
//   INVENTO_UPLOAD_KEY_ALIAS=invento-upload
//   INVENTO_UPLOAD_KEY_PASSWORD=…
// Without them a release build falls back to the debug key, which Google Play
// refuses, so a debug-signed bundle cannot be uploaded by mistake.
const MARKER = '// invento-release-signing';

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (result) => {
    let gradle = result.modResults.contents;
    if (gradle.includes(MARKER)) return result;
    gradle = gradle.replace(
      /signingConfigs \{\n(\s*)debug \{/,
      `signingConfigs {
        ${MARKER}
        release {
            if (findProperty('INVENTO_UPLOAD_STORE_FILE')) {
                storeFile file(findProperty('INVENTO_UPLOAD_STORE_FILE'))
                storePassword findProperty('INVENTO_UPLOAD_STORE_PASSWORD')
                keyAlias findProperty('INVENTO_UPLOAD_KEY_ALIAS')
                keyPassword findProperty('INVENTO_UPLOAD_KEY_PASSWORD')
            }
        }
$1debug {`,
    );
    gradle = gradle.replace(
      /(release \{\n\s*\/\/ Caution! In production, you need to generate your own keystore file\.\n\s*\/\/ see https:\/\/reactnative\.dev\/docs\/signed-apk-android\.\n\s*)signingConfig signingConfigs\.debug/,
      "$1signingConfig findProperty('INVENTO_UPLOAD_STORE_FILE') ? signingConfigs.release : signingConfigs.debug",
    );
    if (!gradle.includes("signingConfigs.release : signingConfigs.debug")) throw new Error('with-release-signing: could not find the release signing config in app/build.gradle');
    result.modResults.contents = gradle;
    return result;
  });
};
