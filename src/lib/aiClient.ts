import type { AiConfig } from './types.ts';

export const DEEPSEEK_ORIGIN = 'https://api.deepseek.com/*';
export const DEEPSEEK_ENDPOINT = 'https://api.deepseek.com/chat/completions';

export const DEEPSEEK_MODELS = [
  { id: 'deepseek-flash', label: 'deepseek-flash（V4.1 Flash · 推荐）' },
  { id: 'deepseek-v4-pro', label: 'deepseek-v4-pro（V4 Pro）' },
] as const;

export interface ChatMessage {
  role: 'system' | 'user';
  content: string;
}

interface DeepSeekResponse {
  choices?: Array<{
    message?: {
      content?: string;
    };
  }>;
  error?: {
    message?: string;
  };
}

export async function hasDeepSeekPermission(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.permissions?.contains) return true;
  try {
    return await chrome.permissions.contains({ origins: [DEEPSEEK_ORIGIN] });
  } catch {
    return false;
  }
}

export async function requestDeepSeekPermission(): Promise<boolean> {
  if (typeof chrome === 'undefined' || !chrome.permissions?.request) return true;
  try {
    const already = await hasDeepSeekPermission();
    if (already) return true;
    return await chrome.permissions.request({ origins: [DEEPSEEK_ORIGIN] });
  } catch {
    return false;
  }
}

export function isAiReady(ai: AiConfig | undefined): boolean {
  return Boolean(ai && ai.apiKey.trim().length > 0);
}

export function toCleanId(val: unknown): string {
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  return '';
}

export function parseJsonLoose<T>(raw: string): T | null {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced && fenced[1] ? fenced[1].trim() : trimmed;
  try {
    return JSON.parse(candidate) as T;
  } catch {
    const objStart = candidate.indexOf('{');
    const objEnd = candidate.lastIndexOf('}');
    if (objStart >= 0 && objEnd > objStart) {
      try {
        return JSON.parse(candidate.slice(objStart, objEnd + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

export async function callDeepSeekJson<T>(
  ai: AiConfig,
  messages: ChatMessage[],
  opts: { maxTokens?: number; timeoutMs?: number; thinking?: boolean; signal?: AbortSignal } = {},
): Promise<{ data: T; latencyMs: number }> {
  const apiKey = ai.apiKey.trim();
  if (!apiKey) throw new Error('未填写 DeepSeek API Key');

  // 发请求前强制校验 optional_host_permissions，避免绕过授权访问外部接口
  const permitted = await hasDeepSeekPermission();
  if (!permitted) throw new Error('未授予 DeepSeek 接口访问权限，请在设置中允许后重试');

  const enableThinking = Boolean(opts.thinking);
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? (enableThinking ? 120_000 : 8000);
  const timer = setTimeout(() => controller.abort(new Error('timeout')), timeoutMs);

  const onExternalAbort = () => controller.abort(opts.signal?.reason);
  if (opts.signal) {
    if (opts.signal.aborted) {
      clearTimeout(timer);
      throw new DOMException('Aborted', 'AbortError');
    }
    opts.signal.addEventListener('abort', onExternalAbort, { once: true });
  }

  const model = ai.model || 'deepseek-flash';
  const supportsThinkingToggle = model === 'deepseek-flash' || model === 'deepseek-v4-pro';
  const payload: Record<string, unknown> = {
    model,
    max_tokens: opts.maxTokens ?? (enableThinking ? 16384 : 200),
    response_format: { type: 'json_object' },
    messages,
  };
  if (supportsThinkingToggle) {
    payload.thinking = { type: enableThinking ? 'enabled' : 'disabled' };
  }
  // 思考模式下 DeepSeek 忽略 temperature，仅在非思考模式传递
  if (!enableThinking) {
    payload.temperature = 0.1;
  }

  const started = performance.now();
  try {
    const res = await fetch(DEEPSEEK_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const latencyMs = Math.round(performance.now() - started);
    if (!res.ok) {
      let msg = `HTTP ${res.status}`;
      try {
        const errBody = (await res.json()) as DeepSeekResponse;
        if (errBody?.error?.message) msg = errBody.error.message;
      } catch {
        // 忽略非 JSON 错误体
      }
      if (res.status === 401) throw new Error('API Key 无效或已失效');
      if (res.status === 402) throw new Error('DeepSeek 账户余额不足');
      if (res.status === 429) throw new Error('请求过于频繁，请稍后重试');
      throw new Error(msg);
    }

    const body = (await res.json()) as DeepSeekResponse;
    const content = body.choices?.[0]?.message?.content || '';
    const parsed = parseJsonLoose<T>(content);
    if (!parsed) throw new Error('模型返回格式无法解析');
    return { data: parsed, latencyMs };
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    if (controller.signal.aborted) {
      if (opts.signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      throw new Error('请求超时，请检查网络');
    }
    throw err instanceof Error ? err : new Error('网络请求失败');
  } finally {
    clearTimeout(timer);
    if (opts.signal) opts.signal.removeEventListener('abort', onExternalAbort);
  }
}

export async function testDeepSeekConnection(
  ai: AiConfig,
): Promise<{ ok: true; latencyMs: number } | { ok: false; error: string }> {
  try {
    const { latencyMs } = await callDeepSeekJson<{ ok?: boolean }>(
      ai,
      [
        { role: 'system', content: 'Return strictly valid JSON: {"ok":true}' },
        { role: 'user', content: 'ping' },
      ],
      { maxTokens: 16, timeoutMs: 8000 },
    );
    return { ok: true, latencyMs };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : '连接失败' };
  }
}
