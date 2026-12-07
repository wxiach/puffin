# AGENTS.md

硬性规范（`pnpm` 约束、导入路径、0px 直角与语义色、权限白名单、版本同步、Git 写操作确认等）已下沉到 `package.json`、`tsconfig.lib.json`、`eslint.config.mjs`、`src/styles/globals.css`、`tests/run-tests.ts`、`.agents/hooks.json` 与 `.github/workflows/`，以下仅保留工具无法替代的判断准则与操作边界：

- **书签安全**：任何批量修改或删除书签的交互，必须提供显式预览与用户确认，禁止静默改动。
- **界面与文案**：遵循 Apple macOS HIG 的字号比例与克制层次，基础控件优先复用 `src/components/ui/`，辅助说明文字尽量精简。
- **代码可读性**：核心业务逻辑抽到 `src/lib/`，独立弹窗与可复用区域拆为独立组件；优先使用常规 `if/else`、`for...of` 与具名函数，避免复杂链式 `reduce` 或炫技式泛型；函数内按逻辑步骤留空行，用中文为非显而易见的意图与边界条件写简短注释（只说明“为什么”）。
- **验证习惯**：每次改动后在仓库根目录运行 `pnpm run check`（包含类型检查、Lint、单测与构建）；改动 `src/lib/` 时同步在 `tests/run-tests.ts` 补测。
- **Git 与发版**：未经用户明确要求，不要自动执行 `commit`、`push`、打 `tag` 或发布 Release；仅在用户明确要求发版时，同步更新 `package.json` 和 `public/manifest.json` 的 `version`，确认 `pnpm run check` 通过后提交并推送 `main` 与 `vX.Y.Z` tag（由 GitHub Actions 自动打包并发布 Release）。
