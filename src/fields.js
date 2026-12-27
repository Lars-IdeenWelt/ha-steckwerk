import * as Blockly from 'blockly/core';
import yaml from 'js-yaml';
import {confirmDialog, pick, textDialog} from './dialogs.js';

/** Gemeinsamer Zugriff auf das aktuelle hass-Objekt. */
export const ctx = {
  hass: null,
  registry: new Map(), // interne Kennung -> Entität
  scripts: new Map(), // Kennung eines Skripts -> Entität; beides ist meist, aber nicht immer gleich
};
export const scriptEntity = (id) => ctx.scripts.get(id) || `script.${id}`;
export const scriptId = (entity) => [...ctx.scripts].find(([, e]) => e === entity)?.[0] || entity.replace(/^script\./, '');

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

const parse = (json) => {
  try {
    return JSON.parse(json);
  } catch {
    return {};
  }
};
export const deviceName = (id) => ctx.hass?.devices?.[id]?.name_by_user || ctx.hass?.devices?.[id]?.name || id;

/** Text, den die Integration für ihre Geräteauslöser, -bedingungen und -aktionen mitbringt. */
function automationLabel(part, a) {
  const key = `component.${a.domain}.device_automation.${part}`;
  const say = (k, args) => ctx.hass?.localize?.(k, args) || '';
  const entity = ctx.registry.get(a.entity_id) || a.entity_id || '';
  const subtype = a.subtype === undefined ? '' : say(`${key}_subtype.${a.subtype}`) || String(a.subtype);
  return say(`${key}_type.${a.type}`, {entity_name: entity && nameOf(entity), subtype}) || [subtype, a.type, entity && nameOf(entity)].filter(Boolean).join(' ');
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
  device: {
    title: 'Gerät auswählen',
    empty: 'Gerät wählen',
    label: deviceName,
    items: () => Object.values(ctx.hass.devices || {}).filter((d) => !d.disabled_by && deviceName(d.id) !== d.id)
      .map((d) => ({value: d.id, label: deviceName(d.id), sub: [d.manufacturer, d.model].filter(Boolean).join(' '), group: ctx.hass.areas?.[d.area_id]?.name})),
  },
  automation: {
    title: 'Was genau?',
    empty: 'auswählen',
    needs: 'DEVICE',
    label: (v, f) => automationLabel(f.opts.part, parse(v)),
    items: async ({part}, f) => {
      const list = await ctx.hass.callWS({type: `device_automation/${part}/list`, device_id: f.getSourceBlock().getFieldValue('DEVICE')});
      return list.map(({metadata, platform, trigger, condition, ...a}) => ({value: JSON.stringify(a), label: automationLabel(part, a), sub: ctx.registry.get(a.entity_id) || ''}));
    },
    /** Manche brauchen weitere Angaben, die dieser Block nicht abfragt. */
    accept: async (v, {part}) => {
      const base = {trigger: {trigger: 'device'}, condition: {condition: 'device'}, action: {}}[part];
      const {extra_fields: extra = []} = await ctx.hass.callWS({type: `device_automation/${part}/capabilities`, [part]: {...base, ...parse(v)}});
      if (!extra.some((x) => x.required || ['above', 'below', 'position', 'tilt_position'].includes(x.name))) return true;
      await confirmDialog('Dafür fehlen Angaben', 'Diese Auswahl braucht noch einen Grenzwert oder andere Angaben. Nimm dafür den passenden Messwert- oder Geräteblock.', 'OK', 'Schließen');
      return false;
    },
  },
  tag: {
    title: 'NFC-Tag auswählen',
    empty: 'Tag wählen',
    custom: true,
    label: (v) => Object.values(ctx.hass?.states || {}).find((s) => domainOf(s.entity_id) === 'tag' && s.attributes.tag_id === v)?.attributes.friendly_name || v,
    items: () => Object.values(ctx.hass.states).filter((s) => domainOf(s.entity_id) === 'tag' && s.attributes.tag_id)
      .map((s) => ({value: s.attributes.tag_id, label: nameOf(s.entity_id), sub: s.attributes.tag_id})),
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
    const {needs, accept} = this.kind;
    if (needs && !this.getSourceBlock().getFieldValue(needs)) return this.getSourceBlock().getField(needs).showEditor_();
    let items;
    try {
      items = await this.kind.items(this.opts, this);
    } catch (e) {
      return confirmDialog('Laden fehlgeschlagen', e?.message || String(e), 'OK', 'Schließen');
    }
    const value = await pick({
      title: this.kind.title,
      items,
      custom: this.kind.custom,
      value: this.getValue(),
      multi: this.opts.multi,
    });
    const block = this.getSourceBlock();
    if (value === null || !block || block.isDisposed()) return;
    if (accept && !await accept(value, this.opts).catch(() => true)) return;
    if (block.isDisposed()) return;
    const changed = value !== this.getValue();
    Blockly.Events.setGroup(true);
    this.setValue(value);
    // Die Auswahl gehört zum alten Gerät
    if (changed && this.name === 'DEVICE') block.setFieldValue('', 'WHAT');
    Blockly.Events.setGroup(false);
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
