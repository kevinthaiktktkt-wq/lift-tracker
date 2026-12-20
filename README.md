# Lift Tracker (PWA)

Krafttraining tracken im Browser bzw. als installierte Web-App. Alle Daten bleiben lokal auf dem Gerät (IndexedDB). Funktioniert offline.

## Übungen

- Im Tab *Training* wählst du erst die **Kategorie** (Brust, Rücken, Schultern, Bizeps, Trizeps, Beine, Gesäß, Bauch, Ganzkörper, Sonstiges) und dann die **Übung aus der Liste**.
- Oder du tippst im Suchfeld einen Teil des Namens („incline“, „press“). Es erscheinen passende Übungen aus allen Kategorien (auch bei kleinen Tippfehlern), und ein Tipp fügt die Übung sofort hinzu.
- Neue Übungen legst du über „＋ Neue Übung anlegen …“ an. Die App erkennt gleiche und ähnliche Namen und bietet dann die vorhandene Übung an.
- Unter *Mehr → Übungen verwalten* kannst du Übungen umbenennen, die Kategorie ändern, mit einer anderen zusammenführen oder löschen (nur wenn sie in keinem Training vorkommt).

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

## Sätze

- Tipp auf die **Satznummer** links: Art des Satzes wählen (Normal, Warm-up **W**, Drop-Set **D**) oder den Satz löschen. Aufwärmsätze zählen nicht im Fortschritt.
- Tipp auf **RPE** rechts: Anstrengung von 6 bis 10 eintragen (10 = Muskelversagen). Dazu gibt es in Gold **11 · Super Saiyan Mode**: über das Muskelversagen hinaus (z. B. mit Drop-Sets). Alte „Failure“-Sätze aus Version 6 werden automatisch zu normalen Sätzen mit RPE 10.
- In der installierten App ist Zoomen gesperrt; im normalen Browser bleibt es möglich.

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
- Bei ähnlichen Namen fragt die App mit „Ja, … verwenden“ / „Nein, … neu anlegen“ (Version 8).

## Gyms (Version 9)
- Im Tab *Training* gibt es über der Suche die Auswahl **Gym**. Standard ist „Standard (überall)“: Übungen ohne Gym gelten in jedem Gym.
- Wählst du ein Gym (oder „＋ Neues Gym …“), siehst du die Standard-Übungen **und** die Übungen dieses Gyms. Neu angelegte Übungen bekommen dann dieses Gym.
- Dieselbe Übung in zwei Gyms (oder Standard und Gym) zählt als **eigene Übung**: eigener Verlauf, eigener Fortschritt, nichts wird vermischt.
- Das gewählte Gym gehört zum laufenden Training. Ein neues Training beginnt wieder mit „Standard“.
- Unter *Mehr → Übungen verwalten* kannst du das Gym einer Übung nachträglich ändern.

## Version 10
- Übungen ohne Gym zeigen das Schild **Standard**. Jedes Gym hat eine eigene Farbe (automatisch vergeben).
- Unter *Mehr → Gyms* kannst du ein Gym umbenennen und ihm eine Farbe geben. Die Farben liegen nur auf diesem Gerät und sind nicht im Backup.
- Das Satz-Menü (Tipp auf die Satznummer) hat nur noch Normal (N), Warm-up (W) und Drop-Set (D).
- Einzelne Sätze löschst du mit **− Satz** (löscht den letzten Satz, mit Rückfrage). Das ✕ oben rechts entfernt die ganze Übung.

## Version 11
- **Standard (überall)** zeigt in Suche und Liste *alle* Übungen, auch die anderer Gyms (mit Gym-Schild). Ein gewähltes Gym zeigt nur Standard plus dieses Gym.
- **Training bearbeiten:** Im *Verlauf* auf „Bearbeiten“ tippen. Das Training öffnet sich im Tab *Training*; „Änderungen speichern“ überschreibt es, „Bearbeitung abbrechen“ lässt es unverändert.
- **Bestleistungen:** Im Verlauf steht 🏆 *Bestgewicht* oder 🏆 *Bestes 1RM*, wenn ein Training eine Übung besser als alle früheren gemacht hat (Aufwärmsätze zählen nicht, das erste Training einer Übung noch nicht). Beim Speichern erscheint ein Hinweis.
- **Notizen:** Zu jeder Übung (z. B. Sitzeinstellung, bleibt bei der Übung gespeichert) und zu jedem Training. Die Übungs-Notiz lässt sich auch unter *Mehr → Übungen verwalten* ändern.
- Export-Format jetzt Nummer 5; ältere Backups lassen sich weiter importieren.
