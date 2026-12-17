/// <reference lib="dom" />
/// <reference lib="dom.iterable" />
import { createHash, randomUUID } from "node:crypto";
import { DOMParser, parseHTML } from "linkedom";
import type { SitePlatform } from "../../shared/sites/platform";

export const nodeSitePlatform: SitePlatform = {
  parseHtml: (html) => parseHTML(html).document as unknown as Document,
  parseXml: (xml) => new DOMParser().parseFromString(xml, "text/xml") as unknown as Document,
  sha256Hex: (data) => createHash("sha256").update(data).digest("hex"),
  randomUuid: () => randomUUID(),
  decodeUtf8: (bytes) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("utf8"),
  encodeUtf8: (text) => Buffer.from(text, "utf8"),
  decodeBase64: (b64) => Buffer.from(b64, "base64"),
};
