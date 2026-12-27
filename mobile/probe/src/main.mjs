import { Capacitor, CapacitorHttp } from '@capacitor/core'
import { CapacitorSQLite, SQLiteConnection } from '@capacitor-community/sqlite'
import { ORIGIN, runBahnProbe } from './bahn-probe.mjs'
import { runSqliteProbe } from './sqlite-probe.mjs'

const platform = Capacitor.getPlatform()
const native = Capacitor.isNativePlatform()
const button = document.querySelector('#run')
const sqliteButton = document.querySelector('#sqlite')
const reportBox = document.querySelector('#report')
const status = document.querySelector('#status')
const output = { platform, native, transport: 'CapacitorHttp (normaler nativer Netzwerkstack)', timestamp: new Date().toISOString() }
const sqlite = new SQLiteConnection(CapacitorSQLite)

document.querySelector('#platform').textContent = native ? platform : 'Web-Browser (kein nativer Test möglich)'
button.disabled = sqliteButton.disabled = !native
function render() { reportBox.value = JSON.stringify(output, null, 2) }
render()

function setBusy(busy) {
  button.disabled = sqliteButton.disabled = busy || !native
}

async function request(options) {
  const url = new URL(options.url)
  if (url.origin !== ORIGIN) throw new Error('Unerwarteter API-Host')
  return CapacitorHttp.request({
    ...options,
    connectTimeout: 20000,
    readTimeout: 20000,
    disableRedirects: true,
  })
}

button.addEventListener('click', async () => {
  setBusy(true)
  status.textContent = 'API-Test läuft (maximal fünf einzelne Anfragen) …'
  output.timestamp = new Date().toISOString()
  output.bahn = { results: [] }
  try {
    output.bahn = await runBahnProbe(request, { onResult: result => {
      output.bahn.results.push(result)
      render()
    } })
    status.textContent = output.bahn.success ? 'Alle fünf API-Anfragen erfolgreich.' : 'API-Test abgebrochen. Details stehen im Bericht.'
  } catch (error) {
    output.bahn = { success: false, error: String(error) }
    status.textContent = 'API-Test fehlgeschlagen.'
  } finally {
    render()
    setBusy(false)
  }
})

sqliteButton.addEventListener('click', async () => {
  setBusy(true)
  status.textContent = 'Lokaler SQLite-Test läuft …'
  try {
    output.sqlite = await runSqliteProbe(sqlite)
    status.textContent = output.sqlite.success ? 'SQLite: Eintrag nach erneutem Öffnen vorhanden.' : 'SQLite-Test fehlgeschlagen.'
  } catch (error) {
    output.sqlite = { success: false, error: String(error) }
    status.textContent = 'SQLite-Test fehlgeschlagen.'
  } finally {
    render()
    setBusy(false)
  }
})
