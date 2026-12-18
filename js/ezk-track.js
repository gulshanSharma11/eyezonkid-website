/*!
 * Eyezonkid visit tracking + store deep links.
 * - Gives every visitor a stable id (ezk_vid; do NOT rename: it ties a visitor's pages and their download together).
 * - Records where the visitor came from (UTM, click ids, referrer, landing page) on every page.
 * - Download buttons open the Play Store / App Store app on phones; on computers they keep their normal link.
 * Never blocks the page: loaded with `defer`, sends with sendBeacon/keepalive fetch, ignores every error.
 */
(function () {
  'use strict';

  /* ---- Settings: fill VISIT_URL in when the backend is live ---------------------- */
  var CFG = {
    VISIT_URL: '',                       // e.g. 'https://api.eyezonkid.com/<path>/web/visit' — empty = don't send yet
    ANDROID_PACKAGE: 'com.vasventures.eyezonkid',
    IOS_APP_ID: '6818751086',
    IOS_URL: 'https://apps.apple.com/in/app/eyezonkid-parental-control/id6818751086'
  };
  /* ------------------------------------------------------------------------------ */

  var VID_KEY = 'ezk_vid', FIRST_KEY = 'ezk_first_touch', LAST_KEY = 'ezk_last_touch';
  var YEAR = 31536000;

  function safe(fn, fallback) { try { return fn(); } catch (e) { return fallback; } }

  function readCookie(name) {
    return safe(function () {
      var m = document.cookie.match(new RegExp('(?:^|; )' + name + '=([^;]*)'));
      return m ? decodeURIComponent(m[1]) : '';
    }, '');
  }
  function writeCookie(name, value) {
    safe(function () {
      var domain = /(^|\.)eyezonkid\.com$/.test(location.hostname) ? '; domain=.eyezonkid.com' : '';
      document.cookie = name + '=' + encodeURIComponent(value) + '; max-age=' + YEAR + '; path=/; SameSite=Lax' +
        (location.protocol === 'https:' ? '; Secure' : '') + domain;
    });
  }
  function lsGet(k) { return safe(function () { return localStorage.getItem(k) || ''; }, ''); }
  function lsSet(k, v) { safe(function () { localStorage.setItem(k, v); }); }

  function newId() {
    return safe(function () { return crypto.randomUUID(); }, '') ||
      'v-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  }

  /* Stable visitor id: cookie first, then localStorage, else create. Kept in both. */
  var vid = readCookie(VID_KEY) || lsGet(VID_KEY) || newId();
  writeCookie(VID_KEY, vid);
  lsSet(VID_KEY, vid);

  /* Where did this visit come from? */
  var params = safe(function () { return new URLSearchParams(location.search); }, null);
  function p(k) { return params ? (params.get(k) || '') : ''; }
  var ref = safe(function () { return document.referrer || ''; }, '');
  var refHost = safe(function () { return ref ? new URL(ref).hostname : ''; }, '');
  var internal = refHost && refHost.replace(/^www\./, '') === location.hostname.replace(/^www\./, '');

  var touch = {
    utm_source: p('utm_source'), utm_medium: p('utm_medium'), utm_campaign: p('utm_campaign'),
    utm_term: p('utm_term'), utm_content: p('utm_content'),
    gclid: p('gclid'), fbclid: p('fbclid'),
    referrer: internal ? '' : ref,
    landing_page: location.pathname + location.search,
    ts: new Date().toISOString()
  };
  var hasSource = touch.utm_source || touch.gclid || touch.fbclid || touch.referrer;

  // First touch is kept forever; last touch updates whenever a new external source appears.
  if (!lsGet(FIRST_KEY)) lsSet(FIRST_KEY, JSON.stringify(touch));
  if (hasSource || !lsGet(LAST_KEY)) lsSet(LAST_KEY, JSON.stringify(touch));
  var first = safe(function () { return JSON.parse(lsGet(FIRST_KEY)); }, touch);
  var last = safe(function () { return JSON.parse(lsGet(LAST_KEY)); }, touch);

  var ua = navigator.userAgent || '';
  var isIOS = /iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  var isAndroid = /Android/i.test(ua);
  var device = isIOS ? 'ios' : isAndroid ? 'android' : 'desktop';

  function payload(event, extra) {
    var d = {
      visitor_id: vid,
      event: event,                      // 'page_view' | 'download_click'
      page: location.pathname,
      url: location.href,
      title: document.title,
      referrer: ref,
      utm_source: last.utm_source, utm_medium: last.utm_medium, utm_campaign: last.utm_campaign,
      utm_term: last.utm_term, utm_content: last.utm_content,
      gclid: last.gclid, fbclid: last.fbclid,
      first_touch: first,
      device: device,
      language: navigator.language || '',
      screen: safe(function () { return screen.width + 'x' + screen.height; }, ''),
      ts: new Date().toISOString()
    };
    if (extra) for (var k in extra) d[k] = extra[k];
    return d;
  }

  /* Fire-and-forget: never waits, never throws. */
  function send(data) {
    if (!CFG.VISIT_URL) return;
    safe(function () {
      var body = JSON.stringify(data);
      if (navigator.sendBeacon && navigator.sendBeacon(CFG.VISIT_URL, new Blob([body], { type: 'text/plain;charset=UTF-8' }))) return;
      fetch(CFG.VISIT_URL, { method: 'POST', body: body, keepalive: true, mode: 'cors', credentials: 'omit',
        headers: { 'Content-Type': 'application/json' } }).catch(function () {});
    });
  }

  // Page view: sent when the browser is idle, so it never competes with page load.
  var idle = window.requestIdleCallback || function (cb) { return setTimeout(cb, 1200); };
  idle(function () { send(payload('page_view')); });

  /* ---- Store links ---------------------------------------------------------------- */
  function campaignReferrer() {
    // Passed to Google Play as the install referrer, so the app can read where the user came from.
    var r = 'utm_source=' + encodeURIComponent(last.utm_source || (last.referrer ? 'referral' : 'website')) +
      '&utm_medium=' + encodeURIComponent(last.utm_medium || 'web') +
      (last.utm_campaign ? '&utm_campaign=' + encodeURIComponent(last.utm_campaign) : '') +
      '&ezk_vid=' + encodeURIComponent(vid);
    return encodeURIComponent(r);
  }
  function playWeb() {
    return 'https://play.google.com/store/apps/details?id=' + CFG.ANDROID_PACKAGE + '&referrer=' + campaignReferrer();
  }
  function androidStore() {
    // Opens the Play Store app; falls back to the Play web page if it isn't available.
    return 'intent://details?id=' + CFG.ANDROID_PACKAGE + '&referrer=' + campaignReferrer() +
      '#Intent;scheme=market;package=com.android.vending;S.browser_fallback_url=' +
      encodeURIComponent(playWeb()) + ';end';
  }

  function isDownloadLink(a) {
    if (!a || !a.getAttribute) return false;
    if (a.hasAttribute('data-ezk-download')) return true;
    var h = a.getAttribute('href') || '';
    return /^\/download\/?(\?|#|$)/.test(h) || /eyezonkid\.com\/download\/?/.test(h) ||
      /play\.google\.com\/store\/apps\/details\?id=com\.vasventures\.eyezonkid/.test(h) ||
      /apps\.apple\.com\/.*id6818751086/.test(h);
  }

  document.addEventListener('click', function (e) {
    safe(function () {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      var a = e.target.closest && e.target.closest('a');
      if (!isDownloadLink(a)) return;

      var label = (a.getAttribute('aria-label') || a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
      send(payload('download_click', { button: label, button_href: a.getAttribute('href') || '' }));

      if (isAndroid) { e.preventDefault(); location.href = androidStore(); }
      else if (isIOS) { e.preventDefault(); location.href = CFG.IOS_URL; } // opens the App Store app on iPhone/iPad
      // Computers: keep the button's own link (/download/).
    });
  }, true);

  // Small helper for other scripts / debugging in the console: EZK.visitorId, EZK.source
  window.EZK = window.EZK || {};
  window.EZK.visitorId = vid;
  window.EZK.source = { first: first, last: last };
})();
