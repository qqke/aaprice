import assert from "node:assert/strict"
import { mkdtemp, readdir, readFile, rmdir, unlink } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import test from "node:test"
import { gzipSync } from "node:zlib"
import { catalogRequests, contentFile } from "../scripts/lib/catalog-requests.mjs"

const origin = "https://catalog.test"
const robots = "User-agent: *\nDisallow: /private"

async function temporaryCache(t) {
  const cache = await mkdtemp(join(tmpdir(), "aaprice-catalog-"))
  t.after(async () => {
    for (const filename of await readdir(cache)) await unlink(join(cache, filename))
    await rmdir(cache)
  })
  return cache
}

test("catalog loaders keep existing cache filenames and respect source boundaries", async (t) => {
  const cache = await temporaryCache(t)
  const url = origin + "/public.xml.gz"
  const fetch = t.mock.method(globalThis, "fetch", async (target) => {
    if (target === origin + "/robots.txt") return new Response(robots)
    assert.equal(target, url)
    return new Response(gzipSync("税込価格"))
  })
  const fileName = contentFile("txt")
  const { load } = await catalogRequests(origin, cache, { fileName })
  assert.equal(await load(url), "税込価格")
  assert.equal(await readFile(join(cache, fileName(url)), "utf8"), "税込価格")
  assert.equal(await load(url), "税込価格")
  await assert.rejects(load(origin + "/private"), /disallowed/)
  await assert.rejects(load("https://unrelated.test/public.xml.gz"), /disallowed/)
  const offline = await catalogRequests(origin, cache, { fileName, offline: true })
  assert.equal(await offline.load(url), "税込価格")
  await assert.rejects(offline.load(origin + "/missing"), /Missing offline cache/)
  assert.equal(fetch.mock.callCount(), 3)
})

test("the stop policy records failures and does not read additional pages after a refusal", async (t) => {
  const cache = await temporaryCache(t)
  const failures = []
  const fetch = t.mock.method(globalThis, "fetch", async (target) => {
    if (target.endsWith("/robots.txt")) return new Response("", { status: 404 })
    return new Response("", { status: 403 })
  })
  const { load, parallel, isBlocked } = await catalogRequests(origin, cache, { failures, failureField: "reason", rateLimit: "stop" })
  await parallel(["first", "second", "third"], key => load(origin + "/" + key, key), 1)
  assert.equal(fetch.mock.callCount(), 2)
  assert.equal(isBlocked(), true)
  assert.deepEqual(failures, [{ item: "first", reason: "HTTP 403: " + origin + "/first" }])
})
