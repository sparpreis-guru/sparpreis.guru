import { createRequire } from 'node:module'
import { setTimeout as sleep } from 'node:timers/promises'
import { fetchBahn } from '../app/api/search-prices/bahn-http.ts'
import { addDaysToDateKey, getBerlinDateKey } from '../lib/shared/berlin-date.ts'

// Manual integration check of the actual shared client, without involving
// the application cache, database, or retry queues. At most five requests.
const require = createRequire(import.meta.url)
const origin = 'https://www.bahn.de'
const travelDate = addDaysToDateKey(getBerlinDateKey(), 7)
const stationHeaders = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Accept: 'application/json',
  'Accept-Language': 'de-DE,de;q=0.9,en;q=0.8',
  Referer: 'https://www.bahn.de/',
}
const offerHeaders = {
  Accept: 'application/json',
  'Content-Type': 'application/json; charset=utf-8',
  Origin: origin,
  Referer: origin + '/buchung/fahrplan/suche',
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:137.0) Gecko/20100101 Firefox/137.0',
}
const traveler = {
  typ: 'ERWACHSENER',
  ermaessigungen: [{ art: 'KEINE_ERMAESSIGUNG', klasse: 'KLASSENLOS' }],
  alter: [],
  anzahl: 1,
}
const fare = {
  klasse: 'KLASSE_2',
  reisende: [traveler],
  deutschlandTicketVorhanden: false,
  nurDeutschlandTicketVerbindungen: false,
  reservierungsKontingenteVorhanden: false,
}

console.log(JSON.stringify({
  node: process.version,
  openssl: process.versions.openssl,
  undici: require('undici/package.json').version,
  route: 'Berlin Hbf - München Hbf',
  travelDate,
}))

const results = []

async function probe(label, path, options, summarize) {
  if (results.length) await sleep(3500)
  const start = performance.now()
  const result = { endpoint: label, success: false }
  let data
  try {
    const response = await fetchBahn(origin + path, { ...options, timeoutMs: 20000 })
    result.status = response.status
    result.contentType = response.getHeader('content-type')
    if (response.ok) {
      data = await response.json()
      Object.assign(result, summarize(data))
    } else {
      result.opsBlocked = await response.checkOpsBlocked()
    }
  } catch (error) {
    result.error = error.message
    result.code = error.cause?.code ?? error.code
  }
  result.durationMs = Math.round(performance.now() - start)
  results.push(result)
  console.log(JSON.stringify(result))
  if (result.status === 429 || result.opsBlocked === true || result.error) {
    throw new Error('Stopping after a rejected or failed request: ' + label)
  }
  return data
}

async function station(extId) {
  const params = new URLSearchParams({ suchbegriff: extId, typ: 'ALL', limit: '10' })
  const validStations = data => Array.isArray(data)
    ? data.filter(item => String(item?.extId) === extId && item?.id && item?.name)
    : []
  const data = await probe('orte:' + extId, '/web/api/reiseloesung/orte?' + params, {
    headers: stationHeaders,
  }, data => {
    const stationHits = validStations(data).length
    return { stationHits, success: stationHits > 0 }
  })
  const match = validStations(data)[0]
  if (!match) throw new Error('Could not resolve station ' + extId)
  return match
}

const connections = data => Array.isArray(data?.verbindungen) ? data.verbindungen : []

function reconstructable(data) {
  return connections(data).find(item => typeof item?.ctxRecon === 'string' && item.ctxRecon.length)
}

try {
  const from = await station('8011160')
  const to = await station('8000261')
  const body = {
    ...fare,
    abfahrtsHalt: from.id,
    ankunftsHalt: to.id,
    anfrageZeitpunkt: travelDate + 'T08:00:00',
    ankunftSuche: 'ABFAHRT',
    produktgattungen: ['ICE', 'EC_IC', 'IR', 'REGIONAL', 'SBAHN', 'BUS', 'SCHIFF', 'UBAHN', 'TRAM', 'ANRUFPFLICHTIG'],
    schnelleVerbindungen: true,
  }

  const bestPrice = await probe('tagesbestpreis', '/web/api/angebote/tagesbestpreis', {
    method: 'POST',
    headers: { ...offerHeaders, 'Accept-Encoding': 'gzip', Connection: 'close' },
    body: JSON.stringify({ ...body, sitzplatzOnly: false, bikeCarriage: false }),
  }, data => {
    const intervals = Array.isArray(data?.intervalle) ? data.intervalle : []
    const pricedIntervals = intervals.filter(interval => Number(interval?.preis?.betrag) > 0).length
    return { intervals: intervals.length, pricedIntervals, success: pricedIntervals > 0 }
  })

  const timetable = await probe('fahrplan', '/web/api/angebote/fahrplan', {
    method: 'POST',
    headers: offerHeaders,
    body: JSON.stringify(body),
  }, data => ({
    connections: connections(data).length,
    success: connections(data).length > 0,
  }))

  const priceConnections = Array.isArray(bestPrice?.intervalle)
    ? bestPrice.intervalle.flatMap(interval => connections(interval).map(item => item?.verbindung))
    : []
  const journey = reconstructable(timetable) ?? reconstructable({ verbindungen: priceConnections })
  if (!journey) throw new Error('No reconstruction context returned by the journey endpoints')

  await probe('recon', '/web/api/angebote/recon', {
    method: 'POST',
    headers: offerHeaders,
    body: JSON.stringify({ ...fare, ctxRecon: journey.ctxRecon }),
  }, data => {
    const journeys = connections(data)
    const offers = journeys.reduce((sum, item) => sum + (Array.isArray(item?.reiseAngebote) ? item.reiseAngebote.length : 0), 0)
    return { connections: journeys.length, offers, success: journeys.length > 0 && offers > 0 }
  })
} catch (error) {
  console.error(JSON.stringify({ stopped: true, reason: error.message }))
}

const tested = results.length
const successful = results.filter(result => result.success).length
const allPassed = tested === 5 && successful === 5
console.log(JSON.stringify({ tested, successful, allPassed }))
if (!allPassed) process.exitCode = 1
