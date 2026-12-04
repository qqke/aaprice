import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { gunzipSync } from "node:zlib"
import { robotsAllow } from "../crawl-drugstores.mjs"

export const contentFile = extension => url => createHash("sha256").update(url).digest("hex") + "." + extension

export async function catalogRequests(origin, cache, {
  failures, fileName = (_, key) => key, rateLimit = "retry",
  offline = false, charset = "utf-8", headers, failureField = "error",
} = {}) {
  await mkdir(cache, { recursive: true })
  const fetchPage = url => fetch(url, { signal: AbortSignal.timeout(30000), headers })
  const policy = await fetch(`${origin}/robots.txt`, { signal: AbortSignal.timeout(30000) })
  if (!policy.ok && policy.status !== 404) throw Error(`robots HTTP ${policy.status}`)
  const robots = policy.status === 404 ? "" : await policy.text()
  const decoder = new TextDecoder(charset)
  let nextRequest = 0, pauseUntil = 0, interval = 500, workerLimit = 4, blocked = false
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

  async function waitForSlot() {
    do {
      if (blocked) throw Error("Stopped after source refusal")
      const now = Date.now(), start = Math.max(nextRequest, pauseUntil, now)
      nextRequest = start + interval
      if (start > now) await wait(start - now)
    } while (pauseUntil > Date.now() && !blocked)
    if (blocked) throw Error("Stopped after source refusal")
  }

  async function load(url, key) {
    if (new URL(url).origin !== origin || !robotsAllow(robots, url)) throw Error(`Unexpected or disallowed catalog URL: ${url}`)
    const file = `${cache}/${fileName(url, key)}`
    try { return await readFile(file, "utf8") } catch {}
    if (offline) throw Error(`Missing offline cache: ${url}`)
    for (let attempt = 1; attempt <= 3; attempt++) {
      await waitForSlot()
      const response = await fetchPage(url)
      if (rateLimit === "stop" && [403, 429].includes(response.status)) {
        blocked = true
        if (response.status === 429) await wait(30000)
      } else if (response.status === 429) {
        pauseUntil = Math.max(pauseUntil, Date.now() + 10000 * attempt)
        if (rateLimit === "slow") { interval = 1000; workerLimit = 2 }
        await wait(pauseUntil - Date.now())
        continue
      }
      if (!response.ok || new URL(response.url || url).origin !== origin) throw Error(`HTTP ${response.status}: ${url}`)
      const bytes = new Uint8Array(await response.arrayBuffer())
      const body = decoder.decode(url.endsWith(".gz") ? gunzipSync(bytes) : bytes)
      await writeFile(file, body)
      return body
    }
    throw Error(`Rate limited: ${url}`)
  }

  async function parallel(items, run, workers = 2) {
    let cursor = 0
    await Promise.all(Array.from({ length: workers }, async (_, worker) => {
      while (cursor < items.length && !blocked && worker < workerLimit) {
        const item = items[cursor++]
        try { await run(item) }
        catch (error) { failures.push({ item, [failureField]: error.message }) }
      }
    }))
  }

  return { load, parallel, robotsStatus: policy.status, isBlocked: () => blocked }
}
