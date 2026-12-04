import { useEffect, useState } from 'react';
import { Check, Eye, EyeOff, Loader2, Monitor, Moon, Sun } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { DEEPSEEK_MODELS, isAiReady, requestDeepSeekPermission, testDeepSeekConnection } from '@/lib/ai';
import { getExtensionVersion } from '@/lib/storage';
import { cn } from '@/lib/cn';
import type { AiConfig, Prefs, ThemeMode } from '@/lib/types';

const THEME_OPTIONS: ReadonlyArray<{
  value: ThemeMode;
  label: string;
  Icon: typeof Sun;
}> = [
  { value: 'auto', label: '跟随系统', Icon: Monitor },
  { value: 'light', label: '浅色', Icon: Sun },
  { value: 'dark', label: '深色', Icon: Moon },
];

export function SettingsContent({
  prefs,
  onPatch,
}: {
  prefs: Prefs;
  onPatch: (patch: Partial<Prefs>, msg?: string) => void;
}) {
  const [showKey, setShowKey] = useState(false);
  const [apiKeyDraft, setApiKeyDraft] = useState(prefs.ai.apiKey);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    setApiKeyDraft(prefs.ai.apiKey);
  }, [prefs.ai.apiKey]);

  const updateAi = (nextPartial: Partial<AiConfig>, msg = '已保存') => {
    const nextKey = nextPartial.apiKey !== undefined ? nextPartial.apiKey.trim() : prefs.ai.apiKey;
    const nextAi: AiConfig = {
      ...prefs.ai,
      ...nextPartial,
      apiKey: nextKey,
      enabled: nextKey.length > 0,
    };
    onPatch({ ai: nextAi }, msg);
  };

  const handleSaveKey = (fromUserAction = false) => {
    const trimmed = apiKeyDraft.trim();
    if (trimmed !== prefs.ai.apiKey) {
      if (fromUserAction && trimmed) {
        void requestDeepSeekPermission();
      }
      updateAi({ apiKey: trimmed }, trimmed ? 'API Key 已保存，AI 已启用' : '已清空 API Key，AI 已关闭');
      setTestResult(null);
    }
  };

  const handleTestAi = async () => {
    const trimmed = apiKeyDraft.trim();
    if (!trimmed) {
      setTestResult({ ok: false, text: '请先输入 API Key' });
      return;
    }

    setTesting(true);
    setTestResult(null);
    const granted = await requestDeepSeekPermission();
    if (!granted) {
      setTesting(false);
      setTestResult({ ok: false, text: '未授予模型接口访问权限' });
      return;
    }

    const aiCfg: AiConfig = { ...prefs.ai, apiKey: trimmed, enabled: true };
    if (trimmed !== prefs.ai.apiKey || !prefs.ai.enabled) {
      onPatch({ ai: aiCfg }, '已保存');
    }

    const res = await testDeepSeekConnection(aiCfg);
    setTesting(false);
    if (res.ok) {
      setTestResult({ ok: true, text: `连接成功 · ${res.latencyMs}ms` });
    } else {
      setTestResult({ ok: false, text: res.error });
    }
  };

  const version = getExtensionVersion();
  const aiActive = isAiReady(prefs.ai);

  return (
    <div className="flex-1 min-h-0 overflow-y-auto [scrollbar-width:thin] bg-subtle/35 dark:bg-background p-5 space-y-5">
      {/* 分组一：AI 服务 */}
      <section className="space-y-2">
        <div className="flex items-center justify-between gap-2">
          <h2 className="m-0 text-xs font-medium text-ink2">AI 服务</h2>
          <Badge variant={aiActive ? 'success' : 'muted'}>
            {aiActive && <Check className="w-3 h-3 stroke-[2.4]" />}
            {aiActive ? '已启用' : '未配置'}
          </Badge>
        </div>

        <div className="border border-line bg-surface divide-y divide-line">
          <div className="grid grid-cols-[136px_minmax(0,1fr)] max-sm:grid-cols-1 gap-3 px-4 py-3.5">
            <div className="space-y-0.5 pt-0.5">
              <div className="text-[13px] font-medium text-ink">API Key</div>
              <div className="text-xs text-ink3">仅存本机，清空即停用</div>
            </div>

            <div className="min-w-0 space-y-2">
              <div className="flex items-center gap-2">
                <div className="relative flex-1 min-w-0">
                  <Input
                    type={showKey ? 'text' : 'password'}
                    value={apiKeyDraft}
                    onChange={(e) => setApiKeyDraft(e.target.value)}
                    onBlur={() => handleSaveKey(false)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleSaveKey(true);
                    }}
                    placeholder="DeepSeek API Key（sk-...）"
                    autoComplete="off"
                    spellCheck={false}
                    className="h-8 font-mono text-xs pr-9"
                  />
                  <button
                    type="button"
                    aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
                    onClick={() => setShowKey((v) => !v)}
                    className="absolute right-1 top-1/2 -translate-y-1/2 inline-flex items-center justify-center w-7 h-7 text-ink3 hover:text-ink cursor-pointer"
                  >
                    {showKey ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  </button>
                </div>
                <Button
                  variant="outline"
                  disabled={testing}
                  onClick={handleTestAi}
                  className="h-8 shrink-0"
                >
                  {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  测试连接
                </Button>
              </div>

              {testResult && (
                <div>
                  <Badge
                    variant={testResult.ok ? 'success' : 'danger'}
                    className="h-auto py-1 leading-snug whitespace-normal break-words max-w-full"
                  >
                    {testResult.text}
                  </Badge>
                </div>
              )}
            </div>
          </div>

          <div className="grid grid-cols-[136px_minmax(0,1fr)] max-sm:grid-cols-1 gap-3 px-4 py-3.5 items-center">
            <div className="space-y-0.5">
              <div className="text-[13px] font-medium text-ink">对话模型</div>
              <div className="text-xs text-ink3">批量整理自动深度思考</div>
            </div>

            <div className="min-w-0 max-w-[260px]">
              <NativeSelect
                aria-label="AI 模型"
                value={prefs.ai.model}
                onChange={(e) => updateAi({ model: e.target.value })}
                className="h-8"
              >
                {DEEPSEEK_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
          </div>
        </div>
      </section>

      {/* 分组二：外观 */}
      <section className="space-y-2">
        <h2 className="m-0 text-xs font-medium text-ink2">外观</h2>

        <div className="border border-line bg-surface">
          <div className="grid grid-cols-[136px_minmax(0,1fr)] max-sm:grid-cols-1 gap-3 px-4 py-3.5 items-center">
            <div className="space-y-0.5">
              <div className="text-[13px] font-medium text-ink">界面主题</div>
              <div className="text-xs text-ink3">弹窗与设置同步生效</div>
            </div>

            <div
              role="radiogroup"
              aria-label="界面主题"
              className="inline-flex items-center w-fit p-[2px] bg-black/[0.06] dark:bg-white/[0.09] leading-none"
            >
              {THEME_OPTIONS.map(({ value, label, Icon }) => {
                const active = prefs.theme === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => onPatch({ theme: value }, `已切换为${label}主题`)}
                    className={cn(
                      'inline-flex items-center gap-1.5 h-[26px] px-3 text-[12.5px] cursor-pointer transition-[background-color,color,box-shadow] duration-120',
                      active
                        ? 'bg-surface text-ink font-medium shadow-[0_1px_2px_rgba(0,0,0,0.12),0_0.5px_1px_rgba(0,0,0,0.06)]'
                        : 'text-ink2 hover:text-ink',
                    )}
                  >
                    <Icon className={cn('w-3.5 h-3.5 shrink-0', active ? 'text-accent' : 'text-ink3')} />
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </section>

      {/* 分组三：关于与隐私 */}
      <section className="space-y-2">
        <h2 className="m-0 text-xs font-medium text-ink2">关于与隐私</h2>

        <div className="border border-line bg-surface divide-y divide-line">
          <div className="grid grid-cols-[136px_minmax(0,1fr)] max-sm:grid-cols-1 gap-3 px-4 py-3 items-baseline">
            <div className="text-[13px] font-medium text-ink">隐私保护</div>
            <p className="m-0 text-[13px] leading-relaxed text-ink2">
              默认离线运行，不读取浏览历史；仅在配置 API Key 后请求对应接口。
            </p>
          </div>

          {version && (
            <div className="grid grid-cols-[136px_minmax(0,1fr)] max-sm:grid-cols-1 gap-3 px-4 py-3 items-center">
              <div className="text-[13px] font-medium text-ink">当前版本</div>
              <div className="flex items-center gap-2 text-[13px] text-ink">
                <span className="font-mono font-semibold tracking-[-0.02em]">Puffin</span>
                <span className="px-1.5 py-0.5 border border-line bg-subtle font-mono text-xs text-ink2">
                  v{version}
                </span>
              </div>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}
