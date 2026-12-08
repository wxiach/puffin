import {
  auditFolderStructure,
  batchSuggestRenames,
  isAiReady,
  requestDeepSeekPermission,
  type AuditFolderSummary,
  type BatchRenameSuggestion,
  type FolderAuditSuggestion,
} from './ai.ts';
import { findNode } from './bookmarks.ts';
import { scanDuplicateBookmarks } from './dedup.ts';
import {
  buildInitialDupStates,
  buildProjectedFolders,
  preserveRootShortcuts,
  type DupGroupState,
  type FlatFolderOption,
  type ScopeOption,
} from './organizePlan.ts';
import type { AiConfig } from './types.ts';

export interface OrganizePipelineCallbacks {
  onStageText: (text: string) => void;
  onError: (msg: string) => void;
  onDuplicates: (states: DupGroupState[]) => void;
  onAudit: (summary: string, suggestions: FolderAuditSuggestion[]) => void;
  onRenameBatch: (batch: BatchRenameSuggestion[]) => void;
  onSelectCategory: (cat: 'bookmarks' | 'folders' | 'duplicates') => void;
}

export async function runOrganizePipeline(params: {
  ai: AiConfig;
  rootId: string;
  activeScope: ScopeOption;
  flatFolders: FlatFolderOption[];
  auditFolders: AuditFolderSummary[];
  optRename: boolean;
  optCategory: boolean;
  optAudit: boolean;
  signal: AbortSignal;
  callbacks: OrganizePipelineCallbacks;
}): Promise<void> {
  const {
    ai,
    rootId,
    activeScope,
    flatFolders,
    auditFolders,
    optRename,
    optCategory,
    optAudit,
    signal,
    callbacks,
  } = params;

  let foundDup = 0;
  let foundAudit = 0;
  let foundRename = 0;
  const dupDropIds = new Set<string>();

  callbacks.onStageText('正在扫描重复书签…');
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
      callbacks.onDuplicates(buildInitialDupStates(filteredGroups));
    }
  }

  if (!isAiReady(ai)) {
    if (foundDup > 0) callbacks.onSelectCategory('duplicates');
    return;
  }

  const granted = await requestDeepSeekPermission();
  if (!granted) {
    callbacks.onError('未授予 DeepSeek 接口访问权限，本次仅完成重复书签扫描。');
    if (foundDup > 0) callbacks.onSelectCategory('duplicates');
    return;
  }

  let targetFolders: FlatFolderOption[] = flatFolders;
  const runAuditScope = activeScope.id === '__all__' && optAudit;

  if (runAuditScope && auditFolders.length > 0) {
    callbacks.onStageText('正在分析文件夹结构…');
    const auditRes = await auditFolderStructure({
      ai,
      rootId,
      folders: auditFolders,
      signal,
    });
    foundAudit = auditRes.suggestions.length;
    callbacks.onAudit(auditRes.summary, auditRes.suggestions);
    targetFolders = buildProjectedFolders(flatFolders, auditRes.suggestions, rootId);
    if (foundAudit > 0) callbacks.onSelectCategory('folders');
  }

  const itemsForAi = activeScope.items.filter((it) => !dupDropIds.has(it.id));

  if ((optRename || optCategory) && itemsForAi.length > 0) {
    let actionLabel = '归类';
    if (optRename && optCategory) actionLabel = '命名与归类';
    else if (optRename) actionLabel = '名称';
    callbacks.onStageText(`正在分析${actionLabel} 0 / ${itemsForAi.length}…`);
    await batchSuggestRenames({
      ai,
      items: itemsForAi,
      includeRename: optRename,
      includeCategory: optCategory && targetFolders.length > 0,
      folders: targetFolders,
      batchSize: 30,
      concurrency: 2,
      thinking: true,
      signal,
      onProgress: (done, total, batch) => {
        if (signal.aborted) return;
        callbacks.onStageText(`正在分析${actionLabel} ${done} / ${total}…`);
        const normalized = preserveRootShortcuts(batch, rootId);
        foundRename += normalized.filter((b) => b.changed).length;
        callbacks.onRenameBatch(normalized);
      },
    });
  }

  if (foundRename > 0) callbacks.onSelectCategory('bookmarks');
  else if (foundAudit > 0) callbacks.onSelectCategory('folders');
  else if (foundDup > 0) callbacks.onSelectCategory('duplicates');
}
