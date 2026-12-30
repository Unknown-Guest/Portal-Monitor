const $ = (s) => document.querySelector(s);
const call = (name, ...args) => window.monitor.call(name, ...args);
// Text is always added as text, never as HTML.
function el(tag, props = {}, ...kids) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.flat().filter((k) => k !== null && k !== false && k !== undefined));
  return node;
}
// Line icons drawn the same way everywhere (no emoji).
const PATHS = {
  processes: 'M4 6h16M4 12h16M4 18h10', startup: 'M13 2L4 14h7l-1 8 9-12h-7z', monitor: 'M3 12h4l3-8 4 16 3-8h4',
  history: 'M3 12a9 9 0 1 0 3-6.7M3 4v4h4M12 7v5l3 3',
  settings: 'M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2',
  folder: 'M3 6h6l2 3h10v10H3z', open: 'M9 6l6 6-6 6', shut: 'M6 9l6 6 6-6', pause: 'M7 5v14M17 5v14', play: 'M6 4l13 8-13 8z',
  pin: 'M12 21v-6M7 3h10l-2 6 3 6H6l3-6z', test: 'M9 3h6M10 3v6l-5 10a1.5 1.5 0 0 0 1.4 2h11.2a1.5 1.5 0 0 0 1.4-2L14 9V3M7.5 15h9', app: 'M4 4h16v16H4zM4 9h16',
};
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `ic ic-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', PATHS[name] || '');
  svg.append(path);
  return svg;
}
const toast = (message) => {
  const t = $('#toast');
  t.textContent = message;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => { t.hidden = true; }, 4000);
};
const act = async (...args) => { try { return await call(...args); } catch (e) { toast(e.message); } };
const button = (text, onclick, className = '', name = '') => el('button', { type: 'button', className, onclick }, name ? icon(name) : null, text);
const iconButton = (label, name, onclick, className = '') => {
  const b = button('', onclick, className, name);
  b.title = label;
  b.setAttribute('aria-label', label);
  return b;
};
const toggle = (checked, onchange, label) => {
  const input = el('input', { type: 'checkbox', checked, onchange: () => onchange(input.checked) });
  input.setAttribute('aria-label', label);
  return el('span', { className: 'toggle-switch' }, input, el('span', { className: 'toggle-slider' }));
};
function logo(file) {
  const box = el('span', { className: 'logo' });
  if (!file) { box.append(icon('app')); return box; }
  const img = el('img', { alt: '' });
  img.onerror = () => img.replaceWith(icon('app'));
  img.src = `appicon://i/${encodeURIComponent(file)}`;
  box.append(img);
  return box;
}
function ask(title, detail, yes, then, other) {
  const close = () => { $('#modal').hidden = true; };
  $('#modal').replaceChildren(el('div', { className: 'box' }, el('h2', {}, title), detail ? el('p', { className: 'detail' }, detail) : null,
    el('div', { className: 'row' }, button('Cancel', close), other ? button(other[0], () => { close(); other[1](); }, 'primary') : null, button(yes, () => { close(); then(); }, 'danger'))));
  $('#modal').hidden = false;
}
