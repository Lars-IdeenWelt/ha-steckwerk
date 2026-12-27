import * as Blockly from 'blockly/core';
import yaml from 'js-yaml';
import {pick, textDialog} from './dialogs.js';

/** Gemeinsamer Zugriff auf das aktuelle hass-Objekt. */
export const ctx = {hass: null};

const ON_OFF = ['on', 'off'];
const STATES = {
  cover: ['open', 'closed', 'opening', 'closing'],
  lock: ['locked', 'unlocked'],
  person: ['home', 'not_home'],
  device_tracker: ['home', 'not_home'],
  media_player: ['playing', 'paused', 'idle', 'on', 'off'],
  alarm_control_panel: ['disarmed', 'armed_home', 'armed_away', 'armed_night', 'triggered'],
  vacuum: ['cleaning', 'docked', 'returning', 'paused', 'idle', 'error'],
};
const FALLBACK = {on: 'an', off: 'aus', open: 'offen', closed: 'geschlossen', home: 'zu Hause', not_home: 'abwesend', unavailable: 'nicht verfügbar', unknown: 'unbekannt'};
export const domainOf = (id) => id.split('.')[0];
/** Ganze Bereiche stehen im Gerätefeld als "area:<id>". */
export const areaId = (v) => v.startsWith('area:') ? v.slice(5) : null;
export const nameOf = (id) => areaId(id) !== null ? `Bereich ${ctx.hass?.areas?.[areaId(id)]?.name || areaId(id)}` : ctx.hass?.states[id]?.attributes.friendly_name || id;

export function stateLabel(entityId, state) {
  const obj = ctx.hass?.states[entityId];
  if (obj && ctx.hass.formatEntityState) {
    try {
      const text = ctx.hass.formatEntityState(obj, state);
      if (text && text !== state) return text;
    } catch { /* unten weiter */ }
  }
  return FALLBACK[state] || state;
}

export function statesFor(entityId) {
  const obj = ctx.hass?.states[entityId];
  const a = obj?.attributes || {};
  const list = a.hvac_modes || a.options || STATES[domainOf(entityId)] ||
    (['on', 'off'].includes(obj?.state) || ['binary_sensor', 'switch', 'light', 'input_boolean', 'fan', 'automation'].includes(domainOf(entityId)) ? ON_OFF : []);
  return [...new Set([...list, ...(obj ? [obj.state] : []), 'unavailable'])];
}

/** Blocktext ohne Auswahlpfeile und ohne die unsichtbaren Richtungszeichen, die "<" umdrehen. */
export const blockText = (block, max = 60) => {
  const text = block.toString().replace(/ ▾|[\u200e\u200f]/g, '');
  return text.length > max ? `${text.slice(0, max)}…` : text;
};

/** Die Auslöser ganz oben im Startblock. */
export function triggersOf(ws) {
  const out = [];
  let b = ws.getTopBlocks(false).find((x) => x.type === 'ha_when')?.getInputTargetBlock('TRIGGERS');
  for (; b; b = b.getNextBlock()) out.push(b);
  return out;
}

const areaItems = (sub) => Object.values(ctx.hass.areas || {}).map((a) => ({value: `area:${a.area_id}`, label: a.name, sub, first: true}));
const isNumeric = (s) => s.state !== '' && !isNaN(Number(s.state));

function areaOf(id) {
  const e = ctx.hass.entities?.[id];
  const area = e?.area_id || ctx.hass.devices?.[e?.device_id]?.area_id;
  return ctx.hass.areas?.[area]?.name;
}

const KINDS = {
  entity: {
    title: 'Gerät oder Entität auswählen',
    empty: 'Gerät wählen',
    label: (v) => {
      const ids = v.split(',');
      return ids.length > 2 ? `${nameOf(ids[0])} +${ids.length - 1} weitere` : ids.map(nameOf).join(' + ');
    },
    items: ({domains, numeric, areas}) => [...(areas ? areaItems('Ganzer Bereich') : []), ...Object.values(ctx.hass.states)
      .filter((s) => !domains || domains.includes(domainOf(s.entity_id)))
      .filter((s) => !numeric || isNumeric(s) || s.attributes.unit_of_measurement)
      .map((s) => ({value: s.entity_id, label: nameOf(s.entity_id), sub: s.entity_id, right: stateLabel(s.entity_id, s.state), group: areaOf(s.entity_id)}))],
  },
  area: {
    title: 'Bereich auswählen',
    empty: 'Bereich wählen',
    label: (v) => KINDS.entity.label(v).replace(/Bereich /g, ''),
    items: () => areaItems(),
  },
  trigger: {
    title: 'Auslöser auswählen',
    empty: 'Auslöser wählen',
    label: (v, f) => {
      const b = f.getSourceBlock()?.workspace.getBlockById(v);
      return b ? blockText(b, 40) : 'gelöschter Auslöser';
    },
    items: (o, f) => triggersOf(f.getSourceBlock().workspace).map((b) => ({value: b.id, label: blockText(b)})),
  },
  state: {
    title: 'Zustand auswählen',
    empty: 'Zustand',
    custom: true,
    label: (v, f) => stateLabel(f.entityId(), v),
    items: (o, f) => statesFor(f.entityId()).map((v) => ({value: v, label: stateLabel(f.entityId(), v), sub: v})),
  },
  attribute: {
    title: 'Eigenschaft auswählen',
    empty: 'Eigenschaft',
    custom: true,
    label: (v) => v,
    items: (o, f) => Object.entries(ctx.hass.states[f.entityId()]?.attributes || {})
      .map(([k, v]) => ({value: k, label: k, right: typeof v === 'object' ? '' : String(v).slice(0, 40)})),
  },
  notify: {
    title: 'Empfänger auswählen',
    empty: 'Empfänger wählen',
    label: (v) => v === 'persistent_notification.create' ? 'Home Assistant' :
      v.startsWith('entity:') ? nameOf(v.slice(7)) : v.replace(/^notify\.(mobile_app_)?/, '').replaceAll('_', ' '),
    items: () => [
      'persistent_notification.create',
      ...Object.keys(ctx.hass.services.notify || {}).filter((s) => !['send_message', 'persistent_notification'].includes(s)).map((s) => `notify.${s}`),
      ...Object.keys(ctx.hass.states).filter((id) => domainOf(id) === 'notify').map((id) => `entity:${id}`),
    ].map((v) => ({value: v, label: KINDS.notify.label(v), sub: v.replace('entity:', '')})),
  },
  action: {
    title: 'Aktion auswählen',
    empty: 'Aktion wählen',
    label: (v) => v,
    items: () => Object.entries(ctx.hass.services).flatMap(([d, all]) =>
      Object.entries(all).map(([s, info]) => ({value: `${d}.${s}`, label: `${d}.${s}`, sub: info.description || info.name || ''}))),
  },
};

/** Feld, das beim Anklicken einen durchsuchbaren Auswahldialog öffnet. */
export class FieldPick extends Blockly.Field {
  SERIALIZABLE = true;

  constructor(kind, opts = {}) {
    super(Blockly.Field.SKIP_SETUP);
    this.kind = KINDS[kind];
    this.opts = opts;
    this.setValue(opts.value || '');
  }

  doClassValidation_(v) {
    return typeof v === 'string' ? v : null;
  }

  entityId() {
    return this.getSourceBlock()?.getFieldValue('ENTITY') || '';
  }

  getText_() {
    const v = this.getValue();
    return `${v ? this.kind.label(v, this) : this.kind.empty} ▾`;
  }

  async showEditor_() {
    const value = await pick({
      title: this.kind.title,
      items: this.kind.items(this.opts, this),
      custom: this.kind.custom,
      value: this.getValue(),
      multi: this.opts.multi,
    });
    const block = this.getSourceBlock();
    if (value === null || !block || block.isDisposed()) return;
    this.setValue(value);
    // Zustandstexte hängen vom Gerät ab ("offen" statt "an")
    for (const input of block.inputList) for (const f of input.fieldRow) if (f !== this && f instanceof FieldPick) f.forceRerender();
  }
}

/** YAML lesen, ohne dass aus Texten wie 2026-01-01 ein Datum wird. */
export const parseYaml = (text) => yaml.load(text, {schema: yaml.CORE_SCHEMA});

/** Feld für einen beliebigen Schritt als YAML; zeigt nur eine Kurzfassung. */
export class FieldYaml extends Blockly.Field {
  SERIALIZABLE = true;

  constructor() {
    super(Blockly.Field.SKIP_SETUP);
    this.setValue('');
  }

  doClassValidation_(v) {
    return typeof v === 'string' ? v : null;
  }

  getText_() {
    let o;
    try {
      o = parseYaml(this.getValue());
    } catch { /* wird beim Übersetzen gemeldet */ }
    if (!o || typeof o !== 'object') return 'bearbeiten ▾';
    const kind = o.trigger || o.platform || o.action || o.service || o.condition || Object.keys(o).find((k) => k !== 'alias') || '';
    return `${[o.alias, typeof kind === 'string' ? kind : 'Schritt'].filter(Boolean).join(': ').slice(0, 45)} ▾`;
  }

  async showEditor_() {
    const text = await textDialog('YAML bearbeiten', 'Ein einzelner Schritt, so wie ihn Home Assistant im YAML-Editor zeigt.', this.getValue(), (t) => {
      try {
        const o = parseYaml(t);
        return o && typeof o === 'object' && !Array.isArray(o) ? '' : 'Hier wird genau ein Schritt erwartet, ohne Strich am Anfang.';
      } catch (e) {
        return `Nicht lesbar: ${e.reason || e.message}`;
      }
    });
    if (text !== null && !this.getSourceBlock()?.isDisposed()) this.setValue(text);
  }
}
