import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const extensions = {
  'windows-x64': ['exe'],
  'macos-arm64': ['dmg', 'zip'],
  'macos-x64': ['dmg', 'zip'],
  'linux-amd64': ['deb'],
  android: ['apk']
}

export function packageNames(target, version, commit = '') {
  if (!Object.hasOwn(extensions, target)) throw new Error(`Unknown package target: ${target}`)
  const suffix = commit ? `-${commit.slice(0, 12)}` : ''
  return extensions[target].map((ext) => `MoonBeam-${version}-${target}${suffix}.${ext}`)
}

function verifyTag(version, tag) {
  if (tag !== `v${version}`) {
    throw new Error(`Release tag ${tag} must match package.json version ${version} (v${version})`)
  }
}

export function verifyReleasePackages(names, version, tag, { draft = false, withManifest = false } = {}) {
  verifyTag(version, tag)
  const expected = Object.keys(extensions).flatMap((target) => packageNames(target, version))
  if (withManifest) expected.push('latest.json')
  const missing = draft ? [] : expected.filter((name) => !names.includes(name))
  const unexpected = names.filter((name) => !expected.includes(name))
  if (missing.length || unexpected.length) {
    throw new Error(`Release package list does not match. Missing: ${missing.join(', ')}. Unexpected: ${unexpected.join(', ')}.`)
  }
}

export function verifyReleaseInventory(assets, version, tag, options = {}) {
  verifyReleasePackages(assets.map((asset) => asset.name), version, tag, options)
  if (options.draft) return

  for (const { name, size, state } of assets) {
    if (state !== 'uploaded' || !Number.isSafeInteger(size) || size <= 0) {
      throw new Error(`Missing or incomplete upload: ${name}`)
    }
  }
}

export function computeFileSha256(filePath) {
  const hash = crypto.createHash('sha256')
  hash.update(fs.readFileSync(filePath))
  return hash.digest('hex')
}

// Draft release URLs can contain temporary identifiers. Pin public links to the tag instead.
export function buildUpdateManifest({ tagName, name, body, assets }, version, repo, options = {}) {
  const installers = assets.filter((asset) => asset.name !== 'latest.json')
  verifyReleaseInventory(installers, version, tagName)
  const base = `https://github.com/${repo}/releases`
  const tag = encodeURIComponent(tagName)
  const checksums = options.checksums ?? {}
  return {
    tag_name: tagName,
    name: name || tagName,
    body: body || '',
    html_url: `${base}/tag/${tag}`,
    assets: installers.map(({ name, size }) => {
      const sha256 =
        typeof checksums[name] === 'string' && /^[0-9a-f]{64}$/i.test(checksums[name])
          ? checksums[name].toLowerCase()
          : undefined
      return {
        name,
        size,
        browser_download_url: `${base}/download/${tag}/${encodeURIComponent(name)}`,
        ...(sha256 ? { sha256 } : {})
      }
    })
  }
}

function verifyFile(file) {
  const stat = fs.statSync(file, { throwIfNoEntry: false })
  if (!stat?.isFile() || stat.size === 0) throw new Error(`Missing or empty package: ${file}`)
}

function run() {
  const [mode, target] = process.argv.slice(2)
  const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8'))
  const tag = process.env.MOONBEAM_RELEASE_TAG || ''
  const output = 'ci-packages'

  if (mode === 'verify') {
    const names = fs.readdirSync(output)
    verifyReleasePackages(names, version, tag)
    for (const name of names) verifyFile(path.join(output, name))
    return
  }
  if (mode === 'manifest') {
    const release = JSON.parse(fs.readFileSync(0, 'utf8'))
    const repo = process.env.GITHUB_REPOSITORY
    if (!repo) throw new Error('Missing GITHUB_REPOSITORY')
    const checksums = {}
    if (fs.existsSync(output)) {
      for (const entry of fs.readdirSync(output)) {
        const filePath = path.join(output, entry)
        if (fs.statSync(filePath).isFile()) {
          checksums[entry] = computeFileSha256(filePath)
        }
      }
    }
    console.log(JSON.stringify(buildUpdateManifest(release, version, repo, { checksums }), null, 2))
    return
  }
  if (mode === 'verify-remote' && (target === 'draft' || target === 'uploaded')) {
    const { assets } = JSON.parse(fs.readFileSync(0, 'utf8'))
    verifyReleaseInventory(assets, version, tag, { draft: target === 'draft', withManifest: true })
    return
  }
  if (mode !== 'stage') {
    throw new Error('Usage: ci-packages.mjs stage <target> | verify | manifest | verify-remote <draft|uploaded>')
  }

  const commit = tag ? '' : process.env.GITHUB_SHA
  if (tag) verifyTag(version, tag)
  else if (!/^[0-9a-f]{40}$/.test(commit ?? '')) throw new Error('Expected a full GITHUB_SHA')

  const sourceNames = packageNames(target, version)
  const stagedNames = packageNames(target, version, commit)
  for (const name of sourceNames) verifyFile(path.join('dist', name))
  fs.mkdirSync(output, { recursive: true })
  for (const [index, name] of sourceNames.entries()) {
    fs.copyFileSync(path.join('dist', name), path.join(output, stagedNames[index]))
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run()
