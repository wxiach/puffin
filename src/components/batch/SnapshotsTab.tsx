import { useCallback, useEffect, useState } from 'react';
import { Camera, History, Loader2, RotateCcw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import {
  deleteSnapshot,
  listSnapshots,
  restoreSnapshot,
  saveSnapshot,
  type BookmarkSnapshot,
} from '@/lib/snapshots';

function formatSnapshotTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const hhmm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;

  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `今天 ${hhmm}`;

  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hhmm}`;
}

export function SnapshotsTab({
  active,
  rootId,
  busy,
  onBusyChange,
  onRestored,
  onFlash,
}: {
  active: boolean;
  rootId: string;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onRestored: () => void;
  onFlash: (msg: string) => void;
}) {
  const [snapshots, setSnapshots] = useState<BookmarkSnapshot[]>([]);
  const [loading, setLoading] = useState(false);
  const [workingId, setWorkingId] = useState('');
  const [confirmId, setConfirmId] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const list = await listSnapshots();
      setSnapshots(list);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (active) {
      setConfirmId('');
      setErrorMsg('');
      reload();
    }
  }, [active, reload]);

  useEffect(() => {
    onBusyChange(Boolean(workingId));
  }, [workingId, onBusyChange]);

  const handleSaveNow = async () => {
    setErrorMsg('');
    setWorkingId('__save__');
    try {
      const created = await saveSnapshot(rootId, '手动存档');
      if (created) {
        await reload();
        onFlash('已保存当前快照');
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '保存快照失败');
    } finally {
      setWorkingId('');
    }
  };

  const handleRestore = async (snap: BookmarkSnapshot) => {
    setErrorMsg('');
    setWorkingId(snap.id);
    setConfirmId('');
    try {
      await restoreSnapshot(rootId, snap);
      await reload();
      onRestored();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '恢复快照失败');
    } finally {
      setWorkingId('');
    }
  };

  const handleDelete = async (id: string) => {
    const next = await deleteSnapshot(id);
    setSnapshots(next);
    if (confirmId === id) setConfirmId('');
  };

  return (
    <>
      <div className="flex-none flex flex-wrap items-center justify-between gap-2.5 px-5 py-2.5 bg-surface border-b border-line">
        <span className="text-xs text-ink2">批量整理或恢复前自动留档，本地最多保留 10 份</span>

        <Button disabled={busy} onClick={handleSaveNow}>
          {workingId === '__save__' ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Camera className="w-3.5 h-3.5" />
          )}
          保存当前快照
        </Button>
      </div>

      {errorMsg && (
        <div className="px-5 py-2 border-b border-line bg-surface">
          <Badge variant="danger">{errorMsg}</Badge>
        </div>
      )}

      <div className="flex-1 min-h-0 overflow-y-auto [scrollbar-width:thin] bg-subtle/35 dark:bg-background p-5">
        {loading && (
          <div className="h-full flex items-center justify-center gap-2 text-xs text-ink3">
            <Loader2 className="w-4 h-4 animate-spin text-accent" />
            <span>正在加载…</span>
          </div>
        )}
        {!loading && snapshots.length === 0 && (
          <div className="border border-line bg-surface p-8 flex flex-col items-center justify-center text-center gap-2">
            <History className="w-6 h-6 text-ink3 mb-0.5" />
            <p className="m-0 text-sm font-medium text-ink">暂无备份快照</p>
            <p className="m-0 text-xs text-ink3">执行批量整理前会自动留档，也可点击右上角手动保存。</p>
          </div>
        )}
        {!loading && snapshots.length > 0 && (
          <div className="border border-line bg-surface divide-y divide-line">
            {snapshots.map((snap) => {
              const isRestoring = workingId === snap.id;
              const isConfirming = confirmId === snap.id;

              return (
                <div
                  key={snap.id}
                  className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 hover:bg-hover/40 transition-colors"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-[13px] font-medium text-ink">{snap.reason}</span>
                      <span className="text-xs font-mono text-ink3 tabular-nums">
                        {formatSnapshotTime(snap.createdAt)}
                      </span>
                    </div>
                    <div className="text-xs text-ink2 tabular-nums">
                      {snap.stats.folderCount} 个分组 · {snap.stats.itemCount} 条书签
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {isConfirming ? (
                      <>
                        <Button
                          variant="danger"
                          size="sm"
                          disabled={busy}
                          onClick={() => handleRestore(snap)}
                        >
                          确认恢复
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() => setConfirmId('')}
                        >
                          取消
                        </Button>
                      </>
                    ) : (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={busy}
                          onClick={() => setConfirmId(snap.id)}
                        >
                          {isRestoring ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <RotateCcw className="w-3.5 h-3.5" />
                          )}
                          恢复
                        </Button>
                        <button
                          type="button"
                          title="删除该快照"
                          disabled={busy}
                          onClick={() => handleDelete(snap.id)}
                          className="inline-flex items-center justify-center w-7 h-7 text-ink3 hover:bg-danger-soft hover:text-danger cursor-pointer transition-colors"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
