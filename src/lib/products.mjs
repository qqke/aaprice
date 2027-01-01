import { tokyoDay } from "./tokyo-day.mjs"
import { getCatalogCategory } from "./catalog-category.mjs"

export const MAX_COMPARE = 12
export const MAX_PRICE = 3200
export const MIN_PRICE = 500
export const PRICE_SNAPSHOT_MAX_AGE = 6 * 60 * 60 * 1000

export const stores = {
  matsukiyo: { id: "matsukiyo-shibuya", name: "マツモトキヨシ 渋谷店", chain: "マツモトキヨシ", lat: 35.6595, lng: 139.7005 },
  welcia: { id: "welcia-shinjuku", name: "ウエルシア 新宿三丁目店", chain: "ウエルシア", lat: 35.6899, lng: 139.7035 },
  sundrug: { id: "sundrug-ikebukuro", name: "サンドラッグ 池袋駅前店", chain: "サンドラッグ", lat: 35.7296, lng: 139.7101 },
  cocokara: { id: "cocokara-ginza", name: "ココカラファイン 銀座店", chain: "ココカラファイン", lat: 35.6719, lng: 139.7648 },
}

const offer = (store, price, member = false) => ({
  ...stores[store],
  price,
  member,
  sampledAt: "2026-07-28",
})

export const products = [
  {
    id: "loxonin-s",
    barcode: "4987188161027",
    name: "ロキソニンS",
    maker: "第一三共ヘルスケア",
    category: "止痛退热",
    pack: "12錠",
    amount: 12,
    unit: "錠",
    active: "ロキソプロフェンナトリウム水和物",
    target: "头痛、生理痛、牙痛",
    score: 9.4,
    tags: ["第1类医药品", "速效型"],
    image: "https://images.unsplash.com/photo-1584308666744-24d5c474f2ae?auto=format&fit=crop&w=1200&q=82",
    offers: [offer("matsukiyo", 748), offer("welcia", 798), offer("sundrug", 820)],
  },
  {
    id: "eve-a",
    barcode: "4987300064010",
    name: "EVE A錠",
    maker: "エスエス製薬",
    category: "止痛退热",
    pack: "24錠",
    amount: 24,
    unit: "錠",
    active: "イブプロフェン",
    target: "头痛、生理痛、咽喉痛",
    score: 9.1,
    tags: ["指定第2类医药品", "小粒片"],
    image: "https://images.unsplash.com/photo-1471864190281-a93a3070b6de?auto=format&fit=crop&w=1200&q=82",
    offers: [offer("sundrug", 888), offer("welcia", 920, true), offer("cocokara", 960)],
  },
  {
    id: "tylenol-a",
    barcode: "4987123701905",
    name: "タイレノールA",
    maker: "ジョンソン・エンド・ジョンソン",
    category: "止痛退热",
    pack: "20錠",
    amount: 20,
    unit: "錠",
    active: "アセトアミノフェン",
    target: "发热、头痛、关节痛",
    score: 8.8,
    tags: ["第2类医药品", "空腹时可服"],
    image: "https://images.unsplash.com/photo-1576602976047-174e57a47881?auto=format&fit=crop&w=1200&q=82",
    offers: [offer("matsukiyo", 1080), offer("cocokara", 1180), offer("welcia", 1260)],
  },
  {
    id: "rohto-lycee-contact",
    barcode: "4987241123456",
    name: "ロートリセコンタクトw",
    maker: "ロート製薬",
    category: "眼部护理",
    pack: "8mL",
    amount: 8,
    unit: "mL",
    active: "コンドロイチン硫酸エステルナトリウム",
    target: "隐形眼镜佩戴时的眼疲劳",
    score: 8.9,
    tags: ["第3类医药品", "隐形可用"],
    image: "https://images.unsplash.com/photo-1609840114035-3c981b782dfe?auto=format&fit=crop&w=1200&q=82",
    offers: [offer("matsukiyo", 1298), offer("cocokara", 1360), offer("sundrug", 1420)],
  },
  {
    id: "sante-fx-neo",
    barcode: "4987084310291",
    name: "サンテFXネオ",
    maker: "参天製薬",
    category: "眼部护理",
    pack: "12mL",
    amount: 12,
    unit: "mL",
    active: "ネオスチグミンメチル硫酸塩",
    target: "眼疲劳、结膜充血",
    score: 8.5,
    tags: ["第2类医药品", "清凉感"],
    image: "https://images.unsplash.com/photo-1587854692152-cbe660dbde88?auto=format&fit=crop&w=1200&q=82",
    offers: [offer("welcia", 598), offer("sundrug", 648), offer("matsukiyo", 680)],
  },
  {
    id: "anessa-perfect-uv",
    barcode: "4909978120756",
    name: "アネッサ パーフェクトUV",
    maker: "資生堂",
    category: "防晒",
    pack: "60mL",
    amount: 60,
    unit: "mL",
    active: "SPF50+ / PA++++",
    target: "户外、耐水防晒",
    score: 9.2,
    tags: ["耐水", "面部身体"],
    image: "https://images.unsplash.com/photo-1556228720-195a672e8a03?auto=format&fit=crop&w=1200&q=82",
    offers: [offer("matsukiyo", 2480, true), offer("cocokara", 2680), offer("welcia", 2880)],
  },
  {
    id: "biore-aqua-rich",
    barcode: "4901301413245",
    name: "ビオレUV アクアリッチ",
    maker: "花王",
    category: "防晒",
    pack: "70g",
    amount: 70,
    unit: "g",
    active: "SPF50+ / PA++++",
    target: "日常通勤、轻盈防晒",
    score: 9.0,
    tags: ["水感", "性价比"],
    image: "https://images.unsplash.com/photo-1598440947619-2c35fc9aa908?auto=format&fit=crop&w=1200&q=82",
    offers: [offer("sundrug", 798), offer("welcia", 880), offer("matsukiyo", 948)],
  },
  {
    id: "curel-face-cream",
    barcode: "4901301236219",
    name: "キュレル 潤浸保湿フェイスクリーム",
    maker: "花王",
    category: "保湿",
    pack: "40g",
    amount: 40,
    unit: "g",
    active: "セラミド機能成分、ユーカリエキス",
    target: "干燥性敏感肌、面部保湿",
    score: 9.3,
    tags: ["医药部外品", "敏感肌"],
    image: "https://images.unsplash.com/photo-1571781926291-c477ebfd024b?auto=format&fit=crop&w=1200&q=82",
    offers: [offer("cocokara", 1980), offer("matsukiyo", 2180), offer("welcia", 2380)],
  },
  {
    id: "ihada-medicated-balm",
    barcode: "4909978204135",
    name: "イハダ 薬用バーム",
    maker: "資生堂",
    category: "保湿",
    pack: "20g",
    amount: 20,
    unit: "g",
    active: "高精製ワセリン、抗肌荒れ有効成分",
    target: "反复干燥、肌肤屏障护理",
    score: 8.7,
    tags: ["医药部外品", "低刺激"],
    image: "https://images.unsplash.com/photo-1556228578-8c89e6adf883?auto=format&fit=crop&w=1200&q=82",
    offers: [offer("welcia", 1350), offer("matsukiyo", 1480), offer("cocokara", 1650)],
  },
]

export const cleanJanCode = (value = "") => String(value).replace(/\D/g, "")

export function getImageSrcSet(value) {
  try {
    const url = new URL(value)
    if (!/^(?:images\.unsplash\.com|cdn\.shopify\.com)$/.test(url.hostname)) return undefined
    return [480, 800, 1200].map((width) => {
      url.searchParams.set(url.hostname === "images.unsplash.com" ? "w" : "width", width)
      return `${url} ${width}w`
    }).join(", ")
  } catch { return undefined }
}

export function isOnlineStore(store = {}) {
  return /^(sundrug-00000|.+-online)$/i.test(String(store.id || "")) || /オンライン|online/i.test(String(store.name || ""))
}

export function distanceKm(lat1, lng1, lat2, lng2) {
  if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) return Infinity
  const toRad = Math.PI / 180
  const dLat = (lat2 - lat1) * toRad
  const dLng = (lng2 - lng1) * toRad
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(lat1 * toRad) * Math.cos(lat2 * toRad) * Math.sin(dLng / 2) ** 2
  return 2 * 6371 * Math.asin(Math.sqrt(Math.min(1, a)))
}

// Single-pass O(M) min/max/bestOffer without array allocations.
export function getPriceStats(product) {
  const offers = product?.offers
  if (!offers?.length) return { min: null, max: null, saving: null, bestOffer: null, storeCount: 0 }
  let min = Infinity, max = -Infinity, bestOffer = null
  for (const item of offers) {
    const p = item.price
    if (p < min) { min = p; bestOffer = item }
    if (p > max) max = p
  }
  return { min, max, saving: max - min, bestOffer, storeCount: offers.length }
}

export function getCatalogPrice(product) {
  const quoted = getPriceStats(product).min
  if (quoted !== null) return quoted
  const preview = product.pricePreview?.minPrice
  return Number.isFinite(preview) && preview > 0 ? preview : null
}

export function getBasketSummary(items = []) {
  let pricedCount = 0, minimumTotal = 0, visibleSaving = 0
  for (const product of items) {
    const stats = getPriceStats(product)
    if (stats.min === null) continue
    pricedCount++
    minimumTotal += stats.min
    visibleSaving += stats.saving
  }
  return { totalCount: items.length, pricedCount, minimumTotal, visibleSaving }
}

// Rank only stores that quote every selected product. Incomplete stores show coverage.
export function getStoreBaskets(items = []) {
  const stores = new Map()
  for (const { offers } of items) {
    const seen = new Set()
    for (const offer of offers) {
      const { id, name, address, lat, lng, price } = offer
      if (!id || seen.has(id) || isOnlineStore(offer) || !Number.isFinite(price) || price <= 0) continue
      seen.add(id)
      const row = stores.get(id) || { id, name, address, lat, lng, matched: 0, total: 0, includesMemberPrice: false }
      row.matched++
      row.total += price
      row.includesMemberPrice ||= Boolean(offer.member)
      stores.set(id, row)
    }
  }
  const rows = [...stores.values()]
  for (const row of rows) {
    if (row.matched !== items.length) row.total = null
  }
  return rows.sort((a, b) => b.matched - a.matched || (a.total ?? 0) - (b.total ?? 0))
}

export function getBestSingleStoreBasket(items = [], rows = getStoreBaskets(items)) {
  if (rows[0]?.total == null) return null
  const { matched, ...best } = rows[0]
  return { ...best, premium: best.total - getBasketSummary(items).minimumTotal }
}

export function getMapUrl(place = {}) {
  const query = Number.isFinite(place.lat) && Number.isFinite(place.lng)
    ? `${place.lat},${place.lng}`
    : [place.name, place.address].filter(Boolean).join(" ")
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(query)}`
}

export function sanitizePriceSnapshots(value, now = Date.now()) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).slice(-MAX_COMPARE).flatMap(([productId, snapshot]) => {
    const savedAt = Number(snapshot?.savedAt)
    if (!productId || !Number.isFinite(savedAt) || savedAt > now + 300_000 || now - savedAt > PRICE_SNAPSHOT_MAX_AGE || !Array.isArray(snapshot.offers)) return []
    const offers = snapshot.offers.slice(0, 50).flatMap((offer) => {
      const price = Number(offer?.price)
      if (!offer?.id || !offer?.name || !Number.isFinite(price) || price <= 0 || price > 10_000_000) return []
      return [{
        id: String(offer.id).slice(0, 128),
        name: String(offer.name).slice(0, 200),
        chain: String(offer.chain || "").slice(0, 200),
        address: String(offer.address || "").slice(0, 300),
        lat: Number.isFinite(offer.lat) ? offer.lat : null,
        lng: Number.isFinite(offer.lng) ? offer.lng : null,
        price,
        member: Boolean(offer.member),
        sampledAt: typeof offer.sampledAt === "string" && Number.isFinite(Date.parse(offer.sampledAt)) ? offer.sampledAt : null,
        distance: Number.isFinite(offer.distance) ? offer.distance : null,
      }]
    })
    return offers.length ? [[String(productId).slice(0, 128), { savedAt, offers }]] : []
  }))
}

export function sanitizeCompareSelection(value, max = MAX_COMPARE) {
  if (!Array.isArray(value)) return []
  return [...new Set(value.map((id) => String(id || "").trim()).filter(Boolean))].slice(0, max)
}

export function getCompareSelectionFromSearch(search = "") {
  const value = new URLSearchParams(search).get("compare")
  return sanitizeCompareSelection(value ? value.split(",") : [])
}

// Single O(M) linear min-scan with zero array allocations.
export function getClosestOffer(product, location) {
  if (!location || !Number.isFinite(location.lat) || !Number.isFinite(location.lng) || !product?.offers?.length) return null
  let best = null, bestDistance = Infinity
  for (const item of product.offers) {
    if (isOnlineStore(item) || !Number.isFinite(item.lat) || !Number.isFinite(item.lng)) continue
    const distance = distanceKm(location.lat, location.lng, item.lat, item.lng)
    if (distance < bestDistance) {
      bestDistance = distance
      best = item
    }
  }
  return best ? { ...best, distance: bestDistance } : null
}

export const getUnitPrice = (product) => {
  const price = getPriceStats(product).min
  return price === null || !Number.isFinite(product.amount) || product.amount <= 0 ? null : price / product.amount
}

// Schwartzian transform: compute sort keys once O(N) instead of O(N log N) inside comparator.
// Keep relevance for searches and explicit sorts. Discovery only ranks loaded items.
function discoveryKey(product, now) {
  const preview = product.pricePreview
  const stats = getPriceStats(product)
  const count = preview?.storeCount || stats.storeCount
  if (!count) return 5
  const { ageDays, stale } = getPriceFreshness(preview?.latestCollectedAt || stats.bestOffer?.sampledAt, now)
  if (stale) return 4
  return (ageDays <= 7 ? 0 : 2) + (count > 1 ? 0 : 1)
}

export function filterProducts(items, { query = "", segment = "全部", brand = "", maxPrice = MAX_PRICE, sort = "score", location = null } = {}) {
  const needle = query.trim().normalize("NFKC").toLocaleLowerCase("ja-JP")
  const janNeedle = cleanJanCode(query)
  const decorated = []
  const now = Date.now()

  for (const product of items) {
    if (segment !== "全部" && product.category !== segment && getCatalogCategory(product) !== segment) continue
    if (brand && product.maker !== brand) continue
    const catalogPrice = getCatalogPrice(product)
    if (catalogPrice !== null && catalogPrice > maxPrice) continue
    if (needle) {
      const text = [product.name, product.maker, product.category, product.barcode, product.pack, product.active, product.target, ...product.tags]
        .join(" ")
        .normalize("NFKC")
        .toLocaleLowerCase("ja-JP")
      if (!text.includes(needle) && !(janNeedle.length >= 4 && product.barcode.includes(janNeedle))) continue
    }

    let key = 0
    if (sort === "price") key = catalogPrice ?? Infinity
    else if (sort === "unit") key = getUnitPrice(product) ?? Infinity
    else if (sort === "saving") key = -(getPriceStats(product).saving ?? -1)
    else if (sort === "distance" && location) key = getClosestOffer(product, location)?.distance ?? Infinity
    else if (sort === "discovery") key = discoveryKey(product, now)
    else key = -product.score

    decorated.push({ product, key })
  }

  decorated.sort((a, b) => a.key - b.key)
  return decorated.map(({ product }) => product)
}

const jpyFormatter = new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY", maximumFractionDigits: 0 })
const jpyUnitFormatter = new Intl.NumberFormat("ja-JP", { style: "currency", currency: "JPY", maximumFractionDigits: 1 })

export function formatPrice(value) {
  if (value === null || value === undefined) return "待查询"
  return jpyFormatter.format(value)
}

export function getPriceFreshness(value, now = Date.now()) {
  if (!value) return { ageDays: null, label: "更新时间未知", stale: true }
  const sampledAt = new Date(value).getTime()
  if (!Number.isFinite(sampledAt)) return { ageDays: null, label: "更新时间未知", stale: true }
  const ageDays = Math.max(0, tokyoDay(now) - tokyoDay(sampledAt))
  if (ageDays === 0) return { ageDays, label: "今日采集", stale: false }
  if (ageDays <= 30) return { ageDays, label: `${ageDays} 天前采集`, stale: false }
  return { ageDays, label: `超过 30 天`, stale: true }
}

export function formatUnitPrice(product) {
  const price = getUnitPrice(product)
  return price === null ? "待查询" : `${jpyUnitFormatter.format(price)}/${product.unit}`
}

export const formatDistance = (value) => value < 1 ? `${Math.round(value * 1000)}m` : `${value.toFixed(1)}km`

// Compare like-for-like ordinary shelf prices only.
export function shelfBenchmark(offers, input, now = Date.now()) {
  const prices = offers.filter(o => {
    const age = now - Date.parse(o.sampledAt)
    return !o.member && !isOnlineStore(o) && Number.isSafeInteger(o.price) && o.price > 0 &&
      age >= 0 && age <= 7 * 86400000
  }).map(o => o.price).sort((a,b) => a-b)
  if (!prices.length) return null
  const mid = Math.floor(prices.length / 2)
  const median = prices.length >= 3 ? (prices[mid] + prices[Math.floor((prices.length-1)/2)]) / 2 : null
  const delta = /^\d+$/.test(input) && Number.isSafeInteger(+input) && +input > 0 ? +input - prices[0] : null
  return { count: prices.length, minimum: prices[0], median, delta }
}

// One store must cover the least widely quoted item. Only try pairs with such a store.
export function bestSplit(items, ceiling = Infinity) {
  if (items.length < 2) return null
  const stores = new Map()
  const byProduct = items.map(({ offers }) => {
    const prices = new Map()
    for (const offer of offers) {
      if (!offer.id || isOnlineStore(offer) || !Number.isFinite(offer.price) || offer.price <= 0 || prices.has(offer.id)) continue
      prices.set(offer.id, offer)
      stores.set(offer.id, offer)
    }
    return prices
  })
  const rare = byProduct.reduce((a,b) => a.size <= b.size ? a : b)
  let best = null
  const seen = new Set()
  for (const a of rare.keys()) {
    seen.add(a)
    for (const b of stores.keys()) {
      if (seen.has(b)) continue
      let total = 0
      const groups = [{ store: stores.get(a), lines: [] }, { store: stores.get(b), lines: [] }]
      for (const [i, prices] of byProduct.entries()) {
        const left = prices.get(a), right = prices.get(b)
        if (!left && !right) break
        const pickRight = !left || (right && (right.price < left.price ||
          (right.price === left.price && left.member && !right.member)))
        const quote = pickRight ? right : left
        total += quote.price
        if (total >= ceiling) break
        groups[pickRight ? 1 : 0].lines.push({ product: items[i], quote })
        if (i === items.length - 1 && groups.every(group => group.lines.length)) {
          best = { total, groups }
          ceiling = total
        }
      }
    }
  }
  return best
}
