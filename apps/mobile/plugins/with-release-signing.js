const { withAppBuildGradle } = require('@expo/config-plugins');

// Signs release builds (the AAB uploaded to Google Play) with the upload key,
// read from Gradle properties so the key and its passwords never live in the
// repo. Put them in ~/.gradle/gradle.properties (or pass them as
// ORG_GRADLE_PROJECT_<name> environment variables):
//   INVENTO_UPLOAD_STORE_FILE=/absolute/path/upload.keystore
//   INVENTO_UPLOAD_STORE_PASSWORD=…
//   INVENTO_UPLOAD_KEY_ALIAS=invento-upload
//   INVENTO_UPLOAD_KEY_PASSWORD=…
// Without them a release build (assembleRelease, bundleRelease, installRelease)
// stops with an error instead of quietly signing with the debug key. A
// sideload-only APK may still be debug-signed on purpose by passing
// -PINVENTO_ALLOW_DEBUG_SIGNED_RELEASE=true (scripts/build-apk-local.sh does
// this only when asked). Debug builds are unaffected.
const MARKER = '// invento-release-signing';
const GUARD = `
${MARKER}-guard
gradle.taskGraph.whenReady { graph ->
    def releaseTasks = ['assembleRelease', 'bundleRelease', 'packageRelease', 'installRelease', 'signReleaseBundle']
    def buildsRelease = graph.allTasks.any { it.project == project && releaseTasks.contains(it.name) }
    if (buildsRelease && !findProperty('INVENTO_UPLOAD_STORE_FILE') && findProperty('INVENTO_ALLOW_DEBUG_SIGNED_RELEASE') != 'true') {
        throw new GradleException('Release builds need the upload key: set INVENTO_UPLOAD_STORE_FILE, INVENTO_UPLOAD_STORE_PASSWORD, INVENTO_UPLOAD_KEY_ALIAS and INVENTO_UPLOAD_KEY_PASSWORD (see plugins/with-release-signing.js). For a sideload-only APK signed with the debug key, pass -PINVENTO_ALLOW_DEBUG_SIGNED_RELEASE=true.')
    }
}
`;

module.exports = function withReleaseSigning(config) {
  return withAppBuildGradle(config, (result) => {
    let gradle = result.modResults.contents;
    // Older native folders may already carry the signing config but not the guard.
    if (gradle.includes(`${MARKER}\n`) || gradle.includes(`${MARKER}\r\n`)) {
      if (!gradle.includes(`${MARKER}-guard`)) result.modResults.contents = `${gradle.trimEnd()}\n${GUARD}`;
      return result;
    }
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
    gradle = `${gradle.trimEnd()}\n${GUARD}`;
    result.modResults.contents = gradle;
    return result;
  });
};
