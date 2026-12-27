import {test} from 'node:test';
import assert from 'node:assert/strict';
import * as Blockly from 'blockly/core';
import * as De from 'blockly/msg/de';
import 'blockly/blocks';
import {defineBlocks, emptyWorkspace, toolbox} from '../src/blocks.js';
import {ctx} from '../src/fields.js';
import {generate, toYaml} from '../src/generator.js';

Blockly.setLocale(De);
defineBlocks();
const block = (type, fields = {}, inputs = {}, extra = {}) => ({type, fields, inputs: Object.fromEntries(Object.entries(inputs).map(([k, v]) => [k, {block: v}])), ...extra});
const seq = (...l) => l.reduceRight((next, b) => next ? {...b, next: {block: next}} : b, null);
const run = (triggers, actions, more = []) => {
  const ws = new Blockly.Workspace();
  Blockly.serialization.workspaces.load({blocks: {blocks: [block('ha_when', {MODE: 'single'}, {...(triggers && {TRIGGERS: triggers}), ...(actions && {DO: actions})}), ...more]}}, ws);
  return generate(ws, 'Test');
};
const time = block('ha_t_time');
const wait = block('ha_a_wait', {VALUE: 5, UNIT: 'seconds'});
const dark = block('ha_c_sun');

test('leerer Start meldet Fehler', () => {
  const ws = new Blockly.Workspace();
  Blockly.serialization.workspaces.load(emptyWorkspace(), ws);
  assert.equal(generate(ws, 'x').problems.filter((p) => p.level === 'error').length, 2);
});

test('jeder Block der Werkzeugleiste lässt sich übersetzen', () => {
  for (const c of toolbox.contents) for (const {kind, ...b} of c.contents) {
    const t = c.name === 'Auslöser' ? b : time;
    const isCond = c.name === 'Bedingungen' || b.type.startsWith('logic_');
    const a = c.name === 'Auslöser' ? wait : isCond ? block('controls_if', {}, {IF0: b, DO0: wait}) : b;
    const {config} = run(t, a);
    assert.ok(config.actions[0], b.type);
    assert.ok(toYaml(config));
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

test('lose Blöcke nur als Warnung, deaktivierte übersprungen', () => {
  const r = run(time, seq({...wait, disabledReasons: ['x']}, wait), [{...wait, x: 500}]);
  assert.equal(r.config.actions.length, 1);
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
