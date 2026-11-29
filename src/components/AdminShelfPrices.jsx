import { Fragment, useEffect, useRef, useState } from "react"
import { Camera, Image, Plus, Save, ScanLine } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import ShelfStream from "@/components/ShelfStream"
import { adminUpsertPrice, fetchProductByBarcode, fetchStoresByIds, findAdminPriceSnapshot, friendlyApiError, searchStores } from "@/lib/aprice-api.mjs"
import { loadScanImage } from "@/lib/barcode-scanner.mjs"
import { catalogGtin } from "@/lib/gtin.mjs"
import { createShelfReader, makeShelfPriceImage, parseShelfList, productCode, recentShelfStore, shelfPriceChoices, validShelfPrice } from "@/lib/admin-shelf-scan.mjs"

function newRow(store, code = "", price = "") {
  return { id: crypto.randomUUID(), store, code, price, choices: [], product: null, member: false,
    priceEdited: Boolean(price), attempted: false, error: "", lookupMessage: "", collectedAt: new Date().toISOString() }
}

function sameQuote(a, b) {
  const identity = catalogGtin(productCode(a.code))
  return identity && identity === catalogGtin(productCode(b.code)) && a.store.id === b.store.id && a.member === b.member
}

export default function AdminShelfPrices({ userId, visible, onSaved }) {
  const [storeId, setStoreId] = useState(() => recentShelfStore(userId))
  const [rememberedStore, setRememberedStore] = useState(null)
  const [stores, setStores] = useState([])
  const [query, setQuery] = useState("")
  const [storeStatus, setStoreStatus] = useState("")
  const [queue, setQueue] = useState([])
  const rows = useRef([])
  const [busy, setBusy] = useState("")
  const [status, setStatus] = useState("")
  const [streaming, setStreaming] = useState(false)
  const [paste, setPaste] = useState("")
  const active = useRef(true)
  const workerRef = useRef(null)
  const cameraInput = useRef(null)
  const galleryInput = useRef(null)
  const photoTarget = useRef({})
  const working = useRef(false)
  const liveJobs = useRef({ count: 0, tail: Promise.resolve() })
  useEffect(() => { if (!visible) setStreaming(false) }, [visible])

  function changeRows(transform) {
    if (!active.current) return
    rows.current = transform(rows.current)
    setQueue(rows.current)
  }
  function updateRow(id, changes) {
    changeRows((items) => items.map((row) => row.id === id ? { ...row, ...changes } : row))
  }

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
      workerRef.current?.then((worker) => worker.terminate()).catch(() => {})
      workerRef.current = null
    }
  }, [])

  useEffect(() => {
    let current = true
    const recent = recentShelfStore(userId)
    if (recent) {
      fetchStoresByIds([recent]).then(([store]) => {
        if (!current) return
        if (store) setRememberedStore(store)
        else setStoreId((selected) => selected === recent ? "" : selected)
      }).catch((error) => { if (current) setStoreStatus(friendlyApiError(error)) })
    }
    return () => { current = false }
  }, [userId])

  useEffect(() => {
    let current = true
    const timer = setTimeout(async () => {
      try {
        const rows = await searchStores(query, 30, 0, { physicalOnly: true })
        if (current) {
          setStores(rows)
          setStoreStatus(rows.length ? "" : "未找到门店，请试试店名、城市或地址。")
        }
      } catch (error) {
        if (current) setStoreStatus(friendlyApiError(error))
      }
    }, 250)
    return () => { current = false; clearTimeout(timer) }
  }, [query])

  const selectedStore = stores.find(({ id }) => id === storeId)
    || (rememberedStore?.id === storeId ? rememberedStore : null)
  const storeOptions = selectedStore && !stores.some(({ id }) => id === storeId) ? [selectedStore, ...stores] : stores


  async function identify(id, raw) {
    const code = productCode(raw)
    if (!code) return
    let product, message = ""
    try {
      product = await fetchProductByBarcode(code)
      if (!product) message = "已读到条码，商品库无匹配。请核对或补扫包装 JAN。"
    } catch (error) { message = friendlyApiError(error) }
    changeRows((items) => items.map((r) => r.id === id && productCode(r.code) === code
      ? { ...r, product, lookupMessage: message } : r))
  }

  async function readPrice(canvas) {
    if (!workerRef.current) {
      const loading = import("@/lib/admin-shelf-ocr.mjs").then(({ createShelfPriceWorker }) => createShelfPriceWorker())
      workerRef.current = loading
      loading.catch(() => { if (workerRef.current === loading) workerRef.current = null })
    }
    const worker = await workerRef.current
    const result = await worker.recognize(canvas)
    return shelfPriceChoices(result.data.text)
  }

  async function fillPrice(id, canvas) {
    try {
      const result = await readPrice(canvas)
      changeRows((items) => items.map((row) => row.id === id
        ? { ...row, choices: result.choices, price: row.priceEdited ? row.price : result.price || row.price } : row))
      return result.price ? "已填入建议价，请核对。" : "请在价格列选择候选金额或手填。"
    } catch {
      updateRow(id, { priceMessage: "OCR 暂不可用，请手填价格。" })
      return "OCR 暂不可用，请在价格列手填。"
    } finally { canvas.width = canvas.height = 0 }
  }

  async function capture(code, image) {
    const row = newRow(selectedStore, code)
    if (code && rows.current.some((existing) => sameQuote(existing, row))) return "此条码已在列表中，请移到下一张价签。"
    changeRows((items) => [...items, row])
    const [, feedback] = await Promise.all([identify(row.id, code), fillPrice(row.id, makeShelfPriceImage(image))])
    return (code || "新行") + " · " + feedback
  }

  function captureLive(code, image) {
    const row = newRow(selectedStore, code)
    if (rows.current.some((existing) => sameQuote(existing, row))) {
      return { accepted: true, message: "此条码已在列表中，请移到下一张价签。" }
    }
    // Retain only a few small price frames while one OCR worker processes them in order.
    const jobs = liveJobs.current
    if (jobs.count >= 3) return { accepted: false, message: "前几张正在识别，请将当前价签留在框内。" }
    const frame = makeShelfPriceImage(image)
    jobs.count++
    setBusy("scan")
    changeRows((items) => [...items, row])
    const lookup = identify(row.id, code)
    jobs.tail = jobs.tail.then(async () => {
      if (active.current) await fillPrice(row.id, frame)
      else frame.width = frame.height = 0
      await lookup
    }).finally(() => {
      jobs.count--
      if (active.current && !jobs.count) setBusy("")
    })
    return { accepted: true, message: code + " 已加入列表，可以扫下一张。" }
  }

  function openPhoto(input, id = "", mode = "both") {
    photoTarget.current = { id, mode }
    input.current.click()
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
        setStatus(await fillPrice(id, makeShelfPriceImage(image)))
        return
      }
      const read = await createShelfReader()
      const result = await read(image)
      if (!active.current) return
      if (mode === "code") {
        if (result.code) {
          updateRow(id, { code: result.code, product: null, lookupMessage: "" })
          await identify(id, result.code)
        }
        setStatus(result.message || "已更新该行条码。")
      } else {
        const feedback = await capture(result.code, image)
        setStatus([result.message, feedback].filter(Boolean).join(" "))
      }
    } catch (error) { if (active.current) setStatus(friendlyApiError(error)) }
    finally {
      if (image) image.width = image.height = 0
      working.current = false
      if (active.current) setBusy("")
    }
  }

  function importList() {
    try {
      const entries = parseShelfList(paste)
      const next = [...rows.current]
      for (const { code, price } of entries) {
        const entry = newRow(selectedStore, code, price)
        const index = next.findIndex((row) => sameQuote(row, entry))
        if (index >= 0) next[index] = { ...next[index], price, priceEdited: true }
        else next.push(entry)
      }
      changeRows(() => next)
      setPaste("")
      setStatus("已读入 " + entries.length + " 行，请核对列表。")
    } catch (error) { setStatus(friendlyApiError(error)) }
  }

  const invalid = queue.some((row) => !productCode(row.code) || !validShelfPrice(row.price))
  const identities = new Set()
  const duplicate = queue.some((row) => {
    const gtin = catalogGtin(productCode(row.code))
    if (!gtin) return false
    const key = JSON.stringify([gtin, row.store.id, row.member])
    if (identities.has(key)) return true
    identities.add(key)
    return false
  })

  async function saveQueue() {
    if (working.current || liveJobs.current.count || streaming || invalid || duplicate || !queue.length) return
    working.current = true
    setBusy("save")
    setStatus("正在保存报价…")
    const saved = new Set()
    for (const row of rows.current) {
      try {
        const product = row.product || await fetchProductByBarcode(productCode(row.code))
        if (!product) throw new Error("商品库无匹配，请核对条码或先在商品库登记。")
        const payload = { product_id: product.id, store_id: row.store.id, price_yen: Number(row.price),
          is_member_price: row.member, source: "manual", note: "价签快速录入", collected_at: row.collectedAt }
        const previous = row.attempted ? await findAdminPriceSnapshot(payload) : null
        if (previous?.price_yen !== payload.price_yen) {
          updateRow(row.id, { attempted: true, product })
          await adminUpsertPrice(previous ? { ...payload, id: previous.id } : payload)
        }
        saved.add(row.id)
        recentShelfStore(userId, row.store.id)
      } catch (error) { updateRow(row.id, { error: friendlyApiError(error) }) }
    }
    changeRows((items) => items.filter((row) => !saved.has(row.id)))
    working.current = false
    if (active.current) {
      setBusy("")
      setStatus("已保存 " + saved.size + " 条。" + (rows.current.length ? " 未保存的行已保留，可核对后重试。" : ""))
      if (saved.size) onSaved()
    }
  }

  const recording = streaming && visible
  const canCapture = Boolean(selectedStore) && !busy && !recording
  function editPrice(id, value) { updateRow(id, { price: value, priceEdited: true, error: "" }) }

  return <div className="mx-auto max-w-4xl space-y-5">
    <section className="space-y-4 rounded-2xl border bg-card p-4 sm:p-6">
      <h2 className="text-xl font-semibold">价签快速录价</h2>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="space-y-1 text-sm font-medium"><span>搜索门店</span>
          <Input type="search" className="min-h-11 text-base" value={query} disabled={Boolean(busy) || recording} placeholder="店名、城市或地址" onChange={(event) => setQuery(event.target.value)} />
        </label>
        <label className="space-y-1 text-sm font-medium"><span>录价门店</span>
          <select className="min-h-11 w-full rounded-lg border bg-background px-3 text-base" value={selectedStore?.id || ""} disabled={Boolean(busy) || recording} onChange={(event) => {
            const store = stores.find(({ id }) => id === event.target.value)
            setStoreId(event.target.value)
            if (store) setRememberedStore(store)
          }}>
            <option value="">选择门店</option>
            {storeOptions.map((store) => <option key={store.id} value={store.id}>{[store.name, store.city || store.pref, store.address].filter(Boolean).join(" · ")}</option>)}
          </select>
        </label>
      </div>
      {storeStatus && <p className="text-xs text-muted-foreground" role="status">{storeStatus}</p>}
      <input type="file" accept="image/*" capture="environment" hidden ref={cameraInput} onChange={scanPhoto} />
      <input type="file" accept="image/*" hidden ref={galleryInput} onChange={scanPhoto} />
      <div className="flex flex-wrap gap-2">
        {recording
          ? <Button size="lg" onClick={() => { setStreaming(false); setStatus("已停止扫描，可以核对并保存。") }}>停止扫描</Button>
          : <Button size="lg" disabled={!canCapture} onClick={() => { setStatus(""); setStreaming(true) }}><ScanLine />连续扫描</Button>}
        <Button size="lg" variant="outline" disabled={!canCapture} onClick={() => openPhoto(cameraInput)}><Camera />拍价签</Button>
        <Button size="lg" variant="outline" disabled={!canCapture} onClick={() => openPhoto(galleryInput)}><Image />选照片</Button>
      </div>
      {recording && <ShelfStream onCapture={captureLive} onStop={(message) => { setStreaming(false); setStatus(message) }} />}
    </section>

    <section className="min-w-0 space-y-3 rounded-2xl border bg-card p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xl font-semibold">批量录入 <span className="text-sm text-muted-foreground">{queue.length} 行</span></h2>
        <Button variant="outline" disabled={!canCapture} onClick={() => changeRows((items) => [...items, newRow(selectedStore)])}><Plus />添加一行</Button>
      </div>
      <details className="rounded-lg border px-3 text-sm">
        <summary className="cursor-pointer py-3 font-medium">粘贴条码和价格</summary>
        <label className="block space-y-1"><span>每行填写一件，条码和价格用空格、Tab 或逗号分隔。</span>
          <textarea className="min-h-20 w-full rounded-lg border bg-background p-2 font-mono text-base" aria-label="条码和价格清单" placeholder="4901234567894 3456" value={paste} disabled={Boolean(busy)} onChange={(event) => setPaste(event.target.value)} />
        </label>
        <Button className="my-2" disabled={!paste.trim() || !canCapture} onClick={importList}>加入列表</Button>
      </details>
      <table className="w-full table-fixed border-collapse text-left text-sm">
        <thead className="border-y bg-muted/50"><tr>
          <th scope="col" className="w-[54%] px-1 py-2 sm:px-2">商品条码</th>
          <th scope="col" className="px-1 py-2 sm:px-2">含税价格（日元）</th>
        </tr></thead>
        <tbody>
          {queue.map((row, index) => <Fragment key={row.id}>
            <tr className="align-top">
              <td className="px-1 pt-3 sm:px-2">
                <Input aria-label={"第 " + (index + 1) + " 行条码"} inputMode="numeric" className="min-h-11 min-w-0 px-2 font-mono text-base" value={row.code} placeholder="商品条码" disabled={Boolean(busy) || row.attempted}
                  onChange={(event) => updateRow(row.id, { code: event.target.value, product: null, lookupMessage: "", error: "" })}
                  onBlur={() => { if (!row.product && !row.attempted && productCode(row.code)) void identify(row.id, row.code) }} />
                <span className="mt-1 block break-words text-xs text-muted-foreground">{row.product?.name || row.lookupMessage || (!productCode(row.code) ? "请补扫或输入商品条码" : "")}</span>
              </td>
              <td className="px-1 pt-3 sm:px-2">
                <Input aria-label={"第 " + (index + 1) + " 行价格"} inputMode="numeric" className="min-h-11 w-full px-2 text-base font-semibold tabular-nums" value={row.price} placeholder="输入含税价" disabled={busy === "save"} onChange={(event) => editPrice(row.id, event.target.value)} />
                {row.choices.length > 0 && <div className="mt-1 flex flex-wrap gap-1" aria-label="候选价格">
                  {row.choices.map((amount) => <Button key={amount} size="sm" className="min-h-9 px-2" variant={row.price === String(amount) ? "default" : "outline"} aria-pressed={row.price === String(amount)} disabled={busy === "save"} onClick={() => editPrice(row.id, String(amount))}>¥{amount.toLocaleString("ja-JP")}</Button>)}
                </div>}
                {row.price && !validShelfPrice(row.price) && <p className="text-xs text-destructive">请输入 1–100,000 的整数</p>}
                {!row.price && row.priceMessage && <p className="text-xs text-muted-foreground">{row.priceMessage}</p>}
              </td>
            </tr>
            <tr className="border-b"><td colSpan={2} className="px-1 pb-2 sm:px-2">
              <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2 text-xs text-muted-foreground">
                <span>{row.store.name}{row.member ? " · 会员价" : ""}</span>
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
      {duplicate && <p role="alert" className="text-sm text-destructive">同一门店有重复条码和价格类型，请合并后保存。</p>}
      {status && <p role="status" className="text-sm text-muted-foreground">{status}</p>}
      <Button size="lg" className="w-full sm:w-auto" disabled={Boolean(busy) || recording || !queue.length || invalid || duplicate} onClick={saveQueue}><Save />{busy === "save" ? "正在保存…" : "全部保存"}</Button>
    </section>
  </div>
}
