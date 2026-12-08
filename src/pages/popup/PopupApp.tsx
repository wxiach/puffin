import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { ManagePanel, type ManageTab } from '@/components/ManagePanel';
import { PopupBookmarkForm } from '@/components/popup/PopupBookmarkForm';
import {
  PopupNoticeView,
  PopupTopBar,
  type NoticeState,
} from '@/components/popup/PopupParts';
import { usePopupAiSuggestion } from '@/components/popup/usePopupAiSuggestion';
import { isAiReady } from '@/lib/ai';
import {
  buildCandidateFolders,
  findExistingBookmarkByNormUrl,
  pickDefaultFolderId,
} from '@/lib/organizePlan';
import { findNode } from '@/lib/bookmarks';
import {
  buildFolders,
  detectPageKind,
  findReadingFolder,
  parseUrl,
} from '@/lib/urlRules';
import {
  applyTheme,
  BOOKMARK_ROOT_ID,
  DEFAULTS,
  loadPrefs,
  savePrefs,
  subscribeSystemTheme,
} from '@/lib/storage';
import type { FlatFolder, PageKind, Prefs, UrlInfo } from '@/lib/types';

export function PopupApp() {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULTS);
  const [view, setView] = useState<'bookmark' | 'manage'>('bookmark');
  const [manageTab, setManageTab] = useState<ManageTab>('settings');
  const [manageBusy, setManageBusy] = useState(false);

  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [ready, setReady] = useState(false);

  const [tab, setTab] = useState<chrome.tabs.Tab | null>(null);
  const [urlInfo, setUrlInfo] = useState<UrlInfo | null>(null);
  const [pageKind, setPageKind] = useState<PageKind>({ kind: 'site', label: '站点入口' });
  const [existing, setExisting] = useState<chrome.bookmarks.BookmarkTreeNode | null>(null);
  const [rootNode, setRootNode] = useState<chrome.bookmarks.BookmarkTreeNode | null>(null);
  const [folders, setFolders] = useState<FlatFolder[]>([]);

  const [rawTitle, setRawTitle] = useState('');
  const [title, setTitle] = useState('');
  const [selectedFolder, setSelectedFolder] = useState('');
  const [candidateFolders, setCandidateFolders] = useState<FlatFolder[]>([]);

  const [trimHashLabel, setTrimHashLabel] = useState('');
  const [cleanHashChecked, setCleanHashChecked] = useState(true);
  const [saving, setSaving] = useState(false);

  const userTouchedTitleRef = useRef(false);
  const userTouchedFolderRef = useRef(false);
  const closeTimerRef = useRef<number>(0);

  const {
    aiStatus,
    aiError,
    aiSuggestedTitle,
    abortAiSuggestion,
    runAiSuggestion,
    triggerAiWithPermission,
  } = usePopupAiSuggestion({
    userTouchedTitleRef,
    userTouchedFolderRef,
    onApplyTitle: setTitle,
    onApplyFolder: setSelectedFolder,
    onUpdateCandidates: setCandidateFolders,
  });

  const handlePatchPrefs = useCallback((patch: Partial<Prefs>) => {
    if (patch.theme !== undefined) applyTheme(patch.theme);
    setPrefs((prev) => ({ ...prev, ...patch }));
    void savePrefs(patch);
  }, []);

  const openManage = useCallback(
    (nextTab: ManageTab = 'settings') => {
      abortAiSuggestion();
      setManageTab(nextTab);
      setView('manage');
    },
    [abortAiSuggestion],
  );

  const syncBookmarkSnapshot = useCallback(
    (
      root: chrome.bookmarks.BookmarkTreeNode,
      activeTab: chrome.tabs.Tab,
      uInfo: UrlInfo,
      kind: PageKind,
      activePrefs: Prefs,
      prevFolderId: string,
    ) => {
      const folderList = buildFolders(root);
      const folderMap = new Map(folderList.map((f) => [f.id, f]));
      const readingFolder = findReadingFolder(folderList);
      const hitExisting = findExistingBookmarkByNormUrl(root, uInfo.cleanUrl || activeTab.url!);
      const pageOrigTitle = (activeTab.title || '').trim() || uInfo.host;

      setRootNode(root);
      setFolders(folderList);
      setExisting(hitExisting);
      setRawTitle(pageOrigTitle);

      if (hitExisting) {
        const curF = hitExisting.parentId ? folderMap.get(hitExisting.parentId) : undefined;
        const curId = curF ? curF.id : root.id;
        if (!userTouchedTitleRef.current) {
          setTitle((hitExisting.title || pageOrigTitle).trim());
        }
        setSelectedFolder(curId);
        setCandidateFolders(
          buildCandidateFolders(folderList, [curId, activePrefs.lastFolderId, readingFolder?.id]),
        );
        return { folderList, hitExisting, pageOrigTitle, targetFolderId: curId };
      }

      const defaultFolderId = pickDefaultFolderId(folderList, kind, root.id, activePrefs.lastFolderId);
      const keptFolderId =
        prevFolderId && folderMap.has(prevFolderId) ? prevFolderId : defaultFolderId;
      if (!userTouchedTitleRef.current && !prevFolderId) {
        setTitle(pageOrigTitle);
      }
      setSelectedFolder(keptFolderId);
      setCandidateFolders(
        buildCandidateFolders(folderList, [keptFolderId, activePrefs.lastFolderId, readingFolder?.id]),
      );
      return { folderList, hitExisting: null, pageOrigTitle, targetFolderId: keptFolderId };
    },
    [],
  );

  useEffect(() => {
    let alive = true;

    void (async () => {
      const loadedPrefs = await loadPrefs();
      if (!alive) return;
      setPrefs(loadedPrefs);
      applyTheme(loadedPrefs.theme);

      let activeTab: chrome.tabs.Tab | null = null;
      try {
        [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
      } catch {
        activeTab = null;
      }
      if (!alive) return;

      const uInfo = activeTab?.url ? parseUrl(activeTab.url) : parseUrl('');
      if (!activeTab || !uInfo.ok) {
        setNotice({
          title: '当前页面不支持收藏',
          subtitle: '仅支持收藏 http / https 网页，可直接在弹窗内整理书签。',
          actions: [
            { label: '批量整理', onClick: () => openManage('organize') },
            { label: '关闭', outline: true, onClick: () => window.close() },
          ],
        });
        setReady(true);
        return;
      }

      let treeRoot: chrome.bookmarks.BookmarkTreeNode | undefined;
      try {
        [treeRoot] = await chrome.bookmarks.getTree();
      } catch {
        setNotice({ title: '无法读取收藏夹', subtitle: '请确认已授予书签权限。' });
        setReady(true);
        return;
      }
      if (!alive) return;

      const root = findNode(treeRoot, BOOKMARK_ROOT_ID) || treeRoot?.children?.[0] || null;
      if (!root) {
        setNotice({ title: '未找到书签文件夹', subtitle: '请检查浏览器书签栏状态。' });
        setReady(true);
        return;
      }

      const kind = detectPageKind(uInfo);
      setTab(activeTab);
      setUrlInfo(uInfo);
      setPageKind(kind);

      const synced = syncBookmarkSnapshot(root, activeTab, uInfo, kind, loadedPrefs, '');
      const hashInfo = synced.hitExisting?.url ? parseUrl(synced.hitExisting.url) : uInfo;
      if (hashInfo.trimHash) {
        setTrimHashLabel(`去掉锚点 ${hashInfo.trimHash}（从开头打开）`);
        setCleanHashChecked(true);
      } else {
        setTrimHashLabel('');
      }
      setReady(true);

      if (!synced.hitExisting && isAiReady(loadedPrefs.ai)) {
        void runAiSuggestion(
          {
            ai: loadedPrefs.ai,
            tabId: activeTab.id,
            url: uInfo.cleanUrl,
            origTitle: synced.pageOrigTitle,
            kind,
            folderList: synced.folderList,
            fallbackFolderId: synced.targetFolderId,
            lastFolderId: loadedPrefs.lastFolderId,
            existingBookmark: null,
          },
          false,
        );
      }
    })();

    return () => {
      alive = false;
      abortAiSuggestion();
      window.clearTimeout(closeTimerRef.current);
    };
  }, [runAiSuggestion, abortAiSuggestion, openManage, syncBookmarkSnapshot]);

  const handleTriggerAiOptimize = () => {
    if (!tab || !urlInfo || !rootNode || !isAiReady(prefs.ai)) return;
    userTouchedTitleRef.current = false;
    userTouchedFolderRef.current = false;
    const pageOrigTitle = (tab.title || '').trim() || urlInfo.host;
    void triggerAiWithPermission({
      ai: prefs.ai,
      tabId: tab.id,
      url: urlInfo.cleanUrl,
      origTitle: pageOrigTitle,
      kind: pageKind,
      folderList: folders,
      fallbackFolderId: selectedFolder || rootNode.id,
      lastFolderId: prefs.lastFolderId,
      existingBookmark: existing,
    });
  };

  const handleSave = useCallback(async () => {
    if (!tab || !rootNode || !selectedFolder || saving) return;

    const finalTitle = title.trim() || tab.title || tab.url || '';
    let finalUrl = existing?.url || tab.url || '';
    if (trimHashLabel && cleanHashChecked) {
      const targetInfo = existing?.url ? parseUrl(existing.url) : urlInfo;
      if (targetInfo?.trimHash) finalUrl = targetInfo.cleanUrl;
    }

    setSaving(true);
    try {
      const parentId = selectedFolder;
      const target = folders.find((f) => f.id === parentId);
      const targetName = target ? target.pathLabel : '书签栏';

      if (existing) {
        const patch: { title?: string; url?: string } = {};
        if (finalTitle !== existing.title) patch.title = finalTitle;
        if (finalUrl !== existing.url) patch.url = finalUrl;
        if (Object.keys(patch).length > 0) await chrome.bookmarks.update(existing.id, patch);
        if (parentId !== existing.parentId) await chrome.bookmarks.move(existing.id, { parentId });
      } else {
        await chrome.bookmarks.create({ parentId, title: finalTitle, url: finalUrl });
      }

      await savePrefs({ lastFolderId: parentId });
      setNotice({
        title: existing ? '已更新收藏' : '已加入收藏',
        subtitle: `文件夹：${targetName}`,
      });
      closeTimerRef.current = window.setTimeout(() => window.close(), 560);
    } catch {
      setSaving(false);
      setNotice({ title: '保存失败', subtitle: '请检查浏览器书签权限后重试。' });
    }
  }, [tab, rootNode, selectedFolder, saving, title, existing, trimHashLabel, cleanHashChecked, urlInfo, folders]);

  const handleRemove = async () => {
    if (!existing || saving) return;
    setSaving(true);
    try {
      await chrome.bookmarks.remove(existing.id);
      setNotice({ title: '已移除书签', subtitle: existing.title || '' });
      closeTimerRef.current = window.setTimeout(() => window.close(), 480);
    } catch {
      setSaving(false);
      setNotice({ title: '移除失败', subtitle: '该书签可能已被删除。' });
    }
  };

  useEffect(() => subscribeSystemTheme(() => applyTheme(prefs.theme)), [prefs.theme]);

  const handleBackFromManage = useCallback(async () => {
    if (manageBusy) return;
    setView('bookmark');
    if (!tab || !urlInfo?.ok) return;

    try {
      const [treeRoot] = await chrome.bookmarks.getTree();
      const root = findNode(treeRoot, BOOKMARK_ROOT_ID) || treeRoot?.children?.[0] || null;
      if (!root) return;

      const synced = syncBookmarkSnapshot(root, tab, urlInfo, pageKind, prefs, selectedFolder);
      if (!synced.hitExisting && aiStatus === 'idle' && isAiReady(prefs.ai)) {
        void runAiSuggestion(
          {
            ai: prefs.ai,
            tabId: tab.id,
            url: urlInfo.cleanUrl,
            origTitle: synced.pageOrigTitle,
            kind: pageKind,
            folderList: synced.folderList,
            fallbackFolderId: synced.targetFolderId,
            lastFolderId: prefs.lastFolderId,
            existingBookmark: null,
          },
          false,
        );
      }
    } catch {
      // 忽略受限环境
    }
  }, [manageBusy, tab, urlInfo, prefs, pageKind, selectedFolder, aiStatus, runAiSuggestion, syncBookmarkSnapshot]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (view === 'manage') {
          if (!manageBusy) void handleBackFromManage();
          return;
        }
        window.close();
      } else if (e.key === 'Enter' && view === 'bookmark' && !notice) {
        // 避免中文输入法选词按回车时直接提交并关闭弹窗
        if (e.isComposing || e.keyCode === 229) return;
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA') return;
        e.preventDefault();
        void handleSave();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [view, manageBusy, notice, handleBackFromManage, handleSave]);

  if (view === 'manage') {
    return (
      <ManagePanel
        prefs={prefs}
        onPatchPrefs={handlePatchPrefs}
        initialTab={manageTab}
        onBack={() => void handleBackFromManage()}
        onBusyChange={setManageBusy}
        className="w-[740px] h-[540px]"
      />
    );
  }

  const selectedFolderObj = folders.find((f) => f.id === selectedFolder);
  const displayCandidates =
    selectedFolderObj && !candidateFolders.some((f) => f.id === selectedFolderObj.id)
      ? [selectedFolderObj, ...candidateFolders].slice(0, 3)
      : candidateFolders;

  return (
    <div className="w-[352px] flex flex-col bg-surface text-ink">
      <PopupTopBar
        isSaved={Boolean(existing) && !notice}
        onOpenSettings={() => openManage('settings')}
      />

      {notice && <PopupNoticeView notice={notice} />}
      {!notice && !ready && (
        <div className="px-5 py-10 flex items-center justify-center gap-2 text-xs text-ink3">
          <Loader2 className="w-4 h-4 animate-spin text-accent" />
          读取中…
        </div>
      )}
      {!notice && ready && (
        <PopupBookmarkForm
          tabUrl={tab?.url || ''}
          urlInfo={urlInfo}
          pageKind={pageKind}
          hasExisting={Boolean(existing)}
          title={title}
          rawTitle={rawTitle}
          aiSuggestedTitle={aiSuggestedTitle}
          aiStatus={aiStatus}
          aiError={aiError}
          aiReady={isAiReady(prefs.ai)}
          folders={folders}
          displayCandidates={displayCandidates}
          selectedFolder={selectedFolder}
          trimHashLabel={trimHashLabel}
          cleanHashChecked={cleanHashChecked}
          saving={saving}
          onTitleChange={(val) => {
            userTouchedTitleRef.current = true;
            setTitle(val);
          }}
          onUseAiTitle={() => {
            userTouchedTitleRef.current = true;
            setTitle(aiSuggestedTitle);
          }}
          onUseRawTitle={() => {
            userTouchedTitleRef.current = true;
            setTitle(rawTitle);
          }}
          onTriggerOptimize={handleTriggerAiOptimize}
          onSelectFolder={(id) => {
            userTouchedFolderRef.current = true;
            setSelectedFolder(id);
          }}
          onCleanHashChange={setCleanHashChecked}
          onRemove={() => void handleRemove()}
          onCancel={() => window.close()}
          onSave={() => void handleSave()}
        />
      )}
    </div>
  );
}
