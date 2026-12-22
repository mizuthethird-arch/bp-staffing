const FORMULA_START = /^(?:[=+@\t\r]|-(?!\d))/;

function cell(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}

/** Turns rows of text into CSV with CRLF line ends. A cell that a spreadsheet would run as a formula gets a leading quote. */
export function toCsv(rows: string[][]): string {
  return rows.map((row) => `${row.map(cell).join(',')}\r\n`).join('');
}
