import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { shelfReceiptCsv } from "@/lib/shelf-throughput.mjs"

export default function ShelfSaveReceipt({ receipt }) {
  const [query, setQuery] = useState("")
  const term = query.normalize("NFKC").trim()
  const matches = term ? receipt.items.filter(row => row.code.includes(term)) : receipt.items
  const preview = matches.slice(0, 8)

  function download() {
    const file = new Blob([shelfReceiptCsv(receipt.items)], { type: "text/csv;charset=utf-8" })
    const url = URL.createObjectURL(file)
    const link = document.createElement("a")
    link.href = url
    link.download = "shelf-prices-" + receipt.time.toISOString().replaceAll(":", "-") + ".csv"
    document.body.append(link)
    link.click()
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <details className="rounded-xl border px-3 text-sm">
    <summary className="cursor-pointer py-3 font-medium">最近一次保存回执 · 已确认 {receipt.items.length} 条</summary>
    <div className="space-y-2 border-t py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">{receipt.time.toLocaleTimeString()} · 可在刷新前导出整批回执</span>
        <Button variant="outline" size="sm" className="min-h-11" onClick={download}>导出回执 CSV</Button>
      </div>
      {receipt.items.length > 8 && <Input type="search" inputMode="numeric" aria-label="按条码查回执" placeholder="输入条码查回执" value={query} onChange={event => setQuery(event.target.value)} />}
      {matches.length > preview.length && <p className="text-xs text-muted-foreground">共 {matches.length} 条，显示前 {preview.length} 条。</p>}
      <ul className="divide-y" aria-label="已确认入库的报价">
        {preview.map(row => <li key={row.quoteId} className="flex items-center justify-between gap-2 py-2">
          <div className="min-w-0"><p className="break-all font-mono">{row.code}</p><p className="break-words text-xs text-muted-foreground">{row.storeName}{row.member ? " · 会员价" : ""}</p></div>
          <span className="shrink-0 font-semibold tabular-nums">¥{row.price.toLocaleString("ja-JP")}</span>
        </li>)}
      </ul>
      {!matches.length && <p role="status">本批回执中没有这个条码。</p>}
    </div>
  </details>
}
