export type DetectedTextEncoding =
  | 'utf-8'
  | 'utf-16le'
  | 'utf-16be'
  | 'gb18030'
  | 'big5'
  | 'shift_jis'
  | 'euc-kr'
  | 'windows-1252'

export type TextEncodingOption = 'auto' | DetectedTextEncoding

export const TEXT_ENCODING_OPTIONS: Array<{ value: TextEncodingOption; label: string }> = [
  { value: 'auto', label: '自动识别' },
  { value: 'utf-8', label: 'UTF-8' },
  { value: 'gb18030', label: '简体中文 (GB18030/GBK)' },
  { value: 'utf-16le', label: 'UTF-16 LE' },
  { value: 'utf-16be', label: 'UTF-16 BE' },
  { value: 'big5', label: '繁体中文 (Big5)' },
  { value: 'shift_jis', label: '日文 (Shift_JIS)' },
  { value: 'euc-kr', label: '韩文 (EUC-KR)' },
  { value: 'windows-1252', label: '西欧 (Windows-1252)' }
]

export const TEXT_ENCODING_LABELS: Record<TextEncodingOption, string> = Object.fromEntries(
  TEXT_ENCODING_OPTIONS.map((item) => [item.value, item.label])
) as Record<TextEncodingOption, string>

function stripBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text
}

function tryDecode(
  bytes: Uint8Array,
  encoding: string,
  fatal: boolean
): string | null {
  try {
    return new TextDecoder(encoding, { fatal }).decode(bytes)
  } catch {
    return null
  }
}

function looksLikeUtf16WithoutBom(bytes: Uint8Array): 'utf-16le' | 'utf-16be' | null {
  const sampleLen = Math.min(bytes.length, 4096)
  if (sampleLen < 8) return null
  let evenZeros = 0
  let oddZeros = 0
  const pairs = Math.floor(sampleLen / 2)
  for (let i = 0; i < pairs * 2; i += 2) {
    if (bytes[i] === 0) evenZeros++
    if (bytes[i + 1] === 0) oddZeros++
  }
  if (oddZeros / pairs > 0.25 && evenZeros / pairs < 0.05) return 'utf-16le'
  if (evenZeros / pairs > 0.25 && oddZeros / pairs < 0.05) return 'utf-16be'
  return null
}

function countReplacementChars(text: string): number {
  let count = 0
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 0xfffd) count++
  }
  return count
}

function countCjkChars(text: string): number {
  const matches = text.match(/[\u4E00-\u9FFF]/g)
  return matches ? matches.length : 0
}

const COMMON_HAN = new Set(
  '的一是不了人我在有他这为之大来以个中上们到说国和地也子时道出而要于就下得可你年生自会那后能对着事其里所去行过家十用发天如然作方成者多日都三小军二无同么经法当起与好看学进种将还分此心前面又定见只主没公从' +
  '這為來個們說國時於會後對著裡過發無麼經當與學進種將還見沒從開關長問現實點業書頭機東電話體題應樣動兩員間門愛讓給聽覺認難邊變寫讀歲買賣車馬'
)

// Share of non-ASCII characters that are typical for the script a legacy encoding is used for.
function scriptPlausibility(encoding: DetectedTextEncoding, text: string): number {
  let total = 0
  let common = 0
  let kana = 0
  let hangul = 0
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0
    if (code < 0x80) continue
    total++
    if (COMMON_HAN.has(ch)) common++
    else if (code >= 0x3040 && code <= 0x30ff) kana++
    else if (code >= 0xac00 && code <= 0xd7a3) hangul++
  }
  if (total < 12) return 0
  if (encoding === 'shift_jis') return kana / total >= 0.15 ? kana / total : 0
  if (encoding === 'euc-kr') return hangul / total >= 0.85 ? hangul / total : 0
  if (encoding === 'gb18030' || encoding === 'big5') return common / total >= 0.08 ? common / total : 0
  return 0
}

/**
 * Decodes raw text bytes with BOM inspection, strict UTF-8 validation, and fallback
 * probing across GB18030/GBK, UTF-16, Big5, Shift_JIS, EUC-KR, and Windows-1252.
 */
export function decodeTextBytes(
  bytes: Uint8Array,
  preferred: TextEncodingOption = 'auto'
): {
  text: string
  encoding: DetectedTextEncoding
  bomDetected: boolean
} {
  if (preferred && preferred !== 'auto') {
    const decoded = tryDecode(bytes, preferred, false) ?? new TextDecoder('utf-8').decode(bytes)
    return {
      text: stripBom(decoded),
      encoding: preferred,
      bomDetected: false
    }
  }

  // 1. BOM detection
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    const decoded = tryDecode(bytes.subarray(3), 'utf-8', false) ?? ''
    return { text: stripBom(decoded), encoding: 'utf-8', bomDetected: true }
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    const decoded = tryDecode(bytes.subarray(2), 'utf-16le', false) ?? ''
    return { text: stripBom(decoded), encoding: 'utf-16le', bomDetected: true }
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const decoded = tryDecode(bytes.subarray(2), 'utf-16be', false) ?? ''
    return { text: stripBom(decoded), encoding: 'utf-16be', bomDetected: true }
  }

  // 2. BOM-less UTF-16 heuristic
  const guessedUtf16 = looksLikeUtf16WithoutBom(bytes)
  if (guessedUtf16) {
    const decoded = tryDecode(bytes, guessedUtf16, true)
    if (decoded !== null) {
      return { text: stripBom(decoded), encoding: guessedUtf16, bomDetected: false }
    }
  }

  // 3. Strict UTF-8 check keeps valid UTF-8 documents bit-identical
  const strictUtf8 = tryDecode(bytes, 'utf-8', true)
  if (strictUtf8 !== null) {
    return { text: stripBom(strictUtf8), encoding: 'utf-8', bomDetected: false }
  }

  // 4. Probe legacy CJK / Western encodings
  const fallbackCandidates: DetectedTextEncoding[] = [
    'gb18030',
    'big5',
    'shift_jis',
    'euc-kr',
    'windows-1252'
  ]
  const validCandidates: Array<{ encoding: DetectedTextEncoding; text: string; cjk: number }> = []
  for (const enc of fallbackCandidates) {
    const decoded = tryDecode(bytes, enc, true)
    if (decoded !== null) {
      validCandidates.push({
        encoding: enc,
        text: stripBom(decoded),
        cjk: countCjkChars(decoded)
      })
    }
  }
  if (validCandidates.length > 0) {
    // GB18030 accepts almost any double-byte text, so it only wins outright when the result reads
    // like Chinese; otherwise the first candidate whose own script dominates is used.
    const best =
      validCandidates.find((item) => item.encoding === 'gb18030' && scriptPlausibility(item.encoding, item.text) > 0) ??
      validCandidates.find((item) => scriptPlausibility(item.encoding, item.text) > 0) ??
      validCandidates[0]
    return { text: best.text, encoding: best.encoding, bomDetected: false }
  }

  // 5. Final lossy fallback picking fewest replacement characters
  const gbLossy = stripBom(tryDecode(bytes, 'gb18030', false) ?? '')
  const utfLossy = stripBom(tryDecode(bytes, 'utf-8', false) ?? '')
  if (countReplacementChars(gbLossy) <= countReplacementChars(utfLossy)) {
    return { text: gbLossy, encoding: 'gb18030', bomDetected: false }
  }
  return { text: utfLossy, encoding: 'utf-8', bomDetected: false }
}
