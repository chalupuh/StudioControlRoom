import js from '@eslint/js';
import tseslint from '@typescript-eslint/eslint-plugin';
import tsParser from '@typescript-eslint/parser';

export default [
  js.configs.recommended,
  {
    files: ['src/**/*.ts', 'src/**/*.tsx'],
    languageOptions: {
      parser: tsParser,
      globals: {
        React: 'readonly', window: 'readonly', document: 'readonly', fetch: 'readonly', confirm: 'readonly',
        setInterval: 'readonly', clearInterval: 'readonly', setTimeout: 'readonly', requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly', EventSource: 'readonly', Image: 'readonly', ResizeObserver: 'readonly',
        HTMLDivElement: 'readonly', HTMLElement: 'readonly', KeyboardEvent: 'readonly', MouseEvent: 'readonly',
        WheelEvent: 'readonly', TouchEvent: 'readonly', MediaQueryListEvent: 'readonly',
      },
      parserOptions: {
        ecmaVersion: 2022,
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
    },
    plugins: { '@typescript-eslint': tseslint },
    rules: {
      'no-unused-vars': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    ignores: ['node_modules/', 'dist/', 'vite.config.ts'],
  },
];
