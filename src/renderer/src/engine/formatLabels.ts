import type { DocFormat } from "../../../shared/types";

export const formatLabels = {
  pdf: "PDF",
  md: "Markdown",
  docx: "Word",
  txt: "TXT",
  epub: "EPUB",
  html: "DocSite",
  comic: "漫画",
} satisfies Record<DocFormat, string>;

export function shortFormatLabel(format: DocFormat): string {
  return format === "html" || format === "comic"
    ? formatLabels[format]
    : format.toUpperCase();
}
