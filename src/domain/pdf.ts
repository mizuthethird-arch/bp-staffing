const LINES_PER_PAGE = 50;
const CHARS_PER_LINE = 110;
const BACKSLASH = String.fromCharCode(92);

function escapeText(line: string): string {
  const latin1 = [...line].map((char) => (char.charCodeAt(0) > 255 ? '?' : char)).join('');
  return latin1
    .replaceAll(BACKSLASH, BACKSLASH + BACKSLASH)
    .replaceAll('(', `${BACKSLASH}(`)
    .replaceAll(')', `${BACKSLASH})`);
}

/** Cuts a line at spaces so each part fits the page; a word longer than the page is cut inside. */
function wrap(line: string): string[] {
  const parts: string[] = [];
  let rest = line;
  while (rest.length > CHARS_PER_LINE) {
    const space = rest.lastIndexOf(' ', CHARS_PER_LINE);
    const end = space > 0 ? space : CHARS_PER_LINE;
    parts.push(rest.slice(0, end));
    rest = rest.slice(end).trimStart();
  }
  return [...parts, rest];
}

function pageStream(lines: string[]): string {
  const body = lines.map((line) => `(${escapeText(line)}) Tj T*`).join('\n');
  return `BT /F1 8 Tf 10 TL 30 810 Td\n${body}\nET`;
}

/** A plain A4 PDF of text lines in Helvetica, 50 lines a page, long lines wrapped. Characters outside Latin-1 become '?'. */
export function textPdf(text: string[]): Buffer {
  const lines = text.flatMap(wrap);
  const pages: string[][] = [];
  for (let i = 0; i < Math.max(lines.length, 1); i += LINES_PER_PAGE) pages.push(lines.slice(i, i + LINES_PER_PAGE));
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, i) => `${String(4 + i * 2)} 0 R`).join(' ')}] /Count ${String(pages.length)} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  for (const [i, page] of pages.entries()) {
    const stream = pageStream(page);
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${String(5 + i * 2)} 0 R >>`,
    );
    objects.push(`<< /Length ${String(Buffer.byteLength(stream, 'latin1'))} >>\nstream\n${stream}\nendstream`);
  }
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const [i, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${String(i + 1)} 0 obj\n${object}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`;
  out += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
