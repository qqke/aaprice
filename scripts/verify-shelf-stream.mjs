import assert from "node:assert/strict"

// Feed actual EAN-13 pixels and two changing numeric prices to the normal camera,
// barcode decoder and OCR worker. The fixture never writes prices to the server.
export async function verifyShelfStream(page) {
  await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 960
    canvas.height = 540
    const ctx = canvas.getContext("2d")
    const left = ["0001101","0011001","0010011","0111101","0100011","0110001","0101111","0111011","0110111","0001011"]
    const parity = ["LLLLLL","LLGLGG","LLGGLG","LLGGGL","LGLLGG","LGGLLG","LGGGLL","LGLGLG","LGLGGL","LGGLGL"]
    const invert = s => Array.from(s, v => v === "1" ? "0" : "1").join("")
    let showPrice = false
    function paint(i) {
      const base = String(491234000000 + i)
      const check = (10 - Array.from(base).reduce((sum, v, p) => sum + Number(v) * (p % 2 ? 3 : 1), 0) % 10) % 10
      const code = base + check
      const mask = parity[Number(code[0])]
      const bars = "101" + Array.from(code.slice(1,7), (v, p) => mask[p] === "L" ? left[v] : Array.from(invert(left[v])).reverse().join("")).join("")
        + "01010" + Array.from(code.slice(7), v => invert(left[v])).join("") + "101"
      ctx.fillStyle = "white"; ctx.fillRect(0,0,960,540)
      ctx.fillStyle = "black"; ctx.font = "bold 76px sans-serif"
      if (i === 41) {
        ctx.font = "bold 24px sans-serif"
        ctx.fillStyle = "#a52f40"
        ctx.fillText(String(3200 + 100 * i), 150, 210)
        ctx.fillStyle = "#333"
        ctx.fillText(String(3456 + 108 * i), 165, 240)
        ctx.fillText("80452", 630, 140)
        ctx.fillStyle = "black"
      } else if (showPrice) {
        ctx.fillText(String(3200 + 100 * i), 510, 185)
        ctx.fillText(String(3456 + 108 * i), 510, 290)
      }
      for (let b = 0; b < bars.length; b++) if (bars[b] === "1") ctx.fillRect((i === 41 ? 490 : 90) + b * 4, 190, 4, 155)
      return code
    }
    let i = 0
    const expected = new Map()
    function next(n) { i = n; expected.set(paint(n), String(3456 + 108 * n)) }
    next(0)
    const draw = setInterval(() => paint(i), 60)
    const media = canvas.captureStream(20)
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => media })
    window.shelfOptics = { next, expected, reveal() { showPrice = true; paint(i) }, stop() { clearInterval(draw) } }
  })
  // Reveal the price after the first miss. The barcode never leaves the frame.
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector("#admin-panel-shelf")?.textContent.includes("未能确认含税价")) return
      observer.disconnect()
      window.shelfOptics.reveal()
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  await page.getByRole("button", { name: "连续扫描" }).click()
  await page.waitForFunction(() => document.querySelector('input[aria-label="第 1 行价格"]')?.value === "3456", {}, {timeout: 35000})
  const started = performance.now()
  await page.evaluate(async () => {
    for (let n = 1; n <= 40; n++) {
      window.shelfOptics.next(n)
      await new Promise(resolve => setTimeout(resolve, 675))
    }
  })
  const elapsed = performance.now() - started
  // Price on the left, smaller numerals, and an unrelated larger code on the right.
  await page.evaluate(() => window.shelfOptics.next(41))
  await page.waitForFunction(() => Array.from(document.querySelectorAll('input[aria-label$="行价格"]'))
    .some(input => input.value === String(3456 + 108 * 41)), {}, { timeout: 15000 })
  await page.getByRole("button", { name: "停止扫描" }).click()
  await page.waitForFunction(() => !["processing","scanning"].includes(document.querySelector("[data-save-state]")?.dataset.saveState))
  const result = await page.evaluate(() => {
    window.shelfOptics.stop()
    const codes = Array.from(document.querySelectorAll('input[aria-label$="行条码"]'))
    const prices = Array.from(document.querySelectorAll('input[aria-label$="行价格"]'))
    return { scanned: codes.length, correct: codes.filter((input,i) => window.shelfOptics.expected.get(input.value) === prices[i].value).length,
      wrong: codes.flatMap((input,i) => window.shelfOptics.expected.get(input.value) === prices[i].value ? [] : [[input.value, prices[i].value]]) }
  })
  assert.ok(result.scanned > 1, "continuous scanning should accept multiple different barcodes")
  assert.deepEqual(result.wrong, [], "each captured barcode must have its own tax-inclusive price")
  console.log("Shelf camera fixture:", result.correct - 2, "/ 40 changing labels correctly paired in",
    (elapsed / 1000).toFixed(1), "seconds after warm-up")
}
