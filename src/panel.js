import * as Blockly from 'blockly/core';
import * as libraryBlocks from 'blockly/blocks';
import * as De from 'blockly/msg/de';
import {mdiArrowLeft, mdiClose, mdiCodeBraces, mdiContentSave, mdiDotsVertical, mdiMenu, mdiPlay, mdiRedo, mdiToggleSwitch, mdiToggleSwitchOffOutline, mdiUndo} from '@mdi/js';
import css from './style.css';
import logo from './icon.svg';
import {defineBlocks, emptyWorkspace, FUNCTIONS, isScriptWorkspace, makeTheme, migrate, toolboxFor, VARIABLES} from './blocks.js';
import {confirmDialog, el, menu, pick, promptDialog} from './dialogs.js';
import {EXAMPLES} from './examples.js';
import {blockText as label, ctx, FieldPick, nameOf, scriptEntity, scriptId, stateLabel} from './fields.js';
import {generate, toYaml} from './generator.js';
import {canon, importAutomation} from './importer.js';

void libraryBlocks; // Import meldet die Standardblöcke (falls, und/oder, nicht) an
const {default: _ignored, ...messages} = De;
Blockly.setLocale(messages);
defineBlocks();
Blockly.dialog.setPrompt(async (message, value, done) => done(await promptDialog(message, value)));
Blockly.dialog.setConfirm(async (message, done) => done(await confirmDialog('Bitte bestätigen', message, 'OK')));
Blockly.dialog.setAlert(async (message, done) => {
  await confirmDialog('Hinweis', message, 'OK', 'Schließen');
  done?.();
});

const MEDIA = new URL('./media/', import.meta.url).href;
const THEME_VARS = ['--primary-color', '--card-background-color', '--primary-text-color', '--secondary-text-color', '--divider-color', '--primary-background-color'];
const DRAFT = 'steckwerk_draft_';

const icon = (path, label, onclick) => {
  const b = el('button', {className: 'be-icon', title: label, 'aria-label': label, onclick});
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  const p = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  p.setAttribute('d', path);
  svg.append(p);
  b.append(svg);
  return b;
};
/** Skripte heißen intern "script.<Kennung>", alles andere sind Automationen. */
const scriptOf = (id) => id.startsWith('script.') ? id.slice(7) : null;
const configUrl = (id) => scriptOf(id) !== null ? `config/script/config/${scriptOf(id)}` : `config/automation/config/${encodeURIComponent(id)}`;
const slug = (name) => name.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'skript';
const CLIP = 'steckwerk_clip';
registerClipboard();

/** Kopieren und Einfügen im Kontextmenü, auch zwischen Automationen und am Handy. */
function registerClipboard() {
  Blockly.Msg.DUPLICATE_BLOCK = 'Duplizieren'; // heißt in Blockly sonst auch „Kopieren“
  const {registry, ScopeType} = Blockly.ContextMenuRegistry;
  const copy = (id, displayText, addNextBlocks, shown) => registry.register({
    id, weight: 0.5, scopeType: ScopeType.BLOCK, displayText,
    preconditionFn: ({block}) => !block.isInFlyout && !['ha_when', 'ha_script'].includes(block.type) && shown(block) ? 'enabled' : 'hidden',
    callback: ({block}) => {
      try {
        localStorage.setItem(CLIP, JSON.stringify(Blockly.serialization.blocks.save(block, {addNextBlocks, saveIds: false})));
      } catch { /* Speicher gesperrt */ }
    },
  });
  copy('steckwerk_copy', 'Kopieren', false, () => true);
  copy('steckwerk_copy_all', 'Mit allen darunter kopieren', true, (b) => !!b.getNextBlock());
  registry.register({
    id: 'steckwerk_paste', weight: 0, scopeType: ScopeType.WORKSPACE, displayText: 'Einfügen',
    preconditionFn: () => localStorage.getItem(CLIP) ? 'enabled' : 'disabled',
    callback: ({workspace}, _open, _select, location) => {
      try {
        const {x, y} = Blockly.utils.svgMath.screenToWsCoordinates(workspace, location);
        Blockly.serialization.blocks.append({...JSON.parse(localStorage.getItem(CLIP)), x, y}, workspace, {recordUndo: true});
      } catch (e) {
        confirmDialog('Einfügen nicht möglich', errorText(e), 'OK', 'Schließen');
      }
    },
  });
}
const errorText = (e) => e?.body?.message || e?.message || e?.error || String(e);

const RESULT = {
  finished: 'vollständig durchgelaufen', running: 'läuft gerade', error: 'mit Fehler abgebrochen', aborted: 'vorzeitig beendet',
  cancelled: 'abgebrochen, zum Beispiel durch einen Neustart', failed_single: 'nicht gestartet, weil noch ein Durchlauf lief', failed_max_runs: 'nicht gestartet, weil zu viele Durchläufe liefen',
};
/** Nur das, was den Ablauf bestimmt. */
const core = (c) => canon({sequence: c.sequence, triggers: c.triggers, conditions: c.conditions || [], actions: c.actions, mode: c.mode || 'single'});

class SteckwerkPanel extends HTMLElement {
  #hass;
  #narrow = false;
  #ready = false;
  #projects = [];
  #project = null; // geöffnetes Projekt {id, name, workspace, config, isNew}
  #ws = null;
  #dark = null;
  #listKey = '';
  #search = '';
  #dirty = false;
  #tab = 'yaml';
  #trace = null; // letzter Ablauf, wie HA ihn liefert; false = keiner vorhanden
  #traceKey = '';
  #timer = 0;
  #checks = []; // Bedingungen im aktuellen Stand
  #now = new Map(); // Bedingung als Text -> true, false oder null (nicht prüfbar)
  #nowTimer = 0;

  set hass(hass) {
    const translated = this.#hass && (this.#hass.formatEntityState !== hass.formatEntityState || this.#hass.localize !== hass.localize);
    this.#hass = ctx.hass = hass;
    // Übersetzungen können nach dem Öffnen eintreffen, dann die Beschriftungen erneuern
    if (translated) this.#relabel();
    this.#applyTheme();
    if (this.#ready) this.#onStates();
    else if (this.isConnected) this.#start();
  }

  #relabel() {
    if (!this.#ws || this.#ws.isDragging()) return;
    for (const b of this.#ws.getAllBlocks(false)) for (const i of b.inputList) for (const f of i.fieldRow) if (f instanceof FieldPick) f.forceRerender();
  }

  set narrow(v) {
    if (v === this.#narrow) return;
    this.#narrow = v;
    if (this.#ready && !this.#project) {
      this.replaceChildren();
      this.#renderList();
    }
  }

  connectedCallback() {
    if (this.#hass && !this.#ready) this.#start();
  }

  disconnectedCallback() {
    this.#closeEditor();
  }

  async #start() {
    this.#ready = true;
    document.head.append(el('style', {textContent: css}));
    // Übersetzungen der Zustände ("Erkannt", "Geschlossen" …) lädt HA sonst erst bei Bedarf
    await Promise.all(['entity_component', 'entity'].map((c) => this.#hass.loadBackendTranslation?.(c))).catch(() => {});
    await this.#showList();
    // Namen in Geräteauslösern; sie nennen Entitäten nur mit interner Kennung
    this.#hass.loadBackendTranslation?.('device_automation')?.catch(() => {});
    this.#hass.callWS({type: 'config/entity_registry/list'}).then((all) => {
      ctx.registry = new Map(all.map((e) => [e.id, e.entity_id]));
      ctx.scripts = new Map(all.filter((e) => e.platform === 'script').map((e) => [e.unique_id, e.entity_id]));
      this.#relabel();
      if (!this.#project) this.#renderList();
    }).catch(() => {});
  }

  #applyTheme() {
    const dark = !!this.#hass.themes?.darkMode;
    try {
      // CSS-Variablen gelten nicht über die Rahmengrenze hinweg, daher kopieren
      const from = getComputedStyle(window.parent.document.documentElement);
      for (const v of THEME_VARS) document.documentElement.style.setProperty(v, from.getPropertyValue(v));
    } catch { /* Standardfarben */ }
    if (dark === this.#dark) return;
    this.#dark = dark;
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    this.#ws?.setTheme(makeTheme(dark));
  }

  #ws_(type, data = {}) {
    return this.#hass.callWS({type: `steckwerk/${type}`, ...data});
  }

  #toast(text, error = false) {
    document.querySelector('.be-toast')?.remove();
    const t = el('div', {className: `be-toast${error ? ' error' : ''}`, role: 'status', textContent: text});
    document.body.append(t);
    setTimeout(() => t.remove(), error ? 9000 : 4000);
  }

  #entity(id) {
    if (scriptOf(id) !== null) return this.#hass.states[scriptEntity(scriptOf(id))];
    return Object.values(this.#hass.states).find((s) => s.entity_id.startsWith('automation.') && s.attributes.id === id);
  }

  #status(p) {
    if (!p.published) return 'Entwurf – läuft noch nicht';
    const s = this.#entity(p.id)?.state;
    if (scriptOf(p.id) !== null) return {on: 'Läuft gerade', off: 'Bereit', unavailable: 'Fehlerhaft – bitte öffnen und prüfen'}[s] || 'In Home Assistant nicht gefunden';
    return {on: 'Aktiv', off: 'Ausgeschaltet', unavailable: 'Fehlerhaft – bitte öffnen und prüfen'}[s] || 'In Home Assistant nicht gefunden';
  }

  #onStates() {
    if (this.#project) {
      this.#renderStatus();
      const a = this.#entity(this.#project.id)?.attributes;
      const key = `${a?.last_triggered}|${a?.current}`;
      if (key !== this.#traceKey) {
        this.#traceKey = key;
        if (this.#tab === 'trace') this.#loadTrace();
      }
      if (this.#tab === 'now') this.#loadNow();
      return;
    }
    if (this.#projects.map((p) => this.#status(p)).join() !== this.#listKey) this.#renderList();
  }

  // ---------- Übersicht ----------

  async #showList() {
    this.#closeEditor();
    try {
      this.#projects = await this.#ws_('list');
    } catch (e) {
      this.#toast(`Laden fehlgeschlagen: ${errorText(e)}`, true);
    }
    this.#renderList();
  }

  #renderList() {
    this.#listKey = this.#projects.map((p) => this.#status(p)).join();
    const words = this.#search.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = this.#projects.filter((p) => words.every((w) => p.name.toLowerCase().includes(w)));
    const rows = hits.sort((a, b) => a.name.localeCompare(b.name, 'de')).map((p) => {
      const s = p.published && this.#entity(p.id);
      const on = s?.state === 'on';
      return el('div', {className: 'be-project'},
        el('button', {className: 'open', onclick: () => this.#open(p.id)}, p.name, el('small', {textContent: `${scriptOf(p.id) !== null ? '📜 Skript · ' : ''}${this.#status(p)}`})),
        s && scriptOf(p.id) === null ? icon(on ? mdiToggleSwitch : mdiToggleSwitchOffOutline, `${p.name} ${on ? 'ausschalten' : 'einschalten'}`, () => this.#toggle(s, on)) : null,
        icon(mdiDotsVertical, `Mehr zu ${p.name}`, () => this.#more(p)));
    });
    const empty = this.#projects.length ? 'Nichts gefunden.' : 'Noch keine Automation. Lege oben rechts die erste an.';
    const content = rows.length ? rows : [el('div', {className: 'be-empty', textContent: empty})];
    // Beim Tippen nur die Liste erneuern, sonst verliert das Suchfeld den Cursor
    const old = this.querySelector('.be-found');
    if (old && this.#projects.length > 5) return old.replaceChildren(...content);
    this.replaceChildren(
      el('div', {className: 'be-head'},
        this.#narrow ? icon(mdiMenu, 'Menü', () => this.dispatchEvent(new Event('hass-toggle-menu', {bubbles: true, composed: true}))) : null,
        this.#narrow ? null : el('img', {className: 'be-logo', src: logo, alt: ''}),
        el('h1', {textContent: 'Steckwerk'}),
        el('button', {className: 'be-btn', textContent: 'Vorhandene öffnen', onclick: () => this.#import()}),
        el('button', {className: 'be-btn primary', textContent: this.#narrow ? 'Neu' : 'Neue Automation', onclick: () => this.#new()})),
      el('div', {className: 'be-projects'},
        this.#projects.length > 5 ? el('input', {type: 'search', className: 'be-search', placeholder: 'Automationen suchen …', 'aria-label': 'Automationen suchen', value: this.#search, oninput: (e) => {
          this.#search = e.target.value;
          this.#renderList();
        }}) : null,
        el('div', {className: 'be-found'}, ...content)));
  }

  async #toggle(entity, on) {
    try {
      await this.#hass.callService('automation', on ? 'turn_off' : 'turn_on', {entity_id: entity.entity_id});
    } catch (e) {
      this.#toast(errorText(e), true);
    }
  }

  async #delete(p) {
    if (!await confirmDialog(`„${p.name}“ löschen?`, scriptOf(p.id) === null ? 'Die Blöcke und die zugehörige Automation in Home Assistant werden endgültig gelöscht.' : 'Die Blöcke und das zugehörige Skript in Home Assistant werden endgültig gelöscht. Automationen, die es starten, laufen dann auf einen Fehler.', 'Löschen')) return;
    try {
      if (this.#entity(p.id)) await this.#hass.callApi('DELETE', configUrl(p.id));
      await this.#ws_('delete', {project_id: p.id});
      localStorage.removeItem(DRAFT + p.id);
    } catch (e) {
      this.#toast(`Löschen fehlgeschlagen: ${errorText(e)}`, true);
    }
    await this.#showList();
  }

  // ---------- Editor ----------

  async #new() {
    const choice = await menu('Neue Automation', [
      {label: 'Leer anfangen', value: {name: 'Neue Automation', workspace: emptyWorkspace()}},
      {label: 'Neues Skript', sub: 'Ein Ablauf, den mehrere Automationen gemeinsam nutzen', value: {name: 'Neues Skript', workspace: emptyWorkspace('ha_script')}},
      ...EXAMPLES.map((e) => ({label: `Beispiel: ${e.name}`, sub: e.text, value: e})),
      {label: 'Aus Datei laden', sub: 'Eine mit „Als Datei sichern“ gespeicherte Automation', value: 'file'},
    ]);
    if (choice === 'file') this.#fromFile();
    else if (choice) this.#create(choice.name, choice.workspace, choice.text);
  }

  /** Neues Projekt öffnen; mit Inhalt gilt es gleich als ungespeichert. */
  async #create(name, workspace, filled = false) {
    let id = String(Date.now());
    if (isScriptWorkspace(workspace)) {
      // Der Name bestimmt die Kennung, unter der andere Automationen das Skript starten
      name = (await promptDialog('Wie soll das Skript heißen?', name.slice(0, 60)))?.trim();
      if (!name) return;
      const base = slug(name);
      const taken = (k) => this.#projects.some((p) => p.id === `script.${k}`) || ctx.scripts.has(k) || this.#hass.states[`script.${k}`] || this.#hass.services.script?.[k];
      let key = base;
      for (let i = 2; taken(key); i++) key = `${base}_${i}`;
      id = `script.${key}`;
    }
    this.#edit({id, name, workspace: structuredClone(workspace), config: null}, !!filled);
  }

  async #more(p) {
    const choice = await menu(p.name, [
      {label: 'Duplizieren', sub: 'Kopie öffnen, zum Beispiel für einen anderen Raum', value: 'copy'},
      {label: 'Frühere Fassungen', sub: 'Einen älteren Stand wieder öffnen', value: 'history'},
      {label: 'Als Datei sichern', sub: 'Zum Aufheben oder Weitergeben', value: 'file'},
      {label: 'Löschen', value: 'delete'},
    ]);
    if (choice === 'delete') return this.#delete(p);
    if (!choice) return;
    if (choice === 'history') return this.#history(p);
    try {
      const {name, workspace} = await this.#ws_('get', {project_id: p.id});
      if (choice === 'copy') return await this.#create(`${name} (Kopie)`, workspace, true);
      const url = URL.createObjectURL(new Blob([JSON.stringify({steckwerk: 1, name, workspace}, null, 1)], {type: 'application/json'}));
      el('a', {href: url, download: `${name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'Automation'}.steckwerk.json`}).click();
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    } catch (e) {
      this.#toast(errorText(e), true);
    }
  }

  async #history(p) {
    try {
      const all = await this.#ws_('history', {project_id: p.id});
      if (!all.length) return this.#toast('Es gibt noch keine früheren Fassungen. Ab jetzt merkt sich Steckwerk beim Speichern die letzten zehn.');
      const old = await menu('Frühere Fassungen', all.map((h) => ({label: `Bis ${new Date(h.replaced).toLocaleString('de-DE', {dateStyle: 'medium', timeStyle: 'short'})}`, sub: h.name, value: h})));
      if (!old) return;
      const current = await this.#ws_('get', {project_id: p.id});
      this.#edit({id: p.id, config: current.config, name: old.name, workspace: old.workspace}, true);
      this.#toast('Frühere Fassung geöffnet. Sie gilt erst, wenn du speicherst.');
    } catch (e) {
      this.#toast(errorText(e), true);
    }
  }

  #fromFile() {
    const input = el('input', {type: 'file', accept: '.json,application/json', onchange: async () => {
      try {
        const {steckwerk, name, workspace} = JSON.parse(await input.files[0].text());
        if (!steckwerk || typeof name !== 'string' || !workspace?.blocks) throw new Error();
        await this.#create(name.slice(0, 200), workspace, true);
      } catch {
        this.#toast('Das ist keine Steckwerk-Datei.', true);
      }
    }});
    input.click();
  }

  /** Eine Automation öffnen, die nicht mit Steckwerk erstellt wurde. */
  async #import() {
    const own = new Set(this.#projects.map((p) => p.id));
    const items = Object.values(this.#hass.states)
      .filter((s) => s.entity_id.startsWith('automation.') && s.attributes.id && !own.has(String(s.attributes.id)))
      .map((s) => ({value: String(s.attributes.id), label: s.attributes.friendly_name || s.entity_id, sub: s.entity_id, group: 'Automationen'}));
    for (const s of Object.values(this.#hass.states)) {
      const id = `script.${scriptId(s.entity_id)}`;
      if (s.entity_id.startsWith('script.') && !own.has(id)) items.push({value: id, label: s.attributes.friendly_name || s.entity_id, sub: s.entity_id, group: 'Skripte', right: 'Skript'});
    }
    if (!items.length) return this.#toast('Es gibt nichts weiter, das sich öffnen lässt.');
    const id = await pick({title: 'Automation oder Skript als Blöcke öffnen', items, value: '', all: 'Alle'});
    if (id === null) return;
    try {
      const config = await this.#read(configUrl(id));
      if (!config) return this.#toast('Das steht nicht in der automations.yaml oder scripts.yaml und lässt sich hier nicht bearbeiten.', true);
      if (config.use_blueprint) return this.#toast('Das beruht auf einer Blaupause. Wandle es in Home Assistant zuerst über „Kontrolle übernehmen“ um.', true);
      const {workspace, yamlBlocks, exact} = importAutomation(config);
      if (!exact) return this.#toast('Das lässt sich nicht ohne Verluste in Blöcke umwandeln. Es wurde nichts geändert.', true);
      this.#edit({id, name: config.alias || id, workspace, config});
      this.#toast(`Geöffnet. In Home Assistant ändert sich erst beim Speichern etwas.${yamlBlocks ? ` ${yamlBlocks === 1 ? 'Ein Teil bleibt' : `${yamlBlocks} Teile bleiben`} als YAML-Block.` : ''}`);
    } catch (e) {
      this.#toast(`Öffnen fehlgeschlagen: ${errorText(e)}`, true);
    }
  }

  /** Neue Fassung anbieten, wenn die Automation im HA-Editor geändert wurde. */
  async #refresh(p) {
    let current;
    try {
      current = await this.#read(configUrl(p.id));
    } catch {
      return false; // Beim Speichern wird noch einmal verglichen
    }
    if (!current || current.use_blueprint || canon(current) === canon(p.config)) return false;
    if (!await confirmDialog('In Home Assistant geändert', 'Die Automation wurde außerhalb von Steckwerk bearbeitet. Soll die neue Fassung als Blöcke geladen werden? Funktionen und lose Blöcke gehen dabei verloren.', 'Neue Fassung laden', 'Alte Blöcke behalten')) return false;
    const {workspace, exact} = importAutomation(current);
    if (!exact) {
      this.#toast('Die neue Fassung lässt sich nicht ohne Verluste in Blöcke umwandeln. Es werden die alten Blöcke gezeigt.', true);
      return false;
    }
    Object.assign(p, {workspace, config: current, name: current.alias || p.name});
    return true;
  }

  async #open(id) {
    let p;
    try {
      p = {id, ...await this.#ws_('get', {project_id: id})};
    } catch (e) {
      return this.#toast(errorText(e), true);
    }
    let draft = null;
    try {
      draft = JSON.parse(localStorage.getItem(DRAFT + id));
    } catch { /* beschädigter Entwurf */ }
    if (draft) {
      if (await confirmDialog('Ungespeicherte Änderungen gefunden', 'Beim letzten Mal wurde nicht gespeichert. Sollen die Änderungen wiederhergestellt werden?', 'Wiederherstellen', 'Verwerfen')) {
        Object.assign(p, draft);
      } else {
        localStorage.removeItem(DRAFT + id);
        draft = null;
      }
    }
    const refreshed = !draft && p.config && await this.#refresh(p);
    this.#edit(p, !!draft || refreshed);
  }

  #edit(p, dirty = false) {
    this.#project = p;
    this.#dirty = dirty;
    const host = el('div', {className: 'be-ws'});
    const small = this.#narrow || window.innerWidth <= 800;
    this.classList.toggle('be-small', small);
    const side = el('div', {className: 'be-side', hidden: small});
    const name = el('input', {className: 'be-name', value: p.name, 'aria-label': 'Name', maxLength: 200, oninput: () => {
      p.name = name.value;
      this.#changed();
    }});
    const save = icon(mdiContentSave, 'Speichern', () => this.#save());
    save.classList.add('be-save');
    this.replaceChildren(
      el('div', {className: 'be-head'},
        icon(mdiArrowLeft, 'Zurück', () => this.#back()),
        name,
        el('span', {className: 'be-status'}),
        icon(mdiUndo, 'Rückgängig', () => this.#ws.undo(false)),
        small ? null : icon(mdiRedo, 'Wiederholen', () => this.#ws.undo(true)),
        icon(mdiPlay, 'Testlauf: „dann“ sofort ausführen', () => this.#test()),
        icon(mdiCodeBraces, 'YAML, Probleme und Ablauf ein-/ausblenden', () => {
          side.hidden = !side.hidden;
          Blockly.svgResize(this.#ws);
        }),
        small ? save : el('button', {className: 'be-btn primary be-save', textContent: 'Speichern', onclick: () => this.#save()})),
      el('div', {className: 'be-body'}, host, side));

    this.#ws = Blockly.inject(host, {
      toolbox: toolboxFor(isScriptWorkspace(p.workspace)), theme: makeTheme(this.#dark), renderer: 'thrasos', media: MEDIA,
      trashcan: !small, // am Handy löscht das Ziehen auf die Leiste
      sounds: false,
      grid: {spacing: 24, length: 2, colour: '#8884'},
      // Am Handy: Leiste unten, Zoomen mit zwei Fingern
      horizontalLayout: small, toolboxPosition: small ? 'end' : 'start',
      zoom: {controls: !small, wheel: true, pinch: true, startScale: small ? 0.75 : 1, minScale: 0.4, maxScale: 2},
      move: {scrollbars: true, drag: true, wheel: false},
    });
    this.#ws.registerToolboxCategoryCallback(VARIABLES, (ws) => [
      {kind: 'label', text: 'Variablen gelten nur für einen Durchlauf.'},
      {kind: 'label', text: 'Dauerhaft speichern: „setze Helfer“ unter Geräte steuern.'},
      ...Blockly.Variables.flyoutCategory(ws),
    ]);
    this.#ws.registerToolboxCategoryCallback(FUNCTIONS, (ws) => [
      {kind: 'label', text: 'Schritte einmal zusammenstecken und mehrfach benutzen.'},
      // Rückgabewerte gibt es nicht: In HA-Vorlagen lassen sich keine Schritte ausführen
      ...Blockly.Procedures.flyoutCategory(ws).filter((i) => i.kind !== 'block' || ['procedures_defnoreturn', 'procedures_callnoreturn'].includes(i.type)),
    ]);
    try {
      Blockly.serialization.workspaces.load(migrate(p.workspace), this.#ws);
    } catch (e) {
      // Nicht weitermachen: Speichern würde sonst die gespeicherten Blöcke überschreiben
      this.#toast(`Die Blöcke lassen sich nicht laden: ${errorText(e)}`, true);
      this.#dirty = false;
      this.#showList();
      return;
    }
    this.#ws.clearUndo();
    // Zustand nach dem Laden merken, damit nur echte Änderungen zählen
    let last = canon(Blockly.serialization.workspaces.save(this.#ws));
    this.#ws.addChangeListener((ev) => {
      if (ev.isUiEvent || !this.#ws || this.#ws.isDragging()) return;
      const now = canon(Blockly.serialization.workspaces.save(this.#ws));
      if (now === last) return;
      last = now;
      this.#changed();
    });
    this.#renderSide();
    this.#renderStatus();
  }

  #changed() {
    this.#dirty = true;
    const p = this.#project;
    try {
      localStorage.setItem(DRAFT + p.id, JSON.stringify({name: p.name, workspace: Blockly.serialization.workspaces.save(this.#ws)}));
    } catch { /* Speicher voll oder gesperrt: nur die Sicherung fehlt */ }
    this.#renderSide();
    this.#renderStatus();
  }

  #renderStatus() {
    const s = this.querySelector('.be-status');
    if (s) s.textContent = this.#dirty ? 'Nicht gespeichert' : this.#status({id: this.#project.id, published: !!this.#project.config});
  }

  #renderSide() {
    const generated = generate(this.#ws, this.#project.name);
    const {config, problems} = generated;
    // Ihr Text folgt dem gewählten Auslöser
    for (const b of this.#ws.getBlocksByType('ha_c_trigger')) b.getField('TRIGGER').forceRerender();
    this.#checks = generated.checks;
    for (const n of this.querySelectorAll('.be-ran,.be-true,.be-false')) n.classList.remove('be-ran', 'be-true', 'be-false');
    const tab = (id, label) => el('button', {textContent: label, className: this.#tab === id ? 'on' : '', onclick: () => {
      this.#tab = id;
      this.#renderSide();
      if (id === 'trace') this.#loadTrace();
      if (id === 'now') this.#loadNow();
    }});
    const shown = config && Object.fromEntries(Object.entries(config).filter(([k, v]) => k !== 'conditions' || v.length));
    this.querySelector('.be-side').replaceChildren(
      el('div', {className: 'be-tabs'}, tab('yaml', 'YAML'), tab('problems', `Probleme (${problems.length})`), tab('trace', 'Ablauf'), tab('now', 'Jetzt'),
        this.classList.contains('be-small') ? icon(mdiClose, 'Schließen', () => {
          this.querySelector('.be-side').hidden = true;
        }) : null),
      this.#tab === 'trace' ? this.#traceView(generated) : this.#tab === 'now' ? this.#nowView(generated) : this.#tab === 'yaml' ? el('pre', {textContent: shown ? toYaml(shown) : ''}) :
        el('div', {className: 'be-problems'}, ...(problems.length ? problems.map((p) => el('button', {
          textContent: `${p.level === 'error' ? '⛔' : '⚠️'} ${p.text}`,
          onclick: () => this.#focus(p.id),
        })) : [el('p', {textContent: 'Alles in Ordnung.'})])));
  }

  #focus(id) {
    const b = this.#ws.getBlockById(id);
    if (!b) return;
    this.#ws.centerOnBlock(id);
    Blockly.common.setSelected(b);
  }

  // ---------- Testlauf und Ablauf ----------

  async #test() {
    const p = this.#project;
    if (this.#dirty || !p.config) {
      if (!await confirmDialog('Vor dem Test speichern?', 'Getestet wird die gespeicherte Fassung. Der Test schaltet deine echten Geräte.', 'Speichern und testen')) return;
      if (!await this.#save()) return;
    }
    // Nach dem ersten Speichern braucht HA einen Moment, bis die Automation da ist
    for (let i = 0; i < 20 && !this.#entity(p.id); i++) await new Promise((r) => setTimeout(r, 250));
    const entity = this.#entity(p.id);
    if (!entity) return this.#toast('Home Assistant hat die gespeicherte Fassung nicht geladen.', true);
    if (this.#project !== p) return;
    this.#tab = 'trace';
    this.querySelector('.be-side').hidden = false;
    Blockly.svgResize(this.#ws);
    this.#renderSide();
    try {
      // Kehrt erst zurück, wenn alles durchgelaufen ist; deshalb nicht darauf warten
      (scriptOf(p.id) === null ? this.#hass.callService('automation', 'trigger', {entity_id: entity.entity_id, skip_condition: true}) :
        this.#hass.callService('script', 'turn_on', {entity_id: entity.entity_id}))
        .catch((e) => this.#toast(`Fehler im Testlauf: ${errorText(e)}`, true));
      setTimeout(() => this.#project === p && this.#loadTrace(), 500);
    } catch (e) {
      this.#toast(errorText(e), true);
    }
  }

  /** Bedingungen von HA prüfen lassen, höchstens einmal je Sekunde. */
  #loadNow() {
    if (this.#nowTimer) return;
    this.#nowTimer = setTimeout(async () => {
      const list = this.#checks.filter((c) => !this.#depends(c.id)).slice(0, 40);
      const now = new Map(await Promise.all(list.map(async (c) => [canon(c.config),
        await this.#hass.callWS({type: 'test_condition', condition: c.config}).then((r) => r.result === true, () => null)])));
      this.#nowTimer = 0;
      if (this.#tab !== 'now' || !this.#ws || this.#ws.isDragging()) return;
      this.#now = now;
      this.#renderSide();
    }, this.#now.size ? 1000 : 0);
  }

  /** Variablen und Auslöser gibt es nur während eines Durchlaufs. */
  #depends(id) {
    return this.#ws?.getBlockById(id)?.getDescendants(false).some((b) => ['variables_get', 'ha_c_trigger', 'ha_v_trigger', 'ha_v_field'].includes(b.type));
  }

  #nowView({checks}) {
    const rows = checks.filter((c, i) => checks.findIndex((x) => x.id === c.id) === i).map((c) => {
      const block = this.#ws.getBlockById(c.id);
      const depends = this.#depends(c.id);
      const result = depends ? null : this.#now.get(canon(c.config));
      if (typeof result === 'boolean') block.getSvgRoot().classList.add(result ? 'be-true' : 'be-false');
      return el('button', {onclick: () => this.#focus(c.id)}, `${result === true ? '✅' : result === false ? '❌' : '➖'} ${label(block)}`,
        el('small', {textContent: result === true ? 'trifft gerade zu' : result === false ? 'trifft gerade nicht zu' : depends ? 'steht erst fest, wenn es läuft' : result === null ? 'lässt sich gerade nicht prüfen' : 'wird geprüft …'}));
    });
    const used = new Set(this.#ws.getAllBlocks(false).flatMap((b) => (b.getFieldValue('ENTITY') || '').split(',')).filter((id) => this.#hass.states[id]));
    const devices = [...used].map((id) => {
      const s = this.#hass.states[id];
      const unit = s.attributes.unit_of_measurement;
      return el('p', {}, nameOf(id), el('small', {textContent: unit ? `${s.state} ${unit}` : stateLabel(id, s.state)}));
    });
    return el('div', {className: 'be-problems'},
      el('h3', {textContent: 'Bedingungen'}), ...(rows.length ? rows : [el('p', {textContent: 'Hier gibt es keine Bedingungen.'})]),
      el('h3', {textContent: 'Geräte'}), ...(devices.length ? devices : [el('p', {textContent: 'Noch kein Gerät ausgewählt.'})]));
  }

  async #loadTrace() {
    clearTimeout(this.#timer);
    const p = this.#project;
    if (!p) return;
    try {
      const script = scriptOf(p.id);
      const at = script === null ? {domain: 'automation', item_id: p.id} : {domain: 'script', item_id: script};
      const runs = await this.#hass.callWS({type: 'trace/list', ...at});
      const last = runs.sort((a, b) => a.timestamp.start < b.timestamp.start ? 1 : -1)[0];
      const trace = last ? await this.#hass.callWS({type: 'trace/get', ...at, run_id: last.run_id}) : false;
      if (this.#project !== p) return;
      this.#trace = trace;
    } catch (e) {
      if (this.#project === p) this.#toast(`Ablauf lässt sich nicht laden: ${errorText(e)}`, true);
      return;
    }
    if (this.#tab !== 'trace') return;
    this.#renderSide();
    if (this.#trace?.state === 'running') this.#timer = setTimeout(() => this.#loadTrace(), 2000);
  }

  #traceView({config, paths, vars}) {
    const t = this.#trace;
    if (!t) return el('div', {className: 'be-problems'}, el('p', {textContent: t === null ? 'Wird geladen …' : 'Noch kein Ablauf aufgezeichnet. Mit ▶ oben startest du einen Testlauf.'}));
    const time = (s) => new Date(s).toLocaleTimeString('de-DE');
    const same = config && core(config) === core(t.config);
    const steps = Object.values(t.trace).flat().filter((s) => paths.has(s.path) || s.error)
      .sort((a, b) => a.timestamp < b.timestamp ? -1 : a.timestamp > b.timestamp ? 1 : 0);
    const state = t.state === 'running' ? 'running' : t.script_execution;
    const rows = steps.slice(-200).map((s) => {
      const id = same ? paths.get(s.path) : null;
      const block = id && this.#ws.getBlockById(id);
      block?.getSvgRoot().classList.add('be-ran');
      const result = s.result?.result;
      const values = (['variables_set', 'math_change'].includes(block?.type) ? Object.entries(s.changed_variables || {}) : []).filter(([k]) => k in vars).map(([k, v]) => `${vars[k]} = ${typeof v === 'object' ? JSON.stringify(v) : v}`).join(', ');
      const mark = s.error ? '⛔' : s.result?.enabled === false ? '⏸️' : result === true ? '✅' : result === false ? '❌' : '▸';
      return el('button', {onclick: () => id && this.#focus(id)},
        `${mark} ${block ? label(block) : s.path}`,
        el('small', {textContent: [time(s.timestamp), values, s.error].filter(Boolean).join(' · ')}));
    });
    return el('div', {className: 'be-problems'},
      el('p', {textContent: `${new Date(t.timestamp.start).toLocaleString('de-DE')}: ${RESULT[state] || state || 'beendet'}`}),
      t.error ? el('p', {className: 'be-error', textContent: t.error}) : null,
      same ? null : el('p', {textContent: '⚠️ Dieser Ablauf gehört zu einem anderen Stand der Blöcke. Deshalb ist nichts markiert.'}),
      steps.length > 200 ? el('p', {textContent: 'Es werden die letzten 200 Schritte gezeigt.'}) : null,
      ...rows);
  }

  /** Speichert und liefert true, wenn die Automation veröffentlicht wurde. */
  async #save() {
    const p = this.#project;
    const button = this.querySelector('.be-save');
    if (!p.name.trim()) {
      this.#toast('Bitte gib einen Namen ein.', true);
      return false;
    }
    Blockly.hideChaff();
    button.disabled = true;
    try {
      const name = p.name.trim();
      const workspace = Blockly.serialization.workspaces.save(this.#ws);
      const {config, problems} = generate(this.#ws, name);
      const errors = problems.filter((x) => x.level === 'error').length;
      let saved = p.config;
      if (!errors) {
        const url = configUrl(p.id);
        const current = await this.#read(url);
        if (current && p.config && canon(current) !== canon(p.config) &&
          !await confirmDialog('Automation wurde woanders geändert', 'Sie wurde außerhalb von Steckwerk bearbeitet. Beim Speichern gehen diese Änderungen verloren.', 'Überschreiben')) return false;
        await this.#hass.callApi('POST', url, config);
        saved = await this.#read(url);
      }
      await this.#ws_('save', {project_id: p.id, name, workspace, config: saved});
      p.config = saved;
      // Wurde während des Speicherns weitergearbeitet, bleibt der Stand "nicht gespeichert"
      if (this.#project === p && p.name.trim() === name && canon(Blockly.serialization.workspaces.save(this.#ws)) === canon(workspace)) {
        this.#dirty = false;
        localStorage.removeItem(DRAFT + p.id);
        this.#renderStatus();
      }
      if (errors) {
        this.#tab = 'problems';
        if (this.#project === p) this.#renderSide();
        this.#toast(`Nur als Entwurf gespeichert: ${errors === 1 ? 'ein Problem ist' : `${errors} Probleme sind`} noch offen.${saved ? ' Die bisherige Version läuft weiter.' : ''}`, true);
      } else {
        this.#toast('Gespeichert.');
        setTimeout(() => {
          if (!this.#entity(p.id)) this.#toast(`Gespeichert, aber Home Assistant hat sie nicht geladen. Steht „${scriptOf(p.id) === null ? 'automation: !include automations.yaml' : 'script: !include scripts.yaml'}“ in der configuration.yaml?`, true);
        }, 5000);
      }
      return !errors;
    } catch (e) {
      this.#toast(`Speichern fehlgeschlagen: ${errorText(e)}`, true);
      return false;
    } finally {
      button.disabled = false;
    }
  }

  async #read(url) {
    try {
      return await this.#hass.callApi('GET', url);
    } catch (e) {
      if (e?.status_code === 404) return null;
      throw e;
    }
  }

  async #back() {
    if (this.#dirty) {
      if (!await confirmDialog('Ohne Speichern verlassen?', 'Deine letzten Änderungen gehen verloren.', 'Verlassen', 'Weiter bearbeiten')) return;
      localStorage.removeItem(DRAFT + this.#project.id);
    }
    await this.#showList();
  }

  #closeEditor() {
    clearTimeout(this.#timer);
    this.#trace = null;
    this.#traceKey = '';
    clearTimeout(this.#nowTimer);
    this.#nowTimer = 0;
    this.#now = new Map();
    if (['trace', 'now'].includes(this.#tab)) this.#tab = 'yaml';
    this.#ws?.dispose();
    this.#ws = null;
    this.#project = null;
  }
}

if (!customElements.get('steckwerk-panel')) customElements.define('steckwerk-panel', SteckwerkPanel);
