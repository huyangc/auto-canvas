// Lossless local render for masked comparisons. All graphics are from verified SVGs.
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')
const { chromium } = require(require.resolve('@playwright/test', {
  paths: [process.env.JUDGE_PLAYWRIGHT_ROOT || process.cwd(), __dirname]
}))

async function render() {
  const options = { headless: true, args: ['--disable-background-networking'] }
  const chrome = process.env.JUDGE_CHROMIUM || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
  if (fs.existsSync(chrome)) options.executablePath = chrome
  const browser = await chromium.launch(options)
  try {
    const page = await browser.newPage({ deviceScaleFactor: 1 })
    await page.route('**/*', route => route.abort())
    const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity })
    for await (const line of lines) {
      if (!line) continue
      const item = JSON.parse(line)
      const { width, height, boxes, filename } = item
      if (!path.isAbsolute(filename) || !filename.endsWith('.png')) throw Error('invalid path')
      await page.setViewportSize({ width, height })
      await page.setContent('<!doctype html><meta charset=utf-8><style>body{margin:0;overflow:hidden;font:600 19px Arial,sans-serif;color:#12314b}section{position:absolute;background:#f0f4f8;display:flex;align-items:center;justify-content:center;white-space:pre}img{display:block;position:absolute}</style><body></body>')
      await page.evaluate(async boxes => {
        const jobs = []
        for (const box of boxes) {
          const el = document.createElement(box.svg ? 'img' : 'section')
          for (const [k, v] of Object.entries({ left: box.x, top: box.y, width: box.w, height: box.h })) {
            el.style[k] = Math.round(v) + 'px'
          }
          if (box.svg) {
            el.src = 'data:image/svg+xml;base64,' + box.svg
            jobs.push(el.decode())
          } else el.textContent = box.text
          document.body.append(el)
        }
        await Promise.all(jobs)
        await document.fonts.ready
      }, boxes)
      await page.screenshot({ path: filename, animations: 'disabled' })
    }
  } finally {
    await browser.close()
  }
}
render().catch(error => { console.error(error); process.exitCode = 1 })
