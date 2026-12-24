import js from '@eslint/js';
import globals from 'globals';

const gm = Object.fromEntries(
  [
    'unsafeWindow',
    'GM_xmlhttpRequest',
    'GM_download',
    'GM_info',
    'GM_getValue',
    'GM_setValue',
    'GM_registerMenuCommand',
    'GM_setClipboard',
  ].map((n) => [n, 'readonly']),
);

export default [
  { ignores: ['node_modules/', 'src/video-yakalayici.user.js', 'tests/.media/', 'tests/.out/'] },
  js.configs.recommended,
  {
    files: ['src/**/*.js'],
    languageOptions: { globals: { ...globals.browser, ...gm } },
    rules: {
      'no-shadow': 'error',
      eqeqeq: ['error', 'smart'],
      'prefer-const': 'error',
      'no-var': 'error',
      'no-implicit-globals': 'error',
      'no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: ['tests/**/*.mjs', '*.mjs'],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
        __vy: 'readonly',
        __msg: 'readonly',
        v: 'readonly',
        h: 'readonly',
        GM_getValue: 'readonly',
        GM_setValue: 'readonly',
        kutu: 'readonly',
        v1: 'readonly',
        __store: 'readonly',
        on: 'readonly',
        cikis: 'readonly',
        pencere: 'readonly',
        v2: 'readonly',
        v3: 'readonly',
        v4: 'readonly',
      },
    },
  },
];
