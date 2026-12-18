import type { ComicDiscoveryItem, ComicDiscoveryPage, SuwayomiSourceInfo } from '../types'

export const SUWAYOMI_ALL_SUB_VALUE = '__all_sub__'
export const SUWAYOMI_LANG_SUB_PREFIX = '__lang__:'
const AGGREGATE_GROUP_KEY = '__aggregate__'
const LANG_PRIORITY = ['zh', 'all', 'en', 'ja', 'ko']

const LANG_LABELS: Record<string, string> = {
  zh: '中文',
  all: '多语言',
  en: '英语',
  ja: '日语',
  ko: '韩语',
  fr: '法语',
  de: '德语',
  es: '西班牙语',
  pt: '葡萄牙语',
  ru: '俄语',
  vi: '越南语',
  th: '泰语',
  id: '印尼语',
  it: '意大利语',
  ar: '阿拉伯语',
  tr: '土耳其语',
  pl: '波兰语',
  uk: '乌克兰语',
  nl: '荷兰语',
  other: '其他语言'
}

export interface SuwayomiSubSourceOption {
  value: string
  label: string
  group: string
  keywords: string
}

export interface SuwayomiSubSourceGroup {
  key: string
  label: string
  count: number
  options: SuwayomiSubSourceOption[]
}

export function isSuwayomiAggregateSelector(selector: string | null | undefined): boolean {
  return !selector || selector === SUWAYOMI_ALL_SUB_VALUE || selector.startsWith(SUWAYOMI_LANG_SUB_PREFIX)
}

export function normalizeSuwayomiLangGroup(rawLang: string | null | undefined): string {
  const raw = (rawLang ?? '').trim().toLowerCase()
  if (!raw) return 'other'
  if (raw === 'all') return 'all'
  if (raw === 'zh' || raw.startsWith('zh-')) return 'zh'
  const base = raw.split(/[-_]/)[0]
  if (!base) return 'other'
  if (base === 'jp') return 'ja'
  return base
}

export function getSuwayomiLangLabel(groupKey: string): string {
  return LANG_LABELS[groupKey] ?? groupKey.toUpperCase()
}

function languageRank(groupKey: string): number {
  const index = LANG_PRIORITY.indexOf(groupKey)
  if (index >= 0) return index
  return groupKey === 'other' ? 1000 : 100
}

function compareGroupKeys(a: string, b: string): number {
  const rankDiff = languageRank(a) - languageRank(b)
  if (rankDiff !== 0) return rankDiff
  return getSuwayomiLangLabel(a).localeCompare(getSuwayomiLangLabel(b), 'zh-CN')
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

export function formatSuwayomiSourceLabel(source: SuwayomiSourceInfo): string {
  const lang = (source.lang ?? '').trim()
  const display = (source.displayName || source.name || source.id).trim()
  const stripped = lang
    ? display.replace(new RegExp(`\\s*\\(${escapeRegExp(lang)}\\)\\s*$`, 'i'), '').trim()
    : display
  return stripped || source.id
}

function labelGroupSources(list: SuwayomiSourceInfo[]): Array<{ source: SuwayomiSourceInfo; label: string }> {
  const bases = list.map((source) => ({ source, base: formatSuwayomiSourceLabel(source) }))
  const counts = new Map<string, number>()
  for (const item of bases) counts.set(item.base, (counts.get(item.base) ?? 0) + 1)
  return bases.map(({ source, base }) => {
    if ((counts.get(base) ?? 0) < 2) return { source, label: base }
    const lang = source.lang.toLowerCase()
    const tag = /hans|cn/.test(lang) ? ' 简' : /hant|tw|hk/.test(lang) ? ' 繁' : ` ${source.lang}`
    return { source, label: `${base}${tag}` }
  })
}

export function buildSuwayomiSubSourceGroups(
  sources: SuwayomiSourceInfo[],
  defaultLangs: string[] = []
): { groups: SuwayomiSubSourceGroup[]; defaultValue: string } {
  const byGroup = new Map<string, SuwayomiSourceInfo[]>()
  for (const source of sources) {
    const key = normalizeSuwayomiLangGroup(source.lang)
    byGroup.set(key, [...(byGroup.get(key) ?? []), source])
  }
  const groups: SuwayomiSubSourceGroup[] = []
  if (sources.length > 1) {
    groups.push({
      key: AGGREGATE_GROUP_KEY,
      label: '聚合',
      count: sources.length,
      options: [{ value: SUWAYOMI_ALL_SUB_VALUE, label: '全部子源', group: '聚合', keywords: '全部 子源 all 聚合' }]
    })
  }
  for (const key of [...byGroup.keys()].sort(compareGroupKeys)) {
    const list = byGroup.get(key) ?? []
    const langLabel = getSuwayomiLangLabel(key)
    const header = `${langLabel} · ${list.length}`
    const options: SuwayomiSubSourceOption[] = []
    if (list.length >= 2) {
      options.push({ value: `${SUWAYOMI_LANG_SUB_PREFIX}${key}`, label: `全部${langLabel}`, group: header, keywords: `全部 ${langLabel} ${key} all` })
    }
    const labelled = labelGroupSources(list).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'))
    for (const { source, label } of labelled) {
      options.push({
        value: source.id,
        label,
        group: header,
        keywords: `${label} ${source.displayName} ${source.name} ${source.lang} ${langLabel}`
      })
    }
    groups.push({ key, label: header, count: list.length, options })
  }

  const preferredKey = defaultLangs.map(normalizeSuwayomiLangGroup).find((key) => byGroup.has(key))
  const pick = (key: string): string => {
    const list = byGroup.get(key) ?? []
    return list.length >= 2 ? `${SUWAYOMI_LANG_SUB_PREFIX}${key}` : list[0]?.id ?? SUWAYOMI_ALL_SUB_VALUE
  }
  let defaultValue: string
  if (preferredKey) defaultValue = pick(preferredKey)
  else if (byGroup.has('zh')) defaultValue = pick('zh')
  else if (sources.length > 1) defaultValue = SUWAYOMI_ALL_SUB_VALUE
  else defaultValue = sources[0]?.id ?? SUWAYOMI_ALL_SUB_VALUE
  return { groups, defaultValue }
}

export function resolveSuwayomiTargetSources(
  sources: SuwayomiSourceInfo[],
  selector: string | null | undefined,
  defaultLangs: string[] = []
): SuwayomiSourceInfo[] {
  const byName = (a: SuwayomiSourceInfo, b: SuwayomiSourceInfo) =>
    (a.name || a.displayName).localeCompare(b.name || b.displayName, 'zh-CN')
  if (!selector || selector === SUWAYOMI_ALL_SUB_VALUE) {
    const preferred = new Set(defaultLangs.map(normalizeSuwayomiLangGroup))
    return [...sources].sort((a, b) => {
      const preferDiff = Number(!preferred.has(normalizeSuwayomiLangGroup(a.lang))) - Number(!preferred.has(normalizeSuwayomiLangGroup(b.lang)))
      if (preferDiff !== 0) return preferDiff
      const rankDiff = languageRank(normalizeSuwayomiLangGroup(a.lang)) - languageRank(normalizeSuwayomiLangGroup(b.lang))
      if (rankDiff !== 0) return rankDiff
      return byName(a, b)
    })
  }
  if (selector.startsWith(SUWAYOMI_LANG_SUB_PREFIX)) {
    const key = selector.slice(SUWAYOMI_LANG_SUB_PREFIX.length)
    return sources.filter((src) => normalizeSuwayomiLangGroup(src.lang) === key).sort(byName)
  }
  return sources.filter((src) => src.id === selector)
}

export function interleaveDiscoveryItems(pages: ComicDiscoveryPage[], maxPerPage?: number): ComicDiscoveryItem[] {
  const lists = pages.map((page) => page.items.slice(0, maxPerPage))
  const cursors = lists.map(() => 0)
  const seen = new Set<string>()
  const out: ComicDiscoveryItem[] = []
  let progressed = true
  while (progressed) {
    progressed = false
    lists.forEach((list, index) => {
      const item = list[cursors[index]]
      if (!item) return
      cursors[index] += 1
      progressed = true
      if (seen.has(item.url)) return
      seen.add(item.url)
      out.push(item)
    })
  }
  return out
}
