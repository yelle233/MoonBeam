import {
  AGGREGATE_SEARCH_BATCH,
  browseSuwayomiSource,
  browseSuwayomiSources,
  fetchSuwayomiSources,
  finalizeAggregateResult,
  getSuwayomiServerAuthScopeId,
  normalizeSuwayomiServerUrl,
  searchSuwayomiSource,
  searchSuwayomiSources,
  selectSuwayomiAggregateBatch,
  testSuwayomiConnection
} from '../../shared/comics/suwayomiClient'
import { formatSuwayomiSourceLabel, isSuwayomiAggregateSelector, resolveSuwayomiTargetSources } from '../../shared/comics/suwayomiSourceGrouping'
import type {
  ComicDiscoveryPage,
  ComicDiscoverySearchResult,
  SuwayomiAuthMode,
  SuwayomiServerInput,
  SuwayomiServerRecord,
  SuwayomiSourceInfo,
  SuwayomiTestResult
} from '../../shared/types'
import type { NativeInvoke } from '../sites/androidSiteSource'
import {
  createAndroidComicContext,
  getAndroidComicSourceAuthMeta,
  loginAndroidSuwayomiServer,
  saveAndroidComicSourceAuth
} from './androidComicService'
import { readAndroidSuwayomiServers, writeAndroidSuwayomiServers, type StoredAndroidSuwayomiServer } from './androidServerRegistry'

const SOURCES_TTL_MS = 10 * 60 * 1000
const THUMB_CACHE_LIMIT = 80
const THUMB_MAX_BYTES = 2 * 1024 * 1024
const sourcesCache = new Map<string, { at: number; sources: SuwayomiSourceInfo[] }>()
const thumbCache = new Map<string, string>()

const AUTH_KEYS_BY_MODE: Record<SuwayomiAuthMode, string[]> = {
  none: ['username', 'password', 'apiKey', 'authorization'],
  basic: ['apiKey', 'authorization'],
  bearer: ['username', 'password', 'authorization'],
  ui_login: ['authorization']
}

/** Secrets live in the native Keystore store; JS only sends the auth mode so native injects same-origin credentials. */
const NATIVE_INJECTED_AUTH = { authMode: 'none' } as Record<string, string>

function newServerId(): string {
  const cryptoApi = globalThis.crypto
  if (cryptoApi && typeof cryptoApi.randomUUID === 'function') return cryptoApi.randomUUID()
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function requireServer(serverId: string): StoredAndroidSuwayomiServer {
  const srv = readAndroidSuwayomiServers().find((item) => item.id === serverId)
  if (!srv) throw new Error('Suwayomi 服务器不存在或已删除')
  return srv
}

async function withConfiguredKeys(srv: StoredAndroidSuwayomiServer, invokeNative: NativeInvoke): Promise<SuwayomiServerRecord> {
  const meta = await getAndroidComicSourceAuthMeta(getSuwayomiServerAuthScopeId(srv.id), invokeNative).catch(() => null)
  return { ...srv, configuredAuthKeys: (meta?.configuredKeys ?? []).filter((key) => key !== 'authMode') }
}

function clearCaches(serverId: string): void {
  sourcesCache.delete(serverId)
  for (const key of Array.from(thumbCache.keys())) {
    if (key.startsWith(`${serverId}\0`)) thumbCache.delete(key)
  }
}

function serverContext(srv: StoredAndroidSuwayomiServer, invokeNative: NativeInvoke) {
  return createAndroidComicContext({
    sourceUrl: srv.serverUrl,
    invokeNative,
    authScopeId: getSuwayomiServerAuthScopeId(srv.id)
  }).ctx
}

async function loadSources(srv: StoredAndroidSuwayomiServer, invokeNative: NativeInvoke, forceRefresh = false): Promise<SuwayomiSourceInfo[]> {
  const cached = sourcesCache.get(srv.id)
  if (!forceRefresh && cached && Date.now() - cached.at < SOURCES_TTL_MS) return cached.sources
  const sources = await fetchSuwayomiSources(serverContext(srv, invokeNative), srv.serverUrl, NATIVE_INJECTED_AUTH)
  sourcesCache.set(srv.id, { at: Date.now(), sources })
  return sources
}

export async function listAndroidSuwayomiServers(invokeNative: NativeInvoke): Promise<SuwayomiServerRecord[]> {
  return Promise.all(readAndroidSuwayomiServers().map((srv) => withConfiguredKeys(srv, invokeNative)))
}

export async function saveAndroidSuwayomiServer(
  input: SuwayomiServerInput,
  invokeNative: NativeInvoke
): Promise<SuwayomiServerRecord> {
  const name = typeof input.name === 'string' ? input.name.trim() : ''
  if (!name) throw new Error('Suwayomi 服务器名称不能为空')
  const serverUrl = normalizeSuwayomiServerUrl(input.serverUrl)
  const servers = readAndroidSuwayomiServers()
  const index = input.id ? servers.findIndex((item) => item.id === input.id) : -1
  const existing = index >= 0 ? servers[index] : undefined
  const authMode = input.authMode ?? existing?.authMode ?? 'none'
  const langs = (input.defaultLangs ?? []).map((lang) => lang.trim()).filter(Boolean)
  const now = Date.now()
  const srv: StoredAndroidSuwayomiServer = {
    ...(existing ?? { id: newServerId(), createdAt: now }),
    name,
    serverUrl,
    authMode,
    updatedAt: now
  }
  if (langs.length > 0) srv.defaultLangs = langs
  else delete srv.defaultLangs
  if (index >= 0) servers[index] = srv
  else servers.push(srv)
  writeAndroidSuwayomiServers(servers)
  const clearing = Object.fromEntries(AUTH_KEYS_BY_MODE[authMode].map((key) => [key, '']))
  await saveAndroidComicSourceAuth(
    getSuwayomiServerAuthScopeId(srv.id),
    { ...(input.auth ?? {}), ...clearing, authMode },
    invokeNative
  )
  clearCaches(srv.id)
  return withConfiguredKeys(srv, invokeNative)
}

export async function deleteAndroidSuwayomiServer(serverId: string, invokeNative: NativeInvoke): Promise<void> {
  const cleanId = serverId.trim()
  const scopeId = getSuwayomiServerAuthScopeId(cleanId)
  const meta = await getAndroidComicSourceAuthMeta(scopeId, invokeNative).catch(() => null)
  const keys = meta?.configuredKeys ?? []
  if (keys.length > 0) {
    await saveAndroidComicSourceAuth(scopeId, Object.fromEntries(keys.map((key) => [key, ''])), invokeNative)
  }
  writeAndroidSuwayomiServers(readAndroidSuwayomiServers().filter((item) => item.id !== cleanId))
  clearCaches(cleanId)
}

export async function testAndroidSuwayomiServer(
  input: SuwayomiServerInput,
  invokeNative: NativeInvoke
): Promise<SuwayomiTestResult> {
  const serverUrl = normalizeSuwayomiServerUrl(input.serverUrl)
  const stored = input.id ? readAndroidSuwayomiServers().find((item) => item.id === input.id) : undefined
  const explicitAuth = input.auth && Object.keys(input.auth).length > 0 ? input.auth : null
  const authMode = input.authMode ?? stored?.authMode ?? 'none'
  const scopeId = stored ? getSuwayomiServerAuthScopeId(stored.id) : undefined
  let auth: Record<string, string> = explicitAuth ? { ...explicitAuth, authMode } : { ...NATIVE_INJECTED_AUTH }
  if (authMode === 'ui_login') {
    const accessToken = await loginAndroidSuwayomiServer(
      {
        serverUrl,
        ...(scopeId ? { scopeId } : {}),
        ...(explicitAuth?.username ? { username: explicitAuth.username } : {}),
        ...(explicitAuth?.password ? { password: explicitAuth.password } : {}),
        ...(explicitAuth?.customHeadersJson ? { customHeadersJson: explicitAuth.customHeadersJson } : {}),
        persist: false
      },
      invokeNative
    )
    auth = { authMode: 'bearer', apiKey: accessToken ?? '', ...(explicitAuth?.customHeadersJson ? { customHeadersJson: explicitAuth.customHeadersJson } : {}) }
  }
  const overridesPrimaryCredential = Boolean(explicitAuth?.username || explicitAuth?.password || explicitAuth?.apiKey)
  const keepStoredScope = authMode === 'ui_login' ? !explicitAuth : !overridesPrimaryCredential
  const { ctx } = createAndroidComicContext({
    sourceUrl: serverUrl,
    invokeNative,
    ...(scopeId && keepStoredScope ? { authScopeId: scopeId } : {})
  })
  const result = await testSuwayomiConnection(ctx, serverUrl, auth)
  return {
    ok: result.ok,
    version: result.version,
    ...(result.buildType ? { buildType: result.buildType } : {}),
    sourceCount: result.sourceCount
  }
}

export async function listAndroidSuwayomiServerSources(
  serverId: string,
  invokeNative: NativeInvoke,
  forceRefresh = false
): Promise<SuwayomiSourceInfo[]> {
  return loadSources(requireServer(serverId), invokeNative, forceRefresh)
}

export async function browseAndroidSuwayomiServer(
  serverId: string,
  sourceId: string,
  tabId: 'popular' | 'latest',
  page: number,
  invokeNative: NativeInvoke
): Promise<ComicDiscoveryPage | ComicDiscoverySearchResult> {
  const srv = requireServer(serverId)
  const sources = await loadSources(srv, invokeNative)
  if (isSuwayomiAggregateSelector(sourceId)) {
    const targets = resolveSuwayomiTargetSources(sources, sourceId, srv.defaultLangs)
    if (targets.length === 0) throw new Error('该服务器没有可用子源')
    const ctx = serverContext(srv, invokeNative)
    return browseSuwayomiSources(
      targets.map((item) => ({ sourceId: item.id, sourceName: formatSuwayomiSourceLabel(item), supportsLatest: item.supportsLatest })),
      (source, effectiveTab, sourcePage) =>
        browseSuwayomiSource(ctx, srv.serverUrl, NATIVE_INJECTED_AUTH, source, effectiveTab, sourcePage),
      tabId,
      page
    )
  }
  const source = sources.find((item) => item.id === sourceId)
  if (!source) throw new Error('未找到该 Suwayomi 子源')
  return browseSuwayomiSource(
    serverContext(srv, invokeNative),
    srv.serverUrl,
    NATIVE_INJECTED_AUTH,
    { sourceId: source.id, sourceName: formatSuwayomiSourceLabel(source) },
    tabId,
    page
  )
}

export async function searchAndroidSuwayomiServer(
  serverId: string,
  query: string,
  sourceId: string | null | undefined,
  page: number,
  invokeNative: NativeInvoke
): Promise<ComicDiscoverySearchResult> {
  const srv = requireServer(serverId)
  const trimmed = query.trim()
  if (!trimmed) return { pages: [], errors: [] }
  const sources = await loadSources(srv, invokeNative)
  const targets = resolveSuwayomiTargetSources(sources, sourceId, srv.defaultLangs)
  const { batch, sourcePage, hasMoreBatches } = selectSuwayomiAggregateBatch(targets, page, AGGREGATE_SEARCH_BATCH)
  const ctx = serverContext(srv, invokeNative)
  const result = await searchSuwayomiSources(
    batch.map((item) => ({ sourceId: item.id, sourceName: formatSuwayomiSourceLabel(item) })),
    (source) => searchSuwayomiSource(ctx, srv.serverUrl, NATIVE_INJECTED_AUTH, source, trimmed, sourcePage)
  )
  return finalizeAggregateResult(result, hasMoreBatches)
}

function imageMimeOf(bytes: Uint8Array): string | null {
  const at = (i: number) => bytes[i]
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg'
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'image/png'
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return 'image/gif'
  if (at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45) return 'image/webp'
  if (at(0) === 0x42 && at(1) === 0x4d) return 'image/bmp'
  return null
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  }
  return btoa(binary)
}

export async function fetchAndroidSuwayomiThumbnail(
  serverId: string,
  imageUrl: string,
  invokeNative: NativeInvoke
): Promise<string | null> {
  const srv = readAndroidSuwayomiServers().find((item) => item.id === serverId)
  if (!srv) return null
  let target: URL
  try {
    target = new URL(imageUrl, srv.serverUrl)
  } catch {
    return null
  }
  if (target.origin !== new URL(srv.serverUrl).origin || target.username || target.password) return null
  const key = `${srv.id}\0${target.toString()}`
  const cached = thumbCache.get(key)
  if (cached) {
    thumbCache.delete(key)
    thumbCache.set(key, cached)
    return cached
  }
  try {
    const res = await serverContext(srv, invokeNative).http.request({
      url: target.toString(),
      method: 'GET',
      responseType: 'bytes'
    })
    if (res.status < 200 || res.status >= 300 || !res.bodyBytes || res.bodyBytes.length === 0) return null
    if (res.bodyBytes.length > THUMB_MAX_BYTES) return null
    const mime = imageMimeOf(res.bodyBytes)
    if (!mime) return null
    const dataUrl = `data:${mime};base64,${bytesToBase64(res.bodyBytes)}`
    thumbCache.set(key, dataUrl)
    if (thumbCache.size > THUMB_CACHE_LIMIT) {
      const oldest = thumbCache.keys().next().value
      if (oldest !== undefined) thumbCache.delete(oldest)
    }
    return dataUrl
  } catch {
    return null
  }
}
