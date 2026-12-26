import { decodeEanFromCanvas } from "./ean-decoder.mjs"
import { logDiagnostic } from "./logger.mjs"

export function cameraErrorMessage(error) {
  if (["NotAllowedError", "SecurityError"].includes(error?.name)) return "相机权限未开启。请在浏览器设置中允许相机，或选择手动输入、相册。"
  if (error?.name === "NotFoundError") return "没有找到可用相机，请选择手动输入或相册。"
  if (error?.name === "NotReadableError") return "相机可能被其他应用占用，请关闭占用后重试，或选择手动输入。"
  return "相机启动失败，请重试，或选择手动输入、相册。"
}

// Map the visible guide through the preview's centered object-fit: cover crop.
export function getBarcodeCrop(videoWidth, videoHeight, stage, guide) {
  if (![videoWidth, videoHeight, stage?.width, stage?.height, guide?.width, guide?.height].every(value => Number.isFinite(value) && value > 0)) return null
  const scale = Math.max(stage.width / videoWidth, stage.height / videoHeight)
  const x = Math.max(0, Math.floor((guide.left - stage.left + (videoWidth * scale - stage.width) / 2) / scale))
  const y = Math.max(0, Math.floor((guide.top - stage.top + (videoHeight * scale - stage.height) / 2) / scale))
  const width = Math.min(videoWidth - x, Math.round(guide.width / scale))
  const height = Math.min(videoHeight - y, Math.round(guide.height / scale))
  return width > 0 && height > 0 ? { x, y, width, height } : null
}

async function createZxingFallback() {
  try {
    const { BrowserMultiFormatOneDReader } = await import("@zxing/browser")
    const reader = new BrowserMultiFormatOneDReader()
    return (canvas) => {
      try {
        const result = reader.decodeFromCanvas(canvas)
        const points = result.getResultPoints()
        const left = Math.min(...points.map((point) => point.getX()))
        const top = Math.min(...points.map((point) => point.getY()))
        return [{ rawValue: result.getText(), boundingBox: { x: left, y: top, width: Math.max(...points.map((point) => point.getX())) - left, height: 1 } }]
      } catch (error) {
        if (["NotFoundException", "ChecksumException", "FormatException"].includes(error?.getKind?.())) return []
        throw error
      }
    }
  } catch (error) {
    logDiagnostic("scanner", "warn", "zxing_unavailable", { error })
    return null
  }
}

export async function createBarcodeScanner({ live = false } = {}) {
  let native
  const formats = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128"]
  try {
    const supported = await globalThis.BarcodeDetector?.getSupportedFormats()
    if (formats.every((format) => supported?.includes(format))) native = new globalThis.BarcodeDetector({ formats })
  } catch (error) {
    logDiagnostic("scanner", "warn", "barcode_detector_init_failed", { error })
  }
  let zxingDetect
  let zxingAttempted = false
  return {
    async detect(canvas) {
      if (native) {
        try {
          const hits = await native.detect(canvas)
          // Album scans retry the rotated original before any additional work.
          if (hits.length || !live) return hits
        } catch (error) {
          native = null
          logDiagnostic("scanner", "warn", "barcode_detector_failed", { error })
        }
      }
      const fast = decodeEanFromCanvas(canvas, { requireConsensus: live })
      // Don't load a second large decoder just because an Android frame was blank.
      if (fast.length || native) return fast
      if (!zxingAttempted) {
        zxingAttempted = true
        zxingDetect = await createZxingFallback()
      }
      return zxingDetect ? zxingDetect(canvas) : []
    },
  }
}

export async function loadScanImage(file) {
  if (!file || !Number.isFinite(file.size)) throw new TypeError("请提供有效的图片文件。")
  if (file.size > 20 * 1024 * 1024) throw new Error("图片不能超过 20 MB，请选择较小的图片。")
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    try { await image.decode() } catch { throw new Error("无法读取这张图片，请选择 JPG、PNG 或其他浏览器支持的图片。") }
    if (!image.naturalWidth || !image.naturalHeight) throw new Error("图片尺寸无效，请选择清晰的条码图片。")
    const scale = Math.min(1, 2048 / Math.max(image.naturalWidth, image.naturalHeight))
    const width = Math.max(1, Math.round(image.naturalWidth * scale))
    const height = Math.max(1, Math.round(image.naturalHeight * scale))
    const snapshot = document.createElement("canvas")
    snapshot.width = width
    snapshot.height = height
    snapshot.getContext("2d", { willReadFrequently: true }).drawImage(image, 0, 0, width, height)
    return snapshot
  } finally {
    URL.revokeObjectURL(url)
  }
}

export async function scanBarcodeImage(file) {
  const original = await loadScanImage(file)
  const scanner = await createBarcodeScanner()
  for (const rotated of [false, true]) {
    const snapshot = rotated ? rotateScanImage(original) : original
    try {
      const results = (await scanner.detect(snapshot)).filter((item) => /^\d{8}$|^\d{12,14}$/.test(item.rawValue))
      if (results.length > 1) throw new Error("图片中有多个条码，请裁剪到一个商品后重试。")
      if (results.length) return { ...results[0], snapshot }
    } catch (error) {
      if (rotated) snapshot.width = snapshot.height = 0
      throw error
    }
    if (rotated) snapshot.width = snapshot.height = 0
  }
  original.width = original.height = 0
  throw new Error("没有识别到商品条形码，请选择清晰的条码图片，或手动输入 JAN 码。")
}

export function rotateScanImage(original) {
  const { width, height } = original
  if (!width || !height) throw new RangeError("rotateScanImage requires non-zero canvas dimensions")
  const snapshot = document.createElement("canvas")
  snapshot.width = height
  snapshot.height = width
  const context = snapshot.getContext("2d")
  context.translate(snapshot.width, 0)
  context.rotate(Math.PI / 2)
  context.drawImage(original, 0, 0)
  return snapshot
}
