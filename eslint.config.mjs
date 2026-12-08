// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/coverage/**',
      // VS Code eklentisinin (GitHub Copilot modernize) kendi dosyaları — bizim kodumuz değil
      '.github/modernize/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {
      globals: globals.node,
    },
    rules: {
      // `_` ile başlayan kullanılmayan parametrelere izin ver (örn. Express error middleware'deki _next)
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  // Prettier ile çakışan biçim kurallarını kapatır — her zaman en sonda olmalı
  prettier,
);
