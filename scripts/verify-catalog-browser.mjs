import assert from "node:assert/strict"
import { access, readFile, mkdir } from "node:fs/promises"
import { resolve, extname, sep } from "node:path"
import { chromium } from "playwright-core"
import { verifyShelfStream } from "./verify-shelf-stream.mjs"
import { verifyScannerBrowser } from "./verify-scanner-browser.mjs"

// Run after npm run build. All API traffic is intercepted; no real user data or events.
const root = resolve(process.env.BUILD_DIR || "dist")
await mkdir("artifacts/commercial-audit", { recursive: true })
await access(resolve(root, "index.html"))
const origin = "https://aaprice.test"
const mime = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".woff2": "font/woff2", ".svg": "image/svg+xml" }
const candidates = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "/usr/bin/google-chrome", "/usr/bin/chromium"].filter(Boolean)
let executablePath
for (const path of candidates) { try { await access(path); executablePath = path; break } catch {} }
if (!executablePath) throw new Error("Chrome not found; set CHROME_PATH")
const browser = await chromium.launch({ executablePath, headless: true })
try {
  const page = await browser.newPage({ locale: "zh-CN", reducedMotion: "reduce", hasTouch: true })
  await page.route(origin + "/**", async (route) => {
    const path = new URL(route.request().url()).pathname
    const file = resolve(root, "." + path + (path.endsWith("/") ? "index.html" : ""))
    if (!file.startsWith(root + sep)) return route.fulfill({ status: 403 })
    const body = await readFile(file).catch(() => null)
    if (!body) return route.fulfill({ status: 404 })
    return route.fulfill({ contentType: mime[extname(file)] || "application/octet-stream", body })
  })
  const errors = []
  page.on("pageerror", error => errors.push(error.message))
  const verifyTurnstile = process.env.VERIFY_TURNSTILE === "1"
  if (verifyTurnstile) {
    await page.route("https://challenges.cloudflare.com/turnstile/**", route => route.fulfill({
      contentType: "text/javascript",
      body: `
        window.turnstile = {
          render(element, options) {
            element.dataset.verified = "true";
            options.callback("fixture-token");
            return "fixture-widget";
          },
          remove(widget) { window.removedWidget = widget; }
        };
      `,
    }))
  }
  await page.addInitScript(() => {
    if (navigator.mediaDevices) Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => { throw new DOMException("Isolated camera", "NotAllowedError") } })
  })
  const product = (id, name = id) => ({ id, name, brand: "テスト", pack: "100mL", category: "化粧水", image_url: "/favicon.svg" })
  const products = Array.from({ length: 30 }, (_, i) => product(`p${i}`, `商品 ${i}`))
  products[0].image_url = null
  products[1].image_url = "/missing-fixture-product.png"
  let nextPage, failPreview = false, emptyPreview = false
  let commercialEnabled = false
  let priceQueries = 0
  let favoriteSelected = false
  let accountFixtures = false
  const fixtureUserId = "00000000-0000-0000-0000-000000000001"
  const missingJan = "4901234567894"
  let stubRegistered = false, adminFixture = false, stubCompleted = false, registrations = 0
  const scannedStub = () => ({ ...product(missingJan, stubCompleted ? "已完善测试商品" : `待完善商品 · JAN ${missingJan}`), barcode: missingJan, image_url: "", needs_details: !stubCompleted })
  const shelfSize = process.env.SHELF_LOAD_TEST === "1" ? 10000 : 66
  const shelfWriteDelay = Number(process.env.SHELF_WRITE_DELAY_MS || 0)
  const shelfCode = n => n === 2 ? "4973167383483" : String(4910000000000 + n)
  const shelfLedger = new Map()
  let shelfTest = false, missingRecovered = false, shelfLookups = 0, shelfWrites = 0
  await page.route("https://r.jina.ai/**", route => route.fulfill({ status: route.request().url().includes("jancode.xyz") ? 404 : 200, contentType: "text/plain", body: "[別の商品](https://item.rakuten.co.jp/shop/4900000000000/)" }))
  const fixtureLists = {
    user_price_logs: Array.from({ length: 123 }, (_, i) => ({ id: `log-${i}`, product_id: "needle", price_yen: 100, created_at: "2026-10-24T00:00:00Z" })),
    credit_ledger: Array.from({ length: 137 }, (_, i) => ({ id: `credit-${i}`, amount: 1, reason: "隔离测试", created_at: "2026-10-24T00:00:00Z" })),
    favorites: Array.from({ length: 205 }, (_, i) => ({ id: `favorite-${i}`, entity_type: "store", entity_id: `store-${i}`, created_at: "2026-10-24T00:00:00Z" })),
    product_submissions: Array.from({ length: 111 }, (_, i) => ({ id: `submission-${i}`, name: `隔离商品 ${i}`, barcode: "4511413405048", review_status: "pending", created_at: "2026-10-24T00:00:00Z" })),
  }
  const exposures = []
  const storeCalls = []
  const savedPrices = []
  let releaseOldStore, failStoreSearch = false, failAdminTelemetry = true, failShelfStores = true
  let telemetryLoads = 0
  await page.route("**/rest/v1/**", async route => {
    const request = route.request(), url = new URL(request.url()), body = request.postDataJSON()
    const table = url.pathname.split("/").at(-1)
    if (shelfTest && table === "products" && url.searchParams.get("select") === "id,name,barcode") {
      shelfLookups++
      const codes = url.searchParams.get("barcode").match(/\d+/g)
        .filter(code => code.length === 13 && code.startsWith("491") && (missingRecovered || code !== shelfCode(1)))
      return route.fulfill({ json: codes.map(code => ({ id: code, barcode: code, name: code })) })
    }
    if (shelfTest && ["admin_upsert_price", "admin_save_unlisted_shelf_price"].includes(table)) {
      if (shelfWriteDelay) await new Promise(resolve => setTimeout(resolve, shelfWriteDelay))
      const value = { ...body.payload }
      if (table === "admin_save_unlisted_shelf_price") {
        assert.equal(value.barcode, shelfCode(2))
        assert.equal(value.product_id, undefined)
        value.product_id = value.barcode
      }
      const prior = shelfLedger.get(value.product_id)
      assert.equal(value.store_id, "default-store")
      assert.equal(value.price_yen, value.product_id === shelfCode(0) && prior ? 3600 : 3456)
      assert.ok(value.id)
      if (prior) assert.equal(value.id, prior.id, "retry must reuse the stored quote ID")
      shelfWrites++
      shelfLedger.set(value.product_id, value)
      if (value.product_id === shelfCode(0) && !prior) {
        return route.fulfill({ status: 503, json: { message: "模拟提交后未收到回执" } })
      }
      return route.fulfill({ json: value })
    }
    if (shelfTest && table === "prices" && url.searchParams.has("collected_at")) {
      const found = shelfLedger.get(url.searchParams.get("product_id").slice(3))
      assert.equal("eq." + found.collected_at, url.searchParams.get("collected_at"))
      return route.fulfill({ json: [found] })
    }
    if (table === "user_price_logs" && request.method() === "POST") { savedPrices.push(body); return route.fulfill({ json: [{ id: "isolated-price", ...body }] }) }
    if (table === "register_scanned_product") { registrations++; stubRegistered = true; return route.fulfill({ json: scannedStub() }) }
    if (adminFixture && table === "admin_fetch_telemetry_summary") {
      telemetryLoads++
      if (failAdminTelemetry) return route.fulfill({ status: 503, json: { message: "统计服务暂不可用" } })
    }
    if (adminFixture && failShelfStores && table === "search_public_stores" && body.payload.physical_only) return route.fulfill({ status: 503, json: { message: "门店查询暂不可用" } })
    if (adminFixture && table === "profiles") return route.fulfill({ json: [{ id: fixtureUserId, role: "admin", full_name: "隔离管理员" }] })
    if (adminFixture && table === "product_submissions") return route.fulfill({ json: stubCompleted ? [] : [{ id: "stub-review", barcode: missingJan, name: `待完善商品 · JAN ${missingJan}`, promoted_product_id: missingJan }] })
    if (table === "admin_complete_scanned_product") { assert.equal(body.payload.id, missingJan); assert.equal(body.payload.name, "已完善测试商品"); stubCompleted = true; return route.fulfill({ json: scannedStub() }) }
    if (table === "search_public_stores") {
      storeCalls.push(body.payload)
      const query = body.payload.query
      if (query === "old-store") { await new Promise(resolve => { releaseOldStore = resolve }); return route.fulfill({ json: [{ id: "old-store", name: "过期搜索结果" }] }) }
      if (query === "retry-store" && failStoreSearch) return route.fulfill({ status: 503, json: { message: "门店查询暂不可用" } })
      return route.fulfill({ json: [{ id: query ? "remote-store" : "default-store", name: query ? "目录外门店" : "默认门店", lat: 35.71, lng: 139.7 }] })
    }
    if (table === "stores") return route.fulfill({ json: [
      ...((url.searchParams.get("id") || "").includes('"sundrug-00000"') ? [{ id: "sundrug-00000", name: "官方在线商店" }] : []),
      ...((url.searchParams.get("id") || "").includes('"task-store"') ? [{ id: "task-store", name: "任务门店", lat: 35.72, lng: 139.7 }] : []),
      ...((url.searchParams.get("id") || "").includes('"store-0"') ? [{ id: "store-0", name: "远程收藏门店" }] : []),
    ] })
    if (accountFixtures && table === "get_active_price_task") return route.fulfill({ json: { id: "fixture-task", product_id: "needle", store_id: "task-store", expires_at: "2026-12-01T00:00:00Z" } })
    if (accountFixtures && fixtureLists[table]) {
      assert.equal(url.searchParams.get("user_id"), `eq.${fixtureUserId}`)
      assert.equal(url.searchParams.get("order"), "created_at.desc,id.desc")
      const offset = Number(url.searchParams.get("offset") || 0), limit = Number(url.searchParams.get("limit"))
      return route.fulfill({ json: fixtureLists[table].slice(offset, offset + limit) })
    }
    if (accountFixtures && table === "profiles") return route.fulfill({ json: [{ id: fixtureUserId, email: "review@example.com", role: "user", full_name: "隔离测试账户" }] })
    if (table === "favorites") {
      if (request.method() === "POST") favoriteSelected = true
      if (request.method() === "DELETE") favoriteSelected = false
      return route.fulfill({ json: favoriteSelected ? [{ id: "fixture-favorite", entity_type: "product", entity_id: "needle" }] : [] })
    }
    if (accountFixtures && table === "fetch_favorite_price_changes") return route.fulfill({ json: { days: 7, items: [] } })
    if (accountFixtures && table === "fetch_my_price_alerts") return route.fulfill({ json: [{ product_id: "needle", target_price_yen: 300, is_active: true }] })
    if (url.pathname.endsWith("/fetch_credit_summary")) return route.fulfill({ json: { balance: 0, daily_free_price_references: 5, references_today: 0 } })
    if (url.pathname.endsWith("/fetch_product_prices")) { priceQueries++; return route.fulfill({ json: [
      { store_id: "unknown", price_yen: 100, distance_km: null, collected_at: new Date().toISOString(), stores: { name: "未知坐标店", address: "东京某街道", lat: null, lng: null } },
      { store_id: "physical", price_yen: 200, distance_km: 1, collected_at: new Date().toISOString(), stores: { name: "附近实体店", lat: 35.71, lng: 139.7 } },
      { store_id: "sundrug-00000", price_yen: 90, distance_km: 0, collected_at: new Date().toISOString(), stores: { name: "官方在线商店", lat: 35.7, lng: 139.7 } },
    ] }) }
    if (url.pathname.endsWith("/record_telemetry_event") && body.payload.event_name === "commercial_offer_seen") {
      exposures.push(body.payload.properties)
      return route.fulfill({ json: null })
    }
    if (url.pathname.endsWith("/fetch_commercial_offers")) return route.fulfill({ json: commercialEnabled ? body.payload.product_ids.map(id => ({ id: `offer-${id}`, product_id: id, partner: "rakuten" })) : [] })
    if (url.pathname.endsWith("/fetch_public_ranked_products")) {
      if (body.payload.offset) { await new Promise(r => { nextPage = r }); return route.fulfill({ json: [product("obsolete-page")] }) }
      return route.fulfill({ json: products })
    }
    if (url.pathname.endsWith("/products")) return route.fulfill({ json: [...url.searchParams.values()].some(value => value.includes(missingJan)) ? stubRegistered ? [scannedStub()] : [] : [product("needle", "搜索匹配商品")] })
    if (url.pathname.includes("price_preview")) {
      if (failPreview) return route.fulfill({ status: 503, json: { message: "preview unavailable" } })
      return route.fulfill({ json: emptyPreview ? [] : (body.payload.product_ids || ["needle"]).map((id, i) => ({ product_id: id, min_price_yen: i === 0 ? 5500 : 292, store_count: 2, latest_collected_at: new Date().toISOString() })) })
    }
    return route.fulfill({ json: [] })
  })
  await page.goto(origin)
  await page.locator("#catalog article").nth(29).waitFor()
  await page.getByRole("img", { name: "商品 0：暂无商品图", exact: true }).waitFor()
  await page.getByRole("img", { name: "商品 1：暂无商品图", exact: true }).waitFor()
  const initialViewport = page.viewportSize()
  await page.setViewportSize({ width: 390, height: 844 })
  const searchBox = page.getByRole("searchbox", { name: "搜索商品" })
  const searchShortcut = page.getByRole("button", { name: "搜索商品", exact: true })
  await page.locator("#catalog article").nth(10).scrollIntoViewIfNeeded()
  await searchShortcut.waitFor()
  await searchShortcut.click()
  assert.equal(await searchBox.evaluate(element => element === document.activeElement), true)
  await searchShortcut.waitFor({ state: "hidden" })
  const filterToggle = page.getByRole("button", { name: /筛选与排序/ })
  await filterToggle.click()
  await page.getByLabel("结果排序", { exact: true }).selectOption("price")
  assert.notEqual(await page.locator("#catalog article h3").first().innerText(), "商品 0")
  await page.getByRole("slider", { name: "最高预算" }).press("Home")
  await page.getByRole("heading", { name: "商品 0", exact: true }).waitFor({ state: "hidden" })
  await page.getByRole("button", { name: "查看结果", exact: true }).press("Enter")
  assert.equal(await filterToggle.getAttribute("aria-expanded"), "false")
  assert.equal(await filterToggle.evaluate(element => element === document.activeElement), true)
  await page.getByRole("button", { name: "重置条件", exact: true }).click()
  await page.setViewportSize(initialViewport)
  const pagingRequest = page.waitForRequest(req => req.url().includes("fetch_public_ranked_products") && req.postDataJSON()?.payload?.offset > 0)
  await page.getByRole("button", { name: "加载更多商品", exact: true }).click()
  await pagingRequest
  await searchBox.fill("needle")
  await page.getByRole("heading", { name: "搜索匹配商品", exact: true }).waitFor()
  assert.equal(new URL(page.url()).searchParams.get("q"), "needle")
  const oldResponse = page.waitForResponse(res => res.url().includes("fetch_public_ranked_products"))
  nextPage()
  await oldResponse
  await page.waitForTimeout(100)
  assert.equal(await page.locator("#catalog article").count(), 1)
  assert.equal(await page.getByRole("heading", { name: "obsolete-page" }).count(), 0)
  await page.reload()
  await page.getByRole("heading", { name: "搜索匹配商品", exact: true }).waitFor()
  assert.equal(await page.getByRole("searchbox", { name: "搜索商品" }).inputValue(), "needle")
  failPreview = true
  await page.goto(origin + "/product/?id=needle")
  await page.getByRole("alert").filter({ hasText: "价格预览暂时无法加载" }).waitFor()
  failPreview = false
  await page.getByRole("button", { name: "重试价格预览" }).click()
  await page.getByText("匿名价格预览", { exact: true }).waitFor()
  emptyPreview = true
  await page.reload()
  await page.getByRole("heading", { name: "暂无近期价格预览" }).waitFor()
  assert.match(await page.locator("main").innerText(), /查询也可能暂无结果/)
  emptyPreview = false
  commercialEnabled = true
  await page.setViewportSize({ width: 375, height: 400 })
  await page.goto(origin + "/product/?id=needle")
  await page.getByText("匿名价格预览", { exact: true }).waitFor()
  await page.waitForTimeout(200)
  assert.equal(exposures.length, 0, "loaded offer below viewport must not count")
  await page.getByRole("button", { name: "合作购买", exact: true }).scrollIntoViewIfNeeded()
  await page.waitForTimeout(200)
  assert.equal(exposures.length, 1)
  assert.deepEqual(exposures[0], { offer_id: "offer-needle", product_id: "needle", source: "product", measurement: "viewport_v1" })
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.getByRole("button", { name: "合作购买", exact: true }).scrollIntoViewIfNeeded()
  await page.waitForTimeout(200)
  assert.equal(exposures.length, 1, "scrolling back must not recount the same mounted offer")
  await page.goto(origin)
  await page.evaluate(() => localStorage.setItem("aprice:compare-selection", JSON.stringify(["p0", "p1"])))
  await page.reload()
  await page.locator("#catalog article").nth(29).waitFor()
  await page.getByRole("button", { name: "查看清单" }).waitFor()
  await page.waitForTimeout(200)
  assert.equal(exposures.length, 1, "offers loaded for a closed comparison must not count")
  await page.setViewportSize({ width: 1440, height: 950 })
  await page.getByRole("button", { name: "查看清单" }).click()
  await page.getByRole("dialog").getByRole("button", { name: "合作购买", exact: true }).first().waitFor()
  await page.waitForTimeout(200)
  assert.equal(exposures.filter(item => item.source === "compare").length, 2, "only visible desktop buttons count, not hidden mobile copies")
  await page.getByRole("button", { name: "关闭", exact: true }).click()
  await page.evaluate(() => localStorage.clear())
  commercialEnabled = false
  let signupRedirect, resetRedirect, autoConfirm = false
  await page.route("**/auth/v1/**", route => {
    const url = new URL(route.request().url())
    if (verifyTurnstile && ["/signup", "/recover", "/token"].some(path => url.pathname.endsWith(path))) {
      assert.equal(route.request().postDataJSON().gotrue_meta_security.captcha_token, "fixture-token")
      if (url.searchParams.get("grant_type") === "password") {
        return route.fulfill({ status: 400, json: { message: "Invalid login credentials" } })
      }
    }
    if (url.pathname.endsWith("/signup")) {
      signupRedirect = url.searchParams.get("redirect_to")
      if (autoConfirm) {
        const payload = Buffer.from(JSON.stringify({ sub: "00000000-0000-0000-0000-000000000001", exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")
        return route.fulfill({ json: { access_token: `e30.${payload}.cWE`, refresh_token: "isolated-fixture", expires_in: 3600, token_type: "bearer", user: { id: "00000000-0000-0000-0000-000000000001", identities: [{ id: "qa" }] } } })
      }
      return route.fulfill({ json: { id: "qa", email: "review@example.com", identities: [{ id: "qa" }] } })
    }
    if (url.pathname.endsWith("/recover")) resetRedirect = url.searchParams.get("redirect_to")
    return route.fulfill({ json: {} })
  })
  if (verifyTurnstile) {
    await page.getByRole("button", { name: "登录", exact: true }).click()
    const dialog = page.getByRole("dialog")
    await dialog.locator('[data-verified="true"]').waitFor()
    await dialog.getByLabel("邮箱", { exact: true }).fill("review@example.com")
    await dialog.getByLabel("密码", { exact: true }).fill("isolated-test-password")
    await dialog.getByRole("button", { name: "登录", exact: true }).click()
    await dialog.getByRole("alert").waitFor()
    await dialog.getByRole("button", { name: "关闭", exact: true }).click()
    await page.waitForFunction(() => window.removedWidget === "fixture-widget")
  }
  const returnTo = "/product/?id=needle"
  await page.goto(origin + "/login/?mode=register&redirect=" + encodeURIComponent(returnTo))
  if (verifyTurnstile) await page.locator('[data-verified="true"]').waitFor()
  await page.getByLabel("邮箱", { exact: true }).fill("review@example.com")
  await page.getByLabel("密码", { exact: true }).fill("isolated-test-password")
  await page.getByLabel("确认密码", { exact: true }).fill("isolated-test-password")
  await page.getByRole("button", { name: "注册", exact: true }).click()
  await page.getByText("注册邮件已发送，请确认邮箱后继续。", { exact: true }).waitFor()
  assert.equal(new URL(signupRedirect).searchParams.get("redirect"), returnTo)
  await page.goto(origin + "/login/?mode=resetRequest&redirect=" + encodeURIComponent(returnTo))
  if (verifyTurnstile) await page.locator('[data-verified="true"]').waitFor()
  await page.getByLabel("邮箱", { exact: true }).fill("review@example.com")
  await page.getByRole("button", { name: "发送重置邮件", exact: true }).click()
  await page.getByText("密码重置邮件已发送。", { exact: true }).waitFor()
  assert.equal(new URL(resetRedirect).searchParams.get("mode"), "reset")
  assert.equal(new URL(resetRedirect).searchParams.get("redirect"), returnTo)
  await page.goto(origin + "/login/#error=access_denied&error_code=otp_expired")
  await page.getByRole("alert").filter({ hasText: "验证链接无效或已过期" }).waitFor()
  autoConfirm = true
  await page.goto(origin + "/login/?mode=register&redirect=" + encodeURIComponent(returnTo))
  if (verifyTurnstile) await page.locator('[data-verified="true"]').waitFor()
  await page.getByLabel("邮箱", { exact: true }).fill("review@example.com")
  await page.getByLabel("密码", { exact: true }).fill("isolated-test-password")
  await page.getByLabel("确认密码", { exact: true }).fill("isolated-test-password")
  await page.getByRole("button", { name: "注册", exact: true }).click()
  await page.waitForURL(origin + returnTo)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByText("近期参考价", { exact: true }).waitFor()
  assert.equal(await page.evaluate(() => matchMedia("(pointer: coarse)").matches), true, "ergonomic checks must use touch input")
  assert.equal(priceQueries, 0, "signed-in public preview must not consume a price query")
  assert.equal(await page.locator("#record-price").getAttribute("open"), null)
  for (const width of [320, 375, 390]) {
    await page.setViewportSize({ width, height: 844 })
    const actions = page.locator(".product-mobile-actions")
    const query = await actions.getByRole("button", { name: "免费查询报价", exact: true }).boundingBox()
    const favorite = await actions.getByRole("button", { name: "收藏商品", exact: true }).boundingBox()
    assert.ok(query.width >= 200 && query.height >= 48, `${width}: main action must remain wide and touchable`)
    assert.ok(favorite.width >= 48 && favorite.height >= 48)
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    assert.ok(await page.locator("#record-price > summary").evaluate(element => element.getBoundingClientRect().height >= 44))
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: "artifacts/commercial-audit/product-simplified.png" })
  await page.getByRole("button", { name: "收藏商品", exact: true }).click()
  await page.getByRole("button", { name: "取消收藏商品", exact: true }).waitFor()
  assert.equal(await page.getByRole("button", { name: "取消收藏商品", exact: true }).getAttribute("aria-pressed"), "true")
  await page.getByRole("button", { name: "取消收藏商品", exact: true }).click()
  await page.getByRole("button", { name: "收藏商品", exact: true }).waitFor()
  await page.evaluate(() => sessionStorage.setItem("aprice:location", JSON.stringify({ lat: 35.7, lng: 139.7, savedAt: Date.now() })))
  // Let the pre-reload debounced search settle before measuring the next document.
  await page.getByRole("option", { name: /默认门店/ }).waitFor({ state: "attached" })
  storeCalls.length = 0
  await page.reload()
  await page.getByRole("button", { name: "免费查询报价", exact: true }).first().click()
  await page.getByRole("heading", { name: "未知坐标店", exact: true }).waitFor()
  const priceSection = page.locator("#store-prices")
  const unknownStore = priceSection.locator(".divide-y > div").filter({ has: page.getByRole("heading", { name: "未知坐标店", exact: true }) })
  assert.doesNotMatch(await unknownStore.innerText(), /0m|最近|NaN/)
  const mapHref = await page.getByRole("link", { name: "在地图查看 未知坐标店", exact: true }).getAttribute("href")
  assert.match(decodeURIComponent(mapHref), /未知坐标店.*东京某街道/)
  assert.equal(await priceSection.getByText("最近", { exact: true }).count(), 1)
  const closestStore = priceSection.locator(".divide-y > div").filter({ has: page.getByRole("heading", { name: "附近实体店", exact: true }) })
  assert.equal(await closestStore.getByText("最近", { exact: true }).count(), 1)
  await page.getByRole("option", { name: /默认门店/ }).waitFor({ state: "attached" })
  assert.equal(storeCalls.filter(call => call.physical_only).length, 1, "detail should issue one bounded default store search, not 50 pages")
  assert.equal(storeCalls.at(-1).lat, 35.7)
  const storeInput = page.getByRole("searchbox", { name: "搜索门店", exact: true })
  await page.locator("#record-price > summary").click()
  await page.getByLabel("价格（日元）", { exact: true }).fill("123")
  const pendingOldStore = page.waitForRequest(request => request.url().endsWith("search_public_stores") && request.postDataJSON().payload.query === "old-store")
  await storeInput.fill("old-store")
  await pendingOldStore
  await storeInput.press("Enter")
  await storeInput.fill("remote-store")
  await page.getByRole("option", { name: /目录外门店/ }).waitFor({ state: "attached" })
  const oldStoreDone = page.waitForResponse(response => response.url().endsWith("search_public_stores") && response.request().postDataJSON().payload.query === "old-store")
  releaseOldStore()
  await oldStoreDone
  assert.equal(await page.getByRole("option", { name: "过期搜索结果", exact: true }).count(), 0)
  assert.equal(await page.getByLabel("价格（日元）", { exact: true }).inputValue(), "123", "Enter during store search must not submit a price")
  await page.getByLabel("门店", { exact: true }).selectOption("remote-store")
  await storeInput.fill("")
  await page.getByRole("option", { name: /默认门店/ }).waitFor({ state: "attached" })
  assert.equal(await page.getByLabel("门店", { exact: true }).inputValue(), "remote-store")
  failStoreSearch = true
  await storeInput.fill("retry-store")
  await page.getByRole("alert").filter({ hasText: "门店查询暂不可用" }).waitFor()
  failStoreSearch = false
  await page.getByRole("button", { name: "重试门店搜索", exact: true }).click()
  await page.getByRole("option", { name: /目录外门店/ }).waitFor({ state: "attached" })
  await page.goto(origin + "/scan/")
  await page.getByRole("checkbox", { name: "扫码后优先输入价格", exact: true }).check()
  accountFixtures = true
  await page.goto(origin + "/me/")
  await page.getByRole("button", { name: "导出数据", exact: true }).waitFor()
  await page.getByText("远程收藏门店", { exact: true }).waitFor()
  await page.getByText("任务门店", { exact: true }).waitFor()
  await page.getByRole("searchbox", { name: "搜索门店", exact: true }).fill("remote-store")
  await page.getByRole("option", { name: "目录外门店", exact: true }).waitFor({ state: "attached" })
  await page.getByLabel("门店", { exact: true }).selectOption("remote-store")
  await page.getByRole("searchbox", { name: "搜索门店", exact: true }).fill("")
  await page.getByRole("option", { name: /默认门店/ }).waitFor({ state: "attached" })
  assert.equal(await page.getByLabel("门店", { exact: true }).inputValue(), "remote-store")
  const downloadReady = page.waitForEvent("download")
  await page.getByRole("button", { name: "导出数据", exact: true }).click()
  const download = await downloadReady
  const exported = JSON.parse(await readFile(await download.path(), "utf8"))
  assert.equal(exported.profile.id, fixtureUserId)
  for (const [table, key] of [["user_price_logs", "price_logs"], ["credit_ledger", "credit_ledger"], ["favorites", "favorites"], ["product_submissions", "product_submissions"]]) {
    assert.deepEqual(exported[key].map(item => item.id), fixtureLists[table].map(item => item.id), `export must include every ${table} page`)
  }
  assert.equal(exported.price_alerts.length, 1)
  assert.ok(Number.isFinite(Date.parse(exported.exported_at)))
  await page.getByRole("searchbox", { name: "搜索商品", exact: true }).fill(missingJan)
  const supplement = page.getByRole("link", { name: "去补录商品", exact: true })
  await supplement.waitFor()
  assert.equal(new URL(await supplement.getAttribute("href"), origin).searchParams.get("jan"), missingJan)
  await supplement.click()
  await page.waitForURL(origin + `/product/?id=${missingJan}&scan=1&record=1#record-price`)
  await page.getByText("商品已登记，可先记录价格。资料待管理员完善。", { exact: true }).waitFor()
  assert.equal(registrations, 1)
  const firstPrice = page.getByLabel("价格（日元）", { exact: true })
  await page.waitForFunction(() => document.activeElement?.getAttribute("type") === "number")
  assert.equal(await page.locator("#record-price").getAttribute("open"), "")
  assert.equal(await page.locator("#record-price form input").first().getAttribute("type"), "number")
  await page.waitForFunction(() => document.querySelector('select[aria-label="门店"]')?.value === "default-store")
  await firstPrice.fill("429")
  await page.getByRole("button", { name: "保存价格", exact: true }).click()
  await page.getByText("个人价格记录已保存。", { exact: true }).waitFor()
  assert.equal(savedPrices.at(-1).product_id, missingJan)
  assert.equal(savedPrices.at(-1).price_yen, 429)
  assert.equal(savedPrices.at(-1).store_id, "default-store")
  await page.addInitScript(() => {
    if (new URLSearchParams(window.location.search).get("scan") !== "1" || sessionStorage.getItem("fixture-location-once")) return
    sessionStorage.setItem("fixture-location-once", "1")
    sessionStorage.removeItem("aprice:location")
    Object.defineProperty(navigator.geolocation, "getCurrentPosition", { configurable: true, value: success => success({ coords: { latitude: 35.7, longitude: 139.7 } }) })
  })
  await page.goto(origin + "/product/?id=needle&scan=1&record=1#record-price")
  await page.waitForFunction(() => document.querySelector('select[aria-label="门店"]')?.value === "default-store")
  await page.getByText("搜索门店与定位", { exact: true }).click()
  await page.getByLabel("门店", { exact: true }).selectOption("")
  await page.getByRole("searchbox", { name: "搜索门店", exact: true }).fill("manual")
  await page.getByRole("option", { name: /目录外门店/ }).waitFor({ state: "attached" })
  assert.equal(await page.getByLabel("门店", { exact: true }).inputValue(), "", "manual clearing must survive search results")
  await page.getByLabel("门店", { exact: true }).selectOption("remote-store")
  await page.getByRole("searchbox", { name: "搜索门店", exact: true }).fill("")
  await page.getByRole("option", { name: /默认门店/ }).waitFor({ state: "attached" })
  assert.equal(await page.getByLabel("门店", { exact: true }).inputValue(), "remote-store", "manual store must survive nearest results")
  await page.evaluate(() => sessionStorage.removeItem("aprice:location"))
  adminFixture = true
  accountFixtures = false
  await page.goto(origin + "/admin/")
  await page.setViewportSize({ width: 390, height: 844 })
  const adminNav = page.getByRole("tablist", { name: "管理功能" })
  await page.getByRole("heading", { name: "价签快速录价" }).waitFor()
  await page.getByText(/可从已加载的门店中手动选择/).waitFor()
  assert.equal(telemetryLoads, 0, "the cold shelf workbench must not request business metrics")
  assert.equal(await adminNav.getByRole("tab", { name: "快速录价" }).getAttribute("aria-selected"), "true")
  assert.ok(await adminNav.evaluate(nav => nav.scrollWidth === nav.clientWidth), "all admin tabs fit on mobile")
  await adminNav.getByRole("tab", { name: "快速录价" }).focus()
  await page.keyboard.press("ArrowRight")
  assert.equal(new URL(page.url()).hash, "#review")
  await page.goBack()
  await page.getByRole("heading", { name: "价签快速录价" }).waitFor()
  await adminNav.getByRole("tab", { name: "商品", exact: true }).click()
  await page.getByRole("button", { name: "展开表单" }).waitFor()
  await page.reload()
  await page.getByRole("heading", { name: "商品库" }).waitFor()
  assert.equal(await page.getByRole("button", { name: "展开表单" }).getAttribute("aria-expanded"), "false")
  await page.getByRole("button", { name: "编辑 搜索匹配商品", exact: true }).click()
  await page.waitForFunction(() => document.activeElement?.closest("#admin-form-products"))
  await adminNav.getByRole("tab", { name: "审核", exact: true }).click()
  await page.getByRole("button", { name: "完善资料", exact: true }).click()
  await page.getByRole("heading", { name: "完善商品资料", exact: true }).waitFor()
  assert.equal(await page.getByLabel("JAN 码", { exact: true }).isDisabled(), true)
  await page.getByLabel("商品名称", { exact: true }).fill("已完善测试商品")
  await page.getByRole("button", { name: "保存", exact: true }).click()
  await page.getByText("商品已保存。", { exact: true }).waitFor()
  assert.equal(stubCompleted, true)
  await page.getByRole("tab", { name: "审核", exact: true }).click()
  await page.getByText("没有待审核商品。", { exact: true }).waitFor()
  await page.getByRole("tab", { name: "快速录价" }).click()
  const batchSave = page.getByRole("button", { name: "全部保存" })
  await page.locator('[data-save-state="empty"]').waitFor()
  assert.ok(await batchSave.isDisabled())
  const scanButton = page.getByRole("button", { name: "连续扫描", exact: true })
  const shop = page.getByLabel("录价门店")
  assert.equal(await shop.inputValue(), "")
  await scanButton.click()
  await page.getByText("请选择录价门店，选好后会自动打开相机。").waitFor()
  await page.getByText(/可从已加载的门店中手动选择/).waitFor()
  await shop.selectOption("default-store")
  await page.getByText(/^相机权限未开启/).waitFor()
  assert.ok(await scanButton.isEnabled())
  await adminNav.getByRole("tab", { name: "业务" }).click()
  await page.getByText("未加载：使用统计", { exact: true }).click()
  await page.getByText("使用统计：统计服务暂不可用", { exact: true }).waitFor()
  failAdminTelemetry = false
  const beforeRetry = storeCalls.length
  await page.getByRole("button", { name: "重试未加载的数据" }).click()
  await page.getByText("未加载：使用统计", { exact: true }).waitFor({ state: "detached" })
  assert.equal(storeCalls.length, beforeRetry, "retry only the failed resource")
  await adminNav.getByRole("tab", { name: "快速录价" }).click()
  const retryStoreSearch = page.getByRole("button", { name: "重试门店搜索" })
  await retryStoreSearch.waitFor()
  failShelfStores = false
  await retryStoreSearch.click()
  await retryStoreSearch.waitFor({ state: "detached" })
  await shop.selectOption("")
  await scanButton.click()
  await page.getByRole("button", { name: "取消扫描" }).click()
  await page.evaluate(() => Object.defineProperty(navigator.geolocation, "getCurrentPosition", {
    configurable: true, value: success => success({ coords: { latitude: 35.7, longitude: 139.7 } }),
  }))
  await page.getByRole("button", { name: "定位最近门店" }).click()
  await page.waitForFunction(() => document.querySelector("#admin-panel-shelf select")?.value === "default-store")
  assert.ok(await scanButton.isEnabled(), "cancelled scan must stay idle")
  assert.ok(storeCalls.some(payload => payload.physical_only && payload.lat === 35.7))
  await page.getByLabel("录价门店").selectOption("default-store")
  async function selectShelfPhoto(file) {
    const chooser = page.waitForEvent("filechooser")
    await page.getByRole("button", { name: "选照片", exact: true }).click()
    await (await chooser).setFiles(file)
  }
  const blank = await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = 128
    const ctx = canvas.getContext("2d")
    ctx.fillStyle = "white"
    ctx.fillRect(0, 0, 128, 128)
    return canvas.toDataURL().split(",")[1]
  })
  await selectShelfPhoto({ name: "blank.png", mimeType: "image/png", buffer: Buffer.from(blank, "base64") })
  await page.getByText(/未能确认条码或含税价，请裁剪/).waitFor({ timeout: 60000 })
  assert.equal(await page.getByRole("textbox", { name: /^第 .* 行条码$/ }).count(), 0)
  if (process.env.SHELF_PHOTO_FIXTURE) {
    const expected = JSON.parse(process.env.SHELF_PHOTO_EXPECTED)
    await page.evaluate(count => {
      const panel = document.querySelector("#admin-panel-shelf")
      panel.addEventListener("change", () => {
        const start = performance.now()
        const times = window.photoTimings = {}
        const observer = new MutationObserver(() => {
          const rows = panel.querySelectorAll('input[aria-label$="行价格"]').length
          if (rows) times.first ??= performance.now() - start
          if (rows >= count) {
            times.all = performance.now() - start
            observer.disconnect()
          }
        })
        observer.observe(panel, { childList: true, subtree: true })
      }, { once: true, capture: true })
    }, expected.length)
    await selectShelfPhoto(process.env.SHELF_PHOTO_FIXTURE)
    await page.getByText("照片已新增 " + expected.length + " 行。", { exact: true }).waitFor({ timeout: 120000 })
    const times = await page.evaluate(() => window.photoTimings)
    if (expected.length > 1) assert.ok(times.first + 1 < times.all, "completed photo rows should appear progressively")
    console.log("Photo picker first / all rows (ms):", Math.round(times.first), Math.round(times.all))
    for (const [i, [code, price]] of expected.entries()) {
      assert.equal(await page.getByLabel("第 " + (i+1) + " 行条码", { exact: true }).inputValue(), code)
      assert.equal(await page.getByLabel("第 " + (i+1) + " 行价格", { exact: true }).inputValue(), price)
    }
    await page.getByLabel("第 1 行价格", { exact: true }).fill("4321")
    await selectShelfPhoto(process.env.SHELF_PHOTO_FIXTURE)
    await page.getByText("照片已新增 0 行。 已跳过 " + expected.length + " 行重复条码。", { exact: true }).waitFor({ timeout: 120000 })
    assert.equal(await page.getByLabel("第 1 行价格", { exact: true }).inputValue(), "4321")
    for (let i = 0; i < expected.length; i++) {
      await page.getByText("行操作", { exact: true }).first().click()
      await page.getByRole("button", { name: "移除", exact: true }).first().click()
    }
    console.log("Photo picker verified", expected.length, "barcode/price pairs and duplicate import")
  }
  await page.getByRole("button", { name: "添加一行" }).click()
  await page.locator('[data-save-state="invalid-code"][data-blocking-row="1"]').waitFor()
  await page.getByLabel("第 1 行条码", { exact: true }).fill(missingJan)
  await page.locator('[data-save-state="invalid-price"]').waitFor()
  assert.match(await page.locator("#shelf-save-hint").innerText(), /第 1 行/)
  await page.getByLabel("第 1 行价格", { exact: true }).fill("3456")
  await page.locator('[data-save-state="ready"]').waitFor()
  assert.ok(await batchSave.isEnabled())
  // Leave one incomplete manual row to verify valid rows can be committed independently.
  await page.getByLabel("第 1 行价格", { exact: true }).fill("")
  shelfTest = true
  await page.setViewportSize({ width: 390, height: 844 })
  const loadStarted = performance.now()
  const sheet = "barcode,price\n" + Array.from({ length: shelfSize }, (_, i) => shelfCode(i) + ',"3,456"').join("\n")
  await page.locator('input[accept^=".csv"]').setInputFiles({ name: "prices.csv", mimeType: "text/csv", buffer: Buffer.from(sheet) })
  await page.getByText("已读入 " + shelfSize + " 行，去重后列表共 " + (shelfSize + 1) + " 条。").waitFor()
  assert.equal(await page.getByRole("textbox", { name: /^第 .* 行价格$/ }).count(), 50)
  await page.getByRole("button", { name: "下一页" }).click()
  await page.getByLabel("第 51 行价格", { exact: true }).waitFor()
  await page.getByRole("button", { name: "查看第 1 行" }).click()
  await page.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "第 1 行价格")
  await page.getByRole("button", { name: "先保存有效的 " + shelfSize + " 行" }).click()
  await page.getByText("已保存 " + (shelfSize - 2) + " 条。 剩余 3 条已保留，可编辑后重试。").waitFor({ timeout: 600000 })
  assert.equal(shelfLookups, Math.ceil(shelfSize / 64))
  await page.getByText("最近一次保存回执 · 已确认 " + (shelfSize - 2) + " 条", { exact: true }).click()
  const receipts = page.getByRole("list", { name: "已确认入库的报价" })
  assert.equal(await receipts.getByRole("listitem").count(), 8)
  await page.getByLabel("按条码查回执").fill(shelfCode(shelfSize - 1))
  assert.equal(await receipts.getByRole("listitem").count(), 1)
  assert.match(await receipts.innerText(), /¥3,456/)
  const downloaded = page.waitForEvent("download")
  await page.getByRole("button", { name: "导出回执 CSV" }).click()
  const csv = await readFile(await (await downloaded).path(), "utf8")
  assert.equal(csv.trimEnd().split("\r\n").length, shelfSize - 1)
  assert.ok(csv.includes(shelfLedger.get(shelfCode(2)).id), "include verified unlisted product")
  assert.ok(!csv.includes(shelfLedger.get(shelfCode(0)).id), "omit an unacknowledged write")
  await page.reload()
  const shelfTab = page.getByRole("tab", { name: "快速录价" })
  try { await shelfTab.click() }
  catch (error) { throw new Error("Shelf reload: " + (await page.locator("body").innerText()).slice(0, 900) + " " + JSON.stringify(errors), { cause: error }) }
  await page.getByLabel("第 2 行价格", { exact: true }).fill("3600")
  missingRecovered = true
  await page.getByRole("button", { name: "先保存有效的 2 行" }).click()
  await page.getByText("已保存 2 条。 剩余 1 条已保留，可编辑后重试。").waitFor()
  await page.getByText("最近一次保存回执 · 已确认 2 条", { exact: true }).click()
  assert.equal(await receipts.getByRole("listitem").count(), 2)
  assert.match(await receipts.innerText(), /¥3,600/)
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "mobile shelf layout overflows")
  assert.equal(shelfLedger.size, shelfSize)
  assert.equal(shelfWrites, shelfSize + 1, "only the edited recovered price gets an extra update")
  assert.equal(shelfLedger.get(shelfCode(0)).price_yen, 3600)
  console.log("Shelf browser fixture:", shelfSize, "unique saved quotes,", shelfLookups, "catalog requests,",
    ((performance.now() - loadStarted) / 1000).toFixed(1), "seconds including recovery; simulated write delay", shelfWriteDelay, "ms")
  shelfTest = false
  if (process.env.SHELF_CAMERA_TEST === "1") {
    await page.getByText("行操作", { exact: true }).click()
    await page.getByRole("button", { name: "移除", exact: true }).click()
    await page.getByLabel("录价门店").selectOption("default-store")
    await verifyShelfStream(page)
  }
  adminFixture = false
  accountFixtures = true
  await page.goto(origin + "/me/")
  await page.getByRole("button", { name: "导出数据", exact: true }).waitFor()
  await page.getByRole("link", { name: "记录这个价格", exact: true }).click()
  await page.getByRole("option", { name: /任务门店/ }).waitFor({ state: "attached" })
  assert.equal(await page.getByLabel("门店", { exact: true }).inputValue(), "task-store")
  await page.goto(origin + "/product/?id=needle&store=sundrug-00000")
  await page.getByText("指定的实体门店未能加载，请重新搜索并选择。", { exact: true }).waitFor()
  assert.equal(await page.getByLabel("门店", { exact: true }).inputValue(), "")
  accountFixtures = false
  stubRegistered = false
  await page.evaluate(() => localStorage.clear())
  await verifyScannerBrowser(page, origin, missingJan)
  await mkdir("artifacts/commercial-audit", { recursive: true })
  for (const width of [375, 768, 1440]) {
    for (const theme of ["light", "dark"]) {
      await page.setViewportSize({ width, height: 950 })
      await page.addInitScript(value => localStorage.setItem("theme", value), theme)
      await page.goto(origin)
      await page.locator("#catalog article").nth(29).waitFor()
      await page.getByRole("button", { name: "更新当前位置", exact: true }).waitFor()
      await page.waitForTimeout(500)
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${width}/${theme} overflow`)
      await page.screenshot({ path: `artifacts/commercial-audit/${width}-${theme}-home.png` })
    }
  }
  assert.deepEqual(errors, [])
  console.log("Browser checks passed: missing/broken product image placeholders, public price filtering/sorting, stale pagination, search links/reload, preview retry/empty state, visible commercial exposure, isolated auth callbacks, address maps/nearest store, bounded full-catalog store search, stale store responses/retry/selection retention, task/favorite store names, invalid physical selection rejection, Enter does not submit a price, complete account export, cached-location hydration, 6 responsive/theme views.")
} finally { await browser.close() }
