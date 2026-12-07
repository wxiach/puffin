import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildRootTree } from '../src/lib/bookmarks.ts';
import { detectPageKind, normalizeUrlForDedup, parseUrl } from '../src/lib/urlRules.ts';
import { chunkItemsByFolder, DEEPSEEK_ORIGIN, testDeepSeekConnection } from '../src/lib/ai.ts';
import { applyDuplicateCleanup, scanDuplicateBookmarks } from '../src/lib/dedup.ts';
import {
  applyUnifiedOrganizePlan,
  buildProjectedFolders,
  collectFlatFolders,
  collectScopeItems,
  PLANNED_FOLDER_PREFIX,
} from '../src/lib/batchApply.ts';
import { classifyIconPixels } from '../src/lib/iconTone.ts';
import {
  SNAPSHOTS_STORAGE_KEY,
  appendSnapshotList,
  buildSnapshotData,
  countSnapshotStats,
  listSnapshots,
  restoreSnapshotData,
  type BookmarkSnapshot,
} from '../src/lib/snapshots.ts';

type Node = chrome.bookmarks.BookmarkTreeNode;

function createMockChrome(initialRoot: Node) {
  let seq = 1000;
  const tree: Node = { id: '0', title: '', children: [structuredClone(initialRoot)] };

  const findById = (cur: Node, id: string): Node | null => {
    if (cur.id === id) return cur;
    for (const c of cur.children || []) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return null;
  };

  const findParentAndIdx = (
    cur: Node,
    id: string,
  ): { parent: Node; idx: number; node: Node } | null => {
    const kids = cur.children || [];
    for (let i = 0; i < kids.length; i += 1) {
      if (kids[i].id === id) return { parent: cur, idx: i, node: kids[i] };
      const hit = findParentAndIdx(kids[i], id);
      if (hit) return hit;
    }
    return null;
  };

  return {
    getRoot: () => tree.children![0],
    api: {
      bookmarks: {
        getTree: async () => [structuredClone(tree)],
        get: async (id: string) => {
          const hit = findById(tree, id);
          return hit ? [structuredClone(hit)] : [];
        },
        getSubTree: async (id: string) => {
          const hit = findById(tree, id);
          return hit ? [structuredClone(hit)] : [];
        },
        create: async (details: chrome.bookmarks.BookmarkCreateArg) => {
          const parent = findById(tree, details.parentId || '1');
          if (!parent) throw new Error('parent not found');
          const node: Node = {
            id: String(++seq),
            parentId: parent.id,
            title: details.title || '',
            dateAdded: Date.now(),
            ...(details.url ? { url: details.url } : { children: [] }),
          };
          parent.children = parent.children || [];
          const idx =
            typeof details.index === 'number'
              ? Math.min(details.index, parent.children.length)
              : parent.children.length;
          parent.children.splice(idx, 0, node);
          return structuredClone(node);
        },
        update: async (id: string, changes: { title?: string; url?: string }) => {
          const node = findById(tree, id);
          if (!node) throw new Error('not found');
          if (changes.title !== undefined) node.title = changes.title;
          if (changes.url !== undefined) node.url = changes.url;
          return structuredClone(node);
        },
        move: async (id: string, dest: { parentId?: string; index?: number }) => {
          const hit = findParentAndIdx(tree, id);
          if (!hit) throw new Error('not found');
          hit.parent.children!.splice(hit.idx, 1);
          const target = findById(tree, dest.parentId || hit.parent.id);
          if (!target) throw new Error('target not found');
          target.children = target.children || [];
          hit.node.parentId = target.id;
          const idx =
            typeof dest.index === 'number'
              ? Math.min(dest.index, target.children.length)
              : target.children.length;
          target.children.splice(idx, 0, hit.node);
          return structuredClone(hit.node);
        },
        remove: async (id: string) => {
          const hit = findParentAndIdx(tree, id);
          if (hit) hit.parent.children!.splice(hit.idx, 1);
        },
        removeTree: async (id: string) => {
          const hit = findParentAndIdx(tree, id);
          if (hit) hit.parent.children!.splice(hit.idx, 1);
        },
      },
    },
  };
}

// 1. URL parsing, page kind detection & dedup normalization
const u1 = parseUrl('https://www.v2ex.com/t/1259639#reply105');
const u2 = parseUrl('https://www.v2ex.com/');
assert.equal(detectPageKind(u1).kind, 'content');
assert.equal(u1.trimHash, '#reply105');
assert.equal(detectPageKind(u2).kind, 'site');
assert.equal(u2.trimHash, '');
assert.equal(
  normalizeUrlForDedup('http://www.example.com/docs/?utm_source=x&b=2&a=1#top'),
  normalizeUrlForDedup('https://example.com/docs?a=1&b=2'),
);
assert.notEqual(
  normalizeUrlForDedup('https://oa.corp.com/#/approve'),
  normalizeUrlForDedup('https://oa.corp.com/#/leave'),
);
console.log('PASS urlRules parseUrl, detectPageKind & normalizeUrlForDedup');

// 2. Lossless multi-level snapshot build, stats, rolling cap & restore
const snapSeedRoot: Node = {
  id: '1',
  title: '收藏夹栏',
  children: [
    { id: '10', parentId: '1', title: 'Loose A', url: 'https://loose.example/', dateAdded: 111 },
    { id: '11', parentId: '1', title: 'Extensions', url: 'edge://extensions/', dateAdded: 222 },
    {
      id: '20',
      parentId: '1',
      title: '开发',
      children: [
        {
          id: '21',
          parentId: '20',
          title: '前端',
          children: [
            {
              id: '22',
              parentId: '21',
              title: '组件库',
              children: [
                { id: '30', parentId: '22', title: 'coss ui', url: 'https://coss.com/ui', dateAdded: 333 },
              ],
            },
          ],
        },
      ],
    },
  ],
};

const snapData = buildSnapshotData(snapSeedRoot);
const snapStats = countSnapshotStats(snapData);
assert.deepEqual(snapStats, { folderCount: 3, itemCount: 3 });

let snapList: BookmarkSnapshot[] = [];
for (let i = 1; i <= 12; i++) {
  snapList = appendSnapshotList(
    snapList,
    { id: `s${i}`, createdAt: i * 1000, reason: `r${i}`, stats: snapStats, data: snapData },
    10,
  );
}
assert.equal(snapList.length, 10);
assert.equal(snapList[0].id, 's12');
assert.equal(snapList[9].id, 's3');

const snapMock = createMockChrome(snapSeedRoot);
(globalThis as unknown as { chrome: unknown }).chrome = snapMock.api;
await restoreSnapshotData('1', snapData);
const rootAfterSnap = snapMock.getRoot();
// Non-http bookmark (edge://extensions/) preserved
assert.equal((rootAfterSnap.children || []).some((c) => c.url === 'edge://extensions/'), true);
// 3-level folder & original node dateAdded preserved via reuse
const cossNode = rootAfterSnap.children!.find((c) => c.title === '开发')!.children![0].children![0].children![0];
assert.equal(cossNode?.id, '30');
assert.equal(cossNode?.dateAdded, 333);

// Legacy snapshot key migration (neattab_snapshots -> puffin_snapshots)
const mockLocalStore: Record<string, unknown> = {
  neattab_snapshots: [
    { id: 'legacy-1', createdAt: 1000, reason: '旧版存档', stats: snapStats, data: snapData },
  ],
};
(globalThis as unknown as { chrome: unknown }).chrome = {
  ...snapMock.api,
  storage: {
    local: {
      get: async (keys: string | string[]) => {
        const list = Array.isArray(keys) ? keys : [keys];
        const out: Record<string, unknown> = {};
        for (const k of list) {
          if (k in mockLocalStore) out[k] = mockLocalStore[k];
        }
        return out;
      },
      set: async (items: Record<string, unknown>) => {
        Object.assign(mockLocalStore, items);
      },
      remove: async (key: string) => {
        delete mockLocalStore[key];
      },
    },
  },
};
const migratedSnaps = await listSnapshots();
assert.equal(migratedSnaps.length, 1);
assert.equal(migratedSnaps[0].id, 'legacy-1');
assert.equal(Array.isArray(mockLocalStore[SNAPSHOTS_STORAGE_KEY]), true);
assert.equal('neattab_snapshots' in mockLocalStore, false);
console.log('PASS snapshots build, stats, rolling retention, legacy migration & lossless 3-level restore');

// 3. Normalized URL deduplication scan & cleanup: root shortcut always wins over subfolder copies
const dupSeedRoot: Node = {
  id: '1',
  title: '收藏夹栏',
  children: [
    // Root shortcut added LATER (dateAdded: 500) than folder copy (dateAdded: 100) -> STILL keeps root!
    { id: 'r1', parentId: '1', title: 'Root Shortcut GitHub', url: 'https://github.com/org/repo/', dateAdded: 500 },
    {
      id: 'f1',
      parentId: '1',
      title: '开发',
      children: [
        { id: 'b1', parentId: 'f1', title: 'Folder GitHub Early', url: 'http://www.github.com/org/repo?utm_source=x', dateAdded: 100 },
        { id: 'b2', parentId: 'f1', title: 'Docs Early', url: 'https://docs.example.com/guide/', dateAdded: 120 },
        { id: 'b3', parentId: 'f1', title: 'SPA A', url: 'https://oa.corp.com/#/a', dateAdded: 100 },
        { id: 'b4', parentId: 'f1', title: 'SPA B', url: 'https://oa.corp.com/#/b', dateAdded: 200 },
      ],
    },
    {
      id: 'f2',
      parentId: '1',
      title: '收藏',
      children: [
        { id: 'b5', parentId: 'f2', title: 'Docs Late', url: 'http://docs.example.com/guide?spm=123', dateAdded: 400 },
      ],
    },
  ],
};

const scan1 = scanDuplicateBookmarks(dupSeedRoot);
assert.equal(scan1.groupCount, 2);
assert.equal(scan1.extraCount, 2);
const githubGroup = scan1.groups.find((g) => g.host === 'github.com');
const docsGroup = scan1.groups.find((g) => g.host === 'docs.example.com');
assert.ok(githubGroup);
assert.ok(docsGroup);
// Root shortcut must be kept even when folder entry has earlier dateAdded
assert.equal(githubGroup.defaultKeepId, 'r1');
assert.equal(githubGroup.entries.map((e) => e.id).join(','), 'r1,b1');
// Two subfolder duplicates keep earlier dateAdded
assert.equal(docsGroup.defaultKeepId, 'b2');
assert.equal(docsGroup.entries.map((e) => e.id).join(','), 'b2,b5');

const dupMock = createMockChrome(dupSeedRoot);
(globalThis as unknown as { chrome: unknown }).chrome = dupMock.api;
const cleanRes = await applyDuplicateCleanup(['b1', 'b5']);
assert.equal(cleanRes.deleted, 2);
assert.deepEqual(cleanRes.deletedIds, ['b1', 'b5']);
assert.equal(scanDuplicateBookmarks(dupMock.getRoot()).groupCount, 0);
console.log('PASS normalized dedup scan & cleanup prioritizing root shortcuts over subfolder copies');

// 4. Dark-mode favicon pixel tone classification
const makePixels = (entries: Array<[number, number, number, number]>) =>
  new Uint8ClampedArray(entries.flat());
assert.equal(
  classifyIconPixels(makePixels([[0, 0, 0, 0], [18, 18, 18, 255], [24, 24, 24, 255]])),
  'dark-mono',
);
assert.equal(
  classifyIconPixels(makePixels([[0, 0, 0, 0], [15, 30, 95, 255], [20, 40, 110, 255]])),
  'dark-color',
);
assert.equal(
  classifyIconPixels(makePixels([[234, 67, 53, 255], [251, 188, 5, 255], [52, 168, 83, 255]])),
  'normal',
);
console.log('PASS iconTone dark-mode favicon classification');

// 5. Folder-clustered AI batch chunking
const clusterChunks = chunkItemsByFolder(
  [
    { id: '1', title: 'A1', url: 'https://a1.com', folderId: 'fA', folderPath: 'A' },
    { id: '2', title: 'B1', url: 'https://b1.com', folderId: 'fB', folderPath: 'B' },
    { id: '3', title: 'A2', url: 'https://a2.com', folderId: 'fA', folderPath: 'A' },
    { id: '4', title: 'B2', url: 'https://b2.com', folderId: 'fB', folderPath: 'B' },
    { id: '5', title: 'C1', url: 'https://c1.com', folderId: 'fC', folderPath: 'C' },
  ],
  3,
);
assert.equal(clusterChunks.length, 2);
assert.deepEqual(clusterChunks[0].map((i) => i.id), ['1', '3']);
assert.deepEqual(clusterChunks[1].map((i) => i.id), ['2', '4', '5']);
console.log('PASS folder-clustered AI batch chunking');

// 6. Native multi-level scope collection, projected folders, move_folder & 4-phase unified apply
const orgSeedRoot: Node = {
  id: '1',
  title: '收藏夹栏',
  children: [
    { id: 'loose1', parentId: '1', title: '未归类 - React 官网', url: 'https://react.dev/', dateAdded: 100 },
    {
      id: 'pf1',
      parentId: '1',
      title: '开发旧名',
      children: [
        {
          id: 'pf1s',
          parentId: 'pf1',
          title: '前端',
          children: [
            { id: 'pb2', parentId: 'pf1s', title: 'DeepSeek AI', url: 'https://chat.deepseek.com/', dateAdded: 100 },
            { id: 'pb3', parentId: 'pf1s', title: 'DeepSeek Dup', url: 'https://chat.deepseek.com/?utm_source=x', dateAdded: 200 },
          ],
        },
      ],
    },
    {
      id: 'pf2',
      parentId: '1',
      title: '零散开发',
      children: [
        { id: 'pb4', parentId: 'pf2', title: 'Vite', url: 'https://vite.dev/', dateAdded: 100 },
      ],
    },
    {
      id: 'pf3',
      parentId: '1',
      title: '云部署',
      children: [
        {
          id: 'pf3s',
          parentId: 'pf3',
          title: 'CDN',
          children: [
            { id: 'pb5', parentId: 'pf3s', title: 'Cloudflare', url: 'https://cloudflare.com/', dateAdded: 100 },
          ],
        },
      ],
    },
    {
      id: 'pfEmpty',
      parentId: '1',
      title: '废目录',
      children: [],
    },
  ],
};

const orgBuilt = buildRootTree(orgSeedRoot);
const orgScopes = collectScopeItems(orgBuilt.tops, orgBuilt.loose, '1');
const allScope = orgScopes.find((s) => s.id === '__all__')!;
// Root bookmark is included in __all__ and selectable for organization
assert.equal(allScope.items.some((it) => it.id === 'loose1'), true);
assert.equal(orgScopes.some((s) => s.id === '1'), true);

const orgFlat = collectFlatFolders(orgBuilt.tops);
const orgAudit = [
  { uid: 'aud-1', type: 'rename' as const, folderId: 'pf1', folderPath: '开发旧名', newName: '开发', reason: '精简目录名' },
  { uid: 'aud-2', type: 'create' as const, parentId: 'pf1s', parentPath: '开发旧名 / 前端', newName: 'AI 工具', moveBookmarkIds: [], reason: '允许原生三级分类' },
  { uid: 'aud-3', type: 'merge' as const, sourceId: 'pf2', sourcePath: '零散开发', targetId: 'pf1', targetPath: '开发旧名', reason: '合并同类目录' },
  { uid: 'aud-4', type: 'delete_empty' as const, folderId: 'pfEmpty', folderPath: '废目录', reason: '清理空目录' },
  // Moving pf3 (which has child pf3s) under pf1 creates native 3-level structure (开发 / 云部署 / CDN)!
  { uid: 'aud-5', type: 'move_folder' as const, folderId: 'pf3', folderPath: '云部署', targetParentId: 'pf1', targetParentPath: '开发旧名', reason: '收拢一级为子分组' },
];

const projected = buildProjectedFolders(orgFlat, orgAudit, '1');
assert.equal(projected.some((f) => f.id === 'pf2'), false);
assert.equal(projected.some((f) => f.id === 'pfEmpty'), false);
assert.equal(projected.find((f) => f.id === 'pf1')?.pathLabel, '开发');
assert.equal(projected.find((f) => f.id === 'pf1s')?.pathLabel, '开发 / 前端');
assert.equal(projected.find((f) => f.id === 'pf3')?.pathLabel, '开发 / 云部署');
assert.equal(projected.find((f) => f.id === 'pf3s')?.pathLabel, '开发 / 云部署 / CDN');
assert.equal(projected.find((f) => f.id === `${PLANNED_FOLDER_PREFIX}aud-2`)?.pathLabel, '开发 / 前端 / AI 工具（拟新建）');

const orgMock = createMockChrome(orgSeedRoot);
(globalThis as unknown as { chrome: unknown }).chrome = orgMock.api;

const unifiedRes = await applyUnifiedOrganizePlan({
  rootId: '1',
  dupDeleteIds: ['pb3'],
  auditSuggestions: orgAudit,
  renameChanges: [
    // Root bookmark renamed and filed into 前端
    { id: 'loose1', url: 'https://react.dev/', originalTitle: '未归类 - React 官网', nextTitle: 'React', originalFolderId: '1', nextFolderId: 'pf1s' },
    // Moved into newly created Level-3 folder
    { id: 'pb2', url: 'https://chat.deepseek.com/', originalTitle: 'DeepSeek AI', nextTitle: 'DeepSeek', originalFolderId: 'pf1s', nextFolderId: `${PLANNED_FOLDER_PREFIX}aud-2` },
    // Redirected from merged folder pf2 -> pf1
    { id: 'pb4', url: 'https://vite.dev/', originalTitle: 'Vite', nextTitle: 'Vite 构建工具', originalFolderId: 'pf2', nextFolderId: 'pf2' },
  ],
});
assert.equal(unifiedRes.deletedDup, 1);
assert.equal(unifiedRes.auditApplied, 5);
assert.equal(unifiedRes.renamedOrMoved, 3);

const orgRootAfter = orgMock.getRoot();
const devDir = orgRootAfter.children!.find((c) => c.id === 'pf1')!;
assert.equal(devDir.title, '开发');
assert.equal(orgRootAfter.children!.some((c) => c.id === 'pf2'), false);
assert.equal(orgRootAfter.children!.some((c) => c.id === 'pf3'), false);
assert.equal(orgRootAfter.children!.some((c) => c.id === 'pfEmpty'), false);
const feDir = devDir.children!.find((c) => c.id === 'pf1s')!;
assert.equal(feDir.children!.some((c) => c.id === 'loose1' && c.title === 'React'), true);
const aiDir = feDir.children!.find((c) => c.title === 'AI 工具')!;
assert.equal(Boolean(aiDir), true);
assert.equal(aiDir.children!.some((c) => c.id === 'pb2' && c.title === 'DeepSeek'), true);
const deployDir = devDir.children!.find((c) => c.id === 'pf3')!;
assert.equal(deployDir.children![0]?.id, 'pf3s');
assert.equal(deployDir.children![0]?.children![0]?.id, 'pb5');
assert.equal(devDir.children!.some((c) => c.id === 'pb4' && c.title === 'Vite 构建工具'), true);
console.log('PASS multi-level scopes, projected folders, move_folder & 4-phase unified apply');

// 7. Project invariants: manifest permissions, version sync, permission gate & automatic pre-apply snapshot
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkgJson = JSON.parse(readFileSync(resolve(repoRoot, 'package.json'), 'utf8')) as {
  version: string;
};
const manifestJson = JSON.parse(
  readFileSync(resolve(repoRoot, 'public/manifest.json'), 'utf8'),
) as {
  version: string;
  permissions?: string[];
  host_permissions?: string[];
  optional_host_permissions?: string[];
};

assert.equal(manifestJson.version, pkgJson.version, 'package.json 与 public/manifest.json 版本号必须一致');

const ALLOWED_PERMISSIONS = new Set(['bookmarks', 'storage', 'favicon', 'activeTab', 'scripting']);
for (const perm of manifestJson.permissions || []) {
  assert.equal(ALLOWED_PERMISSIONS.has(perm), true, `不允许在 permissions 中声明未审批权限: ${perm}`);
}
assert.equal(
  'host_permissions' in manifestJson,
  false,
  '外部域名必须声明在 optional_host_permissions 中，禁止使用 host_permissions',
);
assert.equal(
  (manifestJson.optional_host_permissions || []).includes(DEEPSEEK_ORIGIN),
  true,
  'DEEPSEEK_ORIGIN 必须声明在 optional_host_permissions 中',
);

// Permission gate inside ai.ts must reject before invoking fetch when host permission is missing
const origFetch = globalThis.fetch;
let fetchCalled = false;
globalThis.fetch = (async () => {
  fetchCalled = true;
  throw new Error('fetch should not be called without permission');
}) as typeof fetch;
(globalThis as unknown as { chrome: unknown }).chrome = {
  permissions: {
    contains: async () => false,
  },
};
try {
  const deniedRes = await testDeepSeekConnection({
    enabled: true,
    apiKey: 'sk-test-key',
    model: 'deepseek-flash',
  });
  assert.equal(deniedRes.ok, false);
  assert.equal(fetchCalled, false, '未获得 optional_host_permissions 时禁止发起外部请求');
} finally {
  globalThis.fetch = origFetch;
}

// applyUnifiedOrganizePlan must automatically persist a backup snapshot before modifying bookmarks
const autoSnapStore: Record<string, unknown> = {};
const autoSnapMock = createMockChrome(dupSeedRoot);
(globalThis as unknown as { chrome: unknown }).chrome = {
  ...autoSnapMock.api,
  storage: {
    local: {
      get: async (keys: string | string[]) => {
        const list = Array.isArray(keys) ? keys : [keys];
        const out: Record<string, unknown> = {};
        for (const k of list) {
          if (k in autoSnapStore) out[k] = autoSnapStore[k];
        }
        return out;
      },
      set: async (items: Record<string, unknown>) => {
        Object.assign(autoSnapStore, items);
      },
      remove: async (key: string) => {
        delete autoSnapStore[key];
      },
    },
  },
};
await applyUnifiedOrganizePlan({
  rootId: '1',
  dupDeleteIds: ['b1'],
  auditSuggestions: [],
  renameChanges: [],
});
const savedSnaps = autoSnapStore[SNAPSHOTS_STORAGE_KEY] as BookmarkSnapshot[] | undefined;
assert.equal(Array.isArray(savedSnaps) && savedSnaps.length === 1, true, '批量整理前必须自动写入本地快照');
assert.equal(savedSnaps?.[0]?.reason, '批量整理前');
console.log('PASS manifest permissions, version sync, permission gate & automatic pre-apply snapshot');

console.log('ALL TESTS PASSED');
