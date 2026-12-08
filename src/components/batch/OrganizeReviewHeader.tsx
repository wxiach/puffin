import { ArrowLeft, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { cn } from '@/lib/cn';

export type ResultCategory = 'bookmarks' | 'folders' | 'duplicates';

export interface OrganizeCounts {
  dupTotal: number;
  dupSelected: number;
  auditTotal: number;
  auditSelected: number;
  renameChanged: number;
  renameSelected: number;
  totalSelected: number;
}

export function OrganizeReviewHeader({
  phase,
  busy,
  activeCat,
  counts,
  stageText,
  errorMsg,
  auditSummary,
  onlyChanged,
  hasRenameRows,
  currentCatHasItems,
  isCurrentCatAllSelected,
  canRestart,
  onBack,
  onSelectCat,
  onStop,
  onToggleOnlyChanged,
  onToggleCatAll,
  onRestart,
}: {
  phase: 'running' | 'review' | 'applying';
  busy: boolean;
  activeCat: ResultCategory;
  counts: OrganizeCounts;
  stageText: string;
  errorMsg: string;
  auditSummary: string;
  onlyChanged: boolean;
  hasRenameRows: boolean;
  currentCatHasItems: boolean;
  isCurrentCatAllSelected: boolean;
  canRestart: boolean;
  onBack: () => void;
  onSelectCat: (cat: ResultCategory) => void;
  onStop: () => void;
  onToggleOnlyChanged: (val: boolean) => void;
  onToggleCatAll: () => void;
  onRestart: () => void;
}) {
  return (
    <>
      <div className="flex-none flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 border-b border-line bg-surface text-xs">
        <div className="flex items-center gap-2.5 min-w-0">
          <Button variant="outline" size="sm" disabled={busy} onClick={onBack}>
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
                { id: 'bookmarks', label: '书签优化', sel: counts.renameSelected, total: counts.renameChanged },
                { id: 'folders', label: '文件夹调整', sel: counts.auditSelected, total: counts.auditTotal },
                { id: 'duplicates', label: '重复书签', sel: counts.dupSelected, total: counts.dupTotal },
              ] as const
            ).map((item) => {
              const active = activeCat === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => onSelectCat(item.id)}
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
              <Button variant="danger-outline" onClick={onStop}>
                停止分析
              </Button>
            </>
          ) : (
            <>
              {activeCat === 'bookmarks' && hasRenameRows && (
                <label className="inline-flex items-center gap-1.5 mr-1 text-ink2 cursor-pointer select-none">
                  <Checkbox checked={onlyChanged} onCheckedChange={onToggleOnlyChanged} />
                  <span>仅看改动</span>
                </label>
              )}

              {currentCatHasItems && (
                <Button variant="outline" disabled={busy} onClick={onToggleCatAll}>
                  {isCurrentCatAllSelected ? '取消全选' : '全选本类'}
                </Button>
              )}

              <Button variant="outline" disabled={!canRestart || busy} onClick={onRestart}>
                重新分析
              </Button>
            </>
          )}
        </div>
      </div>

      {auditSummary && (
        <div className="flex-none px-5 py-2 border-b border-line bg-surface text-xs text-ink2 leading-relaxed">
          <span className="text-ink3 mr-1.5">分析说明</span>
          <span>{auditSummary}</span>
        </div>
      )}
    </>
  );
}
