import { readLocation, requestLocation } from "@/lib/location.mjs"
import CommercialPurchaseButton from "@/components/CommercialPurchaseButton"
import ProductImage from "@/components/ProductImage"
import Turnstile from "@/components/Turnstile"
import {
  Check,
  Plus,
  ChevronDown,
  Eye,
  EyeOff,
  LoaderCircle,
  LogIn,
  MapPin,
  Pill,
  RotateCcw,
  Search,
  Share2,
  SlidersHorizontal,
  X,
} from "lucide-react"
import { memo, useCallback, lazy, Suspense, useEffect, useMemo, useRef, useState } from "react"
import { SiteHeader } from "@/components/AppShell.jsx"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  fetchStoreQuotes,
  fetchCommercialOffers,
  fetchCurrentProfile,
  fetchPublicCatalogPricePreviews,
  fetchProductById,
  friendlyApiError,
  getSession,
  mapProductRow,
  offersFromPriceRows,
  recordTelemetryEvent,
  recordCommercialClick,
  searchProducts,
  signInWithEmailPassword,
  subscribeAuthState,
  supabaseConfigured,
} from "@/lib/aprice-api.mjs"
import {
  filterProducts,
  formatDistance,
  formatPrice,
  formatUnitPrice,
  getBasketSummary,
  getBestSingleStoreBasket,
  bestSplit,
  getStoreBaskets,
  getCatalogPrice,
  getClosestOffer,
  getCompareSelectionFromSearch,
  getMapUrl,
  getPriceStats,
  getPriceFreshness,
  MAX_COMPARE,
  MAX_PRICE,
  MIN_PRICE,
  products as demoProducts,
  sanitizeCompareSelection,
  sanitizePriceSnapshots,
} from "@/lib/products.mjs"
import { appPath } from "@/lib/paths.mjs"
import { CATALOG_STATE_KEY, readCatalogState } from "@/lib/catalog-state.mjs"
import { getCatalogCategory } from "@/lib/catalog-category.mjs"
import { readScanPriceFirst } from "@/lib/scan-preferences.mjs"

const ScannerDialog = lazy(() => import("./ScannerDialog"))

const formatDate = (value) => {
  const date = new Date(value)
  return value && Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium" }).format(date) : "日期未知"
}

const comparisonRows = [
  ["最低价", (product) => product.offers.length ? formatPrice(getPriceStats(product).min) : product.pricePreview ? `近期 ${formatPrice(product.pricePreview.minPrice)}` : null],
  ["单位价格", (product) => product.offers.length && product.pack !== "规格未登记" ? formatUnitPrice(product) : null],
  ["最低价来源", (product) => getPriceStats(product).bestOffer?.name || null],
  ["规格", (product) => product.pack !== "规格未登记" ? product.pack : null],
  ["报价更新", (product) => {
    const date = getPriceStats(product).bestOffer?.sampledAt || product.pricePreview?.latestCollectedAt
    return date ? formatDate(date) : null
  }],
  ["价格条件", (product) => getPriceStats(product).bestOffer?.member ? "会员价" : product.offers.length ? "普通价" : null],
]
const COMPARE_SELECTION_KEY = "aprice:compare-selection"
const COMPARE_PRICE_KEY = "aprice:compare-price-snapshots"

function LoginDialog({ open, onOpenChange, onSignedIn }) {
  const [email, setEmail] = useState("")
  const [password, setPassword] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const [captchaToken, setCaptchaToken] = useState("")
  const [error, setError] = useState("")
  const [loading, setLoading] = useState(false)
  const [returnPath, setReturnPath] = useState(appPath("/"))

  useEffect(() => {
    setReturnPath(`${window.location.pathname}${window.location.search}`)
  }, [])

  const submit = async (event) => {
    event.preventDefault()
    setLoading(true)
    setError("")
    try {
      const session = await signInWithEmailPassword(email.trim(), password, captchaToken)
      onSignedIn(session)
    } catch (cause) {
      setError(friendlyApiError(cause))
    } finally {
      setLoading(false)
    }
  }

  const authHref = (mode) => appPath(`/login/?mode=${mode}&redirect=${encodeURIComponent(returnPath)}`)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[min(440px,calc(100vw-2rem))] sm:max-w-md">
        <DialogHeader>
          <DialogTitle>登录 LOWPRICE</DialogTitle>
          <DialogDescription>登录后可收藏商品、设置降价提醒和记录价格。</DialogDescription>
        </DialogHeader>
        <form className="mt-2 space-y-3" onSubmit={submit}>
          <label className="block"><span className="mb-2 block text-sm font-medium">邮箱</span><Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required /></label>
          <label className="block"><span className="mb-2 block text-sm font-medium">密码</span><span className="relative block"><Input type={showPassword ? "text" : "password"} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required className="pr-12" /><Button type="button" variant="ghost" size="icon-sm" onClick={() => setShowPassword((value) => !value)} className="absolute right-0 top-1/2 -translate-y-1/2" aria-label={showPassword ? "隐藏密码" : "显示密码"}>{showPassword ? <EyeOff /> : <Eye />}</Button></span></label>
          {open && <Turnstile onToken={setCaptchaToken} />}
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <Button type="submit" className="w-full" disabled={loading}>
            {loading ? <LoaderCircle className="animate-spin" /> : <LogIn />}{loading ? "正在登录" : "登录"}
          </Button>
          <div className="flex items-center justify-between gap-3 text-sm">
            <a className="rounded-md px-1 py-2 font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href={authHref("register")}>注册账号</a>
            <a className="rounded-md px-1 py-2 text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring" href={authHref("resetRequest")}>忘记密码</a>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

const ProductCard = memo(function ProductCard({ product, featured, selected, selectionFull, onToggle, location, priceLoading, priceChecked, priceError }) {
  const stats = getPriceStats(product)
  const closest = getClosestOffer(product, location)
  const preview = product.pricePreview
  const hasPrices = stats.storeCount > 0 || Boolean(preview)
  const sourceCount = stats.storeCount || preview?.storeCount || 0
  const minimumPrice = stats.storeCount ? stats.min : preview?.minPrice
  const sampledAt = stats.bestOffer?.sampledAt || preview?.latestCollectedAt
  const pack = product.pack !== "规格未登记" ? product.pack : ""

  return (
    <article data-selected={selected} className="product-card relative group flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-card transition-shadow hover:shadow-md">
      <div className="grid flex-1 grid-cols-[80px_minmax(0,1fr)] max-[360px]:grid-cols-[64px_minmax(0,1fr)] gap-3 p-3 sm:grid-cols-[112px_minmax(0,1fr)] sm:gap-4 sm:p-4">
        <a href={appPath('/product/?id=' + encodeURIComponent(product.id))} aria-label={'查看 ' + product.name + ' 详情'} className="relative block aspect-square self-start overflow-hidden rounded-xl border bg-white outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ProductImage src={product.image} sizes="(min-width: 640px) 120px, 88px" width="120" height="120" alt={product.name} loading={featured ? "eager" : "lazy"} fetchPriority={featured ? "high" : "auto"} decoding="async" className="absolute inset-0 h-full w-full object-contain p-2" />
        </a>
        <div className="flex min-w-0 flex-col">
          <p className="truncate text-xs text-muted-foreground">{[product.maker !== "品牌未登记" && product.maker, pack].filter(Boolean).join(" · ")}</p>
          <h3 className="font-semibold leading-snug"><a href={appPath('/product/?id=' + encodeURIComponent(product.id))} className="inline-flex min-h-11 items-center outline-none hover:text-primary focus-visible:ring-2"><span className="line-clamp-2">{product.name}</span></a></h3>
          <div className="mt-auto">
            <div className="flex flex-wrap items-center justify-between gap-x-1">
              {hasPrices ? <p className="text-2xl font-bold tracking-tight text-primary max-[360px]:text-xl">{formatPrice(minimumPrice)}<span className="ml-1 text-xs font-medium">{stats.bestOffer?.member ? "会员价" : sourceCount > 1 ? "起" : ""}</span></p>
                : <p className="text-xs text-muted-foreground">{priceLoading ? "查价中…" : priceError || (priceChecked ? "暂无近期报价" : "暂无价格预览")}</p>}
              <Button className="relative z-10 min-h-11 px-2 max-[360px]:gap-0.5 max-[360px]:px-1" variant={selected ? "default" : "ghost"} aria-pressed={selected}
                aria-label={(selected ? "移出比价 " : "加入比价 ") + product.name} disabled={selectionFull && !selected} onClick={() => onToggle(product.id)}>
                {selected ? <Check /> : <Plus />}{selected ? "已选" : "比价"}
              </Button>
            </div>
            {hasPrices && <p className="text-xs leading-relaxed text-muted-foreground">{sourceCount} 家门店 · {getPriceFreshness(sampledAt).label}{stats.saving > 0 && <strong className="text-primary"> · 差 {formatPrice(stats.saving)}</strong>}</p>}
            {closest && closest.id !== stats.bestOffer?.id && <p className="mt-1 text-xs text-muted-foreground">最近 {closest.name} · {formatPrice(closest.price)}{closest.member && " 会员价"} · {formatDistance(closest.distance)}</p>}
            {stats.bestOffer && <p className="mt-1 truncate text-xs">最低价来自 {stats.bestOffer.name}{closest && closest.id === stats.bestOffer.id && ` · 最近 ${formatDistance(closest.distance)}`}</p>}
            {/軽減税率/.test(product.category) && <p className="mt-1 text-xs text-muted-foreground">来源标注：轻减税率</p>}
          </div>
        </div>
      </div>
    </article>
  )
})

function CompareDialog({ open, onOpenChange, selectedProducts, commercialOffers, onCommercial, onRemove, onLoadPrices, priceLoading, priceChecked, priceErrors, session, onClear, missingCount }) {
  const [shareStatus, setShareStatus] = useState("")
  const [commercialStatus, setCommercialStatus] = useState("")
  const summary = getBasketSummary(selectedProducts)
  const memberMinimum = selectedProducts.some(product => getPriceStats(product).bestOffer?.member)
  const completed = useRef("")
  const attempted = useRef(new Set())
  const refreshing = supabaseConfigured && selectedProducts.some(({ id }) => priceLoading[id] || !attempted.current.has(id))
  const outdated = selectedProducts.some(({ id }) => priceErrors[id])
  useEffect(() => {
    if (!open) {
      completed.current = ""
      attempted.current.clear()
      return
    }
    if (!supabaseConfigured) return
    let slots = 4 - selectedProducts.filter(p => priceLoading[p.id]).length
    for (const { id } of selectedProducts) {
      if (slots <= 0) break
      if (attempted.current.has(id)) continue
      if (priceLoading[id]) { attempted.current.add(id); continue }
      slots--
      attempted.current.add(id)
      void onLoadPrices(id)
    }
    if (!refreshing && !outdated && !missingCount && selectedProducts.length > 1) {
      const key = JSON.stringify(selectedProducts.map(p => p.id))
      if (completed.current !== key) {
        completed.current = key
        void recordTelemetryEvent("compare_completed", { item_count: selectedProducts.length }).catch(() => {})
      }
    }
  }, [open, selectedProducts, priceLoading, refreshing, outdated, missingCount, onLoadPrices])
  const storeBaskets = useMemo(() => missingCount || selectedProducts.length < 2 ? [] : getStoreBaskets(selectedProducts), [missingCount, selectedProducts])
  const singleStore = getBestSingleStoreBasket(selectedProducts, storeBaskets)
  const split = useMemo(() => missingCount || selectedProducts.some(p => !p.offers.length) ? null :
    bestSplit(selectedProducts, singleStore?.total), [missingCount, selectedProducts, singleStore?.total])
  const visibleRows = comparisonRows.filter(([, value]) => selectedProducts.some((product) => value(product)))
  const commercialByProduct = useMemo(() => new Map(commercialOffers.map((offer) => [String(offer.product_id), offer])), [commercialOffers])

  const shareList = async () => {
    const url = new URL(appPath("/"), window.location.origin)
    url.searchParams.set("compare", selectedProducts.map(({ id }) => id).join(","))
    const names = selectedProducts.slice(0, 3).map(({ name }) => name).join("、")
    const more = selectedProducts.length > 3 ? `等 ${selectedProducts.length} 件商品` : ""
    const total = !refreshing && !outdated && summary.pricedCount ? `，已查价 ${summary.pricedCount}/${summary.totalCount} 件，逐件最低合计 ${formatPrice(summary.minimumTotal)}${memberMinimum ? "（含会员价）" : ""}` : ""
    const text = `${names}${more}${total}`
    try {
      const shareMethod = navigator.share ? "native" : "clipboard"
      if (navigator.share) {
        await navigator.share({ title: "LOWPRICE 比价清单", text, url: url.href })
        setShareStatus("已分享")
      } else {
        await navigator.clipboard.writeText(url.href)
        setShareStatus("链接已复制")
      }
      void recordTelemetryEvent("compare_list_shared", { item_count: selectedProducts.length, priced_count: summary.pricedCount, share_method: shareMethod }).catch(() => {})
    } catch (error) {
      if (error?.name !== "AbortError") setShareStatus("分享失败，请重试")
    }
  }

  const openCommercial = async (offer) => {
    setCommercialStatus("正在记录并前往合作商店…")
    try { await onCommercial(offer) } catch (error) { setCommercialStatus(friendlyApiError(error)) }
  }

  const productActions = (product) => {
    const commercialOffer = commercialByProduct.get(String(product.id))
    return <><div className="mt-3 flex flex-wrap gap-2">
      {supabaseConfigured && !priceLoading[product.id] && (priceErrors[product.id] || priceChecked[product.id]) && <Button variant="outline" size="sm" onClick={() => onLoadPrices(product.id)}>{product.offers.length ? "刷新报价" : "重新查询"}</Button>}
      {commercialOffer && <CommercialPurchaseButton offer={commercialOffer} source="compare" variant="ghost" size="sm" onClick={() => openCommercial(commercialOffer)}>合作购买</CommercialPurchaseButton>}
      <Button asChild variant="ghost" size="sm"><a href={appPath(`/product/?id=${encodeURIComponent(product.id)}`)}>商品详情</a></Button>
    </div>{product.offers.length > 0 && priceErrors[product.id] && <p role="status" className="mt-2 text-xs text-destructive">刷新失败，显示上次报价。{priceErrors[product.id]}</p>}{!product.offers.length && <p className="mt-2 text-xs text-muted-foreground" role="status">{priceLoading[product.id] ? "正在查询报价…" : priceErrors[product.id] || (priceChecked[product.id] ? "暂无近期报价" : product.pricePreview ? "近期价格仅供参考，查价后计入合计。" : "暂无公开价格预览")}</p>}</>
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={`flex max-h-[90dvh] flex-col gap-0 overflow-hidden p-0 ${selectedProducts.length <= 1 ? "sm:max-w-xl" : "sm:max-w-5xl"}`} onCloseAutoFocus={(event) => { event.preventDefault(); (document.getElementById("view-compare") || document.getElementById("product-search"))?.focus() }}>
        <DialogHeader className="shrink-0 border-b bg-muted/35 px-4 py-4 text-left"><div className="flex items-start justify-between gap-4 pr-8"><div><DialogTitle className="text-xl">比价清单</DialogTitle><DialogDescription className="mt-1">每种商品按一件计算，最多选 {MAX_COMPARE} 件。缺价商品不计入小计。</DialogDescription>{(shareStatus || commercialStatus) && <p className="mt-2 text-xs text-muted-foreground" role="status">{commercialStatus || shareStatus}</p>}</div><Button className="shrink-0" variant="outline" size="sm" onClick={shareList} disabled={!selectedProducts.length || missingCount > 0}><Share2 />分享</Button></div></DialogHeader>
        <div className="min-h-0 overflow-auto px-4 pb-6 sm:px-6">
          {(refreshing || outdated) && <p role="status" className="pt-3 text-sm text-muted-foreground">{refreshing ? "正在更新报价，合计可能变化…" : "部分报价未更新，请重试后再确认合计。"}</p>}
          {summary.pricedCount > 0 && <div className="flex flex-wrap gap-x-8 gap-y-3 pt-3"><div><p className="text-xs text-muted-foreground">{summary.pricedCount < summary.totalCount + missingCount ? "已报价商品小计" : "逐件最低合计"}{memberMinimum && " · 含会员价"}</p><p className="mt-1 font-mono text-2xl font-semibold text-primary">{formatPrice(summary.minimumTotal)}</p></div>{summary.visibleSaving > 0 && <div><p className="text-xs text-muted-foreground">可见差价合计</p><p className="mt-1 font-mono text-2xl font-semibold text-primary">{formatPrice(summary.visibleSaving)}</p></div>}{selectedProducts.length > 1 && singleStore && <div><p className="text-xs text-muted-foreground">一店购最低</p><p className="mt-1 font-mono text-2xl font-semibold text-primary">{formatPrice(singleStore.total)}</p><p className="mt-1 break-words text-xs text-muted-foreground">{singleStore.name}{singleStore.premium > 0 && ` · 多 ${formatPrice(singleStore.premium)}`}{singleStore.includesMemberPrice && " · 含会员价"}</p><Button asChild variant="link" size="sm" className="-ml-3 mt-1"><a href={getMapUrl(singleStore)} target="_blank" rel="noreferrer" onClick={() => void recordTelemetryEvent("map_opened", { source: "compare_list", store_id: singleStore.id, item_count: selectedProducts.length }).catch(() => {})}><MapPin />地图查看</a></Button></div>}<p className="w-full text-xs text-muted-foreground">已查价 {summary.pricedCount}/{summary.totalCount + missingCount} 件{selectedProducts.length > 1 && !singleStore && (summary.pricedCount < summary.totalCount + missingCount ? " · 全部查价后计算一店购" : " · 暂无共同实体店")}</p></div>}
          {split && <details className="mt-3 rounded-xl border bg-background p-3 text-sm">
            <summary className="cursor-pointer font-semibold">两店分购 {formatPrice(split.total)}
              {singleStore && <span className="text-primary"> · 比一店购省 {formatPrice(singleStore.total - split.total)}</span>}
              {split.groups.some(g => g.lines.some(l => l.quote.member)) && " · 含会员价"}
            </summary>
            {split.groups.map(({ store, lines }) => <section key={store.id} className="mt-3">
              <a href={getMapUrl(store)} target="_blank" rel="noreferrer" className="font-semibold underline">{store.name} · {lines.length} 件 ↗</a>
              {lines.map(({ product, quote }) => <p key={product.id} className="mt-1 flex justify-between gap-2">
                <span className="min-w-0 break-words">{product.name}</span>
                <span className="shrink-0">{quote.member && "会员 "}{formatPrice(quote.price)}</span>
              </p>)}
            </section>)}
            <p className="mt-2 text-xs text-muted-foreground">按每件各买一份计算，未计交通费。到店前请确认库存和价格。</p>
          </details>}
          {storeBaskets.length > 0 && <details className="mt-3 rounded-xl border px-3 text-sm">
            <summary className="cursor-pointer py-3 font-medium">查看各店报价覆盖 · {storeBaskets.length} 家</summary>
            <ul className="divide-y">{storeBaskets.map(store => <li key={store.id} className="flex items-center justify-between gap-3 py-3">
              <a className="break-words underline underline-offset-4" href={getMapUrl(store)} target="_blank" rel="noreferrer">{store.name}</a>
              <span className="shrink-0 text-right tabular-nums">{store.matched}/{selectedProducts.length} 件 · {store.total == null ? "缺价，不排名" : formatPrice(store.total)}
                {store.total != null && store.includesMemberPrice && <small className="block">含会员价</small>}
              </span>
            </li>)}</ul>
          </details>}
          {missingCount > 0 && <p role="status" className="mt-4 text-sm">有 {missingCount} 件商品尚未加载，暂未计入合计。可刷新重试。</p>}
          {!selectedProducts.length && !missingCount && <div className="py-8 text-center"><p className="text-sm text-muted-foreground">清单已清空，继续添加想比较的商品。</p><Button variant="outline" className="mt-4" onClick={() => onOpenChange(false)}>继续选商品</Button></div>}
          <div className={selectedProducts.length <= 1 ? "divide-y" : "divide-y md:hidden"}>{selectedProducts.map((product) => <article key={product.id} className="py-5">
            <div className="flex items-start justify-between gap-2"><div className="min-w-0"><p className="text-xs text-muted-foreground">{product.maker}</p><h3 className="mt-1 break-words font-semibold">{product.name}</h3></div><Button variant="ghost" size="icon-sm" onClick={() => onRemove(product.id)} aria-label={`移除 ${product.name}`}><X /></Button></div>
            <dl className="mt-4 grid grid-cols-[5rem_minmax(0,1fr)] gap-x-3 gap-y-2 text-sm">{comparisonRows.filter(([, value]) => value(product)).map(([label, value]) => <div key={label} className="contents"><dt className="text-muted-foreground">{label}</dt><dd className="break-words font-medium">{value(product)}</dd></div>)}</dl>
            {productActions(product)}
          </article>)}</div>
          {selectedProducts.length > 1 && <div className="hidden min-w-[640px] md:grid" style={{ gridTemplateColumns: `110px repeat(${selectedProducts.length}, minmax(220px, 1fr))` }}>
            <div className="sticky left-0 z-10 bg-popover py-5" />
            {selectedProducts.map((product) => {
              return <div key={product.id} className="border-b px-4 py-5"><div className="flex items-start justify-between gap-3"><div><p className="text-xs text-muted-foreground">{product.maker}</p><p className="mt-1 font-semibold">{product.name}</p></div><Button variant="ghost" size="icon-sm" onClick={() => onRemove(product.id)} aria-label={`移除 ${product.name}`}><X /></Button></div>{productActions(product)}</div>
            })}
            {visibleRows.flatMap(([label, value]) => [
              <div key={`${label}-label`} className="sticky left-0 z-10 border-b bg-popover py-4 text-sm text-muted-foreground">{label}</div>,
              ...selectedProducts.map((product) => <div key={`${label}-${product.id}`} className="border-b px-4 py-4 text-sm font-medium">{value(product) || "—"}</div>),
            ])}
          </div>}
          {(selectedProducts.length > 0 || missingCount > 0) && <div className="mt-4 flex justify-end border-t pt-3"><Button variant="ghost" size="sm" onClick={onClear}>清空清单</Button></div>}
        </div>
      </DialogContent>
    </Dialog>
  )
}

export default function CompareApp({ initialScan = false }) {
  const [catalog, setCatalog] = useState(supabaseConfigured ? [] : demoProducts)
  const [catalogLoading, setCatalogLoading] = useState(supabaseConfigured)
  const [catalogLoadingMore, setCatalogLoadingMore] = useState(false)
  const [catalogHasMore, setCatalogHasMore] = useState(false)
  const [previewFailed, setPreviewFailed] = useState(false)
  const [catalogError, setCatalogError] = useState("")
  const [catalogRetry, setCatalogRetry] = useState(0)
  const [catalogReady, setCatalogReady] = useState(false)
  const restoredQuery = useRef(null)
  const pendingScroll = useRef(null)
  const catalogView = useRef(null)
  const catalogEpoch = useRef(0)
  const catalogOffset = useRef(0)
  const nextPageRequest = useRef(null)
  const [nextPageError, setNextPageError] = useState("")
  const [query, setQuery] = useState("")
  const searchInput = useRef(null)
  const filterToggle = useRef(null)
  const [searchAboveViewport, setSearchAboveViewport] = useState(false)
  const [segment, setSegment] = useState("全部")
  const [brand, setBrand] = useState("")
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [filterModule, setFilterModule] = useState(null)
  const [filterFailed, setFilterFailed] = useState(false)
  const { GlassPopover, GlassPopoverTrigger, GlassPopoverContent, GlassPopoverTitle, GlassPopoverClose } = filterModule || {}
  useEffect(() => {
    if (!filtersOpen || filterModule) return
    let cancelled = false
    import("@/components/liquid-glass/glass-popover").then(module => {
      if (!cancelled) setFilterModule(module)
    }).catch(() => {
      if (cancelled) return
      setFiltersOpen(false)
      setFilterFailed(true)
    })
    return () => { cancelled = true }
  }, [filtersOpen, filterModule])

  const [budget, setBudget] = useState(MAX_PRICE)
  const [sort, setSort] = useState("score")
  const [selected, setSelected] = useState([])
  const [savedProducts, setSavedProducts] = useState([])
  const [selectionReady, setSelectionReady] = useState(false)
  const [compareOpen, setCompareOpen] = useState(false)
  const [scanOpen, setScanOpen] = useState(false)
  const [scannerLoaded, setScannerLoaded] = useState(false)
  function openScanner() {
    setScannerLoaded(true)
    setScanOpen(true)
  }
  const [authOpen, setAuthOpen] = useState(false)
  const [session, setSession] = useState(null)
  const [isAdmin, setIsAdmin] = useState(false)
  const [priceLoading, setPriceLoading] = useState({})
  const [priceChecked, setPriceChecked] = useState({})
  const [priceErrors, setPriceErrors] = useState({})
  const priceRequestRef = useRef(new Map())
  const commercialBusyRef = useRef(false)
  const [commercialOffers, setCommercialOffers] = useState([])
  const [location, setLocation] = useState(null)
  const [locationStatus, setLocationStatus] = useState("idle")
  const [locationError, setLocationError] = useState("")

  useEffect(() => { if (initialScan) openScanner() }, [initialScan])

  useEffect(() => {
    const input = searchInput.current
    const header = document.querySelector(".site-header")
    if (!input || !header || typeof IntersectionObserver === "undefined") return

    // The sticky header covers the top of the scrollable viewport.
    const observer = new IntersectionObserver(([entry]) => {
      setSearchAboveViewport(!entry.isIntersecting && entry.boundingClientRect.bottom <= (entry.rootBounds?.top ?? 0))
    }, { rootMargin: `-${header.offsetHeight}px 0px 0px 0px` })
    observer.observe(input)
    return () => observer.disconnect()
  }, [])

  catalogView.current = { catalog, query, segment, brand, budget, sort, filtersOpen, hasMore: catalogHasMore, userId: session?.user.id || null, location, loading: catalogLoading }

  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const returning = params.get("restore") === "1" || performance.getEntriesByType("navigation")[0]?.type === "back_forward"
    let saved = null
    try { if (returning && !initialScan) saved = readCatalogState(sessionStorage.getItem(CATALOG_STATE_KEY)) } catch {}
    if (params.has("q") && saved?.query !== params.get("q")) saved = null
    let active = true
    const restore = async () => {
      if (saved?.userId) {
        const current = await getSession().catch(() => null)
        if (current?.user.id !== saved.userId) saved = null
        else if (active) setSession(current)
      }
      if (!active) return
      const currentLocation = readLocation()
      setLocation(currentLocation)
      setLocationStatus(currentLocation ? "ready" : "idle")
      if (saved) {
        catalogOffset.current = saved.offset
        setCatalog(saved.catalog)
        setQuery(saved.query)
        setSegment(saved.segment)
        setBrand(saved.brand)
        setBudget(Math.max(MIN_PRICE, Math.min(MAX_PRICE, saved.budget)))
        setSort(saved.sort)
        setFiltersOpen(saved.filtersOpen)
        setCatalogHasMore(saved.hasMore)
        setCatalogLoading(false)
        restoredQuery.current = saved.query
        pendingScroll.current = saved.scrollY
      } else if (!initialScan) {
        setQuery((params.get("q") || "").slice(0, 300))
      }
      if (params.has("restore")) {
        const url = new URL(window.location.href)
        url.searchParams.delete("restore")
        history.replaceState(null, "", url.href)
      }
      setCatalogReady(true)
    }
    void restore()
    const saveView = () => {
      try {
        const view = catalogView.current
        if (!initialScan && !view.loading && view.catalog.length) sessionStorage.setItem(CATALOG_STATE_KEY, JSON.stringify({ ...view, offset: catalogOffset.current, scrollY: window.scrollY, savedAt: Date.now() }))
      } catch {}
    }
    window.addEventListener("pagehide", saveView)
    return () => { active = false; window.removeEventListener("pagehide", saveView) }
  }, [initialScan])

  useEffect(() => {
    if (!catalogReady || initialScan) return
    const url = new URL(window.location.href)
    if (query.trim()) url.searchParams.set("q", query.trim())
    else url.searchParams.delete("q")
    history.replaceState(null, "", url.href)
  }, [query, catalogReady, initialScan])

  useEffect(() => {
    if (!catalogReady || pendingScroll.current === null) return
    const y = pendingScroll.current
    pendingScroll.current = null
    const frame = requestAnimationFrame(() => window.scrollTo({ top: y, behavior: "instant" }))
    return () => cancelAnimationFrame(frame)
  }, [catalogReady])

  useEffect(() => {
    let active = true
    let saved = []
    let snapshots = {}
    try { saved = sanitizeCompareSelection(JSON.parse(localStorage.getItem(COMPARE_SELECTION_KEY) || "[]")) } catch {}
    try { snapshots = sanitizePriceSnapshots(JSON.parse(localStorage.getItem(COMPARE_PRICE_KEY) || "{}")) } catch {}
    const shared = getCompareSelectionFromSearch(window.location.search)
    const compareSource = new URLSearchParams(window.location.search).get("compare_source")
    const ids = shared.length ? shared : saved
    if (shared.length) {
      const url = new URL(window.location.href)
      url.searchParams.delete("compare")
      url.searchParams.delete("compare_source")
      history.replaceState(null, "", url.href)
    }
    setSelected(ids)
    setSelectionReady(true)
    if (ids.length) {
      const loadSaved = supabaseConfigured
        ? Promise.all(ids.map((id) => fetchProductById(id).catch(() => null))).then((rows) => rows.filter(Boolean).map(mapProductRow))
        : Promise.resolve(demoProducts.filter(({ id }) => ids.includes(id)))
      loadSaved.then((rows) => {
        if (!active) return
        setSavedProducts(items => {
          const restored = rows.map(product => snapshots[product.id] ? { ...product, offers: snapshots[product.id].offers } : product)
          return [...items, ...restored.filter(row => !items.some(item => item.id === row.id))]
        })
        const sharedCount = shared.filter((id) => rows.some((row) => row.id === id)).length
        if (sharedCount) {
          setCompareOpen(true)
          if (!compareSource) void recordTelemetryEvent("compare_list_opened", { item_count: sharedCount }).catch(() => {})
        }
      })
    }
    return () => { active = false }
  }, [])

  useEffect(() => {
    let active = true
    if (!session) { setIsAdmin(false); return undefined }
    fetchCurrentProfile().then((profile) => { if (active) setIsAdmin(profile?.role === "admin") }).catch(() => { if (active) setIsAdmin(false) })
    return () => { active = false }
  }, [session])

  useEffect(() => {
    if (!selectionReady) return
    let active = true
    try { localStorage.setItem(COMPARE_SELECTION_KEY, JSON.stringify(sanitizeCompareSelection(selected))) } catch {}
    setCommercialOffers([])
    if (!selected.length) return
    fetchCommercialOffers(selected).then((offers) => {
      if (active) setCommercialOffers(offers)
    }).catch(() => { if (active) setCommercialOffers([]) })
    return () => { active = false }
  }, [selected, selectionReady])

  useEffect(() => {
    if (!supabaseConfigured) return undefined
    let active = true
    let unsubscribe = () => {}
    getSession().then((value) => { if (active) setSession(value) }).catch(() => {})
    subscribeAuthState((value) => { if (active) setSession(value) }).then((stop) => {
      if (active) unsubscribe = stop
      else stop()
    }).catch(() => {})
    return () => { active = false; unsubscribe() }
  }, [])

  useEffect(() => {
    if (!supabaseConfigured || !catalogReady) return undefined
    if (restoredQuery.current === query) { restoredQuery.current = null; return undefined }
    let active = true
    const controller = new AbortController()
    ++catalogEpoch.current
    catalogOffset.current = 0
    nextPageRequest.current = null
    setCatalogLoadingMore(false)
    setNextPageError("")
    setCatalogLoading(true)
    setCatalogError("")
    setPreviewFailed(false)
    const timer = setTimeout(async () => {
      try {
        const rows = await searchProducts(query, 30, { curated: true, signal: controller.signal })
        if (!active) return
        void recordTelemetryEvent("search_completed", { query_present: Boolean(query.trim()), result_count: rows.length }).catch(() => {})
        if (active) {
          const products = rows.map(mapProductRow)
          const previews = await fetchPublicCatalogPricePreviews(products.map(({ id }) => id), { signal: controller.signal }).catch(() => { if (active) setPreviewFailed(true); return {} })
          if (!active) return
          catalogOffset.current = rows.length
          setCatalog(products.map((product) => previews[product.id] ? { ...product, pricePreview: previews[product.id] } : product))
          setCatalogHasMore(rows.length === 30)
        }
      } catch (error) {
        if (active) {
          setCatalog([])
          setCatalogError(friendlyApiError(error))
        }
      } finally {
        if (active) setCatalogLoading(false)
      }
    }, query ? 300 : 0)
    return () => { active = false; controller.abort(); ++catalogEpoch.current; clearTimeout(timer) }
  }, [query, catalogRetry, catalogReady])

  const visibleCatalog = useMemo(() => {
    if (query.trim()) return catalog
    const priced = catalog.filter(item => getCatalogPrice(item) !== null)
    return priced.length ? priced : catalog
  }, [catalog, query])
  const segments = useMemo(() => ["全部", ...new Set(visibleCatalog.map(getCatalogCategory))], [visibleCatalog])
  const brands = useMemo(() => [...new Set(visibleCatalog.map(({ maker }) => maker).filter((maker) => maker && maker !== "品牌未登记"))].toSorted(), [visibleCatalog])
  useEffect(() => { if (!catalogLoading && !catalogError && !segments.includes(segment)) setSegment("全部") }, [segments, segment, catalogLoading, catalogError])
  useEffect(() => { if (!catalogLoading && !catalogError && brand && !brands.includes(brand)) setBrand("") }, [brands, brand, catalogLoading, catalogError])
  const hasCatalogPrices = useMemo(() => catalog.some((product) => getCatalogPrice(product) !== null), [catalog])
  const hasUnitPrices = useMemo(() => catalog.some((product) => product.offers.length && product.pack !== "规格未登记"), [catalog])
  const hasPriceDifferences = useMemo(() => catalog.some((product) => product.offers.length > 1), [catalog])
  const hasStoreDistances = useMemo(() => Boolean(location) && catalog.some((product) => getClosestOffer(product, location)), [catalog, location])
  useEffect(() => {
    if ((sort === "unit" && !hasUnitPrices) || (sort === "saving" && !hasPriceDifferences) || (sort === "distance" && !hasStoreDistances)) setSort("score")
  }, [sort, hasUnitPrices, hasPriceDifferences, hasStoreDistances])
  useEffect(() => {
    if (!catalogLoading && !catalogError && !hasCatalogPrices) {
      setBudget(MAX_PRICE)
      setSort("score")
    }
  }, [hasCatalogPrices, catalogLoading, catalogError])

  const localQuery = supabaseConfigured ? "" : query
  const filtered = useMemo(() => filterProducts(visibleCatalog, { query: localQuery, segment, brand, maxPrice: budget === MAX_PRICE ? Infinity : budget, sort: sort === "score" && !query.trim() ? "discovery" : sort, location }), [query, visibleCatalog, localQuery, segment, brand, budget, sort, location])
  const selectedProducts = useMemo(() => {
    const catalogById = new Map(catalog.map((product) => [product.id, product]))
    const savedById = new Map(savedProducts.map((product) => [product.id, product]))
    return selected.map((id) => {
      const current = catalogById.get(id)
      const saved = savedById.get(id)
      return saved?.offers.length ? saved : current || saved
    }).filter(Boolean)
  }, [selected, catalog, savedProducts])
  const sortLabels = { price: "最低价优先", unit: "单位价优先", saving: "差价最大", distance: "离我最近" }
  const activeFilters = [
    segment !== "全部" && { key: "category", label: segment, clear: () => setSegment("全部") },
    brand && { key: "brand", label: brand, clear: () => setBrand("") },
    budget !== MAX_PRICE && { key: "budget", label: `预算 ≤ ${formatPrice(budget)}`, clear: () => setBudget(MAX_PRICE) },
    sort !== "score" && { key: "sort", label: sortLabels[sort], clear: () => setSort("score") },
  ].filter(Boolean)

  const toggleProduct = useCallback((id) => {
    const product = catalog.find((item) => item.id === id)
    if (product && !selected.includes(id) && selected.length < MAX_COMPARE) {
      setSavedProducts((items) => items.some((item) => item.id === id) ? items : [...items.filter((item) => selected.includes(item.id)), product])
    }
    setSelected((current) => current.includes(id) ? current.filter((productId) => productId !== id) : current.length < MAX_COMPARE ? [...current, id] : current)
  }, [catalog, selected])

  const resetFilters = () => {
    setSegment("全部")
    setBrand("")
    setBudget(MAX_PRICE)
    setSort("score")
  }

  const loadPrices = useCallback(async (id) => {
    if (!supabaseConfigured) return
    const epoch = (priceRequestRef.current.get(id) || 0) + 1
    priceRequestRef.current.set(id, epoch)
    setPriceLoading((value) => ({ ...value, [id]: true }))
    setPriceErrors((value) => ({ ...value, [id]: "" }))
    try {
      const rows = await fetchStoreQuotes(id)
      if (priceRequestRef.current.get(id) !== epoch) return
      const offers = offersFromPriceRows(rows)
      void recordTelemetryEvent(offers.length ? "price_query_succeeded" : "price_query_empty", { product_id: id, offer_count: offers.length, has_location: Boolean(location) }).catch(() => {})
      setCatalog((items) => items.map((product) => product.id === id ? { ...product, offers, pricePreview: offers.length ? product.pricePreview : undefined } : product))
      setSavedProducts((items) => items.map((product) => product.id === id ? { ...product, offers, pricePreview: offers.length ? product.pricePreview : undefined } : product))
      try {
        const snapshots = sanitizePriceSnapshots(JSON.parse(localStorage.getItem(COMPARE_PRICE_KEY) || "{}"))
        const entries = Object.entries(snapshots).filter(([productId]) => productId !== String(id))
        if (offers.length) entries.push([String(id), { savedAt: Date.now(), offers }])
        localStorage.setItem(COMPARE_PRICE_KEY, JSON.stringify(Object.fromEntries(entries.slice(-MAX_COMPARE))))
      } catch {}
      setPriceChecked((value) => ({ ...value, [id]: true }))
    } catch (error) {
      if (priceRequestRef.current.get(id) === epoch) setPriceErrors((value) => ({ ...value, [id]: friendlyApiError(error) }))
    } finally {
      if (priceRequestRef.current.get(id) === epoch) setPriceLoading((value) => ({ ...value, [id]: false }))
    }
  }, [location])

  const openCommercialOffer = async (offer) => {
    if (commercialBusyRef.current) return
    commercialBusyRef.current = true
    try {
      window.location.assign(await recordCommercialClick(offer.id, "compare"))
    } catch (error) {
      commercialBusyRef.current = false
      throw error
    }
  }

  const handleSignedIn = async (nextSession) => {
    setSession(nextSession)
    setAuthOpen(false)
  }

  const loadMoreProducts = async () => {
    if (nextPageRequest.current !== null || catalogLoading || !catalogHasMore) return
    const epoch = catalogEpoch.current
    nextPageRequest.current = epoch
    setCatalogLoadingMore(true)
    setNextPageError("")
    try {
      const rows = await searchProducts(query, 30, { offset: catalogOffset.current, curated: true })
      if (epoch !== catalogEpoch.current) return
      const products = rows.map(mapProductRow)
      const previews = await fetchPublicCatalogPricePreviews(products.map(({ id }) => id)).catch(() => { if (epoch === catalogEpoch.current) setPreviewFailed(true); return {} })
      if (epoch !== catalogEpoch.current) return
      catalogOffset.current += rows.length
      setCatalog((items) => {
        const byId = new Map(items.map((item) => [item.id, item]))
        for (const product of products) {
          if (!byId.has(product.id)) {
            const pricePreview = previews[product.id]
            byId.set(product.id, pricePreview ? { ...product, pricePreview } : product)
          }
        }
        return [...byId.values()]
      })
      setCatalogHasMore(rows.length === 30)
    } catch (error) {
      if (epoch === catalogEpoch.current) setNextPageError(friendlyApiError(error))
    } finally {
      if (nextPageRequest.current === epoch) nextPageRequest.current = null
      if (epoch === catalogEpoch.current) setCatalogLoadingMore(false)
    }
  }

  const handleScannedProduct = (product, price = "") => {
    if (supabaseConfigured) {
      setScanOpen(false)
      const params = new URLSearchParams({ id: product.id, scan: "1" })
      if (/^\d+$/.test(String(price))) params.set("price", price)
      const priceFirst = readScanPriceFirst()
      if (priceFirst) params.set("record", "1")
      window.location.assign(appPath(`/product/?${params.toString()}${priceFirst ? "#record-price" : ""}`))
      return
    }
    setCatalog(demoProducts)
    setQuery(product.barcode)
    setSegment("全部")
    setBrand("")
    setScanOpen(false)
  }

  const locate = async () => {
    if (locationStatus === "loading") return
    setLocationStatus("loading")
    setLocationError("")
    try {
      setLocation(await requestLocation())
      setLocationStatus("ready")
      setSort("distance")
    } catch (error) { setLocationStatus("error"); setLocationError(error.message) }
  }

  const canLocate = catalog.some(item => item.offers.some(offer => Number.isFinite(offer.lat) && Number.isFinite(offer.lng)))
  const locationCopy = { idle: "获取当前位置", loading: "正在定位…", ready: "更新当前位置", error: "重新定位" }[locationStatus]

  const focusSearch = () => {
    searchInput.current?.scrollIntoView({ block: "center", behavior: "instant" })
    searchInput.current?.focus({ preventScroll: true })
  }

  const clearSearch = () => {
    setQuery("")
    focusSearch()
  }

  return (
    <div className="app-frame min-h-[100dvh] bg-background text-foreground">
      <SiteHeader session={session} isAdmin={isAdmin} section={scanOpen ? "scan" : "catalog"}
        compareCount={selected.length} onCompare={() => setCompareOpen(true)}
        catalogHref={initialScan ? appPath("/") : "#product-search"}
        onSearch={searchAboveViewport && !initialScan ? focusSearch : undefined}
        onScan={openScanner} showLogin={supabaseConfigured} onLogin={() => setAuthOpen(true)} />

      <main id="main-content" tabIndex={-1}>
        <section className="catalog-search mx-auto max-w-[1200px] px-4 py-3 sm:px-6 md:py-5 lg:px-8">
          <div className="catalog-search-panel">
            <h1 className="sr-only">日本药妆比价</h1>
            <div className="min-w-0">

              <div role="search" aria-label="商品目录" className="search-shell mt-1 flex items-center gap-1 rounded-2xl border bg-card p-1.5 shadow-sm sm:gap-2">
                <div className="relative min-w-0 flex-1"><Search className="pointer-events-none absolute z-10 left-3 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" /><Input ref={searchInput} id="product-search" type="search" maxLength={300} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="商品名、品牌或条码" enterKeyHint="search" onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing) event.currentTarget.blur() }} aria-label="搜索商品" title="搜索商品名、品牌或 JAN 条码" className={`h-12 border-0 bg-transparent pl-10 text-base shadow-none focus-visible:ring-0 ${query ? "pr-14" : "pr-3"}`} />{query && <Button variant="ghost" size="icon" onClick={clearSearch} className="absolute right-0 top-1/2 size-11 -translate-y-1/2" aria-label="清除搜索"><X /></Button>}</div>
              </div>
            </div>
          </div>
        </section>

        <section id="catalog" className="mx-auto max-w-[1200px] px-4 pb-[calc(6rem+env(safe-area-inset-bottom))] sm:px-6 lg:px-8">
          <div>
            <div className="mb-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="mr-auto text-lg font-semibold" aria-live="polite">{catalogLoading ? "正在加载商品" : catalogError ? "商品加载失败" : <>{query.trim() || activeFilters.length ? "搜索结果" : hasCatalogPrices ? "门店报价" : "商品目录"} <span className="text-xs font-normal text-muted-foreground">{filtered.length} 件</span></>}</h2>
                {!filterModule ? (
                  <Button ref={filterToggle} variant="outline" aria-haspopup="dialog" aria-busy={filtersOpen}
                    className="min-h-12 rounded-full px-4" onClick={() => { setFilterFailed(false); setFiltersOpen(true) }}>
                    <SlidersHorizontal />{filterFailed ? "加载失败，重试" : filtersOpen ? "加载中…" : "筛选与排序"}
                    {activeFilters.length > 0 && <span className="glass-filter-count">{activeFilters.length}</span>}<ChevronDown />
                  </Button>
                ) : (
                <GlassPopover open={filtersOpen} onOpenChange={setFiltersOpen}>
                  <GlassPopoverTrigger ref={filterToggle} type="button" className="inline-flex items-center gap-2 rounded-full border bg-card min-h-12 px-4" aria-label={`筛选与排序${activeFilters.length ? `，已选 ${activeFilters.length} 项` : ""}`}><SlidersHorizontal className="size-4" />筛选与排序{activeFilters.length > 0 && <span className="glass-filter-count">{activeFilters.length}</span>}<ChevronDown className={`size-4 transition-transform ${filtersOpen ? "rotate-180" : ""}`} /></GlassPopoverTrigger>
                  
                    <GlassPopoverContent side="bottom" align="end" className="z-50 w-[min(400px,calc(100vw-24px))] max-h-[min(72dvh,640px)] overflow-y-auto p-5">
                      <div className="flex items-center justify-between gap-3"><GlassPopoverTitle>筛选与排序</GlassPopoverTitle>{activeFilters.length > 0 && <Button variant="ghost" size="sm" onClick={resetFilters}>重置</Button>}</div>
                      <div className="mt-5 space-y-5">
                        <div><p className="text-sm font-medium">商品分类</p><div className="mt-3 flex flex-wrap gap-2">{segments.map((item) => <Button key={item} variant={segment === item ? "default" : "outline"} size="sm" onClick={() => setSegment(item)} aria-pressed={segment === item} className="max-w-full truncate">{item}</Button>)}</div></div>
                        <div><label className="block text-sm font-medium" htmlFor="brand-filter">品牌 / 厂商</label><select id="brand-filter" className="mt-2 h-11 w-full min-w-0 rounded-lg border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" value={brand} onChange={(event) => setBrand(event.target.value)}><option value="">全部品牌 / 厂商</option>{brands.map((item) => <option key={item} value={item}>{item}</option>)}</select></div>
                        {hasCatalogPrices && <div><div className="flex items-center justify-between gap-3"><label htmlFor="budget-filter" className="text-sm font-medium">最高预算</label><span className="font-mono text-sm">{budget === MAX_PRICE ? "不限" : formatPrice(budget)}</span></div><input id="budget-filter" type="range" aria-valuetext={budget === MAX_PRICE ? "不限" : formatPrice(budget)} value={budget} onChange={(event) => setBudget(event.target.valueAsNumber)} min={MIN_PRICE} max={MAX_PRICE} step={100} className="mt-2 h-11 w-full cursor-pointer accent-primary" /></div>}
                        {canLocate && <div>
                          <Button variant="outline" onClick={locate} disabled={locationStatus === "loading"}><MapPin />{locationCopy}</Button>
                          <p className="mt-1 text-xs text-muted-foreground" role="status">{locationError || (location ? "位置保留 30 分钟" : "")}</p>
                        </div>}
                        <div><label htmlFor="sort" className="mb-2 block text-sm font-medium">结果排序</label><select id="sort" value={sort} onChange={(event) => setSort(event.target.value)} className="h-11 w-full rounded-lg border bg-background px-3 text-sm"><option value="score">默认顺序</option><option value="price" disabled={!hasCatalogPrices}>最低价优先</option>{hasUnitPrices && <option value="unit">单位价优先</option>}{hasPriceDifferences && <option value="saving">差价最大</option>}{hasStoreDistances && <option value="distance">离我最近</option>}</select></div>
                      </div>
                      <GlassPopoverClose className="mt-3 min-h-12 w-full rounded-xl bg-primary font-semibold text-primary-foreground">查看 {filtered.length} 件商品</GlassPopoverClose>
                    </GlassPopoverContent>
                  
                </GlassPopover>
                )}
              </div>
              {activeFilters.length > 0 && <div role="group" aria-label="已选条件" className="mt-3 flex flex-wrap items-center gap-2">
                {activeFilters.map(({ key, label, clear }) => <Button key={key} size="sm" variant="secondary" onClick={() => { clear(); filterToggle.current?.focus() }} aria-label={`移除条件：${label}`} className="max-w-full rounded-full"><span className="truncate">{label}</span><X /></Button>)}
              </div>}
            </div>

            <div aria-busy={catalogLoading}>
              {previewFailed && !catalogLoading && <p role="status" className="mb-3 text-sm">部分价格暂时无法加载，打开商品可单独查价。<Button variant="link" onClick={() => setCatalogRetry(n => n + 1)}>重新加载</Button></p>}
              {catalogError && <div className="mb-5 rounded-xl border border-destructive/25 bg-destructive/5 px-4 py-4 text-sm" role="alert"><p className="font-semibold">商品目录暂时无法加载</p><p className="mt-1 text-muted-foreground">请重试；如果仍未恢复，也可以直接在上方搜索商品或输入 JAN 码。</p><div className="mt-3 flex flex-wrap gap-2"><Button variant="outline" onClick={() => setCatalogRetry((value) => value + 1)} disabled={catalogLoading}><RotateCcw />重新加载</Button><Button variant="ghost" onClick={() => document.getElementById("product-search")?.focus()}>开始搜索</Button></div></div>}
              {catalogLoading && !catalog.length && <div className="grid gap-3 lg:grid-cols-2" aria-hidden="true">{[0, 1].map((item) => <div key={item} className="grid grid-cols-[88px_minmax(0,1fr)] gap-4 rounded-2xl border bg-card p-4 sm:grid-cols-[120px_minmax(0,1fr)] sm:gap-5 sm:p-5"><div className="aspect-square animate-pulse rounded-lg bg-muted" /><div className="space-y-4"><div className="h-3 w-20 animate-pulse rounded bg-muted" /><div className="h-6 w-3/4 animate-pulse rounded bg-muted" /><div className="h-16 animate-pulse rounded-xl bg-muted" /></div></div>)}</div>}
              <div className="grid gap-3 lg:grid-cols-2">{filtered.map((product, index) => <ProductCard key={product.id} product={product} featured={index === 0} selected={selected.includes(product.id)} selectionFull={selected.length >= MAX_COMPARE} onToggle={toggleProduct} location={location} priceLoading={priceLoading[product.id]} priceChecked={priceChecked[product.id]} priceError={priceErrors[product.id]} />)}</div>
              {!catalogLoading && !catalogError && catalogHasMore && <div className="mt-8 grid justify-items-center gap-2">{nextPageError && <p role="alert" className="text-sm text-destructive">{nextPageError}</p>}<Button variant="outline" size="lg" onClick={loadMoreProducts} disabled={catalogLoadingMore}>{catalogLoadingMore && <LoaderCircle className="animate-spin" />}{catalogLoadingMore ? "正在加载" : nextPageError ? "重试加载更多" : "加载更多商品"}</Button></div>}
              {!catalogLoading && !catalogError && !filtered.length && <div className="grid min-h-80 place-items-center rounded-2xl border border-dashed bg-muted/30 p-8 text-center"><div><Pill className="mx-auto size-8 text-muted-foreground" /><h3 className="mt-4 text-lg font-semibold">{catalogHasMore ? "已加载的商品中暂无匹配" : "没有符合条件的商品"}</h3><p className="mt-2 text-sm text-muted-foreground">{query.trim() ? <>没有找到“<span className="font-medium text-foreground">{query.trim()}</span>”，可以检查名称、品牌或 JAN 码。</> : "换品牌、分类或价格条件试试。"}</p><div className="mt-5 flex flex-wrap justify-center gap-2">{query.trim() && <Button variant="outline" onClick={() => { setQuery(""); document.getElementById("product-search")?.focus() }}>清除搜索</Button>}{activeFilters.length > 0 && <Button onClick={resetFilters}>清除全部筛选</Button>}</div></div></div>}
            </div>
          </div>
        </section>
      </main>


      <CompareDialog open={compareOpen} onOpenChange={setCompareOpen} selectedProducts={selectedProducts} commercialOffers={commercialOffers} onCommercial={openCommercialOffer} onRemove={toggleProduct} onLoadPrices={loadPrices} priceLoading={priceLoading} priceChecked={priceChecked} priceErrors={priceErrors} session={session} onClear={() => setSelected([])} missingCount={selected.length - selectedProducts.length} />
      {scannerLoaded && <Suspense fallback={<p role="status" className="fixed bottom-20 inset-x-4 text-center">正在打开扫码器…</p>}><ScannerDialog open={scanOpen} onOpenChange={setScanOpen} onFound={handleScannedProduct} session={session} isAdmin={isAdmin} /></Suspense>}
      <LoginDialog open={authOpen} onOpenChange={setAuthOpen} onSignedIn={handleSignedIn} />
    </div>
  )
}
