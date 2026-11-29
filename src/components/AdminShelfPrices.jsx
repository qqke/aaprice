import { useEffect, useRef, useState } from "react"
import { Camera, Image, Save } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { adminUpsertPrice, fetchProductByBarcode, fetchStoresByIds, findAdminPriceSnapshot, friendlyApiError, searchStores } from "@/lib/aprice-api.mjs"
import { loadScanImage } from "@/lib/barcode-scanner.mjs"
import { makeShelfPriceImage, productCode, recentShelfStore, scanShelfCode, shelfPriceChoices } from "@/lib/admin-shelf-scan.mjs"

const validPrice = (value) => /^\d+$/.test(value) && Number(value) > 0 && Number(value) <= 100000
const selectClass = "min-h-11 w-full rounded-lg border bg-background px-3 text-base"

export default function AdminShelfPrices({ userId, onSaved }) {
  const [storeId, setStoreId] = useState(() => recentShelfStore(userId))
  const [rememberedStore, setRememberedStore] = useState(null)
  const [stores, setStores] = useState([])
  const [query, setQuery] = useState("")
  const [storeStatus, setStoreStatus] = useState("")
  const [code, setCode] = useState("")
  const [product, setProduct] = useState(null)
  const [price, setPrice] = useState("")
  const [choices, setChoices] = useState([])
  const [member, setMember] = useState(false)
  const [queue, setQueue] = useState([])
  const [busy, setBusy] = useState("")
  const [status, setStatus] = useState("")
  const active = useRef(true)
  const workerRef = useRef(null)
  const cameraInput = useRef(null)
  const galleryInput = useRef(null)
  const photoMode = useRef("both")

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

  async function lookup(value) {
    const jan = productCode(value)
    if (!jan) throw new Error("请输入 8 位或 12–14 位商品条码，或包含 JAN 的二维码内容。")
    const result = await fetchProductByBarcode(jan)
    if (active.current) {
      setCode(jan)
      setProduct(result)
    }
    if (!result) throw new Error(`商品库未找到 ${jan}。请核对价签或扫商品包装上的 JAN 条码。`)
  }

  async function findProduct(event) {
    event.preventDefault()
    if (busy) return
    setBusy("lookup")
    setStatus("正在查找商品…")
    try {
      await lookup(code)
      if (active.current) setStatus("已匹配商品，请核对含税价格。")
    } catch (error) {
      if (active.current) setStatus(friendlyApiError(error))
    } finally {
      if (active.current) setBusy("")
    }
  }

  async function readPrice(image) {
    if (!workerRef.current) {
      const loading = import("@/lib/admin-shelf-ocr.mjs").then(({ createShelfPriceWorker }) => createShelfPriceWorker())
      workerRef.current = loading
      loading.catch(() => { if (workerRef.current === loading) workerRef.current = null })
    }
    const worker = await workerRef.current
    if (!active.current) return { price: "", choices: [] }
    const canvas = makeShelfPriceImage(image)
    try {
      const { data } = await worker.recognize(canvas)
      return shelfPriceChoices(data.text)
    } finally {
      canvas.width = canvas.height = 0
    }
  }

  function openPhoto(input, mode) {
    photoMode.current = mode
    input.current.click()
  }

  async function scanPhoto(event) {
    const file = event.target.files?.[0]
    event.target.value = ""
    if (!file || busy) return
    const mode = photoMode.current
    if (mode !== "price") {
      setCode("")
      setProduct(null)
    }
    if (mode !== "code") {
      setPrice("")
      setChoices([])
    }
    setBusy("photo")
    setStatus(mode === "both" ? "正在识别条码和价格…" : mode === "price" ? "正在识别价格…" : "正在识别商品码…")
    let image
    try {
      image = await loadScanImage(file)
      if (!active.current) return
      const [codeResult, priceResult] = await Promise.allSettled([
        mode === "price" ? null : (async () => {
          const jan = await scanShelfCode(image)
          if (!active.current) return
          if (!jan) throw new Error("未识别到可用商品码，请补扫包装条码或手输 JAN。")
          await lookup(jan)
        })(),
        mode === "code" ? null : readPrice(image),
      ])
      if (!active.current) return
      const messages = []
      if (codeResult.status === "rejected") messages.push(friendlyApiError(codeResult.reason))
      if (priceResult.status === "fulfilled" && priceResult.value) {
        setPrice(priceResult.value.price)
        setChoices(priceResult.value.choices)
        if (!priceResult.value.price) messages.push("请从候选中选择含税价，或手动填写。")
      } else if (priceResult.status === "rejected") {
        messages.push("OCR 暂不可用，请手动填写含税价。")
      }
      setStatus(messages.join(" ") || "请核对商品和含税价，再加入待保存列表。")
    } catch (error) {
      if (active.current) setStatus(friendlyApiError(error))
    } finally {
      if (image) image.width = image.height = 0
      if (active.current) setBusy("")
    }
  }

  function addToQueue() {
    if (!selectedStore || !product || !validPrice(price)) return
    const entry = { id: crypto.randomUUID(), product, store: selectedStore, price, member, collectedAt: new Date().toISOString() }
    setQueue((items) => {
      const previous = items.find((item) => item.product.id === product.id && item.store.id === selectedStore.id && item.member === member)
      return previous ? items.map((item) => item === previous ? { ...previous, price } : item) : [...items, entry]
    })
    setCode("")
    setProduct(null)
    setPrice("")
    setChoices([])
    setMember(false)
    setStatus("已加入待保存列表，可以继续拍下一件。")
  }

  async function saveQueue() {
    if (busy || !queue.length || queue.some((item) => !validPrice(item.price))) return
    setBusy("save")
    setStatus(`正在保存 ${queue.length} 条报价…`)
    const saved = new Set()
    const failures = new Map()
    for (const item of queue) {
      try {
        const payload = {
          product_id: item.product.id, store_id: item.store.id, price_yen: Number(item.price),
          is_member_price: item.member, source: "manual", note: "价签快速录入",
          collected_at: item.collectedAt,
        }
        // A lost response may mean the write succeeded. Check before sending it again.
        const previous = item.error ? await findAdminPriceSnapshot(payload) : null
        if (previous?.price_yen !== payload.price_yen) {
          await adminUpsertPrice(previous ? { ...payload, id: previous.id } : payload)
        }
        saved.add(item.id)
        recentShelfStore(userId, item.store.id)
      } catch (error) {
        failures.set(item.id, friendlyApiError(error))
      }
    }
    if (active.current) {
      setQueue((items) => items.filter((item) => !saved.has(item.id)).map((item) => ({ ...item, error: failures.get(item.id) })))
      setStatus(`已保存 ${saved.size} 条。${failures.size ? ` ${failures.size} 条失败，仍在列表中，可以重试。` : ""}`)
      setBusy("")
      if (saved.size) onSaved()
    }
  }

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <section className="space-y-4 rounded-2xl border bg-card p-4 sm:p-6">
        <h2 className="text-xl font-semibold">价签快速录价</h2>
        <label className="block space-y-1 text-sm font-medium">
          <span>搜索门店</span>
          <Input className="min-h-11 text-base" type="search" value={query} disabled={Boolean(busy)} onChange={(event) => setQuery(event.target.value)} placeholder="店名、城市或地址" />
        </label>
        <label className="block space-y-1 text-sm font-medium">
          <span>录价门店</span>
          <select className={selectClass} value={selectedStore?.id || ""} disabled={Boolean(busy)} onChange={(event) => {
            const store = stores.find(({ id }) => id === event.target.value)
            setStoreId(event.target.value)
            if (store) setRememberedStore(store)
          }}>
            <option value="">选择门店</option>
            {storeOptions.map((store) => <option key={store.id} value={store.id}>{[store.name, store.city || store.pref, store.address].filter(Boolean).join(" · ")}</option>)}
          </select>
        </label>
        {storeStatus && <p className="text-xs text-muted-foreground" role="status">{storeStatus}</p>}
        <div className="space-y-2 border-t pt-4">
          <p className="text-sm text-muted-foreground">每张只拍一件商品的价签，把条码或二维码和价格拍清楚。</p>
          <input type="file" accept="image/*" capture="environment" hidden ref={cameraInput} onChange={scanPhoto} />
          <input type="file" accept="image/*" hidden ref={galleryInput} onChange={scanPhoto} />
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="lg" disabled={Boolean(busy)} onClick={() => openPhoto(cameraInput, "both")}><Camera />拍价签</Button>
            <Button type="button" size="lg" variant="outline" disabled={Boolean(busy)} onClick={() => openPhoto(galleryInput, "both")}><Image />选照片</Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => openPhoto(cameraInput, "code")}>补扫商品码</Button>
            <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => openPhoto(cameraInput, "price")}>只拍价格</Button>
          </div>
        </div>
        <form className="space-y-1" onSubmit={findProduct}>
          <label className="text-sm font-medium" htmlFor="admin-shelf-code">商品条码</label>
          <div className="flex gap-2">
            <Input id="admin-shelf-code" className="min-h-11 text-base" inputMode="numeric" value={code} disabled={Boolean(busy)} onChange={(event) => {
              setCode(event.target.value)
              setProduct(null)
            }} placeholder="手动输入 JAN" />
            <Button type="submit" size="lg" variant="outline" disabled={!code.trim() || Boolean(busy)}>查商品</Button>
          </div>
          {product && <p className="break-words text-sm font-medium">{product.name} {product.pack || ""}</p>}
        </form>
        <label className="block space-y-1 text-sm font-medium">
          <span>含税价格（日元）</span>
          <Input className="min-h-11 text-base" inputMode="numeric" value={price} disabled={Boolean(busy)} onChange={(event) => setPrice(event.target.value)} placeholder="核对价签上的含税金额" />
        </label>
        {choices.length > 0 && <div className="flex flex-wrap gap-2" aria-label="识别到的金额">
          {choices.map((choice) => <Button key={choice} type="button" variant="outline" aria-pressed={String(choice) === price} disabled={Boolean(busy)} onClick={() => setPrice(String(choice))}>¥{choice.toLocaleString("ja-JP")}</Button>)}
        </div>}
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input type="checkbox" checked={member} disabled={Boolean(busy)} onChange={(event) => setMember(event.target.checked)} />会员价
        </label>
        <Button type="button" size="lg" disabled={Boolean(busy) || !selectedStore || !product || !validPrice(price)} onClick={addToQueue}>确认并加入列表</Button>
        <p className="min-h-5 text-sm text-muted-foreground" role="status">{status}</p>
      </section>

      <section className="min-w-0 rounded-2xl border bg-card p-4 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xl font-semibold">待保存报价（{queue.length}）</h2>
          <Button type="button" size="lg" disabled={Boolean(busy) || !queue.length || queue.some((item) => !validPrice(item.price))} onClick={saveQueue}><Save />全部保存</Button>
        </div>
        {queue.length ? <ul className="mt-4 divide-y border-y">
          {queue.map((item) => <li key={item.id} className="space-y-2 py-3">
            <p className="break-words text-sm font-medium">{item.product.name}</p>
            <p className="break-words text-xs text-muted-foreground">{item.store.name} · {item.store.address || item.store.city} {item.member ? "· 会员价" : ""}</p>
            <div className="flex items-center gap-2">
              <Input className="min-h-11 w-32 text-base" inputMode="numeric" aria-label={`${item.product.name}的含税价格`} aria-invalid={!validPrice(item.price)} value={item.price} disabled={Boolean(busy)} onChange={(event) => {
                const value = event.target.value
                setQueue((items) => items.map((row) => row.id === item.id ? { ...row, price: value } : row))
              }} />
              <Button type="button" variant="ghost" disabled={Boolean(busy)} onClick={() => setQueue((items) => items.filter(({ id }) => id !== item.id))}>移除</Button>
            </div>
            {!validPrice(item.price) && <p className="text-sm text-destructive">请输入 1–100,000 的整数日元价格。</p>}
            {item.error && <p className="text-sm text-destructive">{item.error}</p>}
          </li>)}
        </ul> : <p className="mt-4 text-sm text-muted-foreground">确认一件商品后，它会出现在这里。</p>}
      </section>
    </div>
  )
}
