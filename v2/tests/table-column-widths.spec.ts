import { expect, test, type Locator, type Page } from '@playwright/test'

const rows = [
  { ok: true, id: 1, details: { path: '/data/'.repeat(12) + 'inventory', total: 13 } },
  { ok: false, id: 2, details: { path: '/archive/'.repeat(4) + 'snapshot', total: 8 } },
]

test('fits nested JSON into the available width and keeps row numbers compact', async ({ page }) => {
  await page.setViewportSize({ width: 1000, height: 800 })
  await openTable(page, rows)
  const rowNumber = header(page, '#')
  const json = header(page, 'details')
  const originalNumberWidth = await width(rowNumber)
  const originalJsonWidth = await width(json)
  expect(originalNumberWidth).toBeLessThan(65)
  expect(originalJsonWidth).toBeGreaterThan(400)
  await expect.poll(() => tableFillsPane(page)).toBe(true)

  await page.setViewportSize({ width: 620, height: 800 })
  await expect.poll(() => width(json)).toBeLessThan(originalJsonWidth - 80)
  expect(await width(rowNumber)).toBe(originalNumberWidth)
  await expect.poll(() => tableFillsPane(page)).toBe(true)
})

test('fills the pane for a table of short values', async ({ page }) => {
  await openTable(page, [{ status: 'ok' }, { status: 'done' }])
  expect(await width(header(page, '#'))).toBeLessThan(65)
  await expect.poll(() => tableFillsPane(page)).toBe(true)
})

test('opens the JSON root from its braces without repeating the column name', async ({ page }) => {
  await openTable(page, rows)
  const tree = page.locator('.cell-tree').first()
  const root = tree.locator(':scope > .tree-node > .node-row')
  await expect(header(page, 'details')).toBeVisible()
  const jsonRoot = root.getByRole('link', { name: 'Open JSON node' })
  await expect(jsonRoot).toHaveText('{}')
  await root.getByRole('button', { name: 'Expand node' }).press('Enter')
  await expect(tree.getByText('path', { exact: true })).toBeVisible()

  await root.getByRole('button', { name: 'Collapse node' }).click()
  await expect(tree.getByText('path', { exact: true })).toHaveCount(0)

  await jsonRoot.click()
  await expect(header(page, '@key')).toBeVisible()
  await expect(page.locator('.key-link').getByText('path', { exact: true })).toBeVisible()
})

test('keeps short keys compact and remembers a resize after hiding another column', async ({ page }) => {
  await openTable(page, { a: rows[0], b: rows[1] })
  const key = header(page, '@key')
  const id = header(page, 'id')
  expect(await width(key)).toBeLessThan(85)
  const initialWidth = await width(id)

  const handle = await id.locator('[data-pc-section="columnresizer"]').boundingBox()
  expect(handle).not.toBeNull()
  const x = handle!.x + handle!.width / 2
  const y = handle!.y + handle!.height / 2
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + 70, y, { steps: 5 })
  await page.mouse.up()
  await expect.poll(() => width(id)).toBeGreaterThan(initialWidth + 60)
  const resizedWidth = await width(id)

  await header(page, 'ok').locator('.column-title').click()
  await page.locator('.p-popover .pi-eye-slash').click()
  await expect(header(page, 'ok')).toHaveCount(0)
  expect(await width(id)).toBe(resizedWidth)
  expect(await width(key)).toBeLessThan(85)
})

async function openTable(page: Page, data: unknown) {
  const params = new URLSearchParams({ data: JSON.stringify(data), option: '{maxPane:table}' })
  await page.goto('/?' + params)
  await expect(page.locator('.p-datatable-tbody .cell-outer').first()).toBeVisible()
}

async function tableFillsPane(page: Page) {
  return page.locator('.p-datatable-table-container').evaluate(el => {
    const table = el.querySelector('table')!
    return Math.abs(table.getBoundingClientRect().width - el.clientWidth) <= 1 &&
      el.scrollWidth <= el.clientWidth + 1
  })
}

function header(page: Page, name: string) {
  return page.locator('.p-datatable-thead th').filter({
    has: page.getByText(name, { exact: true }),
  })
}

async function width(cell: Locator) {
  return Math.round(await cell.evaluate(el => el.getBoundingClientRect().width))
}
