import { useEffect, useRef, useState } from "react"
import { cameraErrorMessage, getBarcodeCrop } from "@/lib/barcode-scanner.mjs"
import { createShelfReader } from "@/lib/admin-shelf-scan.mjs"

export default function ShelfStream({ onCapture, onRetry, onStop }) {
  const [pace, setPace] = useState(null)
  const videoRef = useRef(null)
  const guideRef = useRef(null)
  const callbacks = useRef({ onCapture, onRetry, onStop })
  callbacks.current = { onCapture, onRetry, onStop }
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
        if (stopped) return
        const read = await createShelfReader()
        const ctx = canvas.getContext("2d", { willReadFrequently: true })
        async function tick() {
          if (stopped) return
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
              const { code, message, barcode } = await read(canvas)
              if (stopped) return
              if (!code) {
                lastCode = ""
                setMessage(message)
              } else if (lastCode !== code) {
                interval = 150
                const result = callbacks.current.onCapture(code, canvas, barcode)
                if (result.accepted) lastCode = code
                if (result.added) { count++; updatePace() }
                setMessage(result.message)
              } else {
                const feedback = callbacks.current.onRetry(code, canvas, barcode)
                if (feedback) setMessage(feedback)
              }
            }
          } catch {
            if (!stopped) setMessage("当前画面识别失败，请移近价签或使用拍照。")
          }
          if (!stopped) timer = setTimeout(tick, Math.max(70, interval - (performance.now() - started)))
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

  return <div className="space-y-2">
    <div className="relative aspect-video overflow-hidden rounded-xl bg-black">
      <video ref={videoRef} autoPlay playsInline muted className="absolute inset-0 size-full object-cover" aria-label="连续扫描相机" />
      <div ref={guideRef} className="pointer-events-none absolute inset-[6%] rounded-lg border-2 border-white/90" />
    </div>
    {pace && <p className="text-sm tabular-nums">本轮已扫 {pace.count} 件 · {pace.rate} 件/分钟 · 两小时目标需平均保存 84 件/分钟</p>}
    <p className="text-xs text-muted-foreground">让一张价签尽量占满框，条码和较小的含税数字都要清晰；有反光时，稍微改变拍摄角度。</p>
    <p role="status" className="text-sm">{message}</p>
  </div>
}
