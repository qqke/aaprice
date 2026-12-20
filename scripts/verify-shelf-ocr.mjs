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
    async function check(canvas, barcode, layout, expected) {
      let calls = 0
      const counted = { recognize(...args) { calls++; return worker.recognize(...args) } }
      const evidence = {}
      const started = performance.now()
      const price = await recognizeShelfPrice(counted, canvas, { barcode, evidence })
      results.push({ layout, expected, price, calls, verified: Boolean(evidence.layout),
        ms: Math.round(performance.now() - started) })
    }
    try {
      // Vary font sizes, separators, tax rates, focus and tilt independently of JAN position.
      const small = [88,148,238,328,458,698,898,1180,1580,2280,3480,6980]
      const compact = [128,278,396,478,548,798,940,1080,1380,1980,2490,4650,120,598,799,1120,1680,2880,3980,5680]
      const formatPair = (net, i) => [net.toLocaleString("en-US"),
        Math.floor(net * (i % 3 ? 108 : 110) / 100).toLocaleString("en-US")]
      const labels = [
        ["980", "1,078", 0], ["1,280", "1,408", .5], ["3,680", "4,048", .8], ["5,380", "5,918", 1], ["3,200", "3,456", .6],
        ["198", "213", .5, -4], ["598", "657", .6, 3], ["1,980", "2,178", .8, -5], ["2,480", "2,728", .5, 4],
        ...small.map((net, i) => [
          ...formatPair(net, i),
          [.5, .8, 0, 1][i % 4], [0, 3, -3, 5, -5, 0][i % 6], [42, 48, 54][i % 3], [19, 23, 27, 21][i % 4],
        ]),
      ]
      const narrow = compact.map((net, i) => [
        ...formatPair(net, i), [.6, 0, 1, .4][i % 4], [2, -4, 0, -1, 4, -2][i % 6],
        [40, 45, 50][i % 3], [18, 22, 25, 20][i % 4], i % 2 ? "Arial" : "Verdana",
      ])
      // Units, percentages and bare barcodes must not auto-fill a price.
      const controls = [
        ["", "", 0], ["500ml", "20%", .5], ["150", "300", 0],
      ]
      for (const layout of ["above", "left", "right", "below"]) {
        for (const sample of [...labels, ...narrow, ...controls]) {
          const [base, gross, blur, tilt = 0, netSize = 54, grossSize = tilt ? 21 : 28, font = "Arial"] = sample
          const tight = narrow.includes(sample)
          const negative = controls.includes(sample)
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
          ctx.font = `bold ${netSize}px ${font}`
          ctx.fillText(base, x, y)
          ctx.fillStyle = "#333"
          ctx.font = "16px sans-serif"
          const baseline = y + (tight ? 43 : 48)
          if (!negative) ctx.fillText("税込", x, baseline)
          ctx.font = `bold ${grossSize}px ${font}`
          ctx.fillText(gross, x + (tight ? 37 : 42), baseline)
          ctx.font = "14px sans-serif"
          if (!negative) ctx.fillText("円", x + (tight ? 143 : 128), baseline)
          await check(canvas, barcode, layout, negative ? "" : gross.replace(",", ""))
        }
      }
      // Large and small prices on the same baseline, with model and JAN digits nearby.
      for (const [net, gross, conflict] of [["598", "657"], ["368", "404"], ["528", "580"], ["598", "657", "conflict"]]) {
        const canvas = document.createElement("canvas")
        canvas.width = 760
        canvas.height = 540
        const ctx = canvas.getContext("2d")
        ctx.fillStyle = "#f5f1dd"
        ctx.fillRect(0, 0, 760, 540)
        ctx.fillStyle = "#333"
        ctx.font = "bold 116px Arial"
        ctx.fillText(net, 160, 280)
        ctx.font = "bold 58px Arial"
        ctx.fillText(gross, 424, 280)
        ctx.font = "24px Arial"
        ctx.fillText("530507     4901234567894", 255, 324)
        if (conflict) {
          ctx.font = "bold 58px Arial"
          ctx.fillText("980", 180, 140)
          ctx.fillText("1078", 360, 140)
        } else {
          ctx.fillText("T4000     150ml", 185, 125)
        }
        for (let x = 0; x < 240; x += 8) ctx.fillRect(270 + x, 350, 2 + x % 5, 48)
        const barcode = { x: 270 / 760, y: 374 / 540, width: 240 / 760 }
        await check(canvas, barcode, "aligned", conflict ? "" : gross)
      }
    } finally { await worker.terminate() }
    return results
  }, entry)
  const prices = results.filter(r => r.expected)
  const negatives = results.filter(r => !r.expected)
  console.log("Correct", prices.filter(r => r.price === r.expected).length, "/", prices.length,
    "OCR calls", prices.reduce((total, r) => total + r.calls, 0),
    "Mean ms", Math.round(prices.reduce((total, r) => total + r.ms, 0) / prices.length))
  console.log("Negative controls", negatives.length)
  assert.deepEqual(negatives.filter(r => r.price && r.verified), [])
  assert.deepEqual(results.filter(r => r.calls > 8), [])
  assert.deepEqual(prices.filter(r => r.price !== r.expected || !r.verified), [])
} finally { await browser.close() }
