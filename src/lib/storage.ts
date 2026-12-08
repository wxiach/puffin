import type { AiConfig, Prefs, ThemeMode } from './types.ts';

export const BOOKMARK_ROOT_ID = '1';
export const ROOT_FOLDER_LABEL = '书签栏根目录';

export const READING_FOLDER_RE = /阅读|稍后|待看|文章|帖子|read\s*later|reading|inbox/i;
export const PROTECTED_READING_FOLDER_RE = /^(阅读清单|稍后阅读|Reading List)$/i;

export const DEFAULT_AI: AiConfig = {
  enabled: true,
  apiKey: '',
  model: 'deepseek-flash',
};

export const DEFAULTS: Prefs = {
  rootId: BOOKMARK_ROOT_ID,
  theme: 'auto',
  lastFolderId: '',
  ai: { ...DEFAULT_AI },
};

/** @deprecated 兼容过渡导出，UI 迁移完成后移除 */
export const hasExt = typeof chrome !== 'undefined' && Boolean(chrome.bookmarks);

export function hasBookmarksApi(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.bookmarks);
}

export function canFaviconUrl(): boolean {
  return typeof chrome !== 'undefined' && typeof chrome.runtime?.getURL === 'function';
}

export const systemDarkMq =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

export function subscribeSystemTheme(onChange: () => void): () => void {
  if (!systemDarkMq) return () => {};
  systemDarkMq.addEventListener('change', onChange);
  return () => systemDarkMq.removeEventListener('change', onChange);
}

export function resolveTheme(mode: ThemeMode | string): 'light' | 'dark' {
  if (mode === 'light' || mode === 'dark') return mode;
  return systemDarkMq?.matches ? 'dark' : 'light';
}

export function applyTheme(mode: ThemeMode | string): 'light' | 'dark' {
  const storedMode: ThemeMode = mode === 'light' || mode === 'dark' ? mode : 'auto';
  const next = resolveTheme(storedMode);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    if (root.dataset.theme !== next) {
      root.classList.add('theme-switching');
      root.dataset.theme = next;
      void root.offsetHeight;
      root.classList.remove('theme-switching');
    }
  }
  try {
    // 存储原始模式而非解析后的深浅色，避免系统主题切换后首帧闪旧缓存
    localStorage.setItem('nav_theme', storedMode);
  } catch {
    // 忽略受限环境
  }
  return next;
}

export function normalizePrefs(raw: Partial<Prefs> | undefined): Prefs {
  const aiRaw = (raw?.ai && typeof raw.ai === 'object' ? raw.ai : {}) as Partial<AiConfig>;
  const apiKey = typeof aiRaw.apiKey === 'string' ? aiRaw.apiKey.trim() : '';
  const rawModel = typeof aiRaw.model === 'string' ? aiRaw.model.trim() : '';
  return {
    rootId: typeof raw?.rootId === 'string' && raw.rootId ? raw.rootId : BOOKMARK_ROOT_ID,
    theme: (raw?.theme === 'light' || raw?.theme === 'dark' ? raw.theme : 'auto') as ThemeMode,
    lastFolderId: typeof raw?.lastFolderId === 'string' ? raw.lastFolderId : '',
    ai: {
      enabled: aiRaw.enabled !== false,
      apiKey,
      // 迁移旧版默认 deepseek-chat 到当前默认模型
      model: rawModel && rawModel !== 'deepseek-chat' ? rawModel : DEFAULT_AI.model,
    },
  };
}

export async function loadPrefs(): Promise<Prefs> {
  if (!hasBookmarksApi() || !chrome.storage?.local) return normalizePrefs({});
  try {
    const stored = (await chrome.storage.local.get(DEFAULTS)) as Partial<Prefs>;
    return normalizePrefs(stored);
  } catch {
    return normalizePrefs({});
  }
}

export async function savePrefs(patch: Partial<Prefs>): Promise<void> {
  if (!hasBookmarksApi() || !chrome.storage?.local) return;
  try {
    await chrome.storage.local.set(patch);
  } catch {
    // 忽略受限环境
  }
}

export function getExtensionVersion(): string {
  try {
    const m = typeof chrome !== 'undefined' && chrome.runtime?.getManifest ? chrome.runtime.getManifest() : null;
    return m?.version ? `v${m.version}` : '';
  } catch {
    return '';
  }
}
