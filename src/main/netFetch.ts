// System-proxy-aware fetching for the main process.
//
// Node's global fetch (undici) ignores the operating system proxy configuration,
// so users behind corporate or system-wide proxies cannot reach GitHub, model
// providers, or search APIs. Electron's `net` module routes through Chromium's
// network stack, which honors the OS proxy settings. This module routes all
// remote main-process traffic through Electron `net` when available while
// keeping loopback traffic (Ollama, LM Studio, local SearXNG) on Node fetch,
// because Chromium may bypass or mishandle localhost in some proxy setups.
//
// NOTE: do NOT statically import `electron` here — Node-only tests load modules
// that depend on this file without the electron binary present.

export interface ElectronClientRequestLike {
  setHeader(name: string, value: string): void
  on(event: string, listener: (...args: any[]) => void): unknown
  followRedirect(): void
  abort(): void
  end(): void
}

export interface ElectronNetLike {
  fetch(
    input: string | Request,
    init?: RequestInit & { bypassCustomProtocolHandlers?: boolean }
  ): Promise<Response>
  request?: (options: {
    url: string
    method?: string
    redirect?: 'follow' | 'error' | 'manual'
  }) => ElectronClientRequestLike
}

let electronNet: ElectronNetLike | null = null

export function setElectronNet(netImpl: ElectronNetLike | null): void {
  electronNet = netImpl
}

export function isLoopbackUrl(rawUrl: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(rawUrl)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return true
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  return host === 'localhost' || host === '127.0.0.1' || host === '::1' || host.endsWith('.localhost')
}

function abortError(signal?: AbortSignal | null): Error {
  return (signal?.reason as Error | undefined) ?? new DOMException('The operation was aborted.', 'AbortError')
}

// Electron's net.fetch leaves Response.url empty after redirects and throws
// "Redirect was cancelled" with redirect: 'manual', which breaks release-tag
// extraction from HEAD /releases/latest. Drive a manual redirect chain through
// ClientRequest instead so the final URL is tracked accurately.
function headViaElectronRequest(
  netImpl: ElectronNetLike,
  url: string,
  init?: RequestInit
): Promise<Response> {
  return new Promise<Response>((resolve, reject) => {
    if (init?.signal?.aborted) {
      reject(abortError(init.signal))
      return
    }

    const req = netImpl.request!({ url, method: 'HEAD', redirect: 'manual' })
    new Headers(init?.headers).forEach((value, key) => req.setHeader(key, value))

    let finalUrl = url
    let redirects = 0
    let settled = false

    const signal = init?.signal ?? null
    const onAbortSignal = (): void => req.abort()
    signal?.addEventListener('abort', onAbortSignal, { once: true })

    const settle = (fn: () => void): void => {
      if (settled) return
      settled = true
      signal?.removeEventListener('abort', onAbortSignal)
      fn()
    }

    req.on('redirect', (_statusCode: number, _method: string, redirectUrl: string) => {
      redirects += 1
      if (redirects > 20) {
        req.abort()
        settle(() => reject(new Error('Too many redirects')))
        return
      }
      try {
        finalUrl = new URL(redirectUrl, finalUrl).href
      } catch {
        finalUrl = redirectUrl
      }
      // Electron ClientRequest contract: must synchronously follow or abort.
      req.followRedirect()
    })

    req.on('abort', () => {
      settle(() => reject(abortError(signal)))
    })

    req.on('error', (err: Error) => {
      settle(() => reject(err))
    })

    req.on('response', (res: {
      statusCode?: number
      headers?: Record<string, string | string[]>
      on(event: string, listener: (...args: any[]) => void): unknown
    }) => {
      const headers = new Headers()
      for (const [key, value] of Object.entries(res.headers ?? {})) {
        if (Array.isArray(value)) {
          for (const item of value) headers.append(key, item)
        } else if (typeof value === 'string') {
          headers.set(key, value)
        }
      }
      res.on('error', (err: Error) => {
        settle(() => reject(err))
      })
      res.on('data', () => {
        // HEAD responses carry no body; drain defensively.
      })
      res.on('end', () => {
        settle(() => {
          try {
            const response = new Response(null, {
              status: res.statusCode ?? 0,
              headers
            })
            Object.defineProperty(response, 'url', {
              value: finalUrl,
              enumerable: true,
              configurable: true
            })
            resolve(response)
          } catch (err) {
            reject(err)
          }
        })
      })
    })

    req.end()
  })
}

export const systemFetch: typeof fetch = (input, init) => {
  const rawUrl =
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url

  if (!electronNet || isLoopbackUrl(rawUrl)) {
    return globalThis.fetch(input, init)
  }

  const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()
  if (
    method === 'HEAD' &&
    electronNet.request &&
    init?.redirect !== 'manual' &&
    init?.redirect !== 'error'
  ) {
    return headViaElectronRequest(electronNet, rawUrl, init)
  }

  return electronNet.fetch(input instanceof URL ? input.href : input, {
    ...init,
    bypassCustomProtocolHandlers: true
  })
}
