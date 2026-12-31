// Owner project journal or device-local journal bound to a mobile grant. Never store actions, selected files or execution grants.
const groups = new Map();
let device, revoked = false;
export const mobileJournal = () => !!device && active;
export function revokeJournal() {
  revoked = true;
  active = false;
  for (const map of groups.values()) map.clear();
  Promise.resolve(window.relayTeamJournal?.revoke?.()).catch(() => {});
}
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
  if (revoked) throw Error('授权已结束');
  if (device) {
    if (body) {
      if (new TextEncoder().encode(body).length > 256 * 1024 || await device.write(body) !== true)
        throw Error('设备草稿未保存');
      return {version: version + 1};
    }
    const raw = await device.read();
    if (raw === null) return {version: 0, entries: []};
    const state = JSON.parse(raw);
    if (!Number.isSafeInteger(state.version) || !Array.isArray(state.entries) ||
        !state.entries.every(row => Array.isArray(row) && row.length === 3 &&
          row.every(value => typeof value === 'string'))) throw Error('设备草稿读取失败');
    return state;
  }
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

export async function loadDrafts(key, notify, bridge) {
  device = bridge;
  token = key;
  warn = notify;
  const state = await request();
  if (revoked) return 0;
  version = state.version;
  for (const [group, scope, text] of state.entries) groups.get(group)?.set(scope, text);
  active = true;
  return state.entries.filter(([group]) => !['review', 'snooze', 'view', 'receipt', 'delegation'].includes(group)).length;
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
    if (!revoked) warn(device ? '设备草稿未保存，请缩短输入或检查设备存储。' : '本机草稿未保存，请检查项目连接或其他窗口。', true);
    return false;
  }
}
export const hasJournal = () => active;
window.addEventListener('pagehide', () => { void flushDrafts(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) void flushDrafts();
});


// Retain only a payload fingerprint and id until the host acknowledges.
// Recovery never dispatches anything. An explicit repeat uses the original id.
const receipts = draftMap('receipt');
export async function prepareReceipt(body) {
  if (!mobileJournal()) return null;
  const bytes = new TextEncoder().encode(JSON.stringify(body));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const key = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  if (!mobileJournal()) throw Error('授权已结束');
  const request = receipts.get(key) || crypto.randomUUID();
  receipts.set(key, request);
  if (!await flushDrafts() || !mobileJournal())
    throw Error('无法保存请求编号，本次未发送。请检查设备存储或缩短草稿。');
  return {request, acknowledge() {
    if (receipts.get(key) === request) receipts.delete(key);
  }};
}
export const unresolved = () => receipts.size;
