import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Favicon } from '@/components/Favicon';
import { FolderCandidateChips, TitleStatusBar } from '@/components/popup/PopupParts';
import type { FlatFolder, PageKind, UrlInfo } from '@/lib/types';

export function PopupBookmarkForm({
  tabUrl,
  urlInfo,
  pageKind,
  hasExisting,
  title,
  rawTitle,
  aiSuggestedTitle,
  aiStatus,
  aiError,
  aiReady,
  folders,
  displayCandidates,
  selectedFolder,
  trimHashLabel,
  cleanHashChecked,
  saving,
  onTitleChange,
  onUseAiTitle,
  onUseRawTitle,
  onTriggerOptimize,
  onSelectFolder,
  onCleanHashChange,
  onRemove,
  onCancel,
  onSave,
}: {
  tabUrl: string;
  urlInfo: UrlInfo | null;
  pageKind: PageKind;
  hasExisting: boolean;
  title: string;
  rawTitle: string;
  aiSuggestedTitle: string;
  aiStatus: 'idle' | 'loading' | 'done' | 'error';
  aiError: string;
  aiReady: boolean;
  folders: FlatFolder[];
  displayCandidates: FlatFolder[];
  selectedFolder: string;
  trimHashLabel: string;
  cleanHashChecked: boolean;
  saving: boolean;
  onTitleChange: (val: string) => void;
  onUseAiTitle: () => void;
  onUseRawTitle: () => void;
  onTriggerOptimize: () => void;
  onSelectFolder: (id: string) => void;
  onCleanHashChange: (checked: boolean) => void;
  onRemove: () => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const showTitleToggle = Boolean(rawTitle && aiSuggestedTitle && rawTitle !== aiSuggestedTitle);

  return (
    <>
      <div className="px-4 py-3.5 border-b border-line bg-surface flex flex-col gap-2.5">
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="inline-flex items-center gap-1.5 min-w-0">
            <span
              className="font-mono text-[12.5px] font-medium text-ink2 truncate"
              title={urlInfo?.cleanUrl || ''}
            >
              {urlInfo?.host}
            </span>
            {pageKind.kind === 'content' && (
              <Badge variant="warning" className="shrink-0">
                内容页
              </Badge>
            )}
          </div>

          <div className="inline-flex items-center gap-1.5 shrink-0 text-xs">
            <TitleStatusBar
              aiStatus={aiStatus}
              aiError={aiError}
              aiReady={aiReady}
              hasExisting={hasExisting}
              showTitleToggle={showTitleToggle}
              isUsingAiTitle={title.trim() === aiSuggestedTitle}
              isUsingRawTitle={title.trim() === rawTitle}
              onUseAiTitle={onUseAiTitle}
              onUseRawTitle={onUseRawTitle}
              onTriggerOptimize={onTriggerOptimize}
            />
          </div>
        </div>

        <div className="flex items-center gap-2.5 h-[36px] px-2.5 border border-line2 bg-surface shadow-[inset_0_1px_1px_rgba(0,0,0,0.03)] transition-[border-color,box-shadow] duration-120 hover:border-line3 focus-within:border-accent focus-within:shadow-[0_0_0_3px_var(--accent-soft)]">
          <Favicon
            url={tabUrl}
            fallbackText={urlInfo?.host || '?'}
            className="w-4 h-4 text-[10px] shrink-0"
          />
          <input
            id="title-input"
            aria-label="书签名称"
            value={title}
            onChange={(e) => onTitleChange(e.target.value)}
            placeholder="输入书签名称"
            autoComplete="off"
            spellCheck={false}
            className="min-w-0 flex-1 h-full border-0 bg-transparent p-0 text-[13.5px] font-medium tracking-[-0.01em] text-ink font-sans placeholder:text-ink3 focus:outline-none"
          />
        </div>
      </div>

      <div className="px-4 py-3.5 bg-surface flex flex-col gap-2">
        <span className="text-xs font-medium text-ink2">归入文件夹</span>

        <FolderCandidateChips
          candidates={displayCandidates}
          allFolders={folders}
          selectedFolder={selectedFolder}
          onSelectFolder={onSelectFolder}
        />

        {trimHashLabel && (
          <label className="inline-flex items-center gap-2 pt-1 text-xs text-ink2 cursor-pointer select-none">
            <Checkbox checked={cleanHashChecked} onCheckedChange={onCleanHashChange} />
            <span>{trimHashLabel}</span>
          </label>
        )}
      </div>

      <div className="px-4 py-3 border-t border-line bg-surface flex items-center justify-between gap-2">
        {hasExisting ? (
          <Button
            variant="danger-ghost"
            className="px-2.5 -ml-2"
            disabled={saving}
            onClick={onRemove}
          >
            移除
          </Button>
        ) : (
          <span />
        )}
        <div className="flex items-center gap-2">
          <Button variant="outline" onClick={onCancel}>
            取消
          </Button>
          <Button disabled={saving} onClick={onSave}>
            {hasExisting ? '更新' : '确认收藏'}
          </Button>
        </div>
      </div>
    </>
  );
}
