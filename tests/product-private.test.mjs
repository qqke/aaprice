import assert from "node:assert/strict"
import { registerHooks } from "node:module"
import test from "node:test"

test("a favorite beyond the first 200 stays saved and history is scoped before paging", async t => {
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (specifier !== "@supabase/supabase-js") return next(specifier, context)
      const source = 'export function createClient() { return { auth: { getSession: async () => ({ data: { session: { user: { id: "me" }, access_token: "test" } } }) } } }'
      return { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true }
    },
  })
  globalThis.__APriceConfig = { supabaseUrl: "https://example.invalid", supabaseAnonKey: "test" }
  t.after(() => { hook.deregister(); delete globalThis.__APriceConfig })
  const { fetchFavoriteFlags, toggleFavorite, fetchPersonalLogs } = await import("../src/lib/aprice-api.mjs")
  const calls = []
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const { pathname, searchParams } = new URL(url)
    calls.push([options.method, Object.fromEntries(searchParams)])
    return Response.json(pathname.endsWith("favorites") ? [{ id: "201", entity_id: "p201", entity_type: "product" }] : [])
  })
  const flags = await fetchFavoriteFlags("product", ["p201"])
  assert.equal(flags[0].entity_id, "p201")
  assert.equal(calls[0][1].entity_id, 'in.("p201")')
  assert.equal(calls[0][1].entity_type, "eq.product")
  assert.deepEqual(await toggleFavorite("product", "p201", true), { action: "added" })
  await fetchPersonalLogs("me", { productId: "p201", limit: 11, offset: 10 })
  assert.deepEqual(calls.map(([method]) => method), ["GET", "GET", "GET"])
  const history = calls.at(-1)[1]
  assert.equal(history.product_id, "eq.p201")
  assert.equal(history.user_id, "eq.me")
  assert.equal(history.offset, "10")
  assert.equal(history.limit, "11")
  await toggleFavorite("product", "p201", false)
  assert.equal(calls.at(-1)[0], "DELETE")
})
