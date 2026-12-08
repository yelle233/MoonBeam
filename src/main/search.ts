import { isReasoningModel } from '../shared/modelProviders'
import type { SearchProvider, SearchSource } from '../shared/types'
import { systemFetch } from './netFetch'

interface SearchOptions {
  provider: SearchProvider
  apiKey?: string
  searxngUrl?: string
  aiSearchBaseUrl?: string
  aiSearchModel?: string
  aiSearchApiKey?: string
  aiSearchExtraBody?: string
  fallbackBaseUrl?: string
  fallbackModel?: string
  fallbackApiKey?: string
  signal?: AbortSignal
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function unwrapDuckDuckGoUrl(rawHref: string): string {
  try {
    const normalized = rawHref.startsWith('//') ? `https:${rawHref}` : rawHref
    const url = new URL(normalized, 'https://html.duckduckgo.com')
    const uddg = url.searchParams.get('uddg')
    if (uddg) return uddg
    return url.toString()
  } catch {
    return rawHref
  }
}

const BROWSER_USER_AGENT =
  process.platform === 'darwin'
    ? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'
    : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36'

async function searchDuckDuckGo(query: string, signal?: AbortSignal): Promise<SearchSource[]> {
  const body = new URLSearchParams({ q: query, kl: 'wt-wt' }).toString()
  const resp = await systemFetch('https://html.duckduckgo.com/html/', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': BROWSER_USER_AGENT
    },
    body,
    signal
  })
  if (!resp.ok) {
    throw new Error(`DuckDuckGo 搜索失败 (${resp.status})`)
  }
  const html = await resp.text()
  const results: SearchSource[] = []

  const linkRegex = /<a[^>]*class="[^"]*result__a[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
  const snippetRegex = /<a[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>|<div[^>]*class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/div>/gi

  const links: Array<{ url: string; title: string }> = []
  let m: RegExpExecArray | null
  while ((m = linkRegex.exec(html)) !== null && links.length < 6) {
    const url = unwrapDuckDuckGoUrl(decodeHtmlEntities(m[1]))
    const title = decodeHtmlEntities(m[2])
    if (url.startsWith('http') && title) {
      links.push({ url, title })
    }
  }

  const snippets: string[] = []
  while ((m = snippetRegex.exec(html)) !== null && snippets.length < 6) {
    snippets.push(decodeHtmlEntities(m[1] || m[2] || ''))
  }

  for (let i = 0; i < Math.min(links.length, 5); i++) {
    results.push({
      title: links[i].title,
      url: links[i].url,
      snippet: snippets[i] || ''
    })
  }
  return results
}

async function searchBaidu(
  query: string,
  apiKey: string,
  signal?: AbortSignal
): Promise<SearchSource[]> {
  if (apiKey.trim()) {
    const resp = await systemFetch('https://qianfan.baidubce.com/v2/ai_search/web_search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey.trim()}`
      },
      body: JSON.stringify({
        messages: [{ role: 'user', content: query }],
        search_source: 'baidu_search_v2',
        resource_type_filter: [{ type: 'web', top_k: 5 }]
      }),
      signal
    })
    if (!resp.ok) throw new Error(`百度千帆搜索请求失败 (${resp.status})`)
    const data = (await resp.json()) as {
      references?: Array<{ title?: string; url?: string; content?: string; snippet?: string }>
    }
    return (data.references ?? []).slice(0, 5).map((r) => ({
      title: r.title || r.url || '百度搜索结果',
      url: r.url || '',
      snippet: (r.content || r.snippet || '').slice(0, 420)
    }))
  }

  const resp = await systemFetch(`https://www.baidu.com/s?wd=${encodeURIComponent(query)}&rn=8`, {
    headers: {
      'User-Agent': BROWSER_USER_AGENT,
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
    },
    signal
  })
  if (!resp.ok) {
    throw new Error(`百度网页搜索失败 (${resp.status})`)
  }
  const html = await resp.text()
  if (html.includes('wappass.baidu.com') || html.includes('安全验证')) {
    throw new Error('百度网页触发人机校验，请在设置中填写百度千帆 API Key 或切换其他搜索引擎')
  }

  const results: SearchSource[] = []
  const containerRegex =
    /<div[^>]*class="[^"]*result\b[^"]*c-container[^"]*"[\s\S]*?<h3[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<span[^>]*class="[^"]*content-right[^"]*"[^>]*>|<div[^>]*class="[^"]*c-abstract[^"]*"[^>]*>)([\s\S]*?)(?:<\/span>|<\/div>)/gi
  let match: RegExpExecArray | null
  while ((match = containerRegex.exec(html)) !== null && results.length < 5) {
    const url = decodeHtmlEntities(match[1])
    const title = decodeHtmlEntities(match[2])
    const snippet = decodeHtmlEntities(match[3])
    if (url.startsWith('http') && title) {
      results.push({ title, url, snippet: snippet.slice(0, 420) })
    }
  }

  if (results.length === 0) {
    const headingRegex = /<h3[^>]*class="[^"]*(?:t|c-title)[^"]*"[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi
    while ((match = headingRegex.exec(html)) !== null && results.length < 5) {
      const url = decodeHtmlEntities(match[1])
      const title = decodeHtmlEntities(match[2])
      if (url.startsWith('http') && title) {
        results.push({ title, url, snippet: '' })
      }
    }
  }

  if (results.length === 0) {
    throw new Error('未能从百度网页提取结果，建议在设置中填写百度千帆 API Key')
  }
  return results
}

function buildCompletionsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '')
  if (trimmed.endsWith('/chat/completions')) return trimmed
  return `${trimmed}/chat/completions`
}

async function searchCustomAi(query: string, opts: SearchOptions): Promise<SearchSource[]> {
  const baseUrl = (opts.aiSearchBaseUrl || opts.fallbackBaseUrl || '').trim()
  const model = (opts.aiSearchModel || opts.fallbackModel || '').trim()
  const apiKey = (opts.aiSearchApiKey || opts.fallbackApiKey || '').trim()

  if (!baseUrl || !model) {
    throw new Error('自定义 AI 搜索未配置接口地址或模型名称')
  }

  let extraBody: Record<string, unknown> = {}
  if (opts.aiSearchExtraBody && opts.aiSearchExtraBody.trim()) {
    try {
      const parsed = JSON.parse(opts.aiSearchExtraBody.trim())
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        extraBody = parsed as Record<string, unknown>
      }
    } catch {
      throw new Error('自定义 AI 搜索「附加请求参数 JSON」格式无效')
    }
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`

  const resp = await systemFetch(buildCompletionsUrl(baseUrl), {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...extraBody,
      model,
      stream: false,
      ...(isReasoningModel(model) ? {} : { temperature: 0.2 }),
      messages: [
        {
          role: 'system',
          content:
            '你是联网检索助手。请基于最新公开资料检索并提炼与问题相关的关键事实，尽可能附上原始来源 Markdown 链接 [来源标题](https://...)。'
        },
        {
          role: 'user',
          content: query
        }
      ]
    }),
    signal: opts.signal
  })

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '')
    throw new Error(`自定义 AI 搜索请求失败 (${resp.status})${errText ? `：${errText.slice(0, 120)}` : ''}`)
  }

  const data = (await resp.json()) as {
    citations?: Array<string | { title?: string; url?: string; snippet?: string }>
    search_results?: Array<{ title?: string; url?: string; snippet?: string; content?: string }>
    choices?: Array<{
      message?: {
        content?: string
        annotations?: Array<{ url_citation?: { title?: string; url?: string } }>
      }
    }>
  }

  const sources: SearchSource[] = []
  const seenUrls = new Set<string>()
  const pushSource = (src: SearchSource): void => {
    const url = src.url.trim()
    if (url && seenUrls.has(url)) return
    if (url) seenUrls.add(url)
    sources.push({
      title: src.title.trim() || url || 'AI 联网检索摘要',
      url: url || buildCompletionsUrl(baseUrl),
      snippet: src.snippet.trim().slice(0, 480)
    })
  }

  for (const item of data.search_results ?? []) {
    pushSource({
      title: item.title || item.url || '网络资料',
      url: item.url || '',
      snippet: item.snippet || item.content || ''
    })
  }

  for (const cite of data.citations ?? []) {
    if (typeof cite === 'string') {
      pushSource({ title: cite, url: cite, snippet: '' })
    } else if (cite && typeof cite === 'object') {
      pushSource({
        title: cite.title || cite.url || '引用来源',
        url: cite.url || '',
        snippet: cite.snippet || ''
      })
    }
  }

  const msg = data.choices?.[0]?.message
  for (const ann of msg?.annotations ?? []) {
    if (ann?.url_citation?.url) {
      pushSource({
        title: ann.url_citation.title || ann.url_citation.url,
        url: ann.url_citation.url,
        snippet: ''
      })
    }
  }

  const summaryContent = (msg?.content ?? '').trim()
  const mdLinkRegex = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g
  let m: RegExpExecArray | null
  while ((m = mdLinkRegex.exec(summaryContent)) !== null && sources.length < 6) {
    pushSource({
      title: m[1],
      url: m[2],
      snippet: summaryContent.slice(0, 360)
    })
  }

  if (summaryContent) {
    if (sources.length === 0) {
      pushSource({
        title: `AI 检索摘要 (${model})`,
        url: buildCompletionsUrl(baseUrl),
        snippet: summaryContent.slice(0, 900)
      })
    } else if (!sources[0].snippet) {
      sources[0].snippet = summaryContent.slice(0, 480)
    }
  }

  return sources.slice(0, 5)
}

async function searchTavily(
  query: string,
  apiKey: string,
  signal?: AbortSignal
): Promise<SearchSource[]> {
  if (!apiKey) throw new Error('未配置 Tavily Search API Key，请在设置中填写或切换其他引擎')
  const resp = await systemFetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: apiKey,
      query,
      search_depth: 'basic',
      max_results: 5
    }),
    signal
  })
  if (!resp.ok) throw new Error(`Tavily 搜索请求失败 (${resp.status})`)
  const data = (await resp.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>
  }
  return (data.results ?? []).slice(0, 5).map((r) => ({
    title: r.title || r.url || '参考资料',
    url: r.url || '',
    snippet: (r.content || '').slice(0, 420)
  }))
}

async function searchSerper(
  query: string,
  apiKey: string,
  signal?: AbortSignal
): Promise<SearchSource[]> {
  if (!apiKey) throw new Error('未配置 Serper API Key，请在设置中填写或切换其他引擎')
  const resp = await systemFetch('https://google.serper.dev/search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-API-KEY': apiKey
    },
    body: JSON.stringify({ q: query, num: 5 }),
    signal
  })
  if (!resp.ok) throw new Error(`Serper 搜索请求失败 (${resp.status})`)
  const data = (await resp.json()) as {
    organic?: Array<{ title?: string; link?: string; snippet?: string }>
  }
  return (data.organic ?? []).slice(0, 5).map((r) => ({
    title: r.title || r.link || '参考资料',
    url: r.link || '',
    snippet: r.snippet || ''
  }))
}

async function searchBocha(
  query: string,
  apiKey: string,
  signal?: AbortSignal
): Promise<SearchSource[]> {
  if (!apiKey) throw new Error('未配置 Bocha API Key，请在设置中填写或切换其他引擎')
  const resp = await systemFetch('https://api.bochaai.com/v1/web-search', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`
    },
    body: JSON.stringify({
      query,
      summary: true,
      count: 5
    }),
    signal
  })
  if (!resp.ok) throw new Error(`Bocha 搜索请求失败 (${resp.status})`)
  const data = (await resp.json()) as {
    data?: {
      webPages?: {
        value?: Array<{ name?: string; url?: string; snippet?: string; summary?: string }>
      }
    }
  }
  return (data.data?.webPages?.value ?? []).slice(0, 5).map((r) => ({
    title: r.name || r.url || '参考资料',
    url: r.url || '',
    snippet: (r.summary || r.snippet || '').slice(0, 420)
  }))
}

async function searchSearxng(
  query: string,
  baseUrl: string,
  signal?: AbortSignal
): Promise<SearchSource[]> {
  const endpoint = baseUrl.replace(/\/+$/, '')
  const url = `${endpoint}/search?q=${encodeURIComponent(query)}&format=json`
  const resp = await systemFetch(url, { signal })
  if (!resp.ok) throw new Error(`SearXNG 搜索请求失败 (${resp.status})`)
  const data = (await resp.json()) as {
    results?: Array<{ title?: string; url?: string; content?: string }>
  }
  return (data.results ?? []).slice(0, 5).map((r) => ({
    title: r.title || r.url || '参考资料',
    url: r.url || '',
    snippet: (r.content || '').slice(0, 420)
  }))
}

export async function performWebSearch(
  query: string,
  opts: SearchOptions
): Promise<SearchSource[]> {
  const cleanQuery = query.trim().slice(0, 220)
  if (!cleanQuery) return []

  switch (opts.provider) {
    case 'baidu':
      return searchBaidu(cleanQuery, opts.apiKey ?? '', opts.signal)
    case 'custom-ai':
      return searchCustomAi(cleanQuery, opts)
    case 'tavily':
      return searchTavily(cleanQuery, opts.apiKey ?? '', opts.signal)
    case 'serper':
      return searchSerper(cleanQuery, opts.apiKey ?? '', opts.signal)
    case 'bocha':
      return searchBocha(cleanQuery, opts.apiKey ?? '', opts.signal)
    case 'searxng':
      return searchSearxng(cleanQuery, opts.searxngUrl || 'http://localhost:8080', opts.signal)
    case 'duckduckgo':
    default:
      return searchDuckDuckGo(cleanQuery, opts.signal)
  }
}
