import js from '@eslint/js'
import ts from 'typescript-eslint'

export default [
  { ignores: ['dist/**', 'release/**', 'output/**', 'node_modules/**'] },
  {
    ...js.configs.recommended,
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      globals: Object.fromEntries(
        [
          'process',
          'console',
          'Buffer',
          'AbortController',
          'AbortSignal',
          'URL',
          'TextDecoder',
          'setTimeout',
          'clearTimeout',
          'structuredClone',
        ].map(name => [name, 'readonly']),
      ),
    },
  },
  ...ts.configs.recommended.map(config => ({ ...config, files: ['**/*.ts'] })),
  {
    files: ['src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                'node:*',
                '@deepseek-ai/*',
                '**/infrastructure/**',
                '**/application/**',
                '**/presentation/**',
                '**/plugins/**',
              ],
              message: '领域规则只能依赖模型与纯函数；请通过应用层注入外部能力。',
            },
          ],
        },
      ],
    },
  },
]
