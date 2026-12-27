import * as Blockly from 'blockly/core';
import {FieldPick, FieldYaml} from './fields.js';

const {FieldNumber, FieldTextInput, FieldDropdown, FieldCheckbox} = Blockly;
const NUM = {domains: ['sensor', 'number', 'input_number', 'counter'], numeric: true};
const SWITCHABLE = {multi: true, domains: ['light', 'switch', 'input_boolean', 'fan', 'media_player', 'climate', 'humidifier', 'siren', 'remote', 'automation', 'group']};
export const DAYS = [['Mo', 'mon'], ['Di', 'tue'], ['Mi', 'wed'], ['Do', 'thu'], ['Fr', 'fri'], ['Sa', 'sat'], ['So', 'sun']];

const entity = (o) => new FieldPick('entity', o);
const state = () => new FieldPick('state', {value: 'on'});
const pos = (v, max) => new FieldNumber(v, 0, max);
const limit = () => new FieldDropdown([['unter', 'below'], ['über', 'above']]);
const unit = () => new FieldDropdown([['Minuten', 'minutes'], ['Sekunden', 'seconds'], ['Stunden', 'hours']]);
const time = (v) => new FieldTextInput(v, (t) => {
  const m = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(t.trim());
  return m ? `${m[1].padStart(2, '0')}:${m[2]}` : null;
});

/** Zeile aus Texten und [Feld, Name]-Paaren bauen. */
const line = (block, ...parts) => {
  const input = block.appendDummyInput();
  for (const p of parts) Array.isArray(p) ? input.appendField(...p) : input.appendField(p);
};

/** Anschluss für einen Wert: Zahl, Text, Variable oder Rechnung. */
const slot = (block, before, name, check, after) => {
  const input = block.appendValueInput(name);
  if (check) input.setCheck(check);
  for (const p of before) Array.isArray(p) ? input.appendField(...p) : input.appendField(p);
  if (after) line(block, ...after);
  block.setInputsInline(true);
};

const def = (type, style, check, tooltip, build) => {
  Blockly.Blocks[type] = {
    init() {
      build(this);
      this.setStyle(style);
      this.setTooltip(tooltip);
      if (check === 'Boolean') this.setOutput(true, 'Boolean');
      else if (check?.output !== undefined) this.setOutput(true, check.output);
      else if (check) {
        this.setPreviousStatement(true, check);
        this.setNextStatement(true, check);
      }
    },
  };
};
const trigger = (t, tip, b) => def(t, 'trigger', 'Trigger', tip, b);
const condition = (t, tip, b) => def(t, 'condition', 'Boolean', tip, b);
const value = (t, style, type, tip, b) => def(t, style, {output: type}, tip, b);
const action = (t, style, tip, b) => def(t, style, 'Action', tip, b);

export function defineBlocks() {
  def('ha_when', 'trigger', null, 'Die Automation startet, sobald einer der Auslöser eintritt.', (b) => {
    line(b, '⚡ Wenn eines davon passiert');
    b.appendStatementInput('TRIGGERS').setCheck('Trigger');
    b.appendValueInput('COND').setCheck('Boolean').appendField('aber nur, wenn');
    b.appendStatementInput('DO').setCheck('Action').appendField('dann');
    line(b, 'bei erneutem Auslösen', [new FieldDropdown([['neu starten', 'restart'], ['ignorieren', 'single'], ['anstellen', 'queued'], ['parallel laufen', 'parallel']]), 'MODE']);
  });

  def('ha_script', 'device', null, 'Ein Skript läuft, wenn eine Automation, ein Dashboard-Knopf oder ein anderes Skript es startet.', (b) => {
    line(b, '📜 Skript');
    b.appendStatementInput('DO').setCheck('Action').appendField('mache');
    line(b, 'bei erneutem Start', [new FieldDropdown([['ignorieren', 'single'], ['neu starten', 'restart'], ['anstellen', 'queued'], ['parallel laufen', 'parallel']]), 'MODE']);
  });

  trigger('ha_t_state', 'Löst aus, wenn das Gerät diesen Zustand erreicht. Dauer 0 = sofort.', (b) =>
    line(b, '🔔', [entity(), 'ENTITY'], 'wechselt auf', [state(), 'STATE'], 'seit', [pos(0), 'FOR'], [unit(), 'UNIT']));
  trigger('ha_t_from', 'Löst nur bei genau diesem Wechsel aus. Dauer 0 = sofort.', (b) =>
    line(b, '🔔', [entity(), 'ENTITY'], 'wechselt von', [new FieldPick('state', {value: 'off'}), 'FROM'], 'auf', [state(), 'STATE'], 'seit', [pos(0), 'FOR'], [unit(), 'UNIT']));
  trigger('ha_t_change', 'Löst bei jeder Änderung aus.', (b) =>
    line(b, '🔔', [entity(), 'ENTITY'], 'ändert', [new FieldDropdown([['den Zustand', 'state'], ['Zustand oder Eigenschaften', 'any']]), 'WHAT']));
  trigger('ha_t_numeric', 'Löst aus, wenn der Wert die Grenze überschreitet oder unterschreitet. Dauer 0 = sofort.', (b) =>
    line(b, '📈', [entity(NUM), 'ENTITY'], 'geht', [limit(), 'OP'], [new FieldNumber(20), 'VALUE'], 'seit', [pos(0), 'FOR'], [unit(), 'UNIT']));
  trigger('ha_t_time', 'Löst jeden Tag um diese Uhrzeit aus.', (b) => line(b, '🕒 täglich um', [time('07:00'), 'TIME'], 'Uhr'));
  trigger('ha_t_time_helper', 'Löst zu der Uhrzeit aus, die im Helfer „Datum und/oder Uhrzeit“ eingestellt ist.', (b) =>
    line(b, '🕒 zur Zeit aus', [entity({domains: ['input_datetime']}), 'ENTITY']));
  trigger('ha_t_template', 'Löst aus, sobald die Bedingung wahr wird. Danach erst wieder, wenn sie zwischendurch falsch war. Dauer 0 = sofort.', (b) =>
    slot(b, ['✨ sobald gilt'], 'COND', 'Boolean', ['seit', [pos(0), 'FOR'], [unit(), 'UNIT']]));
  trigger('ha_t_interval', 'Löst regelmäßig aus.', (b) =>
    line(b, '🔁 alle', [new FieldDropdown(['1', '2', '5', '10', '15', '20', '30'].map((n) => [n, n])), 'N'], 'Minuten'));
  const device = (part, ...before) => (b) =>
    line(b, ...before, [new FieldPick('device'), 'DEVICE'], ':', [new FieldPick('automation', {part}), 'WHAT']);
  const persons = (...d) => entity({domains: d});
  const zone = () => new FieldPick('entity', {domains: ['zone'], value: 'zone.home'});
  trigger('ha_t_device', 'Alles, was ein Gerät selbst meldet, zum Beispiel ein Tastendruck.', device('trigger', '🔘'));
  trigger('ha_t_zone', 'Löst aus, wenn eine Person eine Zone betritt oder verlässt.', (b) =>
    line(b, '📍', [persons('person', 'device_tracker'), 'ENTITY'], [new FieldDropdown([['betritt', 'enter'], ['verlässt', 'leave']]), 'EVENT'], [zone(), 'ZONE']));
  trigger('ha_t_tag', 'Löst aus, wenn dieser NFC-Tag gescannt wird.', (b) => line(b, '🏷️ Tag', [new FieldPick('tag'), 'TAG'], 'gescannt'));
  trigger('ha_t_mqtt', 'Löst bei einer MQTT-Nachricht aus. Ohne Inhalt bei jeder Nachricht zu diesem Thema.', (b) =>
    line(b, '📨 MQTT', [new FieldTextInput('thema/unterthema'), 'TOPIC'], 'empfängt (leer = alles)', [new FieldTextInput(''), 'PAYLOAD']));
  trigger('ha_t_event', 'Löst bei einem Ereignis von Home Assistant aus. Daten zum Beispiel: name: wert', (b) =>
    line(b, '🛰️ Ereignis', [new FieldTextInput(''), 'TYPE'], 'mit Daten', [new FieldTextInput(''), 'DATA']));
  trigger('ha_t_sun', 'Löst bei Sonnenauf- oder -untergang aus, auf Wunsch versetzt.', (b) =>
    line(b, '🌅', [pos(0, 720), 'OFFSET'], 'Min.', [new FieldDropdown([['nach', '+'], ['vor', '-']]), 'SIGN'], [new FieldDropdown([['Sonnenuntergang', 'sunset'], ['Sonnenaufgang', 'sunrise']]), 'EVENT']));
  trigger('ha_t_start', 'Löst nach dem Start von Home Assistant aus.', (b) => line(b, '🏠 Home Assistant ist gestartet'));

  condition('ha_c_state', 'Prüft den aktuellen Zustand.', (b) =>
    line(b, [entity(), 'ENTITY'], [new FieldDropdown([['ist', 'is'], ['ist nicht', 'not']]), 'OP'], [state(), 'STATE']));
  condition('ha_c_numeric', 'Prüft den aktuellen Wert.', (b) =>
    line(b, [entity(NUM), 'ENTITY'], 'ist', [limit(), 'OP'], [new FieldNumber(20), 'VALUE']));
  condition('ha_c_sun', 'Prüft, ob die Sonne unter oder über dem Horizont steht.', (b) =>
    line(b, 'es ist', [new FieldDropdown([['🌙 dunkel', 'below_horizon'], ['☀️ hell', 'above_horizon']]), 'STATE']));
  condition('ha_c_time', 'Prüft die Uhrzeit. Funktioniert auch über Mitternacht.', (b) =>
    line(b, '🕒 es ist zwischen', [time('22:00'), 'AFTER'], 'und', [time('06:00'), 'BEFORE'], 'Uhr'));
  condition('ha_c_weekday', 'Prüft den Wochentag.', (b) =>
    line(b, '📅 heute ist', ...DAYS.flatMap(([label, d]) => [label, [new FieldCheckbox(!['sat', 'sun'].includes(d)), d]])));

  condition('ha_c_zone', 'Prüft, ob eine Person gerade in dieser Zone ist.', (b) =>
    line(b, '📍', [persons('person', 'device_tracker'), 'ENTITY'], 'ist in', [zone(), 'ZONE']));
  condition('ha_c_device', 'Eine Bedingung, die das Gerät selbst mitbringt.', device('condition', '🔘'));
  condition('ha_c_trigger', 'Prüft, welcher Auslöser die Automation gestartet hat. Beim Testlauf ist das keiner.', (b) =>
    line(b, '⚡ ausgelöst durch', [new FieldPick('trigger'), 'TRIGGER']));

  action('ha_a_area', 'device', 'Schaltet alle Geräte dieser Art in einem Bereich.', (b) =>
    line(b, '🏠 schalte alle', [new FieldDropdown([['Lichter', 'light'], ['Schalter', 'switch'], ['Ventilatoren', 'fan'], ['Medienplayer', 'media_player']]), 'KIND'], 'in', [new FieldPick('area', {multi: true}), 'ENTITY'], [new FieldDropdown([['ein', 'turn_on'], ['aus', 'turn_off'], ['um', 'toggle']]), 'OP']));
  action('ha_a_switch', 'device', 'Schaltet ein Gerät.', (b) =>
    line(b, '🔌 schalte', [entity(SWITCHABLE), 'ENTITY'], [new FieldDropdown([['ein', 'turn_on'], ['aus', 'turn_off'], ['um', 'toggle']]), 'OP']));
  action('ha_a_light', 'device', 'Schaltet ein Licht mit dieser Helligkeit ein.', (b) =>
    slot(b, ['💡 schalte', [entity({domains: ['light'], multi: true, areas: true}), 'ENTITY'], 'ein mit'], 'VALUE', 'Number', ['% Helligkeit']));
  action('ha_a_cover', 'device', 'Öffnet, schließt oder stoppt einen Rollladen.', (b) =>
    line(b, '🪟', [new FieldDropdown([['öffne', 'open_cover'], ['schließe', 'close_cover'], ['stoppe', 'stop_cover']]), 'OP'], [entity({domains: ['cover'], multi: true, areas: true}), 'ENTITY']));
  action('ha_a_position', 'device', '0 % = geschlossen, 100 % = offen.', (b) =>
    slot(b, ['🪟 fahre', [entity({domains: ['cover'], multi: true, areas: true}), 'ENTITY'], 'auf'], 'VALUE', 'Number', ['% offen']));
  action('ha_a_climate', 'device', 'Stellt die Zieltemperatur ein.', (b) =>
    slot(b, ['🌡️ stelle', [entity({domains: ['climate'], multi: true, areas: true}), 'ENTITY'], 'auf'], 'VALUE', 'Number', ['°']));
  action('ha_a_set', 'device', 'Schreibt einen Wert in einen Helfer. Helfer behalten ihren Wert dauerhaft, auch nach einem Neustart.', (b) =>
    slot(b, ['💾 setze Helfer', [entity({domains: ['input_number', 'input_text', 'input_select', 'number', 'text', 'select']}), 'ENTITY'], 'auf'], 'VALUE'));
  action('ha_a_run', 'device', 'Aktiviert eine Szene oder startet ein Skript.', (b) =>
    line(b, '🎬 starte Szene/Skript', [entity({domains: ['scene', 'script'], multi: true}), 'ENTITY']));
  action('ha_a_script', 'device', 'Startet ein Skript. Angaben zum Beispiel: raum: Küche, prozent: 40', (b) => {
    line(b, '📜 starte Skript', [entity({domains: ['script']}), 'ENTITY'], 'und', [new FieldDropdown([['warte, bis es fertig ist', 'wait'], ['mache gleich weiter', 'go']]), 'WAIT']);
    line(b, 'mit Angaben (optional)', [new FieldTextInput(''), 'DATA']);
  });
  action('ha_a_device', 'device', 'Eine Aktion, die das Gerät selbst mitbringt.', device('action', '🔘'));
  action('ha_a_mqtt', 'notify', 'Schickt eine MQTT-Nachricht. „merken“ hebt sie für später verbundene Geräte auf.', (b) =>
    slot(b, ['📨 sende MQTT an', [new FieldTextInput('thema/unterthema'), 'TOPIC'], 'Inhalt'], 'MESSAGE', null, ['merken', [new FieldCheckbox(false), 'RETAIN']]));
  action('ha_a_action', 'device', 'Führt eine beliebige Home-Assistant-Aktion aus. Daten zum Beispiel: volume_level: 0.3', (b) => {
    line(b, '⚙️ Aktion', [new FieldPick('action'), 'ACTION']);
    line(b, 'Gerät (optional)', [entity({multi: true, areas: true}), 'ENTITY'], 'Daten', [new FieldTextInput(''), 'DATA']);
  });

  action('ha_a_wait', 'wait', 'Wartet diese Zeit ab.', (b) => slot(b, ['⏳ warte'], 'VALUE', 'Number', [[unit(), 'UNIT']]));
  action('ha_a_stop', 'wait', 'Beendet diesen Durchlauf sofort. Alles danach wird nicht mehr ausgeführt.', (b) => line(b, '⏹️ Durchlauf beenden'));
  const after = () => new FieldDropdown([['trotzdem weiter', 'go'], ['Durchlauf beenden', 'stop']]);
  action('ha_a_wait_trigger', 'wait', 'Wartet, bis einer dieser Auslöser eintritt. Höchstdauer 0 = unbegrenzt.', (b) => {
    line(b, '⏳ warte, bis eines davon passiert');
    b.appendStatementInput('TRIGGERS').setCheck('Trigger');
    line(b, 'höchstens', [pos(0), 'TIMEOUT'], [unit(), 'UNIT'], ', danach', [after(), 'AFTER']);
  });
  action('ha_a_parallel', 'wait', 'Beide Teile laufen gleichzeitig. Weiter geht es, wenn beide fertig sind. Für mehr Teile einen zweiten Block hineinstecken.', (b) => {
    b.appendStatementInput('DO0').setCheck('Action').appendField('⇉ gleichzeitig');
    b.appendStatementInput('DO1').setCheck('Action').appendField('und');
  });
  action('ha_a_wait_until', 'wait', 'Wartet, bis der Zustand erreicht ist. Höchstdauer 0 = unbegrenzt.', (b) =>
    line(b, '⏳ warte bis', [entity(), 'ENTITY'], [state(), 'STATE'], 'ist, höchstens', [pos(0), 'TIMEOUT'], [unit(), 'UNIT'], ', danach', [after(), 'AFTER']));
  action('ha_a_notify', 'notify', 'Schickt eine Nachricht.', (b) =>
    slot(b, ['📱 sende an', [new FieldPick('notify', {value: 'persistent_notification.create'}), 'TARGET'], 'Text'], 'MESSAGE'));

  const RAW = 'Für alles, wofür es noch keinen eigenen Block gibt. Anklicken zum Bearbeiten.';
  const raw = (b) => line(b, '📄 YAML', [new FieldYaml(), 'YAML']);
  trigger('ha_t_yaml', RAW, raw);
  condition('ha_c_yaml', RAW, raw);
  action('ha_a_yaml', 'device', RAW, raw);

  action('ha_a_until', 'loop', 'Führt die Schritte mindestens einmal aus und prüft erst danach.', (b) => {
    b.appendStatementInput('DO').setCheck('Action').appendField('wiederhole');
    b.appendValueInput('BOOL').setCheck('Boolean').appendField('bis danach gilt');
  });

  value('ha_v_template', 'text', null, 'Eine Home-Assistant-Vorlage ohne die geschweiften Klammern, zum Beispiel states("sensor.x") | float(0)', (b) =>
    line(b, 'Vorlage', [new FieldTextInput(''), 'TEXT']));
  value('ha_v_number', 'math', 'Number', 'Aktueller Messwert als Zahl. Ist das Gerät nicht verfügbar, ist der Wert 0.', (b) =>
    line(b, 'Wert von', [entity(NUM), 'ENTITY']));
  value('ha_v_round', 'math', 'Number', 'Rundet auf so viele Nachkommastellen.', (b) =>
    slot(b, ['runde'], 'VALUE', 'Number', ['auf', [new FieldNumber(1, 0, 6, 1), 'DIGITS'], 'Stellen']));
  value('ha_v_minmax', 'math', 'Number', 'Nimmt den kleineren oder größeren der beiden Werte.', (b) => {
    slot(b, [[new FieldDropdown([['kleinerer Wert von', 'min'], ['größerer Wert von', 'max']]), 'OP']], 'A', 'Number');
    slot(b, ['und'], 'B', 'Number');
  });
  value('ha_v_state', 'text', 'String', 'Aktueller Zustand als Text, so wie Home Assistant ihn speichert, zum Beispiel on oder off.', (b) =>
    line(b, 'Zustand von', [entity(), 'ENTITY']));
  value('ha_v_attr', 'text', null, 'Eine Eigenschaft des Geräts, zum Beispiel die Helligkeit eines Lichts.', (b) =>
    line(b, 'Eigenschaft', [new FieldPick('attribute'), 'ATTR'], 'von', [entity(), 'ENTITY']));
  value('ha_v_time', 'text', 'String', 'Uhrzeit, Datum oder Wochentag von jetzt.', (b) =>
    line(b, 'aktuelle(s)', [new FieldDropdown([['Uhrzeit', 'time'], ['Datum', 'date'], ['Stunde', 'hour'], ['Wochentag', 'day']]), 'WHAT']));
  value('ha_v_field', 'text', null, 'Eine Angabe, die beim Start des Skripts mitgegeben wurde. Fehlt sie, gilt der Wert dahinter.', (b) =>
    line(b, 'Angabe', [new FieldTextInput('name', (t) => t.trim().toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '_').replace(/^[_0-9]+|_+$/g, '') || null), 'NAME'], ', sonst', [new FieldTextInput('0'), 'DEFAULT']));
  value('ha_v_trigger', 'text', null, 'Angaben zum Gerät, das ausgelöst hat. Bei Zeit-Auslösern und beim Testlauf leer.', (b) =>
    line(b, 'Auslöser:', [new FieldDropdown([['neuer Zustand', 'to'], ['alter Zustand', 'from'], ['Name des Geräts', 'name'], ['Inhalt der MQTT-Nachricht', 'payload']]), 'WHAT']));
}

const cat = (name, style, ...items) => ({
  kind: 'category', name, categorystyle: `${style}_category`,
  contents: items.map((i) => ({kind: 'block', ...(typeof i === 'string' ? {type: i} : i)})),
});

const n = (v) => ({shadow: {type: 'math_number', fields: {NUM: v}}});
const t = (v) => ({shadow: {type: 'text', fields: {TEXT: v}}});
const b = (type, inputs, more) => ({type, inputs, ...more});
/** Wird beim Öffnen gefüllt, siehe registerToolboxCategoryCallback in panel.js. */
export const VARIABLES = 'STECKWERK_VARIABLES';
export const FUNCTIONS = 'STECKWERK_FUNCTIONS';

export const toolbox = {
  kind: 'categoryToolbox',
  contents: [
    cat('Auslöser', 'trigger', 'ha_t_state', 'ha_t_from', 'ha_t_change', 'ha_t_numeric', 'ha_t_device', 'ha_t_zone', 'ha_t_template', 'ha_t_time', 'ha_t_time_helper', 'ha_t_interval', 'ha_t_sun', 'ha_t_tag', 'ha_t_mqtt', 'ha_t_event', 'ha_t_start', 'ha_t_yaml'),
    cat('Logik', 'logic', 'controls_if', {type: 'controls_if', extraState: {hasElse: true}}, 'logic_operation', 'logic_negate', b('logic_compare', {A: n(1), B: n(1)}), 'logic_boolean'),
    cat('Bedingungen', 'condition', 'ha_c_state', 'ha_c_numeric', 'ha_c_sun', 'ha_c_time', 'ha_c_weekday', 'ha_c_zone', 'ha_c_device', 'ha_c_trigger', 'ha_c_yaml'),
    cat('Geräte steuern', 'device', 'ha_a_switch', 'ha_a_area', b('ha_a_light', {VALUE: n(60)}), 'ha_a_cover', b('ha_a_position', {VALUE: n(50)}), b('ha_a_climate', {VALUE: n(21)}), b('ha_a_set', {VALUE: n(0)}), 'ha_a_run', 'ha_a_script', 'ha_a_device', 'ha_a_action', 'ha_a_yaml'),
    cat('Warten & Ablauf', 'wait', b('ha_a_wait', {VALUE: n(3)}), 'ha_a_wait_until', 'ha_a_wait_trigger', 'ha_a_parallel', 'ha_a_stop'),
    cat('Schleifen', 'loop', b('controls_repeat_ext', {TIMES: n(3)}), 'controls_whileUntil', 'ha_a_until', b('controls_for', {FROM: n(1), TO: n(10), BY: n(1)})),
    cat('Nachrichten', 'notify', b('ha_a_notify', {MESSAGE: t('Hallo!')}), b('ha_a_mqtt', {MESSAGE: t('ON')})),
    cat('Werte & Rechnen', 'math', 'math_number', 'ha_v_number', b('math_arithmetic', {A: n(1), B: n(1)}), b('ha_v_round', {VALUE: n(3.14)}), b('ha_v_minmax', {A: n(1), B: n(2)}), b('math_random_int', {FROM: n(1), TO: n(100)})),
    cat('Text', 'text', 'text', 'text_join', 'ha_v_state', 'ha_v_attr', 'ha_v_time', 'ha_v_trigger', 'ha_v_field', 'ha_v_template'),
    {kind: 'category', name: 'Variablen', categorystyle: 'variable_category', custom: VARIABLES},
    {kind: 'category', name: 'Funktionen', categorystyle: 'procedure_category', custom: FUNCTIONS},
  ],
};

/** In Skripten gibt es keinen Auslöser, in Automationen keine Angaben. */
const ONLY = {script: ['ha_v_field'], automation: ['ha_c_trigger', 'ha_v_trigger']};
export const toolboxFor = (script) => ({
  ...toolbox,
  contents: toolbox.contents.map((c) => c.contents ? {...c, contents: c.contents.filter((i) => !ONLY[script ? 'automation' : 'script'].includes(i.type))} : c),
});

/** Felder aus Version 0.1, die jetzt Anschlüsse sind. */
const MOVED = {
  ha_a_light: ['VALUE', n], ha_a_position: ['VALUE', n], ha_a_climate: ['VALUE', n], ha_a_wait: ['VALUE', n],
  ha_a_notify: ['MESSAGE', t],
};

/** Bringt gespeicherte Blöcke aus Version 0.1 auf den aktuellen Aufbau. */
export function migrate(workspace) {
  const ws = structuredClone(workspace);
  const walk = (block) => {
    if (!block) return;
    const [name, make] = MOVED[block.type] || [];
    if (name && block.fields && name in block.fields) {
      block.inputs = {...block.inputs, [name]: make(block.fields[name])};
      delete block.fields[name];
    }
    for (const c of [...Object.values(block.inputs || {}), block.next || {}]) {
      walk(c.block);
      walk(c.shadow);
    }
  };
  ws.blocks?.blocks?.forEach(walk);
  return ws;
}

export const isScriptWorkspace = (ws) => !!ws.blocks?.blocks?.some((b) => b.type === 'ha_script');
export const emptyWorkspace = (type = 'ha_when') => ({
  blocks: {languageVersion: 0, blocks: [{type, x: 30, y: 30, deletable: false}]},
});

const COLOURS = {trigger: '#b86e00', condition: '#00796b', device: '#1976d2', wait: '#6d4cc2', notify: '#c2185b', logic: '#4f6d9c', loop: '#4a7a24', math: '#4757b2', text: '#00737d', variable: '#a0425f', procedure: '#7b3f98'};
export const makeTheme = (dark) => Blockly.Theme.defineTheme(`ha_${dark ? 'dark' : 'light'}`, {
  name: `ha_${dark ? 'dark' : 'light'}`,
  base: Blockly.Themes.Classic,
  blockStyles: {
    ...Object.fromEntries(Object.entries(COLOURS).map(([k, c]) => [k, {colourPrimary: c}])),
    ...Object.fromEntries(['logic', 'loop', 'math', 'text', 'variable', 'procedure'].map((k) => [`${k}_blocks`, {colourPrimary: COLOURS[k]}])),
  },
  categoryStyles: Object.fromEntries(Object.entries(COLOURS).map(([k, c]) => [`${k}_category`, {colour: c}])),
  fontStyle: {family: 'Roboto, "Segoe UI", system-ui, sans-serif', size: 11.5},
  componentStyles: dark ?
    {workspaceBackgroundColour: '#111', toolboxBackgroundColour: '#1c1c1c', toolboxForegroundColour: '#e1e1e1', flyoutBackgroundColour: '#2a2a2a', flyoutForegroundColour: '#ccc', flyoutOpacity: 1, scrollbarColour: '#555'} :
    {workspaceBackgroundColour: '#fafafa', toolboxBackgroundColour: '#fff', toolboxForegroundColour: '#212121', flyoutBackgroundColour: '#eceff1', flyoutForegroundColour: '#555', flyoutOpacity: 1, scrollbarColour: '#bbb'},
});
