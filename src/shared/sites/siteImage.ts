const IMAGE_MIMES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/svg+xml",
] as const;

// Byte-per-char view of the first bytes (latin1 semantics).
function latin1Head(bytes: Uint8Array, length: number): string {
  let head = "";
  const end = Math.min(length, bytes.length);
  for (let i = 0; i < end; i++) head += String.fromCharCode(bytes[i]);
  return head;
}

export function detectImageMime(bytes: Uint8Array): string | null {
  for (const mime of IMAGE_MIMES) {
    try {
      imageExtension(mime, bytes);
      return mime;
    } catch {
      // try next signature
    }
  }
  return null;
}

// Badge endpoints often have no extension. Use the response type and signature,
// never an external URL's filename, to choose the local image format.
export function imageExtension(mime: string, bytes: Uint8Array): string {
  const head = latin1Head(bytes, 12);
  switch (mime) {
    case "image/png":
      if (head.startsWith("\x89PNG\r\n\x1a\n")) return ".png";
      break;
    case "image/jpeg":
      if (head.startsWith("\xff\xd8\xff")) return ".jpg";
      break;
    case "image/gif":
      if (/^GIF8[79]a/.test(head)) return ".gif";
      break;
    case "image/webp":
      if (head.startsWith("RIFF") && head.slice(8) === "WEBP") return ".webp";
      break;
    case "image/bmp":
      if (head.startsWith("BM")) return ".bmp";
      break;
    case "image/svg+xml": {
      const prefix = new TextDecoder("utf-8")
        .decode(bytes.subarray(0, 8192))
        .replace(/^\uFEFF/, "")
        .trimStart();
      if (
        /^(?:<\?xml\s[^?]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE\s+svg(?:\s+[^>[<]*)?\s*(?:\[[\s\S]*?\]\s*)?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?=[\s/>])/i.test(
          prefix,
        )
      )
        return ".svg";
    }
  }
  throw new Error(`不支持的图片内容：${mime}`);
}
