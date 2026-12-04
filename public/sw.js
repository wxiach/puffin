'use strict';

/* 工具栏图标点击已由 action.default_popup（popup.html）承接，此处仅保留轻量安装钩子。 */
chrome.runtime.onInstalled.addListener(() => {
  /* 静默安装，用户点击工具栏图标即可收藏或打开智能整理工作台 */
});
