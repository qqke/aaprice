import assert from "node:assert/strict"

// Feed actual EAN-13 pixels and two changing numeric prices to the normal camera,
// barcode decoder and OCR worker. The fixture never writes prices to the server.
export async function verifyShelfStream(page, intervalMs = 675) {
  await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = 960
    canvas.height = 1280
    const ctx = canvas.getContext("2d")
    ctx.translate(0, 370)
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
      ctx.fillStyle = "white"; ctx.fillRect(0,-370,960,1280)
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
    const track = media.getVideoTracks()[0]
    track.getCapabilities = () => ({ torch: true, focusMode: ["continuous"] })
    track.applyConstraints = async ({ advanced }) => { Object.assign(window.shelfOptics, advanced[0]) }
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => media })
    window.shelfOptics = { next, expected, hide() { showPrice = false }, reveal() { showPrice = true; paint(i) }, stop() { clearInterval(draw) } }
  })
  // Reveal the price after the first miss. The barcode never leaves the frame.
  await page.evaluate(() => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector(".capture-item")?.textContent.includes("待复核")) return
      observer.disconnect()
      window.shelfOptics.reveal()
    })
    observer.observe(document.body, { childList: true, subtree: true, characterData: true })
  })
  await page.getByRole("button", { name: "连续扫描" }).click()
  await page.waitForFunction(() => document.querySelector(".capture-item strong.text-teal-200")?.textContent.includes("3,456"), {}, {timeout: 35000})
  const capture = page.getByRole("region", { name: "连续录价" })
  assert.equal(await page.evaluate(() => window.shelfOptics.focusMode), "continuous")
  await capture.getByRole("button", { name: "开启补光灯" }).click()
  assert.equal(await page.evaluate(() => window.shelfOptics.torch), true)
  await capture.getByRole("button", { name: "关闭补光灯" }).click()
  assert.equal(await page.evaluate(() => window.shelfOptics.torch), false)
  assert.ok(await capture.evaluate(el => el.scrollWidth <= innerWidth && el.scrollHeight <= innerHeight))
  const video = capture.locator("video")
  await video.evaluate(el => { window.initialTrack = el.srcObject.getVideoTracks()[0] })
  await capture.locator(".capture-item").first().click()
  const dialog = page.getByRole("dialog", { name: "核对扫描价格" })
  await dialog.getByLabel("复核含税价").fill("3456")
  await dialog.getByRole("button", { name: "确认并继续" }).click()
  await dialog.waitFor({ state: "hidden" })
  assert.ok(await video.evaluate(el => window.initialTrack.readyState === "live" && el.srcObject.getVideoTracks()[0] === window.initialTrack))
  const started = performance.now()
  await page.evaluate(async interval => {
    for (let n = 1; n <= 40; n++) {
      window.shelfOptics.next(n)
      await new Promise(resolve => setTimeout(resolve, interval))
    }
  }, intervalMs)
  const elapsed = performance.now() - started
  // Price on the left, smaller numerals, and an unrelated larger code on the right.
  await page.evaluate(() => window.shelfOptics.next(41))
  await page.waitForFunction(() => document.querySelector(".capture-item strong.text-teal-200")?.textContent.includes("7,884"), {}, { timeout: 15000 })
  // A missing amount must update its original row even after another JAN.
  await page.evaluate(() => { window.shelfOptics.hide(); window.shelfOptics.next(42) })
  await capture.getByRole("button", { name: /^去核对/ }).waitFor()
  await page.evaluate(() => { window.shelfOptics.next(43); window.shelfOptics.reveal() })
  const latest = capture.locator(".capture-history li:first-child .capture-item")
  await latest.filter({ hasText: "¥8,100" }).waitFor()
  await page.evaluate(() => window.shelfOptics.next(42))
  await latest.filter({ hasText: "¥7,992" }).waitFor()
  await page.evaluate(async interval => {
    for (let n = 44; n < 100; n++) {
      window.shelfOptics.next(n)
      await new Promise(resolve => setTimeout(resolve, interval))
    }
  }, intervalMs)
  await latest.filter({ hasText: "¥14,148" }).waitFor()
  await capture.getByRole("button", { name: "结束并复核" }).click()
  await page.waitForFunction(() => !["processing","scanning"].includes(document.querySelector("[data-save-state]")?.dataset.saveState))
  await page.evaluate(() => window.shelfOptics.stop())
  const pagination = page.getByRole("navigation", { name: "录价列表分页" })
  const prev = pagination.getByText("上一页"), next = pagination.getByText("下一页")
  while (await prev.isEnabled()) await prev.click()
  const pairs = []
  do {
    pairs.push(...await page.evaluate(() => {
      const codes = Array.from(document.querySelectorAll('input[aria-label$="行条码"]'))
      const prices = Array.from(document.querySelectorAll('input[aria-label$="行价格"]'))
      return codes.map((input,i) => [input.value, prices[i].value, window.shelfOptics.expected.get(input.value)])
    }))
    if (!await next.isEnabled()) break
    await next.click()
  } while (pairs.length < 100)
  assert.equal(pairs.length, 100)
  assert.equal(new Set(pairs.map(([code]) => code)).size, 100)
  assert.deepEqual(pairs.filter(([,actual,expected]) => actual !== expected), [])
  console.log("Shelf camera fixture: 100 / 100 labels paired including rescan. 40-label burst:",
    (elapsed / 1000).toFixed(1), "seconds after warm-up")
}
