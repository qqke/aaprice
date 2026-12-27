import test from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import Tesseract from "tesseract.js"
import english from "@tesseract.js-data/eng"

// Real Chromium canvas + offline OCR. No camera, customer photos, network or DB.
const executablePath = [process.env.CHROME_PATH, "/usr/bin/google-chrome", "/usr/bin/chromium"]
  .find(path => path && existsSync(path))

test("read tax-inclusive shelf prices from rendered digit pairs", {
  skip: !executablePath && "Chrome unavailable",
  timeout: 60000,
}, async t => {
  const browser = await chromium.launch({ executablePath, headless: true })
  t.after(() => browser.close())
  assert.ok(english.langPath && existsSync(english.langPath))
  const worker = await Tesseract.createWorker("eng", 1, {
    langPath: english.langPath, gzip: true, cacheMethod: "none",
  })
  t.after(() => worker.terminate())
  await worker.setParameters({
    tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT,
    tessedit_char_whitelist: "0123456789,. ",
  })
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
  const modules = ["shelf-nearby-prices.mjs", "shelf-price-regions.mjs", "tax-price.mjs"]
  await page.route("**/*", route => {
    const path = new URL(route.request().url()).pathname.slice(1)
    if (!path) return route.fulfill({ contentType: "text/html", body: "<!doctype html>" })
    if (!modules.includes(path)) return route.abort()
    return route.fulfill({ contentType: "text/javascript", path: fileURLToPath(new URL("../src/lib/" + path, import.meta.url)) })
  })
  await page.exposeFunction("readDigits", async (png, options, output) => {
    const { data } = await worker.recognize(Buffer.from(png.split(",")[1], "base64"), options, output)
    return { data: { blocks: data.blocks } }
  })
  await page.goto("https://scanner.invalid/")
  const results = await page.evaluate(async () => {
    const { readNearbyPrices } = await import("/shelf-nearby-prices.mjs")
    const canvas = document.createElement("canvas")
    canvas.width = 800
    canvas.height = 640
    const ctx = canvas.getContext("2d")
    const anchor = { x: .3, width: .4, y: .5 }
    const results = []
    const reader = { recognize: (sheet, ...args) => window.readDigits(sheet.toDataURL(), ...args) }
    for (const [side, x, y] of [["above", 305, 164], ["below", 305, 436], ["left", 55, 292], ["right", 595, 292]]) {
      for (const [net, gross] of [["3200", "3456"], ["980", "1078"], ["980", "1088"]]) {
        ctx.fillStyle = "white"
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.font = "bold 54px Arial, sans-serif"
        ctx.fillStyle = "#222"
        ctx.fillText(net, x, y)
        ctx.fillText(gross, x, y + 68)
        const price = await readNearbyPrices(reader, canvas, anchor)
        results.push({ side, net, gross, price, expected: gross === "1088" ? "" : gross })
      }
    }
    return results
  })
  const valid = results.filter(r => r.expected)
  const correct = valid.filter(r => r.price === r.expected)
  t.diagnostic("Rendered shelf OCR: " + correct.length + "/" + valid.length + " valid pairs, 4 negative controls")
  assert.deepEqual(results.filter(r => r.price && r.price !== r.expected), [])
  assert.ok(correct.length >= 4, JSON.stringify(results))
})
