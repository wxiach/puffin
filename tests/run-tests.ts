import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildRootTree,
  findNode,
  hostOf,
  isHttpUrl,
  isInsideFolder,
  isLink,
} from '../src/lib/bookmarks.ts';
import {
  buildFolders,
  detectPageKind,
  findReadingFolder,
  normalizeUrlForDedup,
  parseUrl,
} from '../src/lib/urlRules.ts';
import {
  chunkItemsByFolder,
  DEEPSEEK_ORIGIN,
  parseJsonLoose,
  testDeepSeekConnection,
  validateFolderAuditSuggestions,
} from '../src/lib/ai.ts';
import { applyDuplicateCleanup, scanDuplicateBookmarks } from '../src/lib/dedup.ts';
import { applyUnifiedOrganizePlan, isFolderTrulyEmpty } from '../src/lib/batchApply.ts';
import {
  buildCandidateFolders,
  buildProjectedFolders,
  collectFlatFolders,
  collectScopeItems,
  findExistingBookmarkByNormUrl,
  pickDefaultFolderId,
  PLANNED_FOLDER_PREFIX,
  preserveRootShortcuts,
} from '../src/lib/organizePlan.ts';
import { classifyIconPixels } from '../src/lib/iconTone.ts';
import { normalizePrefs, resolveTheme } from '../src/lib/storage.ts';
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

function createMockChrome(initialRoot: Node, opts: { failCreateUrl?: string } = {}) {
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
          if (opts.failCreateUrl && details.url === opts.failCreateUrl) {
            throw new Error('simulated invalid url');
          }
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

// 1. URL rules, bookmarks helpers & storage normalization
const u1 = parseUrl('https://www.v2ex.com/t/1259639#reply105');
const u2 = parseUrl('https://www.v2ex.com/');
assert.equal(detectPageKind(u1).kind, 'content');
assert.equal(u1.trimHash, '#reply105');
assert.equal(detectPageKind(u2).kind, 'site');
assert.equal(u2.trimHash, '');
assert.equal(detectPageKind(parseUrl('https://www.youtube.com/watch?v=abc123')).kind, 'content');
assert.equal(detectPageKind(parseUrl('https://bbs.nga.cn/read.php?tid=12345')).kind, 'content');
assert.equal(detectPageKind(parseUrl('http://10.0.0.8:8080/dashboard')).label, '系统 / 文档');
assert.equal(detectPageKind(parseUrl('https://team.feishu.cn/docx/abc')).label, '系统 / 文档');
assert.equal(
  normalizeUrlForDedup('http://www.example.com/docs/?utm_source=x&b=2&a=1#top'),
  normalizeUrlForDedup('https://example.com/docs?a=1&b=2'),
);
assert.notEqual(
  normalizeUrlForDedup('https://oa.corp.com/#/approve'),
  normalizeUrlForDedup('https://oa.corp.com/#/leave'),
);

assert.equal(hostOf('https://www.github.com/wxiach/puffin'), 'github.com');
assert.equal(hostOf('not-a-url'), '');
assert.equal(isHttpUrl('https://example.com'), true);
assert.equal(isHttpUrl('edge://extensions/'), false);
assert.equal(isLink({ id: '1', title: 'js', url: 'javascript:void(0)' }), false);
assert.equal(isLink({ id: '2', title: 'ext', url: 'edge://extensions/' }), true);

const prefsMigrated = normalizePrefs({
  theme: 'dark',
  lastFolderId: '42',
  ai: { apiKey: '  sk-abc  ', model: 'deepseek-chat' },
});
assert.equal(prefsMigrated.theme, 'dark');
assert.equal(prefsMigrated.lastFolderId, '42');
assert.equal(prefsMigrated.ai.apiKey, 'sk-abc');
assert.equal(prefsMigrated.ai.model, 'deepseek-flash');
assert.equal(resolveTheme('light'), 'light');
assert.equal(resolveTheme('dark'), 'dark');
console.log('PASS urlRules, bookmarks helpers & storage normalization');

// 2. Lossless multi-level snapshot restore (no non-HTTP duplication & rollback on failure)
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
await restoreSnapshotData('1', snapData);
const rootAfterSnap = snapMock.getRoot();
const edgeNodes = (rootAfterSnap.children || []).filter((c) => c.url === 'edge://extensions/');
assert.equal(edgeNodes.length, 1, '重复恢复快照不应翻倍非 HTTP 书签');
assert.equal(edgeNodes[0]?.id, '11');
const cossNode = rootAfterSnap.children!.find((c) => c.title === '开发')!.children![0].children![0].children![0];
assert.equal(cossNode?.id, '30');
assert.equal(cossNode?.dateAdded, 333);

// Rollback when create fails mid-restore
const failSnapData = {
  ...snapData,
  loose: [...snapData.loose, { title: 'Broken', url: 'bad://boom' }],
};
const rollbackMock = createMockChrome(snapSeedRoot, { failCreateUrl: 'bad://boom' });
(globalThis as unknown as { chrome: unknown }).chrome = rollbackMock.api;
await assert.rejects(() => restoreSnapshotData('1', failSnapData));
const rootAfterRollback = rollbackMock.getRoot();
assert.equal(rootAfterRollback.children!.some((c) => c.title === '_puffin_restore_tmp_'), false);
assert.equal(findNode(rootAfterRollback, '10')?.parentId, '1');
assert.equal(findNode(rootAfterRollback, '30')?.parentId, '22');

// Legacy snapshot key migration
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
console.log('PASS snapshots build, non-HTTP dedup restore, failure rollback & legacy migration');

// 3. Normalized URL deduplication scan & cleanup
const dupSeedRoot: Node = {
  id: '1',
  title: '收藏夹栏',
  children: [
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
      title: '阅读清单',
      children: [
        { id: 'b5', parentId: 'f2', title: 'Docs Late', url: 'http://docs.example.com/guide?spm=123', dateAdded: 400 },
      ],
    },
  ],
};

const scan1 = scanDuplicateBookmarks(dupSeedRoot);
assert.equal(scan1.groupCount, 2);
assert.equal(scan1.extraCount, 2);
const githubGroup = scan1.groups.find((g) => g.host === 'github.com')!;
const docsGroup = scan1.groups.find((g) => g.host === 'docs.example.com')!;
assert.equal(githubGroup.defaultKeepId, 'r1');
assert.equal(docsGroup.defaultKeepId, 'b2');

const dupFolders = buildFolders(dupSeedRoot);
assert.equal(findReadingFolder(dupFolders)?.id, 'f2');
assert.equal(findExistingBookmarkByNormUrl(dupSeedRoot, 'https://github.com/org/repo')?.id, 'r1');
assert.equal(pickDefaultFolderId(dupFolders, { kind: 'content', label: '内容 / 帖子' }, '1', 'f1'), 'f2');
assert.equal(pickDefaultFolderId(dupFolders, { kind: 'site', label: '站点入口' }, '1', 'f1'), 'f1');
assert.deepEqual(
  buildCandidateFolders(dupFolders, ['f2', 'f1'], 2).map((f) => f.id),
  ['f2', 'f1'],
);

const dupMock = createMockChrome(dupSeedRoot);
(globalThis as unknown as { chrome: unknown }).chrome = dupMock.api;
assert.equal(await isInsideFolder('b1', 'f1'), true);
assert.equal(await isInsideFolder('b5', 'f1'), false);
assert.equal(await isFolderTrulyEmpty('f1'), false);
const cleanRes = await applyDuplicateCleanup(['b1', 'b5']);
assert.equal(cleanRes.deleted, 2);
assert.equal(await isFolderTrulyEmpty('f2'), true);
assert.equal(scanDuplicateBookmarks(dupMock.getRoot()).groupCount, 0);
console.log('PASS normalized dedup, folder selection helpers & tree predicates');

// 4. Dark-mode favicon tone classification & loose JSON parsing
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
assert.deepEqual(parseJsonLoose<{ ok: boolean }>('```json\n{"ok":true}\n```'), { ok: true });
assert.deepEqual(parseJsonLoose<{ n: number }>('result: {"n": 3} done'), { n: 3 });
assert.equal(parseJsonLoose('not json'), null);
console.log('PASS iconTone & parseJsonLoose');

// 5. Folder-clustered AI batch chunking, root shortcut guard & audit validator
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

const rootKept = preserveRootShortcuts(
  [
    {
      id: 'r1',
      url: 'https://github.com',
      originalFolderId: '1',
      originalFolderPath: '书签栏根目录',
      suggestedFolderId: 'f1',
      suggestedFolderPath: '开发',
      folderChanged: true,
      originalTitle: 'GitHub',
      suggestedTitle: 'GitHub',
      titleChanged: false,
      reason: '建议归类',
      changed: true,
    },
  ],
  '1',
);
assert.equal(rootKept[0].suggestedFolderId, '1');
assert.equal(rootKept[0].folderChanged, false);
assert.equal(rootKept[0].changed, false);

// Cycle & order-independent audit validation
const audited = validateFolderAuditSuggestions({
  rootId: '1',
  folders: [
    { id: 'a', parentId: '1', depth: 1, title: 'A', path: 'A', directCount: 2, totalCount: 2, samples: [] },
    { id: 'b', parentId: '1', depth: 1, title: 'B', path: 'B', directCount: 2, totalCount: 2, samples: [] },
    { id: 'read', parentId: '1', depth: 1, title: '阅读清单', path: '阅读清单', directCount: 0, totalCount: 0, samples: [] },
    { id: 'empty', parentId: '1', depth: 1, title: '空目录', path: '空目录', directCount: 0, totalCount: 0, samples: [] },
  ],
  rawSuggestions: [
    { type: 'rename', folderId: 'a', newName: 'A2', reason: '先改名但后面会被合并' },
    { type: 'move_folder', folderId: 'a', targetParentId: 'b', reason: '会被合并' },
    { type: 'create', parentId: 'a', newName: '子目录', reason: '父目录会被合并' },
    { type: 'merge', sourceId: 'a', targetId: 'b', reason: 'A 合并进 B' },
    { type: 'merge', sourceId: 'b', targetId: 'a', reason: '循环合并应拦截' },
    { type: 'delete_empty', folderId: 'read', reason: '受保护目录应拦截' },
  ],
});
assert.equal(audited.filter((s) => s.type === 'merge').length, 1);
assert.equal(audited.some((s) => s.type === 'rename' && s.folderId === 'a'), false);
assert.equal(audited.some((s) => s.type === 'move_folder' && s.folderId === 'a'), false);
assert.equal(audited.some((s) => s.type === 'create' && s.parentId === 'a'), false);
assert.equal(audited.some((s) => s.type === 'delete_empty' && s.folderId === 'read'), false);
assert.equal(audited.some((s) => s.type === 'delete_empty' && s.folderId === 'empty'), true);
console.log('PASS batch chunking, root shortcut guard & cycle-safe audit validation');

// 6. ID-based projected folders (chained rename + duplicate sibling names) & 4-phase unified apply
const dupNameProjected = buildProjectedFolders(
  [
    { id: 'd1', parentId: '1', title: 'A', pathLabel: 'A' },
    { id: 'd1c', parentId: 'd1', title: 'Sub1', pathLabel: 'A / Sub1' },
    { id: 'd2', parentId: '1', title: 'A', pathLabel: 'A' },
    { id: 'd2c', parentId: 'd2', title: 'Sub2', pathLabel: 'A / Sub2' },
    { id: 'd3', parentId: '1', title: 'B', pathLabel: 'B' },
    { id: 'd3c', parentId: 'd3', title: 'Sub3', pathLabel: 'B / Sub3' },
  ],
  [
    { uid: 'r1', type: 'rename', folderId: 'd1', newName: 'B', reason: 'A -> B' },
    { uid: 'r2', type: 'rename', folderId: 'd3', newName: 'C', reason: 'B -> C' },
  ],
  '1',
);
assert.equal(dupNameProjected.find((f) => f.id === 'd1c')?.pathLabel, 'B / Sub1');
assert.equal(dupNameProjected.find((f) => f.id === 'd2c')?.pathLabel, 'A / Sub2');
assert.equal(dupNameProjected.find((f) => f.id === 'd3c')?.pathLabel, 'C / Sub3');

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
assert.equal(allScope.items.some((it) => it.id === 'loose1'), true);
assert.equal(orgScopes.some((s) => s.id === '1'), true);

const orgFlat = collectFlatFolders(orgBuilt.tops);
const orgAudit = [
  { uid: 'aud-1', type: 'rename' as const, folderId: 'pf1', folderPath: '开发旧名', newName: '开发', reason: '精简名称' },
  { uid: 'aud-2', type: 'create' as const, parentId: 'pf1s', parentPath: '开发旧名 / 前端', newName: 'AI 工具', moveBookmarkIds: [], reason: '三级分类' },
  { uid: 'aud-3', type: 'merge' as const, sourceId: 'pf2', sourcePath: '零散开发', targetId: 'pf1', targetPath: '开发旧名', reason: '合并同类' },
  { uid: 'aud-4', type: 'delete_empty' as const, folderId: 'pfEmpty', folderPath: '废目录', reason: '清理空文件夹' },
  { uid: 'aud-5', type: 'move_folder' as const, folderId: 'pf3', folderPath: '云部署', targetParentId: 'pf1', targetParentPath: '开发旧名', reason: '收拢为子文件夹' },
  // Missing parentId should be skipped gracefully without aborting subsequent phases
  { uid: 'aud-missing', type: 'create' as const, parentId: 'deleted-parent', parentPath: '已删', newName: '跳过', moveBookmarkIds: [], reason: '异常容错' },
];

const projected = buildProjectedFolders(orgFlat, orgAudit.slice(0, 5), '1');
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
    { id: 'loose1', originalTitle: '未归类 - React 官网', nextTitle: 'React', originalFolderId: '1', nextFolderId: 'pf1s' },
    { id: 'pb2', originalTitle: 'DeepSeek AI', nextTitle: 'DeepSeek', originalFolderId: 'pf1s', nextFolderId: `${PLANNED_FOLDER_PREFIX}aud-2` },
    { id: 'pb4', originalTitle: 'Vite', nextTitle: 'Vite 构建工具', originalFolderId: 'pf2', nextFolderId: 'pf2' },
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
console.log('PASS ID-based projected folders, move_folder & resilient 4-phase unified apply');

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
    apiKey: 'sk-test-key',
    model: 'deepseek-flash',
  });
  assert.equal(deniedRes.ok, false);
  assert.equal(fetchCalled, false, '未获得 optional_host_permissions 时禁止发起外部请求');
} finally {
  globalThis.fetch = origFetch;
}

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
