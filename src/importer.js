/**
 * Macht aus einer vorhandenen Home-Assistant-Automation Blöcke.
 *
 * Beide Seiten werden dafür in dieselbe Grundform gebracht (normalize). Jeder
 * Block wird probeweise zurückübersetzt und mit dem Original verglichen. Was
 * nicht genau übereinstimmt, landet unverändert in einem YAML-Block.
 */
import * as Blockly from 'blockly/core';
import yaml from 'js-yaml';
import {DAYS} from './blocks.js';
import {scriptEntity} from './fields.js';
import {generate} from './generator.js';

export const canon = (v) => JSON.stringify(v, (_, x) => x && typeof x === 'object' && !Array.isArray(x) ?
  Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : 1)) : x);

// ---------- Grundform ----------

const list = (v) => v === undefined || v === null ? [] : Array.isArray(v) ? v : [v];
const single = (v) => Array.isArray(v) && v.length === 1 ? v[0] : v;
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
const empty = (v) => v === undefined || v === null || (typeof v === 'object' && !Object.keys(v).length);
const without = (o, ...keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

const pure = (s) => {
  const m = typeof s === 'string' && /^\s*\{\{-?([\s\S]*?)-?\}\}\s*$/.exec(s);
  return m && !/\{\{|\}\}|\{%/.test(m[1]) ? m[1].trim() : null;
};
/** Leerzeichen und Anführungszeichen in reinen {{ … }}-Vorlagen vereinheitlichen. */
const strings = (v) => {
  if (Array.isArray(v)) return v.map(strings);
  if (isObj(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, strings(x)]));
  const inner = pure(v);
  return inner === null ? v : `{{ ${inner.includes('"') || inner.includes('\\') ? inner : inner.replaceAll("'", '"')} }}`;
};

const UNITS = {days: 86400, hours: 3600, minutes: 60, seconds: 1, milliseconds: 0.001};
/** Dauer in Sekunden; Vorlagen und Unbekanntes bleiben, wie sie sind. */
const secs = (d) => {
  if (typeof d === 'string') {
    const m = /^([+-]?)(\d+):(\d\d)(?::(\d\d(?:\.\d+)?))?$/.exec(d.trim());
    return m ? (m[1] === '-' ? -1 : 1) * (m[2] * 3600 + m[3] * 60 + Number(m[4] || 0)) : d;
  }
  if (isObj(d) && Object.entries(d).every(([k, v]) => k in UNITS && typeof v === 'number')) {
    return Math.round(Object.entries(d).reduce((s, [k, v]) => s + v * UNITS[k], 0) * 1000) / 1000;
  }
  return d;
};
const clock = (t) => typeof t === 'string' && /^\d?\d:\d\d(:\d\d)?$/.test(t) ? `${t.padStart(t.length % 3 === 1 ? t.length + 1 : t.length, '0')}${t.split(':').length === 2 ? ':00' : ''}` : t;
const number = (v) => typeof v === 'string' && v.trim() !== '' && !isNaN(v) ? Number(v) : v;
const map = (o, key, fn) => {
  if (key in o) o[key] = fn(o[key]);
};
const base = (o) => o.enabled === true ? without(o, 'enabled') : {...o};

function trigger(raw) {
  if (!isObj(raw)) return [raw];
  const t = base(raw);
  if ('platform' in t) {
    t.trigger = t.platform;
    delete t.platform;
  }
  // Nur hier ist die Schreibweise der Dauer egal, Geräteauslöser verlangen Stunden, Minuten, Sekunden
  if (['state', 'numeric_state', 'template'].includes(t.trigger)) map(t, 'for', secs);
  if (t.for === 0) delete t.for;
  map(t, 'at', single);
  map(t, 'id', String);
  map(t, 'above', number);
  map(t, 'below', number);
  if (t.trigger === 'state') {
    map(t, 'to', single);
    map(t, 'from', single);
  }
  map(t, 'tag_id', single);
  map(t, 'event_type', single);
  if (t.trigger === 'time_pattern') map(t, 'minutes', String);
  if (t.trigger === 'sun') {
    map(t, 'offset', secs);
    if (t.offset === 0) delete t.offset;
  }
  // Mehrere Geräte in einem Auslöser wirken wie ein Auslöser je Gerät
  if (['state', 'numeric_state', 'zone'].includes(t.trigger) && Array.isArray(t.entity_id)) return t.entity_id.map((entity_id) => ({...t, entity_id}));
  if (t.trigger === 'time') return list(t.at).map((at) => ({...t, at: clock(at)}));
  return [t];
}

const group = (condition, conditions) => ({condition, conditions});
function condition(raw) {
  if (typeof raw === 'string') return {condition: 'template', value_template: raw};
  if (!isObj(raw)) return raw;
  let c = base(raw);
  for (const k of ['and', 'or', 'not']) if (k in c && !c.condition) c = {...without(c, k), ...group(k, c[k])};
  const kind = c.condition;
  if (['and', 'or', 'not'].includes(kind)) {
    let kids = list(c.conditions).map(condition);
    if (kind === 'not') {
      if (kids.length > 1) kids = [condition(group('or', kids))];
    } else {
      kids = kids.flatMap((k) => k?.condition === kind && Object.keys(k).length === 2 ? k.conditions : [k]);
      if (kids.length === 1 && Object.keys(c).length === 2) return kids[0];
    }
    return {...c, conditions: kids};
  }
  if (kind === 'state') map(c, 'for', secs);
  map(c, 'entity_id', single);
  map(c, 'state', single);
  map(c, 'zone', single);
  map(c, 'above', number);
  map(c, 'below', number);
  const split = (...parts) => condition(group('and', parts));
  if (['state', 'numeric_state'].includes(kind) && Array.isArray(c.entity_id) && !c.match && !c.alias) {
    return split(...c.entity_id.map((entity_id) => ({...c, entity_id})));
  }
  if (kind === 'trigger') {
    const all = list(c.id).map(String);
    if (all.length > 1 && !c.alias) return condition(group('or', all.map((id) => ({...c, id}))));
    c.id = single(all);
  }
  if (kind === 'numeric_state' && 'above' in c && 'below' in c && !c.alias) return split(without(c, 'below'), without(c, 'above'));
  if (kind === 'time') {
    map(c, 'after', clock);
    map(c, 'before', clock);
    if ('weekday' in c) c.weekday = DAYS.map(([, d]) => d).filter((d) => list(c.weekday).includes(d));
    if ('weekday' in c && ('after' in c || 'before' in c) && !c.alias) return split(without(c, 'weekday'), without(c, 'after', 'before'));
    // "ab 22 Uhr" heißt "zwischen 22 Uhr und Mitternacht"
    if ('after' in c && !('before' in c) && /^\d\d:/.test(c.after)) c.before = '00:00:00';
    if ('before' in c && !('after' in c) && /^\d\d:/.test(c.before)) c.after = '00:00:00';
  }
  return c;
}
const conditions = (l) => condition(group('and', list(l)));

function action(raw) {
  if (!isObj(raw)) return [typeof raw === 'string' ? condition(raw) : raw];
  let a = base(raw);
  if ('service' in a) {
    a.action = a.service;
    delete a.service;
  }
  if (typeof a.scene === 'string' && !a.action) a = {...without(a, 'scene'), action: 'scene.turn_on', target: {entity_id: a.scene}};
  if ('action' in a) {
    const entity = a.target?.entity_id ?? a.entity_id ?? a.data?.entity_id;
    if (a.target?.entity_id === undefined && entity !== undefined) {
      a.target = {...a.target, entity_id: entity};
      if (a.entity_id !== undefined) delete a.entity_id;
      else a.data = without(a.data, 'entity_id');
    }
    if (a.target?.entity_id !== undefined) {
      const ids = typeof a.target.entity_id === 'string' && !a.target.entity_id.includes('{') ? a.target.entity_id.split(',').map((s) => s.trim()) : a.target.entity_id;
      a.target = {...a.target, entity_id: single(ids)};
    }
    if (a.target?.area_id !== undefined) a.target = {...a.target, area_id: single(a.target.area_id)};
    for (const k of ['target', 'data', 'metadata']) if (k in a && empty(a[k])) delete a[k];
    return [a];
  }
  if ('and' in a || 'or' in a || 'not' in a || 'condition' in a) return [condition(a)];
  if ('if' in a) {
    a.if = conditions(a.if);
    a.then = actions(a.then);
    if ('else' in a) a.else = actions(a.else);
    if (!a.else?.length) delete a.else;
    return [a];
  }
  if ('choose' in a) {
    a.choose = list(a.choose).map((o) => ({...o, conditions: conditions(o.conditions), sequence: actions(o.sequence)}));
    if ('default' in a) a.default = actions(a.default);
    if (!a.default?.length) delete a.default;
    if (a.choose.length === 1 && Object.keys(a.choose[0]).length === 2) {
      const [{conditions: c, sequence}] = a.choose;
      return [{...without(a, 'choose', 'default'), if: c, then: sequence, ...(a.default && {else: a.default})}];
    }
    return [a];
  }
  if (isObj(a.repeat)) {
    a.repeat = {...a.repeat, sequence: actions(a.repeat.sequence)};
    for (const k of ['while', 'until']) map(a.repeat, k, conditions);
    map(a.repeat, 'count', number);
    return [a];
  }
  map(a, 'delay', secs);
  map(a, 'timeout', secs);
  if (a.continue_on_timeout === true) delete a.continue_on_timeout;
  if ('wait_for_trigger' in a) a.wait_for_trigger = list(a.wait_for_trigger).flatMap(trigger);
  if ('parallel' in a) {
    a.parallel = list(a.parallel).flatMap((x) => {
      if (isObj(x) && 'sequence' in x && Object.keys(x).length > 1) return [{...x, sequence: actions(x.sequence)}];
      const sequence = actions(isObj(x) && 'sequence' in x ? x.sequence : x);
      return sequence.length === 1 && sequence[0].parallel && Object.keys(sequence[0]).length === 1 ? sequence[0].parallel : [{sequence}];
    });
  }
  if (isObj(a.variables) && Object.keys(a).length === 1) return Object.entries(a.variables).map(([k, v]) => ({variables: {[k]: v}}));
  return [a];
}
const actions = (l) => list(l).flatMap(action);

const PARTS = ['id', 'alias', 'mode', 'trigger', 'triggers', 'condition', 'conditions', 'action', 'actions', 'sequence'];
export function normalize(config) {
  const c = strings(config);
  const rest = without(c, ...PARTS);
  if (!rest.description) delete rest.description;
  return {
    ...rest,
    alias: c.alias || '',
    mode: c.mode || 'single',
    triggers: list(c.triggers ?? c.trigger).flatMap(trigger),
    conditions: conditions(c.conditions ?? c.condition),
    actions: actions(c.actions ?? c.action ?? c.sequence),
  };
}

// ---------- Blöcke ----------

/** Dauer in die größte glatte Einheit zerlegen. */
const unit = (s) => s && s % 3600 === 0 ? [s / 3600, 'hours'] : s && s % 60 === 0 ? [s / 60, 'minutes'] : [s, 'seconds'];
const block = (type, fields = {}, inputs = {}, more = {}) => ({
  type, fields,
  inputs: Object.fromEntries(Object.entries(inputs).filter(([, b]) => b).map(([k, b]) => [k, {block: b}])),
  ...more,
});
const stack = (blocks) => blocks.reduceRight((next, b) => next ? {...b, next: {block: next}} : b, null);
const LIMIT = (o) => 'below' in o ? ['below', o.below] : ['above', o.above];

export function importAutomation(config) {
  const n = normalize(config);
  const vars = new Map(); // Name im YAML -> Blockly-ID
  const triggerIds = {}; // Block-ID -> Kennung im YAML
  let triggers = null;

  const root = (fields, inputs, type = 'ha_when') => ({
    variables: [...vars].map(([name, id]) => ({name, id})),
    blocks: {languageVersion: 0, blocks: [block(type, fields, inputs, {
      id: 'root', x: 30, y: 30, deletable: false,
      data: JSON.stringify({
        extra: {...without(config, ...PARTS), description: config.description || ''},
        triggerIds,
        names: Object.fromEntries([...vars].map(([name, id]) => [id, name])),
      }),
    })]},
  });
  const translate = (json, alias = '') => {
    const ws = new Blockly.Workspace();
    Blockly.Events.disable();
    try {
      Blockly.serialization.workspaces.load(json, ws);
      return generate(ws, alias);
    } finally {
      ws.dispose();
      Blockly.Events.enable();
    }
  };
  /** Erster Kandidat, der genau dasselbe ergibt; sonst ein YAML-Block. */
  const choose = (slot, node, candidates, yamlType) => {
    const comment = node.alias && {icons: {comment: {text: node.alias}}};
    for (const make of candidates) {
      try {
        const b = make();
        if (!b) continue;
        const whole = {...b, ...comment};
        const {config: got, problems} = translate(root({MODE: 'single'}, {TRIGGERS: triggers, [slot]: whole}));
        if (problems.some((p) => p.level === 'error' && p.id !== 'root')) continue;
        const back = normalize(got);
        const [is, want] = slot === 'TRIGGERS' ? [back.triggers, [node]] : slot === 'COND' ? [back.conditions, conditions([node])] : [back.actions, [node]];
        if (canon(is) === canon(want)) return whole;
      } catch { /* passt nicht in die Anschlüsse, nächster Versuch */ }
    }
    return block(yamlType, {YAML: yaml.dump(node, {lineWidth: -1, noRefs: true})});
  };

  const value = (v) => {
    if (typeof v === 'number') return block('math_number', {NUM: v});
    if (typeof v !== 'string') throw new Error('kein einfacher Wert');
    const inner = pure(v);
    if (inner === null) return block('text', {TEXT: v});
    return vars.has(inner) ? block('variables_get', {VAR: {id: vars.get(inner)}}) : block('ha_v_template', {TEXT: inner});
  };

  /** Deaktivierte Schritte: Block wie sonst auch, nur abgeschaltet. */
  const off = (b) => ({...b, disabledReasons: ['MANUALLY_DISABLED']});
  const flow = (data) => data ? yaml.dump(data, {flowLevel: 0, lineWidth: -1}).trim() : '';
  const plain = (...values) => values.every((v) => v === undefined || typeof v === 'string');

  const triggerBlock = (t, id) => {
    if (t.enabled === false) return off(triggerBlock(without(t, 'enabled'), id));
    const more = id ? {id} : {};
    if (id && t.id !== undefined) triggerIds[id] = t.id;
    const ENTITY = t.entity_id;
    const [FOR, UNIT] = unit(t.for || 0);
    return {...choose('TRIGGERS', t, [
      () => t.trigger === 'state' && 'from' in t && block('ha_t_from', {ENTITY, FROM: t.from, STATE: t.to, FOR, UNIT}),
      () => t.trigger === 'state' && typeof t.to === 'string' && block('ha_t_state', {ENTITY, STATE: t.to, FOR, UNIT}),
      () => t.trigger === 'state' && block('ha_t_change', {ENTITY, WHAT: 'to' in t ? 'state' : 'any'}),
      () => t.trigger === 'numeric_state' && block('ha_t_numeric', {ENTITY, OP: LIMIT(t)[0], VALUE: LIMIT(t)[1], FOR, UNIT}),
      () => t.trigger === 'template' && block('ha_t_template', {FOR, UNIT}, {COND: value(t.value_template)}),
      () => t.trigger === 'time' && /^input_datetime\./.test(t.at) && block('ha_t_time_helper', {ENTITY: t.at}),
      () => t.trigger === 'time' && block('ha_t_time', {TIME: t.at.slice(0, 5)}),
      () => t.trigger === 'time_pattern' && block('ha_t_interval', {N: t.minutes.slice(1)}),
      () => t.trigger === 'sun' && block('ha_t_sun', {EVENT: t.event, OFFSET: Math.abs(t.offset || 0) / 60, SIGN: t.offset < 0 ? '-' : '+'}),
      () => t.trigger === 'device' && block('ha_t_device', {DEVICE: t.device_id, WHAT: JSON.stringify(without(t, 'trigger', 'id', 'alias'))}),
      () => t.trigger === 'zone' && plain(t.zone) && block('ha_t_zone', {ENTITY, ZONE: t.zone, EVENT: t.event}),
      () => t.trigger === 'tag' && plain(t.tag_id) && block('ha_t_tag', {TAG: t.tag_id}),
      () => t.trigger === 'mqtt' && plain(t.topic, t.payload) && block('ha_t_mqtt', {TOPIC: t.topic, PAYLOAD: t.payload || ''}),
      () => t.trigger === 'event' && plain(t.event_type) && block('ha_t_event', {TYPE: t.event_type, DATA: flow(t.event_data)}),
      () => t.trigger === 'homeassistant' && block('ha_t_start'),
    ].map((make) => () => {
      const b = make();
      return b && {...b, ...more};
    }), 'ha_t_yaml'), ...more};
  };

  const conditionBlock = (c) => {
    const kids = c.conditions || [];
    return choose('COND', c, [
      () => ['and', 'or'].includes(c.condition) && kids.length > 1 &&
        kids.map(conditionBlock).reduce((A, B) => block('logic_operation', {OP: c.condition.toUpperCase()}, {A, B})),
      () => c.condition === 'not' && kids[0]?.condition === 'state' && !kids[0].alias && block('ha_c_state', {ENTITY: kids[0].entity_id, STATE: kids[0].state, OP: 'not'}),
      () => c.condition === 'not' && kids.length === 1 && block('logic_negate', {}, {BOOL: conditionBlock(kids[0])}),
      () => c.condition === 'state' && c.entity_id === 'sun.sun' && block('ha_c_sun', {STATE: c.state}),
      () => c.condition === 'state' && block('ha_c_state', {ENTITY: c.entity_id, STATE: c.state, OP: 'is'}),
      () => c.condition === 'zone' && plain(c.entity_id, c.zone) && block('ha_c_zone', {ENTITY: c.entity_id, ZONE: c.zone}),
      () => c.condition === 'device' && block('ha_c_device', {DEVICE: c.device_id, WHAT: JSON.stringify(without(c, 'condition', 'alias'))}),
      () => c.condition === 'trigger' && block('ha_c_trigger', {TRIGGER: Object.keys(triggerIds).find((k) => triggerIds[k] === c.id)}),
      () => c.condition === 'numeric_state' && block('ha_c_numeric', {ENTITY: c.entity_id, OP: LIMIT(c)[0], VALUE: LIMIT(c)[1]}),
      () => c.condition === 'time' && c.weekday && block('ha_c_weekday', Object.fromEntries(DAYS.map(([, d]) => [d, c.weekday.includes(d) ? 'TRUE' : 'FALSE']))),
      () => c.condition === 'time' && block('ha_c_time', {AFTER: c.after.slice(0, 5), BEFORE: c.before.slice(0, 5)}),
      () => c.condition === 'template' && pure(c.value_template) && value(c.value_template),
    ], 'ha_c_yaml');
  };

  const setVariable = ([name, v]) => {
    const VALUE = value(v);
    if (!vars.has(name)) {
      // Blockly unterscheidet bei Variablen keine Groß- und Kleinschreibung
      if ([...vars.keys()].some((k) => k.toLowerCase() === name.toLowerCase())) return null;
      vars.set(name, `import_${vars.size}`);
    }
    return block('variables_set', {VAR: {id: vars.get(name)}}, {VALUE});
  };

  const callBlocks = (a) => {
    const [domain, service] = String(a.action).split('.');
    const ENTITY = [...list(a.target?.entity_id), ...list(a.target?.area_id).map((x) => `area:${x}`)].join(',');
    if (ENTITY.includes('{')) return []; // Vorlagen passen nicht in die Geräteauswahl
    const {data = {}} = a;
    const [key] = Object.keys(data);
    const valueBlock = (type, k, fields = {ENTITY}, input = 'VALUE') => () => key === k && block(type, fields, {[input]: value(data[k])});
    return [
      () => domain === 'script' && !a.target && !['turn_on', 'turn_off', 'toggle', 'reload'].includes(service) && block('ha_a_script', {ENTITY: scriptEntity(service), WAIT: 'wait', DATA: flow(a.data)}),
      () => a.action === 'script.turn_on' && data.variables && block('ha_a_script', {ENTITY, WAIT: 'go', DATA: flow(data.variables)}),
      () => a.target?.area_id && !a.target.entity_id && ['turn_on', 'turn_off', 'toggle'].includes(service) && ['light', 'switch', 'fan', 'media_player'].includes(domain) && block('ha_a_area', {KIND: domain, ENTITY, OP: service}),
      () => ['turn_on', 'turn_off', 'toggle'].includes(service) && !['scene', 'script'].includes(domain) && block('ha_a_switch', {ENTITY, OP: service}),
      valueBlock('ha_a_light', 'brightness_pct'),
      valueBlock('ha_a_position', 'position'),
      valueBlock('ha_a_climate', 'temperature'),
      valueBlock('ha_a_set', 'value'),
      valueBlock('ha_a_set', 'option'),
      () => a.action === 'mqtt.publish' && plain(data.topic) && block('ha_a_mqtt', {TOPIC: data.topic, RETAIN: data.retain === true ? 'TRUE' : 'FALSE'}, {MESSAGE: value(data.payload)}),
      () => domain === 'cover' && ['open_cover', 'close_cover', 'stop_cover'].includes(service) && block('ha_a_cover', {ENTITY, OP: service}),
      () => ['scene', 'script'].includes(domain) && block('ha_a_run', {ENTITY}),
      valueBlock('ha_a_notify', 'message', {TARGET: a.action === 'notify.send_message' ? `entity:${ENTITY}` : a.action}, 'MESSAGE'),
      () => block('ha_a_action', {ACTION: a.action, ENTITY, DATA: flow(a.data)}),
    ];
  };

  const actionBlock = (a) => {
    if (a.enabled === false) return off(actionBlock(without(a, 'enabled')));
    const r = a.repeat;
    const DO = () => actionStack(r.sequence);
    const branches = (options, other) => block('controls_if', {}, {
      ...Object.fromEntries(options.flatMap(([c, s], i) => [[`IF${i}`, conditionBlock(c)], [`DO${i}`, actionStack(s)]])),
      ELSE: other && actionStack(other),
    }, {extraState: {...(options.length > 1 && {elseIfCount: options.length - 1}), ...(other && {hasElse: true})}});
    const wait = /^\{\{ is_state\("([^"]+)", ?"([^"]+)"\) \}\}$/.exec(a.wait_template || '');
    const [TIMEOUT, UNIT] = unit(a.timeout || 0);
    const limit = {TIMEOUT, UNIT, AFTER: a.continue_on_timeout === false ? 'stop' : 'go'};
    const parallel = (parts) => {
      const [first, ...rest] = parts.map((x) => x.sequence);
      const others = rest.length > 1 ? parallel(parts.slice(1)) : rest[0] && actionStack(rest[0]);
      return block('ha_a_parallel', {}, {DO0: actionStack(first), DO1: others});
    };
    return choose('DO', a, 'action' in a ? callBlocks(a) : [
      () => a.device_id && a.domain && a.type && block('ha_a_device', {DEVICE: a.device_id, WHAT: JSON.stringify(without(a, 'alias'))}),
      () => 'if' in a && branches([[a.if, a.then]], a.else),
      () => 'choose' in a && branches(a.choose.map((o) => [o.conditions, o.sequence]), a.default),
      () => r && 'count' in r && block('controls_repeat_ext', {}, {TIMES: value(r.count), DO: DO()}),
      () => r?.while && r.while.condition === 'not' && !r.while.alias && block('controls_whileUntil', {MODE: 'UNTIL'}, {BOOL: conditionBlock(r.while.conditions[0]), DO: DO()}),
      () => r?.while && block('controls_whileUntil', {MODE: 'WHILE'}, {BOOL: conditionBlock(r.while), DO: DO()}),
      () => r?.until && block('ha_a_until', {}, {BOOL: conditionBlock(r.until), DO: DO()}),
      () => typeof a.delay === 'number' && block('ha_a_wait', {UNIT: unit(a.delay)[1]}, {VALUE: value(unit(a.delay)[0])}),
      () => isObj(a.delay) && Object.keys(a.delay).length === 1 && block('ha_a_wait', {UNIT: Object.keys(a.delay)[0]}, {VALUE: value(Object.values(a.delay)[0])}),
      () => wait && block('ha_a_wait_until', {ENTITY: wait[1], STATE: wait[2], ...limit}),
      () => a.wait_for_trigger && block('ha_a_wait_trigger', limit, {TRIGGERS: stack(a.wait_for_trigger.map((t) => triggerBlock(t)))}),
      () => a.parallel && parallel(a.parallel),
      () => isObj(a.variables) && Object.keys(a.variables).length === 1 && setVariable(Object.entries(a.variables)[0]),
      () => 'stop' in a && block('ha_a_stop'),
    ], 'ha_a_yaml');
  };
  const actionStack = (l) => stack(l.map(actionBlock));

  triggers = stack(n.triggers.map((t, i) => triggerBlock(t, `start_${i}`)));
  const inputs = {
    TRIGGERS: triggers,
    COND: n.conditions.conditions?.length === 0 ? null : conditionBlock(n.conditions),
    DO: actionStack(n.actions),
  };
  const workspace = 'sequence' in config ? root({MODE: n.mode}, {DO: inputs.DO}, 'ha_script') : root({MODE: n.mode}, inputs);
  const {config: back} = translate(workspace, n.alias);
  return {workspace, yamlBlocks: (JSON.stringify(workspace).match(/"type":"ha_[tca]_yaml"/g) || []).length, exact: canon(normalize(back)) === canon(n)};
}
