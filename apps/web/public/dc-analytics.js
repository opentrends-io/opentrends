/* Public-site GA4 only. Configure via script data attributes.
 * Enhanced measurement must be OFF for this stream. Never read forms, typed
 * text or page content.
 * Optional features, each off unless its attribute is set, so a copy without
 * them behaves exactly like the original loader:
 *   data-paths="full"      report the real path (never the query or hash)
 *                          instead of collapsing unknown paths to /other.
 *   data-events="on"       also record clicks on links to other sites (host and
 *                          path only), scroll depth (25/50/75/90), clicks on
 *                          elements marked data-analytics="<event_name>" (with
 *                          an optional data-analytics-choice), and expose
 *                          window.dcTrack(name, params) for other actions.
 *   data-max-commands="n"  per-page-load command cap (default 100, max 1000).
 */
(() => {
  const w = window, d = document;
  const script = d.currentScript || d.querySelector('script[data-ga-id]');
  if (!script || w.__dcSiteAnalytics) return;
  const { gaId: id, site, hosts = '', paths, events, maxCommands } = script.dataset;
  if (!/^G-[A-Z0-9]+$/.test(id || '') || !/^[a-z0-9-]+$/.test(site || '')) return;
  const limit = Math.min(Math.max(Math.floor(Number(maxCommands)) || 100, 1), 1000);
  const optedOut = () => {
    try {
      const choice = JSON.parse(w.localStorage.getItem('dc-analytics-consent-v1') || 'null');
      return choice === 'denied' || choice?.value === 'denied' || choice?.status === 'denied';
    } catch { return false; }
  };
  const allowed = () => hosts.split(',').includes(w.location.hostname)
    && w.navigator.doNotTrack !== '1' && w.doNotTrack !== '1'
    && w.navigator.globalPrivacyControl !== true && !optedOut();
  if (!allowed()) return;
  w.__dcSiteAnalytics = true;
  const page = () => {
    const p = w.location.pathname.replace(/\/$/, '') || '/';
    if (paths === 'full') return p.slice(0, 200);
    return /^\/(?:en|zh|privacy|privacy\.html|terms|terms\.html|notices\.html|about|pricing|docs)?$/.test(p)
      ? p : '/other';
  };
  const referrer = () => {
    try { const u = new URL(d.referrer); return /^https?:$/.test(u.protocol) ? u.origin + '/' : ''; }
    catch { return ''; }
  };
  w.dataLayer = w.dataLayer || [];
  let commands = 0;
  function tag() {
    if (commands < limit && w.dataLayer.length < limit) {
      commands += 1;
      w.dataLayer.push(arguments);
    }
  }
  const context = () => ({
    page_location: w.location.origin + page(), page_referrer: referrer(),
    page_title: site + ' ' + page(), site, product_id: site,
    language: /^\/en(?:\/|$)/.test(w.location.pathname) ? 'en'
      : /^\/zh(?:\/|$)/.test(w.location.pathname) ? 'zh' : (d.documentElement?.lang || 'und'),
  });
  const campaign = {};
  for (const key of ['source', 'medium', 'campaign', 'content']) {
    const value = w.location.searchParams?.get('utm_' + key)
      || new URL(w.location.href).searchParams.get('utm_' + key);
    if (value && /^[a-zA-Z][a-zA-Z0-9_-]{0,49}$/.test(value) && !/\d{7,}/.test(value)) {
      campaign[key === 'campaign' ? 'campaign_name' : 'campaign_' + key] = value;
    }
  }
  tag('js', new Date());
  tag('config', id, { send_page_view: false, allow_google_signals: false,
    allow_ad_personalization_signals: false, cookie_domain: w.location.hostname,
    cookie_prefix: 'dc_' + site, cookie_expires: 180 * 86400, ...context(), ...campaign });
  let previous;
  function view() {
    if (!allowed()) { w['ga-disable-' + id] = true; return; }
    if (previous === w.location.pathname) return;
    previous = w.location.pathname;
    tag('set', context());
    tag('event', 'page_view', { send_to: id, ...context() });
  }
  view();
  const loader = d.createElement('script');
  loader.async = true;
  loader.src = 'https://www.googletagmanager.com/gtag/js?id=' + id;
  d.head.appendChild(loader);
  // Observe actual SPA route transitions, not query strings or in-page anchors.
  for (const method of ['pushState', 'replaceState']) {
    const original = w.history[method];
    w.history[method] = function () {
      const result = original.apply(this, arguments);
      w.setTimeout(view, 0);
      return result;
    };
  }
  w.addEventListener('popstate', view);
  w.addEventListener('storage', () => { if (!allowed()) w['ga-disable-' + id] = true; });

  if (events !== 'on') return;
  const NAME = /^[a-z][a-z0-9_]{0,39}$/;
  // Only short primitive values under plain names; never objects or text read
  // from the page.
  const clean = (params) => {
    const out = {};
    let count = 0;
    for (const [key, value] of Object.entries(params || {})) {
      if (count >= 10 || !NAME.test(key)) continue;
      if (typeof value === 'string') out[key] = value.slice(0, 100);
      else if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) out[key] = value;
      else continue;
      count += 1;
    }
    return out;
  };
  const send = (name, params) => {
    if (!NAME.test(name || '') || !allowed()) return;
    tag('event', name, { send_to: id, ...context(), ...clean(params) });
  };
  w.dcTrack = send;
  const area = (el) => {
    const marked = el.closest('[data-analytics-area]');
    if (marked) return marked.getAttribute('data-analytics-area');
    if (el.closest('header')) return 'header';
    if (el.closest('footer')) return 'footer';
    return 'main';
  };
  const outbound = (el) => {
    if (el.tagName !== 'A' || !el.href) return null;
    try {
      const url = new URL(el.href, w.location.href);
      return /^https?:$/.test(url.protocol) && url.hostname !== w.location.hostname ? url : null;
    } catch { return null; }
  };
  const onClick = (event) => {
    if (event.type === 'auxclick' && event.button !== 1) return;
    const target = event.target instanceof Element ? event.target : null;
    const el = target?.closest('a[href], [data-analytics]');
    if (!el) return;
    const url = outbound(el);
    const params = { link_area: area(el) };
    if (url) Object.assign(params, { outbound: true, link_domain: url.hostname, link_url: url.origin + url.pathname });
    const name = el.getAttribute('data-analytics');
    if (name) {
      const choice = el.getAttribute('data-analytics-choice');
      if (choice) params.choice = choice;
      send(name, params);
    } else if (url) {
      send('click', params);
    }
  };
  d.addEventListener('click', onClick, true);
  d.addEventListener('auxclick', onClick, true);
  // Scroll depth of the page itself, once per mark per path.
  let depthPath = '';
  let reached = 0;
  let pending = false;
  const depth = () => {
    pending = false;
    if (depthPath !== w.location.pathname) { depthPath = w.location.pathname; reached = 0; }
    const el = d.scrollingElement || d.documentElement;
    const room = el.scrollHeight - w.innerHeight;
    if (room < 200) return;
    const percent = (w.scrollY / room) * 100;
    for (const mark of [25, 50, 75, 90]) {
      if (percent >= mark && reached < mark) {
        reached = mark;
        send('scroll', { percent_scrolled: mark });
      }
    }
  };
  w.addEventListener('scroll', () => {
    if (!pending) { pending = true; w.requestAnimationFrame(depth); }
  }, { passive: true });
})();
