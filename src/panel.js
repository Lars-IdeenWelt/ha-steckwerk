import * as Blockly from 'blockly/core';
import * as libraryBlocks from 'blockly/blocks';
import * as De from 'blockly/msg/de';
import {mdiArrowLeft, mdiCodeBraces, mdiDelete, mdiMenu, mdiPlay, mdiToggleSwitch, mdiToggleSwitchOffOutline} from '@mdi/js';
import css from './style.css';
import {defineBlocks, emptyWorkspace, makeTheme, migrate, toolbox, VARIABLES} from './blocks.js';
import {confirmDialog, el, promptDialog} from './dialogs.js';
import {ctx} from './fields.js';
import {generate, toYaml} from './generator.js';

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
/** Vergleich unabhängig von der Schlüsselreihenfolge. */
const canon = (v) => JSON.stringify(v, (_, x) => x && typeof x === 'object' && !Array.isArray(x) ?
  Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : 1)) : x);
const errorText = (e) => e?.body?.message || e?.message || e?.error || String(e);

const RESULT = {
  finished: 'vollständig durchgelaufen', running: 'läuft gerade', error: 'mit Fehler abgebrochen', aborted: 'vorzeitig beendet',
  cancelled: 'abgebrochen, zum Beispiel durch einen Neustart', failed_single: 'nicht gestartet, weil noch ein Durchlauf lief', failed_max_runs: 'nicht gestartet, weil zu viele Durchläufe liefen',
};
/** Blocktext ohne Auswahlpfeile und ohne die unsichtbaren Richtungszeichen, die "<" umdrehen. */
const label = (block) => {
  const text = block.toString().replace(/ ▾|[\u200e\u200f]/g, '');
  return text.length > 60 ? `${text.slice(0, 60)}…` : text;
};
/** Nur das, was den Ablauf bestimmt. */
const core = (c) => canon({triggers: c.triggers, actions: c.actions, mode: c.mode});

class SteckwerkPanel extends HTMLElement {
  #hass;
  #narrow = false;
  #ready = false;
  #projects = [];
  #project = null; // geöffnetes Projekt {id, name, workspace, config, isNew}
  #ws = null;
  #dark = null;
  #listKey = '';
  #dirty = false;
  #tab = 'yaml';
  #trace = null; // letzter Ablauf, wie HA ihn liefert; false = keiner vorhanden
  #traceKey = '';
  #timer = 0;

  set hass(hass) {
    this.#hass = ctx.hass = hass;
    this.#applyTheme();
    if (this.#ready) this.#onStates();
    else if (this.isConnected) this.#start();
  }

  set narrow(v) {
    if (v === this.#narrow) return;
    this.#narrow = v;
    if (this.#ready && !this.#project) this.#renderList();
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
    return Object.values(this.#hass.states).find((s) => s.entity_id.startsWith('automation.') && s.attributes.id === id);
  }

  #status(p) {
    if (!p.published) return 'Entwurf – läuft noch nicht';
    const s = this.#entity(p.id)?.state;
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
    const rows = [...this.#projects].sort((a, b) => a.name.localeCompare(b.name, 'de')).map((p) => {
      const s = p.published && this.#entity(p.id);
      const on = s?.state === 'on';
      return el('div', {className: 'be-project'},
        el('button', {className: 'open', onclick: () => this.#open(p.id)}, p.name, el('small', {textContent: this.#status(p)})),
        s ? icon(on ? mdiToggleSwitch : mdiToggleSwitchOffOutline, `${p.name} ${on ? 'ausschalten' : 'einschalten'}`, () => this.#toggle(s, on)) : null,
        icon(mdiDelete, `${p.name} löschen`, () => this.#delete(p)));
    });
    this.replaceChildren(
      el('div', {className: 'be-head'},
        this.#narrow ? icon(mdiMenu, 'Menü', () => this.dispatchEvent(new Event('hass-toggle-menu', {bubbles: true, composed: true}))) : null,
        el('h1', {textContent: 'Steckwerk'}),
        el('button', {className: 'be-btn primary', textContent: 'Neue Automation', onclick: () => this.#new()})),
      el('div', {className: 'be-projects'}, ...(rows.length ? rows :
        [el('div', {className: 'be-empty', textContent: 'Noch keine Automation. Lege oben rechts die erste an.'})])));
  }

  async #toggle(entity, on) {
    try {
      await this.#hass.callService('automation', on ? 'turn_off' : 'turn_on', {entity_id: entity.entity_id});
    } catch (e) {
      this.#toast(errorText(e), true);
    }
  }

  async #delete(p) {
    if (!await confirmDialog(`„${p.name}“ löschen?`, 'Die Blöcke und die zugehörige Automation in Home Assistant werden endgültig gelöscht.', 'Löschen')) return;
    try {
      if (this.#entity(p.id)) await this.#hass.callApi('DELETE', `config/automation/config/${p.id}`);
      await this.#ws_('delete', {project_id: p.id});
      localStorage.removeItem(DRAFT + p.id);
    } catch (e) {
      this.#toast(`Löschen fehlgeschlagen: ${errorText(e)}`, true);
    }
    await this.#showList();
  }

  // ---------- Editor ----------

  #new() {
    this.#edit({id: String(Date.now()), name: 'Neue Automation', workspace: emptyWorkspace(), config: null});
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
    this.#edit(p, !!draft);
  }

  #edit(p, dirty = false) {
    this.#project = p;
    this.#dirty = dirty;
    const host = el('div', {className: 'be-ws'});
    const side = el('div', {className: 'be-side', hidden: this.#narrow || window.innerWidth <= 800});
    const name = el('input', {className: 'be-name', value: p.name, 'aria-label': 'Name der Automation', maxLength: 200, oninput: () => {
      p.name = name.value;
      this.#changed();
    }});
    this.replaceChildren(
      el('div', {className: 'be-head'},
        icon(mdiArrowLeft, 'Zurück', () => this.#back()),
        name,
        el('span', {className: 'be-status'}),
        icon(mdiPlay, 'Testlauf: „dann“ sofort ausführen', () => this.#test()),
        icon(mdiCodeBraces, 'YAML, Probleme und Ablauf ein-/ausblenden', () => {
          side.hidden = !side.hidden;
          Blockly.svgResize(this.#ws);
        }),
        el('button', {className: 'be-btn primary be-save', textContent: 'Speichern', onclick: () => this.#save()})),
      el('div', {className: 'be-body'}, host, side));

    this.#ws = Blockly.inject(host, {
      toolbox, theme: makeTheme(this.#dark), renderer: 'thrasos', media: MEDIA, trashcan: true, sounds: false,
      grid: {spacing: 24, length: 2, colour: '#8884'},
      zoom: {controls: true, wheel: true, startScale: 1, minScale: 0.4, maxScale: 2},
      move: {scrollbars: true, drag: true, wheel: false},
    });
    this.#ws.registerToolboxCategoryCallback(VARIABLES, (ws) => [
      {kind: 'label', text: 'Variablen gelten nur für einen Durchlauf.'},
      {kind: 'label', text: 'Dauerhaft speichern: „setze Helfer“ unter Geräte steuern.'},
      ...Blockly.Variables.flyoutCategory(ws),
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
    for (const n of this.querySelectorAll('.be-ran')) n.classList.remove('be-ran');
    const tab = (id, label) => el('button', {textContent: label, className: this.#tab === id ? 'on' : '', onclick: () => {
      this.#tab = id;
      this.#renderSide();
      if (id === 'trace') this.#loadTrace();
    }});
    const shown = config && Object.fromEntries(Object.entries(config).filter(([k]) => k !== 'conditions'));
    this.querySelector('.be-side').replaceChildren(
      el('div', {className: 'be-tabs'}, tab('yaml', 'YAML'), tab('problems', `Probleme (${problems.length})`), tab('trace', 'Ablauf')),
      this.#tab === 'trace' ? this.#traceView(generated) : this.#tab === 'yaml' ? el('pre', {textContent: shown ? toYaml(shown) : ''}) :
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
      if (!await confirmDialog('Vor dem Test speichern?', 'Getestet wird die gespeicherte Automation. Der Test schaltet deine echten Geräte.', 'Speichern und testen')) return;
      if (!await this.#save()) return;
    }
    // Nach dem ersten Speichern braucht HA einen Moment, bis die Automation da ist
    for (let i = 0; i < 20 && !this.#entity(p.id); i++) await new Promise((r) => setTimeout(r, 250));
    const entity = this.#entity(p.id);
    if (!entity) return this.#toast('Home Assistant hat die Automation nicht geladen.', true);
    if (this.#project !== p) return;
    this.#tab = 'trace';
    this.querySelector('.be-side').hidden = false;
    Blockly.svgResize(this.#ws);
    this.#renderSide();
    try {
      // Kehrt erst zurück, wenn alles durchgelaufen ist; deshalb nicht darauf warten
      this.#hass.callService('automation', 'trigger', {entity_id: entity.entity_id, skip_condition: true})
        .catch((e) => this.#toast(`Fehler im Testlauf: ${errorText(e)}`, true));
      setTimeout(() => this.#project === p && this.#loadTrace(), 500);
    } catch (e) {
      this.#toast(errorText(e), true);
    }
  }

  async #loadTrace() {
    clearTimeout(this.#timer);
    const p = this.#project;
    if (!p) return;
    try {
      const at = {domain: 'automation', item_id: p.id};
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
      const mark = s.error ? '⛔' : result === true ? '✅' : result === false ? '❌' : '▸';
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
      this.#toast('Bitte gib der Automation einen Namen.', true);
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
        const url = `config/automation/config/${p.id}`;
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
          if (!this.#entity(p.id)) this.#toast('Gespeichert, aber Home Assistant hat die Automation nicht geladen. Steht „automation: !include automations.yaml“ in der configuration.yaml?', true);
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
    if (this.#tab === 'trace') this.#tab = 'yaml';
    this.#ws?.dispose();
    this.#ws = null;
    this.#project = null;
  }
}

if (!customElements.get('steckwerk-panel')) customElements.define('steckwerk-panel', SteckwerkPanel);
