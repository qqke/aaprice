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
  const modules = ["admin-shelf-ocr.mjs", "shelf-stacked-price.mjs", "paths.mjs",
    "shelf-nearby-prices.mjs", "shelf-price-regions.mjs", "tax-price.mjs",
    "admin-shelf-scan.mjs", "tokyo-day.mjs", "barcode-scanner.mjs", "ean-decoder.mjs", "shelf-barcodes.mjs", "gtin.mjs", "logger.mjs"]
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
    let calls = 0
    const reader = { recognize(sheet, ...args) {
      calls++
      return window.readDigits(sheet.toDataURL(), ...args)
    } }
    for (const [side, x, y] of [["above", 305, 164], ["below", 305, 436], ["left", 55, 292], ["right", 595, 292]]) {
      for (const [net, gross] of [["3200", "3456"], ["980", "1078"], ["980", "1088"]]) {
        ctx.fillStyle = "white"
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.font = "bold 54px Arial, sans-serif"
        ctx.fillStyle = "#222"
        ctx.fillText(net, x, y)
        ctx.fillText(gross, x, y + 68)
        const price = await readNearbyPrices(reader, canvas, anchor)
        results.push({ mode: "clear", side, net, gross, price, calls, expected: gross === "1088" ? "" : gross })
        calls = 0
      }
    }
    // Keep the known JAN anchor fixed. Vary the printed price area without
    // relying on a camera, network or external photos.
    const card = document.createElement("canvas")
    card.width = 300
    card.height = 240
    const paint = card.getContext("2d")
    for (const mode of ["tilt", "glare", "motion", "combined"]) {
      for (const [index, [net, gross]] of [["3200", "3456"], ["980", "1078"], ["1280", "1408"], ["598", "657"], ["880", "968"], ["2480", "2678"], ["980", "1088"], ["1280", "1428"]].entries()) {
        for (const side of ["above", "below"]) {
          paint.fillStyle = "white"
          paint.fillRect(0, 0, 300, 240)
          paint.save()
          paint.translate(150, 120)
          if (mode === "tilt" || mode === "combined") {
            paint.rotate((side === "above" ? 1 : -1) * (9 + index % 4 * 2) * Math.PI / 180)
          }
          paint.font = "bold 54px Arial, sans-serif"
          paint.fillStyle = "#252525"
          paint.textAlign = "center"
          paint.fillText(net, 0, -15)
          paint.fillText(gross, 0, 53)
          paint.restore()
          if (mode === "glare" || mode === "combined") {
            const glare = paint.createLinearGradient(66, 0, 236, 0)
            glare.addColorStop(0, "rgba(255,255,255,0)")
            glare.addColorStop(.55, "rgba(255,255,255,.78)")
            glare.addColorStop(1, "rgba(255,255,255,0)")
            paint.fillStyle = glare
            paint.fillRect(0, 0, 300, 240)
          }
          ctx.fillStyle = "white"
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          // Average shifted exposures for directional hand motion.
          const radius = mode === "motion" ? 5 : mode === "combined" ? 2 : 0
          for (let dx = -radius; dx <= radius; dx++) {
            ctx.globalAlpha = 1 / (dx + radius + 1)
            ctx.drawImage(card, 250 + dx, (side === "above" ? 42 : 358) + dx * .25)
          }
          ctx.globalAlpha = 1
          const price = await readNearbyPrices(reader, canvas, anchor)
          results.push({ mode, side, net, gross, price, calls, expected: index < 6 ? gross : "" })
          calls = 0
        }
      }
    }
    // Separate the printed JAN from two small amounts. Dim fixtures also
    // exercise the crop's own background instead of the sheet's white border.
    for (const mode of ["distant", "dim"]) {
      for (const [net, gross] of [["980", "1078"], ["1280", "1408"], ["3200", "3456"], ["880", "968"], ["980", "1088"]]) {
        for (const side of ["above", "below"]) {
          const tiny = mode === "distant"
          const y = side === "above" ? 115 : 490
          ctx.save()
          ctx.fillStyle = tiny ? "white" : "#555"
          ctx.fillRect(0, 0, canvas.width, canvas.height)
          ctx.font = tiny ? "bold 24px Arial" : "bold 44px Arial"
          ctx.textAlign = "center"
          ctx.fillStyle = tiny ? "#222" : "#373737"
          ctx.fillText(net, 400, y)
          ctx.fillText(gross, 400, y + (tiny ? 30 : 52))
          ctx.restore()
          const price = await readNearbyPrices(reader, canvas, anchor)
          results.push({ mode, net, side, price, calls, expected: gross === "1088" ? "" : gross })
          calls = 0
        }
      }
    }
    // A separate set uses smaller red prices, different amounts and off-centre positions.
    for (const [net, gross] of [["358", "386"], ["480", "528"], ["1500", "1650"], ["2980", "3218"], ["358", "415"]]) {
      for (const side of ["left", "right"]) {
        ctx.fillStyle = "white"
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        ctx.save()
        ctx.translate(side === "left" ? 126 : 684, 320)
        ctx.rotate(side === "left" ? -.14 : .1)
        ctx.font = "bold 38px Arial, sans-serif"
        ctx.fillStyle = "#a32222"
        ctx.fillText(net, -47, -8)
        ctx.font = "bold 32px Arial, sans-serif"
        ctx.fillStyle = "#333"
        ctx.fillText(gross, -47, 32)
        ctx.restore()
        const price = await readNearbyPrices(reader, canvas, anchor)
        results.push({ mode: "small", side, net, gross, price, calls, expected: gross === "415" ? "" : gross })
        calls = 0
      }
    }
    ctx.save()
    for (const color of ["#202530", "#b71924"]) {
      for (const [net, gross] of [["980","1078"],["1280","1408"],["598","657"],["3200","3456"],["880","968"],["2480","2678"],["980","1088"],["598","711"]]) {
        for (const y of [164,436]) {
          ctx.fillStyle = "white"
          ctx.fillRect(0,0,800,640)
          ctx.fillStyle = color
          ctx.fillRect(260,y-64,280,160)
          ctx.textAlign = "center"
          ctx.font = "bold 54px Arial, sans-serif"
          ctx.fillStyle = "white"
          ctx.fillText(net,400,y)
          ctx.fillText(gross,400,y+68)
          const price = await readNearbyPrices(reader,canvas,anchor)
          results.push({ mode: color, net, gross, price, calls, expected: ["1088","711"].includes(gross) ? "" : gross })
          calls = 0
        }
      }
    }
    ctx.restore()
    // Two complete offers for one JAN. Neither size nor placement implies membership.
    for (const flip of [false, true]) {
      for (const small of [false, true, "reversed"]) {
        ctx.fillStyle = "white"
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        const offers = [["980", "1078"], ["3200", "3456"]]
        if (flip) offers.reverse()
        offers.forEach(([net, gross], i) => {
          const size = small === true && i ? 38 : 54
          ctx.font = "bold " + size + "px Arial, sans-serif"
          ctx.fillStyle = i ? "#992222" : "#222"
          const y = i ? 436 : 164
          if (small === "reversed" && i) {
            ctx.fillRect(260, y - 64, 280, 160)
            ctx.fillStyle = "white"
          }
          ctx.fillText(net, 305, y)
          ctx.fillText(gross, 305, y + Math.round(1.25 * size))
        })
        const evidence = {}
        const price = await readNearbyPrices(reader, canvas, anchor, undefined, evidence)
        results.push({ mode: "offers", price, alternatives: evidence.alternatives, calls, small, flip })
        calls = 0
      }
    }
    // Two adjacent shelf labels. The target price is below its JAN and
    // the other offer is a valid tax pair that must not affect the answer.
    const { recognizeShelfPrice } = await import("/admin-shelf-ocr.mjs")
    const photoBoxes = [40, 440].map(left => ({ left, right: left + 320, top: 280, bottom: 360 }))
    ctx.save()
    ctx.textAlign = "center"
    ctx.font = "bold 54px Arial, sans-serif"
    ctx.fillStyle = "white"
    ctx.fillRect(0, 0, 800, 640)
    ctx.fillStyle = "#222"
    for (const [x, net, gross] of [[200, "980", "1078"], [600, "3200", "3456"]]) {
      ctx.fillText(net, x, 455)
      ctx.fillText(gross, x, 523)
    }
    for (const [i, box] of photoBoxes.entries()) {
      const barcode = { x: box.left / 800, width: .4, y: .5, guide: { x: .02, y: .1, width: .96, height: .8 } }
      const evidence = {}
      const price = await recognizeShelfPrice(reader, canvas, { barcode, photoBoxes, evidence })
      if (evidence.layout !== "paired") throw Error("Expected a localized tax pair on each shelf label")
      results.push({ mode: "neighbours", price, calls, expected: i ? "3456" : "1078" })
      calls = 0
    }
    ctx.restore()
    // Read a real JAN before deskewing the matching price. A second offer
    // outside the guide must never enter the rotated exposure.
    const { createShelfReader, makeShelfPriceImage } = await import("/admin-shelf-scan.mjs")
    Object.defineProperty(globalThis, "BarcodeDetector", { value: undefined, configurable: true })
    const read = await createShelfReader({ live: true })
    const bits = "10100010110100111001100100100110100001001110101010100111010100001000100100100011101001011100101"
    for (const angle of [-12, -8, 8, 12]) {
      ctx.fillStyle = "white"
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.fillStyle = "#222"
      ctx.font = "bold 54px Arial, sans-serif"
      ctx.textAlign = "center"
      ctx.fillText("980", 85, 280)
      ctx.fillText("1078", 85, 348)
      ctx.save()
      ctx.translate(400, 320)
      ctx.rotate(angle * Math.PI / 180)
      for (let x = 0; x < bits.length; x++) {
        if (bits[x] === "1") ctx.fillRect(x * 4 - 190, -15, 4, 30)
      }
      ctx.fillText("3200", 0, -150)
      ctx.fillText("3456", 0, -82)
      ctx.restore()
      const { code, barcode } = await read(canvas)
      if (code !== "4901234567894" || Math.sign(barcode?.slope) !== Math.sign(angle)) {
        throw new Error("Failed to read rotated JAN at " + angle)
      }
      barcode.guide = { x: .21, y: .1, width: .58, height: .8 }
      const upright = makeShelfPriceImage(canvas, barcode)
      const price = await readNearbyPrices(reader, upright, barcode, barcode.guide)
      results.push({ mode: "rotatedJAN", side: "above", net: "3200", price, calls, expected: "3456", angle })
      calls = 0
    }
    return results
  })
  for (const mode of new Set(results.map(r => r.mode))) {
    const group = results.filter(r => r.mode === mode)
    if (mode === "offers") {
      t.diagnostic("Dual offer OCR " + JSON.stringify(group))
      for (const result of group) {
        assert.equal(result.price, null)
        assert.deepEqual(result.alternatives?.sort(), ["1078", "3456"])
      }
      continue
    }
    const valid = group.filter(r => r.expected)
    const hits = valid.filter(r => r.price === r.expected)
    const calls = group.reduce((sum, r) => sum + r.calls, 0)
    t.diagnostic("OCR fixture " + mode + " correct " + hits.length + "/" + valid.length +
      " calls " + calls + " misses " + valid.filter(r => !r.price).map(r => r.side[0] + r.net + "(" + r.calls + ")").join(","))
    const minimum = { distant: 6, dim: 6, neighbours: 2, "#202530": 10, "#b71924": 10, clear: 8, tilt: 11, glare: 11, motion: 8, combined: 11, small: 4, rotatedJAN: 4 }
    assert.ok(hits.length >= minimum[mode], JSON.stringify(group))
  }
  assert.deepEqual(results.filter(r => r.price && r.price !== r.expected), [])
})
