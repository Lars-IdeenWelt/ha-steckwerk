import * as Blockly from 'blockly/core';
import {FieldPick} from './fields.js';

const {FieldNumber, FieldTextInput, FieldDropdown, FieldCheckbox} = Blockly;
const NUM = {domains: ['sensor', 'number', 'input_number', 'counter'], numeric: true};
const SWITCHABLE = {domains: ['light', 'switch', 'input_boolean', 'fan', 'media_player', 'climate', 'humidifier', 'siren', 'remote', 'automation', 'group']};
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

const def = (type, style, check, tooltip, build) => {
  Blockly.Blocks[type] = {
    init() {
      build(this);
      this.setStyle(style);
      this.setTooltip(tooltip);
      if (check === 'Boolean') this.setOutput(true, 'Boolean');
      else if (check) {
        this.setPreviousStatement(true, check);
        this.setNextStatement(true, check);
      }
    },
  };
};
const trigger = (t, tip, b) => def(t, 'trigger', 'Trigger', tip, b);
const condition = (t, tip, b) => def(t, 'condition', 'Boolean', tip, b);
const action = (t, style, tip, b) => def(t, style, 'Action', tip, b);

export function defineBlocks() {
  def('ha_when', 'trigger', null, 'Die Automation startet, sobald einer der Auslöser eintritt.', (b) => {
    line(b, '⚡ Wenn eines davon passiert');
    b.appendStatementInput('TRIGGERS').setCheck('Trigger');
    b.appendStatementInput('DO').setCheck('Action').appendField('dann');
    line(b, 'bei erneutem Auslösen', [new FieldDropdown([['neu starten', 'restart'], ['ignorieren', 'single'], ['anstellen', 'queued'], ['parallel laufen', 'parallel']]), 'MODE']);
  });

  trigger('ha_t_state', 'Löst aus, wenn das Gerät diesen Zustand erreicht. Dauer 0 = sofort.', (b) =>
    line(b, '🔔', [entity(), 'ENTITY'], 'wechselt auf', [state(), 'STATE'], 'seit', [pos(0), 'FOR'], [unit(), 'UNIT']));
  trigger('ha_t_change', 'Löst bei jeder Änderung des Zustands aus.', (b) => line(b, '🔔', [entity(), 'ENTITY'], 'ändert sich'));
  trigger('ha_t_numeric', 'Löst aus, wenn der Wert die Grenze überschreitet oder unterschreitet. Dauer 0 = sofort.', (b) =>
    line(b, '📈', [entity(NUM), 'ENTITY'], 'geht', [limit(), 'OP'], [new FieldNumber(20), 'VALUE'], 'seit', [pos(0), 'FOR'], [unit(), 'UNIT']));
  trigger('ha_t_time', 'Löst jeden Tag um diese Uhrzeit aus.', (b) => line(b, '🕒 täglich um', [time('07:00'), 'TIME'], 'Uhr'));
  trigger('ha_t_interval', 'Löst regelmäßig aus.', (b) =>
    line(b, '🔁 alle', [new FieldDropdown(['1', '2', '5', '10', '15', '20', '30'].map((n) => [n, n])), 'N'], 'Minuten'));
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

  action('ha_a_switch', 'device', 'Schaltet ein Gerät.', (b) =>
    line(b, '🔌 schalte', [entity(SWITCHABLE), 'ENTITY'], [new FieldDropdown([['ein', 'turn_on'], ['aus', 'turn_off'], ['um', 'toggle']]), 'OP']));
  action('ha_a_light', 'device', 'Schaltet ein Licht mit dieser Helligkeit ein.', (b) =>
    line(b, '💡 schalte', [entity({domains: ['light']}), 'ENTITY'], 'ein mit', [pos(60, 100), 'VALUE'], '% Helligkeit'));
  action('ha_a_cover', 'device', 'Öffnet, schließt oder stoppt einen Rollladen.', (b) =>
    line(b, '🪟', [new FieldDropdown([['öffne', 'open_cover'], ['schließe', 'close_cover'], ['stoppe', 'stop_cover']]), 'OP'], [entity({domains: ['cover']}), 'ENTITY']));
  action('ha_a_position', 'device', '0 % = geschlossen, 100 % = offen.', (b) =>
    line(b, '🪟 fahre', [entity({domains: ['cover']}), 'ENTITY'], 'auf', [pos(50, 100), 'VALUE'], '% offen'));
  action('ha_a_climate', 'device', 'Stellt die Zieltemperatur ein.', (b) =>
    line(b, '🌡️ stelle', [entity({domains: ['climate']}), 'ENTITY'], 'auf', [new FieldNumber(21), 'VALUE'], '°'));
  action('ha_a_run', 'device', 'Aktiviert eine Szene oder startet ein Skript.', (b) =>
    line(b, '🎬 starte Szene/Skript', [entity({domains: ['scene', 'script']}), 'ENTITY']));
  action('ha_a_action', 'device', 'Führt eine beliebige Home-Assistant-Aktion aus. Daten zum Beispiel: volume_level: 0.3', (b) => {
    line(b, '⚙️ Aktion', [new FieldPick('action'), 'ACTION']);
    line(b, 'Gerät (optional)', [entity(), 'ENTITY'], 'Daten', [new FieldTextInput(''), 'DATA']);
  });

  action('ha_a_wait', 'wait', 'Wartet diese Zeit ab.', (b) => line(b, '⏳ warte', [pos(3), 'VALUE'], [unit(), 'UNIT']));
  action('ha_a_wait_until', 'wait', 'Wartet, bis der Zustand erreicht ist. Nach der Höchstdauer geht es trotzdem weiter. 0 = unbegrenzt.', (b) =>
    line(b, '⏳ warte bis', [entity(), 'ENTITY'], [state(), 'STATE'], 'ist, höchstens', [pos(0), 'TIMEOUT'], [unit(), 'UNIT']));
  action('ha_a_notify', 'notify', 'Schickt eine Nachricht.', (b) =>
    line(b, '📱 sende an', [new FieldPick('notify', {value: 'persistent_notification.create'}), 'TARGET'], 'Text', [new FieldTextInput('Hallo!'), 'MESSAGE']));
}

const cat = (name, style, ...items) => ({
  kind: 'category', name, categorystyle: `${style}_category`,
  contents: items.map((i) => ({kind: 'block', ...(typeof i === 'string' ? {type: i} : i)})),
});

export const toolbox = {
  kind: 'categoryToolbox',
  contents: [
    cat('Auslöser', 'trigger', 'ha_t_state', 'ha_t_change', 'ha_t_numeric', 'ha_t_time', 'ha_t_interval', 'ha_t_sun', 'ha_t_start'),
    cat('Logik', 'logic', 'controls_if', {type: 'controls_if', extraState: {hasElse: true}}, 'logic_operation', 'logic_negate'),
    cat('Bedingungen', 'condition', 'ha_c_state', 'ha_c_numeric', 'ha_c_sun', 'ha_c_time', 'ha_c_weekday'),
    cat('Geräte steuern', 'device', 'ha_a_switch', 'ha_a_light', 'ha_a_cover', 'ha_a_position', 'ha_a_climate', 'ha_a_run', 'ha_a_action'),
    cat('Warten', 'wait', 'ha_a_wait', 'ha_a_wait_until'),
    cat('Nachrichten', 'notify', 'ha_a_notify'),
  ],
};

export const emptyWorkspace = () => ({
  blocks: {languageVersion: 0, blocks: [{type: 'ha_when', x: 30, y: 30, deletable: false}]},
});

const COLOURS = {trigger: '#b86e00', condition: '#00796b', device: '#1976d2', wait: '#6d4cc2', notify: '#c2185b', logic: '#4f6d9c'};
export const makeTheme = (dark) => Blockly.Theme.defineTheme(`ha_${dark ? 'dark' : 'light'}`, {
  name: `ha_${dark ? 'dark' : 'light'}`,
  base: Blockly.Themes.Classic,
  blockStyles: {
    ...Object.fromEntries(Object.entries(COLOURS).map(([k, c]) => [k, {colourPrimary: c}])),
    logic_blocks: {colourPrimary: COLOURS.logic},
  },
  categoryStyles: Object.fromEntries(Object.entries(COLOURS).map(([k, c]) => [`${k}_category`, {colour: c}])),
  fontStyle: {family: 'Roboto, "Segoe UI", system-ui, sans-serif', size: 11.5},
  componentStyles: dark ?
    {workspaceBackgroundColour: '#111', toolboxBackgroundColour: '#1c1c1c', toolboxForegroundColour: '#e1e1e1', flyoutBackgroundColour: '#2a2a2a', flyoutForegroundColour: '#ccc', flyoutOpacity: 1, scrollbarColour: '#555'} :
    {workspaceBackgroundColour: '#fafafa', toolboxBackgroundColour: '#fff', toolboxForegroundColour: '#212121', flyoutBackgroundColour: '#eceff1', flyoutForegroundColour: '#555', flyoutOpacity: 1, scrollbarColour: '#bbb'},
});
