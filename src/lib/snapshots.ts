import { findNode, hostOf, isHttpUrl, isLink } from './bookmarks.ts';
import { hasBookmarksApi } from './storage.ts';
import type { SnapshotBookmark, SnapshotData, SnapshotFolder } from './types.ts';

export const SNAPSHOTS_STORAGE_KEY = 'puffin_snapshots';
const LEGACY_SNAPSHOTS_STORAGE_KEY = 'neattab_snapshots';
export const MAX_SNAPSHOTS = 10;

export interface SnapshotStats {
  folderCount: number;
  itemCount: number;
}

export interface BookmarkSnapshot {
  id: string;
  createdAt: number;
  reason: string;
  stats: SnapshotStats;
  data: SnapshotData;
}

function serializeFolder(node: chrome.bookmarks.BookmarkTreeNode, depth: number): SnapshotFolder {
  const items: SnapshotBookmark[] = [];
  const children: SnapshotFolder[] = [];
  for (const c of node.children || []) {
    if (isLink(c)) {
      items.push({ title: (c.title || '').trim() || hostOf(c.url), url: c.url });
    } else if (!c.url) {
      children.push(serializeFolder(c, depth + 1));
    }
  }
  const out: SnapshotFolder = { title: (node.title || '未命名').trim(), items };
  if (depth === 1 || children.length > 0) out.children = children;
  return out;
}

export function buildSnapshotData(rootNode: chrome.bookmarks.BookmarkTreeNode): SnapshotData {
  const loose: SnapshotBookmark[] = [];
  const folders: SnapshotFolder[] = [];

  for (const child of rootNode.children || []) {
    if (isLink(child)) {
      loose.push({ title: (child.title || '').trim() || hostOf(child.url), url: child.url });
      continue;
    }
    if (child.url) continue;
    folders.push(serializeFolder(child, 1));
  }

  return {
    version: 1,
    root: (rootNode.title || '书签栏').trim(),
    exportedAt: new Date().toISOString(),
    loose,
    folders,
  };
}

export function countSnapshotStats(data: SnapshotData): SnapshotStats {
  let folderCount = 0;
  let itemCount = Array.isArray(data.loose) ? data.loose.length : 0;

  const walk = (list: SnapshotFolder[]) => {
    for (const f of list) {
      folderCount += 1;
      itemCount += f.items.length;
      if (f.children?.length) walk(f.children);
    }
  };
  walk(Array.isArray(data.folders) ? data.folders : []);

  return { folderCount, itemCount };
}

export function appendSnapshotList(
  existing: BookmarkSnapshot[],
  next: BookmarkSnapshot,
  limit = MAX_SNAPSHOTS,
): BookmarkSnapshot[] {
  return [next, ...existing.filter((item) => item.id !== next.id)].slice(0, limit);
}

function storageAvailable(): boolean {
  return (
    typeof chrome !== 'undefined' &&
    typeof chrome.storage?.local?.get === 'function' &&
    typeof chrome.storage?.local?.set === 'function'
  );
}

function normalizeStoredSnapshots(raw: unknown): BookmarkSnapshot[] {
  if (!Array.isArray(raw)) return [];
  const valid: BookmarkSnapshot[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Partial<BookmarkSnapshot>;
    if (!rec.id || !rec.data || typeof rec.createdAt !== 'number') continue;
    valid.push({
      id: String(rec.id),
      createdAt: rec.createdAt,
      reason: String(rec.reason || '手动保存'),
      stats: countSnapshotStats(rec.data),
      data: rec.data,
    });
  }
  return valid.sort((a, b) => b.createdAt - a.createdAt);
}

export async function listSnapshots(): Promise<BookmarkSnapshot[]> {
  if (!storageAvailable()) return [];
  try {
    const res = await chrome.storage.local.get([SNAPSHOTS_STORAGE_KEY, LEGACY_SNAPSHOTS_STORAGE_KEY]);
    const current = normalizeStoredSnapshots(res[SNAPSHOTS_STORAGE_KEY]);
    if (current.length > 0 || res[SNAPSHOTS_STORAGE_KEY] !== undefined) return current;

    // 兼容旧版本存储键，避免更名升级后丢失历史快照
    const legacy = normalizeStoredSnapshots(res[LEGACY_SNAPSHOTS_STORAGE_KEY]);
    if (legacy.length > 0) {
      await writeSnapshots(legacy);
    }
    return legacy;
  } catch {
    return [];
  }
}

async function writeSnapshots(list: BookmarkSnapshot[]): Promise<void> {
  if (!storageAvailable()) return;
  await chrome.storage.local.set({ [SNAPSHOTS_STORAGE_KEY]: list.slice(0, MAX_SNAPSHOTS) });
  if (typeof chrome.storage.local.remove === 'function') {
    await chrome.storage.local.remove(LEGACY_SNAPSHOTS_STORAGE_KEY);
  }
}

export async function saveSnapshot(
  rootId: string,
  reason: string,
): Promise<BookmarkSnapshot | null> {
  if (!hasBookmarksApi()) return null;

  const [treeRoot] = await chrome.bookmarks.getTree();
  const rootNode = findNode(treeRoot, rootId) || (treeRoot.children || [])[0];
  if (!rootNode) return null;

  const data = buildSnapshotData(rootNode);
  const now = Date.now();
  const snapshot: BookmarkSnapshot = {
    id: `snap_${now}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: now,
    reason: reason.trim() || '手动保存',
    stats: countSnapshotStats(data),
    data,
  };

  const existing = await listSnapshots();
  const nextList = appendSnapshotList(existing, snapshot);
  await writeSnapshots(nextList);
  return snapshot;
}

export async function deleteSnapshot(id: string): Promise<BookmarkSnapshot[]> {
  const existing = await listSnapshots();
  const nextList = existing.filter((s) => s.id !== id);
  await writeSnapshots(nextList);
  return nextList;
}

function indexExistingBookmarks(
  node: chrome.bookmarks.BookmarkTreeNode,
  pool: Map<string, chrome.bookmarks.BookmarkTreeNode[]>,
  nonHttpSpecials: chrome.bookmarks.BookmarkTreeNode[],
): void {
  for (const c of node.children || []) {
    if (isLink(c)) {
      const list = pool.get(c.url) || [];
      list.push(c);
      pool.set(c.url, list);
    } else if (c.url) {
      nonHttpSpecials.push(c);
    } else {
      indexExistingBookmarks(c, pool, nonHttpSpecials);
    }
  }
}

export async function restoreSnapshotData(rootId: string, data: SnapshotData): Promise<void> {
  if (!hasBookmarksApi()) throw new Error('当前非扩展环境，无法写入书签');

  const [treeRoot] = await chrome.bookmarks.getTree();
  const rootNode = findNode(treeRoot, rootId) || (treeRoot.children || [])[0];
  if (!rootNode) throw new Error('未找到目标文件夹');

  const pool = new Map<string, chrome.bookmarks.BookmarkTreeNode[]>();
  const specialBookmarks: chrome.bookmarks.BookmarkTreeNode[] = [];
  indexExistingBookmarks(rootNode, pool, specialBookmarks);

  const movedBackups: Array<{ id: string; parentId: string; title: string }> = [];

  const placeItem = async (parentId: string, item: SnapshotBookmark) => {
    const queue = pool.get(item.url);
    if (queue && queue.length > 0) {
      const reused = queue.shift()!;
      movedBackups.push({
        id: reused.id,
        parentId: reused.parentId || rootNode.id,
        title: reused.title || '',
      });
      await chrome.bookmarks.move(reused.id, { parentId });
      if ((reused.title || '') !== item.title) {
        await chrome.bookmarks.update(reused.id, { title: item.title });
      }
      return;
    }
    await chrome.bookmarks.create({ parentId, title: item.title, url: item.url });
  };

  const createTree = async (parentId: string, folderList: SnapshotFolder[]) => {
    for (const f of folderList) {
      const created = await chrome.bookmarks.create({ parentId, title: f.title });
      for (const it of f.items || []) await placeItem(created.id, it);
      if (f.children?.length) await createTree(created.id, f.children);
    }
  };

  const tmp = await chrome.bookmarks.create({ parentId: rootNode.id, title: '_puffin_restore_tmp_' });
  try {
    for (const it of data.loose || []) await placeItem(tmp.id, it);
    await createTree(tmp.id, data.folders || []);

    // 保留快照里未记录的非 HTTP 书签（如 javascript: 或新增的 edge://），已被复用的不再重复移动
    for (const list of pool.values()) {
      for (const leftover of list) {
        if (!isHttpUrl(leftover.url)) {
          movedBackups.push({
            id: leftover.id,
            parentId: leftover.parentId || rootNode.id,
            title: leftover.title || '',
          });
          await chrome.bookmarks.move(leftover.id, { parentId: tmp.id });
        }
      }
    }
    for (const special of specialBookmarks) {
      movedBackups.push({
        id: special.id,
        parentId: special.parentId || rootNode.id,
        title: special.title || '',
      });
      await chrome.bookmarks.move(special.id, { parentId: tmp.id });
    }
  } catch (err) {
    // 构造临时树失败时把已移入的旧节点回滚原位并清理临时文件夹，避免书签滞留
    for (const backup of movedBackups) {
      try {
        await chrome.bookmarks.move(backup.id, { parentId: backup.parentId });
        await chrome.bookmarks.update(backup.id, { title: backup.title });
      } catch {
        // 忽略回滚中的失效节点
      }
    }
    try {
      await chrome.bookmarks.removeTree(tmp.id);
    } catch {
      // 忽略清理失败
    }
    throw err;
  }

  const [treeAfterStage] = await chrome.bookmarks.getTree();
  const freshRoot = findNode(treeAfterStage, rootNode.id);
  for (const c of freshRoot?.children || []) {
    if (c.id === tmp.id) continue;
    if (c.url) await chrome.bookmarks.remove(c.id);
    else await chrome.bookmarks.removeTree(c.id);
  }

  const [treeBeforePromote] = await chrome.bookmarks.getTree();
  const freshTmp = findNode(treeBeforePromote, tmp.id);
  for (const c of freshTmp?.children || []) {
    await chrome.bookmarks.move(c.id, { parentId: rootNode.id });
  }
  await chrome.bookmarks.remove(tmp.id);
}

export async function restoreSnapshot(rootId: string, snapshot: BookmarkSnapshot): Promise<void> {
  await saveSnapshot(rootId, '恢复快照前');
  await restoreSnapshotData(rootId, snapshot.data);
}
