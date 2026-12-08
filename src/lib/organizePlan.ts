import type { AuditFolderSummary, BatchRenameInput, BatchRenameSuggestion, FolderAuditSuggestion } from './ai.ts';
import { isLink } from './bookmarks.ts';
import type { DuplicateGroup } from './dedup.ts';
import { ROOT_FOLDER_LABEL } from './storage.ts';
import type { BookmarkItem, FlatFolder, FolderNode, PageKind } from './types.ts';
import { findReadingFolder, normalizeUrlForDedup } from './urlRules.ts';

export const PLANNED_FOLDER_PREFIX = '__planned__:';

export interface ScopeOption {
  id: string;
  label: string;
  items: BatchRenameInput[];
}

export interface FlatFolderOption {
  id: string;
  parentId?: string;
  title?: string;
  pathLabel: string;
}

export interface BookmarkRenameChange {
  id: string;
  originalTitle: string;
  nextTitle: string;
  originalFolderId: string;
  nextFolderId: string;
}

export interface DupGroupState {
  group: DuplicateGroup;
  keepId: string;
  selectedDelete: Record<string, boolean>;
}

export function collectFlatFolders(tops: FolderNode[]): FlatFolderOption[] {
  const out: FlatFolderOption[] = [];

  const walk = (folder: FolderNode, prefix: string) => {
    const pathLabel = prefix ? `${prefix} / ${folder.title}` : folder.title;
    out.push({ id: folder.id, parentId: folder.parentId, title: folder.title, pathLabel });
    for (const child of folder.children) {
      walk(child, pathLabel);
    }
  };

  for (const top of tops) {
    walk(top, '');
  }
  return out;
}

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
    folderPath: ROOT_FOLDER_LABEL,
  }));

  const allItems: BatchRenameInput[] = [...rootItems];
  for (const top of tops) {
    walk(top, '', allItems);
  }

  options.push({ id: '__all__', label: `全部书签（${allItems.length} 条）`, items: allItems });

  if (rootItems.length > 0) {
    options.push({ id: rootId, label: `${ROOT_FOLDER_LABEL}（${rootItems.length} 条）`, items: rootItems });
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

  const byId = new Map(flatFolders.map((f) => [f.id, f]));
  const leafTitle = (f: FlatFolderOption) =>
    f.title || f.pathLabel.split(' / ').pop() || f.pathLabel;

  // 按文件夹 ID 沿 parentId 链路重建路径，避免前缀替换导致链式改名重复改写或同级同名串改
  const pathById = new Map<string, string>();
  const computePath = (id: string, visiting = new Set<string>()): string => {
    const cached = pathById.get(id);
    if (cached !== undefined) return cached;
    const node = byId.get(id);
    if (!node) return '';
    if (visiting.has(id)) return renameById.get(id) || leafTitle(node);
    visiting.add(id);

    const name = renameById.get(id) || leafTitle(node);
    const nextParentId = moveParentById.get(id) ?? node.parentId;
    let fullPath = name;
    if (nextParentId && nextParentId !== rootId && byId.has(nextParentId)) {
      const parentPath = computePath(nextParentId, visiting);
      if (parentPath) fullPath = `${parentPath} / ${name}`;
    } else if (!node.parentId && !moveParentById.has(id)) {
      const parts = node.pathLabel.split(' / ');
      parts[parts.length - 1] = name;
      fullPath = parts.join(' / ');
    }
    pathById.set(id, fullPath);
    return fullPath;
  };

  const projected: FlatFolderOption[] = [];
  for (const f of flatFolders) {
    const pathLabel = computePath(f.id);
    if (removedIds.has(f.id)) continue;
    projected.push({
      id: f.id,
      parentId: moveParentById.get(f.id) ?? f.parentId,
      title: renameById.get(f.id) || leafTitle(f),
      pathLabel,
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
      parentId: act.parentId || rootId,
      title: cleanName,
      pathLabel: `${fullPath}（拟新建）`,
    });
  }

  return projected;
}

export function findExistingBookmarkByNormUrl(
  root: chrome.bookmarks.BookmarkTreeNode,
  targetUrl: string,
): chrome.bookmarks.BookmarkTreeNode | null {
  const targetNorm = normalizeUrlForDedup(targetUrl);
  if (!targetNorm) return null;

  let rootMatch: chrome.bookmarks.BookmarkTreeNode | null = null;
  let folderMatch: chrome.bookmarks.BookmarkTreeNode | null = null;

  const walk = (node: chrome.bookmarks.BookmarkTreeNode, isRootLevel: boolean) => {
    for (const c of node.children || []) {
      if (isLink(c)) {
        if (normalizeUrlForDedup(c.url) === targetNorm) {
          if (isRootLevel) {
            if (!rootMatch) rootMatch = c;
          } else if (!folderMatch) {
            folderMatch = c;
          }
        }
      } else if (!c.url) {
        walk(c, false);
      }
    }
  };
  walk(root, true);

  return rootMatch || folderMatch;
}

export function pickDefaultFolderId(
  folderList: FlatFolder[],
  kind: PageKind,
  rootId: string,
  lastFolderId: string,
): string {
  const readingFolder = findReadingFolder(folderList);
  if (kind.kind === 'content' && readingFolder) return readingFolder.id;

  const lastFolder = folderList.find((f) => f.id === lastFolderId);
  if (lastFolder) return lastFolder.id;

  const firstFolder =
    folderList.find((f) => !f.isRoot && !f.hasChildren) ||
    folderList.find((f) => !f.isRoot) ||
    folderList[0];

  return firstFolder ? firstFolder.id : rootId;
}

export function buildCandidateFolders(
  folderList: FlatFolder[],
  preferredIds: Array<string | undefined>,
  maxCount = 3,
): FlatFolder[] {
  const byId = new Map(folderList.map((f) => [f.id, f]));
  const result: FlatFolder[] = [];
  const seen = new Set<string>();

  const pushIfValid = (folder: FlatFolder | undefined) => {
    if (!folder || seen.has(folder.id)) return;
    seen.add(folder.id);
    result.push(folder);
  };

  for (const id of preferredIds) {
    if (!id) continue;
    pushIfValid(byId.get(id));
    if (result.length >= maxCount) return result;
  }

  for (const f of folderList) {
    if (f.isRoot) continue;
    if (!f.hasChildren) {
      pushIfValid(f);
      if (result.length >= maxCount) return result;
    }
  }

  for (const f of folderList) {
    if (f.isRoot) continue;
    pushIfValid(f);
    if (result.length >= maxCount) return result;
  }

  return result;
}

export function buildInitialDupStates(groups: DuplicateGroup[]): DupGroupState[] {
  return groups.map((group) => {
    const selectedDelete: Record<string, boolean> = {};
    for (const entry of group.entries) {
      if (entry.id === group.defaultKeepId) continue;
      selectedDelete[entry.id] = true;
    }
    return { group, keepId: group.defaultKeepId, selectedDelete };
  });
}

export function indexBookmarksByFolder(tops: FolderNode[]): {
  byFolder: Map<string, BookmarkItem[]>;
  byId: Map<string, BookmarkItem>;
} {
  const byFolder = new Map<string, BookmarkItem[]>();
  const byId = new Map<string, BookmarkItem>();

  const walk = (folder: FolderNode): BookmarkItem[] => {
    const list: BookmarkItem[] = [...folder.items];
    for (const it of folder.items) byId.set(it.id, it);
    for (const child of folder.children) list.push(...walk(child));
    byFolder.set(folder.id, list);
    return list;
  };

  for (const top of tops) walk(top);
  return { byFolder, byId };
}

export function preserveRootShortcuts(
  batch: BatchRenameSuggestion[],
  rootId: string,
): BatchRenameSuggestion[] {
  // 根目录书签视为书签栏快捷方式，批量分类不自动移出根目录，仅保留名称建议
  return batch.map((item) => {
    if (item.originalFolderId === rootId && item.folderChanged) {
      const titleOnlyChanged = item.titleChanged;
      return {
        ...item,
        suggestedFolderId: item.originalFolderId,
        suggestedFolderPath: item.originalFolderPath,
        folderChanged: false,
        changed: titleOnlyChanged,
        reason: titleOnlyChanged ? item.reason : '快捷方式保留在根目录',
      };
    }
    return item;
  });
}

export function switchDupGroupKeep(
  states: DupGroupState[],
  groupKey: string,
  nextKeepId: string,
): DupGroupState[] {
  return states.map((st) => {
    if (st.group.key !== groupKey || st.keepId === nextKeepId) return st;
    const oldKeepId = st.keepId;
    const nextDel: Record<string, boolean> = { ...st.selectedDelete };
    delete nextDel[nextKeepId];
    nextDel[oldKeepId] = true;
    return { ...st, keepId: nextKeepId, selectedDelete: nextDel };
  });
}

export function toggleDupGroupEntry(
  states: DupGroupState[],
  groupKey: string,
  entryId: string,
  selected: boolean,
): DupGroupState[] {
  return states.map((st) => {
    if (st.group.key !== groupKey || !(entryId in st.selectedDelete)) return st;
    return { ...st, selectedDelete: { ...st.selectedDelete, [entryId]: selected } };
  });
}

export function collectDupDeleteIds(states: DupGroupState[]): string[] {
  const ids: string[] = [];
  for (const st of states) {
    for (const entry of st.group.entries) {
      if (entry.id !== st.keepId && st.selectedDelete[entry.id]) ids.push(entry.id);
    }
  }
  return ids;
}
