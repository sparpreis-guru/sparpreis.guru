const DATABASE = 'standalone_mobile_probe'

// Use a disposable diagnostic database, never connection-cache.db or the
// direct-connections database. Reopen it to demonstrate actual persistence.
export async function runSqliteProbe(sqlite, token = `${Date.now()}-${Math.random()}`) {
  let connectionOpen = false
  async function open() {
    const db = await sqlite.createConnection(DATABASE, false, 'no-encryption', 1, false)
    connectionOpen = true
    await db.open()
    return db
  }
  async function close() {
    if (connectionOpen) {
      await sqlite.closeConnection(DATABASE, false)
      connectionOpen = false
    }
  }
  try {
    // Discard any stale JS connection handles (not their stored data).
    await sqlite.checkConnectionsConsistency()
    if ((await sqlite.isConnection(DATABASE, false)).result) {
      await sqlite.closeConnection(DATABASE, false)
    }
    let db = await open()
    await db.execute('CREATE TABLE IF NOT EXISTS probe_runs (token TEXT PRIMARY KEY NOT NULL, created_at INTEGER NOT NULL);')
    const before = (await db.query('SELECT COUNT(*) AS count FROM probe_runs')).values?.[0]?.count
    await db.run('INSERT INTO probe_runs (token, created_at) VALUES (?, ?)', [token, Date.now()])
    await close()
    db = await open()
    const row = (await db.query('SELECT token FROM probe_runs WHERE token = ?', [token])).values?.[0]
    const after = (await db.query('SELECT COUNT(*) AS count FROM probe_runs')).values?.[0]?.count
    return { success: row?.token === token && Number(after) === Number(before) + 1, before, after, reopened: true }
  } finally {
    await close()
  }
}
