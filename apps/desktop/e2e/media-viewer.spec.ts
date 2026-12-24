import { expect, test, type Locator, type Page } from '@playwright/test'

const story = (name: string) =>
  `/iframe.html?id=screens-mediaviewer--${name}&viewMode=story&globals=a11y.manual:!true`

/** Gives the story new args, as the host of the viewer would. */
async function update(page: Page, name: string, args: Record<string, unknown>) {
  await page.evaluate(
    ({ storyId, args }) => {
      const preview = (
        window as unknown as {
          __STORYBOOK_PREVIEW__: {
            channel: { emit: (event: string, data: unknown) => void }
          }
        }
      ).__STORYBOOK_PREVIEW__
      preview.channel.emit('updateStoryArgs', { storyId, updatedArgs: args })
    },
    { storyId: `screens-mediaviewer--${name}`, args },
  )
}

test.describe('image', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto(story('photo'))
    await page.getByRole('img', { name: 'photo.jpg' }).waitFor()
    await expect(page.getByText('640 × 400')).toBeVisible()
  })

  const image = (page: Page) => page.getByRole('img', { name: 'photo.jpg' })
  const width = async (page: Page) =>
    Math.round((await image(page).boundingBox())!.width)

  test('fits the view, and shows the pixel size and the scale', async ({
    page,
  }) => {
    const box = (await image(page).boundingBox())!
    expect(box.width).toBeLessThanOrEqual(1440)
    expect(box.height).toBeLessThanOrEqual(900)
    await expect(page.getByText(/^\d+%$/)).toBeVisible()
  })

  test('the toggle shows the actual size and goes back', async ({ page }) => {
    const toggle = page.getByRole('button', { name: 'Actual size' })
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await toggle.click()
    expect(await width(page)).toBe(640)
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await expect(page.getByText('100%')).toBeVisible()
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-pressed', 'false')
  })

  test('the buttons zoom in, zoom out, and reset', async ({ page }) => {
    await page.getByRole('button', { name: 'Actual size' }).click()
    await page.getByRole('button', { name: 'Zoom in' }).click()
    expect(await width(page)).toBe(960)
    await page.getByRole('button', { name: 'Zoom out' }).click()
    await page.getByRole('button', { name: 'Zoom out' }).click()
    expect(await width(page)).toBe(480)
    await page.getByRole('button', { name: 'Fit to view' }).click()
    await expect(
      page.getByRole('button', { name: 'Actual size' }),
    ).toHaveAttribute('aria-pressed', 'false')
  })

  test('the keys +, -, and 0 work while the viewer has the focus', async ({
    page,
  }) => {
    await page.getByRole('button', { name: 'Actual size' }).click()
    await page.getByRole('group', { name: 'photo.jpg' }).focus()
    await page.keyboard.press('+')
    expect(await width(page)).toBe(960)
    await page.keyboard.press('-')
    await page.keyboard.press('-')
    expect(await width(page)).toBe(480)
    await page.keyboard.press('0')
    await expect(page.getByText('640 × 400')).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Actual size' }),
    ).toHaveAttribute('aria-pressed', 'false')
    // The keys also work with the focus on a button.
    await page.getByRole('button', { name: 'Zoom in' }).focus()
    await page.keyboard.press('=')
    await expect(
      page.getByRole('button', { name: 'Actual size' }),
    ).toHaveAttribute('aria-pressed', 'false')
  })

  test('a key with Ctrl does not zoom', async ({ page }) => {
    await page.getByRole('group', { name: 'photo.jpg' }).focus()
    const before = await width(page)
    await page.keyboard.press('Control+=')
    expect(await width(page)).toBe(before)
  })

  /**
   * Gives the scroll area a wheel event at a point of the window, with the
   * deltas of Chromium. Returns whether the viewer took it.
   */
  const wheel = (
    page: Page,
    init: {
      deltaY: number
      wheelDeltaY?: number
      ctrlKey?: boolean
      altKey?: boolean
      clientX?: number
      clientY?: number
    },
  ) =>
    page.getByRole('group', { name: 'photo.jpg' }).evaluate((area, init) => {
      const event = new WheelEvent('wheel', {
        bubbles: true,
        cancelable: true,
        ...init,
      })
      area.dispatchEvent(event)
      return event.defaultPrevented
    }, init)

  /** A point of the scroll area, and the point of the image under it. */
  async function pointer(page: Page) {
    const box = (await page
      .getByRole('group', { name: 'photo.jpg' })
      .boundingBox())!
    const at = {
      clientX: box.x + 0.6 * box.width,
      clientY: box.y + 0.4 * box.height,
    }
    const under = async () => {
      const bounds = (await image(page).boundingBox())!
      return {
        x: (at.clientX - bounds.x) / bounds.width,
        y: (at.clientY - bounds.y) / bounds.height,
      }
    }
    return { at, under }
  }

  test('the wheel with Ctrl zooms a step around the pointer', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 400, height: 300 })
    await page.getByRole('button', { name: 'Actual size' }).click()
    const { at, under } = await pointer(page)
    const before = await under()
    expect(await wheel(page, { ...at, deltaY: -100, ctrlKey: true })).toBe(true)
    await expect.poll(() => width(page)).toBe(960)
    const after = await under()
    expect(after.x).toBeCloseTo(before.x, 2)
    expect(after.y).toBeCloseTo(before.y, 2)
    expect(await wheel(page, { ...at, deltaY: 100, ctrlKey: true })).toBe(true)
    await expect.poll(() => width(page)).toBe(640)
  })

  test('a touchpad pinch zooms by its own scale around the pointer', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 400, height: 300 })
    await page.getByRole('button', { name: 'Actual size' }).click()
    const { at, under } = await pointer(page)
    const before = await under()
    // Chromium gives a pinch update of 1.25 as the wheel with Ctrl, a tick,
    // and 100 × ln(1.25).
    const pinch = { ...at, ctrlKey: true, wheelDeltaY: 120 }
    expect(await wheel(page, { ...pinch, deltaY: -100 * Math.log(1.25) })).toBe(
      true,
    )
    await expect.poll(() => width(page)).toBe(800)
    await expect(page.getByText('125%')).toBeVisible()
    const after = await under()
    expect(after.x).toBeCloseTo(before.x, 2)
    expect(after.y).toBeCloseTo(before.y, 2)
    await wheel(page, { ...pinch, deltaY: 100 * Math.log(1.25) })
    await expect.poll(() => width(page)).toBe(640)
  })

  // WebKit supplies a cumulative scale on a gesture. Playwright has no
  // trackpad input, so give the target the coordinates and scale directly.
  const gesture = (
    target: Locator,
    type: 'gesturestart' | 'gesturechange' | 'gestureend',
    scale: number,
    at: { clientX: number; clientY: number },
  ) =>
    target.evaluate(
      (element, { type, scale, at }) => {
        const event = new MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          ...at,
        })
        Object.defineProperty(event, 'scale', { value: scale })
        return !element.dispatchEvent(event)
      },
      { type, scale, at },
    )

  test('a Mac pinch scales once per change and keeps the point under the pointer', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 400, height: 300 })
    await page.goto(story('photo') + '&args=mac:!true')
    await page.getByRole('button', { name: 'Actual size' }).click()
    const { at, under } = await pointer(page)
    const before = await under()
    const photo = image(page)
    expect(await gesture(photo, 'gesturestart', 1, at)).toBe(true)
    expect(await gesture(photo, 'gesturechange', 1.25, at)).toBe(true)
    await expect.poll(() => width(page)).toBe(800)
    // A Ctrl-wheel for the same change must not take another step.
    expect(await wheel(page, { ...at, ctrlKey: true, deltaY: -25 })).toBe(true)
    await gesture(photo, 'gesturechange', 1.5, at)
    await expect.poll(() => width(page)).toBe(960)
    const after = await under()
    expect(after.x).toBeCloseTo(before.x, 2)
    expect(after.y).toBeCloseTo(before.y, 2)
    await gesture(photo, 'gesturechange', 1.25, at)
    expect(await gesture(photo, 'gestureend', 1.25, at)).toBe(true)
    await expect.poll(() => width(page)).toBe(800)
    await wheel(page, { ...at, ctrlKey: true, deltaY: -100 })
    await expect.poll(() => width(page)).toBe(960)
  })

  test('a Mac pinch interrupted by window blur releases Ctrl-wheel zoom', async ({
    page,
  }) => {
    await page.goto(story('photo') + '&args=mac:!true')
    await page.getByRole('button', { name: 'Actual size' }).click()
    const photo = image(page)
    const { at } = await pointer(page)
    await gesture(photo, 'gesturestart', 1, at)
    await gesture(photo, 'gesturechange', 1.25, at)
    await expect.poll(() => width(page)).toBe(800)
    // Switching apps can interrupt the pinch without a gestureend.
    await page.evaluate(() => {
      window.dispatchEvent(new FocusEvent('blur'))
      window.dispatchEvent(new FocusEvent('focus'))
    })
    await wheel(page, { ...at, ctrlKey: true, deltaY: -100 })
    await expect.poll(() => width(page)).toBe(960)
  })

  test('small changes in one pinch do not move the image point away from the pointer', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 400, height: 300 })
    await page.goto(story('photo') + '&args=mac:!true')
    await page.getByRole('button', { name: 'Actual size' }).click()
    const photo = image(page)
    const { at, under } = await pointer(page)
    const before = await under()
    await gesture(photo, 'gesturestart', 1, at)
    for (let i = 1; i <= 12; i++) {
      await gesture(photo, 'gesturechange', 1 + i / 640, at)
      await expect.poll(() => width(page)).toBe(640 + i)
    }
    await gesture(photo, 'gestureend', 1 + 12 / 640, at)
    const after = await under()
    expect(Math.abs(after.x - before.x) * 652).toBeLessThanOrEqual(1)
    expect(Math.abs(after.y - before.y) * 408).toBeLessThanOrEqual(1)
  })

  test('only the Mac image scroll area takes gestures, within the zoom range', async ({
    page,
  }) => {
    const { at } = await pointer(page)
    expect(await gesture(image(page), 'gesturestart', 1, at)).toBe(false)
    await page.goto(story('photo') + '&args=mac:!true')
    const button = page.getByRole('button', { name: 'Actual size' })
    await button.click()
    for (const type of ['gesturestart', 'gesturechange', 'gestureend'] as const)
      expect(await gesture(button, type, 2, at)).toBe(false)
    await expect.poll(() => width(page)).toBe(640)
    const area = page.getByRole('group', { name: 'photo.jpg' })
    await gesture(area, 'gesturestart', 1, at)
    await gesture(area, 'gesturechange', 0, at)
    await gesture(area, 'gesturechange', 20, at)
    await expect.poll(() => width(page)).toBe(640 * 16)
    await gesture(area, 'gesturechange', 0.01, at)
    await expect.poll(() => width(page)).toBe(32)
    // Reversing direction at a limit uses the last gesture scale.
    await gesture(area, 'gesturechange', 0.02, at)
    await gesture(area, 'gestureend', 0.02, at)
    await expect.poll(() => width(page)).toBe(64)
  })

  test('the wheel without Ctrl scrolls, and Option with the wheel zooms only on macOS', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 400, height: 300 })
    await page.getByRole('button', { name: 'Actual size' }).click()
    const area = page.getByRole('group', { name: 'photo.jpg' })
    await expect.poll(() => width(page)).toBe(640)
    const top = await area.evaluate((element) => element.scrollTop)
    const box = (await area.boundingBox())!
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.wheel(0, 100)
    await expect
      .poll(() => area.evaluate((element) => element.scrollTop))
      .toBeGreaterThan(top)
    await expect.poll(() => width(page)).toBe(640)

    // WebKit can still be scrolling from a synthetic wheel event when
    // the real wheel arrives. Check cancellation after the real scroll.
    expect(await wheel(page, { deltaY: 100 })).toBe(false)
    expect(await wheel(page, { deltaY: -100, altKey: true })).toBe(false)
    await expect.poll(() => width(page)).toBe(640)

    await page.goto(story('photo') + '&args=mac:!true')
    await image(page).waitFor()
    await page.getByRole('button', { name: 'Actual size' }).click()
    expect(await wheel(page, { deltaY: -100, altKey: true })).toBe(true)
    await expect.poll(() => width(page)).toBe(960)
  })

  test('a larger image scrolls with the keyboard', async ({ page }) => {
    await page.setViewportSize({ width: 400, height: 300 })
    await page.getByRole('button', { name: 'Actual size' }).click()
    const area = page.getByRole('group', { name: 'photo.jpg' })
    await area.focus()
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('ArrowRight')
    expect(await area.evaluate((element) => element.scrollTop)).toBeGreaterThan(
      0,
    )
    expect(
      await area.evaluate((element) => element.scrollLeft),
    ).toBeGreaterThan(0)
  })

  test('the toolbar stays one row at 320 CSS pixels', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 480 })
    const tops = await page
      .getByRole('button')
      .evaluateAll((buttons) =>
        buttons.map((button) => Math.round(button.getBoundingClientRect().top)),
      )
    expect(new Set(tops).size).toBe(1)
    expect(
      await page.evaluate(
        () =>
          document.documentElement.scrollWidth -
          document.documentElement.clientWidth,
      ),
    ).toBeLessThanOrEqual(0)
  })
})

test('a transparent image sits on the checkerboard', async ({ page }) => {
  // A busy machine calls the observers of the sizes late, after the image
  // loads: the image fits the view all the same, from the first paint.
  await page.addInitScript(() => {
    const Original = window.ResizeObserver
    window.ResizeObserver = class extends Original {
      constructor(callback: ResizeObserverCallback) {
        super((entries, observer) =>
          setTimeout(() => callback(entries, observer), 1000),
        )
      }
    }
  })
  await page.goto(story('transparent'))
  const image = page.getByRole('img', { name: 'transparent.png' })
  await image.waitFor()
  await expect(page.getByText('64 × 64')).toBeVisible()
  expect(Math.round((await image.boundingBox())!.width)).toBe(64)
  expect(
    await image.evaluate(
      (element) => getComputedStyle(element).backgroundImage,
    ),
  ).toContain('conic-gradient')
})

test('a file that does not decode shows the error icon', async ({ page }) => {
  await page.goto(story('failed'))
  const mark = page.getByRole('button', { name: 'File error' })
  await expect(mark).toBeVisible()
  await expect(page.getByRole('alert')).toHaveText(
    'broken.png cannot be decoded.',
  )
  await expect(page.locator('img')).toHaveCount(0)
  await mark.focus()
  await expect(page.locator('[data-slot="tooltip-content"]')).toContainText(
    'cannot be decoded',
  )
})

test.describe('video', () => {
  test.beforeEach(async ({ page, browserName }) => {
    await page.goto(story('video'))
    await page.locator('video').waitFor()
    const canPlay = await page.evaluate(
      () =>
        document
          .createElement('video')
          .canPlayType('video/webm; codecs="vp9"') !== '',
    )
    // The WebKit build of Playwright on Linux has no VP9 decoder. The error
    // state is the right result there, and the logic below needs a decoder.
    test.skip(!canPlay, `${browserName} cannot decode the sample video`)
    await page.waitForFunction(
      () =>
        (document.querySelector('video') as HTMLVideoElement).readyState >= 1,
    )
  })

  test('has controls, no autoplay, and loads the metadata only', async ({
    page,
  }) => {
    const video = page.locator('video')
    await expect(video).toHaveAttribute('controls', '')
    await expect(video).toHaveAttribute('preload', 'metadata')
    expect(
      await video.evaluate((element: HTMLVideoElement) => element.paused),
    ).toBe(true)
    expect(
      await video.evaluate((element: HTMLVideoElement) => element.autoplay),
    ).toBe(false)
  })

  test('active false pauses and drops the source, active true restores the position', async ({
    page,
  }) => {
    const video = page.locator('video')
    await video.evaluate(async (element: HTMLVideoElement) => {
      element.muted = true
      await element.play()
    })
    await expect
      .poll(() =>
        video.evaluate((element: HTMLVideoElement) => element.currentTime),
      )
      .toBeGreaterThan(0.4)

    await update(page, 'video', { active: false })
    // The story renders the new args after the update returns. The element
    // gives up its source right after it pauses.
    await expect(video).not.toHaveAttribute('src')
    const state = await video.evaluate((element: HTMLVideoElement) => ({
      paused: element.paused,
      src: element.getAttribute('src'),
      networkState: element.networkState,
    }))
    expect(state.paused).toBe(true)
    expect(state.src).toBeNull()
    // NETWORK_EMPTY: no source, no decoder.
    expect(state.networkState).toBe(0)

    await update(page, 'video', { active: true })
    await expect(video).toHaveAttribute('src', /clip\.webm$/)
    await expect
      .poll(() =>
        video.evaluate((element: HTMLVideoElement) => element.currentTime),
      )
      .toBeGreaterThan(0.3)
    expect(
      await video.evaluate((element: HTMLVideoElement) => element.paused),
    ).toBe(true)
  })
})

test('a video that cannot decode shows the error icon', async ({ page }) => {
  await page.goto(story('video'))
  await page.locator('video, [aria-label="File error"]').first().waitFor()
  const canPlay = await page.evaluate(
    () =>
      document
        .createElement('video')
        .canPlayType('video/webm; codecs="vp9"') !== '',
  )
  test.skip(canPlay, 'this browser decodes the sample video')
  await expect(page.getByRole('button', { name: 'File error' })).toBeVisible()
})

test('an audio file has controls and starts paused', async ({ page }) => {
  await page.goto(story('audio'))
  const audio = page.locator('audio')
  await audio.waitFor()
  await expect(audio).toHaveAttribute('controls', '')
  await expect(audio).toHaveAttribute('preload', 'metadata')
  expect(
    await audio.evaluate((element: HTMLAudioElement) => element.paused),
  ).toBe(true)
})

test('a new kind with the same source starts a new player', async ({
  page,
}) => {
  await page.goto(story('audio'))
  const audio = page.locator('audio')
  await expect(audio).toHaveAttribute('src', /tone\.wav$/)
  await update(page, 'audio', { kind: 'video' })
  await expect(page.locator('audio')).toHaveCount(0)
  await expect(page.locator('video')).toHaveAttribute('src', /tone\.wav$/)
})

test('a file with the wrong kind recovers when the kind is right', async ({
  page,
}) => {
  await page.goto(story('wrong-kind'))
  await expect(page.getByRole('button', { name: 'File error' })).toBeVisible()
  await update(page, 'wrong-kind', { kind: 'audio' })
  await expect(page.locator('audio')).toHaveAttribute('src', /tone\.wav$/)
  await expect(page.getByRole('button', { name: 'File error' })).toHaveCount(0)
  // And back: the wrong kind fails again, with a clean state each time.
  await update(page, 'wrong-kind', { kind: 'image' })
  await expect(page.getByRole('button', { name: 'File error' })).toBeVisible()
})

test('a late decode error moves the focus to the error icon', async ({
  page,
}) => {
  await page.goto(story('photo'))
  await page.getByRole('img', { name: 'photo.jpg' }).waitFor()
  await page.getByRole('button', { name: 'Zoom in' }).focus()
  await page
    .getByRole('img', { name: 'photo.jpg' })
    .evaluate((image) => image.dispatchEvent(new Event('error')))
  const mark = page.getByRole('button', { name: 'File error' })
  await expect(mark).toBeFocused()
  // A failure while the focus is elsewhere does not take it.
  await page.goto(story('photo'))
  await page.getByRole('img', { name: 'photo.jpg' }).waitFor()
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur())
  await page
    .getByRole('img', { name: 'photo.jpg' })
    .evaluate((image) => image.dispatchEvent(new Event('error')))
  await expect(mark).toBeVisible()
  await expect(mark).not.toBeFocused()
})

test.describe('video, fast changes', () => {
  test('the position survives active changes that come before the metadata', async ({
    page,
    browserName,
  }) => {
    await page.goto(story('video'))
    await page.locator('video').waitFor()
    const canPlay = await page.evaluate(
      () =>
        document
          .createElement('video')
          .canPlayType('video/webm; codecs="vp9"') !== '',
    )
    test.skip(!canPlay, `${browserName} cannot decode the sample video`)
    const video = page.locator('video')
    await page.waitForFunction(
      () =>
        (document.querySelector('video') as HTMLVideoElement).readyState >= 1,
    )
    await video.evaluate(async (element: HTMLVideoElement) => {
      element.muted = true
      await element.play()
    })
    await expect
      .poll(() =>
        video.evaluate((element: HTMLVideoElement) => element.currentTime),
      )
      .toBeGreaterThan(0.5)
    // Off, on, off, on in quick turns: the metadata of an interrupted load
    // never came, and the saved position must stay.
    await update(page, 'video', { active: false })
    await update(page, 'video', { active: true })
    await update(page, 'video', { active: false })
    await update(page, 'video', { active: true })
    await expect
      .poll(() =>
        video.evaluate((element: HTMLVideoElement) => element.currentTime),
      )
      .toBeGreaterThan(0.4)
    expect(
      await video.evaluate((element: HTMLVideoElement) => element.paused),
    ).toBe(true)
  })
})

test('a deactivation before the metadata keeps the saved position (the race is forced)', async ({
  page,
  browserName,
}) => {
  await page.goto(story('video'))
  await page.locator('video').waitFor()
  const canPlay = await page.evaluate(
    () =>
      document
        .createElement('video')
        .canPlayType('video/webm; codecs="vp9"') !== '',
  )
  test.skip(!canPlay, `${browserName} cannot decode the sample video`)
  const video = page.locator('video')
  await page.waitForFunction(
    () => (document.querySelector('video') as HTMLVideoElement).readyState >= 1,
  )
  await video.evaluate(async (element: HTMLVideoElement) => {
    element.muted = true
    await element.play()
  })
  await expect
    .poll(() =>
      video.evaluate((element: HTMLVideoElement) => element.currentTime),
    )
    .toBeGreaterThan(0.6)

  // Hold the answer of the file, so that the metadata cannot come.
  let hold = false
  let release!: () => void
  const gate = new Promise<void>((resolve) => (release = resolve))
  await page.route(/\/media\/clip\.webm/, async (route) => {
    if (hold) await gate
    await route.continue().catch(() => {})
  })

  await update(page, 'video', { active: false })
  hold = true
  await update(page, 'video', { active: true })
  // The source is back, and the metadata is not.
  await expect(video).toHaveAttribute('src', /clip\.webm$/)
  await page.waitForTimeout(300)
  expect(
    await video.evaluate((element: HTMLVideoElement) => element.readyState),
  ).toBe(0)
  // The tab hides again before the metadata comes, and shows again.
  await update(page, 'video', { active: false })
  await update(page, 'video', { active: true })
  expect(
    await video.evaluate((element: HTMLVideoElement) => element.readyState),
  ).toBe(0)

  hold = false
  release()
  await expect
    .poll(() =>
      video.evaluate((element: HTMLVideoElement) => element.currentTime),
    )
    .toBeGreaterThan(0.5)
  expect(
    await video.evaluate((element: HTMLVideoElement) => element.paused),
  ).toBe(true)
})

test.describe('a new source or kind and the focus', () => {
  const inside = (page: Page) => page.locator('#storybook-root :focus')

  /** Adds a field outside the viewer, which takes the focus. */
  async function focusOutside(page: Page) {
    await page.evaluate(() => {
      const input = document.createElement('input')
      input.id = 'outside'
      input.setAttribute('aria-label', 'Outside')
      document.body.append(input)
      input.focus()
    })
  }

  test.beforeEach(async ({ page }) => {
    await page.goto(story('photo'))
    await page.getByRole('img', { name: 'photo.jpg' }).waitFor()
  })

  test('a new source keeps the focus on the same button', async ({ page }) => {
    await page.getByRole('button', { name: 'Zoom in' }).focus()
    await update(page, 'photo', {
      src: '/media/transparent.png',
      name: 'transparent.png',
    })
    await page.getByRole('img', { name: 'transparent.png' }).waitFor()
    await expect(page.getByRole('button', { name: 'Zoom in' })).toBeFocused()
  })

  test('a new source keeps the focus in the scroll area', async ({ page }) => {
    await page.getByRole('group', { name: 'photo.jpg' }).focus()
    await update(page, 'photo', {
      src: '/media/transparent.png',
      name: 'transparent.png',
    })
    await page.getByRole('img', { name: 'transparent.png' }).waitFor()
    await expect(
      page.getByRole('group', { name: 'transparent.png' }),
    ).toBeFocused()
  })

  test('a new kind moves the focus to the media element', async ({ page }) => {
    await page.getByRole('button', { name: 'Zoom in' }).focus()
    await update(page, 'photo', {
      kind: 'audio',
      src: '/media/tone.wav',
      name: 'tone.wav',
    })
    await expect(page.locator('audio')).toBeFocused()
  })

  test('a new kind of a failing file moves the focus to the error icon', async ({
    page,
  }) => {
    await page.getByRole('group', { name: 'photo.jpg' }).focus()
    await update(page, 'photo', {
      kind: 'image',
      src: '/media/tone.wav',
      name: 'tone.wav',
    })
    await expect(page.getByRole('button', { name: 'File error' })).toBeFocused()
    // And a recovery with the focus on the error icon gives it to the player.
    await update(page, 'photo', {
      kind: 'audio',
      src: '/media/tone.wav',
      name: 'tone.wav',
    })
    await expect(page.locator('audio')).toBeFocused()
  })

  test('a new source or kind does not take the focus from outside the viewer', async ({
    page,
  }) => {
    await focusOutside(page)
    await update(page, 'photo', {
      src: '/media/transparent.png',
      name: 'transparent.png',
    })
    await page.getByRole('img', { name: 'transparent.png' }).waitFor()
    await expect(page.locator('#outside')).toBeFocused()
    await update(page, 'photo', {
      kind: 'audio',
      src: '/media/tone.wav',
      name: 'tone.wav',
    })
    await page.locator('audio').waitFor()
    await expect(page.locator('#outside')).toBeFocused()
    expect(await inside(page).count()).toBe(0)
  })
})

test('the zoom keeps the same point of the image in the middle of the view', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 480 })
  await page.goto(story('photo'))
  const image = page.getByRole('img', { name: 'photo.jpg' })
  await image.waitFor()
  const area = page.getByRole('group', { name: 'photo.jpg' })
  await page.getByRole('button', { name: 'Actual size' }).click()

  /** The point of the image under the middle of the view, as fractions. */
  const point = async () =>
    page.evaluate(() => {
      const area = document.querySelector('[role="group"]') as HTMLElement
      const image = document.querySelector('img') as HTMLImageElement
      const box = area.getBoundingClientRect()
      const rect = image.getBoundingClientRect()
      const x = box.left + area.clientLeft + area.clientWidth / 2
      const y = box.top + area.clientTop + area.clientHeight / 2
      return {
        fx: (x - rect.left) / rect.width,
        fy: (y - rect.top) / rect.height,
        width: rect.width,
        height: rect.height,
      }
    })

  // Pan to a place that is not the middle, then zoom through the steps.
  await area.evaluate((element) => {
    element.scrollLeft = 120
    element.scrollTop = 40
  })
  await area.focus()
  let before = await point()
  for (const key of ['+', '+', '+', '+', '+', '+', '-', '-', '-', '+']) {
    await page.keyboard.press(key)
    const after = await point()
    // The same point of the image is in the middle: within one pixel.
    expect(Math.abs(after.fx - before.fx) * after.width).toBeLessThanOrEqual(1)
    expect(Math.abs(after.fy - before.fy) * after.height).toBeLessThanOrEqual(1)
    before = after
  }

  // At the left edge: the middle of the view is a point of the image, and
  // 800 % to 1600 % keeps it.
  await page.keyboard.press('0')
  await page.getByRole('button', { name: 'Actual size' }).click()
  for (let index = 0; index < 6; index++) await page.keyboard.press('+')
  await area.evaluate((element) => (element.scrollLeft = 0))
  before = await point()
  await page.keyboard.press('+')
  const after = await point()
  expect(Math.abs(after.fx - before.fx) * after.width).toBeLessThanOrEqual(1)
  await expect(image).toBeVisible()
})
