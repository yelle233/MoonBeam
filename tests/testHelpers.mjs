import { readFileSync } from 'node:fs'
import { createServer } from 'vite'

export function createTestServer(options = {}) {
  return createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    ...options,
    server: { middlewareMode: true, hmr: false, ws: false, watch: null }
  })
}

export function readSource(relativePath) {
  return readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
}
