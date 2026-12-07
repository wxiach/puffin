import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const NOISE_FILE_RE =
  /(?:^|\/)(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock)$|\.(?:png|ico|svg|jpg|jpeg|webp|gif|woff2?)$|^dist\//i;

const BLANKET_ADD_RE =
  /\bgit\s+(?:-[A-Za-z]\s+\S+\s+)*add(?:\s+[^\n;&|]*)?\s+(?:\.(?=[\s;&|]|$)|-A\b|--all\b)/;
const BLANKET_COMMIT_ALL_RE =
  /\bgit\s+(?:-[A-Za-z]\s+\S+\s+)*commit(?:\s+[^\n;&|]*)?\s+(?:-[a-zA-Z]*a[a-zA-Z]*\b|--all\b)/;
const NO_VERIFY_RE =
  /--no-verify\b|\bgit\s+(?:-[A-Za-z]\s+\S+\s+)*commit(?:\s+[^\n;&|]*)?\s+-n\b/;
const GIT_COMMIT_RE = /\bgit\s+(?:-[A-Za-z]\s+\S+\s+)*commit\b/;
const GIT_AMEND_RE = /\bgit\s+(?:-[A-Za-z]\s+\S+\s+)*commit\b[^\n;&|]*--amend\b/;
const OTHER_GUARDED_RE =
  /\bgit\s+(?:-[A-Za-z]\s+\S+\s+)*(push|tag|rebase|reset\s+--hard|clean\s+-[a-z]*f)\b|\bgh\s+(?:release|pr\s+merge)\b/i;

const LIMITS = {
  softFiles: 8,
  softFilesMinTotal: 150,
  softAdded: 300,
  softTotal: 500,
  hardFiles: 15,
  hardFilesMinTotal: 300,
  hardAdded: 600,
  hardTotal: 1000,
};

function respond(isAntigravity, decision, reason) {
  if (isAntigravity) {
    process.stdout.write(`${JSON.stringify({ decision, reason })}\n`);
    return;
  }
  if (decision === 'deny' || decision === 'force_ask') {
    process.stderr.write(`BLOCKED: ${reason}\n`);
    process.exit(2);
  }
}

function resolveRepoDir(cmd, hookCwd) {
  const match = cmd.match(/\bgit\s+-C\s+("[^"]+"|'[^']+'|\S+)/);
  if (match && match[1]) {
    return match[1].replace(/^['"]|['"]$/g, '');
  }
  if (hookCwd) return hookCwd;
  return resolve(dirname(fileURLToPath(import.meta.url)), '../..');
}

function runGit(repoDir, args) {
  try {
    return execFileSync('git', ['-C', repoDir, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function classifyBucket(filePath) {
  const normalized = filePath.replace(/\\/g, '/');
  if (normalized.startsWith('tests/')) return null;
  if (normalized.endsWith('.md')) return '文档';
  if (
    normalized.startsWith('src/') ||
    normalized.startsWith('public/') ||
    normalized === 'popup.html' ||
    normalized === 'options.html'
  ) {
    return '业务代码';
  }
  if (
    normalized.startsWith('.github/') ||
    normalized.startsWith('.agents/') ||
    normalized.startsWith('scripts/') ||
    /^(?:eslint\.config\.|tsconfig|vite\.config\.|package\.json|pnpm-workspace\.yaml|\.gitignore)/.test(
      normalized,
    )
  ) {
    return '工程配置/CI';
  }
  return null;
}

function inspectStagedDiff(repoDir) {
  const raw = runGit(repoDir, ['diff', '--cached', '--numstat']);
  if (!raw) {
    return { files: [], allStagedFiles: [], added: 0, deleted: 0, total: 0, buckets: [] };
  }

  const files = [];
  const allStagedFiles = [];
  const buckets = new Set();
  let added = 0;
  let deleted = 0;

  for (const line of raw.split(/\r?\n/)) {
    if (!line) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const [addStr, delStr, ...pathParts] = parts;
    const filePath = pathParts.join('\t').trim();
    if (!filePath) continue;

    allStagedFiles.push(filePath);
    // 排除 lockfile、图片和二进制差异，避免机械变更误触发体量拦截
    if (NOISE_FILE_RE.test(filePath) || (addStr === '-' && delStr === '-')) {
      continue;
    }

    const addNum = Number.parseInt(addStr, 10) || 0;
    const delNum = Number.parseInt(delStr, 10) || 0;
    files.push(filePath);
    added += addNum;
    deleted += delNum;

    const bucket = classifyBucket(filePath);
    if (bucket) buckets.add(bucket);
  }

  return {
    files,
    allStagedFiles,
    added,
    deleted,
    total: added + deleted,
    buckets: [...buckets],
  };
}

function isSameFilesAsUnpushedHead(repoDir, stagedFiles) {
  if (stagedFiles.length === 0) return false;
  const unpushedCount = Number.parseInt(runGit(repoDir, ['rev-list', '--count', '@{u}..HEAD']), 10);
  if (!Number.isFinite(unpushedCount) || unpushedCount <= 0) return false;

  const headRaw = runGit(repoDir, ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD']);
  if (!headRaw) return false;

  const headFiles = headRaw.split(/\r?\n/).filter(Boolean).sort();
  const curFiles = [...stagedFiles].sort();
  if (headFiles.length !== curFiles.length) return false;
  for (let i = 0; i < headFiles.length; i += 1) {
    if (headFiles[i] !== curFiles[i]) return false;
  }
  return true;
}

let payload = {};
try {
  payload = JSON.parse(readFileSync(0, 'utf8') || '{}');
} catch {
  payload = {};
}

// 兼容 Antigravity (toolCall.args.CommandLine) 与 Claude Code (tool_input.command)
const isAntigravity = Boolean(payload.toolCall);
const cmd = String(payload.toolCall?.args?.CommandLine || payload.tool_input?.command || '');

if (NO_VERIFY_RE.test(cmd)) {
  respond(isAntigravity, 'deny', '禁止使用 --no-verify / -n 跳过 Git 校验。');
  process.exit(0);
}

if (BLANKET_ADD_RE.test(cmd) || BLANKET_COMMIT_ALL_RE.test(cmd)) {
  respond(
    isAntigravity,
    'deny',
    '禁止使用 git add . / -A 或 git commit -a 一把梭暂存，请显式指定文件路径按主题分批提交。',
  );
  process.exit(0);
}

if (GIT_COMMIT_RE.test(cmd)) {
  const repoDir = resolveRepoDir(cmd, payload.cwd);
  const stats = inspectStagedDiff(repoDir);
  const statLabel = `${stats.files.length} 个源码文件，+${stats.added}/-${stats.deleted}`;

  const hitsHardLimit =
    (stats.files.length > LIMITS.hardFiles && stats.total > LIMITS.hardFilesMinTotal) ||
    stats.added > LIMITS.hardAdded ||
    stats.total > LIMITS.hardTotal;

  if (hitsHardLimit) {
    respond(
      isAntigravity,
      'deny',
      `单次提交体量超硬上限（${statLabel}，已排除 lockfile/图片）。上限为 >15 文件且总改动>300 行、或新增>600 行、或总改动>1000 行，请按主题拆分暂存后分批提交。`,
    );
    process.exit(0);
  }

  const warnings = [];
  const hitsSoftLimit =
    (stats.files.length > LIMITS.softFiles && stats.total > LIMITS.softFilesMinTotal) ||
    stats.added > LIMITS.softAdded ||
    stats.total > LIMITS.softTotal;

  if (hitsSoftLimit) {
    warnings.push(`提交偏大（${statLabel}），请确认是否拆分`);
  }
  if (stats.buckets.length >= 3) {
    warnings.push(`同时混杂 ${stats.buckets.join(' + ')} 多个领域，建议拆开提交`);
  }
  if (!GIT_AMEND_RE.test(cmd) && isSameFilesAsUnpushedHead(repoDir, stats.allStagedFiles)) {
    warnings.push('与上一条未推送 commit 修改了完全相同的文件，建议改用 git commit --amend 合并');
  }

  const summary =
    stats.files.length > 0 ? `Git 提交需人工确认（${statLabel}）` : 'Git 提交需人工确认';
  const reason = warnings.length > 0 ? `${summary}；注意：${warnings.join('；')}` : summary;
  respond(isAntigravity, 'force_ask', reason);
  process.exit(0);
}

if (OTHER_GUARDED_RE.test(cmd)) {
  respond(
    isAntigravity,
    'force_ask',
    'Git 远端或高风险操作（push / tag / rebase / reset --hard / release）必须经人工确认后执行。',
  );
  process.exit(0);
}

if (isAntigravity) {
  process.stdout.write('{}\n');
}
