import type { PaperBgPreset } from './appearance'
import type { ContributorInfo } from './contributors'
import type { CustomPrompts } from './defaultPrompts'
import type { HighlightColor, NoteMarkStyle } from './highlightColors'
import type {
  ComicSourceAuthField,
  ComicSourceProfile,
  InstalledPluginRecord,
  MarketplacePluginEntry,
  PluginBundle,
  PluginManifest,
  PluginPermission,
  PluginUpdateCheckItem,
  PluginUpdateCheckResponse,
  PluginUpdateStatus
} from './plugins'

export type {
  ComicSourceAuthField,
  ComicSourceProfile,
  ContributorInfo,
  CustomPrompts,
  HighlightColor,
  InstalledPluginRecord,
  MarketplacePluginEntry,
  NoteMarkStyle,
  PaperBgPreset,
  PluginBundle,
  PluginManifest,
  PluginPermission,
  PluginUpdateCheckItem,
  PluginUpdateCheckResponse,
  PluginUpdateStatus
}

export type DocFormat = 'pdf' | 'md' | 'docx' | 'txt' | 'epub' | 'html' | 'comic'

export type AppPlatform = 'darwin' | 'win32' | 'linux' | (string & {})

export type CloseBehavior = 'tray' | 'quit'

export type PdfLayoutMode = 'scroll' | 'paged'

export type SearchProvider =
  | 'duckduckgo'
  | 'baidu'
  | 'custom-ai'
  | 'tavily'
  | 'serper'
  | 'bocha'
  | 'searxng'

export interface CustomModelPreset {
  id: string
  label: string
  baseUrl: string
  model: string
  fastModel: string
}

export interface ModelProviderProfile {
  id: string
  label: string
  baseUrl: string
  model: string
  fastModel: string
  visionModel?: string
  hasApiKey: boolean
  apiKeyPreview: string
  builtin?: boolean
}

export interface ModelProviderProfileUpdate {
  id: string
  label: string
  baseUrl: string
  model: string
  fastModel: string
  visionModel?: string
  apiKey?: string
  clearApiKey?: boolean
  builtin?: boolean
}

export interface PageRegionRect {
  x: number
  y: number
  width: number
  height: number
}

export interface PageCaptureResult {
  imagePath: string
  dataUrl: string
}

export type DocumentAnchor =
  | {
      kind: 'flow'
      headingId?: string
      blockIndex: number
      startOffset: number
      endOffset: number
      endBlockIndex?: number
      endBlockOffset?: number
      quote: string
      prefix?: string
      suffix?: string
      imagePath?: string
    }
  | {
      kind: 'pdf'
      pageNumber: number
      rects: Array<{ x: number; y: number; w: number; h: number }>
      quote?: string
      imagePath?: string
    }
  | {
      kind: 'comic'
      pageNumber: number
      chapterId?: string
      rects: Array<{ x: number; y: number; w: number; h: number }>
      quote?: string
      imagePath?: string
    }

export const COMIC_ARCHIVE_VERSION = 1

export type ComicSourceKind = 'cbz' | 'folder' | 'site'

export type ComicPageLocator =
  | {
      kind: 'zip'
      entryName: string
      localOffset: number
      compressedSize: number
      uncompressedSize: number
      method: 0 | 8
    }
  | {
      kind: 'file'
      relPath: string
    }
  | {
      kind: 'remote'
      url: string
      headers?: Record<string, string>
      cachedFile?: string
      mime?: string
      byteSize?: number
      cacheKey?: string
    }

export interface ComicChapter {
  id: string
  index: number
  title: string
  startPage: number
  pageCount: number
  remoteUrl?: string
  cached?: boolean
  remoteId?: string
  sourceUrl?: string
  updatedAt?: number
  pagesLoaded?: boolean
  cachedCount?: number
}

export interface ComicPage {
  index: number
  chapterId: string
  name: string
  mime: string
  width?: number
  height?: number
  locator: ComicPageLocator
}

export interface ComicManifest {
  v: number
  sourceKind: ComicSourceKind
  chapters: ComicChapter[]
  pages: ComicPage[]
  sourceMeta?: {
    sourceUrl: string
    sourcePluginId: string
    remoteId?: string
    lastSyncedAt?: number
    author?: string
    description?: string
    coverUrl?: string
    newChapterCount?: number
    etag?: string
    headers?: Record<string, string>
    defaultDirection?: ComicReadDirection
    defaultMode?: ComicLayoutMode
    rateLimitMs?: number
    authScopeId?: string
    opdsLibraryId?: string
    suwayomiServerId?: string
  }
}

export interface OpdsLibraryRecord {
  id: string
  name: string
  catalogUrl: string
  createdAt: number
  updatedAt: number
  configuredAuthKeys: string[]
}

export interface OpdsLibraryInput {
  id?: string
  name: string
  catalogUrl: string
  auth?: Record<string, string>
}

export type OpdsEntryKind = 'navigation' | 'book'

export interface OpdsCatalogEntry {
  id: string
  title: string
  subtitle?: string
  author?: string
  updatedAt?: number
  kind: OpdsEntryKind
  href?: string
  thumbnailUrl?: string
  streamable: boolean
  pageCount?: number
}

export interface OpdsCatalogFeed {
  url: string
  title: string
  subtitle?: string
  startUrl?: string
  upUrl?: string
  nextUrl?: string
  prevUrl?: string
  searchTemplate?: string
  canImportFeed: boolean
  isMixedBookFeed?: boolean
  importableChapterCount: number
  importablePageCount: number
  coverUrl?: string
  entries: OpdsCatalogEntry[]
}

export type SuwayomiAuthMode = 'none' | 'basic' | 'bearer' | 'ui_login'

export interface SuwayomiServerRecord {
  id: string
  name: string
  serverUrl: string
  authMode: SuwayomiAuthMode
  defaultLangs?: string[]
  configuredAuthKeys: string[]
  createdAt: number
  updatedAt: number
}

export interface SuwayomiServerInput {
  id?: string
  name: string
  serverUrl: string
  authMode?: SuwayomiAuthMode
  defaultLangs?: string[]
  auth?: Record<string, string>
}

export interface SuwayomiTestResult {
  ok: boolean
  version: string
  buildType?: string
  sourceCount: number
}

export interface SuwayomiSourceInfo {
  id: string
  name: string
  displayName: string
  lang: string
  supportsLatest: boolean
  iconUrl?: string
}

export interface ComicImportUrlOptions {
  authScopeId?: string
  opdsLibraryId?: string
  suwayomiServerId?: string
  coverUrl?: string
  coverDataUrl?: string
}

export interface ComicDiscoveryTab {
  id: string
  label: string
}

export interface ComicDiscoveryItem {
  id: string
  sourceId: string
  sourceName: string
  title: string
  url: string
  coverUrl?: string
  subtitle?: string
  author?: string
}

export interface ComicDiscoveryPage {
  sourceId: string
  sourceName: string
  items: ComicDiscoveryItem[]
  page: number
  hasNextPage: boolean
  tabId?: string
  query?: string
}

export interface ComicDiscoverySearchResult {
  pages: ComicDiscoveryPage[]
  errors: Array<{ sourceId: string; sourceName: string; message: string }>
  hasNextPage?: boolean
}

export interface ComicSeriesPreview {
  sourceId: string
  sourceName: string
  url: string
  title: string
  author?: string
  description?: string
  coverUrl?: string
  chapterCount: number
  chapters: Array<{ id: string; title: string; updatedAt?: number }>
}

export interface ComicJsonRuleConfig {
  baseUrl: string
  searchUrl?: string
  browseTabs?: Array<{ id: string; label: string; url: string }>
  listSelector?: string
  itemTitleSelector?: string
  itemUrlSelector?: string
  itemUrlAttr?: string
  itemCoverSelector?: string
  itemCoverAttr?: string
  itemSubtitleSelector?: string
  nextPageSelector?: string
  seriesTitleSelector?: string
  seriesAuthorSelector?: string
  seriesDescriptionSelector?: string
  seriesCoverSelector?: string
  seriesCoverAttr?: string
  chapterListSelector: string
  chapterTitleSelector?: string
  chapterUrlSelector?: string
  chapterUrlAttr?: string
  reverseChapters?: boolean
  pageImageSelector: string
  pageImageAttr?: string
}

export interface CustomComicSourceRecord {
  id: string
  name: string
  kind: 'json' | 'js'
  enabled: boolean
  lang?: string
  description?: string
  homepage?: string
  urlPatterns: string[]
  headers?: Record<string, string>
  rateLimitMs?: number
  defaultDirection?: ComicReadDirection
  browseTabs?: ComicDiscoveryTab[]
  supportsSearch?: boolean
  jsonRule?: ComicJsonRuleConfig
  adapterCode?: string
  subscriptionUrl?: string
  createdAt: number
  updatedAt: number
}

export interface CustomComicSourceInput {
  id?: string
  name: string
  kind: 'json' | 'js'
  enabled?: boolean
  lang?: string
  description?: string
  homepage?: string
  urlPatterns: string[]
  headers?: Record<string, string>
  rateLimitMs?: number
  defaultDirection?: ComicReadDirection
  browseTabs?: ComicDiscoveryTab[]
  supportsSearch?: boolean
  jsonRule?: ComicJsonRuleConfig
  adapterCode?: string
  subscriptionUrl?: string
}

export interface ComicSourceImportResult {
  imported: CustomComicSourceRecord[]
  updated: CustomComicSourceRecord[]
  skipped: Array<{ id?: string; name?: string; reason: string }>
}

export interface ComicSourceSummary {
  id: string
  name: string
  builtin: boolean
  pluginId?: string
  authFields: ComicSourceAuthField[]
  urlPatterns: string[]
  supportsSearch?: boolean
  browseTabs?: ComicDiscoveryTab[]
  lang?: string
  customKind?: 'json' | 'js'
  homepage?: string
  subscriptionUrl?: string
}

export interface ComicSourceAuthMeta {
  sourceId: string
  configuredKeys: string[]
}

export interface ComicImportUrlResult {
  doc: DocumentRecord
  manifest: ComicManifest
  sourceName: string
}

export interface ComicSyncResult {
  docId: string
  manifest: ComicManifest
  addedChapters: number
  totalChapters: number
}

export interface ComicChapterPagesResult {
  manifest: ComicManifest
  chapter: ComicChapter
  pageRemap: Record<number, number>
}

export interface ComicCacheProgressEvent {
  docId: string
  phase: 'expanding' | 'downloading' | 'done' | 'cancelled' | 'error'
  chapterId?: string
  completedPages: number
  totalPages: number
  failedPages: number
  error?: string
}

export interface ComicCacheResult {
  docId: string
  cached: number
  failed: number
  cancelled: boolean
  manifest: ComicManifest
}

export interface ComicCacheStats {
  docId: string
  totalPages: number
  loadedPages: number
  cachedPages: number
  cachedBytes: number
}

export type ComicLayoutMode = 'strip' | 'single' | 'double'
export type ComicReadDirection = 'rtl' | 'ltr'
export type ComicFitMode = 'contain' | 'width'

export interface ComicViewPrefs {
  mode: ComicLayoutMode
  direction: ComicReadDirection
  singleCover: boolean
  fitMode: ComicFitMode
}

export type ShelfOwner = 'document' | 'site'
export interface SiteTocSummary {
  topLevel: string[]
  matchedPages: Array<{ docId: string; title: string; breadcrumb: string }>
}

export interface SiteDeleteSummary { pages: number; notes: number; sessions: number }
export interface DocSite {
  format: 'html'
  coverId: string | null
  isFavorite: boolean
  createdAt: number
  lastOpenedAt: number | null
  openPageId: string | null
  openPageTitle?: string | null
  readPages: number
  revision: number
  id: string
  title: string
  pageCount: number
  readyCount: number
  pendingAssetCount: number
}

export interface SiteCacheResult {
  cached: number
  failed: number
  cancelled: boolean
  site: DocSite
}

export type SiteImportActivity =
  | { phase: 'queued' | 'home' | 'index' }
  | { phase: 'paths'; resource: string; checked: number; total: number }
  | { phase: 'page' | 'asset'; resource: string; ready: number; total: number }
  | { phase: 'navigation'; ready: number; total: number }

export interface SitePage {
  id: string
  path: string
  title: string
  ready: boolean
}

export interface SiteNavNode {
  key: number
  title: string
  docId: string | null
  fragment: string
  ready: boolean
  children: boolean
}
export interface SiteNeighbors { previous: Pick<SitePage, 'id' | 'title'> | null; next: Pick<SitePage, 'id' | 'title'> | null }

export interface DocumentRecord {
  sourceRemoved?: boolean
  siteId?: string
  id: string
  title: string
  format: DocFormat
  filePath: string
  fileHash: string
  outlineMd: string | null
  lastScrollPos: number
  lastPdfPage: number
  readingPercent: number | null
  isFavorite: boolean
  coverId: string | null
  lastOpenedAt: number | null
  createdAt: number
  updatedAt: number
}

export interface ReadingPosition {
  scrollPos: number
  pdfPage?: number
  readingPercent: number
}

export interface DocChunk {
  id: string
  docId: string
  chunkIndex: number
  pageNumber: number | null
  headingPath: string | null
  content: string
}

export interface DocChunkInput {
  chunkIndex: number
  pageNumber: number | null
  headingPath: string | null
  content: string
}

export interface ReadingDay {
  day: string
  docId: string
  title: string
  durationMs: number
}

export interface TocItem {
  id: string
  title: string
  level: number
  pageNumber?: number
}

export interface NoteRecord {
  id: string
  docId: string
  anchor: DocumentAnchor | null
  quoteText: string | null
  imagePath: string | null
  highlightColor: HighlightColor
  markStyle: NoteMarkStyle
  contentMd: string
  createdAt: number
  updatedAt: number
}

export interface CreateNoteInput {
  docId: string
  anchor?: DocumentAnchor | null
  quoteText?: string | null
  imagePath?: string | null
  highlightColor?: HighlightColor
  markStyle?: NoteMarkStyle
  contentMd: string
}

export interface UpdateNoteInput {
  id: string
  contentMd?: string
  highlightColor?: HighlightColor
  markStyle?: NoteMarkStyle
}

export interface SearchSource {
  title: string
  url: string
  snippet: string
}

export interface ChatCheckpoint {
  summary: string
  throughId: string | null
}

export interface ChatSession {
  id: string
  docId: string | null
  siteId: string | null
  documentVersion: string
  title: string
  updatedAt: number
  archivedAt: number | null
  checkpoint: ChatCheckpoint
}

export interface DocumentEvidence {
  index: number
  chunkIndex: number
  pageNumber: number | null
  label: string
  excerpt: string
  docId?: string
  docTitle?: string
  headingPath?: string | null
  siteRevision?: number
}

export interface LlmUsage {
  model?: string
  inputTokens: number
  cachedInputTokens: number | null
  outputTokens: number | null
}

export interface TutorRequest {
  requestId: string
  sessionId: string
  question: string
  activeDocId?: string
  currentChunkIndex?: number
  quoteText?: string | null
  priorExplanation?: string
  imagePath?: string | null
  currentPage?: number
  includeFullText: boolean
  enableWebSearch: boolean
}

export interface ChatMessage {
  sessionId: string
  id: string
  docId: string | null
  docTitle?: string | null
  role: 'user' | 'assistant'
  content: string
  quoteText: string | null
  imagePath: string | null
  sources: SearchSource[]
  evidence: DocumentEvidence[]
  usage: LlmUsage | null
  createdAt: number
}

export interface AddChatMessageInput {
  sessionId: string
  docId?: string | null
  role: 'user' | 'assistant'
  content: string
  quoteText?: string | null
  imagePath?: string | null
  sources?: SearchSource[]
  evidence?: DocumentEvidence[]
  usage?: LlmUsage
}

export interface AppSettings {
  activeProviderId: string
  modelProviders: ModelProviderProfile[]
  baseUrl: string
  model: string
  fastModel: string
  hasApiKey: boolean
  apiKeyPreview: string
  customModelPresets: CustomModelPreset[]
  theme: 'light' | 'dark'
  searchProvider: SearchProvider
  hasSearchApiKey: boolean
  searchApiKeyPreview: string
  searxngUrl: string
  aiSearchBaseUrl: string
  aiSearchModel: string
  hasAiSearchApiKey: boolean
  aiSearchApiKeyPreview: string
  aiSearchExtraBody: string
  fontSize: number
  paperWidth: number
  paperMarginX: number
  pdfFitWidth: boolean
  readerFontFamily: string
  uiFontScale: number
  uiFontFamily: string
  accentColor: string
  paperBgPreset: PaperBgPreset
  defaultMarkStyle: NoteMarkStyle
  customPrompts: CustomPrompts
  temperature: number
  maxTokens: number | null
  closeBehavior: CloseBehavior
  fileAssociationsEnabled?: boolean
  fileAssociationsSupported?: boolean
  pdfLayoutMode: PdfLayoutMode
  flowLayoutMode: PdfLayoutMode
  visionProviderId: string
  visionModel: string
  autoCheckUpdates: boolean
  ignoredUpdateVersion: string
  lastUpdateCheckAt: number
  pluginSafeMode: boolean
  pluginRegistryUrl: string
}

export interface AppSettingsUpdate {
  activeProviderId?: string
  modelProviders?: ModelProviderProfileUpdate[]
  providerId?: string
  baseUrl?: string
  model?: string
  fastModel?: string
  visionModel?: string
  apiKey?: string
  clearApiKey?: boolean
  customModelPresets?: CustomModelPreset[]
  theme?: 'light' | 'dark'
  searchProvider?: SearchProvider
  searchApiKey?: string
  clearSearchApiKey?: boolean
  searxngUrl?: string
  aiSearchBaseUrl?: string
  aiSearchModel?: string
  aiSearchApiKey?: string
  clearAiSearchApiKey?: boolean
  aiSearchExtraBody?: string
  fontSize?: number
  paperWidth?: number
  paperMarginX?: number
  pdfFitWidth?: boolean
  readerFontFamily?: string
  uiFontScale?: number
  uiFontFamily?: string
  accentColor?: string
  paperBgPreset?: PaperBgPreset
  defaultMarkStyle?: NoteMarkStyle
  customPrompts?: Partial<CustomPrompts>
  temperature?: number
  maxTokens?: number | null
  closeBehavior?: CloseBehavior
  fileAssociationsEnabled?: boolean
  pdfLayoutMode?: PdfLayoutMode
  flowLayoutMode?: PdfLayoutMode
  visionProviderId?: string
  visionModelOverride?: string
  autoCheckUpdates?: boolean
  ignoredUpdateVersion?: string
  lastUpdateCheckAt?: number
  pluginSafeMode?: boolean
  pluginRegistryUrl?: string
}

export interface ReleaseAssetInfo {
  name: string
  url: string
  size: number
  sha256?: string
}

export type UpdateInstallPhase =
  | 'idle'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'installing'
  | 'error'

export interface UpdateDownloadState {
  phase: UpdateInstallPhase
  version?: string
  assetName?: string
  assetUrl?: string
  filePath?: string
  downloadedBytes: number
  totalBytes: number
  bytesPerSecond: number
  percent: number
  error?: string
  canRetry?: boolean
  needsManualInstall?: boolean
}

export interface UpdateInstallResult {
  ok: boolean
  canceled?: boolean
  needsPermissionSettings?: boolean
  needsManualInstall?: boolean
  message?: string
}

export interface UpdateCheckResult {
  status: 'up-to-date' | 'update-available' | 'error'
  currentVersion: string
  latestVersion?: string
  releaseName?: string
  releaseNotes?: string
  publishedAt?: string
  htmlUrl?: string
  asset?: ReleaseAssetInfo | null
  installAsset?: ReleaseAssetInfo | null
  checkedAt: number
  skippedByCooldown?: boolean
  error?: string
}

export interface PluginHttpFetchInit {
  method?: string
  headers?: Record<string, string>
  body?: string
  timeoutMs?: number
  responseType?: 'text' | 'base64'
}

export interface PluginHttpFetchResponse {
  ok: boolean
  status: number
  body: string
  bodyBase64?: string
  contentType?: string
  headers?: Record<string, string>
  error?: string
}

export interface PluginAiRequestOptions {
  systemPrompt?: string
  useFastModel?: boolean
  imageDataUrl?: string
  temperature?: number
  maxTokens?: number
}

export interface PluginAiCompleteResponse {
  ok: boolean
  text?: string
  error?: string
}

export type PluginAiStreamEvent =
  | { requestId: string; type: 'delta'; delta: string }
  | { requestId: string; type: 'done'; fullText: string }
  | { requestId: string; type: 'error'; error: string }

export interface LlmChatMessagePayload {
  role: 'system' | 'user' | 'assistant'
  content: string
}

export type LlmWireMessage = Omit<LlmChatMessagePayload, 'content'> & {
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }>
}

export interface TutorReplay {
  key: string
  messages: LlmChatMessagePayload[]
  evidence: DocumentEvidence[]
  throughId: string
  mode: 'full' | 'retrieval'
  generation: number
}

export interface LlmStreamRequest {
  requestId: string
  messages: LlmChatMessagePayload[]
  useFastModel?: boolean
  imagePath?: string | null
  imageBase64?: string | null
  enableWebSearch?: boolean
  searchQuery?: string
  temperature?: number
  maxTokens?: number
  usageRequested?: boolean
  webContextBytes?: number
  inputBudget?: number
  promptCacheKey?: string
}

export type LlmStreamEvent =
  | { requestId: string; type: 'delta'; delta: string }
  | { requestId: string; type: 'sources'; sources: SearchSource[] }
  | { requestId: string; type: 'status'; status: string }
  | { requestId: string; type: 'done'; fullText: string; sources?: SearchSource[]; usage?: LlmUsage }
  | { requestId: string; type: 'chat-message'; message: ChatMessage }
  | { requestId: string; type: 'error'; error: string }

export interface ImportResult {
  imported: DocumentRecord[]
  skipped: Array<{ filePath: string; reason: string }>
}

export interface TestConnectionResult {
  ok: boolean
  latencyMs?: number
  model?: string
  message: string
}

export interface FetchModelsResult {
  ok: boolean
  models: string[]
  message: string
}

export interface ExportNotesResult {
  canceled: boolean
  filePath?: string
}

export interface DataDirInfo {
  currentDir: string
  defaultDir: string
  isCustom: boolean
  isEnvOverride: boolean
  envVarName?: string
}

export interface DataDirInspectResult {
  ok: boolean
  error?: string
  targetDir?: string
  isEmpty?: boolean
  hasExistingLibrary?: boolean
  estimatedBytes?: number
  availableBytes?: number
}

export type DataDirChangeMode = 'migrate' | 'switch'

export interface DataDirChangeOptions {
  targetDir: string
  mode: DataDirChangeMode
  cleanupOldData?: boolean
  backupExisting?: boolean
}

export interface DataDirChangeResult {
  ok: boolean
  restarted?: boolean
  newDir?: string
  error?: string
  migratedFiles?: number
  migratedBytes?: number
}

export interface ShelfGroupMember {
  id: string
  owner: ShelfOwner
}

export interface ShelfGroup {
  id: string
  name: string
  sortOrder: number
  createdAt: number
  updatedAt: number
  coverId: string | null
  items: ShelfGroupMember[]
}

export interface BanduApi {
  // Documents
  onSiteProgress: (callback: (site: DocSite) => void) => () => void
  listDocSites: () => Promise<DocSite[]>
  listSitePages: (siteId: string) => Promise<SitePage[]>
  resyncSite: (id: string) => Promise<DocSite>
  getSiteDeleteSummary: (id: string) => Promise<SiteDeleteSummary>
  deleteSite: (id: string) => Promise<void>
  cancelSiteSync: (id: string) => Promise<void>
  listSiteNavTrail: (siteId: string, docId: string, fragment: string) => Promise<number[]>
  listSiteNavChildren: (siteId: string, parent: number | null) => Promise<SiteNavNode[]>
  getSiteNeighbors: (id: string) => Promise<SiteNeighbors>
  searchSiteChunks: (siteId: string, query: string, limit?: number) => Promise<Array<DocChunk & { docTitle: string }>>
  getSiteTocSummary: (siteId: string, query?: string) => Promise<SiteTocSummary>
  importSiteUrl: (url: string, requestId: string, onActivity: (activity: SiteImportActivity) => void) => Promise<DocSite | null>
  cancelSiteImport: (requestId: string) => Promise<void>
  cacheSiteAssets: (siteId: string) => Promise<SiteCacheResult>
  cancelSiteAssetCache: (siteId: string) => Promise<void>
  getDocument: (id: string) => Promise<DocumentRecord | null>
  listDocuments: () => Promise<DocumentRecord[]>
  openFileDialog: () => Promise<ImportResult>
  importComicFolder: () => Promise<ImportResult>
  importPaths: (paths: string[]) => Promise<ImportResult>
  importSampleDocument: () => Promise<DocumentRecord>
  readDocumentBytes: (docId: string) => Promise<Uint8Array>
  readComicManifest: (docId: string) => Promise<ComicManifest>
  listComicSources: () => Promise<ComicSourceSummary[]>
  getComicSourceAuthMeta: (sourceId: string) => Promise<ComicSourceAuthMeta>
  saveComicSourceAuth: (sourceId: string, values: Record<string, string>) => Promise<ComicSourceAuthMeta>
  importComicUrl: (url: string, sourceId?: string, options?: ComicImportUrlOptions) => Promise<ComicImportUrlResult>
  listOpdsLibraries: () => Promise<OpdsLibraryRecord[]>
  saveOpdsLibrary: (input: OpdsLibraryInput) => Promise<OpdsLibraryRecord>
  deleteOpdsLibrary: (libraryId: string) => Promise<void>
  browseOpdsCatalog: (libraryId: string, feedUrl?: string) => Promise<OpdsCatalogFeed>
  fetchOpdsThumbnail: (libraryId: string, thumbnailUrl: string) => Promise<string | null>
  listSuwayomiServers: () => Promise<SuwayomiServerRecord[]>
  saveSuwayomiServer: (input: SuwayomiServerInput) => Promise<SuwayomiServerRecord>
  deleteSuwayomiServer: (serverId: string) => Promise<void>
  testSuwayomiServer: (input: SuwayomiServerInput) => Promise<SuwayomiTestResult>
  listSuwayomiServerSources: (serverId: string, forceRefresh?: boolean) => Promise<SuwayomiSourceInfo[]>
  browseSuwayomiServer: (
    serverId: string,
    sourceId: string,
    tabId: 'popular' | 'latest',
    page?: number
  ) => Promise<ComicDiscoveryPage | ComicDiscoverySearchResult>
  searchSuwayomiServer: (
    serverId: string,
    query: string,
    sourceId?: string | null,
    page?: number
  ) => Promise<ComicDiscoverySearchResult>
  fetchSuwayomiThumbnail: (serverId: string, imageUrl: string) => Promise<string | null>
  listCustomComicSources: () => Promise<CustomComicSourceRecord[]>
  saveCustomComicSource: (input: CustomComicSourceInput) => Promise<CustomComicSourceRecord>
  toggleCustomComicSource: (sourceId: string, enabled: boolean) => Promise<CustomComicSourceRecord>
  deleteCustomComicSource: (sourceId: string) => Promise<void>
  importCustomComicSourcesFromUrl: (url: string) => Promise<ComicSourceImportResult>
  importCustomComicSourcesFromJson: (rawText: string) => Promise<ComicSourceImportResult>
  browseComicSource: (sourceId: string, tabId: string, page?: number) => Promise<ComicDiscoveryPage>
  searchComicSources: (query: string, sourceId?: string | null, page?: number) => Promise<ComicDiscoverySearchResult>
  previewComicSeries: (url: string, sourceId?: string, options?: { authScopeId?: string }) => Promise<ComicSeriesPreview>
  fetchComicSourceThumbnail: (sourceId: string, imageUrl: string) => Promise<string | null>
  syncComicSource: (docId: string) => Promise<ComicSyncResult>
  ensureComicChapterPages: (docId: string, chapterId: string) => Promise<ComicChapterPagesResult>
  downloadComicChapters: (docId: string, chapterIds?: string[]) => Promise<ComicCacheResult>
  cancelComicDownload: (docId: string) => Promise<void>
  clearComicCache: (docId: string) => Promise<ComicCacheStats>
  getComicCacheStats: (docId: string) => Promise<ComicCacheStats>
  onComicCacheProgress: (callback: (event: ComicCacheProgressEvent) => void) => () => void
  readDocumentCover: (docId: string, coverId: string, owner?: ShelfOwner) => Promise<string | null>
  chooseDocumentCover: (docId: string, owner?: ShelfOwner) => Promise<string | null>
  resetDocumentCover: (docId: string, owner?: ShelfOwner) => Promise<void>
  setDocumentFavorite: (docId: string, isFavorite: boolean, owner?: ShelfOwner) => Promise<void>
  renameDocument: (docId: string, title: string, owner?: ShelfOwner) => Promise<string>
  markDocumentOpened: (docId: string) => Promise<number>
  recordReadingInterval: (docId: string, start: number, end: number) => Promise<void>
  listReadingDays: (month: string) => Promise<ReadingDay[]>
  getDocChunks: (docId: string) => Promise<DocChunk[]>
  saveDocChunks: (docId: string, chunks: DocChunkInput[]) => Promise<void>
  getPdfIndexNextPage: (docId: string) => Promise<number>
  appendPdfIndexBatch: (docId: string, firstPage: number, pages: string[], totalPages: number) => Promise<boolean>
  getPdfOutlineContext: (docId: string) => Promise<{ chunks: DocChunk[]; allowFullText: boolean }>
  searchDocChunks: (docId: string, query: string, limit?: number) => Promise<DocChunk[]>
  updateScrollPos: (docId: string, scrollPos: number, pdfPage?: number, readingPercent?: number) => Promise<void>
  updateOutline: (docId: string, outlineMd: string) => Promise<void>
  deleteDocument: (docId: string) => Promise<void>

  // Captures
  saveCapture: (dataUrl: string) => Promise<string>
  capturePageRegion: (rect: PageRegionRect) => Promise<PageCaptureResult>

  // Notes
  listNotes: (docId: string) => Promise<NoteRecord[]>
  createNote: (input: CreateNoteInput) => Promise<NoteRecord>
  updateNote: (input: UpdateNoteInput) => Promise<NoteRecord>
  deleteNote: (noteId: string) => Promise<void>
  exportNotes: (docId: string) => Promise<ExportNotesResult>

  // Chat
  listChatSessions: (id: string, owner?: ShelfOwner) => Promise<ChatSession[]>
  createChatSession: (id: string, owner?: ShelfOwner) => Promise<ChatSession>
  setChatSessionArchived: (sessionId: string, archived: boolean) => Promise<void>
  deleteChatSession: (sessionId: string) => Promise<void>
  listChatMessages: (sessionId: string) => Promise<ChatMessage[]>
  startTutorChat: (req: TutorRequest) => Promise<void>

  // Settings & System
  platform: AppPlatform
  getSettings: () => Promise<AppSettings>
  saveSettings: (patch: AppSettingsUpdate) => Promise<AppSettings>
  testLlmConnection: (override?: AppSettingsUpdate) => Promise<TestConnectionResult>
  fetchLlmModels: (override?: AppSettingsUpdate) => Promise<FetchModelsResult>
  getDataDir: () => Promise<string>
  openDataDir: () => Promise<void>
  getDataDirInfo: () => Promise<DataDirInfo>
  chooseDataDir: () => Promise<string | null>
  inspectDataDirTarget: (targetDir: string) => Promise<DataDirInspectResult>
  changeDataDir: (options: DataDirChangeOptions) => Promise<DataDirChangeResult>
  resetDataDir: (options?: { mode?: DataDirChangeMode; cleanupOldData?: boolean; backupExisting?: boolean }) => Promise<DataDirChangeResult>
  // Shelf Groups
  listShelfGroups: () => Promise<ShelfGroup[]>
  createShelfGroup: (name: string) => Promise<ShelfGroup>
  renameShelfGroup: (groupId: string, name: string) => Promise<ShelfGroup>
  deleteShelfGroup: (groupId: string) => Promise<void>
  reorderShelfGroups: (groupIds: string[]) => Promise<ShelfGroup[]>
  setItemShelfGroups: (itemId: string, groupIds: string[], owner?: ShelfOwner) => Promise<ShelfGroup[]>
  readShelfGroupCover: (groupId: string, coverId: string) => Promise<string | null>
  chooseShelfGroupCover: (groupId: string) => Promise<string | null>
  resetShelfGroupCover: (groupId: string) => Promise<void>
  getAppVersion: () => Promise<string>
  checkForUpdates: (force?: boolean) => Promise<UpdateCheckResult>
  getUpdateDownloadState: () => Promise<UpdateDownloadState>
  downloadUpdate: (asset: ReleaseAssetInfo, version?: string) => Promise<UpdateDownloadState>
  cancelUpdateDownload: () => Promise<void>
  installDownloadedUpdate: () => Promise<UpdateInstallResult>
  onUpdateStateChanged: (callback: (state: UpdateDownloadState) => void) => () => void
  getContributors: () => Promise<ContributorInfo[]>
  openExternal: (url: string) => Promise<void>
  toggleFullscreen: () => Promise<boolean>
  minimizeWindow: () => Promise<void>
  toggleMaximizeWindow: () => Promise<boolean>
  closeWindow: () => Promise<void>
  isWindowMaximized: () => Promise<boolean>
  getPathForFile: (file: File) => string

  // Plugins
  listPlugins: () => Promise<InstalledPluginRecord[]>
  readPluginBundle: (pluginId: string) => Promise<PluginBundle | null>
  readPluginCover: (pluginId: string, marketplace: boolean) => Promise<string | null>
  fetchPluginMarketplace: () => Promise<{ entries: MarketplacePluginEntry[]; fromFallback: boolean; error?: string }>
  installMarketplacePlugin: (entry: MarketplacePluginEntry) => Promise<InstalledPluginRecord>
  installGithubPlugin: (repoInput: string) => Promise<InstalledPluginRecord>
  installLocalPluginDialog: () => Promise<InstalledPluginRecord | null>
  setPluginEnabled: (pluginId: string, enabled: boolean) => Promise<InstalledPluginRecord[]>
  uninstallPlugin: (pluginId: string) => Promise<InstalledPluginRecord[]>
  getPluginConfig: (pluginId: string) => Promise<Record<string, unknown>>
  savePluginConfig: (pluginId: string, data: Record<string, unknown>) => Promise<void>
  pluginHttpFetch: (pluginId: string, url: string, init?: PluginHttpFetchInit) => Promise<PluginHttpFetchResponse>
  pluginAiComplete: (pluginId: string, prompt: string, options?: PluginAiRequestOptions) => Promise<PluginAiCompleteResponse>
  startPluginAiStream: (
    pluginId: string,
    requestId: string,
    prompt: string,
    options?: PluginAiRequestOptions
  ) => Promise<{ ok: boolean; error?: string }>
  abortPluginAiStream: (requestId: string) => Promise<void>
  onPluginAiStreamEvent: (callback: (ev: PluginAiStreamEvent) => void) => () => void
  checkPluginUpdates: (pluginId?: string) => Promise<PluginUpdateCheckResponse>
  updatePlugin: (pluginId: string) => Promise<InstalledPluginRecord>

  // LLM Streaming
  startLlmStream: (req: LlmStreamRequest) => Promise<void>
  abortLlmStream: (requestId: string) => Promise<ChatMessage | null>
  onLlmEvent: (callback: (ev: LlmStreamEvent) => void) => () => void

  // App Events
  notifyRendererReady: () => Promise<void>
  onOpenDocumentFromOS: (callback: (doc: DocumentRecord) => void) => () => void
  onFullscreenChanged: (callback: (isFullscreen: boolean) => void) => () => void
  onMaximizeChanged: (callback: (isMaximized: boolean) => void) => () => void
  onTriggerImport: (callback: () => void) => () => void
  onOpenSettings: (callback: () => void) => () => void
}
