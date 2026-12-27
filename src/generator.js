import yaml from 'js-yaml';
import {DAYS} from './blocks.js';
import {ctx, domainOf} from './fields.js';

const TURN = ['light', 'switch', 'input_boolean', 'fan', 'humidifier', 'siren', 'remote', 'automation'];

/** Übersetzt die Blöcke in eine Home-Assistant-Automation und sammelt Probleme. */
export function generate(workspace, alias) {
  const problems = [];
  const problem = (block, text, level = 'error') => problems.push({id: block.id, text, level});

  const f = (b, name) => b.getFieldValue(name);
  const num = (b, name) => Number(f(b, name));
  const ent = (b) => {
    const id = f(b, 'ENTITY');
    if (!id) problem(b, 'Es ist noch kein Gerät ausgewählt.');
    else known(b, id);
    return id;
  };
  const known = (b, id) => {
    if (ctx.hass && !ctx.hass.states[id]) problem(b, `„${id}“ gibt es in Home Assistant nicht (mehr).`, 'warning');
  };
  const st = (b) => {
    const v = f(b, 'STATE');
    if (!v) problem(b, 'Es ist noch kein Zustand ausgewählt.');
    return v;
  };
  const dur = (b, name) => ({[f(b, 'UNIT')]: num(b, name)});
  const forDur = (b) => num(b, 'FOR') > 0 ? {for: dur(b, 'FOR')} : {};
  const call = (action, entity_id, data) => ({action, ...(entity_id && {target: {entity_id}}), ...(data && {data})});

  /** Untereinander hängende Blöcke; deaktivierte werden übersprungen. */
  const chain = (b) => {
    const out = [];
    for (; b; b = b.getNextBlock()) if (b.isEnabled()) out.push(one(b));
    return out;
  };
  const cond = (parent, name) => {
    const b = parent.getInputTargetBlock(name);
    if (b?.isEnabled()) return one(b);
    problem(parent, 'Hier fehlt eine Bedingung.');
    return {condition: 'and', conditions: []};
  };

  const make = {
    ha_t_state: (b) => ({trigger: 'state', entity_id: ent(b), to: st(b), ...forDur(b)}),
    // to: null = nur echte Zustandswechsel, keine reinen Attributänderungen
    ha_t_change: (b) => ({trigger: 'state', entity_id: ent(b), to: null}),
    ha_t_numeric: (b) => ({trigger: 'numeric_state', entity_id: ent(b), [f(b, 'OP')]: num(b, 'VALUE'), ...forDur(b)}),
    ha_t_time: (b) => ({trigger: 'time', at: `${f(b, 'TIME')}:00`}),
    ha_t_interval: (b) => ({trigger: 'time_pattern', minutes: `/${f(b, 'N')}`}),
    ha_t_sun: (b) => {
      const m = Math.round(num(b, 'OFFSET'));
      const two = (n) => String(n).padStart(2, '0');
      return {trigger: 'sun', event: f(b, 'EVENT'), ...(m && {offset: `${f(b, 'SIGN')}${two(Math.floor(m / 60))}:${two(m % 60)}:00`})};
    },
    ha_t_start: () => ({trigger: 'homeassistant', event: 'start'}),

    ha_c_state: (b) => {
      const c = {condition: 'state', entity_id: ent(b), state: st(b)};
      return f(b, 'OP') === 'not' ? {condition: 'not', conditions: [c]} : c;
    },
    ha_c_numeric: (b) => ({condition: 'numeric_state', entity_id: ent(b), [f(b, 'OP')]: num(b, 'VALUE')}),
    ha_c_sun: (b) => ({condition: 'state', entity_id: 'sun.sun', state: f(b, 'STATE')}),
    ha_c_time: (b) => ({condition: 'time', after: `${f(b, 'AFTER')}:00`, before: `${f(b, 'BEFORE')}:00`}),
    ha_c_weekday: (b) => {
      const weekday = DAYS.map(([, d]) => d).filter((d) => f(b, d) === 'TRUE');
      if (!weekday.length) problem(b, 'Es ist kein Wochentag angehakt.');
      return {condition: 'time', weekday};
    },
    logic_operation: (b) => ({condition: f(b, 'OP').toLowerCase(), conditions: [cond(b, 'A'), cond(b, 'B')]}),
    logic_negate: (b) => ({condition: 'not', conditions: [cond(b, 'BOOL')]}),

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
      return call(`${TURN.includes(domainOf(id)) ? domainOf(id) : 'homeassistant'}.${f(b, 'OP')}`, id);
    },
    ha_a_light: (b) => call('light.turn_on', ent(b), {brightness_pct: num(b, 'VALUE')}),
    ha_a_cover: (b) => call(`cover.${f(b, 'OP')}`, ent(b)),
    ha_a_position: (b) => call('cover.set_cover_position', ent(b), {position: Math.round(num(b, 'VALUE'))}),
    ha_a_climate: (b) => call('climate.set_temperature', ent(b), {temperature: num(b, 'VALUE')}),
    ha_a_run: (b) => {
      const id = ent(b);
      return call(`${domainOf(id) || 'script'}.turn_on`, id);
    },
    ha_a_action: (b) => {
      const id = f(b, 'ENTITY');
      if (id) known(b, id);
      if (!f(b, 'ACTION')) problem(b, 'Es ist noch keine Aktion ausgewählt.');
      let data;
      const text = f(b, 'DATA').trim();
      if (text) {
        try {
          data = yaml.load(text.startsWith('{') ? text : `{${text}}`);
          if (Object.values(data).includes(null)) throw new Error();
        } catch {
          problem(b, 'Die Daten sind nicht lesbar. Schreibweise: name: wert, name2: wert2');
        }
      }
      return call(f(b, 'ACTION'), id, data);
    },
    ha_a_wait: (b) => ({delay: dur(b, 'VALUE')}),
    ha_a_wait_until: (b) => ({
      wait_template: `{{ is_state(${JSON.stringify(ent(b))}, ${JSON.stringify(st(b))}) }}`,
      ...(num(b, 'TIMEOUT') > 0 && {timeout: dur(b, 'TIMEOUT')}),
    }),
    ha_a_notify: (b) => {
      const target = f(b, 'TARGET');
      const message = f(b, 'MESSAGE');
      if (!target) problem(b, 'Es ist noch kein Empfänger ausgewählt.');
      if (!message.trim()) problem(b, 'Der Nachrichtentext ist leer.');
      return target.startsWith('entity:') ? call('notify.send_message', target.slice(7), {message}) : call(target, null, {message});
    },
  };
  const one = (b) => make[b.type](b);

  const top = workspace.getTopBlocks(true);
  const when = top.find((b) => b.type === 'ha_when');
  for (const b of top) if (b !== when) problem(b, 'Dieser Block hängt nirgends dran und wird ignoriert.', 'warning');
  if (!when) return {config: null, problems: [{id: null, level: 'error', text: 'Der Startblock fehlt.'}]};

  const config = {
    alias,
    description: 'Mit Steckwerk erstellt',
    mode: f(when, 'MODE'),
    triggers: chain(when.getInputTargetBlock('TRIGGERS')),
    conditions: [],
    actions: chain(when.getInputTargetBlock('DO')),
  };
  if (!config.triggers.length) problem(when, 'Es fehlt ein Auslöser.');
  if (!config.actions.length) problem(when, 'Unter „dann“ fehlt noch eine Aktion.');
  return {config, problems};
}

export const toYaml = (config) => yaml.dump(config, {lineWidth: -1, noRefs: true});
