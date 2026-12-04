export type ThemeMode = 'auto' | 'light' | 'dark';

export interface AiConfig {
  enabled: boolean;
  apiKey: string;
  model: string;
}

export interface Prefs {
  rootId: string;
  theme: ThemeMode;
  lastFolderId: string;
  ai: AiConfig;
}

export interface BookmarkItem {
  id: string;
  title: string;
  url: string;
  host: string;
  group: string;
  dateAdded: number;
}

export interface FolderNode {
  id: string;
  title: string;
  parentId: string;
  depth: number;
  items: BookmarkItem[];
  children: FolderNode[];
  totalCount: number;
}

export interface FlatFolder {
  id: string;
  title: string;
  parentTitle?: string;
  pathLabel: string;
  depth: number;
  isRoot?: boolean;
  hasChildren?: boolean;
  items: chrome.bookmarks.BookmarkTreeNode[];
}

export interface UrlInfo {
  ok: boolean;
  raw: string;
  cleanUrl: string;
  trimHash: string;
  origin: string;
  host: string;
  port: string;
  base: string;
  sub: string;
  isIp: boolean;
  rawPathname: string;
  pathname: string;
  search: string;
  path: string;
}

export interface PageKind {
  kind: 'site' | 'content';
  label: string;
}

export interface SnapshotBookmark {
  title: string;
  url: string;
}

export interface SnapshotFolder {
  title: string;
  items: SnapshotBookmark[];
  children?: SnapshotFolder[];
}

export interface SnapshotData {
  version: number;
  root: string;
  exportedAt: string;
  loose: SnapshotBookmark[];
  folders: SnapshotFolder[];
}
