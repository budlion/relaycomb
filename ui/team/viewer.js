import { bindDelivery } from './delivery.js';

const LIMIT = 16 * 1024 * 1024;
const ACCEPT = '.md,.markdown,.txt,.svg,.png,.jpg,.jpeg,.webp,.pdf,.html,.htm';
const KINDS = {
  svg: 'md',
  md: 'md',
  markdown: 'md',
  txt: 'text',
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  webp: 'image',
  pdf: 'pdf',
  html: 'html',
  htm: 'html',
};
const ALIASES = {
  md: 'md',
  markdown: 'md',
  text: 'text',
  txt: 'text',
  html: 'html',
  page: 'page',
  image: 'image',
  pdf: 'pdf',
};
const IMAGES = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };
const IMAGE_TYPES = new Set(Object.values(IMAGES));
// Child policy for static HTML: no scripts, no network, only inline styles and embedded data.
const CSP =
  "default-src 'none'; img-src data:; media-src data:; font-src data:; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'";
const DATA_IMAGE = /^data:image\/(?:png|jpeg|webp|gif);base64,/i;
const URL_ATTRS = new Set([
  'src',
  'srcset',
  'srcdoc',
  'action',
  'formaction',
  'poster',
  'background',
  'ping',
  'data',
  'manifest',
]);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}

function button(className, text, label) {
  const node = el('button', className, text);
  node.type = 'button';
  if (label) {
    node.title = label;
    node.setAttribute('aria-label', label);
  }
  return node;
}

function ext(name) {
  const match = /\.([a-z0-9]+)$/i.exec(name || '');
  return match ? match[1].toLowerCase() : '';
}

function isBlob(value) {
  return typeof Blob !== 'undefined' && value instanceof Blob;
}

// Parse inertly, drop anything active or navigable, then pin the policy as the first head child.
// The sandbox and CSP are the enforcement; this pass only removes navigation targets.
function staticHTML(text) {
  const doc = document.implementation.createHTMLDocument('');
  doc.documentElement.innerHTML = text || '';
  const active = 'script,iframe,frame,frameset,object,embed,applet,portal,fencedframe,base,link,meta[http-equiv]';
  for (const node of doc.querySelectorAll(active)) node.remove();
  for (const node of doc.querySelectorAll('*')) {
    for (const attr of Array.from(node.attributes)) {
      const name = attr.name.toLowerCase();
      const value = attr.value.trim();
      let keep = true;
      if (name.startsWith('on')) keep = false;
      else if (name === 'href' || name === 'xlink:href') keep = value.startsWith('#');
      else if (URL_ATTRS.has(name)) keep = name === 'src' && DATA_IMAGE.test(value);
      if (!keep) node.removeAttribute(attr.name);
    }
  }
  const meta = doc.createElement('meta');
  meta.setAttribute('http-equiv', 'Content-Security-Policy');
  meta.setAttribute('content', CSP);
  doc.head.prepend(meta);
  return '<!doctype html>' + doc.documentElement.outerHTML;
}

export function createViewer({ tabs, view, onGraph, onQuote, onFiles, onOpen, onCheckpoint } = {}) {
  // Content and object URLs never leave this WebView. Only tab references are journaled.
  let scopeKey, scrollTimer, restoring = false, reselect;
  function checkpoint() {
    clearTimeout(scrollTimer);
    if (!onCheckpoint || !scopeKey || restoring) return;
    if (body?.clientHeight && !displayed.missing)
      displayed.positions[body.dataset.mode] = [body.scrollLeft, body.scrollTop];
    const refs = Array.from(items.values(), t => ({
      id: t.id, revision:t.revision, positions:t.positions, source:t.source, narrow:t.narrow,
      local:t.local, fingerprint:t.fingerprint,
    }));
    onCheckpoint(scopeKey, {active, revision:currentRevision, refs});
  }
  view.addEventListener('scroll', e => {
    if (e.target !== body) return;
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(checkpoint, 200);
  }, true);

  const parked = new Map();
  let items = new Map();
  let active = null, currentRevision;
  let seq = 0,
    generation = 0;
  let noteTimer = 0;

  // Tab bar: persistent graph tab, scrolling closable tabs, local file picker.
  const graphTab = button('viewer-graph viewer-on', '协作图');
  graphTab.setAttribute('aria-pressed', 'true');
  const strip = el('div', 'viewer-strip');
  strip.setAttribute('role', 'tablist');
  strip.addEventListener('keydown', event => {
    if (!event.target.matches('.viewer-tab-label') || !['ArrowLeft','ArrowRight'].includes(event.key)) return;
    const tabs = [...strip.querySelectorAll('.viewer-tab-label')];
    const index = tabs.indexOf(event.target) + (event.key === 'ArrowLeft' ? -1 : 1);
    event.preventDefault();
    const next = tabs[(index + tabs.length) % tabs.length];
    next.click();
    next.focus({ preventScroll:true });
  });
  strip.setAttribute('aria-label', '已打开的文档');
  const status = el('span', 'viewer-note');
  status.setAttribute('role', 'status');
  status.hidden = true;
  const add = button('viewer-add', '+', '打开本地文件');
  const input = el('input', 'viewer-input');
  input.type = 'file';
  input.accept = ACCEPT;
  input.multiple = true;
  input.hidden = true;
  input.tabIndex = -1;
  tabs.classList.add('viewer-tabs');
  tabs.replaceChildren(graphTab, strip, status, add, input);

  // Document surface: title, source/preview switch, quote, content.
  const heading = el('span', 'viewer-title');
  const toggle = button('viewer-act viewer-toggle', '原文');
  const quote = button('viewer-act viewer-quote', '引用', '引用所选文字');
  const bar = el('div', 'viewer-bar');
  const review = button('viewer-act', '评审', '发起评审草稿');
  review.addEventListener('mousedown', (event) => event.preventDefault());
  review.onclick = () => {
    const t = items.get(active);
    if (t) onQuote({ title: t.title, text: selection() || t.text?.slice(0, 500) }, true);
  };
  const device = button('viewer-act', '窄屏', '切换页面宽度');
  device.onclick = () => {
    const t = items.get(active);
    if (t) {
      t.narrow = !t.narrow;
      render();
    }
  };
  bar.append(heading, device, toggle, quote, review);
  let body, displayed;
  view.classList.add('viewer-view');
  view.replaceChildren(bar);
  view.hidden = true;

  function note(message) {
    clearTimeout(noteTimer);
    status.textContent = message || '';
    status.hidden = !message;
    if (message) noteTimer = setTimeout(() => note(''), 5000);
  }

  function parkBody() {
    if (!body) return;
    if (body === displayed.frameBody) {
      // Detaching a PDF or sandboxed page destroys its native scroll and form state.
      body.hidden = true;
      body.inert = true;
    } else {
      if (body.clientHeight && !displayed.missing) displayed.positions[body.dataset.mode] = [body.scrollLeft, body.scrollTop];
      body.remove();
    }
    body = displayed = null;
  }

  function release(tab) {
    if (tab === displayed) parkBody();
    tab.frameBody?.remove();
    tab.frameBody = null;
    tab.positions = {};
    if (tab.url) URL.revokeObjectURL(tab.url);
    tab.url = '';
  }

  function message(text) {
    return el('p', 'viewer-empty', text);
  }

  function fileError(text, retryAction, label = '重试') {
    const box = message(text);
    box.setAttribute('role', 'alert');
    if (retryAction) {
      const retry = button('viewer-act', label);
      retry.onclick = retryAction;
      box.append(retry);
    }
    return box;
  }

  function frame(tab) {
    const node = el('iframe', 'viewer-frame');
    node.title = tab.title;
    node.setAttribute('referrerpolicy', 'no-referrer');
    return node;
  }

  function content(tab, mode) {
    if (tab.load) {
      const serial = generation;
      const loading = message('正在读取历史交付…');
      // Fetch only the visible archive, never every attachment on app launch.
      const resolve = tab.load;
      Promise.resolve().then(resolve).then(result => {
        if (serial !== generation || displayed !== tab || !loading.isConnected) return;
        if (!result || result.revision !== tab.revision) {
          tab.load = null;
          render();
          return;
        }
        if (!open({...result, id:tab.id}, {source:tab.source, narrow:tab.narrow, positions:tab.positions}))
          loading.replaceWith(fileError('这份交付超出预览大小限制，请从需求记忆查看。'));
      }).catch(() => {
        if (serial !== generation || displayed !== tab || !loading.isConnected) return;
        loading.replaceWith(fileError('历史交付读取失败，请检查连接后重试。', render));
      });
      return loading;
    }
    if (tab.missing) {
      const box = message(tab.local ? '重新选择原文件，继续上次评审。' : '交付记录已变化，请从需求记忆查看原版本。');
      if (tab.local) {
        const retry = button('viewer-act', '重新选择');
        retry.onclick = () => pick(tab.id);
        box.append(retry);
      }
      return box;
    }
    if (mode === 'text') return el('pre', 'viewer-source', tab.text);
    if (mode === 'md') {
      const section = el('details', 'viewer-md');
      section.open = true;
      section.append(el('summary', '', tab.title), el('div', 'details'));
      try {
        bindDelivery(section, tab.text, false);
        return section;
      } catch {
        return el('pre', 'viewer-source', tab.text);
      }
    }
    if (mode === 'html' || mode === 'page') {
      const node = frame(tab);
      node.setAttribute('sandbox', '');
      try {
        node.srcdoc = staticHTML(tab.text);
      } catch {
        return el('pre', 'viewer-source', tab.text);
      }
      return node;
    }
    if (!tab.url) return message('仅支持预览本地文件。');
    if (mode === 'image') {
      const image = el('img', 'viewer-image');
      image.alt = tab.title;
      image.decoding = 'async';
      image.addEventListener('error', () => {
        image.replaceWith(fileError('图片无法显示，请检查文件是否完整。', tab.local ? pick : null, '重新选择'));
      }, { once: true });
      image.src = tab.url;
      return image;
    }
    // PDF: native viewer on a local blob URL only. A sandbox would disable the built-in viewer.
    const node = frame(tab);
    node.src = tab.url;
    return node;
  }

  function render() {
    parkBody();
    const tab = active == null ? null : items.get(active);
    view.hidden = !tab;
    checkpoint();
    onFiles?.();
    if (tab) onOpen?.();
    graphTab.classList.toggle('viewer-on', !tab);
    graphTab.setAttribute('aria-pressed', String(!tab));
    for (const item of items.values()) {
      const on = item === tab;
      item.node.classList.toggle('viewer-on', on);
      item.label.setAttribute('aria-selected', String(on));
      item.label.tabIndex = on || (!tab && item.node === strip.firstElementChild) ? 0 : -1;
    }
    if (!tab) {
      heading.textContent = heading.title = '';
      return;
    }
    const switchable = tab.kind === 'md' || tab.kind === 'html' || tab.kind === 'page';
    const mode = tab.missing ? 'missing' : switchable && tab.source ? 'text' : tab.kind;
    review.hidden = quote.hidden = !!tab.missing;
    device.hidden = !['html', 'page'].includes(mode);
    device.textContent = tab.narrow ? '全宽' : '窄屏';
    displayed = tab;
    const framed = ['page', 'html', 'pdf'].includes(mode);
    body = (framed && tab.frameBody) || el('div');
    if (framed) tab.frameBody = body;
    body.hidden = body.inert = false;
    body.dataset.mode = mode;
    body.style.maxWidth = tab.narrow && !device.hidden ? '375px' : '';
    body.style.marginInline = 'auto';
    body.style.width = '100%';
    heading.textContent = tab.title;
    heading.title = tab.title;
    toggle.hidden = !switchable || !!tab.missing;
    toggle.textContent = tab.source ? '预览' : '原文';
    toggle.setAttribute('aria-pressed', String(Boolean(tab.source)));
    body.className = 'viewer-body viewer-is-' + mode;
    if (!body.isConnected) {
      body.append(content(tab, mode));
      view.append(body);
      if (tab.positions[mode]) body.scrollTo(...tab.positions[mode]);
    }
    tab.node.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  function close(id) {
    const tab = items.get(id);
    if (!tab) return;
    const order = Array.from(items.keys());
    const index = order.indexOf(id);
    release(tab);
    tab.node.remove();
    items.delete(id);
    if (active !== id) {
      if (active == null && items.size) items.values().next().value.label.tabIndex = 0;
      checkpoint();
    }
    onFiles?.();
    if (!items.size) {
      active = null;
      render();
      if (typeof onGraph === 'function') onGraph();
      return;
    }
    if (active === id) {
      active = index + 1 < order.length ? order[index + 1] : order[index - 1];
      render();
    }
  }

  function resolveKind(kind, title, file) {
    const named = ALIASES[String(kind || '').toLowerCase()];
    if (named) return named;
    if (isBlob(file)) {
      const byFile = KINDS[ext(file.name)];
      if (byFile) return byFile;
      if (file.type === 'application/pdf') return 'pdf';
      if (IMAGE_TYPES.has(file.type)) return 'image';
    }
    const byTitle = KINDS[ext(title)];
    return byTitle && byTitle !== 'image' && byTitle !== 'pdf' ? byTitle : 'md';
  }

  // Binary kinds render only from a caller-supplied local Blob, re-wrapped with a fixed MIME type
  // so a mislabelled file can never be interpreted as HTML at this origin.
  function blobURL(kind, file) {
    if (!isBlob(file)) return '';
    if (kind === 'pdf') return URL.createObjectURL(new Blob([file], { type: 'application/pdf' }));
    const type = IMAGES[ext(file.name)] || (IMAGE_TYPES.has(file.type) ? file.type : '');
    return type ? URL.createObjectURL(new Blob([file], { type })) : '';
  }

  function labelRevision(tab) {
    const old = tab.revision != null && currentRevision != null && currentRevision !== tab.revision;
    tab.title = (old ? '旧版 r' + tab.revision + ' · ' : '') + tab.originalTitle;
    tab.label.textContent = tab.label.title = tab.title;
    tab.shut.setAttribute('aria-label', '关闭 ' + tab.title);
  }

  function open({ id, title, text, kind, file, revision = currentRevision, missing, fingerprint } = {}, ref) {
    if (id == null) return false;
    const name = String(title || (isBlob(file) && file.name) || '未命名');
    const source = typeof text === 'string' ? text : '';
    if ((isBlob(file) && file.size > LIMIT) || source.length > LIMIT) {
      note(name + ' 超过 16MB，未打开');
      return false;
    }
    const resolved = resolveKind(kind, name, file);
    let tab = items.get(id);
    // A file can change in place on a retry even within one revision.
    if (!ref && tab && !missing && !tab.missing && tab.revision === revision && tab.originalTitle === name &&
        tab.kind === resolved && !['image', 'pdf'].includes(resolved) && tab.text === source)
      return activate(id);
    if (tab) release(tab);
    else {
      const node = el('div', 'viewer-tab');
      const label = button('viewer-tab-label', '');
      if (String(id).startsWith('local:')) label.dataset.local = 'true';
      label.setAttribute('role', 'tab');
      const shut = button('viewer-tab-close', '×');
      node.append(label, shut);
      label.addEventListener('click', () => {
        if (active === id) return;
        active = id;
        render();
      });
      shut.addEventListener('click', () => close(id));
      node.addEventListener('auxclick', (event) => {
        if (event.button !== 1) return;
        event.preventDefault();
        close(id);
      });
      tab = { id, node, label, shut, source: false, url: '', positions: {} };
      items.set(id, tab);
      strip.append(node);
    }
    tab.local = String(id).startsWith('local:') ? name : undefined;
    tab.missing = missing;
    tab.load = null;
    tab.fingerprint = fingerprint;
    if (ref) {
      tab.source = !!ref.source;
      tab.narrow = !!ref.narrow;
      for (const [mode, pos] of Object.entries(ref.positions || {}))
        if (Object.hasOwn(ALIASES, mode) && Array.isArray(pos) && pos.length === 2 && pos.every(Number.isFinite))
          tab.positions[mode] = pos;
    }
    tab.originalTitle = name;
    tab.revision = revision;
    tab.text = source;
    tab.kind = resolved;
    tab.url = resolved === 'image' || resolved === 'pdf' ? blobURL(resolved, file) : '';
    tab.shut.title = '关闭';
    labelRevision(tab);
    if (!restoring) {
      active = id;
      render();
    }
    return true;
  }

  function activate(id) {
    if (!items.has(id)) return false;
    if (active === id) {
      onOpen?.();
      return true;
    }
    active = id;
    render();
    return true;
  }

  // Classic hides the document pane. During that time a restored tab may have
  // had zero height and the browser ignored its initial scrollTo.
  function resume() {
    if (!displayed) return;
    onOpen?.();
    const pos = displayed.positions[body.dataset.mode];
    if (pos) body.scrollTo(...pos);
    displayed.node.scrollIntoView({ block:'nearest', inline:'nearest' });
  }

  function graph() {
    active = null;
    render();
  }

  function switchScope(previous, next, valid, journal, resolve) {
    checkpoint();
    generation++;
    reselect = null;
    parkBody();
    strip.replaceChildren();
    // Group by project and task, keeping each tab's original revision visible.
    const group = key => JSON.stringify(JSON.parse(key).slice(0, 2));
    if (items.size) parked.set(group(previous), { items, active, revision: JSON.parse(previous)[2] });
    scopeKey = group(next);
    const saved = parked.get(scopeKey);
    parked.delete(group(next));
    currentRevision = JSON.parse(next)[2];
    const live = new Set([...valid].map(group));
    for (const [key, entry] of parked) {
      if (live.has(key) && parked.size <= 6) continue;
      for (const tab of entry.items.values()) release(tab);
      parked.delete(key);
    }
    items = saved?.items ?? new Map();
    // Never present the previous revision as the new task's active result.
    active = saved?.revision === currentRevision ? saved?.active ?? null : null;
    for (const tab of items.values()) {
      labelRevision(tab);
      strip.append(tab.node);
    }
    if (!saved && journal && Array.isArray(journal.refs)) {
      restoring = true;
      try {
        for (const ref of journal.refs.slice(0, 24)) {
          if (typeof ref?.id !== 'string' || ref.id.length > 2048) continue;
          if (ref.id.startsWith('local:') && typeof ref.local === 'string') {
            open({id:ref.id, revision:ref.revision, title:ref.local, fingerprint:ref.fingerprint, missing:true}, ref);
            continue;
          }
          const doc = resolve(ref);
          if (typeof doc === 'function') {
            open({id:ref.id, revision:ref.revision, title:'历史交付', missing:true},ref);
            items.get(ref.id).load = doc;
          } else if (doc) open(doc,ref);
        }
        if (journal.revision === currentRevision && items.has(journal.active)) active = journal.active;
      } finally { restoring = false; }
    }
    note('');
    render();
  }

  function pick(id) {
    reselect = typeof id === 'string' ? id : null;
    input.value = '';
    input.click();
  }

  function selection() {
    const picked = typeof window.getSelection === 'function' ? window.getSelection() : null;
    if (!picked || picked.isCollapsed || !picked.rangeCount) return '';
    return body.contains(picked.anchorNode) && body.contains(picked.focusNode) ? picked.toString().trim() : '';
  }

  graphTab.addEventListener('click', () => {
    graph();
    if (typeof onGraph === 'function') onGraph();
  });
  add.addEventListener('click', pick);
  input.addEventListener('change', async () => {
    const scope = generation;
    const files = Array.from(input.files || []);
    const original = items.get(reselect);
    reselect = null;
    input.value = '';
    for (const file of files) {
      const kind = KINDS[ext(file.name)];
      if (!kind) {
        note('不支持的文件类型：' + file.name);
        continue;
      }
      if (file.size > LIMIT) {
        note(file.name + ' 超过 16MB，未打开');
        continue;
      }
      try {
        // Read now instead of lazily depending on a later disk grant for PDF/image tabs.
        const binary = kind === 'image' || kind === 'pdf';
        const bytes = binary && await file.arrayBuffer();
        const local = binary ? new File([bytes], file.name, {type:file.type}) : file;
        const text = binary ? '' : await file.text();
        if (scope !== generation) return;
        // Browser PDF plugins report success even for a missing PDF header.
        if (kind === 'pdf' && !new TextDecoder().decode(bytes.slice(0, 1024)).includes('%PDF-')) {
          note('无法识别 PDF，请检查文件是否完整。');
          continue;
        }
        const fingerprint = crypto.subtle && Array.from(new Uint8Array(
          await crypto.subtle.digest('SHA-256', bytes || new TextEncoder().encode(text))
        )).map(v => v.toString(16).padStart(2,'0')).join('');
        if (scope !== generation) return;
        if (original && file === files[0]) {
          if (!fingerprint || file.name !== original.local || fingerprint !== original.fingerprint || items.get(original.id) !== original) {
            note('文件名或内容已变化，请用 + 另开标签。');
            continue;
          }
          open({id:original.id, title:file.name, revision:original.revision, text, kind, file:local, fingerprint},
            {source:original.source, narrow:original.narrow, positions:original.positions});
        } else {
          let id;
          do { id = 'local:' + ++seq + ':' + file.name; } while (items.has(id));
          open({ id, title:file.name, text, kind, file:local, fingerprint });
        }
      } catch {
        if (scope !== generation) return;
        note('无法读取 ' + file.name + '，请重新选择。');
        const retry = button('viewer-act', '重新选择');
        retry.onclick = pick;
        status.prepend(retry);
        break;
      }
    }
  });
  strip.addEventListener(
    'wheel',
    (event) => {
      if (event.deltaX || strip.scrollWidth <= strip.clientWidth) return;
      strip.scrollLeft += event.deltaY;
      event.preventDefault();
    },
    { passive: false },
  );
  toggle.addEventListener('click', () => {
    const tab = active == null ? null : items.get(active);
    if (!tab) return;
    tab.source = !tab.source;
    render();
  });
  // Keep the page selection alive while the button is pressed; quoting only ever happens on click.
  quote.addEventListener('mousedown', (event) => event.preventDefault());
  quote.addEventListener('click', () => {
    const tab = active == null ? null : items.get(active);
    if (!tab || typeof onQuote !== 'function') return;
    onQuote({ title: tab.title, id: tab.id, text: selection() });
  });

  return {
    open,
    activate,
    resume,
    graph,
    switchScope,
    checkpoint,
    pick,
    get current() {
      return active;
    },
  };
}
