import assert from "node:assert/strict"
import test from "node:test"
import { decodeEanFromCanvas } from "../src/lib/ean-decoder.mjs"
import { getDiagnostics, logDiagnostic } from "../src/lib/logger.mjs"
import { matchesPrintedBars } from "../src/lib/printed-jan.mjs"
import { distanceKm, filterProducts, getBestSingleStoreBasket, getClosestOffer, getUnitPrice } from "../src/lib/products.mjs"
import { findShelfAmountLines } from "../src/lib/shelf-price-regions.mjs"
import { readShelfPhoto } from "../src/lib/shelf-photo.mjs"
import { readStackedShelfPrice } from "../src/lib/shelf-stacked-price.mjs"
import { saveShelfChunks } from "../src/lib/shelf-throughput.mjs"

function makeEan13Canvas(bits, width = 480, height = 80, scale = 4, offset = 50) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  for (let row = 10; row < height - 10; row++) {
    for (let col = offset; col < offset + bits.length * scale; col++) {
      if (bits[Math.floor((col - offset) / scale)] === "1") {
        const p = (row * width + col) * 4
        data[p] = data[p + 1] = data[p + 2] = 0
      }
    }
  }
  return { width, height, getContext: () => ({ getImageData: () => ({ data }) }) }
}

test("fetchShelfProducts isolates malformed barcodes and never sends HTML syntax errors on 502", async (t) => {
  globalThis.__APriceConfig = { supabaseUrl: "https://catalog.example", supabaseAnonKey: "fixture" }
  t.after(() => { delete globalThis.__APriceConfig })
  const { ApiError, fetchProductById, fetchShelfProducts, friendlyApiError } = await import("../src/lib/aprice-api.mjs")

  const seenUrls = []
  let getAttempts = 0
  t.mock.method(globalThis, "fetch", async (url) => {
    const href = String(url)
    seenUrls.push(href)
    if (new URL(href).searchParams.get("select") === "id,name,barcode") {
      return Response.json([{ id: "p-ok", name: "Valid Item", barcode: "4901234567894" }])
    }
    getAttempts++
    if (getAttempts === 1) return new Response("<html>502 Bad Gateway</html>", { status: 502 })
    return new Response("<html>502 Bad Gateway</html>", { status: 502 })
  })

  const map = await fetchShelfProducts(["", "not-a-jan", "4901234567894"])
  assert.equal(map.get("")?.product, null)
  assert.equal(map.get("not-a-jan")?.product, null)
  assert.equal(map.get("4901234567894")?.product?.id, "p-ok")
  assert.doesNotMatch(seenUrls[0], /not-a-jan/)

  await assert.rejects(fetchProductById("p1"), (error) => {
    assert.ok(error instanceof ApiError)
    assert.equal(error.status, 502)
    assert.equal(error.endpoint, "products")
    assert.match(friendlyApiError(error), /服务暂时不可用/)
    return true
  })
  assert.equal(getAttempts, 2, "safe GET retries once on 502")
})

test("POST/RPC mutations never retry on 503 and fail-fast input checks reject invalid calls upfront", async (t) => {
  globalThis.__APriceConfig = { supabaseUrl: "https://catalog.example", supabaseAnonKey: "fixture" }
  t.after(() => { delete globalThis.__APriceConfig })
  const { fetchStoreQuotes, savePersonalLog, toggleFavorite } = await import("../src/lib/aprice-api.mjs")

  await assert.rejects(fetchStoreQuotes(""), TypeError)
  await assert.rejects(toggleFavorite("bad_type", "p1"), TypeError)
  await assert.rejects(toggleFavorite("product", ""), TypeError)
  await assert.rejects(saveShelfChunks([], {}), TypeError)

  let rpcCalls = 0
  t.mock.method(globalThis, "fetch", async () => {
    rpcCalls++
    return new Response(JSON.stringify({ message: "unavailable" }), { status: 503 })
  })
  const fakeApi = await import("../src/lib/aprice-api.mjs")
  // Directly exercise request retry policy through fetchStoreQuotes (POST RPC).
  await assert.rejects(fakeApi.fetchStoreQuotes("p1"), (err) => err.status === 503)
  assert.equal(rpcCalls, 1, "POST RPC must never auto-retry on 503")
  await assert.rejects(savePersonalLog({ product_id: "p1", price_yen: 3_000_000_000 }), /日元价格/)
})

test("degenerate zero-size images, NaN coordinates, and basket edge cases never crash or miscalculate", async () => {
  assert.deepEqual(findShelfAmountLines({ width: 0, height: 0 }), [])
  assert.deepEqual(await readShelfPhoto({ width: 0, height: 0 }), { entries: [], ocrFailed: false, unreadRegions: 0 })
  assert.deepEqual(await readStackedShelfPrice({}, { width: 0, height: 0 }), { price: "", ambiguous: false })
  assert.equal(matchesPrintedBars({ width: 0 }, { left: 0, right: 0, top: 0, bottom: 0 }, "4901234567894"), false)
  assert.equal(distanceKm(NaN, 139, 35, 139), Infinity)
  assert.equal(getClosestOffer({ offers: [{ id: "s1", lat: NaN, lng: 139, price: 100 }] }, { lat: 35, lng: 139 }), null)
  assert.equal(getUnitPrice({ amount: 0, offers: [{ price: 100 }] }), null)

  // Duplicate store offer in the same product must not double-add store total in single-store basket.
  const basket = getBestSingleStoreBasket([
    { offers: [{ id: "s1", name: "Store 1", price: 500, member: false }, { id: "s1", name: "Store 1", price: 600, member: false }] },
    { offers: [{ id: "s1", name: "Store 1", price: 400, member: true }] },
  ])
  assert.deepEqual(basket, {
    id: "s1", name: "Store 1", address: undefined, lat: undefined, lng: undefined,
    total: 900, premium: 0, includesMemberPrice: true,
  })
})

test("pure stdlib EAN decoder decodes forward and upside-down EAN-13 quickly without @zxing/browser", () => {
  const bits = "101" + "0001011" + "0100111" + "0011001" + "0010011" + "0100001" + "0011101" + "01010" + "1001110" + "1010000" + "1000100" + "1001000" + "1110100" + "1011100" + "101"
  const forwardCanvas = makeEan13Canvas(bits)
  const t0 = performance.now()
  const fwd = decodeEanFromCanvas(forwardCanvas)
  const elapsedMs = performance.now() - t0
  assert.equal(fwd[0]?.rawValue, "4901234567894")
  assert.ok(elapsedMs < 30, `expected < 30ms pure JS decode, got ${elapsedMs.toFixed(2)}ms`)

  assert.equal(decodeEanFromCanvas(forwardCanvas, { requireConsensus: true })[0]?.rawValue, "4901234567894")
  const row = forwardCanvas.getContext().getImageData().data.slice(40 * 480 * 4, 41 * 480 * 4)
  const single = { width: 480, height: 1, getContext: () => ({ getImageData: () => ({ data: row }) }) }
  assert.equal(decodeEanFromCanvas(single)[0]?.rawValue, "4901234567894")
  assert.deepEqual(decodeEanFromCanvas(single, { requireConsensus: true }), [])

  // A 24px label falls between the old 60px samples in a portrait preview.
  const data = new Uint8ClampedArray(480 * 1440 * 4).fill(255)
  for (let y = 733; y < 757; y++) data.set(row, y * 480 * 4)
  const tall = { width: 480, height: 1440, getContext: () => ({ getImageData: () => ({ data }) }) }
  assert.equal(decodeEanFromCanvas(tall, { requireConsensus: true })[0]?.rawValue, "4901234567894")

  const reversedBits = [...bits].reverse().join("")
  const rev = decodeEanFromCanvas(makeEan13Canvas(reversedBits))
  assert.equal(rev[0]?.rawValue, "4901234567894")
})

test("Schwartzian filterProducts and O(N) offersFromPriceRows handle scale without quadratic slowdowns", async () => {
  const { offersFromPriceRows } = await import("../src/lib/aprice-api.mjs")
  const rows = Array.from({ length: 5000 }, (_, i) => ({
    store_id: `s-${i % 100}`,
    price_yen: 500 + (i % 700),
    collected_at: `2026-08-${String((i % 28) + 1).padStart(2, "0")}T12:00:00Z`,
    stores: { id: `s-${i % 100}`, name: `Store ${i % 100}`, lat: 35.6 + (i % 10) * 0.01, lng: 139.7 },
  }))
  const t0 = performance.now()
  const offers = offersFromPriceRows(rows)
  const dedupMs = performance.now() - t0
  assert.equal(offers.length, 100)
  assert.ok(dedupMs < 50, `expected O(N) offersFromPriceRows < 50ms, got ${dedupMs.toFixed(2)}ms`)

  const catalog = Array.from({ length: 1000 }, (_, i) => ({
    id: `p-${i}`,
    barcode: `490123456${String(i).padStart(4, "0")}`,
    name: `Product ${i}`,
    maker: "Maker",
    category: "医药品",
    pack: "10錠",
    amount: 10,
    unit: "錠",
    active: "",
    target: "",
    score: i % 10,
    tags: [],
    offers: offers.slice(0, 10),
  }))
  const t1 = performance.now()
  const sorted = filterProducts(catalog, { sort: "distance", location: { lat: 35.65, lng: 139.7 }, maxPrice: Infinity })
  const sortMs = performance.now() - t1
  assert.equal(sorted.length, 1000)
  assert.ok(sortMs < 100, `expected Schwartzian distance sort < 100ms, got ${sortMs.toFixed(2)}ms`)
})

test("structured diagnostic breadcrumbs redact sensitive fields for 3AM P0 triage", () => {
  logDiagnostic("api", "error", "p0_test_event", {
    endpoint: "rpc/public_store_quotes",
    status: 500,
    token: "secret-jwt",
    email: "user@example.com",
    lat: 35.6,
    lng: 139.7,
    durationMs: 42,
  })
  const latest = getDiagnostics().at(-1)
  assert.equal(latest.scope, "api")
  assert.equal(latest.event, "p0_test_event")
  assert.equal(latest.status, 500)
  assert.equal(latest.durationMs, 42)
  assert.equal("token" in latest, false)
  assert.equal("email" in latest, false)
  assert.equal("lat" in latest, false)
  assert.equal("lng" in latest, false)
})
