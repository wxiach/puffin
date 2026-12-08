import tseslint from 'typescript-eslint';

const NO_PRIVACY_AND_STYLE_VIOLATIONS = [
  {
    selector: "MemberExpression[object.name='chrome'][property.name='history']",
    message: '隐私红线：禁止读取浏览器历史记录（chrome.history）。',
  },
  {
    selector:
      "JSXAttribute[name.name='className'] Literal[value=/\\brounded-(?:xs|sm|md|lg|xl|2xl|3xl|full|\\[)/]",
    message: '界面约束：保持 0px 直角设计，禁止使用非零圆角类名。',
  },
  {
    selector:
      "JSXAttribute[name.name='className'] TemplateElement[value.raw=/\\brounded-(?:xs|sm|md|lg|xl|2xl|3xl|full|\\[)/]",
    message: '界面约束：保持 0px 直角设计，禁止使用非零圆角类名。',
  },
  {
    selector:
      "JSXAttribute[name.name='className'] Literal[value=/\\b(?:bg|text|border|outline|ring|fill|stroke)-\\[#/]",
    message: '界面约束：禁止硬编码十六进制颜色，请使用 globals.css 语义变量。',
  },
  {
    selector:
      "JSXAttribute[name.name='className'] TemplateElement[value.raw=/\\b(?:bg|text|border|outline|ring|fill|stroke)-\\[#/]",
    message: '界面约束：禁止硬编码十六进制颜色，请使用 globals.css 语义变量。',
  },
];

const NO_RAW_NETWORK = [
  {
    selector: "CallExpression[callee.name='fetch']",
    message: '隐私红线：外部网络请求必须收敛到 src/lib/ai.ts（或受 optional_host_permissions 守门的统一封装）。',
  },
  {
    selector: "NewExpression[callee.name=/^(XMLHttpRequest|WebSocket)$/]",
    message: '隐私红线：禁止私自发起未声明权限的外部网络连接。',
  },
];

const NO_TREE_DELETE_IN_UI = [
  {
    selector:
      "MemberExpression[object.object.name='chrome'][object.property.name='bookmarks'][property.name='removeTree']",
    message: '书签安全：禁止在组件层直接删除目录树，请通过 src/lib/ 批量写入入口执行。',
  },
];

export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', 'public/**'],
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        ecmaFeatures: { jsx: true },
      },
    },
    rules: {
      'no-nested-ternary': 'error',
      'max-lines': ['error', { max: 400, skipBlankLines: true, skipComments: true }],
      'no-restricted-syntax': ['error', ...NO_PRIVACY_AND_STYLE_VIOLATIONS, ...NO_RAW_NETWORK],
    },
  },
  {
    // src/lib/aiClient.ts 是当前唯一允许发起外部 fetch 的出口（内置 hasDeepSeekPermission 校验）
    files: ['src/lib/aiClient.ts'],
    rules: {
      'no-restricted-syntax': ['error', ...NO_PRIVACY_AND_STYLE_VIOLATIONS],
    },
  },
  {
    // src/lib/ 内部互导禁止 @/ 别名与反向依赖 UI/React（配合 tsconfig.lib.json 强制相对路径 + .ts）
    files: ['src/lib/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['@/*'],
              message: 'src/lib/ 内部必须使用相对路径并带 .ts 后缀，以便 Node 单测直接执行。',
            },
            {
              group: ['react', 'react-dom', '../components/*', '../pages/*'],
              message: '核心业务逻辑层 src/lib/ 禁止依赖 React 或 UI 组件。',
            },
          ],
        },
      ],
    },
  },
  {
    // 组件与页面统一使用 @/ 别名，禁止跨目录相对导入与直接删除目录树
    files: ['src/components/**/*.{ts,tsx}', 'src/pages/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['../*'],
              message: '组件与页面层请使用 @/ 路径别名，避免跨目录相对路径。',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        ...NO_PRIVACY_AND_STYLE_VIOLATIONS,
        ...NO_RAW_NETWORK,
        ...NO_TREE_DELETE_IN_UI,
      ],
    },
  },
  {
    // 历史大文件过渡上限：锁定当前体量避免继续膨胀，后续重构时逐步收敛到 400 行以内
    files: ['src/components/batch/UnifiedOrganizeTab.tsx'],
    rules: { 'max-lines': ['error', { max: 1120, skipBlankLines: true, skipComments: true }] },
  },
  {
    files: ['src/lib/ai.ts'],
    rules: { 'max-lines': ['error', { max: 700, skipBlankLines: true, skipComments: true }] },
  },
  {
    files: ['src/pages/popup/PopupApp.tsx'],
    rules: { 'max-lines': ['error', { max: 685, skipBlankLines: true, skipComments: true }] },
  },
  {
    files: ['src/lib/batchApply.ts'],
    rules: { 'max-lines': ['error', { max: 430, skipBlankLines: true, skipComments: true }] },
  },
);
