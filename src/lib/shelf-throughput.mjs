import { catalogGtin } from "./gtin.mjs"
import { productCode, validShelfPrice } from "./admin-shelf-scan.mjs"

export const shelfPageSize = 50
export const shelfChunkSize = 64

export function quoteKey(row) {
  const gtin = catalogGtin(productCode(row.code))
  return gtin && JSON.stringify([gtin, row.store.id, row.member])
}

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
    const key = quoteKey({ code, store, member: false })
    const i = index.get(key)
    if (i === undefined) {
      index.set(key, next.length)
      next.push(createRow(store, code, price))
    } else {
      next[i] = { ...next[i], price, priceEdited: true, error: "" }
    }
  }
  return next
}

// Process one bounded chunk at a time. Checkpoint identities before sending writes
// so a lost response can be reconciled against the original collection timestamp.
export async function saveShelfChunks(rows, { lookup, write, previous, checkpoint, complete, active, describeError }) {
  let saved = 0
  for (let start = 0; start < rows.length && active(); start += shelfChunkSize) {
    const chunk = rows.slice(start, start + shelfChunkSize)
    const pending = chunk.filter(row => !row.product)
    let matches
    try { matches = pending.length ? await lookup(pending.map(row => productCode(row.code))) : new Map() }
    catch (error) {
      // The catalog is unavailable. The rest of the queue is still untouched.
      throw new Error("商品匹配中断：" + describeError(error))
    }
    if (!active()) break
    const updates = new Map()
    const writes = []
    for (const row of chunk) {
      const match = matches.get(productCode(row.code))
      const product = row.product || match?.product
      if (!product) {
        updates.set(row.id, { error: match?.error || "商品库无匹配，请核对条码或先登记商品。" })
        continue
      }
      updates.set(row.id, { attempted: true, product, error: "" })
      writes.push({ row, payload: { product_id: product.id, store_id: row.store.id, price_yen: Number(row.price),
        is_member_price: row.member, source: "manual", note: "价签快速录入", collected_at: row.collectedAt } })
    }
    checkpoint(updates)
    const successes = new Set()
    const errors = new Map()
    let cursor = 0
    async function worker() {
      while (cursor < writes.length && active()) {
        const { row, payload } = writes[cursor++]
        try {
          const existing = row.attempted ? await previous(payload) : null
          if (existing?.price_yen !== payload.price_yen) await write(existing ? { ...payload, id: existing.id } : payload)
          successes.add(row.id)
        } catch (error) { errors.set(row.id, describeError(error)) }
      }
    }
    await Promise.all(Array.from({ length: Math.min(6, writes.length) }, worker))
    saved += successes.size
    complete({ successes, errors, saved, chunk, processed: start + chunk.length, total: rows.length })
    if (writes.length && errors.size === writes.length) throw new Error("本组写入全部失败，已暂停。请核对错误后重试。")
  }
  return saved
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
      row.product?.id, row.product?.name, row.priceEdited, row.error]
  })
  sessionStorage.setItem(key, JSON.stringify([[...shops.values()], items]))
}

export function readShelfDraft(userId) {
  try {
    const value = sessionStorage.getItem("aprice:shelf-draft:1:" + userId)
    if (!value) return []
    const [shops, items] = JSON.parse(value)
    const byId = new Map(shops.map(shop => [shop.id, shop]))
    return items.map(([id, storeId, code, price, member, collectedAt, attempted, productId, name, priceEdited, error]) => ({
      id, store: byId.get(storeId), code, price, member, collectedAt, attempted,
      product: productId ? { id: productId, name } : null, priceEdited, error,
    })).filter(row => row.store && row.id && row.collectedAt)
  } catch { return [] }
}
