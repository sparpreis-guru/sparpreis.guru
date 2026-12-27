# Standalone Mobile Probe

Isolierte Machbarkeitsprüfung für Android und iOS. Noch keine vollständige
sparpreis.guru-App. Die Webanwendung und ihr Docker-Build bleiben unverändert;
der Prototyp hat bewusst einen eigenen pnpm-Workspace und Lockfile. Er verwendet
den gemeinsamen Berlin-Datumshelfer aus `lib/shared/berlin-date.ts`.

## Prüfumfang

- Native HTTP-Abfragen direkt an `https://www.bahn.de` aus dem Netzwerk des
  Gerätes, ohne eigenen Server oder Proxy.
- Zwei Bahnhofssuchen (Berlin Hbf und München Hbf), ein Tagesbestpreis, eine
  Fahrplanabfrage und eine Rekonstruktion für eine Fahrt in sieben Tagen.
- Maximal fünf Abfragen pro bewusst gestartetem Test, mindestens 3,5 Sekunden
  Abstand zwischen Abfragen, kein automatischer Wiederholungsversuch. Fehler,
  Blockierungen, Rate-Limits und unerwartete Antwortdaten beenden den Lauf.
- Standard-Netzwerkstack des Gerätes; keine modifizierte TLS-Konfiguration,
  nachgeahmter Browser-User-Agent oder deaktivierte Zertifikatsprüfung.
- SQLite: einen Testdatensatz anlegen, Verbindung schließen und nach dem
  Wiederöffnen prüfen; wiederholte Starts zeigen bereits vorhandene Einträge.
  Die Diagnose-Datenbank `standalone_mobile_probe` ist separat und enthält
  ausschließlich Testdaten. Kein Zugriff auf produktive Cache-Datenbanken.

Berichte enthalten Statuscodes, Trefferanzahlen und Laufzeiten, keine
Antwortkörper oder Stations-IDs. Sie werden nur lokal angezeigt; es gibt
keine Telemetrie. Der Test ist kein Nachweis einer dauerhaften API-Freigabe.

## Schnellster Gerätetest: Android

Nach einem Push mit diesen Dateien auf `standalone-apps-dev` baut die
GitHub-Actions-Pipeline **Standalone mobile probe** eine Debug-APK. Unter
Actions → entsprechender Lauf → Artifacts `sparpreis-guru-mobile-probe-android`
herunterladen und entpacken. `app-debug.apk` auf einem Android-Gerät (API 24+)
installieren. Android kann eine ausdrückliche Freigabe zur Installation der
APK außerhalb des Play Stores verlangen.

1. App öffnen, **Bahn-API testen** antippen, Bericht abwarten.
2. **SQLite testen** antippen; `success: true` und `reopened: true` prüfen.
3. Optional App vollständig beenden, neu öffnen und SQLite erneut testen. Der
   neue Wert `before` sollte den vorherigen Wert `after` zeigen.
4. Diagnosebericht kopieren; Gerät, Android-Version und ob WLAN oder Mobilfunk
   verwendet wurde separat notieren. Keine persönlichen Daten mitsenden.

Der GitHub-Runner baut nur, er führt keine Live-Abfragen an die Bahn auf
einer Datacenter-IP aus. Ein erfolgreicher Build ersetzt den Gerätetest nicht.
Die Pipeline prüft daneben den bestehenden Docker-Build, ohne Images zu
veröffentlichen.

## Lokale Entwicklung

Ab dem Repository-Stamm, mit dem vorgeschriebenen Corepack/pnpm:

```sh
corepack pnpm -C mobile/probe install --frozen-lockfile
corepack pnpm -C mobile/probe test
corepack pnpm -C mobile/probe build
corepack pnpm -C mobile/probe exec cap add android
corepack pnpm -C mobile/probe exec cap add ios --packagemanager SPM
```

Die beiden nativen Projekte werden aus der gepinnten Capacitor-Version
generiert und sind in dieser Prototyp-Phase nicht committed. Bei Änderungen
der Web-Dateien erneut `build` und `sync:android` bzw. `sync:ios` ausführen.
Die Native-Projekte können dann mit `corepack pnpm -C mobile/probe exec cap open android`
oder auf macOS `corepack pnpm -C mobile/probe exec cap open ios` geöffnet werden.
Android Studio mit JDK 21 und SDK 36 bzw. Xcode 26+ auf macOS sind für lokale
native Builds nötig. Der Web-Build allein ist ausdrücklich kein nativer Test.

Für iOS erstellt die Pipeline eine unsignierte Simulator-App, keine auf
einem iPhone installierbare IPA. Zum Test auf einem echten iPhone in Xcode
ein Development Team auswählen, das Gerät verbinden und die App signieren
und ausführen. Die App verwendet eine separate Bundle-ID `guru.sparpreis.probe`.

## Entscheidung nach dem Gerätetest

Wenn HTTP und SQLite auf den Zielgeräten funktionieren, können wir HTTP- und
SQLite-Adapter einführen, gemeinsame Anwendungslogik aus den Next.js-Routen
extrahieren und die vollständige bestehende Oberfläche übernehmen. Bis dahin
werden keine produktiven API-Routen oder Datenbankmigrationen geändert.
