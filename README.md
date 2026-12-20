# Lift Tracker (PWA)

Krafttraining tracken im Browser bzw. als installierte Web-App. Alle Daten bleiben lokal auf dem Gerät (IndexedDB). Funktioniert offline.

## Dateien

| Datei | Aufgabe |
|---|---|
| `index.html` | Seitengerüst |
| `style.css` | Aussehen |
| `app.js` | Oberfläche und Logik |
| `storage.js` | Einzige Stelle, die Daten speichert/liest (später austauschbar gegen ein Backend) |
| `sw.js` | Service Worker: legt Dateien für den Offline-Betrieb im Cache ab |
| `manifest.json` | Name, Icon und Vollbild-Modus für den Home-Bildschirm |
| `icons/` | App-Icons |

## Auf GitHub Pages veröffentlichen

1. Neues öffentliches Repository anlegen, z. B. `lift-tracker`.
2. Den **Inhalt** dieses Ordners ins Repo hochladen (`index.html` muss direkt im Hauptverzeichnis liegen).
3. Repo → *Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)`* → Save.
4. Nach ca. 1 Minute erreichbar unter `https://DEINNAME.github.io/lift-tracker/`.

## Aufs iPhone

1. URL in **Safari** öffnen (nicht in einem anderen Browser).
2. Teilen-Symbol → *Zum Home-Bildschirm*.
3. App vom Home-Bildschirm einmal **mit Internet** öffnen, danach funktioniert sie auch im Flugmodus.

## Änderungen veröffentlichen

Nach jeder Änderung an App-Dateien in `sw.js` die Zahl bei `VERSION` erhöhen (`'v1'` → `'v2'` …).
Sonst merkt der Browser nicht, dass es eine neue Version gibt, und zeigt weiter die alte aus dem Cache.

## Daten sichern

*Mehr → Daten exportieren* erzeugt eine JSON-Datei (iPhone: Teilen-Menü → „In Dateien sichern“).
*Daten importieren* spielt sie wieder ein, z. B. auf einem neuen Gerät.

## Bekannte Grenzen

- Der Pausentimer piept nur, solange die App geöffnet ist. Im Hintergrund kann eine Web-App unter iOS keinen Alarm auslösen.
- Daten sind pro Gerät getrennt, es gibt keine Synchronisation.
