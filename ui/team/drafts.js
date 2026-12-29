// Owner-only project journal. Never store actions, selected files or execution grants.
const groups = new Map();
let active = false, version = 0, generation = 0, saved = 0, pending, token, warn;

export function draftMap(name) {
  const map = new class extends Map {
    set(key, text) {
      if (!text) this.delete(key);
      else if (this.get(key) !== text) {
        super.set(key, text);
        changed();
      }
      return this;
    }
    delete(key) {
      const result = super.delete(key);
      if (result) changed();
      return result;
    }
  }();
  groups.set(name, map);
  return map;
}

async function request(body) {
  const response = await fetch('/drafts', {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    // Small final writes can complete during page navigation. Larger snapshots
    // use the regular request path to avoid the browser keepalive quota.
    keepalive: !!body && body.length <= 16000,
    body, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw Error('无法同步本机草稿，请保留输入并检查是否有其他窗口正在编辑。');
  return response.json();
}

export async function loadDrafts(key, notify) {
  token = key;
  warn = notify;
  const state = await request();
  version = state.version;
  for (const [group, scope, text] of state.entries) groups.get(group)?.set(scope, text);
  active = true;
  return state.entries.filter(([group]) => group !== 'review' && group !== 'snooze').length;
}

// Coalesce edits while a write is in flight. A committed snapshot always precedes a restart.
function changed() {
  if (!active) return;
  generation++;
  queueMicrotask(flushDrafts);
}
async function write() {
  while (saved !== generation) {
    const target = generation;
    const entries = [];
    for (const [group, drafts] of groups)
      for (const [scope, text] of drafts) entries.push([group, scope, text]);
    const reply = await request(JSON.stringify({version, entries}));
    version = reply.version;
    saved = target;
  }
}
// Capture the active reading offset even when a debounced scroll event is pending.
let checkpoint;
export function beforeDraftFlush(fn) { checkpoint = fn; }
export async function flushDrafts() {
  if (!active) return false;
  try {
    checkpoint?.();
    while (saved !== generation) {
      pending ??= write().finally(() => { pending = null; });
      await pending;
    }
    return true;
  } catch {
    warn('本机草稿未保存，请检查项目连接或其他窗口。', true);
    return false;
  }
}
export const hasJournal = () => active;
window.addEventListener('pagehide', () => { void flushDrafts(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) void flushDrafts();
});
