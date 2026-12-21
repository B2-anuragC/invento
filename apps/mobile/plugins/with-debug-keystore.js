const fs = require('fs');
const path = require('path');
const { withDangerousMod } = require('@expo/config-plugins');

// Signs debug builds with Invento's own debug key (credentials/debug.keystore)
// instead of the template key every React Native project shares. Google
// sign-in identifies the app by package name + key fingerprint, and the
// shared key's pair is already registered elsewhere.
module.exports = function withDebugKeystore(config) {
  return withDangerousMod(config, ['android', async (result) => {
    const source = path.join(result.modRequest.projectRoot, 'credentials', 'debug.keystore');
    if (fs.existsSync(source)) fs.copyFileSync(source, path.join(result.modRequest.platformProjectRoot, 'app', 'debug.keystore'));
    return result;
  }]);
};
