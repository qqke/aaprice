import assert from "node:assert/strict"
import test from "node:test"
test("store search preserves literal terms, coordinates, ID quoting and pagination", async t => {
  globalThis.__APriceConfig = { supabaseUrl: "https://catalog.example", supabaseAnonKey: "fixture" }
  t.after(() => { delete globalThis.__APriceConfig })
  const api = await import("../src/lib/aprice-api.mjs")
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const name = url.pathname.split("/").at(-1)
    const body = options.body ? JSON.parse(options.body) : { query: {
      id: url.searchParams.get("id"), limit: Number(url.searchParams.get("limit")),
    } }
    calls.push({ name, body })
    return Response.json(name === "search_public_stores" ? [{ id: "global-store" }] : [])
  })
  assert.deepEqual(await api.searchStores(' 名称%_"(), ', 900, 30, { location: {lat:35,lng:139}, physicalOnly:true }), [{ id: "global-store" }])
  assert.deepEqual(calls[0], { name:"search_public_stores", body:{payload:{query:'名称%_"(),',limit:500,offset:30,physical_only:true,lat:35,lng:139}} })
  await api.searchStores("", 30, -1, { location:{lat:null,lng:null} })
  assert.equal(calls[1].body.payload.lat, undefined)
  assert.equal(calls[1].body.payload.offset, 0)
  assert.deepEqual(await api.fetchStoresByIds([]), [])
  assert.equal(calls.length, 2)
  await api.fetchStoresByIds(['s"1', 's"1', ""])
  assert.equal(calls[2].body.query.limit, 1)
  assert.equal(calls[2].body.query.id, 'in.("s\\"1")')
  await api.fetchStoresByIds(Array.from({length:501},(_,i)=>`store-${i}`))
  assert.deepEqual(calls.slice(3).map(call=>call.body.query.limit),[100,100,100,100,100,1])
})
