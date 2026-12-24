/**
 * Rebuild the committed PNG art from design/ sources.
 *
 * Run from the repository root:
 *   node design/render-assets.mjs
 *
 * Uses Playwright from the DSH desktop profile (or PLAYWRIGHT_PACKAGE_DIR).
 * The HTML files are fixed-size design posters; the marketplace screenshots
 * use invented sample conversations and never capture a real user's session.
 */
import { mkdir } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createRequire } from 'node:module'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const assets = path.join(root, 'assets')
const require = createRequire(
  process.env.PLAYWRIGHT_PACKAGE_DIR
    || path.join(process.env.USERPROFILE || '', '.dsh', 'profiles', 'desktop', 'package.json'),
)
const { chromium } = require('playwright')
await mkdir(assets, { recursive: true })
const browser = await chromium.launch({ channel: process.env.PLAYWRIGHT_CHANNEL || 'msedge', headless: true })

async function render(file, out, width, height, options = {}) {
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: options.scale || 1,
  })
  await page.goto(pathToFileURL(path.join(root, file)).href)
  await page.evaluate(() => document.fonts.ready)
  await page.waitForTimeout(options.wait || 220)
  await page.screenshot({
    path: path.join(assets, out),
    omitBackground: options.omitBackground === true,
    fullPage: options.fullPage === true,
  })
  console.log('rendered', out)
  await page.close()
}

const jobs = (process.argv[2] ? process.argv[2].split(',') : ['icon', 'cover', 'action-bar', 'fold-vs-hide', 'topic-panel'])

if (jobs.includes('icon')) {
  await render('design/icon.html', 'icon-180.png', 180, 180, { omitBackground: true, wait: 100 })
  await render('design/icon.html', 'icon-512.png', 512, 512, { omitBackground: true, wait: 100 })
  await render('design/icon.html', 'icon-1024.png', 1024, 1024, { omitBackground: true, wait: 100 })
}
if (jobs.includes('cover')) await render('design/cover.html', 'cover.png', 1200, 630)
if (jobs.includes('action-bar')) await render('design/action-bar.html', 'action-bar.png', 1200, 560)
if (jobs.includes('fold-vs-hide')) await render('design/fold-vs-hide.html', 'fold-vs-hide.png', 1200, 640)
if (jobs.includes('topic-panel')) await render('design/topic-panel.html', 'topic-panel.png', 1280, 1100, { fullPage: true, wait: 300 })

await browser.close()
