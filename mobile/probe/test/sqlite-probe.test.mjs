import assert from 'node:assert/strict'
import test from 'node:test'
import { runSqliteProbe } from '../src/sqlite-probe.mjs'

function fakeSqlite() {
  const rows = new Set()
  const events = []
  let open = false
  return {
    events,
    async checkConnectionsConsistency() {},
    async isConnection() { return { result: false } },
    async createConnection(name, encrypted, mode, version, readonly) {
      assert.equal(name, 'standalone_mobile_probe')
      assert.equal(encrypted, false)
      assert.equal(mode, 'no-encryption')
      assert.equal(version, 1)
      assert.equal(readonly, false)
      assert.equal(open, false)
      open = true
      events.push('create')
      return {
        async open() { events.push('open') },
        async execute() {},
        async run(sql, [token]) { assert.ok(open); rows.add(token) },
        async query(sql, params) {
          assert.ok(open)
          if (sql.includes('COUNT')) return { values: [{ count: rows.size }] }
          return { values: rows.has(params[0]) ? [{ token: params[0] }] : [] }
        },
      }
    },
    async closeConnection() { open = false; events.push('close') },
  }
}

test('writes, closes, reopens and checks the previous row', async () => {
  const sqlite = fakeSqlite()
  assert.deepEqual(await runSqliteProbe(sqlite, 'test1'), { success: true, before: 0, after: 1, reopened: true })
  assert.deepEqual(sqlite.events, ['create', 'open', 'close', 'create', 'open', 'close'])
  assert.deepEqual(await runSqliteProbe(sqlite, 'test2'), { success: true, before: 1, after: 2, reopened: true })
})

test('closes the connection when SQL fails', async () => {
  const sqlite = fakeSqlite()
  const original = sqlite.createConnection
  sqlite.createConnection = async (...args) => {
    const db = await original(...args)
    db.run = async () => { throw new Error('write failed') }
    return db
  }
  await assert.rejects(runSqliteProbe(sqlite, 'test'), /write failed/)
  assert.equal(sqlite.events.at(-1), 'close')
})
