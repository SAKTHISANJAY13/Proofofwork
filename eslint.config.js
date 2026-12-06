import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import prettier from 'eslint-config-prettier';

export default [
  { ignores: ['**/node_modules/**', '**/dist/**', '**/build/**', '**/coverage/**'] },

  js.configs.recommended,

  // Shared rules for all JavaScript in the repo
  {
    languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      eqeqeq: ['error', 'always'],
      'no-console': 'warn',
    },
  },

  // Backend + worker + root config files: Node.js environment
  {
    files: [
      'backend/**/*.js',
      'worker/**/*.js',
      'packages/**/*.js',
      'e2e/**/*.js',
      'scripts/**/*.mjs',
      'deploy/**/*.mjs',
      '*.js',
      'frontend/vite.config.js',
    ],
    languageOptions: { globals: globals.node },
  },

  // Frontend: browser environment + React rules
  {
    files: ['frontend/src/**/*.{js,jsx}'],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: { 'react-hooks': reactHooks, 'react-refresh': reactRefresh },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
    },
  },

  // Tests
  {
    files: ['**/*.test.{js,jsx}', '**/test/**/*.{js,jsx}'],
    languageOptions: { globals: { ...globals.node } },
  },

  // Must be last: turns off rules that conflict with Prettier formatting
  prettier,
];
