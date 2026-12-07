import type { AuditFolderSummary, BatchRenameInput, FolderAuditSuggestion } from './ai.ts';
import { isInsideFolder } from './bookmarks.ts';
import { applyDuplicateCleanup } from './dedup.ts';
import { saveSnapshot } from './snapshots.ts';
import type { BookmarkItem, FolderNode } from './types.ts';

export const PLANNED_FOLDER_PREFIX = '__planned__:';

export interface ScopeOption {
  id: string;
  label: string;
  items: BatchRenameInput[];
}

export interface FlatFolderOption {
  id: string;
  pathLabel: string;
}

export interface BookmarkRenameChange {
  id: string;
  url: string;
  originalTitle: string;
  nextTitle: string;
  originalFolderId: string;
  nextFolderId: string;
}

/** 扁平化收集所有子分组路径，供重归类下拉选择。 */
export function collectFlatFolders(tops: FolderNode[]): FlatFolderOption[] {
  const out: FlatFolderOption[] = [];

  const walk = (folder: FolderNode, prefix: string) => {
    const pathLabel = prefix ? `${prefix} / ${folder.title}` : folder.title;
    out.push({ id: folder.id, pathLabel });
    for (const child of folder.children) {
      walk(child, pathLabel);
    }
  };

  for (const top of tops) {
    walk(top, '');
  }
  return out;
}

/** 收集用于全局目录体检的目录摘要信息。 */
export function collectAuditFolders(tops: FolderNode[]): AuditFolderSummary[] {
  const out: AuditFolderSummary[] = [];

  const walk = (folder: FolderNode, prefix: string) => {
    const path = prefix ? `${prefix} / ${folder.title}` : folder.title;
    out.push({
      id: folder.id,
      parentId: folder.parentId,
      depth: folder.depth,
      title: folder.title,
      path,
      directCount: folder.items.length,
      totalCount: folder.totalCount,
      samples: folder.items.slice(0, 40).map((it) => ({
        id: it.id,
        title: it.title,
        host: it.host,
      })),
    });

    for (const child of folder.children) {
      walk(child, path);
    }
  };

  for (const top of tops) {
    walk(top, '');
  }
  return out;
}

/**
 * 构建批量整理的可选范围列表（包含书签栏根目录书签及全部多级子目录）。
 */
export function collectScopeItems(
  tops: FolderNode[],
  loose: BookmarkItem[],
  rootId: string,
): ScopeOption[] {
  const options: ScopeOption[] = [];

  const walk = (folder: FolderNode, prefix: string, out: BatchRenameInput[]) => {
    const path = prefix ? `${prefix} / ${folder.title}` : folder.title;
    for (const it of folder.items) {
      out.push({ id: it.id, title: it.title, url: it.url, folderId: folder.id, folderPath: path });
    }
    for (const child of folder.children) {
      walk(child, path, out);
    }
  };

  const rootItems: BatchRenameInput[] = loose.map((it) => ({
    id: it.id,
    title: it.title,
    url: it.url,
    folderId: rootId,
    folderPath: '书签栏根目录',
  }));

  const allItems: BatchRenameInput[] = [...rootItems];
  for (const top of tops) {
    walk(top, '', allItems);
  }

  options.push({ id: '__all__', label: `全部书签（${allItems.length} 条）`, items: allItems });

  if (rootItems.length > 0) {
    options.push({ id: rootId, label: `书签栏根目录（${rootItems.length} 条）`, items: rootItems });
  }

  const pushFolderOption = (folder: FolderNode, prefix: string) => {
    const path = prefix ? `${prefix} / ${folder.title}` : folder.title;
    const subItems: BatchRenameInput[] = [];
    walk(folder, prefix, subItems);
    if (subItems.length > 0) {
      const indent = folder.depth > 1 ? '　'.repeat(folder.depth - 1) : '';
      options.push({
        id: folder.id,
        label: `${indent}${path}（${subItems.length} 条）`,
        items: subItems,
      });
    }
    for (const child of folder.children) {
      pushFolderOption(child, path);
    }
  };

  for (const top of tops) {
    pushFolderOption(top, '');
  }

  return options;
}

/** 实时递归核验目录子树内已不含任何书签链接。 */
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

/** 批量应用书签重命名与归类（单条容错）。 */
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
      /* 忽略已被删除或移动的失效节点 */
    }
  }

  return ok;
}

/**
 * 基于目录体检建议构建「预期目录视图」，供后续书签归类阶段使用：
 * - 剔除即将合并或删除的目录，避免 AI 把书签移入即将移除的目录；
 * - 同步反映拟改名与拟归入上级（move_folder）后的路径变化（含其子目录）；
 * - 纳入拟新建目录（ID 以 `__planned__:` 前缀标识），让书签可以直接归入新分类。
 */
export function buildProjectedFolders(
  flatFolders: FlatFolderOption[],
  auditSuggestions: FolderAuditSuggestion[],
  rootId: string,
): FlatFolderOption[] {
  const removedIds = new Set<string>();
  const renameById = new Map<string, string>();
  const moveParentById = new Map<string, string>();

  for (const act of auditSuggestions) {
    if (act.type === 'merge' && act.sourceId) {
      removedIds.add(act.sourceId);
    } else if (act.type === 'delete_empty' && act.folderId) {
      removedIds.add(act.folderId);
    } else if (act.type === 'rename' && act.folderId && act.newName?.trim()) {
      renameById.set(act.folderId, act.newName.trim());
    } else if (act.type === 'move_folder' && act.folderId && act.targetParentId) {
      moveParentById.set(act.folderId, act.targetParentId);
    }
  }

  // 计算目录改名后的新路径映射（先浅后深，确保子目录同步继承上级新名称）
  const pathById = new Map<string, string>();
  const oldPathToNewPath = new Map<string, string>();
  const ordered = [...flatFolders].sort(
    (a, b) => a.pathLabel.split(' / ').length - b.pathLabel.split(' / ').length,
  );

  for (const f of ordered) {
    let nextPath = f.pathLabel;
    for (const [oldP, newP] of oldPathToNewPath) {
      if (nextPath.startsWith(`${oldP} / `)) {
        nextPath = `${newP}${nextPath.slice(oldP.length)}`;
      }
    }
    const renamed = renameById.get(f.id);
    if (renamed) {
      const parts = nextPath.split(' / ');
      parts[parts.length - 1] = renamed;
      const updated = parts.join(' / ');
      oldPathToNewPath.set(f.pathLabel, updated);
      nextPath = updated;
    }
    pathById.set(f.id, nextPath);
  }

  // 应用 move_folder 后的新路径（同时更新其所有子目录路径）
  for (const [folderId, targetParentId] of moveParentById) {
    const oldPath = pathById.get(folderId);
    const parentPath = pathById.get(targetParentId);
    if (!oldPath || !parentPath) continue;
    const leafName = oldPath.split(' / ').pop() || oldPath;
    const nextRootPath = `${parentPath} / ${leafName}`;
    pathById.set(folderId, nextRootPath);

    for (const [id, p] of pathById) {
      if (id !== folderId && p.startsWith(`${oldPath} / `)) {
        pathById.set(id, `${nextRootPath}${p.slice(oldPath.length)}`);
      }
    }
  }

  const projected: FlatFolderOption[] = [];
  for (const f of flatFolders) {
    if (removedIds.has(f.id)) continue;
    projected.push({
      id: f.id,
      pathLabel: pathById.get(f.id) || f.pathLabel,
    });
  }

  for (const act of auditSuggestions) {
    if (act.type !== 'create' || !act.newName?.trim()) continue;
    const cleanName = act.newName.trim();
    const isRootParent = !act.parentId || act.parentId === rootId;
    const parentLabel = isRootParent
      ? ''
      : pathById.get(act.parentId!) || act.parentPath || '';
    const fullPath = parentLabel ? `${parentLabel} / ${cleanName}` : cleanName;
    projected.push({
      id: `${PLANNED_FOLDER_PREFIX}${act.uid}`,
      pathLabel: `${fullPath}（拟新建）`,
    });
  }

  return projected;
}

export interface UnifiedOrganizeApplyResult {
  deletedDup: number;
  renamedOrMoved: number;
  auditApplied: number;
}

/**
 * 统一执行智能整理的 4 阶段写入，彻底避免目录调整与书签归类互相冲突：
 * 1. 清理重复书签（记录已删 ID）；
 * 2. 新建目录 + 目录改名 + 目录归入上级（生成 `__planned__:uid -> realId` 映射）；
 * 3. 应用书签改名与归类移动（解析拟新建目录 ID 与拟合并目录重定向）；
 * 4. 执行目录合并与空目录删除（移除前二次校验为空）。
 */
export async function applyUnifiedOrganizePlan(params: {
  rootId: string;
  dupDeleteIds: string[];
  auditSuggestions: FolderAuditSuggestion[];
  renameChanges: BookmarkRenameChange[];
  snapshotReason?: string;
}): Promise<UnifiedOrganizeApplyResult> {
  const { rootId, dupDeleteIds, auditSuggestions, renameChanges, snapshotReason = '批量整理前' } = params;

  // 批量修改前强制自动备份快照，确保任意调用入口均可一键撤回
  await saveSnapshot(rootId, snapshotReason);

  // 1. 清理重复书签
  const dupRes = await applyDuplicateCleanup(dupDeleteIds);
  const removedIds = new Set<string>(dupRes.deletedIds);

  // 记录在书签优化中已有明确目录归属的书签，避免 create.moveBookmarkIds 重复搬运
  const explicitMovedIds = new Set<string>();
  for (const r of renameChanges) {
    if (r.nextFolderId && r.nextFolderId !== r.originalFolderId) {
      explicitMovedIds.add(r.id);
    }
  }

  const plannedToRealId = new Map<string, string>();
  let auditApplied = 0;

  // 2. 新建目录 + 目录改名 + 归入上级
  for (const act of auditSuggestions) {
    if (act.type !== 'create' || !act.newName) continue;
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
        /* 忽略已被移动或删除的节点 */
      }
    }
    auditApplied += 1;
  }

  for (const act of auditSuggestions) {
    if (act.type !== 'rename' || !act.folderId || !act.newName) continue;
    try {
      await chrome.bookmarks.update(act.folderId, { title: act.newName });
      auditApplied += 1;
    } catch {
      /* 忽略失效节点 */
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
      /* 忽略失效节点 */
    }
  }

  // 构建合并目标链路映射（A -> B -> C 时直接解析到最终目录 C）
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

  // 3. 应用书签改名与归类移动
  const resolvedRenameChanges: BookmarkRenameChange[] = [];
  for (const r of renameChanges) {
    let nextFolderId = r.nextFolderId;
    if (nextFolderId.startsWith(PLANNED_FOLDER_PREFIX)) {
      // 若用户取消勾选了对应的新建目录建议，则回退保持原目录，仅应用标题修改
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

  // 4. 执行目录合并与空目录删除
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
      /* 忽略失效节点 */
    }
  }

  for (const act of auditSuggestions) {
    if (act.type !== 'delete_empty' || !act.folderId) continue;
    if (await isFolderTrulyEmpty(act.folderId)) {
      try {
        await chrome.bookmarks.removeTree(act.folderId);
        auditApplied += 1;
      } catch {
        /* 忽略失效节点 */
      }
    }
  }

  return { deletedDup: dupRes.deleted, renamedOrMoved, auditApplied };
}
