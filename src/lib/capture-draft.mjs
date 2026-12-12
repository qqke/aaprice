// One transaction per change. Keep images out of the frequently updated row index.
export async function openCaptureDraft(user) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open("lowprice-capture", 1)
    request.onupgradeneeded = () => request.result.createObjectStore("drafts")
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const key = String(user)
  const records = await new Promise((resolve, reject) => {
    const store = db.transaction("drafts").objectStore("drafts")
    const request = store.getAll(IDBKeyRange.bound([key], [key, []]))
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
  const rows = records.sort((a,b) => a.order - b.order).map(({row}) => row)
  let saved = new Map(rows.map(row => [row.id, row]))
  let serial = records.at(-1)?.order || 0
  const order = new Map(records.map(item => [item.row.id, item.order]))
  let pending = Promise.resolve()
  return {
    rows,
    save(next) {
      pending = pending.catch(() => {}).then(() => new Promise((resolve, reject) => {
        const tx = db.transaction("drafts", "readwrite")
        const store = tx.objectStore("drafts")
        const current = new Map(next.map(row => [row.id, row]))
        tx.oncomplete = () => { saved = current; resolve() }
        tx.onabort = () => reject(tx.error)
        try {
          for (const [id, row] of current) {
            if (saved.get(id) === row) continue
            if (!order.has(id)) order.set(id, ++serial)
            store.put({ row, order: order.get(id) }, [key, id])
          }
          for (const id of saved.keys()) if (!current.has(id)) store.delete([key, id])
        } catch (error) { tx.abort(); reject(error) }
      }))
      return pending
    },
    close() { pending.then(() => db.close(), () => db.close()) },
  }
}
