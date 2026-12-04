import assert from "node:assert/strict"
import { catalogGtin, validGtin } from "../../src/lib/gtin.mjs"

const text = value => typeof value === "string" ? value.replace(/\s+/g, " ").trim() : ""

export function parseMapProduct(product, id, source, productUrl, imageFor) {
  assert(product?.id === id && Array.isArray(product.children), `Invalid ${source} product detail`)
  const rows = [], rejected = []
  for (const child of product.children) {
    const barcode = text(child.jan), name = text(child.name)
    if (!validGtin(barcode) || !name) { rejected.push({ barcode, name }); continue }
    rows.push({ barcode, name, brand: "", pack: "", category: "", description: "",
      imageUrl: imageFor(text(child.image_url), text(product.image_url)),
      catalogSource: source, sourceUrl: productUrl })
  }
  return { rows, rejected }
}

export async function fetchMapParents(get, origin, { deduplicate = false } = {}) {
  const ids = new Set(), excludedParents = []
  let total, listed = 0
  for (let page = 1; ; page++) {
    const { total: count, items } = JSON.parse((await get(`${origin}/api/product?l=100&p=${page}`)).html)
    assert(Number.isInteger(count) && Array.isArray(items), "Invalid store-locator product list")
    total ??= count
    assert(count === total, "Store-locator list count changed during crawl")
    const before = ids.size
    listed += items.length
    for (const parent of items) {
      if (!deduplicate && !text(parent.id)) { excludedParents.push(parent); continue }
      if (!deduplicate) assert(!ids.has(parent.id), "Repeated parent before list completion")
      ids.add(parent.id)
    }
    if ((deduplicate ? ids.size : listed) >= total) break
    assert(deduplicate ? ids.size > before : items.length, "List ended or repeated before expected count")
  }
  if (!deduplicate) assert(listed === total, "List total mismatch")
  return { total, ids: [...ids], excludedParents }
}

export async function collectMapProducts(ids, load, save, { label, overwrite = false, stopOn }) {
  const rows = new Map(), failures = [], rejected = []
  let cursor = 0, attempted = 0, blocked = false, checkpoint = Promise.resolve()
  const snapshot = () => ({ rows: [...rows.values()], attempted, failures: [...failures], rejected: [...rejected] })
  await Promise.all(Array.from({ length: 2 }, async () => {
    while (cursor < ids.length && !blocked) {
      const id = ids[cursor++]
      try {
        const parsed = await load(id)
        rejected.push(...parsed.rejected)
        for (const row of parsed.rows) {
          const code = catalogGtin(row.barcode)
          if (overwrite || !rows.has(code)) rows.set(code, row)
        }
      } catch (error) {
        failures.push({ id, reason: error.message })
        if (stopOn.test(error.message)) blocked = true
      }
      if (++attempted % 25 === 0) {
        checkpoint = checkpoint.then(() => save(snapshot()))
        await checkpoint
        console.log(`${label} ${attempted}/${ids.length}: ${rows.size} GTINs`)
      }
    }
  }))
  await save(snapshot())
  return attempted === ids.length && !failures.length
}
