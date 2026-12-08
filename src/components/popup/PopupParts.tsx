import { Check, ChevronDown, Loader2, Settings, Sparkles } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { FlatFolder } from '@/lib/types';
import { cn } from '@/lib/cn';

export interface NoticeState {
  title: string;
  subtitle: string;
  actions?: Array<{ label: string; outline?: boolean; onClick: () => void }>;
}

export function PopupTopBar({
  isSaved = false,
  onOpenSettings,
}: {
  isSaved?: boolean;
  onOpenSettings: () => void;
}) {
  return (
    <header className="flex items-center justify-between gap-2 px-4 h-[42px] border-b border-line bg-subtle/85">
      <span className="inline-flex items-center gap-2 min-w-0">
        <img
          src="./icons/32.png"
          alt="Puffin"
          className="w-[17px] h-[17px] shrink-0 select-none"
        />
        <span className="font-mono text-[13.5px] font-semibold tracking-[-0.02em] text-ink truncate">
          Puffin
        </span>
      </span>

      <div className="inline-flex items-center gap-2 shrink-0">
        {isSaved && (
          <Badge variant="success">
            <Check className="w-3 h-3 stroke-[2.4]" />
            已收藏
          </Badge>
        )}
        <button
          type="button"
          title="设置与整理"
          aria-label="设置与整理"
          onClick={onOpenSettings}
          className="inline-flex items-center justify-center w-7 h-7 -mr-1 text-ink2 hover:text-ink hover:bg-hover cursor-pointer transition-colors"
        >
          <Settings className="w-[15px] h-[15px]" />
        </button>
      </div>
    </header>
  );
}

export function PopupNoticeView({ notice }: { notice: NoticeState }) {
  return (
    <div className="px-5 py-8 text-center">
      <p className="m-0 mb-1.5 text-sm font-semibold text-ink">{notice.title}</p>
      {notice.subtitle && <p className="m-0 text-[13px] leading-relaxed text-ink2">{notice.subtitle}</p>}
      {notice.actions && notice.actions.length > 0 && (
        <div className="mt-4 flex justify-center gap-2">
          {notice.actions.map((a) => (
            <Button key={a.label} variant={a.outline ? 'outline' : 'default'} onClick={a.onClick} className="text-[13px]">
              {a.label}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

export function TitleStatusBar({
  aiStatus,
  aiError,
  aiReady,
  hasExisting,
  showTitleToggle,
  isUsingAiTitle,
  isUsingRawTitle,
  onUseAiTitle,
  onUseRawTitle,
  onTriggerOptimize,
}: {
  aiStatus: 'idle' | 'loading' | 'done' | 'error';
  aiError: string;
  aiReady: boolean;
  hasExisting: boolean;
  showTitleToggle: boolean;
  isUsingAiTitle: boolean;
  isUsingRawTitle: boolean;
  onUseAiTitle: () => void;
  onUseRawTitle: () => void;
  onTriggerOptimize: () => void;
}) {
  if (aiStatus === 'loading') {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-accent">
        <Loader2 className="w-3.5 h-3.5 animate-spin" />
        推荐中…
      </span>
    );
  }
  if (showTitleToggle) {
    return (
      <div
        role="group"
        aria-label="切换标题来源"
        className="inline-flex items-center p-[2px] bg-black/[0.06] dark:bg-white/[0.09] leading-none"
      >
        <button
          type="button"
          onClick={onUseAiTitle}
          className={cn(
            'inline-flex items-center gap-1 h-[22px] px-2 cursor-pointer transition-[background-color,color,box-shadow] duration-120',
            isUsingAiTitle
              ? 'bg-surface text-accent font-medium shadow-[0_1px_2px_rgba(0,0,0,0.12),0_0.5px_1px_rgba(0,0,0,0.06)]'
              : 'text-ink2 hover:text-ink',
          )}
        >
          <Sparkles className="w-3 h-3 shrink-0" />
          <span>推荐</span>
        </button>
        <button
          type="button"
          onClick={onUseRawTitle}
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
    );
  }
  if (aiStatus === 'done') {
    return (
      <span className="inline-flex items-center gap-1 font-medium text-accent">
        <Sparkles className="w-3.5 h-3.5" />
        已推荐
      </span>
    );
  }
  if (aiStatus === 'error') {
    return (
      <span className="inline-flex items-center gap-1.5 text-ink3">
        <span title={aiError}>推荐不可用</span>
        {aiReady && (
          <button
            type="button"
            onClick={onTriggerOptimize}
            className="p-0 border-0 bg-transparent text-accent hover:underline cursor-pointer"
          >
            重试
          </button>
        )}
      </span>
    );
  }
  if (hasExisting && aiReady) {
    return (
      <button
        type="button"
        onClick={onTriggerOptimize}
        className="inline-flex items-center gap-1 h-6 px-2 text-accent font-medium hover:bg-accent-soft cursor-pointer transition-colors"
      >
        <Sparkles className="w-3 h-3" />
        优化标题
      </button>
    );
  }
  return null;
}

export function FolderCandidateChips({
  candidates,
  allFolders,
  selectedFolder,
  onSelectFolder,
}: {
  candidates: FlatFolder[];
  allFolders: FlatFolder[];
  selectedFolder: string;
  onSelectFolder: (id: string) => void;
}) {
  const showMorePicker = allFolders.length > candidates.length;
  const moreSpansFullRow = showMorePicker && candidates.length % 2 === 0;

  return (
    <div className="grid grid-cols-2 gap-2">
      {candidates.map((f, idx) => {
        const active = f.id === selectedFolder;
        const singleSpanFull = !showMorePicker && candidates.length % 2 === 1 && idx === candidates.length - 1;
        return (
          <button
            key={f.id}
            type="button"
            title={f.pathLabel}
            onClick={() => onSelectFolder(f.id)}
            className={cn(
              'min-w-0 w-full inline-flex items-center justify-center gap-1 h-[32px] px-2.5 border text-[13px] tracking-[-0.01em] leading-none cursor-pointer transition-[background-color,border-color,color,transform] duration-120 active:scale-[0.98]',
              singleSpanFull && 'col-span-2',
              active
                ? 'border-accent-line bg-accent-soft text-accent font-medium'
                : 'border-line2/90 bg-surface text-ink shadow-[0_1px_1px_rgba(0,0,0,0.03)] hover:bg-hover hover:border-line3',
            )}
          >
            {active && <Check className="w-3.5 h-3.5 shrink-0 stroke-[2.2]" />}
            <span className="truncate">{f.pathLabel}</span>
          </button>
        );
      })}

      {showMorePicker && (
        <span
          className={cn(
            'relative min-w-0 w-full inline-flex items-center justify-center gap-1 h-[32px] px-2.5 border border-dashed border-line2 bg-subtle/60 text-[13px] tracking-[-0.01em] leading-none text-ink3 hover:border-line3 hover:bg-subtle hover:text-ink2 focus-within:border-line3 focus-within:text-ink2 transition-colors select-none',
            moreSpansFullRow && 'col-span-2',
          )}
        >
          <span className="truncate">其他文件夹</span>
          <ChevronDown className="w-3.5 h-3.5 shrink-0 opacity-75" />
          <select
            aria-label="选择其他文件夹"
            value={selectedFolder}
            onChange={(e) => onSelectFolder(e.target.value)}
            className="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
          >
            {allFolders.map((f) => (
              <option key={f.id} value={f.id}>
                {f.pathLabel}
              </option>
            ))}
          </select>
        </span>
      )}
    </div>
  );
}
