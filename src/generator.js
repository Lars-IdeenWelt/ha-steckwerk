import * as Blockly from 'blockly/core';
import yaml from 'js-yaml';
import {DAYS} from './blocks.js';
import {areaId, ctx, domainOf, parseYaml, scriptId, triggersOf} from './fields.js';

const TURN = ['light', 'switch', 'input_boolean', 'fan', 'humidifier', 'siren', 'remote', 'automation'];

/** Übersetzt die Blöcke in eine Home-Assistant-Automation und sammelt Probleme. */
export function generate(workspace, alias) {
  const problems = [];
  const ids = new WeakMap(); // erzeugter Schritt -> Block, für die Ablaufanzeige
  const vars = new Map(); // Blockly-Variable -> Name im YAML
  const problem = (block, text, level = 'error') => {
    // Funktionen werden je Aufruf übersetzt, melden ihre Probleme aber nur einmal
    if (!problems.some((p) => p.id === block.id && p.text === text)) problems.push({id: block.id, text, level});
  };
  const top = workspace.getTopBlocks(true);
  const when = top.find((b) => ['ha_when', 'ha_script'].includes(b.type));
  const script = when?.type === 'ha_script';
  const fields = new Set(); // Angaben, die das Skript benutzt
  const checks = []; // Bedingungen für die Ansicht „Jetzt“
  let meta = {}; // beim Import gemerkt: Angaben ohne Block und die ursprünglichen Variablennamen
  try {
    meta = JSON.parse(when?.data || '{}');
  } catch { /* fremde Daten */ }
  const names = meta.names || {};

  const f = (b, name) => b.getFieldValue(name);
  const num = (b, name) => Number(f(b, name));
  const ent = (b) => {
    const id = f(b, 'ENTITY');
    if (!id) problem(b, 'Es ist noch kein Gerät ausgewählt.');
    const ids = id.split(',');
    ids.filter(Boolean).forEach((i) => known(b, i));
    return ids.length > 1 ? ids : id;
  };
  const known = (b, id) => {
    if (areaId(id) !== null) {
      if (ctx.hass?.areas && !ctx.hass.areas[areaId(id)]) problem(b, `Den Bereich „${areaId(id)}“ gibt es in Home Assistant nicht (mehr).`, 'warning');
    } else if (ctx.hass && !ctx.hass.states[id]) problem(b, `„${id}“ gibt es in Home Assistant nicht (mehr).`, 'warning');
  };
  const st = (b) => {
    const v = f(b, 'STATE');
    if (!v) problem(b, 'Es ist noch kein Zustand ausgewählt.');
    return v;
  };
  const dur = (b, name) => ({[f(b, 'UNIT')]: num(b, name)});
  const forDur = (b) => num(b, 'FOR') > 0 ? {for: dur(b, 'FOR')} : {};
  const oneOrMany = (l) => l.length > 1 ? l : l[0];
  const target = (value) => {
    const all = [value].flat();
    const areas = all.map(areaId).filter((a) => a !== null);
    const entities = all.filter((i) => areaId(i) === null);
    return {...(entities.length && {entity_id: oneOrMany(entities)}), ...(areas.length && {area_id: oneOrMany(areas)})};
  };
  const call = (action, ids, data) => ({action, ...(ids && {target: target(ids)}), ...(data && {data})});

  /** Kennung eines Auslösers. In HA steht sie nur, wenn sie gebraucht wird oder aus dem Import stammt. */
  const starts = when ? triggersOf(workspace) : [];
  const triggerIds = new Map(Object.entries(meta.triggerIds || {}));
  for (const b of starts) if (b.type === 'ha_t_yaml') {
    try {
      const own = parseYaml(f(b, 'YAML'))?.id;
      if (own !== undefined) triggerIds.set(b.id, String(own));
    } catch { /* wird beim Übersetzen des Blocks gemeldet */ }
  }
  const triggerId = (b) => {
    const id = f(b, 'TRIGGER');
    if (script) {
      problem(b, 'In einem Skript gibt es keinen Auslöser.');
      return '';
    }
    const start = starts.find((s) => s.id === id);
    if (start && !start.isEnabled()) problem(b, 'Der gewählte Auslöser ist deaktiviert.', 'warning');
    if (!start) {
      problem(b, id ? 'Den gewählten Auslöser gibt es nicht mehr.' : 'Es ist noch kein Auslöser ausgewählt.');
      return '';
    }
    for (let i = starts.indexOf(start) + 1; !triggerIds.has(id); i++) {
      if (![...triggerIds.values()].includes(`ausloeser_${i}`)) triggerIds.set(id, `ausloeser_${i}`);
    }
    return triggerIds.get(id);
  };

  /** Eindeutiger, in Vorlagen erlaubter Name. "v_" verhindert Konflikte mit states, now … */
  const variable = (b) => nameFor(b.getField('VAR').getVariable());
  const nameFor = (model) => {
    if (names[model.getId()]) vars.set(model.getId(), names[model.getId()]);
    if (!vars.has(model.getId())) {
      const base = `v_${model.getName().toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')}`;
      let name = base;
      for (let i = 2; [...vars.values(), ...Object.values(names)].includes(name); i++) name = `${base}_${i}`;
      vars.set(model.getId(), name);
    }
    return vars.get(model.getId());
  };

  const text = JSON.stringify;
  const literal = (v) => v < 0 ? `(${v})` : String(v);
  /** Ausdruck für Home-Assistant-Vorlagen (ohne geschweifte Klammern). */
  const expr = (parent, name, number = false) => {
    const b = parent.getInputTargetBlock(name);
    if (!b?.isEnabled()) {
      problem(parent, 'Hier fehlt ein Wert.');
      return '0';
    }
    if (!asExpr[b.type]) {
      problem(b, 'Dieser Block funktioniert innerhalb von Rechnungen und Vergleichen nicht. Nimm stattdessen den Block „Vorlage“.');
      return '0';
    }
    const e = asExpr[b.type](b);
    return number && ['ha_v_attr', 'ha_v_trigger', 'ha_v_field'].includes(b.type) ? `(${e} | float(0))` : e;
  };
  /** Feste Werte direkt, alles andere als Vorlage. */
  const val = (parent, name, {min = -Infinity, max = Infinity, number = true} = {}) => {
    const b = parent.getInputTargetBlock(name);
    if (b?.isEnabled() && b.type === 'text') return f(b, 'TEXT');
    if (b?.isEnabled() && b.type === 'ha_v_template') return `{{ ${template(b)} }}`;
    if (b?.isEnabled() && b.type === 'math_number') {
      const v = num(b, 'NUM');
      if (v < min || v > max) problem(parent, max === Infinity ? `Der Wert darf nicht kleiner als ${min} sein.` : `Der Wert muss zwischen ${min} und ${max} liegen.`);
      return v;
    }
    return `{{ ${expr(parent, name, number)} }}`;
  };
  const template = (b) => {
    const t = f(b, 'TEXT').trim().replace(/^\{\{\s*|\s*\}\}$/g, '');
    if (!t || /\{\{|\}\}|\{%/.test(t)) {
      problem(b, t ? 'Hier ist nur ein einzelner Ausdruck erlaubt, ohne {{ }} und {% %}.' : 'Die Vorlage ist leer.');
      return '0';
    }
    return t;
  };
  const OPS = {ADD: '+', MINUS: '-', MULTIPLY: '*', DIVIDE: '/', POWER: '**', EQ: '==', NEQ: '!=', LT: '<', LTE: '<=', GT: '>', GTE: '>='};
  const trig = (part, attr) => `(trigger.${part}.${attr} if trigger.${part} is defined and trigger.${part} else "")`;
  const asExpr = {
    math_number: (b) => literal(num(b, 'NUM')),
    text: (b) => text(f(b, 'TEXT')),
    logic_boolean: (b) => f(b, 'BOOL') === 'TRUE' ? 'true' : 'false',
    variables_get: (b) => variable(b),
    text_join: (b) => {
      const parts = b.inputList.filter((i) => /^ADD\d+$/.test(i.name)).map((i) => expr(b, i.name));
      return parts.length ? `(${['""', ...parts].join(' ~ ')})` : '""';
    },
    math_arithmetic: (b) => `(${expr(b, 'A', true)} ${OPS[f(b, 'OP')]} ${expr(b, 'B', true)})`,
    math_random_int: (b) => `(range(${expr(b, 'FROM', true)} | int, ${expr(b, 'TO', true)} | int + 1) | random)`,
    ha_v_template: (b) => `(${template(b)})`,
    ha_v_number: (b) => `(states(${text(ent(b))}) | float(0))`,
    ha_v_round: (b) => `(${expr(b, 'VALUE', true)} | round(${f(b, 'DIGITS')}))`,
    ha_v_minmax: (b) => `([${expr(b, 'A', true)}, ${expr(b, 'B', true)}] | ${f(b, 'OP')})`,
    ha_v_state: (b) => `states(${text(ent(b))})`,
    ha_v_attr: (b) => {
      if (!f(b, 'ATTR')) problem(b, 'Es ist noch keine Eigenschaft ausgewählt.');
      return `state_attr(${text(ent(b))}, ${text(f(b, 'ATTR'))})`;
    },
    ha_v_time: (b) => ({
      time: 'now().strftime("%H:%M")', date: 'now().strftime("%d.%m.%Y")', hour: 'now().hour',
      day: '["Montag", "Dienstag", "Mittwoch", "Donnerstag", "Freitag", "Samstag", "Sonntag"][now().weekday()]',
    })[f(b, 'WHAT')],
    ha_v_field: (b) => {
      if (!script) problem(b, 'Angaben gibt es nur in Skripten.');
      const other = f(b, 'DEFAULT').trim();
      fields.add(f(b, 'NAME'));
      return `(${f(b, 'NAME')} | default(${other !== '' && !isNaN(other) ? literal(Number(other)) : text(other)}))`;
    },
    ha_v_trigger: (b) => (script && problem(b, 'In einem Skript gibt es keinen Auslöser.'), {to: trig('to_state', 'state'), from: trig('from_state', 'state'), name: trig('to_state', 'name'), payload: '(trigger.payload if trigger.payload is defined else "")'}[f(b, 'WHAT')]),

    logic_compare: (b) => `(${expr(b, 'A')} ${OPS[f(b, 'OP')]} ${expr(b, 'B')})`,
    logic_operation: (b) => `(${expr(b, 'A')} ${f(b, 'OP').toLowerCase()} ${expr(b, 'B')})`,
    logic_negate: (b) => `(not ${expr(b, 'BOOL')})`,
    ha_c_trigger: (b) => `(trigger.id is defined and trigger.id == ${text(triggerId(b))})`,
    ha_c_zone: (b) => {
      const id = ent(b);
      if (domainOf(id) !== 'person') problem(b, 'In Rechnungen und Vergleichen funktioniert dieser Block nur mit Personen.');
      return `(${text(id)} in (state_attr(${text(f(b, 'ZONE'))}, "persons") or []))`;
    },
    ha_c_state: (b) => `(${f(b, 'OP') === 'not' ? 'not ' : ''}is_state(${text(ent(b))}, ${text(st(b))}))`,
    ha_c_numeric: (b) => {
      const e = `states(${text(ent(b))})`;
      return `(${e} | is_number and ${e} | float(0) ${f(b, 'OP') === 'below' ? '<' : '>'} ${literal(num(b, 'VALUE'))})`;
    },
    ha_c_sun: (b) => `is_state("sun.sun", ${text(f(b, 'STATE'))})`,
    ha_c_time: (b) => {
      const [a, z] = [f(b, 'AFTER'), f(b, 'BEFORE')];
      const now = 'now().strftime("%H:%M")';
      return `(${now} >= ${text(a)} ${a < z ? 'and' : 'or'} ${now} < ${text(z)})`;
    },
    ha_c_weekday: (b) => `(now().isoweekday() in [${DAYS.map(([, d], i) => f(b, d) === 'TRUE' ? i + 1 : 0).filter(Boolean)}])`,
  };

  /** Untereinander hängende Blöcke. */
  const chain = (b, triggers = false) => {
    const out = [];
    for (; b; b = b.getNextBlock()) {
      if (b.type.startsWith('ha_t_') === triggers) {
        const before = problems.length;
        const steps = [one(b)].flat();
        if (!b.isEnabled()) {
          // Deaktivierte Schritte bleiben in HA als solche erhalten, unfertige fallen weg
          const broken = problems.splice(before).some((p) => p.level === 'error');
          if (broken) continue;
          for (const s of steps) s.enabled = false;
        }
        out.push(...steps);
      } else if (!b.isEnabled()) continue;
      else problem(b, triggers ? 'Hier sind nur Auslöser erlaubt.' : script ? 'In einem Skript gibt es keine Auslöser, nur bei „warte, bis eines davon passiert“.' : 'Auslöser gehören nach oben unter „Wenn eines davon passiert“.');
    }
    return out;
  };
  const cond = (parent, name) => {
    const b = parent.getInputTargetBlock(name);
    if (b?.isEnabled()) return one(b);
    problem(parent, 'Hier fehlt eine Bedingung.');
    return {condition: 'and', conditions: []};
  };

  const loop = (b, repeat) => {
    const sequence = chain(b.getInputTargetBlock('DO'));
    if (!sequence.length) problem(b, 'In dieser Schleife passiert nichts.', 'warning');
    return {repeat: {...repeat, sequence}};
  };

  const rawYaml = (b, what) => {
    try {
      const o = parseYaml(f(b, 'YAML'));
      if (o && typeof o === 'object' && !Array.isArray(o)) return o;
    } catch { /* Meldung unten */ }
    problem(b, `Der YAML-Block enthält ${what === 'Aktion' ? 'keine gültige' : what === 'Bedingung' ? 'keine gültige' : 'keinen gültigen'} ${what}.`);
    return {};
  };
  const device = (b, part) => {
    const id = f(b, 'DEVICE');
    if (!id) problem(b, 'Es ist noch kein Gerät ausgewählt.');
    else if (ctx.hass?.devices && !ctx.hass.devices[id]) problem(b, 'Dieses Gerät gibt es in Home Assistant nicht (mehr).', 'warning');
    if (id && !f(b, 'WHAT')) problem(b, `Es ist noch ${part === 'trigger' ? 'kein Auslöser' : part === 'condition' ? 'keine Bedingung' : 'keine Aktion'} ausgewählt.`);
    let what = {};
    try {
      what = JSON.parse(f(b, 'WHAT') || '{}');
    } catch {
      problem(b, 'Die Auswahl ist nicht lesbar. Bitte wähle neu aus.');
    }
    return {...(part !== 'action' && {[part]: 'device'}), ...what};
  };
  /** Daten in der Schreibweise "name: wert, name2: wert2". */
  const dataOf = (b) => {
    const text = f(b, 'DATA').trim();
    if (!text) return undefined;
    try {
      const data = parseYaml(text.startsWith('{') ? text : `{${text}}`);
      if (Object.values(data).includes(null)) throw new Error();
      return data;
    } catch {
      problem(b, 'Die Daten sind nicht lesbar. Schreibweise: name: wert, name2: wert2');
      return undefined;
    }
  };
  const topic = (b) => {
    if (!f(b, 'TOPIC').trim()) problem(b, 'Es fehlt das MQTT-Thema.');
    if (ctx.hass?.services && !ctx.hass.services.mqtt) problem(b, 'MQTT ist in Home Assistant nicht eingerichtet.', 'warning');
    return f(b, 'TOPIC').trim();
  };
  const active = []; // gerade eingesetzte Funktionen, gegen Endlosaufrufe

  const make = {
    ha_t_yaml: (b) => rawYaml(b, 'Auslöser'),
    ha_c_yaml: (b) => rawYaml(b, 'Bedingung'),
    ha_a_yaml: (b) => rawYaml(b, 'Aktion'),
    // HA-Automationen kennen keine Funktionen, deshalb wird der Inhalt an jeder Aufrufstelle eingesetzt
    procedures_callnoreturn: (b) => {
      const name = b.getProcedureCall();
      const def = top.find((d) => d.type === 'procedures_defnoreturn' && Blockly.Names.equals(d.getProcedureDef()[0], name));
      if (!def?.isEnabled()) {
        problem(b, `Die Funktion „${name}“ gibt es nicht.`);
        return [];
      }
      if (active.includes(def)) {
        problem(b, `Die Funktion „${name}“ ruft sich selbst auf. Das ist nicht möglich.`);
        return [];
      }
      const args = def.getVarModels().map((m, i) => ({variables: {[nameFor(m)]: val(b, `ARG${i}`, {number: false})}}));
      active.push(def);
      const body = chain(def.getInputTargetBlock('STACK'));
      active.pop();
      if (!body.length) problem(b, `Die Funktion „${name}“ ist leer.`, 'warning');
      return [...args, ...body];
    },
    ha_t_state: (b) => ({trigger: 'state', entity_id: ent(b), to: st(b), ...forDur(b)}),
    // to: null = nur echte Zustandswechsel, keine reinen Attributänderungen
    ha_t_change: (b) => ({trigger: 'state', entity_id: ent(b), ...(f(b, 'WHAT') === 'state' && {to: null})}),
    ha_t_from: (b) => {
      if (!f(b, 'FROM')) problem(b, 'Es ist noch kein Zustand ausgewählt.');
      return {trigger: 'state', entity_id: ent(b), from: f(b, 'FROM'), to: st(b), ...forDur(b)};
    },
    ha_t_numeric: (b) => ({trigger: 'numeric_state', entity_id: ent(b), [f(b, 'OP')]: num(b, 'VALUE'), ...forDur(b)}),
    ha_t_time: (b) => ({trigger: 'time', at: `${f(b, 'TIME')}:00`}),
    ha_t_time_helper: (b) => ({trigger: 'time', at: ent(b)}),
    ha_t_template: (b) => {
      const c = b.getInputTargetBlock('COND');
      if (c?.getDescendants(false).some((x) => x.isEnabled() && ['variables_get', 'ha_c_trigger', 'ha_v_trigger'].includes(x.type))) {
        problem(b, 'Variablen und Angaben zum Auslöser gibt es erst, wenn die Automation läuft. Als Auslöser gehen sie nicht.');
      }
      return {trigger: 'template', value_template: `{{ ${c?.isEnabled() && c.type === 'ha_v_template' ? template(c) : expr(b, 'COND')} }}`, ...forDur(b)};
    },
    ha_t_interval: (b) => ({trigger: 'time_pattern', minutes: `/${f(b, 'N')}`}),
    ha_t_sun: (b) => {
      const m = Math.round(num(b, 'OFFSET'));
      const two = (n) => String(n).padStart(2, '0');
      return {trigger: 'sun', event: f(b, 'EVENT'), ...(m && {offset: `${f(b, 'SIGN')}${two(Math.floor(m / 60))}:${two(m % 60)}:00`})};
    },
    ha_t_device: (b) => device(b, 'trigger'),
    ha_t_zone: (b) => ({trigger: 'zone', entity_id: ent(b), zone: f(b, 'ZONE'), event: f(b, 'EVENT')}),
    ha_t_tag: (b) => {
      if (!f(b, 'TAG')) problem(b, 'Es ist noch kein Tag ausgewählt.');
      return {trigger: 'tag', tag_id: f(b, 'TAG')};
    },
    ha_t_mqtt: (b) => ({trigger: 'mqtt', topic: topic(b), ...(f(b, 'PAYLOAD') && {payload: f(b, 'PAYLOAD')})}),
    ha_t_event: (b) => {
      const event_type = f(b, 'TYPE').trim();
      const event_data = dataOf(b);
      if (!event_type) problem(b, 'Es fehlt der Name des Ereignisses.');
      return {trigger: 'event', event_type, ...(event_data && {event_data})};
    },
    ha_t_start: () => ({trigger: 'homeassistant', event: 'start'}),

    ha_c_state: (b) => {
      const c = {condition: 'state', entity_id: ent(b), state: st(b)};
      return f(b, 'OP') === 'not' ? {condition: 'not', conditions: [c]} : c;
    },
    ha_c_numeric: (b) => ({condition: 'numeric_state', entity_id: ent(b), [f(b, 'OP')]: num(b, 'VALUE')}),
    ha_c_trigger: (b) => ({condition: 'trigger', id: triggerId(b)}),
    ha_c_zone: (b) => ({condition: 'zone', entity_id: ent(b), zone: f(b, 'ZONE')}),
    ha_c_device: (b) => device(b, 'condition'),
    ha_c_sun: (b) => ({condition: 'state', entity_id: 'sun.sun', state: f(b, 'STATE')}),
    ha_c_time: (b) => ({condition: 'time', after: `${f(b, 'AFTER')}:00`, before: `${f(b, 'BEFORE')}:00`}),
    ha_c_weekday: (b) => {
      const weekday = DAYS.map(([, d]) => d).filter((d) => f(b, d) === 'TRUE');
      if (!weekday.length) problem(b, 'Es ist kein Wochentag angehakt.');
      return {condition: 'time', weekday};
    },
    logic_operation: (b) => ({condition: f(b, 'OP').toLowerCase(), conditions: [cond(b, 'A'), cond(b, 'B')]}),
    logic_negate: (b) => ({condition: 'not', conditions: [cond(b, 'BOOL')]}),

    variables_set: (b) => ({variables: {[variable(b)]: val(b, 'VALUE', {number: false})}}),
    math_change: (b) => ({variables: {[variable(b)]: `{{ ${variable(b)} + ${expr(b, 'DELTA', true)} }}`}}),

    controls_repeat_ext: (b) => loop(b, {count: val(b, 'TIMES', {min: 0})}),
    controls_whileUntil: (b) => {
      const c = cond(b, 'BOOL');
      const inner = b.getInputTargetBlock('DO')?.getDescendants(false) || [];
      if (!inner.some((x) => x.isEnabled() && ['ha_a_wait', 'ha_a_wait_until', 'ha_a_wait_trigger', 'ha_a_yaml', 'procedures_callnoreturn', 'variables_set', 'math_change'].includes(x.type))) {
        problem(b, 'Ohne „warte“ läuft diese Schleife ungebremst. Home Assistant bricht sie nach 10.000 Runden ab.', 'warning');
      }
      return loop(b, {while: [f(b, 'MODE') === 'UNTIL' ? {condition: 'not', conditions: [c]} : c]});
    },
    ha_a_until: (b) => {
      const until = [cond(b, 'BOOL')];
      return loop(b, {until});
    },
    controls_for: (b) => {
      const v = variable(b);
      const [from, to, by] = ['FROM', 'TO', 'BY'].map((k) => b.getInputTargetBlock(k));
      if ([from, to, by].every((x) => x?.type === 'math_number' && x.isEnabled())) {
        const [a, z, s] = [from, to, by].map((x) => num(x, 'NUM'));
        if (!s) problem(b, 'Die Schrittweite darf nicht 0 sein.');
        const step = z >= a ? Math.abs(s) : -Math.abs(s);
        const r = loop(b, {count: Math.floor((z - a) / (step || 1) + 1e-9) + 1});
        r.repeat.sequence.unshift({variables: {[v]: `{{ ${literal(a)} + (repeat.index - 1) * ${literal(step)} }}`}});
        return r;
      }
      // Grenzen einmal vorab berechnen: Die Schleife könnte Variablen darin ändern
      const r = loop(b, {count: `{{ ((loop_${v}_bis - loop_${v}_von) / loop_${v}_schritt) | round(6) | int + 1 }}`});
      r.repeat.sequence.unshift({variables: {[v]: `{{ loop_${v}_von + (repeat.index - 1) * loop_${v}_schritt }}`}});
      ids.set(r, b.id);
      return [{variables: {
        [`loop_${v}_von`]: `{{ ${expr(b, 'FROM', true)} }}`,
        [`loop_${v}_bis`]: `{{ ${expr(b, 'TO', true)} }}`,
        [`loop_${v}_schritt`]: `{{ (${expr(b, 'BY', true)} | abs) * (1 if loop_${v}_bis >= loop_${v}_von else -1) }}`,
      }}, r];
    },

    controls_if: (b) => {
      const branches = [];
      for (let i = 0; b.getInput(`IF${i}`); i++) branches.push([cond(b, `IF${i}`), chain(b.getInputTargetBlock(`DO${i}`))]);
      const other = b.getInput('ELSE') ? chain(b.getInputTargetBlock('ELSE')) : [];
      if (!other.length && branches.every(([, a]) => !a.length)) problem(b, 'In diesem „falls“ passiert nichts.', 'warning');
      if (branches.length === 1) return {if: [branches[0][0]], then: branches[0][1], ...(other.length && {else: other})};
      return {choose: branches.map(([c, sequence]) => ({conditions: [c], sequence})), ...(other.length && {default: other})};
    },
    ha_a_switch: (b) => {
      const id = ent(b);
      return call(`${serviceDomain(id)}.${f(b, 'OP')}`, id);
    },
    ha_a_area: (b) => {
      const id = f(b, 'ENTITY');
      if (!id) problem(b, 'Es ist noch kein Bereich ausgewählt.');
      id.split(',').filter(Boolean).forEach((i) => known(b, i));
      return call(`${f(b, 'KIND')}.${f(b, 'OP')}`, id.split(',').filter(Boolean));
    },
    ha_a_light: (b) => call('light.turn_on', ent(b), {brightness_pct: val(b, 'VALUE', {min: 0, max: 100})}),
    ha_a_cover: (b) => call(`cover.${f(b, 'OP')}`, ent(b)),
    ha_a_position: (b) => call('cover.set_cover_position', ent(b), {position: position(val(b, 'VALUE', {min: 0, max: 100}))}),
    ha_a_climate: (b) => call('climate.set_temperature', ent(b), {temperature: val(b, 'VALUE')}),
    ha_a_set: (b) => {
      const id = ent(b);
      const d = domainOf(id);
      const [service, key] = d.endsWith('select') ? ['select_option', 'option'] : ['set_value', 'value'];
      return call(`${d || 'input_number'}.${service}`, id, {[key]: val(b, 'VALUE', {number: d.endsWith('number')})});
    },
    ha_a_run: (b) => {
      const id = ent(b);
      const domains = [...new Set([id].flat().map(domainOf))];
      if (domains.length > 1) problem(b, 'Bitte Szenen und Skripte in getrennte Blöcke aufteilen.');
      return call(`${domains[0] || 'script'}.turn_on`, id);
    },
    ha_a_action: (b) => {
      const id = f(b, 'ENTITY');
      const ids = id.split(',').filter(Boolean);
      ids.forEach((i) => known(b, i));
      if (!f(b, 'ACTION')) problem(b, 'Es ist noch keine Aktion ausgewählt.');
      return call(f(b, 'ACTION'), ids.length > 1 ? ids : id, dataOf(b));
    },
    ha_a_script: (b) => {
      const id = ent(b);
      const data = dataOf(b);
      return f(b, 'WAIT') === 'go' ? call('script.turn_on', id, data && {variables: data}) : call(`script.${scriptId(id)}`, null, data);
    },
    ha_a_device: (b) => device(b, 'action'),
    ha_a_mqtt: (b) => call('mqtt.publish', null, {topic: topic(b), payload: val(b, 'MESSAGE', {number: false}), ...(f(b, 'RETAIN') === 'TRUE' && {retain: true})}),
    ha_a_wait: (b) => ({delay: {[f(b, 'UNIT')]: val(b, 'VALUE', {min: 0})}}),
    ha_a_stop: () => ({stop: 'Beendet durch Steckwerk'}),
    ha_a_wait_until: (b) => ({
      wait_template: `{{ is_state(${JSON.stringify(ent(b))}, ${JSON.stringify(st(b))}) }}`,
      ...timeout(b),
    }),
    ha_a_wait_trigger: (b) => {
      const wait_for_trigger = chain(b.getInputTargetBlock('TRIGGERS'), true);
      if (!wait_for_trigger.length) problem(b, 'Hier fehlt ein Auslöser, auf den gewartet wird.');
      return {wait_for_trigger, ...timeout(b)};
    },
    ha_a_parallel: (b) => {
      const parts = ['DO0', 'DO1'].map((k) => chain(b.getInputTargetBlock(k))).filter((p) => p.length);
      if (!parts.length) problem(b, 'In diesem „gleichzeitig“ passiert nichts.', 'warning');
      // Direkt verschachtelte Blöcke zu einer Liste zusammenfassen
      return {parallel: parts.flatMap((p) => p.length === 1 && p[0].parallel && !p[0].alias && p[0].parallel.every((x) => x.sequence) ? p[0].parallel : [{sequence: p}])};
    },
    ha_a_notify: (b) => {
      const target = f(b, 'TARGET');
      const message = String(val(b, 'MESSAGE', {number: false}));
      if (!target) problem(b, 'Es ist noch kein Empfänger ausgewählt.');
      if (!message.trim()) problem(b, 'Der Nachrichtentext ist leer.');
      return target.startsWith('entity:') ? call('notify.send_message', target.slice(7), {message}) : call(target, null, {message});
    },
  };
  const one = (b) => {
    // Vergleiche, Variablen und Ähnliches gibt es als Bedingung nur in Vorlagenform
    let step = make[b.type] ? make[b.type](b) :
      {condition: 'template', value_template: `{{ ${b.type === 'ha_v_template' ? template(b) : asExpr[b.type](b)} }}`};
    const alias = b.getCommentText()?.trim();
    if (alias && !Array.isArray(step)) step = {alias, ...step};
    for (const s of [step].flat()) if (!ids.has(s)) ids.set(s, b.id);
    if (b.outputConnection) checks.push({id: b.id, config: step});
    return step;
  };
  const serviceDomain = (id) => {
    const [d, ...more] = new Set([id].flat().map(domainOf));
    return !more.length && TURN.includes(d) ? d : 'homeassistant';
  };
  const timeout = (b) => num(b, 'TIMEOUT') > 0 ? {timeout: dur(b, 'TIMEOUT'), ...(f(b, 'AFTER') === 'stop' && {continue_on_timeout: false})} : {};
  const position = (v) => typeof v === 'number' ? Math.round(v) : v.replace(/ }}$/, ' | round | int }}');

  for (const b of top) if (b !== when && !b.type.startsWith('procedures_def')) problem(b, 'Dieser Block hängt nirgends dran und wird ignoriert.', 'warning');
  if (!when) return {config: null, problems: [{id: null, level: 'error', text: 'Der Startblock fehlt.'}], paths: new Map(), vars: {}, checks};

  const only = (script ? null : when.getInputTargetBlock('COND'));
  // Mehrere mit "und" verbundene Bedingungen stehen in HA einfach untereinander
  const split = (c) => c.condition === 'and' && !c.alias && c.conditions ? c.conditions.flatMap(split) : [c];
  const mode = f(when, 'MODE');
  const extra = {...meta.extra};
  if (!['queued', 'parallel'].includes(mode)) {
    delete extra.max;
    delete extra.max_exceeded;
  }
  let config = {
    alias,
    description: 'Mit Steckwerk erstellt',
    ...extra,
    mode,
    triggers: script ? [] : chain(when.getInputTargetBlock('TRIGGERS'), true),
    conditions: only?.isEnabled() ? split(one(only)) : [],
    actions: chain(when.getInputTargetBlock('DO')),
  };
  for (const t of config.triggers) if (triggerIds.has(ids.get(t))) t.id = triggerIds.get(ids.get(t));
  if (script) { /* braucht keinen */ } else if (!config.triggers.length) problem(when, 'Es fehlt ein Auslöser.');
  else if (config.triggers.every((t) => t.enabled === false)) problem(when, 'Alle Auslöser sind deaktiviert.', 'warning');
  if (!config.actions.length) problem(when, script ? 'Im Skript fehlt noch ein Schritt.' : 'Unter „dann“ fehlt noch eine Aktion.');
  if (vars.size) {
    // Startwert für alle, sonst scheitert das Lesen vor dem ersten Setzen
    const fresh = [...vars].filter(([id]) => !names[id]).map(([, v]) => [v, 0]);
    if (config.actions.length && fresh.length) config.actions.unshift({variables: Object.fromEntries(fresh)});
    const all = workspace.getAllBlocks(false).filter((b) => b.isEnabled());
    const written = new Set(all.filter((b) => ['variables_set', 'math_change', 'controls_for'].includes(b.type)).map((b) => f(b, 'VAR')));
    for (const d of top) if (d.type === 'procedures_defnoreturn') d.getVarModels().forEach((m) => written.add(m.getId()));
    for (const b of all) if (b.type === 'variables_get' && !written.has(f(b, 'VAR'))) problem(b, 'Diese Variable wird nirgends gesetzt und ist immer 0.', 'warning');
  }
  const paths = tracePaths(config, ids, script ? 'sequence' : 'action');
  if (script) {
    const {triggers, conditions, actions, ...rest} = config;
    const declared = {...Object.fromEntries([...fields].map((k) => [k, {name: k}])), ...rest.fields};
    config = {...rest, ...(Object.keys(declared).length && {fields: declared}), sequence: actions};
  }
  return {config, problems, checks, paths, vars: Object.fromEntries([...vars].map(([id, v]) => [v, workspace.getVariableMap().getVariableById(id).getName()]))};
}

/** Ordnet die Pfade, unter denen Home Assistant Abläufe aufzeichnet, den Blöcken zu. */
function tracePaths(config, ids, root) {
  const paths = new Map();
  const add = (path, node) => ids.has(node) && paths.set(path, ids.get(node));
  // YAML-Blöcke dürfen Kurzformen enthalten, dort steht nicht immer eine Liste
  const conditions = (list, prefix) => Array.isArray(list) && list.forEach((c, i) => {
    add(`${prefix}/${i}`, c);
    conditions(c.conditions, `${prefix}/${i}/conditions`);
  });
  const actions = (list, prefix) => Array.isArray(list) && list.forEach((a, i) => {
    const p = `${prefix}/${i}`;
    add(p, a);
    conditions(a.if, `${p}/if/condition`);
    actions(a.then, `${p}/then`);
    actions(a.else, `${p}/else`);
    if (Array.isArray(a.choose)) a.choose.forEach((c, k) => {
      conditions(c.conditions, `${p}/choose/${k}/conditions`);
      actions(c.sequence, `${p}/choose/${k}/sequence`);
    });
    actions(a.default, `${p}/default`);
    conditions(a.repeat?.while, `${p}/repeat/while`);
    conditions(a.repeat?.until, `${p}/repeat/until`);
    if (Array.isArray(a.parallel)) a.parallel.forEach((x, k) => actions(x?.sequence, `${p}/parallel/${k}/sequence`));
    actions(a.repeat?.sequence, `${p}/repeat/sequence`);
  });
  config.triggers.forEach((t, i) => add(`trigger/${i}`, t));
  conditions(config.conditions, 'condition');
  actions(config.actions, root);
  return paths;
}

export const toYaml = (config) => yaml.dump(config, {lineWidth: -1, noRefs: true});
