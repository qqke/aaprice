import assert from "node:assert/strict"
import test from "node:test"
import { parseShelfList } from "../src/lib/admin-shelf-scan.mjs"
import { mergeShelfEntries, readyShelfRows, saveShelfChunks, storeShelfDraft, readShelfDraft, shelfReceiptCsv } from "../src/lib/shelf-throughput.mjs"

const shop = { id: "shop", name: "门店" }
const create = (store, code, price) => ({ id: crypto.randomUUID(), store, code, price, member: false,
  attempted: false, collectedAt: new Date().toISOString(), priceEdited: true, error: "" })

test("shelf file merge preserves raw codes, shop and membership boundaries and attempted snapshots", () => {
  const original = { ...create(shop, "96385074", "200"), attempted: true }
  const member = { ...original, id: "member", member: true }
  const other = { ...original, id: "other", store: { id: "other" } }
  const entries = parseShelfList('\ufeff"JAN","税込価格"\r\n"000096385074","3,456"\r\n4900000000001\t200')
  const merged = mergeShelfEntries([original, member, other], entries, shop, create)
  assert.equal(merged.length, 4)
  assert.deepEqual(merged[0], { ...original, price: "3456" })
  assert.deepEqual(merged.slice(1, 3), [member, other])
  assert.deepEqual(readyShelfRows([...merged, original, create(shop, "", "10")]), merged.slice(1))
})

test("file import keeps each unreadable row for correction and lets other items proceed", () => {
  const entries = parseShelfList("barcode,price\n4910000000000,3456\nmissing columns\n4910000000002,-1", { keepInvalid: true })
  const rows = mergeShelfEntries([], entries, shop, create)
  assert.equal(rows.length, 3)
  assert.equal(rows[1].code, "")
  assert.match(rows[1].error, /missing columns/)
  assert.equal(rows[2].code, "4910000000002")
  assert.equal(rows[2].price, "")
  assert.deepEqual(readyShelfRows(rows), [rows[0]])
})

test("saves are bounded and an outage stops before attempting the next group", async () => {
  const rows = Array.from({ length: 128 }, (_, i) => create(shop, String(4910000000000 + i), "100"))
  let current = 0, peak = 0, attempted = 0, failed = 0
  await assert.rejects(saveShelfChunks(rows, {
    lookup: async codes => new Map(codes.map(code => [code, { product: { id: code } }])),
    async write() {
      current++
      peak = Math.max(current, peak)
      await new Promise(resolve => setImmediate(resolve))
      current--
      throw Error("offline")
    },
    previous() { assert.fail() },
    checkpoint(changes) { attempted += changes.size },
    complete({ errors, saved }) { failed += errors.size; assert.equal(saved, 0) },
    active: () => true, describeError: e => e.message,
  }), /已暂停/)
  assert.equal(peak, 6)
  assert.equal(failed, 64)
  assert.equal(attempted, 64)
})

test("draft snapshots preserve retry identities and remain below the session quota at 10000 rows", t => {
  const storage = new Map()
  const original = Object.getOwnPropertyDescriptor(globalThis, "sessionStorage")
  t.after(() => { if (original) Object.defineProperty(globalThis, "sessionStorage", original); else delete globalThis.sessionStorage })
  Object.defineProperty(globalThis, "sessionStorage", { configurable: true, value: {
    getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key),
  } })
  const rows = Array.from({ length: 10000 }, (_, i) => create(shop, String(4910000000000 + i), "3456"))
  Object.assign(rows[0], { attempted: true, product: { id: "p", name: "商品" }, error: "offline" })
  storeShelfDraft("a", rows)
  assert.ok([...storage.values()][0].length * 2 < 5 * 1024 * 1024)
  assert.deepEqual(readShelfDraft("a")[0], rows[0])
  assert.equal(readShelfDraft("a").length, 10000)
  assert.deepEqual(readShelfDraft("b"), [])
  storeShelfDraft("a", [])
  assert.equal(storage.size, 0)
})

test("only matching DB receipts clear rows, and only checksum-valid missing products are registered", async () => {
  const rows = ["4973167383476", "4973167383469", "4973167383483", "4973167383480"].map(code => create(shop, code, "4510"))
  const sent = [], updates = new Map()
  const saved = await saveShelfChunks(rows, {
    lookup: async () => new Map([[rows[1].code, { product: { id: "known" } }], [rows[2].code, { error: "ambiguous" }]]),
    write: async payload => {
      sent.push(payload)
      if (payload.product_id) return null
      return { ...payload, product_id: "new-product" }
    },
    previous() { assert.fail() },
    checkpoint(changes) { for (const [id, update] of changes) updates.set(id, update) },
    complete({ successes, errors }) {
      assert.deepEqual([...successes], [[rows[0].id, rows[0].id]])
      assert.match(errors.get(rows[1].id), /回执/)
    },
    active: () => true, describeError: e => e.message,
  })
  assert.equal(saved, 1)
  assert.deepEqual(sent.map(p => p.id), rows.slice(0, 2).map(row => row.id))
  assert.equal(sent[0].barcode, rows[0].code)
  assert.equal(updates.get(rows[2].id).error, "ambiguous")
  assert.match(updates.get(rows[3].id).error, /校验/)
})

test("receipt CSV preserves raw codes and quotes spreadsheet cells safely", () => {
  const csv = shelfReceiptCsv([{ code: "000096385074", price: 123, storeName: '=店,"分店"', member: true, quoteId: "quote-1" }])
  assert.ok(csv.startsWith("\uFEFF商品条码"))
  assert.ok(csv.endsWith(`"000096385074","123","'=店,""分店""","会员价","quote-1"\r\n`))
})

test("lost receipts retry with the draft ID, while pre-upgrade drafts can recover a prior ID", async () => {
  const modern = { ...create(shop, "4973167383476", "4510"), stableWriteId: true, product: { id: "known" } }
  const legacy = { ...create(shop, "4973167383469", "200"), attempted: true, product: { id: "legacy" } }
  const ledger = new Map()
  let lostReceipt = true
  const handlers = {
    lookup() { assert.fail("already-matched products should not be searched again") },
    async write(payload) {
      ledger.set(payload.id, payload)
      if (lostReceipt) throw new Error("connection closed after commit")
      return payload
    },
    async previous(payload) {
      assert.equal(payload.product_id, "legacy")
      return { id: "legacy-id", price_yen: 200 }
    },
    checkpoint(updates) { Object.assign(modern, updates.get(modern.id)) },
    complete() {},
    active: () => true,
    describeError: (error) => error.message,
  }
  await assert.rejects(saveShelfChunks([modern], handlers), /已暂停/)
  assert.equal(modern.attempted, true)
  lostReceipt = false
  modern.price = "4600"
  assert.equal(await saveShelfChunks([modern, legacy], handlers), 2)
  assert.equal(ledger.size, 1)
  assert.equal(ledger.get(modern.id).price_yen, 4600)
})

test("Tokyo midnight separates recovered shelf drafts, including JAN aliases", () => {
  const old = { ...create(shop, "96385074", "398"), collectedAt: "2026-12-31T14:59:59Z" }
  const next = (...args) => ({ ...create(...args), collectedAt: "2026-12-31T15:00:00Z" })
  const rows = mergeShelfEntries([old], [{ code: "000096385074", price: "298" }, { code: "96385074", price: "288" }], shop, next)
  assert.deepEqual(readyShelfRows(rows).map(row => [row.price, row.collectedAt]), [
    ["398", old.collectedAt], ["288", "2026-12-31T15:00:00Z"],
  ])
})
