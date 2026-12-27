<img src="custom_components/steckwerk/brand/icon.png" alt="" width="96">

# Steckwerk

Automationen aus Blöcken für Home Assistant, ähnlich wie Blockly in ioBroker. Beim Speichern entstehen normale Home-Assistant-Automationen. Sie laufen auch ohne den Editor weiter.

![Steckwerk in Home Assistant](screenshot.png)

## Was geht
- **Beispiele** zum Loslegen, zum Beispiel Licht bei Bewegung oder Rollläden morgens und abends
- **Auslöser:** Zustand, Messwert, Uhrzeit, Uhrzeit aus einem Helfer, Intervall, Sonne, Taster und andere Geräteauslöser, Person kommt oder geht, NFC-Tag, MQTT, Ereignis, Start von Home Assistant oder jede Bedingung
- **Ausgelöst durch:** je nach Auslöser etwas anderes tun
- **Logik:** falls / sonst falls / sonst, und/oder/nicht, Vergleiche
- **Schleifen:** wiederhole, solange/bis, zählen
- **Werte, Text und Variablen:** Messwerte lesen, rechnen, runden, Texte zusammensetzen
- **Aktionen:** Licht, Schalter, Rollladen, Heizung, Helfer, Szenen, Skripte, Nachrichten und jede andere HA-Aktion, auch für ganze Bereiche
- **Warten und Ablauf:** auf Zeit, Zustand oder Ereignis warten, mehreres gleichzeitig ausführen
- **Skripte:** Abläufe, die mehrere Automationen gemeinsam nutzen, auch mit Angaben wie `raum: Küche`
- **Vorhandene Automationen und Skripte öffnen:** auch solche, die im HA-Editor oder als YAML entstanden sind
- **Kopieren und Einfügen, auch in eine andere Automation:** Rechtsklick auf den Block, dann auf die freie Fläche, am Handy lange drücken
- **Schritte deaktivieren:** Rechtsklick auf den Block, am Handy lange drücken
- **Duplizieren, frühere Fassungen öffnen, als Datei sichern:** im Menü ⋮ der Übersicht
- **Funktionen:** Schritte einmal zusammenstecken und mehrfach benutzen, auch mit Parametern
- **Am Handy bedienbar:** Blockleiste unten, Zoomen mit zwei Fingern
- **Testlauf (▶) und Ablauf:** zeigt Schritt für Schritt, welche Blöcke gelaufen sind und welche Werte die Variablen hatten
- **Jetzt:** zeigt live, welche Bedingungen gerade zutreffen und welchen Zustand die Geräte haben

Benötigt Home Assistant 2025.4 oder neuer.

## Installation über HACS
1. In HACS oben rechts auf die drei Punkte und **Benutzerdefinierte Repositories** klicken.
2. `https://github.com/Lars-IdeenWelt/ha-steckwerk` eintragen, Typ **Integration**.
3. **Steckwerk** herunterladen und Home Assistant neu starten.
4. **Einstellungen → Geräte & Dienste → Integration hinzufügen → Steckwerk**.

## Installation von Hand
1. Den Ordner `custom_components/steckwerk` nach `/config/custom_components/` kopieren, zum Beispiel mit „Samba share“ oder „File editor“.
2. Home Assistant neu starten.
3. **Einstellungen → Geräte & Dienste → Integration hinzufügen → Steckwerk**.
4. In der Seitenleiste erscheint **Steckwerk** (nur für Administratoren).

In der `configuration.yaml` muss `automation: !include automations.yaml` stehen, für Skripte auch `script: !include scripts.yaml`. Das ist bei einer normalen Installation schon so.

## Gut zu wissen
- Ein Testlauf schaltet echte Geräte. Er überspringt nur den Auslöser.
- „ausgelöst durch“ ist beim Testlauf nie erfüllt, weil es dabei keinen Auslöser gibt.
- Variablen gelten für einen Durchlauf und starten bei 0. Für dauerhafte Werte in Home Assistant einen Helfer (Zahl oder Text) anlegen und mit „setze Helfer“ beschreiben.
- Mit offenen Fehlern wird nur ein Entwurf gespeichert. Eine schon laufende Version bleibt unverändert.
- Beim Öffnen einer vorhandenen Automation ändert sich in Home Assistant nichts, erst beim Speichern. Schritte ohne passenden Block bleiben unverändert als YAML-Block erhalten. YAML-Kommentare (`#`) gehen beim Speichern verloren, wie auch im HA-Editor.
- Automationen aus Blaupausen und solche außerhalb der `automations.yaml` lassen sich nicht öffnen.
- Wurde eine Automation im HA-Editor geändert, bietet Steckwerk beim Öffnen an, die neue Fassung als Blöcke zu laden. Funktionen und lose Blöcke gehen dabei verloren.
- Ein Skript behält seine Kennung (`script.…`), auch wenn du es später umbenennst.
- Funktionen gelten nur innerhalb einer Automation, liefern keinen Wert zurück und dürfen sich nicht selbst aufrufen.
- Beim Speichern merkt sich Steckwerk die letzten zehn früheren Fassungen je Automation.
- Die Blöcke liegen in `/config/.storage/steckwerk` und sind damit in HA-Backups enthalten.

## Entwicklung
`npm install`, `npm run build` baut `frontend/panel.js`, `npm test` prüft YAML-Erzeugung und Import. Neue Blöcke: Aussehen in `src/blocks.js`, Übersetzung in `src/generator.js`, Rückweg in `src/importer.js`.

## Lizenz
[MIT](LICENSE). Die mitgelieferten Bibliotheken (Blockly, js-yaml, Material Design Icons) stehen unter ihren [eigenen Lizenzen](custom_components/steckwerk/frontend/THIRD_PARTY_LICENSES.txt).
