import { validGtin } from "./gtin.mjs"
import { logDiagnostic } from "./logger.mjs"
import { productCode, shelfQuoteKey, validShelfPrice } from "./admin-shelf-scan.mjs"

export const shelfPageSize = 50
export const shelfChunkSize = 64

export const quoteKey = shelfQuoteKey

// Hold every member of a duplicate group so the operator decides which price to keep.
export function readyShelfRows(rows) {
  const keys = rows.map(quoteKey)
  const seen = new Set()
  const duplicates = new Set()
  for (const key of keys) {
    if (seen.has(key)) duplicates.add(key)
    seen.add(key)
  }
  return rows.filter((row, i) => keys[i] && !duplicates.has(keys[i]) && validShelfPrice(row.price))
}

export function mergeShelfEntries(rows, entries, store, createRow) {
  if (!store?.id) throw new TypeError("mergeShelfEntries requires a store with a non-empty id")
  const next = [...rows]
  const index = new Map()
  rows.forEach((row, i) => {
    const key = quoteKey(row)
    if (key && !index.has(key)) index.set(key, i)
  })
  for (const { code, price, error } of entries) {
    if (error) {
      next.push({ ...createRow(store, code, price), error })
      continue
    }
    const incoming = createRow(store, code, price)
    const key = quoteKey(incoming)
    const i = index.get(key)
    if (i === undefined) {
      index.set(key, next.length)
      next.push(incoming)
    } else {
      next[i] = { ...next[i], price, priceEdited: true, error: "" }
    }
  }
  return next
}

// Process one bounded chunk at a time. Checkpoint identities before sending writes
// so a lost response can be reconciled against the original collection timestamp.
export async function saveShelfChunks(rows, handlers) {
  if (!Array.isArray(rows)) throw new TypeError("saveShelfChunks expects an array of rows")
  const required = ["lookup", "write", "previous", "checkpoint", "complete", "active", "describeError"]
  for (const fn of required) {
    if (typeof handlers?.[fn] !== "function") throw new TypeError(`saveShelfChunks missing required handler: ${fn}`)
  }
  const { lookup, write, previous, checkpoint, complete, active, describeError } = handlers
  const ids = new Set()
  for (const [index, row] of rows.entries()) {
    if (!row?.id || ids.has(row.id)) throw new TypeError(`saveShelfChunks row ${index + 1} needs a unique retry id`)
    ids.add(row.id)
  }
  let saved = 0
  for (let start = 0; start < rows.length && active(); start += shelfChunkSize) {
    const chunk = rows.slice(start, start + shelfChunkSize)
    const pendingCodes = [...new Set(chunk.filter(row => !row.product).map(row => productCode(row.code)).filter(Boolean))]
    let matches
    try { matches = pendingCodes.length ? await lookup(pendingCodes) : new Map() }
    catch (error) {
      logDiagnostic("shelf-save", "error", "chunk_lookup_failed", { start, count: pendingCodes.length, error })
      throw new Error("商品匹配中断：" + describeError(error))
    }
    if (!active()) break
    const updates = new Map()
    const writes = []
    for (const row of chunk) {
      const barcode = productCode(row.code)
      const match = matches.get(barcode)
      const product = row.product || match?.product
      if (match?.error || (!product && !validNewShelfBarcode(barcode))) {
        updates.set(row.id, { error: match?.error || "新商品条码校验失败，请核对包装上的完整条码。" })
        continue
      }
      if (!row?.store?.id || !validShelfPrice(String(row.price))) {
        updates.set(row.id, { error: "门店或价格无效，请核对后重试。" })
        continue
      }
      updates.set(row.id, { attempted: true, product, error: "" })
      writes.push({ row, payload: { ...(product ? { product_id: product.id } : { barcode }), store_id: row.store.id, price_yen: Number(row.price),
        is_member_price: row.member, source: "manual", note: "价签快速录入", collected_at: row.collectedAt } })
    }
    checkpoint(updates)
    const successes = new Map()
    const errors = new Map()
    let cursor = 0
    async function worker() {
      while (cursor < writes.length && active()) {
        const { row, payload } = writes[cursor++]
        try {
          // Legacy drafts may point to a quote with a server-generated ID.
          const existing = !row.stableWriteId && row.attempted && payload.product_id ? await previous(payload) : null
          if (!active()) return
          const id = existing?.id || row.id
          let confirmedId = id
          if (!existing?.id || existing.price_yen !== payload.price_yen) {
            const receipt = await write({ ...payload, id, daily: true })
            if (!receipt?.id || !receipt.product_id || (payload.product_id && receipt.product_id !== payload.product_id)
              || receipt.store_id !== payload.store_id || receipt.price_yen !== payload.price_yen
              || receipt.is_member_price !== payload.is_member_price) {
              throw new Error("数据库未返回匹配的报价回执，请重试。")
            }
            confirmedId = receipt.id
          }
          successes.set(row.id, confirmedId)
        } catch (error) {
          logDiagnostic("shelf-save", "warn", "row_write_failed", { rowId: row.id, code: payload.barcode || payload.product_id, error })
          errors.set(row.id, describeError(error))
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, writes.length) }, worker))
    saved += successes.size
    complete({ successes, errors, saved, chunk, processed: start + chunk.length, total: rows.length })
    if (writes.length && errors.size === writes.length) throw new Error("本组写入全部失败，已暂停。请核对错误后重试。")
  }
  return saved
}

export function validNewShelfBarcode(code) {
  return !/^0+$/.test(code) && validGtin(String(code))
}

export function shelfReceiptCsv(items) {
  function cell(value) {
    const text = String(value)
    const safe = /^\s*[=+@-]|^[\t\r\n]/.test(text) ? "'" + text : text
    return '"' + safe.replaceAll('"', '""') + '"'
  }
  const lines = ["商品条码,含税价格（日元）,门店,价格类型,报价ID"]
  for (const row of items) {
    lines.push([row.code, row.price, row.storeName, row.member ? "会员价" : "普通价", row.quoteId].map(cell).join(","))
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n"
}

// Per-tab drafts survive reloads and are isolated by administrator. Store each
// shop once so a 10,000-line sheet fits ordinary browser storage quotas.
export function storeShelfDraft(userId, rows) {
  const key = "aprice:shelf-draft:1:" + userId
  if (!rows.length) { sessionStorage.removeItem(key); return }
  const shops = new Map()
  const items = rows.map(row => {
    shops.set(row.store.id, row.store)
    return [row.id, row.store.id, row.code, row.price, row.member, row.collectedAt, row.attempted,
      row.product?.id, row.product?.name, row.priceEdited, row.error, row.stableWriteId || undefined,
      !row.price && row.priceMessage ? [row.priceMessage, row.candidates, row.previous] : undefined]
  })
  sessionStorage.setItem(key, JSON.stringify([[...shops.values()], items]))
}

export function readShelfDraft(userId) {
  const value = sessionStorage.getItem("aprice:shelf-draft:1:" + userId)
  if (value === null || value === undefined) return []
  const [shops, items] = JSON.parse(value)
  const byId = new Map(shops.map(shop => [shop.id, shop]))
  const seen = new Set()
  return items.map(([id, storeId, code, price, member, collectedAt, attempted, productId, name, priceEdited, error, stableWriteId, review], index) => {
    if (!id || seen.has(id) || !byId.has(storeId) || !Number.isFinite(Date.parse(collectedAt))) {
      throw new Error(`Invalid shelf draft identity at row ${index + 1}`)
    }
    seen.add(id)
    return { id, store: byId.get(storeId), code, price, member, collectedAt, attempted,
      product: productId ? { id: productId, name } : null, priceEdited, error,
      ...(Array.isArray(review) && { priceMessage: review[0], candidates: Array.isArray(review[1]) ? review[1].filter(validShelfPrice) : [], previous: review[2] }),
      ...(stableWriteId === true && { stableWriteId }) }
  })
}
