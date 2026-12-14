import type { DocChunkInput } from './types'

export function groupFlowBlocks(blocks: Iterable<{ headingPath: string; text: string }>) {
  const chunks: DocChunkInput[] = []
  let currentText = ''
  let currentHeading = ''
  let chunkIndex = 0
  let totalChars = 0

  for (const b of blocks) {
    totalChars += b.text.length
    const headingChanged = b.headingPath !== currentHeading && currentText.length > 220
    const wouldOverflow = currentText.length + b.text.length > 820 && currentText.length > 120

    if (currentText && (headingChanged || wouldOverflow)) {
      chunks.push({
        chunkIndex: chunkIndex++,
        pageNumber: null,
        headingPath: currentHeading || null,
        content: currentText.trim()
      })
      currentText = ''
    }

    currentHeading = b.headingPath
    currentText += (currentText ? '\n\n' : '') + b.text
  }

  if (currentText.trim()) {
    chunks.push({
      chunkIndex: chunkIndex++,
      pageNumber: null,
      headingPath: currentHeading || null,
      content: currentText.trim()
    })
  }

  return { chunks, totalChars }
}
