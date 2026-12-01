/**
 * The invoice PDF for automatic billing, written by hand so the site needs no PDF package.
 *
 * The design: the studio's mark and name at the top with the invoice number opposite, a very large "INVOICE"
 * with the date under it, who it is billed to and who it is from, the hours in a table with a pale grey
 * heading, the total in rose, how to pay beside the work it covers, and a sweep of dark grey and rose across
 * the foot of the page carrying the total time worked. The desktop app's invoice
 * (CWA-Manager, src/MyComponents/invoicePdf.tsx) is drawn to the same design.
 *
 * Text is set in the two fonts every PDF reader has built in (Helvetica and Helvetica Bold), so no font is
 * embedded. The mark is a small JPEG kept as text in logo.ts. A long list of work runs onto further pages.
 */

import { LOGO_JPEG_BASE64, LOGO_PIXELS } from "./logo";

const PAGE_W = 612;
const PAGE_H = 792;
const LEFT = 58;
const RIGHT = 554;
const BRAND = { name: "CodeWithAli", phone: "+1 (408) 690 4009", email: "unfold@codewithali.com", web: "codewithali.com" };
/** The colours, as PDF colour operands. */
const INK = "0.149 0.149 0.149";
const GREY = "0.42 0.42 0.42";
const ROSE = "0.788 0.522 0.522";
const RULE = "0.86 0.86 0.86";
const HEAD = "0.898 0.906 0.902";
const WAVE = "0.31 0.318 0.314";
const PALE = "0.961 0.933 0.933";
const WHITE = "1 1 1";
/** Nothing but the foot of the page is drawn lower than this, measured from the top. */
const FLOOR = 632;

/** Helvetica's advance widths for the printable ASCII characters (32 to 126), in thousandths of the font size. */
const WIDTHS = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778,
  667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584,
];

/** One piece of work the invoice covers. */
export interface PdfWorkLine {
  /** The day, as shown ("Dec 1"). */
  day: string;
  /** What was done. */
  text: string;
  /** How long it took. Not printed: the invoice shows the total time, not each entry's. */
  time?: string;
}

export interface InvoicePdfInput {
  invoiceId: number | string;
  /** The date on the invoice, as shown ("December 4, 2026"). */
  date: string;
  clientName: string;
  clientEmail?: string;
  /** What the invoice is for ("Revora, Nov 28 to Dec 4"). */
  title: string;
  /** The name of the one line being billed ("Hours, Nov 28 to Dec 4"). Defaults to "Hours". */
  lineName?: string;
  work: PdfWorkLine[];
  /** The total time worked, as shown ("4 h 43 min"). */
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

  /**
   * Draws one line of text.
   * @param s The text.
   * @param x Its left edge, or its right edge when `right` is set.
   * @param top How far its baseline is from the top of the page.
   * @param size The font size.
   * @param opts bold for the bold font, color as a PDF colour operand, right to end the text at x.
   */
  const text = (s: string, x: number, top: number, size: number, opts: { bold?: boolean; color?: string; right?: boolean } = {}) => {
    const t = plain(s);
    const left = opts.right ? x - textWidth(t, size, opts.bold) : x;
    ops.push(`BT /${opts.bold ? "F2" : "F1"} ${size} Tf ${opts.color ?? INK} rg ${left.toFixed(2)} ${(PAGE_H - top).toFixed(2)} Td ${lit(t)} Tj ET`);
  };
  /**
   * Draws a hairline across the page.
   * @param top How far it is from the top of the page.
   */
  const rule = (top: number) => ops.push(`${RULE} RG 0.75 w ${LEFT} ${(PAGE_H - top).toFixed(2)} m ${RIGHT} ${(PAGE_H - top).toFixed(2)} l S`);

  /** Draws the foot of the page: two pale arcs on the left, the dark sweep and the rose corner on the right, and the thank-you. */
  const foot = () => {
    ops.push(`${HEAD} rg 0 6 m 90 30 230 32 330 0 c 0 0 l f`);
    ops.push(`${PALE} rg 20 0 m 110 20 220 20 300 0 c f`);
    ops.push(`${WAVE} rg 612 132 m 560 70 420 52 230 0 c 612 0 l f`);
    ops.push(`${ROSE} rg 612 72 m 596 52 580 27 571 0 c 612 0 l f`);
    text(`Thank you for choosing ${BRAND.name}.`, LEFT, 757, 9.5);
  };
  /** Starts a page: the mark, the name and the number at the top, and the foot. */
  const newPage = () => {
    ops = [];
    pages.push(ops);
    ops.push(`q 43 0 0 43 ${LEFT} ${PAGE_H - 89} cm /Im1 Do Q`);
    text(BRAND.name, LEFT + 57, 61, 10.5, { bold: true });
    text(`NO. ${input.invoiceId}`, RIGHT, 61, 9, { right: true });
    foot();
  };

  newPage();

  // ── The title and the date ──
  text("INVOICE", LEFT - 2, 166, 48, { bold: true });
  text("Date:", LEFT, 198, 10.5, { bold: true });
  text(input.date, LEFT + 48, 198, 10.5, { color: GREY });
  rule(223);

  // ── Billed to, and from ──
  const FROM_X = 335;
  text("BILLED TO:", LEFT, 258, 8.5, { bold: true });
  text("FROM:", FROM_X, 258, 8.5, { bold: true });
  text(input.clientName, LEFT, 280, 11.5, { bold: true });
  text(BRAND.name, FROM_X, 280, 11.5, { bold: true });
  let leftTop = 298;
  if (input.clientEmail) {
    text(input.clientEmail, LEFT, leftTop, 9, { color: GREY });
    leftTop += 17;
  }
  for (const line of wrap(plain(input.title), 9, FROM_X - LEFT - 24).slice(0, 2)) {
    text(line, LEFT, leftTop, 9, { color: GREY });
    leftTop += 13;
  }
  text(BRAND.email, FROM_X, 298, 9, { color: GREY });
  text(BRAND.phone, FROM_X, 315, 9, { color: GREY });

  // ── The hours, under a pale heading ──
  const C = { qty: 399, price: 482, amount: 541 };
  ops.push(`${HEAD} rg ${LEFT} ${PAGE_H - 378} ${RIGHT - LEFT} 26 re f`);
  text("ITEM", LEFT + 14, 368, 8, { bold: true });
  text("QUANTITY", C.qty, 368, 8, { bold: true, right: true });
  text("PRICE", C.price, 368, 8, { bold: true, right: true });
  text("AMOUNT", C.amount, 368, 8, { bold: true, right: true });
  text("Software development services", LEFT + 14, 408, 10);
  text(`${input.hours} hrs`, C.qty, 408, 10, { right: true });
  text(`${input.rate}/hr`, C.price, 408, 9.5, { color: GREY, right: true });
  text(input.total, C.amount, 408, 10, { bold: true, right: true });
  rule(426);
  text(input.lineName ?? "Hours", LEFT + 14, 451, 9, { color: GREY });
  text("TOTAL", C.price - 12, 451, 8.5, { bold: true, right: true });
  text(input.total, C.amount, 451, 12, { bold: true, color: ROSE, right: true });
  rule(470);

  // ── How to pay, on the left ──
  text("PAYMENT METHOD:", LEFT, 504, 8.5, { bold: true });
  if (input.payUrl) {
    text("Pay online by card, through Stripe", LEFT + 106, 504, 9, { color: GREY });
    text(input.payUrl, LEFT + 106, 522, 9, { color: ROSE });
  } else {
    text("Please include the invoice number", LEFT + 106, 504, 9, { color: GREY });
    text("with your payment.", LEFT + 106, 518, 9, { color: GREY });
  }
  text("NOTE:", LEFT, 554, 8.5, { bold: true });
  text("Payment is due on receipt.", LEFT + 44, 554, 9, { color: GREY });

  // ── The work it covers, on the right: what was done, by day ──
  text("WORK COVERED", FROM_X, 504, 8.5, { bold: true });
  let top = 523;
  let dayX = FROM_X;
  let textX = FROM_X + 38;
  for (const row of input.work) {
    const lines = wrap(plain(row.text || "Work on the project"), 9, RIGHT - textX);
    // Keep a row together. When it would run into the foot, the list carries on across a new page.
    if (top + (lines.length - 1) * 12 > FLOOR) {
      newPage();
      dayX = LEFT;
      textX = LEFT + 44;
      text("WORK COVERED, CONTINUED", LEFT, 130, 8.5, { bold: true });
      top = 152;
      lines.splice(0, lines.length, ...wrap(plain(row.text || "Work on the project"), 9, RIGHT - textX));
    }
    text(row.day, dayX, top, 9, { color: GREY });
    for (const line of lines) {
      text(line, textX, top, 9, { color: GREY });
      top += 12;
    }
    top += 5.5;
  }

  // The total time worked, in white on the dark sweep at the foot of the last page.
  text(`${input.totalTime} total time worked`, RIGHT, 757, 9.5, { bold: true, color: WHITE, right: true });

  // ── Assemble the file ──
  // Objects: 1 catalog, 2 page tree, 3 and 4 the fonts, 5 the mark, then a page and its content stream for each page.
  const logo = Buffer.from(LOGO_JPEG_BASE64, "base64").toString("latin1");
  const objects: string[] = [];
  const kids = pages.map((_, i) => `${6 + i * 2} 0 R`).join(" ");
  objects[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objects[2] = `<< /Type /Pages /Kids [${kids}] /Count ${pages.length} >>`;
  objects[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>";
  objects[4] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>";
  objects[5] = `<< /Type /XObject /Subtype /Image /Width ${LOGO_PIXELS} /Height ${LOGO_PIXELS} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${logo.length} >>\nstream\n${logo}\nendstream`;
  pages.forEach((page, i) => {
    const stream = page.join("\n");
    objects[6 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << /Im1 5 0 R >> >> /Contents ${7 + i * 2} 0 R >>`;
    objects[7 + i * 2] = `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`;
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
