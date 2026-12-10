import { extractTextItems, getDocumentProxy } from "unpdf";

export interface ParsedPage {
  /** 1-based page number for PDFs; null for plain text files. */
  page: number | null;
  /** Lines of text in reading order. Table rows have cells joined with " | ". */
  lines: string[];
}

export class UserFacingError extends Error {}

const PDF_MAGIC = "%PDF-";

export type FileKind = "pdf" | "text";

/** Decides what a file is from its bytes and name; never trusts the declared MIME type alone. */
export function detectKind(buf: Buffer, filename: string): FileKind {
  if (buf.subarray(0, 1024).toString("latin1").includes(PDF_MAGIC)) return "pdf";
  const ext = filename.toLowerCase().split(".").pop();
  if (ext === "txt" || ext === "md" || ext === "markdown") {
    if (buf.includes(0)) throw new UserFacingError("This file looks binary, not text.");
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(buf);
    } catch {
      throw new UserFacingError("This text file isn't valid UTF-8.");
    }
    return "text";
  }
  if (ext === "pdf") throw new UserFacingError("This file has a .pdf name but isn't a valid PDF.");
  throw new UserFacingError("Only PDF, .txt and .md files are supported.");
}

export async function parseFile(buf: Buffer, kind: FileKind, maxPages: number): Promise<ParsedPage[]> {
  if (kind === "text") {
    const text = buf.toString("utf-8").replace(/\r\n?/g, "\n");
    return [{ page: null, lines: text.split("\n") }];
  }
  return parsePdf(buf, maxPages);
}

async function parsePdf(buf: Buffer, maxPages: number): Promise<ParsedPage[]> {
  let pdf;
  try {
    pdf = await getDocumentProxy(new Uint8Array(buf));
  } catch (err) {
    const name = (err as { name?: string }).name;
    if (name === "PasswordException") {
      throw new UserFacingError("This PDF is password-protected. Remove the password and upload it again.");
    }
    throw new UserFacingError("This PDF couldn't be read. It may be damaged.");
  }
  try {
    if (pdf.numPages > maxPages) {
      throw new UserFacingError(`This PDF has ${pdf.numPages} pages; the limit is ${maxPages}.`);
    }
    const { items } = await extractTextItems(pdf);
    const pages = items.map((pageItems, i) => ({ page: i + 1, lines: itemsToLines(pageItems) }));

    const chars = pages.reduce((n, p) => n + p.lines.join("").replace(/\s/g, "").length, 0);
    if (chars < 30 * pages.length) {
      throw new UserFacingError(
        "This PDF has little or no selectable text. It's probably scanned images, and scanned PDFs aren't supported yet.",
      );
    }
    return pages;
  } finally {
    await pdf.loadingTask.destroy();
  }
}

type Item = { str: string; x: number; y: number; width: number; height: number; fontSize: number };

/**
 * Rebuilds visual lines from positioned text items. PDFs store text as fragments with
 * coordinates, not lines or tables; plain extraction runs table cells together.
 * Fragments on the same baseline form one line; a wide horizontal gap means a new
 * column, written as " | " so a table row stays one readable line.
 */
export function itemsToLines(items: Item[]): string[] {
  const frags = items.filter((it) => it.str.trim().length > 0);
  if (!frags.length) return [];

  // Group by baseline, top of page first (PDF y grows upward).
  frags.sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Item[][] = [];
  for (const f of frags) {
    const row = rows[rows.length - 1];
    const tolerance = Math.max(2, (f.fontSize || 10) * 0.4);
    if (row && Math.abs(row[0]!.y - f.y) <= tolerance) row.push(f);
    else rows.push([f]);
  }

  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    let line = "";
    let prevEnd: number | null = null;
    for (const f of row) {
      const size = f.fontSize || 10;
      if (prevEnd !== null) {
        const gap = f.x - prevEnd;
        if (gap > size * 1.5) line += " | ";
        else if (gap > size * 0.15 && !line.endsWith(" ") && !f.str.startsWith(" ")) line += " ";
      }
      line += f.str;
      prevEnd = f.x + f.width;
    }
    return line.replace(/\s+/g, " ").trim();
  });
}
