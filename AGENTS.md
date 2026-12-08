# AGENTS.md

硬性校验由 `package.json`、`tsconfig.lib.json`、`eslint.config.mjs`、`src/styles/globals.css`、`tests/run-tests.ts`、`.agents/hooks.json` 和 `.github/workflows/` 执行，本文件只补充项目内约定：

- **书签安全**：任何批量修改或删除书签的交互，必须先预览再由用户确认，禁止静默改动。
- **界面与组件**：遵循 macOS HIG 的字号比例与留白，基础控件优先复用 `src/components/ui/`，界面里统一称呼书签容器为「文件夹」。
- **模块划分**：核心业务逻辑放在 `src/lib/`，保持与 React 解耦；复杂视图拆分为独立组件，遵守 400 行文件上限。
- **校验与测试**：改动后运行 `pnpm run check`；改动 `src/lib/` 时同步在 `tests/run-tests.ts` 补测。
- **发版步骤**：发版时同步更新 `package.json` 和 `public/manifest.json` 的 `version`，确认 `pnpm run check` 通过后推送 `main` 与 `vX.Y.Z` tag，由 GitHub Actions 自动打包发布 Release。
