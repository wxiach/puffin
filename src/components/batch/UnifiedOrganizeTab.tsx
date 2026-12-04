import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Check,
  CheckCircle2,
  Folder,
  FolderPlus,
  Loader2,
  Pencil,
  RotateCcw,
  Sparkles,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { Favicon } from '@/components/Favicon';
import {
  auditFolderStructure,
  batchSuggestRenames,
  isAiReady,
  requestDeepSeekPermission,
  type AuditFolderSummary,
  type BatchRenameSuggestion,
  type FolderAuditSuggestion,
} from '@/lib/ai';
import {
  applyUnifiedOrganizePlan,
  buildProjectedFolders,
  type FlatFolderOption,
  type ScopeOption,
} from '@/lib/batchApply';
import { findNode } from '@/lib/bookmarks';
import { scanDuplicateBookmarks, type DuplicateGroup } from '@/lib/dedup';
import { saveSnapshot } from '@/lib/snapshots';
import type { AiConfig, BookmarkItem, FolderNode } from '@/lib/types';
import { cn } from '@/lib/cn';

type ResultCategory = 'bookmarks' | 'folders' | 'duplicates';

interface EditableRenameRow extends BatchRenameSuggestion {
  selected: boolean;
  draftTitle: string;
  draftFolderId: string;
  editingTitle?: boolean;
  editingFolder?: boolean;
}

interface SelectableAuditRow extends FolderAuditSuggestion {
  selected: boolean;
}

interface DupGroupState {
  group: DuplicateGroup;
  keepId: string;
  selectedDelete: Record<string, boolean>;
}

const AUDIT_BADGE: Record<
  FolderAuditSuggestion['type'],
  { label: string; variant: 'warning' | 'danger' | 'info' | 'success' }
> = {
  move_folder: { label: '归入上级', variant: 'info' },
  merge: { label: '合并', variant: 'warning' },
  delete_empty: { label: '删空目录', variant: 'danger' },
  rename: { label: '目录改名', variant: 'info' },
  create: { label: '新建拆分', variant: 'success' },
};

function buildInitialDupStates(groups: DuplicateGroup[]): DupGroupState[] {
  return groups.map((group) => {
    const selectedDelete: Record<string, boolean> = {};
    for (const entry of group.entries) {
      if (entry.id === group.defaultKeepId) continue;
      selectedDelete[entry.id] = true;
    }
    return { group, keepId: group.defaultKeepId, selectedDelete };
  });
}

function indexBookmarksByFolder(tops: FolderNode[]): {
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

function formatShortDate(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function AffectedBookmarkList({ items, emptyText }: { items: BookmarkItem[]; emptyText?: string }) {
  if (items.length === 0) {
    return emptyText ? <div className="text-xs text-ink3">{emptyText}</div> : null;
  }
  const preview = items.slice(0, 6);
  const rest = items.length - preview.length;

  return (
    <div className="mt-2 pl-3 border-l-2 border-line2 space-y-1">
      {preview.map((it) => (
        <div key={it.id} className="flex items-center gap-2 min-w-0 text-xs">
          <Favicon url={it.url} fallbackText={it.title} className="w-4 h-4 p-0 text-[10px] shrink-0" />
          <span className="text-ink2 truncate">{it.title}</span>
          <span className="text-xs font-mono text-ink3 truncate shrink-0 max-w-[140px]">
            {it.host}
          </span>
        </div>
      ))}
      {rest > 0 && <div className="text-xs text-ink3">其余 {rest} 条书签将一并移入…</div>}
    </div>
  );
}

export function UnifiedOrganizeTab({
  ai,
  rootId,
  tops,
  scopes,
  flatFolders,
  auditFolders,
  busy,
  onBusyChange,
  onOpenAiSettings,
  onApplied,
}: {
  ai: AiConfig;
  rootId: string;
  tops: FolderNode[];
  scopes: ScopeOption[];
  flatFolders: FlatFolderOption[];
  auditFolders: AuditFolderSummary[];
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onOpenAiSettings: () => void;
  onApplied: (summary: string) => void;
}) {
  const defaultScopeId = useMemo(
    () => scopes.find((s) => s.id === '__all__')?.id || scopes[0]?.id || '__all__',
    [scopes],
  );
  const { byFolder: folderItemsMap, byId: bookmarkById } = useMemo(
    () => indexBookmarksByFolder(tops),
    [tops],
  );

  const [scopeId, setScopeId] = useState(defaultScopeId);
  const [phase, setPhase] = useState<'idle' | 'running' | 'review' | 'applying'>('idle');
  const [stageText, setStageText] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // 按需整理维度（重复扫描始终本地运行）
  const [optRename, setOptRename] = useState(true);
  const [optCategory, setOptCategory] = useState(true);
  const [optAudit, setOptAudit] = useState(true);

  const [activeCat, setActiveCat] = useState<ResultCategory>('bookmarks');
  const [auditSummary, setAuditSummary] = useState('');
  const [dupStates, setDupStates] = useState<DupGroupState[]>([]);
  const [auditRows, setAuditRows] = useState<SelectableAuditRow[]>([]);
  const [renameRows, setRenameRows] = useState<EditableRenameRow[]>([]);
  const [onlyChanged, setOnlyChanged] = useState(true);

  const projectedFolders = useMemo(
    () => buildProjectedFolders(flatFolders, auditRows.filter((r) => r.selected), rootId),
    [flatFolders, auditRows, rootId],
  );

  const selectableFolders = useMemo(() => {
    const out: FlatFolderOption[] = [...projectedFolders];
    const seen = new Set(out.map((f) => f.id));
    for (const f of flatFolders) {
      if (!seen.has(f.id)) {
        seen.add(f.id);
        out.push(f);
      }
    }
    return out;
  }, [projectedFolders, flatFolders]);

  const folderPathById = useMemo(() => {
    const map = new Map<string, string>();
    for (const f of selectableFolders) map.set(f.id, f.pathLabel);
    return map;
  }, [selectableFolders]);

  const abortRef = useRef<AbortController | null>(null);
  const aiReady = isAiReady(ai);

  useEffect(() => {
    if (!scopes.some((s) => s.id === scopeId)) {
      setScopeId(defaultScopeId);
    }
  }, [scopes, scopeId, defaultScopeId]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      abortRef.current = null;
    };
  }, []);

  useEffect(() => {
    onBusyChange(phase === 'running' || phase === 'applying');
  }, [phase, onBusyChange]);

  const activeScope = scopes.find((s) => s.id === scopeId) || scopes[0];

  const isRenameModified = (r: EditableRenameRow) =>
    r.draftTitle.trim() !== r.originalTitle || r.draftFolderId !== r.originalFolderId;

  const visibleRenameRows = useMemo(
    () => (onlyChanged ? renameRows.filter((r) => isRenameModified(r) || r.changed) : renameRows),
    [renameRows, onlyChanged],
  );

  const existingCounts = useMemo(() => {
    let dupTotal = 0;
    let dupSelected = 0;
    for (const st of dupStates) {
      for (const entry of st.group.entries) {
        if (entry.id === st.keepId) continue;
        dupTotal += 1;
        if (st.selectedDelete[entry.id]) dupSelected += 1;
      }
    }

    const auditTotal = auditRows.length;
    const auditSelected = auditRows.filter((r) => r.selected).length;
    const renameChanged = renameRows.filter((r) => isRenameModified(r) || r.changed).length;
    const renameSelected = renameRows.filter(
      (r) => r.selected && r.draftTitle.trim() && isRenameModified(r),
    ).length;

    return {
      dupTotal,
      dupSelected,
      auditTotal,
      auditSelected,
      renameChanged,
      renameSelected,
      totalSelected: dupSelected + auditSelected + renameSelected,
    };
  }, [dupStates, auditRows, renameRows]);

  /** 智能整理流水线：规范化去重 → 深度思考目录规划 → 基于预期目录聚类并发整理书签 */
  const runExistingOrganize = async (ac: AbortController) => {
    if (!activeScope) return;
    setAuditSummary('');
    setDupStates([]);
    setAuditRows([]);
    setRenameRows([]);

    let foundDup = 0;
    let foundAudit = 0;
    let foundRename = 0;
    const dupDropIds = new Set<string>();

    setStageText('正在扫描重复书签…');
    if (typeof chrome !== 'undefined' && typeof chrome.bookmarks?.getTree === 'function') {
      const [treeRoot] = await chrome.bookmarks.getTree();
      const rootNode = findNode(treeRoot, rootId) || treeRoot?.children?.[0];
      if (rootNode) {
        const dupRes = scanDuplicateBookmarks(rootNode);
        const scopeIdSet = new Set(activeScope.items.map((it) => it.id));
        const filteredGroups =
          activeScope.id === '__all__'
            ? dupRes.groups
            : dupRes.groups.filter((g) => g.entries.some((e) => scopeIdSet.has(e.id)));
        foundDup = filteredGroups.length;
        for (const g of filteredGroups) {
          for (const entry of g.entries) {
            if (entry.id !== g.defaultKeepId) dupDropIds.add(entry.id);
          }
        }
        setDupStates(buildInitialDupStates(filteredGroups));
      }
    }

    if (!aiReady) {
      if (foundDup > 0) setActiveCat('duplicates');
      setPhase('review');
      return;
    }

    const granted = await requestDeepSeekPermission();
    if (!granted) {
      setErrorMsg('未授予模型接口权限，本次仅完成本地重复书签扫描。');
      if (foundDup > 0) setActiveCat('duplicates');
      setPhase('review');
      return;
    }

    let targetFolders: FlatFolderOption[] = flatFolders;
    const runAuditScope = activeScope.id === '__all__' && optAudit;

    if (runAuditScope && auditFolders.length > 0) {
      setStageText('正在深度思考目录结构…');
      const auditRes = await auditFolderStructure({
        ai,
        rootId,
        folders: auditFolders,
        signal: ac.signal,
      });
      foundAudit = auditRes.suggestions.length;
      setAuditSummary(auditRes.summary);
      setAuditRows(auditRes.suggestions.map((s) => ({ ...s, selected: true })));
      targetFolders = buildProjectedFolders(flatFolders, auditRes.suggestions, rootId);
      if (foundAudit > 0) setActiveCat('folders');
    }

    // 跳过重复待删书签，节省 token 且避免同条目同时出现在两个分类中
    const itemsForAi = activeScope.items.filter((it) => !dupDropIds.has(it.id));

    if ((optRename || optCategory) && itemsForAi.length > 0) {
      const actionLabel =
        optRename && optCategory
          ? '命名与归类'
          : optRename
            ? '命名优化'
            : '分类归档';
      setStageText(`正在深度思考${actionLabel} 0 / ${itemsForAi.length}…`);
      await batchSuggestRenames({
        ai,
        items: itemsForAi,
        includeRename: optRename,
        includeCategory: optCategory && targetFolders.length > 0,
        folders: targetFolders,
        batchSize: 30,
        concurrency: 2,
        thinking: true,
        signal: ac.signal,
        onProgress: (done, total, batch) => {
          setStageText(`正在深度思考${actionLabel} ${done} / ${total}…`);
          // 根目录书签视为书签栏快捷方式，自动分类始终不移出根目录（仅保留名称优化建议）
          const normalizedBatch = batch.map((item) => {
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
          foundRename += normalizedBatch.filter((b) => b.changed).length;
          setRenameRows((prev) => [
            ...prev,
            ...normalizedBatch.map((item) => ({
              ...item,
              selected: item.changed,
              draftTitle: item.suggestedTitle,
              draftFolderId: item.suggestedFolderId,
            })),
          ]);
        },
      });
    }

    if (foundRename > 0) setActiveCat('bookmarks');
    else if (foundAudit > 0) setActiveCat('folders');
    else if (foundDup > 0) setActiveCat('duplicates');

    setPhase('review');
  };

  const handleStart = async () => {
    abortRef.current?.abort();
    setErrorMsg('');

    const ac = new AbortController();
    abortRef.current = ac;
    setPhase('running');

    try {
      await runExistingOrganize(ac);
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        setPhase('review');
      } else {
        setErrorMsg(err instanceof Error ? err.message : '分析过程出错');
        setPhase('review');
      }
    } finally {
      abortRef.current = null;
      setStageText('');
    }
  };

  const handleApply = async () => {
    if (phase === 'applying') return;

    setPhase('applying');
    setErrorMsg('');

    try {
      if (existingCounts.totalSelected === 0) {
        setPhase('review');
        return;
      }

      await saveSnapshot(rootId, '智能整理前');

      const dupDeleteIds: string[] = [];
      for (const st of dupStates) {
        for (const entry of st.group.entries) {
          if (entry.id === st.keepId) continue;
          if (st.selectedDelete[entry.id]) dupDeleteIds.push(entry.id);
        }
      }

      const renameChanges = renameRows
        .filter((r) => r.selected && r.draftTitle.trim() && isRenameModified(r))
        .map((r) => ({
          id: r.id,
          url: r.url,
          originalTitle: r.originalTitle,
          nextTitle: r.draftTitle,
          originalFolderId: r.originalFolderId,
          nextFolderId: r.draftFolderId,
        }));

      const selectedAudit = auditRows.filter((r) => r.selected);

      const res = await applyUnifiedOrganizePlan({
        rootId,
        dupDeleteIds,
        auditSuggestions: selectedAudit,
        renameChanges,
      });

      const summaryParts: string[] = [];
      if (res.deletedDup > 0) summaryParts.push(`清理 ${res.deletedDup} 条重复`);
      if (res.auditApplied > 0) summaryParts.push(`调整 ${res.auditApplied} 项目录`);
      if (res.renamedOrMoved > 0) summaryParts.push(`优化 ${res.renamedOrMoved} 条书签`);

      setPhase('idle');
      setAuditSummary('');
      setDupStates([]);
      setAuditRows([]);
      setRenameRows([]);
      onApplied(summaryParts.length > 0 ? `已${summaryParts.join('，')}（已存备份快照）` : '已完成整理');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '部分写入失败，可在「备份快照」中还原');
      setPhase('review');
    }
  };

  const isCurrentCatAllSelected = (() => {
    if (activeCat === 'bookmarks') {
      return visibleRenameRows.length > 0 && visibleRenameRows.every((r) => r.selected);
    }
    if (activeCat === 'folders') {
      return auditRows.length > 0 && auditRows.every((r) => r.selected);
    }
    return existingCounts.dupTotal > 0 && existingCounts.dupSelected === existingCounts.dupTotal;
  })();

  const handleToggleCurrentCatAll = () => {
    const next = !isCurrentCatAllSelected;
    if (activeCat === 'bookmarks') {
      const visIds = new Set(visibleRenameRows.map((r) => r.id));
      setRenameRows((prev) => prev.map((r) => (visIds.has(r.id) ? { ...r, selected: next } : r)));
      return;
    }
    if (activeCat === 'folders') {
      setAuditRows((prev) => prev.map((r) => ({ ...r, selected: next })));
      return;
    }
    setDupStates((prev) =>
      prev.map((st) => {
        const nextDel: Record<string, boolean> = {};
        for (const id of Object.keys(st.selectedDelete)) {
          nextDel[id] = next;
        }
        return { ...st, selectedDelete: nextDel };
      }),
    );
  };

  const handleSetDupKeep = (groupKey: string, nextKeepId: string) => {
    setDupStates((prev) =>
      prev.map((st) => {
        if (st.group.key !== groupKey || st.keepId === nextKeepId) return st;
        const oldKeepId = st.keepId;
        const nextDel: Record<string, boolean> = { ...st.selectedDelete };
        delete nextDel[nextKeepId];
        nextDel[oldKeepId] = true;
        return { ...st, keepId: nextKeepId, selectedDelete: nextDel };
      }),
    );
  };

  const handleToggleDupEntry = (groupKey: string, entryId: string, selected: boolean) => {
    setDupStates((prev) =>
      prev.map((st) => {
        if (st.group.key !== groupKey) return st;
        if (!(entryId in st.selectedDelete)) return st;
        return { ...st, selectedDelete: { ...st.selectedDelete, [entryId]: selected } };
      }),
    );
  };

  const showCategoryBar =
    phase === 'review' || dupStates.length > 0 || auditRows.length > 0 || renameRows.length > 0;

  const canStart = Boolean(activeScope);
  const canApply = existingCounts.totalSelected > 0;

  const currentCatHasItems =
    (activeCat === 'bookmarks' && visibleRenameRows.length > 0) ||
    (activeCat === 'folders' && auditRows.length > 0) ||
    (activeCat === 'duplicates' && dupStates.length > 0);

  const renderMainBody = () => {
    if (activeCat === 'folders') {
      if (auditRows.length === 0) {
        return (
          <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-1.5 text-xs text-ink3">
            <CheckCircle2 className="w-5 h-5 text-emerald mb-1" />
            <span>当前目录结构很清晰，没有需要调整的目录。</span>
          </div>
        );
      }
      return (
        <div className="divide-y divide-line">
          {auditRows.map((row) => {
            const badge = AUDIT_BADGE[row.type];
            const movedItems =
              row.type === 'merge' && row.sourceId
                ? folderItemsMap.get(row.sourceId) || []
                : row.type === 'move_folder' && row.folderId
                  ? folderItemsMap.get(row.folderId) || []
                  : row.type === 'create' && row.moveBookmarkIds?.length
                    ? row.moveBookmarkIds
                        .map((id) => bookmarkById.get(id))
                        .filter((x): x is BookmarkItem => Boolean(x))
                    : [];

            return (
              <div
                key={row.uid}
                className={cn(
                  'flex items-start gap-3 px-6 py-3.5 transition-colors bg-surface',
                  !row.selected && 'opacity-55',
                )}
              >
                <Checkbox
                  checked={row.selected}
                  disabled={phase === 'applying'}
                  onCheckedChange={(checked) =>
                    setAuditRows((prev) =>
                      prev.map((x) => (x.uid === row.uid ? { ...x, selected: checked } : x)),
                    )
                  }
                  className="mt-0.5"
                />

                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant={badge.variant}>{badge.label}</Badge>

                    {row.type === 'merge' && (
                      <div className="flex flex-wrap items-center gap-2 text-[13px] min-w-0">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-danger-soft text-danger line-through">
                          <Folder className="w-3.5 h-3.5 shrink-0" />
                          {row.sourcePath}
                        </span>
                        <ArrowRight className="w-3.5 h-3.5 text-ink3 shrink-0" />
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-accent-soft text-ink font-semibold">
                          <Folder className="w-3.5 h-3.5 text-accent shrink-0" />
                          {row.targetPath}
                        </span>
                      </div>
                    )}

                    {row.type === 'delete_empty' && (
                      <span className="inline-flex items-center gap-1.5 text-[13px] px-2 py-0.5 bg-danger-soft text-danger line-through">
                        <Folder className="w-3.5 h-3.5 shrink-0" />
                        {row.folderPath}
                      </span>
                    )}

                    {row.type === 'rename' && (
                      <div className="flex flex-wrap items-center gap-2 text-[13px]">
                        <span className="text-ink3 line-through">{row.folderPath}</span>
                        <ArrowRight className="w-3.5 h-3.5 text-ink3 shrink-0" />
                        <span className="px-2 py-0.5 bg-accent-soft text-ink font-semibold">
                          {row.newName}
                        </span>
                      </div>
                    )}

                    {row.type === 'move_folder' && (
                      <div className="flex flex-wrap items-center gap-2 text-[13px] min-w-0">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-hover text-ink2">
                          <Folder className="w-3.5 h-3.5 shrink-0" />
                          {row.folderPath}
                        </span>
                        <ArrowRight className="w-3.5 h-3.5 text-ink3 shrink-0" />
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 bg-accent-soft text-ink font-semibold">
                          <Folder className="w-3.5 h-3.5 text-accent shrink-0" />
                          {row.targetParentPath} / {row.folderPath?.split(' / ').pop()}
                        </span>
                      </div>
                    )}

                    {row.type === 'create' && (
                      <span className="inline-flex items-center gap-1.5 text-[13px] px-2 py-0.5 bg-emerald-soft text-ink font-semibold">
                        <FolderPlus className="w-3.5 h-3.5 text-emerald shrink-0" />
                        {row.parentPath} / {row.newName}
                      </span>
                    )}

                    <span className="text-xs text-ink3 ml-auto">{row.reason}</span>
                  </div>

                  {row.type === 'merge' && (
                    <AffectedBookmarkList
                      items={movedItems}
                      emptyText="该目录下暂无书签，将直接移除空目录"
                    />
                  )}
                  {row.type === 'move_folder' && movedItems.length > 0 && (
                    <AffectedBookmarkList items={movedItems} />
                  )}
                  {row.type === 'create' && movedItems.length > 0 && (
                    <AffectedBookmarkList items={movedItems} />
                  )}
                </div>
              </div>
            );
          })}
        </div>
      );
    }

    if (activeCat === 'bookmarks') {
      if (visibleRenameRows.length === 0) {
        return (
          <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-1.5 text-xs text-ink3">
            <CheckCircle2 className="w-5 h-5 text-emerald mb-1" />
            <span>
              {phase === 'running'
                ? '正在深度思考书签名称与分类…'
                : renameRows.length > 0
                  ? `这 ${renameRows.length} 条书签的名称与分类都很整齐。`
                  : '暂无书签命名或归类建议。'}
            </span>
          </div>
        );
      }
      return (
        <div className="divide-y divide-line">
          {visibleRenameRows.map((row) => {
            const titleMod = row.draftTitle.trim() !== row.originalTitle;
            const folderMod = row.draftFolderId !== row.originalFolderId;
            const isMod = titleMod || folderMod;
            const nextFolderLabel =
              row.draftFolderId === rootId
                ? '书签栏根目录'
                : folderPathById.get(row.draftFolderId) || row.originalFolderPath;

            return (
              <div
                key={row.id}
                className={cn(
                  'grid grid-cols-[20px_minmax(0,1fr)_20px_minmax(0,1.25fr)_32px] items-center gap-3 px-6 py-2.5 transition-colors bg-surface',
                  !row.selected && 'opacity-55',
                )}
              >
                <Checkbox
                  checked={row.selected}
                  disabled={phase === 'applying'}
                  onCheckedChange={(checked) =>
                    setRenameRows((prev) =>
                      prev.map((x) => (x.id === row.id ? { ...x, selected: checked } : x)),
                    )
                  }
                  aria-label={`选择 ${row.originalTitle}`}
                />

                <div className="flex items-center gap-2.5 min-w-0">
                  <Favicon url={row.url} fallbackText={row.originalTitle} className="w-6 h-6 p-0.5 text-[11px] shrink-0" />
                  <div className="min-w-0">
                    <div
                      className={cn(
                        'text-[12.5px] truncate',
                        titleMod ? 'text-ink3 line-through' : 'text-ink',
                      )}
                      title={row.originalTitle}
                    >
                      {row.originalTitle}
                    </div>
                    <div
                      className={cn('text-xs truncate text-ink3', folderMod && 'line-through')}
                      title={row.originalFolderPath}
                    >
                      {row.originalFolderPath}
                    </div>
                  </div>
                </div>

                <ArrowRight className="w-3.5 h-3.5 text-ink3 shrink-0" />

                <div className="min-w-0 space-y-1.5">
                  {titleMod || row.editingTitle ? (
                    <div className="flex items-center gap-1.5">
                      <Badge variant="info" className="shrink-0">
                        改名
                      </Badge>
                      <Input
                        value={row.draftTitle}
                        disabled={phase === 'applying'}
                        onChange={(e) => {
                          const val = e.target.value;
                          setRenameRows((prev) =>
                            prev.map((x) =>
                              x.id === row.id
                                ? {
                                    ...x,
                                    draftTitle: val,
                                    selected:
                                      val.trim() !== x.originalTitle ||
                                      x.draftFolderId !== x.originalFolderId,
                                  }
                                : x,
                            ),
                          );
                        }}
                        className="h-7 text-xs border-accent-line"
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={phase === 'applying'}
                      onClick={() =>
                        setRenameRows((prev) =>
                          prev.map((x) => (x.id === row.id ? { ...x, editingTitle: true } : x)),
                        )
                      }
                      className="inline-flex items-center gap-1.5 text-xs text-ink3 hover:text-ink cursor-pointer"
                    >
                      <span>名称不变</span>
                      <Pencil className="w-3 h-3 opacity-60" />
                    </button>
                  )}

                  {folderMod || row.editingFolder ? (
                    <div className="flex items-center gap-1.5">
                      <Badge variant="warning" className="shrink-0">
                        移至
                      </Badge>
                      {selectableFolders.length > 0 ? (
                        <NativeSelect
                          aria-label="目标分组"
                          value={row.draftFolderId}
                          disabled={phase === 'applying'}
                          onChange={(e) => {
                            const fid = e.target.value;
                            setRenameRows((prev) =>
                              prev.map((x) =>
                                x.id === row.id
                                  ? {
                                      ...x,
                                      draftFolderId: fid,
                                      selected:
                                        x.draftTitle.trim() !== x.originalTitle ||
                                        fid !== x.originalFolderId,
                                    }
                                  : x,
                              ),
                            );
                          }}
                          className="h-7 text-xs py-0 border-amber-line"
                        >
                          <option value={rootId}>书签栏根目录</option>
                          {selectableFolders.map((f) => (
                            <option key={f.id} value={f.id}>
                              {f.pathLabel}
                            </option>
                          ))}
                        </NativeSelect>
                      ) : (
                        <span className="text-xs text-ink">{nextFolderLabel}</span>
                      )}
                    </div>
                  ) : (
                    selectableFolders.length > 0 && (
                      <button
                        type="button"
                        disabled={phase === 'applying'}
                        onClick={() =>
                          setRenameRows((prev) =>
                            prev.map((x) => (x.id === row.id ? { ...x, editingFolder: true } : x)),
                          )
                        }
                        className="inline-flex items-center gap-1.5 text-xs text-ink3 hover:text-ink cursor-pointer"
                      >
                        <span>目录不变</span>
                        <Pencil className="w-3 h-3 opacity-60" />
                      </button>
                    )
                  )}
                </div>

                <div className="flex items-center justify-end">
                  {isMod && (
                    <button
                      type="button"
                      title="还原该条"
                      disabled={phase === 'applying'}
                      onClick={() =>
                        setRenameRows((prev) =>
                          prev.map((x) =>
                            x.id === row.id
                              ? {
                                  ...x,
                                  draftTitle: x.originalTitle,
                                  draftFolderId: x.originalFolderId,
                                  editingTitle: false,
                                  editingFolder: false,
                                  selected: false,
                                }
                              : x,
                          ),
                        )
                      }
                      className="inline-flex items-center justify-center w-6 h-6 text-ink3 hover:text-ink hover:bg-hover cursor-pointer"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      );
    }

    if (dupStates.length === 0) {
      return (
        <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-1.5 text-xs text-ink3">
          <CheckCircle2 className="w-5 h-5 text-emerald mb-1" />
          <span>未发现重复书签。</span>
        </div>
      );
    }

    return (
      <div className="divide-y divide-line">
        {dupStates.map((st) => (
          <div key={st.group.key} className="px-6 py-3 space-y-2">
            <div className="flex items-center gap-2 min-w-0">
              <Favicon
                url={st.group.url}
                fallbackText={st.group.entries[0]?.title || st.group.host}
                className="w-5 h-5 p-0.5 text-[10px]"
              />
              <span className="text-[13px] font-medium text-ink truncate">
                {st.group.entries[0]?.title || st.group.host}
              </span>
              <span className="text-xs font-mono text-ink3 truncate">{st.group.host}</span>
            </div>

            <div className="space-y-1 pl-7">
              {st.group.entries.map((entry) => {
                const isKeep = entry.id === st.keepId;
                const checked = Boolean(st.selectedDelete[entry.id]);
                return (
                  <div
                    key={entry.id}
                    className={cn(
                      'flex items-center justify-between gap-2 px-2.5 py-1.5 border border-line bg-surface text-xs',
                      !isKeep && !checked && 'opacity-55',
                    )}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      {isKeep ? (
                        <Badge variant="success">保留</Badge>
                      ) : (
                        <Checkbox
                          checked={checked}
                          disabled={phase === 'applying'}
                          onCheckedChange={(val) => handleToggleDupEntry(st.group.key, entry.id, val)}
                          aria-label={`删除重复项 ${entry.title}`}
                        />
                      )}
                      <span className="text-ink2 truncate" title={entry.folderPath}>
                        {entry.folderPath}
                      </span>
                      <span className="text-ink3 truncate" title={entry.title}>
                        · {entry.title}
                      </span>
                      {entry.dateAdded > 0 && (
                        <span className="text-xs font-mono text-ink3 shrink-0 tabular-nums">
                          {formatShortDate(entry.dateAdded)}
                        </span>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {!isKeep && (
                        <>
                          <button
                            type="button"
                            disabled={phase === 'applying'}
                            onClick={() => handleSetDupKeep(st.group.key, entry.id)}
                            className="px-1.5 py-0.5 text-xs text-ink3 hover:text-ink hover:bg-hover cursor-pointer"
                          >
                            改为保留
                          </button>
                          {checked && <Badge variant="danger">将删除</Badge>}
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    );
  };

  if (phase === 'idle') {
    const organizeOptions = [
      {
        id: 'rename',
        label: '优化名称',
        desc: '精简冗余标题',
        checked: optRename,
        disabled: false,
        onToggle: () => setOptRename((v) => !v),
      },
      {
        id: 'category',
        label: '调整分类',
        desc: '归入合适分组',
        checked: optCategory,
        disabled: false,
        onToggle: () => setOptCategory((v) => !v),
      },
      {
        id: 'audit',
        label: '整理目录',
        desc: activeScope?.id === '__all__' ? '合并拆分结构' : '仅全部书签可用',
        checked: optAudit && activeScope?.id === '__all__',
        disabled: activeScope?.id !== '__all__',
        onToggle: () => setOptAudit((v) => !v),
      },
    ];

    return (
      <>
        <div className="flex-none flex flex-wrap items-center justify-between gap-2.5 px-5 py-2.5 bg-surface border-b border-line">
          <div className="w-[216px] max-sm:flex-1 shrink-0">
            <NativeSelect
              aria-label="选择整理范围"
              value={scopeId}
              onChange={(e) => setScopeId(e.target.value)}
              className="h-[30px]"
            >
              {scopes.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.label}
                </option>
              ))}
            </NativeSelect>
          </div>

          <Button disabled={!canStart} onClick={handleStart}>
            <Sparkles className="w-3.5 h-3.5" />
            开始整理
          </Button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto [scrollbar-width:thin] bg-subtle/35 dark:bg-background p-5">
          <div className="border border-line bg-surface p-5 space-y-4">
            <div className="space-y-1">
              <div className="flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-accent shrink-0" />
                <h2 className="m-0 text-sm font-semibold text-ink">一键深度整理收藏夹</h2>
              </div>
              <p className="m-0 text-xs leading-relaxed text-ink2">
                {aiReady
                  ? '支持多级目录重组、书签命名归类与规范化去重，预览确认后再写入并自动备份快照。'
                  : '未配置 API Key 时可执行本地规范化去重扫描；配置后自动解锁 AI 深度整理。'}
              </p>
            </div>

            {aiReady ? (
              <div className="space-y-2.5 pt-3.5 border-t border-line">
                <div className="text-xs font-medium text-ink2">整理维度</div>
                <div className="grid grid-cols-3 max-sm:grid-cols-1 gap-2.5">
                  {organizeOptions.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      disabled={opt.disabled}
                      onClick={opt.onToggle}
                      className={cn(
                        'flex flex-col gap-1.5 p-3 border text-left transition-[background-color,border-color,transform] duration-120 cursor-pointer active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed disabled:active:scale-100',
                        opt.checked
                          ? 'border-accent-line bg-accent-soft/60'
                          : 'border-line2 bg-surface hover:bg-hover hover:border-line3',
                      )}
                    >
                      <div className="flex items-center justify-between gap-2 w-full">
                        <span
                          className={cn(
                            'text-[13px] font-medium leading-none',
                            opt.checked ? 'text-accent' : 'text-ink',
                          )}
                        >
                          {opt.label}
                        </span>
                        <span
                          aria-hidden="true"
                          className={cn(
                            'inline-flex items-center justify-center w-4 h-4 border shrink-0 transition-colors',
                            opt.checked
                              ? 'border-accent bg-accent text-white'
                              : 'border-line2 bg-surface',
                          )}
                        >
                          {opt.checked && <Check className="w-3 h-3 stroke-[2.5]" />}
                        </span>
                      </div>
                      <span className="text-xs text-ink3 leading-snug">{opt.desc}</span>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 border border-line bg-subtle/60">
                <span className="text-xs text-ink2">配置 DeepSeek API Key 即可解锁 AI 命名与目录整理</span>
                <Button variant="outline" size="sm" onClick={onOpenAiSettings} className="shrink-0">
                  前往配置
                </Button>
              </div>
            )}

            {errorMsg && (
              <div>
                <Badge variant="danger">{errorMsg}</Badge>
              </div>
            )}
          </div>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="flex-none flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 border-b border-line bg-surface text-xs">
        <div className="flex items-center gap-2.5 min-w-0">
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              setPhase('idle');
              setErrorMsg('');
            }}
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            返回
          </Button>

          <div
            role="tablist"
            aria-label="整理结果分类"
            className="inline-flex items-center p-[2px] bg-black/[0.06] dark:bg-white/[0.09] leading-none"
          >
            {(
              [
                { id: 'bookmarks', label: '书签优化', sel: existingCounts.renameSelected, total: existingCounts.renameChanged },
                { id: 'folders', label: '目录调整', sel: existingCounts.auditSelected, total: existingCounts.auditTotal },
                { id: 'duplicates', label: '重复书签', sel: existingCounts.dupSelected, total: existingCounts.dupTotal },
              ] as const
            ).map((item) => {
              const active = activeCat === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveCat(item.id)}
                  className={cn(
                    'inline-flex items-center gap-1.5 h-6 px-2.5 text-xs cursor-pointer transition-[background-color,color,box-shadow] duration-120',
                    active
                      ? 'bg-surface text-ink font-medium shadow-[0_1px_2px_rgba(0,0,0,0.12),0_0.5px_1px_rgba(0,0,0,0.06)]'
                      : 'text-ink2 hover:text-ink',
                  )}
                >
                  <span>{item.label}</span>
                  <span
                    className={cn(
                      'font-mono tabular-nums text-[11.5px]',
                      item.total > 0 ? 'text-accent' : 'text-ink3',
                    )}
                  >
                    {item.total > 0 ? `${item.sel}/${item.total}` : '0'}
                  </span>
                </button>
              );
            })}
          </div>

          {errorMsg && <Badge variant="danger">{errorMsg}</Badge>}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {phase === 'running' ? (
            <>
              {stageText && (
                <span className="inline-flex items-center gap-1.5 text-ink2">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-accent" />
                  <span>{stageText}</span>
                </span>
              )}
              <Button variant="danger-outline" onClick={() => abortRef.current?.abort()}>
                停止分析
              </Button>
            </>
          ) : (
            <>
              {showCategoryBar && activeCat === 'bookmarks' && renameRows.length > 0 && (
                <label className="inline-flex items-center gap-1.5 mr-1 text-ink2 cursor-pointer select-none">
                  <Checkbox checked={onlyChanged} onCheckedChange={setOnlyChanged} />
                  <span>仅看改动</span>
                </label>
              )}

              {showCategoryBar && currentCatHasItems && (
                <Button variant="outline" disabled={busy} onClick={handleToggleCurrentCatAll}>
                  {isCurrentCatAllSelected ? '取消全选' : '全选本类'}
                </Button>
              )}

              <Button variant="outline" disabled={!canStart || busy} onClick={handleStart}>
                重新分析
              </Button>
            </>
          )}
        </div>
      </div>

      {auditSummary && (
        <div className="flex-none px-5 py-2 border-b border-line bg-surface text-xs text-ink2 leading-relaxed">
          <span className="text-ink3 mr-1.5">AI 诊断</span>
          <span>{auditSummary}</span>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto [scrollbar-width:thin]">{renderMainBody()}</div>

      <div className="flex-none flex flex-wrap items-center justify-between gap-3 px-5 py-2.5 border-t border-line bg-surface">
        <div className="text-xs text-ink3">
          已选 <span className="font-mono text-ink2">{existingCounts.totalSelected}</span> 项 · 执行前自动保存备份快照
        </div>

        <Button disabled={!canApply || busy} onClick={handleApply}>
          {phase === 'applying' ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              应用中…
            </>
          ) : (
            `应用修改（${existingCounts.totalSelected}）`
          )}
        </Button>
      </div>
    </>
  );
}
