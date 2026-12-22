#!/usr/bin/env node
// Renders the PWA icons of public/icons/ from public/favicon.svg with the Chromium that Playwright installs for the
// e2e tests. The PNGs are committed; run this again only when the favicon changes:
//
//   node apps/hub/scripts/render-icons.mjs

import { mkdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public')
const favicon = await readFile(join(publicDir, 'favicon.svg'), 'utf8')

const background = /<rect[^>]*fill="(#[0-9a-f]{6})"[^>]*\/>/i.exec(favicon)
if (!background) throw new Error('favicon.svg must start with its background <rect>')

/**
 * Systems that cut the icon to their own shape (Android maskable icons, iOS) need the background up to the edges. The
 * drawing is scaled around its centre (31, 34), so a maskable icon keeps it inside the safe circle (radius 40 %).
 */
const fullBleed = (scale) =>
  favicon
    .replace(
      background[0],
      `<rect width="64" height="64" fill="${background[1]}"/><g transform="translate(32 32) scale(${scale}) translate(-31 -34)">`,
    )
    .replace('</svg>', '</g></svg>')

const ICONS = [
  { file: 'icon-192.png', size: 192, svg: favicon },
  { file: 'icon-512.png', size: 512, svg: favicon },
  { file: 'icon-maskable-512.png', size: 512, svg: fullBleed(0.85) },
  { file: 'apple-touch-icon.png', size: 180, svg: fullBleed(1) },
]

await mkdir(join(publicDir, 'icons'), { recursive: true })
const browser = await chromium.launch()
try {
  const page = await browser.newPage()
  for (const { file, size, svg } of ICONS) {
    await page.setViewportSize({ width: size, height: size })
    await page.setContent(`<style>body{margin:0}svg{display:block;width:${size}px;height:${size}px}</style>${svg}`)
    await page.screenshot({ path: join(publicDir, 'icons', file), omitBackground: true })
    console.log(`${file} ${size}x${size}`)
  }
} finally {
  await browser.close()
}
