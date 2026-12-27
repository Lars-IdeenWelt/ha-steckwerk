/** Kleine Helfer für Dialoge. Texte gehen immer über textContent, nie als HTML. */
export function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}

function open(content, resolve) {
  const dlg = el('dialog', {className: 'be-dialog'}, ...content);
  dlg.addEventListener('close', () => {
    dlg.remove();
    resolve(dlg.result ?? null);
  });
  dlg.addEventListener('click', (e) => e.target === dlg && dlg.close());
  // Tasten nicht an die Arbeitsfläche weitergeben (Entf würde Blöcke löschen)
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  dlg.finish = (r) => {
    dlg.result = r;
    dlg.close();
  };
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

export const confirmDialog = (title, text, yes, no = 'Abbrechen') => new Promise((resolve) => {
  const dlg = open([
    el('h2', {textContent: title}),
    el('p', {textContent: text}),
    el('div', {className: 'be-buttons'},
      el('button', {textContent: no, onclick: () => dlg.finish(false)}),
      el('button', {textContent: yes, className: 'primary', onclick: () => dlg.finish(true)})),
  ], (r) => resolve(r === true));
});

export const promptDialog = (title, value, yes = 'OK') => new Promise((resolve) => {
  const input = el('input', {type: 'text', value, maxLength: 60, onkeydown: (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    dlg.finish(input.value);
  }});
  const dlg = open([
    el('h2', {textContent: title}),
    input,
    el('div', {className: 'be-buttons'},
      el('button', {textContent: 'Abbrechen', onclick: () => dlg.close()}),
      el('button', {textContent: yes, className: 'primary', onclick: () => dlg.finish(input.value)})),
  ], resolve);
  input.select();
});

/** Mehrzeiliger Text. check liefert eine Fehlermeldung oder nichts. */
export const textDialog = (title, hint, value, check) => new Promise((resolve) => {
  const error = el('p', {className: 'be-error', role: 'alert'});
  const area = el('textarea', {value, rows: 12, spellcheck: false, 'aria-label': title});
  const dlg = open([
    el('h2', {textContent: title}),
    el('p', {textContent: hint}),
    area,
    error,
    el('div', {className: 'be-buttons'},
      el('button', {textContent: 'Abbrechen', onclick: () => dlg.close()}),
      el('button', {textContent: 'Übernehmen', className: 'primary', onclick: () => {
        error.textContent = check(area.value) || '';
        if (!error.textContent) dlg.finish(area.value);
      }})),
  ], resolve);
  area.focus();
});

/** Auswahl aus wenigen Möglichkeiten; items: {label, sub, value}. */
export const menu = (title, items) => new Promise((resolve) => {
  const dlg = open([
    el('h2', {textContent: title}),
    ...items.map((i) => el('button', {className: 'be-row', onclick: () => dlg.finish(i.value)},
      el('span', {className: 'be-main'}, el('span', {textContent: i.label}), i.sub ? el('small', {textContent: i.sub}) : null))),
    el('div', {className: 'be-buttons'}, el('button', {textContent: 'Abbrechen', onclick: () => dlg.close()})),
  ], resolve);
});

const MAX = 100;

/** Mit multi lassen sich über die Kästchen mehrere Einträge wählen; Ergebnis mit Komma getrennt. */
export const pick = ({title, items, custom, value, multi, all = 'Alle Bereiche'}) => new Promise((resolve) => {
  let group = null;
  const chosen = new Set(multi && value.includes(',') ? value.split(',') : []);
  items.sort((a, b) => !!b.first - !!a.first || a.label.localeCompare(b.label, 'de'));
  const groups = [...new Set(items.map((i) => i.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de'));
  const list = el('div', {className: 'be-list'});
  const chips = el('div', {className: 'be-chips'});
  const search = el('input', {type: 'search', placeholder: 'Suchen …', autocomplete: 'off', oninput: () => render(), onkeydown: (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      list.querySelector('.be-row')?.click();
    }
  }});

  const toggle = (v) => {
    if (!chosen.delete(v)) chosen.add(v);
    render();
  };
  const row = (i) => multi ? el('div', {className: 'be-multi'},
    el('button', {className: 'be-check', textContent: chosen.has(i.value) ? '☑' : '☐', role: 'checkbox', 'aria-checked': String(chosen.has(i.value)), 'aria-label': `${i.label} dazunehmen`, onclick: () => toggle(i.value)}),
    main(i, () => chosen.size ? toggle(i.value) : dlg.finish(i.value))) : main(i, () => dlg.finish(i.value));
  const main = (i, onclick) => el('button', {className: i.value === value ? 'be-row on' : 'be-row', onclick},
    el('span', {className: 'be-main'}, el('span', {textContent: i.label}), i.sub ? el('small', {textContent: i.sub}) : null),
    i.right ? el('span', {className: 'be-right', textContent: i.right}) : null);

  function render() {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = items.filter((i) => (!group || i.group === group) &&
      words.every((w) => `${i.label} ${i.sub || ''} ${i.group || ''}`.toLowerCase().includes(w)));
    list.replaceChildren(...hits.slice(0, MAX).map(row));
    const own = search.value.trim();
    if (custom && own && !items.some((i) => i.value === own)) list.append(row({value: own, label: `Eigener Wert: ${own}`}));
    if (!list.children.length) list.append(el('p', {textContent: 'Nichts gefunden.'}));
    if (hits.length > MAX) list.append(el('p', {textContent: `${hits.length - MAX} weitere – bitte Suche eingrenzen.`}));
    footer.hidden = !chosen.size;
    apply.textContent = `${chosen.size} übernehmen`;
    chips.replaceChildren(...(groups.length ? [null, ...groups] : []).map((g) => el('button', {
      textContent: g || all, className: g === group ? 'on' : '',
      onclick: () => {
        group = g;
        render();
      },
    })));
  }

  const apply = el('button', {className: 'primary', onclick: () => dlg.finish([...chosen].join(','))});
  const footer = el('div', {className: 'be-buttons'}, apply);
  const dlg = open([el('h2', {textContent: title}), search, chips, list, footer], resolve);
  render();
  search.focus();
});
