import { callDeepSeekJson, toCleanId } from './aiClient.ts';
import type { PageContext } from './pageContext.ts';
import type { AiConfig, FlatFolder, PageKind } from './types.ts';

export {
  DEEPSEEK_ENDPOINT,
  DEEPSEEK_MODELS,
  DEEPSEEK_ORIGIN,
  hasDeepSeekPermission,
  isAiReady,
  parseJsonLoose,
  requestDeepSeekPermission,
  testDeepSeekConnection,
} from './aiClient.ts';
export {
  auditFolderStructure,
  validateFolderAuditSuggestions,
  type AuditFolderSummary,
  type FolderAuditActionType,
  type FolderAuditSuggestion,
} from './aiAudit.ts';

export interface BookmarkAiSuggestion {
  folderId: string;
  title: string;
}

export async function suggestBookmarkWithDeepSeek(params: {
  ai: AiConfig;
  url: string;
  rawTitle: string;
  pageKind: PageKind;
  folders: FlatFolder[];
  pageContext?: PageContext;
  signal?: AbortSignal;
}): Promise<BookmarkAiSuggestion> {
  const { ai, url, rawTitle, pageKind, folders, pageContext, signal } = params;
  const folderLines = folders
    .filter((f) => !f.isRoot)
    .map((f) => `${f.id}|${f.pathLabel}`)
    .join('\n');

  const systemPrompt = [
    '你是浏览器书签整理助手。结合网页标题、网址、页面内容摘要与已有文件夹列表，返回严格 JSON：',
    '{"folderId":"已有文件夹ID","title":"精简清晰的书签名称"}',
    '规则：',
    '1. 必须从给定已有文件夹列表中选最贴切的 folderId（优先具体子文件夹，帖子/文章类优先选「阅读清单」类文件夹）。',
    '2. title 去掉未读数、营销口号、重复网站尾缀；原标题含糊时结合页面简介或正文给出准确名称（4-24 字，不凭空捏造）。',
    '3. GitHub 仓库保留 owner/repo，内部系统（如 OA/ERP/UAT）保留公司名与系统缩写。',
  ].join('\n');

  const userLines = [
    `页面类型：${pageKind.label}`,
    `原始标题：${rawTitle}`,
    `网址：${url}`,
  ];
  if (pageContext?.h1) userLines.push(`页面主标题：${pageContext.h1}`);
  if (pageContext?.description) userLines.push(`页面简介：${pageContext.description}`);
  if (pageContext?.excerpt) userLines.push(`正文节选：${pageContext.excerpt}`);
  userLines.push('可选文件夹（格式：ID|路径）：', folderLines || '(无子文件夹)');

  const { data } = await callDeepSeekJson<{
    folderId?: string | number;
    title?: string;
  }>(
    ai,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userLines.join('\n') },
    ],
    { maxTokens: 200, timeoutMs: 8500, signal },
  );

  const validIds = new Set(folders.map((f) => f.id));
  const rawFid = toCleanId(data.folderId);
  const folderId = rawFid && validIds.has(rawFid) ? rawFid : '';
  const title = typeof data.title === 'string' ? data.title.trim().slice(0, 80) : '';

  return { folderId, title };
}

export interface BatchRenameInput {
  id: string;
  title: string;
  url: string;
  folderId: string;
  folderPath: string;
}

export interface BatchRenameSuggestion {
  id: string;
  url: string;
  originalFolderId: string;
  originalFolderPath: string;
  suggestedFolderId: string;
  suggestedFolderPath: string;
  folderChanged: boolean;
  originalTitle: string;
  suggestedTitle: string;
  titleChanged: boolean;
  reason: string;
  changed: boolean;
}

export function chunkItemsByFolder(
  items: BatchRenameInput[],
  batchSize: number,
): BatchRenameInput[][] {
  const cap = Math.max(1, batchSize);
  const groups = new Map<string, BatchRenameInput[]>();
  for (const item of items) {
    const key = item.folderId || '__root__';
    const list = groups.get(key) || [];
    list.push(item);
    groups.set(key, list);
  }

  const chunks: BatchRenameInput[][] = [];
  let current: BatchRenameInput[] = [];

  for (const group of groups.values()) {
    if (group.length > cap) {
      if (current.length > 0) {
        chunks.push(current);
        current = [];
      }
      for (let i = 0; i < group.length; i += cap) {
        chunks.push(group.slice(i, i + cap));
      }
      continue;
    }

    if (current.length > 0 && current.length + group.length > cap) {
      chunks.push(current);
      current = [];
    }
    current.push(...group);
  }

  if (current.length > 0) {
    chunks.push(current);
  }
  return chunks;
}

function buildBatchSystemPrompt(includeRename: boolean, includeCategory: boolean): string {
  if (includeRename && includeCategory) {
    return [
      '你是书签批量整理助手。为每条书签给出清晰统一的名称，并在当前文件夹明显不合适时建议更贴切的文件夹，返回严格 JSON：',
      '{"items":[{"id":"原ID","title":"建议名称","folderId":"建议文件夹ID","reason":"8字以内改动理由"}]}',
      '规则：',
      '1. 名称去掉未读数、营销语、多余的「首页/官网/登录」、冗余站点后缀；保留公司/环境名（OA/ERP/UAT）与 GitHub owner/repo。',
      '2. folderId 必须来自给定可选文件夹列表（含「拟新建」）；优先归入具体子文件夹；原文件夹合理则保持原 folderId。',
      '3. 无需调整时原样返回原 title 与原 folderId（reason 填"无需调整"）。',
      '4. 严禁遗漏或改写 id，必须为输入每一条返回结果。',
    ].join('\n');
  }
  if (includeRename) {
    return [
      '你是书签批量命名助手。为每条书签给出清晰、同文件夹风格统一的名称，返回严格 JSON：',
      '{"items":[{"id":"原ID","title":"建议名称","reason":"8字以内改动理由"}]}',
      '规则：',
      '1. 去掉未读数、营销语、多余的「首页/官网/登录」、冗余站点后缀。',
      '2. 保留公司/环境名（OA/ERP/UAT）、GitHub owner/repo 与具体工具或文档主题。',
      '3. 原标题已经清晰时保持不变（reason 填"无需调整"）。',
      '4. 严禁遗漏或改写 id，必须为输入每一条返回结果。',
    ].join('\n');
  }
  return [
    '你是书签批量归类助手。检查每条书签当前所在文件夹，仅在明显不合理或有更匹配文件夹时建议调整，返回严格 JSON：',
    '{"items":[{"id":"原ID","folderId":"建议文件夹ID","reason":"8字以内改动理由"}]}',
    '规则：',
    '1. folderId 必须来自给定可选文件夹列表（含「拟新建」）；优先归入具体子文件夹。',
    '2. 若原文件夹合理则直接返回原 folderId（reason 填"无需调整"）。',
    '3. 严禁遗漏或改写 id，必须为输入每一条返回结果。',
  ].join('\n');
}

export async function batchSuggestRenames(params: {
  ai: AiConfig;
  items: BatchRenameInput[];
  includeRename?: boolean;
  includeCategory?: boolean;
  folders?: Array<{ id: string; pathLabel: string }>;
  batchSize?: number;
  concurrency?: number;
  thinking?: boolean;
  signal?: AbortSignal;
  onProgress?: (done: number, total: number, batchResults: BatchRenameSuggestion[]) => void;
}): Promise<BatchRenameSuggestion[]> {
  const {
    ai,
    items,
    includeRename = true,
    includeCategory = false,
    folders = [],
    thinking = true,
    signal,
    onProgress,
  } = params;

  if (items.length === 0 || (!includeRename && !includeCategory)) {
    return [];
  }

  const batchSize = params.batchSize ?? (thinking ? 30 : 20);
  const concurrency = Math.max(1, Math.min(3, params.concurrency ?? 2));
  const folderById = new Map(folders.map((f) => [f.id, f.pathLabel]));
  const folderLines = folders.map((f) => `${f.id}|${f.pathLabel}`).join('\n');
  const systemPrompt = buildBatchSystemPrompt(includeRename, includeCategory);

  const chunks = chunkItemsByFolder(items, batchSize);
  const resultsByChunk: BatchRenameSuggestion[][] = new Array(chunks.length);
  let nextChunkIdx = 0;
  let completedItems = 0;

  // 使用内部 AbortController，任一并发 worker 失败时立即中止兄弟请求，避免脏进度回写
  const poolController = new AbortController();
  const onExternalAbort = () => poolController.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
    signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const processChunk = async (chunkIdx: number) => {
    if (poolController.signal.aborted) throw new DOMException('Aborted', 'AbortError');
    const chunk = chunks[chunkIdx];
    const payload = chunk.map((it) => ({
      id: it.id,
      folderId: it.folderId,
      folder: it.folderPath,
      title: it.title,
      url: it.url,
    }));

    const userContent = includeCategory
      ? `可选文件夹（ID|路径）：\n${folderLines}\n\n待整理书签：\n${JSON.stringify(payload)}`
      : JSON.stringify(payload);

    type BatchApiPayload = {
      items?: Array<{ id?: string | number; title?: string; folderId?: string | number; reason?: string }>;
    };

    let data: BatchApiPayload | null = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const res = await callDeepSeekJson<BatchApiPayload>(
          ai,
          [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userContent },
          ],
          {
            thinking,
            maxTokens: thinking ? 16384 : Math.min(2600, chunk.length * 100 + 200),
            timeoutMs: thinking ? 120_000 : 30_000,
            signal: poolController.signal,
          },
        );
        data = res.data;
        break;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        const msg = err instanceof Error ? err.message : '';
        if (attempt === 1 || /API Key|余额不足/.test(msg)) throw err;
        await new Promise((r) => setTimeout(r, 800));
      }
    }

    if (poolController.signal.aborted) throw new DOMException('Aborted', 'AbortError');

    const byId = new Map<string, { title: string; folderId: string; reason: string }>();
    for (const row of Array.isArray(data?.items) ? data.items : []) {
      if (!row) continue;
      const id = toCleanId(row.id);
      if (!id) continue;
      const fid = toCleanId(row.folderId);
      const cleanTitle = typeof row.title === 'string' ? row.title.trim().slice(0, 80) : '';
      byId.set(id, {
        title: cleanTitle,
        folderId: fid && folderById.has(fid) ? fid : '',
        reason: typeof row.reason === 'string' ? row.reason.trim().slice(0, 28) : '',
      });
    }

    const batchResults: BatchRenameSuggestion[] = chunk.map((src) => {
      const hit = byId.get(src.id);
      const suggestedTitle = includeRename && hit?.title ? hit.title : src.title;
      const titleChanged = includeRename && suggestedTitle !== src.title;
      const suggestedFolderId = includeCategory && hit?.folderId ? hit.folderId : src.folderId;
      const folderChanged = includeCategory && suggestedFolderId !== src.folderId;
      const suggestedFolderPath = folderById.get(suggestedFolderId) || src.folderPath;
      const changed = titleChanged || folderChanged;
      let fallbackReason = '无需调整';
      if (changed) {
        fallbackReason = folderChanged && !titleChanged ? '建议归类' : '名称调整';
      }
      return {
        id: src.id,
        url: src.url,
        originalFolderId: src.folderId,
        originalFolderPath: src.folderPath,
        suggestedFolderId,
        suggestedFolderPath,
        folderChanged,
        originalTitle: src.title,
        suggestedTitle,
        titleChanged,
        reason: hit?.reason || fallbackReason,
        changed,
      };
    });

    resultsByChunk[chunkIdx] = batchResults;
    completedItems += chunk.length;
    if (!poolController.signal.aborted) {
      onProgress?.(Math.min(completedItems, items.length), items.length, batchResults);
    }
  };

  try {
    const workerCount = Math.min(concurrency, chunks.length);
    const workers: Promise<void>[] = [];
    for (let w = 0; w < workerCount; w += 1) {
      workers.push(
        (async () => {
          while (nextChunkIdx < chunks.length) {
            if (poolController.signal.aborted) throw new DOMException('Aborted', 'AbortError');
            const idx = nextChunkIdx;
            nextChunkIdx += 1;
            try {
              await processChunk(idx);
            } catch (err) {
              poolController.abort(err);
              throw err;
            }
          }
        })(),
      );
    }
    await Promise.all(workers);
    return resultsByChunk.flat();
  } finally {
    if (signal) signal.removeEventListener('abort', onExternalAbort);
  }
}
