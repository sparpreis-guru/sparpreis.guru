import { addDaysToDateKey, getBerlinDateKey } from '../../../lib/shared/berlin-date.ts'

export const ORIGIN = 'https://www.bahn.de'
const stationIds = ['8011160', '8000261'] // Berlin Hbf, München Hbf
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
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

function parseData(value) {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return null }
}

function containsBlockMarker(value) {
  // Only inspect a short prefix; never retain response bodies in reports.
  if (typeof value === 'string') return value.slice(0, 8192).includes('OPS_BLOCKED')
  return JSON.stringify(value ?? null).slice(0, 8192).includes('OPS_BLOCKED')
}

const connections = data => Array.isArray(data?.verbindungen) ? data.verbindungen : []

// Test a single real itinerary using normal native HTTP. No retries, proxy,
// transport/UA rotation, background activity, or cache bypass loop.
export async function runBahnProbe(request, { now = new Date(), wait = pause, onResult = () => {} } = {}) {
  const date = addDaysToDateKey(getBerlinDateKey(now), 7)
  const report = { route: 'Berlin Hbf – München Hbf', date, results: [], success: false }

  async function probe(endpoint, path, body, summarize) {
    if (report.results.length) await wait(3500)
    const result = { endpoint, success: false }
    const start = performance.now()
    let data
    try {
      const response = await request({
        url: `${ORIGIN}${path}`,
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          Accept: 'application/json',
          'Accept-Language': 'de-DE,de;q=0.9',
          ...(body === undefined ? {} : { 'Content-Type': 'application/json; charset=utf-8' }),
        },
        ...(body === undefined ? {} : { data: body }),
      })
      result.status = response.status
      result.contentType = Object.entries(response.headers ?? {}).find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? null
      if (response.status < 200 || response.status >= 300) {
        result.opsBlocked = containsBlockMarker(response.data)
      } else {
        data = parseData(response.data)
        Object.assign(result, summarize(data))
      }
    } catch (error) {
      result.error = error instanceof Error ? error.message : String(error)
    }
    result.durationMs = Math.round(performance.now() - start)
    report.results.push(result)
    onResult(result)
    if (!result.success) throw new Error(`${endpoint}: ${result.error ?? `HTTP ${result.status ?? 'unbekannt'} / keine erwarteten Daten`}`)
    return data
  }

  async function station(extId) {
    const matching = data => Array.isArray(data) ? data.filter(item => String(item?.extId) === extId && item.id && item.name) : []
    const params = new URLSearchParams({ suchbegriff: extId, typ: 'ALL', limit: '10' })
    const data = await probe(`orte:${extId}`, `/web/api/reiseloesung/orte?${params}`, undefined, data => {
      const stationHits = matching(data).length
      return { stationHits, success: stationHits > 0 }
    })
    return matching(data)[0]
  }

  try {
    const from = await station(stationIds[0])
    const to = await station(stationIds[1])
    const body = {
      ...fare,
      abfahrtsHalt: from.id,
      ankunftsHalt: to.id,
      anfrageZeitpunkt: `${date}T08:00:00`,
      ankunftSuche: 'ABFAHRT',
      produktgattungen: ['ICE', 'EC_IC', 'IR', 'REGIONAL', 'SBAHN', 'BUS', 'SCHIFF', 'UBAHN', 'TRAM', 'ANRUFPFLICHTIG'],
      schnelleVerbindungen: true,
    }
    const price = await probe('tagesbestpreis', '/web/api/angebote/tagesbestpreis', { ...body, sitzplatzOnly: false, bikeCarriage: false }, data => {
      const intervals = Array.isArray(data?.intervalle) ? data.intervalle : []
      const pricedIntervals = intervals.filter(interval => Number(interval?.preis?.betrag) > 0).length
      return { intervals: intervals.length, pricedIntervals, success: pricedIntervals > 0 }
    })
    const timetable = await probe('fahrplan', '/web/api/angebote/fahrplan', body, data => ({ connections: connections(data).length, success: connections(data).length > 0 }))
    const pricedConnections = (price?.intervalle ?? []).flatMap(interval => connections(interval).map(item => item?.verbindung))
    const journey = [...connections(timetable), ...pricedConnections].find(item => typeof item?.ctxRecon === 'string' && item.ctxRecon.length)
    if (!journey) throw new Error('Kein Rekonstruktionskontext in der Antwort')
    await probe('recon', '/web/api/angebote/recon', { ...fare, ctxRecon: journey.ctxRecon }, data => {
      const journeys = connections(data)
      const offers = journeys.reduce((sum, item) => sum + (Array.isArray(item?.reiseAngebote) ? item.reiseAngebote.length : 0), 0)
      return { connections: journeys.length, offers, success: journeys.length > 0 && offers > 0 }
    })
    report.success = true
  } catch (error) {
    report.stopped = error instanceof Error ? error.message : String(error)
  }
  return report
}
