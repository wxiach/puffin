import type { AiConfig, Prefs, ThemeMode } from './types.ts';

export const hasExt = typeof chrome !== 'undefined' && !!chrome.bookmarks;

export const canFavicon =
  typeof chrome !== 'undefined' && !!chrome.runtime && typeof chrome.runtime.getURL === 'function';

export const READING_FOLDER_RE = /阅读|稍后|待看|文章|帖子|read\s*later|reading|inbox/i;

export const DEFAULT_AI: AiConfig = {
  enabled: false,
  apiKey: '',
  model: 'deepseek-flash',
};

export const DEFAULTS: Prefs = {
  rootId: '1',
  theme: 'auto',
  lastFolderId: '',
  ai: { ...DEFAULT_AI },
};

export const systemDarkMq =
  typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null;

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
    // 存储用户设置的原始模式，避免「跟随系统」在切换系统深浅色后首帧闪旧缓存
    localStorage.setItem('nav_theme', storedMode);
  } catch {
    /* 忽略受限环境 */
  }
  return next;
}

export function normalizePrefs(raw: Partial<Prefs> | undefined): Prefs {
  const aiRaw = (raw?.ai && typeof raw.ai === 'object' ? raw.ai : {}) as Partial<AiConfig>;
  const apiKey = typeof aiRaw.apiKey === 'string' ? aiRaw.apiKey.trim() : '';
  return {
    rootId: DEFAULTS.rootId,
    theme: (raw?.theme === 'light' || raw?.theme === 'dark' ? raw.theme : 'auto') as ThemeMode,
    lastFolderId: typeof raw?.lastFolderId === 'string' ? raw.lastFolderId : '',
    ai: {
      enabled: apiKey.length > 0,
      apiKey,
      model:
        typeof aiRaw.model === 'string' && aiRaw.model.trim() && aiRaw.model.trim() !== 'deepseek-chat'
          ? aiRaw.model.trim()
          : DEFAULT_AI.model,
    },
  };
}

export async function loadPrefs(): Promise<Prefs> {
  if (!hasExt || !chrome.storage?.local) return normalizePrefs({});
  try {
    const stored = (await chrome.storage.local.get(DEFAULTS)) as Partial<Prefs>;
    return normalizePrefs(stored);
  } catch {
    return normalizePrefs({});
  }
}

export async function savePrefs(patch: Partial<Prefs>): Promise<void> {
  if (!hasExt || !chrome.storage?.local) return;
  try {
    await chrome.storage.local.set(patch);
  } catch {
    /* 忽略 */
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
