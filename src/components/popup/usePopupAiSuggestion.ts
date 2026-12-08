import { useCallback, useRef, useState } from 'react';
import {
  isAiReady,
  requestDeepSeekPermission,
  suggestBookmarkWithDeepSeek,
} from '@/lib/ai';
import { buildCandidateFolders } from '@/lib/organizePlan';
import { extractActiveTabContext, type PageContext } from '@/lib/pageContext';
import { findReadingFolder } from '@/lib/urlRules';
import type { FlatFolder, PageKind, Prefs } from '@/lib/types';

export interface PopupAiArgs {
  ai: Prefs['ai'];
  tabId?: number;
  url: string;
  origTitle: string;
  kind: PageKind;
  folderList: FlatFolder[];
  fallbackFolderId: string;
  lastFolderId: string;
  existingBookmark: chrome.bookmarks.BookmarkTreeNode | null;
}

export function usePopupAiSuggestion(params: {
  userTouchedTitleRef: React.RefObject<boolean>;
  userTouchedFolderRef: React.RefObject<boolean>;
  onApplyTitle: (nextTitle: string) => void;
  onApplyFolder: (nextFolderId: string) => void;
  onUpdateCandidates: (candidates: FlatFolder[]) => void;
}) {
  const {
    userTouchedTitleRef,
    userTouchedFolderRef,
    onApplyTitle,
    onApplyFolder,
    onUpdateCandidates,
  } = params;

  const [aiStatus, setAiStatus] = useState<'idle' | 'loading' | 'done' | 'error'>('idle');
  const [aiError, setAiError] = useState('');
  const [aiSuggestedTitle, setAiSuggestedTitle] = useState('');

  const pageCtxRef = useRef<PageContext | null>(null);
  const aiAbortRef = useRef<AbortController | null>(null);

  const abortAiSuggestion = useCallback(() => {
    if (aiAbortRef.current) {
      aiAbortRef.current.abort();
      aiAbortRef.current = null;
      setAiStatus((prev) => (prev === 'loading' ? 'idle' : prev));
    }
  }, []);

  const runAiSuggestion = useCallback(
    async (args: PopupAiArgs, forceOverwrite: boolean) => {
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
        if (ac.signal.aborted) {
          if (aiAbortRef.current === ac) setAiStatus('idle');
          return;
        }

        const res = await suggestBookmarkWithDeepSeek({
          ai: args.ai,
          url: args.url,
          rawTitle: args.origTitle,
          pageKind: args.kind,
          folders: args.folderList,
          pageContext: pageCtxRef.current || undefined,
          signal: ac.signal,
        });
        if (ac.signal.aborted) {
          if (aiAbortRef.current === ac) setAiStatus('idle');
          return;
        }

        if (res.title) {
          setAiSuggestedTitle(res.title);
          if (forceOverwrite || !userTouchedTitleRef.current) {
            onApplyTitle(res.title);
          }
        }

        const validAiFolder = res.folderId
          ? args.folderList.find((f) => f.id === res.folderId)
          : undefined;
        const aiFolderId = validAiFolder ? validAiFolder.id : args.fallbackFolderId;

        if (validAiFolder && (forceOverwrite || !userTouchedFolderRef.current)) {
          onApplyFolder(validAiFolder.id);
        }

        const readingFolder = findReadingFolder(args.folderList);
        onUpdateCandidates(
          buildCandidateFolders(args.folderList, [
            aiFolderId,
            args.existingBookmark?.parentId,
            args.kind.kind === 'content' ? readingFolder?.id : undefined,
            args.lastFolderId,
            args.fallbackFolderId,
            readingFolder?.id,
          ]),
        );
        setAiStatus('done');
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') {
          if (aiAbortRef.current === ac) setAiStatus('idle');
          return;
        }
        setAiStatus('error');
        setAiError(err instanceof Error ? err.message : '推荐请求失败');
      } finally {
        if (aiAbortRef.current === ac) aiAbortRef.current = null;
      }
    },
    [userTouchedTitleRef, userTouchedFolderRef, onApplyTitle, onApplyFolder, onUpdateCandidates],
  );

  const triggerAiWithPermission = useCallback(
    async (args: PopupAiArgs) => {
      if (!isAiReady(args.ai)) return;
      // 用户点击「重试 / 优化标题」属于显式交互手势，可在此补申请域名权限
      const granted = await requestDeepSeekPermission();
      if (!granted) {
        setAiStatus('error');
        setAiError('未授予 DeepSeek 接口访问权限');
        return;
      }
      await runAiSuggestion(args, true);
    },
    [runAiSuggestion],
  );

  return {
    aiStatus,
    aiError,
    aiSuggestedTitle,
    abortAiSuggestion,
    runAiSuggestion,
    triggerAiWithPermission,
  };
}
