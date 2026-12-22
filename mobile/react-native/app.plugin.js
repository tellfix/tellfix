// eslint-disable-next-line import/no-commonjs, typescript/no-require-imports, typescript/no-var-requires, unicorn/prefer-module -- Expo prebuild requires a CommonJS plugin entry.
const { AndroidConfig, withAndroidManifest, withInfoPlist } = require("expo/config-plugins");

// eslint-disable-next-line import/no-commonjs, unicorn/prefer-module -- Expo loads the plugin function with require().
module.exports = function withTellfix(config, { voiceNotes = false, microphonePermission } = {}) {
  if (!voiceNotes) return config;
  const ios = withInfoPlist(config, (mod) => {
    mod.modResults.NSMicrophoneUsageDescription =
      microphonePermission?.trim() ||
      mod.modResults.NSMicrophoneUsageDescription ||
      "Record a voice note with your feedback.";
    return mod;
  });
  return withAndroidManifest(ios, (mod) => {
    AndroidConfig.Permissions.ensurePermission(mod.modResults, "android.permission.RECORD_AUDIO");
    return mod;
  });
};
