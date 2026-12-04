import { hostOf, isLink } from './bookmarks.ts';
import { normalizeUrlForDedup } from './urlRules.ts';

export interface DuplicateEntry {
  id: string;
  title: string;
  url: string;
  folderId: string;
  folderPath: string;
  dateAdded: number;
  order: number;
}

export interface DuplicateGroup {
  key: string;
  url: string;
  host: string;
  /** 按建议保留优先级排序，首项为默认保留项（优先更早收藏时间）。 */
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
    const aTime = a.dateAdded > 0 ? a.dateAdded : Number.POSITIVE_INFINITY;
    const bTime = b.dateAdded > 0 ? b.dateAdded : Number.POSITIVE_INFINITY;
    if (aTime !== bTime) return aTime - bTime;
    return a.order - b.order;
  });
}

/**
 * 扫描收藏夹根目录及全部子目录中的重复书签（支持 URL 规范化比对：
 * 忽略 http/https、www.、末尾斜杠与常见追踪参数，保留 SPA #/ 路由）。
 */
export function scanDuplicateBookmarks(rootNode: chrome.bookmarks.BookmarkTreeNode): DuplicateScanResult {
  const rootLabel = '书签栏根目录';
  const byKey = new Map<string, DuplicateEntry[]>();
  let order = 0;

  const walk = (node: chrome.bookmarks.BookmarkTreeNode, path: string) => {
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
          dateAdded: child.dateAdded || 0,
          order: order++,
        });
        byKey.set(normKey, list);
      } else if (!child.url) {
        const name = child.title || '未命名分组';
        const nextPath = path === rootLabel ? name : `${path} / ${name}`;
        walk(child, nextPath);
      }
    }
  };

  walk(rootNode, rootLabel);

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

/** 执行用户确认后的重复书签删除（单条容错）。 */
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
      /* 忽略已被删除的失效节点 */
    }
  }

  return { deleted: deletedIds.length, deletedIds };
}
