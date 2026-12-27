# Steckwerk

Automationen aus Blöcken für Home Assistant, ähnlich wie Blockly in ioBroker. Beim Speichern entstehen normale Home-Assistant-Automationen. Sie laufen auch ohne den Editor weiter.

![Steckwerk in Home Assistant](screenshot.png)

## Was geht
- **Auslöser:** Zustand, Messwert, Uhrzeit, Intervall, Sonne, Start von Home Assistant
- **Logik:** falls / sonst falls / sonst, und/oder/nicht, Vergleiche
- **Schleifen:** wiederhole, solange/bis, zählen
- **Werte, Text und Variablen:** Messwerte lesen, rechnen, runden, Texte zusammensetzen
- **Aktionen:** Licht, Schalter, Rollladen, Heizung, Helfer, Szenen, Skripte, Nachrichten und jede andere HA-Aktion
- **Testlauf (▶) und Ablauf:** zeigt Schritt für Schritt, welche Blöcke gelaufen sind und welche Werte die Variablen hatten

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

In der `configuration.yaml` muss `automation: !include automations.yaml` stehen. Das ist bei einer normalen Installation schon so.

## Gut zu wissen
- Ein Testlauf schaltet echte Geräte. Er überspringt nur den Auslöser.
- Variablen gelten für einen Durchlauf und starten bei 0. Für dauerhafte Werte in Home Assistant einen Helfer (Zahl oder Text) anlegen und mit „setze Helfer“ beschreiben.
- Mit offenen Fehlern wird nur ein Entwurf gespeichert. Eine schon laufende Version bleibt unverändert.
- Änderungen im normalen HA-Editor erscheinen nicht in den Blöcken. Vor dem Überschreiben fragt der Editor nach.
- Vorhandene Automationen lassen sich noch nicht als Blöcke öffnen.
- Die Blöcke liegen in `/config/.storage/steckwerk` und sind damit in HA-Backups enthalten.

## Entwicklung
`npm install`, `npm run build` baut `frontend/panel.js`, `npm test` prüft die YAML-Erzeugung. Neue Blöcke: Aussehen in `src/blocks.js`, Übersetzung in `src/generator.js`.

## Lizenz
[MIT](LICENSE). Die mitgelieferten Bibliotheken (Blockly, js-yaml, Material Design Icons) stehen unter ihren [eigenen Lizenzen](custom_components/steckwerk/frontend/THIRD_PARTY_LICENSES.txt).
