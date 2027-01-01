import { access } from "node:fs/promises"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"

const siteUrl = process.argv[2]
if (!siteUrl?.startsWith("https://")) throw new Error("Usage: node scripts/verify-production-browser.mjs https://example.com/")

const candidates = [
  process.env.CHROME_PATH,
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].filter(Boolean)
let executablePath
for (const candidate of candidates) {
  try { await access(candidate); executablePath = candidate; break } catch {}
}
if (!executablePath) throw new Error("Chrome executable not found; set CHROME_PATH")

const browser = await chromium.launch({ executablePath, headless: true })
try {
  const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 390, height: 844 } })
  await page.goto(siteUrl, { waitUntil: "domcontentloaded" })
  // Wait for real catalog data: isVisible() alone can silently skip the entire flow.
  const product = page.locator("#catalog article").first()
  await product.waitFor({ state: "visible", timeout: 20_000 })
  assert.match(await product.innerText(), /[¥￥]\s*[\d,]+/, "the discovery catalog must show a public price before login")
  const productHref = await product.getByRole("heading").getByRole("link").getAttribute("href")
  assert.ok(productHref, "catalog product must open its detail page")

  await page.getByRole("button", { name: "登录", exact: true }).waitFor({ timeout: 20_000 })

  // A guest must be able to select a product without following its stretched detail link.
  await product.getByRole("button", { name: /^加入比价 / }).click()
  await page.locator("nav #view-compare").click()
  const list = page.getByRole("dialog", { name: "比价清单" })
  await list.getByRole("heading", { level: 3 }).first().waitFor()
  await list.getByText(/已查价\s*1\/1/).waitFor({ timeout: 20_000 })
  const refreshed = page.waitForResponse(response => response.url().includes("/rpc/public_store_quotes") && response.request().method() === "POST" && response.ok())
  await list.getByRole("button", { name: "刷新报价", exact: true }).first().click()
  await refreshed
  await list.getByText(/已查价\s*1\/1/).waitFor()
  await list.getByRole("button", { name: "关闭", exact: true }).click()
  const second = page.locator("#catalog article").nth(1)
  if (await second.count()) {
    await second.getByRole("button", { name: /^加入比价 / }).click()
    await page.locator("nav #view-compare").click()
    await list.locator(".comparison article").first().waitFor()
    for (const width of [320, 390, 1280]) {
      await page.setViewportSize({ width, height: 800 })
      const cards = list.locator(".comparison article")
      assert.equal(await cards.count(), 2)
      const [a, b] = await Promise.all([cards.first().boundingBox(), cards.last().boundingBox()])
      assert.ok(width < 768 ? b.y >= a.y + a.height - 1 : b.x >= a.x + a.width - 1, "comparison layout must follow viewport")
      if (width < 768) assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth + 1), "mobile comparison overflows")
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await list.getByRole("button", { name: /^移除 / }).last().click()
    await list.getByRole("button", { name: "关闭", exact: true }).click()
  }
  await product.getByRole("button", { name: /^移出比价 / }).click()
  await page.locator("#view-compare").waitFor({ state: "detached" })

  if (productHref) {
    await page.goto(new URL(productHref, siteUrl).href, { waitUntil: "domcontentloaded" })
    await page.getByText("匿名价格预览", { exact: true }).waitFor({ timeout: 20_000 })
    await page.locator("#store-prices h3").first().waitFor({ state: "visible", timeout: 20_000 })
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "mobile layout must fit")
    await page.getByRole("button", { name: "加入比价", exact: true }).waitFor()
    const body = await page.locator("body").innerText()
    const priceIndex = body.indexOf("匿名价格预览")
    const commercialIndex = body.indexOf("合作链接")
    if (commercialIndex !== -1 && commercialIndex < priceIndex) throw new Error("commercial CTA appears before the price preview")
  }

  console.log(`Production browser check passed: ${new URL(siteUrl).origin}`)
} finally {
  await browser.close()
}
