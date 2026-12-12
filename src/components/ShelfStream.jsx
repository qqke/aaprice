import { useEffect, useRef, useState } from "react"
import { cameraErrorMessage, getBarcodeCrop } from "@/lib/barcode-scanner.mjs"
import { createShelfReader } from "@/lib/admin-shelf-scan.mjs"

export default function ShelfStream({ onCapture, onSample, onStop }) {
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
        if (stream.getVideoTracks()[0]?.getCapabilities?.().torch) setTorch(false)
        if (stopped) return
        const read = await createShelfReader()
        const ctx = canvas.getContext("2d", { willReadFrequently: true })
        async function tick() {
          if (stopped) return
          if (pause.current) { timer = setTimeout(tick, 120); return }
          const started = performance.now()
          let interval = 320
          try {
            const crop = getBarcodeCrop(video.videoWidth, video.videoHeight,
              video.getBoundingClientRect(), guideRef.current.getBoundingClientRect())
            if (crop && video.readyState >= 2) {
              const scale = Math.min(1, 1440 / Math.max(crop.width, crop.height))
              const width = Math.max(1, Math.round(crop.width * scale))
              const height = Math.max(1, Math.round(crop.height * scale))
              if (canvas.width !== width) canvas.width = width
              if (canvas.height !== height) canvas.height = height
              ctx.drawImage(video, crop.x, crop.y, crop.width, crop.height, 0, 0, canvas.width, canvas.height)
              const frameTime = video.getVideoPlaybackQuality?.().totalVideoFrames || video.currentTime
              const { code, message, barcode } = await read(canvas)
              if (stopped) return
              if (pause.current) { timer = setTimeout(tick, 120); return }
              if (!code) {
                lastCode = ""
                setMessage(message)
              } else if (lastCode !== code) {
                interval = 95
                const result = callbacks.current.onCapture(code, canvas, barcode, frameTime)
                if (result.accepted) lastCode = code
                if (result.added) { count++; updatePace() }
                setMessage(result.message)
              } else {
                const feedback = callbacks.current.onSample(code, canvas, barcode, frameTime)
                if (feedback) { interval = feedback.done ? 320 : 95; setMessage(feedback.message) }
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
      <div ref={guideRef} style={{ width: wide ? "94%" : "78%", aspectRatio: wide ? "1" : "1.23", maxHeight: wide ? "90%" : "76%" }}
        className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-xl border-2 border-white/90 shadow-[0_0_0_999px_#0007]" />
      <span className="pointer-events-none absolute left-1/2 top-2 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/70 px-3 py-1 text-xs font-medium text-white">只放一张价签 · 两行价格和条码都入框</span>
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="min-h-11 rounded-full bg-white/15 px-4" aria-pressed={wide}
        onClick={() => setWide(value => !value)}>{wide ? "缩小框" : "放大框"}</button>
      <button type="button" className="min-h-11 rounded-full bg-white/15 px-5" onClick={() => { pause.current = !paused; setPaused(!paused) }}>{paused ? "继续" : "暂停"}</button>
      {torch !== null && <button type="button" className="min-h-11 rounded-full bg-white/15 px-4" aria-pressed={torch} onClick={async () => {
        try { await videoRef.current.srcObject.getVideoTracks()[0].applyConstraints({ advanced: [{ torch: !torch }] }); setTorch(!torch) }
        catch { setMessage("此设备无法控制补光灯") }
      }}>补光</button>}
    {pace && <p className="text-sm tabular-nums">{pace.count} 件 · {pace.rate}/分</p>}
    </div>
    <p role="status" className="min-h-11 rounded-xl bg-muted px-3 py-3 text-sm font-medium" aria-live="polite">{paused ? "采集已暂停" : message}</p>
  </div>
}
