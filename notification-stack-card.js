/*
 * notification-stack-card.js  v1.0.0
 * A lightweight, stacked, tap-to-expand notification card for Home Assistant, with a visual editor.
 *
 * Alerts come from rules (entity states) and, optionally, Home Assistant's persistent
 * notifications. Rules can belong to a group, which supplies shared defaults plus
 * quiet hours, zone limits and a sub-stack in the expanded list. Any card can share its
 * groups, alerts and snooze options as a template that other cards reuse.
 *
 * Dismiss and snooze are stored per device (localStorage). A dismissed or snoozed alert
 * comes back when something new happens: an entity changes state again, a new entity
 * joins a combined alert, or the alert's conditions turn off and on again. Quiet hours and
 * zones only hide alerts, so they keep a dismissal. Persistent notifications are dismissed
 * in Home Assistant.
 *
 * Titles and messages may be Home Assistant (Jinja) templates; Home Assistant renders them and sends
 * updates while the alert is showing.
 */

const NSC_VERSION = '1.0.0';
const CARD_TYPE = 'custom:notification-stack-card';

const SEVERITY_RANK = { critical: 0, warning: 1, info: 2 };
const DEFAULT_ICONS = {
  critical: 'mdi:alert-octagon',
  warning: 'mdi:alert',
  info: 'mdi:information-outline',
};
const UNAVAILABLE = ['unavailable', 'unknown'];
const EMPTY_MODES = ['hide', 'reserve', 'show'];
const COUNT_POSITIONS = ['right', 'left', 'hidden'];
const SNOOZED_POSITIONS = ['buttons', 'before_title', 'after_title', 'hidden'];
const SCROLL_DIRECTIONS = ['vertical', 'horizontal'];
const KEEP_EXPANDED = ['never', 'always', 'wide'];
const LAYOUTS = ['vertical', 'horizontal'];
const EXPAND_TO = ['right', 'left'];
/** YAML may turn `keep_expanded: true/false` into booleans; they mean always/never. */
const keepExpandedOf = (v) => (v === true ? 'always' : v === false ? 'never' : oneOf(v, KEEP_EXPANDED, 'never'));
/** Text Home Assistant should render as a template (Jinja): it has {{ }}, {% %} or {# #}. */
const isJinja = (s) => typeof s === 'string' && /\{\{|\{%|\{#/.test(s);
const reducedMotion = () => !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

const DEFAULT_SNOOZE = [
  { label: '5 minutes', minutes: 5 },
  { label: '30 minutes', minutes: 30 },
  { label: 'Until tomorrow', until: 'tomorrow' },
];

// The narrowest a notification gets side by side (`item_width`): room for the icon, the snooze button and the X.
const MIN_COL = 160;

const DEFAULTS = {
  title: '',
  show_header: true,
  header_align: 'left',
  header_padding_left: 4,
  header_padding_right: 4,
  count_position: 'right',
  snoozed_position: 'buttons',
  width: '',
  height: '',
  collapsed_height: '',
  compact: false,
  card_align: 'left',
  card_style: 'theme',
  background_color: '',
  background_opacity: 100,
  text_color: '',
  max_peek: 2,
  peek_offset: 10,
  message_lines: 2,
  message_overflow: 'truncate',
  scroll_direction: 'vertical',
  auto_collapse: 0,
  keep_expanded: 'never',
  keep_expanded_width: 800,
  layout: 'vertical',
  item_width: 300,
  expand_to: 'right',
  sort: 'severity',
  show_time: true,
  group_label: 'name',
  header_font_size: '',
  group_font_size: '',
  title_font_size: '',
  message_font_size: '',
  when_empty: 'hide',
  empty_text: 'All clear',
  persistent_notifications: false,
  persistent_severity: 'info',
  persistent_icon: 'mdi:bell-outline',
  persistent_group: '',
  group_stacks: true,
  show_groups: [],
  show_ungrouped: true,
  zone_person: '',
  snooze: true,
  snooze_display: 'icon',
  snooze_label: 'Snooze',
  snooze_options: DEFAULT_SNOOZE,
  template_name: '',
  templates: [],
  storage_key: '',
  styles: '',
};

// ---------- helpers ----------

const toList = (v) => (v === undefined || v === null || v === '' ? [] : Array.isArray(v) ? v : [v]);
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
// The same items, in any order (alert tokens).
const sameSet = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((t) => b.includes(t));
const deepEq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const isBlank = (v) =>
  v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length);
const validSeverity = (s) => (SEVERITY_RANK[s] !== undefined ? s : undefined);
const oneOf = (v, list, fallback) => (list.includes(v) ? v : fallback);

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const stripMd = (s) =>
  String(s ?? '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[*_`#>]+/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .trim();

const cssSize = (v) => {
  if (isBlank(v)) return '';
  const s = String(v).trim();
  return /^\d+(\.\d+)?$/.test(s) ? `${s}px` : s;
};

const pxNumber = (v) => {
  const n = parseFloat(String(v ?? ''));
  return Number.isFinite(n) && n > 0 ? n : 0;
};

const cssColor = (v) => {
  if (isBlank(v)) return '';
  if (Array.isArray(v) && v.length >= 3) return `rgb(${v.slice(0, 3).map(Number).join(', ')})`;
  return String(v);
};

/** A background color at an opacity (0-100); full opacity leaves the color as given. */
const bgAt = (color, opacity) => {
  const n = Number(opacity);
  const op = Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : 100;
  return op >= 100 ? color : `color-mix(in srgb, ${color} ${op}%, transparent)`;
};
const dimText = (color) => `color-mix(in srgb, ${color} 72%, transparent)`;

/** Links that would run code in the dashboard (javascript:, data:, vbscript:) are refused; others pass. */
const safeUrl = (u) => {
  const s = String(u ?? '').trim();
  return s && !/^(javascript|data|vbscript):/i.test(s.replace(/[\u0000-\u0020]/g, '')) ? s : '';
};

const joinNames = (names) => {
  if (names.length <= 1) return names[0] || '';
  if (names.length === 2) return `${names[0]} and ${names[1]}`;
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
};

const timeOf = (ts) => new Date(ts || 0).getTime() || 0;

function relTime(ts, long = false) {
  const t = timeOf(ts);
  if (!t) return '';
  const diff = Math.max(0, (Date.now() - t) / 1000);
  if (diff < 45) return long ? 'just now' : 'now';
  if (diff < 3600) {
    const m = Math.max(1, Math.round(diff / 60));
    return long ? `${m} min ago` : `${m}m`;
  }
  if (diff < 86400) {
    const h = Math.round(diff / 3600);
    return long ? `${h} h ago` : `${h}h`;
  }
  const d = Math.round(diff / 86400);
  return long ? `${d} d ago` : `${d}d`;
}

/** "HH:MM" (seconds allowed) -> minutes after midnight, or null if it isn't a valid 24-hour time. */
const minutesOf = (t) => {
  const m = String(t ?? '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!m || Number(m[1]) > 23 || Number(m[2]) > 59 || Number(m[3] ?? 0) > 59) return null;
  return Number(m[1]) * 60 + Number(m[2]);
};

/** A list of entity IDs as one text, the same whatever their order. Entity IDs can't contain commas, so two
 * different lists never give the same text. */
const entityList = (list) => [...new Set(list)].sort().join(',');

/** True while `now` is inside a {start, end} window; windows may cross midnight. */
function inQuietHours(q, now = new Date()) {
  if (!isObj(q)) return false;
  const s = minutesOf(q.start);
  const e = minutesOf(q.end);
  if (s === null || e === null || s === e) return false;
  const cur = now.getHours() * 60 + now.getMinutes();
  return s < e ? cur >= s && cur < e : cur >= s || cur < e;
}

function personInZone(person, zoneId, states) {
  if (!person || !zoneId) return false;
  const where = String(person.state).toLowerCase();
  if (zoneId === 'zone.home') return where === 'home';
  const names = [zoneId.split('.')[1], states[zoneId]?.attributes?.friendly_name].filter(Boolean);
  return names.some((n) => String(n).toLowerCase() === where);
}

/** A snooze that only ends on an arrival or on conditions runs this long at most. */
const OPEN_SNOOZE_MS = 30 * 86400000;
const hasEvent = (opt) => !!(opt && (opt.until_zone || !isBlank(opt.until_conditions)));

/**
 * Snooze option -> epoch ms it ends, or null if the option is invalid. An option that ends on an arrival
 * (`until_zone`) or on conditions (`until_conditions`) may add a time limit; without one it runs up to 30 days.
 */
function snoozeEnd(opt, now = new Date()) {
  if (!opt) return null;
  const timed = snoozeTime(opt, now);
  if (timed !== null) return timed;
  return hasEvent(opt) ? now.getTime() + OPEN_SNOOZE_MS : null;
}

function snoozeTime(opt, now) {
  const mins = Number(opt.minutes) || (Number(opt.hours) || 0) * 60;
  if (mins > 0) return now.getTime() + mins * 60000;
  if (opt.until === 'tomorrow') {
    const d = new Date(now);
    d.setHours(24, 0, 0, 0);
    return d.getTime();
  }
  const t = minutesOf(opt.until);
  if (t !== null) {
    const d = new Date(now);
    d.setHours(Math.floor(t / 60), t % 60, 0, 0);
    if (d <= now) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  return null;
}

const normalizeSnooze = (list) =>
  toList(list)
    .filter((o) => o && snoozeEnd(o) !== null)
    .map((o) => ({
      ...o,
      label:
        o.label ||
        (o.until_zone ? 'Until I arrive' : !isBlank(o.until_conditions) ? 'Until conditions match' : o.minutes ? `${o.minutes} min` : o.until),
    }));

const normalizeGroups = (groups) => {
  const map = new Map();
  if (Array.isArray(groups)) groups.forEach((g) => isObj(g) && g.id && map.set(String(g.id), { ...g, id: String(g.id) }));
  else if (isObj(groups)) Object.entries(groups).forEach(([id, g]) => isObj(g) && map.set(id, { ...g, id }));
  return map;
};

// What couldn't be saved (blocked or full storage), per key: it lasts until reload, shared by the cards on the page.
const unsaved = new Map();

function readStore(key) {
  if (unsaved.has(key)) return clone(unsaved.get(key));
  try {
    const obj = JSON.parse(window.localStorage.getItem(key) || '{}');
    return isObj(obj) ? obj : {};
  } catch (_) {
    return {};
  }
}

function writeStore(key, obj) {
  try {
    window.localStorage.setItem(key, JSON.stringify(obj));
    unsaved.delete(key);
  } catch (_) {
    unsaved.set(key, clone(obj));
  }
}

/**
 * Cards can share a key, so a card writes only the records it changed onto what's stored now, never its whole
 * copy. Returns the merged records. Other cards on the page are told afterwards (not mid-update).
 * `based` (id -> JSON of the record a decision was based on) makes a change conditional: a record another card
 * replaced meanwhile is kept, and the card judges that one next time instead.
 */
function mergeStore(key, mine, ids, src, based) {
  const obj = readStore(key);
  ids.forEach((id) => {
    if (based && id in based && JSON.stringify(obj[id]) !== based[id]) return;
    if (mine[id] === undefined) delete obj[id];
    else obj[id] = mine[id];
  });
  writeStore(key, obj);
  queueMicrotask(() => window.dispatchEvent(new CustomEvent('nsc-store', { detail: { key, src } })));
  return obj;
}

// ---------- templates ----------

const currentDashboard = () => window.location.pathname.split('/')[1] || 'lovelace';
const dashKey = (d) => (!d || d === 'lovelace' ? 'lovelace' : String(d));

/** "dashboard/name", {dashboard, name}, or a bare name (= this dashboard). */
function parseTemplateRef(ref) {
  if (isObj(ref)) return ref.name ? { dashboard: dashKey(ref.dashboard || currentDashboard()), name: String(ref.name) } : null;
  const s = String(ref ?? '').trim();
  if (!s) return null;
  const i = s.lastIndexOf('/');
  return i > 0 ? { dashboard: dashKey(s.slice(0, i)), name: s.slice(i + 1) } : { dashboard: dashKey(currentDashboard()), name: s };
}

function findTemplateCards(node, out = []) {
  if (Array.isArray(node)) node.forEach((n) => findTemplateCards(n, out));
  else if (isObj(node)) {
    if (node.type === CARD_TYPE && node.template_name) out.push(node);
    Object.values(node).forEach((v) => v && typeof v === 'object' && findTemplateCards(v, out));
  }
  return out;
}

/** Shared cache of dashboard configs, refreshed when a dashboard is saved. */
const TemplateStore = {
  configs: new Map(),
  listeners: new Set(),
  watching: false,

  config(hass, dash) {
    if (!this.configs.has(dash)) {
      const p = hass.callWS({ type: 'lovelace/config', url_path: dash === 'lovelace' ? null : dash });
      p.catch(() => this.configs.delete(dash));
      this.configs.set(dash, p);
    }
    return this.configs.get(dash);
  },

  watch(hass) {
    if (this.watching || !hass?.connection?.subscribeEvents) return;
    this.watching = true;
    hass.connection
      .subscribeEvents((ev) => {
        const dash = dashKey(ev?.data?.url_path);
        this.configs.delete(dash);
        this.listeners.forEach((fn) => fn(dash));
      }, 'lovelace_updated')
      .catch(() => {
        this.watching = false;
      });
  },

  async resolve(hass, ref) {
    const r = parseTemplateRef(ref);
    if (!r) throw new Error(`invalid template reference "${ref}"`);
    const cfg = await this.config(hass, r.dashboard);
    const card = findTemplateCards(cfg).find((c) => c.template_name === r.name);
    if (!card) throw new Error(`template "${r.name}" not found on dashboard "${r.dashboard}"`);
    return {
      ref: `${r.dashboard}/${r.name}`,
      dashboard: r.dashboard,
      name: r.name,
      groups: [...normalizeGroups(card.groups).values()],
      alerts: toList(card.alerts).filter(isObj),
      snooze_options: card.snooze_options,
    };
  },

  async discover(hass) {
    let dashes = [{ url_path: 'lovelace', title: 'Overview' }];
    try {
      dashes = dashes.concat(await hass.callWS({ type: 'lovelace/dashboards/list' }));
    } catch (_) {
      /* non-admin users can't list dashboards */
    }
    const out = [];
    await Promise.all(
      dashes.map(async (d) => {
        try {
          const key = dashKey(d.url_path);
          findTemplateCards(await this.config(hass, key)).forEach((c) =>
            out.push({ value: `${key}/${c.template_name}`, label: `${c.template_name} · ${d.title || key}` })
          );
        } catch (_) {
          /* skip dashboards we can't read */
        }
      })
    );
    return out.sort((a, b) => a.label.localeCompare(b.label));
  },
};

// ---------- card styles ----------

const STYLE = `
:host {
  display: block;
  --nsc-critical: rgb(220, 60, 60);
  --nsc-warning: rgb(255, 152, 0);
  --nsc-info: var(--primary-color, #03a9f4);
  --nsc-bg: var(--ha-card-background, var(--card-background-color, rgba(30, 30, 30, 0.6)));
  --nsc-radius: var(--ha-card-border-radius, 18px);
  --nsc-blur: blur(18px) saturate(140%);
  --nsc-border: 1px solid rgba(255, 255, 255, 0.10);
  --nsc-shadow: 0 6px 18px rgba(0, 0, 0, 0.25);
  --nsc-chip: rgba(var(--rgb-primary-text-color, 255, 255, 255), 0.10);
  --nsc-ease: cubic-bezier(0.2, 0.8, 0.2, 1);
  --nsc-duration: 380ms;
}
:host([hidden]) { display: none; }
@media (prefers-reduced-motion: reduce) { :host { --nsc-duration: 0ms; } }

/* isolation keeps the stack's z-index layering inside the card, so pop-ups and dialogs stay on top. */
.wrap { display: flex; flex-direction: column; gap: 8px; max-width: 100%; box-sizing: border-box; isolation: isolate; position: relative; }

.header {
  display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center;
  column-gap: 8px; min-height: 28px;
}
/* The buttons keep their width; a long title shortens with … instead of running under them. */
.header.al-center { grid-template-columns: minmax(0, 1fr) minmax(0, max-content) minmax(max-content, 1fr); }
.header.al-right { grid-template-columns: auto minmax(0, 1fr); }
.header[hidden], .footer[hidden] { display: none; }
.htitle, .hbtns { grid-row: 1; min-width: 0; }
.al-left .htitle { grid-column: 1; justify-self: start; max-width: 100%; }
.al-left .hbtns { grid-column: 2; justify-self: end; }
.al-center .htitle { grid-column: 2; justify-self: center; max-width: 100%; }
.al-center .hbtns { grid-column: 3; justify-self: end; }
.al-right .htitle { grid-column: 2; justify-self: end; max-width: 100%; }
.al-right .hbtns { grid-column: 1; justify-self: start; }
.htitle {
  display: flex; align-items: center; gap: 8px;
  font-size: var(--nsc-fs-header, 15px); font-weight: 600; color: var(--primary-text-color); cursor: pointer;
}
.htitle .title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.htitle .title:empty { display: none; }
.count { font-size: 12px; font-weight: 600; padding: 1px 8px; border-radius: 10px; background: var(--nsc-chip); }
.count:empty { display: none; }
.hbtns, .footer { display: flex; gap: 6px; align-items: center; }
.footer.al-left { justify-content: flex-start; }
.footer.al-center { justify-content: center; }
.footer.al-right { justify-content: flex-end; }
.hbtn {
  all: unset; box-sizing: border-box; cursor: pointer;
  display: inline-flex; align-items: center; gap: 4px;
  font-size: 12px; font-weight: 600; padding: 4px 10px; border-radius: 14px;
  color: var(--primary-text-color); background: var(--nsc-chip);
  backdrop-filter: var(--nsc-blur); -webkit-backdrop-filter: var(--nsc-blur);
}
.hbtn[hidden] { display: none; }
.hbtn.confirm { background: var(--nsc-critical); color: #fff; }
.hbtn ha-icon { --mdc-icon-size: 16px; }
.htitle .hbtn { font-weight: 600; }

/* The chevrons sit over the scroller (not in it), so they stay put while the list scrolls. The overlay is kept on the
   scroller's box from script, so the scroller stays a direct child of .wrap (as in 0.9.x) for users' styles. */
.mbox { position: absolute; z-index: 2000; pointer-events: none; }
.mbox .more:not(.off) { pointer-events: auto; }
.more {
  all: unset; box-sizing: border-box; cursor: pointer; position: absolute; z-index: 2000;
  width: 28px; height: 28px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  color: var(--primary-text-color); background: var(--nsc-bg); border: var(--nsc-border); box-shadow: var(--nsc-shadow);
  backdrop-filter: var(--nsc-blur); -webkit-backdrop-filter: var(--nsc-blur);
  transition: opacity 200ms ease;
}
.more ha-icon { --mdc-icon-size: 20px; }
.more.down { left: calc(50% - 14px); bottom: 8px; }
.more.side { top: calc(50% - 14px); right: 4px; }
.more.side.left { right: auto; left: 4px; }
.more.off { opacity: 0; pointer-events: none; visibility: hidden; transition: opacity 200ms ease, visibility 0s 200ms; }
@media (prefers-reduced-motion: reduce) { .more, .more.off { transition: none; } }
.more:active { transform: scale(0.96); }
.scroller.scroll { overflow-y: auto; overscroll-behavior: contain; padding: 2px 2px 6px; margin: -2px -2px 0; }
.stack { position: relative; transition: height var(--nsc-duration) var(--nsc-ease); }
/* Side by side: the row scrolls sideways; a notification is swiped up or down to dismiss it. */
.scroller.hscroll { overflow-x: auto; overscroll-behavior-x: contain; padding: 2px 2px 6px; margin: -2px -2px 0; scrollbar-width: thin; }
/* The row is laid out and scrolled left to right (right is always right); the notifications keep the dashboard's direction. */
.scroller.hscroll { direction: ltr; }
.stack.side .item { touch-action: pan-x; }
/* Nothing to swipe away (it can't be dismissed, or a max height makes up and down scroll the list): both directions scroll. */
.stack.side .item.fixed, .stack.side.noswipe .item { touch-action: pan-x pan-y; }

.item {
  --nsc-accent: var(--nsc-info);
  --nsc-tint-amount: 0%;
  --nsc-tint: color-mix(in srgb, var(--nsc-accent) var(--nsc-tint-amount), transparent);
  position: absolute; top: 0; left: 0; right: 0;
  box-sizing: border-box; overflow: hidden;
  /* --px/--y: place in the layout; --x/--dy: swipe and slide-out. */
  transform: translate3d(calc(var(--px, 0px) + var(--x, 0px)), calc(var(--y, 0px) + var(--dy, 0px)), 0) scale(var(--s, 1));
  transform-origin: 50% 100%;
  transition:
    transform var(--nsc-duration) var(--nsc-ease),
    height var(--nsc-duration) var(--nsc-ease),
    opacity 250ms ease;
  touch-action: pan-y; cursor: pointer;
  user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent;
}
/* Built-in look. With card_style: theme, items are ha-cards styled by the active theme. */
.item.own {
  border-radius: var(--nsc-radius); border: var(--nsc-border); box-shadow: var(--nsc-shadow);
  background: var(--nsc-bg);
  backdrop-filter: var(--nsc-blur); -webkit-backdrop-filter: var(--nsc-blur);
}
.item .bg { position: absolute; inset: 0; background: var(--nsc-card-bg, transparent); border-radius: inherit; pointer-events: none; }
.item .tint { position: absolute; inset: 0; background: var(--nsc-tint); border-radius: inherit; pointer-events: none; }
.item.sev-critical { --nsc-accent: var(--nsc-critical); --nsc-tint-amount: 30%; }
.item.sev-warning { --nsc-accent: var(--nsc-warning); --nsc-tint-amount: 12%; }
.item.dragging { transition: height var(--nsc-duration) var(--nsc-ease); }
.item.entering, .item.leaving, .item.hiddenstack { opacity: 0; }
.item.leaving, .item.hiddenstack { pointer-events: none; }
.no-anim, .no-anim .item, .no-anim .gh { transition: none !important; }

.content { position: relative; padding: 12px; transition: opacity 200ms ease; }
.item.behind .content { opacity: 0; }
.item.clipped .content {
  -webkit-mask-image: linear-gradient(to bottom, #000 calc(var(--nsc-clip) - 30px), transparent calc(var(--nsc-clip) - 6px));
  mask-image: linear-gradient(to bottom, #000 calc(var(--nsc-clip) - 30px), transparent calc(var(--nsc-clip) - 6px));
}
.row { display: flex; align-items: flex-start; gap: 12px; }
.icon {
  flex: 0 0 auto; width: 38px; height: 38px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  color: var(--nsc-accent); background: color-mix(in srgb, var(--nsc-accent) 25%, transparent);
}
.item.sev-critical .icon { color: #fff; background: var(--nsc-accent); }
.icon ha-icon { --mdc-icon-size: 22px; }
.text { flex: 1 1 auto; min-width: 0; padding-top: 1px; }
.grp {
  font-size: var(--nsc-fs-group, 10.5px); font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase;
  color: var(--nsc-accent); margin-bottom: 1px;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.trow { display: flex; align-items: baseline; gap: 8px; }
.ttl {
  flex: 1 1 auto; min-width: 0; font-size: var(--nsc-fs-title, 14px); font-weight: 600; color: var(--primary-text-color);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
.time { flex: 0 0 auto; font-size: 12px; color: var(--secondary-text-color); }
.trow .gmark { flex: 0 0 auto; align-self: center; width: 8px; height: 8px; border-radius: 50%; background: var(--nsc-accent); }
.msg {
  margin-top: 2px; font-size: var(--nsc-fs-message, 13px); line-height: 1.35; color: var(--secondary-text-color);
  white-space: pre-line; word-break: break-word;
  display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: var(--nsc-lines, 2); overflow: hidden;
}
.msg[hidden] { display: none !important; }
.msg.scrolling { display: block; -webkit-line-clamp: unset; max-height: calc(var(--nsc-lines, 2) * 1.35em); }
.msg.scrolling .mi { display: block; animation: nsc-scroll var(--nsc-scroll-dur, 8s) ease-in-out infinite alternate; }
.item.full .msg { display: block; -webkit-line-clamp: unset; max-height: none; }
.stack.compact .item:not(.full) .actions:not(.snz) { display: none; }
.item.full .msg .mi, .item.behind .msg .mi { animation: none; }
@keyframes nsc-scroll {
  0%, 18% { transform: translateY(0); }
  82%, 100% { transform: translateY(var(--nsc-scroll-dist, 0px)); }
}
@media (prefers-reduced-motion: reduce) { .msg.scrolling .mi { animation: none; } }
/* Horizontal: one line that scrolls right to left like a ticker, with a copy following so it loops seamlessly. */
.msg.hline { display: block; -webkit-line-clamp: unset; white-space: nowrap; overflow: hidden; max-height: none; }
.msg.hline .mi, .msg.hline .mi2 { display: inline-block; white-space: nowrap; }
.msg.hline .mi2 { margin-left: 32px; }
.msg.marquee {
  -webkit-mask-image: linear-gradient(to right, #000 calc(100% - 20px), transparent);
  mask-image: linear-gradient(to right, #000 calc(100% - 20px), transparent);
}
.msg.marquee .mi, .msg.marquee .mi2, .msg.scrolling .mi { will-change: transform; }

.ibtns { display: flex; gap: 6px; flex: 0 0 auto; margin: -2px -2px 0 0; }
.ib {
  all: unset; box-sizing: border-box; cursor: pointer;
  width: 28px; height: 28px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center;
  color: var(--secondary-text-color); background: var(--nsc-chip);
}
.ib ha-icon { --mdc-icon-size: 16px; }

.actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; padding-left: 50px; }
.act {
  all: unset; box-sizing: border-box; cursor: pointer;
  display: inline-flex; align-items: center; justify-content: center; gap: 6px;
  flex: 1 1 0; min-width: 0; padding: 7px 10px; border-radius: 12px;
  font-size: 13px; font-weight: 600; white-space: nowrap;
  color: var(--primary-text-color); background: rgba(var(--rgb-primary-text-color, 255, 255, 255), 0.12);
  transition: background 150ms ease, transform 120ms ease;
}
.act span { overflow: hidden; text-overflow: ellipsis; }
.act.confirm { background: var(--nsc-accent); color: #fff; }
.act.busy { opacity: 0.6; cursor: progress; }
.act.busy ha-icon { animation: nsc-busy 0.9s ease-in-out infinite alternate; }
@keyframes nsc-busy { to { opacity: 0.35; } }
@media (prefers-reduced-motion: reduce) { .act.busy ha-icon { animation: none; } }
.act.failed { background: var(--nsc-critical); color: #fff; }
.act ha-icon { --mdc-icon-size: 18px; flex: 0 0 auto; }
.actions.snz { padding-left: 0; flex-wrap: nowrap; align-items: flex-start; }
.snz .opts { display: flex; flex-wrap: wrap; gap: 8px; flex: 1 1 auto; min-width: 0; }
.snz .act { flex: 0 1 auto; padding: 7px 12px; }
.snz .act.cancel { flex: 0 0 auto; padding: 7px; }
.act:active, .ib:active, .hbtn:active { transform: scale(0.96); }

.gh {
  --nsc-accent: var(--nsc-info);
  position: absolute; top: 0; left: 0; right: 0; box-sizing: border-box;
  display: flex; align-items: center; gap: 8px; padding: 0 4px; min-height: 28px;
  transform: translate3d(var(--px, 0px), var(--y, 0px), 0);
  transition: transform var(--nsc-duration) var(--nsc-ease), opacity 250ms ease;
}
.gh.off { opacity: 0; pointer-events: none; }
.gh .hbtn.fold, .gh .hbtn.gclear { padding: 4px 6px; }
.gh .hbtn.gclear.confirm { padding: 4px 10px; }
.item.ingroup .grp { display: none; }
.gh .gdot { width: 8px; height: 8px; border-radius: 50%; background: var(--nsc-accent); flex: 0 0 auto; }
.gh .gname {
  flex: 1 1 auto; min-width: 0; cursor: pointer;
  font-size: calc(var(--nsc-fs-group, 10.5px) + 1.5px); font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; color: var(--nsc-accent);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}

.empty {
  padding: 14px; text-align: center; font-size: 13px; color: var(--secondary-text-color);
  border-radius: var(--nsc-radius); border: var(--nsc-border);
  background: linear-gradient(var(--nsc-card-bg, transparent), var(--nsc-card-bg, transparent)), var(--nsc-bg);
  backdrop-filter: var(--nsc-blur); -webkit-backdrop-filter: var(--nsc-blur);
}
.empty[hidden] { display: none; }
`;

// ---------- card ----------

class NotificationStackCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._items = new Map();
    this._heads = new Map();
    this._alerts = [];
    this._blocks = [];
    this._pn = {};
    this._pnSub = null;
    this._pnFailed = false;
    this._busy = new Map(); // "alertId:button" -> token of the request in flight
    this._requests = new Set(); // {id, ended} per pending dismissal: a button's request, or an X or swipe sliding out
    this._parked = new Set(); // late dismissals that met a changed record off the page: settled on the next hass
    this._fresh = false; // states came from a hass received since the card last left the page
    this._failed = null; // "alertId:button" that just failed, shown briefly
    this._sig = '';
    this._snoozedCount = 0;
    this._drag = null;
    this._suppressClick = false;
    this._lastW = 0;
    this._jinja = new Map(); // template + variables -> {unsub, result, error}, while an alert uses it
    this._onOutside = (ev) => {
      if (!ev.composedPath().includes(this)) this._minimize();
    };
    this._onNav = () => this._minimize();
    // Another card on this page (nsc-store) or another tab (storage) changed dismiss/snooze memory.
    this._onStore = (ev) => {
      const key = ev.type === 'storage' ? ev.key : ev.detail?.key;
      if (ev.detail?.src === this || !this._keys || (key !== this._keys.dismissed && key !== this._keys.snoozed)) return;
      // Another tab may have newer states than this one (a background tab's connection can be suspended): its records
      // hide their alerts now, and are judged on this tab's next hass.
      if (ev.type === 'storage') this._fresh = false;
      this._dismissed = readStore(this._keys.dismissed);
      this._snoozed = readStore(this._keys.snoozed);
      this._refresh();
    };
    this._tplListener = (dash) => {
      if (this._tplData?.some((t) => t.dashboard === dash) || this._tplErrors?.length) this._loadTemplates();
    };
  }

  static getConfigElement() {
    return document.createElement('notification-stack-card-editor');
  }

  static getStubConfig() {
    return { title: 'Notifications', persistent_notifications: true, alerts: [] };
  }

  getCardSize() {
    return Math.max(1, Math.min(4, this._alerts.length || 1));
  }

  getGridOptions() {
    return { columns: 12, min_columns: 4 };
  }

  setConfig(config) {
    if (!isObj(config)) throw new Error('Invalid configuration');
    this._raw = config;
    const cfg = { ...DEFAULTS, ...config };
    // Older option names keep working.
    cfg.when_empty = oneOf(config.when_empty, EMPTY_MODES, config.hide_when_empty === false ? 'show' : 'hide');
    cfg.snoozed_position = oneOf(
      config.snoozed_position,
      SNOOZED_POSITIONS,
      config.show_snoozed === false ? 'hidden' : 'buttons'
    );
    cfg.count_position = oneOf(config.count_position, COUNT_POSITIONS, 'right');
    cfg.scroll_direction = oneOf(config.scroll_direction, SCROLL_DIRECTIONS, 'vertical');
    cfg.keep_expanded = keepExpandedOf(config.keep_expanded);
    cfg.layout = oneOf(config.layout, LAYOUTS, 'vertical');
    cfg.expand_to = oneOf(config.expand_to, EXPAND_TO, 'right');
    this._config = cfg;

    const key = cfg.storage_key || 'default';
    // Remembered height is per layout, so two copies of the card with different layouts don't overwrite each other.
    const layout = ['collapsed_height', 'max_peek', 'peek_offset', 'compact', 'message_lines', 'title_font_size',
      'message_font_size', 'group_label', 'card_style', 'width', 'show_time'].map((k) => String(cfg[k] ?? '')).join('|') +
      (cfg.message_overflow === 'scroll' && cfg.scroll_direction === 'horizontal' ? '|h' : '') +
      (cfg.layout === 'horizontal' ? `|side:${cfg.expand_to}` : '');
    let hash = 0;
    for (const ch of layout) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
    const layoutId = (hash >>> 0).toString(36);
    // Heights remembered before 0.7.1 could include an opened card, so they start fresh under a new key.
    try {
      window.localStorage.removeItem(`nsc-height:${key}:${layoutId}`);
    } catch (_) {
      /* blocked storage */
    }
    this._keys = {
      dismissed: `nsc-dismissed:${key}`,
      snoozed: `nsc-snoozed:${key}`,
      height: `nsc-height:${key}:2:${layoutId}`,
    };
    this._dismissed = readStore(this._keys.dismissed);
    this._snoozed = readStore(this._keys.snoozed);
    this._reserveH = Number(readStore(this._keys.height).h) || 0;

    // Keep already-loaded templates while the list is unchanged (editor typing), so their alerts don't flicker.
    const refsKey = JSON.stringify([toList(cfg.templates), cfg.template_name]);
    if (refsKey !== this._tplRefsKey || !this._tplData) {
      this._tplData = [];
      this._tplErrors = [];
    }
    this._tplRefsKey = refsKey;
    this._tplRequested = false;
    this._rebuildDefinition();

    this._pnFailed = false;
    if (!cfg.persistent_notifications) this._unsubscribePN();
    // Buttons are rebuilt, so a request from before can't mark the new ones busy or failed.
    this._busy = new Map();
    this._failed = null;
    clearTimeout(this._failTimer);

    this._expanded = false;
    this._openGroups = new Set();
    this._snoozeOpen = null;
    this._confirming = null;
    this._sig = '';
    this._build();
    this._maybeSubscribe();
    this._loadTemplates();
    this._update();
  }

  set hass(hass) {
    this._hass = hass;
    // Every hass Home Assistant sends is current, so the card can judge dismiss/snooze memory again. Off the page
    // (a card that hid itself still gets hass) it hears no store events, so it rereads the memory first.
    this._fresh = true;
    if (!this.isConnected && this._keys) {
      this._dismissed = readStore(this._keys.dismissed);
      this._snoozed = readStore(this._keys.snoozed);
    }
    this._maybeSubscribe();
    if (!this._tplRequested) this._loadTemplates();
    this._inHass = true;
    try {
      this._update();
      if (this._parked.size) this._settleParked();
    } finally {
      this._inHass = false;
    }
  }

  get hass() {
    return this._hass;
  }

  connectedCallback() {
    this._pnFailed = false;
    this._maybeSubscribe();
    TemplateStore.listeners.add(this._tplListener);
    window.addEventListener('nsc-store', this._onStore);
    window.addEventListener('storage', this._onStore);
    if (!this._timer) this._timer = setInterval(() => this._refresh(), 60000);
    // Off the page it didn't hear about other cards' dismissals and snoozes, so it catches up first.
    if (this._keys) {
      this._dismissed = readStore(this._keys.dismissed);
      this._snoozed = readStore(this._keys.snoozed);
    }
    // Back on the page (a view or pop-up opened again): templates subscribe again and the text catches up.
    // Unless it got hass while away, its states are the ones from when it left: until the next hass it only
    // reads dismiss/snooze memory, since a newer record from another card would look ended to it.
    if (this._hass && this._config) this._refresh();
    if (this._stack) requestAnimationFrame(() => this._layout());
  }

  disconnectedCallback() {
    this._watchOutside(false);
    clearInterval(this._timer);
    this._timer = null;
    [this._acTimer, this._confirmTimer, this._wakeTimer, this._failTimer].forEach(clearTimeout);
    this._fresh = false;
    this._failed = null;
    TemplateStore.listeners.delete(this._tplListener);
    window.removeEventListener('nsc-store', this._onStore);
    window.removeEventListener('storage', this._onStore);
    // A card that hid itself keeps listening for persistent notifications (Home Assistant takes it off the page).
    if (!this.hidden) this._unsubscribePN();
    // Templates stop while the card is off the page. Their last text stays until Home Assistant answers again.
    // Text is remembered per alert, with the tokens of the incident it was rendered for. A subscription that hasn't
    // answered yet (the card was put back a moment ago) keeps the text remembered before.
    const last = new Map();
    this._jinjaUses?.forEach((u, rk) => {
      const j = this._jinja.get(u.key);
      const live = j && j.result !== undefined && !j.error;
      const rem = live ? j.seen?.has(rk) && { key: u.key, text: j.result, tokens: j.seen.get(rk) } : this._jinjaLast?.get(rk);
      if (rem) last.set(rk, rem);
    });
    this._jinjaLast = last;
    this._dropJinja(new Set());
    // A card that hid itself is taken off the page: a snooze running out still brings it back.
    if (this.hidden) this._scheduleWake();
  }

  _refresh() {
    this._sig = '';
    this._update();
  }

  // ---------- definition (templates + local) ----------

  _loadTemplates() {
    // A new request (or none at all) makes any request still in flight stale.
    const token = (this._tplToken = (this._tplToken || 0) + 1);
    const own = this._config.template_name;
    const refs = toList(this._config.templates).filter((r) => {
      const p = parseTemplateRef(r);
      return p && !(own && p.name === own && p.dashboard === dashKey(currentDashboard()));
    });
    if (!this._hass?.callWS) return;
    this._tplRequested = true;
    if (!refs.length) return;
    TemplateStore.watch(this._hass);
    Promise.all(
      refs.map((r) => TemplateStore.resolve(this._hass, r).catch((e) => ({ error: String(e?.message || e), ref: r })))
    ).then((res) => {
      if (token !== this._tplToken) return;
      this._tplData = res.filter((x) => !x.error);
      this._tplErrors = res.filter((x) => x.error);
      this._tplErrors.forEach((e) => console.warn(`notification-stack-card: ${e.error}`));
      this._rebuildDefinition();
      this._refresh();
    });
  }

  /**
   * Merge template groups/alerts/snooze options with this card's own; the card's own win, and between
   * templates the later one wins when IDs match.
   */
  _rebuildDefinition() {
    const groups = new Map();
    const tplRules = new Map();
    let tplSnooze;
    this._tplData.forEach((t, ti) => {
      t.groups.forEach((g) => groups.set(g.id, g));
      t.alerts.forEach((r, i) => {
        const id = r.id ? String(r.id) : `t${ti}r${i}`;
        tplRules.delete(id);
        tplRules.set(id, { ...r, __id: id });
      });
      if (!tplSnooze && normalizeSnooze(t.snooze_options).length) tplSnooze = normalizeSnooze(t.snooze_options);
    });
    normalizeGroups(this._raw.groups).forEach((g, id) => groups.set(id, g));
    const local = toList(this._raw.alerts)
      .filter(isObj)
      .map((r, i) => ({ ...r, __id: r.id ? String(r.id) : `r${i}` }));
    const localIds = new Set(local.map((r) => r.__id));
    this._groups = groups;
    this._rules = [...[...tplRules.values()].filter((r) => !localIds.has(r.__id)), ...local];
    const own = normalizeSnooze(this._raw.snooze_options);
    this._snoozeOptions = own.length ? own : tplSnooze || DEFAULT_SNOOZE;
  }

  // ---------- persistent notifications ----------

  _maybeSubscribe() {
    if (!this._config?.persistent_notifications || !this._hass?.connection) return;
    // A card that hid itself is off the page but still listens, so a new notification can bring it back.
    if (this._pnSub || this._pnFailed || (!this.isConnected && !this.hidden)) return;
    this._pnSub = this._hass.connection.subscribeMessage((msg) => this._onPN(msg), {
      type: 'persistent_notification/subscribe',
    });
    this._pnSub.catch((err) => {
      console.warn('notification-stack-card: persistent notification subscription failed', err);
      this._pnSub = null;
      this._pnFailed = true;
    });
  }

  _unsubscribePN() {
    if (!this._pnSub) return;
    this._pnSub.then((unsub) => unsub && unsub()).catch(() => {});
    this._pnSub = null;
    this._pn = {};
  }

  _onPN(msg) {
    const n = (msg && msg.notifications) || {};
    if (msg?.type === 'current') this._pn = { ...n };
    else if (msg?.type === 'removed') Object.keys(n).forEach((id) => delete this._pn[id]);
    else this._pn = { ...this._pn, ...n };
    // Off the page (a card that hid itself) it hears no store events, so it rereads the memory first, as on hass.
    if (!this.isConnected && this._keys) {
      this._dismissed = readStore(this._keys.dismissed);
      this._snoozed = readStore(this._keys.snoozed);
    }
    this._refresh();
  }

  // ---------- rules ----------

  /**
   * `shown` (optional) gives the value as Home Assistant displays it ("Clear" for a sensor that is "off"),
   * so a rule may use either the raw value or the displayed one.
   */
  _test(val, c, shown) {
    if (val === undefined || val === null) return false; // missing attribute
    const hasState = c.state !== undefined;
    const hasNot = c.state_not !== undefined;
    const hasNum = c.above !== undefined || c.below !== undefined;
    const s = String(val);
    // States match regardless of case and surrounding spaces ("Unlocked" = "unlocked").
    const key = s.trim().toLowerCase();
    let shownKey;
    const shownOf = () => {
      if (shownKey === undefined) shownKey = String((typeof shown === 'function' ? shown() : shown) ?? '').trim().toLowerCase();
      return shownKey;
    };
    const listed = (list) =>
      toList(list).some((x) => {
        const k = String(x).trim().toLowerCase();
        return k === key || (shown !== undefined && k !== '' && k === shownOf());
      });
    if (hasState) {
      if (!listed(c.state)) return false;
    } else {
      if (UNAVAILABLE.includes(key)) return false;
      if (!hasNot && !hasNum && key !== 'on') return false;
    }
    if (hasNot && listed(c.state_not)) return false;
    if (hasNum) {
      if (s.trim() === '') return false;
      const n = Number(val);
      if (!Number.isFinite(n)) return false;
      if (c.above !== undefined && !(n > Number(c.above))) return false;
      if (c.below !== undefined && !(n < Number(c.below))) return false;
    }
    return true;
  }

  /** The state or attribute as Home Assistant displays it, computed only when a rule needs it. */
  _shown(so, attribute) {
    return () => {
      try {
        if (attribute) return this._hass.formatEntityAttributeValue?.(so, attribute) ?? so.attributes[attribute];
        return this._hass.formatEntityState ? this._hass.formatEntityState(so) : so.state;
      } catch (_) {
        return attribute ? so.attributes[attribute] : so.state;
      }
    };
  }

  /** The entity's name as Home Assistant shows it; friendly_name on frontends without formatEntityName. */
  _entityName(so) {
    try {
      const n = this._hass.formatEntityName?.(so);
      if (n) return n;
    } catch (_) {
      /* older frontend */
    }
    return so.attributes.friendly_name;
  }

  _conditionsPass(conds) {
    return toList(conds).every((c) => {
      const so = c && this._hass.states[c.entity];
      if (!so) return false;
      return this._test(c.attribute ? so.attributes[c.attribute] : so.state, c, this._shown(so, c.attribute));
    });
  }

  _viewerPerson() {
    const uid = this._hass.user?.id;
    if (!uid) return '';
    // A miss isn't remembered, so a person linked to this user later is found without a reload.
    if (this._viewer?.uid !== uid || !this._viewer.id || this._hass.states[this._viewer.id]?.attributes.user_id !== uid) {
      const id = Object.keys(this._hass.states).find(
        (e) => e.startsWith('person.') && this._hass.states[e].attributes.user_id === uid
      );
      this._viewer = { uid, id: id || '' };
    }
    return this._viewer.id;
  }

  /** Zone limit for a group. With no known person the alert shows rather than silently hiding. */
  _zoneAllows(g) {
    const zones = toList(g?.zones);
    if (!zones.length) return true;
    const person = this._hass.states[g.zone_person || this._config.zone_person || this._viewerPerson()];
    if (!person) return true;
    const inside = zones.some((z) => personInZone(person, z, this._hass.states));
    return g.zone_mode === 'outside' ? !inside : inside;
  }

  _quietBlocks(g, severity, now) {
    if (!g || !inQuietHours(g.quiet_hours, now)) return false;
    return !(severity === 'critical' && g.quiet_hours.allow_critical !== false);
  }

  _fill(tpl, ctx) {
    const { so } = ctx;
    return String(tpl ?? '').replace(/\{(\w+)(?::([^}]+))?\}/g, (m, key, arg) => {
      switch (key) {
        case 'name':
          return ctx.name;
        case 'names':
          return ctx.names;
        case 'count':
          return String(ctx.count);
        case 'state':
          try {
            return this._hass.formatEntityState ? this._hass.formatEntityState(so) : so.state;
          } catch (_) {
            return so.state;
          }
        case 'value':
          return so.state;
        case 'since':
          return relTime(so.last_changed, true);
        case 'attr': {
          const v = arg ? so.attributes[arg] : undefined;
          return v === undefined || v === null ? '' : String(v);
        }
        default:
          return m;
      }
    });
  }

  /**
   * A title or message that is a Home Assistant template. Home Assistant renders it and sends a new result
   * whenever it changes, for as long as an alert uses it. The template gets `entity`, `entities`, `name`,
   * `names` and `count`. Until the first result it shows `fallback`; if it can't be rendered, the text as written.
   */
  _jinjaText(tpl, ctx, fallback) {
    const variables = { entity: ctx.entity, entities: ctx.entities, name: ctx.name, names: ctx.names, count: ctx.count };
    const key = JSON.stringify([tpl, variables]);
    // Per alert as well: two alerts can share one template (and one subscription) but not remembered text.
    const rk = `${ctx.id}\u0001${key}`;
    this._jinjaUsed?.add(key);
    this._jinjaUses?.set(rk, { key, tokens: ctx.tokens });
    // Text remembered from before a reattach shows only for the same incident; a new one waits for Home Assistant.
    const rem = this._jinjaLast?.get(rk);
    const last = rem && sameSet(rem.tokens, ctx.tokens) ? rem.text : fallback;
    // Only a card on the page subscribes; one that was removed would never unsubscribe.
    const j = this._jinja.get(key) || (this.isConnected ? this._subscribeJinja(key, tpl, variables) : null);
    if (!j) return last;
    if (j.error) return tpl;
    return j.result ?? last;
  }

  /** Remembered text for a template is forgotten once Home Assistant answers it again. */
  _forgetJinja(key) {
    this._jinjaLast?.forEach((v, rk) => v.key === key && this._jinjaLast.delete(rk));
  }

  _subscribeJinja(key, template, variables) {
    const j = { result: undefined, error: '', unsub: null, dropped: false };
    this._jinja.set(key, j);
    const fail = (message) => {
      if (j.dropped) return;
      j.error = message;
      this._forgetJinja(key);
      console.warn(`notification-stack-card: template couldn't be rendered (${message}): ${template}`);
      this._refresh();
    };
    const conn = this._hass?.connection;
    if (!conn?.subscribeMessage) {
      j.error = 'no connection';
      return j;
    }
    const onMessage = (msg) => {
      if (j.dropped || !msg) return;
      if ('result' in msg) {
        const r = msg.result;
        j.result = typeof r === 'string' ? r : r === null || r === undefined ? '' : typeof r === 'object' ? JSON.stringify(r) : String(r);
        j.error = '';
        // The incident each alert using it had when this result arrived: only those remember it.
        j.seen = new Map();
        this._jinjaUses?.forEach((u, rk) => u.key === key && j.seen.set(rk, u.tokens));
        this._forgetJinja(key);
        this._refresh();
      } else if (msg.error) {
        if (msg.level === 'ERROR') fail(msg.error);
        else console.warn(`notification-stack-card: template warning (${msg.error}): ${template}`);
      }
    };
    let sub;
    try {
      sub = conn.subscribeMessage(onMessage, { type: 'render_template', template, variables, report_errors: true });
    } catch (e) {
      sub = Promise.reject(e);
    }
    Promise.resolve(sub)
      .then((unsub) => {
        if (j.dropped) Promise.resolve(unsub?.()).catch(() => {});
        else j.unsub = unsub;
      })
      .catch((e) => fail(String(e?.message || e?.code || e)));
    return j;
  }

  /** Stop the templates not in `keep`. */
  _dropJinja(keep) {
    for (const [key, j] of this._jinja) {
      if (keep.has(key)) continue;
      j.dropped = true;
      try {
        Promise.resolve(j.unsub?.()).catch(() => {});
      } catch (_) {
        /* already closed */
      }
      this._jinja.delete(key);
    }
  }

  /** Settings a rule inherits from its group (rule values win). */
  _inherit(rule, g) {
    const severity = validSeverity(rule.severity) || validSeverity(g?.severity) || 'info';
    const dismissible = (rule.dismissible ?? g?.dismissible) !== false;
    return {
      severity,
      dismissible,
      snoozable: (rule.snoozable ?? g?.snoozable ?? dismissible) !== false,
      icon: rule.icon || g?.icon,
      color: cssColor(rule.color ?? g?.color),
      bg: cssColor(rule.background_color ?? g?.background_color),
      fg: cssColor(rule.text_color ?? g?.text_color),
      tap_action: rule.tap_action ?? g?.tap_action,
      actions: toList(rule.actions ?? g?.actions),
      snooze_options: normalizeSnooze(rule.snooze_options).length ? rule.snooze_options : g?.snooze_options,
      group: g ? g.id : '',
      groupName: g && g.show_name !== false ? g.name || '' : '',
    };
  }

  _computeAlerts() {
    const hass = this._hass;
    const cfg = this._config;
    const now = new Date();
    const filter = toList(cfg.show_groups).map(String);
    const listed = (g) => !filter.length || (g ? filter.includes(g.id) : cfg.show_ungrouped !== false);
    const groupOk = (g) => !g?.conditions || this._conditionsPass(g.conditions);
    const out = [];
    this._jinjaUsed = new Set();
    this._jinjaUses = new Map(); // alert + template -> {key, tokens}, for remembered text
    // Every alert ID this card's rules can produce. A dismissal ends only for one of these, so a card never
    // ends another card's dismissals on a shared storage_key.
    const checked = new Set();

    for (const rule of this._rules) {
      const g = rule.group ? this._groups.get(String(rule.group)) : undefined;
      const base = this._inherit(rule, g);
      // The group filter, zones and quiet hours only hide an alert: the rule is still checked, so conditions
      // turning off and on while it's hidden still count as something new.
      const hidden = !listed(g) || !this._zoneAllows(g) || this._quietBlocks(g, base.severity, now);
      const ents = (rule.entities ? toList(rule.entities) : toList(rule.entity)).map((e) =>
        typeof e === 'string' ? { entity: e } : e || {}
      );
      // A combined alert's ID names its entities, so two different combined alerts with the same id (or two
      // unnamed ones, both r0) never share dismiss/snooze memory; identical ones (one template, two cards) still do.
      const combinedId = rule.combine && `${rule.__id}:combined~${entityList(ents.map((e) => e.entity).filter(Boolean))}`;
      if (combinedId) checked.add(combinedId);
      else ents.forEach((ent) => ent.entity && checked.add(`${rule.__id}:${ent.entity}`));
      if (!groupOk(g)) continue;
      if (rule.conditions && !this._conditionsPass(rule.conditions)) continue;

      const hits = [];
      for (const ent of ents) {
        const so = ent.entity && hass.states[ent.entity];
        if (!so) continue;
        if (!this._test(rule.attribute ? so.attributes[rule.attribute] : so.state, rule, this._shown(so, rule.attribute))) continue;
        hits.push({ ent, so, name: ent.name || this._entityName(so) || ent.entity });
      }
      if (!hits.length) continue;

      const make = (id, list) => {
        const lead = list[0];
        const multi = list.length > 1;
        const names = joinNames(list.map((h) => h.name));
        const tokens = list.map((h) => `${h.ent.entity}@${h.so.last_changed}`);
        const ctx = {
          id,
          tokens,
          so: lead.so,
          name: multi ? names : lead.name,
          names,
          count: list.length,
          entity: lead.ent.entity,
          entities: list.map((h) => h.ent.entity),
        };
        const tTpl = (multi && rule.combined_title) || rule.title || '{name}';
        const mTpl = multi && rule.combined_message !== undefined ? rule.combined_message : rule.message ?? '{state}';
        // Jinja text is rendered by Home Assistant; until the first answer the title shows the name.
        const text = (tpl, fallback) => (isJinja(tpl) ? this._jinjaText(tpl, ctx, fallback) : this._fill(tpl, ctx));
        return {
          ...base,
          id,
          kind: 'entity',
          entity: lead.ent.entity,
          icon: lead.ent.icon || base.icon || lead.so.attributes.icon || DEFAULT_ICONS[base.severity],
          title: text(tTpl, ctx.name),
          message: text(mTpl, ''),
          ts: lead.so.last_changed,
          tokens,
          hidden,
        };
      };

      if (rule.combine) {
        hits.sort((a, b) => timeOf(b.so.last_changed) - timeOf(a.so.last_changed));
        out.push(make(combinedId, hits));
      } else {
        hits.forEach((h) => out.push(make(`${rule.__id}:${h.ent.entity}`, [h])));
      }
    }

    if (cfg.persistent_notifications) {
      const g = cfg.persistent_group ? this._groups.get(String(cfg.persistent_group)) : undefined;
      const base = this._inherit({ severity: this._raw.persistent_severity, icon: this._raw.persistent_icon }, g);
      // Like rules, the group filter, zones and quiet hours only hide them; the group's conditions leave them out,
      // and turning off and on again makes them new (ends a snooze, stops a request from dismissing).
      const hidden = !listed(g) || !this._zoneAllows(g) || this._quietBlocks(g, base.severity, now);
      const conditionsOk = groupOk(g);
      for (const n of Object.values(this._pn)) {
        if (!n || !n.notification_id) continue;
        checked.add(`pn:${n.notification_id}`);
        if (!conditionsOk) continue;
        out.push({
          ...base,
          id: `pn:${n.notification_id}`,
          kind: 'pn',
          hidden,
          notification_id: n.notification_id,
          icon: base.icon || DEFAULTS.persistent_icon,
          title: stripMd(n.title) || 'Notification',
          message: stripMd(n.message),
          ts: n.created_at,
          dismissible: true,
          tokens: [`pn@${n.created_at}`],
        });
      }
    }

    // The same key twice (duplicate IDs in YAML) would share one card: keep the first.
    const active = new Map();
    for (let i = 0; i < out.length; i += 1) {
      if (!active.has(out[i].id)) active.set(out[i].id, out[i]);
      else {
        if (!this._dupWarned) console.warn(`notification-stack-card: duplicate alert "${out[i].id}"; give each alert its own id`);
        this._dupWarned = true;
        out.splice(i--, 1);
      }
    }

    // Dismissed / snoozed: hidden while every current token was already seen.
    const nowMs = now.getTime();
    const covered = (seen, a) => Array.isArray(seen) && a.tokens.every((t) => seen.includes(t));
    // A dismissal ends when its alert comes with something new, or this card's rule for it was checked and
    // nothing matched. Records this card can't produce belong to another card (or a removed alert) and are left.
    // Until a hass arrives after the card comes back on the page, its states are the ones from when it left: nothing
    // ends on what it sees then, and the records still hide their alerts. A card fed while off the page (one that hid
    // itself) is up to date. A record is ended or changed only if it's still the one stored (see mergeStore).
    // Off the page, only the hass just received counts: a wake or another update there may run on states from
    // before the card's view was hidden (a card that hid itself stops getting hass when its view is left). It stays
    // that way until the next hass, even once it's back on the page.
    if (!this.isConnected && !this._inHass) this._fresh = false;
    const stale = !this._fresh;
    // A Home Assistant notification's own token comes from its subscription, not from hass, so it's always current:
    // one sent again with the same ID (a new created_at) ends its snooze at once, even on a card that isn't current.
    const ended = (seen, id, a) => (a ? (!stale || a.kind === 'pn') && !covered(seen, a) : !stale && checked.has(id));
    const dIds = [];
    const sIds = [];
    const dBased = {};
    const sBased = {};
    this._checked = checked;
    // An alert whose rule was checked and didn't match has ended: a request started before then doesn't dismiss
    // what comes next (conditions off and on make a new incident without the entity changing).
    this._requests.forEach((q) => checked.has(q.id) && !active.has(q.id) && (q.ended = true));
    // Every alert as defined now, including hidden, dismissed and snoozed ones (see _onActionButton).
    this._model = active;
    // A dismissal waiting for fresh states stops hiding its alert once it can't apply (another storage_key, an alert
    // edited to be non-dismissible or ended); it would be dropped on the next hass anyway.
    this._parked.forEach((p) => {
      if (p.ok()) return;
      this._parked.delete(p);
      this._requests.delete(p.request);
    });
    // Combined alerts remembered by 0.9.2 and earlier ("id:combined") aren't carried over: those records don't
    // say which card or entities they belonged to, so they're ignored and the alert shows once more.
    for (const id of Object.keys(this._dismissed)) {
      if (ended(this._dismissed[id], id, active.get(id))) {
        dBased[id] = JSON.stringify(this._dismissed[id]);
        delete this._dismissed[id];
        dIds.push(id);
      }
    }
    for (const id of Object.keys(this._snoozed)) {
      const s = this._snoozed[id];
      const a = active.get(id);
      sBased[id] = JSON.stringify(s);
      // Arrival/conditions snoozes arm once the event isn't happening, then end when it happens.
      const met = s && !stale ? this._snoozeEventMet(s) : null;
      if (met === false && !s.armed) {
        s.armed = true;
        sIds.push(id);
      }
      // Like a dismissal, a snooze ends when its alert comes with something new or stopped matching.
      if (!s || !(s.until > nowMs) || ended(s.tokens, id, a) || (met && s.armed)) {
        delete this._snoozed[id];
        sIds.push(id);
      }
    }
    if (dIds.length) this._dismissed = mergeStore(this._keys.dismissed, this._dismissed, dIds, this, dBased);
    if (sIds.length) this._snoozed = mergeStore(this._keys.snoozed, this._snoozed, sIds, this, sBased);

    let snoozed = 0;
    const visible = out.filter((a) => {
      if (a.hidden) return false;
      if (this._dismissed[a.id]) return false;
      if (this._parked.size && [...this._parked].some((p) => p.alert.id === a.id)) return false;
      if (this._snoozed[a.id]) {
        snoozed += 1;
        return false;
      }
      return true;
    });
    this._snoozedCount = snoozed;
    this._scheduleWake();
    // Templates no alert uses any more stop updating, and their remembered text is forgotten: when the alert comes
    // back, it waits for Home Assistant like the first time.
    this._dropJinja(this._jinjaUsed);
    this._jinjaLast?.forEach((_, rk) => {
      if (!this._jinjaUses.has(rk)) this._jinjaLast.delete(rk);
    });
    // An alert that stopped using a template (conditions off) no longer counts as having seen its result, even
    // while another alert keeps the subscription: when it comes back, it waits for Home Assistant.
    this._jinja.forEach((j) => j.seen?.forEach((_, rk) => this._jinjaUses.has(rk) || j.seen.delete(rk)));

    visible.sort((a, b) => {
      if (cfg.sort !== 'time') {
        const d = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
        if (d) return d;
      }
      return timeOf(b.ts) - timeOf(a.ts);
    });
    return visible;
  }

  /**
   * Expanded-list blocks: a single alert, a group's alerts folded into a sub-stack, or (`stack: false`, or the card's
   * `group_stacks: false`) a group's alerts listed open under its heading (`open`). Either way a group with 2+ showing
   * alerts sits together, where its first alert would be. A listed group with `show_header: false` stays as single alerts.
   */
  _makeBlocks(alerts) {
    const listAll = this._config.group_stacks === false;
    const counts = new Map();
    alerts.forEach((a) => a.group && counts.set(a.group, (counts.get(a.group) || 0) + 1));
    const blocks = [];
    const byGroup = new Map();
    for (const a of alerts) {
      const g = a.group && this._groups.get(a.group);
      const listed = g && (listAll || g.stack === false);
      if (g && counts.get(a.group) > 1 && (!listed || g.show_header !== false)) {
        let b = byGroup.get(a.group);
        if (!b) {
          b = { gid: a.group, g, alerts: [], open: !!listed };
          byGroup.set(a.group, b);
          blocks.push(b);
        }
        b.alerts.push(a);
      } else blocks.push({ alerts: [a] });
    }
    // With one group and nothing else, folding it would make the opened list look like the closed stack.
    if (blocks.length === 1 && blocks[0].gid && !blocks[0].open) return alerts.map((a) => ({ alerts: [a] }));
    return blocks;
  }

  /** Whether a block shows open under its heading: a listed group, or a sub-stack the user opened. */
  _isOpen(b) {
    return !!b.gid && (b.open || this._openGroups.has(b.gid));
  }

  _scheduleWake() {
    clearTimeout(this._wakeTimer);
    // Off the page it waits until the card is back, unless it hid itself: a snooze running out should bring it back
    // on time. Off the page that wake only ends snoozes whose time is up (see `stale` in _computeAlerts).
    if (!this.isConnected && !this.hidden) return;
    const ends = Object.values(this._snoozed).map((s) => s.until).filter(Number.isFinite);
    if (!ends.length) return;
    const wait = Math.min(Math.max(500, Math.min(...ends) - Date.now() + 500), 2147483000);
    this._wakeTimer = setTimeout(() => this._refresh(), wait);
  }

  // ---------- DOM ----------

  _build() {
    const cfg = this._config;
    const root = this.shadowRoot;
    root.innerHTML = `
      <style>${STYLE}</style>
      <style class="user-css"></style>
      <div class="wrap">
        <div class="header" hidden><div class="htitle"></div><div class="hbtns"></div></div>
        <div class="scroller"><div class="stack no-anim"></div></div>
        <div class="mbox">
          <button class="more down off" data-more="down" aria-label="More below"><ha-icon icon="mdi:chevron-down"></ha-icon></button>
          <button class="more side off" data-more="side" aria-label="More to the right"><ha-icon icon="mdi:chevron-right"></ha-icon></button>
        </div>
        <div class="footer" hidden></div>
        <div class="empty" hidden></div>
      </div>`;
    const $ = (s) => root.querySelector(s);
    $('.user-css').textContent = cfg.styles || '';
    this._wrap = $('.wrap');
    this._header = $('.header');
    this._footer = $('.footer');
    this._scroller = $('.scroller');
    this._stack = $('.stack');
    this._emptyEl = $('.empty');
    this._moreDown = $('.more.down');
    this._moreSide = $('.more.side');
    this._mbox = $('.mbox');
    this._items = new Map();
    this._heads = new Map();

    const make = (html) => {
      const t = document.createElement('template');
      t.innerHTML = html.trim();
      return t.content.firstChild;
    };
    this._titleEl = make('<span class="title"></span>');
    this._countEl = make('<span class="count"></span>');
    this._snzcBtn = make('<button class="hbtn snzc" hidden><ha-icon icon="mdi:bell-sleep"></ha-icon><span></span></button>');
    this._clearBtn = make('<button class="hbtn clear" hidden></button>');
    this._lessBtn = make('<button class="hbtn less" hidden><ha-icon icon="mdi:chevron-up"></ha-icon><span>Show less</span></button>');

    // Header pieces are placed once per config.
    const titleRow = $('.htitle');
    const showHeader = cfg.show_header !== false;
    const snz = cfg.snoozed_position;
    if (showHeader && snz === 'before_title') titleRow.appendChild(this._snzcBtn);
    if (cfg.count_position === 'left') titleRow.appendChild(this._countEl);
    titleRow.appendChild(this._titleEl);
    if (cfg.count_position === 'right') titleRow.appendChild(this._countEl);
    if (showHeader && snz === 'after_title') titleRow.appendChild(this._snzcBtn);
    const ctrlHost = showHeader ? $('.hbtns') : this._footer;
    if ((!showHeader && snz !== 'hidden') || snz === 'buttons') ctrlHost.appendChild(this._snzcBtn);
    ctrlHost.append(this._clearBtn, this._lessBtn);

    const align = oneOf(cfg.header_align, ['left', 'center', 'right'], 'left');
    [this._header, this._footer].forEach((el) => {
      el.classList.add(`al-${align}`);
      el.style.paddingLeft = cssSize(cfg.header_padding_left);
      el.style.paddingRight = cssSize(cfg.header_padding_right);
    });
    const width = cssSize(cfg.width);
    this._wrap.style.width = width;
    this._wrap.style.marginLeft = width && cfg.card_align !== 'left' ? 'auto' : '0';
    this._wrap.style.marginRight = width && cfg.card_align !== 'right' ? 'auto' : '0';
    this.style.setProperty('--nsc-lines', String(Number(cfg.message_lines) || 2));
    [
      ['--nsc-fs-header', cfg.header_font_size],
      ['--nsc-fs-group', cfg.group_font_size],
      ['--nsc-fs-title', cfg.title_font_size],
      ['--nsc-fs-message', cfg.message_font_size],
    ].forEach(([prop, v]) => (cssSize(v) ? this.style.setProperty(prop, cssSize(v)) : this.style.removeProperty(prop)));
    const bg = cssColor(cfg.background_color);
    const fg = cssColor(cfg.text_color);
    [
      ['--nsc-card-bg', bg && bgAt(bg, cfg.background_opacity)],
      ['--primary-text-color', fg],
      ['--secondary-text-color', fg && dimText(fg)],
    ].forEach(([prop, v]) => (v ? this.style.setProperty(prop, v) : this.style.removeProperty(prop)));

    titleRow.addEventListener('click', (ev) => {
      if (ev.target.closest('.snzc')) return;
      if (this._alerts.length > 1) this._setExpanded(!this._expanded, true);
    });
    this._lessBtn.addEventListener('click', () => this._setExpanded(false, true));
    this._clearBtn.addEventListener('click', () => this._onClearAll());
    this._snzcBtn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      this._onUnsnoozeAll();
    });

    this._stack.addEventListener('click', (ev) => this._onClick(ev));
    this._moreDown.addEventListener('click', () => this._scrollMore(false));
    this._moreSide.addEventListener('click', () => this._scrollMore(true));
    this._stack.addEventListener('pointerdown', (ev) => this._onPointerDown(ev));
    this._stack.addEventListener('pointermove', (ev) => this._onPointerMove(ev));
    this._stack.addEventListener('pointerup', (ev) => this._onPointerUp(ev, false));
    this._stack.addEventListener('pointercancel', (ev) => this._onPointerUp(ev, true));

    // Side by side, a vertical wheel scrolls the row (unless the list also scrolls up and down).
    this._scroller.addEventListener(
      'wheel',
      (ev) => {
        const s = this._scroller;
        if (!s.classList.contains('hscroll') || ev.ctrlKey || Math.abs(ev.deltaY) <= Math.abs(ev.deltaX)) return;
        if (s.scrollHeight > s.clientHeight + 1) return;
        const max = s.scrollWidth - s.clientWidth;
        const next = Math.max(0, Math.min(max, s.scrollLeft + ev.deltaY));
        if (max <= 0 || next === s.scrollLeft) return; // at either end the page scrolls instead
        s.scrollLeft = next;
        ev.preventDefault();
      },
      { passive: false }
    );

    // The left-opening row starts scrolled to its end again in the new scroller.
    this._leftRow = false;
    this._fromRight = 0;
    // Remember how far the user scrolled from the right end of a left-opening row.
    this._scroller.addEventListener(
      'scroll',
      () => {
        if (this._leftRow) this._fromRight = Math.max(0, this._rowEnd() - this._scroller.clientWidth - this._scroller.scrollLeft);
        this._updateMore();
      },
      { passive: true }
    );
    if (this._ro) this._ro.disconnect();
    if (window.ResizeObserver) {
      // `keep_expanded: wide` follows the card's outer width (.wrap), which a scrollbar inside the list can't change,
      // so it can't flip back and forth at the breakpoint. The layout follows the scroller, the width notifications fill
      // (the stack can be wider when side by side). A zero width (hidden or removed) keeps the last one.
      this._ro = new ResizeObserver((entries) => {
        let layout = false;
        for (const e of entries) {
          // The stack growing or shrinking (and its height animating) only changes whether there's more to scroll to.
          if (e.target === this._stack) {
            this._updateMore();
            continue;
          }
          const w = e.contentRect?.width || 0;
          const outer = e.target === this._wrap;
          if (!w || w === (outer ? this._lastW : this._lastSW)) continue;
          if (outer) this._lastW = w;
          else this._lastSW = w;
          layout = true;
          if (outer && this._keepExpanded(w) !== !!this._kept) this._refresh();
        }
        // A height-only change (the list capped by a viewport-relative height, a taller header) moves or resizes the
        // scroller without a relayout: keep the chevrons on it.
        if (layout) this._layout();
        else this._updateMore();
      });
      this._ro.observe(this._wrap);
      this._ro.observe(this._scroller);
      this._ro.observe(this._stack);
    }
  }

  _update() {
    if (!this._hass || !this._config || !this._stack) return;
    const alerts = this._computeAlerts();
    // The model stays current even when nothing visible changed (an entity joining a combined alert through an
    // attribute changes no text or time), so dismiss and snooze always use the latest tokens.
    this._alerts = alerts;
    this._blocks = this._makeBlocks(alerts);
    // Keep expanded: the list stays open whenever there's more than one alert. When it stops applying (the
    // card got narrower), it folds back.
    const keep = this._keepExpanded();
    if (keep && alerts.length > 1) this._expanded = true;
    else if (this._kept && !keep) {
      this._expanded = false;
      this._openGroups.clear();
      this._items.forEach((el) => el.classList.remove('full'));
    }
    this._kept = keep;
    const sig =
      alerts.map((a) => `${a.id}|${a.ts}|${a.severity}|${a.icon}|${a.color}|${a.bg}|${a.fg}|${a.title}|${a.message}`).join('§') +
      `#${this._expanded}#${[...this._openGroups].join(',')}#${this._confirming || ''}#${this._snoozeOpen || ''}#${this._snoozedCount}` +
      `#${[...this._busy.keys()].join(',')}#${this._failed || ''}`;
    if (sig === this._sig) return;
    this._sig = sig;
    this._render();
  }

  _render() {
    const cfg = this._config;
    const alerts = this._alerts;
    const n = alerts.length;
    if (n <= 1 && this._expanded) {
      this._expanded = false;
      this._openGroups.clear();
      clearTimeout(this._acTimer);
    }
    const live = new Set(this._blocks.filter((b) => b.gid).map((b) => b.gid));
    [...this._openGroups].forEach((gid) => !live.has(gid) && this._openGroups.delete(gid));
    // Open snooze options or a pending confirm end with their alert, so it comes back closed.
    if (this._snoozeOpen && !alerts.some((a) => a.id === this._snoozeOpen)) this._snoozeOpen = null;
    // Action confirmations are "act|<alert id>:<button>", group clears "gclear|<group id>": either ID can hold any text.
    // An action's ends unless that alert still has that button as it was armed (a template reload can change it).
    const gclear = (this._confirming || '').startsWith('gclear|');
    if ((this._confirming || '').startsWith('act|')) {
      const cut = this._confirming.lastIndexOf(':');
      const id = this._confirming.slice(4, cut);
      const b = alerts.find((a) => a.id === id)?.actions?.[this._confirming.slice(cut + 1)];
      if (!b || JSON.stringify(b) !== this._confirmDef) this._confirming = null;
    }
    // A group clear waiting for its second tap ends when the group's heading goes (the group or the list folds).
    if (gclear && !(this._expanded && this._blocks.some((b) => `gclear|${b.gid}` === this._confirming && this._isOpen(b)))) {
      this._confirming = null;
    }
    // A folded stack never shows an opened card: one tapped open on its own folds back when a second alert arrives.
    if (!this._expanded && n > 1) this._items.forEach((el) => el.classList.remove('full'));

    const chip = cfg.snoozed_position !== 'hidden' && this._snoozedCount > 0;
    const empty = n === 0 && !chip;
    const preview = !!this.preview;
    const hide = empty && cfg.when_empty === 'hide' && !preview;
    if (this.hidden !== hide) {
      this.hidden = hide;
      // Home Assistant checks this when it sends hass; for a change on its own (a snooze ending), tell it.
      if (!this._inHass) this._fire('card-visibility-changed', { value: !hide });
    }
    this._wrap.style.visibility = empty && cfg.when_empty === 'reserve' && !preview ? 'hidden' : '';

    // Header and footer
    const showHeader = cfg.show_header !== false;
    this._header.hidden = !showHeader || empty || !(cfg.title || this._expanded || chip);
    this._footer.hidden = showHeader || !(this._expanded || chip);
    this._titleEl.textContent = cfg.title || (this._expanded ? 'Notifications' : '');
    this._countEl.textContent = n > 1 ? String(n) : '';
    this._snzcBtn.hidden = !chip;
    this._snzcBtn.classList.toggle('confirm', this._confirming === 'unsnooze');
    this._snzcBtn.querySelector('span').textContent =
      this._confirming === 'unsnooze' ? 'Unsnooze all?' : String(this._snoozedCount);
    this._lessBtn.hidden = !this._expanded || this._kept;
    this._clearBtn.hidden = !(this._expanded && alerts.some((a) => a.dismissible));
    this._clearBtn.textContent = this._confirming === 'clear' ? 'Clear all?' : 'Clear';
    this._clearBtn.classList.toggle('confirm', this._confirming === 'clear');

    const maxH = this._expanded ? cssSize(cfg.height) : '';
    this._scroller.style.maxHeight = maxH;
    this._scroller.classList.toggle('scroll', !!maxH);

    const showEmpty = n === 0 && (cfg.when_empty === 'show' || preview);
    this._emptyEl.hidden = !showEmpty;
    this._emptyEl.textContent =
      preview && cfg.when_empty !== 'show'
        ? `${cfg.empty_text} (${cfg.when_empty === 'reserve' ? 'invisible, keeps its space' : 'hidden'} when empty)`
        : cfg.empty_text;

    // Alert items (keyed)
    const seen = new Set();
    for (const a of alerts) {
      let el = this._items.get(a.id);
      if (!el) {
        el = document.createElement(cfg.card_style === 'glass' ? 'div' : 'ha-card');
        el.className = cfg.card_style === 'glass' ? 'item own entering' : 'item entering';
        el.dataset.id = a.id;
        this._stack.appendChild(el);
        this._items.set(a.id, el);
      }
      el.classList.remove('sev-critical', 'sev-warning', 'sev-info');
      el.classList.add(`sev-${a.severity}`);
      el.classList.toggle('fixed', !a.dismissible);
      if (a.color) el.style.setProperty('--nsc-accent', a.color);
      else el.style.removeProperty('--nsc-accent');
      [
        ['--nsc-card-bg', a.bg && bgAt(a.bg, cfg.background_opacity)],
        ['--primary-text-color', a.fg],
        ['--secondary-text-color', a.fg && dimText(a.fg)],
      ].forEach(([prop, v]) => (v ? el.style.setProperty(prop, v) : el.style.removeProperty(prop)));
      const html = this._itemHTML(a);
      if (el._html !== html) {
        el._resume = this._scrollTime(el);
        el.innerHTML = html;
        el._html = html;
      }
      // Title and message are set as text, apart from the rest, so a text update (a template result, a {since}) keeps the
      // buttons and whatever has focus.
      const ttl = el.querySelector('.ttl');
      if (ttl && ttl.textContent !== String(a.title ?? '')) ttl.textContent = String(a.title ?? '');
      // The message element stays in every card (hidden while blank), so a message appearing or going blank doesn't
      // change the card's structure either.
      const msgEl = el.querySelector('.msg');
      const mi = msgEl?.querySelector('.mi');
      if (mi && mi.textContent !== String(a.message ?? '')) mi.textContent = String(a.message ?? '');
      if (msgEl && msgEl.hidden !== !a.message) msgEl.hidden = !a.message;
      const timeEl = el.querySelector('.time');
      if (timeEl) {
        const t = relTime(a.ts);
        if (timeEl.textContent !== t) timeEl.textContent = t;
      }
      seen.add(a.id);
    }
    for (const [id, el] of this._items) {
      if (seen.has(id)) continue;
      this._items.delete(id);
      el.classList.add('leaving');
      setTimeout(() => el.remove(), 320);
    }

    // Sub-stack headers (keyed by group)
    const heads = new Set();
    for (const b of this._blocks) {
      if (!b.gid) continue;
      let el = this._heads.get(b.gid);
      if (!el) {
        el = document.createElement('div');
        el.className = 'gh off';
        el.dataset.gid = b.gid;
        this._stack.appendChild(el);
        this._heads.set(b.gid, el);
      }
      const color = cssColor(b.g.color);
      if (color) el.style.setProperty('--nsc-accent', color);
      else el.style.removeProperty('--nsc-accent');
      // A listed group (always open) has no fold button. An open heading clears its group with X (tap twice).
      const name = esc(b.g.name || b.gid);
      const confirm = this._confirming === `gclear|${b.gid}`;
      const clear = b.alerts.some((a) => a.dismissible)
        ? `<button class="hbtn gclear${confirm ? ' confirm' : ''}" data-gclear aria-label="Clear ${name}">${
            confirm ? 'Clear?' : '<ha-icon icon="mdi:close"></ha-icon>'
          }</button>`
        : '';
      const fold = b.open ? '' : `<button class="hbtn fold" data-gless aria-label="Fold ${name}"><ha-icon icon="mdi:chevron-up"></ha-icon></button>`;
      const html = `<span class="gdot"></span><span class="gname"${b.open ? '' : ' data-gless'}>${name}</span><span class="count">${b.alerts.length}</span>${clear}${fold}`;
      if (el._html !== html) {
        el.innerHTML = html;
        el._html = html;
      }
      heads.add(b.gid);
    }
    for (const [gid, el] of this._heads) {
      if (heads.has(gid)) continue;
      this._heads.delete(gid);
      el.remove();
    }

    requestAnimationFrame(() => this._layout());
  }

  /** Where the row ends in the scroller (its width plus the scroller's padding), whatever is still animating. */
  _rowEnd() {
    const cs = getComputedStyle(this._scroller);
    return this._stack.offsetWidth + (parseFloat(cs.paddingLeft) || 0) + (parseFloat(cs.paddingRight) || 0);
  }

  /**
   * "More below" chevrons: while the expanded list scrolls (`height`) and more is below, one sits at the bottom; side by
   * side, one at the edge the row opens toward while more lies that way. Measured against the stack itself, not
   * scrollHeight/scrollWidth, which still include cards sliding in or out. "Below" means a card is cut off: the padding
   * under the list doesn't count (a desktop scrollbar can leave only that to scroll to).
   */
  _updateMore() {
    const s = this._scroller;
    if (!this._moreDown || !s) return;
    const cs = getComputedStyle(s);
    const open = this._expanded && this._alerts.length > 1;
    const cardsEnd = this._stack.offsetHeight + (parseFloat(cs.paddingTop) || 0);
    const down = open && s.classList.contains('scroll') && s.scrollTop + s.clientHeight < cardsEnd - 2;
    const toLeft = this._config.expand_to === 'left';
    const max = this._rowEnd() - s.clientWidth;
    const side = open && s.classList.contains('hscroll') && max > 2 && (toLeft ? s.scrollLeft > 2 : s.scrollLeft < max - 2);
    const m = this._mbox.style;
    const box = [s.offsetTop, s.offsetLeft, s.offsetWidth, s.offsetHeight].map((v) => `${v}px`);
    ['top', 'left', 'width', 'height'].forEach((k, i) => m[k] !== box[i] && (m[k] = box[i]));
    this._moreDown.classList.toggle('off', !down);
    this._moreSide.classList.toggle('off', !side);
    this._moreSide.classList.toggle('left', toLeft);
    const icon = toLeft ? 'mdi:chevron-left' : 'mdi:chevron-right';
    const label = toLeft ? 'More to the left' : 'More to the right';
    const ic = this._moreSide.querySelector('ha-icon');
    if (ic.getAttribute('icon') !== icon) ic.setAttribute('icon', icon);
    if (this._moreSide.getAttribute('aria-label') !== label) this._moreSide.setAttribute('aria-label', label);
  }

  /** A chevron tapped: scroll most of a screen down, or one column toward the side the row opens. */
  _scrollMore(side) {
    const s = this._scroller;
    const cfg = this._config;
    const behavior = reducedMotion() ? 'auto' : 'smooth';
    if (this._expanded) this._armAutoCollapse();
    if (!side) return s.scrollBy({ top: Math.max(40, Math.round(s.clientHeight * 0.8)), behavior });
    const step = Math.max(MIN_COL, Math.min(pxNumber(cfg.item_width) || DEFAULTS.item_width, s.clientWidth)) + 8;
    s.scrollBy({ left: cfg.expand_to === 'left' ? -step : step, behavior });
  }

  /** Whether the list stays expanded: always, or while the card is at least `keep_expanded_width` wide. */
  _keepExpanded(w = this._lastW || this._wrap?.clientWidth || 0) {
    const k = this._config.keep_expanded;
    if (k === 'always') return true;
    if (k !== 'wide') return false;
    return w > 0 && w >= (pxNumber(this._config.keep_expanded_width) || DEFAULTS.keep_expanded_width);
  }

  _snoozeEnabled(a) {
    return this._config.snooze !== false && a.snoozable;
  }

  _optionsFor(a) {
    const own = normalizeSnooze(a.snooze_options);
    // "Until I arrive" needs a person to follow; without one the option isn't offered.
    return (own.length ? own : this._snoozeOptions).filter((o) => !o.until_zone || this._snoozePerson(o, a));
  }

  /** Whose arrival ends an "until zone" snooze: the option's person, else the group's or card's zone person, else the viewer. */
  _snoozePerson(opt, a) {
    const g = a.group ? this._groups.get(a.group) : undefined;
    const id = opt.person || g?.zone_person || this._config.zone_person || this._viewerPerson();
    return id && this._hass.states[id] ? id : '';
  }

  /** Whether this card can show an alert with this ID (one of its rules, or its Home Assistant notifications). */
  _ownsAlertId(id) {
    return (id.startsWith('pn:') && !!this._config.persistent_notifications) || !!this._checked?.has(id);
  }

  /** True when an arrival/conditions snooze's event is happening now; null for a snooze that only uses time. */
  _snoozeEventMet(s) {
    if (s.zone) return personInZone(this._hass.states[s.person], s.zone, this._hass.states);
    if (s.conditions) return this._conditionsPass(s.conditions);
    return null;
  }

  _itemHTML(a) {
    const cfg = this._config;
    const snz = this._snoozeEnabled(a);
    const asButton = snz && cfg.snooze_display === 'button';
    const snzIcon = '<ha-icon icon="mdi:bell-sleep-outline"></ha-icon>';

    let row;
    if (this._snoozeOpen === a.id) {
      row = `<div class="actions snz"><div class="opts">${this._optionsFor(a)
        .map((o, k) => `<button class="act" data-snz="${k}">${esc(o.label)}</button>`)
        .join('')}</div><button class="act cancel" data-snz-cancel aria-label="Cancel"><ha-icon icon="mdi:close"></ha-icon></button></div>`;
    } else {
      const buttons = a.actions
        .map((b, j) => {
          if (!b) return '';
          const key = `${a.id}:${j}`;
          const confirming = this._confirming === `act|${key}`;
          const busy = this._busy.has(key);
          const failed = this._failed === key;
          const label = confirming ? b.confirm_text || 'Confirm?' : failed ? 'Failed' : b.name || '';
          const cls = `act${confirming ? ' confirm' : ''}${busy ? ' busy' : ''}${failed ? ' failed' : ''}`;
          const attrs = `${busy ? ' disabled aria-busy="true"' : ''}${label ? '' : ` aria-label="${esc(`Action ${j + 1}`)}"`}`;
          return `<button class="${cls}" data-act="${j}"${attrs}>${
            b.icon ? `<ha-icon icon="${esc(b.icon)}"></ha-icon>` : ''
          }${label ? `<span>${esc(label)}</span>` : ''}</button>`;
        })
        .join('');
      const snzBtn = asButton ? `<button class="act" data-snz-open>${snzIcon}<span>${esc(cfg.snooze_label)}</span></button>` : '';
      row = buttons || snzBtn ? `<div class="actions">${buttons}${snzBtn}</div>` : '';
    }

    const ibtns = [
      snz && !asButton ? `<button class="ib" data-snz-open aria-label="Snooze">${snzIcon}</button>` : '',
      a.dismissible ? '<button class="ib" data-close aria-label="Dismiss"><ha-icon icon="mdi:close"></ha-icon></button>' : '',
    ].join('');
    const time = cfg.show_time && a.ts ? '<span class="time"></span>' : '';

    return `<div class="bg"></div><div class="tint"></div><div class="content">
      <div class="row">
        <div class="icon"><ha-icon icon="${esc(a.icon)}"></ha-icon></div>
        <div class="text">
          ${a.groupName && cfg.group_label === 'name' ? `<div class="grp">${esc(a.groupName)}</div>` : ''}
          <div class="trow">${
            a.group && cfg.group_label === 'dot' ? `<span class="gmark" title="${esc(a.groupName)}"></span>` : ''
          }<span class="ttl"></span>${time}</div>
          <div class="msg"><span class="mi"></span></div>
        </div>
        ${ibtns ? `<div class="ibtns">${ibtns}</div>` : ''}
      </div>
      ${row}
    </div>`;
  }

  // ---------- layout ----------

  _layout() {
    // Not rendered (inactive view, closed pop-up): nothing can be measured. The resize observer lays out once visible.
    if (!this._stack || !this._stack.offsetWidth) return;
    const cfg = this._config;
    const alerts = this._alerts;
    const n = alerts.length;
    // Compact: buttons stay hidden until the stack opens (or a lone card is tapped).
    this._stack.classList.toggle('compact', !!cfg.compact && !this._expanded);
    const peekRaw = isBlank(cfg.peek_offset) ? NaN : Number(cfg.peek_offset);
    const peek = Number.isFinite(peekRaw) ? Math.max(0, peekRaw) : 10;
    const maxPeek = Math.max(0, Number(cfg.max_peek) || 0);
    const peekCount = (len) => Math.min(len - 1, maxPeek);
    // Side by side: the expanded list is a row of columns `colW` wide (never wider than the card), opening toward
    // `expand_to`. Folded stacks (the closed card, a folded group) peek toward that side instead of below.
    const horizontal = cfg.layout === 'horizontal';
    const toLeft = horizontal && cfg.expand_to === 'left';
    const side = this._expanded && n > 1 && horizontal;
    const sideFold = !this._expanded && n > 1 && horizontal;
    const cardW = this._scroller.clientWidth || this._stack.offsetWidth;
    // Each column is at least MIN_COL wide, so the X always fits (the title needs about 240px to show).
    const colW = side ? Math.max(MIN_COL, Math.min(pxNumber(cfg.item_width) || DEFAULTS.item_width, cardW)) : 0;
    // A folded stack side by side peeks within its own space (the card, or one column): the top card keeps MIN_COL, the
    // peeks tighten, then fewer cards peek, so nothing reaches past the card or into the next column.
    const sidePeek = (w, len) => {
      let count = peekCount(len);
      let off = peek;
      const room = Math.max(0, w - MIN_COL);
      if (count && count * off > room) off = Math.max(Math.min(6, peek), Math.floor(room / count));
      while (count > 0 && count * off > room) count -= 1;
      return { count, off, width: w - count * off };
    };
    const narrowed = (w, len) => sidePeek(w, len).width;
    const widths = new Map();
    if (sideFold) alerts.forEach((a) => widths.set(a.id, narrowed(cardW, n)));
    else if (side) {
      for (const b of this._blocks) {
        const folded = b.gid && !this._isOpen(b);
        b.alerts.forEach((a) => widths.set(a.id, folded ? narrowed(colW, b.alerts.length) : colW));
      }
    }
    // A row that opens to the left is anchored at its right end, at the distance remembered from the user's scrolling
    // (not measured now: the card may already have resized).
    const sc = this._scroller;
    const leftRow = side && toLeft;
    const fromRight = leftRow && this._leftRow ? this._fromRight || 0 : 0;
    this._stack.classList.toggle('side', side);
    this._stack.style.direction = side ? getComputedStyle(this).direction : '';
    // Side by side with a max height, up and down scrolls the list instead of dismissing; the X still dismisses.
    this._stack.classList.toggle('noswipe', side && !!cssSize(cfg.height));
    this._scroller.classList.toggle('hscroll', side);
    this._items.forEach((el) => {
      const w = widths.get(el.dataset.id);
      el.style.width = w ? `${w}px` : '';
      el.style.right = w ? 'auto' : '';
    });
    // Cards in an open group hide their group label (the group's heading names it), so hide it before measuring.
    const inOpenGroup = new Set();
    if (this._expanded) this._blocks.forEach((b) => this._isOpen(b) && b.alerts.forEach((a) => inOpenGroup.add(a.id)));
    this._items.forEach((el) => el.classList.toggle('ingroup', inOpenGroup.has(el.dataset.id)));
    this._items.forEach((el) => this._fitMessage(el));
    const H = new Map();
    alerts.forEach((a) => {
      const el = this._items.get(a.id);
      H.set(a.id, el?.querySelector('.content')?.offsetHeight || 0);
    });
    const gap = 8;
    let z = 1000;
    let total = 0;
    this._closedOf = new Map();

    const fold = (list, y, limit, owner, x = 0) => {
      // A collapsed stack: top card plus up to `maxPeek` cards peeking below it.
      let h0 = H.get(list[0].id);
      let peekN = Math.min(list.length - 1, maxPeek);
      let off = peek;
      let clip = 0;
      if (limit) {
        if (peekN && h0 + peekN * off > limit) off = Math.max(Math.min(6, peek), Math.min(off, Math.floor((limit - h0) / peekN)));
        while (peekN > 1 && h0 + peekN * off > limit) peekN -= 1;
        if (h0 + peekN * off > limit) {
          h0 = Math.max(48, limit - peekN * off);
          clip = h0;
        }
      }
      list.forEach((a, i) => {
        const depth = Math.min(i, peekN);
        this._place(this._items.get(a.id), {
          x,
          y: y + depth * off,
          s: 1 - depth * 0.05,
          h: h0,
          z: z--,
          behind: i > 0,
          hide: i > peekN,
          clip: i === 0 ? clip : 0,
        });
        if (owner) this._closedOf.set(a.id, { owner, top: i === 0 });
      });
      return h0 + peekN * off;
    };

    // Side by side: the top card, with up to `maxPeek` cards peeking out on the side the row opens toward.
    // `x0`/`w` is the space it fills (the card, or one column).
    const foldSide = (items, x0, w, owner, limit = 0) => {
      const { count: peekN, off } = sidePeek(w, items.length);
      let h0 = H.get(items[0].id);
      let clip = 0;
      if (limit && h0 > limit) {
        h0 = Math.max(48, limit);
        clip = h0;
      }
      items.forEach((a, i) => {
        const depth = Math.min(i, peekN);
        this._place(this._items.get(a.id), {
          x: toLeft ? x0 + (peekN - depth) * off : x0 + depth * off,
          y: 0,
          s: 1 - depth * 0.05,
          h: h0,
          z: z--,
          behind: i > 0,
          hide: i > peekN,
          clip: i === 0 ? clip : 0,
          origin: toLeft ? '0% 50%' : '100% 50%',
        });
        if (owner) this._closedOf.set(a.id, { owner, top: i === 0 });
      });
      return h0;
    };

    const list = (items, y, inGroup = false) => {
      items.forEach((a) => {
        this._place(this._items.get(a.id), { y, s: 1, h: H.get(a.id), z: z--, behind: false, hide: false, clip: 0, inGroup });
        y += H.get(a.id) + gap;
      });
      return y;
    };

    this._heads.forEach((el) => this._placeHead(el, 0, false));
    let rowW = 0;

    if (n === 0) {
      // Keep the space of the collapsed card: its last height on this layout, else the max collapsed height.
      total = cfg.when_empty === 'reserve' && !this.preview ? this._reserveH || pxNumber(cfg.collapsed_height) || 76 : 0;
    } else if (!this._expanded) {
      const limit = pxNumber(cfg.collapsed_height);
      if (n <= 1) total = list(alerts, 0) - gap;
      else total = sideFold ? foldSide(alerts, 0, cardW, 'main', limit) : fold(alerts, 0, limit, 'main');
      // Learn the height only from a closed stack: no card tapped open, no snooze options, no confirm pending,
      // and not the editor preview, whose width differs from the dashboard's.
      const opened =
        !!this._snoozeOpen || !!this._confirming || [...this._items.values()].some((el) => el.classList.contains('full'));
      if (!opened && !this.preview && Math.abs(total - this._reserveH) > 1) {
        this._reserveH = total;
        writeStore(this._keys.height, { h: total });
      }
    } else if (side) {
      // One column per alert; a folded group takes one column, an open one a column per alert under its heading.
      // Opening to the left, the first column is at the right edge and the row runs leftward.
      const cols = this._blocks.reduce((c, b) => c + (b.gid && !this._isOpen(b) ? 1 : b.alerts.length), 0);
      rowW = Math.max(0, cols * (colW + gap) - gap);
      // At least as wide as the scroller's content box, so the row's padding isn't counted twice (see _rowEnd).
      const sc = getComputedStyle(this._scroller);
      if (toLeft) rowW = Math.max(rowW, cardW - (parseFloat(sc.paddingLeft) || 0) - (parseFloat(sc.paddingRight) || 0));
      const colX = (c) => (toLeft ? rowW - (c + 1) * colW - c * gap : c * (colW + gap));
      let c = 0;
      const col = (a, y, inGroup) => {
        this._place(this._items.get(a.id), { x: colX(c), y, s: 1, h: H.get(a.id), z: z--, behind: false, hide: false, clip: 0, inGroup });
        total = Math.max(total, y + H.get(a.id));
        c += 1;
      };
      for (const b of this._blocks) {
        if (!b.gid) {
          b.alerts.forEach((a) => col(a, 0, false));
          continue;
        }
        const head = this._heads.get(b.gid);
        if (this._isOpen(b)) {
          const span = b.alerts.length;
          this._placeHead(head, 0, true, toLeft ? colX(c + span - 1) : colX(c), span * (colW + gap) - gap);
          const top = (head?.offsetHeight || 28) + 4;
          b.alerts.forEach((a) => col(a, top, true));
        } else {
          total = Math.max(total, foldSide(b.alerts, colX(c), colW, b.gid));
          c += 1;
        }
      }
    } else {
      let y = 0;
      for (const b of this._blocks) {
        if (!b.gid) {
          y = list(b.alerts, y);
          continue;
        }
        const head = this._heads.get(b.gid);
        if (this._isOpen(b)) {
          this._placeHead(head, y, true);
          y = list(b.alerts, y + (head?.offsetHeight || 28) + 4, true);
        } else {
          y += fold(b.alerts, y, 0, b.gid) + gap;
        }
      }
      total = y - gap;
    }

    this._stack.style.height = `${Math.max(0, total)}px`;
    this._stack.style.width = rowW ? `${rowW}px` : '';
    // It starts scrolled to that end, and as it grows or shrinks (an alert arrives, a group opens) it keeps its distance
    // from it, so the first notification, or wherever the user scrolled to, stays in view.
    // Measured against the row's own end, not scrollWidth, which still includes cards moving to their new places.
    if (leftRow) sc.scrollLeft = Math.max(0, this._rowEnd() - sc.clientWidth - fromRight);
    this._fromRight = fromRight;
    this._leftRow = leftRow;
    this._updateMore();
    // Kept expanded, a tap elsewhere only closes what's open on top of the list (snooze options, an open
    // sub-stack, a confirm, a card tapped open).
    this._watchOutside(
      (this._expanded && (!this._kept || this._openGroups.size > 0)) || !!this._snoozeOpen || !!this._confirming || [...this._items.values()].some((el) => el.classList.contains('full'))
    );
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        this._items.forEach((el) => el.classList.remove('entering'));
        this._stack.classList.remove('no-anim');
      })
    );
  }

  _place(el, p) {
    if (!el) return;
    el.style.setProperty('--px', `${p.x || 0}px`);
    el.style.setProperty('--y', `${p.y}px`);
    el.style.setProperty('--s', String(p.s));
    el.style.transformOrigin = p.origin || '';
    el.style.height = `${p.h}px`;
    el.style.zIndex = String(p.z);
    el.classList.toggle('behind', p.behind);
    el.classList.toggle('hiddenstack', p.hide);
    el.classList.toggle('clipped', !!p.clip);
    el.classList.toggle('ingroup', !!p.inGroup);
    if (p.clip) el.style.setProperty('--nsc-clip', `${p.clip}px`);
  }

  _placeHead(el, y, on, x = 0, w = 0) {
    if (!el) return;
    el.style.setProperty('--px', `${x}px`);
    el.style.width = w ? `${w}px` : '';
    el.style.right = w ? 'auto' : '';
    el.style.setProperty('--y', `${y}px`);
    el.classList.toggle('off', !on);
  }

  // ---------- interaction ----------

  _alertFor(el) {
    return el ? this._alerts.find((a) => a.id === el.dataset.id) : undefined;
  }

  /** If the alert sits in a folded stack: whether it is on top, and how to open that stack. */
  _foldOf(alert) {
    if (!this._expanded && this._alerts.length > 1)
      return { top: this._alerts[0]?.id === alert.id, open: () => this._setExpanded(true, true) };
    const c = this._expanded && this._closedOf?.get(alert.id);
    return c ? { top: c.top, open: () => this._setGroupOpen(c.owner, true) } : null;
  }

  _onClick(ev) {
    if (this._suppressClick) return;
    const t = ev.target;
    const head = t.closest('.gh');
    if (head) {
      if (t.closest('[data-gclear]')) this._onClearGroup(head.dataset.gid);
      else if (t.closest('[data-gless]')) this._setGroupOpen(head.dataset.gid, false);
      return;
    }
    const item = t.closest('.item');
    if (!item || item.classList.contains('leaving')) return;
    const alert = this._alertFor(item);
    if (!alert) return;
    if (this._expanded) this._armAutoCollapse();
    const fold = this._foldOf(alert);
    if (fold && !fold.top) return fold.open();

    if (t.closest('[data-close]')) return this._animateOut(item, 0, this._dismissAfter(alert));
    if (t.closest('[data-snz-open]')) {
      // On a folded stack, open it first so the snooze options have room.
      if (fold) fold.open();
      return this._setSnoozeOpen(!fold && this._snoozeOpen === alert.id ? null : alert.id);
    }
    if (t.closest('[data-snz-cancel]')) return this._setSnoozeOpen(null);
    const snzBtn = t.closest('[data-snz]');
    if (snzBtn) return this._snooze(item, alert, Number(snzBtn.dataset.snz));
    const actBtn = t.closest('[data-act]');
    if (actBtn) return this._onActionButton(alert, Number(actBtn.dataset.act));

    if (fold) {
      // One tap opens the stack and, if this message is cut off, shows all of it.
      if (this._isCut(item)) item.classList.add('full');
      return fold.open();
    }
    const hidden = this._stack.classList.contains('compact') && !item.classList.contains('full');
    if (hidden && (item.querySelector('.actions') || this._isCut(item))) {
      item.classList.add('full');
      return this._layout();
    }
    if (alert.tap_action) {
      this._haptic();
      const r = this._runAction(alert.tap_action, alert);
      if (r instanceof Promise) r.catch(() => {});
    } else if (item.querySelector('.msg:not([hidden])')) {
      item.classList.toggle('full');
      this._layout();
    }
  }

  _setExpanded(v, user = false) {
    if (v && this._alerts.length <= 1) v = false;
    if (!v && this._kept) return; // keep expanded: nothing folds it back
    if (this._expanded === v) return;
    this._expanded = v;
    this._confirming = null;
    this._snoozeOpen = null;
    this._openGroups.clear();
    if (user) this._haptic();
    if (v) this._armAutoCollapse();
    else clearTimeout(this._acTimer);
    if (!v) this._items.forEach((el) => el.classList.remove('full'));
    this._refresh();
  }

  /**
   * In scroll mode, a message past its limit moves instead of truncating: vertically it scrolls up and back
   * through the lines; horizontally it stays on one line and scrolls right to left.
   */
  _fitMessage(el) {
    const msg = el.querySelector('.msg');
    if (!msg) return;
    const scroll = this._config.message_overflow === 'scroll' && !el.classList.contains('full') && !msg.hidden;
    const horizontal = scroll && this._config.scroll_direction === 'horizontal' && !reducedMotion();
    if (!horizontal) {
      this._stopTicker(msg);
      msg.querySelector('.mi2')?.remove();
      msg.classList.remove('hline', 'marquee');
    }
    if (!scroll) {
      msg.classList.remove('scrolling');
      return;
    }
    if (horizontal) return this._fitTicker(msg);
    const lineH = parseFloat(getComputedStyle(msg).lineHeight) || 17.5;
    const maxH = (Number(this._config.message_lines) || 2) * lineH;
    const full = msg.scrollHeight;
    const dist = Math.round(full - maxH);
    const on = dist > 1;
    if (on) {
      msg.style.setProperty('--nsc-scroll-dist', `${-dist}px`);
      msg.style.setProperty('--nsc-scroll-dur', `${Math.max(4, dist / 15 / 0.64).toFixed(1)}s`);
    }
    if (msg.classList.contains('scrolling') !== on) msg.classList.toggle('scrolling', on);
    const resume = el._resume;
    el._resume = null;
    if (on && resume != null) msg.querySelector('.mi')?.getAnimations?.().forEach((an) => (an.currentTime = resume));
  }

  /** Where a card's scrolling message is in its loop, so a redraw can carry on from there. */
  _scrollTime(el) {
    const mi = el.querySelector('.msg .mi');
    const an = mi?._tick || mi?.getAnimations?.()[0];
    const t = an?.currentTime;
    return Number.isFinite(t) ? t : null;
  }

  _stopTicker(msg) {
    msg.querySelectorAll('.mi, .mi2').forEach((e) => {
      e._tick?.cancel();
      e._tick = null;
    });
  }

  _fitTicker(msg) {
    msg.classList.remove('scrolling');
    msg.classList.add('hline');
    const mi = msg.querySelector('.mi');
    let copy = msg.querySelector('.mi2');
    const on = !!mi && mi.offsetWidth > msg.clientWidth + 1;
    const item = msg.closest('.item');
    const resume = item?._resume;
    if (item) item._resume = null;
    if (msg.classList.contains('marquee') !== on) msg.classList.toggle('marquee', on);
    if (!on) {
      this._stopTicker(msg);
      copy?.remove();
      return;
    }
    let fresh = false;
    if (!copy || copy.textContent !== mi.textContent) {
      copy?.remove();
      copy = mi.cloneNode(true);
      copy.className = 'mi2';
      copy.setAttribute('aria-hidden', 'true');
      msg.appendChild(copy);
      fresh = true;
    }
    // One loop: hold at the start, then slide by one copy's width at a steady speed. The copy following it
    // lands exactly where the text began, so the loop has no visible jump, and the hold is the pause.
    const dist = mi.offsetWidth + 32;
    if (!fresh && mi._tick && mi._tickDist === dist) return; // already running: leave it alone
    const hold = 1800;
    const duration = hold + (dist / 40) * 1000;
    const at = mi._tick?.currentTime ?? resume ?? 0;
    this._stopTicker(msg);
    if (!mi.animate) return;
    const frames = [
      { transform: 'translateX(0)', offset: 0 },
      { transform: 'translateX(0)', offset: hold / duration },
      { transform: `translateX(${-dist}px)`, offset: 1 },
    ];
    [mi, copy].forEach((e) => {
      e._tick = e.animate(frames, { duration, iterations: Infinity, easing: 'linear' });
      e._tick.currentTime = at % duration;
    });
    mi._tickDist = dist;
  }

  _isCut(item) {
    const msg = item.querySelector('.msg');
    if (!msg || msg.hidden || item.classList.contains('full')) return false;
    return msg.classList.contains('scrolling') || msg.classList.contains('marquee') || msg.scrollHeight > msg.clientHeight + 1;
  }

  /** While the card is opened up, a tap elsewhere or a navigation (e.g. a pop-up opening) folds it back. */
  _watchOutside(on) {
    if (on === !!this._outsideOn) return;
    this._outsideOn = on;
    const fn = on ? 'addEventListener' : 'removeEventListener';
    window[fn]('pointerdown', this._onOutside, true);
    window[fn]('location-changed', this._onNav);
    window[fn]('popstate', this._onNav);
  }

  _minimize() {
    this._expanded = !!this._kept && this._alerts.length > 1;
    this._openGroups.clear();
    this._snoozeOpen = null;
    this._confirming = null;
    clearTimeout(this._acTimer);
    this._items.forEach((el) => el.classList.remove('full'));
    this._refresh();
    this._layout();
  }

  _setGroupOpen(gid, open) {
    if (open) this._openGroups.add(gid);
    else {
      this._openGroups.delete(gid);
      this._alerts.forEach((a) => a.group === gid && this._items.get(a.id)?.classList.remove('full'));
    }
    this._haptic();
    this._armAutoCollapse();
    this._refresh();
  }

  _armAutoCollapse() {
    clearTimeout(this._acTimer);
    const secs = Number(this._config.auto_collapse) || 0;
    if (secs > 0 && !this._kept) this._acTimer = setTimeout(() => this._setExpanded(false), secs * 1000);
  }

  _setConfirming(key) {
    this._confirming = key;
    clearTimeout(this._confirmTimer);
    if (key) this._confirmTimer = setTimeout(() => this._setConfirming(null), 3000);
    this._refresh();
  }

  _setSnoozeOpen(id) {
    this._snoozeOpen = id;
    this._confirming = null;
    this._haptic();
    this._refresh();
  }

  _onClearAll() {
    if (this._confirming !== 'clear') return this._setConfirming('clear');
    this._haptic();
    this._clear(this._alerts.filter((a) => a.dismissible));
    this._confirming = null;
    this._expanded = false;
    this._openGroups.clear();
    this._refresh();
  }

  /** The X on an open group's heading: dismisses that group's alerts (tap twice). The rest of the list stays open. */
  _onClearGroup(gid) {
    const key = `gclear|${gid}`;
    this._armAutoCollapse();
    if (this._confirming !== key) return this._setConfirming(key);
    this._haptic();
    this._clear(this._alerts.filter((a) => a.group === gid && a.dismissible));
    this._confirming = null;
    this._refresh();
  }

  /** Dismisses these alerts together. Home Assistant notifications are dismissed there; any that fail come back (see _dismiss). */
  _clear(cleared) {
    const pending = cleared.map((a) => this._dismiss(a, true)).filter(Boolean);
    const local = cleared.filter((a) => a.kind !== 'pn').map((a) => a.id);
    if (local.length) this._dismissed = mergeStore(this._keys.dismissed, this._dismissed, local, this);
    if (pending.length > 1) {
      Promise.allSettled(pending).then((res) => {
        const failed = res.filter((r) => r.status === 'rejected').length;
        if (failed > 1) this._fire('hass-notification', { message: `Couldn't clear ${failed} notifications` });
      });
    }
  }

  _onUnsnoozeAll() {
    if (this._confirming !== 'unsnooze') return this._setConfirming('unsnooze');
    this._haptic();
    // This card's snoozes only; another card on the same key keeps its own.
    const mine = Object.keys(this._snoozed).filter((id) => this._ownsAlertId(id));
    mine.forEach((id) => delete this._snoozed[id]);
    this._snoozed = mergeStore(this._keys.snoozed, this._snoozed, mine, this);
    this._confirming = null;
    this._refresh();
  }

  /**
   * Action buttons. A service action (perform-action, call-service, toggle) marks its button busy until Home
   * Assistant answers, and `dismiss: true` dismisses only once it succeeded; a failure keeps the alert and
   * flags the button. Other actions dismiss straight after they run; one that couldn't run (a refused link,
   * no path) flags the button instead. A button with no action just dismisses.
   */
  async _onActionButton(alert, j) {
    const b = alert.actions[j];
    if (!b) return;
    const key = `${alert.id}:${j}`;
    if (this._busy.has(key)) return;
    if (b.confirm && this._confirming !== `act|${key}`) {
      this._confirmDef = JSON.stringify(b);
      return this._setConfirming(`act|${key}`);
    }
    if (this._confirming) this._setConfirming(null);
    this._haptic();
    const act = b.tap_action || b;
    const dismiss = !!b.dismiss && !['dismiss', 'snooze'].includes(act.action);
    let result;
    try {
      result = this._runAction(act, alert);
    } catch (e) {
      console.warn('notification-stack-card: action failed', e);
      result = false;
    }
    if (!(result instanceof Promise)) {
      if (result === false && act.action && act.action !== 'none') return this._flashFailed(key);
      if (dismiss) this._dismiss(alert);
      return;
    }
    // The alert as it was when tapped: if it turns into a new incident meanwhile, its new tokens aren't
    // covered by this dismissal, so the new incident still shows.
    const store = this._keys.dismissed;
    const request = { id: alert.id, ended: false };
    if (dismiss) this._requests.add(request);
    const base = this._storedJSON(alert);
    const token = {};
    let parked = false;
    const release = () => {
      if (!parked) this._requests.delete(request);
      if (this._busy.get(key) !== token) return;
      this._busy.delete(key);
      this._refresh();
    };
    this._busy.set(key, token);
    this._refresh();
    // The button stays busy until Home Assistant answers (a long script keeps it busy while it runs). A lost
    // connection rejects the request, so it can't stay busy for good.
    try {
      await result;
      // A late answer dismisses only if the alert still has the button that was tapped, unchanged, and can still
      // be dismissed, and it hasn't stopped matching meanwhile. Hidden or snoozed meanwhile still counts; edited
      // away, removed or ended doesn't. The button counts as unchanged only if it's exactly the same (key order too).
      const ok = () => {
        const now = this._model?.get(alert.id);
        const same = now?.dismissible && JSON.stringify(now.actions[j]) === JSON.stringify(b);
        return dismiss && this._keys.dismissed === store && same && !request.ended && this._sameIncident(alert);
      };
      if (ok()) {
        parked = this._parkIfUnsure(alert, ok, base, request);
        if (!parked) this._dismissLate(alert);
      }
    } catch (e) {
      if (e?.nscOwn) this._fire('hass-notification', { message: e.message });
      if (this._busy.get(key) === token) this._flashFailed(key);
    } finally {
      release();
    }
  }

  _flashFailed(key) {
    this._failed = key;
    this._haptic();
    clearTimeout(this._failTimer);
    this._failTimer = setTimeout(() => {
      this._failed = null;
      this._refresh();
    }, 3000);
    this._refresh();
  }

  /**
   * Runs an action. Returns a promise for service calls (it rejects if Home Assistant reports an error,
   * which Home Assistant itself shows as a toast), true when another action ran, false when nothing did.
   */
  _runAction(act, alert) {
    const hass = this._hass;
    if (!act || !hass) return false;
    const entity = act.entity || alert.entity;
    const own = (message) => Object.assign(new Error(message), { nscOwn: true });
    switch (act.action) {
      case 'perform-action':
      case 'call-service': {
        const svc = String(act.perform_action || act.service || '');
        if (!/^[a-z0-9_]+\.[a-z0-9_]+$/i.test(svc)) return Promise.reject(own(`Action failed: "${svc}" isn't a valid action`));
        const [domain, service] = svc.split('.', 2);
        return Promise.resolve().then(() => hass.callService(domain, service, act.data || act.service_data || {}, act.target));
      }
      case 'navigate':
        if (!act.navigation_path) return false;
        try {
          history.pushState(null, '', act.navigation_path);
        } catch (e) {
          console.warn('notification-stack-card: navigation failed', e);
          return false;
        }
        window.dispatchEvent(new CustomEvent('location-changed', { detail: { replace: false } }));
        return true;
      case 'more-info':
        if (!entity) return false;
        this._fire('hass-more-info', { entityId: entity });
        return true;
      case 'toggle':
        if (!entity) return Promise.reject(own('Action failed: no entity to toggle'));
        return Promise.resolve().then(() => hass.callService('homeassistant', 'toggle', { entity_id: entity }));
      case 'url': {
        const url = safeUrl(act.url_path);
        if (!url) {
          if (act.url_path) console.warn('notification-stack-card: refused to open', act.url_path);
          return false;
        }
        window.open(url, act.new_tab === false ? '_self' : '_blank', 'noopener');
        return true;
      }
      case 'dismiss':
        this._dismiss(alert);
        return true;
      case 'snooze':
        this._setSnoozeOpen(alert.id);
        return true;
      default:
        return false;
    }
  }

  /**
   * Entity alerts are remembered on this device. A Home Assistant notification is hidden at once and
   * dismissed in Home Assistant; if that fails it comes back. Returns that request, if any.
   */
  _dismiss(alert, batch = false) {
    let request;
    if (alert.kind === 'pn') {
      const id = alert.notification_id;
      const n = this._pn[id];
      // Home Assistant dismisses by ID only: if a newer notification replaced this one meanwhile, leave it.
      if (!n || n.created_at !== alert.ts) {
        if (!batch) this._refresh();
        return undefined;
      }
      delete this._pn[id];
      request = Promise.resolve().then(() => this._hass.callService('persistent_notification', 'dismiss', { notification_id: id }));
      request.catch(() => {
        if (!n || this._pn[id]) return;
        this._pn[id] = n;
        this._refresh();
      });
    } else {
      this._dismissed[alert.id] = alert.tokens;
      if (!batch) this._dismissed = mergeStore(this._keys.dismissed, this._dismissed, [alert.id], this);
    }
    if (!batch) this._refresh();
    return request;
  }

  /**
   * Whether the alert as it was tapped is still the one showing: nothing new happened to it since (every current token
   * was already in the tapped alert's). A dismissal that finishes later writes only then, so it can't overwrite a newer
   * dismissal (from another card on the same key) with old tokens.
   */
  _sameIncident(alert) {
    const now = this._model?.get(alert.id);
    return !!now && now.tokens.every((t) => alert.tokens.includes(t));
  }

  /**
   * A dismissal that finishes late (after the slide-out, or a button's answer) records the alert as it is now, as a
   * tap now would: an entity that left a combined alert meanwhile isn't counted as seen, so it brings the alert back
   * if it matches again. Home Assistant notifications keep the tapped one, to check it wasn't replaced.
   */
  _dismissLate(alert) {
    const now = this._model?.get(alert.id);
    this._dismiss(alert.kind === 'pn' || !now ? alert : { ...alert, tokens: now.tokens });
  }

  /** The stored dismissal for an entity alert, as JSON (what a late dismissal compares with). */
  _storedJSON(alert) {
    return alert.kind === 'pn' ? undefined : JSON.stringify(readStore(this._keys.dismissed)[alert.id]);
  }

  /**
   * A late dismissal on a card whose states may be old (it left the page and hasn't had hass since): if another card
   * changed this alert's stored dismissal since the tap, it can't tell whose is newer. It waits for the next hass and
   * decides then, with `ok` (the same checks as now). The alert stays hidden meanwhile. Returns whether it waits.
   */
  _parkIfUnsure(alert, ok, base, request) {
    if (this._fresh || alert.kind === 'pn' || this._storedJSON(alert) === base) return false;
    this._requests.add(request); // still marked ended if its rule stops matching meanwhile
    this._parked.add({ alert, ok, request });
    this._refresh();
    return true;
  }

  /** The next hass after waiting: each one dismisses if it still applies to the alert as it is now. */
  _settleParked() {
    const list = [...this._parked];
    this._parked.clear();
    list.forEach(({ alert, ok, request }) => {
      const go = ok();
      this._requests.delete(request);
      if (go) this._dismissLate(alert);
    });
    this._refresh();
  }

  /**
   * X and swipe dismiss once the slide-out ends. Like a button's late answer, that happens only if the alert is still
   * one of this card's, can still be dismissed and hasn't ended meanwhile (conditions off and on make a new incident),
   * with the same dismiss memory. Otherwise it stays (and slides back in).
   */
  _dismissAfter(alert) {
    const store = this._keys.dismissed;
    const request = { id: alert.id, ended: false };
    const base = this._storedJSON(alert);
    this._requests.add(request);
    const ok = () => {
      const now = this._model?.get(alert.id);
      return this._keys.dismissed === store && now?.dismissible && !request.ended && this._sameIncident(alert);
    };
    return () => {
      const go = ok();
      if (go && this._parkIfUnsure(alert, ok, base, request)) return;
      this._requests.delete(request);
      if (go) this._dismissLate(alert);
      else this._refresh();
    };
  }

  _snooze(item, alert, k) {
    const opt = this._optionsFor(alert)[k];
    const until = snoozeEnd(opt);
    if (!until) return;
    const rec = { until, tokens: alert.tokens };
    if (opt.until_zone) Object.assign(rec, { zone: opt.until_zone, person: this._snoozePerson(opt, alert) });
    else if (!isBlank(opt.until_conditions)) rec.conditions = toList(opt.until_conditions);
    // It ends the next time the event happens: if it's happening already (at home, conditions met), it waits for
    // that to stop first.
    if (rec.zone || rec.conditions) rec.armed = !this._snoozeEventMet(rec);
    this._snoozed[alert.id] = rec;
    this._snoozed = mergeStore(this._keys.snoozed, this._snoozed, [alert.id], this);
    this._snoozeOpen = null;
    this._animateOut(item, 0, () => this._refresh());
  }

  /** Side by side, notifications swipe and slide out up or down; otherwise sideways. */
  _sideways() {
    return !this._stack.classList.contains('side');
  }

  /** Slide a notification out, then run `done`. `dir` 1 or -1; 0 = the usual way (right, or up side by side). */
  _animateOut(el, dir, done) {
    this._haptic();
    const across = this._sideways();
    const prop = across ? '--x' : '--dy';
    const d = dir || (across ? 1 : -1);
    el.style.setProperty(prop, `${d * ((across ? el.offsetWidth : el.offsetHeight) + 40)}px`);
    el.style.opacity = '0';
    el.style.pointerEvents = 'none';
    setTimeout(() => {
      done();
      // Still showing (it came back as new meanwhile, or a snooze ended): slide it back in.
      if (this._items.get(el.dataset.id) !== el) return;
      el.style.removeProperty('--x');
      el.style.removeProperty('--dy');
      el.style.opacity = '';
      el.style.pointerEvents = '';
    }, 240);
  }

  _onPointerDown(ev) {
    if (ev.button !== undefined && ev.button !== 0) return;
    if (ev.target.closest('button')) return;
    const item = ev.target.closest('.item');
    const alert = this._alertFor(item);
    if (!alert || !alert.dismissible || this._stack.classList.contains('noswipe')) return;
    const fold = this._foldOf(alert);
    if (fold && !fold.top) return;
    const across = this._sideways();
    this._drag = { item, alert, x0: ev.clientX, y0: ev.clientY, dx: 0, active: false, id: ev.pointerId, across };
  }

  _onPointerMove(ev) {
    const d = this._drag;
    if (!d || ev.pointerId !== d.id) return;
    // `dx` is along the swipe (sideways, or up and down side by side); the other way scrolls.
    const dx = d.across ? ev.clientX - d.x0 : ev.clientY - d.y0;
    const dy = d.across ? ev.clientY - d.y0 : ev.clientX - d.x0;
    if (!d.active) {
      if (Math.abs(dx) < 10 && Math.abs(dy) < 10) return;
      if (Math.abs(dy) >= Math.abs(dx)) {
        this._drag = null;
        return;
      }
      d.active = true;
      d.item.classList.add('dragging');
      try {
        d.item.setPointerCapture(ev.pointerId);
      } catch (_) {
        /* ignore */
      }
    }
    d.dx = dx;
    d.item.style.setProperty(d.across ? '--x' : '--dy', `${dx}px`);
    d.item.style.opacity = String(Math.max(0.35, 1 - Math.abs(dx) / ((d.across ? d.item.offsetWidth : d.item.offsetHeight) || 1)));
  }

  _onPointerUp(ev, cancelled) {
    const d = this._drag;
    this._drag = null;
    if (!d || !d.active) return;
    this._suppressClick = true;
    setTimeout(() => {
      this._suppressClick = false;
    }, 80);
    d.item.classList.remove('dragging');
    // Up and down, a notification is shorter than it is wide, so a shorter swipe counts.
    const size = d.across ? d.item.offsetWidth : Math.max(60, d.item.offsetHeight);
    // Its card was replaced while the finger was down: the alert came back as a new incident, so it isn't dismissed.
    const replaced = this._items.get(d.alert.id) !== d.item;
    if (!cancelled && !replaced && Math.abs(d.dx) > (size || 1) * 0.35) {
      this._animateOut(d.item, Math.sign(d.dx), this._dismissAfter(d.alert));
    } else {
      d.item.style.setProperty(d.across ? '--x' : '--dy', '0px');
      d.item.style.opacity = '';
    }
  }

  _haptic() {
    this._fire('haptic', 'light');
  }

  _fire(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail, bubbles: true, composed: true }));
  }
}

// ---------- visual editor ----------

let haComponentsReady;
function loadHaComponents() {
  if (!haComponentsReady) {
    haComponentsReady = (async () => {
      if (!customElements.get('ha-form')) {
        try {
          const helpers = await window.loadCardHelpers?.();
          const card = await helpers?.createCardElement({ type: 'entities', entities: [] });
          await card?.constructor?.getConfigElement?.();
        } catch (_) {
          /* ha-form is normally already loaded inside the card editor */
        }
      }
      await Promise.race([customElements.whenDefined('ha-form'), new Promise((r) => setTimeout(r, 3000))]);
    })();
  }
  return haComponentsReady;
}

const SEVERITY_OPTIONS = [
  { value: 'critical', label: 'Critical (red, sorted first)' },
  { value: 'warning', label: 'Warning (orange)' },
  { value: 'info', label: 'Info' },
];
const ALIGN_OPTIONS = [
  { value: 'left', label: 'Left' },
  { value: 'center', label: 'Center' },
  { value: 'right', label: 'Right' },
];
const sel = {
  text: { text: {} },
  multiline: { text: { multiline: true } },
  bool: { boolean: {} },
  icon: { icon: {} },
  action: { ui_action: {} },
  yaml: { object: {} },
  entity: { entity: {} },
  person: { entity: { filter: [{ domain: 'person' }] } },
  zones: { entity: { filter: [{ domain: 'zone' }], multiple: true } },
  zone: { entity: { filter: [{ domain: 'zone' }] } },
  time: { time: {} },
  color: { color_rgb: {} },
  num: (min, max, unit, step = 1) => ({ number: { min, max, step, mode: 'box', unit_of_measurement: unit } }),
  select: (options, extra = {}) => ({ select: { mode: 'dropdown', options, ...extra } }),
};
const grid = (...schema) => ({ type: 'grid', name: '', schema });
const expandable = (name, title, icon, schema) => ({ type: 'expandable', name, title, icon, flatten: true, schema });

const LABELS = {
  title: 'Title',
  persistent_notifications: 'Show Home Assistant notifications',
  when_empty: 'When there is nothing to show',
  show_header: 'Show header',
  header_align: 'Header alignment',
  header_padding_left: 'Padding left',
  header_padding_right: 'Padding right',
  count_position: 'Count',
  snoozed_position: 'Snoozed chip',
  width: 'Width',
  height: 'Max height when expanded',
  collapsed_height: 'Max height when collapsed',
  card_align: 'Card alignment',
  card_style: 'Card look',
  background_color: 'Card background',
  background_opacity: 'Background opacity',
  text_color: 'Text color',
  compact: 'Compact when collapsed',
  max_peek: 'Cards peeking behind',
  peek_offset: 'Peek offset',
  message_lines: 'Message lines',
  message_overflow: 'Longer messages',
  scroll_direction: 'Scroll direction',
  auto_collapse: 'Auto-collapse after',
  keep_expanded: 'Keep expanded',
  keep_expanded_width: 'Card at least',
  layout: 'Expanded layout',
  item_width: 'Notification width',
  expand_to: 'Opens toward',
  sort: 'Sort by',
  show_time: 'Show time',
  group_label: 'Group on each card',
  header_font_size: 'Header',
  group_font_size: 'Group name',
  title_font_size: 'Notification title',
  message_font_size: 'Message',
  group_stacks: 'Fold groups into sub-stacks when expanded',
  show_groups: 'Only show these groups',
  show_ungrouped: 'Also show alerts without a group',
  zone_person: 'Person for zones',
  persistent_severity: 'Severity',
  persistent_icon: 'Icon',
  persistent_group: 'Group',
  empty_text: 'Empty text',
  storage_key: 'Storage key',
  styles: 'Custom CSS (Advanced)',
  snooze: 'Allow snoozing',
  snooze_display: 'Snooze control',
  snooze_label: 'Snooze button text',
  template_name: 'Share this card as template',
  templates: 'Use templates',
  label: 'Text shown',
  type: 'Snooze',
  minutes: 'Duration',
  time: 'Until',
  until_zone: 'Zone',
  person: 'Person',
  until_conditions: 'Conditions',
  max_minutes: 'At most (optional)',
  id: 'ID',
  name: 'Name',
  color: 'Color',
  icon: 'Icon',
  severity: 'Severity',
  show_name: 'Show group name on cards',
  stack: 'Fold into a sub-stack',
  show_heading: 'Show a heading above its alerts',
  dismissible: 'Dismissible',
  snoozable: 'Snoozable',
  tap_action: 'Tap action',
  conditions: 'Only when (conditions, YAML)',
  quiet_start: 'Quiet from',
  quiet_end: 'Quiet until',
  quiet_critical: 'Critical alerts still show',
  zones: 'Zones',
  zone_mode: 'Show when the person is',
  group: 'Group',
  message: 'Message',
  state: 'State is',
  state_not: 'State is not',
  above: 'Above',
  below: 'Below',
  attribute: 'Attribute',
  combine: 'Combine into one notification',
  combined_title: 'Title when combined',
  combined_message: 'Message when combined',
  entity: 'Entity',
  confirm: 'Tap twice to confirm',
  dismiss: 'Dismiss after action',
  confirm_text: 'Confirm text',
};

const HELPERS = {
  group_stacks:
    "Off: each group lists its alerts open under a heading instead (turn a group's heading off in its settings).",
  when_empty:
    'Hide: takes no space. Keep its space: invisible, but holds the height of the collapsed card so nothing below moves. Show: displays the empty text.',
  width: 'e.g. 360px or 90%. Blank fills the space.',
  height:
    'e.g. 420px. The list scrolls past it. Side by side, up and down then scrolls the list instead of dismissing a notification: use its X.',
  collapsed_height:
    'In px, includes the peeking cards. Tighter peeks first, then fewer peeking cards, then the top card fades out at the bottom.',
  show_groups: 'Leave empty to show every group.',
  compact: 'Hides buttons until the stack is opened, or until a single card is tapped. Keeps the collapsed stack short.',
  group_label: 'Color dot keeps the group color next to the title without the name. The icon uses the group color either way.',
  card_style: 'Match my theme draws each notification as a normal Home Assistant card, so themes like Frosted Glass style it like your other cards.',
  background_color: 'Leave empty to use your theme. Groups and alerts can set their own.',
  background_opacity: 'Below 100% the theme or glass shows through, e.g. 40% for a frosted tint.',
  text_color: 'Titles use it as is; messages and times a little softer. Empty: theme colors.',
  message_overflow: 'Scrolling moves slowly through text past the line limit: up and back, or right to left like a ticker. Tap a card to show it all.',
  scroll_direction: 'Right to left keeps each message on one line and scrolls it like a ticker. Message lines then doesn\'t apply.',
  zone_person: 'Used when the viewer has no person, e.g. a wall tablet. Groups can override it.',
  keep_expanded:
    'Shows every notification without stacking. "Wide enough" does it only on wider cards (a desktop or tablet) and stacks on phones. Set a max height to scroll a long list.',
  keep_expanded_width: "The card's own width, not the screen's.",
  layout:
    'Side by side puts the expanded list in a row that scrolls sideways, and the closed stack peeks out toward that side. Swipe a notification up or down to dismiss it; with a max height when expanded, up and down scrolls the list instead, and the X dismisses.',
  expand_to: 'Left puts the first notification at the right edge, with the row running leftward.',
  item_width: 'Width of each notification side by side, at least 160px (the title needs about 240px to show). Never wider than the card.',
  storage_key: 'Give a second copy of this card its own dismiss/snooze memory.',
  until_zone: 'Ends the next time this person arrives. If they are there already, it waits until they leave and come back.',
  person: 'Blank: whoever is viewing (or the zone person set for the group or card).',
  until_conditions: 'Ends the next time all of these match, e.g.\n- entity: binary_sensor.rain_expected\n  state: "on"',
  max_minutes: 'Without a limit it ends when that happens, or after 30 days.',
  template_name: 'Other cards can then reuse this card\'s groups, alerts and snooze options by this name.',
  templates: 'Pick shared templates, or type dashboard/name. This card\'s own groups and alerts are added on top.',
};
const ALERT_HELPERS = {
  state: 'Comma separated. Use the state as shown (Clear, Unlocked) or its raw value (off, unlocked); not case-sensitive. Leave all match fields blank to match "on".',
  title: 'Placeholders like {name}, or a Home Assistant template: {{ states(entity) }}',
  message:
    'Placeholders: {name} {state} {value} {since} {attr:key}. Or a Home Assistant template with {{ }}, which gets entity, entities, name, names and count.',
  combined_title: 'Used when 2+ entities match. Adds {count} and {names}.',
  conditions: '- entity: input_boolean.away_mode\n  state: "on"',
  id: 'Keeps dismiss/snooze memory if you reorder alerts.',
};
const GROUP_HELPERS = {
  stack: 'Off: its alerts list open in the expanded list, under a heading with its name.',
  show_heading: 'Name, count and an X that clears the group, above its alerts once two or more are showing. Off: its alerts mix with the others.',
  zone_person: 'Blank: whoever is viewing (or the card\'s person for zones).',
  quiet_critical: 'Turn off to hide critical alerts in this group during quiet hours too.',
  conditions: '- entity: input_boolean.guest_mode\n  state: "off"',
};

const ALERT_FORM_KEYS = [
  'id', 'group', 'title', 'message', 'severity', 'icon', 'background_color', 'text_color', 'combine', 'combined_title', 'combined_message',
  'state', 'state_not', 'above', 'below', 'attribute', 'conditions', 'dismissible', 'snoozable', 'tap_action',
];
const GROUP_KEYS = [
  'id', 'name', 'color', 'icon', 'background_color', 'text_color', 'severity', 'show_name', 'stack', 'show_header', 'dismissible', 'snoozable',
  'tap_action', 'conditions', 'quiet_hours', 'zones', 'zone_mode', 'zone_person',
];

const schemaKeys = (schema) => schema.flatMap((s) => (s.schema ? schemaKeys(s.schema) : s.name ? [s.name] : []));
const listToText = (v) => toList(v).join(', ');
const textToList = (t) => {
  const parts = String(t ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return parts.length === 0 ? undefined : parts.length === 1 ? parts[0] : parts;
};

const SNOOZE_SCHEMA = [
  { name: 'snooze', selector: sel.bool },
  grid(
    {
      name: 'snooze_display',
      selector: sel.select([
        { value: 'icon', label: 'Icon next to dismiss' },
        { value: 'button', label: 'Button with the actions' },
      ]),
    },
    { name: 'snooze_label', selector: sel.text }
  ),
];

const ADVANCED_SCHEMA = [
  { name: 'empty_text', selector: sel.text },
  { name: 'storage_key', selector: sel.text },
];

const EDITOR_STYLE = `
:host { display: block; }
.ed { display: flex; flex-direction: column; gap: 12px; }
h3 { margin: 12px 0 0; font-size: 15px; font-weight: 600; display: flex; align-items: center; gap: 8px; }
h3 ha-icon { --mdc-icon-size: 20px; color: var(--secondary-text-color); }
.hint, .note { margin: -6px 0 0; font-size: 12px; color: var(--secondary-text-color); }
.note:empty { display: none; }
.note.err { color: var(--error-color, #db4437); }
.list { display: flex; flex-direction: column; gap: 8px; }
.rowbox {
  display: flex; gap: 8px; align-items: flex-start;
  padding: 10px; border-radius: 12px; border: 1px solid var(--divider-color);
}
.rowbox > ha-form { flex: 1 1 auto; min-width: 0; }
.tools { display: flex; flex-direction: column; gap: 2px; }
.tool {
  all: unset; cursor: pointer; width: 32px; height: 32px; border-radius: 50%;
  display: flex; align-items: center; justify-content: center; color: var(--secondary-text-color);
}
.tool:hover { background: rgba(var(--rgb-primary-text-color, 0, 0, 0), 0.06); }
.tool[disabled] { opacity: 0.3; pointer-events: none; }
.tool ha-icon { --mdc-icon-size: 20px; }
.add {
  all: unset; cursor: pointer; align-self: flex-start;
  display: inline-flex; align-items: center; gap: 6px;
  padding: 6px 12px; border-radius: 18px; font-size: 14px; font-weight: 500;
  color: var(--primary-color); border: 1px solid var(--primary-color);
}
.add ha-icon { --mdc-icon-size: 18px; }
details { border: 1px solid var(--divider-color); border-radius: 12px; overflow: hidden; }
summary {
  list-style: none; cursor: pointer; display: flex; align-items: center; gap: 10px;
  padding: 8px 8px 8px 12px; font-weight: 500;
}
summary::-webkit-details-marker { display: none; }
summary .dot { width: 10px; height: 10px; border-radius: 50%; flex: 0 0 auto; background: var(--primary-color); }
summary .sum { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
summary .sub { font-size: 12px; color: var(--secondary-text-color); font-weight: 400; }
summary .tools { flex-direction: row; }
.body { padding: 4px 12px 12px; display: flex; flex-direction: column; gap: 10px; }
.subhead { font-size: 13px; font-weight: 600; color: var(--secondary-text-color); margin-top: 6px; }
.body .note { margin: 0; }
.btnrow { display: flex; flex-wrap: wrap; gap: 8px; }
summary > ha-icon { --mdc-icon-size: 20px; color: var(--secondary-text-color); }
`;

class NotificationStackCardEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: 'open' });
    this._open = new Set();
    this._bindings = [];
    this._drafts = new Map(); // text typed into list fields, kept so a trailing comma survives the redraw
    this._tplOptions = [];
    this._tpl = { key: '', groups: [], alerts: 0, errors: [], loading: false };
  }

  set hass(hass) {
    const first = !this._hass;
    this._hass = hass;
    this._bindings.forEach((b) => (b.el.hass = hass));
    if (first) {
      this._discover();
      this._loadTemplates();
    }
  }

  setConfig(config) {
    this._config = clone(config) || {};
    this._loadTemplates();
    this._render();
  }

  connectedCallback() {
    loadHaComponents().then(() => this._render(true));
  }

  // ----- templates -----

  _discover() {
    if (!this._hass?.callWS) return;
    TemplateStore.discover(this._hass).then((opts) => {
      this._tplOptions = opts;
      this._refreshAll();
    });
  }

  _loadTemplates() {
    const refs = toList(this._config?.templates);
    const key = JSON.stringify(refs);
    if (!this._hass?.callWS || key === this._tpl.key) return;
    this._tpl = { key, groups: [], alerts: 0, errors: [], loading: refs.length > 0 };
    if (!refs.length) return this._refreshAll();
    Promise.all(refs.map((r) => TemplateStore.resolve(this._hass, r).catch((e) => ({ error: String(e?.message || e) })))).then(
      (res) => {
        if (key !== this._tpl.key) return;
        const ok = res.filter((x) => !x.error);
        this._tpl = {
          key,
          groups: ok.flatMap((t) => t.groups),
          alerts: ok.reduce((n, t) => n + t.alerts.length, 0),
          errors: res.filter((x) => x.error).map((x) => x.error),
          loading: false,
        };
        this._refreshAll();
      }
    );
  }

  _refreshAll() {
    this._bindings.forEach((b) => b.refresh());
  }

  // ----- config access -----

  _alerts() {
    return toList(this._config.alerts);
  }

  _groups() {
    const g = this._config.groups;
    if (Array.isArray(g)) return g;
    if (isObj(g)) return Object.entries(g).map(([id, v]) => ({ id, ...v }));
    return [];
  }

  /** Local groups plus template groups (local wins), for pickers and inheritance. */
  _allGroups() {
    const map = new Map();
    this._tpl.groups.forEach((g) => map.set(g.id, { ...g, fromTemplate: true }));
    normalizeGroups(this._groups()).forEach((g, id) => map.set(id, g));
    return map;
  }

  _groupOptions(noneLabel) {
    const opts = [...this._allGroups().values()].map((g) => ({
      value: String(g.id),
      label: `${g.name || g.id}${g.fromTemplate ? ' (template)' : ''}`,
    }));
    return noneLabel ? [{ value: '__none', label: noneLabel }, ...opts] : opts;
  }

  _snoozeList() {
    return this._config.snooze_options ? toList(this._config.snooze_options) : clone(DEFAULT_SNOOZE);
  }

  _entityRows(rule) {
    if (rule.entities) return toList(rule.entities).map((e) => (typeof e === 'string' ? { entity: e } : { ...e }));
    return [{ entity: rule.entity || '' }];
  }

  _commit(cfg) {
    this._config = cfg;
    this._loadTemplates();
    this._render();
    this.dispatchEvent(new CustomEvent('config-changed', { detail: { config: cfg }, bubbles: true, composed: true }));
  }

  _patch(fn) {
    const cfg = clone(this._config);
    fn(cfg);
    this._commit(cfg);
  }

  /** Write top-level keys from a form, dropping blanks, defaults and replaced legacy keys. */
  _setTop(value, keys) {
    this._patch((cfg) => {
      for (const k of keys) {
        const v = value[k];
        if (isBlank(v) || (k in DEFAULTS && deepEq(v, DEFAULTS[k]))) delete cfg[k];
        else cfg[k] = v;
      }
      if (keys.includes('when_empty')) delete cfg.hide_when_empty;
      if (keys.includes('snoozed_position')) delete cfg.show_snoozed;
    });
  }

  _setList(key, list, isDefault = () => false) {
    this._patch((cfg) => {
      if (!list.length || isDefault(list)) delete cfg[key];
      else cfg[key] = list;
    });
  }

  _setAlert(i, rule) {
    const alerts = this._alerts().map(clone);
    alerts[i] = rule;
    this._setList('alerts', alerts);
  }

  _topData() {
    const c = this._config;
    return {
      ...DEFAULTS,
      ...c,
      when_empty: oneOf(c.when_empty, EMPTY_MODES, c.hide_when_empty === false ? 'show' : 'hide'),
      snoozed_position: oneOf(c.snoozed_position, SNOOZED_POSITIONS, c.show_snoozed === false ? 'hidden' : 'buttons'),
      scroll_direction: oneOf(c.scroll_direction, SCROLL_DIRECTIONS, 'vertical'),
      keep_expanded: keepExpandedOf(c.keep_expanded),
      layout: oneOf(c.layout, LAYOUTS, 'vertical'),
      expand_to: oneOf(c.expand_to, EXPAND_TO, 'right'),
      persistent_group: c.persistent_group || '__none',
    };
  }

  // ----- render -----

  _structure() {
    return JSON.stringify({
      ready: !!customElements.get('ha-form'),
      s: this._snoozeList().length,
      g: this._groups().map((g) => toList(g.snooze_options).length),
      a: this._alerts().map((r) => [this._entityRows(r).length, toList(r.actions).length, toList(r.snooze_options).length]),
    });
  }

  _render(force = false) {
    if (!this._config) return;
    const struct = this._structure();
    if (!force && struct === this._struct && this._bindings.length) return this._refreshAll();
    this._struct = struct;
    this._build();
  }

  _form(schema, data, onChange, helpers = HELPERS) {
    const el = document.createElement('ha-form');
    const binding = {
      el,
      refresh: () => {
        el.schema = typeof schema === 'function' ? schema() : schema;
        el.data = data();
      },
    };
    el.hass = this._hass;
    el.computeLabel = (s) => LABELS[s.name] ?? s.title ?? s.name;
    el.computeHelper = (s) => helpers[s.name];
    el.addEventListener('value-changed', (ev) => {
      ev.stopPropagation();
      onChange(ev.detail.value || {});
    });
    binding.refresh();
    this._bindings.push(binding);
    return el;
  }

  /** Register a non-form element that updates on every config change, and run it now. */
  _live(refresh) {
    this._bindings.push({ el: {}, refresh });
    refresh();
  }

  _tool(icon, title, onClick, disabled = false) {
    const b = document.createElement('button');
    b.className = 'tool';
    b.title = title;
    if (disabled) b.setAttribute('disabled', '');
    b.innerHTML = `<ha-icon icon="${icon}"></ha-icon>`;
    b.addEventListener('click', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      onClick();
    });
    return b;
  }

  _addButton(text, onClick, icon = 'mdi:plus') {
    const b = document.createElement('button');
    b.className = 'add';
    b.innerHTML = `<ha-icon icon="${esc(icon)}"></ha-icon><span>${esc(text)}</span>`;
    b.addEventListener('click', onClick);
    return b;
  }

  _heading(icon, text, hint) {
    const frag = document.createDocumentFragment();
    const h = document.createElement('h3');
    h.innerHTML = `<ha-icon icon="${icon}"></ha-icon>${esc(text)}`;
    frag.appendChild(h);
    if (hint) {
      const p = document.createElement('p');
      p.className = 'hint';
      p.textContent = hint;
      frag.appendChild(p);
    }
    return frag;
  }

  _rowBox(form, idx, len, onMove, onDelete) {
    const box = document.createElement('div');
    box.className = 'rowbox';
    const tools = document.createElement('div');
    tools.className = 'tools';
    if (onMove) {
      tools.appendChild(this._tool('mdi:arrow-up', 'Move up', () => onMove(idx, -1), idx === 0));
      tools.appendChild(this._tool('mdi:arrow-down', 'Move down', () => onMove(idx, 1), idx === len - 1));
    }
    tools.appendChild(this._tool('mdi:delete-outline', 'Remove', () => onDelete(idx)));
    box.append(form, tools);
    return box;
  }

  _panel(key, summaryFill, bodyFill, tools) {
    const d = document.createElement('details');
    if (this._open.has(key)) d.open = true;
    d.addEventListener('toggle', () => (d.open ? this._open.add(key) : this._open.delete(key)));
    const s = document.createElement('summary');
    summaryFill(s);
    const t = document.createElement('div');
    t.className = 'tools';
    tools.forEach((x) => t.appendChild(x));
    s.appendChild(t);
    const body = document.createElement('div');
    body.className = 'body';
    bodyFill(body);
    d.append(s, body);
    return d;
  }

  _build() {
    this._bindings = [];
    const root = this.shadowRoot;
    root.innerHTML = `<style>${EDITOR_STYLE}</style><div class="ed"></div>`;
    const ed = root.querySelector('.ed');
    if (!customElements.get('ha-form')) {
      ed.textContent = 'Loading editor…';
      return;
    }

    const generalSchema = () => [
      { name: 'title', selector: sel.text },
      {
        name: 'when_empty',
        selector: sel.select([
          { value: 'hide', label: 'Hide (takes no space)' },
          { value: 'reserve', label: 'Keep its space (invisible)' },
          { value: 'show', label: 'Show the empty text' },
        ]),
      },
      { name: 'persistent_notifications', selector: sel.bool },
      expandable('g_header', 'Header', 'mdi:format-title', [
        grid({ name: 'show_header', selector: sel.bool }, { name: 'header_align', selector: sel.select(ALIGN_OPTIONS) }),
        grid(
          {
            name: 'count_position',
            selector: sel.select([
              { value: 'right', label: 'Right of the title' },
              { value: 'left', label: 'Left of the title' },
              { value: 'hidden', label: 'Hidden' },
            ]),
          },
          {
            name: 'snoozed_position',
            selector: sel.select([
              { value: 'buttons', label: 'With the buttons' },
              { value: 'before_title', label: 'Before the title' },
              { value: 'after_title', label: 'After the title' },
              { value: 'hidden', label: 'Hidden' },
            ]),
          }
        ),
        grid(
          { name: 'header_padding_left', selector: sel.num(0, 200, 'px') },
          { name: 'header_padding_right', selector: sel.num(0, 200, 'px') }
        ),
      ]),
      expandable('g_layout', 'Size and layout', 'mdi:arrow-expand-all', [
        {
          name: 'card_style',
          selector: sel.select([
            { value: 'theme', label: 'Match my theme (e.g. Frosted Glass)' },
            { value: 'glass', label: 'Built-in glass' },
          ]),
        },
        grid({ name: 'width', selector: sel.text }, { name: 'card_align', selector: sel.select(ALIGN_OPTIONS) }),
        grid({ name: 'collapsed_height', selector: sel.num(40, 2000, 'px') }, { name: 'height', selector: sel.text }),
        { name: 'compact', selector: sel.bool },
        grid({ name: 'max_peek', selector: sel.num(0, 5) }, { name: 'peek_offset', selector: sel.num(0, 40, 'px') }),
        grid(
          {
            name: 'sort',
            selector: sel.select([
              { value: 'severity', label: 'Severity, then newest' },
              { value: 'time', label: 'Newest first' },
            ]),
          },
          { name: 'auto_collapse', selector: sel.num(0, 600, 's') }
        ),
        grid(
          {
            name: 'keep_expanded',
            selector: sel.select([
              { value: 'never', label: 'No, stack and expand on tap' },
              { value: 'always', label: 'Always' },
              { value: 'wide', label: 'When the card is wide enough' },
            ]),
          },
          ...(this._topData().keep_expanded === 'wide' ? [{ name: 'keep_expanded_width', selector: sel.num(200, 4000, 'px') }] : [])
        ),
        grid(
          {
            name: 'layout',
            selector: sel.select([
              { value: 'vertical', label: 'Top to bottom' },
              { value: 'horizontal', label: 'Side by side' },
            ]),
          },
          ...(this._topData().layout === 'horizontal' ? [{ name: 'item_width', selector: sel.num(MIN_COL, 1000, 'px') }] : [])
        ),
        ...(this._topData().layout === 'horizontal'
          ? [
              {
                name: 'expand_to',
                selector: sel.select([
                  { value: 'right', label: 'To the right' },
                  { value: 'left', label: 'To the left' },
                ]),
              },
            ]
          : []),
      ]),
      expandable('g_text', 'Text', 'mdi:format-size', [
        grid(
          { name: 'title_font_size', selector: sel.num(8, 40, 'px') },
          { name: 'message_font_size', selector: sel.num(8, 40, 'px') }
        ),
        grid(
          { name: 'group_font_size', selector: sel.num(6, 30, 'px') },
          { name: 'header_font_size', selector: sel.num(8, 40, 'px') }
        ),
        grid(
          { name: 'message_lines', selector: sel.num(1, 10) },
          {
            name: 'message_overflow',
            selector: sel.select([
              { value: 'truncate', label: 'Cut off with …' },
              { value: 'scroll', label: 'Scroll through it' },
            ]),
          }
        ),
        ...(this._topData().message_overflow === 'scroll'
          ? [
              {
                name: 'scroll_direction',
                selector: sel.select([
                  { value: 'vertical', label: 'Top to bottom' },
                  { value: 'horizontal', label: 'Right to left' },
                ]),
              },
            ]
          : []),
        grid(
          { name: 'show_time', selector: sel.bool },
          {
            name: 'group_label',
            selector: sel.select([
              { value: 'name', label: 'Group name' },
              { value: 'dot', label: 'Color dot only' },
              { value: 'none', label: 'Nothing' },
            ]),
          }
        ),
      ]),
      expandable('g_colors', 'Colors and styling', 'mdi:palette-outline', [
        grid(
          { name: 'background_color', selector: sel.color },
          { name: 'background_opacity', selector: sel.num(0, 100, '%') }
        ),
        { name: 'text_color', selector: sel.color },
        { name: 'styles', selector: sel.multiline },
      ]),
      expandable('g_filter', 'Groups and zones', 'mdi:filter-variant', [
        { name: 'group_stacks', selector: sel.bool },
        { name: 'show_groups', selector: sel.select(this._groupOptions(), { multiple: true }) },
        { name: 'show_ungrouped', selector: sel.bool },
        { name: 'zone_person', selector: sel.person },
      ]),
    ];
    // scroll_direction only shows with Scroll, so list it explicitly; the form passes it through either way.
    const generalKeys = [
      ...new Set([...schemaKeys(generalSchema()), 'scroll_direction', 'keep_expanded_width', 'item_width', 'expand_to']),
    ];
    ed.appendChild(this._form(generalSchema, () => this._topData(), (v) => this._setTop(v, generalKeys)));

    this._buildTemplates(ed);
    this._buildSnooze(ed);
    this._buildGroups(ed);
    this._buildAlerts(ed);

    const pnSchema = () => [
      expandable('g_pn', 'Home Assistant notifications', 'mdi:bell-outline', [
        grid(
          { name: 'persistent_severity', selector: sel.select(SEVERITY_OPTIONS) },
          { name: 'persistent_icon', selector: sel.icon }
        ),
        { name: 'persistent_group', selector: sel.select(this._groupOptions('No group')) },
      ]),
      expandable('g_adv', 'Advanced', 'mdi:cog-outline', ADVANCED_SCHEMA),
    ];
    const pnKeys = ['persistent_severity', 'persistent_icon', 'persistent_group', ...schemaKeys(ADVANCED_SCHEMA)];
    ed.appendChild(
      this._form(pnSchema, () => this._topData(), (v) =>
        this._setTop({ ...v, persistent_group: v.persistent_group === '__none' ? '' : v.persistent_group }, pnKeys)
      )
    );
  }

  // ----- templates -----

  _buildTemplates(ed) {
    ed.appendChild(
      this._heading(
        'mdi:content-copy',
        'Templates',
        "Share this card's groups, alerts and snooze options, or reuse a template from any dashboard. Layout stays per card."
      )
    );
    const schema = () => [
      { name: 'template_name', selector: sel.text },
      { name: 'templates', selector: sel.select(this._tplOptions, { multiple: true, custom_value: true }) },
    ];
    ed.appendChild(this._form(schema, () => this._topData(), (v) => this._setTop(v, ['template_name', 'templates'])));
    const note = document.createElement('p');
    note.className = 'note';
    ed.appendChild(note);
    this._live(() => {
      const t = this._tpl;
      note.classList.toggle('err', t.errors.length > 0);
      if (t.loading) note.textContent = 'Loading templates…';
      else if (t.errors.length) note.textContent = t.errors.join(' · ');
      else if (t.key && t.key !== '[]')
        note.textContent = `From templates: ${t.groups.length} group(s), ${t.alerts} alert(s). Edit those on the card that shares them.`;
      else note.textContent = '';
    });
  }

  // ----- snooze -----

  _buildSnooze(ed) {
    ed.appendChild(this._heading('mdi:bell-sleep-outline', 'Snooze', 'Options people pick from when they snooze a notification.'));
    const keys = schemaKeys(SNOOZE_SCHEMA);
    ed.appendChild(this._form(SNOOZE_SCHEMA, () => this._topData(), (v) => this._setTop(v, keys)));
    const save = (next) => this._setList('snooze_options', next, (l) => deepEq(l, DEFAULT_SNOOZE));
    this._snoozeRows(ed, () => this._snoozeList(), save);
    ed.appendChild(this._addButton('Add snooze option', () => save([...this._snoozeList(), { label: '1 hour', minutes: 60 }])));
  }

  /** Editable rows for a list of snooze options, read with `get()` and written with `save(next)`. */
  _snoozeRows(container, get, save) {
    const list = document.createElement('div');
    list.className = 'list';
    const opts = get();
    const toRow = (o) => ({
      label: o.label,
      type: o.until_zone ? 'zone' : !isBlank(o.until_conditions) ? 'conditions' : o.until === 'tomorrow' ? 'tomorrow' : o.until ? 'until' : 'minutes',
      minutes: o.minutes ?? (o.hours ? o.hours * 60 : undefined),
      max_minutes: hasEvent(o) ? o.minutes ?? (o.hours ? o.hours * 60 : undefined) : undefined,
      time: o.until && o.until !== 'tomorrow' ? o.until : undefined,
      until_zone: o.until_zone,
      person: o.person,
      until_conditions: o.until_conditions,
    });
    const fromRow = (r) => {
      const o = { label: r.label || '' };
      if (r.type === 'tomorrow') o.until = 'tomorrow';
      else if (r.type === 'until') o.until = (r.time || '08:00').slice(0, 5);
      else if (r.type === 'zone' || r.type === 'conditions') {
        if (r.type === 'zone') {
          o.until_zone = r.until_zone || 'zone.home';
          if (r.person) o.person = r.person;
        } else o.until_conditions = isBlank(r.until_conditions) ? [{ entity: '', state: 'on' }] : r.until_conditions;
        if (Number(r.max_minutes) > 0) o.minutes = Number(r.max_minutes);
      } else o.minutes = Number(r.minutes) || 5;
      return o;
    };
    const schemaFor = (i) => {
      const row = toRow(get()[i] || {});
      return [
        grid(
          { name: 'label', selector: sel.text },
          {
            name: 'type',
            selector: sel.select([
              { value: 'minutes', label: 'For a duration' },
              { value: 'until', label: 'Until a time of day' },
              { value: 'tomorrow', label: 'Until tomorrow (midnight)' },
              { value: 'zone', label: 'Until someone arrives in a zone' },
              { value: 'conditions', label: 'Until conditions match' },
            ]),
          }
        ),
        ...(row.type === 'minutes' ? [{ name: 'minutes', selector: sel.num(1, 10080, 'min') }] : []),
        ...(row.type === 'until' ? [{ name: 'time', selector: sel.time }] : []),
        ...(row.type === 'zone'
          ? [grid({ name: 'until_zone', selector: sel.zone }, { name: 'person', selector: sel.person })]
          : []),
        ...(row.type === 'conditions' ? [{ name: 'until_conditions', selector: sel.yaml }] : []),
        ...(row.type === 'zone' || row.type === 'conditions'
          ? [{ name: 'max_minutes', selector: sel.num(1, 43200, 'min') }]
          : []),
      ];
    };
    const move = (i, d) => {
      const next = get().map(clone);
      [next[i], next[i + d]] = [next[i + d], next[i]];
      save(next);
    };
    const del = (i) => save(get().filter((_, j) => j !== i));

    opts.forEach((_, i) => {
      const form = this._form(
        () => schemaFor(i),
        () => toRow(get()[i] || {}),
        (v) => {
          const next = get().map(clone);
          next[i] = fromRow(v);
          save(next);
        }
      );
      list.appendChild(this._rowBox(form, i, opts.length, move, del));
    });
    container.appendChild(list);
  }

  /**
   * A collapsed "Snooze options" section for one group or alert. Without its own options it says which
   * options apply (and lists them); "Customize" copies those in to edit, "Reset to default" removes them.
   */
  _snoozeOverride(b, { key, own, setOwn, inherited, ownText, inheritedText }) {
    const labels = (l) => normalizeSnooze(l).map((o) => o.label).join(', ') || 'none';
    b.appendChild(
      this._panel(
        key,
        (s) => {
          s.innerHTML = '<ha-icon icon="mdi:bell-sleep-outline"></ha-icon><span class="sum"></span>';
          const sum = s.querySelector('.sum');
          this._live(() => {
            const n = own().length;
            sum.innerHTML = `Snooze options <span class="sub">${esc(n ? `${n} of its own` : `default (${inherited().from})`)}</span>`;
          });
        },
        (body) => {
          const note = document.createElement('p');
          note.className = 'note';
          body.appendChild(note);
          this._live(() => {
            const inh = inherited();
            note.textContent = own().length ? ownText(inh, labels(inh.list)) : inheritedText(inh, labels(inh.list));
          });
          if (own().length) {
            this._snoozeRows(body, own, setOwn);
            const row = document.createElement('div');
            row.className = 'btnrow';
            row.append(
              this._addButton('Add snooze option', () => setOwn([...own(), { label: '1 hour', minutes: 60 }])),
              this._addButton('Reset to default', () => setOwn([]), 'mdi:restore')
            );
            body.appendChild(row);
          } else {
            body.appendChild(this._addButton('Customize', () => setOwn(clone(toList(inherited().list))), 'mdi:pencil-outline'));
          }
        },
        []
      )
    );
  }

  // ----- groups -----

  _buildGroups(ed) {
    ed.appendChild(
      this._heading(
        'mdi:shape-outline',
        'Groups',
        'Shared settings for alerts: color, icon, severity, buttons, quiet hours and zones.'
      )
    );
    const groups = this._groups();
    const save = (next) => this._setList('groups', next);
    // "Show a heading" only applies while the group lists open: stack off, or the card's group_stacks off.
    const schema = (i) => () => [
      grid({ name: 'name', selector: sel.text }, { name: 'id', selector: sel.text }),
      grid({ name: 'color', selector: sel.color }, { name: 'icon', selector: sel.icon }),
      grid({ name: 'background_color', selector: sel.color }, { name: 'text_color', selector: sel.color }),
      { name: 'severity', selector: sel.select([{ value: '__default', label: 'Default (info)' }, ...SEVERITY_OPTIONS]) },
      grid({ name: 'show_name', selector: sel.bool }, { name: 'stack', selector: sel.bool }),
      ...(this._topData().group_stacks === false || (this._groups()[i] || {}).stack === false
        ? [{ name: 'show_heading', selector: sel.bool }]
        : []),
      grid({ name: 'dismissible', selector: sel.bool }, { name: 'snoozable', selector: sel.bool }),
      { name: 'tap_action', selector: sel.action },
      expandable('q', 'Quiet hours', 'mdi:weather-night', [
        grid({ name: 'quiet_start', selector: sel.time }, { name: 'quiet_end', selector: sel.time }),
        { name: 'quiet_critical', selector: sel.bool },
      ]),
      expandable('z', 'Zones', 'mdi:map-marker-radius-outline', [
        { name: 'zones', selector: sel.zones },
        grid(
          {
            name: 'zone_mode',
            selector: sel.select([
              { value: 'inside', label: 'Inside one of these zones' },
              { value: 'outside', label: 'Outside all of these zones' },
            ]),
          },
          { name: 'zone_person', selector: sel.person }
        ),
      ]),
      { name: 'conditions', selector: sel.yaml },
    ];
    const toForm = (g) => ({
      id: g.id,
      name: g.name,
      color: g.color,
      icon: g.icon,
      background_color: g.background_color,
      text_color: g.text_color,
      severity: validSeverity(g.severity) || '__default',
      show_name: g.show_name !== false,
      stack: g.stack !== false,
      show_heading: g.show_header !== false,
      dismissible: g.dismissible !== false,
      snoozable: (g.snoozable ?? g.dismissible) !== false,
      tap_action: g.tap_action,
      quiet_start: g.quiet_hours?.start,
      quiet_end: g.quiet_hours?.end,
      quiet_critical: g.quiet_hours?.allow_critical !== false,
      zones: toList(g.zones),
      zone_mode: g.zone_mode === 'outside' ? 'outside' : 'inside',
      zone_person: g.zone_person,
      conditions: g.conditions,
    });
    const fromForm = (old, v) => {
      const g = { id: old.id };
      if (v.id && v.id !== old.id) g.id = v.id.trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_') || old.id;
      if (v.name) g.name = v.name;
      if (!isBlank(v.color)) g.color = v.color;
      if (v.icon) g.icon = v.icon;
      if (!isBlank(v.background_color)) g.background_color = v.background_color;
      if (!isBlank(v.text_color)) g.text_color = v.text_color;
      if (validSeverity(v.severity)) g.severity = v.severity;
      if (v.show_name === false) g.show_name = false;
      if (v.stack === false) g.stack = false;
      if (v.show_heading === false) g.show_header = false;
      if (v.dismissible === false) g.dismissible = false;
      if (v.snoozable !== (v.dismissible !== false)) g.snoozable = v.snoozable;
      if (v.tap_action?.action) g.tap_action = v.tap_action;
      if (v.quiet_start && v.quiet_end) {
        g.quiet_hours = { start: v.quiet_start.slice(0, 5), end: v.quiet_end.slice(0, 5) };
        if (v.quiet_critical === false) g.quiet_hours.allow_critical = false;
      }
      if (!isBlank(v.zones)) {
        g.zones = toList(v.zones);
        if (v.zone_mode === 'outside') g.zone_mode = 'outside';
        if (v.zone_person) g.zone_person = v.zone_person;
      }
      if (!isBlank(v.conditions)) g.conditions = v.conditions;
      for (const [k, val] of Object.entries(old)) if (!(k in g) && !GROUP_KEYS.includes(k)) g[k] = val;
      return g;
    };

    const wrap = document.createElement('div');
    wrap.className = 'list';
    groups.forEach((g, i) => {
      const summary = (s) => {
        s.innerHTML = `<span class="dot"></span><ha-icon></ha-icon><span class="sum"></span>`;
        const [dot, icon, sum] = [s.querySelector('.dot'), s.querySelector('ha-icon'), s.querySelector('.sum')];
        this._live(() => {
          const cur = this._groups()[i] || {};
          const bits = [cur.id];
          if (cur.quiet_hours) bits.push(`quiet ${cur.quiet_hours.start}–${cur.quiet_hours.end}`);
          if (toList(cur.zones).length) bits.push(`${toList(cur.zones).length} zone(s)`);
          sum.innerHTML = `${esc(cur.name || cur.id)} <span class="sub">${esc(bits.join(' · '))}</span>`;
          dot.style.background = cssColor(cur.color) || 'var(--primary-color)';
          icon.setAttribute('icon', cur.icon || 'mdi:shape-outline');
        });
      };
      const body = (b) => {
        b.appendChild(
          this._form(
            schema(i),
            () => toForm(this._groups()[i] || {}),
            (v) => {
              const old = this._groups()[i];
              const next = this._groups().map(clone);
              next[i] = fromForm(old, v);
              this._patch((cfg) => {
                cfg.groups = next;
                if (next[i].id !== old.id) {
                  cfg.alerts = toList(cfg.alerts).map((r) => (r.group === old.id ? { ...r, group: next[i].id } : r));
                  if (cfg.persistent_group === old.id) cfg.persistent_group = next[i].id;
                  if (cfg.show_groups) cfg.show_groups = toList(cfg.show_groups).map((x) => (x === old.id ? next[i].id : x));
                }
              });
            },
            GROUP_HELPERS
          )
        );
        this._snoozeOverride(b, {
          key: `gs:${i}`,
          own: () => toList((this._groups()[i] || {}).snooze_options),
          setOwn: (list) => {
            const next = this._groups().map(clone);
            if (list.length) next[i].snooze_options = list;
            else delete next[i].snooze_options;
            this._setList('groups', next);
          },
          inherited: () => ({ from: "card's", list: this._snoozeList() }),
          inheritedText: (_, l) =>
            `Uses this card's snooze options: ${l}. Customize to give alerts in this group their own; an alert can still set its own.`,
          ownText: (_, l) =>
            `Alerts in this group use these instead of this card's options (${l}), unless an alert sets its own. Reset to default goes back to the card's.`,
        });
      };
      const move = (d) => {
        const next = this._groups().map(clone);
        [next[i], next[i + d]] = [next[i + d], next[i]];
        save(next);
      };
      wrap.appendChild(
        this._panel(`g:${i}`, summary, body, [
          this._tool('mdi:arrow-up', 'Move up', () => move(-1), i === 0),
          this._tool('mdi:arrow-down', 'Move down', () => move(1), i === groups.length - 1),
          this._tool('mdi:delete-outline', 'Remove group', () => save(this._groups().filter((_, j) => j !== i))),
        ])
      );
    });
    ed.appendChild(wrap);
    ed.appendChild(
      this._addButton('Add group', () => {
        const taken = new Set([...this._allGroups().keys()]);
        let n = this._groups().length + 1;
        while (taken.has(`group_${n}`)) n += 1;
        this._open.add(`g:${this._groups().length}`);
        save([...this._groups(), { id: `group_${n}`, name: `Group ${n}` }]);
      })
    );
  }

  // ----- alerts -----

  /** Prefix for the snooze note when this alert can't be snoozed anyway. */
  _snoozeOff(i) {
    if (this._config.snooze === false) return 'Snoozing is turned off for this card, so these won\'t show. ';
    return this._inherited(this._alerts()[i] || {}).snoozableEff ? '' : 'This alert isn\'t snoozable, so these won\'t show. ';
  }

  _alertSchema(i) {
    const rule = this._alerts()[i] || {};
    const g = rule.group ? this._allGroups().get(String(rule.group)) : undefined;
    const multi = this._entityRows(rule).length > 1;
    return [
      { name: 'group', selector: sel.select(this._groupOptions('No group')) },
      { name: 'title', selector: sel.text },
      { name: 'message', selector: sel.text },
      grid(
        {
          name: 'severity',
          selector: sel.select([
            { value: '__default', label: g ? `From group (${validSeverity(g.severity) || 'info'})` : 'Default (info)' },
            ...SEVERITY_OPTIONS,
          ]),
        },
        { name: 'icon', selector: sel.icon }
      ),
      grid({ name: 'background_color', selector: sel.color }, { name: 'text_color', selector: sel.color }),
      ...(multi
        ? [
            { name: 'combine', selector: sel.bool },
            ...(rule.combine
              ? [grid({ name: 'combined_title', selector: sel.text }, { name: 'combined_message', selector: sel.text })]
              : []),
          ]
        : []),
      expandable('g_match', 'When to show', 'mdi:filter-outline', [
        grid({ name: 'state', selector: sel.text }, { name: 'state_not', selector: sel.text }),
        grid({ name: 'above', selector: sel.num(undefined, undefined, undefined, 'any') }, { name: 'below', selector: sel.num(undefined, undefined, undefined, 'any') }),
        { name: 'attribute', selector: sel.text },
        { name: 'conditions', selector: sel.yaml },
      ]),
      grid({ name: 'dismissible', selector: sel.bool }, { name: 'snoozable', selector: sel.bool }),
      { name: 'tap_action', selector: sel.action },
      { name: 'id', selector: sel.text },
    ];
  }

  _inherited(rule) {
    const g = rule.group ? this._allGroups().get(String(rule.group)) : undefined;
    const dismissibleEff = (rule.dismissible ?? g?.dismissible) !== false;
    return {
      g,
      dismissible: g?.dismissible !== false,
      dismissibleEff,
      snoozableDefault: (g?.snoozable ?? dismissibleEff) !== false,
      snoozableEff: (rule.snoozable ?? g?.snoozable ?? dismissibleEff) !== false,
    };
  }

  /** What was typed into a comma-separated field, while it still means `value`; otherwise the value as text. */
  _draftText(key, value) {
    const d = this._drafts.get(key);
    return d !== undefined && deepEq(textToList(d), value) ? d : listToText(value);
  }

  _alertToForm(rule, i) {
    const inh = this._inherited(rule);
    return {
      group: rule.group ? String(rule.group) : '__none',
      title: rule.title,
      message: rule.message,
      severity: validSeverity(rule.severity) || '__default',
      icon: rule.icon,
      background_color: rule.background_color,
      text_color: rule.text_color,
      combine: !!rule.combine,
      combined_title: rule.combined_title,
      combined_message: rule.combined_message,
      state: this._draftText(`${i}:state`, rule.state),
      state_not: this._draftText(`${i}:state_not`, rule.state_not),
      above: rule.above,
      below: rule.below,
      attribute: rule.attribute,
      conditions: rule.conditions,
      dismissible: inh.dismissibleEff,
      snoozable: inh.snoozableEff,
      tap_action: rule.tap_action,
      id: rule.id,
    };
  }

  _alertFromForm(old, v) {
    const r = {};
    const put = (k, val) => {
      if (!isBlank(val)) r[k] = val;
    };
    put('id', v.id ?? old.id);
    if (old.entity !== undefined) r.entity = old.entity;
    if (old.entities !== undefined) r.entities = old.entities;
    if (v.group && v.group !== '__none') r.group = v.group;
    put('title', v.title);
    put('message', v.message);
    if (validSeverity(v.severity)) r.severity = v.severity;
    put('icon', v.icon);
    put('background_color', v.background_color);
    put('text_color', v.text_color);
    if (v.combine) {
      r.combine = true;
      put('combined_title', v.combined_title);
      put('combined_message', v.combined_message);
    }
    put('state', textToList(v.state));
    put('state_not', textToList(v.state_not));
    if (v.above !== undefined && v.above !== '' && Number.isFinite(Number(v.above))) r.above = Number(v.above);
    if (v.below !== undefined && v.below !== '' && Number.isFinite(Number(v.below))) r.below = Number(v.below);
    put('attribute', v.attribute);
    put('conditions', v.conditions);
    if (v.dismissible !== this._inherited(r).dismissible) r.dismissible = v.dismissible;
    if (v.snoozable !== this._inherited(r).snoozableDefault) r.snoozable = v.snoozable;
    if (v.tap_action?.action) r.tap_action = v.tap_action;
    for (const [k, val] of Object.entries(old)) if (!(k in r) && !ALERT_FORM_KEYS.includes(k) && k !== 'actions') r[k] = val;
    if (old.actions) r.actions = old.actions;
    return r;
  }

  _buildAlerts(ed) {
    ed.appendChild(
      this._heading('mdi:bell-badge-outline', 'Alerts', 'Each alert watches one or more entities. Tap a row to edit it.')
    );
    const alerts = this._alerts();
    const saveAll = (next) => this._setList('alerts', next);
    const wrap = document.createElement('div');
    wrap.className = 'list';

    alerts.forEach((rule, i) => {
      const summary = (s) => {
        s.innerHTML = `<span class="dot"></span><ha-icon></ha-icon><span class="sum"></span>`;
        const [dot, icon, sum] = [s.querySelector('.dot'), s.querySelector('ha-icon'), s.querySelector('.sum')];
        this._live(() => {
          const cur = this._alerts()[i] || {};
          const inh = this._inherited(cur);
          const sev = validSeverity(cur.severity) || validSeverity(inh.g?.severity) || 'info';
          dot.style.background =
            cssColor(cur.color ?? inh.g?.color) ||
            { critical: 'rgb(220,60,60)', warning: 'rgb(255,152,0)', info: 'var(--primary-color)' }[sev];
          icon.setAttribute('icon', cur.icon || inh.g?.icon || DEFAULT_ICONS[sev]);
          const rows = this._entityRows(cur).filter((e) => e.entity);
          const what = rows.length > 1 ? `${rows.length} entities` : rows[0]?.entity || 'No entity yet';
          sum.innerHTML = `${esc(cur.title || rows[0]?.name || 'New alert')} <span class="sub">${esc(what)}${
            inh.g ? ` · ${esc(inh.g.name || inh.g.id)}` : ''
          }</span>`;
        });
      };
      const body = (b) => {
        b.appendChild(
          this._form(
            () => this._alertSchema(i),
            () => this._alertToForm(this._alerts()[i] || {}, i),
            (v) => {
              ['state', 'state_not'].forEach((k) => this._drafts.set(`${i}:${k}`, v[k] ?? ''));
              this._setAlert(i, this._alertFromForm(this._alerts()[i] || {}, v));
            },
            ALERT_HELPERS
          )
        );
        this._buildEntityRows(b, i);
        this._buildActionRows(b, i);
        this._snoozeOverride(b, {
          key: `as:${rule.id || i}`,
          own: () => toList((this._alerts()[i] || {}).snooze_options),
          setOwn: (list) => {
            const next = clone(this._alerts()[i] || {});
            if (list.length) next.snooze_options = list;
            else delete next.snooze_options;
            this._setAlert(i, next);
          },
          inherited: () => {
            const cur = this._alerts()[i] || {};
            const g = cur.group ? this._allGroups().get(String(cur.group)) : undefined;
            return normalizeSnooze(g?.snooze_options).length
              ? { from: `${g.name || g.id} group's`, src: `the ${g.name || g.id} group's options`, list: g.snooze_options }
              : { from: "card's", src: "this card's options", list: this._snoozeList() };
          },
          inheritedText: (inh, l) => {
            const off = this._snoozeOff(i);
            return `${off}Uses ${inh.src}: ${l}. Customize to give this alert its own; they replace ${inh.src} for this alert only.`;
          },
          ownText: (inh, l) =>
            `${this._snoozeOff(i)}This alert uses its own options below instead of ${inh.src} (${l}). Reset to default goes back to them.`,
        });
      };
      const move = (d) => {
        const next = this._alerts().map(clone);
        [next[i], next[i + d]] = [next[i + d], next[i]];
        saveAll(next);
      };
      wrap.appendChild(
        this._panel(`a:${rule.id || i}`, summary, body, [
          this._tool('mdi:arrow-up', 'Move up', () => move(-1), i === 0),
          this._tool('mdi:arrow-down', 'Move down', () => move(1), i === alerts.length - 1),
          this._tool('mdi:delete-outline', 'Remove alert', () => saveAll(this._alerts().filter((_, j) => j !== i))),
        ])
      );
    });
    ed.appendChild(wrap);
    ed.appendChild(
      this._addButton('Add alert', () => {
        const id = `alert_${Date.now().toString(36)}`;
        this._open.add(`a:${id}`);
        saveAll([...this._alerts().map(clone), { id, entity: '' }]);
      })
    );
  }

  _writeEntities(i, rows) {
    const rule = clone(this._alerts()[i] || {});
    delete rule.entity;
    delete rule.entities;
    const clean = rows.map((r) => {
      const o = { entity: r.entity || '' };
      if (r.name) o.name = r.name;
      if (r.icon) o.icon = r.icon;
      return o;
    });
    if (clean.length === 1 && !clean[0].name && !clean[0].icon) rule.entity = clean[0].entity;
    else rule.entities = clean.map((o) => (o.name || o.icon ? o : o.entity));
    if (clean.length < 2) {
      delete rule.combine;
      delete rule.combined_title;
      delete rule.combined_message;
    }
    this._setAlert(i, rule.id ? { id: rule.id, ...rule } : rule);
  }

  _buildEntityRows(b, i) {
    const head = document.createElement('div');
    head.className = 'subhead';
    head.textContent = 'Entities';
    b.appendChild(head);
    const rows = this._entityRows(this._alerts()[i] || {});
    const schema = [grid({ name: 'entity', selector: sel.entity }, { name: 'name', selector: sel.text })];
    const list = document.createElement('div');
    list.className = 'list';
    rows.forEach((_, j) => {
      const form = this._form(
        schema,
        () => this._entityRows(this._alerts()[i] || {})[j] || {},
        (v) => {
          const cur = this._entityRows(this._alerts()[i] || {});
          cur[j] = { ...cur[j], entity: v.entity || '', name: v.name || '' };
          this._writeEntities(i, cur);
        }
      );
      list.appendChild(
        this._rowBox(form, j, rows.length, null, () => {
          const cur = this._entityRows(this._alerts()[i] || {}).filter((_, k) => k !== j);
          this._writeEntities(i, cur.length ? cur : [{ entity: '' }]);
        })
      );
    });
    b.appendChild(list);
    b.appendChild(
      this._addButton('Add entity', () => this._writeEntities(i, [...this._entityRows(this._alerts()[i] || {}), { entity: '' }]))
    );
  }

  _buildActionRows(b, i) {
    const head = document.createElement('div');
    head.className = 'subhead';
    head.textContent = 'Buttons';
    b.appendChild(head);
    const getActions = () => toList((this._alerts()[i] || {}).actions).map(clone);
    const save = (next) => {
      const rule = clone(this._alerts()[i] || {});
      if (next.length) rule.actions = next;
      else delete rule.actions;
      this._setAlert(i, rule);
    };
    const schema = [
      grid({ name: 'name', selector: sel.text }, { name: 'icon', selector: sel.icon }),
      { name: 'tap_action', selector: sel.action },
      grid({ name: 'confirm', selector: sel.bool }, { name: 'dismiss', selector: sel.bool }),
      { name: 'confirm_text', selector: sel.text },
    ];
    const toForm = (btn) => {
      const { name, icon, confirm, dismiss, confirm_text, tap_action, ...rest } = btn;
      return { name, icon, confirm: !!confirm, dismiss: !!dismiss, confirm_text, tap_action: tap_action || (rest.action ? rest : undefined) };
    };
    const fromForm = (v) => {
      const o = {};
      if (v.name) o.name = v.name;
      if (v.icon) o.icon = v.icon;
      if (v.confirm) o.confirm = true;
      if (v.confirm && v.confirm_text) o.confirm_text = v.confirm_text;
      if (v.dismiss) o.dismiss = true;
      if (v.tap_action?.action) o.tap_action = v.tap_action;
      return o;
    };
    const actions = getActions();
    const list = document.createElement('div');
    list.className = 'list';
    const move = (j, d) => {
      const next = getActions();
      [next[j], next[j + d]] = [next[j + d], next[j]];
      save(next);
    };
    actions.forEach((_, j) => {
      const form = this._form(schema, () => toForm(getActions()[j] || {}), (v) => {
        const next = getActions();
        next[j] = fromForm(v);
        save(next);
      });
      list.appendChild(this._rowBox(form, j, actions.length, move, (k) => save(getActions().filter((_, x) => x !== k))));
    });
    b.appendChild(list);
    b.appendChild(
      this._addButton('Add button', () =>
        save([...getActions(), { name: 'Open', icon: 'mdi:open-in-app', tap_action: { action: 'more-info' } }])
      )
    );
  }
}

// ---------- registration ----------

/** Card picker ("By entity"): a ready-made alert for entities where one is obvious; nothing for the rest. */
const SUGGEST_BINARY = {
  moisture: 'critical', smoke: 'critical', gas: 'critical', carbon_monoxide: 'critical', safety: 'critical',
  door: 'warning', window: 'warning', garage_door: 'warning', opening: 'warning', problem: 'warning',
};
function suggestFor(hass, entityId) {
  const so = hass?.states?.[entityId];
  const [domain, objectId] = String(entityId).split('.');
  if (!so || !objectId) return null;
  const alert = { id: `alert_${objectId}`, entity: entityId };
  if (domain === 'lock') Object.assign(alert, { severity: 'warning', state: ['unlocked', 'open', 'jammed'] });
  else if (domain === 'binary_sensor' && SUGGEST_BINARY[so.attributes.device_class]) {
    alert.severity = SUGGEST_BINARY[so.attributes.device_class];
  } else return null;
  return { label: 'Notification when it needs attention', config: { type: CARD_TYPE, alerts: [alert] } };
}

if (!customElements.get('notification-stack-card-editor')) {
  customElements.define('notification-stack-card-editor', NotificationStackCardEditor);
}
if (!customElements.get('notification-stack-card')) {
  customElements.define('notification-stack-card', NotificationStackCard);
  window.customCards = window.customCards || [];
  window.customCards.push({
    type: 'notification-stack-card',
    name: 'Notification Stack Card',
    description: 'Stacked, tap-to-expand alerts with groups, templates, action buttons, dismiss and snooze.',
    preview: true,
    documentationURL: 'https://github.com/Big-Xan/notification-stack-card',
    getEntitySuggestion: suggestFor,
  });
  console.info(`%c NOTIFICATION-STACK-CARD %c v${NSC_VERSION} `, 'background:#c33;color:#fff', 'background:#333;color:#fff');
}
