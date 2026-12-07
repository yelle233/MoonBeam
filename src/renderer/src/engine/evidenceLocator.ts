import type { DocChunkInput, DocumentEvidence } from "../../../shared/types";
import type { FlowVirtualSection } from "./flowVirtualizer";

interface BlockRecord {
  sectionIndex: number;
  blockIndex: number;
  text: string;
  headingPath: string;
}

export function normalizeLocatorSpaces(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function computeViewportChunkIndex(params: {
  stage: HTMLElement | null;
  prose: HTMLElement | null;
  chunks: DocChunkInput[];
  scrollRatio: number;
}): number | undefined {
  const { stage, prose, chunks, scrollRatio } = params;
  if (!chunks.length) return undefined;

  const fallback = (): number =>
    Math.round(Math.max(0, Math.min(1, scrollRatio)) * (chunks.length - 1));

  if (!stage || !prose) return fallback();
  const stageRect = stage.getBoundingClientRect();
  if (stageRect.height <= 0) return fallback();

  const targetY = stageRect.top + stageRect.height / 3;
  const blocks = Array.from(
    prose.querySelectorAll("[data-block-index]"),
  ) as HTMLElement[];
  let bestEl: HTMLElement | null = null;
  let bestDist = Number.POSITIVE_INFINITY;

  for (const el of blocks) {
    const r = el.getBoundingClientRect();
    if (r.height <= 0 || r.bottom <= stageRect.top || r.top >= stageRect.bottom)
      continue;
    if (r.top <= targetY && r.bottom >= targetY) {
      bestEl = el;
      break;
    }
    const dist = targetY < r.top ? r.top - targetY : targetY - r.bottom;
    if (dist < bestDist) {
      bestDist = dist;
      bestEl = el;
    }
  }

  if (!bestEl) return fallback();
  const snippet = normalizeLocatorSpaces(bestEl.textContent ?? "").slice(0, 40);
  if (!snippet) return fallback();

  const matches = chunks.filter((chunk) =>
    normalizeLocatorSpaces(chunk.content).includes(snippet),
  );
  if (matches.length === 1) return matches[0].chunkIndex;
  if (matches.length > 1) {
    const targetApprox = fallback();
    let closest = matches[0];
    let minDiff = Math.abs(matches[0].chunkIndex - targetApprox);
    for (const candidate of matches.slice(1)) {
      const diff = Math.abs(candidate.chunkIndex - targetApprox);
      if (diff < minDiff) {
        minDiff = diff;
        closest = candidate;
      }
    }
    return closest.chunkIndex;
  }
  return fallback();
}

function matchesEvidenceAt(
  records: BlockRecord[],
  index: number,
  needle: string,
  firstParagraph: string,
): boolean {
  const rec = records[index];
  if (rec.text.includes(needle)) return true;
  // groupFlowBlocks merges consecutive short blocks with `\n\n`; check adjacent blocks when needle spans the gap
  if (
    firstParagraph &&
    firstParagraph.length < needle.length &&
    rec.text.includes(firstParagraph)
  ) {
    let combined = rec.text;
    for (
      let j = index + 1;
      j < records.length &&
      j <= index + 4 &&
      combined.length < needle.length + firstParagraph.length;
      j++
    ) {
      combined += " " + records[j].text;
      if (combined.includes(needle)) return true;
    }
  }
  return false;
}

export function locateEvidenceInSections(
  sections: FlowVirtualSection[],
  evidence: DocumentEvidence,
): { secIdx: number; blockIndex: number } | null {
  const needle = normalizeLocatorSpaces(evidence.excerpt).slice(0, 60);
  if (!needle || sections.length === 0 || typeof DOMParser === "undefined")
    return null;

  const firstParagraph = normalizeLocatorSpaces(
    evidence.excerpt.split(/\n\s*\n/)[0] ?? "",
  );
  const parser = new DOMParser();
  const headingStack: string[] = [];
  const records: BlockRecord[] = [];

  for (const sec of sections) {
    const doc = parser.parseFromString(
      `<!doctype html><html><body><div>${sec.html}</div></body></html>`,
      "text/html",
    );
    const root = doc.body?.firstElementChild;
    if (!root) continue;
    root
      .querySelectorAll("h1, h2, h3, h4, h5, h6, [data-block-index]")
      .forEach((el) => {
        if (/^h[1-6]$/i.test(el.tagName)) {
          const level = Number(el.tagName.slice(1));
          const headingText = normalizeLocatorSpaces(el.textContent ?? "");
          if (headingText) {
            headingStack.length = level - 1;
            headingStack[level - 1] = headingText;
          }
        }
        if (el.hasAttribute("data-block-index")) {
          const blockIndex = Number(
            el.getAttribute("data-block-index") ?? "-1",
          );
          const text = normalizeLocatorSpaces(el.textContent ?? "");
          if (blockIndex >= 0 && text) {
            records.push({
              sectionIndex: sec.index,
              blockIndex,
              text,
              headingPath: headingStack.filter(Boolean).join(" > "),
            });
          }
        }
      });
  }

  const targetHeading = evidence.headingPath
    ? normalizeLocatorSpaces(evidence.headingPath)
    : "";
  if (targetHeading) {
    const scoped: BlockRecord[] = [];
    for (let i = 0; i < records.length; i++) {
      if (records[i].headingPath !== targetHeading) continue;
      if (matchesEvidenceAt(records, i, needle, firstParagraph))
        scoped.push(records[i]);
    }
    if (scoped.length === 1) {
      return {
        secIdx: scoped[0].sectionIndex,
        blockIndex: scoped[0].blockIndex,
      };
    }
    if (scoped.length > 1) return null;
  }

  const wholePage: BlockRecord[] = [];
  for (let i = 0; i < records.length; i++) {
    if (matchesEvidenceAt(records, i, needle, firstParagraph))
      wholePage.push(records[i]);
  }
  if (wholePage.length === 1) {
    return {
      secIdx: wholePage[0].sectionIndex,
      blockIndex: wholePage[0].blockIndex,
    };
  }
  return null;
}
