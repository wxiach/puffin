import { useEffect, useState } from 'react';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/select';
import { DEEPSEEK_MODELS, requestDeepSeekPermission, testDeepSeekConnection } from '@/lib/ai';
import { getExtensionVersion } from '@/lib/storage';
import type { AiConfig, Prefs } from '@/lib/types';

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
  const rowCls = 'grid grid-cols-[84px_minmax(0,1fr)] max-sm:grid-cols-1 gap-3 py-2.5';
  const labelCls = 'pt-1.5 max-sm:pt-0 text-[12.5px] font-medium text-ink2';
  const labelTextCls = 'pt-0.5 max-sm:pt-0 text-[12.5px] font-medium text-ink2';

  return (
    <div className="flex-1 min-h-0 overflow-y-auto [scrollbar-width:thin] bg-surface">
      <div className="divide-y divide-line">
        <div className="px-5 py-3">
          <section className={rowCls}>
            <div className={labelCls}>API Key</div>
            <div className="min-w-0 max-w-[420px]">
              <div className="flex items-center gap-1.5">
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
                    className="font-mono text-xs pr-9"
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
                <Button variant="outline" size="default" disabled={testing} onClick={handleTestAi}>
                  {testing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  测试连接
                </Button>
              </div>
              {testResult && (
                <div className="mt-2">
                  <Badge
                    variant={testResult.ok ? 'success' : 'danger'}
                    className="h-auto py-1 leading-snug whitespace-normal break-words max-w-full"
                  >
                    {testResult.text}
                  </Badge>
                </div>
              )}
              <p className="mt-2 text-xs leading-relaxed text-ink3">
                填写后自动启用 AI，清空即关闭；仅存于本机。
              </p>
            </div>
          </section>

          <section className={rowCls}>
            <div className={labelCls}>模型</div>
            <div className="min-w-0 max-w-[340px]">
              <NativeSelect
                aria-label="AI 模型"
                value={prefs.ai.model}
                onChange={(e) => updateAi({ model: e.target.value })}
              >
                {DEEPSEEK_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </NativeSelect>
            </div>
          </section>
        </div>

        <div className="px-5 py-3">
          <section className={rowCls}>
            <div className={labelTextCls}>隐私</div>
            <p className="m-0 text-[12.5px] leading-relaxed text-ink2">
              默认离线运行，不读浏览历史；仅启用 AI 时请求对应接口。
            </p>
          </section>

          {version && (
            <section className={rowCls}>
              <div className={labelTextCls}>版本</div>
              <div className="min-w-0 flex items-center gap-2 text-[13px] text-ink">
                <span>NeatTab</span>
                <span className="font-mono text-ink2">{version}</span>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}
