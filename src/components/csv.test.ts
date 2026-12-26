import { describe, expect, it } from 'vitest'
import { csvCell, toCsv } from './csv'

describe('CSV cells', () => {
  it('quotes every cell and doubles inner quotes', () => {
    expect(toCsv([['a', 'say "hi"', 3], ['<5', '', 0]])).toBe('"a","say ""hi""","3"\n"<5","","0"')
  })
  it('defuses text a spreadsheet would run as a formula, but not numbers', () => {
    expect(csvCell('=HYPERLINK("x")')).toBe('"\'=HYPERLINK(""x"")"')
    expect(csvCell('+1 867 222 0001')).toBe('"\'+1 867 222 0001"')
    expect(csvCell('@SUM(A1)')).toBe('"\'@SUM(A1)"')
    expect(csvCell('-2')).toBe('"\'-2"')
    expect(csvCell(-2)).toBe('"-2"')
    expect(csvCell('Lives outside our catchment area')).toBe('"Lives outside our catchment area"')
  })
})
