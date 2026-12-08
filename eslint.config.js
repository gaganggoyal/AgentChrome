import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'test-results/**', 'playwright-report/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/ui/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: { ...reactHooks.configs.recommended.rules },
  },
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/consistent-type-imports': 'error',
      // Escaped invisible characters in sanitizer regexes are intentional and visible in review.
      'no-misleading-character-class': ['error', { allowEscape: true }],
    },
  },
  {
    // core/ and providers/ must stay host-agnostic (spec 0.1 rule 5).
    files: ['src/core/**/*.ts', 'src/providers/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'error',
      'no-restricted-globals': ['error', { name: 'chrome', message: 'core/ and providers/ must not use chrome.* (inject it).' }],
    },
  },
  {
    // Node scripts. Globals are inlined: the `globals` package is not a direct dependency.
    files: ['scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        Buffer: 'readonly',
      },
    },
  },
);
