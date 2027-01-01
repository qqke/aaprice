import "@/styles/shelf-viewfinder.css"
import { useEffect, useRef, useState } from "react"
import { cameraErrorMessage, getBarcodeCrop } from "@/lib/barcode-scanner.mjs"
import { captureBounds, createShelfTracker, locateInPhoto } from "@/lib/live-price.mjs"
import { createShelfReader } from "@/lib/admin-shelf-scan.mjs"

export default function ShelfStream({ renderReview, recent, review, checking, onCapture, onSample, onStop }) {
  const list = useRef(null)
  const newest = recent[0]?.id
  useEffect(() => { list.current.scrollTop = 0 }, [newest])
  const [wide, setWide] = useState(true)
  const [paused, setPaused] = useState(false)
  const pause = useRef(false)
  const dialog = useRef(null)
  const [editing, setEditing] = useState(null)
  function openReview(row) {
    if (row.attempted) return
    pause.current = true
    setEditing(row)
    dialog.current.showModal()
  }
  const [torch, setTorch] = useState(null)
  const [switching, setSwitching] = useState(false)
  const videoRef = useRef(null)
  const guideRef = useRef(null)
  const callbacks = useRef({ onCapture, onSample, onStop, recent })
  callbacks.current = { onCapture, onSample, onStop, recent }
  const [message, setMessage] = useState("正在启动后置相机…")

  async function toggleTorch() {
    const track = videoRef.current?.srcObject?.getVideoTracks()[0]
    if (!track || switching) return
    setSwitching(true)
    try {
      await track.applyConstraints({ advanced: [{ torch: !torch }] })
      const actual = track.getSettings?.().torch ?? !torch
      setTorch(actual)
      if (actual === torch) setMessage("此设备未能切换补光灯")
    } catch { setMessage("此设备无法控制补光灯") }
    finally { setSwitching(false) }
  }

  useEffect(() => {
    const video = videoRef.current
    const canvas = document.createElement("canvas")
    const photo = document.createElement("canvas")
    const photoCtx = photo.getContext("2d", { alpha: false })
    let stream, timer, frameRequest, duplicate = false, stopped = false
    const tracker = createShelfTracker()
    let retries = 0, capturedAt = 0
    function stop(message) {
      if (stopped) return
      stopped = true
      clearTimeout(timer)
      if (frameRequest != null) video.cancelVideoFrameCallback(frameRequest)
      stream?.getTracks().forEach((track) => track.stop())
      video.srcObject = null
      canvas.width = canvas.height = photo.width = photo.height = 0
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
        let caps
        try { caps = track?.getCapabilities?.() } catch { /* Camera can still stream. */ }
        if (caps?.torch) setTorch(Boolean(track.getSettings?.().torch))
        if (caps?.focusMode?.includes("continuous")) {
          try { await track.applyConstraints({ advanced: [{ focusMode: "continuous" }] }) } catch {}
        }
        if (stopped) return
        const read = await createShelfReader({ live: true })
        const ctx = canvas.getContext("2d", { willReadFrequently: true })
        // Decode at most once per presented frame. Shorten the gap during a
        // burst, then return to the idle rate if the shelf stops changing.
        let activeUntil = 0
        function schedule(delay) {
          if (stopped) return
          if (!video.requestVideoFrameCallback) {
            timer = setTimeout(() => tick(video.currentTime), Math.max(30, delay))
            return
          }
          const due = performance.now() + delay
          function frame(now, metadata) {
            if (stopped) return
            if (now < due) frameRequest = video.requestVideoFrameCallback(frame)
            else void tick(metadata.mediaTime)
          }
          frameRequest = video.requestVideoFrameCallback(frame)
        }
        async function tick(frameTime) {
          if (stopped) return
          if (pause.current) return schedule(120)
          const started = performance.now()
          let interval
          try {
            const crop = getBarcodeCrop(video.videoWidth, video.videoHeight,
              video.getBoundingClientRect(), guideRef.current.getBoundingClientRect())
            if (crop && video.readyState >= 2) {
              if (!tracker.fresh(frameTime)) return schedule(35)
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
              photoCtx.drawImage(video, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, photoWidth, photoHeight)
              ctx.drawImage(photo, Math.round(bounds.left * scale), Math.round(bounds.top * scale), width, height, 0, 0, width, height)
              const { code, message, multiple, barcode: anchor } = await read(canvas)
              const barcode = locateInPhoto(anchor, bounds, crop)
              const source = barcode ? photo : canvas
              if (stopped) return
              if (pause.current) return schedule(120)
              const state = tracker.observe(code, started)
              if (state === "gap") {
                interval = 55
                if (multiple) setMessage(message)
              } else if (state === "empty") {
                setMessage(message)
              } else if (state === "new") {
                activeUntil = started + 1100
                interval = 32
                retries = 0
                capturedAt = started
                const result = callbacks.current.onCapture(code, source, barcode, frameTime)
                duplicate = Boolean(result.duplicate)
                if (result.accepted) tracker.accept(code)
                else interval = 110
                setMessage(result.message)
              } else if (!duplicate) {
                const row = callbacks.current.recent.find(item => item.code === code)
                if (row?.priceMessage && !row.price && !row.priceEdited && !row.attempted) {
                  // Only spend a retry after the previous burst has settled.
                  // Keep conflicting readings for manual review.
                  if (retries >= 2 || row.candidates?.length > 1) {
                    setMessage("请点下方条码核对含税价，或继续扫下一件。")
                    duplicate = true
                  } else {
                    // The lens has been settling while OCR runs. Wait only
                    // for the remaining focus interval, on a fresh exposure.
                    const wait = (row.candidates?.length === 1 ? 120 : 300) - (started - capturedAt)
                    if (wait > 0) {
                      interval = Math.min(100, wait)
                      setMessage("请保持条码和价格同时入框，正在补读。")
                    } else {
                      const result = callbacks.current.onCapture(code, source, barcode, frameTime)
                      if (result.accepted) {
                        retries++
                        capturedAt = started
                        duplicate = Boolean(result.duplicate)
                        activeUntil = started + 1100
                        interval = 32
                      } else interval = 110
                      setMessage(result.message)
                    }
                  }
                } else {
                  const feedback = callbacks.current.onSample(code, source, barcode, frameTime)
                  if (feedback) {
                    if (!feedback.done) interval = 32
                    setMessage(feedback.message)
                  }
                }
              }
            }
          } catch {
            if (!stopped) setMessage("当前画面识别失败，请移近价签或使用拍照。")
          }
          const elapsed = performance.now() - started
          // At 20 fps a 60 ms gate skips the next camera frame. During
          // quick handoffs use it if the last decode left enough headroom.
          // Keep the lower rate on busy phones and timer-based previews.
          const activeInterval = video.requestVideoFrameCallback && elapsed < 18 ? 45 : 60
          interval ??= started < activeUntil ? activeInterval : 110
          schedule(interval - elapsed)
        }
        schedule(0)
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
    <dialog ref={dialog} aria-label="核对扫描价格" onClose={() => {
      pause.current = paused
      setEditing(null)
    }} className="m-auto max-h-[85dvh] w-[94vw] max-w-md overflow-y-auto rounded-2xl bg-background p-3 text-foreground backdrop:bg-black/60">
      <button type="button" className="mb-1 min-h-11 px-3" onClick={() => dialog.current.close()}>取消核对</button>
      {editing && renderReview(editing, () => dialog.current.close())}
    </dialog>
    <div className="capture-stage">
      <video ref={videoRef} autoPlay playsInline muted className="absolute inset-0 size-full object-cover" aria-label="连续扫描相机" />
      <div ref={guideRef} className="capture-guide" data-wide={wide} aria-hidden="true"><i /><i /><i /><i /></div>
      {(!newest || paused) && <span className="pointer-events-none absolute left-1/2 top-2 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/70 px-3 py-1 text-xs font-medium text-white">{paused ? "已暂停" : "对准一张价签 · 条码和价格都入框"}</span>}
    </div>
    <section aria-label="本轮最近扫描" className="min-w-0 shrink-0">
      <ol ref={list} aria-live="polite" aria-relevant="additions text" className="capture-history">
        {!recent.length && <li className="grid h-full place-items-center text-sm text-white/70">扫到后点条码可核对含税价</li>}
        {recent.map((row, i) => {
          const candidate = row.priceMessage ? row.candidates?.length === 1 && row.candidates[0]
            : checking[row.id]
          const yen = amount => "¥" + Number(amount).toLocaleString("ja-JP")
          return <li key={row.id} data-id={row.id}>
            <button type="button" className="capture-item" disabled={row.attempted} aria-label={"核对条码 " + row.code}
              onClick={() => openReview(row)}>
            <span className="font-mono">{i === 0 && <span className="sr-only">最新扫描 </span>}{row.code.slice(0,-4)}<strong>{row.code.slice(-4)}</strong></span>
            {row.price ? <strong className="text-teal-200">✓ {yen(row.price)}</strong>
              : row.priceMessage ? <span className="text-amber-300">{row.candidates?.length > 1 ? "多价待复核" : candidate ? yen(candidate) + " 待复核" : "待复核"}</span>
              : !row.live || row.priceEdited ? <span className="text-amber-300">待复核</span>
              : candidate ? <span className="text-amber-200">{yen(candidate)} 识价中</span>
              : <span className="text-white/75">识价中…</span>}
            </button>
          </li>
        })}
      </ol>
    </section>
    <div className="capture-feedback">
      <p role="status">{paused ? "采集已暂停" : message}</p>
      {review && <button type="button" onClick={() => openReview(review)}>去核对 · {review.code.slice(-4)} ›</button>}
    </div>
    <div className="capture-controls">
      <button type="button" aria-pressed={wide} onClick={() => setWide(value => !value)}>{wide ? "缩小框" : "放大框"}</button>
      <button type="button" onClick={() => { pause.current = !paused; setPaused(!paused) }}>{paused ? "继续" : "暂停"}</button>
      {torch !== null && <button type="button" disabled={switching} aria-pressed={torch} aria-label={torch ? "关闭补光灯" : "开启补光灯"}
        onClick={toggleTorch}>{torch ? "关灯" : "补光"}</button>}
      <button type="button" onClick={() => onStop("已停止扫描，可以核对并保存。")}>结束并复核</button>
    </div>
  </div>
}
