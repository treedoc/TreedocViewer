import { describe, expect, it } from 'vitest'
import { detectDefaultValueColumn, type TableColumn, type TableRow } from './TableUtil'

function makeColumns(fields: string[]): TableColumn[] {
  return fields.map(field => ({ field, header: field, sortable: true, filterable: true, visible: true }))
}

describe('detectDefaultValueColumn', () => {
  it('picks the non-timestamp numeric column with largest cardinality and skips internal row numbers', () => {
    const data: TableRow[] = Array.from({ length: 30 }, (_, i) => ({
      '#': i,
      timestamp: 1790813760 + i * 60,
      datetime_local: `2026-09-30T17:${String(i).padStart(2, '0')}:00-07:00`,
      steps: 10 + (i * 7) % 25,
      calories: i % 4,
      device_sid: 2198543224,
    }))
    const columns = makeColumns(['#', 'timestamp', 'datetime_local', 'steps', 'calories', 'device_sid'])

    expect(detectDefaultValueColumn(data, columns)).toBe('steps')
  })

  it('avoids low-cardinality integer enum and constant columns when no continuous metric exists', () => {
    const data: TableRow[] = Array.from({ length: 24 }, (_, i) => ({
      '#': i,
      timestamp: 1790813760 + i * 60,
      status_code: [200, 404, 500][i % 3],
      flag: i % 2,
      device_sid: 123456,
    }))
    const columns = makeColumns(['#', 'timestamp', 'status_code', 'flag', 'device_sid'])

    expect(detectDefaultValueColumn(data, columns)).toBeNull()
  })

  it('detects bounded integer metrics like SpO2 with >= 5 distinct values', () => {
    const data: TableRow[] = Array.from({ length: 40 }, (_, i) => ({
      timestamp: 1790813760 + i * 600,
      spo2: 95 + (i % 6),
      device_sid: 2198543224,
    }))
    const columns = makeColumns(['timestamp', 'spo2', 'device_sid'])

    expect(detectDefaultValueColumn(data, columns)).toBe('spo2')
  })

  it('accepts floating-point metrics even with few distinct values and small datasets', () => {
    const floatData: TableRow[] = Array.from({ length: 20 }, (_, i) => ({
      timestamp: `2026-10-01T00:${String(i).padStart(2, '0')}:00Z`,
      ratio: [0.25, 0.5, 0.75][i % 3],
    }))
    expect(detectDefaultValueColumn(floatData, makeColumns(['timestamp', 'ratio']))).toBe('ratio')

    const smallData: TableRow[] = [
      { day: '2026-10-01', cost: 10 },
      { day: '2026-10-02', cost: 20 },
      { day: '2026-10-03', cost: 30 },
    ]
    expect(detectDefaultValueColumn(smallData, makeColumns(['day', 'cost']))).toBe('cost')
  })

  it('skips hidden columns and explicitly excluded columns', () => {
    const data: TableRow[] = Array.from({ length: 20 }, (_, i) => ({
      ts: 1790813760 + i * 60,
      hiddenMetric: i * 10,
      visibleMetric: i * 3,
    }))
    const columns: TableColumn[] = [
      { field: 'ts', header: 'ts', sortable: true, filterable: true, visible: true },
      { field: 'hiddenMetric', header: 'hiddenMetric', sortable: true, filterable: true, visible: false },
      { field: 'visibleMetric', header: 'visibleMetric', sortable: true, filterable: true, visible: true },
    ]

    expect(detectDefaultValueColumn(data, columns)).toBe('visibleMetric')
    expect(detectDefaultValueColumn(data, columns, ['ts', 'visibleMetric'])).toBeNull()
  })
})
