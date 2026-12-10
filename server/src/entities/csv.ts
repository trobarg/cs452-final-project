// Minimal CSV reading and writing (RFC 4180): quoted fields, doubled quotes,
// commas and line breaks inside quotes, CRLF or LF line endings.

const BOM = "﻿";

/** Quotes a field when it needs it. */
function field(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * Neutralizes text that a spreadsheet would run as a formula ("=", "+", "-",
 * "@", tab or carriage return at the start) by prefixing an apostrophe, which
 * spreadsheets display as plain text. Used for read-only columns only, so the
 * data people edit and import round-trips unchanged.
 */
export function asPlainText(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** Writes rows as CSV, starting with a byte-order mark so Excel reads it as UTF-8. */
export function toCsv(rows: string[][]): string {
  return BOM + rows.map((row) => row.map(field).join(",")).join("\r\n") + "\r\n";
}

/** Parses CSV text into rows of fields. Throws on an unterminated quote. */
export function parseCsv(text: string): string[][] {
  const input = text.startsWith(BOM) ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let value = "";
  let quoted = false;

  for (let i = 0; i < input.length; i++) {
    const c = input[i]!;
    if (quoted) {
      if (c === '"') {
        if (input[i + 1] === '"') {
          value += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        value += c;
      }
    } else if (c === '"' && value === "") {
      quoted = true;
    } else if (c === ",") {
      row.push(value);
      value = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && input[i + 1] === "\n") i++;
      row.push(value);
      rows.push(row);
      row = [];
      value = "";
    } else {
      value += c;
    }
  }
  if (quoted) throw new Error("The file ends inside a quoted field. Is it a complete CSV file?");
  if (value !== "" || row.length > 0) {
    row.push(value);
    rows.push(row);
  }
  // Drop blank lines (a row with a single empty field).
  return rows.filter((r) => !(r.length === 1 && r[0]!.trim() === ""));
}
