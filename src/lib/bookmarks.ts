import { canFaviconUrl } from './storage.ts';
import type { BookmarkItem, FlatFolder, FolderNode } from './types.ts';

export function hostOf(url: string | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export function isLink(
  node: chrome.bookmarks.BookmarkTreeNode | null | undefined,
): node is chrome.bookmarks.BookmarkTreeNode & { url: string } {
  return Boolean(node && node.url && !/^javascript:/i.test(node.url));
}

export function isHttpUrl(raw: string | undefined): boolean {
  try {
    const u = new URL(String(raw || '').trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function findNode(
  node: chrome.bookmarks.BookmarkTreeNode | null | undefined,
  id: string,
): chrome.bookmarks.BookmarkTreeNode | null {
  if (!node) return null;
  if (node.id === id) return node;
  for (const c of node.children || []) {
    const hit = findNode(c, id);
    if (hit) return hit;
  }
  return null;
}

export function faviconSrc(url: string): string {
  if (!canFaviconUrl() || !url) return '';
  return `${chrome.runtime.getURL('/_favicon/')}?pageUrl=${encodeURIComponent(url)}&size=32`;
}

export interface BuiltRoot {
  resolvedRootId: string;
  /** @deprecated 兼容过渡字段，UI 迁移完成后移除 */
  rootName?: string;
  tops: FolderNode[];
  loose: BookmarkItem[];
  /** @deprecated 兼容过渡字段，UI 迁移完成后移除 */
  folderMap?: Map<string, FlatFolder>;
  /** @deprecated 兼容过渡字段，UI 迁移完成后移除 */
  itemIndex?: Map<string, BookmarkItem>;
}

function itemOf(node: chrome.bookmarks.BookmarkTreeNode & { url: string }): BookmarkItem {
  return {
    id: node.id,
    title: (node.title || node.url || '').trim() || hostOf(node.url),
    url: node.url,
    host: hostOf(node.url),
    dateAdded: node.dateAdded || 0,
  };
}

export function buildRootTree(rootNode: chrome.bookmarks.BookmarkTreeNode): BuiltRoot {
  const buildFolder = (
    node: chrome.bookmarks.BookmarkTreeNode,
    parentId: string,
    depth: number,
  ): FolderNode => {
    const title = (node.title || '未命名').trim();
    const items: BookmarkItem[] = [];
    const children: FolderNode[] = [];
    let totalCount = 0;

    for (const c of node.children || []) {
      if (isLink(c)) {
        items.push(itemOf(c));
        totalCount += 1;
      } else if (!c.url) {
        const child = buildFolder(c, node.id, depth + 1);
        children.push(child);
        totalCount += child.totalCount;
      }
    }

    return { id: node.id, title, parentId, depth, items, children, totalCount };
  };

  const tops: FolderNode[] = [];
  const loose: BookmarkItem[] = [];
  for (const child of rootNode.children || []) {
    if (isLink(child)) {
      loose.push(itemOf(child));
      continue;
    }
    if (child.url) continue;
    tops.push(buildFolder(child, rootNode.id, 1));
  }

  return {
    resolvedRootId: rootNode.id,
    tops,
    loose,
  };
}

export async function isInsideFolder(targetId: string, folderId: string): Promise<boolean> {
  let cur: string | undefined = targetId;
  while (cur) {
    if (cur === folderId) return true;
    try {
      const nodes: chrome.bookmarks.BookmarkTreeNode[] = await chrome.bookmarks.get(cur);
      cur = nodes[0]?.parentId;
    } catch {
      return false;
    }
  }
  return false;
}
