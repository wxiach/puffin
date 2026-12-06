import { findNode, hostOf, isHttpUrl, isLink } from './bookmarks.ts';
import { hasExt } from './storage.ts';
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

/** 将当前收藏夹树序列化为本地快照数据（保留任意多级目录与顺序）。 */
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
    root: (rootNode.title || '收藏夹栏').trim(),
    exportedAt: new Date().toISOString(),
    loose,
    folders,
  };
}

/** 统计快照中的分组数与书签总数。 */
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

/** 将新快照插入列表头部并按上限裁剪。 */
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
      reason: String(rec.reason || '手动存档'),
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

/**
 * 读取当前书签树并保存一条本地快照（不触发文件下载）。
 * 用于智能整理或恢复快照前自动兜底，或用户手动存档。
 */
export async function saveSnapshot(
  rootId: string,
  reason: string,
): Promise<BookmarkSnapshot | null> {
  if (!hasExt && typeof chrome?.bookmarks?.getTree !== 'function') return null;

  const [treeRoot] = await chrome.bookmarks.getTree();
  const rootNode = findNode(treeRoot, rootId) || (treeRoot.children || [])[0];
  if (!rootNode) return null;

  const data = buildSnapshotData(rootNode);
  const now = Date.now();
  const snapshot: BookmarkSnapshot = {
    id: `snap_${now}_${Math.random().toString(36).slice(2, 7)}`,
    createdAt: now,
    reason: reason.trim() || '手动存档',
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
  nonHttp: chrome.bookmarks.BookmarkTreeNode[],
): void {
  for (const c of node.children || []) {
    if (c.url && isHttpUrl(c.url)) {
      if (!pool.has(c.url)) pool.set(c.url, []);
      pool.get(c.url)!.push(c);
    } else if (c.url) {
      nonHttp.push(c);
    } else {
      indexExistingBookmarks(c, pool, nonHttp);
    }
  }
}

/**
 * 将快照数据无损恢复到目标书签根目录：
 * - 优先复用已有同 URL 书签节点以保留 dateAdded；
 * - 完整保留 edge:// / chrome:// 等非 http 书签；
 * - 通过临时目录构建完成后再切换，降低恢复中断风险。
 */
export async function restoreSnapshotData(rootId: string, data: SnapshotData): Promise<void> {
  const extReady = typeof chrome !== 'undefined' && Boolean(chrome.bookmarks);
  if (!extReady) throw new Error('当前非扩展环境，无法写入书签');

  const [treeRoot] = await chrome.bookmarks.getTree();
  const rootNode = findNode(treeRoot, rootId) || (treeRoot.children || [])[0];
  if (!rootNode) throw new Error('未找到目标目录');

  const pool = new Map<string, chrome.bookmarks.BookmarkTreeNode[]>();
  const preservedNonHttp: chrome.bookmarks.BookmarkTreeNode[] = [];
  indexExistingBookmarks(rootNode, pool, preservedNonHttp);

  const placeItem = async (parentId: string, item: SnapshotBookmark) => {
    const queue = pool.get(item.url);
    if (queue && queue.length) {
      const reused = queue.shift()!;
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
  for (const it of data.loose || []) await placeItem(tmp.id, it);
  await createTree(tmp.id, data.folders || []);
  for (const special of preservedNonHttp) {
    await chrome.bookmarks.move(special.id, { parentId: tmp.id });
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

/**
 * 恢复指定备份快照：
 * 恢复前自动保存一条「恢复快照前」的本地快照，确保误点恢复也能再次撤回。
 */
export async function restoreSnapshot(rootId: string, snapshot: BookmarkSnapshot): Promise<void> {
  await saveSnapshot(rootId, '恢复快照前');
  await restoreSnapshotData(rootId, snapshot.data);
}
