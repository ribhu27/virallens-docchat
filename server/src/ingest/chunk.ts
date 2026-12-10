import type { ParsedPage } from "./parse.ts";

export interface Chunk {
  page: number | null;
  content: string;
}

const TARGET = 1200;
const MAX_LINE = 2000;
const OVERLAP = 200;

const isTableRow = (line: string) => line.includes(" | ");

/**
 * Splits each page into chunks of whole lines. A chunk never spans two pages, so every
 * citation points at one page. Lines are never cut (except absurdly long ones), so a
 * table row stays together, and a chunk that starts inside a table repeats the table's
 * header row so the numbers keep their column names.
 */
export function chunkPages(pages: ParsedPage[]): Chunk[] {
  const chunks: Chunk[] = [];

  for (const { page, lines: rawLines } of pages) {
    const lines = rawLines.flatMap(splitLongLine).filter((l) => l.trim().length > 0);
    let current: string[] = [];
    let size = 0;
    let tableHeader: string | null = null;

    const flush = () => {
      const content = current.join("\n").trim();
      if (content) chunks.push({ page, content });
    };

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]!;
      const prev = lines[i - 1];
      if (isTableRow(line) && !(prev && isTableRow(prev))) tableHeader = line;
      if (!isTableRow(line)) tableHeader = null;

      if (size + line.length > TARGET && current.length) {
        flush();
        // Carry a little context into the next chunk.
        const carry: string[] = [];
        let carried = 0;
        for (let j = current.length - 1; j >= 0 && carried + current[j]!.length <= OVERLAP; j--) {
          carry.unshift(current[j]!);
          carried += current[j]!.length;
        }
        if (tableHeader && tableHeader !== line && !carry.includes(tableHeader)) carry.unshift(tableHeader);
        current = carry;
        size = carry.reduce((n, l) => n + l.length, 0);
      }
      current.push(line);
      size += line.length;
    }
    flush();
  }
  return chunks;
}

function splitLongLine(line: string): string[] {
  if (line.length <= MAX_LINE) return [line];
  const parts: string[] = [];
  let rest = line;
  while (rest.length > MAX_LINE) {
    let cut = rest.lastIndexOf(" ", MAX_LINE);
    if (cut < MAX_LINE / 2) cut = MAX_LINE;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}
