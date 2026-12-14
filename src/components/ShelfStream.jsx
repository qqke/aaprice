import { useEffect, useRef, useState } from "react"
import { cameraErrorMessage, getBarcodeCrop } from "@/lib/barcode-scanner.mjs"
import { captureBounds, locateInPhoto } from "@/lib/live-price.mjs"
import { createShelfReader } from "@/lib/admin-shelf-scan.mjs"

export default function ShelfStream({ recent, onCapture, onSample, onStop }) {
  const list = useRef(null)
  const newest = recent[0]?.id
  useEffect(() => { list.current.scrollTop = 0 }, [newest])
  const [wide, setWide] = useState(false)
  const [pace, setPace] = useState(null)
  const [paused, setPaused] = useState(false)
  const pause = useRef(false)
  const [torch, setTorch] = useState(null)
  const videoRef = useRef(null)
  const guideRef = useRef(null)
  const callbacks = useRef({ onCapture, onSample, onStop })
  callbacks.current = { onCapture, onSample, onStop }
  const [message, setMessage] = useState("正在启动后置相机…")

  useEffect(() => {
    const video = videoRef.current
    const canvas = document.createElement("canvas")
    const photo = document.createElement("canvas")
    const photoCtx = photo.getContext("2d", { alpha: false })
    const startedAt = performance.now()
    let count = 0
    function updatePace() {
      if (count) setPace({ count, rate: Math.round(count * 60000 / Math.max(1000, performance.now() - startedAt)) })
    }
    const paceTimer = setInterval(updatePace, 5000)
    let stream, timer, lastCode = "", stopped = false
    function stop(message) {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      clearInterval(paceTimer)
      stream?.getTracks().forEach((track) => track.stop())
      video.srcObject = null
      if (message) callbacks.current.onStop(message)
    }
    const onHidden = () => { if (document.hidden) stop("切到后台，连续扫描已停止。") }
    const onExit = () => stop("连续扫描已停止。")
    document.addEventListener("visibilitychange", onHidden)
    window.addEventListener("pagehide", onExit)

    async function start() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          stop("浏览器无法打开相机，请使用 HTTPS 页面，或选择照片。")
          return
        }
        stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: {
          facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 },
        } })
        if (stopped) { stream.getTracks().forEach((track) => track.stop()); return }
        stream.getVideoTracks()[0]?.addEventListener("ended", onExit, { once: true })
        video.srcObject = stream
        await video.play()
        const track = stream.getVideoTracks()[0]
        const caps = track?.getCapabilities?.()
        if (caps?.torch) setTorch(false)
        if (caps?.focusMode?.includes("continuous")) {
          try { await track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }) } catch {}
        }
        if (stopped) return
        const read = await createShelfReader({ live: true })
        const ctx = canvas.getContext("2d", { willReadFrequently: true })
        async function tick() {
          if (stopped) return
          if (pause.current) { timer = setTimeout(tick, 120); return }
          const started = performance.now()
          let interval = 145
          try {
            const crop = getBarcodeCrop(video.videoWidth, video.videoHeight,
              video.getBoundingClientRect(), guideRef.current.getBoundingClientRect())
            if (crop && video.readyState >= 2) {
              const scale = Math.min(1, 1440 / Math.max(crop.width, crop.height))
              const width = Math.max(1, Math.round(crop.width * scale))
              const height = Math.max(1, Math.round(crop.height * scale))
              if (canvas.width !== width) canvas.width = width
              if (canvas.height !== height) canvas.height = height
              const bounds = captureBounds(crop, video.videoHeight, video.videoWidth)
              const photoHeight = Math.round(bounds.height * scale)
              const photoWidth = Math.round(bounds.width * scale)
              if (photo.width !== photoWidth) photo.width = photoWidth
              if (photo.height !== photoHeight) photo.height = photoHeight
              const frameTime = video.currentTime
              photoCtx.drawImage(video, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, photoWidth, photoHeight)
              ctx.drawImage(photo, Math.round(bounds.left * scale), Math.round(bounds.top * scale), width, height, 0, 0, width, height)
              const { code, message, barcode: anchor } = await read(canvas)
              const barcode = locateInPhoto(anchor, bounds, crop)
              const source = barcode ? photo : canvas
              if (stopped) return
              if (pause.current) { timer = setTimeout(tick, 120); return }
              if (!code) {
                if (lastCode) interval = 55
                lastCode = ""
                setMessage(message)
              } else if (lastCode !== code) {
                interval = 55
                const result = callbacks.current.onCapture(code, source, barcode, frameTime)
                if (result.accepted) lastCode = code
                if (result.added) { count++; updatePace() }
                setMessage(result.message)
              } else {
                const feedback = callbacks.current.onSample(code, source, barcode, frameTime)
                if (feedback) { interval = feedback.done ? 145 : 55; setMessage(feedback.message) }
              }
            }
          } catch {
            if (!stopped) setMessage("当前画面识别失败，请移近价签或使用拍照。")
          }
          if (!stopped) timer = setTimeout(tick, Math.max(30, interval - (performance.now() - started)))
        }
        await tick()
      } catch (error) {
        stop(cameraErrorMessage(error))
      }
    }
    void start()
    return () => {
      document.removeEventListener("visibilitychange", onHidden)
      window.removeEventListener("pagehide", onExit)
      stop()
    }
  }, [])

  return <div className="capture-camera">
    <div className="relative aspect-square min-h-[min(65svh,20rem)] max-h-[65svh] overflow-hidden rounded-2xl bg-black sm:aspect-[16/10] sm:min-h-0 sm:max-h-none">
      <video ref={videoRef} autoPlay playsInline muted className="absolute inset-0 size-full object-cover" aria-label="连续扫描相机" />
      <div ref={guideRef} style={{ width: wide ? "88%" : "68%", aspectRatio: wide ? "1" : "1.23", maxHeight: wide ? "86%" : "68%" }}
        className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-xl border-2 border-white/90 shadow-[0_0_0_999px_#0007]" />
      <span className="pointer-events-none absolute left-1/2 top-2 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/70 px-3 py-1 text-xs font-medium text-white">对准一张价签 · 条码靠下，价格在上</span>
    </div>
    <section aria-label="本轮最近扫描" className="shrink-0">
      <div className="flex items-center justify-between text-xs text-white/75">
        <span>最近扫描 · 含税价</span>
        <span className="tabular-nums">{pace ? pace.count + " 件 · " + pace.rate + " 件/分" : "等待扫码"}</span>
      </div>
      <ol ref={list} aria-live="polite" aria-relevant="additions text" className="capture-history mt-1 overflow-y-auto overscroll-contain rounded-xl bg-white/5">
        {!recent.length && <li className="grid h-full place-items-center text-sm text-white/65">扫码后在这里核对条码和价格</li>}
        {recent.map(row => <li key={row.id} className="flex items-center justify-between gap-2 border-b border-white/10 px-3 text-sm tabular-nums first:bg-white/10">
          <span className="truncate font-mono"><span className="text-white/70">{row.code.slice(0,-4)}</span><strong>{row.code.slice(-4)}</strong></span>
          {row.price ? <strong className="shrink-0 text-lg text-teal-200">✓ ¥{Number(row.price).toLocaleString("ja-JP")}</strong>
            : row.priceMessage ? <span className="shrink-0 text-amber-300">待复核</span>
            : <span className="shrink-0 text-white/80">后台识价中…</span>}
        </li>)}
      </ol>
    </section>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="min-h-11 rounded-full bg-white/15 px-4" aria-pressed={wide}
        onClick={() => setWide(value => !value)}>{wide ? "缩小框" : "放大框"}</button>
      <button type="button" className="min-h-11 rounded-full bg-white/15 px-5" onClick={() => { pause.current = !paused; setPaused(!paused) }}>{paused ? "继续" : "暂停"}</button>
      {torch !== null && <button type="button" className="min-h-11 rounded-full bg-white/15 px-4" aria-pressed={torch} onClick={async () => {
        try { await videoRef.current.srcObject.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: !torch }] }); setTorch(!torch) }
        catch { setMessage("此设备无法控制补光灯") }
      }}>补光</button>}
    </div>
    <p role="status" className="min-h-11 rounded-xl bg-muted px-3 py-3 text-sm font-medium" aria-live="polite">{paused ? "采集已暂停" : message}</p>
  </div>
}
