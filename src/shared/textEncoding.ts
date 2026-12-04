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
    // Prefer GB18030 (superset of GBK/GB2312) unless another CJK candidate produced
    // meaningfully valid output when GB18030 threw or was not valid.
    const best = validCandidates[0]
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
