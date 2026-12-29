/**
 * One cell of a CSV table. A text that a spreadsheet would take for a formula gets an apostrophe in
 * front: formulas in a file from someone else can open web pages and even start programs.
 */
export function csvCell(text: string, separator: string): string {
  const formula = /^[=+\-@\t\r]/.test(text) && !/^[+-]?(\d+[.,]?\d*|[.,]\d+)(e[+-]?\d+)?$/i.test(text);
  const s = formula ? `'${text}` : text;
  return s.includes(separator) || /["\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
