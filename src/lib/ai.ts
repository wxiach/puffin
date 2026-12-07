import type { PageContext } from './pageContext.ts';
import type { AiConfig, FlatFolder, PageKind } from './types.ts';

export const DEEPSEEK_ORIGIN = 'https://api.deepseek.com/*';
export const DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/chat/completions';

export const DEEPSEEK_MODELS = [
  { id: 'deepseek-flash', label: 'deepseek-flash（V4.1 Flash · 推荐）' },
  { id: 'deepseek-v4-pro', label: 'deepseek-v4-pro（V4 Pro）' },
] as const;

export async function hasDeepSeekPermission(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.permissions?.contains) return true;
  try {
    return await chrome.permissions.contains({ origins: [DEEPSEEK_ORIGIN] });
  } catch {
    return false;
  }
}

export async function requestDeepSeekPermission(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.permissions?.request) return true;
  try {
    const already = await hasDeepSeekPermission();
    if (already) return true;
    return await chrome.permissions.request({ origins: [DEEPSEEK_ORIGIN] });
  } catch {
    return false;
  }
}

export function isAiReady(ai: AiConfig | undefined): boolean {
  return Boolean(ai && ai.apiKey.trim().length > 0);
}

interface ChatMessage {
  role: 'system' | 'user';
  content: string;
}

interface DeepSeekResponse {
  choices?: Array<{
    message?: {
      content?: string;
      reasoning_content?: string;
    };
  }>;
  error?: {
    message?: string;
  };
}

function toCleanId(val: unknown): string {
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  return '';
}

function parseJsonLoose<T>(raw: string): T | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced && fenced[1] ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate) as T;
  } catch {
    const objStart = candidate.indexOf('{');
    const objEnd = candidate.lastIndexOf('}');
    if (objStart >= 0 && objEnd > objStart) {
      try {
        return JSON.parse(candidate.slice(objStart, objEnd + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function callDeepSeekJson<T>(
  ai: AiConfig,
  messages: ChatMessage[],
  opts: { maxTokens?: number; timeoutMs?: number; thinking?: boolean; signal?: AbortSignal } = {},
): Promise<{ data: T; latencyMs: number; reasoning?: string }> {
  const apiKey = ai.apiKey.trim();
  if (!apiKey) throw new Error('未填写 DeepSeek API Key');

  // 发请求前强制校验 optional_host_permissions，避免绕过授权访问外部接口
  const permitted = await hasDeepSeekPermission();
  if (!permitted) throw new Error('未授予 DeepSeek 接口访问权限，请在设置中允许后重试');

  const enableThinking = Boolean(opts.thinking);
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? (enableThinking ? 120_000 : 8000);
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);

  const onExternalAbort = () => controller.abort(opts.signal?.reason);
  if (opts.signal) {
    if (opts.signal.aborted) {
      clearTimeout(timer);
      throw new DOMException('Aborted', 'AbortError');
    }
    opts.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const model = ai.model || 'deepseek-flash';
  const supportsThinkingToggle = model === 'deepseek-flash' || model === 'deepseek-v4-pro';
  const payload: Record<string, unknown> = {
    model,
    max_tokens: opts.maxTokens ?? (enableThinking ? 16384 : 200),
    response_format: { type: 'json_object' },
    messages,
  };
  if (supportsThinkingToggle) {
    payload.thinking = { type: enableThinking ? 'enabled' : 'disabled' };
  }
  // 深度思考模式下 DeepSeek 忽略 temperature，仅在非思考模式传递
  if (!enableThinking) {
    payload.temperature = 0.1;
  }

  const started = performance.now();
  try {
    const res = await fetch(DEEPSEEK_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const latencyMs = Math.round(performance.now() - started);
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const errBody = (await res.json()) as DeepSeekResponse;
        if (errBody?.error?.message) msg = errBody.error.message;
      } catch {
        /* 忽略 */
      }
      if (res.status === 401) throw new Error('API Key 无效或已失效');
      if (res.status === 402) throw new Error('DeepSeek 账户余额不足');
      if (res.status === 429) throw new Error('请求过于频繁，请稍后重试');
      throw new Error(msg);
    }

    const body = (await res.json()) as DeepSeekResponse;
    const message = body.choices?.[0]?.message;
    const content = message?.content || '';
    const reasoning = typeof message?.reasoning_content === 'string' ? message.reasoning_content.trim() : undefined;
    const parsed = parseJsonLoose<T>(content);
    if (!parsed) throw new Error('模型返回格式无法解析');
    return { data: parsed, latencyMs, reasoning };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    if (controller.signal.aborted) {
      if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      throw new Error('请求超时，请检查网络');
    }
    throw err instanceof Error ? err : new Error('网络请求失败');
  } finally {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onExternalAbort);
  }
}

export async function testDeepSeekConnection(
  ai: AiConfig,
): Promise<{ ok: true; latencyMs: number } | { ok: false; error: string }> {
  try {
    const { latencyMs } = await callDeepSeekJson<{ ok?: boolean }>(
      ai,
      [
        { role: 'system', content: 'Return strictly valid JSON: {"ok":true}' },
        { role: 'user', content: 'ping' },
      ],
      { maxTokens: 16, timeoutMs: 8000 },
    );
    return { ok: true, latencyMs };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '连接失败' };
  }
}

export interface BookmarkAiSuggestion {
  folderId: string;
  title: string;
  reason: string;
  latencyMs: number;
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
    '你是浏览器书签整理助手。结合网页标题、网址、页面内容摘要与已有目录列表，返回严格 JSON：',
    '{"folderId":"已有目录ID","title":"精简清晰的书签名称","reason":"10字以内简短理由"}',
    '规则：',
    '1. 必须从给定已有目录列表中选最贴切的 folderId（优先具体细分目录，帖子/文章类优先选「阅读清单」类目录）。',
    '2. title 去掉未读数、营销口号、重复网站尾缀；若原标题含糊（如「首页/登录/工作台」），结合页面简介或正文给出准确简洁的名称（4-24 字，不凭空捏造）。',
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
  userLines.push('可选目录（格式：ID|路径）：', folderLines || '(无子目录)');

  const { data, latencyMs } = await callDeepSeekJson<{
    folderId?: string | number;
    title?: string;
    reason?: string;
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
  const reason = typeof data.reason === 'string' ? data.reason.trim().slice(0, 32) : 'DeepSeek 推荐';

  return { folderId, title, reason, latencyMs };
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

/**
 * 按目录聚类打包分批，让同目录书签尽量进入同一批次，保持命名风格与分类判断的一致性。
 */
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

  let systemPrompt: string;
  if (includeRename && includeCategory) {
    systemPrompt = [
      '你是书签批量整理助手。为每条书签给出简洁统一的名称，并在当前分类明显不合适时建议更贴切的目录，返回严格 JSON：',
      '{"items":[{"id":"原ID","title":"建议名称","folderId":"建议目录ID","reason":"8字以内改动理由"}]}',
      '规则：',
      '1. 名称去掉未读数、SEO 营销语、多余的「首页/官网/登录」、冗余站点后缀；同目录书签保持命名风格一致；保留公司/环境名（OA/ERP/UAT）、GitHub owner/repo 与核心主题。',
      '2. folderId 必须来自给定可选目录列表（包含带「拟新建」标记的新目录）；优先归入具体的子目录（二级/三级细分目录），不要把适合子目录的书签堆回一级目录；若原目录在列表中且已合理，直接返回原 folderId，不要为了移动而移动。',
      '3. 名称与目录都无需调整时，原样返回原 title 与原 folderId（reason 填"无需调整"）。',
      '4. 严禁遗漏或改写 id，必须为输入的每一条返回结果。',
    ].join('\n');
  } else if (includeRename) {
    systemPrompt = [
      '你是书签批量命名规范化助手。为每条书签给出更简洁、直观、同目录风格统一的名称，返回严格 JSON：',
      '{"items":[{"id":"原ID","title":"建议名称","reason":"8字以内改动理由"}]}',
      '规则：',
      '1. 去掉未读数、SEO 营销语、多余的「首页/官网/登录」、冗余站点后缀。',
      '2. 保留关键识别信息（如公司/环境名 OA/ERP/UAT、GitHub 的 owner/repo、具体工具或文档主题）。',
      '3. 原标题已经足够简洁清晰时，直接保持原标题不变（reason 填"已简洁"）。',
      '4. 严禁遗漏或改写 id，必须为输入的每一条返回结果。',
    ].join('\n');
  } else {
    systemPrompt = [
      '你是书签批量归类助手。检查每条书签当前所在目录，仅在分类明显不合理或有更匹配目录时建议调整目录，返回严格 JSON：',
      '{"items":[{"id":"原ID","folderId":"建议目录ID","reason":"8字以内改动理由"}]}',
      '规则：',
      '1. folderId 必须来自给定可选目录列表（包含带「拟新建」标记的新目录）；优先归入具体的二级或三级细分目录，减少直接堆在一级目录下的零散书签。',
      '2. 若原目录已在可选列表中且归类合理，直接返回原 folderId（reason 填"无需调整"），不要为了移动而移动。',
      '3. 严禁遗漏或改写 id，必须为输入的每一条返回结果。',
    ].join('\n');
  }

  const chunks = chunkItemsByFolder(items, batchSize);
  const resultsByChunk: BatchRenameSuggestion[][] = new Array(chunks.length);
  let nextChunkIdx = 0;
  let completedItems = 0;

  const processChunk = async (chunkIdx: number) => {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    const chunk = chunks[chunkIdx];
    const payload = chunk.map((it) => ({
      id: it.id,
      folderId: it.folderId,
      folder: it.folderPath,
      title: it.title,
      url: it.url,
    }));

    const userContent = includeCategory
      ? `可选目录（ID|路径）：\n${folderLines}\n\n待整理书签：\n${JSON.stringify(payload)}`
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
            signal,
          },
        );
        data = res.data;
        break;
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') throw err;
        const msg = err instanceof Error ? err.message : '';
        // 认证/余额错误直接上抛，瞬时超时/限流/解析抖动重试一次
        if (attempt === 1 || /API Key|余额不足/.test(msg)) throw err;
        await new Promise((r) => setTimeout(r, 800));
      }
    }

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
        fallbackReason = folderChanged && !titleChanged ? '建议归类' : '精简整理';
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
    onProgress?.(Math.min(completedItems, items.length), items.length, batchResults);
  };

  const workerCount = Math.min(concurrency, chunks.length);
  const workers: Promise<void>[] = [];
  for (let w = 0; w < workerCount; w += 1) {
    workers.push(
      (async () => {
        while (nextChunkIdx < chunks.length) {
          if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
          const idx = nextChunkIdx;
          nextChunkIdx += 1;
          await processChunk(idx);
        }
      })(),
    );
  }
  await Promise.all(workers);

  return resultsByChunk.flat();
}

export type FolderAuditActionType = 'merge' | 'delete_empty' | 'rename' | 'create' | 'move_folder';

export interface FolderAuditSuggestion {
  uid: string;
  type: FolderAuditActionType;
  reason: string;
  // merge
  sourceId?: string;
  sourcePath?: string;
  sourceCount?: number;
  targetId?: string;
  targetPath?: string;
  // delete_empty / rename / move_folder
  folderId?: string;
  folderPath?: string;
  newName?: string;
  // move_folder
  targetParentId?: string;
  targetParentPath?: string;
  // create
  parentId?: string;
  parentPath?: string;
  moveBookmarkIds?: string[];
  moveCount?: number;
}

export interface AuditFolderSummary {
  id: string;
  parentId: string;
  depth: number;
  title: string;
  path: string;
  directCount: number;
  totalCount: number;
  samples: Array<{ id: string; title: string; host: string }>;
}

export async function auditFolderStructure(params: {
  ai: AiConfig;
  rootId: string;
  folders: AuditFolderSummary[];
  signal?: AbortSignal;
}): Promise<{ summary: string; suggestions: FolderAuditSuggestion[] }> {
  const { ai, rootId, folders, signal } = params;
  const byId = new Map(folders.map((f) => [f.id, f]));
  const allBookmarkIds = new Set<string>();
  for (const f of folders) {
    for (const s of f.samples) allBookmarkIds.add(s.id);
  }

  const isDescendant = (id: string, maybeAnc: string) => {
    let cur = byId.get(id);
    while (cur) {
      if (cur.id === maybeAnc) return true;
      cur = byId.get(cur.parentId);
    }
    return false;
  };

  // 计算每个目录的子树最大相对深度（叶子目录为 1，含一层子目录为 2）
  const subtreeHeight = (folderId: string): number => {
    let maxChild = 0;
    for (const f of folders) {
      if (f.parentId === folderId) {
        maxChild = Math.max(maxChild, subtreeHeight(f.id));
      }
    }
    return 1 + maxChild;
  };

  const systemPrompt = [
    '你是书签目录结构规划师。深度分析用户的完整书签目录树，按「少一级、细子级」原则提出克制、高价值的目录结构优化建议，返回严格 JSON：',
    '{"summary":"20~50字具体结构诊断评价","suggestions":[...]}',
    '每条 suggestion 只能是以下 5 种格式之一：',
    '1. 调整目录上级（整体归入其他目录作为子分类）：{"type":"move_folder","folderId":"目录ID","targetParentId":"目标上级目录ID","reason":"15字内理由"}',
    '2. 拆分或新建细分目录：{"type":"create","parentId":"根目录ID或一级/二级目录ID","newName":"新分类名","moveBookmarkIds":["要移入的书签ID"],"reason":"15字内理由"}',
    '3. 合并同义重复或过深目录：{"type":"merge","sourceId":"被合并目录ID","targetId":"目标目录ID","reason":"15字内理由"}',
    '4. 清理空目录：{"type":"delete_empty","folderId":"totalCount为0的空目录ID","reason":"15字内理由"}',
    '5. 规范目录名称：{"type":"rename","folderId":"目录ID","newName":"新名称","reason":"15字内理由"}',
    '核心规划原则（务必严格遵守）：',
    '- 【支持 2~3 级原生目录】：允许并尊重合理的二级、三级细分目录，不要强行把清晰的三级目录拍平；仅对 4 级及以上的过深嵌套建议适当收敛。',
    '- 【一级分类宁少勿多】：一级分类展示在浏览器书签栏，建议收敛在 5~8 个清晰大类。当一级分类过多时，优先使用 move_folder 把细粒度一级目录整体收拢为相关一级目录下的子分组，而不是用 merge 把书签打散混进大目录。',
    '- 【二级/三级分类宁细勿粗】：子分类用于精准定位，必须保留足够细的颗粒度！严禁仅仅因为某个子目录条目少（如 2~5 条）就把它 merge 进父目录或其他主题不同的目录。只有两个目录明显同义重复（如「AI对话」与「AI聊天」）时才使用 merge。',
    '- 【鼓励细化过载目录】：若某个一级目录直接堆放了较多未细分书签（directCount >= 8），或某个二级目录主题混杂且条目较多（directCount >= 12），鼓励用 create 新建清晰的二级/三级分组并列出 moveBookmarkIds。',
    '- 严禁编造不存在的目录 ID 或书签 ID；严禁新建与已有目录重名或高度同义的目录；delete_empty 只能用于 totalCount 为 0 的目录；结构已合理可返回空数组。',
    '- 最多给出 16 条最值得执行的建议。',
  ].join('\n');

  const compactTree = folders.map((f) => ({
    id: f.id,
    parentId: f.parentId,
    depth: f.depth,
    path: f.path,
    directCount: f.directCount,
    totalCount: f.totalCount,
    samples: f.samples.slice(0, 40),
  }));

  const { data } = await callDeepSeekJson<{
    summary?: string;
    suggestions?: Array<Record<string, unknown>>;
  }>(
    ai,
    [
      { role: 'system', content: systemPrompt },
      {
        role: 'user',
        content: `根目录 ID：${rootId}\n当前目录结构：\n${JSON.stringify(compactTree)}`,
      },
    ],
    { thinking: true, maxTokens: 16384, timeoutMs: 120_000, signal },
  );

  const suggestions: FolderAuditSuggestion[] = [];
  const seenKey = new Set<string>();
  const mergedSourceIds = new Set<string>();
  const movedFolderIds = new Set<string>();
  const moveTargetParentIds = new Set<string>();
  let seq = 0;

  for (const raw of Array.isArray(data.suggestions) ? data.suggestions : []) {
    if (!raw || typeof raw !== 'object') continue;
    const type = String(raw.type || '');
    const reason = String(raw.reason || '').trim().slice(0, 48) || '结构优化';

    if (type === 'merge') {
      const sourceId = toCleanId(raw.sourceId);
      const targetId = toCleanId(raw.targetId);
      const src = byId.get(sourceId);
      const dst = byId.get(targetId);
      if (!src || !dst || sourceId === targetId || isDescendant(targetId, sourceId)) continue;
      if (mergedSourceIds.has(sourceId)) continue;
      const k = `merge:${sourceId}:${targetId}`;
      if (seenKey.has(k)) continue;
      seenKey.add(k);
      mergedSourceIds.add(sourceId);
      suggestions.push({
        uid: `aud-${++seq}`,
        type: 'merge',
        sourceId,
        sourcePath: src.path,
        sourceCount: src.totalCount,
        targetId,
        targetPath: dst.path,
        reason,
      });
    } else if (type === 'delete_empty') {
      const folderId = toCleanId(raw.folderId);
      const f = byId.get(folderId);
      const isProtected = /^(阅读清单|稍后阅读|Reading List)$/i.test(f?.title || '');
      if (!f || f.totalCount > 0 || isProtected) continue;
      const k = `del:${folderId}`;
      if (seenKey.has(k)) continue;
      seenKey.add(k);
      suggestions.push({
        uid: `aud-${++seq}`,
        type: 'delete_empty',
        folderId,
        folderPath: f.path,
        reason,
      });
    } else if (type === 'rename') {
      const folderId = toCleanId(raw.folderId);
      const newName = String(raw.newName || '').trim().slice(0, 24);
      const f = byId.get(folderId);
      if (!f || !newName || newName === f.title) continue;
      const k = `ren:${folderId}`;
      if (seenKey.has(k)) continue;
      seenKey.add(k);
      suggestions.push({
        uid: `aud-${++seq}`,
        type: 'rename',
        folderId,
        folderPath: f.path,
        newName,
        reason,
      });
    } else if (type === 'create') {
      const pid = toCleanId(raw.parentId) || rootId;
      const parentFolder = byId.get(pid);
      // 支持原生 1~3 级目录：允许在根目录、一级目录或二级目录下创建
      if (pid !== rootId && (!parentFolder || parentFolder.depth >= 3)) continue;
      const parentId = pid === rootId ? rootId : parentFolder!.id;
      const newName = String(raw.newName || '').trim().slice(0, 24);
      if (!newName) continue;
      const moveBookmarkIds = Array.isArray(raw.moveBookmarkIds)
        ? raw.moveBookmarkIds
            .map((x) => toCleanId(x))
            .filter((id) => allBookmarkIds.has(id))
        : [];
      const k = `cre:${parentId}:${newName.toLowerCase()}`;
      if (seenKey.has(k)) continue;
      seenKey.add(k);
      const parentPath = parentId === rootId ? '根目录' : byId.get(parentId)?.path || '根目录';
      suggestions.push({
        uid: `aud-${++seq}`,
        type: 'create',
        parentId,
        parentPath,
        newName,
        moveBookmarkIds,
        moveCount: moveBookmarkIds.length,
        reason,
      });
    } else if (type === 'move_folder') {
      const folderId = toCleanId(raw.folderId);
      const targetParentId = toCleanId(raw.targetParentId);
      const src = byId.get(folderId);
      const dstParent = byId.get(targetParentId);
      // 保持结果层级 <= 3，避免循环与链式降级
      if (
        !src ||
        !dstParent ||
        folderId === targetParentId ||
        src.parentId === targetParentId ||
        isDescendant(targetParentId, folderId) ||
        dstParent.depth + subtreeHeight(folderId) > 3 ||
        mergedSourceIds.has(folderId) ||
        mergedSourceIds.has(targetParentId) ||
        movedFolderIds.has(targetParentId) ||
        moveTargetParentIds.has(folderId)
      ) {
        continue;
      }
      const k = `move:${folderId}`;
      if (seenKey.has(k)) continue;
      seenKey.add(k);
      movedFolderIds.add(folderId);
      moveTargetParentIds.add(targetParentId);
      suggestions.push({
        uid: `aud-${++seq}`,
        type: 'move_folder',
        folderId,
        folderPath: src.path,
        sourceCount: src.totalCount,
        targetParentId,
        targetParentPath: dstParent.path,
        reason,
      });
    }
  }

  // 兜底补充遗漏的纯空目录建议（跳过稍后阅读等内置语义目录）
  for (const f of folders) {
    if (/^(阅读清单|稍后阅读|Reading List)$/i.test(f.title)) continue;
    if (f.totalCount === 0 && !seenKey.has(`del:${f.id}`) && !mergedSourceIds.has(f.id)) {
      seenKey.add(`del:${f.id}`);
      suggestions.push({
        uid: `aud-${++seq}`,
        type: 'delete_empty',
        folderId: f.id,
        folderPath: f.path,
        reason: '该分类目前为空',
      });
    }
  }

  return {
    summary:
      String(data.summary || '').trim() ||
      (suggestions.length ? `发现 ${suggestions.length} 项可优化建议` : '当前目录结构很清晰，暂无需要调整的项。'),
    suggestions,
  };
}
