import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import globals from 'globals';

export default [
  {
    ignores: [
      '**/node_modules/**',
      '**/coverage/**',
      '**/generated/**', // Prisma'nın ürettiği kod
      // VS Code eklentisinin (GitHub Copilot modernize) kendi dosyaları — bizim kodumuz değil
      '.github/modernize/**',
    ],
  },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      globals: globals.node,
    },
    rules: {
      // `_` ile başlayan kullanılmayan parametrelere izin ver (örn. Express error middleware'deki _next)
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  // Prettier ile çakışan biçim kurallarını kapatır — her zaman en sonda olmalı
  prettier,
];
