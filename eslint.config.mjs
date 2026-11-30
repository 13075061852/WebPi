/* Pi Halo — ESLint flat config（开发期静态检查，不参与构建） */
import globals from "globals";

const CORE_RULES = {
  "no-undef": "error",
  "no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }],
  "no-constant-condition": ["error", { checkLoops: false }],
  "no-dupe-keys": "error",
  "no-fallthrough": "error",
  "no-cond-assign": ["error", "except-parens"],
  "no-redeclare": "error",
  "no-extra-semi": "warn",
};

export default [
  {
    ignores: ["node_modules/**", "src/renderer/vendor/**", "test/*.png"],
  },
  // 主进程 / 共享模块 / 脚本：Node ESM 环境
  {
    files: ["src/main/**/*.mjs", "src/shared/**/*.mjs", "scripts/**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: globals.node,
    },
    rules: CORE_RULES,
  },
  // 主进程 CJS 启动器/worker（纯 Node 环境）
  {
    files: ["src/main/**/*.cjs"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "commonjs",
      globals: globals.node,
    },
    rules: CORE_RULES,
  },
  // preload 桥接（同时可见 Node require 与隔离世界的浏览器 DOM）
  {
    files: ["src/preload/**/*.cjs"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "commonjs",
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
    rules: CORE_RULES,
  },
  // 预览帧注入脚本（浏览器上下文）
  {
    files: ["src/main/inject/**/*.js"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "script",
      globals: globals.browser,
    },
    rules: CORE_RULES,
  },
  // 渲染层经典脚本：顶层声明即全局
  {
    files: ["src/renderer/js/{markdown,nebula,splash,theme,theme-catalog,terminals,document-viewer}.js"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "script",
      globals: globals.browser,
    },
    rules: CORE_RULES,
  },
  // 渲染层全部 ES 模块（app.js 及所有 *.mjs）：引用经典脚本的全局
  {
    files: ["src/renderer/js/app.js", "src/renderer/js/**/*.mjs"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: {
        ...globals.browser,
        // markdown.js / vendor 暴露的全局
        esc: "readonly", escFile: "readonly", rich: "readonly", mdRender: "readonly",
        hlFile: "readonly", langOf: "readonly", streamRender: "readonly",
        mdStreamSplit: "readonly", previewURL: "readonly",
        Terminal: "readonly", FitAddon: "readonly",
      },
    },
    rules: CORE_RULES,
  },
  // 测试脚本：宽松（一次性探针为主），只查硬错误
  {
    files: ["test/**/*.{mjs,cjs,js}"],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: globals.node,
    },
    rules: {
      "no-undef": "error",
      "no-dupe-keys": "error",
    },
  },
];
