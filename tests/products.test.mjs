import test from "node:test"
import { getCatalogCategory } from "../src/lib/catalog-category.mjs"
import assert from "node:assert/strict"

test("catalog groups separate tax/brand labels and preserve every product and source category", () => {
  const samples = [
    ["軽減税率", "天然ビタミンE", "营养保健"],
    ["ｄプログラム", "ヘア&スカルプ シャンプー", "日常护理"],
    ["基礎化粧品（クリーム・ジェル）", "クリーム", "护肤美妆"],
    ["犬用ドライフード", "犬用 オールスキンバリア", "宠物用品"],
    ["育児用品", "哺乳びん", "母婴用品"],
    ["医药品", "龍角散ダイレクト", "医药品"],
    ["日用品・洗剤", "洗濯洗剤", "家居日用"],
    ["食品", "お茶", "食品饮料"],
    ["未识别品牌", "未识别商品", "其他"],
  ]
  const items = samples.map(([category, name], index) => ({ ...products[0], id: String(index), category, name, maker: index % 2 ? "B" : "A" }))
  const before = structuredClone(items)
  const categories = [...new Set(items.map(getCatalogCategory))]
  assert.equal(categories.length, 9, "no seven-category truncation")
  assert.deepEqual(items.map(getCatalogCategory), samples.map(([, , expected]) => expected))
  const found = categories.flatMap((segment) => filterProducts(items, { segment }).map(({ id }) => id))
  assert.equal(new Set(found).size, items.length)
  assert.deepEqual(filterProducts(items, { segment: "日常护理", brand: "B" }).map(({ id }) => id), ["1"])
  assert.equal(filterProducts(items, { segment: "日常护理", brand: "A" }).length, 0)
  assert.deepEqual(items, before)
})
import { filterProducts, getStoreBaskets, getBasketSummary, getBestSingleStoreBasket, getCatalogPrice, getClosestOffer, getCompareSelectionFromSearch, getImageSrcSet, getMapUrl, getPriceFreshness, isOnlineStore, products, sanitizeCompareSelection, sanitizePriceSnapshots } from "../src/lib/products.mjs"
import { friendlyApiError, isMissingRelationError, mapProductRow, offersFromPriceRows, parseJancodeProductDraft, parseRakutenProductDraft } from "../src/lib/aprice-api.mjs"

test("anonymous price previews can be sorted and filtered without entering verified basket totals", () => {
  const sample = (id, price) => ({ ...products[0], id, offers: [], pricePreview: { minPrice: price } })
  const items = [sample("expensive", 5500), sample("cheap", 292), sample("invalid", NaN)]
  const before = structuredClone(items)
  assert.deepEqual(filterProducts(items, { sort: "price", maxPrice: Infinity }).map(p => p.id), ["cheap", "expensive", "invalid"])
  assert.deepEqual(filterProducts(items, { maxPrice: 1000 }).map(p => p.id), ["cheap", "invalid"])
  assert.equal(getBasketSummary(items).pricedCount, 0)
  assert.equal(getBasketSummary(items).minimumTotal, 0)
  assert.equal(getCatalogPrice({ ...items[0], offers: [{ price: 6000 }] }), 6000)
  for (const price of [0, -1, Infinity, "292", null]) assert.equal(getCatalogPrice(sample("bad", price)), null)
  assert.deepEqual(items, before)
})

test("searches JAN and sorts filtered drugstore products without mutating source data", () => {
  const originalOrder = products.map(({ id }) => id)
  assert.deepEqual(filterProducts(products, { query: "4987-1881-61027" }).map(({ id }) => id), ["loxonin-s"])

  const result = filterProducts(products, {
    query: "錠",
    segment: "止痛退热",
    maxPrice: 1200,
    sort: "unit",
  })
  assert.deepEqual(result.map(({ id }) => id), ["eve-a", "tylenol-a", "loxonin-s"])
  assert.deepEqual(products.map(({ id }) => id), originalOrder)
})

test("builds responsive variants only for image CDNs that support resizing", () => {
  assert.match(getImageSrcSet("https://cdn.shopify.com/image.jpg?v=1"), /width=480 480w[\s\S]*width=1200 1200w/)
  assert.match(getImageSrcSet("https://images.unsplash.com/photo.jpg?w=100"), /w=480 480w[\s\S]*w=1200 1200w/)
  assert.equal(getImageSrcSet("https://example.com/image.jpg"), undefined)
})

test("keeps only fresh validated local price snapshots", () => {
  const now = Date.parse("2026-08-24T10:00:00Z")
  const snapshots = sanitizePriceSnapshots({
    fresh: { savedAt: now - 60_000, offers: [{ id: "store-1", name: "门店", price: 880, lat: 35, lng: 139, sampledAt: "2026-08-24T09:00:00Z", email: "drop@example.com" }] },
    expired: { savedAt: now - 7 * 60 * 60 * 1000, offers: [{ id: "store-2", name: "旧门店", price: 700 }] },
    invalid: { savedAt: now, offers: [{ id: "store-3", name: "异常价格", price: -1 }] },
  }, now)
  assert.deepEqual(Object.keys(snapshots), ["fresh"])
  assert.equal(snapshots.fresh.offers[0].price, 880)
  assert.equal("email" in snapshots.fresh.offers[0], false)
})

test("finds the nearest priced store", () => {
  const product = products.find(({ id }) => id === "loxonin-s")
  assert.equal(getClosestOffer(product, { lat: 35.6595, lng: 139.7005 }).name, "マツモトキヨシ 渋谷店")
})

test("does not treat online quotes as nearby physical stores", () => {
  const online = { id: "sundrug-00000", name: "オンラインショップ-サンドラッグ", lat: 35.7, lng: 139.7, price: 700 }
  assert.equal(isOnlineStore(online), true)
  assert.equal(getClosestOffer({ offers: [online] }, { lat: 35.7, lng: 139.7 }), null)
  assert.equal(getBestSingleStoreBasket([{ offers: [online] }]), null)
})

test("keeps unpriced products stable when sorting by distance", () => {
  const location = { lat: 35.6595, lng: 139.7005 }
  const unpriced = { ...products[0], id: "unpriced", offers: [] }
  assert.deepEqual(filterProducts([unpriced, products[0]], { sort: "distance", location }).map(({ id }) => id), [products[0].id, "unpriced"])
  assert.doesNotThrow(() => filterProducts([unpriced], { sort: "distance", location }))
})

test("does not hide expensive products until a budget is selected", () => {
  const expensive = { ...products[0], id: "expensive", offers: [{ ...products[0].offers[0], price: 5940 }] }
  assert.deepEqual(filterProducts([expensive], { maxPrice: Infinity }).map(({ id }) => id), ["expensive"])
  assert.deepEqual(filterProducts([expensive], { maxPrice: 3200 }), [])
})

test("maps Supabase products and keeps only the latest price per store", () => {
  const product = mapProductRow({ id: "p1", barcode: "4901234567894", name: "测试商品", brand: "测试品牌", pack: "24錠", category: "医薬品" })
  const offers = offersFromPriceRows([
    { store_id: "s1", price_yen: 900, collected_at: "2026-07-01T00:00:00Z", stores: { id: "s1", name: "门店一", lat: 35, lng: 139 } },
    { store_id: "s1", price_yen: 780, collected_at: "2026-07-10T00:00:00Z", stores: { id: "s1", name: "门店一", lat: 35, lng: 139 } },
    { store_id: "s2", price_yen: 820, collected_at: "2026-07-08T00:00:00Z", stores: { id: "s2", name: "门店二", lat: 36, lng: 140 } },
  ])

  assert.equal(product.amount, 24)
  assert.equal(product.unit, "錠")
  assert.deepEqual(offers.map(({ id, price }) => [id, price]), [["s1", 780], ["s2", 820]])
})

test("missing location remains unknown and invalid quotes cannot become a free offer", () => {
  const offers = offersFromPriceRows([
    { store_id: "unknown", price_yen: 100, distance_km: null, stores: { name: "坐标未登记店", address: "东京", lat: null, lng: null } },
    { store_id: "known", price_yen: 200, distance_km: 0, stores: { name: "定位店", lat: 35.7, lng: 139.7 } },
    { store_id: "invalid", price_yen: 300, distance_km: -1, stores: { name: "异常坐标店", lat: 91, lng: 181 } },
    ...[null, undefined, 0, -1, "", "bad"].map((price_yen, i) => ({ store_id: `bad-${i}`, price_yen })),
  ])
  assert.equal(offers.length, 3)
  const unknown = offers.find(item => item.id === "unknown")
  assert.deepEqual([unknown.lat, unknown.lng, unknown.distance], [null, null, null])
  assert.match(decodeURIComponent(getMapUrl(unknown)), /query=坐标未登记店 东京/)
  assert.doesNotMatch(getMapUrl(unknown), /query=0%2C0/)
  assert.equal(offers.find(item => item.id === "known").distance, 0)
  assert.deepEqual([offers[2].lat, offers[2].lng, offers[2].distance], [null, null, null])
  assert.equal(getClosestOffer({ offers }, { lat: 35.7, lng: 139.7 }).id, "known")
})

test("infers useful drugstore categories when imported rows have none", () => {
  assert.equal(mapProductRow({ id: "1", name: "【第3類医薬品】ハイシーL 40錠" }).category, "医药品")
  assert.equal(mapProductRow({ id: "2", name: "コーセー 薬用雪肌精 乳液" }).category, "护肤美妆")
  assert.equal(mapProductRow({ id: "3", name: "マルチビタミンサプリ" }).category, "营养保健")
  assert.equal(mapProductRow({ id: "4", name: "ビタミンC UV美容液 日焼け止め" }).category, "护肤美妆")
  assert.equal(mapProductRow({ id: "5", name: "薬用クレンジング 洗顔フォーム" }).category, "护肤美妆")
  assert.equal(mapProductRow({ id: "6", name: "画像なし" }).image, "")
})

test("rejects JANCODE upstream error pages", () => {
  assert.equal(parseJancodeProductDraft("Warning: Target URL returned error 403\n## アクセスしようとしたページは表示できませんでした。", "4999999999999"), null)
})

test("missing JAN enrichment never substitutes an unrelated Rakuten search result", () => {
  const barcode = "4901234567894"
  const unrelated = "[別の商品](https://item.rakuten.co.jp/shop/4900000000000/)"
  assert.equal(parseRakutenProductDraft(unrelated, barcode), null)
  assert.equal(parseRakutenProductDraft(`[検索結果](https://item.rakuten.co.jp/shop/item/?keyword=${barcode})`, barcode), null)
  assert.equal(parseRakutenProductDraft(`${unrelated}\n[対象商品](https://item.rakuten.co.jp/shop/${barcode}/)`, barcode).name, "対象商品")
  assert.equal(parseRakutenProductDraft(`[対象 SKU](https://item.rakuten.co.jp/shop/parent/?x=1&amp;variantId=${barcode})`, barcode).barcode, barcode)
})

test("translates product registration and review errors", () => {
  assert.equal(friendlyApiError(new Error("daily product registration limit reached")), "今日新商品登记已达上限，请明天再试。")
  assert.equal(friendlyApiError(new Error("real product name required")), "请先填写真实商品名称并完善资料，再完成审核。")
})

test("recognizes optional Supabase relation failures", () => {
  assert.equal(isMissingRelationError(new Error("Could not find the table 'public.product_submissions' in the schema cache")), true)
  assert.equal(isMissingRelationError(new Error('relation "product_submissions" does not exist')), true)
  assert.equal(isMissingRelationError(new Error("network error")), false)
})

test("labels price freshness without hiding stale quotes", () => {
  const now = Date.parse("2026-08-18T12:00:00Z")
  assert.deepEqual(getPriceFreshness("2026-08-18T02:00:00Z", now), { ageDays: 0, label: "今日采集", stale: false })
  assert.deepEqual(getPriceFreshness("2026-08-11T12:00:00Z", now), { ageDays: 7, label: "7 天前采集", stale: false })
  assert.equal(getPriceFreshness("2026-07-01T12:00:00Z", now).stale, true)
  assert.equal(getPriceFreshness(null, now).label, "更新时间未知")
  assert.equal(getPriceFreshness("2026-12-31T14:59:59Z", Date.parse("2026-12-31T15:00:00Z")).ageDays, 1)
})

test("summarizes only priced shopping-list items and sanitizes saved ids", () => {
  const priced = products.slice(0, 2)
  const unpriced = { ...products[2], offers: [] }
  const summary = getBasketSummary([...priced, unpriced])
  assert.equal(summary.totalCount, 3)
  assert.equal(summary.pricedCount, 2)
  assert.equal(summary.minimumTotal, priced.reduce((total, product) => total + Math.min(...product.offers.map(({ price }) => price)), 0))
  assert.deepEqual(getBestSingleStoreBasket(priced), { id: "sundrug-ikebukuro", name: "サンドラッグ 池袋駅前店", address: undefined, lat: 35.7296, lng: 139.7101, total: 1708, premium: 72, includesMemberPrice: false })
  assert.equal(getBestSingleStoreBasket([...priced, unpriced]), null)
  assert.equal(getMapUrl({ lat: 35.7, lng: 139.7 }), "https://www.google.com/maps/search/?api=1&query=35.7%2C139.7")
  assert.equal(getMapUrl({ name: "测试门店", address: "东京" }), "https://www.google.com/maps/search/?api=1&query=%E6%B5%8B%E8%AF%95%E9%97%A8%E5%BA%97%20%E4%B8%9C%E4%BA%AC")
  assert.deepEqual(sanitizeCompareSelection(["a", "", "a", null, "b"], 2), ["a", "b"])
  assert.deepEqual(getCompareSelectionFromSearch("?compare=a%2Cb%2Ca%2C%2Cc"), ["a", "b", "c"])
})

test("store comparisons ignore legacy crawler and online prices", () => {
  const rows = [
    { store_id: "sundrug-00000" },
    { store_id: "example-online" },
    { store_id: "remote", stores: { name: "公式オンライン" } },
    { store_id: "archived", source: "crawler" },
    { store_id: "physical", source: "manual" },
    { store_id: "branch", source: "community" },
  ].map(row => ({ ...row, price_yen: 100 }))
  assert.deepEqual(offersFromPriceRows(rows).map(offer => offer.id).sort(), ["branch", "physical"])
})

test("discovery prioritizes recent comparable prices without changing explicit price order", () => {
  const product = (id, days, storeCount, minPrice) => ({
    id, offers: [], pricePreview: { minPrice, storeCount, latestCollectedAt: new Date(Date.now() - days * 86400000).toISOString() }
  })
  const items = [product("old", 35, 4, 120), product("one", 1, 1, 130), product("many", 5, 2, 150)]
  assert.deepEqual(filterProducts(items, { sort: "discovery" }).map(p => p.id), ["many", "one", "old"])
  assert.deepEqual(filterProducts(items, { sort: "price" }).map(p => p.id), ["old", "one", "many"])
})

test("store addresses do not repeat a prefecture already present in the city", async () => {
  const { offersFromPriceRows } = await import("../src/lib/aprice-api.mjs")
  const [quote] = offersFromPriceRows([{ store_id: "s", price_yen: 450,
    stores: { pref: "神奈川県", city: "神奈川県横浜市", address: "大口通127" } }])
  assert.equal(quote.address, "神奈川県横浜市 大口通127")
})

test("store rankings exclude incomplete totals, duplicate rows and online offers", () => {
  const offer = (id, price) => ({ id, price })
  const rows = getStoreBaskets([
    { offers: [offer("a", 300), offer("b", 200), offer("c", 10), offer("c", 20), offer("a-online", 1)] },
    { offers: [offer("a", 200), offer("b", 150)] }
  ])
  assert.deepEqual(rows.map(s => [s.id, s.matched, s.total]), [["b", 2, 350], ["a", 2, 500], ["c", 1, null]])
})

import { bestSplit, shelfBenchmark } from "../src/lib/products.mjs"

test("ordinary price comparison excludes members, online, missing, expired and future quotes", () => {
  const now = Date.now()
  const offer = (price, days = 0) => ({ id: String(price), price, sampledAt: new Date(now - days * 86400000).toISOString() })
  const quotes = [offer(100, 7), offer(200), offer(160), offer(170), offer(1, 8), offer(2,-1),
    { ...offer(3), member: true }, { ...offer(4), id: "a-online" }, { price: 5 }]
  assert.deepEqual(shelfBenchmark(quotes, "150", now), { minimum: 100, count: 4, median: 165, delta: 50 })
  assert.equal(shelfBenchmark(quotes, "0", now).delta, null)
  assert.equal(shelfBenchmark([offer(10, 8)], "5", now), null)
})

test("split assigns each item once and beats the cheapest complete store", () => {
  const basket = [{ offers: [{ id: "a", price: 120 }, { id: "b", price: 90, member: true }] },
    { offers: [{ id: "a", price: 300 }, { id: "c", price: 200 }] },
    { offers: [{ id: "a", price: 100 }, { id: "b", price: 80 }, { id: "c", price: 190 }] }]
  const result = bestSplit(basket, 520)
  assert.equal(result.total, 370)
  assert.equal(result.groups.flatMap(g => g.lines).filter(l => l.quote.member).length, 1)
  assert.deepEqual(new Set(result.groups.flatMap(g => g.lines.map(l => l.product))), new Set(basket))
  assert.equal(bestSplit(basket, 370), null)
  assert.equal(bestSplit([...basket, { offers: [{ id: "x-online", price: 1 }] }]), null)
})
