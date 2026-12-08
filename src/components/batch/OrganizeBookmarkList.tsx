import { ArrowRight, CheckCircle2, Pencil, RotateCcw } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { Favicon } from '@/components/Favicon';
import type { BatchRenameSuggestion } from '@/lib/ai';
import type { FlatFolderOption } from '@/lib/organizePlan';
import { ROOT_FOLDER_LABEL } from '@/lib/storage';
import { cn } from '@/lib/cn';

export interface EditableRenameRow extends BatchRenameSuggestion {
  selected: boolean;
  draftTitle: string;
  draftFolderId: string;
  editingTitle?: boolean;
  editingFolder?: boolean;
}

export function OrganizeBookmarkList({
  rows,
  totalRowsCount,
  running,
  applying,
  rootId,
  selectableFolders,
  folderPathById,
  onPatchRow,
}: {
  rows: EditableRenameRow[];
  totalRowsCount: number;
  running: boolean;
  applying: boolean;
  rootId: string;
  selectableFolders: FlatFolderOption[];
  folderPathById: Map<string, string>;
  onPatchRow: (id: string, updater: (row: EditableRenameRow) => EditableRenameRow) => void;
}) {
  if (rows.length === 0) {
    let emptyBookmarkHint = '暂无书签命名或归类建议。';
    if (running) {
      emptyBookmarkHint = '正在分析书签名称与归类…';
    } else if (totalRowsCount > 0) {
      emptyBookmarkHint = `这 ${totalRowsCount} 条书签无需修改。`;
    }
    return (
      <div className="h-full flex flex-col items-center justify-center p-8 text-center gap-1.5 text-xs text-ink3">
        <CheckCircle2 className="w-5 h-5 text-emerald mb-1" />
        <span>{emptyBookmarkHint}</span>
      </div>
    );
  }

  return (
    <div className="divide-y divide-line">
      {rows.map((row) => {
        const titleMod = row.draftTitle.trim() !== row.originalTitle;
        const folderMod = row.draftFolderId !== row.originalFolderId;
        const isMod = titleMod || folderMod;
        const nextFolderLabel =
          row.draftFolderId === rootId
            ? ROOT_FOLDER_LABEL
            : folderPathById.get(row.draftFolderId) || row.originalFolderPath;

        return (
          <div
            key={row.id}
            className={cn(
              'grid grid-cols-[20px_minmax(0,1fr)_20px_minmax(0,1.25fr)_32px] items-center gap-3 px-6 py-2.5 transition-colors bg-surface',
              !row.selected && 'opacity-55',
            )}
          >
            <Checkbox
              checked={row.selected}
              disabled={applying}
              onCheckedChange={(checked) => onPatchRow(row.id, (x) => ({ ...x, selected: checked }))}
              aria-label={`选择 ${row.originalTitle}`}
            />

            <div className="flex items-center gap-2.5 min-w-0">
              <Favicon url={row.url} fallbackText={row.originalTitle} className="w-6 h-6 p-0.5 text-[11px] shrink-0" />
              <div className="min-w-0">
                <div
                  className={cn(
                    'text-[12.5px] truncate',
                    titleMod ? 'text-ink3 line-through' : 'text-ink',
                  )}
                  title={row.originalTitle}
                >
                  {row.originalTitle}
                </div>
                <div
                  className={cn('text-xs truncate text-ink3', folderMod && 'line-through')}
                  title={row.originalFolderPath}
                >
                  {row.originalFolderPath}
                </div>
              </div>
            </div>

            <ArrowRight className="w-3.5 h-3.5 text-ink3 shrink-0" />

            <div className="min-w-0 space-y-1.5">
              {titleMod || row.editingTitle ? (
                <div className="flex items-center gap-1.5">
                  <Badge variant="info" className="shrink-0">
                    改名
                  </Badge>
                  <Input
                    value={row.draftTitle}
                    disabled={applying}
                    onChange={(e) => {
                      const val = e.target.value;
                      onPatchRow(row.id, (x) => ({
                        ...x,
                        draftTitle: val,
                        selected:
                          val.trim() !== x.originalTitle || x.draftFolderId !== x.originalFolderId,
                      }));
                    }}
                    className="h-7 text-xs border-accent-line"
                  />
                </div>
              ) : (
                <button
                  type="button"
                  disabled={applying}
                  onClick={() => onPatchRow(row.id, (x) => ({ ...x, editingTitle: true }))}
                  className="inline-flex items-center gap-1.5 text-xs text-ink3 hover:text-ink cursor-pointer"
                >
                  <span>名称不变</span>
                  <Pencil className="w-3 h-3 opacity-60" />
                </button>
              )}

              {folderMod || row.editingFolder ? (
                <div className="flex items-center gap-1.5">
                  <Badge variant="warning" className="shrink-0">
                    移至
                  </Badge>
                  {selectableFolders.length > 0 ? (
                    <NativeSelect
                      aria-label="目标文件夹"
                      value={row.draftFolderId}
                      disabled={applying}
                      onChange={(e) => {
                        const fid = e.target.value;
                        onPatchRow(row.id, (x) => ({
                          ...x,
                          draftFolderId: fid,
                          selected:
                            x.draftTitle.trim() !== x.originalTitle || fid !== x.originalFolderId,
                        }));
                      }}
                      className="h-7 text-xs py-0 border-amber-line"
                    >
                      <option value={rootId}>{ROOT_FOLDER_LABEL}</option>
                      {selectableFolders.map((f) => (
                        <option key={f.id} value={f.id}>
                          {f.pathLabel}
                        </option>
                      ))}
                    </NativeSelect>
                  ) : (
                    <span className="text-xs text-ink">{nextFolderLabel}</span>
                  )}
                </div>
              ) : (
                selectableFolders.length > 0 && (
                  <button
                    type="button"
                    disabled={applying}
                    onClick={() => onPatchRow(row.id, (x) => ({ ...x, editingFolder: true }))}
                    className="inline-flex items-center gap-1.5 text-xs text-ink3 hover:text-ink cursor-pointer"
                  >
                    <span>文件夹不变</span>
                    <Pencil className="w-3 h-3 opacity-60" />
                  </button>
                )
              )}
            </div>

            <div className="flex items-center justify-end">
              {isMod && (
                <button
                  type="button"
                  title="还原该条"
                  disabled={applying}
                  onClick={() =>
                    onPatchRow(row.id, (x) => ({
                      ...x,
                      draftTitle: x.originalTitle,
                      draftFolderId: x.originalFolderId,
                      editingTitle: false,
                      editingFolder: false,
                      selected: false,
                    }))
                  }
                  className="inline-flex items-center justify-center w-6 h-6 text-ink3 hover:text-ink hover:bg-hover cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
