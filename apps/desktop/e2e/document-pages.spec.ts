import { expect, test, type Locator, type Page } from '@playwright/test'

// Use a real PDF. Drawing thousands of shapes keeps the page in flight
// long enough to press another key before the new canvas takes its place.
function report(count: number, dense = false) {
  const pages = Array.from({ length: count }, (_, i) => 4 + 2 * i)
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [' +
      pages.map((id) => id + ' 0 R').join(' ') +
      '] /Count ' +
      count +
      ' >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ]
  const shapes = dense
    ? Array.from(
        { length: 16000 },
        (_, i) =>
          (i % 300) + 25 + ' ' + (Math.floor(i / 300) + 90) + ' 0.3 0.5 re f ',
      ).join('')
    : ''
  for (const [i, id] of pages.entries()) {
    const title = (i % 2 ? 'Agenda' : 'Summary') + ' ' + (i + 1)
    const stream =
      'BT /F1 20 Tf 28 510 Td (' + title + ') Tj ET ' + (i ? shapes : '')
    objects.push(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 900] /Resources << /Font << /F1 3 0 R >> >> /Contents ' +
        (id + 1) +
        ' 0 R >>',
    )
    objects.push(
      '<< /Length ' + stream.length + ' >>\nstream\n' + stream + '\nendstream',
    )
  }
  const size = objects.length + 1
  let pdf = '%PDF-1.4\n'
  let table = 'xref\n0 ' + size + '\n0000000000 65535 f \n'
  objects.forEach((object, i) => {
    table += String(pdf.length).padStart(10, '0') + ' 00000 n \n'
    pdf += i + 1 + ' 0 obj\n' + object + '\nendobj\n'
  })
  return (
    pdf +
    table +
    'trailer\n<< /Size ' +
    size +
    ' /Root 1 0 R >>\nstartxref\n' +
    pdf.length +
    '\n%%EOF\n'
  )
}

async function source(page: Page, pdf: string) {
  await page.evaluate((bytes) => {
    Object.assign(window.sampleFiles!, {
      document: async (worktree: string, path: string) => {
        // Register the read with the sample file watch.
        await window.sampleFiles!.read(worktree, path)
        return new TextEncoder().encode(bytes)
      },
    })
    window.sampleFiles!.change('report.pdf', String(bytes.length))
  }, pdf)
}
async function open(page: Page, dense = false) {
  await page.goto(
    '/iframe.html?id=screens-workbench--files&viewMode=story&globals=a11y.manual:!true',
  )
  const row = page.getByRole('treeitem', { name: /^report\.pdf/ })
  await row.waitFor()
  await source(page, report(5, dense))
  await row.dblclick()
  const view = page.getByRole('region', { name: 'Page view' })
  const at = (n: number) =>
    expect(view.locator('canvas')).toHaveAttribute('aria-label', 'Page ' + n)
  await at(1)
  return { view, at }
}

test('repeated page keys wait for the next canvas before checking its edge', async ({
  page,
}) => {
  const { view, at } = await open(page, true)
  await view.press('End')
  await expect
    .poll(() =>
      view.evaluate((v) => v.scrollHeight - v.scrollTop - v.clientHeight),
    )
    .toBeLessThanOrEqual(1)
  await page.keyboard.press('PageDown')
  await page.keyboard.press('PageDown')
  await page.keyboard.press('PageDown')
  await at(2)
  await expect(
    page.getByRole('spinbutton', { name: 'Page number' }),
  ).toHaveValue('2')
})

test('a reread preserves the matching page and scroll, and Enter repeats on a page button', async ({
  page,
}) => {
  const { view, at } = await open(page)
  const next = page.getByRole('button', { name: 'Next page', exact: true })
  await next.press('Enter')
  await at(2)
  await expect(next).toBeFocused()
  await page.keyboard.press('Enter')
  await at(3)
  const search = page.getByRole('searchbox', { name: 'Find in document' })
  await search.fill('agenda')
  await search.press('Enter')
  await at(2)
  await search.press('Enter')
  await at(4)
  await view.press('PageDown')
  const top = () => view.evaluate((v) => v.scrollTop)
  await expect.poll(top).toBeGreaterThan(0)
  const saved = await top()
  await source(page, report(6))
  await expect(page.getByText('3 matching pages')).toBeVisible()
  await at(4)
  await expect.poll(top).toBe(saved)
  await search.press('Enter')
  await at(6)
})

// A key moves the viewport immediately. Keep the next native notification
// from the reader so a redraw always has to use the live offset, even on a
// browser that normally delivers scroll before the new canvas is ready.
async function scrollBeforeNotice(
  view: Locator,
  key: 'PageDown' | 'ArrowRight',
) {
  await view.focus()
  await view.evaluate((port) => {
    port.addEventListener(
      'scroll',
      (event) => event.stopImmediatePropagation(),
      {
        capture: true,
        once: true,
      },
    )
  })
  await view.press(key)
  const offset = () =>
    view.evaluate(
      (port, vertical) => (vertical ? port.scrollTop : port.scrollLeft),
      key === 'PageDown',
    )
  const saved = await offset()
  expect(saved).toBeGreaterThan(0)
  return { offset, saved }
}

async function zoomIn(page: Page, view: Locator) {
  const width = () =>
    view.locator('canvas').evaluate((canvas) => canvas.clientWidth)
  const before = await width()
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click()
  await expect.poll(width).toBeGreaterThan(before)
}

test('a zoom redraw keeps the latest vertical scroll before its event', async ({
  page,
}) => {
  const { view } = await open(page)
  const { offset, saved } = await scrollBeforeNotice(view, 'PageDown')
  await zoomIn(page, view)
  await expect.poll(offset).toBe(saved)
})

test('a reread keeps the latest horizontal scroll before its event', async ({
  page,
}) => {
  const { view, at } = await open(page)
  await zoomIn(page, view)
  const { offset, saved } = await scrollBeforeNotice(view, 'ArrowRight')
  await source(page, report(6))
  await expect(page.getByText('of 6', { exact: true })).toBeVisible()
  await at(1)
  await expect.poll(offset).toBe(saved)
})
