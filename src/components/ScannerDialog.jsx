import { GlassAction } from "@/components/ui/button"
import SaveNotice from "@/components/SaveNotice"
import { barcodeForms } from "@/lib/gtin.mjs"
import {
  Camera,
  Flashlight,
  ImagePlus,
  Keyboard,
  LoaderCircle,
  LogIn,
  Plus,
  ScanLine,
  Search,
  X,
} from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { GlassButton } from "@/components/liquid-glass/glass-button"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  fetchJancodeProductDraft,
  fetchRakutenProductDraft,
  fetchProductByBarcode,
  registerScannedProduct,
  friendlyApiError,
  getSession,
  mapProductRow,
  searchStores,
  adminUpsertPrice,
  submitProductSubmission,
  supabaseConfigured,
} from "@/lib/aprice-api.mjs"
import { cleanJanCode, products as demoProducts } from "@/lib/products.mjs"
import { appPath } from "@/lib/paths.mjs"
import { parseShelfPrice } from "@/lib/scan-price.mjs"
import { readScanPriceFirst, saveScanPriceFirst } from "@/lib/scan-preferences.mjs"
import { cameraErrorMessage, createBarcodeScanner, getBarcodeCrop, scanBarcodeImage } from "@/lib/barcode-scanner.mjs"
import "@/styles/scanner.css"

export default function ScannerDialog({ open, onOpenChange, onFound, session, isAdmin = false }) {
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
  const [notice, setNotice] = useState(null)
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
    frameRef.current?.()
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
      const loading = import("@/lib/admin-shelf-ocr.mjs")
        .then(({ createShelfPriceWorker }) => createShelfPriceWorker())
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
    saveBusyRef.current = true
    const epoch = scanEpochRef.current
    setSubmitting(true)
    try {
      const saved = await adminUpsertPrice({ product_id: product.id, store_id: scanStore.id, price_yen: Number(price), collected_at: product.collectedAt, source: "manual", note: "价签扫描" })
      if (!saved?.id || saved.product_id !== product.id || saved.store_id !== scanStore.id || saved.price_yen !== Number(price)) {
        throw new Error("数据库回执与输入不一致，请重试。")
      }
      if (!openRef.current || epoch !== scanEpochRef.current) return
      pendingProductRef.current = null
      setPendingProduct(null)
      setRecognizedPrice("")
      setNotice({ text: `价格已保存 · ¥${price}`, detail: product.name })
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
      setNotice(null)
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
    const collectedAt = new Date().toISOString()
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
          if (row) setNotice({ text: "商品已登记", detail: barcode })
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
        const observation = { ...product, collectedAt }
        pendingProductRef.current = observation
        setPendingProduct(observation)
        setStatus(priceResult.price ? "请确认商品、门店和含税价格。" : "未能确定含税价格，请手动填写后保存。")
        if (saveMode === "auto" && scanStore && priceResult.automatic) await saveScan(observation, priceResult.price)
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
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      })
      if (!openRef.current || epoch !== scanEpochRef.current || !videoRef.current) { stream.getTracks().forEach((track) => track.stop()); return }
      streamRef.current = stream
      videoRef.current.srcObject = stream
      await videoRef.current.play()
      if (!openRef.current || streamRef.current !== stream) return
      setScanning(true)
      const track = stream.getVideoTracks()[0]
      try {
        const caps = track?.getCapabilities?.()
        setTorchAvailable(Boolean(caps?.torch))
        if (caps?.focusMode?.includes("continuous")) {
          await track.applyConstraints({ advanced: [{ focusMode: "continuous" }] })
        }
      } catch { /* Some cameras advertise focus controls but reject changes. */ }
      if (!openRef.current || streamRef.current !== stream) return
      setStatus("正在加载条码识别…")
      const detector = await createBarcodeScanner({ live: true })
      if (!openRef.current || streamRef.current !== stream) return
      if (enableOcr) void prepareOcr().catch(() => {})
      const snapshot = document.createElement("canvas")
      let lastBarcode = ""
      const video = videoRef.current
      const ctx = snapshot.getContext("2d", { willReadFrequently: true })
      let lastDetection = -Infinity
      const started = performance.now()
      const schedule = () => {
        if (!openRef.current || streamRef.current !== stream) return
        if (video.requestVideoFrameCallback) {
          const id = video.requestVideoFrameCallback(scan)
          frameRef.current = () => video.cancelVideoFrameCallback(id)
        } else {
          const id = requestAnimationFrame(scan)
          frameRef.current = () => cancelAnimationFrame(id)
        }
      }
      setStatus("正在寻找条码，请将条码放入取景框。")
      const scan = async (now) => {
        if (!openRef.current || streamRef.current !== stream) return
        const interval = now - started < 2000 ? 85 : 150
        if (scanBusyRef.current || saveBusyRef.current || pendingProductRef.current || now - lastDetection < interval) {
          schedule()
          return
        }
        lastDetection = now
        try {
          if (!video.videoWidth || !video.videoHeight) {
            schedule()
            return
          }
          const crop = !enableOcr && stageRef.current && viewfinderRef.current && getBarcodeCrop(video.videoWidth, video.videoHeight,
            stageRef.current.getBoundingClientRect(), viewfinderRef.current.getBoundingClientRect())
          const width = crop?.width ?? video.videoWidth
          const height = crop?.height ?? video.videoHeight
          if (snapshot.width !== width) snapshot.width = width
          if (snapshot.height !== height) snapshot.height = height
          if (crop) ctx.drawImage(video, crop.x, crop.y, width, height, 0, 0, width, height)
          else ctx.drawImage(video, 0, 0)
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
        schedule()
      }
      // play() can resolve after the first frame has already been presented.
      if (video.requestVideoFrameCallback) void scan(performance.now())
      else schedule()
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
      if (openRef.current && epoch === scanEpochRef.current) setStatus(friendlyApiError(error) || "图片识别失败，请重试。")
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
        <SaveNotice notice={notice} />
        <DialogHeader className="scanner-header">
          <DialogClose asChild><GlassAction type="button" className="scanner-close" aria-label="关闭扫码"><X /></GlassAction></DialogClose>
          <DialogTitle className="text-lg font-medium">{draft ? "补录商品" : missingCode ? "查询结果" : manualOpen ? "手动输入" : "扫一扫"}</DialogTitle>
          {isAdmin && !draft && !missingCode && !manualOpen && !lookingUp && !submitting && !readingImage && !pendingProduct
            ? <a href={appPath("/admin/#shelf")} className="inline-flex min-h-11 items-center whitespace-nowrap text-sm font-semibold text-primary">连续录价</a>
            : <span className="w-11" aria-hidden="true" />}
          <DialogDescription className="sr-only">扫描商品条形码，或从相册选择图片识别商品。管理员还可扫描价签入库。</DialogDescription>
        </DialogHeader>
        {session && !enableOcr && !draft && !missingCode && <label className="scanner-preference"><input type="checkbox" checked={priceFirst} onChange={(event) => { setPriceFirst(event.target.checked); saveScanPriceFirst(event.target.checked) }} /><span>扫码后优先输入价格</span></label>}
        {!manualOpen && !missingCode && !draft && isAdmin && <label className="scanner-mode">扫描方式<select aria-label="扫描方式" value={scanMode} disabled={cameraStarting || lookingUp || submitting || readingImage || Boolean(pendingProduct)} onChange={(event) => {
          if (scanning) stopCamera()
          setScanMode(event.target.value)
          setRecognizedPrice("")
          setStatus(event.target.value === "shelf" ? "选好门店后，点击启动相机。" : "")
          if (scanning && event.target.value === "barcode") requestAnimationFrame(() => { if (openRef.current) void startCameraRef.current?.() })
        }}><option value="barcode">条形码直接扫码</option><option value="shelf">价签扫描入库</option></select></label>}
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
          {cameraAvailable && !scanning && !cameraStarting && !lookingUp && !readingImage && <GlassAction type="button" className="scanner-start" onClick={startCamera} disabled={submitting}><Camera className="size-8" /><span>启动相机</span></GlassAction>}
          {(cameraStarting || readingImage || lookingUp) && <div className="scanner-progress"><LoaderCircle className="size-7 animate-spin" /><span>{cameraStarting ? "正在启动相机" : readingImage ? "正在识别图片" : "正在查询商品"}</span></div>}
          {cameraAvailable && <p className="scanner-hint">{enableOcr ? "对准价签条码，同时拍入上方价格" : "将商品条形码放入框内，即可自动扫描"}</p>}
        </div>}
        {status && <p className="scanner-status" role="status" aria-live="polite">{status}</p>}
        {!manualOpen && !missingCode && !draft && <div className="scanner-actions">
          <GlassAction type="button" className={cameraAvailable ? undefined : "bg-primary text-primary-foreground"} onClick={() => { stopCamera(); setStatus(""); setManualOpen(true) }} disabled={lookingUp || submitting || readingImage}><Keyboard /><span>手动输入</span></GlassAction>
          {scanning && <GlassAction type="button" onClick={stopCamera} aria-label="暂停扫描" disabled={lookingUp || submitting || readingImage}><ScanLine /><span>暂停</span></GlassAction>}
          {torchAvailable && <GlassAction type="button" onClick={toggleTorch} aria-label={torchOn ? "关闭手电筒" : "开启手电筒"} aria-pressed={torchOn}><Flashlight /><span>{torchOn ? "关闭补光" : "补光"}</span></GlassAction>}
          <GlassAction type="button" onClick={() => { stopCamera(); imageInputRef.current?.click() }} disabled={lookingUp || submitting || readingImage}><ImagePlus /><span>相册</span></GlassAction>
        </div>}
        <input ref={imageInputRef} type="file" accept="image/*" className="hidden" aria-label="选择条码图片" onChange={selectImage} disabled={lookingUp || submitting || readingImage} />
        {manualOpen && !missingCode && !draft && <form className="scanner-panel" onSubmit={(event) => { event.preventDefault(); lookup(manualCode) }}>
          <label htmlFor="manual-jan" className="block text-lg font-medium">输入商品条码</label>
          <p id="manual-jan-help" className="mt-2 text-sm text-muted-foreground">输入包装条码下方的 8 位或 12–14 位数字。</p>
          <div className="relative mt-5"><Input ref={manualInputRef} id="manual-jan" className="pr-12 text-base" value={manualCode} onChange={(event) => { setManualCode(event.target.value); setManualError("") }} inputMode="numeric" autoComplete="off" enterKeyHint="search" aria-invalid={Boolean(manualError)} aria-describedby={`manual-jan-help${manualError ? " manual-jan-error" : ""}`} placeholder="例如 4901234567894" disabled={lookingUp || submitting || readingImage} />
            {manualCode && <GlassAction type="button" className="scanner-clear" aria-label="清空条码" disabled={lookingUp || submitting || readingImage} onClick={() => { setManualCode(""); setManualError(""); manualInputRef.current?.focus() }}><X className="size-5" /></GlassAction>}
          </div>
          {manualError && <p id="manual-jan-error" className="mt-2 text-sm text-amber-300" role="alert">{manualError}</p>}
          <GlassButton type="submit" material="tinted" size="lg" pull={false} className="mt-4 w-full bg-primary text-primary-foreground" disabled={lookingUp || submitting || readingImage}>{lookingUp && <LoaderCircle className="animate-spin" />}{lookingUp ? "查询中" : "查询商品"}</GlassButton>
          <Button type="button" variant="ghost" className="mt-3 w-full" disabled={lookingUp || submitting || readingImage} onClick={returnToCamera}><ScanLine />返回扫码</Button>
        </form>}
        {missingCode && !draft && <div ref={missingResultRef} tabIndex={-1} className="scanner-panel scanner-result outline-none">
          <Search className="mb-5 size-9 text-muted-foreground" />
          <h3 className="text-xl font-semibold">暂未收录此商品</h3>
          <p className="mt-2 text-sm text-muted-foreground">已识别条码：{missingCode}</p>
          <p className="mt-3 text-sm leading-relaxed text-muted-foreground">重新扫描，或试试商品名称、品牌。</p>
          <div className="scanner-result-actions"><GlassButton type="button" material="tinted" size="lg" pull={false} className="w-full bg-primary text-primary-foreground" onClick={returnToCamera} disabled={lookingUp}><ScanLine />重新扫描</GlassButton>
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
