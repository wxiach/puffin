import { useCallback, useEffect, useRef, useState } from 'react';
import { Loader2, Sparkles } from 'lucide-react';
import { cn } from '@/lib/cn';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Favicon } from '@/components/Favicon';
import { ManagePanel, type ManageTab } from '@/components/ManagePanel';
import {
  FolderCandidateChips,
  PopupNoticeView,
  PopupTopBar,
  type NoticeState,
} from '@/components/popup/PopupParts';
import { isAiReady, suggestBookmarkWithDeepSeek } from '@/lib/ai';
import { extractActiveTabContext, type PageContext } from '@/lib/pageContext';
import { findNode, isLink } from '@/lib/bookmarks';
import {
  buildFolders,
  detectPageKind,
  findReadingFolder,
  normalizeUrlForDedup,
  parseUrl,
} from '@/lib/urlRules';
import { applyTheme, DEFAULTS, loadPrefs, savePrefs, systemDarkMq } from '@/lib/storage';
import type { FlatFolder, PageKind, Prefs, UrlInfo } from '@/lib/types';

function findExistingBookmarkByNormUrl(
  root: chrome.bookmarks.BookmarkTreeNode,
  targetUrl: string,
): chrome.bookmarks.BookmarkTreeNode | null {
  const targetNorm = normalizeUrlForDedup(targetUrl);
  if (!targetNorm) return null;

  let rootMatch: chrome.bookmarks.BookmarkTreeNode | null = null;
  let folderMatch: chrome.bookmarks.BookmarkTreeNode | null = null;

  const walk = (node: chrome.bookmarks.BookmarkTreeNode, isRootLevel: boolean) => {
    for (const c of node.children || []) {
      if (isLink(c)) {
        if (normalizeUrlForDedup(c.url) === targetNorm) {
          if (isRootLevel) {
            if (!rootMatch) rootMatch = c;
          } else if (!folderMatch) {
            folderMatch = c;
          }
        }
      } else if (!c.url) {
        walk(c, false);
      }
    }
  };
  walk(root, true);

  return rootMatch || folderMatch;
}

function pickDefaultFolderId(
  folderList: FlatFolder[],
  kind: PageKind,
  rootId: string,
  lastFolderId: string,
): string {
  const readingFolder = findReadingFolder(folderList);
  if (kind.kind === 'content' && readingFolder) return readingFolder.id;

  const lastFolder = folderList.find((f) => f.id === lastFolderId);
  if (lastFolder) return lastFolder.id;

  const firstFolder =
    folderList.find((f) => !f.isRoot && !f.hasChildren) ||
    folderList.find((f) => !f.isRoot) ||
    folderList[0];

  return firstFolder ? firstFolder.id : rootId;
}

function buildCandidateFolders(
  folderList: FlatFolder[],
  preferredIds: Array<string | undefined>,
  maxCount = 3,
): FlatFolder[] {
  const byId = new Map(folderList.map((f) => [f.id, f]));
  const result: FlatFolder[] = [];
  const seen = new Set<string>();

  const pushIfValid = (folder: FlatFolder | undefined) => {
    if (!folder || seen.has(folder.id)) return;
    seen.add(folder.id);
    result.push(folder);
  };

  for (const id of preferredIds) {
    if (!id) continue;
    pushIfValid(byId.get(id));
    if (result.length >= maxCount) return result;
  }

  for (const f of folderList) {
    if (f.isRoot) continue;
    if (!f.hasChildren) {
      pushIfValid(f);
      if (result.length >= maxCount) return result;
    }
  }

  for (const f of folderList) {
    if (f.isRoot) continue;
    pushIfValid(f);
    if (result.length >= maxCount) return result;
  }

  return result;
}

export function PopupApp() {
  const [prefs, setPrefs] = useState<Prefs>(DEFAULTS);
  const [view, setView] = useState<'bookmark' | 'manage'>('bookmark');
  const [manageTab, setManageTab] = useState<ManageTab>('settings');

  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [ready, setReady] = useState(false);

  const [tab, setTab] = useState<chrome.tabs.Tab | null>(null);
  const [urlInfo, setUrlInfo] = useState<UrlInfo | null>(null);
  const [pageKind, setPageKind] = useState<PageKind>({ kind: 'site', label: '站点入口' });
  const [existing, setExisting] = useState<chrome.bookmarks.BookmarkTreeNode | null>(null);
  const [rootNode, setRootNode] = useState<chrome.bookmarks.BookmarkTreeNode | null>(null);
  const [folders, setFolders] = useState<FlatFolder[]>([]);

  const [rawTitle, setRawTitle] = useState('');
  const [aiSuggestedTitle, setAiSuggestedTitle] = useState('');
  const [title, setTitle] = useState('');
  const [selectedFolder, setSelectedFolder] = useState('');
  const [candidateFolders, setCandidateFolders] = useState<FlatFolder[]>([]);

  const [trimHashLabel, setTrimHashLabel] = useState('');
  const [cleanHashChecked, setCleanHashChecked] = useState(true);

  const [aiStatus, setAiStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [aiError, setAiError] = useState('');
  const [saving, setSaving] = useState(false);

  const userTouchedTitleRef = useRef(false);
  const userTouchedFolderRef = useRef(false);
  const pageCtxRef = useRef<PageContext | null>(null);
  const aiAbortRef = useRef<AbortController | null>(null);

  const handlePatchPrefs = useCallback((patch: Partial<Prefs>) => {
    if (patch.theme !== undefined) applyTheme(patch.theme);
    setPrefs((prev) => ({ ...prev, ...patch }));
    savePrefs(patch);
  }, []);

  const openManage = useCallback((nextTab: ManageTab = 'settings') => {
    aiAbortRef.current?.abort();
    setManageTab(nextTab);
    setView('manage');
  }, []);

  const runAiSuggestion = useCallback(
    async (
      args: {
        ai: Prefs['ai'];
        tabId?: number;
        url: string;
        origTitle: string;
        kind: PageKind;
        folderList: FlatFolder[];
        fallbackFolderId: string;
        lastFolderId: string;
        existingBookmark: chrome.bookmarks.BookmarkTreeNode | null;
      },
      forceOverwrite: boolean,
    ) => {
      if (!isAiReady(args.ai)) return;

      aiAbortRef.current?.abort();
      const ac = new AbortController();
      aiAbortRef.current = ac;

      setAiStatus('loading');
      setAiError('');

      try {
        if (!pageCtxRef.current && args.tabId != null) {
          pageCtxRef.current = await extractActiveTabContext(args.tabId);
        }
        if (ac.signal.aborted) return;

        const res = await suggestBookmarkWithDeepSeek({
          ai: args.ai,
          url: args.url,
          rawTitle: args.origTitle,
          pageKind: args.kind,
          folders: args.folderList,
          pageContext: pageCtxRef.current || undefined,
          signal: ac.signal,
        });
        if (ac.signal.aborted) return;

        if (res.title) {
          setAiSuggestedTitle(res.title);
          if (forceOverwrite || !userTouchedTitleRef.current) {
            setTitle(res.title);
          }
        }

        const validAiFolder = res.folderId
          ? args.folderList.find((f) => f.id === res.folderId)
          : undefined;
        const aiFolderId = validAiFolder ? validAiFolder.id : args.fallbackFolderId;

        if (validAiFolder && (forceOverwrite || !userTouchedFolderRef.current)) {
          setSelectedFolder(validAiFolder.id);
        }

        const readingFolder = findReadingFolder(args.folderList);
        const candidates = buildCandidateFolders(args.folderList, [
          aiFolderId,
          args.existingBookmark?.parentId,
          args.kind.kind === 'content' ? readingFolder?.id : undefined,
          args.lastFolderId,
          args.fallbackFolderId,
          readingFolder?.id,
        ]);
        setCandidateFolders(candidates);
        setAiStatus('done');
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return;
        setAiStatus('error');
        setAiError(err instanceof Error ? err.message : 'AI 请求失败');
      } finally {
        if (aiAbortRef.current === ac) aiAbortRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    let alive = true;

    (async () => {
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
            { label: '智能整理', onClick: () => openManage('organize') },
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

      const root = findNode(treeRoot, loadedPrefs.rootId) || treeRoot?.children?.[0] || null;
      if (!root) {
        setNotice({ title: '未找到收藏夹目录', subtitle: '请检查浏览器书签栏状态。' });
        setReady(true);
        return;
      }

      const kind = detectPageKind(uInfo);
      const folderList = buildFolders(root);
      const folderMap = new Map(folderList.map((f) => [f.id, f]));
      const readingFolder = findReadingFolder(folderList);

      const hitExisting = findExistingBookmarkByNormUrl(root, uInfo.cleanUrl || activeTab.url!);
      if (!alive) return;

      setTab(activeTab);
      setUrlInfo(uInfo);
      setPageKind(kind);
      setRootNode(root);
      setFolders(folderList);
      setExisting(hitExisting);

      const hashInfo = hitExisting?.url ? parseUrl(hitExisting.url) : uInfo;
      if (hashInfo.trimHash) {
        setTrimHashLabel(`去掉锚点 ${hashInfo.trimHash}（从开头打开）`);
        setCleanHashChecked(true);
      } else {
        setTrimHashLabel('');
      }

      const pageOrigTitle = (activeTab.title || '').trim() || uInfo.host;

      if (hitExisting) {
        const savedTitle = (hitExisting.title || pageOrigTitle).trim();
        const curF = hitExisting.parentId ? folderMap.get(hitExisting.parentId) : undefined;
        const curId = curF ? curF.id : root.id;
        const candidates = buildCandidateFolders(folderList, [
          curId,
          loadedPrefs.lastFolderId,
          readingFolder?.id,
        ]);

        setRawTitle(pageOrigTitle);
        setTitle(savedTitle);
        setSelectedFolder(curId);
        setCandidateFolders(candidates);
        setReady(true);
        return;
      }

      const defaultFolderId = pickDefaultFolderId(folderList, kind, root.id, loadedPrefs.lastFolderId);
      const initialCandidates = buildCandidateFolders(folderList, [
        defaultFolderId,
        loadedPrefs.lastFolderId,
        readingFolder?.id,
      ]);

      setRawTitle(pageOrigTitle);
      setTitle(pageOrigTitle);
      setSelectedFolder(defaultFolderId);
      setCandidateFolders(initialCandidates);
      setReady(true);

      if (isAiReady(loadedPrefs.ai)) {
        runAiSuggestion(
          {
            ai: loadedPrefs.ai,
            tabId: activeTab.id,
            url: uInfo.cleanUrl,
            origTitle: pageOrigTitle,
            kind,
            folderList,
            fallbackFolderId: defaultFolderId,
            lastFolderId: loadedPrefs.lastFolderId,
            existingBookmark: null,
          },
          false,
        );
      }
    })();

    return () => {
      alive = false;
      aiAbortRef.current?.abort();
    };
  }, [runAiSuggestion, openManage]);

  const handleTriggerAiOptimize = () => {
    if (!tab || !urlInfo || !rootNode || !isAiReady(prefs.ai)) return;
    userTouchedTitleRef.current = false;
    userTouchedFolderRef.current = false;
    const pageOrigTitle = (tab.title || '').trim() || urlInfo.host;
    runAiSuggestion(
      {
        ai: prefs.ai,
        tabId: tab.id,
        url: urlInfo.cleanUrl,
        origTitle: pageOrigTitle,
        kind: pageKind,
        folderList: folders,
        fallbackFolderId: selectedFolder || rootNode.id,
        lastFolderId: prefs.lastFolderId,
        existingBookmark: existing,
      },
      true,
    );
  };

  const handleSave = async () => {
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
      const targetName = target ? target.pathLabel : '收藏夹';

      if (existing) {
        const patch: { title?: string; url?: string } = {};
        if (finalTitle !== existing.title) patch.title = finalTitle;
        if (finalUrl !== existing.url) patch.url = finalUrl;
        if (Object.keys(patch).length > 0) {
          await chrome.bookmarks.update(existing.id, patch);
        }
        if (parentId !== existing.parentId) {
          await chrome.bookmarks.move(existing.id, { parentId });
        }
      } else {
        await chrome.bookmarks.create({ parentId, title: finalTitle, url: finalUrl });
      }

      await savePrefs({ lastFolderId: parentId });
      setNotice({
        title: existing ? '已更新收藏' : '已加入收藏',
        subtitle: `分组：${targetName}`,
      });
      setTimeout(() => window.close(), 560);
    } catch {
      setSaving(false);
      setNotice({ title: '保存失败', subtitle: '请检查浏览器书签权限后重试。' });
    }
  };

  const handleRemove = async () => {
    if (!existing || saving) return;
    setSaving(true);
    try {
      await chrome.bookmarks.remove(existing.id);
      setNotice({ title: '已移除书签', subtitle: existing.title || '' });
      setTimeout(() => window.close(), 480);
    } catch {
      setSaving(false);
      setNotice({ title: '移除失败', subtitle: '该书签可能已被删除。' });
    }
  };

  useEffect(() => {
    const onMq = () => applyTheme(prefs.theme);
    systemDarkMq?.addEventListener('change', onMq);
    return () => systemDarkMq?.removeEventListener('change', onMq);
  }, [prefs.theme]);

  const handleBackFromManage = useCallback(async () => {
    setView('bookmark');
    if (!tab || !urlInfo?.ok) return;

    try {
      const [treeRoot] = await chrome.bookmarks.getTree();
      const root = findNode(treeRoot, prefs.rootId) || treeRoot?.children?.[0] || null;
      if (!root) return;

      const folderList = buildFolders(root);
      const folderMap = new Map(folderList.map((f) => [f.id, f]));
      const readingFolder = findReadingFolder(folderList);
      const hitExisting = findExistingBookmarkByNormUrl(root, urlInfo.cleanUrl || tab.url!);
      const pageOrigTitle = (tab.title || '').trim() || urlInfo.host;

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
          buildCandidateFolders(folderList, [curId, prefs.lastFolderId, readingFolder?.id]),
        );
        return;
      }

      const defaultFolderId = pickDefaultFolderId(folderList, pageKind, root.id, prefs.lastFolderId);
      const keptFolderId =
        selectedFolder && folderMap.has(selectedFolder) ? selectedFolder : defaultFolderId;
      setSelectedFolder(keptFolderId);
      setCandidateFolders(
        buildCandidateFolders(folderList, [keptFolderId, prefs.lastFolderId, readingFolder?.id]),
      );

      // 若用户在设置页刚配好 API Key，返回后自动补跑一次 AI 推荐
      if (aiStatus === 'idle' && isAiReady(prefs.ai)) {
        runAiSuggestion(
          {
            ai: prefs.ai,
            tabId: tab.id,
            url: urlInfo.cleanUrl,
            origTitle: pageOrigTitle,
            kind: pageKind,
            folderList,
            fallbackFolderId: keptFolderId,
            lastFolderId: prefs.lastFolderId,
            existingBookmark: null,
          },
          false,
        );
      }
    } catch {
      /* 忽略受限环境 */
    }
  }, [tab, urlInfo, prefs, pageKind, selectedFolder, aiStatus, runAiSuggestion]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (view === 'manage') {
          void handleBackFromManage();
          return;
        }
        window.close();
      } else if (e.key === 'Enter' && view === 'bookmark' && !notice) {
        const tag = (e.target as HTMLElement)?.tagName;
        if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA') return;
        e.preventDefault();
        handleSave();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  });

  if (view === 'manage') {
    return (
      <ManagePanel
        prefs={prefs}
        onPatchPrefs={handlePatchPrefs}
        initialTab={manageTab}
        onBack={() => void handleBackFromManage()}
        className="w-[740px] h-[540px]"
      />
    );
  }

  const selectedFolderObj = folders.find((f) => f.id === selectedFolder);
  const displayCandidates =
    selectedFolderObj && !candidateFolders.some((f) => f.id === selectedFolderObj.id)
      ? [selectedFolderObj, ...candidateFolders].slice(0, 3)
      : candidateFolders;
  const showTitleToggle = Boolean(rawTitle && aiSuggestedTitle && rawTitle !== aiSuggestedTitle);
  const isUsingAiTitle = title.trim() === aiSuggestedTitle;
  const isUsingRawTitle = title.trim() === rawTitle;
  const aiReady = isAiReady(prefs.ai);

  return (
    <div className="w-[352px] flex flex-col bg-surface text-ink">
      <PopupTopBar
        isSaved={Boolean(existing) && !notice}
        onOpenSettings={() => openManage('settings')}
      />

      {notice ? (
        <PopupNoticeView notice={notice} />
      ) : !ready ? (
        <div className="px-5 py-10 flex items-center justify-center gap-2 text-xs text-ink3">
          <Loader2 className="w-4 h-4 animate-spin text-accent" />
          读取中…
        </div>
      ) : (
        <>
          {/* 区块一：书签名称（站点图标嵌入输入框，与上方浅灰插件标题栏彻底区隔） */}
          <div className="px-4 py-3.5 border-b border-line bg-surface flex flex-col gap-2.5">
            <div className="flex items-center justify-between gap-2 min-w-0">
              <div className="inline-flex items-center gap-1.5 min-w-0">
                <span className="font-mono text-[12.5px] font-medium text-ink2 truncate" title={urlInfo?.cleanUrl || ''}>
                  {urlInfo?.host}
                </span>
                {pageKind.kind === 'content' && (
                  <Badge variant="warning" className="shrink-0">
                    内容页
                  </Badge>
                )}
              </div>

              <div className="inline-flex items-center gap-1.5 shrink-0 text-xs">
                {aiStatus === 'loading' ? (
                  <span className="inline-flex items-center gap-1 font-medium text-accent">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    AI 识别中…
                  </span>
                ) : showTitleToggle ? (
                  <div
                    role="group"
                    aria-label="切换标题来源"
                    className="inline-flex items-center p-[2px] bg-black/[0.06] dark:bg-white/[0.09] leading-none"
                  >
                    <button
                      type="button"
                      onClick={() => {
                        userTouchedTitleRef.current = true;
                        setTitle(aiSuggestedTitle);
                      }}
                      className={cn(
                        'inline-flex items-center gap-1 h-[22px] px-2 cursor-pointer transition-[background-color,color,box-shadow] duration-120',
                        isUsingAiTitle
                          ? 'bg-surface text-accent font-medium shadow-[0_1px_2px_rgba(0,0,0,0.12),0_0.5px_1px_rgba(0,0,0,0.06)]'
                          : 'text-ink2 hover:text-ink',
                      )}
                    >
                      <Sparkles className="w-3 h-3 shrink-0" />
                      <span>AI</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        userTouchedTitleRef.current = true;
                        setTitle(rawTitle);
                      }}
                      className={cn(
                        'inline-flex items-center h-[22px] px-2 cursor-pointer transition-[background-color,color,box-shadow] duration-120',
                        isUsingRawTitle
                          ? 'bg-surface text-ink font-medium shadow-[0_1px_2px_rgba(0,0,0,0.12),0_0.5px_1px_rgba(0,0,0,0.06)]'
                          : 'text-ink2 hover:text-ink',
                      )}
                    >
                      原标题
                    </button>
                  </div>
                ) : aiStatus === 'done' ? (
                  <span className="inline-flex items-center gap-1 font-medium text-accent">
                    <Sparkles className="w-3.5 h-3.5" />
                    AI 建议
                  </span>
                ) : aiStatus === 'error' ? (
                  <span className="inline-flex items-center gap-1.5 text-ink3">
                    <span title={aiError}>AI 不可用</span>
                    {aiReady && (
                      <button
                        type="button"
                        onClick={handleTriggerAiOptimize}
                        className="p-0 border-0 bg-transparent text-accent hover:underline cursor-pointer"
                      >
                        重试
                      </button>
                    )}
                  </span>
                ) : existing && aiReady ? (
                  <button
                    type="button"
                    onClick={handleTriggerAiOptimize}
                    className="inline-flex items-center gap-1 h-6 px-2 text-accent font-medium hover:bg-accent-soft cursor-pointer transition-colors"
                  >
                    <Sparkles className="w-3 h-3" />
                    AI 优化
                  </button>
                ) : null}
              </div>
            </div>

            <div className="flex items-center gap-2.5 h-[36px] px-2.5 border border-line2 bg-surface shadow-[inset_0_1px_1px_rgba(0,0,0,0.03)] transition-[border-color,box-shadow] duration-120 hover:border-line3 focus-within:border-accent focus-within:shadow-[0_0_0_3px_var(--accent-soft)]">
              <Favicon
                url={tab?.url || ''}
                fallbackText={urlInfo?.host || '?'}
                className="w-4 h-4 text-[10px] shrink-0"
              />
              <input
                id="title-input"
                aria-label="书签名称"
                value={title}
                onChange={(e) => {
                  userTouchedTitleRef.current = true;
                  setTitle(e.target.value);
                }}
                placeholder="输入书签名称"
                autoComplete="off"
                spellCheck={false}
                className="min-w-0 flex-1 h-full border-0 bg-transparent p-0 text-[13.5px] font-medium tracking-[-0.01em] text-ink font-sans placeholder:text-ink3 focus:outline-none"
              />
            </div>
          </div>

          {/* 区块二：推荐分组 + 其他分组直选 */}
          <div className="px-4 py-3.5 bg-surface flex flex-col gap-2">
            <span className="text-xs font-medium text-ink2">归入分组</span>

            <FolderCandidateChips
              candidates={displayCandidates}
              allFolders={folders}
              selectedFolder={selectedFolder}
              onSelectFolder={(id) => {
                userTouchedFolderRef.current = true;
                setSelectedFolder(id);
              }}
            />

            {trimHashLabel && (
              <label className="inline-flex items-center gap-2 pt-1 text-xs text-ink2 cursor-pointer select-none">
                <Checkbox checked={cleanHashChecked} onCheckedChange={setCleanHashChecked} />
                <span>{trimHashLabel}</span>
              </label>
            )}
          </div>

          {/* 底部动作栏 */}
          <div className="px-4 py-3 border-t border-line bg-surface flex items-center justify-between gap-2">
            {existing ? (
              <Button
                variant="danger-ghost"
                className="px-2.5 -ml-2"
                disabled={saving}
                onClick={handleRemove}
              >
                移除
              </Button>
            ) : (
              <span />
            )}
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => window.close()}>
                取消
              </Button>
              <Button disabled={saving} onClick={handleSave}>
                {existing ? '更新' : '确认收藏'}
              </Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
