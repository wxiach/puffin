import { hostOf, isLink } from './bookmarks.ts';
import { ROOT_FOLDER_LABEL } from './storage.ts';
import { normalizeUrlForDedup } from './urlRules.ts';

export interface DuplicateEntry {
  id: string;
  title: string;
  url: string;
  folderId: string;
  folderPath: string;
  isRoot: boolean;
  dateAdded: number;
  order: number;
}

export interface DuplicateGroup {
  key: string;
  url: string;
  host: string;
  entries: DuplicateEntry[];
  defaultKeepId: string;
}

export interface DuplicateScanResult {
  groups: DuplicateGroup[];
  groupCount: number;
  extraCount: number;
}

export interface DuplicateCleanupResult {
  deleted: number;
  deletedIds: string[];
}

function sortDuplicateEntries(entries: DuplicateEntry[]): DuplicateEntry[] {
  return [...entries].sort((a, b) => {
    // 根目录书签视为书签栏快捷方式，与子文件夹重复时优先保留根目录
    if (a.isRoot !== b.isRoot) return a.isRoot ? -1 : 1;
    const aTime = a.dateAdded > 0 ? a.dateAdded : Number.POSITIVE_INFINITY;
    const bTime = b.dateAdded > 0 ? b.dateAdded : Number.POSITIVE_INFINITY;
    if (aTime !== bTime) return aTime - bTime;
    return a.order - b.order;
  });
}

export function scanDuplicateBookmarks(rootNode: chrome.bookmarks.BookmarkTreeNode): DuplicateScanResult {
  const byKey = new Map<string, DuplicateEntry[]>();
  let order = 0;

  const walk = (node: chrome.bookmarks.BookmarkTreeNode, path: string, isRootLevel: boolean) => {
    for (const child of node.children || []) {
      if (isLink(child)) {
        const normKey = normalizeUrlForDedup(child.url);
        const list = byKey.get(normKey) || [];
        list.push({
          id: child.id,
          title: child.title || hostOf(child.url) || child.url,
          url: child.url,
          folderId: node.id,
          folderPath: path,
          isRoot: isRootLevel,
          dateAdded: child.dateAdded || 0,
          order: order++,
        });
        byKey.set(normKey, list);
      } else if (!child.url) {
        const name = child.title || '未命名文件夹';
        const nextPath = isRootLevel ? name : `${path} / ${name}`;
        walk(child, nextPath, false);
      }
    }
  };

  walk(rootNode, ROOT_FOLDER_LABEL, true);

  const groups: DuplicateGroup[] = [];
  for (const [normKey, list] of byKey) {
    if (list.length < 2) continue;
    const entries = sortDuplicateEntries(list);
    const repUrl = entries[0].url;
    groups.push({
      key: normKey,
      url: repUrl,
      host: hostOf(repUrl),
      entries,
      defaultKeepId: entries[0].id,
    });
  }

  const extraCount = groups.reduce((acc, g) => acc + (g.entries.length - 1), 0);
  return {
    groups,
    groupCount: groups.length,
    extraCount,
  };
}

export async function applyDuplicateCleanup(idsToDelete: string[]): Promise<DuplicateCleanupResult> {
  if (
    !idsToDelete.length ||
    typeof chrome === 'undefined' ||
    typeof chrome.bookmarks?.remove !== 'function'
  ) {
    return { deleted: 0, deletedIds: [] };
  }

  const seen = new Set<string>();
  const deletedIds: string[] = [];

  for (const id of idsToDelete) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    try {
      await chrome.bookmarks.remove(id);
      deletedIds.push(id);
    } catch {
      // 忽略已失效节点
    }
  }

  return { deleted: deletedIds.length, deletedIds };
}
