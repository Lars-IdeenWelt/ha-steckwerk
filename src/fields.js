import * as Blockly from 'blockly/core';
import {pick} from './dialogs.js';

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
export const nameOf = (id) => ctx.hass?.states[id]?.attributes.friendly_name || id;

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
    label: nameOf,
    items: ({domains, numeric}) => Object.values(ctx.hass.states)
      .filter((s) => !domains || domains.includes(domainOf(s.entity_id)))
      .filter((s) => !numeric || isNumeric(s) || s.attributes.unit_of_measurement)
      .map((s) => ({value: s.entity_id, label: nameOf(s.entity_id), sub: s.entity_id, right: stateLabel(s.entity_id, s.state), group: areaOf(s.entity_id)})),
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
    });
    const block = this.getSourceBlock();
    if (value === null || !block || block.isDisposed()) return;
    this.setValue(value);
    // Zustandstexte hängen vom Gerät ab ("offen" statt "an")
    for (const input of block.inputList) for (const f of input.fieldRow) if (f !== this && f instanceof FieldPick) f.forceRerender();
  }
}
