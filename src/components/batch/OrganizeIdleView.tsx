import { Check, Sparkles } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { NativeSelect } from '@/components/ui/select';
import type { ScopeOption } from '@/lib/organizePlan';
import { cn } from '@/lib/cn';

export function OrganizeIdleView({
  scopes,
  scopeId,
  onScopeChange,
  aiReady,
  optRename,
  optCategory,
  optAudit,
  onToggleRename,
  onToggleCategory,
  onToggleAudit,
  onStart,
  onOpenAiSettings,
  errorMsg,
}: {
  scopes: ScopeOption[];
  scopeId: string;
  onScopeChange: (id: string) => void;
  aiReady: boolean;
  optRename: boolean;
  optCategory: boolean;
  optAudit: boolean;
  onToggleRename: () => void;
  onToggleCategory: () => void;
  onToggleAudit: () => void;
  onStart: () => void;
  onOpenAiSettings: () => void;
  errorMsg: string;
}) {
  const activeScope = scopes.find((s) => s.id === scopeId) || scopes[0];
  const isAllScope = activeScope?.id === '__all__';

  const organizeOptions = [
    {
      id: 'rename',
      label: '优化名称',
      desc: '精简冗余标题',
      checked: optRename,
      disabled: false,
      onToggle: onToggleRename,
    },
    {
      id: 'category',
      label: '调整归类',
      desc: '移入合适文件夹',
      checked: optCategory,
      disabled: false,
      onToggle: onToggleCategory,
    },
    {
      id: 'audit',
      label: '整理文件夹',
      desc: isAllScope ? '合并与拆分文件夹' : '仅全部书签可用',
      checked: optAudit && isAllScope,
      disabled: !isAllScope,
      onToggle: onToggleAudit,
    },
  ];

  return (
    <>
      <div className="flex-none flex flex-wrap items-center justify-between gap-2.5 px-5 py-2.5 bg-surface border-b border-line">
        <div className="w-[216px] max-sm:flex-1 shrink-0">
          <NativeSelect
            aria-label="选择整理范围"
            value={scopeId}
            onChange={(e) => onScopeChange(e.target.value)}
            className="h-[30px]"
          >
            {scopes.map((s) => (
              <option key={s.id} value={s.id}>
                {s.label}
              </option>
            ))}
          </NativeSelect>
        </div>

        <Button disabled={!activeScope} onClick={onStart}>
          <Sparkles className="w-3.5 h-3.5" />
          开始整理
        </Button>
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto [scrollbar-width:thin] bg-subtle/35 dark:bg-background p-5">
        <div className="border border-line bg-surface p-5 space-y-4">
          <div className="space-y-1">
            <div className="flex items-center gap-1.5">
              <Sparkles className="w-4 h-4 text-accent shrink-0" />
              <h2 className="m-0 text-sm font-semibold text-ink">批量整理书签</h2>
            </div>
            <p className="m-0 text-xs leading-relaxed text-ink2">
              {aiReady
                ? '整理文件夹结构、书签名称与重复链接；预览确认后再写入，写入前自动保存快照。'
                : '当前为离线模式，仅扫描重复书签；写入前自动保存快照。'}
            </p>
          </div>

          {aiReady ? (
            <div className="space-y-2.5 pt-3.5 border-t border-line">
              <div className="text-xs font-medium text-ink2">整理项</div>
              <div className="grid grid-cols-3 max-sm:grid-cols-1 gap-2.5">
                {organizeOptions.map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={opt.disabled}
                    onClick={opt.onToggle}
                    className={cn(
                      'flex flex-col gap-1.5 p-3 border text-left transition-[background-color,border-color,transform] duration-120 cursor-pointer active:scale-[0.98] disabled:opacity-45 disabled:cursor-not-allowed disabled:active:scale-100',
                      opt.checked
                        ? 'border-accent-line bg-accent-soft/60'
                        : 'border-line2 bg-surface hover:bg-hover hover:border-line3',
                    )}
                  >
                    <div className="flex items-center justify-between gap-2 w-full">
                      <span
                        className={cn(
                          'text-[13px] font-medium leading-none',
                          opt.checked ? 'text-accent' : 'text-ink',
                        )}
                      >
                        {opt.label}
                      </span>
                      <span
                        aria-hidden="true"
                        className={cn(
                          'inline-flex items-center justify-center w-4 h-4 border shrink-0 transition-colors',
                          opt.checked
                            ? 'border-accent bg-accent text-white'
                            : 'border-line2 bg-surface',
                        )}
                      >
                        {opt.checked && <Check className="w-3 h-3 stroke-[2.5]" />}
                      </span>
                    </div>
                    <span className="text-xs text-ink3 leading-snug">{opt.desc}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-3 px-3.5 py-2.5 border border-line bg-subtle/60">
              <span className="text-xs text-ink2">配置 DeepSeek API Key 后可启用自动命名与文件夹整理</span>
              <Button variant="outline" size="sm" onClick={onOpenAiSettings} className="shrink-0">
                前往配置
              </Button>
            </div>
          )}

          {errorMsg && (
            <div>
              <Badge variant="danger">{errorMsg}</Badge>
            </div>
          )}
        </div>
      </div>
    </>
  );
}
