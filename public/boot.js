'use strict';

// 首帧同步恢复主题缓存，避免 React 挂载前出现白屏闪动
(() => {
  try {
    const root = document.documentElement;
    const t = localStorage.getItem('nav_theme');
    if (t === 'light' || t === 'dark') {
      root.dataset.theme = t;
    } else if (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) {
      root.dataset.theme = 'dark';
    } else {
      root.dataset.theme = 'light';
    }
    // 清理旧版本遗留的自定义字体缓存，确保统一使用默认系统字体栈
    localStorage.removeItem('nav_font');
  } catch {
    /* 受限环境忽略 */
  }
})();
