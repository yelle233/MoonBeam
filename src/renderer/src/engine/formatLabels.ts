import type { DocFormat } from "../../../shared/types";

export const formatLabels = {
  pdf: "PDF",
  md: "Markdown",
  docx: "Word",
  txt: "TXT",
  epub: "EPUB",
  html: "DocSite",
} satisfies Record<DocFormat, string>;

export function shortFormatLabel(format: DocFormat): string {
  return format === "html" ? formatLabels.html : format.toUpperCase();
}
