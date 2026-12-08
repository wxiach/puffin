import { CheckCircle2 } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Favicon } from '@/components/Favicon';
import type { DupGroupState } from '@/lib/organizePlan';
import { cn } from '@/lib/cn';

function formatShortDate(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function OrganizeDupList({
  dupStates,
  applying,
  onSetKeep,
  onToggleEntry,
}: {
  dupStates: DupGroupState[];
  applying: boolean;
  onSetKeep: (groupKey: string, entryId: string) => void;
  onToggleEntry: (groupKey: string, entryId: string, selected: boolean) => void;
}) {
  if (dupStates.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-1.5 text-xs text-ink3">
        <CheckCircle2 className="w-5 h-5 text-emerald mb-1" />
        <span>未发现重复书签。</span>
      </div>
    );
  }

  return (
    <div className="divide-y divide-line">
      {dupStates.map((st) => (
        <div key={st.group.key} className="px-6 py-3 space-y-2">
          <div className="flex items-center gap-2 min-w-0">
            <Favicon
              url={st.group.url}
              fallbackText={st.group.entries[0]?.title || st.group.host}
              className="w-5 h-5 p-0.5 text-[10px]"
            />
            <span className="text-[13px] font-medium text-ink truncate">
              {st.group.entries[0]?.title || st.group.host}
            </span>
            <span className="text-xs font-mono text-ink3 truncate">{st.group.host}</span>
          </div>

          <div className="space-y-1 pl-7">
            {st.group.entries.map((entry) => {
              const isKeep = entry.id === st.keepId;
              const checked = Boolean(st.selectedDelete[entry.id]);
              return (
                <div
                  key={entry.id}
                  className={cn(
                    'flex items-center justify-between gap-2 px-2.5 py-1.5 border border-line bg-surface text-xs',
                    !isKeep && !checked && 'opacity-55',
                  )}
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {isKeep ? (
                      <Badge variant="success">保留</Badge>
                    ) : (
                      <Checkbox
                        checked={checked}
                        disabled={applying}
                        onCheckedChange={(val) => onToggleEntry(st.group.key, entry.id, val)}
                        aria-label={`删除重复项 ${entry.title}`}
                      />
                    )}
                    <span className="text-ink2 truncate" title={entry.folderPath}>
                      {entry.folderPath}
                    </span>
                    <span className="text-ink3 truncate" title={entry.title}>
                      · {entry.title}
                    </span>
                    {entry.dateAdded > 0 && (
                      <span className="text-xs font-mono text-ink3 shrink-0 tabular-nums">
                        {formatShortDate(entry.dateAdded)}
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {!isKeep && (
                      <>
                        <button
                          type="button"
                          disabled={applying}
                          onClick={() => onSetKeep(st.group.key, entry.id)}
                          className="px-1.5 py-0.5 text-xs text-ink3 hover:text-ink hover:bg-hover cursor-pointer"
                        >
                          改为保留
                        </button>
                        {checked && <Badge variant="danger">将删除</Badge>}
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
