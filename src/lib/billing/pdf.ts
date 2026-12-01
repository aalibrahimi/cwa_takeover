/**
 * The invoice PDF for automatic billing, written by hand so the site needs no PDF package.
 *
 * It draws one thing: a letter-size invoice with the studio's details, who it is for, each piece of work
 * with its day and time, the rate, and the total. Text is set in the two fonts every PDF reader has built in
 * (Helvetica and Helvetica Bold), so nothing is embedded. Long lists run onto further pages.
 */

const PAGE_W = 612;
const PAGE_H = 792;
const MARGIN = 54;
const BRAND = { name: "CodeWithAli", phone: "+1 (408) 690 4009", email: "unfold@codewithali.com", web: "codewithali.com" };
/** Crimson, grey and near-black as PDF colour operands. */
const RED = "0.725 0.110 0.110";
const GREY = "0.45 0.45 0.45";
const INK = "0.09 0.09 0.09";
const RULE = "0.88 0.88 0.88";

/** Helvetica's advance widths for the printable ASCII characters (32 to 126), in thousandths of the font size. */
const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

/** One piece of work on the invoice. */
export interface PdfWorkLine {
  /** The day, as shown ("Dec 1"). */
  day: string;
  /** What was done. */
  text: string;
  /** How long, as shown ("1 h 40 min"). */
  time: string;
}

export interface InvoicePdfInput {
  invoiceId: number | string;
  /** The date on the invoice, as shown ("December 4, 2026"). */
  date: string;
  clientName: string;
  clientEmail?: string;
  /** What the invoice is for ("Revora, Nov 28 to Dec 4"). */
  title: string;
  work: PdfWorkLine[];
  /** The total time, as shown ("4 h 43 min"). */
  totalTime: string;
  /** The billed hours, as shown ("4.72"). */
  hours: string;
  /** The hourly rate, as shown ("$35.00"). */
  rate: string;
  /** The total due, as shown ("$165.20"). */
  total: string;
  /** Where to pay online, if there is a link. */
  payUrl?: string;
}

/**
 * Makes text safe for the built-in fonts: curly quotes and long dashes become plain ones, and anything
 * outside Latin-1 becomes a question mark (the fonts have no glyph for it).
 * @param s The text.
 */
export function plain(s: string): string {
  return s
    .replace(/[‘’‚]/g, "'")
    .replace(/[“”„]/g, '"')
    .replace(/[–—−]/g, "-")
    .replace(/…/g, "...")
    .replace(/[   ]/g, " ")
    .replace(/[\r\n\t]+/g, " ")
    .replace(/[^\x20-\x7E\xA1-\xFF]/g, "?");
}

/**
 * How wide text is when set in Helvetica.
 * @param s The text, already made plain.
 * @param size The font size in points.
 * @param bold True for Helvetica Bold, whose letters are about a tenth wider. Digits and punctuation are the same width in both.
 */
export function textWidth(s: string, size: number, bold = false): number {
  let w = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    const base = c >= 32 && c <= 126 ? WIDTHS[c - 32] : 556;
    w += bold && ((c >= 65 && c <= 90) || (c >= 97 && c <= 122)) ? base * 1.1 + (base < 300 ? 30 : 0) : base;
  }
  return (w * size) / 1000;
}

/**
 * Breaks text into lines no wider than a column. A single word wider than the column is cut.
 * @param s The text, already made plain.
 * @param size The font size in points.
 * @param max The column's width in points.
 */
export function wrap(s: string, size: number, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (let word of s.split(" ").filter(Boolean)) {
    while (textWidth(word, size) > max) {
      let cut = word.length - 1;
      while (cut > 1 && textWidth(word.slice(0, cut), size) > max) cut--;
      if (line) lines.push(line);
      lines.push(word.slice(0, cut));
      line = "";
      word = word.slice(cut);
    }
    const next = line ? `${line} ${word}` : word;
    if (textWidth(next, size) > max) {
      lines.push(line);
      line = word;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

/** A text string as a PDF literal: backslashes and brackets escaped, Latin-1 above ASCII as octal. */
const lit = (s: string) =>
  `(${s.replace(/[\\()]/g, (m) => `\\${m}`).replace(/[\x80-\xFF]/g, (m) => `\\${m.charCodeAt(0).toString(8).padStart(3, "0")}`)})`;

/**
 * Builds the invoice PDF.
 * @param input What goes on the invoice. Amounts and times arrive already formatted.
 * @returns The PDF file's bytes.
 */
export function invoicePdf(input: InvoicePdfInput): Buffer {
  const pages: string[][] = [];
  let ops: string[] = [];
  let y = 0;

  /**
   * Draws one line of text.
   * @param s The text.
   * @param x Its left edge, or its right edge when `right` is set.
   * @param size The font size.
   * @param opts bold for the bold font, color as a PDF colour operand, right to end the text at x.
   */
  const text = (s: string, x: number, size: number, opts: { bold?: boolean; color?: string; right?: boolean } = {}) => {
    const t = plain(s);
    const left = opts.right ? x - textWidth(t, size, opts.bold) : x;
    ops.push(`BT /${opts.bold ? "F2" : "F1"} ${size} Tf ${opts.color ?? INK} rg ${left.toFixed(2)} ${y.toFixed(2)} Td ${lit(t)} Tj ET`);
  };
  /**
   * Draws a horizontal rule across the page at the current height.
   * @param color A PDF colour operand.
   * @param weight The line's thickness in points.
   */
  const rule = (color = RULE, weight = 0.75) => ops.push(`${color} RG ${weight} w ${MARGIN} ${y.toFixed(2)} m ${PAGE_W - MARGIN} ${y.toFixed(2)} l S`);
  const right = PAGE_W - MARGIN;
  /** The x positions of the work table's columns. */
  const COL = { day: MARGIN, text: MARGIN + 62, time: right };
  const textCol = COL.time - 86 - COL.text;

  /** Starts a page. The first carries the letterhead; later ones a short running head. */
  const newPage = () => {
    ops = [];
    pages.push(ops);
    y = PAGE_H - MARGIN;
    if (pages.length === 1) {
      ops.push(`${RED} rg ${MARGIN} ${(PAGE_H - 30).toFixed(2)} ${PAGE_W - MARGIN * 2} 3 re f`);
      text(BRAND.name, MARGIN, 18, { bold: true });
      text("Invoice", right, 24, { bold: true, right: true });
      y -= 16;
      text(`${BRAND.phone}  ·  ${BRAND.email}  ·  ${BRAND.web}`, MARGIN, 9, { color: GREY });
      text(`#${input.invoiceId}  ·  ${input.date}`, right, 10, { color: GREY, right: true });
    } else {
      text(`${BRAND.name}  ·  Invoice #${input.invoiceId}, continued`, MARGIN, 9, { color: GREY });
    }
    y -= 22;
  };
  /** Draws the work table's heading row. */
  const tableHead = () => {
    text("DAY", COL.day, 8, { bold: true, color: GREY });
    text("WORK", COL.text, 8, { bold: true, color: GREY });
    text("TIME", COL.time, 8, { bold: true, color: GREY, right: true });
    y -= 7;
    rule();
    y -= 15;
  };

  newPage();
  rule();
  y -= 20;
  text("INVOICE FOR", MARGIN, 8, { bold: true, color: GREY });
  text("PROJECT", MARGIN + 252, 8, { bold: true, color: GREY });
  y -= 14;
  text(input.clientName, MARGIN, 11);
  const titleLines = wrap(plain(input.title), 11, right - (MARGIN + 252));
  text(titleLines[0], MARGIN + 252, 11);
  y -= 14;
  if (input.clientEmail) text(input.clientEmail, MARGIN, 10, { color: GREY });
  if (titleLines[1]) text(titleLines[1], MARGIN + 252, 11);
  y -= 30;

  tableHead();
  for (const row of input.work) {
    const lines = wrap(plain(row.text || "Work"), 10, textCol);
    // Keep a row together: start a new page when it would not fit above the bottom margin.
    if (y - (lines.length - 1) * 13 < MARGIN + 20) {
      newPage();
      tableHead();
    }
    text(row.day, COL.day, 10, { color: GREY });
    text(row.time, COL.time, 10, { right: true });
    for (const line of lines) {
      text(line, COL.text, 10);
      y -= 13;
    }
    y -= 5;
  }

  // The totals need about 120 points; move them to a new page if there is less.
  if (y < MARGIN + 120) newPage();
  y -= 2;
  rule();
  y -= 20;
  text(`${input.totalTime} in total, billed as ${input.hours} hours at ${input.rate} an hour`, MARGIN, 10, { color: GREY });
  y -= 26;
  text("Total due", right - 110, 11, { color: GREY, right: true });
  text(input.total, right, 18, { bold: true, right: true });
  y -= 30;
  rule();
  y -= 18;
  text("Due upon receipt.", MARGIN, 10);
  if (input.payUrl) {
    y -= 14;
    text("Pay online:", MARGIN, 10, { color: GREY });
    text(input.payUrl, MARGIN + 58, 10, { color: RED });
  }

  // ── Assemble the file ──
  // Objects: 1 catalog, 2 page tree, 3 and 4 the fonts, then a page and its content stream for each page.
  const objects: string[] = [];
  const kids = pages.map((_, i) => `${5 + i * 2} 0 R`).join(" ");
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  pages.forEach((page, i) => {
    const stream = page.join("\n");
    objects[5 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`;
    objects[6 + i * 2] = `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`;
  });

  let out = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets: number[] = [];
  for (let n = 1; n < objects.length; n++) {
    offsets[n] = Buffer.byteLength(out, "latin1");
    out += `${n} 0 obj\n${objects[n]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let n = 1; n < objects.length; n++) out += `${String(offsets[n]).padStart(10, "0")} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}
