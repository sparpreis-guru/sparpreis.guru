# Bahn-API: OPS_BLOCKED und TLS

Am 23.10.2026 ließ sich `403 OPS_BLOCKED` bei der Tagesbestpreissuche mit
Node 24.18.0 / OpenSSL 3.5.7 unter Windows reproduzieren. Die blockierten
Antworten kamen mit `Server: AkamaiGHost`. Der Fehlercode allein nennt weder
die konkrete Sperrregel noch deren Ursache.

## Kontrollierter Vergleich

Für eine feste Testverbindung wurden derselbe serialisierte POST-Body und
dieselben HTTP-Header an dieselbe einmalig aufgelöste IPv4-Adresse gesendet.
Jede Variante verwendete eine neue Verbindung, HTTP/1.1 und die normale
Zertifikatsprüfung. Zwischen Abfragen lagen mindestens 1,5 Sekunden.

| TLS-Einstellung | Ergebnis |
| --- | --- |
| Bisheriger Client: maximal TLS 1.2, Standardgruppen | 403 OPS_BLOCKED |
| TLS-Standard von Node, Standardgruppen | 403 OPS_BLOCKED |
| Explizite Gruppen `X25519MLKEM768:X25519:P-256:P-384` | 201, JSON mit Bestpreisintervallen |
| Zurück auf TLS-Standard von Node | 403 OPS_BLOCKED |

Ein separater Vergleich mit der bisherigen TLS-Konfiguration ergab mit und
ohne `Accept-Language` jeweils 403. Beide expliziten Gruppenlisten (mit und
ohne `X25519MLKEM768`) lieferten anschließend auch mit den bisherigen
HTTP-Headern ohne `Accept-Language` erfolgreich Bestpreisintervalle.

Das isoliert die TLS-Konfiguration als entscheidenden Faktor in dieser
Umgebung. Es belegt keine reine IP-Sperre, keine konkrete JA3-/JA4-Regel und
keine dauerhafte Freigabe. Der Beginn der beobachteten Störung und die
internen Akamai-Regeln lassen sich daraus nicht bestimmen. Das öffentliche
Deployment muss nach Übernahme der Änderung separat geprüft werden.

## Gemeinsamer Client

`app/api/search-prices/bahn-http.ts` verwendet seit dem Vergleich am
17.12.2026 TLS 1.3 als Mindestversion und die Standardgruppen von
Node/OpenSSL. Die bislang explizite klassische Gruppenliste
`X25519:P-256:P-384` entfällt; der hybride Schlüsselaustausch ist wieder
möglich, soweit die jeweilige Runtime ihn standardmäßig anbietet.
HTTP/1.1, IPv4, Cipher-Suites und Zertifikatsprüfung bleiben unverändert.
TLS 1.2 wird für diesen Client nicht mehr ausgehandelt. Die Bahnhofssuche
wurde mit dem neuen Profil lokal erfolgreich geprüft; die übrigen
Endpunkte und andere Runtimes müssen noch separat bestätigt werden.
Die früheren Konfigurationen und Vergleichsergebnisse sind unten als
Verlauf dokumentiert.

Die Konfiguration gilt nur für den auf `https://www.bahn.de` beschränkten
Client, den Bahnhofssuche, Tagesbestpreis, Fahrplan und Rekonstruktion gemeinsam
verwenden. Rate-Limits, Wiederholungsregeln, Cache und Datenbankformat werden
dadurch nicht verändert. Eine neue Blockierung darf nicht durch unbeschränkte
Wiederholungen beantwortet werden.

Die nach der Korrektur vom 23.10.2026 direkt importierte `fetchBahn`-Funktion wurde
mit allen vier verwendeten Endpunkten geprüft: `tagesbestpreis` lieferte
201 mit sechs Intervallen, `orte` 200 mit drei Bahnhofstreffern, `fahrplan`
201 mit fünf Verbindungen und `recon` 201 mit der rekonstruierten Verbindung.
Diese Live-Prüfung erfolgte lokal unter der oben genannten Windows-Runtime.

## Erneute Blockierung am 02.11.2026

Unter Windows mit Node 24.18.0 / OpenSSL 3.5.7 und Undici 8.12.3 wurde auch
die bisher explizit konfigurierte hybride Gruppenliste blockiert. Mit einem
identischen POST-Body und identischen HTTP-Headern wurde pro Vergleich eine
einmalig aufgelöste IPv4-Adresse festgehalten. Jede Abfrage nutzte eine neue
Verbindung, HTTP/1.1 und normale Zertifikatsprüfung; zwischen den Abfragen
lagen mindestens zwei Sekunden. Es handelte sich um sieben gezielte
Vergleichsabfragen, keinen Lasttest.

| Einstellung | Erster Vergleich | Zweiter Vergleich |
| --- | --- | --- |
| Bisherige Gruppen `X25519MLKEM768:X25519:P-256:P-384` | 403 OPS_BLOCKED | — |
| Klassische Gruppen `X25519:P-256:P-384` | 201 | — |
| Bisherige Gruppen, veränderte Cipher-Suite-Reihenfolge | 201 | 201 |
| Hybride Gruppen `X25519MLKEM768:X25519:P-384:P-256` | — | 201 |
| Rückwechsel auf bisherige Gruppen und Standard-Ciphers | 403 OPS_BLOCKED | 403 OPS_BLOCKED |

Die beiden Vergleiche verwendeten unterschiedliche Akamai-IPv4-Adressen;
innerhalb jedes Vergleichs blieb die Adresse gleich. Die Cipher-Varianten
waren unterschiedlich: zuerst eine explizite Liste moderner Suites, danach
nur eine Umordnung der drei TLS-1.3-Suites bei unveränderten übrigen
Node-Standard-Ciphers.

Die Korrektur tauscht ausschließlich die letzten beiden Gruppen der hybriden
Liste. Alle angebotenen Gruppen, die bevorzugte hybride Gruppe, Ciphers,
HTTP-Header und HTTP-Version bleiben erhalten. Die klassische Liste für
ältere OpenSSL-Versionen bleibt unverändert. Es gibt keine automatische
Rotation oder zusätzliche Wiederholung blockierter Anfragen.

Dieses Ergebnis belegt erneut einen Einfluss des TLS-ClientHello in der
getesteten Umgebung. Eine reine IP-Sperre erklärt den kontrollierten
Wechsel zwischen erfolgreichen und blockierten Antworten nicht. Weder eine
konkrete interne Sperrregel noch eine dauerhafte Freigabe sind damit belegt.
Ein Undici-Downgrade ist durch diese Ergebnisse nicht begründet. Die
Produktionsumgebung muss separat geprüft werden.

Nach der Änderung wurde die tatsächliche `fetchBahn`-Funktion erneut direkt
importiert und mit vier echten Abfragen geprüft: `tagesbestpreis` lieferte
201 mit sechs Intervallen, `orte` 200 mit drei Treffern, `fahrplan` 201 mit
fünf Verbindungen und `recon` 201 mit einer rekonstruierten Verbindung.
Diese Prüfung erfolgte lokal unter Windows mit der oben genannten Runtime;
ein Linux-/Container- oder Deployment-Test wurde dabei nicht durchgeführt.

## Klassische Gruppen nach erneuter Blockierung am 05.11.2026

Ein kontrollierter lokaler Vergleich unter Windows mit Node 24.18.0,
OpenSSL 3.5.7 und Undici 8.12.3 bestätigte die erneute Blockierung der
hybriden Liste aus Version 2.4.3. Der Vergleich importierte den gemeinsamen
Client mit zwei isolierten Agent-Instanzen. Nur die Gruppenliste wurde für
die klassische Variante geändert. Beide Varianten verwendeten dieselbe
einmalig aufgelöste Akamai-IPv4-Adresse `95.100.110.26`, identische Header und
für den Preisvergleich denselben serialisierten POST-Body. Die IPv4-Adresse
war ausschließlich im Test festgehalten und wird nicht im Runtime-Client
hinterlegt. Die insgesamt neun Anfragen wurden im Abstand von mindestens
drei Sekunden gestartet; Bestätigungs- und Kontrollabfragen sind darin
enthalten.

Geprüft wurde Berlin Hbf nach München Hbf am 19.11.2026, zweite Klasse,
ein Erwachsener ohne BahnCard. Erfolg erforderte passende API-JSON-Inhalte,
nicht nur einen HTTP-2xx-Status.

| Abfrage | Hybride Liste aus v2.4.3 | Klassische Liste `X25519:P-256:P-384` |
| --- | --- | --- |
| Bahnhofssuche Berlin | 403 OPS_BLOCKED, vor und nach dem Vergleich | 200, Bahnhofstreffer |
| Bahnhofssuche München | nicht separat geprüft | 200, Bahnhofstreffer |
| Tagesbestpreis | 403 OPS_BLOCKED | 201, sechs bepreiste Intervalle; Wiederholung ebenfalls 201 |
| Fahrplan | nicht separat geprüft | 201, fünf Verbindungen |
| Rekonstruktion | nicht separat geprüft | 201, eine rekonstruierte Verbindung mit zwölf Angeboten |

Daraufhin wurde die klassische Liste als einzige Gruppenliste in den
gemeinsamen Client übernommen. Der bisherige versionsabhängige Zweig
entfällt. HTTP/1.1, IPv4, Cipher-Suites, TLS-Versionsgrenzen, Zertifikatsprüfung,
Rate-Limits, Cache und Wiederholungsregeln bleiben unverändert. Es wird keine
automatische Rotation zwischen TLS-Profilen ergänzt.

Die anschließend erneut direkt importierte tatsächliche `fetchBahn`-Funktion
wurde mit normaler DNS-Auflösung und fünf weiteren Anfragen auf allen vier
Endpunkten erfolgreich geprüft: Bahnhofssuche Berlin und München jeweils
200 mit Bahnhofstreffern, Tagesbestpreis 201 mit sechs bepreisten Intervallen,
Fahrplan 201 mit fünf Verbindungen und Rekonstruktion 201 mit einer
Verbindung und zwölf Angeboten. Die Testinstrumentierung ergänzte nur eine
Möglichkeit zum Schließen des Agenten nach dem Test; die Runtime-Konfiguration
blieb unverändert.
Der kontrollierte Vergleich belegt einen Einfluss der geänderten
TLS-Konfiguration in dieser lokalen Umgebung, keine konkrete Akamai-Regel
und keine dauerhafte Freigabe. Linux-/Container- und Deployment-Zugriffe
müssen separat geprüft werden. Die konfigurierbare Deployment-Sperre
`DISABLE_PRICE_SEARCH` wird durch diese Transportänderung nicht aufgehoben.

## Erneute Sperre am 17.12.2026

Unter Windows mit Node 24.18.0, OpenSSL 3.5.7 und Undici 8.14.1
lieferte der damalige Client erneut HTTP 403. Die Bahnhofssuche wurde sowohl
mit der numerischen EVA-ID als auch mit dem Bahnhofsnamen geprüft; auch eine
direkte Tagesbestpreisabfrage ohne Anwendungscache wurde blockiert.

| Transport beziehungsweise Abfrage | Ergebnis |
| --- | --- |
| Gemeinsamer Client, Bahnhofssuche nach ID und Name | 403, JSON mit `OPS_BLOCKED` |
| Gemeinsamer Client, Tagesbestpreis | 403, JSON mit `OPS_BLOCKED` |
| Undici, Node/OpenSSL-Standardgruppen, HTTP/1.1 | 403 |
| Nativer Node-HTTPS-Client, Standard-TLS | 403, JSON mit `OPS_BLOCKED` |
| Undici, Standard-TLS und HTTP/2 | 403, JSON mit `OPS_BLOCKED` |
| Früherer hybrider Gruppenstand aus Version 2.4.3 | 403, JSON mit `OPS_BLOCKED` |
| Nativer HTTPS-Client mit Begrenzung auf TLS 1.2 (historische Konfiguration) | 403, JSON mit `OPS_BLOCKED` |
| Öffentliche Startseite mit nativem Node-HTTPS-Client ohne Anwendungsheader | 403, HTML |

Die instrumentierten HTTPS- und HTTP/2-Verbindungen handelten erfolgreich
TLS 1.3 aus (beim historischen TLS-1.2-Test TLS 1.2); die
Serverzertifikate wurden erfolgreich verifiziert.
Die Antworten kamen von AkamaiGHost. Die Tests verwendeten normale
DNS-Auflösung (mehrere Akamai-IPv4-Adressen im Verlauf), unveränderte
Zertifikatsprüfung und einzelne gezielte Anfragen, keinen Lasttest.
Ein Vergleich auf derselben Edge-Adresse wurde nicht vorgenommen.

Damit ist ein TLS-Handshake-Fehler ausgeschlossen, eine konkrete
Akamai-Sperrregel jedoch nicht bestimmt. Ein isolierter Vergleich mit
Undici 8.12.3 war nicht möglich, da diese Version lokal nicht installiert
war. Die Sperre beim nativen Node-HTTPS-Client spricht gegen einen Fehler
ausschließlich in der neuen Undici-Version. Keine der zunächst geprüften
Transportvarianten stellte den Zugriff wieder her.

Die Produktivkonfiguration blieb bis zum folgenden Vergleich unverändert.
Automatische Profilwechsel oder zusätzliche Wiederholungen werden nicht
eingeführt. Der manuelle Vergleich mit
`node scripts/check-bahn-transport.mjs` prüft sechs feste
Transportprofile für die Bahnhofssuche, darunter die tatsächliche
Anwendungskonfiguration, HTTP/1.1, HTTP/2 und TLS 1.3. Er protokolliert
die verwendete Edge-Adresse, die ausgehandelte TLS-Version, ALPN, den
Cipher, die Zertifikatsprüfung sowie den API-Status und gültige Treffer.
Zwischen Anfragen liegen mindestens 3,5 Sekunden; bei HTTP 429 oder
grundlegenden Netzwerkfehlern bricht der Vergleich ab.
Mit `--list` lassen sich die Profile anzeigen, mit
`--profile NAME` lässt sich ein einzelnes Profil auswählen.

### Erfolgreicher TLS-1.3-Mindeststandard

Der Nutzer führte den Vergleich mit Node 24.18.0, OpenSSL 3.5.7 und
Undici 8.14.1 für die EVA-ID 8000115 aus. Bei den folgenden fünf
Vergleichsabfragen blieb die Akamai-Adresse gleich (23.38.123.153).
Alle Verbindungen handelten TLS 1.3 und `TLS_AES_256_GCM_SHA384` aus;
die Zertifikatsprüfung war erfolgreich.

| Transportprofil | HTTP-Status | Ergebnis |
| --- | --- | --- |
| Standardgruppen, HTTP/1.1 | 403 | OPS_BLOCKED |
| Standardgruppen, HTTP/2 | 403 | OPS_BLOCKED |
| Mindestversion TLS 1.3, Standardgruppen, HTTP/1.1 | 200 | ein passender Bahnhofstreffer |
| Mindestversion TLS 1.3, Standardgruppen, HTTP/2 | 200 | ein passender Bahnhofstreffer |
| Klassische Gruppen, HTTP/2 | 403 | OPS_BLOCKED |

Der beobachtete Unterschied hängt mit der angebotenen
TLS-Versionskonfiguration zusammen, nicht mit der ausgehandelten Version
oder der HTTP-Version allein. Die interne Akamai-Regel ist weiterhin
unbekannt. Der gemeinsame Client verwendet deshalb das erfolgreich
geprüfte HTTP/1.1-Profil mit `minVersion: "TLSv1.3"` ohne eigene
Gruppenliste. Es gibt keine automatische Rotation oder Wiederholung
aufgrund von OPS_BLOCKED.

Die Bahnhofssuche wurde mit dem isolierten Profil bestätigt; der
geänderte gemeinsame Client einschließlich Tagesbestpreis, Fahrplan
und Rekonstruktion ist noch per Live-Test zu bestätigen. Dafür prüft
`node scripts/check-bahn-endpoints.mjs` die tatsächliche
`fetchBahn`-Implementierung mit maximal fünf Anfragen auf den vier
Endpunkten, ohne Anwendungs- oder Datenbankcache. Der Test bricht
bei HTTP 429, OPS_BLOCKED oder Netzwerkfehlern ab und prüft auch
die Antwortinhalte. Ein positives Ergebnis ist keine Garantie für
andere Runtimes oder Linux-/Container-Deployments.

## Quellen

- [Vergleich von TLS-Gruppen auf Windows und Linux im BetterBahn-Projekt](https://github.com/Hamido212/betterbahn/blob/05abb116f0f53cda43c48c4d7d55754749ab5fa2/docs/bahn-api-transport.md)
- [Diskussion zu OPS_BLOCKED und TLS im db-vendo-client](https://github.com/public-transport/db-vendo-client/issues/46#issuecomment-5833995895)
- [Node.js TLS-Kontextoptionen](https://nodejs.org/api/tls.html#tlscreatesecurecontextoptions)
