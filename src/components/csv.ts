// CSV downloads (the funder report, the audit log).

// A text cell a spreadsheet would read as a formula (=, +, -, @, tab or
// carriage return first) gets a leading apostrophe, so text typed into the
// platform (a reason, a label) can't run as one when the file is opened.
const FORMULA_START = /^[=+\-@\t\r]/

export function csvCell(c: string | number): string {
  const s = typeof c === 'number' ? String(c) : FORMULA_START.test(c) ? `'${c}` : c
  return `"${s.replace(/"/g, '""')}"`
}

export function toCsv(rows: (string | number)[][]): string {
  return rows.map((r) => r.map(csvCell).join(',')).join('\n')
}

export function downloadCsv(filename: string, rows: (string | number)[][]) {
  // The byte-order mark tells Excel the file is UTF-8, so names and
  // syllabics aren't garbled.
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob(['\uFEFF' + toCsv(rows)], { type: 'text/csv;charset=utf-8' }))
  a.download = filename
  a.click()
  URL.revokeObjectURL(a.href)
}
