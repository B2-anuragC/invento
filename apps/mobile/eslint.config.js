// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*', 'modules/*/android/build/**'],
  },
  {
    // Build and test helper scripts run in Node.
    files: ['scripts/**/*.cjs', 'scripts/**/*.js'],
    languageOptions: { sourceType: 'commonjs', globals: { __dirname: 'readonly', __filename: 'readonly', require: 'readonly', module: 'writable', process: 'readonly', console: 'readonly' } },
  },
  {
    // SDK 58 turned on React Compiler checks. Existing screens break some of
    // them (setState in effects, refs read while rendering) without breaking
    // the app; they are warnings until those screens are reworked.
    rules: {
      'react-hooks/preserve-manual-memoization': 'warn',
      'react-hooks/set-state-in-effect': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/immutability': 'warn',
    },
  },
  {
    // Icon fonts must go through components/ui/icon.tsx, which hides them from screen readers.
    files: ['app/**', 'components/**'],
    ignores: ['components/ui/icon.tsx', 'components/ui/icon-symbol.tsx', 'components/ui/icon-symbol.ios.tsx'],
    rules: {
      'no-restricted-imports': ['error', { paths: [{ name: '@expo/vector-icons', message: "Use Ionicons from '@/components/ui/icon'." }], patterns: [{ group: ['@expo/vector-icons/*'], message: "Use Ionicons from '@/components/ui/icon'." }] }],
    },
  },
]);
