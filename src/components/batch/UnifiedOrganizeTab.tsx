import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { OrganizeIdleView } from '@/components/batch/OrganizeIdleView';
import {
  OrganizeReviewHeader,
  type ResultCategory,
} from '@/components/batch/OrganizeReviewHeader';
import { OrganizeFolderList, type SelectableAuditRow } from '@/components/batch/OrganizeFolderList';
import { OrganizeBookmarkList, type EditableRenameRow } from '@/components/batch/OrganizeBookmarkList';
import { OrganizeDupList } from '@/components/batch/OrganizeDupList';
import { isAiReady, type AuditFolderSummary } from '@/lib/ai';
import { applyUnifiedOrganizePlan } from '@/lib/batchApply';
import {
  buildProjectedFolders,
  collectDupDeleteIds,
  indexBookmarksByFolder,
  PLANNED_FOLDER_PREFIX,
  switchDupGroupKeep,
  toggleDupGroupEntry,
  type DupGroupState,
  type FlatFolderOption,
  type ScopeOption,
} from '@/lib/organizePlan';
import { runOrganizePipeline } from '@/lib/organizeRunner';
import type { AiConfig, FolderNode } from '@/lib/types';

function isRenameModified(r: EditableRenameRow): boolean {
  return r.draftTitle.trim() !== r.originalTitle || r.draftFolderId !== r.originalFolderId;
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
    if (!scopes.some((s) => s.id === scopeId)) setScopeId(defaultScopeId);
  }, [scopes, scopeId, defaultScopeId]);

  useEffect(() => () => {
    abortRef.current?.abort();
    abortRef.current = null;
  }, []);

  useEffect(() => {
    onBusyChange(phase === 'running' || phase === 'applying');
  }, [phase, onBusyChange]);

  const activeScope = scopes.find((s) => s.id === scopeId) || scopes[0];

  const visibleRenameRows = useMemo(
    () => (onlyChanged ? renameRows.filter((r) => isRenameModified(r) || r.changed) : renameRows),
    [renameRows, onlyChanged],
  );

  const counts = useMemo(() => {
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

  const handleStart = async () => {
    if (!activeScope) return;
    abortRef.current?.abort();
    setErrorMsg('');
    setAuditSummary('');
    setDupStates([]);
    setAuditRows([]);
    setRenameRows([]);

    const ac = new AbortController();
    abortRef.current = ac;
    setPhase('running');

    try {
      await runOrganizePipeline({
        ai,
        rootId,
        activeScope,
        flatFolders,
        auditFolders,
        optRename,
        optCategory,
        optAudit,
        signal: ac.signal,
        callbacks: {
          onStageText: setStageText,
          onError: setErrorMsg,
          onDuplicates: setDupStates,
          onAudit: (summary, suggestions) => {
            setAuditSummary(summary);
            setAuditRows(suggestions.map((s) => ({ ...s, selected: true })));
          },
          onRenameBatch: (batch) => {
            setRenameRows((prev) => [
              ...prev,
              ...batch.map((item) => ({
                ...item,
                selected: item.changed,
                draftTitle: item.suggestedTitle,
                draftFolderId: item.suggestedFolderId,
              })),
            ]);
          },
          onSelectCategory: setActiveCat,
        },
      });
      setPhase('review');
    } catch (err) {
      ac.abort();
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setErrorMsg(err instanceof Error ? err.message : '分析过程出错');
      }
      setPhase('review');
    } finally {
      if (abortRef.current === ac) abortRef.current = null;
      setStageText('');
    }
  };

  const handleApply = async () => {
    if (phase === 'applying') return;
    setPhase('applying');
    setErrorMsg('');

    try {
      if (counts.totalSelected === 0) {
        setPhase('review');
        return;
      }

      const dupDeleteIds = collectDupDeleteIds(dupStates);

      const renameChanges = renameRows
        .filter((r) => r.selected && r.draftTitle.trim() && isRenameModified(r))
        .map((r) => ({
          id: r.id,
          originalTitle: r.originalTitle,
          nextTitle: r.draftTitle,
          originalFolderId: r.originalFolderId,
          nextFolderId: r.draftFolderId,
        }));

      const res = await applyUnifiedOrganizePlan({
        rootId,
        dupDeleteIds,
        auditSuggestions: auditRows.filter((r) => r.selected),
        renameChanges,
      });

      const summaryParts: string[] = [];
      if (res.deletedDup > 0) summaryParts.push(`清理 ${res.deletedDup} 条重复`);
      if (res.auditApplied > 0) summaryParts.push(`调整 ${res.auditApplied} 个文件夹`);
      if (res.renamedOrMoved > 0) summaryParts.push(`更新 ${res.renamedOrMoved} 条书签`);

      setPhase('idle');
      setAuditSummary('');
      setDupStates([]);
      setAuditRows([]);
      setRenameRows([]);
      onApplied(summaryParts.length > 0 ? `已${summaryParts.join('，')}` : '已完成整理');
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
    return counts.dupTotal > 0 && counts.dupSelected === counts.dupTotal;
  })();

  const clearRemovedPlannedFolders = (uncheckedUids: Set<string>) => {
    if (uncheckedUids.size === 0) return;
    const removedIds = new Set([...uncheckedUids].map((uid) => `${PLANNED_FOLDER_PREFIX}${uid}`));
    setRenameRows((prev) =>
      prev.map((row) => {
        if (!removedIds.has(row.draftFolderId)) return row;
        const nextFolderId = row.originalFolderId;
        const stillModified = row.draftTitle.trim() !== row.originalTitle;
        return {
          ...row,
          draftFolderId: nextFolderId,
          selected: stillModified ? row.selected : false,
        };
      }),
    );
  };

  const handleToggleCurrentCatAll = () => {
    const next = !isCurrentCatAllSelected;
    if (activeCat === 'bookmarks') {
      const visIds = new Set(visibleRenameRows.map((r) => r.id));
      setRenameRows((prev) => prev.map((r) => (visIds.has(r.id) ? { ...r, selected: next } : r)));
      return;
    }
    if (activeCat === 'folders') {
      if (!next) {
        clearRemovedPlannedFolders(
          new Set(auditRows.filter((r) => r.type === 'create').map((r) => r.uid)),
        );
      }
      setAuditRows((prev) => prev.map((r) => ({ ...r, selected: next })));
      return;
    }
    setDupStates((prev) =>
      prev.map((st) => {
        const nextDel: Record<string, boolean> = {};
        for (const id of Object.keys(st.selectedDelete)) nextDel[id] = next;
        return { ...st, selectedDelete: nextDel };
      }),
    );
  };

  const handleSetDupKeep = (groupKey: string, nextKeepId: string) => {
    setDupStates((prev) => switchDupGroupKeep(prev, groupKey, nextKeepId));
  };

  const handleToggleDupEntry = (groupKey: string, entryId: string, selected: boolean) => {
    setDupStates((prev) => toggleDupGroupEntry(prev, groupKey, entryId, selected));
  };

  if (phase === 'idle') {
    return (
      <OrganizeIdleView
        scopes={scopes}
        scopeId={scopeId}
        onScopeChange={setScopeId}
        aiReady={aiReady}
        optRename={optRename}
        optCategory={optCategory}
        optAudit={optAudit}
        onToggleRename={() => setOptRename((v) => !v)}
        onToggleCategory={() => setOptCategory((v) => !v)}
        onToggleAudit={() => setOptAudit((v) => !v)}
        onStart={() => void handleStart()}
        onOpenAiSettings={onOpenAiSettings}
        errorMsg={errorMsg}
      />
    );
  }

  const currentCatHasItems =
    (activeCat === 'bookmarks' && visibleRenameRows.length > 0) ||
    (activeCat === 'folders' && auditRows.length > 0) ||
    (activeCat === 'duplicates' && dupStates.length > 0);

  return (
    <>
      <OrganizeReviewHeader
        phase={phase}
        busy={busy}
        activeCat={activeCat}
        counts={counts}
        stageText={stageText}
        errorMsg={errorMsg}
        auditSummary={auditSummary}
        onlyChanged={onlyChanged}
        hasRenameRows={renameRows.length > 0}
        currentCatHasItems={currentCatHasItems}
        isCurrentCatAllSelected={isCurrentCatAllSelected}
        canRestart={Boolean(activeScope)}
        onBack={() => {
          setPhase('idle');
          setErrorMsg('');
        }}
        onSelectCat={setActiveCat}
        onStop={() => abortRef.current?.abort()}
        onToggleOnlyChanged={setOnlyChanged}
        onToggleCatAll={handleToggleCurrentCatAll}
        onRestart={() => void handleStart()}
      />

      <div className="flex-1 min-h-0 overflow-y-auto [scrollbar-width:thin]">
        {activeCat === 'folders' && (
          <OrganizeFolderList
            rows={auditRows}
            applying={phase === 'applying'}
            folderItemsMap={folderItemsMap}
            bookmarkById={bookmarkById}
            onToggleRow={(uid, checked) => {
              if (!checked) {
                const target = auditRows.find((x) => x.uid === uid);
                if (target?.type === 'create') clearRemovedPlannedFolders(new Set([uid]));
              }
              setAuditRows((prev) =>
                prev.map((x) => (x.uid === uid ? { ...x, selected: checked } : x)),
              );
            }}
          />
        )}
        {activeCat === 'bookmarks' && (
          <OrganizeBookmarkList
            rows={visibleRenameRows}
            totalRowsCount={renameRows.length}
            running={phase === 'running'}
            applying={phase === 'applying'}
            rootId={rootId}
            selectableFolders={selectableFolders}
            folderPathById={folderPathById}
            onPatchRow={(id, updater) =>
              setRenameRows((prev) => prev.map((x) => (x.id === id ? updater(x) : x)))
            }
          />
        )}
        {activeCat === 'duplicates' && (
          <OrganizeDupList
            dupStates={dupStates}
            applying={phase === 'applying'}
            onSetKeep={handleSetDupKeep}
            onToggleEntry={handleToggleDupEntry}
          />
        )}
      </div>

      <div className="flex-none flex flex-wrap items-center justify-between gap-3 px-5 py-2.5 border-t border-line bg-surface">
        <div className="text-xs text-ink3">
          已选 <span className="font-mono text-ink2">{counts.totalSelected}</span> 项 · 执行前自动保存快照
        </div>

        <Button disabled={counts.totalSelected === 0 || busy} onClick={() => void handleApply()}>
          {phase === 'applying' ? (
            <>
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              应用中…
            </>
          ) : (
            `应用修改（${counts.totalSelected}）`
          )}
        </Button>
      </div>
    </>
  );
}
