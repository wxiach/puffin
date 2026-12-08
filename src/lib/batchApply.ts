import type { FolderAuditSuggestion } from './ai.ts';
import { isInsideFolder } from './bookmarks.ts';
import { applyDuplicateCleanup } from './dedup.ts';
import {
  PLANNED_FOLDER_PREFIX,
  type BookmarkRenameChange,
} from './organizePlan.ts';
export {
  buildProjectedFolders,
  collectAuditFolders,
  collectFlatFolders,
  collectScopeItems,
  type FlatFolderOption,
  type ScopeOption,
} from './organizePlan.ts';
import { saveSnapshot } from './snapshots.ts';

export async function isFolderTrulyEmpty(folderId: string): Promise<boolean> {
  try {
    const [node] = await chrome.bookmarks.getSubTree(folderId);
    if (!node) return false;

    const hasAnyLink = (n: chrome.bookmarks.BookmarkTreeNode): boolean => {
      if (n.url) return true;
      return (n.children || []).some(hasAnyLink);
    };
    return !hasAnyLink(node);
  } catch {
    return false;
  }
}

function measureSubtreeFolderHeight(node: chrome.bookmarks.BookmarkTreeNode): number {
  let maxChild = 0;
  for (const c of node.children || []) {
    if (!c.url) {
      maxChild = Math.max(maxChild, measureSubtreeFolderHeight(c));
    }
  }
  return 1 + maxChild;
}

async function measureDepthFromRoot(nodeId: string, rootId: string): Promise<number> {
  let depth = 0;
  let cur: string | undefined = nodeId;
  while (cur && cur !== rootId && depth < 10) {
    const nodes: chrome.bookmarks.BookmarkTreeNode[] = await chrome.bookmarks.get(cur);
    const node = nodes[0];
    if (!node) return -1;
    depth += 1;
    cur = node.parentId;
  }
  return cur === rootId ? depth : -1;
}

export async function applyBookmarkRenames(
  changes: BookmarkRenameChange[],
  includeCategory: boolean,
  skipIds?: Set<string>,
): Promise<number> {
  let ok = 0;

  for (const row of changes) {
    if (skipIds?.has(row.id)) continue;
    const nextTitle = row.nextTitle.trim();
    if (!nextTitle) continue;

    try {
      let touched = false;
      if (nextTitle !== row.originalTitle) {
        await chrome.bookmarks.update(row.id, { title: nextTitle });
        touched = true;
      }

      if (includeCategory && row.nextFolderId && row.nextFolderId !== row.originalFolderId) {
        await chrome.bookmarks.move(row.id, { parentId: row.nextFolderId });
        touched = true;
      }

      if (touched) ok += 1;
    } catch {
      // 忽略已失效节点
    }
  }

  return ok;
}

export interface UnifiedOrganizeApplyResult {
  deletedDup: number;
  renamedOrMoved: number;
  auditApplied: number;
}

export async function applyUnifiedOrganizePlan(params: {
  rootId: string;
  dupDeleteIds: string[];
  auditSuggestions: FolderAuditSuggestion[];
  renameChanges: BookmarkRenameChange[];
  snapshotReason?: string;
}): Promise<UnifiedOrganizeApplyResult> {
  const { rootId, dupDeleteIds, auditSuggestions, renameChanges, snapshotReason = '批量整理前' } = params;

  // 批量修改前强制自动保存快照，确保任意调用入口均可撤回
  await saveSnapshot(rootId, snapshotReason);

  const dupRes = await applyDuplicateCleanup(dupDeleteIds);
  const removedIds = new Set<string>(dupRes.deletedIds);

  // 记录在书签优化中已有明确归属的书签，避免 create.moveBookmarkIds 重复搬运
  const explicitMovedIds = new Set<string>();
  for (const r of renameChanges) {
    if (r.nextFolderId && r.nextFolderId !== r.originalFolderId) {
      explicitMovedIds.add(r.id);
    }
  }

  const plannedToRealId = new Map<string, string>();
  let auditApplied = 0;

  for (const act of auditSuggestions) {
    if (act.type !== 'create' || !act.newName) continue;
    try {
      const created = await chrome.bookmarks.create({
        parentId: act.parentId || rootId,
        title: act.newName,
      });
      plannedToRealId.set(`${PLANNED_FOLDER_PREFIX}${act.uid}`, created.id);
      for (const bid of act.moveBookmarkIds || []) {
        if (removedIds.has(bid) || explicitMovedIds.has(bid)) continue;
        try {
          await chrome.bookmarks.move(bid, { parentId: created.id });
        } catch {
          // 忽略已被移动或删除的节点
        }
      }
      auditApplied += 1;
    } catch {
      // 父文件夹可能在扫描后被删，跳过该新建项以避免中断后续阶段
    }
  }

  for (const act of auditSuggestions) {
    if (act.type !== 'rename' || !act.folderId || !act.newName) continue;
    try {
      await chrome.bookmarks.update(act.folderId, { title: act.newName });
      auditApplied += 1;
    } catch {
      // 忽略失效节点
    }
  }

  for (const act of auditSuggestions) {
    if (act.type !== 'move_folder' || !act.folderId || !act.targetParentId) continue;
    if (act.folderId === act.targetParentId) continue;
    if (await isInsideFolder(act.targetParentId, act.folderId)) continue;
    try {
      const [srcNode] = await chrome.bookmarks.getSubTree(act.folderId);
      const dstDepth = await measureDepthFromRoot(act.targetParentId, rootId);
      if (!srcNode || dstDepth < 0) continue;
      if (dstDepth + measureSubtreeFolderHeight(srcNode) > 3) continue;
      await chrome.bookmarks.move(act.folderId, { parentId: act.targetParentId });
      auditApplied += 1;
    } catch {
      // 忽略失效节点
    }
  }

  const mergeParentMap = new Map<string, string>();
  for (const act of auditSuggestions) {
    if (act.type === 'merge' && act.sourceId && act.targetId && act.sourceId !== act.targetId) {
      mergeParentMap.set(act.sourceId, act.targetId);
    }
  }
  const resolveFinalFolderId = (fid: string): string => {
    let cur = fid;
    const visited = new Set<string>();
    while (mergeParentMap.has(cur) && !visited.has(cur)) {
      visited.add(cur);
      cur = mergeParentMap.get(cur)!;
    }
    return cur;
  };

  const resolvedRenameChanges: BookmarkRenameChange[] = [];
  for (const r of renameChanges) {
    let nextFolderId = r.nextFolderId;
    if (nextFolderId.startsWith(PLANNED_FOLDER_PREFIX)) {
      // 若用户取消勾选对应新建文件夹，则保持原文件夹，仅应用标题修改
      nextFolderId = plannedToRealId.get(nextFolderId) || r.originalFolderId;
    } else if (nextFolderId && nextFolderId !== r.originalFolderId) {
      nextFolderId = resolveFinalFolderId(nextFolderId);
    }
    resolvedRenameChanges.push({ ...r, nextFolderId });
  }

  const renamedOrMoved =
    resolvedRenameChanges.length > 0
      ? await applyBookmarkRenames(resolvedRenameChanges, true, removedIds)
      : 0;

  for (const act of auditSuggestions) {
    if (act.type !== 'merge' || !act.sourceId || !act.targetId || act.sourceId === act.targetId) {
      continue;
    }
    const finalTargetId = resolveFinalFolderId(act.targetId);
    if (finalTargetId === act.sourceId) continue;
    if (await isInsideFolder(finalTargetId, act.sourceId)) continue;

    try {
      const [srcNode] = await chrome.bookmarks.getSubTree(act.sourceId);
      for (const child of srcNode?.children || []) {
        if (!child.url && (await isFolderTrulyEmpty(child.id))) {
          await chrome.bookmarks.removeTree(child.id);
          continue;
        }
        await chrome.bookmarks.move(child.id, { parentId: finalTargetId });
      }
      if (await isFolderTrulyEmpty(act.sourceId)) {
        await chrome.bookmarks.removeTree(act.sourceId);
      }
      auditApplied += 1;
    } catch {
      // 忽略失效节点
    }
  }

  for (const act of auditSuggestions) {
    if (act.type !== 'delete_empty' || !act.folderId) continue;
    if (await isFolderTrulyEmpty(act.folderId)) {
      try {
        await chrome.bookmarks.removeTree(act.folderId);
        auditApplied += 1;
      } catch {
        // 忽略失效节点
      }
    }
  }

  return { deletedDup: dupRes.deleted, renamedOrMoved, auditApplied };
}
