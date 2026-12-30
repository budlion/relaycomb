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
  const src = token.href || '';
  if (/^data:image\/svg\+xml(?:;charset=utf-8)?(?:;base64)?,/i.test(src) && src.length < 180000) {
    try {
      const [scheme, ...parts] = src.split(',');
      const payload = parts.join(',');
      const xml = /;base64$/i.test(scheme)
        ? new TextDecoder().decode(Uint8Array.from(atob(payload), c => c.charCodeAt(0)))
        : decodeURIComponent(payload);
      if (showSVG(parent, xml, alt)) return;
    } catch { /* fall through to the local picker */ }
  }
  if (src.length > 2_800_000 || src !== '/examples/shelf.png' && !/^data:image\/(?:png|jpeg|webp|gif);base64,[a-z0-9+/]+={0,2}$/i.test(src)) {
    // Do not fetch model-supplied URLs or read arbitrary paths from the host.
    const pick = add(parent, 'button');
    pick.type = 'button';
    pick.className = 'missing-art';
    pick.textContent = alt + ' · 选择本地图片预览';
    pick.onclick = () => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = 'image/png,image/jpeg,image/webp,image/gif';
      input.onchange = () => {
        const file = input.files?.[0];
        if (!file) return;
        if (file.size > 16 * 1024 * 1024 || !/^image\/(png|jpeg|webp|gif)$/.test(file.type)) {
          pick.textContent = '请选择 16 MB 内的 PNG、JPEG、WebP 或 GIF';
          return;
        }
        const img = new Image();
        const url = URL.createObjectURL(file);
        img.alt = alt;
        img.onload = () => { URL.revokeObjectURL(url); pick.replaceWith(img); };
        img.onerror = () => { URL.revokeObjectURL(url); pick.textContent = '无法解码，请重新选择图片'; };
        img.src = url;
      };
      input.click();
    };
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
  if (name === 'stroke-dasharray') return /^(?:none|[\d.,\s]{1,100})$/.test(value);
  if (name === 'transform') return /^(?:(?:translate|rotate|scale|matrix)\([0-9.,+ eE-]{1,100}\)\s*){1,6}$/.test(value);
  if (name === 'font-family') return /^[\w ,'"-]{1,120}$/.test(value);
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
      // Drop author identifiers rather than importing IDs and CSS hooks into the host.
      if (['id', 'class', 'role', 'aria-label'].includes(attr.name)) continue;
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

function showSVG(parent, text, label = '设计图') {
  const svg = staticSVG(text.trim());
  if (!svg) return false;
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  parent.append(svg);
  return true;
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
      case 'html':
        if (!/^\s*<svg\b/i.test(token.text) || !showSVG(parent, token.text)) parent.append(token.text);
        break;
      case 'code':
        if (/^(svg|xml|html)?$/i.test(token.lang || '') && /^\s*<svg\b/i.test(token.text)
            && showSVG(parent, token.text)) break;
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

// A blank line inside a complete SVG is not a Markdown block boundary.
function standaloneSVG(parent, text) {
  const source = text.trim().replace(/^<\?xml\s+[^?]{1,150}\?>\s*/i, '');
  if (!/^<svg\b[\s\S]*<\/svg>$/i.test(source)) return false;
  if (!showSVG(parent, source)) {
    add(parent, 'p').textContent = '无法安全预览此设计图，请检查文件格式或查看原文。';
    add(add(parent, 'pre'), 'code').textContent = text;
  }
  return true;
}

// Old activity records flattened a heading and the following bold label onto one line.
export function renderFlow(node, text) {
  const source = text.replace(/^(#{1,6} [^\n]+?) +(?=\*\*[^*]+\*\*)/u, '$1\n\n');
  node.classList.add('delivery-markdown', 'flow-copy');
  node.replaceChildren();
  try {
    if (!standaloneSVG(node, source)) render(node, Lexer.lex(source));
  } catch {
    node.textContent = source;
  }
}

// Serialize only freshly rebuilt static shapes. The original XML never enters Image or canvas.
function pngExport(svg) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'art-export';
  button.textContent = '保存 PNG';
  button.onclick = async (event) => {
    event.stopPropagation();
    button.disabled = true;
    button.textContent = '正在生成…';
    try {
      const copy = svg.cloneNode(true);
      const box = svg.viewBox.baseVal;
      const w = box.width || svg.width.baseVal.value || 300;
      const h = box.height || svg.height.baseVal.value || 150;
      const scale = Math.min(2, 4096 / Math.max(w, h));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * scale));
      canvas.height = Math.max(1, Math.round(h * scale));
      copy.setAttribute('width', canvas.width);
      copy.setAttribute('height', canvas.height);
      if (!box.width || !box.height) copy.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
      const image = new Image();
      image.src = 'data:image/svg+xml;charset=utf-8,' +
        encodeURIComponent(new XMLSerializer().serializeToString(copy));
      await image.decode();
      canvas.getContext('2d').drawImage(image, 0, 0);
      const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/png'));
      if (!blob?.size || !button.isConnected) throw Error();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = '设计图.png';
      button.after(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 60000);
      button.textContent = '保存 PNG';
    } catch {
      button.textContent = '生成失败，重试 PNG';
    } finally {
      button.disabled = false;
    }
  };
  return button;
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
      const tokens = standaloneSVG(formatted, text) ? [] : Lexer.lex(text);
      // Preserve indentation and blank lines in plain notes, which Markdown otherwise normalizes.
      const isPlain = tokens.every(
        (t) =>
          t.type === 'space' ||
          t.type === 'html' ||
          (t.type === 'paragraph' && t.tokens.every((s) => ['text', 'br', 'html'].includes(s.type))),
      );
      if (!isPlain || /<svg\b/i.test(text)) render(formatted, tokens);
      if (!formatted.hasChildNodes()) formatted.textContent = text;
    } catch {
      formatted.textContent = text;
    }
    for (const image of formatted.querySelectorAll('svg[role="img"], img')) {
      image.tabIndex = 0;
      const vector = image.namespaceURI === svgNS;
      if (vector) image.after(pngExport(image));
      const zoom = () => {
        const modal = add(document.body, 'dialog');
        modal.className = 'art-zoom';
        modal.setAttribute('aria-label', '查看设计图');
        const tools = add(modal, 'div');
        tools.className = 'art-tools';
        if (vector) tools.append(pngExport(image));
        const close = add(tools, 'button');
        close.type = 'button';
        close.textContent = '关闭';
        modal.append(image.cloneNode(true));
        modal.onclick = () => modal.close();
        modal.onclose = () => modal.remove();
        modal.showModal();
      };
      image.onclick = zoom;
      image.onkeydown = e => {
        if (['Enter', ' '].includes(e.key)) { e.preventDefault(); zoom(); }
      };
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
