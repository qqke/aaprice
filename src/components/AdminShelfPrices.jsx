import { createLivePriceQueue, needsLivePrice } from "@/lib/shelf-live-queue.mjs"
import { openCaptureDraft } from "@/lib/capture-draft.mjs"
import { createLiveBurst, packBurst, readBurst, readSnapshot, sharpness } from "@/lib/live-price.mjs"
import { logDiagnostic } from "@/lib/logger.mjs"
import SaveNotice from "@/components/SaveNotice"
import { Fragment, useLayoutEffect, useEffect, useMemo, useRef, useState } from "react"
import { Camera, Image, Store, Plus, Save, ScanLine, LocateFixed } from "lucide-react"
import { Button } from "@/components/ui/button"
import { GlassButton } from "@/components/liquid-glass/glass-button"
import { Input } from "@/components/ui/input"
import ShelfStream from "@/components/ShelfStream"
import ShelfSaveReceipt from "@/components/ShelfSaveReceipt"
import { adminUpsertPrice, fetchProductByBarcode, fetchShelfProducts, fetchStoresByIds, findAdminPriceSnapshot, friendlyApiError, searchStores } from "@/lib/aprice-api.mjs"
import useStoreSearch from "@/components/useStoreSearch"
import { tokyoDay } from "@/lib/tokyo-day.mjs"
import { isOnlineStore } from "@/lib/products.mjs"
import { readLocation, requestLocation } from "@/lib/location.mjs"
import { loadScanImage } from "@/lib/barcode-scanner.mjs"
import { mergeShelfEntries, quoteKey, readyShelfRows, readShelfDraft, saveShelfChunks, shelfPageSize, storeShelfDraft, validNewShelfBarcode } from "@/lib/shelf-throughput.mjs"
import { createShelfReader, makeShelfPriceImage, parseShelfList, productCode, recentShelfStore, shelfBatchState, validShelfPrice } from "@/lib/admin-shelf-scan.mjs"

function newRow(store, code = "", price = "") {
  return { id: crypto.randomUUID(), stableWriteId: true, store, code, price, product: null, member: false,
    priceEdited: Boolean(price), attempted: false, error: "", lookupMessage: "", collectedAt: new Date().toISOString() }
}

function ReviewPrice({ row, count, confirm, skip, live = false }) {
  const [value, setValue] = useState(String(row.price || ""))
  const [member, setMember] = useState(Boolean(row.member))
  const [url, setUrl] = useState("")
  useEffect(() => {
    if (!row.preview) return
    const src = URL.createObjectURL(row.preview)
    setUrl(src)
    return () => URL.revokeObjectURL(src)
  }, [row.preview])
  return <div className="space-y-3 rounded-2xl border bg-muted/40 p-3">
    <div className="flex items-center justify-between"><strong>{live ? "核对含税价" : `待复核 ${count} 件`}</strong>
      {count > 1 && <Button variant="ghost" onClick={skip}>下一件</Button>}</div>
    <p className="text-sm">{row.store.name} · {row.code} · {row.product?.name}</p>
    {url && <img src={url} alt="待复核价签" className="max-h-[38dvh] w-full rounded-xl object-contain" />}
    {url && <p className="text-xs text-muted-foreground">请对照图片确认含税价。</p>}
    <p className="text-sm">{row.priceMessage}{row.previous && " · 上次 ¥" + row.previous}</p>
    <fieldset className="grid grid-cols-2 gap-2">
      <legend className="sr-only">价格类型</legend>
      {[false, true].map(isMember =>
        <label key={String(isMember)} className={`flex min-h-11 items-center justify-center gap-2 rounded-xl border text-sm ${member === isMember ? "border-primary bg-background font-semibold" : ""}`}>
          <input type="radio" name="review-price-type" checked={member === isMember} onChange={() => setMember(isMember)} />
          {isMember ? "会员价" : "普通价"}
        </label>)}
    </fieldset>
    <div className="flex flex-wrap gap-2">{row.candidates?.map(price =>
      <Button key={price} className="min-h-11 grow" variant="outline" onClick={() => confirm(price, member)}>
        确认 ¥{Number(price).toLocaleString("ja-JP")}
      </Button>)}</div>
    <div className="flex gap-2">
      <Input inputMode="numeric" enterKeyHint="next" placeholder="含税价" aria-label="复核含税价" value={value}
        onChange={e => setValue(e.target.value.normalize("NFKC").trim())}
        onKeyDown={e => { if (e.key === "Enter" && validShelfPrice(value)) { e.preventDefault(); confirm(value, member) } }} />
      <Button disabled={!validShelfPrice(value)} onClick={() => confirm(value, member)}>确认并继续</Button>
    </div>
  </div>
}

export default function AdminShelfPrices({ userId, loadedStores, visible, onSaved }) {
  const manualStore = useRef(false)
  const [storeId, setStoreId] = useState(() => recentShelfStore(userId))
  const [rememberedStore, setRememberedStore] = useState(null)
  const storeSelect = useRef(null)
  const locationAttempt = useRef(0)
  const [location, setLocation] = useState(readLocation)
  const [locating, setLocating] = useState(false)
  const [waitingForStore, setWaitingForStore] = useState(false)
  const [cameraStatus, setCameraStatus] = useState("")
  const [query, setQuery] = useState("")
  const [backupStores, setBackupStores] = useState([])
  const [storeStatus, setStoreStatus] = useState("")
  const [draft] = useState(() => {
    try { return { rows: readShelfDraft(userId), warning: "" } }
    catch (error) {
      logDiagnostic("shelf-draft", "error", "restore_failed", { error })
      return { rows: [], warning: "读取草稿失败，原草稿已保留。当前录入无法自动暂存，请在关闭页面前保存报价。" }
    }
  })
  const disk = useRef(null)
  const durable = useRef(false)
  const [restoring, setRestoring] = useState(true)
  useEffect(() => {
    let cancelled = false
    openCaptureDraft(userId).then(db => {
      if (cancelled) return db.close()
      if (db.rows.length && draft.rows.length) {
        db.close()
        setDiskError("检测到两份草稿。当前显示本标签页的备用记录，另一份仍保留在本机。请核对后保存，避免重复录入。")
        return
      }
      disk.current = db
      durable.current = true
      if (db.rows.length) {
        rows.current = db.rows.map(row => row.live && !row.price && !row.priceMessage
          ? { ...row, priceMessage: "上次识别中断，请核对或补拍。" } : row)
        setQueue(rows.current)
        setStatus("已恢复 " + db.rows.length + " 条草稿")
      } else if (rows.current.length) saveLocal()
    }).catch(() => {
      if (!cancelled) setDiskError("长期暂存不可用，请在本页完成保存。")
    }).finally(() => { if (!cancelled) setRestoring(false) })
    return () => { cancelled = true; disk.current?.close(); disk.current = null }
  }, [userId])
  const [diskError, setDiskError] = useState("")
  function saveLocal() {
    const snapshot = rows.current
    disk.current?.save(snapshot).then(() => {
      if (snapshot !== rows.current) return
      durable.current = true
      if (!draft.warning) storeShelfDraft(userId, [])
    }).catch(() => {
      durable.current = false
      persistDraft()
      if (active.current) setDiskError("本机存储失败，请勿刷新，联网后及时保存。")
    })
  }
  const [queue, setQueue] = useState(draft.rows)
  const rows = useRef(queue)
  const [page, setPage] = useState(0)
  const [draftWarning, setDraftWarning] = useState(draft.warning)
  const index = useRef(null)
  const draftTimer = useRef()
  const sheetInput = useRef(null)
  const [busy, setBusy] = useState("")
  const [status, setStatus] = useState("")
  const [notice, setNotice] = useState(null)
  const [receipt, setReceipt] = useState(null)
  const [streaming, setStreaming] = useState(false)
  const [paste, setPaste] = useState("")
  const active = useRef(true)
  const workerRef = useRef(null)
  const cameraInput = useRef(null)
  const galleryInput = useRef(null)
  const photoTarget = useRef({})
  const working = useRef(false)
  const [recentIds, setRecentIds] = useState([])
  const [checking, setChecking] = useState({})
  const burst = useRef(null)
  const observations = useRef(new WeakMap())
  const layouts = useRef(new Map())
  const [cursor, setCursor] = useState(0)
  const [liveJobs] = useState(() => createLivePriceQueue())
  useEffect(() => {
    if (!visible) {
      locationAttempt.current++
      setLocating(false)
      burst.current?.finish()
      setStreaming(false)
      setWaitingForStore(false)
    }
  }, [visible])

  function persistDraft() {
    clearTimeout(draftTimer.current)
    draftTimer.current = undefined
    if (draft.warning || durable.current) return
    try {
      storeShelfDraft(userId, rows.current)
      if (active.current) setDraftWarning("")
    } catch (error) {
      logDiagnostic("shelf-draft", "warn", "persist_failed", { rows: rows.current.length, error })
      if (active.current) setDraftWarning("浏览器无法保存本页草稿，请保持页面打开直到保存完成。")
    }
  }
  useEffect(() => {
    window.addEventListener("pagehide", persistDraft)
    return () => {
      window.removeEventListener("pagehide", persistDraft)
      if (draftTimer.current) persistDraft()
    }
  }, [userId])

  function changeRows(transform, identityChanged = true) {
    if (!active.current) return
    rows.current = transform(rows.current)
    saveLocal()
    setQueue(rows.current)
    if (identityChanged) index.current = null
    if (!durable.current && !draftTimer.current) draftTimer.current = setTimeout(persistDraft, 1000)
  }
  function positionOf(key) {
    if (!index.current) {
      index.current = new Map()
      rows.current.forEach((row, i) => {
        const id = quoteKey(row)
        if (id && !index.current.has(id)) index.current.set(id, i)
      })
    }
    return index.current.get(key)
  }
  function appendScan(row) {
    const key = quoteKey(row)
    if (key && positionOf(key) !== undefined) return false
    if (key) index.current.set(key, rows.current.length)
    setPage(Math.floor(rows.current.length / shelfPageSize))
    changeRows(items => [...items, row], false)
    return true
  }
  function updateRow(id, changes) {
    changeRows((items) => items.map((row) => row.id === id ? { ...row, ...changes } : row), "code" in changes || "member" in changes)
  }

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      burst.current?.finish()
      workerRef.current?.then((worker) => worker.terminate()).catch(() => {})
      workerRef.current = null
    }
  }, [])

  useEffect(() => {
    let current = true
    const recent = recentShelfStore(userId)
    if (recent) {
      fetchStoresByIds([recent]).then(([store]) => {
        if (!current || manualStore.current) return
        if (store && !isOnlineStore(store)) setRememberedStore(selected => selected || store)
        else setStoreId((selected) => selected === recent ? "" : selected)
      }).catch((error) => { if (current) setStoreStatus(friendlyApiError(error)) })
    }
    return () => { current = false }
  }, [userId])

  const storeSearch = useStoreSearch(query, { enabled: visible, location, physicalOnly: true })
  useEffect(() => {
    if (!storeSearch.error || loadedStores.length || backupStores.length) return
    let active = true
    searchStores("", 500).then((result) => {
      if (active) setBackupStores(result)
    }).catch(() => {})
    return () => { active = false }
  }, [storeSearch.error, loadedStores.length, backupStores.length])

  const cachedMatches = useMemo(() => {
    if (!storeSearch.error) return []
    const term = query.trim().normalize("NFKC").toLowerCase()
    return (loadedStores.length ? loadedStores : backupStores).filter(store => !isOnlineStore(store) && [store.name, store.chain_name, store.pref, store.city, store.address]
      .some(value => String(value || "").normalize("NFKC").toLowerCase().includes(term))).slice(0, 100)
  }, [storeSearch.error, loadedStores, backupStores, query])
  const stores = storeSearch.error ? cachedMatches : storeSearch.rows
  useEffect(() => {
    const nearest = stores[0]
    if (!storeSearch.error && !query && location && !manualStore.current && nearest?.lat != null && nearest.lng != null) {
      setStoreId(nearest.id)
      setRememberedStore(nearest)
    }
  }, [query, location, stores, storeSearch.error])

  async function locateStore() {
    const attempt = ++locationAttempt.current
    manualStore.current = true
    setStoreId("")
    setLocating(true)
    setStoreStatus("")
    try {
      const coords = await requestLocation()
      if (!active.current || attempt !== locationAttempt.current) return
      manualStore.current = false
      setQuery("")
      setLocation(coords)
    } catch (error) {
      if (active.current && attempt === locationAttempt.current) setStoreStatus(friendlyApiError(error))
    } finally {
      if (active.current && attempt === locationAttempt.current) setLocating(false)
    }
  }

  const selectedStore = stores.find(({ id }) => id === storeId)
    || (rememberedStore?.id === storeId ? rememberedStore : null)
  const storeOptions = selectedStore && !stores.some(({ id }) => id === storeId) ? [selectedStore, ...stores] : stores

  function startStream() {
    observations.current = new WeakMap()
    void getWorker().catch(() => {})
    locationAttempt.current++
    setLocating(false)
    manualStore.current = true
    setChecking({})
    setRecentIds([])
    burst.current?.finish()
    setCameraStatus("")
    setWaitingForStore(false)
    setStreaming(true)
  }

  useEffect(() => {
    if (visible && waitingForStore && selectedStore && !busy) startStream()
  }, [visible, waitingForStore, selectedStore, busy])

  function requestScan() {
    if (selectedStore) startStream()
    else {
      setCameraStatus("")
      setWaitingForStore(true)
      storeSelect.current?.focus()
    }
  }

  async function identify(id, raw) {
    const code = productCode(raw)
    if (!code) return
    let product, message = ""
    try {
      product = await fetchProductByBarcode(code)
      if (!product) message = validNewShelfBarcode(code) ? "新商品，保存报价时将登记条码，资料可稍后补全。" : "新商品条码校验失败，请核对包装上的完整条码。"
    } catch (error) { message = friendlyApiError(error) }
    changeRows((items) => items.map((r) => r.id === id && !r.attempted && productCode(r.code) === code
      ? { ...r, product, lookupMessage: message } : r), false)
  }

  function getWorker() {
    if (!workerRef.current) {
      const loading = import("@/lib/admin-shelf-ocr.mjs").then(({ createShelfPriceWorker }) => createShelfPriceWorker())
      workerRef.current = loading
      loading.catch(() => { if (workerRef.current === loading) workerRef.current = null })
    }
    return workerRef.current
  }

  async function readPrice(canvas, priceOnly, barcode, evidence, preferred) {
    const loading = getWorker()
    const worker = await loading
    const { recognizeShelfPrice } = await import("@/lib/admin-shelf-ocr.mjs")
    let timer
    try {
      return await Promise.race([
        recognizeShelfPrice(worker, canvas, { priceOnly, barcode, evidence, preferred }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("OCR recognition timed out")), 15_000)
        }),
      ])
    } catch (error) {
      if (workerRef.current === loading) {
        workerRef.current = null
        void worker.terminate().catch(() => {})
      }
      logDiagnostic("shelf-live", "error", "ocr_failed", { error })
      throw error
    } finally { clearTimeout(timer) }
  }

  async function fillPrice(id, canvas, priceOnly = false, barcode) {
    const original = priceOnly ? rows.current.find(row => row.id === id) : null
    try {
      const price = await readPrice(canvas, priceOnly, barcode)
      changeRows(items => items.map(row => {
        if (row.id !== id) return row
        const requestedRetake = original && original.price === row.price && original.priceRevision === row.priceRevision
        if (row.attempted || (row.priceEdited && !requestedRetake)) return row
        return { ...row, ...(price && { preview: undefined }), price: price || row.price, priceMessage: price ? "" : "未能确认含税价，请手填或补拍。" }
      }), false)
      return { retry: !price, message: price ? "请核对本行含税价格，可直接修改。" : "未能确认含税价，可以靠近补拍。" }
    } catch {
      changeRows(items => items.map(row => row.id === id && !row.priceEdited && !row.attempted
        ? { ...row, priceMessage: "OCR 暂不可用，请手填价格。" } : row), false)
      return { retry: false, message: "OCR 暂不可用，请在价格列手填。" }
    } finally { canvas.width = canvas.height = 0 }
  }

  function captureLive(code, image, barcode, frameTime) {
    if (burst.current && !burst.current.closed && burst.current.row.code === code && tokyoDay(burst.current.row.collectedAt) === tokyoDay(Date.now())) {
      const feedback = sampleLive(code, image, barcode, frameTime)
      return { accepted: true, message: feedback?.message || "请保持平稳" }
    }
    const next = { ...newRow(selectedStore, code), live: true }
    const key = quoteKey(next)
    const existing = key && rows.current[positionOf(key)]
    function remember(id) {
      setRecentIds(ids => ids[0] === id ? ids : [id, ...ids.filter(other => other !== id)].slice(0, 10))
    }
    if (existing) {
      remember(existing.id)
      if (liveJobs.pending(existing.id)) {
        // Stay eligible for a retry if the earlier job misses while this JAN is still in view.
        return { accepted: true, message: "正在核对此条码的含税价…" }
      }
      if (!needsLivePrice(existing) || existing.candidates?.length > 1) {
        return { accepted: true, duplicate: true, message: existing.price ? "已保留原价，继续扫下一件" : "请点条码核对含税价" }
      }
    }
    if (liveJobs.full) return { accepted: false, message: "正在识别前几张，请将当前价签留在框内。" }
    if (rows.current.reduce((bytes, item) => bytes + (item.preview?.size || 0), 0) >= 32 * 1024 * 1024)
      return { accepted: false, message: "暂存图片已满，请停扫复核后继续。" }
    const retry = existing
    const row = retry || next
    const sessionReads = observations.current
    const prior = sessionReads.get(retry?.candidates)
    if (retry) updateRow(row.id, { live: true, priceMessage: "" })
    else {
      appendScan(row)
      remember(row.id)
    }
    burst.current?.finish()
    const capture = createLiveBurst()
    capture.row = row
    burst.current = capture
    const { frames, ready } = capture
    try { sampleLive(code, image, barcode, frameTime) } catch { capture.finish() }
    const direct = liveJobs.streamWhenFree(capture)
    setBusy("scan")
    const matches = item => needsLivePrice(item, row)
    const eligible = () => active.current && matches(rows.current[positionOf(key)])
    // The active job owns its canvases until OCR finishes. Compress only
    // the review photo in parallel, never decode it back for this job.
    let settled = false
    const prepared = ready.then(async () => {
      if (!active.current || !frames.length || settled) return
      let preview
      if (await direct) {
        const best = frames.reduce((a,b) => a.score >= b.score ? a : b)
        preview = await new Promise(resolve => best.image.toBlob(resolve, "image/jpeg", .91))
      } else {
        await packBurst(frames)
        preview = frames[0].blob
      }
      if (settled || !active.current) return
      if (preview) changeRows(items => items.map(item => matches(item) ? { ...item, preview } : item), false)
      else setDiskError("价签图片暂存失败，请及时核对。")
    }).catch(() => { if (active.current && !settled) setDiskError("价签图片暂存失败，请及时核对。") })
    void liveJobs.run(row.id, async enqueue => {
      const immediate = await direct
      if (!immediate) await prepared
      if (!eligible()) return
      const key = historyKey(row)
      let previous
      try { previous = Number(localStorage.getItem(key)) || undefined } catch {}
      let preferred = layouts.current.get(row.store.id)
      const readFrame = frame => enqueue(async () => {
        if (!eligible()) return { price: "" }
        const evidence = {}
        const price = await readSnapshot(frame, image => readPrice(image, false, frame.barcode, evidence, preferred))
        if (evidence.layout) {
          preferred = evidence.layout
          if (eligible() && validShelfPrice(price)) setChecking(values => ({ ...values, [row.id]: price }))
        }
        return { price, layout: evidence.layout, alternatives: evidence.alternatives }
      })
      const result = await readBurst(immediate ? capture.stream() : frames, readFrame, previous, prior)
      capture.finish()
      if (!active.current) return
      const { readings, ...decision } = result
      if (retry?.candidates?.length) {
        decision.candidates = [...new Set([...retry.candidates, ...decision.candidates])]
        if (decision.candidates.length > 1) {
          decision.price = ""
          decision.priceMessage = "补拍与上次读数不一致，请确认含税价"
        }
      }
      if (!decision.price && decision.candidates.length === 1) {
        const pair = readings.find(r => r.layout === "paired" && r.price === decision.candidates[0])
        if (pair || prior) sessionReads.set(decision.candidates, pair || prior)
      }
      if (decision.price) settled = true
      else await prepared
      const layout = readings.find(r => r.layout)?.layout
      if (decision.price && layout) layouts.current.set(row.store.id, layout)
      changeRows(items => items.map(item => matches(item)
        ? { ...item, ...decision, preview: decision.price ? undefined : item.preview } : item), false)
    }).catch(() => {
      if (active.current) changeRows(items => items.map(item => matches(item) ? { ...item, priceMessage: "读取失败，请补拍或手填。" } : item), false)
    }).finally(() => {
      capture.finish()
      if (burst.current === capture) burst.current = null
      if (active.current) setChecking(values => {
        if (!(row.id in values)) return values
        const { [row.id]: done, ...rest } = values
        return rest
      })
      for (const frame of frames) {
        if (frame.image) frame.image.width = frame.image.height = 0
        frame.blob = null
      }
      if (active.current && !liveJobs.count) setBusy("")
    })
    return { accepted: true, added: !retry, message: retry ? "正在补拍原记录，请稳住…" : "正在拍价签，请稳住片刻…" }
  }

  function sampleLive(code, image, barcode, frameTime) {
    const capture = burst.current
    if (!capture || capture.closed) return { done: true, message: "已拍下，继续扫下一件" }
    if (tokyoDay(capture.row.collectedAt) !== tokyoDay(Date.now()) || capture.row.code !== code || capture.row.store.id !== selectedStore?.id) return
    if (capture.frames.some(frame => frame.time === frameTime)) return
    const copy = makeShelfPriceImage(image, barcode)
    capture.add({ time: frameTime, image: copy, barcode, score: sharpness(copy, barcode) })
    if (capture.closed) {
      return { done: true, message: "已拍下，继续扫下一件" }
    }
    return { message: "已采集 " + capture.frames.length + " 帧，请稳住…" }
  }

  function historyKey(row) {
    return ["shelf:last", userId, row.store.id, productCode(row.code), Number(row.member)].join(":")
  }

  function openPhoto(input, id = "", mode = "both") {
    photoTarget.current = { id, mode }
    input.current.click()
    if (mode !== "code") void getWorker().catch(() => {})
  }

  async function scanPhoto(event) {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file || !selectedStore || working.current) return
    const { id, mode = "both" } = photoTarget.current
    working.current = true
    setBusy("scan")
    setStatus("正在识别价签…")
    let image
    try {
      image = await loadScanImage(file)
      if (!active.current) return
      if (mode === "price") {
        setStatus((await fillPrice(id, makeShelfPriceImage(image), true)).message)
        return
      }
      const read = await createShelfReader()
      if (mode === "code") {
        const result = await read(image)
        if (!active.current) return
        if (result.code) {
          updateRow(id, { code: result.code, product: null, lookupMessage: "", candidates: [], priceMessage: "", preview: undefined })
          await identify(id, result.code)
        }
        setStatus(result.message || "已更新该行条码。")
        return
      }
      const { readShelfPhoto } = await import("@/lib/shelf-photo.mjs")
      const added = []
      const { entries, ocrFailed, unreadRegions } = await readShelfPhoto(image, read, getWorker, (index, total) => {
        if (active.current) setStatus(`正在识别第 ${index} / ${total} 个价签区域…`)
      }, ({ code, price, candidates }) => {
        if (!active.current) return
        const row = newRow(selectedStore, code, price)
        row.priceEdited = false
        if (candidates?.length > 1) {
          row.candidates = candidates
          row.priceMessage = "价签上有多个含税价，请核对价格和会员条件"
        }
        if (appendScan(row)) {
          added.push(row)
          if (code) void identify(row.id, code)
        }
      })
      if (!active.current) return
      let message = entries.length ? `照片已新增 ${added.length} 行。` : "未能确认条码或含税价，请裁剪到一张清晰价签后重试。"
      if (added.length < entries.length) message += ` 已跳过 ${entries.length - added.length} 行重复条码。`
      if (added.some(row => !row.code || !row.price)) message += " 请补全缺少的条码或含税价。"
      if (entries.length && unreadRegions) message += ` 另有 ${unreadRegions} 个疑似价签区域未读清，请核对原图。`
      if (ocrFailed) message += " OCR 暂不可用，可重试或手填。"
      setStatus(message)
    } catch (error) { if (active.current) setStatus(friendlyApiError(error)) }
    finally {
      if (image) image.width = image.height = 0
      working.current = false
      if (active.current) setBusy("")
    }
  }

  function importList(text, keepInvalid = false) {
    try {
      const entries = parseShelfList(text, { keepInvalid })
      if (!entries.length) throw new Error("清单中没有商品。")
      changeRows(items => mergeShelfEntries(items, entries, selectedStore, newRow))
      setPage(0)
      setPaste("")
      setStatus("已读入 " + entries.length + " 行，去重后列表共 " + rows.current.length + " 条。")
    } catch (error) { setStatus(friendlyApiError(error)) }
  }

  async function importFile(event) {
    const file = event.target.files[0]
    event.target.value = ""
    if (!file || working.current || !selectedStore) return
    working.current = true
    setBusy("import")
    try {
      const text = await file.text()
      if (active.current) importList(text, true)
    } catch (error) { setStatus(friendlyApiError(error)) }
    finally { working.current = false; if (active.current) setBusy("") }
  }

  const batch = useMemo(() => shelfBatchState(queue, busy, streaming), [queue, busy, streaming])
  const partial = useMemo(() => batch.line ? readyShelfRows(queue) : [], [batch.line, queue])
  const lastPage = Math.max(0, Math.ceil(queue.length / shelfPageSize) - 1)
  const currentPage = Math.min(page, lastPage)
  const first = currentPage * shelfPageSize

  const [focusTarget, setFocusTarget] = useState(null)
  function focusRow(index, field) {
    const row = rows.current[index]
    if (!row) return
    setPage(Math.floor(index / shelfPageSize))
    setFocusTarget({ id: row.id, field })
  }
  useLayoutEffect(() => {
    if (!focusTarget) return
    const container = document.getElementById("shelf-row-" + focusTarget.id)
    const input = container?.querySelector(`[data-field="${focusTarget.field}"]:not(:disabled)`)
    const target = input || container
    target?.focus({ preventScroll: true })
    target?.scrollIntoView({ block: "center" })
    setFocusTarget(null)
  }, [focusTarget])

  const [deferredSave, setDeferredSave] = useState(null)
  useEffect(() => {
    if (!deferredSave) return
    if (deferredSave.snapshot !== queue) {
      setDeferredSave(null)
      setStatus("清单已更改，请重新确认保存。")
      return
    }
    if (!visible || busy || streaming) return
    function resume() {
      if (!navigator.onLine || rows.current !== deferredSave.snapshot) return
      setDeferredSave(null)
      void saveQueue(deferredSave.validOnly)
    }
    window.addEventListener("online", resume)
    resume()
    return () => window.removeEventListener("online", resume)
  }, [deferredSave, queue, visible, busy, streaming])

  async function saveQueue(validOnly = false) {
    if (working.current || liveJobs.count || streaming || busy) return
    const source = validOnly ? readyShelfRows(rows.current) : rows.current
    if (shelfBatchState(source, busy, streaming).phase !== "ready") return
    if (!navigator.onLine) {
      setDeferredSave({ snapshot: rows.current, validOnly })
      setStatus("离线中。保持本页打开，恢复网络后将保存已确认的清单。")
      return
    }
    setDeferredSave(null)
    working.current = true
    setBusy("save")
    setStatus("正在匹配商品并保存报价…")
    const started = performance.now()
    const confirmed = []
    let savedCount = 0
    let problem = ""
    let lastStore
    try {
      await saveShelfChunks(source, {
        lookup: fetchShelfProducts, write: adminUpsertPrice, previous: findAdminPriceSnapshot,
        active: () => active.current, describeError: friendlyApiError,
        checkpoint(updates) {
          changeRows(items => items.map(row => updates.has(row.id) ? { ...row, ...updates.get(row.id) } : row), false)
          persistDraft()
        },
        complete({ successes, errors, saved, chunk, processed, total }) {
          if (!active.current) return
          changeRows(items => items.filter(row => !successes.has(row.id)).map(row =>
            errors.has(row.id) ? { ...row, error: errors.get(row.id) } : row))
          savedCount = saved
          for (const row of chunk) {
            const quoteId = successes.get(row.id)
            if (!quoteId) continue
            try { localStorage.setItem(historyKey(row), String(row.price)) } catch {}
            lastStore = row.store.id
            confirmed.push({ quoteId, code: productCode(row.code), price: Number(row.price), storeName: row.store.name, member: row.member })
          }
          const rate = Math.round(saved * 60000 / Math.max(1, performance.now() - started))
          setStatus("已处理 " + processed + " / " + total + "，成功 " + saved + " 条 · 写入 " + rate + " 条/分钟")
        },
      })
    } catch (error) { problem = friendlyApiError(error) }
    finally {
      working.current = false
      if (active.current) {
        persistDraft()
        if (lastStore) recentShelfStore(userId, lastStore)
        setPage(0)
        setBusy("")
        const firstError = rows.current.find(row => row.error)
        setStatus("已保存 " + savedCount + " 条。" + (problem ? " " + problem : "")
          + (rows.current.length ? " 剩余 " + rows.current.length + " 条已保留，可编辑后重试。" : "")
          + (firstError ? " 条码 " + (firstError.code || "未填写") + "：" + firstError.error : ""))
        if (confirmed.length) {
          setNotice({ text: `已保存 ${confirmed.length} 条价格`, detail: rows.current.length ? `剩余 ${rows.current.length} 条待处理` : lastStore && confirmed.at(-1).storeName })
          setReceipt({ time: new Date(), items: confirmed })
          onSaved()
        }
      }
    }
  }

  const recording = streaming && visible
  const { reviews, filled, processing, recent } = useMemo(() => {
    const latest = new Map(recentIds.map(id => [id, null]))
    const reviews = []
    let filled = 0, processing = 0
    for (const row of queue) {
      if (latest.has(row.id)) latest.set(row.id, row)
      if (row.price) filled++
      else if (!row.attempted && row.priceMessage) reviews.push(row)
      else if (row.live && !row.priceEdited && !row.priceMessage) processing++
    }
    return { reviews, filled, processing, recent: [...latest.values()].filter(Boolean) }
  }, [queue, recentIds])
  const review = reviews.length ? reviews[cursor % reviews.length] : null
  const canCapture = Boolean(selectedStore) && !busy && !recording
  function editPrice(id, value, member) {
    value = value.normalize("NFKC").trim()
    if (/^\d{1,3}(,\d{3})+$/.test(value)) value = value.replaceAll(",", "")
    changeRows(items => items.map(row => row.id === id
      ? { ...row, member: member ?? row.member, price: value, preview: validShelfPrice(value) ? undefined : row.preview, priceEdited: true, priceMessage: "", priceRevision: (row.priceRevision || 0) + 1, error: "" }
      : row), member !== undefined)
  }

  if (restoring) return <p role="status">正在恢复本机草稿…</p>
  if (recording) {
    return <section data-capture="" aria-label="连续录价">
      <header className="flex min-w-0 items-center justify-between gap-2 px-1 py-1 text-sm">
        <span className="flex min-w-0 items-center gap-2"><Store className="size-4 shrink-0 text-teal-200" /><span className="truncate">{selectedStore?.name}</span></span>
        <span className="shrink-0 text-xs tabular-nums">已填价 {filled}{processing > 0 && ` · 处理中 ${processing}`} · 待复核 {reviews.length}</span>
      </header>
      {diskError && <p role="alert">{diskError}</p>}
      <ShelfStream renderReview={(row, close) => <ReviewPrice key={row.id} row={row} live
        confirm={(price, member) => {
          if (!validShelfPrice(price) || row.attempted) return
          editPrice(row.id, String(price), member)
          close()
        }} />} review={reviews[0]} recent={recent} checking={checking} onCapture={captureLive} onSample={sampleLive} onStop={message => {
        burst.current?.finish()
        setStreaming(false)
        setCameraStatus(message)
      }} />
    </section>
  }
  return <div className="grid items-start gap-4 xl:grid-cols-[minmax(25rem,1.15fr)_minmax(0,1fr)]">
    <SaveNotice notice={notice} />
    <section className="min-w-0 space-y-3 rounded-2xl border bg-card p-3 sm:p-5 xl:sticky xl:top-4">
      {diskError && <p role="alert">{diskError}</p>}
      <h2 className="flex items-center gap-2 text-lg font-semibold"><ScanLine aria-hidden="true" className="size-5 text-primary" />价签快速录价</h2>
      <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-1">
        <label className="space-y-1 text-sm font-medium"><span>搜索门店</span>
          <Input type="search" className="min-h-11 text-base" value={query} disabled={Boolean(busy)} placeholder="店名、城市或地址" maxLength={200} onChange={(event) => {
            locationAttempt.current++
            setLocating(false)
            setQuery(event.target.value)
          }} />
        </label>
        <label className="space-y-1 text-sm font-medium"><span>录价门店</span>
          <select ref={storeSelect} aria-describedby={waitingForStore ? "shelf-store-hint" : undefined} className="min-h-11 w-full rounded-lg border bg-background px-3 text-base" value={selectedStore?.id || ""} disabled={Boolean(busy)} onChange={(event) => {
            locationAttempt.current++
            setLocating(false)
            setStoreStatus("")
            manualStore.current = true
            const store = storeOptions.find(({ id }) => id === event.target.value)
            setStoreId(event.target.value)
            if (store) setRememberedStore(store)
          }}>
            <option value="">选择门店</option>
            {storeOptions.map((store) => <option key={store.id} value={store.id}>{[store.name, store.city || store.pref, store.address].filter(Boolean).join(" · ")}</option>)}
          </select>
        </label>
      </div>
      {waitingForStore && <div className="flex flex-wrap items-center gap-2">
        <p id="shelf-store-hint" role="status" className="text-sm font-medium">请选择录价门店，选好后会自动打开相机。</p>
        <Button size="sm" variant="ghost" onClick={() => setWaitingForStore(false)}>取消扫描</Button>
      </div>}
      <Button size="sm" variant="outline" disabled={Boolean(busy) || locating} onClick={locateStore}><LocateFixed />{locating ? "正在定位…" : "定位最近门店"}</Button>
      {storeSearch.error ? <div className="text-sm" role="status">门店搜索失败：{storeSearch.error} {cachedMatches.length > 0 && "可从已加载的门店中手动选择。"} <Button size="sm" variant="link" onClick={storeSearch.retry}>重试门店搜索</Button></div>
        : storeSearch.busy ? <p className="text-xs text-muted-foreground" role="status">正在查询门店…</p>
        : !stores.length && <p className="text-xs text-muted-foreground">未找到门店，请试试店名、城市或地址。</p>}
      {storeStatus && <p className="text-xs text-muted-foreground" role="status">{storeStatus}</p>}
      <input type="file" accept="image/*" capture="environment" hidden ref={cameraInput} onChange={scanPhoto} />
      <input type="file" accept="image/*" hidden ref={galleryInput} onChange={scanPhoto} />
      <div className="grid grid-cols-2 gap-2 border-t pt-3 sm:grid-cols-3 xl:grid-cols-2">
        <GlassButton size="lg" pull={false} material="tinted" className="col-span-2 min-h-14 bg-primary text-primary-foreground sm:col-span-1 xl:col-span-2" disabled={Boolean(busy)} onClick={requestScan}><ScanLine />连续扫描</GlassButton>
        <Button size="lg" variant="outline" disabled={!canCapture} onClick={() => openPhoto(cameraInput)}><Camera />拍价签</Button>
        <Button size="lg" variant="outline" disabled={!canCapture} onClick={() => openPhoto(galleryInput)}><Image />选照片</Button>
      </div>
      {cameraStatus && <p role="status" className="text-sm">{cameraStatus}</p>}
      {busy === "scan" && liveJobs.count > 0 && <p role="status">正在核对剩余价签，可先手填价格。手填结果会保留。</p>}
      {busy === "scan" && status && <p role="status" className="text-sm text-primary">{status}</p>}
      {!busy && review && <ReviewPrice key={review.id} row={review} count={reviews.length}
        skip={() => setCursor((cursor + 1) % reviews.length)}
        confirm={(price, member) => { editPrice(review.id, price, member); setCursor(cursor % reviews.length) }} />}
    </section>

    <section className="min-w-0 space-y-3 rounded-2xl border bg-card p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">批量录入 <span className="ml-1 rounded-md bg-muted px-2 py-1 text-xs font-medium tabular-nums">{queue.length} 行</span></h2>
        <Button variant="outline" className="min-h-11" disabled={!canCapture} onClick={() => {
          if (appendScan(newRow(selectedStore))) focusRow(rows.current.length - 1, "code")
        }}><Plus />添加一行</Button>
      </div>
      <input ref={sheetInput} type="file" accept=".csv,.tsv,.txt,text/csv,text/tab-separated-values,text/plain" hidden onChange={importFile} />
      <details className="rounded-xl border px-3 text-sm">
        <summary className="cursor-pointer py-3 font-medium">导入文件或粘贴清单</summary>
        <div className="space-y-3 border-t py-3">
          <Button variant="outline" disabled={!canCapture} onClick={() => sheetInput.current.click()}>导入条码价格文件</Button>
          <p className="text-xs text-muted-foreground">CSV 或 TSV，第一列商品条码，第二列含税价，最多 10,000 行。</p>
          <label className="block space-y-1"><span>粘贴条码和价格，每行一件</span>
            <textarea className="min-h-20 w-full rounded-lg border bg-background p-2 font-mono text-base" aria-label="条码和价格清单" placeholder="4901234567894 3456" value={paste} disabled={Boolean(busy)} onChange={(event) => setPaste(event.target.value)} />
          </label>
          <Button disabled={!paste.trim() || !canCapture} onClick={() => importList(paste)}>加入列表</Button>
        </div>
      </details>
      {deferredSave && <Button variant="outline" onClick={() => { setDeferredSave(null); setStatus("已取消联网保存，草稿已保留。") }}>取消联网保存</Button>}
      {draftWarning && <p role="status" className="text-sm text-destructive">{draftWarning}</p>}
      {status && busy !== "scan" && <p role="status" className="rounded-lg bg-muted px-3 py-2 text-sm">{status}</p>}
      {receipt && <ShelfSaveReceipt key={receipt.time.getTime()} receipt={receipt} />}
      <table className="w-full table-fixed border-collapse text-left text-sm">
        <thead className="border-y bg-muted/50"><tr>
          <th scope="col" className="w-[54%] px-1 py-2 sm:px-2">商品条码</th>
          <th scope="col" className="px-1 py-2 sm:px-2">含税价格（日元）</th>
        </tr></thead>
        <tbody>
          {queue.slice(first, first + shelfPageSize).map((row, index) => <Fragment key={row.id}>
            <tr id={"shelf-row-" + row.id} tabIndex={-1} className="align-top focus-within:bg-accent/40">
              <td className="px-1 pt-3 sm:px-2">
                <Input data-field="code" aria-invalid={batch.line === first + index + 1 && batch.phase === "invalid-code"} aria-label={"第 " + (first + index + 1) + " 行条码"} inputMode="numeric" className="min-h-11 min-w-0 px-2 font-mono text-base" value={row.code} placeholder="商品条码" disabled={Boolean(busy) || row.attempted}
                  enterKeyHint="next" onKeyDown={event => { if (event.key === "Enter" && !event.nativeEvent.isComposing && productCode(row.code)) focusRow(first + index, "price") }}
                  onChange={(event) => updateRow(row.id, { code: event.target.value, preview: undefined, candidates: [], previous: undefined, priceMessage: "", ...(row.candidates && { price: "" }), product: null, lookupMessage: "", error: "" })}
                  onBlur={() => { if (!row.product && !row.attempted && productCode(row.code)) void identify(row.id, row.code) }} />
                {tokyoDay(row.collectedAt) !== tokyoDay(Date.now()) && <span className="block text-xs font-medium text-amber-800">采集日 {new Date(row.collectedAt).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo" })}</span>}
                <span className="mt-1 block break-words text-xs text-muted-foreground">{row.product?.name || row.lookupMessage || (!productCode(row.code) ? "请补扫或输入商品条码" : "")}</span>
              </td>
              <td className="px-1 pt-3 sm:px-2">
                <Input data-field="price" aria-invalid={batch.line === first + index + 1 && batch.phase === "invalid-price"} aria-label={"第 " + (first + index + 1) + " 行价格"} inputMode="numeric" className="min-h-11 w-full px-2 text-base font-semibold tabular-nums" value={row.price} placeholder="输入含税价" disabled={busy === "save"} onChange={(event) => editPrice(row.id, event.target.value)} />
                {row.price && !validShelfPrice(row.price) && <p className="text-xs text-destructive">请输入 1–100,000 的整数</p>}
                {!row.price && row.priceMessage && <div className="space-y-1">
                  <p className="text-xs text-muted-foreground">{row.priceMessage}</p>
                  <Button size="sm" variant="outline" disabled={!canCapture} onClick={() => openPhoto(cameraInput, row.id, "price")}>补拍含税价</Button>
                </div>}
              </td>
            </tr>
            <tr className="border-b"><td colSpan={2} className="px-1 pb-2 sm:px-2">
              <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 text-xs text-muted-foreground">
                <span>第 {first + index + 1} 行 · {row.store.name}{row.member ? " · 会员价" : ""}</span>
                <details><summary className="cursor-pointer py-2">行操作</summary>
                  <div className="flex flex-wrap items-center gap-1">
                    <label className="flex min-h-10 items-center gap-1"><input type="checkbox" checked={row.member} disabled={Boolean(busy) || row.attempted} onChange={(event) => updateRow(row.id, { member: event.target.checked })} />会员价</label>
                    <Button size="sm" variant="ghost" disabled={!canCapture || row.attempted} onClick={() => openPhoto(cameraInput, row.id, "code")}>补扫条码</Button>
                    <Button size="sm" variant="ghost" disabled={!canCapture} onClick={() => openPhoto(cameraInput, row.id, "price")}>只拍价格</Button>
                    <Button size="sm" variant="ghost" disabled={Boolean(busy)} onClick={() => changeRows((items) => items.filter(({ id }) => id !== row.id))}>移除</Button>
                  </div>
                </details>
              </div>
              {row.error && <p className="text-sm text-destructive">{row.error}</p>}
            </td></tr>
          </Fragment>)}
          {!queue.length && <tr><td colSpan={2} className="border-b py-5 text-center text-muted-foreground">选好门店后，扫码、粘贴清单或手动添加一行。</td></tr>}
        </tbody>
      </table>
      {lastPage > 0 && <nav aria-label="录价列表分页" className="flex items-center justify-between gap-2 text-sm">
        <Button variant="outline" disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>上一页</Button>
        <span>{first + 1}–{Math.min(first + shelfPageSize, queue.length)} / {queue.length}</span>
        <Button variant="outline" disabled={currentPage === lastPage} onClick={() => setPage(currentPage + 1)}>下一页</Button>
      </nav>}
      <div className={"space-y-2 border-t bg-card py-2 " + (queue.length ? "sticky bottom-[var(--app-nav-height)] z-10" : "")}>
        {batch.hint && <p id="shelf-save-hint" role="status" className="text-xs text-muted-foreground">{batch.hint}</p>}
        <div className="flex flex-wrap items-center gap-2">
          {batch.line && <Button variant="outline" className="min-h-11" onClick={() => focusRow(batch.line - 1, batch.phase === "invalid-price" ? "price" : "code")}>查看第 {batch.line} 行</Button>}
          {partial.length > 0 && <Button className="min-h-11 flex-1" onClick={() => saveQueue(true)}><Save />先保存有效的 {partial.length} 行</Button>}
          <GlassButton size="lg" pull={false} material="tinted" className={`${partial.length ? "hidden" : ""} min-h-11 flex-1 bg-primary text-primary-foreground`} data-save-state={batch.phase} data-blocking-row={batch.line} aria-describedby={batch.hint ? "shelf-save-hint" : undefined} disabled={batch.phase !== "ready"} onClick={() => saveQueue()}><Save />{busy === "save" ? "正在保存…" : "全部保存"}</GlassButton>
        </div>
      </div>
    </section>
  </div>
}
