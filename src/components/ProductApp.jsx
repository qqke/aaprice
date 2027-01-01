import { readLocation, requestLocation } from "@/lib/location.mjs"
import { ArrowLeft, Heart, LoaderCircle, LocateFixed, MapPin, Save, Scale } from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"

import AppShell, { AppLoading } from "@/components/AppShell"
import CommercialPurchaseButton from "@/components/CommercialPurchaseButton"
import ProductImage from "@/components/ProductImage"
import useStoreSearch from "@/components/useStoreSearch"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { GlassButton } from "@/components/liquid-glass/glass-button"
import { GlassCard } from "@/components/liquid-glass/glass-card"
import { Input } from "@/components/ui/input"
import {

  fetchCommercialOffers,
  fetchCurrentProfile,
  fetchFavoriteFlags,
  fetchStoresByIds,
  fetchPersonalLogs,
  fetchStoreQuotes,
  fetchProductById,
  fetchPublicCatalogPricePreviews,
  friendlyApiError,
  getSession,
  mapProductRow,
  offersFromPriceRows,
  recordRecentView,
  recordCommercialClick,
  recordTelemetryEvent,
  savePersonalLog,
  submitStorePrice,
  toggleFavorite,
} from "@/lib/aprice-api.mjs"
import { shelfBenchmark, distanceKm, formatDistance, formatPrice, formatUnitPrice, getClosestOffer, getMapUrl, getPriceFreshness, getPriceStats, isOnlineStore, sanitizeCompareSelection } from "@/lib/products.mjs"
import { appPath } from "@/lib/paths.mjs"

const formatDate = (value) => value ? new Intl.DateTimeFormat("ja-JP", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value)) : "未知"
const COMPARE_SELECTION_KEY = "aprice:compare-selection"

export default function ProductApp() {
  const pageParams = typeof window === "undefined" ? new URLSearchParams() : new URLSearchParams(window.location.search)
  const productId = pageParams.get("id") || ""
  const requestedStoreId = String(pageParams.get("store") || "").slice(0, 128)
  const scannedPrice = pageParams.get("price") || ""
  const scanIntent = pageParams.get("scan") === "1"
  const recordIntent = pageParams.get("record") === "1"
  const [session, setSession] = useState(null)
  const [profile, setProfile] = useState(null)
  const [product, setProduct] = useState(null)
  const [priceRows, setPriceRows] = useState([])
  const [stores, setStores] = useState([])
  const [favorites, setFavorites] = useState([])
  const [logs, setLogs] = useState([])
  const [favoriteBusy, setFavoriteBusy] = useState(false)
  const [productPending, setProductPending] = useState(true)
  const [storesPending, setStoresPending] = useState(false)
  const [moreLogs, setMoreLogs] = useState(false)
  const [loadingLogs, setLoadingLogs] = useState(false)

  const [pricePreview, setPricePreview] = useState(null)
  const [previewError, setPreviewError] = useState("")
  const [commercialOffer, setCommercialOffer] = useState(null)
  const [commercialBusy, setCommercialBusy] = useState(false)
  const [commercialStatus, setCommercialStatus] = useState("")
  const [location, setLocation] = useState(readLocation)
  const [locating, setLocating] = useState(false)
  const [locationStatus, setLocationStatus] = useState("")
  const [loading, setLoading] = useState(true)
  const [loadRetry, setLoadRetry] = useState(0)
  const [priceLoading, setPriceLoading] = useState(false)
  const [pricesLoaded, setPricesLoaded] = useState(false)
  const [savingPrice, setSavingPrice] = useState(false)
  const priceSaveBusy = useRef(false)
  const priceInputRef = useRef(null)
  const storeChosen = useRef(Boolean(requestedStoreId))
  const scanLocationRequested = useRef(false)
  const savedPersonalEntries = useRef(new Set())
  const [status, setStatus] = useState("")
  const [storeSearch, setStoreSearch] = useState("")
  const [visibleStoreLimit, setVisibleStoreLimit] = useState(20)
  const [recordOpen, setRecordOpen] = useState(recordIntent || Boolean(scannedPrice) || (typeof window !== "undefined" && window.location.hash === "#record-price"))
  const [form, setForm] = useState({ store_id: requestedStoreId, price_yen: /^\d+$/.test(scannedPrice) ? scannedPrice : "", note: "", evidence_url: "", share_to_public: false })
  const storeSearchResult = useStoreSearch(storeSearch, { enabled: Boolean(session), location, physicalOnly: true })

  const loadHistory = async (userId, id, offset = 0) => {
    setLoadingLogs(true)
    try {
      const page = await fetchPersonalLogs(userId, { productId: id, offset, limit: 11 })
      setMoreLogs(page.length > 10)
      setLogs(items => [...items.slice(0, offset), ...page.slice(0, 10)])
    } finally { setLoadingLogs(false) }
  }

  useEffect(() => {
    if (!session || !priceRows.length) return
    let active = true
    setStoresPending(true)
    fetchFavoriteFlags("store", offersFromPriceRows(priceRows).map(offer => offer.id)).then(flags => {
      if (active) setFavorites(items => [...items.filter(item => item.entity_type !== "store"), ...flags])
    }).catch(error => { if (active) setStatus(friendlyApiError(error)) })
      .finally(() => { if (active) setStoresPending(false) })
    return () => { active = false }
  }, [session, priceRows])

  const loadPrivate = async (id, activeSession) => {
    const [storeResult, favoriteResult, logResult] = await Promise.allSettled([
      fetchStoresByIds(requestedStoreId ? [requestedStoreId] : []), fetchFavoriteFlags("product", [id]), loadHistory(activeSession.user.id, id),
    ])
    const validStores = storeResult.status === "fulfilled" ? storeResult.value.filter(store => !isOnlineStore(store)) : []
    setStores(validStores)
    if (requestedStoreId && !validStores.some(store => String(store.id) === requestedStoreId)) {
      setForm(value => ({ ...value, store_id: "" }))
      setStatus("指定的实体门店未能加载，请重新搜索并选择。")
    }
    setProductPending(false)
    if (favoriteResult.status === "fulfilled") {
      setFavorites(items => [...items.filter(item => item.entity_type !== "product"), ...favoriteResult.value])
      if (favoriteResult.value.some((item) => item.entity_type === "product" && String(item.entity_id) === String(id))) void recordTelemetryEvent("favorite_revisited", { entity_type: "product", product_id: id }).catch(() => {})
    }


    const failed = [storeResult, favoriteResult, logResult].find((result) => result.status === "rejected")
    if (failed) setStatus(friendlyApiError(failed.reason))
  }

  const loadPrices = async () => {
    if (priceLoading) return
    setPriceLoading(true)
    setStatus("")
    try {
      const rows = await fetchStoreQuotes(productId)
      setPriceRows(rows)
      setPricesLoaded(true)
      const offerCount = offersFromPriceRows(rows).length
      void recordTelemetryEvent(offerCount ? "price_query_succeeded" : "price_query_empty", { product_id: productId, offer_count: offerCount, has_location: Boolean(location) }).catch(() => {})

      setPricePreview(null)
      setPreviewError("")
      if (offerCount) void recordTelemetryEvent("public_price_preview_seen", { product_id: productId, store_count: offerCount }).catch(() => {})
    } catch (error) {
      setStatus(friendlyApiError(error))
      try {
        const previews = await fetchPublicCatalogPricePreviews([productId])
        setPricePreview(previews[productId] || null)
      } catch (previewFailure) { setPreviewError(friendlyApiError(previewFailure)) }
    } finally { setPriceLoading(false) }
  }

  useEffect(() => {
    let active = true
    ;(async () => {
      try {
        if (!productId) throw new Error("URL 中缺少商品 id")
        const signal = AbortSignal.timeout(12000)
        const row = await fetchProductById(productId, { signal }).catch((error) => {
          if (signal.aborted) throw new Error("读取商品超时，请检查网络后重试。")
          throw error
        })
        if (!row) throw new Error("数据库中没有这件商品")
        if (!active) return
        const mappedProduct = mapProductRow(row)
        setProduct(mappedProduct)
        setLoading(false)
        recordRecentView(mappedProduct)
        void loadPrices()
        void recordTelemetryEvent("product_viewed", { product_id: productId }).catch(() => {})
        fetchCommercialOffers([productId]).then((rows) => {
          if (!active) return
          const offer = rows[0] || null
          setCommercialOffer(offer)
        }).catch(() => {})
        const activeSession = await getSession().catch(() => null)
        if (!active) return
        setSession(activeSession)
        if (activeSession) {
          const currentProfile = await fetchCurrentProfile().catch(() => null)
          if (!active) return
          setProfile(currentProfile)
          await loadPrivate(productId, activeSession)
        }
      } catch (error) {
        if (active) setStatus(friendlyApiError(error))
      } finally {
        if (active) setLoading(false)
      }
    })()
    return () => { active = false }
  }, [loadRetry])

  useEffect(() => {
    if (!loading && recordIntent && session) {
      const frame = requestAnimationFrame(() => { priceInputRef.current?.focus(); priceInputRef.current?.scrollIntoView({ block: "center" }) })
      return () => cancelAnimationFrame(frame)
    }
    if (!loading && window.location.hash === "#record-price") requestAnimationFrame(() => document.getElementById("record-price")?.scrollIntoView({ block: "start" }))
  }, [loading, recordIntent, session])

  const offers = useMemo(() => offersFromPriceRows(priceRows).map((offer) => location && !isOnlineStore(offer) && Number.isFinite(offer.lat) && Number.isFinite(offer.lng) ? { ...offer, distance: distanceKm(location.lat, location.lng, offer.lat, offer.lng) } : offer), [priceRows, location])
  const pricedProduct = product ? { ...product, offers } : null
  const stats = pricedProduct ? getPriceStats(pricedProduct) : null
  const closest = getClosestOffer({ offers }, location)
  const closestOfferId = closest?.id || null
  const recommendedOffer = offers.find(({ id }) => String(id) === String(closestOfferId)) || stats?.bestOffer

  const [observed, setObserved] = useState(/^\d+$/.test(scannedPrice) ? scannedPrice : "")
  const benchmark = useMemo(() => shelfBenchmark(offers, observed), [offers, observed])
  const freshness = getPriceFreshness(stats?.bestOffer?.sampledAt || pricePreview?.latestCollectedAt)
  const unitPrice = stats?.bestOffer && product.pack !== "规格未登记" ? formatUnitPrice(pricedProduct) : null
  const canSortNearby = offers.length > 1 && offers.some(offer => Number.isFinite(offer.lat) && Number.isFinite(offer.lng))
  const productFavorite = favorites.some((item) => item.entity_type === "product" && String(item.entity_id) === String(productId))
  const physicalStores = stores.filter((store) => !isOnlineStore(store))
  const filteredStores = storeSearchResult.rows
  const visibleStores = filteredStores.slice(0, visibleStoreLimit)
  const selectedStoreOutsideSearch = physicalStores.find((store) => String(store.id) === String(form.store_id) && !filteredStores.some((match) => match.id === store.id))
  useEffect(() => {
    if (storeChosen.current || form.store_id || storeSearch || storeSearchResult.busy || storeSearchResult.error) return
    const nearest = location ? filteredStores.find(store => Number.isFinite(store.lat) && Number.isFinite(store.lng)) : null
    if (scanIntent || recordIntent) {
      if (nearest) selectStore(nearest.id, false)
    } else if (filteredStores[0]?.id) selectStore(filteredStores[0].id, false)
  }, [form.store_id, filteredStores, location, storeSearch, scanIntent, recordIntent])
  useEffect(() => {
    if (!scanIntent || location || scanLocationRequested.current) return
    scanLocationRequested.current = true
    void locate()
  }, [scanIntent, session, location])
  const locate = async () => {
    if (locating) return
    setLocating(true)
    setLocationStatus("正在获取当前位置…")
    try {
      setLocation(await requestLocation())
      setVisibleStoreLimit(20)
      setLocationStatus("已获取位置，实体店报价按距离排序；记录价格前请确认门店。")
    } catch (error) { setLocationStatus(error.message) }
    finally { setLocating(false) }
  }

  const selectStore = (storeId, manual = true) => {
    if (manual) storeChosen.current = true
    const selected = filteredStores.find(store => String(store.id) === String(storeId))
    if (selected) setStores(rows => [...rows.filter(row => row.id !== selected.id), selected])
    const latestPrice = offers.find((offer) => String(offer.id) === String(storeId))?.price
    setForm((value) => ({ ...value, store_id: storeId, price_yen: value.price_yen || (latestPrice ? String(latestPrice) : "") }))
  }

  const changeFavorite = async (type, id, desired) => {
    if (favoriteBusy) return
    setFavoriteBusy(true)
    try {
      await toggleFavorite(type, id, desired)
      setFavorites(items => {
        const rest = items.filter(item => item.entity_type !== type || String(item.entity_id) !== String(id))
        return desired ? [...rest, { entity_type: type, entity_id: id }] : rest
      })
      setStatus(`${desired ? "已收藏" : "已取消收藏"}${type === "product" ? "商品" : "门店"}。`)
    } catch (error) { setStatus(friendlyApiError(error)) }
    finally { setFavoriteBusy(false) }
  }
  const favoriteProduct = () => changeFavorite("product", productId, !productFavorite)

  const compareProduct = () => {
    let ids = [productId]
    try { ids = sanitizeCompareSelection([...JSON.parse(localStorage.getItem(COMPARE_SELECTION_KEY) || "[]"), productId]) } catch {}
    if (!ids.includes(String(productId))) { setStatus("清单已满，请先移除一件商品。"); return }
    window.location.assign(appPath(`/?compare=${ids.map((id) => encodeURIComponent(id)).join(",")}&compare_source=product`))
  }

  const openCommercialOffer = async () => {
    if (!commercialOffer || commercialBusy) return
    setCommercialBusy(true)
    setCommercialStatus("正在前往合作商店…")
    try { window.location.assign(await recordCommercialClick(commercialOffer.id, "product")) } catch (error) { setCommercialStatus(friendlyApiError(error)); setCommercialBusy(false) }
  }
  const commercialSection = commercialOffer && <section className="app-enter border-y py-5"><div className="flex items-center justify-between gap-4"><div><p className="text-xs text-muted-foreground">合作链接 · 购买可能为 LOWPRICE 带来收益</p><h2 className="mt-1 font-semibold">楽天市场购买</h2></div><CommercialPurchaseButton offer={commercialOffer} source="product" variant="outline" onClick={openCommercialOffer} disabled={commercialBusy}>{commercialBusy ? <LoaderCircle className="animate-spin" /> : <ArrowLeft className="rotate-180" />}{commercialBusy ? "跳转中" : "合作购买"}</CommercialPurchaseButton></div>{commercialStatus && <p className="mt-3 text-xs text-muted-foreground" role="status">{commercialStatus}</p>}</section>


  const priceField = <label><span className="mb-2 block text-sm font-medium">价格（日元）</span><Input ref={priceInputRef} type="number" min="1" inputMode="numeric" value={form.price_yen} onChange={(event) => setForm({ ...form, price_yen: event.target.value })} required /></label>

  const savePrice = async (event) => {
    event.preventDefault()
    if (priceSaveBusy.current) return
    if (form.share_to_public && !form.store_id) { setStatus("提交公共价格时必须选择门店。"); return }
    priceSaveBusy.current = true
    setSavingPrice(true)
    setStatus("正在保存价格…")
    let personalSaved = false
    try {
      const entry = { product_id: productId, store_id: form.store_id || null, price_yen: Number(form.price_yen), note: form.note.trim(), purchased_at: new Date().toISOString().slice(0, 10) }
      const entryKey = JSON.stringify([session.user.id, entry])
      // This checkpoint only covers confirmed saves while this page remains open.
      if (!savedPersonalEntries.current.has(entryKey)) {
        await savePersonalLog(entry)
        savedPersonalEntries.current.add(entryKey)
      }
      personalSaved = true
      let successMessage = "个人价格记录已保存。"
      if (form.share_to_public) {
        const response = await submitStorePrice({ ...entry, store_id: form.store_id, evidence_url: form.evidence_url.trim(), share_to_public: true })
        const submission = Array.isArray(response) ? response[0] : response
        successMessage = submission?.review_status === "approved" ? "个人记录已保存，公共价格已通过审核。"
          : submission?.review_status === "rejected" ? "个人记录已保存，这条公共价格此前未通过审核。"
          : "个人记录已保存，公共价格已提交审核。"
      }
      setForm({ store_id: "", price_yen: "", note: "", evidence_url: "", share_to_public: false })
      savedPersonalEntries.current.delete(entryKey)
      setStatus(successMessage)
      try {
        await loadHistory(session.user.id, productId)
      } catch {
        setStatus(`${successMessage} 记录列表暂未刷新，请刷新页面查看。`)
      }
      globalThis.requestAnimationFrame?.(() => priceInputRef.current?.focus())
    } catch (error) {
      setStatus(personalSaved ? `个人记录已保存，但公共提交未确认成功：${friendlyApiError(error)}。请先查看个人中心的提交记录；本页重试不会重复保存相同的私人记录。` : friendlyApiError(error))
    } finally { priceSaveBusy.current = false; setSavingPrice(false) }
  }

  if (loading) return <AppShell title="商品详情"><AppLoading label="正在读取商品…" /><div className="mx-auto max-w-[1200px] px-4 pb-8"><Button asChild variant="outline"><a href={appPath("/")}>返回搜索</a></Button></div></AppShell>
  if (!product) return <AppShell eyebrow="商品" title="无法打开商品" description={status}><div className="mx-auto flex max-w-[1200px] flex-wrap gap-2 px-4 pb-24"><Button onClick={() => { setStatus(""); setLoading(true); setLoadRetry((value) => value + 1) }}><LoaderCircle className={loading ? "animate-spin" : "hidden"} />重试</Button><Button asChild variant="outline"><a href={appPath("/")}>返回搜索</a></Button></div></AppShell>

  return (
    <AppShell title={<span className="flex items-center gap-3"><span aria-hidden="true" className="block size-16 shrink-0 overflow-hidden rounded-xl border bg-white lg:hidden"><ProductImage src={product.image} alt={product.name} width="80" height="80" sizes="80px" className="h-full w-full object-contain p-2" /></span><span>{product.name}</span></span>} description={[product.maker, product.pack !== "规格未登记" && product.pack, product.barcode && ("JAN " + product.barcode)].filter(Boolean).join(" / ")} session={session} profile={profile} actions={<div className="flex"><Button asChild variant="ghost"><a href={appPath("/?restore=1#catalog")}><ArrowLeft /> 返回结果</a></Button></div>}>
      <section className="mx-auto grid max-w-[1200px] gap-5 px-4 pb-[calc(6rem+env(safe-area-inset-bottom))] sm:px-6 lg:gap-8 lg:grid-cols-[0.7fr_1.3fr] lg:px-8 lg:pb-24">
        <div className="order-2 min-w-0 lg:order-1 lg:sticky lg:top-24 lg:self-start">
          <GlassCard className="app-enter overflow-hidden rounded-2xl">
            <div className="aspect-[4/3] bg-muted"><ProductImage src={product.image} sizes="(min-width: 1024px) 40vw, 100vw" width="1200" height="900" alt={product.name} fetchPriority="high" decoding="async" className="h-full w-full bg-white object-contain p-4" /></div>
            <div className="p-6"><div className="flex flex-wrap gap-2"><Badge>{product.category}</Badge>{product.pack !== "规格未登记" && <Badge variant="outline">{product.pack}</Badge>}</div>{product.active !== "商品说明未登记" && <p className="mt-5 text-sm leading-relaxed text-muted-foreground">{product.active}</p>}</div>
          </GlassCard>

        </div>

        <div className="order-1 min-w-0 space-y-5 lg:order-2 lg:space-y-8">
          {product.sourceRow?.needs_details && <p className="rounded-xl border bg-card px-4 py-3 text-sm" role="status">商品已登记，可先记录价格。资料待管理员完善。</p>}
          {status && <p className="rounded-xl border bg-card px-4 py-3 text-sm" role="status" aria-live="polite">{status}</p>}
          {previewError && <div className="rounded-xl border border-destructive/25 bg-destructive/5 p-4" role="alert"><p className="text-sm">价格预览暂时无法加载：{previewError}</p><Button variant="outline" className="mt-3" onClick={() => { setLoading(true); setLoadRetry((value) => value + 1) }}>重试价格预览</Button></div>}
          <section id="store-prices">
            {(pricePreview || offers.length > 0) && <div className="quote-summary">
              <div>
                <h2 className="text-sm font-medium">{offers.length > 1 ? "门店最低价" : offers.length ? "门店报价" : "近期最低价"}{stats.bestOffer?.member && " · 会员价"}</h2>
                <p className="my-1 text-4xl font-bold tracking-tight">{formatPrice(stats.min ?? pricePreview?.minPrice)}</p>
                {offers.length === 1 && <h3 className="font-medium">{stats.bestOffer.name}</h3>}
                <p className="text-xs">{offers.length > 1 && <>{stats.bestOffer.name} · </>}{freshness.label}{(freshness.stale || freshness.ageDays > 7) && " · 价格可能已变动"}</p>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm sm:grid">
                {stats.saving > 0 && <p>门店差价 <strong>{formatPrice(stats.saving)}</strong></p>}
                {unitPrice && unitPrice !== "待查询" && <p>{unitPrice}</p>}
                {!session && <p className="text-xs opacity-80">匿名价格预览</p>}
              </div>
            </div>}
            {closest && offers.length > 1 && <p className="mt-2 text-sm">
              最近 · {closest.name} · {formatDistance(closest.distance)} · <strong>{formatPrice(closest.price)}</strong>
              {closest.member && " 会员价"}{closest.price === stats.min ? " · 也是最低价" : " · 比最低价多 " + formatPrice(closest.price - stats.min)}
            </p>}
            {benchmark && <div className="mt-3 rounded-xl border p-3 text-sm">
              <p>近 7 天普通价 · {benchmark.count} 家最低 <strong>{formatPrice(benchmark.minimum)}</strong>
                {benchmark.median != null && <> · 中位数 ¥{benchmark.median.toLocaleString("ja-JP")}</>}
              </p>
              <label className="mt-2 flex items-center gap-3">眼前含税价 ¥
                <Input className="min-w-0 flex-1" inputMode="numeric" placeholder="输入价格看差额" value={observed}
                  onChange={e => setObserved(e.target.value.normalize("NFKC").replaceAll(",", "").trim())} />
              </label>
              <p role="status" className="mt-1 font-semibold">{benchmark.delta == null ? (observed ? "请输入正整数日元" : "") :
                benchmark.delta === 0 ? "与近期普通最低价持平" :
                (benchmark.delta > 0 ? "比近期普通最低价贵 " : "比近期普通最低价低 ") + formatPrice(Math.abs(benchmark.delta))}</p>
            </div>}
            {offers.length > 1 && recommendedOffer && (!session || !recordOpen) && <div className="product-mobile-actions mt-3 lg:hidden">
              <div className="flex gap-2"><Button asChild className="min-w-0 flex-1"><a href={getMapUrl(recommendedOffer)} target="_blank" rel="noreferrer" onClick={() => void recordTelemetryEvent("map_opened", { source: "mobile_recommendation", product_id: productId, store_id: recommendedOffer.id }).catch(() => {})}><MapPin />{recommendedOffer.member ? "会员价门店" : closestOfferId ? "最近门店" : "最低价门店"}</a></Button>
                {session ? <Button variant="outline" size="icon-lg" aria-label="收藏商品" aria-pressed={productFavorite} disabled={favoriteBusy || productPending} onClick={favoriteProduct}><Heart className={productFavorite ? "fill-current" : ""} /></Button> : <Button asChild variant="outline"><a href={appPath(`/login/?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`)}>登录收藏</a></Button>}</div>
            </div>}
            {offers.length !== 1 && <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-lg font-semibold">门店报价{offers.length > 0 && <span className="ml-2 text-sm font-normal text-muted-foreground">{offers.length} 家</span>}</h2>
              {canSortNearby && <Button variant="outline" size="sm" onClick={locate} disabled={locating}><LocateFixed />{locating ? "正在定位…" : location ? "更新位置" : "按附近排序"}</Button>}
            </div>}
            {canSortNearby && <p className="mt-1 text-xs text-muted-foreground" role="status">{locationStatus || (location ? "按距离排序，位置保留 30 分钟" : "按价格从低到高排列")}</p>}
                {offers.length ? <><div className="mt-3 divide-y border-y">{offers.toSorted((a, b) => (location ? (a.distance ?? Infinity) - (b.distance ?? Infinity) : a.price - b.price)).map((offer) => {
                  const isFavorite = favorites.some((item) => item.entity_type === "store" && String(item.entity_id) === String(offer.id))
                  const mapUrl = getMapUrl(offer)
                  const premium = offer.price - stats.min
                  return <div key={offer.id} className="store-row"><div className="min-w-0 flex-1"><div className="flex flex-wrap items-center gap-2">{offers.length > 1 && <h3 className="font-medium">{offer.name}</h3>}{offers.length > 1 && offer.price === stats.min && <Badge>最低</Badge>}{offers.length > 1 && String(offer.id) === String(closestOfferId) && <Badge variant="outline">最近</Badge>}</div><p className="mt-1 text-xs text-muted-foreground">{offer.address || offer.chain}{offer.distance !== null && ` · ${formatDistance(offer.distance)}`}{offers.length > 1 && ` · ${formatDate(offer.sampledAt)}`}</p></div>{offers.length > 1 && <div className="store-amount text-right"><p className="font-mono text-xl font-semibold">{formatPrice(offer.price)}</p><p className="text-xs text-muted-foreground">{offer.member ? "会员价" : "店头价"}{premium > 0 && ` · 比最低多 ${formatPrice(premium)}`}</p></div>}{session && <Button variant="ghost" size="icon" disabled={favoriteBusy || storesPending} onClick={() => changeFavorite("store", offer.id, !isFavorite)} aria-label={isFavorite ? `取消收藏 ${offer.name}` : `收藏 ${offer.name}`}><Heart className={isFavorite ? "fill-current text-primary" : ""} /></Button>}{mapUrl && <Button asChild variant="outline" size="sm"><a href={mapUrl} target="_blank" rel="noreferrer" aria-label={`在地图查看 ${offer.name}`} onClick={() => void recordTelemetryEvent("map_opened", { product_id: productId, store_id: offer.id }).catch(() => {})}><MapPin />地图</a></Button>}</div>
                })}</div><p className="mt-3 text-xs leading-relaxed text-muted-foreground">实体店价格请以店头结算为准。</p></> : priceLoading ? <p role="status" className="flex items-center gap-2 py-6"><LoaderCircle className="animate-spin" />正在查询报价…</p> :
              <div className="mt-3 rounded-2xl border border-dashed p-4">
                <p className="mb-3 text-sm text-muted-foreground">{pricesLoaded ? "暂无近期报价。看到店内价格时，可以先记下来。" : "门店报价暂时无法加载。"}</p>
                <div className="flex flex-wrap gap-2">
                  {pricesLoaded && (session ? <Button onClick={() => { setRecordOpen(true); requestAnimationFrame(() => priceInputRef.current?.focus()) }}>记录价格</Button> :
                    <Button asChild><a href={appPath(`/login/?redirect=${encodeURIComponent(appPath("/product/?id=" + encodeURIComponent(productId) + "&record=1"))}`)}>登录后记价</a></Button>)}
                  <Button variant="outline" onClick={loadPrices}>重新查询报价</Button>
                </div>
              </div>}
          </section>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" onClick={compareProduct}><Scale />加入比价</Button>
            {session ? <Button variant="outline" className={offers.length > 1 && recommendedOffer && (!session || !recordOpen) ? "hidden lg:inline-flex" : ""} disabled={favoriteBusy || productPending} onClick={favoriteProduct}><Heart className={productFavorite ? "fill-current" : ""} />{productFavorite ? "已收藏" : "收藏"}</Button>
              : <Button asChild variant="outline" className={offers.length > 1 && recommendedOffer && (!session || !recordOpen) ? "hidden lg:inline-flex" : ""}><a href={appPath(`/login/?redirect=${encodeURIComponent(window.location.pathname + window.location.search)}`)}>登录收藏</a></Button>}
          </div>
              {commercialSection}

              {session && <details open={recordOpen} onToggle={(event) => setRecordOpen(event.currentTarget.open)} id="record-price" className="scroll-mt-24 rounded-2xl border bg-card p-4 sm:p-6">
                <summary className="cursor-pointer text-lg font-semibold">记录价格</summary>
                <p className="mt-2 text-xs text-muted-foreground">默认仅自己可见，可选择提交公开审核。</p>
                <form onSubmit={savePrice} className="mt-6 grid gap-4 sm:grid-cols-2">
                  {priceField}


                  <label><span className="mb-2 block text-sm font-medium">门店</span><select aria-label="门店" value={form.store_id} onChange={(event) => selectStore(event.target.value)} className="h-11 w-full rounded-xl border bg-background px-3 text-sm"><option value="">{location ? "选择附近门店（可选）" : "选择门店（可选）"}</option>{selectedStoreOutsideSearch && <option value={selectedStoreOutsideSearch.id}>{selectedStoreOutsideSearch.name}（已选择）</option>}{visibleStores.map((store) => <option key={store.id} value={store.id}>{store.name}{location && Number.isFinite(store.lat) && Number.isFinite(store.lng) ? ` · ${formatDistance(distanceKm(location.lat, location.lng, store.lat, store.lng))}` : ""}</option>)}</select>{filteredStores.length > visibleStores.length && <Button type="button" variant="ghost" size="sm" className="mt-2 px-0" onClick={() => setVisibleStoreLimit((value) => value + 20)}>加载更多</Button>}</label>
                  {(recordIntent || scanIntent) && !location && <Button type="button" variant="outline" className="sm:col-span-2" onClick={locate} disabled={locating}><LocateFixed />{locating ? "正在定位…" : "选择附近门店：获取当前位置"}</Button>}
                  {(scanIntent || recordIntent) && <p className="text-xs text-muted-foreground sm:col-span-2" role="status">{locationStatus || (location ? "默认选择距离最近的实体店，保存前请确认，可手动更换。" : "允许定位后自动选择最近门店，也可手动搜索。")}</p>}
                  <details className="sm:col-span-2" open={recordIntent ? undefined : true}><summary className="cursor-pointer text-sm font-medium">搜索门店与定位</summary><label><span className="mb-2 block text-sm font-medium">搜索门店</span><Input type="search" value={storeSearch} onChange={(event) => { setStoreSearch(event.target.value); setVisibleStoreLimit(20) }} placeholder="店名、连锁、城市或地址" maxLength={200} onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); if (!storeSearchResult.busy && !storeSearchResult.error && filteredStores[0]) selectStore(String(filteredStores[0].id)) } }} /></label><p className="mt-2 text-xs text-muted-foreground" role={storeSearchResult.error ? "alert" : "status"} aria-live="polite">{storeSearchResult.busy ? "正在搜索完整门店目录…" : storeSearchResult.error || (filteredStores.length === 100 ? "显示前 100 家，请补充城市、地址或完整店名。" : `匹配 ${filteredStores.length} 家门店`)}{storeSearchResult.error && <Button type="button" variant="link" size="sm" onClick={storeSearchResult.retry}>重试门店搜索</Button>}</p><div className="mt-2 flex flex-wrap items-center gap-3"><p className="text-xs text-muted-foreground" role="status">{location ? "已按 GPS 距离排序" : "未定位，可按门店名称搜索"}{storeSearch && !filteredStores.length ? "；请尝试店名、城市或连锁名称。" : ""}</p>{!location && <Button type="button" variant="ghost" size="sm" className="h-8 px-2" onClick={locate} disabled={locating}><LocateFixed />{locating ? "正在定位…" : "获取当前位置"}</Button>}</div></details>
                  <details className="sm:col-span-2">
                    <summary className="cursor-pointer text-sm font-medium text-muted-foreground">补充信息与公共提交（可选）</summary>
                    <div className="mt-4 grid gap-4 sm:grid-cols-2"><label><span className="mb-2 block text-sm font-medium">备注</span><Input value={form.note} onChange={(event) => setForm({ ...form, note: event.target.value })} placeholder="会员价、促销等" /></label><label><span className="mb-2 block text-sm font-medium">凭证 URL</span><Input type="url" value={form.evidence_url} onChange={(event) => setForm({ ...form, evidence_url: event.target.value })} /></label><label className="flex items-center gap-3 self-end pb-2 text-sm"><input type="checkbox" checked={form.share_to_public} onChange={(event) => setForm({ ...form, share_to_public: event.target.checked })} /> 提交公共比价审核</label></div>
                  </details>
                  <div className="flex items-end sm:col-span-2"><GlassButton type="submit" material="tinted" size="lg" pull={false} className="w-full bg-primary text-primary-foreground" disabled={savingPrice}>{savingPrice ? <LoaderCircle className="animate-spin" /> : <Save />}{savingPrice ? "正在保存" : "保存价格"}</GlassButton></div>
                </form>
              </details>}

              {logs.length > 0 && <details><summary className="cursor-pointer text-lg font-semibold">查看我的历史记录</summary><div className="mt-5 divide-y border-y">{logs.map((log) => <div key={log.id} className="flex items-center justify-between gap-4 py-4"><div><p className="font-medium">{log.stores?.name || "未指定门店"}</p><p className="mt-1 text-xs text-muted-foreground">{log.purchased_at || log.created_at} · {log.note || "无备注"}</p></div><span className="font-mono font-semibold">{formatPrice(log.price_yen)}</span></div>)}</div>{moreLogs && <Button variant="outline" disabled={loadingLogs} onClick={() => loadHistory(session.user.id, productId, logs.length).catch(error => setStatus(friendlyApiError(error)))}>查看更多记录</Button>}</details>}

        </div>
      </section>
    </AppShell>
  )
}
