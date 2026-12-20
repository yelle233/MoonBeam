import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type {
  AppSettingsUpdate,
  BanduApi,
  ComicCacheProgressEvent,
  CreateNoteInput,
  DocChunkInput,
  DocumentRecord,
  DocSite,
  SiteImportActivity,
  LlmStreamEvent,
  LlmStreamRequest,
  MarketplacePluginEntry,
  PageRegionRect,
  PluginAiRequestOptions,
  PluginAiStreamEvent,
  PluginHttpFetchInit,
  ReleaseAssetInfo,
  ShelfOwner,
  TutorRequest,
  UpdateDownloadState,
  UpdateNoteInput,
  DataDirChangeMode,
  DataDirChangeOptions,
  ComicImportUrlOptions,
  CustomComicSourceInput,
  OpdsLibraryInput,
  SuwayomiServerInput
} from '../shared/types'

const api: BanduApi = {
  onSiteProgress: (callback) => {
    const handler = (_event: Electron.IpcRendererEvent, site: DocSite) => callback(site)
    ipcRenderer.on('site:progress', handler)
    return () => { ipcRenderer.removeListener('site:progress', handler) }
  },
  listDocSites: () => ipcRenderer.invoke('site:list'),
  listSitePages: (id) => ipcRenderer.invoke('site:pages', id),
  resyncSite: (id) => ipcRenderer.invoke('site:resync', id),
  getSiteDeleteSummary: (id) => ipcRenderer.invoke('site:delete-summary', id),
  deleteSite: (id) => ipcRenderer.invoke('site:delete', id),
  cancelSiteSync: (id) => ipcRenderer.invoke('site:cancel', id),
  listSiteNavTrail: (id, docId, fragment) => ipcRenderer.invoke('site:nav-trail', id, docId, fragment),
  listSiteNavChildren: (id, parent) => ipcRenderer.invoke('site:nav-children', id, parent),
  getSiteNeighbors: id => ipcRenderer.invoke('site:neighbors', id),
  searchSiteChunks: (siteId, query, limit) => ipcRenderer.invoke('site:search', siteId, query, limit),
  getSiteTocSummary: (siteId, query) => ipcRenderer.invoke('site:toc-summary', siteId, query),
  cancelSiteImport: id => ipcRenderer.invoke('site:cancel-import', id),
  cacheSiteAssets: id => ipcRenderer.invoke('site:cache-assets', id),
  cancelSiteAssetCache: id => ipcRenderer.invoke('site:cancel-cache', id),
  importSiteUrl: async (url, id, onActivity) => {
    const handler = (_event: Electron.IpcRendererEvent, requestId: string, activity: SiteImportActivity) => {
      if (requestId === id) onActivity(activity)
    }
    ipcRenderer.on('site:import-activity', handler)
    try { return await ipcRenderer.invoke('site:import-url', url, id) }
    finally { ipcRenderer.removeListener('site:import-activity', handler) }
  },
  getDocument: (id) => ipcRenderer.invoke('doc:get', id),
  // Documents
  listDocuments: () => ipcRenderer.invoke('doc:list'),
  listShelfGroups: () => ipcRenderer.invoke('shelf-group:list'),
  createShelfGroup: (name: string) => ipcRenderer.invoke('shelf-group:create', name),
  renameShelfGroup: (groupId: string, name: string) => ipcRenderer.invoke('shelf-group:rename', groupId, name),
  deleteShelfGroup: (groupId: string) => ipcRenderer.invoke('shelf-group:delete', groupId),
  reorderShelfGroups: (groupIds: string[]) => ipcRenderer.invoke('shelf-group:reorder', groupIds),
  setItemShelfGroups: (itemId: string, groupIds: string[], owner?: ShelfOwner) =>
    ipcRenderer.invoke('shelf-group:set-item-groups', itemId, groupIds, owner),
  readShelfGroupCover: (groupId: string, coverId: string) => ipcRenderer.invoke('shelf-group:read-cover', groupId, coverId),
  chooseShelfGroupCover: (groupId: string) => ipcRenderer.invoke('shelf-group:choose-cover', groupId),
  resetShelfGroupCover: (groupId: string) => ipcRenderer.invoke('shelf-group:reset-cover', groupId),
  openFileDialog: () => ipcRenderer.invoke('doc:open-dialog'),
  importComicFolder: () => ipcRenderer.invoke('doc:import-comic-folder'),
  importPaths: (paths: string[]) => ipcRenderer.invoke('doc:import-paths', paths),
  importSampleDocument: () => ipcRenderer.invoke('doc:import-sample'),
  readDocumentBytes: (docId: string) => ipcRenderer.invoke('doc:read-file', docId),
  readComicManifest: (docId: string) => ipcRenderer.invoke('doc:read-comic-manifest', docId),
  listComicSources: () => ipcRenderer.invoke('comic:list-sources'),
  getComicSourceAuthMeta: (sourceId: string) => ipcRenderer.invoke('comic:get-auth-meta', sourceId),
  saveComicSourceAuth: (sourceId: string, values: Record<string, string>) =>
    ipcRenderer.invoke('comic:save-auth', sourceId, values),
  importComicUrl: (url: string, sourceId?: string, options?: ComicImportUrlOptions) =>
    ipcRenderer.invoke('comic:import-url', url, sourceId, options),
  listOpdsLibraries: () => ipcRenderer.invoke('opds:list-libraries'),
  saveOpdsLibrary: (input: OpdsLibraryInput) => ipcRenderer.invoke('opds:save-library', input),
  deleteOpdsLibrary: (libraryId: string) => ipcRenderer.invoke('opds:delete-library', libraryId),
  browseOpdsCatalog: (libraryId: string, feedUrl?: string) =>
    ipcRenderer.invoke('opds:browse-catalog', libraryId, feedUrl),
  fetchOpdsThumbnail: (libraryId: string, thumbnailUrl: string) =>
    ipcRenderer.invoke('opds:fetch-thumbnail', libraryId, thumbnailUrl),
  listSuwayomiServers: () => ipcRenderer.invoke('suwayomi:list-servers'),
  saveSuwayomiServer: (input: SuwayomiServerInput) => ipcRenderer.invoke('suwayomi:save-server', input),
  deleteSuwayomiServer: (serverId: string) => ipcRenderer.invoke('suwayomi:delete-server', serverId),
  testSuwayomiServer: (input: SuwayomiServerInput) => ipcRenderer.invoke('suwayomi:test-server', input),
  listSuwayomiServerSources: (serverId: string, forceRefresh?: boolean) => ipcRenderer.invoke('suwayomi:list-sources', serverId, forceRefresh),
  browseSuwayomiServer: (serverId: string, sourceId: string, tabId: 'popular' | 'latest', page?: number) =>
    ipcRenderer.invoke('suwayomi:browse', serverId, sourceId, tabId, page),
  searchSuwayomiServer: (serverId: string, query: string, sourceId?: string | null, page?: number) =>
    ipcRenderer.invoke('suwayomi:search', serverId, query, sourceId, page),
  fetchSuwayomiThumbnail: (serverId: string, imageUrl: string) =>
    ipcRenderer.invoke('suwayomi:fetch-thumbnail', serverId, imageUrl),
  listCustomComicSources: () => ipcRenderer.invoke('comic:list-custom-sources'),
  saveCustomComicSource: (input: CustomComicSourceInput) =>
    ipcRenderer.invoke('comic:save-custom-source', input),
  toggleCustomComicSource: (sourceId: string, enabled: boolean) =>
    ipcRenderer.invoke('comic:toggle-custom-source', sourceId, enabled),
  deleteCustomComicSource: (sourceId: string) =>
    ipcRenderer.invoke('comic:delete-custom-source', sourceId),
  importCustomComicSourcesFromUrl: (url: string) =>
    ipcRenderer.invoke('comic:import-custom-sources-url', url),
  importCustomComicSourcesFromJson: (rawText: string) =>
    ipcRenderer.invoke('comic:import-custom-sources-json', rawText),
  browseComicSource: (sourceId: string, tabId: string, page?: number) =>
    ipcRenderer.invoke('comic:browse-source', sourceId, tabId, page),
  searchComicSources: (query: string, sourceId?: string | null, page?: number) =>
    ipcRenderer.invoke('comic:search-sources', query, sourceId, page),
  previewComicSeries: (url: string, sourceId?: string, options?: { authScopeId?: string }) =>
    ipcRenderer.invoke('comic:preview-series', url, sourceId, options),
  fetchComicSourceThumbnail: (sourceId: string, imageUrl: string) =>
    ipcRenderer.invoke('comic:fetch-source-thumbnail', sourceId, imageUrl),
  syncComicSource: (docId: string) => ipcRenderer.invoke('comic:sync', docId),
  ensureComicChapterPages: (docId: string, chapterId: string) =>
    ipcRenderer.invoke('comic:ensure-chapter-pages', docId, chapterId),
  downloadComicChapters: (docId: string, chapterIds?: string[]) =>
    ipcRenderer.invoke('comic:download-chapters', docId, chapterIds),
  cancelComicDownload: (docId: string) => ipcRenderer.invoke('comic:cancel-download', docId),
  clearComicCache: (docId: string) => ipcRenderer.invoke('comic:clear-cache', docId),
  getComicCacheStats: (docId: string) => ipcRenderer.invoke('comic:cache-stats', docId),
  onComicCacheProgress: (callback: (event: ComicCacheProgressEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: ComicCacheProgressEvent): void => {
      callback(payload)
    }
    ipcRenderer.on('comic:cache-progress', handler)
    return () => {
      ipcRenderer.removeListener('comic:cache-progress', handler)
    }
  },
  readDocumentCover: (docId, coverId, owner) => ipcRenderer.invoke('doc:read-cover', docId, coverId, owner),
  chooseDocumentCover: (docId, owner) => ipcRenderer.invoke('doc:choose-cover', docId, owner),
  resetDocumentCover: (docId, owner) => ipcRenderer.invoke('doc:reset-cover', docId, owner),
  setDocumentFavorite: (docId, isFavorite, owner) => ipcRenderer.invoke('doc:set-favorite', docId, isFavorite, owner),
  renameDocument: (docId, title, owner) => ipcRenderer.invoke('doc:rename', docId, title, owner),
  markDocumentOpened: (docId) => ipcRenderer.invoke('doc:mark-opened', docId),
  recordReadingInterval: (docId, start, end) =>
    ipcRenderer.invoke('reading:record-interval', docId, start, end),
  listReadingDays: (month) => ipcRenderer.invoke('reading:list-days', month),
  getDocChunks: (docId: string) => ipcRenderer.invoke('doc:get-chunks', docId),
  saveDocChunks: (docId: string, chunks: DocChunkInput[]) =>
    ipcRenderer.invoke('doc:save-chunks', docId, chunks),
  getPdfIndexNextPage: (docId) => ipcRenderer.invoke('doc:pdf-index-next-page', docId),
  appendPdfIndexBatch: (docId, firstPage, pages, totalPages) =>
    ipcRenderer.invoke('doc:pdf-index-append', docId, firstPage, pages, totalPages),
  getPdfOutlineContext: (docId) => ipcRenderer.invoke('doc:pdf-outline-context', docId),
  searchDocChunks: (docId: string, query: string, limit?: number) =>
    ipcRenderer.invoke('doc:search-chunks', docId, query, limit),
  updateScrollPos: (docId, scrollPos, pdfPage, readingPercent) =>
    ipcRenderer.invoke('doc:update-scroll', docId, scrollPos, pdfPage, readingPercent),
  updateOutline: (docId: string, outlineMd: string) =>
    ipcRenderer.invoke('doc:update-outline', docId, outlineMd),
  deleteDocument: (docId: string) => ipcRenderer.invoke('doc:delete', docId),

  // Captures
  saveCapture: (dataUrl: string) => ipcRenderer.invoke('capture:save', dataUrl),
  capturePageRegion: (rect: PageRegionRect) => ipcRenderer.invoke('capture:page-region', rect),

  // Notes
  listNotes: (docId: string) => ipcRenderer.invoke('note:list', docId),
  createNote: (input: CreateNoteInput) => ipcRenderer.invoke('note:create', input),
  updateNote: (input: UpdateNoteInput) => ipcRenderer.invoke('note:update', input),
  deleteNote: (noteId: string) => ipcRenderer.invoke('note:delete', noteId),
  exportNotes: (docId: string) => ipcRenderer.invoke('note:export', docId),

  // Chat
  listChatSessions: (id, owner) => ipcRenderer.invoke('chat:sessions', id, owner),
  createChatSession: (id, owner) => ipcRenderer.invoke('chat:create', id, owner),
  setChatSessionArchived: (sessionId, archived) => ipcRenderer.invoke('chat:archive', sessionId, archived),
  deleteChatSession: (sessionId) => ipcRenderer.invoke('chat:delete', sessionId),
  listChatMessages: (sessionId) => ipcRenderer.invoke('chat:list', sessionId),
  startTutorChat: (req: TutorRequest) => ipcRenderer.invoke('chat:start', req),

  // Settings & System
  platform: process.platform,
  getSettings: () => ipcRenderer.invoke('settings:get'),
  saveSettings: (patch: AppSettingsUpdate) => ipcRenderer.invoke('settings:save', patch),
  testLlmConnection: (override?: AppSettingsUpdate) =>
    ipcRenderer.invoke('settings:test-llm', override),
  fetchLlmModels: (override?: AppSettingsUpdate) =>
    ipcRenderer.invoke('settings:fetch-llm-models', override),
  getDataDir: () => ipcRenderer.invoke('settings:get-data-dir'),
  openDataDir: () => ipcRenderer.invoke('settings:open-data-dir'),
  getDataDirInfo: () => ipcRenderer.invoke('settings:get-data-dir-info'),
  chooseDataDir: () => ipcRenderer.invoke('settings:choose-data-dir'),
  inspectDataDirTarget: (targetDir: string) => ipcRenderer.invoke('settings:inspect-data-dir', targetDir),
  changeDataDir: (options: DataDirChangeOptions) => ipcRenderer.invoke('settings:change-data-dir', options),
  resetDataDir: (options?: { mode?: DataDirChangeMode; cleanupOldData?: boolean; backupExisting?: boolean }) =>
    ipcRenderer.invoke('settings:reset-data-dir', options),
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),
  checkForUpdates: (force?: boolean) => ipcRenderer.invoke('app:check-updates', force),
  getUpdateDownloadState: () => ipcRenderer.invoke('app:get-update-state'),
  downloadUpdate: (asset: ReleaseAssetInfo, version?: string) =>
    ipcRenderer.invoke('app:download-update', asset, version),
  cancelUpdateDownload: () => ipcRenderer.invoke('app:cancel-update-download'),
  installDownloadedUpdate: () => ipcRenderer.invoke('app:install-update'),
  onUpdateStateChanged: (callback: (state: UpdateDownloadState) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, state: UpdateDownloadState): void => {
      callback(state)
    }
    ipcRenderer.on('app:update-state', handler)
    return () => {
      ipcRenderer.removeListener('app:update-state', handler)
    }
  },
  getContributors: () => ipcRenderer.invoke('app:get-contributors'),
  openExternal: (url: string) => ipcRenderer.invoke('shell:open-external', url),
  toggleFullscreen: () => ipcRenderer.invoke('window:toggle-fullscreen'),
  minimizeWindow: () => ipcRenderer.invoke('window:minimize'),
  toggleMaximizeWindow: () => ipcRenderer.invoke('window:toggle-maximize'),
  closeWindow: () => ipcRenderer.invoke('window:close'),
  isWindowMaximized: () => ipcRenderer.invoke('window:is-maximized'),
  getPathForFile: (file: File) => webUtils.getPathForFile(file),

  // Plugins
  listPlugins: () => ipcRenderer.invoke('plugin:list'),
  readPluginBundle: (pluginId: string) => ipcRenderer.invoke('plugin:read-bundle', pluginId),
  readPluginCover: (pluginId, marketplace) => ipcRenderer.invoke('plugin:read-cover', pluginId, marketplace),
  fetchPluginMarketplace: () => ipcRenderer.invoke('plugin:marketplace-index'),
  installMarketplacePlugin: (entry: MarketplacePluginEntry) =>
    ipcRenderer.invoke('plugin:install-marketplace', entry),
  installGithubPlugin: (repoInput: string) =>
    ipcRenderer.invoke('plugin:install-github', repoInput),
  installLocalPluginDialog: () => ipcRenderer.invoke('plugin:install-local-dialog'),
  setPluginEnabled: (pluginId: string, enabled: boolean) =>
    ipcRenderer.invoke('plugin:set-enabled', pluginId, enabled),
  uninstallPlugin: (pluginId: string) => ipcRenderer.invoke('plugin:uninstall', pluginId),
  checkPluginUpdates: (pluginId?: string) => ipcRenderer.invoke('plugin:check-updates', pluginId),
  updatePlugin: (pluginId: string) => ipcRenderer.invoke('plugin:update', pluginId),
  getPluginConfig: (pluginId: string) => ipcRenderer.invoke('plugin:get-config', pluginId),
  savePluginConfig: (pluginId: string, data: Record<string, unknown>) =>
    ipcRenderer.invoke('plugin:save-config', pluginId, data),
  pluginHttpFetch: (pluginId: string, url: string, init?: PluginHttpFetchInit) =>
    ipcRenderer.invoke('plugin:http-fetch', pluginId, url, init),
  pluginAiComplete: (pluginId: string, prompt: string, options?: PluginAiRequestOptions) =>
    ipcRenderer.invoke('plugin:ai-complete', pluginId, prompt, options),
  startPluginAiStream: (
    pluginId: string,
    requestId: string,
    prompt: string,
    options?: PluginAiRequestOptions
  ) => ipcRenderer.invoke('plugin:ai-stream-start', pluginId, requestId, prompt, options),
  abortPluginAiStream: (requestId: string) =>
    ipcRenderer.invoke('plugin:ai-stream-abort', requestId),
  onPluginAiStreamEvent: (callback: (ev: PluginAiStreamEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: PluginAiStreamEvent): void => {
      callback(payload)
    }
    ipcRenderer.on('plugin:ai-stream-event', handler)
    return () => {
      ipcRenderer.removeListener('plugin:ai-stream-event', handler)
    }
  },

  // LLM Streaming
  startLlmStream: (req: LlmStreamRequest) => ipcRenderer.invoke('llm:stream-start', req),
  abortLlmStream: (requestId: string) => ipcRenderer.invoke('llm:stream-abort', requestId),
  onLlmEvent: (callback: (ev: LlmStreamEvent) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: LlmStreamEvent): void => {
      callback(payload)
    }
    ipcRenderer.on('llm:stream-event', handler)
    return () => {
      ipcRenderer.removeListener('llm:stream-event', handler)
    }
  },

  // App Events
  notifyRendererReady: () => ipcRenderer.invoke('app:renderer-ready'),
  onOpenDocumentFromOS: (callback: (doc: DocumentRecord) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, doc: DocumentRecord): void => {
      callback(doc)
    }
    ipcRenderer.on('app:open-document', handler)
    return () => {
      ipcRenderer.removeListener('app:open-document', handler)
    }
  },
  onFullscreenChanged: (callback: (isFullscreen: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, flag: boolean): void => {
      callback(flag)
    }
    ipcRenderer.on('window:fullscreen-changed', handler)
    return () => {
      ipcRenderer.removeListener('window:fullscreen-changed', handler)
    }
  },
  onMaximizeChanged: (callback: (isMaximized: boolean) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, flag: boolean): void => {
      callback(flag)
    }
    ipcRenderer.on('window:maximize-changed', handler)
    return () => {
      ipcRenderer.removeListener('window:maximize-changed', handler)
    }
  },
  onTriggerImport: (callback: () => void) => {
    const handler = (): void => {
      callback()
    }
    ipcRenderer.on('app:trigger-import', handler)
    return () => {
      ipcRenderer.removeListener('app:trigger-import', handler)
    }
  },
  onOpenSettings: (callback: () => void) => {
    const handler = (): void => {
      callback()
    }
    ipcRenderer.on('app:open-settings', handler)
    return () => {
      ipcRenderer.removeListener('app:open-settings', handler)
    }
  }
}

contextBridge.exposeInMainWorld('api', api)
