import { createRequire } from 'node:module'
import { channel } from 'node:diagnostics_channel'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import { Agent, fetch as undiciFetch } from 'undici'
import { fetchBahn } from '../app/api/search-prices/bahn-http.ts'

// Manual, bounded interoperability comparison. Fixed configurations only;
// no permutation generator, production retry policy, or address rotation.
const profiles = [
  { name: 'application', application: true },
  { name: 'default-http1', allowH2: false, connect: {} },
  { name: 'default-http2', allowH2: true, connect: {} },
  { name: 'tls13-http1', allowH2: false, connect: { minVersion: 'TLSv1.3' } },
  { name: 'tls13-http2', allowH2: true, connect: { minVersion: 'TLSv1.3' } },
  { name: 'classical-http2', allowH2: true, connect: { ecdhCurve: 'X25519:P-256:P-384' } },
]

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    profile: { type: 'string' },
    list: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
  },
})

if (values.help || values.list) {
  console.log('Usage: node scripts/check-bahn-transport.mjs [station-id-or-name] [--profile NAME]')
  console.log('Without --profile, compare the following fixed configurations:')
  for (const profile of profiles) console.log(JSON.stringify(profile))
  process.exit(0)
}

if (positionals.length > 1 || (values.profile && !profiles.some(p => p.name === values.profile))) {
  console.error('Invalid arguments. Use --list to see the available profiles.')
  process.exit(2)
}

const selected = values.profile
  ? profiles.filter(profile => profile.name === values.profile)
  : profiles
const require = createRequire(import.meta.url)
const query = positionals[0] || '8000115'
const url = new URL('https://www.bahn.de/web/api/reiseloesung/orte')
url.search = new URLSearchParams({ suchbegriff: query, typ: 'ALL', limit: '10' })
const headers = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Accept: 'application/json',
  'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8',
  Referer: 'https://www.bahn.de/',
}

console.log(JSON.stringify({
  node: process.version,
  openssl: process.versions.openssl,
  undici: require('undici/package.json').version,
  query,
  profiles: selected.map(profile => profile.name),
}))

async function readErrorMarker(response) {
  const reader = response.body?.getReader()
  if (!reader) return null
  let remaining = 8192
  const decoder = new TextDecoder()
  let prefix = ''
  try {
    while (remaining > 0) {
      const { done, value } = await reader.read()
      if (done) return false
      prefix += decoder.decode(value.subarray(0, remaining), { stream: true })
      if (prefix.includes('OPS_BLOCKED')) return true
      remaining -= value.length
    }
    return null
  } catch {
    return null
  } finally {
    await reader.cancel().catch(() => {})
  }
}

async function probe(profile) {
  const agent = profile.application ? null : new Agent({
    allowH2: profile.allowH2,
    connect: { family: 4, ...profile.connect },
  })
  const result = { profile: profile.name, transport: null }
  const connected = channel('undici:client:connected')
  const onConnected = ({ socket }) => {
    result.transport = {
      remoteAddress: socket.remoteAddress,
      tls: socket.getProtocol?.(),
      alpn: socket.alpnProtocol || 'none',
      cipher: socket.getCipher?.()?.name,
      certificateVerified: socket.authorized === true,
    }
  }
  connected.subscribe(onConnected)
  const start = performance.now()

  try {
    const response = profile.application
      ? await fetchBahn(url.href, { headers, timeoutMs: 10000 })
      : await undiciFetch(url, {
        headers,
        dispatcher: agent,
        redirect: 'manual',
        signal: AbortSignal.timeout(10000),
      })
    const getHeader = name => profile.application ? response.getHeader(name) : response.headers.get(name)
    result.status = response.status
    result.server = getHeader('server')
    result.contentType = getHeader('content-type')

    if (response.ok) {
      const stations = await response.json()
      const valid = Array.isArray(stations)
        ? stations.filter(station => station?.extId && station?.name)
        : null
      result.stationHits = valid?.length ?? null
      result.matchingStationHits = /^\d+$/.test(query)
        ? valid?.filter(station => String(station.extId) === query).length ?? null
        : null
      result.success = result.stationHits > 0 && (result.matchingStationHits === null || result.matchingStationHits > 0)
    } else {
      result.opsBlocked = profile.application
        ? await response.checkOpsBlocked()
        : await readErrorMarker(response)
      result.success = false
    }
  } catch (error) {
    result.error = error.message
    result.code = error.cause?.code ?? error.code
    result.detail = error.cause?.message
    result.success = false
  } finally {
    result.durationMs = Math.round(performance.now() - start)
    connected.unsubscribe(onConnected)
    if (agent) await agent.destroy()
  }
  return result
}

const results = []
for (const profile of selected) {
  if (results.length) await sleep(3500)
  const result = await probe(profile)
  results.push(result)
  console.log(JSON.stringify(result))

  // Never continue after rate limiting or a fundamental network failure.
  if (result.status === 429 || ['ENOTFOUND', 'EAI_AGAIN', 'ENETUNREACH', 'EACCES'].includes(result.code)) {
    console.log(JSON.stringify({ stopped: true, reason: result.status === 429 ? 'rate-limit' : result.code }))
    break
  }
}

const working = results.filter(result => result.success).map(result => result.profile)
console.log(JSON.stringify({ working, tested: results.length, total: selected.length }))
if (working.length === 0) process.exitCode = 1
