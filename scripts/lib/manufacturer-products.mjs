// Keep the last equivalent record. Once a JAN conflicts, later rows stay excluded.
export function uniqueProducts(products) {
  const rows = new Map(), conflicts = new Set(), excluded = []
  const exclude = row => excluded.push({ ...row, reason: 'Conflicting JAN identity' })
  for (const row of products) {
    const key = row.barcode.padStart(14, '0')
    const previous = rows.get(key)
    if (conflicts.has(key)) exclude(row)
    else if (previous && (previous.name !== row.name || previous.pack !== row.pack)) {
      rows.delete(key)
      conflicts.add(key)
      exclude(previous)
      exclude(row)
    } else rows.set(key, row)
  }
  return { rows: [...rows.values()], excluded }
}
