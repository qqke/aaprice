import { appPath } from "./paths.mjs"
import Tesseract from "tesseract.js/dist/tesseract.esm.min.js"
import workerPath from "tesseract.js/dist/worker.min.js?url"
import corePath from "tesseract.js-core/tesseract-core-lstm.wasm.js?url"

export async function createShelfPriceWorker() {
  let rejectStartup
  const failed = new Promise((_, reject) => { rejectStartup = reject })
  const starting = Tesseract.createWorker("eng", 1, {
    workerPath,
    corePath,
    langPath: new URL(appPath("/ocr/"), window.location.origin).href,
    workerBlobURL: false,
    // Tesseract can report a model-load error without settling createWorker.
    errorHandler: rejectStartup,
  })
  const timeout = setTimeout(() => rejectStartup(new Error("OCR startup timed out")), 30_000)
  let worker
  try {
    worker = await Promise.race([starting, failed])
    await worker.setParameters({
      tessedit_pageseg_mode: Tesseract.PSM.SPARSE_TEXT,
      tessedit_char_whitelist: "0123456789,. ",
    })
    return worker
  } catch (error) {
    if (worker) await worker.terminate()
    else starting.then((lateWorker) => lateWorker.terminate()).catch(() => {})
    throw error
  } finally {
    clearTimeout(timeout)
  }
}
