import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

const api = readFileSync(new URL("../src/lib/aprice-api.mjs", import.meta.url), "utf8")
const source = api.slice(api.indexOf("const userRpc"), api.indexOf("const RECENT_VIEWS_KEY")).replaceAll("export ", "")
const methods = [
  "adminFetchPriceHealth", "adminFetchPriceAlertSummary", "adminFetchMembershipReadiness",
  "adminFetchCommercialCandidates", "adminFetchCommercialValidation", "adminFetchAffiliateReports",
  "adminFetchCommercialOffers", "adminUpsertCommercialOffer", "adminUpsertAffiliateReport", "adminBulkUpsertCommercialOffers", "adminUpsertPrice",
]
const load = new Function("rpc", "requireSession", source + "\nreturn {" + methods.join(",") + "}")

test("admin RPCs preserve routes, payloads, tokens and result shapes", async () => {
  const routes = [
    "admin_fetch_price_health", "admin_fetch_price_alert_summary", "admin_fetch_membership_readiness",
    "admin_fetch_commercial_candidates", "admin_fetch_commercial_validation", "admin_fetch_affiliate_reports",
    "admin_fetch_commercial_offers", "admin_upsert_commercial_offer", "admin_upsert_affiliate_report", "admin_bulk_upsert_commercial_offers",
    "admin_upsert_price", "admin_save_unlisted_shelf_price",
  ]
  const calls = []
  const row = { id: "fixture" }
  const functions = load(async (...args) => { calls.push(args); return [row] }, async () => ({ access_token: "admin-token" }))
  const payload = { product_id: "fixture", store_id: "shop", price_yen: 100 }
  const unlisted = { barcode: "4987241155712", id: "retry", store_id: "shop", price_yen: 100 }
  await assert.rejects(functions.adminUpsertPrice({ ...payload, price_yen: 1.5 }), /price_yen/)
  const results = await Promise.all(methods.map(name => functions[name](payload)))
  assert.deepEqual(results, [row, row, row, [row], row, row, ...Array(5).fill([row])])
  await functions.adminUpsertPrice(unlisted)
  assert.deepEqual(calls, routes.map((route, index) => [route, { payload: index === 11 ? unlisted : payload }, "admin-token"]))
})

test("missing optional migrations return empty data while access errors propagate", async () => {
  const session = async () => ({ access_token: "admin-token" })
  const missing = load(async () => { throw Object.assign(new Error("missing RPC"), { code: "PGRST202" }) }, session)
  assert.deepEqual(await missing.adminFetchPriceHealth(), {})
  assert.deepEqual(await missing.adminFetchCommercialCandidates(), [])
  const denied = new Error("permission denied for admin_fetch_price_health")
  const protectedApi = load(async () => { throw denied }, session)
  await assert.rejects(protectedApi.adminFetchPriceHealth(), error => error === denied)
})
