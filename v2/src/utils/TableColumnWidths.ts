import { TDNodeType, type TDNode } from 'treedoc'
import { getCellNode, getCellValue, type TableRow } from './TableUtil'

export const MIN_COLUMN_WIDTH = 46

const SAMPLE_HEAD = 8
const SAMPLE_SPREAD = 24
const SAMPLE_CHARS = 120
const CELL_PADDING = 10
const HEADER_CHROME = 31
const SCALAR_COMPACT_WIDTH = 180
const SCALAR_MAX_WIDTH = 640
const KEY_MAX_WIDTH = 170
const TREE_MIN_WIDTH = 208
const TREE_MAX_WIDTH = 720

type ColumnKind = 'row-number' | 'key' | 'value'
const FILL_ORDER = ['complex', 'long-value', 'value', 'key', 'manual'] as const

export interface ColumnWidth {
  minimum: number
  preferred: number
  kind: typeof FILL_ORDER[number]
}

export function sampleColumnRows(rows: readonly TableRow[]): TableRow[] {
  const sample = rows.slice(0, SAMPLE_HEAD)
  const head = sample.length
  const remaining = rows.length - head
  const spread = Math.min(remaining, SAMPLE_SPREAD)
  for (let i = 1; i <= spread; i++) {
    const index = head - 1 + Math.ceil(i * remaining / spread)
    sample.push(rows[index]!)
  }
  return sample
}

export function estimateColumnWidth(
  field: string,
  header: string,
  kind: ColumnKind,
  sample: readonly TableRow[],
  rowCount: number,
): ColumnWidth {
  const headerWidth = measureText(header, kind === 'key' ? 8 : 7.4) + HEADER_CHROME
  let valueWidth = kind === 'row-number' ? measureText(String(Math.max(0, rowCount - 1))) : 0
  let treeWidth = 0
  for (const row of sample) {
    const node = kind === 'value' ? getCellNode(row, field) : null
    if (node && node.type !== TDNodeType.SIMPLE) {
      treeWidth = Math.max(treeWidth, estimateTreeWidth(node))
    } else {
      valueWidth = Math.max(valueWidth, measureText(getCellValue(row, field)))
    }
  }

  const naturalWidth = Math.max(headerWidth, valueWidth + CELL_PADDING, MIN_COLUMN_WIDTH)
  if (treeWidth > 0) {
    return {
      minimum: TREE_MIN_WIDTH,
      preferred: Math.min(TREE_MAX_WIDTH, Math.max(280, naturalWidth, treeWidth)),
      kind: 'complex',
    }
  }

  if (kind !== 'value') {
    const width = Math.min(KEY_MAX_WIDTH, naturalWidth)
    return { minimum: width, preferred: width, kind: 'key' }
  }

  return {
    minimum: Math.min(SCALAR_COMPACT_WIDTH, naturalWidth),
    preferred: Math.min(SCALAR_MAX_WIDTH, naturalWidth),
    kind: naturalWidth > SCALAR_COMPACT_WIDTH ? 'long-value' : 'value',
  }
}

export function fitColumnWidths(specs: readonly ColumnWidth[], paneWidth: number): number[] {
  const widths = specs.map(spec => spec.minimum)
  let spare = paneWidth - widths.reduce((sum, width) => sum + width, 0)

  // Keep compact columns at their natural width. Give spare pixels to JSON
  // first, then to long scalar values, up to their sampled content widths.
  for (const kind of ['complex', 'long-value']) {
    let demand = specs.reduce((total, spec) => total + (spec.kind === kind ? spec.preferred - spec.minimum : 0), 0)
    let budget = Math.min(spare, demand)
    if (budget <= 0) continue
    for (const [index, spec] of specs.entries()) {
      if (spec.kind !== kind) continue
      const extra = spec.preferred - spec.minimum
      if (extra === 0) continue
      const share = Math.floor(budget * extra / demand)
      widths[index]! += share
      budget -= share
      demand -= extra
      spare -= share
    }
  }

  // Keep using the available space when every column has reached its estimate.
  // Prefer fields that benefit from a wider view and leave manual widths last.
  if (spare > 0) {
    for (const kind of FILL_ORDER) {
      const targets = specs.flatMap((spec, index) => spec.kind === kind ? [index] : [])
      if (targets.length === 0) continue
      for (const [i, index] of targets.entries()) {
        const share = Math.floor(spare / (targets.length - i))
        widths[index]! += share
        spare -= share
      }
      break
    }
  }

  return widths
}

function estimateTreeWidth(root: TDNode): number {
  let remaining = 20
  let width = 0

  function measureNode(node: TDNode, depth: number) {
    remaining--
    // Indentation, disclosure button or colon, and room for the row controls.
    const chrome = 38 + depth * 18
    const line = node.type === TDNodeType.SIMPLE
      ? measureText(node.key ?? '') + 8 + measureText(String(node.value ?? 'null'))
      : measureText(depth === 0 ? '{}' : (node.key ?? '')) + 40
    width = Math.max(width, chrome + line)

    if (depth >= 3) return
    for (const child of node.children?.slice(0, 6) ?? []) {
      if (remaining <= 0 || width >= TREE_MAX_WIDTH) break
      measureNode(child, depth + 1)
    }
  }

  measureNode(root, 0)
  return width
}

function measureText(text: string, charWidth = 8.6): number {
  let longest = 0
  let line = 0
  for (const char of text.slice(0, SAMPLE_CHARS)) {
    if (char === '\n' || char === '\r') {
      longest = Math.max(longest, line)
      line = 0
    } else if (char === '\t') {
      line += charWidth * 4
    } else {
      line += char.charCodeAt(0) < 0x2e80 ? charWidth : 14
    }
  }
  return Math.ceil(Math.max(longest, line))
}
