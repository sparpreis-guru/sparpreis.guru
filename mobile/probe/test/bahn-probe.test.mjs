import assert from 'node:assert/strict'
import test from 'node:test'
import { ORIGIN, runBahnProbe } from '../src/bahn-probe.mjs'

const now = new Date('2026-12-27T23:30:00Z')
const station = extId => [{ extId, id: `test-id-${extId}`, name: 'Test station' }]
const ok = data => ({ status: 201, headers: { 'Content-Type': 'application/json' }, data })

test('all five endpoints, Berlin date, ordered calls and correct request bodies', async () => {
  const requests = []
  const waits = []
  const results = []
  const replies = [
    ok(station('8011160')),
    ok(JSON.stringify(station('8000261'))),
    ok({ intervalle: [{ preis: { betrag: 3990 } }] }),
    ok({ verbindungen: [{ ctxRecon: 'context' }] }),
    ok({ verbindungen: [{ reiseAngebote: [{}] }] }),
  ]
  const report = await runBahnProbe(async req => {
    requests.push(req)
    return replies.shift()
  }, { now, wait: async ms => waits.push(ms), onResult: result => results.push(result) })
  assert.equal(report.success, true)
  assert.equal(report.date, '2027-01-04')
  assert.equal(requests.length, 5)
  assert.deepEqual(waits, [3500, 3500, 3500, 3500])
  assert.deepEqual(results, report.results)
  assert.ok(requests.every(req => new URL(req.url).origin === ORIGIN))
  assert.deepEqual(requests.map(req => req.method), ['GET', 'GET', 'POST', 'POST', 'POST'])
  assert.equal(requests[2].data.abfahrtsHalt, 'test-id-8011160')
  assert.equal(requests[2].data.ankunftsHalt, 'test-id-8000261')
  assert.equal(requests[2].data.anfrageZeitpunkt, '2027-01-04T08:00:00')
  assert.equal(requests[4].data.ctxRecon, 'context')
  assert.ok(report.results.every(result => result.success && result.durationMs >= 0))
  assert.ok(!JSON.stringify(report).includes('test-id-'))
})

for (const [label, response, expectedMarker] of [
  ['blocked', { status: 403, data: { error: 'OPS_BLOCKED' } }, true],
  ['rate limited', { status: 429, data: 'Too many requests' }, false],
  ['invalid response', { status: 200, data: '<html>not JSON</html>' }, undefined],
]) {
  test(`stops immediately without retries: ${label}`, async () => {
    let calls = 0
    const report = await runBahnProbe(async () => { calls++; return response }, { now, wait: async () => assert.fail('Unexpected retry or next request') })
    assert.equal(calls, 1)
    assert.equal(report.success, false)
    assert.equal(report.results[0].opsBlocked, expectedMarker)
    assert.equal(report.results[0].success, false)
  })
}

test('stops on transport errors', async () => {
  const report = await runBahnProbe(async () => { throw new Error('Offline') }, { now, wait: async () => assert.fail('Unexpected wait') })
  assert.equal(report.success, false)
  assert.equal(report.results.length, 1)
  assert.equal(report.results[0].error, 'Offline')
})
