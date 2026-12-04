import { readLocation, requestLocation } from "@/lib/location.mjs"
import { barcodeForms } from "@/lib/gtin.mjs"
import CommercialPurchaseButton from "@/components/CommercialPurchaseButton"
import ProductImage from "@/components/ProductImage"
import { AnimatePresence, motion, useReducedMotion } from "motion/react"
import {
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Flashlight,
  ImagePlus,
  Keyboard,
  LoaderCircle,
  LogIn,
  MapPin,
  Pill,
  Plus,
  RotateCcw,
  ScanLine,
  Search,
  Share2,
  SlidersHorizontal,
  X,
} from "lucide-react"
import { useEffect, useMemo, useRef, useState } from "react"

import { SiteHeader } from "@/components/AppShell.jsx"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  fetchPricesForProduct,
  fetchCommercialOffers,
  fetchCurrentProfile,
  fetchPublicCatalogPricePreviews,
  fetchJancodeProductDraft,
  fetchRakutenProductDraft,
  fetchProductByBarcode,
  registerScannedProduct,
  fetchProductById,
  friendlyApiError,
  getSession,
  mapProductRow,
  offersFromPriceRows,
  recordTelemetryEvent,
  recordCommercialClick,
  searchProducts,
  searchStores,
  savePersonalLog,
  signInWithEmailPassword,
  subscribeAuthState,
  submitProductSubmission,
  supabaseConfigured,
  turnstileEnabled,
  turnstileSiteKey,
} from "@/lib/aprice-api.mjs"
import {
  cleanJanCode,
  filterProducts,
  formatDistance,
  formatPrice,
  formatUnitPrice,
  getBasketSummary,
  getBestSingleStoreBasket,
  getCatalogPrice,
  getClosestOffer,
  getCompareSelectionFromSearch,
  getMapUrl,
  getPriceStats,
  isOnlineStore,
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
import { parseShelfPrice } from "@/lib/scan-price.mjs"
import { readScanPriceFirst, saveScanPriceFirst } from "@/lib/scan-preferences.mjs"
import { cameraErrorMessage, createBarcodeScanner, getBarcodeCrop, scanBarcodeImage } from "@/lib/barcode-scanner.mjs"
import "@/styles/scanner.css"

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

function ScannerDialog({ open, onOpenChange, onFound, session, isAdmin = false }) {
  const [scanMode, setScanMode] = useState("barcode")
  const enableOcr = isAdmin && scanMode === "shelf"
  const openRef = useRef(open)
  openRef.current = open
  const videoRef = useRef(null)
  const stageRef = useRef(null)
  const viewfinderRef = useRef(null)
  const canvasRef = useRef(null)
  const streamRef = useRef(null)
  const frameRef = useRef(null)
  const scanBusyRef = useRef(false)
  const saveBusyRef = useRef(false)
  const savedScansRef = useRef(new Set())
  const scanEpochRef = useRef(0)
  const pendingProductRef = useRef(null)
  const lookupRef = useRef(null)
  const [saveMode, setSaveMode] = useState("manual")
  const [pendingProduct, setPendingProduct] = useState(null)
  const [storeQuery, setStoreQuery] = useState("")
  const [scanStores, setScanStores] = useState([])
  const [scanStore, setScanStore] = useState(null)
  const ocrWorkerRef = useRef(null)
  const [manualCode, setManualCode] = useState("")
  const [status, setStatus] = useState("")
  const cameraAvailable = typeof navigator !== "undefined" && Boolean(navigator.mediaDevices?.getUserMedia)
  const [scanning, setScanning] = useState(false)
  const [lookingUp, setLookingUp] = useState(false)
  const [draft, setDraft] = useState(null)
  const [submitting, setSubmitting] = useState(false)
  const [recognizedPrice, setRecognizedPrice] = useState("")
  const initialLookupRef = useRef(false)
  const manualInputRef = useRef(null)
  const imageInputRef = useRef(null)
  const imageRequestRef = useRef(0)
  const [readingImage, setReadingImage] = useState(false)
  const [manualOpen, setManualOpen] = useState(false)
  const [priceFirst, setPriceFirst] = useState(false)
  useEffect(() => { if (open) setPriceFirst(readScanPriceFirst()) }, [open])
  const [manualError, setManualError] = useState("")
  const [missingCode, setMissingCode] = useState("")
  const [cameraStarting, setCameraStarting] = useState(false)
  const cameraStartingRef = useRef(false)
  const startCameraRef = useRef(null)
  const [torchAvailable, setTorchAvailable] = useState(false)
  const [torchOn, setTorchOn] = useState(false)
  const missingResultRef = useRef(null)

  const stopCamera = () => {
    scanEpochRef.current++
    if (frameRef.current) cancelAnimationFrame(frameRef.current)
    frameRef.current = null
    streamRef.current?.getTracks().forEach((track) => track.stop())
    streamRef.current = null
    if (videoRef.current) videoRef.current.srcObject = null
    setScanning(false)
    cameraStartingRef.current = false
    setCameraStarting(false)
    setTorchAvailable(false)
    setTorchOn(false)
  }

  const prepareOcr = () => {
    if (!ocrWorkerRef.current) {
      const loading = import("tesseract.js/dist/tesseract.esm.min.js")
        .then(({ default: { createWorker } }) => createWorker("eng+jpn"))
      ocrWorkerRef.current = loading
      loading.catch(() => { if (ocrWorkerRef.current === loading) ocrWorkerRef.current = null })
    }
    return ocrWorkerRef.current
  }

  const readPrice = async (bounds, snapshot) => {
    if (!enableOcr || !canvasRef.current || (!snapshot && (!videoRef.current || !streamRef.current))) return { price: "", automatic: false }
    const video = snapshot || videoRef.current
    const canvas = canvasRef.current
    const frameWidth = snapshot ? snapshot.width : video.videoWidth
    const frameHeight = snapshot ? snapshot.height : video.videoHeight
    if (!frameWidth || !bounds?.width || !bounds?.height) return { price: "", automatic: false }
    // shortcut: upright prices above the barcode only; use perspective crops for rotated labels.
    const x = Math.max(0, bounds.x - bounds.width * 0.25)
    const y = Math.max(0, bounds.y - bounds.width * 0.9)
    const width = Math.min(frameWidth - x, bounds.width * 1.5)
    const height = Math.min(frameHeight - y, bounds.y - y)
    if (width <= 0 || height <= 0) return { price: "", automatic: false }
    const scale = Math.min(2, 1200 / Math.max(width, height))
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    canvas.getContext("2d", { willReadFrequently: true }).drawImage(video, x, y, width, height, 0, 0, canvas.width, canvas.height)
    setStatus("已找到条码，正在识别上方价签…")
    try {
      const worker = await prepareOcr()
      const result = await worker.recognize(canvas)
      if (!snapshot && !streamRef.current) return { price: "", automatic: false }
      return parseShelfPrice(result.data.text, result.data.confidence)
    } catch {
      return { price: "", automatic: false }
    }
  }

  useEffect(() => {
    if (!open || !session || !enableOcr) return
    let active = true
    const timer = setTimeout(() => {
      searchStores(storeQuery, 30, 0, { physicalOnly: true }).then((rows) => { if (active) setScanStores(rows) }).catch((error) => { if (active) setStatus(friendlyApiError(error)) })
    }, 250)
    return () => { active = false; clearTimeout(timer) }
  }, [open, session, storeQuery, enableOcr])

  const saveScan = async (product, price) => {
    if (!session || saveBusyRef.current) return
    if (!scanStore || !/^\d+$/.test(String(price)) || Number(price) <= 0 || Number(price) > 100000) { setStatus("请选择门店并填写有效的日元价格（1–100000）。"); return }
    const key = JSON.stringify([product.id, scanStore.id, Number(price)])
    if (savedScansRef.current.has(key)) { setStatus("本次扫描已保存过该商品、门店和价格。"); return }
    saveBusyRef.current = true
    const epoch = scanEpochRef.current
    setSubmitting(true)
    try {
      await savePersonalLog({ product_id: product.id, store_id: scanStore.id, price_yen: Number(price), note: "价签扫描", purchased_at: new Date().toLocaleDateString("sv-SE") })
      savedScansRef.current.add(key)
      if (!openRef.current || epoch !== scanEpochRef.current) return
      pendingProductRef.current = null
      setPendingProduct(null)
      setRecognizedPrice("")
      setStatus(`已入库：${product.name} · ¥${price}。移开当前条码后继续扫描。`)
    } catch (error) { if (openRef.current && epoch === scanEpochRef.current) setStatus(friendlyApiError(error)) }
    finally { saveBusyRef.current = false; setSubmitting(false) }
  }

  useEffect(() => {
    const cleanup = () => {
      stopCamera()
      ocrWorkerRef.current?.then((worker) => worker.terminate()).catch(() => {})
      ocrWorkerRef.current = null
    }
    if (!open) {
      initialLookupRef.current = false
      pendingProductRef.current = null
      setPendingProduct(null)
      setRecognizedPrice("")
      setDraft(null)
      imageRequestRef.current++
      setReadingImage(false)
      setManualOpen(false)
      setManualError("")
      setMissingCode("")
      cleanup()
    }
    return cleanup
  }, [open])

  useEffect(() => {
    if (!open || initialLookupRef.current) return
    const value = new URLSearchParams(window.location.search).get("jan") || ""
    if (value) {
      initialLookupRef.current = true
      setManualCode(value)
      setManualOpen(true)
      lookup(value)
    }
  }, [open])

  const lookup = async (value, bounds, snapshot, fromImage = false) => {
    const barcode = cleanJanCode(value)
    if (!/^\d{8}$|^\d{12,14}$/.test(barcode)) {
      if (bounds) setStatus("请对准商品包装上的 8 位或 12–14 位数字条码。")
      else {
        setManualError("请输入 8 位或 12 到 14 位商品条码。")
        manualInputRef.current?.focus()
      }
      return
    }
    if (scanBusyRef.current || saveBusyRef.current) return
    scanBusyRef.current = true
    const epoch = scanEpochRef.current
    setLookingUp(true)
    setManualCode(barcode)
    setManualError("")
    setRecognizedPrice("")
    setDraft(null)
    setPendingProduct(null)
    pendingProductRef.current = null
    setStatus(`正在查询 ${barcode}…`)
    try {
      const [priceRead, productRead] = await Promise.allSettled([
        bounds ? readPrice(bounds, snapshot) : { price: "", automatic: false },
        supabaseConfigured ? fetchProductByBarcode(barcode) : demoProducts.find((product) => barcodeForms(barcode).includes(product.barcode)),
      ])
      if (!openRef.current || epoch !== scanEpochRef.current || (bounds && !fromImage && !streamRef.current)) return
      if (productRead.status === "rejected") throw productRead.reason
      let row = productRead.value
      const priceResult = priceRead.status === "fulfilled" ? priceRead.value : { price: "", automatic: false }
      setRecognizedPrice(priceResult.price)
      if (!row && supabaseConfigured) {
        const activeSession = session || await getSession()
        if (!openRef.current || epoch !== scanEpochRef.current) return
        if (activeSession) {
          setStatus("正在登记商品，稍后由管理员完善资料…")
          row = await registerScannedProduct(barcode)
          if (!openRef.current || epoch !== scanEpochRef.current) return
        }
      }
      if (!row) {
        stopCamera()
        setManualOpen(false)
        setMissingCode(barcode)
        setStatus("")
        return
      }
      const product = supabaseConfigured ? mapProductRow(row) : row
      if (enableOcr && session && supabaseConfigured) {
        pendingProductRef.current = product
        setPendingProduct(product)
        setStatus(priceResult.price ? "请确认商品、门店和含税价格。" : "未能确定含税价格，请手动填写后保存。")
        if (saveMode === "auto" && scanStore && priceResult.automatic) await saveScan(product, priceResult.price)
      } else {
        stopCamera()
        try { navigator.vibrate?.(40) } catch {}
        onFound(product, priceResult.price)
      }
    } catch (error) {
      if (openRef.current && epoch === scanEpochRef.current) {
        if (bounds) setStatus(friendlyApiError(error))
        else { setStatus(""); setManualError(friendlyApiError(error)) }
      }
    } finally {
      scanBusyRef.current = false
      setLookingUp(false)
    }
  }
  lookupRef.current = lookup

  const supplementMissing = async () => {
    const barcode = missingCode
    if (!barcode || lookingUp) return
    const epoch = scanEpochRef.current
    setLookingUp(true)
    setStatus("正在查找可预填的商品资料…")
    try {
      const external = await fetchJancodeProductDraft(barcode).catch(() => null)
        || await fetchRakutenProductDraft(barcode).catch(() => null)
      if (!openRef.current || epoch !== scanEpochRef.current) return
      setDraft(external || { id: barcode, barcode, name: "", brand: "", pack: "", category: "", tone: "sunset", description: "", image_url: "" })
      setStatus(external ? "已预填商品资料，请核对后提交审核。" : "请填写商品名称，其他资料可选。")
    } finally { setLookingUp(false) }
  }

  const returnToCamera = () => {
    stopCamera()
    setManualOpen(false)
    setManualError("")
    setMissingCode("")
    setDraft(null)
    setStatus("")
    requestAnimationFrame(() => { if (openRef.current) void startCameraRef.current?.() })
  }

  const submitMissing = async (event) => {
    event.preventDefault()
    if (!session || !draft) return
    setSubmitting(true)
    try {
      await submitProductSubmission(draft)
      setDraft(null)
      setMissingCode("")
      setStatus(`JAN ${draft.barcode} 已提交审核。`)
    } catch (error) {
      setStatus(friendlyApiError(error))
    } finally {
      setSubmitting(false)
    }
  }

  const startCamera = async () => {
    if (streamRef.current || cameraStartingRef.current || lookingUp || submitting || readingImage) return
    const epoch = ++scanEpochRef.current
    pendingProductRef.current = null
    setPendingProduct(null)
    setRecognizedPrice("")
    if (!navigator.mediaDevices?.getUserMedia) {
      setStatus(window.isSecureContext ? "当前浏览器不支持相机，请手动输入条码或选择相册。" : "相机需要安全连接（HTTPS），请手动输入条码或选择相册。")
      return
    }
    cameraStartingRef.current = true
    setCameraStarting(true)
    setStatus("正在启动相机…")
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false })
      if (!openRef.current || epoch !== scanEpochRef.current) { stream.getTracks().forEach((track) => track.stop()); return }
      streamRef.current = stream
      videoRef.current.srcObject = stream
      await videoRef.current.play()
      if (!openRef.current || streamRef.current !== stream) return
      setScanning(true)
      try { setTorchAvailable(Boolean(stream.getVideoTracks()[0]?.getCapabilities?.().torch)) } catch {}
      setStatus("正在加载条码识别…")
      const detector = await createBarcodeScanner()
      if (!openRef.current || streamRef.current !== stream) return
      if (enableOcr) void prepareOcr().catch(() => {})
      const snapshot = document.createElement("canvas")
      let lastBarcode = ""
      let lastDetection = 0
      setStatus("正在寻找条码，请将条码放入取景框。")
      const scan = async (now) => {
        if (!openRef.current || streamRef.current !== stream) return
        if (scanBusyRef.current || saveBusyRef.current || pendingProductRef.current || now - lastDetection < 200) {
          frameRef.current = requestAnimationFrame(scan)
          return
        }
        lastDetection = now
        try {
          const video = videoRef.current
          const crop = !enableOcr && getBarcodeCrop(video.videoWidth, video.videoHeight,
            stageRef.current.getBoundingClientRect(), viewfinderRef.current.getBoundingClientRect())
          snapshot.width = crop ? crop.width : video.videoWidth
          snapshot.height = crop ? crop.height : video.videoHeight
          if (crop) snapshot.getContext("2d").drawImage(video, crop.x, crop.y, crop.width, crop.height, 0, 0, snapshot.width, snapshot.height)
          else snapshot.getContext("2d").drawImage(video, 0, 0)
          const result = await detector.detect(snapshot)
          if (!openRef.current || streamRef.current !== stream) return
          if (!result.some((item) => item.rawValue === lastBarcode)) lastBarcode = ""
          if (result.length > 1) {
            setStatus("框内有多个条码，请靠近，只对准一个商品。")
          } else if (result?.[0]?.rawValue && result[0].rawValue !== lastBarcode) {
            lastBarcode = result[0].rawValue
            await lookupRef.current(lastBarcode, result[0].boundingBox, snapshot)
          }
        } catch {}
        if (openRef.current && streamRef.current === stream) frameRef.current = requestAnimationFrame(scan)
      }
      frameRef.current = requestAnimationFrame(scan)
    } catch (error) {
      if (!openRef.current || epoch !== scanEpochRef.current) return
      stopCamera()
      setStatus(cameraErrorMessage(error))
    } finally {
      if (epoch === scanEpochRef.current) { cameraStartingRef.current = false; setCameraStarting(false) }
    }
  }
  startCameraRef.current = startCamera

  const toggleTorch = async () => {
    const track = streamRef.current?.getVideoTracks()[0]
    if (!track || !torchAvailable) return
    try {
      await track.applyConstraints({ advanced: [{ torch: !torchOn }] })
      if (streamRef.current?.getVideoTracks()[0] === track) setTorchOn(!torchOn)
    } catch { setStatus("手电筒暂不可用，请移到光线更好的位置。") }
  }

  const selectImage = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file || readingImage || lookingUp || submitting) return
    stopCamera()
    const epoch = scanEpochRef.current
    const request = ++imageRequestRef.current
    setReadingImage(true)
    setDraft(null)
    pendingProductRef.current = null
    setPendingProduct(null)
    setRecognizedPrice("")
    setStatus("正在识别图片中的条码…")
    try {
      const result = await scanBarcodeImage(file)
      if (!openRef.current || epoch !== scanEpochRef.current) return
      await lookupRef.current(result.rawValue, result.boundingBox, result.snapshot, true)
    } catch (error) {
      if (openRef.current && epoch === scanEpochRef.current) setStatus(error.message || "图片识别失败，请重试。")
    } finally {
      if (request === imageRequestRef.current) setReadingImage(false)
    }
  }

  useEffect(() => {
    if (!open) return undefined
    if (!initialLookupRef.current) setStatus("")
    if (new URLSearchParams(window.location.search).get("jan")) return undefined
    const frame = requestAnimationFrame(() => void startCameraRef.current?.())
    return () => cancelAnimationFrame(frame)
  }, [open])

  useEffect(() => {
    if (manualOpen) manualInputRef.current?.focus()
  }, [manualOpen])

  useEffect(() => {
    if (missingCode && !draft) missingResultRef.current?.focus()
  }, [missingCode, draft])

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="scanner-dialog" showCloseButton={false} onCloseAutoFocus={(event) => { event.preventDefault(); document.getElementById("product-search")?.focus() }}>
        <DialogHeader className="scanner-header">
          <DialogClose asChild><button type="button" className="scanner-close" aria-label="关闭扫码"><X /></button></DialogClose>
          <DialogTitle className="text-lg font-medium">{draft ? "补录商品" : missingCode ? "查询结果" : manualOpen ? "手动输入" : "扫一扫"}</DialogTitle>
          <span className="w-11" aria-hidden="true" />
          <DialogDescription className="sr-only">扫描商品条形码，或从相册选择图片识别商品。管理员还可扫描价签入库。</DialogDescription>
        </DialogHeader>
        <label className="scanner-preference"><input type="checkbox" checked={priceFirst} onChange={(event) => { setPriceFirst(event.target.checked); saveScanPriceFirst(event.target.checked) }} /><span>扫码后优先输入价格</span></label>
        {!manualOpen && !missingCode && !draft && isAdmin && <label className="scanner-mode">扫描方式<select aria-label="扫描方式" value={scanMode} disabled={scanning || cameraStarting || lookingUp || submitting || readingImage} onChange={(event) => { setScanMode(event.target.value); pendingProductRef.current = null; setPendingProduct(null); setRecognizedPrice("") }}><option value="barcode">条形码直接扫码</option><option value="shelf">价签扫描入库</option></select></label>}
        {!manualOpen && !missingCode && !draft && enableOcr && session && <div className="scanner-details space-y-3">
          <label className="block text-sm font-medium">入库方式<select aria-label="入库方式" className="mt-2 w-full rounded-lg border bg-background p-2" value={saveMode} disabled={scanning || lookingUp || submitting} onChange={(event) => setSaveMode(event.target.value)}><option value="manual">手动确认后保存</option><option value="auto">自动入库（明确含税价时）</option></select></label>
          <Input aria-label="搜索扫描入库门店" placeholder="搜索当前门店" value={storeQuery} disabled={scanning || lookingUp || submitting} onChange={(event) => setStoreQuery(event.target.value)} />
          <select aria-label="扫描入库门店" className="w-full rounded-lg border bg-background p-2" value={scanStore?.id || ""} disabled={scanning || lookingUp || submitting} onChange={(event) => setScanStore(scanStores.find((store) => String(store.id) === event.target.value) || null)}><option value="">请选择当前门店</option>{scanStore && !scanStores.some((store) => store.id === scanStore.id) && <option value={scanStore.id}>{scanStore.name}</option>}{scanStores.map((store) => <option key={store.id} value={store.id}>{store.name} · {store.city || store.address}</option>)}</select>
          <p className="text-xs text-muted-foreground">保存到我的价格记录。自动入库需先选门店；多价或模糊结果需手动确认。</p>
        </div>}
        {!manualOpen && !missingCode && !draft && (cameraAvailable || readingImage || lookingUp) && <div ref={stageRef} className={`scanner-stage${enableOcr ? " scanner-shelf" : ""}`}>
          <video ref={videoRef} muted playsInline className="absolute inset-0 h-full w-full object-cover" aria-label="条码扫描相机预览" />
          <canvas ref={canvasRef} className="hidden" aria-hidden="true" />
          <div ref={viewfinderRef} className="scanner-viewfinder" aria-hidden="true"><span /><span /><span /><span />{scanning && <div className="scanner-line" />}</div>
          {cameraAvailable && !scanning && !cameraStarting && !lookingUp && !readingImage && <button type="button" className="scanner-start" onClick={startCamera} disabled={submitting}><Camera className="size-8" /><span>启动相机</span></button>}
          {(cameraStarting || readingImage || lookingUp) && <div className="scanner-progress"><LoaderCircle className="size-7 animate-spin" /><span>{cameraStarting ? "正在启动相机" : readingImage ? "正在识别图片" : "正在查询商品"}</span></div>}
          {cameraAvailable && <p className="scanner-hint">{enableOcr ? "对准价签条码，同时拍入上方价格" : "将商品条形码放入框内，即可自动扫描"}</p>}
        </div>}
        {status && <p className="scanner-status" role="status" aria-live="polite">{status}</p>}
        {!manualOpen && !missingCode && !draft && <div className="scanner-actions">
          <button type="button" className={cameraAvailable ? undefined : "bg-primary text-primary-foreground"} onClick={() => { stopCamera(); setStatus(""); setManualOpen(true) }} disabled={lookingUp || submitting || readingImage}><Keyboard /><span>手动输入</span></button>
          {scanning && <button type="button" onClick={stopCamera} aria-label="暂停扫描" disabled={lookingUp || submitting || readingImage}><ScanLine /><span>暂停</span></button>}
          {torchAvailable && <button type="button" onClick={toggleTorch} aria-label={torchOn ? "关闭手电筒" : "开启手电筒"} aria-pressed={torchOn}><Flashlight /><span>{torchOn ? "关闭补光" : "补光"}</span></button>}
          <button type="button" onClick={() => { stopCamera(); imageInputRef.current?.click() }} disabled={lookingUp || submitting || readingImage}><ImagePlus /><span>相册</span></button>
        </div>}
        <input ref={imageInputRef} type="file" accept="image/*" className="hidden" aria-label="选择条码图片" onChange={selectImage} disabled={lookingUp || submitting || readingImage} />
        {manualOpen && !missingCode && !draft && <form className="scanner-panel" onSubmit={(event) => { event.preventDefault(); lookup(manualCode) }}>
          <label htmlFor="manual-jan" className="block text-lg font-medium">输入商品条码</label>
          <p id="manual-jan-help" className="mt-2 text-sm text-muted-foreground">输入包装条码下方的 8 位或 12–14 位数字。</p>
          <div className="relative mt-5"><Input ref={manualInputRef} id="manual-jan" className="pr-12 text-base" value={manualCode} onChange={(event) => { setManualCode(event.target.value); setManualError("") }} inputMode="numeric" autoComplete="off" enterKeyHint="search" aria-invalid={Boolean(manualError)} aria-describedby={`manual-jan-help${manualError ? " manual-jan-error" : ""}`} placeholder="例如 4901234567894" disabled={lookingUp || submitting || readingImage} />
            {manualCode && <button type="button" className="scanner-clear" aria-label="清空条码" disabled={lookingUp || submitting || readingImage} onClick={() => { setManualCode(""); setManualError(""); manualInputRef.current?.focus() }}><X className="size-5" /></button>}
          </div>
          {manualError && <p id="manual-jan-error" className="mt-2 text-sm text-amber-300" role="alert">{manualError}</p>}
          <Button type="submit" className="mt-4 w-full" disabled={lookingUp || submitting || readingImage}>{lookingUp && <LoaderCircle className="animate-spin" />}{lookingUp ? "查询中" : "查询商品"}</Button>
          <Button type="button" variant="ghost" className="mt-3 w-full" disabled={lookingUp || submitting || readingImage} onClick={returnToCamera}><ScanLine />返回扫码</Button>
        </form>}
        {missingCode && !draft && <div ref={missingResultRef} tabIndex={-1} className="scanner-panel scanner-result outline-none">
          <Search className="mb-5 size-9 text-muted-foreground" />
          <h3 className="text-xl font-semibold">暂未收录此商品</h3>
          <p className="mt-2 text-sm text-muted-foreground">已识别条码：{missingCode}</p>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">重新扫描，或试试商品名称、品牌。</p>
          <div className="scanner-result-actions"><Button type="button" className="w-full" onClick={returnToCamera} disabled={lookingUp}><ScanLine />重新扫描</Button>
          {!session && <Button asChild className="mt-3 w-full"><a href={appPath(`/login/?redirect=${encodeURIComponent(appPath(`/scan/?jan=${missingCode}`))}`)}>登录并登记商品</a></Button>}
          <Button asChild variant="outline" className="mt-3 w-full" disabled={lookingUp}><a href={appPath("/#product-search")} aria-disabled={lookingUp} onClick={(event) => { if (lookingUp) event.preventDefault() }}>输入名称搜索</a></Button>
          <Button type="button" variant="ghost" className="mt-5 w-full" onClick={supplementMissing} disabled={lookingUp}>{lookingUp ? <LoaderCircle className="animate-spin" /> : <Plus />}{lookingUp ? "正在准备补录" : "帮忙补录商品（可选）"}</Button>
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">选择补录后，会用此条码查询公开商品资料，帮助预填。</p>
          </div>
        </div>}
        {recognizedPrice && <p className="px-5 text-sm text-emerald-400" role="status">已识别价格：¥{Number(recognizedPrice).toLocaleString("ja-JP")}（请确认含税价）</p>}
        {pendingProduct && <form className="scanner-details space-y-3" onSubmit={(event) => { event.preventDefault(); void saveScan(pendingProduct, recognizedPrice) }}>
          <p className="font-medium">{pendingProduct.name}</p>
          <p className="text-xs text-muted-foreground">JAN {pendingProduct.barcode}</p>
          <label className="block text-sm font-medium">含税价格（日元）<Input className="mt-2" type="number" min="1" max="100000" step="1" required value={recognizedPrice} disabled={submitting} onChange={(event) => setRecognizedPrice(event.target.value)} /></label>
          <Button type="submit" disabled={submitting || !scanStore}>{submitting ? "保存中…" : "保存入库"}</Button>
          <Button type="button" variant="outline" disabled={submitting || lookingUp} onClick={() => { pendingProductRef.current = null; setPendingProduct(null); setRecognizedPrice(""); setStatus("已跳过，移开当前条码后继续扫描。") }}>跳过此商品</Button>
          <Button type="button" variant="outline" disabled={submitting} onClick={() => onFound(pendingProduct, recognizedPrice)}>查看商品</Button>
        </form>}
        {draft && <form className="scanner-details space-y-3" onSubmit={submitMissing}>
          <Button type="button" variant="ghost" disabled={submitting} onClick={() => { setDraft(null); setStatus("") }}>返回未收录结果</Button>
          <div><p className="font-medium">补录缺失商品</p><p className="mt-1 text-xs text-muted-foreground">JAN {draft.barcode} · 提交后由管理员审核</p></div>
          <label className="block"><span className="mb-2 block text-sm font-medium">商品名称</span><Input autoFocus value={draft.name} onChange={(event) => setDraft({ ...draft, name: event.target.value })} required /></label>
          <details className="group">
            <summary className="cursor-pointer text-sm font-medium text-muted-foreground marker:text-muted-foreground">补充品牌与规格（可选）</summary>
            <div className="mt-3 grid gap-3 sm:grid-cols-2"><label className="block"><span className="mb-2 block text-sm font-medium">品牌</span><Input value={draft.brand} onChange={(event) => setDraft({ ...draft, brand: event.target.value })} /></label><label className="block"><span className="mb-2 block text-sm font-medium">规格</span><Input value={draft.pack} onChange={(event) => setDraft({ ...draft, pack: event.target.value })} placeholder="例如 30 片" /></label></div>
          </details>
          {session ? <Button type="submit" className="w-full" disabled={submitting}>{submitting ? <LoaderCircle className="animate-spin" /> : <Plus />}{submitting ? "正在提交" : "提交审核"}</Button> : <Button asChild className="w-full"><a href={appPath(`/login/?redirect=${encodeURIComponent(appPath(`/scan/?jan=${draft.barcode}`))}`)}><LogIn /> 登录后提交</a></Button>}
        </form>}
      </DialogContent>
    </Dialog>
  )
}

function LoginDialog({ open, onOpenChange, onSignedIn, priceIntent = false }) {
  const turnstileRef = useRef(null)
  const widgetIdRef = useRef(null)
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

  useEffect(() => {
    if (!open || !turnstileEnabled) return undefined
    let active = true
    const render = () => {
      if (!active || !turnstileRef.current || !window.turnstile || widgetIdRef.current !== null) return
      widgetIdRef.current = window.turnstile.render(turnstileRef.current, {
        sitekey: turnstileSiteKey,
        callback: (token) => setCaptchaToken(String(token || "")),
        "expired-callback": () => setCaptchaToken(""),
        "error-callback": () => setCaptchaToken(""),
      })
    }
    if (window.turnstile) render()
    else {
      let script = document.querySelector("script[data-aprice-turnstile]")
      if (!script) {
        script = document.createElement("script")
        script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
        script.async = true
        script.defer = true
        script.dataset.apriceTurnstile = "true"
        document.head.append(script)
      }
      script.addEventListener("load", render, { once: true })
    }
    return () => {
      active = false
      if (widgetIdRef.current !== null) window.turnstile?.remove(widgetIdRef.current)
      widgetIdRef.current = null
      setCaptchaToken("")
    }
  }, [open])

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
          <DialogTitle>{priceIntent ? "登录后继续查价" : "登录 LOWPRICE"}</DialogTitle>
          <DialogDescription>{priceIntent ? "登录后将自动继续查询价格，当前比价清单不会丢失。" : "登录后可查询价格、收藏商品并查看个人记录。"}</DialogDescription>
        </DialogHeader>
        <form className="mt-2 space-y-3" onSubmit={submit}>
          <label className="block"><span className="mb-2 block text-sm font-medium">邮箱</span><Input type="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email" required /></label>
          <label className="block"><span className="mb-2 block text-sm font-medium">密码</span><span className="relative block"><Input type={showPassword ? "text" : "password"} value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" required className="pr-12" /><Button type="button" variant="ghost" size="icon-sm" onClick={() => setShowPassword((value) => !value)} className="absolute right-0 top-1/2 -translate-y-1/2" aria-label={showPassword ? "隐藏密码" : "显示密码"}>{showPassword ? <EyeOff /> : <Eye />}</Button></span></label>
          {turnstileEnabled && <div ref={turnstileRef} className="min-h-[65px]" aria-label="人机验证" />}
          {error && <p className="text-sm text-destructive" role="alert">{error}</p>}
          <Button type="submit" className="w-full" disabled={loading}>
            {loading ? <LoaderCircle className="animate-spin" /> : <LogIn />}{loading ? "正在登录" : priceIntent ? "登录并继续查价" : "登录"}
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

function ProductCard({ product, featured, selected, selectionFull, onToggle, reduceMotion, location, priceLoading, priceChecked, priceError, onLoadPrices, session }) {
  const stats = getPriceStats(product)
  const closest = getClosestOffer(product, location)
  const preview = product.pricePreview
  const hasPrices = stats.storeCount > 0 || Boolean(preview)
  const sourceCount = stats.storeCount || preview?.storeCount || 0
  const minimumPrice = stats.storeCount ? stats.min : preview?.minPrice
  const sampledAt = stats.bestOffer?.sampledAt || preview?.latestCollectedAt
  const pack = product.pack !== "规格未登记" ? product.pack : ""

  return (
    <motion.article layout={reduceMotion ? false : "position"} initial={reduceMotion ? false : { opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} exit={reduceMotion ? undefined : { opacity: 0 }} transition={{ duration: 0.2 }} data-selected={selected} className="product-card group flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-card transition-shadow hover:shadow-md">
      <div className="grid flex-1 content-start grid-cols-[88px_minmax(0,1fr)] gap-4 p-4 sm:grid-cols-[120px_minmax(0,1fr)] sm:gap-5 sm:p-5">
        <a href={appPath('/product/?id=' + encodeURIComponent(product.id))} aria-label={'查看 ' + product.name + ' 详情'} className="relative block aspect-square self-start overflow-hidden rounded-xl border bg-white outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <ProductImage src={product.image} sizes="(min-width: 640px) 120px, 88px" width="120" height="120" alt={product.name} loading={featured ? "eager" : "lazy"} fetchPriority={featured ? "high" : "auto"} decoding="async" className="absolute inset-0 h-full w-full object-contain p-2" />
        </a>
        <div className="flex min-w-0 flex-col">
          {product.maker !== "品牌未登记" && <p className="truncate text-xs text-muted-foreground">{product.maker}</p>}
          <h3 className="mt-1 font-semibold leading-snug"><a href={appPath('/product/?id=' + encodeURIComponent(product.id))} className="inline-flex min-h-11 items-center outline-none hover:text-primary focus-visible:ring-2"><span className="line-clamp-2">{product.name}</span></a></h3>
          {pack && <p className="mt-1 text-sm text-muted-foreground">{pack}</p>}
          <div className="mt-3">
            {hasPrices ? <><p className="font-mono text-2xl font-semibold tracking-tight text-primary">{formatPrice(minimumPrice)}{stats.bestOffer?.member && <span className="ml-2 font-sans text-xs font-normal">会员价</span>}</p><p className="mt-1 text-xs text-muted-foreground">{stats.bestOffer ? stats.bestOffer.name : '近期最低价（仅供参考） · ' + sourceCount + ' 个来源'} · {formatDate(sampledAt)}</p></> : <p className="text-sm text-muted-foreground">{priceLoading ? "正在查询报价…" : priceError || (priceChecked ? "暂无近期报价" : "暂无公开价格预览")}</p>}
            {closest && <p className="mt-1 text-xs text-muted-foreground">最近 {closest.name} · {formatDistance(closest.distance)}</p>}
            {/軽減税率/.test(product.category) && <p className="mt-1 text-xs text-muted-foreground">来源标注：轻减税率</p>}
          </div>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t bg-muted/25 px-4 py-2 sm:px-5">
        <Button asChild variant="ghost" className="px-2.5"><a href={appPath('/product/?id=' + encodeURIComponent(product.id))} aria-label={`查看 ${product.name} 详情`}>详情<ChevronRight /></a></Button>
        {hasPrices ? <Button variant={selected ? "default" : "outline"} onClick={() => onToggle(product.id)} disabled={!selected && selectionFull} aria-pressed={selected}>{selected ? <Check /> : <Plus />}{selected ? "已加入" : selectionFull ? "清单已满" : "加入清单"}</Button> : <Button onClick={() => onLoadPrices(product.id)} disabled={priceLoading}>{priceLoading && <LoaderCircle className="animate-spin" />}{priceLoading ? "查询中" : !session && supabaseConfigured ? "登录查价" : priceChecked ? "重新查询" : "查询报价"}</Button>}
        {!selected && selectionFull && <p className="w-full text-xs text-muted-foreground">清单最多 {MAX_COMPARE} 件，请先移除一件。</p>}
      </div>
    </motion.article>
  )
}

function CompareDialog({ open, onOpenChange, selectedProducts, commercialOffers, onCommercial, onRemove, onLoadPrices, priceLoading, priceChecked, priceErrors, session, onClear }) {
  const [shareStatus, setShareStatus] = useState("")
  const [commercialStatus, setCommercialStatus] = useState("")
  const summary = getBasketSummary(selectedProducts)
  const singleStore = getBestSingleStoreBasket(selectedProducts)
  const visibleRows = comparisonRows.filter(([, value]) => selectedProducts.some((product) => value(product)))

  const shareList = async () => {
    const url = new URL(appPath("/"), window.location.origin)
    url.searchParams.set("compare", selectedProducts.map(({ id }) => id).join(","))
    const names = selectedProducts.slice(0, 3).map(({ name }) => name).join("、")
    const more = selectedProducts.length > 3 ? `等 ${selectedProducts.length} 件商品` : ""
    const total = summary.pricedCount ? `，逐件最低合计 ${formatPrice(summary.minimumTotal)}` : ""
    const text = `${names}${more}${total}`
    try {
      const shareMethod = navigator.share ? "native" : "clipboard"
      if (navigator.share) {
        await navigator.share({ title: "APrice 比价清单", text, url: url.href })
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
    const commercialOffer = commercialOffers.find((offer) => String(offer.product_id) === String(product.id))
    return <><div className="mt-3 flex flex-wrap gap-2">
      {!product.offers.length && supabaseConfigured && <Button variant="outline" size="sm" onClick={() => onLoadPrices(product.id)} disabled={priceLoading[product.id]}>{priceLoading[product.id] && <LoaderCircle className="animate-spin" />}{priceLoading[product.id] ? "查询中" : !session ? "登录查价" : priceChecked[product.id] ? "重新查询" : "查询报价"}</Button>}
      {commercialOffer && <CommercialPurchaseButton offer={commercialOffer} source="compare" variant="ghost" size="sm" onClick={() => openCommercial(commercialOffer)}>合作购买</CommercialPurchaseButton>}
      <Button asChild variant="ghost" size="sm"><a href={appPath(`/product/?id=${encodeURIComponent(product.id)}`)}>商品详情</a></Button>
    </div>{!product.offers.length && <p className="mt-2 text-xs text-muted-foreground" role="status">{priceLoading[product.id] ? "正在查询报价…" : priceErrors[product.id] || (priceChecked[product.id] ? "暂无近期报价" : product.pricePreview ? "近期价格仅供参考，查价后计入合计。" : "暂无公开价格预览")}</p>}</>
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className={`flex max-h-[90dvh] flex-col overflow-hidden p-0 ${selectedProducts.length <= 1 ? "sm:max-w-xl" : "sm:max-w-5xl"}`} onCloseAutoFocus={(event) => { event.preventDefault(); (document.getElementById("view-compare") || document.getElementById("product-search"))?.focus() }}>
        <DialogHeader className="border-b bg-muted/35 px-6 py-5 text-left"><div className="flex items-start justify-between gap-4 pr-8"><div><DialogTitle className="text-xl">比价清单</DialogTitle><DialogDescription className="mt-1">报价来自近期价格库，合计仅统计已查价商品。</DialogDescription>{(shareStatus || commercialStatus) && <p className="mt-2 text-xs text-muted-foreground" role="status">{commercialStatus || shareStatus}</p>}</div><Button className="shrink-0" variant="outline" size="sm" onClick={shareList} disabled={!selectedProducts.length}><Share2 />分享</Button></div>{summary.pricedCount > 0 && <div className="flex flex-wrap gap-x-8 gap-y-3 pt-3"><div><p className="text-xs text-muted-foreground">逐件最低合计</p><p className="mt-1 font-mono text-2xl font-semibold text-primary">{formatPrice(summary.minimumTotal)}</p></div><div><p className="text-xs text-muted-foreground">可见差价合计</p><p className="mt-1 font-mono text-2xl font-semibold text-primary">{formatPrice(summary.visibleSaving)}</p></div>{selectedProducts.length > 1 && singleStore && <div><p className="text-xs text-muted-foreground">一店购最低</p><p className="mt-1 font-mono text-2xl font-semibold text-primary">{formatPrice(singleStore.total)}</p><p className="mt-1 max-w-48 truncate text-xs text-muted-foreground">{singleStore.name} · 多 {formatPrice(singleStore.premium)}{singleStore.includesMemberPrice && " · 含会员价"}</p><Button asChild variant="link" size="sm" className="-ml-3 mt-1"><a href={getMapUrl(singleStore)} target="_blank" rel="noreferrer" onClick={() => void recordTelemetryEvent("map_opened", { source: "compare_list", store_id: singleStore.id, item_count: selectedProducts.length }).catch(() => {})}><MapPin />地图查看</a></Button></div>}<p className="self-end text-xs text-muted-foreground">已查价 {summary.pricedCount}/{summary.totalCount} 件{selectedProducts.length > 1 && !singleStore && (summary.pricedCount < summary.totalCount ? " · 全部查价后计算一店购" : " · 暂无共同实体店")}</p></div>}</DialogHeader>
        <div className="min-h-0 overflow-auto px-4 pb-6 sm:px-6">
          {!selectedProducts.length && <div className="py-8 text-center"><p className="text-sm text-muted-foreground">清单已清空，继续添加想比较的商品。</p><Button variant="outline" className="mt-4" onClick={() => onOpenChange(false)}>继续选商品</Button></div>}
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
          {selectedProducts.length > 0 && <div className="mt-4 flex justify-end border-t pt-3"><Button variant="ghost" size="sm" onClick={onClear}>清空清单</Button></div>}
        </div>
      </DialogContent>
    </Dialog>
  )
}

export default function CompareApp({ initialScan = false }) {
  const reduceMotion = useReducedMotion()
  const [catalog, setCatalog] = useState(supabaseConfigured ? [] : demoProducts)
  const [catalogLoading, setCatalogLoading] = useState(supabaseConfigured)
  const [catalogLoadingMore, setCatalogLoadingMore] = useState(false)
  const [catalogHasMore, setCatalogHasMore] = useState(false)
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
  const [budget, setBudget] = useState(MAX_PRICE)
  const [sort, setSort] = useState("score")
  const [selected, setSelected] = useState([])
  const [savedProducts, setSavedProducts] = useState([])
  const [selectionReady, setSelectionReady] = useState(false)
  const [compareOpen, setCompareOpen] = useState(false)
  const [scanOpen, setScanOpen] = useState(false)
  const [authOpen, setAuthOpen] = useState(false)
  const [session, setSession] = useState(null)
  const [isAdmin, setIsAdmin] = useState(false)
  const [pendingPriceId, setPendingPriceId] = useState("")
  const [reopenCompareAfterAuth, setReopenCompareAfterAuth] = useState(false)
  const [priceLoading, setPriceLoading] = useState({})
  const [priceChecked, setPriceChecked] = useState({})
  const [priceErrors, setPriceErrors] = useState({})
  const [commercialOffers, setCommercialOffers] = useState([])
  const [location, setLocation] = useState(null)
  const [locationStatus, setLocationStatus] = useState("idle")
  const [locationError, setLocationError] = useState("")

  useEffect(() => { if (initialScan) setScanOpen(true) }, [initialScan])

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
        setSavedProducts(rows.map((product) => snapshots[product.id] ? { ...product, offers: snapshots[product.id].offers } : product))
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
    ++catalogEpoch.current
    catalogOffset.current = 0
    nextPageRequest.current = null
    setCatalogLoadingMore(false)
    setNextPageError("")
    setCatalogLoading(true)
    setCatalogError("")
    const timer = setTimeout(async () => {
      try {
        const rows = await searchProducts(query, 30, { curated: true })
        void recordTelemetryEvent("search_completed", { query_present: Boolean(query.trim()), result_count: rows.length }).catch(() => {})
        if (active) {
          const products = rows.map(mapProductRow)
          const previews = await fetchPublicCatalogPricePreviews(products.map(({ id }) => id)).catch(() => ({}))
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
    return () => { active = false; ++catalogEpoch.current; clearTimeout(timer) }
  }, [query, catalogRetry, catalogReady])

  const segments = useMemo(() => ["全部", ...new Set(catalog.map(getCatalogCategory))], [catalog])
  const brands = useMemo(() => [...new Set(catalog.map(({ maker }) => maker).filter((maker) => maker && maker !== "品牌未登记"))].toSorted(), [catalog])
  useEffect(() => { if (!catalogLoading && !catalogError && !segments.includes(segment)) setSegment("全部") }, [segments, segment, catalogLoading, catalogError])
  useEffect(() => { if (!catalogLoading && !catalogError && brand && !brands.includes(brand)) setBrand("") }, [brands, brand, catalogLoading, catalogError])
  const hasCatalogPrices = catalog.some((product) => getCatalogPrice(product) !== null)
  const hasUnitPrices = catalog.some((product) => product.offers.length && product.pack !== "规格未登记")
  const hasPriceDifferences = catalog.some((product) => product.offers.length > 1)
  const hasStoreDistances = Boolean(location) && catalog.some((product) => getClosestOffer(product, location))
  useEffect(() => {
    if ((sort === "unit" && !hasUnitPrices) || (sort === "saving" && !hasPriceDifferences) || (sort === "distance" && !hasStoreDistances)) setSort("score")
  }, [sort, hasUnitPrices, hasPriceDifferences, hasStoreDistances])
  useEffect(() => {
    if (!catalogLoading && !catalogError && !hasCatalogPrices) {
      setBudget(MAX_PRICE)
      setSort("score")
    }
  }, [hasCatalogPrices, catalogLoading, catalogError])

  const filtered = useMemo(() => filterProducts(catalog, { query: supabaseConfigured ? "" : query, segment, brand, maxPrice: budget === MAX_PRICE ? Infinity : budget, sort, location }), [catalog, query, segment, brand, budget, sort, location])
  const selectedProducts = selected.map((id) => {
    const current = catalog.find((product) => product.id === id)
    const saved = savedProducts.find((product) => product.id === id)
    return saved?.offers.length ? saved : current || saved
  }).filter(Boolean)
  const sortLabels = { price: "最低价优先", unit: "单位价优先", saving: "差价最大", distance: "离我最近" }
  const activeFilters = [
    segment !== "全部" && { key: "category", label: segment, clear: () => setSegment("全部") },
    brand && { key: "brand", label: brand, clear: () => setBrand("") },
    budget !== MAX_PRICE && { key: "budget", label: `预算 ≤ ${formatPrice(budget)}`, clear: () => setBudget(MAX_PRICE) },
    sort !== "score" && { key: "sort", label: sortLabels[sort], clear: () => setSort("score") },
  ].filter(Boolean)

  const toggleProduct = (id) => {
    const product = catalog.find((item) => item.id === id)
    if (product && !selected.includes(id) && selected.length < MAX_COMPARE) {
      setSavedProducts((items) => items.some((item) => item.id === id) ? items : [...items.filter((item) => selected.includes(item.id)), product])
    }
    setSelected((current) => current.includes(id) ? current.filter((productId) => productId !== id) : current.length < MAX_COMPARE ? [...current, id] : current)
  }

  const resetFilters = () => {
    setSegment("全部")
    setBrand("")
    setBudget(MAX_PRICE)
    setSort("score")
  }

  const loadPrices = async (id, accessToken = session?.access_token) => {
    if (!supabaseConfigured) return
    if (!accessToken) {
      setPendingPriceId(id)
      setAuthOpen(true)
      return
    }
    setPriceLoading((value) => ({ ...value, [id]: true }))
    setPriceErrors((value) => ({ ...value, [id]: "" }))
    try {
      const rows = await fetchPricesForProduct(id, { token: accessToken, lat: location?.lat, lng: location?.lng })
      const offers = offersFromPriceRows(rows)
      void recordTelemetryEvent(offers.length ? "price_query_succeeded" : "price_query_empty", { product_id: id, offer_count: offers.length, has_location: Boolean(location) }).catch(() => {})
      if (selected.length > 1 && selected.every((productId) => productId === id || priceChecked[productId])) {
        void recordTelemetryEvent("compare_completed", { item_count: selected.length }).catch(() => {})
      }
      setCatalog((items) => items.map((product) => product.id === id ? { ...product, offers } : product))
      setSavedProducts((items) => items.map((product) => product.id === id ? { ...product, offers } : product))
      try {
        const snapshots = sanitizePriceSnapshots(JSON.parse(localStorage.getItem(COMPARE_PRICE_KEY) || "{}"))
        const entries = Object.entries(snapshots).filter(([productId]) => productId !== String(id))
        if (offers.length) entries.push([String(id), { savedAt: Date.now(), offers }])
        localStorage.setItem(COMPARE_PRICE_KEY, JSON.stringify(Object.fromEntries(entries.slice(-MAX_COMPARE))))
      } catch {}
      setPriceChecked((value) => ({ ...value, [id]: true }))
    } catch (error) {
      setPriceErrors((value) => ({ ...value, [id]: friendlyApiError(error) }))
    } finally {
      setPriceLoading((value) => ({ ...value, [id]: false }))
    }
  }

  const openCommercialOffer = async (offer) => {
    window.location.assign(await recordCommercialClick(offer.id, "compare"))
  }

  const handleSignedIn = async (nextSession) => {
    setSession(nextSession)
    setAuthOpen(false)
    const id = pendingPriceId
    setPendingPriceId("")
    if (id) await loadPrices(id, nextSession?.access_token)
    if (reopenCompareAfterAuth) {
      setReopenCompareAfterAuth(false)
      setCompareOpen(true)
    }
  }

  const loadComparePrices = (id) => {
    if (!session) {
      setCompareOpen(false)
      setReopenCompareAfterAuth(true)
    }
    void loadPrices(id)
  }

  const handleAuthOpenChange = (open) => {
    setAuthOpen(open)
    if (!open && !session) {
      setPendingPriceId("")
      if (reopenCompareAfterAuth) setCompareOpen(true)
      setReopenCompareAfterAuth(false)
    }
  }

  const loadMoreProducts = async () => {
    if (nextPageRequest.current !== null || catalogLoading || !catalogHasMore) return
    const epoch = catalogEpoch.current
    nextPageRequest.current = epoch
    setCatalogLoadingMore(true)
    setNextPageError("")
    try {
      const rows = await searchProducts(query, 30, { offset: catalogOffset.current, curated: true })
      const products = rows.map(mapProductRow)
      const previews = await fetchPublicCatalogPricePreviews(products.map(({ id }) => id)).catch(() => ({}))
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
        catalogHref={initialScan ? appPath("/") : "#product-search"}
        onSearch={searchAboveViewport && !initialScan ? focusSearch : undefined}
        onScan={() => setScanOpen(true)} showLogin={supabaseConfigured} onLogin={() => setAuthOpen(true)} />

      <main id="main-content" tabIndex={-1}>
        <section className="catalog-search mx-auto max-w-[1200px] px-4 py-4 sm:px-6 md:py-7 lg:px-8">
          <div className="catalog-search-panel">
            <div className="min-w-0">
              <h1 className="text-2xl font-bold leading-tight tracking-tight sm:text-4xl">日本药妆比价</h1>
              <div role="search" aria-label="商品目录" className="search-shell mt-4 flex gap-1 rounded-2xl border bg-card p-1.5 shadow-sm sm:gap-2">
                <div className="relative min-w-0 flex-1"><Search className="pointer-events-none absolute left-3 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" /><Input ref={searchInput} id="product-search" type="search" maxLength={300} value={query} onChange={(event) => setQuery(event.target.value)} placeholder="商品名、品牌或 JAN" aria-label="搜索商品" className={`h-12 border-0 bg-transparent pl-10 text-base shadow-none focus-visible:ring-0 ${query ? "pr-14" : "pr-3"}`} />{query && <Button variant="ghost" size="icon" onClick={clearSearch} className="absolute right-0 top-1/2 size-11 -translate-y-1/2" aria-label="清除搜索"><X /></Button>}</div>
              </div>
            </div>
            <div className="catalog-location">
              <Button variant="outline" onClick={locate} disabled={locationStatus === "loading"}><MapPin />{locationCopy}</Button>
              <p className="text-xs leading-relaxed" role="status" aria-live="polite">{locationError || (location ? "已按距离比较实体门店。" : "按距离比较门店。")}位置仅保留 30 分钟。</p>
            </div>
          </div>
        </section>

        <section id="catalog" className="mx-auto max-w-[1200px] px-4 pb-32 sm:px-6 lg:px-8">
          <div>
            <div className="mb-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="mr-auto text-lg font-semibold" aria-live="polite">{catalogLoading ? "正在加载商品" : catalogError ? "商品加载失败" : `已显示 ${filtered.length}${catalogHasMore ? "+" : ""} 件商品`}</h2>
                <button ref={filterToggle} type="button" onClick={() => setFiltersOpen((value) => !value)} className="flex min-h-11 items-center gap-2 rounded-xl border bg-card px-3 text-sm font-medium outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring" aria-expanded={filtersOpen} aria-controls="catalog-filters"><SlidersHorizontal className="size-4" /> 筛选与排序{activeFilters.length ? ` · ${activeFilters.length}` : ""} <ChevronDown className={`ml-auto size-4 motion-safe:transition-transform ${filtersOpen ? "rotate-180" : ""}`} /></button>
              </div>
              {activeFilters.length > 0 && <div role="group" aria-label="已选条件" className="mt-2 flex flex-wrap items-center gap-2">
                {activeFilters.map(({ key, label, clear }) => <Button key={key} size="sm" variant="secondary" onClick={() => { clear(); filterToggle.current?.focus() }} aria-label={`移除条件：${label}`} className="max-w-full rounded-full"><span className="truncate">{label}</span><X /></Button>)}
                <Button variant="ghost" size="sm" onClick={() => { resetFilters(); filterToggle.current?.focus() }}>重置条件</Button>
              </div>}
              <div id="catalog-filters" hidden={!filtersOpen}>
                <div className={`mt-4 grid grid-cols-1 gap-5 rounded-2xl border bg-card p-4 sm:p-5 ${hasCatalogPrices ? "md:grid-cols-[1.3fr_1fr_0.9fr]" : "md:grid-cols-[1.3fr_1fr]"}`}>
                  <div><p className="text-sm font-medium">商品分类 <span className="font-normal text-muted-foreground">· 当前已加载商品</span></p><div className="mt-3 flex flex-wrap gap-2">{segments.map((item) => <Button key={item} variant={segment === item ? "default" : "outline"} size="sm" onClick={() => setSegment(item)} aria-pressed={segment === item} className="max-w-full truncate">{item}</Button>)}</div><label className="mt-4 block text-sm font-medium" htmlFor="brand-filter">品牌 / 厂商</label><select id="brand-filter" className="mt-2 h-11 w-full min-w-0 rounded-lg border bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring" value={brand} onChange={(event) => setBrand(event.target.value)}><option value="">全部品牌 / 厂商</option>{brands.map((item) => <option key={item} value={item}>{item}</option>)}</select></div>
                  {hasCatalogPrices ? <><div><div className="flex items-center justify-between gap-3"><span className="text-sm font-medium">最高预算</span><span className="font-mono text-sm">{budget === MAX_PRICE ? "不限" : formatPrice(budget)}</span></div><input type="range" aria-label="最高预算" aria-valuetext={budget === MAX_PRICE ? "不限" : formatPrice(budget)} value={budget} onChange={(event) => setBudget(event.target.valueAsNumber)} min={MIN_PRICE} max={MAX_PRICE} step={100} className="mt-2 h-11 w-full cursor-pointer accent-primary" /></div>
                  <div><label htmlFor="sort" className="mb-2 block text-sm font-medium">结果排序</label><select id="sort" value={sort} onChange={(event) => setSort(event.target.value)} className="h-11 w-full rounded-lg border bg-background px-3 text-sm"><option value="score">默认顺序</option><option value="price">最低价优先</option>{hasUnitPrices && <option value="unit">单位价优先</option>}{hasPriceDifferences && <option value="saving">差价最大</option>}{hasStoreDistances && <option value="distance">离我最近</option>}</select><p className="mt-2 text-xs text-muted-foreground">价格排序使用已显示报价或近期价格概览。</p></div></> : <p className="text-sm text-muted-foreground">价格筛选将在查价后启用。</p>}
                  <div className="flex justify-end md:col-span-full">
                    <Button className="w-full sm:w-auto" onClick={() => { setFiltersOpen(false); filterToggle.current?.focus() }}>查看结果</Button>
                  </div>
                </div>
              </div>
            </div>

            <div aria-busy={catalogLoading}>
              {catalogError && <div className="mb-5 rounded-xl border border-destructive/25 bg-destructive/5 px-4 py-4 text-sm" role="alert"><p className="font-semibold">商品目录暂时无法加载</p><p className="mt-1 text-muted-foreground">请重试；如果仍未恢复，也可以直接在上方搜索商品或输入 JAN 码。</p><div className="mt-3 flex flex-wrap gap-2"><Button variant="outline" onClick={() => setCatalogRetry((value) => value + 1)} disabled={catalogLoading}><RotateCcw />重新加载</Button><Button variant="ghost" onClick={() => document.getElementById("product-search")?.focus()}>开始搜索</Button></div></div>}
              {catalogLoading && !catalog.length && <div className="grid gap-5 md:grid-cols-2" aria-hidden="true">{[0, 1].map((item) => <div key={item} className="grid grid-cols-[88px_minmax(0,1fr)] gap-4 rounded-2xl border bg-card p-4 sm:grid-cols-[120px_minmax(0,1fr)] sm:gap-5 sm:p-5"><div className="aspect-square animate-pulse rounded-lg bg-muted" /><div className="space-y-4"><div className="h-3 w-20 animate-pulse rounded bg-muted" /><div className="h-6 w-3/4 animate-pulse rounded bg-muted" /><div className="h-16 animate-pulse rounded-xl bg-muted" /></div></div>)}</div>}
              <motion.div layout={reduceMotion ? false : "position"} className="grid gap-5 md:grid-cols-2"><AnimatePresence mode="popLayout">{filtered.map((product, index) => <ProductCard key={product.id} product={product} featured={index === 0} selected={selected.includes(product.id)} selectionFull={selected.length >= MAX_COMPARE} onToggle={toggleProduct} reduceMotion={reduceMotion} location={location} priceLoading={priceLoading[product.id]} priceChecked={priceChecked[product.id]} priceError={priceErrors[product.id]} onLoadPrices={loadPrices} session={session} />)}</AnimatePresence></motion.div>
              {!catalogLoading && !catalogError && catalogHasMore && <div className="mt-8 grid justify-items-center gap-2">{nextPageError && <p role="alert" className="text-sm text-destructive">{nextPageError}</p>}<Button variant="outline" size="lg" onClick={loadMoreProducts} disabled={catalogLoadingMore}>{catalogLoadingMore && <LoaderCircle className="animate-spin" />}{catalogLoadingMore ? "正在加载" : nextPageError ? "重试加载更多" : "加载更多商品"}</Button></div>}
              {!catalogLoading && !catalogError && !filtered.length && <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="grid min-h-80 place-items-center rounded-2xl border border-dashed bg-muted/30 p-8 text-center"><div><Pill className="mx-auto size-8 text-muted-foreground" /><h3 className="mt-4 text-lg font-semibold">没有符合条件的商品</h3><p className="mt-2 text-sm text-muted-foreground">{query.trim() ? <>没有找到“<span className="font-medium text-foreground">{query.trim()}</span>”，可以检查名称、品牌或 JAN 码。</> : "换品牌、分类或价格条件试试。"}</p><div className="mt-5 flex flex-wrap justify-center gap-2">{query.trim() && <Button variant="outline" onClick={() => { setQuery(""); document.getElementById("product-search")?.focus() }}>清除搜索</Button>}{activeFilters.length > 0 && <Button onClick={resetFilters}>清除全部筛选</Button>}</div></div></motion.div>}
            </div>
          </div>
        </section>
      </main>

      {selectedProducts.length > 0 && (
        <div className="catalog-actions fixed inset-x-3 bottom-[max(.75rem,env(safe-area-inset-bottom))] z-40 mx-auto flex max-w-md items-center justify-between gap-2 rounded-xl border bg-popover p-2 shadow-lg">
            <p role="status" className="pl-2 text-sm font-medium">已选 {selectedProducts.length} 件</p>
            <Button id="view-compare" className="min-h-11 px-3" onClick={() => setCompareOpen(true)}>查看清单<ChevronRight className="max-[360px]:hidden" /></Button>
        </div>
      )}

      <CompareDialog open={compareOpen} onOpenChange={setCompareOpen} selectedProducts={selectedProducts} commercialOffers={commercialOffers} onCommercial={openCommercialOffer} onRemove={toggleProduct} onLoadPrices={loadComparePrices} priceLoading={priceLoading} priceChecked={priceChecked} priceErrors={priceErrors} session={session} onClear={() => setSelected([])} />
      <ScannerDialog open={scanOpen} onOpenChange={setScanOpen} onFound={handleScannedProduct} session={session} isAdmin={isAdmin} />
      <LoginDialog open={authOpen} onOpenChange={handleAuthOpenChange} onSignedIn={handleSignedIn} priceIntent={Boolean(pendingPriceId)} />
    </div>
  )
}
