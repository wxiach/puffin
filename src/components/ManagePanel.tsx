import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { SettingsContent } from '@/components/SettingsContent';
import { ThemeMenu } from '@/components/ThemeMenu';
import { UnifiedOrganizeTab } from '@/components/batch/UnifiedOrganizeTab';
import { SnapshotsTab } from '@/components/batch/SnapshotsTab';
import {
  collectAuditFolders,
  collectFlatFolders,
  collectScopeItems,
} from '@/lib/batchApply';
import { buildRootTree, findNode, type BuiltRoot } from '@/lib/bookmarks';
import {
  DEFAULT_AI,
  DEFAULTS,
  hasExt,
} from '@/lib/storage';
import type { Prefs } from '@/lib/types';
import { cn } from '@/lib/cn';

export type ManageTab = 'settings' | 'organize' | 'snapshots';

const NAV_ITEMS: ReadonlyArray<{ id: ManageTab; label: string }> = [
  { id: 'settings', label: '通用设置' },
  { id: 'organize', label: '智能整理' },
  { id: 'snapshots', label: '备份快照' },
];

const EMPTY_TREE: BuiltRoot = {
  resolvedRootId: '1',
  rootName: '收藏夹栏',
  tops: [],
  loose: [],
  folderMap: new Map(),
  itemIndex: new Map(),
};

export function ManagePanel({
  prefs,
  onPatchPrefs,
  initialTab = 'settings',
  onBack,
  className,
}: {
  prefs: Prefs;
  onPatchPrefs: (patch: Partial<Prefs>, msg?: string) => void;
  initialTab?: ManageTab;
  onBack?: () => void;
  className?: string;
}) {
  const [tree, setTree] = useState<BuiltRoot>(EMPTY_TREE);
  const [tab, setTab] = useState<ManageTab>(initialTab);
  const [busy, setBusy] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const flashTimerRef = useRef<number>(0);
  const prefsRef = useRef<Prefs>(prefs);
  prefsRef.current = prefs;

  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);

  const flash = useCallback((msg: string) => {
    setToastMsg(msg);
    window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setToastMsg(''), 2200);
  }, []);

  const loadBookmarks = useCallback(async (rootIdOverride?: string) => {
    if (!hasExt) return;
    try {
      const [treeRoot] = await chrome.bookmarks.getTree();
      const targetId = rootIdOverride || prefsRef.current.rootId || DEFAULTS.rootId;
      const rootNode = findNode(treeRoot, targetId) || treeRoot?.children?.[0];
      if (rootNode) {
        setTree(buildRootTree(rootNode));
      }
    } catch {
      /* 忽略受限环境 */
    }
  }, []);

  useEffect(() => {
    void loadBookmarks(prefs.rootId);
  }, [loadBookmarks, prefs.rootId]);

  useEffect(() => {
    if (!hasExt || !chrome.bookmarks) return;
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
      onPatchPrefs(patch, msg);
      if (msg) flash(msg);
    },
    [onPatchPrefs, flash],
  );

  const handleReset = () => {
    handlePatch(
      {
        rootId: DEFAULTS.rootId,
        theme: DEFAULTS.theme,
        ai: { ...DEFAULT_AI },
      },
      '已恢复默认设置',
    );
  };

  const resolvedRootId = tree.resolvedRootId || prefs.rootId;
  const flatFolders = useMemo(() => collectFlatFolders(tree.tops), [tree.tops]);
  const auditFolders = useMemo(() => collectAuditFolders(tree.tops), [tree.tops]);
  const scopes = useMemo(
    () => collectScopeItems(tree.tops, tree.loose, resolvedRootId),
    [tree.tops, tree.loose, resolvedRootId],
  );

  return (
    <div className={cn('flex flex-col bg-surface text-ink overflow-hidden', className)}>
      <header className="flex-none h-[44px] px-4 border-b border-line bg-subtle/85 flex items-center justify-between gap-2">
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
            alt="NeatTab"
            className="w-[17px] h-[17px] shrink-0 select-none"
          />
          <span className="text-[13px] font-semibold tracking-[-0.015em] text-ink">NeatTab</span>
        </div>

        <div className="flex items-center gap-2.5 shrink-0">
          {toastMsg && <span className="text-xs text-accent truncate max-w-[260px]">{toastMsg}</span>}
          <ThemeMenu value={prefs.theme} onChange={(theme) => handlePatch({ theme }, '')} />
        </div>
      </header>

      <div className="flex-1 min-h-0 grid grid-cols-[136px_minmax(0,1fr)] max-sm:grid-cols-1 max-sm:grid-rows-[auto_minmax(0,1fr)]">
        <nav
          role="tablist"
          aria-label="设置与整理导航"
          className="flex flex-col max-sm:flex-row max-sm:overflow-x-auto gap-1 p-2 bg-subtle/45 border-r max-sm:border-r-0 max-sm:border-b border-line"
        >
          {NAV_ITEMS.map((item) => {
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                disabled={busy}
                onClick={() => setTab(item.id)}
                className={cn(
                  'w-full max-sm:w-auto shrink-0 h-[32px] px-2.5 text-left text-[13px] font-sans cursor-pointer transition-colors disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-accent-line focus-visible:outline-offset-[-2px]',
                  active
                    ? 'bg-accent-soft text-accent font-medium'
                    : 'bg-transparent text-ink2 font-medium hover:bg-hover hover:text-ink',
                )}
              >
                {item.label}
              </button>
            );
          })}
        </nav>

        <main className="min-w-0 min-h-0 flex flex-col bg-surface">
          {tab === 'organize' ? (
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
          ) : tab === 'snapshots' ? (
            <SnapshotsTab
              active={tab === 'snapshots'}
              rootId={resolvedRootId}
              busy={busy}
              onBusyChange={setBusy}
              onRestored={() => {
                void loadBookmarks();
                flash('已恢复所选备份快照');
              }}
              onFlash={flash}
            />
          ) : (
            <>
              <SettingsContent prefs={prefs} onPatch={handlePatch} />
              <div className="flex-none flex items-center justify-between gap-3 px-5 py-2.5 border-t border-line bg-surface">
                <Button variant="link" onClick={handleReset}>
                  恢复默认设置
                </Button>
                <span className="text-xs text-ink3">改动即时生效</span>
              </div>
            </>
          )}
        </main>
      </div>
    </div>
  );
}
