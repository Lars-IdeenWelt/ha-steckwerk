import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as Blockly from 'blockly/core';
import 'blockly/blocks';
import * as De from 'blockly/msg/de';
import yaml from 'js-yaml';
import {defineBlocks} from '../src/blocks.js';
import {generate} from '../src/generator.js';
import {canon, importAutomation, normalize} from '../src/importer.js';

Blockly.setLocale(De);
defineBlocks();
const load = (text) => yaml.load(text, {schema: yaml.CORE_SCHEMA});
const types = (r) => [...JSON.stringify(r.workspace).matchAll(/"type":"(\w+)"/g)].map((m) => m[1]);
const imp = (text, yamlBlocks = 0) => {
  const config = load(text);
  const before = canon(config);
  const r = importAutomation(config);
  assert.equal(canon(config), before, 'Original darf nicht verändert werden');
  assert.ok(r.exact);
  assert.equal(r.yamlBlocks, yamlBlocks, types(r).join());
  // Unabhängig vom Importer: laden, übersetzen, vergleichen
  const ws = new Blockly.Workspace();
  Blockly.serialization.workspaces.load(r.workspace, ws);
  const {config: back, problems} = generate(ws, config.alias || '');
  assert.deepEqual(problems.filter((p) => p.level === 'error' && !/fehlt/.test(p.text)), []);
  assert.equal(canon(normalize(back)), canon(normalize(config)));
  return {...r, back, types: types(r)};
};

test('typische Automation in alter Schreibweise', () => {
  const r = imp(`
alias: Flur
trigger:
  - platform: state
    entity_id: [binary_sensor.a, binary_sensor.b]
    to: 'on'
    for: '00:02:00'
  - platform: numeric_state
    entity_id: sensor.lux
    below: '30'
condition:
  - condition: time
    after: '22:00'
    weekday: [mon, tue]
  - "{{ is_state('sun.sun', 'below_horizon') }}"
action:
  - service: light.turn_on
    entity_id: light.flur
    data: {brightness_pct: 60}
  - delay: '00:03:00'
  - service: light.turn_off
    target: {entity_id: [light.flur, light.kueche]}
mode: restart`);
  assert.equal(r.types.filter((t) => t === 'ha_t_state').length, 2);
  assert.ok(['ha_t_numeric', 'ha_c_time', 'ha_c_weekday', 'ha_v_template', 'ha_a_light', 'ha_a_wait', 'ha_a_switch'].every((t) => r.types.includes(t)));
});

test('Verzweigungen, Schleifen, Variablen', () => {
  const r = imp(`
alias: Viel
triggers:
  - {trigger: sun, event: sunset, offset: '-00:30:00'}
  - {trigger: time, at: '07:15:00'}
  - {trigger: state, entity_id: cover.x, from: open, to: closed}
  - {trigger: state, entity_id: sensor.x}
  - {trigger: time_pattern, minutes: /5}
  - {trigger: homeassistant, event: start}
actions:
  - variables: {ziel: 21.5, text: Hallo}
  - choose:
      - conditions: [{condition: state, entity_id: a.b, state: 'on'}, {condition: numeric_state, entity_id: sensor.t, above: 5, below: 20}]
        sequence: [{action: climate.set_temperature, target: {entity_id: climate.x}, data: {temperature: '{{ ziel }}'}}]
      - conditions: {condition: not, conditions: [{condition: state, entity_id: a.c, state: x}]}
        sequence: {action: scene.turn_on, target: {entity_id: scene.abend}}
    default: [{action: notify.handy, data: {message: 'Es sind {{ ziel }} Grad'}}]
  - if: [{condition: or, conditions: [{condition: state, entity_id: sun.sun, state: below_horizon}, {condition: state, entity_id: a.d, state: 'off'}, {condition: state, entity_id: a.e, state: 'off'}]}]
    then: [{action: cover.set_cover_position, target: {entity_id: cover.x}, data: {position: 30}}]
  - repeat: {count: 3, sequence: [{action: light.toggle, target: {entity_id: light.x}}, {delay: {seconds: 1}}]}
  - repeat: {until: [{condition: state, entity_id: a.b, state: 'on'}], sequence: [{delay: 5}]}
  - repeat: {while: "{{ states('sensor.x') | int > 3 }}", sequence: [{delay: 5}]}
  - wait_template: "{{ is_state('a.b', 'off') }}"
    timeout: '00:01:00'
  - {action: media_player.volume_set, target: {entity_id: media_player.x}, data: {volume_level: 0.3}}
max: 5
mode: queued`);
  assert.equal(r.back.max, 5);
  assert.ok(r.types.includes('variables_get'));
  assert.ok('ziel' in r.back.actions[0].variables, 'Variablenname bleibt erhalten');
});

test('Unbekanntes bleibt als YAML-Block erhalten', () => {
  const r = imp(`
alias: Spezial
description: Meine Notiz
triggers:
  - {trigger: mqtt, topic: a/b, id: knopf}
  - {trigger: state, entity_id: a.b, to: 'on', id: x}
conditions:
  - {condition: trigger, id: knopf}
actions:
  - alias: Licht an
    action: light.turn_on
    target: {area_id: flur}
  - alias: Kurz warten
    delay: {seconds: 5}
  - if: [{condition: zone, entity_id: person.x, zone: zone.home}]
    then: [{parallel: [{delay: 1}, {delay: 2}]}]
  - {action: light.turn_off, target: {entity_id: light.x}, enabled: false}
  - {action: x.y, data: {a: null, datum: 2026-01-01}, continue_on_error: true}
  - {wait_for_trigger: [{trigger: state, entity_id: a.b}], timeout: 30}
  - {stop: Fertig, error: true}
trigger_variables: {q: 1}
initial_state: true`, 2);
  assert.equal(r.back.description, 'Meine Notiz');
  assert.equal(r.back.initial_state, true);
  assert.equal(r.back.actions[1].alias, 'Kurz warten');
  assert.equal(r.back.actions[3].enabled, false);
});

test('leere Automation und verschachtelte Logik', () => {
  imp('{alias: Leer, triggers: [], actions: []}');
  imp(`{alias: L, triggers: [{trigger: time, at: '1:05'}], conditions: [{or: [{and: [{condition: state, entity_id: a.b, state: 'on'}, {condition: state, entity_id: a.c, state: 'on'}]}, {not: [{condition: state, entity_id: a.d, state: 'on'}, {condition: state, entity_id: a.e, state: 'on'}]}]}], actions: [{delay: {hours: 1, minutes: 30}}]}`);
});

test('Variablen, die sich nur in Groß-/Kleinschreibung unterscheiden', () => {
  imp(`{alias: V, triggers: [{trigger: time, at: '01:05:00'}], actions: [{variables: {a: 1}}, {variables: {A: 2}}, {variables: {b: [1, 2]}}]}`, 2);
});

test('eigene Automationen überstehen den Weg hin und zurück', () => {
  const again = imp(`{alias: X, triggers: [{trigger: time, at: '07:00:00'}], actions: [{variables: {v_i: 0, v_s: 0}}, {repeat: {count: 3, sequence: [{variables: {v_i: '{{ 1 + (repeat.index - 1) * 1 }}'}}]}}]}`);
  assert.ok(!('v_v_i' in again.back.actions[0].variables));
});

test('Blöcke aus Version 4', () => {
  const r = imp(`
alias: Neu
triggers:
  - {trigger: state, entity_id: [a.b, a.c], to: 'on', id: knopf}
  - {trigger: time, at: ['07:00:00', input_datetime.wecker], id: 5}
  - {trigger: template, value_template: "{{ states('sensor.x') | int > 3 }}", for: {minutes: 2}}
conditions:
  - {condition: trigger, id: [knopf, '5']}
actions:
  - if: [{condition: trigger, id: knopf}]
    then: [{action: light.turn_off, target: {area_id: flur}}]
  - {action: light.turn_on, target: {area_id: [flur, bad], entity_id: light.x}, data: {brightness_pct: 20}}
  - {action: cover.open_cover, target: {area_id: flur}}
  - parallel:
      - {action: light.toggle, target: {entity_id: light.x}}
      - sequence: [{delay: 1}, {delay: 2}]
      - {delay: 3}
  - {wait_for_trigger: [{trigger: state, entity_id: a.b, to: 'off'}], timeout: 30, continue_on_timeout: false}
  - {wait_template: "{{ is_state('a.b', 'off') }}", timeout: 30, continue_on_timeout: false}`);
  assert.deepEqual(r.back.triggers.map((t) => t.id), ['knopf', 'knopf', '5', '5', undefined]);
});

test('Kennung eines YAML-Auslösers, Vorlagen als Ziel', () => {
  const r = imp(`{alias: Y, triggers: [{trigger: webhook, webhook_id: a, id: m}], actions: [{if: [{condition: trigger, id: m}], then: [{action: light.turn_on, target: {entity_id: '{{ x }}'}}]}]}`, 2);
  assert.ok(r.types.includes('ha_c_trigger'));
});

test('Blöcke aus Version 5', () => {
  const r = imp(`
alias: Fuenf
triggers:
  - {trigger: device, device_id: d1, domain: zha, type: remote_button_short_press, subtype: turn_on, id: taste}
  - {platform: device, device_id: d2, domain: binary_sensor, type: opened, entity_id: abc, for: {hours: 0, minutes: 5, seconds: 0}, metadata: {secondary: false}}
  - {trigger: zone, entity_id: [person.a, person.b], zone: zone.home, event: enter}
  - {trigger: tag, tag_id: 123-abc}
  - {trigger: mqtt, topic: a/b, payload: 'ON'}
  - {trigger: event, event_type: zha_event, event_data: {command: 'on', args: [1, 2]}}
  - {trigger: time, at: '06:00:00', enabled: false, id: frueh}
conditions:
  - {condition: zone, entity_id: person.a, zone: zone.home}
  - {condition: device, device_id: d2, domain: binary_sensor, type: is_open, entity_id: abc}
actions:
  - {type: turn_on, device_id: d3, domain: light, entity_id: xyz, brightness_pct: 40}
  - {action: mqtt.publish, data: {topic: a/b, payload: AUS, retain: true}}
  - {action: light.turn_off, target: {entity_id: light.x}, enabled: false}
  - {if: [{condition: trigger, id: frueh}], then: [{delay: 5, enabled: false}], enabled: false}`);
  // Geräteauslöser verlangen die ausführliche Schreibweise der Dauer
  assert.deepEqual(r.back.triggers[1].for, {hours: 0, minutes: 5, seconds: 0});
});

test('Dauer im YAML-Block eines Geräteauslösers bleibt unverändert', () => {
  const r = imp(`{alias: D, triggers: [{trigger: neu.typ, for: {minutes: 5}}], actions: [{delay: 1}]}`, 1);
  assert.deepEqual(r.back.triggers[0].for, {minutes: 5});
});

test('Skripte', () => {
  const r = imp(`
alias: Gute Nacht
icon: mdi:bed
fields: {raum: {name: Raum, required: true}}
sequence:
  - {action: light.turn_off, target: {area_id: flur}}
  - {action: script.anderes, data: {prozent: 40}}
  - {action: script.turn_on, target: {entity_id: script.anderes}, data: {variables: {a: 1}}}
  - {action: notify.handy, data: {message: '{{ raum }}'}}
mode: parallel
max: 3`);
  assert.equal(r.types[0], 'ha_script');
  assert.equal(r.back.icon, 'mdi:bed');
  assert.equal(r.back.max, 3);
  assert.equal(r.back.sequence.length, 4);
  assert.equal(r.types.filter((t) => t === 'ha_a_script').length, 2);
});
