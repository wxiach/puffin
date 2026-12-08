import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft, Check, History, SlidersHorizontal, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SettingsContent } from '@/components/SettingsContent';
import { UnifiedOrganizeTab } from '@/components/batch/UnifiedOrganizeTab';
import { SnapshotsTab } from '@/components/batch/SnapshotsTab';
import {
  collectAuditFolders,
  collectFlatFolders,
  collectScopeItems,
} from '@/lib/organizePlan';
import { buildRootTree, findNode, type BuiltRoot } from '@/lib/bookmarks';
import {
  BOOKMARK_ROOT_ID,
  DEFAULT_AI,
  DEFAULTS,
  hasBookmarksApi,
} from '@/lib/storage';
import type { Prefs } from '@/lib/types';
import { cn } from '@/lib/cn';

export type ManageTab = 'settings' | 'organize' | 'snapshots';

const NAV_ITEMS: ReadonlyArray<{
  id: ManageTab;
  label: string;
  Icon: typeof SlidersHorizontal;
}> = [
  { id: 'settings', label: '通用设置', Icon: SlidersHorizontal },
  { id: 'organize', label: '批量整理', Icon: Sparkles },
  { id: 'snapshots', label: '备份快照', Icon: History },
];

const EMPTY_TREE: BuiltRoot = {
  resolvedRootId: BOOKMARK_ROOT_ID,
  tops: [],
  loose: [],
};

export function ManagePanel({
  prefs,
  onPatchPrefs,
  initialTab = 'settings',
  onBack,
  onBusyChange,
  className,
}: {
  prefs: Prefs;
  onPatchPrefs: (patch: Partial<Prefs>) => void;
  initialTab?: ManageTab;
  onBack?: () => void;
  onBusyChange?: (busy: boolean) => void;
  className?: string;
}) {
  const [tree, setTree] = useState<BuiltRoot>(EMPTY_TREE);
  const [tab, setTab] = useState<ManageTab>(initialTab);
  const [busy, setBusy] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const flashTimerRef = useRef<number>(0);

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  const flash = useCallback((msg: string) => {
    setToastMsg(msg);
    window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setToastMsg(''), 2200);
  }, []);

  const loadBookmarks = useCallback(async () => {
    if (!hasBookmarksApi()) return;
    try {
      const [treeRoot] = await chrome.bookmarks.getTree();
      const rootNode = findNode(treeRoot, BOOKMARK_ROOT_ID) || treeRoot?.children?.[0];
      if (rootNode) {
        setTree(buildRootTree(rootNode));
      }
    } catch {
      // 忽略受限环境
    }
  }, []);

  useEffect(() => {
    void loadBookmarks();
  }, [loadBookmarks]);

  useEffect(() => {
    if (!hasBookmarksApi()) return;
    let timer = 0;
    const scheduleReload = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void loadBookmarks(), 200);
    };
    chrome.bookmarks.onCreated?.addListener(scheduleReload);
    chrome.bookmarks.onRemoved?.addListener(scheduleReload);
    chrome.bookmarks.onChanged?.addListener(scheduleReload);
    chrome.bookmarks.onMoved?.addListener(scheduleReload);
    return () => {
      window.clearTimeout(timer);
      window.clearTimeout(flashTimerRef.current);
      chrome.bookmarks.onCreated?.removeListener(scheduleReload);
      chrome.bookmarks.onRemoved?.removeListener(scheduleReload);
      chrome.bookmarks.onChanged?.removeListener(scheduleReload);
      chrome.bookmarks.onMoved?.removeListener(scheduleReload);
    };
  }, [loadBookmarks]);

  const handlePatch = useCallback(
    (patch: Partial<Prefs>, msg = '已保存') => {
      onPatchPrefs(patch);
      if (msg) flash(msg);
    },
    [onPatchPrefs, flash],
  );

  const handleReset = () => {
    setConfirmReset(false);
    handlePatch(
      {
        theme: DEFAULTS.theme,
        lastFolderId: '',
        ai: { ...DEFAULT_AI },
      },
      '已恢复默认设置',
    );
  };

  const resolvedRootId = tree.resolvedRootId || BOOKMARK_ROOT_ID;
  const flatFolders = useMemo(() => collectFlatFolders(tree.tops), [tree.tops]);
  const auditFolders = useMemo(() => collectAuditFolders(tree.tops), [tree.tops]);
  const scopes = useMemo(
    () => collectScopeItems(tree.tops, tree.loose, resolvedRootId),
    [tree.tops, tree.loose, resolvedRootId],
  );

  return (
    <div className={cn('flex flex-col bg-surface text-ink overflow-hidden', className)}>
      <header className="flex-none h-[42px] px-4 border-b border-line bg-subtle/85 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          {onBack ? (
            <>
              <button
                type="button"
                disabled={busy}
                onClick={onBack}
                className="inline-flex items-center gap-1 h-7 px-2 -ml-1.5 text-[13px] font-medium text-ink2 hover:text-ink hover:bg-hover cursor-pointer transition-colors disabled:opacity-50"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>返回</span>
              </button>
              <span className="w-px h-3.5 bg-line2" aria-hidden="true" />
            </>
          ) : null}
          <img
            src="./icons/32.png"
            alt="Puffin"
            className="w-[17px] h-[17px] shrink-0 select-none"
          />
          <span className="font-mono text-[13.5px] font-semibold tracking-[-0.02em] text-ink">Puffin</span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {toastMsg && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-accent truncate max-w-[280px]">
              <Check className="w-3.5 h-3.5 shrink-0" />
              <span className="truncate">{toastMsg}</span>
            </span>
          )}
        </div>
      </header>

      <div className="flex-1 min-h-0 grid grid-cols-[148px_minmax(0,1fr)] max-sm:grid-cols-1 max-sm:grid-rows-[auto_minmax(0,1fr)]">
        <nav
          role="tablist"
          aria-label="设置与整理导航"
          className="flex flex-col max-sm:flex-row max-sm:overflow-x-auto gap-1 p-2.5 bg-subtle/45 border-r max-sm:border-r-0 max-sm:border-b border-line"
        >
          {NAV_ITEMS.map(({ id, label, Icon }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={active}
                disabled={busy}
                onClick={() => {
                  setConfirmReset(false);
                  setTab(id);
                }}
                className={cn(
                  'w-full max-sm:w-auto shrink-0 inline-flex items-center gap-2 h-[32px] px-2.5 border text-left text-[13px] tracking-[-0.01em] font-sans cursor-pointer transition-colors disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-accent-line focus-visible:outline-offset-[-2px]',
                  active
                    ? 'border-accent-line bg-accent-soft text-accent font-medium'
                    : 'border-transparent bg-transparent text-ink2 font-medium hover:bg-hover hover:text-ink',
                )}
              >
                <Icon className={cn('w-3.5 h-3.5 shrink-0', active ? 'text-accent' : 'text-ink3')} />
                <span>{label}</span>
              </button>
            );
          })}
        </nav>

        <main className="min-w-0 min-h-0 flex flex-col bg-surface">
          {tab === 'organize' && (
            <UnifiedOrganizeTab
              ai={prefs.ai}
              rootId={resolvedRootId}
              tops={tree.tops}
              scopes={scopes}
              flatFolders={flatFolders}
              auditFolders={auditFolders}
              busy={busy}
              onBusyChange={setBusy}
              onOpenAiSettings={() => setTab('settings')}
              onApplied={(summary) => {
                void loadBookmarks();
                flash(summary);
              }}
            />
          )}
          {tab === 'snapshots' && (
            <SnapshotsTab
              rootId={resolvedRootId}
              busy={busy}
              onBusyChange={setBusy}
              onRestored={() => {
                void loadBookmarks();
                flash('已恢复所选快照');
              }}
              onFlash={flash}
            />
          )}
          {tab === 'settings' && (
            <>
              <SettingsContent prefs={prefs} onPatch={handlePatch} />
              <div className="flex-none flex items-center justify-between gap-3 px-5 py-2.5 border-t border-line bg-surface">
                {confirmReset ? (
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-ink2">清空 API Key 并恢复默认？</span>
                    <Button variant="danger" size="sm" onClick={handleReset}>
                      确认恢复
                    </Button>
                    <Button variant="outline" size="sm" onClick={() => setConfirmReset(false)}>
                      取消
                    </Button>
                  </div>
                ) : (
                  <Button variant="link" onClick={() => setConfirmReset(true)} className="text-xs">
                    恢复默认设置
                  </Button>
                )}
                <span className="text-xs text-ink3">设置自动保存</span>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
