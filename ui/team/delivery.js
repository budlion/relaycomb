import { Lexer } from './marked.esm.js';

function plain(tokens) {
  return tokens
    .map((token) => {
      const children = token.items || token.tokens;
      return children ? plain(children) : token.text || '';
    })
    .join('');
}

export function deliveryPreview(text) {
  const source = (text || '').trim();
  // Keep collapsed previews inexpensive, including deliveries with very long lines.
  const line = source.slice(0, 512).split(/[\r\n]/, 1)[0];
  let preview = line;
  try {
    preview = plain(Lexer.lex(line)).trim();
  } catch {
    // The caller escapes the excerpt, including this plain-text fallback.
  }
  const chars = Array.from(preview.replace(/\s+/g, ' '));
  if (!chars.length) return '交付记录';
  return chars.slice(0, 64).join('') + (chars.length > 64 || source.length > line.length ? '…' : '');
}

function add(parent, tag) {
  const node = document.createElement(tag);
  parent.append(node);
  return node;
}

function table(parent, token) {
  const scroll = add(parent, 'div');
  scroll.className = 'delivery-table';
  const grid = add(scroll, 'table');
  function row(section, cells, tag) {
    const tr = add(section, 'tr');
    for (const cell of cells) render(add(tr, tag), cell.tokens);
  }
  row(add(grid, 'thead'), token.header, 'th');
  const body = add(grid, 'tbody');
  for (const cells of token.rows) row(body, cells, 'td');
}

function renderImage(parent, token) {
  const alt = token.text || '图片';
  const src = token.href;
  if (src.length > 2_800_000 || !/^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+={0,2}$/i.test(src)) {
    parent.append(alt);
    return;
  }
  const image = add(parent, 'img');
  image.alt = alt;
  image.decoding = 'async';
  image.addEventListener('error', () => image.replaceWith(alt), { once: true });
  image.src = src;
}

const svgNS = 'http://www.w3.org/2000/svg';
const shapes = new Set(['path', 'rect', 'circle', 'ellipse', 'line', 'polygon', 'polyline', 'g', 'text', 'tspan']);

function staticAttribute(name, value) {
  if (name === 'viewBox') {
    const box = value.split(/[\s,]+/).map(Number);
    return box.length === 4 && box.every((n) => Math.abs(n) <= 8192) && box[2] >= 1 && box[3] >= 1;
  }
  if (/^(width|height|r|rx|ry|font-size|stroke-width)$/.test(name)) {
    return /^\d+(?:\.\d+)?(?:px|%)?$/.test(value) && parseFloat(value) <= 4096;
  }
  if (/^(x|y|x1|x2|y1|y2|cx|cy|dx|dy|opacity|fill-opacity|stroke-opacity)$/.test(name)) {
    return /^-?(?:\d+\.?\d*|\.\d+)%?$/.test(value) && Math.abs(parseFloat(value)) <= 8192;
  }
  if (/^(fill|stroke|color)$/.test(name)) {
    return /^(?:#[a-f0-9]{3,8}|[a-z]+|rgba?\([\d.,%\s]+\))$/i.test(value);
  }
  if (/^(text-anchor|font-weight|stroke-linecap|stroke-linejoin|fill-rule)$/.test(name)) {
    return /^[a-z0-9-]+$/i.test(value);
  }
  if (name === 'd') return /^[MmZzLlHhVvCcSsQqTtAaEe\d.,+\s-]+$/.test(value);
  if (name === 'points') return /^[\d.,+\s-]+$/.test(value);
  return false;
}

// Parse inert XML, then rebuild only static geometry. Never attach any parsed nodes.
function staticSVG(source) {
  if (source.length > 128_000 || /<!DOCTYPE|<!ENTITY|<\?/i.test(source)) return null;
  const root = new DOMParser().parseFromString(source, 'application/xml').documentElement;
  if (root.nodeName !== 'svg') return null;
  let count = 0;
  function copy(element, depth) {
    if (++count > 512 || depth > 16 || (depth && !shapes.has(element.nodeName))) return null;
    if (element.namespaceURI && element.namespaceURI !== svgNS) return null;
    const node = document.createElementNS(svgNS, element.nodeName);
    for (const attr of element.attributes) {
      if (!depth && attr.name === 'xmlns' && attr.value === svgNS) continue;
      const value = attr.value.trim();
      if (!staticAttribute(attr.name, value)) return null;
      node.setAttribute(attr.name, value);
    }
    for (const child of element.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) node.append(child.data);
      else if (child.nodeType === Node.ELEMENT_NODE) {
        const shape = copy(child, depth + 1);
        if (!shape) return null;
        node.append(shape);
      } else if (child.nodeType !== Node.COMMENT_NODE) return null;
    }
    return node;
  }
  return copy(root, 0);
}

// Links and raw HTML remain text. Only embedded raster images and static SVG can render.
function render(parent, tokens) {
  for (const token of tokens) {
    switch (token.type) {
      case 'space':
      case 'def':
        break;
      case 'heading':
        render(add(parent, 'h' + token.depth), token.tokens);
        break;
      case 'paragraph':
        render(add(parent, 'p'), token.tokens);
        break;
      case 'blockquote':
      case 'strong':
      case 'em':
      case 'del':
        render(add(parent, token.type), token.tokens);
        break;
      case 'br':
      case 'hr':
        add(parent, token.type);
        break;
      case 'list': {
        const list = add(parent, token.ordered ? 'ol' : 'ul');
        if (token.ordered) list.start = token.start;
        for (const item of token.items) {
          const li = add(list, 'li');
          if (item.task) li.className = 'delivery-task';
          render(li, item.tokens);
        }
        break;
      }
      case 'checkbox': {
        const mark = add(parent, 'span');
        mark.className = 'delivery-check';
        mark.setAttribute('role', 'img');
        mark.setAttribute('aria-label', token.checked ? '已完成' : '未完成');
        mark.textContent = token.checked ? '☑' : '☐';
        break;
      }
      case 'table':
        table(parent, token);
        break;
      case 'code':
        if (token.lang?.toLowerCase() === 'svg') {
          const svg = staticSVG(token.text);
          if (svg) {
            svg.setAttribute('role', 'img');
            svg.setAttribute('aria-label', 'SVG 图形');
            parent.append(svg);
            break;
          }
        }
        add(add(parent, 'pre'), 'code').textContent = token.text;
        break;
      case 'codespan':
        add(parent, 'code').textContent = token.text;
        break;
      case 'image':
        renderImage(parent, token);
        break;
      case 'text':
      case 'link':
        if (token.tokens) render(parent, token.tokens);
        else parent.append(token.text);
        break;
      default:
        parent.append(token.text ?? token.raw);
    }
  }
}

export function bindDelivery(section, text, showSource = false) {
  const body = section.lastElementChild;
  if (!body?.matches('div.details')) return;
  function show() {
    if (!section.open) return;
    section.removeEventListener('toggle', show);
    const formatted = document.createElement('div');
    formatted.className = 'delivery-markdown';
    try {
      const tokens = Lexer.lex(text);
      // Preserve indentation and blank lines in plain notes, which Markdown otherwise normalizes.
      const isPlain = tokens.every(
        (t) =>
          t.type === 'space' ||
          t.type === 'html' ||
          (t.type === 'paragraph' && t.tokens.every((s) => ['text', 'br', 'html'].includes(s.type))),
      );
      if (!isPlain) render(formatted, tokens);
      if (!formatted.hasChildNodes()) formatted.textContent = text;
    } catch {
      formatted.textContent = text;
    }
    const raw = document.createElement('div');
    raw.className = 'delivery-raw';
    raw.textContent = text;
    const toggle = document.createElement('button');
    toggle.className = 'delivery-source';
    toggle.type = 'button';
    toggle.textContent = '原文';
    toggle.setAttribute('aria-pressed', String(showSource));
    toggle.addEventListener('click', () => {
      const source = toggle.getAttribute('aria-pressed') !== 'true';
      toggle.setAttribute('aria-pressed', String(source));
      body.lastElementChild.replaceWith(source ? raw : formatted);
    });
    body.replaceChildren(toggle, showSource ? raw : formatted);
  }
  if (section.open) show();
  else section.addEventListener('toggle', show);
}
