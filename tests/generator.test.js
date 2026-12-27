import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as Blockly from 'blockly/core';
import * as De from 'blockly/msg/de';
import 'blockly/blocks';
import {defineBlocks, emptyWorkspace, migrate, toolbox} from '../src/blocks.js';
import {EXAMPLES} from '../src/examples.js';
import {ctx} from '../src/fields.js';
import {generate, toYaml} from '../src/generator.js';

Blockly.setLocale(De);
defineBlocks();
const block = (type, fields = {}, inputs = {}, extra = {}) => ({type, fields, inputs: Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, {block: v}])), ...extra});
const seq = (...l) => l.reduceRight((next, b) => next ? {...b, next: {block: next}} : b, null);
const run = (triggers, actions, more = []) => {
  const ws = new Blockly.Workspace();
  Blockly.serialization.workspaces.load({variables: [{id: 'x', name: 'Zähler'}], blocks: {blocks: [block('ha_when', {MODE: 'single'}, {...(triggers && {TRIGGERS: triggers}), ...(actions && {DO: actions})}), ...more]}}, ws);
  return generate(ws, 'Test');
};
const time = block('ha_t_time');
const n = (v) => block('math_number', {NUM: v});
const wait = block('ha_a_wait', {UNIT: 'seconds'}, {VALUE: n(5)});
const X = {VAR: {id: 'x'}};
const x = block('variables_get', X);
const dark = block('ha_c_sun');

test('leerer Start meldet Fehler', () => {
  const ws = new Blockly.Workspace();
  Blockly.serialization.workspaces.load(emptyWorkspace(), ws);
  assert.equal(generate(ws, 'x').problems.filter((p) => p.level === 'error').length, 2);
});

test('jeder Block der Werkzeugleiste lässt sich übersetzen', () => {
  for (const c of toolbox.contents) for (const {kind, ...b} of c.contents || []) {
    const out = new Blockly.Workspace().newBlock(b.type).outputConnection;
    const isTrigger = c.name === 'Auslöser';
    const a = isTrigger ? wait : !out ? b : out.getCheck()?.includes('Boolean') ?
      block('controls_if', {}, {IF0: b, DO0: wait}) : block('variables_set', X, {VALUE: b});
    // Angaben gibt es nur in Skripten
    if (b.type === 'ha_v_field') continue;
    const {config} = run(isTrigger ? b : time, a);
    assert.ok(config.actions.length, b.type);
    assert.ok(!toYaml(config).includes('undefined'), b.type);
  }
});

test('Sonnen-Versatz', () => {
  const t = (f) => run(block('ha_t_sun', f), wait).config.triggers[0];
  assert.equal(t({OFFSET: 75, SIGN: '-'}).offset, '-01:15:00');
  assert.ok(!('offset' in t({OFFSET: 0})));
});

test('falls / sonst falls / sonst', () => {
  const one = run(time, block('controls_if', {}, {IF0: dark, DO0: wait})).config.actions[0];
  assert.deepEqual(Object.keys(one), ['if', 'then']);
  const two = run(time, block('controls_if', {}, {IF0: dark, DO0: wait, IF1: dark, DO1: wait, ELSE: wait}, {extraState: {elseIfCount: 1, hasElse: true}})).config.actions[0];
  assert.equal(two.choose.length, 2);
  assert.equal(two.default.length, 1);
});

test('fehlende Bedingung und fehlendes Gerät sind Fehler', () => {
  const {problems} = run(block('ha_t_state'), block('controls_if', {}, {DO0: wait}));
  assert.equal(problems.filter((p) => p.level === 'error').length, 2);
});

test('lose Blöcke nur als Warnung, deaktivierte abgeschaltet', () => {
  const r = run(time, seq({...wait, disabledReasons: ['x']}, wait), [{...wait, x: 500}]);
  assert.deepEqual(r.config.actions.map((a) => a.enabled), [false, undefined]);
  assert.deepEqual(r.problems.map((p) => p.level), ['warning']);
});

test('freie Aktion mit Daten', () => {
  const a = (DATA) => run(time, block('ha_a_action', {ACTION: 'tts.speak', DATA}));
  assert.deepEqual(a('a: 1, b: hallo').config.actions[0].data, {a: 1, b: 'hallo'});
  assert.equal(a('quatsch').problems[0].level, 'error');
});

test('unbekanntes Gerät warnt', () => {
  ctx.hass = {states: {}, services: {}};
  const {problems} = run(block('ha_t_change', {ENTITY: 'light.weg'}), wait);
  ctx.hass = null;
  assert.equal(problems[0].level, 'warning');
});

const acts = (a) => run(time, a).config.actions.slice(1); // ohne Startwerte

test('Blöcke aus 0.1 ergeben nach der Umstellung dieselbe Automation', () => {
  const old = {blocks: {blocks: [block('ha_when', {MODE: 'single'}, {TRIGGERS: time, DO: block('controls_if', {}, {IF0: dark, DO0: seq(
    block('ha_a_light', {ENTITY: 'light.a', VALUE: 60}), block('ha_a_wait', {VALUE: 3, UNIT: 'minutes'}), block('ha_a_notify', {TARGET: 'notify.x', MESSAGE: 'Hallo {{ 1 }}'}))})})]}};
  const ws = new Blockly.Workspace();
  Blockly.serialization.workspaces.load(migrate(old), ws);
  const {config, problems} = generate(ws, 'x');
  assert.deepEqual(problems, []);
  assert.deepEqual(config.actions[0].then, [
    {action: 'light.turn_on', target: {entity_id: 'light.a'}, data: {brightness_pct: 60}},
    {delay: {minutes: 3}},
    {action: 'notify.x', data: {message: 'Hallo {{ 1 }}'}},
  ]);
  assert.deepEqual(migrate(migrate(old)), migrate(old));
});

test('Variablen: Name, Startwert, Rechnen', () => {
  const {config, vars} = run(time, block('math_change', X, {DELTA: n(-2)}));
  assert.deepEqual(vars, {v_zaehler: 'Zähler'});
  assert.deepEqual(config.actions, [{variables: {v_zaehler: 0}}, {variables: {v_zaehler: '{{ v_zaehler + (-2) }}'}}]);
});

test('nie gesetzte Variable warnt', () => {
  assert.match(run(time, block('ha_a_wait', {}, {VALUE: x})).problems[0].text, /nirgends gesetzt/);
});

test('Zählschleife: Anzahl und Richtung', () => {
  const count = (a, b, c) => acts(block('controls_for', X, {FROM: n(a), TO: n(b), BY: n(c), DO: wait}))[0].repeat.count;
  assert.deepEqual([count(1, 10, 1), count(0, 1, 0.1), count(10, 1, 3), count(5, 5, 1), count(1, 2, 5)], [10, 11, 4, 1, 1]);
  assert.equal(acts(block('controls_for', X, {FROM: n(1), TO: x, BY: n(1), DO: wait})).length, 2);
});

test('Vergleich und Variable als Bedingung werden Vorlagen', () => {
  const c = acts(block('controls_if', {}, {IF0: block('logic_compare', {OP: 'GT'}, {A: x, B: n(3)}), DO0: wait}))[0].if[0];
  assert.deepEqual(c, {condition: 'template', value_template: '{{ (v_zaehler > 3) }}'});
});

test('Auslöser unter „dann“ und Werte außerhalb des Bereichs sind Fehler', () => {
  const bad = run(time, block('controls_if', {}, {IF0: dark, DO0: time}));
  assert.ok(bad.problems.some((p) => p.level === 'error' && /Auslöser gehören/.test(p.text)));
  const bright = run(time, block('ha_a_light', {ENTITY: 'light.a'}, {VALUE: n(150)}));
  assert.ok(bright.problems.some((p) => /zwischen 0 und 100/.test(p.text)));
});

const fn = (name, body, params = [], pos = {}) => block('procedures_defnoreturn', {NAME: name}, {STACK: body}, {extraState: {params}, ...pos});
const callFn = (name, args = [], params = []) => block('procedures_callnoreturn', {}, Object.fromEntries(args.map((v, i) => [`ARG${i}`, v])), {extraState: {name, params}});

test('Funktion wird an jeder Aufrufstelle eingesetzt, mit Parametern', () => {
  const def = fn('Blinke', block('ha_a_wait', {UNIT: 'seconds'}, {VALUE: x}), [{name: 'Zähler', id: 'x'}], {y: 500});
  const {config, problems, paths} = run(time, seq(callFn('Blinke', [n(1)], ['Zähler']), callFn('Blinke', [n(2)], ['Zähler'])), [def]);
  assert.deepEqual(problems, []);
  assert.deepEqual(config.actions.slice(1), [1, 2].flatMap((v) => [{variables: {v_zaehler: v}}, {delay: {seconds: '{{ v_zaehler }}'}}]));
  assert.equal(paths.get('action/2'), paths.get('action/4'));
  assert.notEqual(paths.get('action/1'), paths.get('action/2'));
});

test('Funktion, die sich selbst aufruft, ist ein Fehler', () => {
  const {problems} = run(time, callFn('A'), [fn('A', callFn('B'), [], {y: 300}), fn('B', callFn('A'), [], {y: 600})]);
  assert.ok(problems.some((p) => p.level === 'error' && /ruft sich selbst/.test(p.text)));
});

test('Mehrere Geräte und Kommentar als Alias', () => {
  const a = run(time, block('ha_a_switch', {ENTITY: 'light.a,switch.b', OP: 'turn_off'}, {}, {icons: {comment: {text: 'Alles aus'}}})).config.actions[0];
  assert.deepEqual(a, {alias: 'Alles aus', action: 'homeassistant.turn_off', target: {entity_id: ['light.a', 'switch.b']}});
});

test('Beispiele brauchen nur noch Geräte und Empfänger', () => {
  for (const e of EXAMPLES) {
    const ws = new Blockly.Workspace();
    Blockly.serialization.workspaces.load(e.workspace, ws);
    const {problems} = generate(ws, e.name);
    assert.deepEqual(problems.filter((p) => !/noch kein (Gerät|Empfänger) ausgewählt/.test(p.text)), [], e.name);
  }
});

test('ausgelöst durch: Kennung nur bei Bedarf, gelöschter Auslöser ist ein Fehler', () => {
  const cond = (TRIGGER) => block('ha_c_trigger', {TRIGGER});
  const two = seq(block('ha_t_time', {TIME: '07:00'}, {}, {id: 'A'}), block('ha_t_start', {}, {}, {id: 'B'}));
  const {config, problems} = run(two, block('controls_if', {}, {IF0: cond('B'), DO0: wait}));
  assert.deepEqual(problems, []);
  assert.deepEqual(config.triggers.map((t) => t.id), [undefined, 'ausloeser_2']);
  assert.deepEqual(config.actions[0].if, [{condition: 'trigger', id: 'ausloeser_2'}]);
  assert.ok(run(two, block('controls_if', {}, {IF0: cond('weg'), DO0: wait})).problems.some((p) => /nicht mehr/.test(p.text)));
});

test('Bereiche und Geräte gemischt', () => {
  const {actions} = run(time, seq(
    block('ha_a_area', {KIND: 'light', ENTITY: 'area:flur,area:bad', OP: 'turn_off'}),
    block('ha_a_light', {ENTITY: 'area:flur,light.x'}, {VALUE: n(10)}),
  )).config;
  assert.deepEqual(actions[0], {action: 'light.turn_off', target: {area_id: ['flur', 'bad']}});
  assert.deepEqual(actions[1].target, {entity_id: 'light.x', area_id: 'flur'});
});

test('gleichzeitig: verschachtelt wird flach, Pfade stimmen', () => {
  const p = (a, b) => block('ha_a_parallel', {}, {DO0: a, DO1: b});
  const {config, paths} = run(time, p(wait, p(block('ha_a_stop'), seq(wait, wait))));
  assert.equal(config.actions[0].parallel.length, 3);
  assert.ok(paths.has('action/0/parallel/2/sequence/1'));
});

test('Bedingung als Auslöser ohne Variablen', () => {
  assert.deepEqual(run(block('ha_t_template', {FOR: 0}, {COND: dark}), wait).config.triggers, [{trigger: 'template', value_template: '{{ is_state("sun.sun", "below_horizon") }}'}]);
  assert.ok(run(block('ha_t_template', {}, {COND: x}), wait).problems.some((p) => p.level === 'error'));
});

test('YAML-Bedingung innerhalb einer Rechnung meldet einen Fehler statt abzustürzen', () => {
  const and = block('logic_operation', {OP: 'AND'}, {A: block('ha_c_yaml', {YAML: 'condition: zone'}), B: dark});
  assert.ok(run(time, block('variables_set', X, {VALUE: and})).problems.some((p) => /Vorlage/.test(p.text)));
});

test('Deaktivierte Schritte bleiben erhalten, unfertige fallen weg', () => {
  const off = (b) => ({...b, disabledReasons: ['MANUALLY_DISABLED']});
  const {config, problems} = run(seq(time, off(block('ha_t_start'))), seq(off(wait), off(block('ha_a_switch')), wait));
  assert.deepEqual(problems, []);
  assert.deepEqual(config.triggers.map((t) => t.enabled), [undefined, false]);
  assert.deepEqual(config.actions.map((a) => a.enabled), [false, undefined]);
});

test('Geräteblock ohne Auswahl meldet, was fehlt', () => {
  assert.ok(run(block('ha_t_device'), wait).problems.some((p) => /kein Gerät/.test(p.text)));
  assert.ok(run(block('ha_t_device', {DEVICE: 'x'}), wait).problems.some((p) => /kein Auslöser/.test(p.text)));
});

const script = (actions) => {
  const ws = new Blockly.Workspace();
  Blockly.serialization.workspaces.load({variables: [{id: 'x', name: 'Zähler'}], blocks: {blocks: [block('ha_script', {MODE: 'queued'}, {DO: actions})]}}, ws);
  return generate(ws, 'Skript');
};

test('Skript mit Angaben', () => {
  const field = block('ha_v_field', {NAME: 'Grösse in %', DEFAULT: '40'});
  const {config, problems, paths} = script(seq(block('ha_a_light', {ENTITY: 'light.x'}, {VALUE: field}), wait));
  assert.deepEqual(problems, []);
  assert.equal(config.sequence[0].data.brightness_pct, '{{ ((groesse_in | default(40)) | float(0)) }}');
  assert.deepEqual(config.fields, {groesse_in: {name: 'groesse_in'}});
  assert.ok(!('triggers' in config) && !('actions' in config) && !('conditions' in config));
  assert.ok(paths.has('sequence/1'));
  assert.ok(run(time, block('ha_a_light', {ENTITY: 'light.x'}, {VALUE: field})).problems.some((p) => /nur in Skripten/.test(p.text)));
  assert.ok(script(block('controls_if', {}, {IF0: block('ha_c_trigger'), DO0: wait})).problems.some((p) => /keinen Auslöser/.test(p.text)));
});

test('Skript starten, mit und ohne Warten', () => {
  const s = (WAIT, DATA) => run(time, block('ha_a_script', {ENTITY: 'script.gute_nacht', WAIT, DATA})).config.actions[0];
  assert.deepEqual(s('wait', 'raum: Bad'), {action: 'script.gute_nacht', data: {raum: 'Bad'}});
  assert.deepEqual(s('go', 'raum: Bad'), {action: 'script.turn_on', target: {entity_id: 'script.gute_nacht'}, data: {variables: {raum: 'Bad'}}});
});

test('Variable in eine andere Automation einfügen, auch wenn es den Namen dort schon gibt', () => {
  const from = new Blockly.Workspace();
  Blockly.serialization.workspaces.load({variables: [{id: 'x', name: 'Zähler'}], blocks: {blocks: [block('math_change', {VAR: {id: 'x'}}, {DELTA: block('math_number', {NUM: 1})})]}}, from);
  const clip = JSON.parse(JSON.stringify(Blockly.serialization.blocks.save(from.getTopBlocks()[0], {addNextBlocks: false, saveIds: false})));
  for (const variables of [[], [{id: 'anders', name: 'Zähler'}]]) {
    const to = new Blockly.Workspace();
    Blockly.serialization.workspaces.load({variables}, to);
    const b = Blockly.serialization.blocks.append(clip, to);
    assert.equal(b.getField('VAR').getText(), 'Zähler');
    assert.equal(to.getVariableMap().getAllVariables().length, 1);
  }
});
