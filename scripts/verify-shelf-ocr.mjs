import assert from "node:assert/strict"
import { readFile, readdir } from "node:fs/promises"
import { chromium } from "playwright-core"

// Exercise the production worker and model from a local build. No camera or remote API.
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ||
  (process.platform === "win32" ? "C:/Program Files/Google/Chrome/Application/chrome.exe" : "/usr/bin/chromium") })
try {
  const page = await browser.newPage()
  await page.route("**/*", async route => {
    const { pathname } = new URL(route.request().url())
    if (pathname === "/") return route.fulfill({ contentType: "text/html", body: "<title>Shelf OCR</title>" })
    if (!/^\/(?:_astro|ocr)\/[\w.-]+$/.test(pathname)) return route.abort()
    await route.fulfill({ body: await readFile("dist" + pathname), contentType: pathname.endsWith(".js") ? "text/javascript" : "application/octet-stream" })
  })
  await page.goto("https://shelf.test/")
  const entry = (await readdir("dist/_astro")).find(name => name.startsWith("admin-shelf-ocr."))
  const results = await page.evaluate(async entry => {
    const { createShelfPriceWorker, recognizeShelfPrice } = await import("/_astro/" + entry)
    const worker = await createShelfPriceWorker()
    const results = []
    try {
      for (const layout of ["above", "left", "right", "below"]) {
        for (const [base, gross, blur, tilt = 0] of [
          ["980", "1,078", 0], ["1,280", "1,408", .5], ["3,680", "4,048", .8], ["5,380", "5,918", 1], ["3,200", "3,456", .6],
          ["198", "213", .5, -4], ["598", "657", .6, 3], ["1,980", "2,178", .8, -5], ["2,480", "2,728", .5, 4],
        ]) {
          const canvas = document.createElement("canvas")
          canvas.width = 760
          canvas.height = 540
          const ctx = canvas.getContext("2d")
          ctx.fillStyle = "#f5f1dd"
          ctx.fillRect(0, 0, 760, 540)
          ctx.fillStyle = "#333"
          ctx.filter = "blur(" + blur + "px)"
          ctx.font = "18px sans-serif"
          ctx.fillText("80452    150ml", 295, 65)
          const bx = layout === "left" ? 425 : layout === "right" ? 90 : 260
          const by = layout === "above" ? 365 : layout === "below" ? 155 : 255
          const barcode = { x: bx / 760, y: by / 540, width: 240 / 760 }
          for (let x = 0; x < 240; x += 8) ctx.fillRect(bx + x, by - 24, 2 + x % 5, 48)
          ctx.fillText("4901234567894", bx + 42, by + 47)
          const x = layout === "left" ? 148 : layout === "right" ? 410 : 268
          const y = layout === "above" ? 213 : layout === "below" ? 310 : 247
          ctx.translate(x, y)
          ctx.rotate(tilt * Math.PI / 180)
          ctx.translate(-x, -y)
          ctx.fillStyle = blur === .5 || blur === 1 ? "#262626" : "#b73234"
          ctx.font = "bold 54px Arial"
          ctx.fillText(base, x, y)
          ctx.fillStyle = "#333"
          ctx.font = "16px sans-serif"
          ctx.fillText("税込", x, y + 48)
          ctx.font = tilt ? "bold 21px Arial" : "bold 28px Arial"
          ctx.fillText(gross, x + 42, y + 48)
          ctx.font = "14px sans-serif"
          ctx.fillText("円", x + 128, y + 48)
          let calls = 0
          const counted = { recognize(...args) { calls++; return worker.recognize(...args) } }
          const price = await recognizeShelfPrice(counted, canvas, { barcode })
          results.push({ layout, expected: gross.replace(",", ""), price, calls })
        }
      }
    } finally { await worker.terminate() }
    return results
  }, entry)
  console.table(results)
  console.log("Correct", results.filter(r => r.price === r.expected).length, "/", results.length,
    "OCR calls", results.reduce((total, r) => total + r.calls, 0))
  assert.deepEqual(results.filter(r => r.price !== r.expected), [])
} finally { await browser.close() }
