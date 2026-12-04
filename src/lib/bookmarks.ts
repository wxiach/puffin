import { canFavicon } from './storage.ts';
import type { BookmarkItem, FolderNode } from './types.ts';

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

export function countLinks(node: chrome.bookmarks.BookmarkTreeNode): number {
  let n = 0;
  for (const c of node.children || []) {
    if (isLink(c)) n += 1;
    else if (!c.url) n += countLinks(c);
  }
  return n;
}

export function faviconSrc(url: string): string {
  if (!canFavicon || !url) return '';
  return `${chrome.runtime.getURL('/_favicon/')}?pageUrl=${encodeURIComponent(url)}&size=32`;
}

export interface BuiltRoot {
  resolvedRootId: string;
  rootName: string;
  tops: FolderNode[];
  loose: BookmarkItem[];
  folderMap: Map<string, FolderNode>;
  itemIndex: Map<string, { item: BookmarkItem; group: string }>;
}

function itemOf(node: chrome.bookmarks.BookmarkTreeNode & { url: string }, group: string): BookmarkItem {
  return {
    id: node.id,
    title: (node.title || node.url || '').trim() || hostOf(node.url),
    url: node.url,
    host: hostOf(node.url),
    group,
    dateAdded: node.dateAdded || 0,
  };
}

export function buildRootTree(rootNode: chrome.bookmarks.BookmarkTreeNode): BuiltRoot {
  const folderMap = new Map<string, FolderNode>();
  const itemIndex = new Map<string, { item: BookmarkItem; group: string }>();

  const buildFolder = (
    node: chrome.bookmarks.BookmarkTreeNode,
    parentId: string,
    depth: number,
    topTitle: string,
  ): FolderNode => {
    const title = (node.title || '未命名').trim();
    const groupTitle = depth === 1 ? title : topTitle;
    const items: BookmarkItem[] = [];
    const children: FolderNode[] = [];
    let totalCount = 0;

    for (const c of node.children || []) {
      if (isLink(c)) {
        const it = itemOf(c, '');
        items.push(it);
        itemIndex.set(it.id, { item: it, group: groupTitle });
        totalCount += 1;
      } else if (!c.url) {
        const child = buildFolder(c, node.id, depth + 1, groupTitle);
        children.push(child);
        totalCount += child.totalCount;
      }
    }

    const folder: FolderNode = { id: node.id, title, parentId, depth, items, children, totalCount };
    folderMap.set(folder.id, folder);
    return folder;
  };

  const tops: FolderNode[] = [];
  const loose: BookmarkItem[] = [];
  for (const child of rootNode.children || []) {
    if (isLink(child)) {
      const it = itemOf(child, '');
      loose.push(it);
      itemIndex.set(it.id, { item: it, group: '书签栏根目录' });
      continue;
    }
    if (child.url) continue;
    tops.push(buildFolder(child, rootNode.id, 1, ''));
  }

  return {
    resolvedRootId: rootNode.id,
    rootName: (rootNode.title || '收藏夹栏').trim(),
    tops,
    loose,
    folderMap,
    itemIndex,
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
