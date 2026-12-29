import test from "node:test"
import assert from "node:assert/strict"
import { registerHooks } from "node:module"

test("compact PostgREST reads keep search, review, detail and full export contracts", async t => {
  const hooks = registerHooks({
    resolve(name, context, next) {
      if (name !== "@supabase/supabase-js") return next(name, context)
      const mock = 'export function createClient(){return {auth:{getSession:async()=>({data:{session:{user:{id:"fixture"},access_token:"test"}}})}}}'
      return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(mock) }
    }
  })
  globalThis.__APriceConfig = { supabaseUrl: "https://catalog.example", supabaseAnonKey: "test" }
  t.after(() => { hooks.deregister(); delete globalThis.__APriceConfig })
  const api = await import("../src/lib/aprice-api.mjs?projections")
  let url
  t.mock.method(globalThis, "fetch", async input => {
    url = new URL(input)
    return Response.json(url.pathname.endsWith("/product_submissions") ? [{ id: "draft" }] : [])
  })
  const select = () => url.searchParams.get("select")
  const card = "id,barcode,name,brand,pack,category,image_url"
  await api.searchProducts("", 30, { curated: true })
  assert.equal(url.pathname, "/rest/v1/rpc/fetch_public_ranked_products")
  assert.equal(select(), card)
  await api.searchProducts("目薬", 30, { curated: true })
  assert.equal(select(), card)
  assert.match(url.searchParams.get("or"), /name.ilike/)
  await api.fetchProductById("p")
  assert.equal(select(), card + ",description,needs_details")
  await api.fetchProductByBarcode("4901234567894")
  assert.equal(select(), "id,name,barcode")
  await api.fetchPendingPriceSubmissions()
  assert.equal(select(), "id,product_id,store_id,price_yen,note,created_at,products:product_id(name),stores:store_id(name)")
  await api.fetchProductSubmissions()
  assert.equal(select(), "id,name,brand,barcode,pack,promoted_product_id")
  await api.fetchPersonalLogs("fixture", { limit: 30, offset: 30 })
  assert.match(select(), /purchased_at/)
  assert.ok(!select().includes("*"))
  assert.equal(url.searchParams.get("offset"), "30")
  assert.equal(url.searchParams.get("user_id"), "eq.fixture")
  await api.fetchPersonalLogs("fixture", { full: true })
  assert.equal(select(), "*,products:product_id(*),stores:store_id(*)")
  await api.fetchMyProductSubmissions("fixture")
  assert.equal(select(), "id,name,barcode,created_at,review_status")
  assert.deepEqual(await api.fetchMyProductSubmissions("fixture", 100, 0, { full: true }), [{ id: "draft", tone: "sunset" }])
  assert.equal(select(), "*")
  await api.fetchFavorites("fixture", { full: true })
  assert.equal(select(), "*")
})
