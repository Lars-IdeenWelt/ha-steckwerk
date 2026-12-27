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

const MAX = 100;

export const pick = ({title, items, custom, value}) => new Promise((resolve) => {
  let group = null;
  items.sort((a, b) => a.label.localeCompare(b.label, 'de'));
  const groups = [...new Set(items.map((i) => i.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'de'));
  const list = el('div', {className: 'be-list'});
  const chips = el('div', {className: 'be-chips'});
  const search = el('input', {type: 'search', placeholder: 'Suchen …', autocomplete: 'off', oninput: () => render(), onkeydown: (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      list.querySelector('button')?.click();
    }
  }});

  const row = (i) => el('button', {className: i.value === value ? 'be-row on' : 'be-row', onclick: () => dlg.finish(i.value)},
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
    chips.replaceChildren(...(groups.length ? [null, ...groups] : []).map((g) => el('button', {
      textContent: g || 'Alle Bereiche', className: g === group ? 'on' : '',
      onclick: () => {
        group = g;
        render();
      },
    })));
  }

  const dlg = open([el('h2', {textContent: title}), search, chips, list], resolve);
  render();
  search.focus();
});
