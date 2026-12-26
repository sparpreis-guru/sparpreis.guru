'use strict'

// Standalone transport diagnostics. Run inside the production Node container.
// No installs, application changes, cache writes, or retries.
const { createRequire } = require('node:module')
const { channel } = require('node:diagnostics_channel')
const { setTimeout: sleep } = require('node:timers/promises')
const { parseArgs } = require('node:util')
const https = require('node:https')
const path = require('node:path')
const { createGunzip, createInflate, createBrotliDecompress } = require('node:zlib')

const profiles = [
  { name: 'current-tls13-http1', h2: false, tls: { minVersion: 'TLSv1.3' } },
  { name: 'default-http1', h2: false, tls: {} },
  { name: 'default-http2', h2: true, tls: {} },
  { name: 'tls13-http2', h2: true, tls: { minVersion: 'TLSv1.3' } },
  { name: 'previous-classical-http1', h2: false, tls: { ecdhCurve: 'X25519:P-256:P-384' } },
  { name: 'classical-tls13-http1', h2: false, tls: { minVersion: 'TLSv1.3', ecdhCurve: 'X25519:P-256:P-384' } },
]

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    profile: { type: 'string' },
    endpoint: { type: 'string', default: 'station' },
    date: { type: 'string' },
    client: { type: 'string', default: 'auto' },
    family: { type: 'string', default: '4' },
    list: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
})
if (values.list || values.help) {
  console.log('Usage: node bahn-prod-check.cjs [station-id-or-name] [--profile NAME] [--client auto|native|undici] [--family 4|6]')
  console.log('Price endpoint: node bahn-prod-check.cjs --endpoint price --date YYYY-MM-DD [--profile NAME]')
  console.log(JSON.stringify(profiles, null, 2))
  process.exit(0)
}
const isPrice = values.endpoint === 'price'
const validDate = /^\d{4}-\d{2}-\d{2}$/.test(values.date ?? '') &&
  !Number.isNaN(Date.parse(values.date)) &&
  new Date(values.date).toISOString().slice(0, 10) === values.date
if (positionals.length > 1 ||
  !['station', 'price'].includes(values.endpoint) ||
  !['auto', 'native', 'undici'].includes(values.client) ||
  !['4', '6'].includes(values.family) ||
  (values.profile && !profiles.some(p => p.name === values.profile)) ||
  (isPrice && (!validDate || positionals.length > 0))) {
  console.error('Invalid arguments. Use --list.')
  process.exit(2)
}

const appRequire = createRequire(path.join(process.cwd(), 'package.json'))
const family = Number(values.family)
let undici = null
let undiciVersion = null
if (values.client !== 'native') {
  try {
    undici = appRequire('undici')
    undiciVersion = appRequire('undici/package.json').version
  } catch {
    if (!undici) {
      if (values.client === 'undici') {
        console.error('Requested external Undici client is unavailable.')
        process.exit(2)
      }
      console.error('External Undici unavailable; using native Node HTTPS (HTTP/1.1 only).')
    }
  }
}

const query = positionals[0] || '8000115'
const url = new URL(isPrice
  ? 'https://www.bahn.de/web/api/angebote/tagesbestpreis'
  : 'https://www.bahn.de/web/api/reiseloesung/orte')
if (!isPrice) url.search = new URLSearchParams({ suchbegriff: query, typ: 'ALL', limit: '10' })
const headers = isPrice ? {
  Accept: 'application/json',
  'Content-Type': 'application/json; charset=utf-8',
  'Accept-Encoding': 'gzip',
  Origin: 'https://www.bahn.de',
  Referer: 'https://www.bahn.de/buchung/fahrplan/suche',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:137.0) Gecko/20100101 Firefox/137.0',
  Connection: 'close',
} : {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Accept: 'application/json',
  'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8',
  Referer: 'https://www.bahn.de/',
}
// Public station identifiers documented in the failing production request.
// Explicit test date supplied by the operator rather than server-local date logic.
const requestBody = isPrice ? JSON.stringify({
  abfahrtsHalt: 'A=1@O=Fulda@X=9684169@Y=50554902@U=80@L=8000115@i=U×008005637@',
  anfrageZeitpunkt: values.date + 'T08:00:00',
  ankunftsHalt: 'A=1@O=Berlin Hbf@X=13369549@Y=52525589@U=80@L=8011160@i=U×008065969@',
  ankunftSuche: 'ABFAHRT',
  klasse: 'KLASSE_2',
  produktgattungen: ['ICE', 'EC_IC', 'IR', 'REGIONAL', 'SBAHN', 'BUS', 'SCHIFF', 'UBAHN', 'TRAM', 'ANRUFPFLICHTIG'],
  reisende: [{
    typ: 'ERWACHSENER',
    ermaessigungen: [{ art: 'KEINE_ERMAESSIGUNG', klasse: 'KLASSENLOS' }],
    alter: [],
    anzahl: 1,
  }],
  schnelleVerbindungen: true,
  sitzplatzOnly: false,
  bikeCarriage: false,
  reservierungsKontingenteVorhanden: false,
  nurDeutschlandTicketVerbindungen: false,
  deutschlandTicketVorhanden: false,
}) : undefined

const selected = values.profile ? profiles.filter(p => p.name === values.profile) : profiles
console.log(JSON.stringify({
  platform: process.platform, arch: process.arch, node: process.version,
  openssl: process.versions.openssl, bundledUndici: process.versions.undici,
  externalUndici: undiciVersion, client: undici ? 'undici' : 'node:https',
  family,
  endpoint: values.endpoint,
  ...(isPrice ? { route: 'Fulda - Berlin Hbf', date: values.date } : { query }),
  profiles: selected.map(p => p.name),
}))

function transport(socket) {
  return {
    remoteAddress: socket.remoteAddress,
    tls: socket.getProtocol?.(),
    alpn: socket.alpnProtocol || 'none',
    cipher: socket.getCipher?.()?.name,
    certificateVerified: socket.authorized === true,
  }
}

async function collect(stream, limit) {
  if (!stream) return { text: '', truncated: false }
  const chunks = []
  let length = 0
  let truncated = false
  for await (const chunk of stream) {
    const bytes = Buffer.from(chunk)
    const remaining = limit - length
    if (bytes.length > remaining) {
      chunks.push(bytes.subarray(0, remaining))
      truncated = true
      break
    }
    chunks.push(bytes)
    length += bytes.length
  }
  return { text: Buffer.concat(chunks).toString('utf8'), truncated }
}

async function summarize(result, body) {
  const ok = result.status >= 200 && result.status < 300
  const { text, truncated } = await collect(body, ok ? (isPrice ? 8 * 1024 * 1024 : 262144) : 8192)
  if (!ok) {
    result.opsBlocked = text.includes('OPS_BLOCKED') ? true : truncated ? null : false
    return
  }
  if (truncated) {
    result.error = 'Response exceeded diagnostic limit'
    return
  }
  const stations = JSON.parse(text)
  if (isPrice) {
    const intervals = Array.isArray(stations?.intervalle) ? stations.intervalle : []
    result.intervals = intervals.length
    result.pricedIntervals = intervals.filter(interval => Number(interval?.preis?.betrag) > 0).length
    result.success = result.pricedIntervals > 0
    return
  }
  const valid = Array.isArray(stations) ? stations.filter(s => s?.extId && s?.name) : []
  result.stationHits = valid.length
  result.matchingStationHits = /^\d+$/.test(query) ? valid.filter(s => String(s.extId) === query).length : null
  result.success = valid.length > 0 && (result.matchingStationHits === null || result.matchingStationHits > 0)
}

async function probeUndici(profile, result) {
  const agent = new undici.Agent({ allowH2: profile.h2, connect: { family, ...profile.tls } })
  const connected = channel('undici:client:connected')
  const onConnected = ({ socket }) => { result.transport = transport(socket) }
  connected.subscribe(onConnected)
  try {
    const requestHeaders = { ...headers }
    // Connection is hop-by-hop and not valid on HTTP/2.
    if (profile.h2 && isPrice) {
      delete requestHeaders.Connection
      result.connectionCloseOmitted = true
    }
    const response = await undici.fetch(url, {
      method: isPrice ? 'POST' : 'GET',
      headers: requestHeaders,
      body: requestBody,
      dispatcher: agent, redirect: 'manual', signal: AbortSignal.timeout(15000),
    })
    result.status = response.status
    result.contentType = response.headers.get('content-type')
    result.server = response.headers.get('server')
    await summarize(result, response.body)
  } finally {
    connected.unsubscribe(onConnected)
    await agent.destroy()
  }
}

async function probeNative(profile, result) {
  const response = await new Promise((resolve, reject) => {
    const req = https.request(url, {
      method: isPrice ? 'POST' : 'GET',
      headers: isPrice ? { ...headers, 'Content-Length': Buffer.byteLength(requestBody) } : headers,
      family, agent: false, ...profile.tls, signal: AbortSignal.timeout(15000),
    }, resolve)
    req.on('error', reject)
    req.end(requestBody)
  })
  result.transport = transport(response.socket)
  result.status = response.statusCode
  result.contentType = response.headers['content-type'] ?? null
  result.server = response.headers.server ?? null
  const encoding = response.headers['content-encoding']
  const decoder = encoding === 'gzip' ? createGunzip()
    : encoding === 'deflate' ? createInflate()
    : encoding === 'br' ? createBrotliDecompress()
    : null
  try {
    if (decoder) response.on('error', error => decoder.destroy(error))
    await summarize(result, decoder ? response.pipe(decoder) : response)
  } finally {
    response.destroy()
    decoder?.destroy()
  }
}

async function main() {
  const results = []
  let requests = 0
  for (const profile of selected) {
    if (!undici && profile.h2) {
      console.log(JSON.stringify({ profile: profile.name, skipped: 'External Undici unavailable' }))
      continue
    }
    if (requests++) await sleep(3500)
    const result = { profile: profile.name, success: false }
    const start = performance.now()
    try {
      if (undici) await probeUndici(profile, result)
      else await probeNative(profile, result)
    } catch (error) {
      result.error = error.message
      result.code = error.cause?.code ?? error.code
      result.detail = error.cause?.message
    }
    result.durationMs = Math.round(performance.now() - start)
    results.push(result)
    console.log(JSON.stringify(result))
    if (result.status === 429 || ['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EACCES'].includes(result.code)) {
      console.log(JSON.stringify({ stopped: true, reason: result.status === 429 ? 'rate-limit' : result.code }))
      break
    }
  }
  const working = results.filter(r => r.success).map(r => r.profile)
  console.log(JSON.stringify({ working, tested: results.length, total: selected.length }))
  if (!working.length) process.exitCode = 1
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
