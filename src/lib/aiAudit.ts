import { callDeepSeekJson, toCleanId } from './aiClient.ts';
import { PROTECTED_READING_FOLDER_RE, ROOT_FOLDER_LABEL } from './storage.ts';
import type { AiConfig } from './types.ts';

export type FolderAuditActionType = 'merge' | 'delete_empty' | 'rename' | 'create' | 'move_folder';

export interface FolderAuditSuggestion {
  uid: string;
  type: FolderAuditActionType;
  reason: string;
  sourceId?: string;
  sourcePath?: string;
  targetId?: string;
  targetPath?: string;
  folderId?: string;
  folderPath?: string;
  newName?: string;
  targetParentId?: string;
  targetParentPath?: string;
  parentId?: string;
  parentPath?: string;
  moveBookmarkIds?: string[];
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

function wouldCreateMergeCycle(
  sourceId: string,
  targetId: string,
  mergeMap: Map<string, string>,
): boolean {
  let cur: string | undefined = targetId;
  const visited = new Set<string>();
  while (cur && !visited.has(cur)) {
    if (cur === sourceId) return true;
    visited.add(cur);
    cur = mergeMap.get(cur);
  }
  return false;
}

export function validateFolderAuditSuggestions(params: {
  rootId: string;
  folders: AuditFolderSummary[];
  rawSuggestions: Array<Record<string, unknown>>;
}): FolderAuditSuggestion[] {
  const { rootId, folders, rawSuggestions } = params;
  const byId = new Map(folders.map((f) => [f.id, f]));
  const allBookmarkIds = new Set<string>();
  for (const f of folders) {
    for (const s of f.samples) allBookmarkIds.add(s.id);
  }

  const isDescendant = (id: string, maybeAnc: string): boolean => {
    let cur = byId.get(id);
    while (cur) {
      if (cur.id === maybeAnc) return true;
      cur = byId.get(cur.parentId);
    }
    return false;
  };

  const subtreeHeight = (folderId: string): number => {
    let maxChild = 0;
    for (const f of folders) {
      if (f.parentId === folderId) {
        maxChild = Math.max(maxChild, subtreeHeight(f.id));
      }
    }
    return 1 + maxChild;
  };

  const suggestions: FolderAuditSuggestion[] = [];
  const seenKey = new Set<string>();
  const mergeMap = new Map<string, string>();
  const mergedSourceIds = new Set<string>();
  const mergeTargetIds = new Set<string>();
  const deletedEmptyIds = new Set<string>();
  const renamedFolderIds = new Set<string>();
  const movedFolderIds = new Set<string>();
  const moveTargetParentIds = new Set<string>();
  const createParentIds = new Set<string>();
  let seq = 0;

  // 第一遍先校验移除类动作（merge / delete_empty），避免后续校验受模型返回顺序影响
  for (const raw of rawSuggestions) {
    if (!raw || typeof raw !== 'object') continue;
    const type = String(raw.type || '');
    const reason = String(raw.reason || '').trim().slice(0, 48) || '结构优化';

    if (type === 'merge') {
      const sourceId = toCleanId(raw.sourceId);
      const targetId = toCleanId(raw.targetId);
      const src = byId.get(sourceId);
      const dst = byId.get(targetId);
      if (!src || !dst || sourceId === targetId || isDescendant(targetId, sourceId)) continue;
      if (mergedSourceIds.has(sourceId) || wouldCreateMergeCycle(sourceId, targetId, mergeMap)) continue;
      const k = `merge:${sourceId}:${targetId}`;
      if (seenKey.has(k)) continue;
      seenKey.add(k);
      mergeMap.set(sourceId, targetId);
      mergedSourceIds.add(sourceId);
      mergeTargetIds.add(targetId);
      suggestions.push({
        uid: `aud-${++seq}`,
        type: 'merge',
        sourceId,
        sourcePath: src.path,
        targetId,
        targetPath: dst.path,
        reason,
      });
    }
  }

  for (const raw of rawSuggestions) {
    if (!raw || typeof raw !== 'object') continue;
    if (String(raw.type || '') !== 'delete_empty') continue;
    const reason = String(raw.reason || '').trim().slice(0, 48) || '空文件夹';
    const folderId = toCleanId(raw.folderId);
    const f = byId.get(folderId);
    if (!f || f.totalCount > 0 || PROTECTED_READING_FOLDER_RE.test(f.title)) continue;
    if (mergedSourceIds.has(folderId) || mergeTargetIds.has(folderId)) continue;
    const k = `del:${folderId}`;
    if (seenKey.has(k)) continue;
    seenKey.add(k);
    deletedEmptyIds.add(folderId);
    suggestions.push({
      uid: `aud-${++seq}`,
      type: 'delete_empty',
      folderId,
      folderPath: f.path,
      reason,
    });
  }

  const removedIds = new Set<string>([...mergedSourceIds, ...deletedEmptyIds]);

  for (const raw of rawSuggestions) {
    if (!raw || typeof raw !== 'object') continue;
    const type = String(raw.type || '');
    const reason = String(raw.reason || '').trim().slice(0, 48) || '结构优化';

    if (type === 'rename') {
      const folderId = toCleanId(raw.folderId);
      const newName = String(raw.newName || '').trim().slice(0, 24);
      const f = byId.get(folderId);
      if (!f || !newName || newName === f.title || removedIds.has(folderId)) continue;
      const k = `ren:${folderId}`;
      if (seenKey.has(k)) continue;
      seenKey.add(k);
      renamedFolderIds.add(folderId);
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
      if (pid !== rootId && (!parentFolder || parentFolder.depth >= 3 || removedIds.has(pid))) continue;
      const parentId = pid === rootId ? rootId : parentFolder!.id;
      const newName = String(raw.newName || '').trim().slice(0, 24);
      if (!newName) continue;
      const moveBookmarkIds = Array.isArray(raw.moveBookmarkIds)
        ? raw.moveBookmarkIds.map((x) => toCleanId(x)).filter((id) => allBookmarkIds.has(id))
        : [];
      const k = `cre:${parentId}:${newName.toLowerCase()}`;
      if (seenKey.has(k)) continue;
      seenKey.add(k);
      createParentIds.add(parentId);
      const parentPath = parentId === rootId ? ROOT_FOLDER_LABEL : byId.get(parentId)?.path || ROOT_FOLDER_LABEL;
      suggestions.push({
        uid: `aud-${++seq}`,
        type: 'create',
        parentId,
        parentPath,
        newName,
        moveBookmarkIds,
        reason,
      });
    } else if (type === 'move_folder') {
      const folderId = toCleanId(raw.folderId);
      const targetParentId = toCleanId(raw.targetParentId);
      const src = byId.get(folderId);
      const dstParent = byId.get(targetParentId);
      if (
        !src ||
        !dstParent ||
        folderId === targetParentId ||
        src.parentId === targetParentId ||
        isDescendant(targetParentId, folderId) ||
        dstParent.depth + subtreeHeight(folderId) > 3 ||
        removedIds.has(folderId) ||
        removedIds.has(targetParentId) ||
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
        targetParentId,
        targetParentPath: dstParent.path,
        reason,
      });
    }
  }

  for (const f of folders) {
    if (PROTECTED_READING_FOLDER_RE.test(f.title)) continue;
    if (
      f.totalCount === 0 &&
      !seenKey.has(`del:${f.id}`) &&
      !mergedSourceIds.has(f.id) &&
      !mergeTargetIds.has(f.id) &&
      !renamedFolderIds.has(f.id) &&
      !movedFolderIds.has(f.id) &&
      !moveTargetParentIds.has(f.id) &&
      !createParentIds.has(f.id)
    ) {
      seenKey.add(`del:${f.id}`);
      suggestions.push({
        uid: `aud-${++seq}`,
        type: 'delete_empty',
        folderId: f.id,
        folderPath: f.path,
        reason: '该文件夹目前为空',
      });
    }
  }

  return suggestions;
}

export async function auditFolderStructure(params: {
  ai: AiConfig;
  rootId: string;
  folders: AuditFolderSummary[];
  signal?: AbortSignal;
}): Promise<{ summary: string; suggestions: FolderAuditSuggestion[] }> {
  const { ai, rootId, folders, signal } = params;

  const systemPrompt = [
    '你是书签文件夹结构规划师。分析用户的完整书签文件夹树，按「少一级、细子级」原则提出克制、高价值的结构调整建议，返回严格 JSON：',
    '{"summary":"20~50字结构分析说明","suggestions":[...]}',
    '每条 suggestion 只能是以下 5 种格式之一：',
    '1. 调整上级：{"type":"move_folder","folderId":"文件夹ID","targetParentId":"目标上级ID","reason":"15字内理由"}',
    '2. 新建细分文件夹：{"type":"create","parentId":"根目录ID或一级/二级文件夹ID","newName":"新名称","moveBookmarkIds":["要移入的书签ID"],"reason":"15字内理由"}',
    '3. 合并同义重复文件夹：{"type":"merge","sourceId":"被合并ID","targetId":"目标ID","reason":"15字内理由"}',
    '4. 清理空文件夹：{"type":"delete_empty","folderId":"totalCount为0的ID","reason":"15字内理由"}',
    '5. 规范名称：{"type":"rename","folderId":"文件夹ID","newName":"新名称","reason":"15字内理由"}',
    '原则：',
    '- 保留合理的 2~3 级细分文件夹，仅收敛 4 级以上嵌套。',
    '- 一级文件夹建议收敛在 5~8 个大类；过多时优先用 move_folder 收拢为子文件夹。',
    '- 不要因为子文件夹条目少就合并到父文件夹或其他主题，仅合并明显同义重复的文件夹。',
    '- 严禁编造不存在的 ID，严禁新建重名文件夹，最多给出 16 条建议。',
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
        content: `根目录 ID：${rootId}\n当前文件夹结构：\n${JSON.stringify(compactTree)}`,
      },
    ],
    { thinking: true, maxTokens: 16384, timeoutMs: 120_000, signal },
  );

  const suggestions = validateFolderAuditSuggestions({
    rootId,
    folders,
    rawSuggestions: Array.isArray(data.suggestions) ? data.suggestions : [],
  });

  return {
    summary:
      String(data.summary || '').trim() ||
      (suggestions.length ? `发现 ${suggestions.length} 项可调整建议` : '没有需要调整的文件夹。'),
    suggestions,
  };
}
