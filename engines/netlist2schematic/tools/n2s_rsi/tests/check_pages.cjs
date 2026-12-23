// Optional offline UI smoke test. The only votes written here are fixtures.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { chromium } = require(
  require.resolve('@playwright/test', {
    paths: [process.env.JUDGE_PLAYWRIGHT_ROOT || process.cwd(), __dirname],
  }),
)

async function exercise(root, displayPath) {
  const executable = process.env.JUDGE_CHROMIUM || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  const browser = await chromium.launch({
    executablePath: fs.existsSync(executable) ? executable : undefined,
    headless: true,
    args: ['--disable-background-networking'],
  })
  const errors = []
  try {
    const page = await browser.newPage({ viewport: { width: 1360, height: 910 }, acceptDownloads: true })
    page.setDefaultTimeout(7500)
    page.on('pageerror', (e) => errors.push(e.message))
    await page.route(/^https?:/, (route) => {
      errors.push('network request')
      return route.abort()
    })
    const open = (pagePath) => page.goto(pathToFileURL(pagePath).href)
    const loadImages = () =>
      page.waitForFunction(() => {
        const list = Array.from(document.querySelectorAll('.picture img, figure img'))
        return list.length && list.every((x) => x.complete && x.naturalWidth > 0)
      })
    if (displayPath === '--calibration') {
      await open(path.join(root, 'calibration.html'))
      for (let i = 0; i < 10; i++) {
        await page.waitForFunction(() => !document.querySelector('[data-v="T"]').disabled)
        await loadImages()
        await page.keyboard.press('3')
        if (i < 9) await page.keyboard.press('ArrowRight')
      }
      const pending = page.waitForEvent('download')
      await page.click('#download')
      const file = await pending
      const target = path.join(root, 'fixture-H.json')
      assert(!fs.existsSync(target))
      await file.saveAs(target)
      const answer = JSON.parse(fs.readFileSync(target))
      assert.equal(answer.reader, 'H')
      assert.equal(Object.keys(answer.answers).length, 10)
      assert.deepEqual(errors, [])
      return
    }
    const gt = Boolean(process.env.N2S_RSI_GALLERY && process.env.N2S_RSI_GALLERY_INDEX)
    await open(path.join(root, 'index.html'))
    await loadImages()
    assert.equal(await page.locator('.rank').count(), 8)
    assert.equal(await page.locator('.picture').count(), gt ? 6 : 3)
    assert.equal(await page.locator('.picture img[alt*="人工 GT"]').count(), gt ? 3 : 0)
    assert.equal(await page.locator('h1').innerText(), '原理图生成与裁判校准')
    assert.ok((await page.locator('details.row').count()) >= 2)
    if (displayPath) {
      assert(!fs.existsSync(displayPath))
      await page.screenshot({ path: displayPath, fullPage: true })
    }
    await page.locator('.picture').first().focus()
    await page.keyboard.press('Enter')
    await page.waitForSelector('dialog[open]')
    await page.keyboard.press('Escape')
    assert.equal(await page.locator('dialog[open]').count(), 0)
    await page.setViewportSize({ width: 393, height: 820 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    if (!displayPath) {
      await open(path.join(root, 'comparison.html'))
      await loadImages()
      assert.equal(await page.locator('.picture').count(), gt ? 4 : 2)
      await page.setViewportSize({ width: 1280, height: 820 })
      for (const who of ['A', 'B', 'C']) {
        await open(path.join(root, 'rounds', 'R0002', 'blind', who + '.html'))
        for (let i = 0; i < 3; i++) {
          const button = page.locator('[data-v="T"]')
          await page.waitForFunction(() => !document.querySelector('[data-v="T"]').disabled)
          await loadImages()
          await page.keyboard.press('3')
          assert.equal(await button.getAttribute('aria-pressed'), 'true')
          if (i < 2) await page.keyboard.press('ArrowRight')
        }
        const pending = page.waitForEvent('download')
        await page.click('#download')
        const file = await pending
        const target = path.join(root, 'fixture-' + who + '.json')
        assert(!fs.existsSync(target))
        await file.saveAs(target)
        assert.equal(JSON.parse(fs.readFileSync(target)).reader, who)
      }
    }
    assert.deepEqual(errors, [])
    console.log(
      'Offline dashboard, image modal, keyboard, responsive viewport and network isolation passed.',
    )
  } finally {
    await browser.close()
  }
}
exercise(process.argv[2], process.argv[3]).catch((err) => {
  console.error(err)
  process.exitCode = 1
})
