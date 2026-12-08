/* Holy Nudge: leader and admin views, onboarding, push subscription.
 * Plain JavaScript, no framework. Student data is only ever held in memory
 * and rendered with textContent; it is never written to storage, caches, logs or URLs.
 */
(function () {
  'use strict';

  var TOKEN_KEY = 'hn_token';
  var SKIP_KEY = 'hn_skip_onboarding';

  /* ---------------------------------------------------------------- environment */

  var host = location.hostname;
  var isLocal = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
  var query = new URLSearchParams(location.search);
  /* localhost only: leader | admin | invalid | empty | caughtup (nothing behind, several coming up), plus the pre-launch previews
     (real data not connected yet): prelaunch (a non-staff leader, starts at onboarding; add &fake=1 to click through),
     prelaunch-off (non-staff, notifications not on: the "finish setting up" screen),
     prelaunch-done (non-staff, all set up: the "you're all set" screen), admin-sample (staff seeing sample data),
     admin-nofree (staff, and no Lead person is free to match), reconnect (the Pushpay connection is lost: "We're reconnecting"),
     break and paused (a servant leader while nudges are on a break, or paused by hand: the calm line at the top),
     admin-break and admin-paused (staff, the same). Breaks are made up, dated from today, and saves change them in memory.
     With admin or admin-sample, &tab=team opens the Team tab and &match=<leader id> opens that row's Lead chooser;
     &tab=settings opens Settings (staff). */
  var mock = isLocal ? query.get('mock') : null;
  var mockPrelaunch = mock === 'prelaunch' || mock === 'prelaunch-off' || mock === 'prelaunch-done';
  var sim = isLocal ? query.get('sim') : null; // onboarding situation overrides, localhost only
  var fakeEnable = isLocal && query.get('fake') === '1'; // pretend the permission + subscribe step works

  function store(op, key, value) {
    try {
      if (op === 'get') return window.localStorage.getItem(key);
      if (op === 'set') window.localStorage.setItem(key, value);
      if (op === 'del') window.localStorage.removeItem(key);
    } catch (_) {
      /* private mode or blocked storage: carry on without it */
    }
    return null;
  }

  function session(op, key, value) {
    try {
      if (op === 'get') return window.sessionStorage.getItem(key);
      if (op === 'set') window.sessionStorage.setItem(key, value);
      if (op === 'del') window.sessionStorage.removeItem(key);
    } catch (_) {
      /* ignore */
    }
    return null;
  }

  /* The token from /l/<token>, if the page was opened that way. */
  function getPathToken() {
    var m = location.pathname.match(/^\/l\/([^/]+)\/?$/);
    if (!m) return null;
    try {
      return decodeURIComponent(m[1]);
    } catch (_) {
      return m[1];
    }
  }

  var token = null; // the token in use for API calls
  var pathToken = null; // token from the URL (an installed iPhone app always opens its original link)
  var storedToken = null; // last token the server accepted on this device

  /* Remember a token only once the server has accepted it, here and in the service worker. */
  function rememberToken(t) {
    if (mock || !t) return;
    storedToken = t;
    store('set', TOKEN_KEY, t);
    sendTokenToSW();
  }

  /* On any 401: the link is unknown or was turned off. Forget it everywhere on this device. */
  function forgetToken() {
    token = null;
    storedToken = null;
    store('del', TOKEN_KEY);
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.ready
      .then(function (reg) {
        var target = reg.active || navigator.serviceWorker.controller;
        if (target) target.postMessage({ type: 'forget-token' });
      })
      .catch(function () {});
  }

  /*
   * The URL's token was refused, but this device holds a different one the server accepted before
   * (for example staff made themselves a new link inside the installed app, which still opens the
   * old link). Switch to it instead of locking them out.
   */
  function switchToStoredToken() {
    if (mock || !storedToken || token === storedToken) return false;
    token = storedToken;
    pathToken = null;
    try {
      history.replaceState(null, '', '/l/' + encodeURIComponent(token));
    } catch (_) {
      /* ignore */
    }
    return true;
  }

  /* ---------------------------------------------------------------- tiny DOM helper */

  function h(tag, props) {
    var el = document.createElement(tag);
    var p = props || {};
    Object.keys(p).forEach(function (k) {
      var v = p[k];
      if (v == null || v === false) return;
      if (k === 'class') el.className = v;
      else if (k.indexOf('on') === 0) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }

  /* Like h(), but for SVG: createElementNS, because h() makes HTML elements (an <svg> built with it never draws). */
  var SVG_NS = 'http://www.w3.org/2000/svg';
  function hs(tag, props) {
    var el = document.createElementNS(SVG_NS, tag);
    var p = props || {};
    Object.keys(p).forEach(function (k) {
      var v = p[k];
      if (v == null || v === false) return;
      el.setAttribute(k, v === true ? '' : v);
    });
    for (var i = 2; i < arguments.length; i++) append(el, arguments[i]);
    return el;
  }

  function append(el, kid) {
    if (kid == null || kid === false) return;
    if (Array.isArray(kid)) {
      kid.forEach(function (k) {
        append(el, k);
      });
    } else if (kid.nodeType) el.appendChild(kid);
    else el.appendChild(document.createTextNode(String(kid)));
  }

  function svg(markup) {
    var t = document.createElement('template');
    t.innerHTML = markup.trim();
    return t.content.firstChild;
  }

  var SHARE_GLYPH =
    '<svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V3M8 7l4-4 4 4M7 11H6a2 2 0 0 0-2 2v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6a2 2 0 0 0-2-2h-1"/></svg>';
  var PLUS_GLYPH =
    '<svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v8M8 12h8"/></svg>';

  var root = document.getElementById('app');

  function show() {
    while (root.firstChild) root.removeChild(root.firstChild);
    for (var i = 0; i < arguments.length; i++) append(root, arguments[i]);
    window.scrollTo(0, 0);
  }

  /* ---------------------------------------------------------------- motion
   * Quick and quiet: motion only explains what changed. The durations and easing match --motion-* and --ease-out
   * in styles.css. Only height (drawers), opacity and transform move. With Reduce Motion everything is instant:
   * the CSS turns its own animations off, and these helpers check reducedMotion() themselves. */

  var MOTION = { fast: 120, base: 200, slow: 280 };
  var EASE_OUT = 'cubic-bezier(0.2, 0.8, 0.2, 1)';

  function reducedMotion() {
    return !window.matchMedia || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  function canAnimate(el) {
    return !!el && typeof el.animate === 'function' && !reducedMotion();
  }

  /* Animate el's height (and opacity) from its current look to `open` or shut, then call done(). The element is
     clipped only while it moves. A newer call on the same element takes over from wherever this one has got to,
     so a quick second tap reverses smoothly and nothing is ever left half open. */
  function tweenHeight(el, open, done) {
    var running = el._hnTween;
    var fromH = null;
    var fromO = open ? 0 : 1;
    if (running) {
      fromH = el.getBoundingClientRect().height;
      fromO = Number(getComputedStyle(el).opacity);
      running.cancel();
      el._hnTween = null;
    }
    if (!canAnimate(el)) {
      el.classList.remove('motion-clip');
      if (done) done();
      return;
    }
    var full = el.getBoundingClientRect().height; // its own height, now that nothing is animating it
    if (fromH === null) fromH = open ? 0 : full;
    var anim = el.animate(
      [
        { height: fromH + 'px', opacity: fromO },
        { height: (open ? full : 0) + 'px', opacity: open ? 1 : 0 },
      ],
      // Held at the end until done() has put the real state in place, so the last frame never flickers.
      { duration: full > 480 ? MOTION.slow : MOTION.base, easing: EASE_OUT, fill: 'forwards' }
    );
    el._hnTween = anim;
    el.classList.add('motion-clip');
    anim.onfinish = function () {
      if (el._hnTween !== anim) return; // taken over by a newer tap
      el._hnTween = null;
      if (done) done();
      el.classList.remove('motion-clip');
      anim.cancel(); // let go of the held frame: the element is back to its own height, or hidden
    };
  }

  /*
   * A drawer: `trigger` opens and closes `panel` (a wrapper with no padding of its own, so the height can reach 0).
   *   - a native <details> (trigger is its <summary>): the open attribute is right at rest; while closing it stays
   *     set until the content has slid shut, and the class `closing` turns the chevron at once.
   *   - a button with aria-expanded: the panel's `hidden` is right at rest.
   * onChange(open) runs at the tap, before any animation, so state kept for a re-render (S.fu, S.up...) is never
   * behind the screen: a re-render mid-animation rebuilds the drawer at rest in its new state, with no replay.
   * Keyboard works as before (Enter and Space on a summary or button arrive here as a click).
   */
  function drawer(trigger, panel, onChange) {
    var details = trigger.tagName === 'SUMMARY' ? trigger.parentNode : null;
    panel._hnOpen = details ? details.open : trigger.getAttribute('aria-expanded') === 'true'; // where it is headed
    trigger.addEventListener('click', function (ev) {
      if (details) ev.preventDefault(); // we set `open` ourselves, around the animation
      var now = !panel._hnOpen;
      panel._hnOpen = now;
      if (details) {
        details.classList.toggle('closing', !now);
        if (now) details.open = true;
      } else {
        trigger.setAttribute('aria-expanded', now ? 'true' : 'false');
        if (now) panel.hidden = false;
      }
      if (onChange) onChange(now);
      tweenHeight(panel, now, function () {
        if (now || panel._hnOpen) return;
        if (details) {
          details.classList.remove('closing');
          details.open = false;
        } else panel.hidden = true;
      });
    });
    if (details) {
      // Opened or closed some other way (the browser's find in page): follow it.
      details.addEventListener('toggle', function () {
        if (panel._hnTween || details.open === panel._hnOpen) return;
        panel._hnOpen = details.open;
        if (onChange) onChange(details.open);
      });
    }
  }

  /* Something that has just been put on screen in place of nothing (a panel, a form): it grows open like a drawer. */
  function growIn(el) {
    if (el && el.isConnected) tweenHeight(el, true);
  }

  /* The reverse, before the change that removes it: shrink shut, then run `then` (at once with Reduce Motion). */
  function shrinkThen(el, then) {
    if (!el || !el.isConnected) return then();
    tweenHeight(el, false, then);
  }

  /* One-shot marks for what should animate in on the next render (the render rebuilds everything, so a panel
     that was already showing must not replay). */
  var enterNext = {};
  function markEnter(key) {
    enterNext[key] = true;
  }
  function takeEnter(key) {
    var yes = !!enterNext[key];
    delete enterNext[key];
    return yes;
  }

  /* A panel that opens in place (Team: the add form, a new link, the Lead chooser), in a wrapper with no padding so
     it can grow from nothing. It grows in only on the render after markEnter(key). */
  function openingPanel(el, key) {
    return h('div', { class: 'drawer-panel' + (takeEnter(key) ? ' grow-in' : '') }, el);
  }

  /* Shrink the opening panel around the element with this id (or holding `el`) shut, then run `then`. */
  function closePanel(el, then) {
    var wrap = el && el.closest ? el.closest('.drawer-panel') : null;
    shrinkThen(wrap, then);
  }

  /* ---------------------------------------------------------------- formatting */

  function firstName(name) {
    return String(name || '').trim().split(/\s+/)[0] || 'friend';
  }

  function plural(n, one, many) {
    return n === 1 ? one : many;
  }

  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  function niceDate(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || '');
    if (!m) return '';
    return MONTHS[Number(m[2]) - 1] + ' ' + Number(m[3]);
  }

  function localIsoDate() {
    var d = new Date();
    var mm = String(d.getMonth() + 1).padStart(2, '0');
    var dd = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + mm + '-' + dd;
  }

  /* Calendar days (YYYY-MM-DD) as the server counts them, worked on in UTC so the phone's own zone never shifts them. */
  var WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  function dayParts(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso || '');
    if (!m) return null;
    var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    var t = new Date(Date.UTC(y, mo - 1, d));
    if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null; // 2027-02-30
    return { y: y, m: mo, d: d, t: t };
  }

  /* "Mon, Jan 18" */
  function weekdayDate(iso) {
    var p = dayParts(iso);
    return p ? WEEKDAYS[p.t.getUTCDay()] + ', ' + MONTHS[p.m - 1] + ' ' + p.d : '';
  }

  function addDaysIso(iso, n) {
    var p = dayParts(iso);
    if (!p) return '';
    return new Date(Date.UTC(p.y, p.m - 1, p.d + n)).toISOString().slice(0, 10);
  }

  function daysBetween(a, b) {
    var pa = dayParts(a), pb = dayParts(b);
    return pa && pb ? Math.round((pb.t - pa.t) / 86400000) : NaN;
  }

  /* "Dec 14 to Jan 17"; with the year once the break starts in a later year than today ("May 10 to Aug 15, 2027"). */
  function rangeWords(first, last, today) {
    var a = dayParts(first), b = dayParts(last), now = dayParts(today);
    if (!a || !b) return '';
    var yearly = !!now && (a.y > now.y || b.y > now.y + 1);
    var one = function (p) { return MONTHS[p.m - 1] + ' ' + p.d; };
    if (first === last) return one(a) + (yearly ? ', ' + a.y : '');
    if (!yearly) return one(a) + ' to ' + one(b);
    return a.y === b.y ? one(a) + ' to ' + one(b) + ', ' + b.y : one(a) + ', ' + a.y + ' to ' + one(b) + ', ' + b.y;
  }

  function statusWords(status) {
    switch (status) {
      case 'NOT_STARTED':
        return 'Not started yet';
      case 'IN_PROCESS':
        return 'In progress';
      case 'WAITING':
        return 'Waiting';
      case 'DONE':
        return 'Done';
      default:
        return 'Status unknown';
    }
  }

  function dueInfo(item) {
    if (typeof item.daysOverdue === 'number' && item.daysOverdue > 0) {
      return { text: item.daysOverdue + ' ' + plural(item.daysOverdue, 'day', 'days') + ' overdue', late: true };
    }
    if (item.due) {
      if (item.due === localIsoDate()) return { text: 'Due today', late: false };
      return { text: 'Due ' + niceDate(item.due), late: false };
    }
    return { text: 'No due date', late: false };
  }

  function waitingWords(hours) {
    if (typeof hours !== 'number') return '';
    if (hours >= 48) return 'Waiting ' + Math.floor(hours / 24) + ' days for a leader';
    if (hours >= 1) return 'Waiting ' + Math.floor(hours) + ' ' + plural(Math.floor(hours), 'hour', 'hours') + ' for a leader';
    return 'Just arrived';
  }

  function cleanPhone(p) {
    return String(p || '').replace(/[^\d+]/g, '');
  }

  /* ---------------------------------------------------------------- mock data (localhost only) */

  function mockItem(id, queueId, queueName, status, due, daysOverdue, name, phone, extra) {
    var item = {
      entryId: id,
      queueId: queueId,
      queueName: queueName,
      queueUrl: 'https://example.com/queues/' + queueId,
      entryUrl: 'https://example.com/cards/' + id,
      status: status,
      due: due,
      daysOverdue: daysOverdue,
      individual: { name: name, phone: phone },
    };
    if (!phone) delete item.individual.phone;
    if (extra) Object.keys(extra).forEach(function (k) { item[k] = extra[k]; });
    return item;
  }

  function mockUpcoming(id, queueId, queueName, status, days, name, phone) {
    var d = new Date();
    d.setDate(d.getDate() + days);
    var due = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    var item = mockItem(id, queueId, queueName, status, due, null, name, phone, { daysUntilDue: days });
    delete item.daysOverdue;
    if (!phone) item.individual.phone = null;
    return item;
  }

  var hoursAgo = function (h) { return new Date(Date.now() - h * 3600000).toISOString(); };
  // All made up. A mix on purpose: staff and servant leaders, notifications on and off, one with no working link,
  // two added by name and not matched to Lead yet (17, 18), and the owner unmatched (15, which other staff can't change).
  // Coordinators: one queue (11), two (14), one not matched to Lead yet (18), and staff who also coordinates (16).
  var mockLeadUrl = function () { return 'https://example.com/lead/individuals/0'; }; // harmless; the real one is built by the server
  var mockLeaders = [
    { id: 11, name: 'Devon Mockford', hasLink: true, lastSeenAt: hoursAgo(24 * 9), notificationsOn: false, isStaff: false, canManage: true, isYou: false, matched: true, coordinates: ['Sunday Morning Team'] },
    { id: 12, name: 'Lee Madeup', hasLink: false, lastSeenAt: null, notificationsOn: false, isStaff: false, canManage: true, isYou: false, matched: true, coordinates: [] },
    { id: 13, name: 'Quinn Adminson', hasLink: true, lastSeenAt: hoursAgo(0.2), notificationsOn: true, isStaff: true, canManage: true, isYou: true, matched: true, coordinates: [] },
    { id: 14, name: 'Sam Fakename', hasLink: true, lastSeenAt: hoursAgo(3), notificationsOn: true, isStaff: false, canManage: true, isYou: false, matched: true, coordinates: ['Connect Card Coordinators', 'Outreach Team'] },
    { id: 15, name: 'Riley Ownerperson', hasLink: true, lastSeenAt: hoursAgo(30), notificationsOn: true, isStaff: true, canManage: false, isYou: false, matched: false, coordinates: [] },
    { id: 16, name: 'Avery Placeholder', hasLink: true, lastSeenAt: hoursAgo(50), notificationsOn: false, isStaff: true, canManage: true, isYou: false, matched: true, coordinates: ['Staff'] },
    { id: 17, name: 'Jordan Notreal', hasLink: true, lastSeenAt: null, notificationsOn: false, isStaff: false, canManage: true, isYou: false, matched: false, coordinates: ['Outreach Team'] },
    { id: 18, name: 'Taylor Testwell', hasLink: true, lastSeenAt: hoursAgo(5), notificationsOn: true, isStaff: false, canManage: true, isYou: false, matched: false, coordinates: ['Bible Study Hosts & Events Team'] },
  ];

  // Lead people nobody with a link is matched to yet (made up). Near-misses on purpose: an exact name would
  // already have been matched by the server. For Jordan Notreal (17): one likely match (the fuller legal name),
  // a sibling (same surname) and two other Jordans. For Taylor Testwell (18): two strong candidates, so neither
  // is tagged likely.
  var mockLeadPeople = [
    { id: 'P301', name: 'Blair Imaginary' },
    { id: 'P302', name: 'Casey Notreal' },
    { id: 'P303', name: 'Jordan Notrealson' },
    { id: 'P304', name: 'Morgan Fakerson' },
    { id: 'P305', name: 'Robin Pretendly' },
    { id: 'P306', name: 'Taylor Testwell-Mock' },
    { id: 'P307', name: 'Jordan Avery Notreal' },
    { id: 'P308', name: 'Jordan Fakesmith' },
    { id: 'P309', name: 'Tay Testwell' },
    { id: 'P310', name: 'Alexandra Mockley' },
    { id: 'P311', name: 'William Sampleby' },
    { id: 'P312', name: 'Katherine Inventa' },
    { id: 'P313', name: 'Zachary Unrealton' },
    { id: 'P314', name: 'Madeline Dummer' },
    { id: 'P315', name: 'Nathaniel Fauxley' },
    { id: 'P316', name: 'Rebecca Phantomly' },
    { id: 'P317', name: 'Gabriel Notatall' },
    { id: 'P318', name: 'Élodie Fictif' },
    { id: 'P319', name: 'Christopher Madeupson' },
    { id: 'P320', name: 'Abigail Pseudonym' },
    { id: 'P321', name: 'Sam Fakerson-Lee' },
    { id: 'P322', name: 'Drew Hypothetic' },
    { id: 'P323', name: 'Margaret Placeholderly' },
    { id: 'P324', name: 'Joshua Testerton' },
    { id: 'P325', name: 'Eleanor Mockingham' },
    { id: 'P326', name: 'Benjamin Nobodyson' },
  ];

  var mockAdded = []; // people "added" in a mock session (so a repeat name answers name_taken)

  // Breaks and the hand pause (made up, dated from today so they never go stale). Saves in a mock session change these.
  var mockToday = localIsoDate();
  var mockOnBreak = mock === 'break' || mock === 'admin-break';
  var mockSettings = {
    paused: mock === 'paused' || mock === 'admin-paused',
    breaks: mockOnBreak
      ? [{ id: 1, name: 'Winter break', firstDay: addDaysIso(mockToday, -3), lastDay: addDaysIso(mockToday, 40) }]
      : [{ id: 1, name: 'Winter break', firstDay: addDaysIso(mockToday, 6), lastDay: addDaysIso(mockToday, 40) }],
  };
  mockSettings.breaks.push(
    { id: 2, name: 'Spring retreat', firstDay: addDaysIso(mockToday, 95), lastDay: addDaysIso(mockToday, 97) },
    { id: 3, name: 'Summer break', firstDay: addDaysIso(mockToday, 160), lastDay: addDaysIso(mockToday, 250) }
  );
  var mockNextBreakId = 4;

  /* What the server works out (src/core/breaks.ts, src/api/settings.ts), in miniature, for the mocks only. */
  function mockBreakOn(day) {
    return mockSettings.breaks.filter(function (b) { return b.firstDay <= day && day <= b.lastDay; })[0] || null;
  }
  function mockFirstBack(day) {
    var d = day, b;
    while ((b = mockBreakOn(d))) d = addDaysIso(b.lastDay, 1);
    return d;
  }
  function mockNudges(staff) {
    var today = mockToday;
    var reason = mockSettings.paused ? 'paused' : mockBreakOn(today) ? 'break' : null;
    var out = { quiet: !!reason, reason: reason, backOn: reason === 'break' ? mockFirstBack(today) : null };
    if (!staff) return out;
    var open = mockSettings.breaks
      .filter(function (b) { return b.lastDay >= today; })
      .sort(function (a, b) { return a.firstDay < b.firstDay ? -1 : a.firstDay > b.firstDay ? 1 : 0; });
    var now = mockBreakOn(today);
    var next = now ? null : open.filter(function (b) { return b.firstDay > today; })[0] || null;
    var last = null, back = null;
    if (!mockSettings.paused && now) back = mockFirstBack(today);
    else if (!mockSettings.paused && next) {
      last = addDaysIso(next.firstDay, -1);
      back = mockFirstBack(next.firstDay);
    }
    out.settings = {
      paused: mockSettings.paused,
      breaks: open.map(function (b) {
        return { id: b.id, name: b.name, firstDay: b.firstDay, lastDay: b.lastDay, when: b === now ? 'now' : b === next ? 'next' : null };
      }),
      lastNudgeDay: last,
      nextNudgeDay: back,
      today: today,
    };
    return out;
  }

  /* The server's checks (src/api/settings.ts cleanBreak and the overlap and limit rules), for mock saves. */
  function mockSaveBreak(body, id) {
    var name = String((body && body.name) || '').replace(/\s+/g, ' ').trim();
    if (!name) return 'name_required';
    if (Array.from(name).length > 40) return 'name_too_long';
    if (!dayParts(body.firstDay) || !dayParts(body.lastDay)) return 'invalid_date';
    if (body.firstDay > body.lastDay) return 'dates_reversed';
    if (daysBetween(body.firstDay, body.lastDay) + 1 > 366) return 'break_too_long';
    if (body.lastDay < mockToday) return 'break_over';
    var others = mockSettings.breaks.filter(function (b) { return b.id !== id; });
    if (others.some(function (b) { return b.firstDay <= body.lastDay && body.firstDay <= b.lastDay; })) return 'break_overlaps';
    if (id === null && others.filter(function (b) { return b.lastDay >= mockToday; }).length >= 20) return 'too_many_breaks';
    if (id === null) mockSettings.breaks.push({ id: mockNextBreakId++, name: name, firstDay: body.firstDay, lastDay: body.lastDay });
    else {
      var row = mockSettings.breaks.filter(function (b) { return b.id === id; })[0];
      if (!row) return 'not_found';
      row.name = name;
      row.firstDay = body.firstDay;
      row.lastDay = body.lastDay;
    }
    return null;
  }

  function mockMe() {
    var manager = mock === 'manager'; // a queue coordinator who is not staff: their queues only, no link controls
    var admin = mock === 'admin' || mock === 'admin-sample' || mock === 'admin-nofree' || mock === 'admin-break' || mock === 'admin-paused' || manager;
    var items = [
      mockItem('e1', 'q3', 'Outreach Team', 'NOT_STARTED', '2026-11-10', 7, 'Pat Example', '405-555-0101'),
      mockItem('e2', 'q4', 'Bible Study Hosts & Events Team', 'IN_PROCESS', '2026-11-14', 3, 'Rowan Placeholder', '405-555-0102'),
      mockItem('e3', 'q3', 'Outreach Team', 'NOT_STARTED', '2026-11-25', null, 'Maple Sample-Longname-Hyphenated', null),
    ];
    // Coming due, not late (all made up): 0, 1, 3, 5 and 7 days away. Mocks carry phones inline (no /api/phone call);
    // one has none, to show the row with "Open in ChMS" only.
    var upcoming = [
      mockUpcoming('e40', 'q3', 'Outreach Team', 'IN_PROCESS', 0, 'Wren Imaginary', '405-555-0140'),
      mockUpcoming('e41', 'q4', 'Bible Study Hosts & Events Team', 'WAITING', 1, 'Bellamy Notaperson', '405-555-0141'),
      mockUpcoming('e42', 'q3', 'Outreach Team', 'IN_PROCESS', 3, 'Juniper Madeup', null),
      mockUpcoming('e43', 'q3', 'Outreach Team', 'WAITING', 5, 'Oakley Pretendsworth', '405-555-0143'),
      mockUpcoming('e44', 'q4', 'Bible Study Hosts & Events Team', 'IN_PROCESS', 7, 'Linden Fauxman', '405-555-0144'),
    ];
    var me = {
      leader: { name: admin ? 'Quinn Adminson' : 'Sam Fakename', isAdmin: admin, notificationsOn: mock === 'prelaunch-done' },
      live: !mockPrelaunch && mock !== 'admin-sample',
      behind: mock === 'empty' || mock === 'caughtup' || mockPrelaunch ? [] : items,
      upcoming: mock === 'empty' || mockPrelaunch ? [] : upcoming,
      nudges: mockNudges(admin && !manager), // the settings are for staff only, never a coordinator
      generatedAt: new Date().toISOString(),
    };
    if (mockPrelaunch) return me; // the server sends no sample data to non-staff before launch
    if (admin) {
      var unassigned = [
        mockItem('e10', 'q1', 'Connect Card Coordinators', 'NOT_STARTED', '2026-11-02', 15, 'Jules Nobody', '405-555-0110', { hoursWaiting: 360 }),
        mockItem('e11', 'q1', 'Connect Card Coordinators', 'NOT_STARTED', '2026-11-09', 8, 'Indigo Testperson', null, { hoursWaiting: 60 }),
        mockItem('e12', 'q2', 'Staff', 'NOT_STARTED', '2026-11-16', 1, 'Corey Sampleton', '405-555-0112', { hoursWaiting: 26 }),
        mockItem('e13', 'q1', 'Connect Card Coordinators', 'NOT_STARTED', null, null, 'Robin Notreal', '405-555-0113', { hoursWaiting: 0 }),
        mockItem('e14', 'q3', 'Outreach Team', 'NOT_STARTED', '2026-11-30', null, 'Pell Mockwood', '405-555-0114', { hoursWaiting: 30 }),
      ];
      // Everyone waiting on a follow-up, grouped by leader the way the server does (by name, nobody assigned last). A leader in
      // two queues has students in both: Sam (Outreach and Bible Study). Sunday Morning Team has nobody waiting.
      var q3 = 'Outreach Team', q4 = 'Bible Study Hosts & Events Team';
      var byLeader = [
        { leader: { name: 'Avery Placeholder' }, notificationsOn: false, items: [mockItem('e30', 'q2', 'Staff', 'IN_PROCESS', '2026-11-18', 4, 'Harper Imaginary', '405-555-0130'), mockItem('e33', 'q3', q3, 'NOT_STARTED', null, null, 'Marlow Dummy', '405-555-0133')] },
        { leader: { name: 'Devon Mockford' }, notificationsOn: false, items: [mockItem('e20', 'q5', 'Service Team', 'WAITING', '2026-11-12', 5, 'Ash Fictional', '405-555-0120'), mockItem('e36', 'q5', 'Service Team', 'IN_PROCESS', '2026-11-20', 1, 'Arden Mockwell', '405-555-0136')] },
        { leader: { name: 'Jordan Notreal' }, notificationsOn: false, items: [mockItem('e32', 'q3', q3, 'IN_PROCESS', '2026-11-19', 2, 'Ellis Pretend', '405-555-0132')] },
        { leader: { name: 'Lee Madeup' }, notificationsOn: false, items: [mockItem('e31', 'q3', q3, 'NOT_STARTED', '2026-11-12', 9, 'Sage Fictionel', '405-555-0131')] },
        { leader: { name: 'Sam Fakename' }, notificationsOn: true, items: [items[0], items[1], items[2]] },
        { leader: { name: 'Taylor Testwell' }, notificationsOn: true, items: [mockItem('e34', 'q4', q4, 'WAITING', '2026-11-15', 6, 'Noor Inventa', '405-555-0134'), mockItem('e35', 'q4', q4, 'NOT_STARTED', '2026-11-29', null, 'Kit Madeup-Jones', null)] },
        { leader: null, notificationsOn: false, items: unassigned },
      ];
      var queues = [
        { id: 'q1', name: 'Connect Card Coordinators', url: 'https://example.com/queues/q1/all' },
        { id: 'q2', name: 'Staff', url: 'https://example.com/queues/q2/all' },
        { id: 'q3', name: q3, url: 'https://example.com/queues/q3/all' },
        { id: 'q4', name: q4, url: 'https://example.com/queues/q4/all' },
        { id: 'q5', name: 'Service Team', url: 'https://example.com/queues/q5/all' },
        { id: 'q6', name: 'Sunday Morning Team', url: 'https://example.com/queues/q6/all' },
      ];
      if (manager) {
        // A coordinator of one queue (Outreach Team) sees only that queue.
        var mine = function (i) { return i.queueId === 'q3'; };
        unassigned = unassigned.filter(mine);
        byLeader = byLeader
          .map(function (g) { return { leader: g.leader, notificationsOn: g.notificationsOn, items: g.items.filter(mine) }; })
          .filter(function (g) { return g.items.length > 0; });
        queues = queues.filter(function (q) { return q.id === 'q3'; });
      }
      me.admin = {
        unassigned: unassigned,
        byLeader: byLeader,
        queues: queues,
        leadersWithoutNotifications: [{ name: 'Devon Mockford' }, { name: 'Lee Madeup' }],
      };
      if (!manager) {
        mockLeaders.forEach(function (l) {
          if (l.matched && me.live) l.leadUrl = mockLeadUrl(); // staff get a Lead profile link for matched rows on real data only
          else delete l.leadUrl;
        });
        me.admin.leaders = mockLeaders;
        me.admin.leadPeople = mock === 'admin-nofree' || !me.live ? [] : mockLeadPeople.slice(); // the server sends none on sample data
      }
    }
    return me;
  }

  function mockApi(path, method, body) {
    return new Promise(function (resolve, reject) {
      setTimeout(function () {
        if (mock === 'invalid') return reject(new ApiError(401, 'invalid_token'));
        // The Pushpay connection is lost (the server answers 503 reconnect_needed): the "We're reconnecting" screen.
        if (mock === 'reconnect' && (path === '/api/me' || path === '/api/phone')) return reject(new ApiError(503, 'reconnect_needed'));
        if (path === '/api/me') return resolve(mockMe());
        if (path === '/api/vapid-public-key') return resolve({ key: 'BEl62iUYgUivxIkv69yViEuiBIa-Ib9-SkvMeAtA3LFgDzkrxZJjSgSnfckjBJuBkr3qBUYIHBQFLXYp5Nksh8U' });
        if (path === '/api/subscribe' && method === 'POST') return resolve({ ok: true });
        if (path === '/api/test-push' && method === 'POST') return resolve({ ok: true, sent: 1 });
        if (path === '/api/leader-link' && method === 'POST') {
          var row = mockLeaders.filter(function (l) { return l.id === (body && body.leaderId); })[0];
          if (!row) return reject(new ApiError(404, 'not_found'));
          if (!row.canManage) return reject(new ApiError(403, 'owner_protected'));
          var fake = 'mock' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2) + 'link';
          return resolve({ url: location.origin + '/l/' + fake, self: !!row.isYou });
        }
        if (path === '/api/leader-revoke' && method === 'POST') return resolve({ ok: true });
        if (/^\/api\/(nudges-pause|break-add|break-edit|break-delete)$/.test(path) && method === 'POST') {
          var staffMock = mock === 'admin' || mock === 'admin-sample' || mock === 'admin-nofree' || mock === 'admin-break' || mock === 'admin-paused';
          if (!staffMock) return reject(new ApiError(403, 'forbidden'));
          var bad = null;
          if (path === '/api/nudges-pause') {
            if (typeof (body && body.paused) !== 'boolean') bad = 'invalid_value';
            else mockSettings.paused = body.paused;
          } else if (path === '/api/break-add') bad = mockSaveBreak(body, null);
          else if (path === '/api/break-edit') bad = mockSaveBreak(body, body && body.id);
          else {
            var before = mockSettings.breaks.length;
            mockSettings.breaks = mockSettings.breaks.filter(function (b) { return b.id !== (body && body.id); });
            if (mockSettings.breaks.length === before) bad = 'not_found';
          }
          if (bad) return reject(new ApiError(bad === 'break_overlaps' || bad === 'too_many_breaks' ? 409 : bad === 'not_found' ? 404 : 400, bad));
          return resolve({ ok: true, nudges: mockNudges(true) });
        }
        if (path === '/api/leader-match' && method === 'POST') {
          var who = mockLeaders.filter(function (l) { return l.id === (body && body.leaderId); })[0];
          if (!who) return reject(new ApiError(404, 'not_found'));
          if (!who.canManage) return reject(new ApiError(403, 'owner_protected'));
          if (!who.hasLink) return reject(new ApiError(400, 'no_link'));
          if (body.chmsId === null) {
            who.matched = false;
            delete who.leadUrl;
            return resolve({ ok: true, matched: false });
          }
          var pick = mockLeadPeople.filter(function (p) { return p.id === body.chmsId; })[0];
          if (!pick) return reject(new ApiError(404, 'unknown_person'));
          mockLeadPeople = mockLeadPeople.filter(function (p) { return p !== pick; });
          who.matched = true;
          who.leadUrl = mockLeadUrl();
          return resolve({ ok: true, matched: true });
        }
        if (path === '/api/leader-add' && method === 'POST') {
          var nm = String((body && body.name) || '').replace(/\s+/g, ' ').trim();
          var taken = mockLeaders.concat(mockAdded).some(function (l) { return l.name.toLowerCase() === nm.toLowerCase(); });
          if (taken) return reject(new ApiError(409, 'name_taken'));
          var role = body && body.role === 'staff' ? 'staff' : 'leader';
          if (body && body.role !== undefined && body.role !== 'staff' && body.role !== 'leader') return reject(new ApiError(400, 'invalid_role'));
          var added = { id: 100 + mockAdded.length, name: nm, role: role };
          mockAdded.push(added);
          var link = 'mock' + Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2) + 'link';
          return resolve({ url: location.origin + '/l/' + link, leader: added });
        }
        reject(new ApiError(404, 'not_found'));
      }, 250);
    });
  }

  /* ---------------------------------------------------------------- API */

  function ApiError(status, code) {
    this.status = status;
    this.code = code;
  }

  function api(path, opts) {
    var o = opts || {};
    var method = o.method || 'GET';
    if (mock) return mockApi(path, method, o.body);
    var headers = { Authorization: 'Bearer ' + token };
    if (o.body) headers['Content-Type'] = 'application/json';
    return fetch(path, {
      method: method,
      headers: headers,
      body: o.body ? JSON.stringify(o.body) : undefined,
      cache: 'no-store',
    }).then(function (res) {
      if (res.status === 401) {
        // Try this device's previously accepted token once; otherwise forget the dead link everywhere.
        if (switchToStoredToken()) throw new ApiError(401, 'retry');
        forgetToken();
        throw new ApiError(401, 'invalid_token');
      }
      return res
        .json()
        .catch(function () {
          return null;
        })
        .then(function (data) {
          if (!res.ok) throw new ApiError(res.status, (data && data.error) || 'error');
          return data;
        });
    });
  }

  /* ---------------------------------------------------------------- service worker */

  function sendTokenToSW() {
    if (mock || !token || token !== storedToken || !('serviceWorker' in navigator)) return;
    navigator.serviceWorker.ready
      .then(function (reg) {
        var target = reg.active || navigator.serviceWorker.controller;
        if (target) target.postMessage({ type: 'token', token: token });
      })
      .catch(function () {});
  }

  function setUpServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    navigator.serviceWorker.register('/sw.js').then(sendTokenToSW, function () {});
    navigator.serviceWorker.addEventListener('controllerchange', sendTokenToSW);
    navigator.serviceWorker.addEventListener('message', function (e) {
      if (e.data && e.data.type === 'refresh') load(true);
    });
  }

  function withTimeout(promise, ms) {
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        reject(new Error('timeout'));
      }, ms);
      promise.then(
        function (v) {
          clearTimeout(timer);
          resolve(v);
        },
        function (e) {
          clearTimeout(timer);
          reject(e);
        }
      );
    });
  }

  function b64urlToBytes(b64) {
    var pad = '='.repeat((4 - (b64.length % 4)) % 4);
    var raw = atob((b64 + pad).replace(/-/g, '+').replace(/_/g, '/'));
    var out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }

  /* ---------------------------------------------------------------- situation detection */

  function detectBase() {
    var ua = navigator.userAgent || '';
    var ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1 && !/Android|Windows|CrOS/.test(ua));
    var standalone = navigator.standalone === true || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    var safari = /Safari\//.test(ua) && !/CriOS|FxiOS|EdgiOS|OPiOS|OPT\/|DuckDuckGo|FBAN|FBAV|Instagram|GSA\/|Line\/|Snapchat|Twitter|LinkedInApp|MicroMessenger|; wv/.test(ua);
    var ver = /OS (\d+)[_.](\d+)/.exec(ua);
    var iosOld = !!(ver && (Number(ver[1]) < 16 || (Number(ver[1]) === 16 && Number(ver[2]) < 4)));
    var supported = 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
    return {
      ios: ios,
      standalone: standalone,
      safari: safari,
      iosOld: iosOld,
      supported: supported,
      perm: 'Notification' in window ? Notification.permission : 'unsupported',
      subscribed: false,
    };
  }

  function applySim(env) {
    switch (sim) {
      case 'ios-safari':
        env.ios = true; env.standalone = false; env.safari = true; env.supported = false;
        break;
      case 'ios-chrome':
        env.ios = true; env.standalone = false; env.safari = false; env.supported = false;
        break;
      case 'ios-installed':
        env.ios = true; env.standalone = true; env.supported = true;
        break;
      case 'denied':
        env.supported = true; env.perm = 'denied';
        break;
      case 'denied-ios':
        env.ios = true; env.standalone = true; env.supported = true; env.perm = 'denied';
        break;
      case 'unsupported':
        env.supported = false; env.ios = false;
        break;
      case 'enable':
        env.supported = true; env.perm = 'default';
        break;
    }
    return env;
  }

  function detectEnv() {
    var env = applySim(detectBase());
    if (mock === 'prelaunch-done') {
      env.supported = true; env.perm = 'granted'; env.subscribed = true;
      return Promise.resolve(env);
    }
    if (!env.supported || env.perm !== 'granted' || sim) return Promise.resolve(env);
    return withTimeout(navigator.serviceWorker.ready, 3000)
      .then(function (reg) {
        return reg.pushManager.getSubscription();
      })
      .then(function (sub) {
        env.subscribed = !!sub;
        return env;
      })
      .catch(function () {
        return env;
      });
  }

  /* ---------------------------------------------------------------- state */

  var S = {
    me: null,
    env: null,
    view: 'loading', // loading | notoken | invalid | error | onboarding | success | main
    tab: 'mine',
    skipped: session('get', SKIP_KEY) === '1',
    loadedAt: 0,
    errorCode: null,
    minted: {}, // leader id -> URL just minted (memory only, shown once, gone on reload)
    justAdded: null, // id of the leader staff just added: their new-link panel shows under the add form
    addRole: 'leader', // leader | staff: the role chosen in the add form
    addName: '', // what is typed in the add form (survives a re-render)
    addOpen: false, // add form is tucked behind an "Add a leader" button until tapped
    matchOpen: null, // id of the leader whose Lead chooser is open (staff)
    matchChoice: '', // the Lead person picked in that chooser (survives a re-render)
    matchMore: false, // the matched panel's "Match to someone else" disclosure is open
    matchQuery: null, // what is typed in the chooser's search (null: not opened yet, starts as the leader's first name)
    matchNote: {}, // leader id -> short note after a match change ("Matched to ...")
    rf: 'idle', // the Refresh button the leader tapped: idle | busy (request or minimum time running) | done (tick showing)
    rfFresh: false, // the next header render plays the halo glow once (then false, so a tab switch does not replay it)
    fu: { q: {}, g: {} }, // Follow-ups: what the viewer opened or closed by hand (queue id -> bool, queue+leader -> bool); memory only
    up: {}, // Mine, "Coming up this week": rows the viewer opened or closed by hand (entry id -> bool); memory only
    upPhone: {}, // entry id -> phone fetched on demand for a coming-up row (a string), or null once asked; memory only
    rfFailed: false, // the last tapped refresh failed: its note (text) shows under the header until one succeeds
    // Settings (staff): which break's panel is open (a break id, 'new' for the add form, or null) and what is typed
    // in it, so a re-render (a Refresh, the switch) never loses it; and whether the switch is waiting on the server.
    brk: { open: null, name: '', first: '', last: '' },
    brkBusy: false, // a break save or delete is waiting on the server: panels do not open or close until it answers
    swBusy: false,
    swNote: '', // a failed switch change: its note shows under the switch until the next change
  };
  if (mock) {
    var mockTab = query.get('tab');
    if (mockTab === 'behind') mockTab = 'followups'; // the tab's old name still works in a mock link
    if (mockTab === 'mine' || mockTab === 'unassigned' || mockTab === 'followups' || mockTab === 'team' || mockTab === 'settings') S.tab = mockTab;
    var mockMatch = Number(query.get('match'));
    if (mockMatch > 0) {
      S.tab = 'team';
      S.matchOpen = mockMatch;
    }
  }

  /* Real data is not connected yet and this is not staff: there is no student list to show, only setup. */
  function isPreLaunch() {
    return !!S.me && S.me.live === false && !S.me.leader.isAdmin;
  }

  /* Notifications will reach this person: on this device, or (iPhone Safari tab) on their Home Screen app. */
  function notificationsReady() {
    if (S.env.subscribed) return true;
    return S.env.ios && !S.env.standalone && S.me.leader.notificationsOn;
  }

  function needsOnboarding() {
    if (S.skipped) return false;
    if (S.env.subscribed) return false;
    // Already on for some device and this is just a Safari tab on iOS: don't nag.
    if (S.env.ios && !S.env.standalone && S.me.leader.notificationsOn) return false;
    return true;
  }

  /* Refresh by tap: the busy state lasts at least this long even if the answer is back sooner, so a fast
     refresh still reads. The screen is not re-rendered until the data is in AND this has passed. */
  var REFRESH_MIN_MS = 700;
  var REFRESH_DONE_MS = 1500; // how long the tick shows
  var REFRESH_FAILED = 'Couldn’t refresh. Check your connection and try again.';
  var REFRESH_TOO_MANY = 'That’s a lot of refreshes. Give it a few minutes and try again.';
  var rfDoneTimer = null;

  /* silent: keep the current screen (no loading screen, and a failure leaves it alone).
     tap: the leader tapped Refresh, so show it (busy, then done or a failure note). Only the tap animates. */
  function load(silent, tap) {
    if (!silent) {
      show(loadingScreen());
      shown.view = 'loading';
    }
    var hold = tap
      ? new Promise(function (resolve) {
          setTimeout(resolve, REFRESH_MIN_MS);
        })
      : null;
    function later(fn) {
      return hold ? hold.then(fn) : fn();
    }
    return api('/api/me')
      .then(function (me) {
        rememberToken(token);
        return detectEnv().then(function (env) {
          return later(function () {
            S.me = me;
            S.env = env;
            S.loadedAt = Date.now();
            // Keep the server in step if this device is subscribed but the server lost track.
            if (env.subscribed && !me.leader.notificationsOn && !mock) resyncSubscription();
            if (silent && S.view === 'main') S.view = 'main';
            else S.view = needsOnboarding() ? 'onboarding' : 'main';
            if (tap && S.view === 'main') {
              S.rf = 'done';
              S.rfFresh = true;
              S.rfFailed = false;
            } else if (tap) S.rf = 'idle';
            render();
            if (tap && S.view === 'main') refreshDone();
          });
        });
      })
      .catch(function (e) {
        if (e instanceof ApiError && e.code === 'retry') return load(silent, tap);
        return later(function () {
          if (e instanceof ApiError && e.status === 401) {
            S.me = null;
            S.view = 'invalid';
            S.rf = 'idle';
          } else if (!silent || !S.me) {
            S.errorCode = e instanceof ApiError ? e.code : null;
            S.view = 'error';
            S.rf = 'idle';
          } else {
            if (tap) refreshFailed(e instanceof ApiError && (e.status === 429 || e.code === 'rate_limited')); // a quiet refresh still fails quietly
            return;
          }
          render();
        });
      });
  }

  /* ---- the Refresh button's states. The header is drawn from S.rf, so they survive a re-render. ---- */

  /* Spoken once, politely. The region lives outside #app so a re-render never replaces it. */
  var liveEl = h('div', { class: 'sr-only', role: 'status', 'aria-live': 'polite' });
  document.body.appendChild(liveEl);
  function announce(text) {
    liveEl.textContent = text;
  }

  /* Put S.rf on the header's live nodes (classes and attributes only: no re-render). */
  function paintHead(head) {
    head = head || document.querySelector('.head');
    if (!head) return;
    var busy = S.rf === 'busy';
    head.classList.toggle('rf-busy', busy);
    head.classList.toggle('rf-done', S.rf === 'done');
    if (S.rf !== 'done') head.classList.remove('rf-glow');
    var btn = head.querySelector('.refresh-btn');
    btn.disabled = busy;
    if (busy) btn.setAttribute('aria-busy', 'true');
    else btn.removeAttribute('aria-busy');
    var note = head.querySelector('.refresh-note');
    note.hidden = !S.rfFailed;
    if (S.rfFailed) note.textContent = S.rfFailed;
  }

  function refreshDone() {
    announce('Updated');
    clearTimeout(rfDoneTimer);
    rfDoneTimer = setTimeout(function () {
      S.rf = 'idle';
      paintHead();
      announce('');
    }, REFRESH_DONE_MS);
  }

  function refreshFailed(tooMany) {
    S.rf = 'idle';
    S.rfFailed = tooMany ? REFRESH_TOO_MANY : REFRESH_FAILED;
    paintHead();
    announce(S.rfFailed);
  }

  /* The Refresh button. Taps while one is running do nothing. */
  function refreshByTap() {
    if (S.rf === 'busy') return Promise.resolve();
    var btn = document.querySelector('.refresh-btn');
    var hadFocus = !!btn && document.activeElement === btn; // a disabled button drops focus; give it back after
    var y = window.scrollY;
    clearTimeout(rfDoneTimer);
    S.rf = 'busy';
    S.rfFresh = false;
    announce('');
    paintHead();
    return load(true, true).then(function () {
      if (S.view !== 'main') return;
      window.scrollTo(0, y);
      var again = hadFocus && document.querySelector('.refresh-btn');
      if (again) again.focus({ preventScroll: true });
    });
  }

  function resyncSubscription() {
    navigator.serviceWorker.ready
      .then(function (reg) {
        return reg.pushManager.getSubscription();
      })
      .then(function (sub) {
        if (sub) return api('/api/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
      })
      .catch(function () {});
  }

  /* What the last render showed, so only a real change of screen or tab fades in. A Refresh, a drawer or a
     panel re-renders the same screen and tab: that must not replay anything. */
  var shown = { view: null, tab: null };

  function render() {
    if (closeOpenMenu) closeOpenMenu(false); // its node is about to be replaced
    switch (S.view) {
      case 'notoken':
        show(noTokenScreen());
        break;
      case 'invalid':
        show(invalidScreen());
        break;
      case 'error':
        show(errorScreen());
        break;
      case 'onboarding':
        show(onboardingScreen());
        break;
      case 'success':
        show(successScreen());
        break;
      case 'main':
        show(mainScreen());
        revealSelectedTab();
        break;
      default:
        show(loadingScreen());
    }
    enterNext = {}; // marks are for this render only
    Array.prototype.forEach.call(root.querySelectorAll('.grow-in'), function (el) {
      el.classList.remove('grow-in');
      growIn(el);
    });
    var tab = S.view === 'main' && S.me && S.me.admin ? S.tab : null;
    var first = root.firstElementChild;
    if (shown.view !== S.view && first) first.classList.add('screen-in'); // a new screen, or the list's first arrival
    else if (shown.tab !== tab) {
      var panel = root.querySelector('.tab-panel');
      if (panel) panel.classList.add('tab-in');
    }
    shown.view = S.view;
    shown.tab = tab;
  }

  /* ---------------------------------------------------------------- simple message screens */

  /* The wordmark is the app icon plus live text, coloured by the stylesheet's tokens, so light and dark
     follow the page itself (an SVG with its own prefers-color-scheme rule flips unreliably on iOS). */
  function wordmark(small, ringable) {
    return h(
      'div',
      { class: 'wordmark' + (small ? ' small' : ''), role: 'img', 'aria-label': 'Holy Nudge' },
      ringable ? bellMark() : h('img', { src: '/icon.svg', alt: '', width: '48', height: '48' }),
      h('span', { class: 'wm-text', 'aria-hidden': 'true' }, h('span', { class: 'wm-holy' }, 'Holy'), h('span', { class: 'wm-nudge' }, 'Nudge'))
    );
  }

  /* public/icon.svg, drawn inline so the bell can ring on Refresh: the same shapes, colours and -9 degree tilt.
     The navy tile and the halo (the ring above the bell, and the soft disc behind it) stay put; the bell (knob,
     body, rim, face) and the clapper are groups of their own.
     Colours are the artwork's own fixed hex values, as in the icon files. */
  function bellMark() {
    var sage = '#9DB8A3', white = '#FFFFFF', navy = '#29303E', dark = '#68866F';
    return hs(
      'svg',
      { class: 'wm-icon', viewBox: '0 0 100 100', width: '48', height: '48', 'aria-hidden': 'true', focusable: 'false' },
      hs('rect', { width: '100', height: '100', fill: navy }),
      hs(
        'g',
        { transform: 'translate(-3 .2) scale(1.06)' },
        hs('circle', { class: 'wm-halo', cx: '50', cy: '52', r: '31', fill: dark, opacity: '.22' }),
        hs(
          'g',
          { transform: 'rotate(-9 50 52)' },
          hs('ellipse', { class: 'wm-ring', cx: '50', cy: '20', rx: '14', ry: '4.2', fill: 'none', stroke: sage, 'stroke-width': '4.2' }),
          hs(
            'g',
            { class: 'wm-bell' },
            hs('circle', { cx: '50', cy: '30', r: '3.6', fill: white }),
            hs('path', { d: 'M50 29c-12 0-18 10-18 22v8l-7 8h50l-7-8v-8c0-12-6-22-18-22z', fill: white }),
            hs('rect', { x: '25', y: '64', width: '50', height: '7', rx: '3.5', fill: white }),
            hs('ellipse', { cx: '42.5', cy: '51', rx: '2.4', ry: '3', fill: navy }),
            hs('ellipse', { cx: '57.5', cy: '51', rx: '2.4', ry: '3', fill: navy }),
            hs('path', { d: 'M43.5 57.5q6.5 6 13 0', fill: 'none', stroke: navy, 'stroke-width': '2.4', 'stroke-linecap': 'round' }),
            hs('circle', { cx: '37', cy: '58', r: '3.4', fill: dark, opacity: '.4' }),
            hs('circle', { cx: '63', cy: '58', r: '3.4', fill: dark, opacity: '.4' })
          ),
          hs('g', { class: 'wm-clapper' }, hs('ellipse', { cx: '50', cy: '76', rx: '6.5', ry: '4.5', fill: sage }))
        )
      )
    );
  }

  function markImg() {
    return wordmark(false);
  }

  /* Wildwood College's logo, small, at the foot of a screen. Two fixed-colour images; the stylesheet's own
     media query shows the one that suits the colour scheme (a <picture> or self-theming SVG misbehaved on iOS). */
  function wildwoodLogo() {
    return h(
      'div',
      { class: 'ww' },
      h('img', { class: 'ww-light', src: '/brand/wildwood-college-navy.png', alt: 'Wildwood College', width: '450', height: '140', loading: 'lazy', decoding: 'async' }),
      h('img', { class: 'ww-dark', src: '/brand/wildwood-college-white.png', alt: 'Wildwood College', width: '450', height: '140', loading: 'lazy', decoding: 'async' })
    );
  }

  function loadingScreen() {
    return h('div', { class: 'screen center' }, markImg(), h('p', { class: 'muted' }, 'Loading your nudges…'));
  }

  function noTokenScreen() {
    return h(
      'div',
      { class: 'screen center' },
      markImg(),
      h('h1', {}, 'Hi there, welcome to Holy Nudge'),
      h('p', { class: 'lead' }, 'This app opens from your own personal link. Please find the email we sent you and tap the link inside.'),
      h('p', { class: 'muted small' }, 'Can’t find it? Just ask Cameron and he’ll send it again.'),
      wildwoodLogo()
    );
  }

  function invalidScreen() {
    return h(
      'div',
      { class: 'screen center' },
      markImg(),
      h('h1', {}, 'This link isn’t working any more'),
      h('p', { class: 'lead' }, 'This link is not valid any more. Please ask Cameron for a new one and we’ll get you sorted.'),
      wildwoodLogo()
    );
  }

  function errorScreen() {
    if (S.errorCode === 'reconnect_needed') {
      // The church system connection is lost (docs/DECISIONS.md, 29). Said plainly and calmly: nothing for a
      // leader to do, and the owner has already been told.
      return h(
        'div',
        { class: 'screen center' },
        markImg(),
        h('h1', {}, 'We’re reconnecting to the church system'),
        h('p', { class: 'lead' }, 'Your list will be back soon. Nothing you need to do, and nobody is forgotten in the meantime.'),
        h('button', { class: 'btn primary', type: 'button', onclick: function () { load(); } }, 'Try again'),
        wildwoodLogo()
      );
    }
    if (S.errorCode === 'rate_limited') {
      return h(
        'div',
        { class: 'screen center' },
        markImg(),
        h('h1', {}, 'Let’s take a little breather'),
        h('p', { class: 'lead' }, 'Your list has been refreshed a lot in the last few minutes. Give it a few minutes and try again.'),
        h('button', { class: 'btn primary', type: 'button', onclick: function () { load(); } }, 'Try again'),
        wildwoodLogo()
      );
    }
    return h(
      'div',
      { class: 'screen center' },
      markImg(),
      h('h1', {}, 'Hmm, we couldn’t load your list'),
      h('p', { class: 'lead' }, 'Check your connection and try again. It’s not you, it’s us.'),
      h('button', { class: 'btn primary', type: 'button', onclick: function () { load(); } }, 'Try again'),
      wildwoodLogo()
    );
  }

  /* ---------------------------------------------------------------- onboarding */

  function skipButton() {
    return h(
      'button',
      {
        class: 'btn link',
        type: 'button',
        onclick: function () {
          S.skipped = true;
          session('set', SKIP_KEY, '1');
          S.view = 'main';
          render();
        },
      },
      isPreLaunch() ? 'Not now, I’ll finish later' : 'Not now, just show my list'
    );
  }

  function copyLinkButton() {
    var label = h('span', {}, 'Copy this link');
    return h(
      'button',
      {
        class: 'btn small-btn',
        type: 'button',
        onclick: function () {
          copyText(location.href).then(function (ok) {
            label.textContent = ok ? 'Copied' : 'Press and hold the address bar to copy';
          });
        },
      },
      label
    );
  }

  function onboardingScreen() {
    var env = S.env;
    var title, body;

    if (env.ios && !env.standalone) {
      title = 'Add Holy Nudge to your Home Screen';
      var steps = [];
      if (!env.safari) {
        steps.push(
          h('li', {}, h('div', {}, h('strong', {}, 'Open this link in Safari. '), 'It looks like you’re in another browser or inside an app. Tap its menu and choose “Open in Safari”, or copy the link and paste it into Safari.', h('div', { class: 'gap-top' }, copyLinkButton())))
        );
      }
      steps.push(
        h('li', {}, h('div', {}, 'Tap the ', h('strong', {}, 'Share'), ' button ', svg(SHARE_GLYPH), ' at the bottom of Safari (top right on iPad).')),
        h('li', {}, h('div', {}, 'Scroll down and tap ', h('strong', {}, 'Add to Home Screen'), ' ', svg(PLUS_GLYPH), ', then tap ', h('strong', {}, 'Add'), '.')),
        h('li', {}, h('div', {}, 'Open ', h('strong', {}, 'Holy Nudge'), ' from your Home Screen, not from Safari. That’s where you’ll turn on notifications.'))
      );
      body = [
        h('ol', { class: 'steps' }, steps),
        h(
          'div',
          { class: 'panel notice' },
          h('p', { class: 'small' }, env.iosOld
            ? 'Your iPhone looks like it’s on an older iOS. Notifications need iOS 16.4 or later, so you may need to update in Settings, General, Software Update.'
            : 'Notifications on iPhone need iOS 16.4 or later, and this has to be done in Safari. Not sure which iOS you have? Settings, General, About.')
        ),
      ];
    } else if (!env.supported) {
      title = 'Notifications aren’t available here';
      body = [
        h(
          'div',
          { class: 'panel' },
          h('p', {}, env.ios && env.iosOld
            ? 'Notifications on iPhone need iOS 16.4 or later. You can update in Settings, General, Software Update.'
            : 'This browser can’t receive notifications, so we can’t nudge you here.'),
          h('p', { class: 'muted' }, (isPreLaunch() ? '' : 'You can still use this page to see who’s waiting on you. ') + 'For notifications, try Safari on an iPhone (added to the Home Screen), or Chrome, Edge or Firefox on a computer or Android phone.')
        ),
      ];
    } else if (env.perm === 'denied') {
      title = 'Notifications are switched off';
      body = [
        h(
          'div',
          { class: 'panel' },
          h('p', {}, 'No worries, you can switch them back on. Here’s how:'),
          env.ios
            ? h('ol', { class: 'steps' }, h('li', {}, h('div', {}, 'Open the ', h('strong', {}, 'Settings'), ' app on your iPhone.')), h('li', {}, h('div', {}, 'Tap ', h('strong', {}, 'Notifications'), ', then ', h('strong', {}, 'Holy Nudge'), '.')), h('li', {}, h('div', {}, 'Turn on ', h('strong', {}, 'Allow Notifications'), ', then come back here.')))
            : h('ol', { class: 'steps' }, h('li', {}, h('div', {}, 'Tap the lock or settings icon next to the address bar.')), h('li', {}, h('div', {}, 'Find ', h('strong', {}, 'Notifications'), ' and set it to ', h('strong', {}, 'Allow'), '.')), h('li', {}, h('div', {}, 'Come back here and tap the button below.'))),
          h('p', { class: 'status-line', id: 'recheck-msg', role: 'status' }),
          h('button', {
            class: 'btn primary',
            type: 'button',
            onclick: function () {
              recheckPermission();
            },
          }, 'I’ve changed it, check again')
        ),
      ];
    } else {
      title = 'Let’s turn on your nudges';
      var statusEl = h('p', { class: 'status-line', role: 'status' });
      var btn = h('button', { class: 'btn primary big', type: 'button' }, 'Turn on notifications');
      btn.addEventListener('click', function () {
        enableNotifications(btn, statusEl);
      });
      body = [
        h('p', { class: 'lead' }, 'We’ll send one gentle nudge in the morning when a student is waiting on you. Nothing else, we promise.'),
        btn,
        statusEl,
      ];
    }

    return h(
      'div',
      { class: 'screen' },
      markImg(),
      h('div', {}, h('h1', {}, title), env.ios && !env.standalone ? h('p', { class: 'lead gap-top' }, 'Just a minute of setup and then you’re done.') : null),
      body,
      skipButton(),
      wildwoodLogo()
    );
  }

  function recheckPermission() {
    var now = 'Notification' in window ? Notification.permission : 'unsupported';
    if (now === 'denied') {
      var m = document.getElementById('recheck-msg');
      if (m) {
        m.className = 'status-line err';
        m.textContent = 'Still switched off. Give the steps above another go, then try again.';
      }
      return;
    }
    S.env.perm = now;
    render();
  }

  function enableNotifications(btn, statusEl) {
    function say(msg, kind) {
      statusEl.className = 'status-line' + (kind ? ' ' + kind : '');
      statusEl.textContent = msg;
    }

    btn.disabled = true;
    say('One moment…');

    // requestPermission must be the first thing that happens inside the tap.
    var permP = fakeEnable ? Promise.resolve('granted') : Notification.requestPermission();
    permP
      .then(function (perm) {
        if (perm === 'denied') {
          S.env.perm = 'denied';
          render();
          return null;
        }
        if (perm !== 'granted') {
          btn.disabled = false;
          say('No problem. Tap the button again whenever you’re ready.');
          return null;
        }
        return subscribeThisDevice().then(function () {
          S.env.perm = 'granted';
          S.env.subscribed = true;
          S.me.leader.notificationsOn = true;
          // Before launch the "you're all set" screen is the main screen (there is no list to go on to).
          S.view = isPreLaunch() ? 'main' : 'success';
          render();
        });
      })
      .catch(function (e) {
        btn.disabled = false;
        if (e instanceof ApiError && e.status === 401) {
          S.view = 'invalid';
          return render();
        }
        if (e instanceof ApiError && e.code === 'subscription_conflict') {
          return say('This device is already getting nudges for someone else’s link. Ask Cameron if that’s a surprise.', 'err');
        }
        say('Something went wrong turning notifications on. Please try again in a moment.', 'err');
      });
  }

  function subscribeThisDevice() {
    if (fakeEnable) return api('/api/subscribe', { method: 'POST', body: { subscription: {} } });
    var reg;
    return withTimeout(navigator.serviceWorker.ready, 8000)
      .then(function (r) {
        reg = r;
        return api('/api/vapid-public-key');
      })
      .then(function (res) {
        var opts = { userVisibleOnly: true, applicationServerKey: b64urlToBytes(res.key) };
        return reg.pushManager.subscribe(opts).catch(function (err) {
          if (err && err.name === 'InvalidStateError') {
            // An older subscription with a different key: replace it.
            return reg.pushManager
              .getSubscription()
              .then(function (old) {
                return old ? old.unsubscribe() : null;
              })
              .then(function () {
                return reg.pushManager.subscribe(opts);
              });
          }
          throw err;
        });
      })
      .then(function (sub) {
        return api('/api/subscribe', { method: 'POST', body: { subscription: sub.toJSON() } });
      });
  }

  function successScreen() {
    var statusEl = h('p', { class: 'status-line', role: 'status' });
    var test = testButton(statusEl, 'primary big');
    return h(
      'div',
      { class: 'screen' },
      markImg(),
      h('div', {}, h('h1', {}, 'You’re all set'), h('p', { class: 'lead gap-top' }, 'Nudges are on. Want to see what one looks like?')),
      test,
      statusEl,
      h('button', { class: 'btn', type: 'button', onclick: function () { S.view = 'main'; render(); } }, 'Show my list'),
      wildwoodLogo()
    );
  }

  function testButton(statusEl, cls) {
    var btn = h('button', { class: 'btn ' + (cls || ''), type: 'button' }, 'Send me a test nudge');
    btn.addEventListener('click', function () {
      btn.disabled = true;
      statusEl.className = 'status-line';
      statusEl.textContent = 'Sending…';
      api('/api/test-push', { method: 'POST' })
        .then(function (res) {
          if (res && res.sent > 0) {
            statusEl.className = 'status-line ok';
            statusEl.textContent = 'Sent! It should pop up in a few seconds.';
          } else {
            statusEl.className = 'status-line err';
            statusEl.textContent = 'Nothing went out, because no device is signed up yet. Try turning notifications on again.';
          }
        })
        .catch(function (e) {
          statusEl.className = 'status-line err';
          statusEl.textContent =
            e instanceof ApiError && e.status === 429
              ? 'You’ve sent a few tests already. Try again in a few minutes.'
              : 'That didn’t go through. Please try again in a moment.';
        })
        .then(function () {
          btn.disabled = false;
        });
    });
    return btn;
  }

  /* ---------------------------------------------------------------- clipboard / email */

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text).then(
        function () {
          return true;
        },
        function () {
          return legacyCopy(text);
        }
      );
    }
    return Promise.resolve(legacyCopy(text));
  }

  function legacyCopy(text) {
    var ta = h('textarea', { class: 'copy-buffer', readonly: true, 'aria-hidden': 'true' });
    ta.value = text;
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try {
      ta.setSelectionRange(0, text.length);
    } catch (_) {
      /* ignore */
    }
    var ok = false;
    try {
      ok = document.execCommand('copy');
    } catch (_) {
      ok = false;
    }
    document.body.removeChild(ta);
    return ok;
  }

  function mailtoFor(link) { // { name, url }
    var subject = 'Your Holy Nudge link';
    var body =
      'Hi ' + firstName(link.name) + ',\n\n' +
      'Here is your personal link for Holy Nudge, a little app that gives you a friendly nudge when a student is waiting to hear from you:\n\n' +
      link.url + '\n\n' +
      'Open it on your phone and follow the steps to add it to your Home Screen and turn on notifications. This link is just for you, so please keep it to yourself.\n\n' +
      'Thank you for caring for these students!';
    return 'mailto:?subject=' + encodeURIComponent(subject) + '&body=' + encodeURIComponent(body);
  }

  /* ---------------------------------------------------------------- cards */

  function actionsFor(item) {
    var ind = item.individual || {};
    var phone = cleanPhone(ind.phone);
    var kids = [];
    if (phone) {
      kids.push(h('a', { class: 'btn', href: 'sms:' + phone, 'aria-label': 'Text ' + (ind.name || '') }, 'Text'));
      kids.push(h('a', { class: 'btn', href: 'tel:' + phone, 'aria-label': 'Call ' + (ind.name || '') }, 'Call'));
    }
    // The student's own card in Lead; the queue page only if an older response has no card link.
    var openUrl = item.entryUrl || item.queueUrl;
    if (openUrl) {
      kids.push(h('a', { class: 'btn primary', href: openUrl, target: '_blank', rel: 'noopener noreferrer', 'aria-label': 'Open ' + (ind.name || 'this person') + ' in ChMS' }, 'Open in ChMS'));
    }
    return h('div', { class: 'actions' }, kids);
  }

  function personCard(item, opts) {
    var o = opts || {};
    var ind = item.individual || {};
    var due = dueInfo(item);
    var meta = [h('span', { class: 'chip' }, item.queueName || 'Queue'), h('span', { class: 'chip' }, statusWords(item.status))];
    var line = o.waiting ? waitingWords(item.hoursWaiting) : null;
    return h(
      'li',
      { class: 'card' + (due.late ? ' overdue' : '') },
      h('h3', {}, ind.name || 'Unnamed'),
      h('div', { class: 'meta' }, meta),
      h('div', {}, h('span', { class: 'due' + (due.late ? ' late' : '') }, due.text), line ? h('span', { class: 'muted' }, ' · ' + line) : null),
      actionsFor(item)
    );
  }

  function emptyState(title, text) {
    return h('div', { class: 'panel empty' }, h('div', { class: 'sprig', 'aria-hidden': 'true' }), h('h2', {}, title), h('p', { class: 'muted' }, text));
  }

  /* ---------------------------------------------------------------- main view */

  function greeting() {
    var hr = new Date().getHours();
    var part = hr < 12 ? 'Good morning' : hr < 18 ? 'Good afternoon' : 'Good evening';
    return part + ', ' + firstName(S.me.leader.name);
  }

  /* The header: the wordmark (its bell rings while refreshing) and the Refresh icon button, with a note
     under them if a tapped refresh failed. Drawn from S.rf / S.rfFailed. */
  function headBar() {
    var btn = h(
      'button',
      { class: 'refresh-btn', type: 'button', 'aria-label': 'Refresh', onclick: refreshByTap },
      h('span', { class: 'refresh-glyph arrow', 'aria-hidden': 'true' }),
      h('span', { class: 'refresh-glyph tick', 'aria-hidden': 'true' })
    );
    var head = h(
      'div',
      { class: 'head' },
      h('div', { class: 'top' }, h('div', { class: 'brand' }, wordmark(true, true)), btn),
      h('p', { class: 'status-line err small refresh-note', hidden: true }, REFRESH_FAILED)
    );
    paintHead(head);
    if (S.rfFresh && S.rf === 'done') head.classList.add('rf-glow');
    S.rfFresh = false;
    return head;
  }

  function mainScreen() {
    var me = S.me;
    if (isPreLaunch()) return preLaunchScreen();
    var parts = [];

    parts.push(headBar());

    // Staff see sample students until real data is connected; say so, quietly.
    if (me.live === false && me.leader.isAdmin) {
      parts.push(h('p', { class: 'muted small gap-top gap-bottom' }, 'You’re seeing sample data. Real students will appear once ChMS is connected.'));
    }

    // Nudges on a break or paused: one calm line, for everyone, near the top.
    parts.push(quietNote());

    if (me.admin) parts.push(tabBar());

    var tab = me.admin ? selectedTab() : 'mine';
    var view;
    if (tab === 'mine') view = mineView();
    else if (tab === 'unassigned') view = unassignedView();
    else if (tab === 'followups') view = followUpsView();
    else if (tab === 'settings') view = settingsView();
    else view = teamView();
    view.classList.add('tab-panel'); // fades in on a tab change (render)
    parts.push(view);

    parts.push(footer());
    return h('div', {}, parts);
  }

  /* ---------------------------------------------------------------- before launch (non-staff) */

  var CHECK_GLYPH =
    '<svg class="glyph" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

  /*
   * Real data isn't connected yet, so there is no list to show and nothing has been checked.
   * Either they're set up (nothing more to do, a test button), or we steer them back to setup.
   */
  function preLaunchScreen() {
    if (!notificationsReady()) {
      return h(
        'div',
        { class: 'screen' },
        markImg(),
        h('div', {}, h('h1', {}, 'Let’s finish setting up'), h('p', { class: 'lead gap-top' }, 'Notifications aren’t on yet, so we can’t send your morning nudge. It only takes a minute.')),
        h('button', { class: 'btn primary big', type: 'button', onclick: function () { S.skipped = false; session('del', SKIP_KEY); S.view = 'onboarding'; render(); } }, 'Finish setting up'),
        wildwoodLogo()
      );
    }
    var statusEl = h('p', { class: 'status-line', role: 'status' });
    return h(
      'div',
      { class: 'screen' },
      markImg(),
      h('div', { class: 'done-mark' }, svg(CHECK_GLYPH)),
      h('div', {}, h('h1', {}, 'You’re all set, ' + firstName(S.me.leader.name)), h('p', { class: 'lead gap-top' }, 'Notifications are on, and you’re set up. There’s nothing else you need to do right now.')),
      h('div', { class: 'panel good' }, h('p', {}, 'When students are waiting on you, a morning notification will tell you how many.')),
      h('p', { class: 'muted' }, 'Want to see what that looks like?'),
      testButton(statusEl, 'primary big'),
      statusEl,
      h('p', { class: 'muted small center-text' }, 'Holy Nudge · a gentle push for Wildwood College'),
      wildwoodLogo()
    );
  }

  function tabBar() {
    var a = S.me.admin;
    var tabs = [
      { id: 'mine', label: 'Mine', n: S.me.behind.length },
      { id: 'unassigned', label: 'Unassigned', n: a.unassigned.length },
      { id: 'followups', label: 'Follow-ups', n: null },
      { id: 'team', label: 'Team', n: null }, // no count: the number of people without notifications read as a team size
    ];
    if (nudgeSettings()) tabs.push({ id: 'settings', label: 'Settings', n: null }); // staff only
    return h(
      'div',
      { class: 'tabs', role: 'tablist' },
      tabs.map(function (t) {
        return h(
          'button',
          {
            class: 'tab',
            type: 'button',
            role: 'tab',
            'aria-selected': selectedTab() === t.id ? 'true' : 'false',
            onclick: function () {
              S.tab = t.id;
              render();
            },
          },
          t.label,
          t.n ? h('span', { class: 'count' }, '(' + t.n + ')') : null
        );
      })
    );
  }

  /* Settings is for staff only: anyone else asking for it (an old mock link) gets Mine. */
  function selectedTab() {
    return S.tab === 'settings' && !nudgeSettings() ? 'mine' : S.tab;
  }

  function revealSelectedTab() {
    var bar = root.querySelector('.tabs');
    var sel = root.querySelector('.tab[aria-selected="true"]');
    if (bar && sel) bar.scrollLeft = sel.offsetLeft - (bar.clientWidth - sel.offsetWidth) / 2;
  }

  function notificationsBanner() {
    if (S.env.subscribed) return null;
    if (S.env.ios && !S.env.standalone && S.me.leader.notificationsOn) return null;
    return h(
      'div',
      { class: 'panel notice gap-bottom' },
      h('p', {}, 'Notifications are off on this device, so we can’t nudge you in the morning.'),
      h('button', { class: 'btn primary', type: 'button', onclick: function () { S.skipped = false; session('del', SKIP_KEY); S.view = 'onboarding'; render(); } }, 'Turn them on')
    );
  }

  function mineView() {
    var behind = S.me.behind;
    var n = behind.length;
    var head = h('div', { class: 'hello' }, h('h1', {}, greeting()), h('p', { class: 'lead' }, n === 0 ? 'Nothing is waiting on you today.' : n + ' ' + plural(n, 'student', 'students') + ' would love to hear from you.'));
    var banner = notificationsBanner();
    // Students coming due this week: not late, never counted above, shown quietly after the main list (or the caught-up panel).
    var coming = comingUpSection(Array.isArray(S.me.upcoming) ? S.me.upcoming : []);
    if (n === 0) {
      return h('div', {}, head, banner, emptyState('You’re all caught up', 'Nobody is waiting on you right now. Thank you for caring for these students so well.'), coming);
    }
    return h('div', {}, head, banner, h('ul', { class: 'list' }, behind.map(function (i) { return personCard(i); })), coming);
  }

  /* ---------------------------------------------------------------- coming up this week (Mine) */

  var UP_OPEN_DAYS = 3; // rows due within this many days start open (the server looks up their phones with the page)

  function upWhen(days) {
    if (days === 0) return 'Due today';
    if (days === 1) return 'Due tomorrow';
    return 'Due in ' + days + ' days';
  }

  function comingUpSection(items) {
    if (!items.length) return null;
    return h(
      'section',
      { class: 'up', 'aria-labelledby': 'up-title' },
      h('div', { class: 'up-head' }, h('h2', { id: 'up-title' }, 'Coming up this week'), h('span', { class: 'up-count' }, '(' + items.length + ')')),
      h('p', { class: 'muted small up-sub' }, 'Not late, just coming due. A good week to say hello.'),
      h('ul', { class: 'up-list' }, items.map(upRow))
    );
  }

  /* The phone for a coming-up row: what the server sent, else what was fetched for it this session. */
  function upPhone(item) {
    var ind = item.individual || {};
    if (ind.phone) return ind.phone;
    return typeof S.upPhone[item.entryId] === 'string' ? S.upPhone[item.entryId] : null;
  }

  /* Text and Call when a phone is known, and Open in ChMS as an outline button (quieter than an overdue card). */
  function upActions(item) {
    var ind = item.individual || {};
    var phone = cleanPhone(upPhone(item));
    var kids = [];
    if (phone) {
      kids.push(h('a', { class: 'btn', href: 'sms:' + phone, 'aria-label': 'Text ' + (ind.name || '') }, 'Text'));
      kids.push(h('a', { class: 'btn', href: 'tel:' + phone, 'aria-label': 'Call ' + (ind.name || '') }, 'Call'));
    }
    var openUrl = item.entryUrl || item.queueUrl;
    if (openUrl) {
      kids.push(h('a', { class: 'btn open-chms', href: openUrl, target: '_blank', rel: 'noopener noreferrer', 'aria-label': 'Open ' + (ind.name || 'this person') + ' in ChMS' }, 'Open in ChMS'));
    }
    return h('div', { class: 'actions' }, kids);
  }

  /* Asked once per entry per session, only when the leader opens a row that came without a phone. Quiet on failure. */
  function fetchUpPhone(item, body) {
    var id = item.entryId;
    if (mock || upPhone(item) || Object.prototype.hasOwnProperty.call(S.upPhone, id)) return;
    S.upPhone[id] = null;
    api('/api/phone', { method: 'POST', body: { entryId: id } })
      .then(function (res) {
        var phone = res && typeof res.phone === 'string' && res.phone ? res.phone : null;
        if (!phone) return;
        S.upPhone[id] = phone;
        // The row may have been redrawn (a Refresh) while this was on its way: update whichever copy is on screen.
        var target = body.isConnected ? body : document.getElementById(body.id);
        var old = target && target.querySelector('.actions');
        if (old) target.replaceChild(upActions(item), old);
      })
      .catch(function () {});
  }

  function upRow(item) {
    var id = item.entryId;
    var dflt = typeof item.daysUntilDue === 'number' && item.daysUntilDue <= UP_OPEN_DAYS;
    var open = Object.prototype.hasOwnProperty.call(S.up, id) ? S.up[id] : dflt;
    var bodyId = 'up-body-' + String(id).replace(/[^A-Za-z0-9_-]/g, '_');
    var name = (item.individual && item.individual.name) || 'Unnamed';
    var body = h(
      'div',
      { class: 'up-body', id: bodyId },
      h('div', { class: 'meta' }, h('span', { class: 'chip' }, item.queueName || 'Queue'), h('span', { class: 'chip' }, statusWords(item.status))),
      upActions(item)
    );
    var panel = h('div', { class: 'drawer-panel', hidden: !open }, body);
    // Opened and closed in place (no re-render), so keyboard focus stays on the row; S.up keeps it across a Refresh.
    var btn = h(
      'button',
      { class: 'up-toggle', type: 'button', 'aria-expanded': open ? 'true' : 'false', 'aria-controls': bodyId },
      h('span', { class: 'up-name' }, name),
      h('span', { class: 'up-when' }, upWhen(item.daysUntilDue)),
      h('span', { class: 'fu-chevron', 'aria-hidden': 'true' })
    );
    drawer(btn, panel, function (now) {
      S.up[id] = now;
      if (now) fetchUpPhone(item, body);
    });
    return h('li', { class: 'up-row' }, btn, panel);
  }

  function unassignedView() {
    var items = S.me.admin.unassigned;
    var head = h('div', { class: 'hello' }, h('h2', {}, 'Waiting for a leader'), h('p', { class: 'muted' }, 'These students are in a queue with nobody looking after them yet, longest wait first.'));
    if (!items.length) return h('div', {}, head, emptyState('Everyone has a leader', 'Nobody is waiting for a leader right now. Nice work.'));
    return h('div', {}, head, h('ul', { class: 'list' }, items.map(function (i) { return personCard(i, { waiting: true }); })));
  }

  /* ---------------------------------------------------------------- follow-ups (everyone waiting, by queue then leader) */

  function waitingLine(items) {
    var late = items.filter(function (i) { return typeof i.daysOverdue === 'number' && i.daysOverdue > 0; }).length;
    return items.length + ' waiting' + (late ? ' · ' + late + ' overdue' : '');
  }

  /* "Name", "A and B", "A, B and C". */
  function nameList(names) {
    if (names.length < 2) return names.join('');
    return names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  }

  /* admin.byLeader (leaders, each with students from any queue) turned into queues in Lead's order (admin.queues), each
     with its own leader groups: a leader in two queues appears once in each, with only that queue's students. Only queues
     with someone waiting get a section; the rest are named in `quiet`. */
  function followUpQueues(a) {
    var queues = (Array.isArray(a.queues) ? a.queues : []).map(function (q) { return { id: q.id, name: q.name, url: q.url, groups: [], items: [] }; });
    var byId = {};
    queues.forEach(function (q) { byId[q.id] = q; });
    a.byLeader.forEach(function (g) {
      g.items.forEach(function (i) {
        var q = byId[i.queueId];
        if (!q) { // not listed by the server: still show it rather than lose a student
          q = byId[i.queueId] = { id: i.queueId, name: i.queueName || 'Queue', url: null, groups: [], items: [] };
          queues.push(q);
        }
        var sub = q.groups.length ? q.groups[q.groups.length - 1] : null;
        if (!sub || sub.src !== g) {
          sub = { src: g, leader: g.leader, notificationsOn: g.notificationsOn, items: [] };
          q.groups.push(sub);
        }
        sub.items.push(i);
        q.items.push(i);
      });
    });
    queues.forEach(function (q) {
      q.groups.sort(function (x, y) { // as before: by the server's order, nobody assigned last
        if (!x.leader && y.leader) return 1;
        if (x.leader && !y.leader) return -1;
        return 0;
      });
    });
    return {
      shown: queues.filter(function (q) { return q.items.length > 0; }),
      quiet: queues.filter(function (q) { return q.items.length === 0; }),
      inView: queues.length,
    };
  }

  /* Open or closed: what the viewer chose this session, else the default. Remembered in S.fu, so a Refresh keeps it. */
  function fuState(bucket, key, dflt) {
    return Object.prototype.hasOwnProperty.call(S.fu[bucket], key) ? S.fu[bucket][key] : dflt;
  }

  function coordinatorLine(a, q) {
    if (!Array.isArray(a.leaders)) return null; // coordinators have no leaders list, and see only their own queue
    var names = a.leaders
      .filter(function (l) { return Array.isArray(l.coordinates) && l.coordinates.indexOf(q.name) !== -1; })
      .map(function (l) { return l.name; });
    if (!names.length) return h('p', { class: 'fu-coord muted small' }, 'No coordinator marked');
    return h('p', { class: 'fu-coord small' }, h('span', { class: 'muted' }, names.length === 1 ? 'Coordinator: ' : 'Coordinators: '), h('strong', {}, nameList(names)));
  }

  function followUpGroup(q, g, openByDefault) {
    var key = q.id + '\u0001' + (g.leader ? g.leader.name : '');
    var name = g.leader ? g.leader.name : 'No leader yet';
    // Notifications off: a small bell with a strike, like the Team tab's, right after the name (the joiner keeps it
    // on the last word's line). Nothing when they are on.
    var off = g.leader && g.notificationsOn === false
      ? [document.createTextNode('⁠'), h('span', { class: 'bell off inline', role: 'img', 'aria-label': 'Notifications off', title: 'Notifications off' })]
      : null;
    var summary = h(
      'summary',
      {},
      h('span', { class: 'group-title' }, h('span', { class: 'group-name' }, name, off), h('span', { class: 'chip accent' }, g.items.length + ' ' + plural(g.items.length, 'student', 'students')))
    );
    var panel = h('div', { class: 'drawer-panel' }, h('ul', { class: 'list' }, g.items.map(function (i) { return personCard(i); })));
    var d = h('details', { class: 'group', open: fuState('g', key, openByDefault) }, summary, panel);
    drawer(summary, panel, function (now) {
      if (now !== fuState('g', key, openByDefault)) S.fu.g[key] = now; // only a hand change is remembered
    });
    return d;
  }

  function followUpSection(a, q, collapsible, openByDefault) {
    var open = collapsible ? fuState('q', q.id, openByDefault) : true;
    var bodyId = 'fu-body-' + q.id.replace(/[^A-Za-z0-9_-]/g, '_');
    var titleKids = [h('span', { class: 'fu-name' }, q.name), h('span', { class: 'fu-count small' }, waitingLine(q.items))];
    var head;
    var leadersHere = q.groups.length;
    var openLeaders = leadersHere <= 3;
    var body = h('div', { class: 'fu-body', id: bodyId }, h('div', { class: 'list' }, q.groups.map(function (g) { return followUpGroup(q, g, openLeaders); })));
    var panel = h('div', { class: 'drawer-panel', hidden: !open }, body);
    if (collapsible) {
      // Opened and closed in place (no re-render), so keyboard focus stays on the button; S.fu keeps it across a Refresh.
      head = h(
        'button',
        { class: 'fu-toggle', type: 'button', 'aria-expanded': open ? 'true' : 'false', 'aria-controls': bodyId },
        h('span', { class: 'fu-title' }, titleKids),
        h('span', { class: 'fu-chevron', 'aria-hidden': 'true' })
      );
      drawer(head, panel, function (now) { S.fu.q[q.id] = now; });
    } else {
      head = h('div', { class: 'fu-toggle static' }, h('h3', { class: 'fu-title' }, titleKids));
    }
    var coord = coordinatorLine(a, q);
    var link = q.url ? h('a', { class: 'fu-link small', href: q.url, target: '_blank', rel: 'noopener noreferrer', 'aria-label': 'Open ' + q.name + ' in ChMS' }, 'Open queue in ChMS') : null;
    return h('section', { class: 'fu-queue' }, head, coord || link ? h('div', { class: 'fu-meta' }, coord, link) : null, panel);
  }

  function followUpsView() {
    var a = S.me.admin;
    var v = followUpQueues(a);
    var byQueue = Array.isArray(a.leaders) || v.inView > 1;
    var head = h('div', { class: 'hello' }, h('h2', {}, 'Waiting on a follow-up'), h('p', { class: 'muted' }, byQueue ? 'By queue, then by leader, so you know who to cheer on.' : 'By leader, so you know who to cheer on.'));
    if (!v.shown.length) return h('div', {}, head, emptyState('Nobody is waiting on a follow-up', 'Every queue is cared for. Lovely.'));
    // Several queues in view: each section can be opened and closed, and starts closed (unless it is the only one with anyone waiting).
    var collapsible = v.inView > 1;
    var sections = v.shown.map(function (q) { return followUpSection(a, q, collapsible, v.shown.length === 1); });
    var quiet = v.quiet.length ? h('p', { class: 'muted small fu-quiet' }, 'Nothing waiting in: ' + v.quiet.map(function (q) { return q.name; }).join(', ') + '.') : null;
    return h('div', {}, head, h('div', { class: 'list' }, sections), quiet);
  }

  /* People who have a working link but have not turned on notifications: the ones worth a friendly reminder. */
  function teamNotificationsOff(leaders) {
    return leaders.filter(function (l) { return l.hasLink && !l.notificationsOn; });
  }

  /* The Team tab's count: staff count people with a link and no notifications; coordinators (no
     leader list) keep the server's list of leaders in their queues without notifications. */
  /* People with a working link who aren't tied to a Lead person, so once live they'd see no students. */
  function teamUnmatched(leaders) {
    return leaders.filter(function (l) { return l.hasLink && l.matched === false; });
  }

  function teamSummary(leaders) {
    var linked = leaders.filter(function (l) { return l.hasLink; }).length;
    var off = teamNotificationsOff(leaders).length;
    if (!linked) return 'Nobody has a link yet. Add someone, or make a link on their row.';
    var text = !off
      ? 'Everyone with a link has notifications on.'
      : off + ' of ' + linked + ' ' + plural(linked, 'person', 'people') + ' with a link ' + plural(off, 'hasn’t', 'haven’t') + ' turned on notifications yet.';
    var unmatched = teamUnmatched(leaders).length;
    if (unmatched) text += ' ' + unmatched + ' ' + plural(unmatched, 'person isn’t', 'people aren’t') + ' matched to Lead yet.';
    return text;
  }

  function teamView() {
    var a = S.me.admin;
    if (Array.isArray(a.leaders)) return leadersSection(a.leaders); // link management is for staff only

    // Coordinators (not staff): a simple list, no link controls.
    var off = a.leadersWithoutNotifications;
    return h(
      'section',
      { class: 'section' },
      h('h2', {}, 'Haven’t turned on notifications'),
      off.length ? h('p', { class: 'muted' }, 'A friendly reminder to these folks will help.') : null,
      off.length
        ? h('ul', { class: 'list' }, off.map(function (l) { return h('li', { class: 'card' }, h('div', { class: 'row' }, h('span', { class: 'name' }, l.name))); }))
        : emptyState('Everyone is set up', 'All your leaders have notifications on.')
    );
  }

  function leadersSection(leaders) {
    return h(
      'section',
      { class: 'section' },
      h('h2', {}, 'Team'),
      h('p', { class: 'muted', id: 'team-summary' }, teamSummary(leaders)),
      h('p', { class: 'muted small' }, 'Each link is personal and works like a password. A new link is shown just once, so send it straight away. Making a new one turns the old one off.'),
      addLeaderPanel(leaders),
      leaders.length
        ? h('ul', { class: 'list' }, leaders.map(leaderRow))
        : h('p', { class: 'muted' }, 'No leaders yet. They appear after the first morning run.')
    );
  }

  function addErrorWords(e, name) {
    var code = e instanceof ApiError ? e.code : '';
    if (code === 'name_taken') return name + ' is already on the list. Use New link on their row.';
    if (code === 'name_required') return 'Type their name first.';
    if (code === 'name_too_short') return 'That’s a bit short. Please use at least 2 characters.';
    if (code === 'name_too_long') return 'That’s a long name. Please keep it under 60 characters.';
    if (code === 'invalid_role') return 'Please choose Servant leader or Staff.';
    if (code === 'invalid_name') return 'That name has a character we can’t use. Please type it again.';
    if (e instanceof ApiError && (e.status === 429 || e.status === 403)) return linkErrorWords(e);
    return 'That didn’t go through. Please check your connection and try again.';
  }

  /* Staff add someone who isn't in ChMS yet: name in, personal link out (shown once, in the usual panel). */
  function addLeaderPanel(leaders) {
    var statusEl = h('p', { class: 'status-line small', role: 'status' });
    var input = h('input', {
      class: 'text-input',
      id: 'add-leader-name',
      name: 'leader-name',
      type: 'text',
      maxlength: '80',
      autocapitalize: 'words',
      autocomplete: 'off',
      autocorrect: 'off',
      spellcheck: 'false',
      enterkeyhint: 'done',
    });
    input.value = S.addName;
    input.addEventListener('input', function () { S.addName = input.value; });
    var btn = h('button', { class: 'btn primary', type: 'submit' }, 'Add and make link');

    function fail(msg) {
      statusEl.className = 'status-line small err';
      statusEl.textContent = msg;
    }

    function roleOption(value, title, help) {
      var radio = h('input', { type: 'radio', name: 'leader-role', value: value, checked: S.addRole === value });
      radio.addEventListener('change', function () { if (radio.checked) S.addRole = value; });
      return h('label', { class: 'role-option' }, radio, h('span', { class: 'role-title' }, title), h('span', { class: 'role-help' }, help));
    }
    var roles = h(
      'fieldset',
      { class: 'role-set' },
      h('legend', { class: 'field-label' }, 'Their role'),
      roleOption('leader', 'Servant leader', 'Sees only the students assigned to them.'),
      roleOption('staff', 'Staff', 'Sees every queue and can add people and manage links.')
    );

    var form = h(
      'form',
      { class: 'add-form', novalidate: true },
      roles,
      h('label', { class: 'field-label', for: 'add-leader-name' }, 'Their name'),
      h('div', { class: 'add-row' }, input, btn),
      statusEl
    );
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var name = input.value.replace(/\s+/g, ' ').trim();
      var len = Array.from(name).length;
      if (!name) return fail('Type their name first.');
      if (len < 2) return fail('That’s a bit short. Please use at least 2 characters.');
      if (len > 60) return fail('That’s a long name. Please keep it under 60 characters.');
      var role = S.addRole === 'staff' ? 'staff' : 'leader';
      if (role === 'staff' && !window.confirm(name + ' will be able to see every student and manage everyone’s links. Add as staff?')) return;
      btn.disabled = true;
      statusEl.className = 'status-line small';
      statusEl.textContent = 'Adding ' + name + '…';
      api('/api/leader-add', { method: 'POST', body: { name: name, role: role } })
        .then(function (res) {
          var row = { id: res.leader.id, name: res.leader.name, hasLink: true, lastSeenAt: null, notificationsOn: false, isStaff: res.leader.role === 'staff', canManage: true, isYou: false, coordinates: [] };
          S.me.admin.leaders.push(row);
          S.me.admin.leaders.sort(function (a, b) { return a.name.localeCompare(b.name); });
          S.minted[row.id] = res.url;
          S.justAdded = row.id;
          markEnter('minted-' + row.id);
          S.addName = '';
          S.addRole = 'leader';
          S.addOpen = false;
          renderInPlace();
        })
        .catch(function (e) {
          if (e instanceof ApiError && e.status === 401) {
            S.view = 'invalid';
            return render();
          }
          btn.disabled = false;
          fail(addErrorWords(e, name));
        });
    });

    var added = S.justAdded === null ? null : leaders.filter(function (l) { return l.id === S.justAdded; })[0];
    var url = added ? S.minted[added.id] : null;

    // Tucked away until asked for: a small button, then the form. A just-made link stays visible until Done.
    if (!S.addOpen) {
      var openBtn = h('button', { class: 'btn small-btn', type: 'button', onclick: function () {
        S.addOpen = true;
        markEnter('add-form');
        renderInPlace();
        var el = document.getElementById('add-leader-name');
        if (el) el.focus();
      } }, 'Add a leader');
      return h('div', { class: 'add-closed' }, openBtn, added && url ? openingPanel(h('div', { class: 'panel' }, mintedPanel(added, url)), 'minted-' + added.id) : null);
    }

    var cancelBtn = h('button', { class: 'btn link', type: 'button', onclick: function () {
      S.addOpen = false;
      S.addName = '';
      S.addRole = 'leader';
      closePanel(cancelBtn, renderInPlace);
    } }, 'Cancel');
    form.querySelector('.add-row').appendChild(cancelBtn);
    return openingPanel(
      h(
        'div',
        { class: 'panel' },
        h('h3', {}, 'Add a leader'),
        h('p', { class: 'muted small' }, 'For someone who isn’t in ChMS yet. We’ll make them a personal link. Send it to them: they open it on their phone and follow the steps.'),
        form
      ),
      'add-form'
    );
  }

  function lastSeenWords(iso) {
    var t = iso ? Date.parse(iso) : NaN;
    if (isNaN(t)) return 'Hasn’t opened Holy Nudge yet';
    var hours = (Date.now() - t) / 3600000;
    if (hours < 1) return 'Opened Holy Nudge in the last hour';
    if (hours < 24) return 'Last opened ' + Math.floor(hours) + ' ' + plural(Math.floor(hours), 'hour', 'hours') + ' ago';
    var days = Math.floor(hours / 24);
    return 'Last opened ' + days + ' ' + plural(days, 'day', 'days') + ' ago';
  }

  function linkErrorWords(e) {
    var code = e instanceof ApiError ? e.code : '';
    if (code === 'owner_protected') return 'Only the owner can change the owner’s link.';
    if (code === 'forbidden') return 'Only staff can change links.';
    if (code === 'cannot_revoke_self') return 'You can’t turn off your own link here, but you can make yourself a new one.';
    if (code === 'rate_limited') return 'That’s a lot of link changes. Give it a few minutes and try again.';
    if (code === 'not_found') return 'We couldn’t find that leader. Try Refresh.';
    return 'That didn’t go through. Please try again in a moment.';
  }

  /* Re-render without jumping back to the top of the page. */
  function renderInPlace() {
    var y = window.scrollY;
    render();
    window.scrollTo(0, y);
  }

  /* Staff made themselves a new link: use it from now on so this device is not locked out. */
  function adoptOwnNewLink(url) {
    var m;
    try {
      m = new URL(url).pathname.match(/^\/l\/([^/]+)$/);
    } catch (_) {
      m = null;
    }
    if (!m || mock) return;
    token = decodeURIComponent(m[1]);
    pathToken = token;
    rememberToken(token);
    try {
      history.replaceState(null, '', '/l/' + encodeURIComponent(token));
    } catch (_) {
      /* ignore */
    }
  }

  function mintLink(l, btn, statusEl) {
    var msg = l.isYou
      ? 'This replaces your own link. This device switches to the new one; anywhere else you use Holy Nudge will need the new link.'
      : l.hasLink
        ? 'This replaces ' + l.name + '’s current link. Their old link stops working right away.'
        : 'Make a personal link for ' + l.name + '?';
    if (!window.confirm(msg)) return;
    btn.disabled = true;
    statusEl.className = 'status-line small';
    statusEl.textContent = 'Making a new link…';
    return api('/api/leader-link', { method: 'POST', body: { leaderId: l.id } })
      .then(function (res) {
        if (res.self) adoptOwnNewLink(res.url);
        if (!S.minted[l.id]) markEnter('minted-' + l.id);
        S.minted[l.id] = res.url;
        l.hasLink = true;
        renderInPlace();
      })
      .catch(function (e) {
        if (e instanceof ApiError && e.status === 401) {
          S.view = 'invalid';
          return render();
        }
        btn.disabled = false;
        statusEl.className = 'status-line small err';
        statusEl.textContent = linkErrorWords(e);
      });
  }

  function revokeLink(l, btn, statusEl) {
    if (!window.confirm('Turn off ' + l.name + '’s link? It stops working right away and their notifications stop. You can make them a new link any time.')) return;
    btn.disabled = true;
    statusEl.className = 'status-line small';
    statusEl.textContent = 'Turning it off…';
    return api('/api/leader-revoke', { method: 'POST', body: { leaderId: l.id } })
      .then(function () {
        delete S.minted[l.id];
        l.hasLink = false;
        l.notificationsOn = false;
        renderInPlace();
      })
      .catch(function (e) {
        if (e instanceof ApiError && e.status === 401) {
          S.view = 'invalid';
          return render();
        }
        btn.disabled = false;
        statusEl.className = 'status-line small err';
        statusEl.textContent = linkErrorWords(e);
      });
  }

  function mintedPanel(l, url) {
    var label = h('span', {}, 'Copy');
    return h(
      'div',
      { class: 'panel notice minted' },
      h('p', { class: 'small' }, l.isYou
        ? 'Here’s your new link. This device already uses it. It’s shown only this once.'
        : 'Here’s ' + firstName(l.name) + '’s new link. It’s shown only this once, so copy or email it now.'),
      h('p', { class: 'link-text' }, url),
      h(
        'div',
        { class: 'btns' },
        h('button', { class: 'btn small-btn', type: 'button', 'aria-label': 'Copy the new link for ' + l.name, onclick: function () {
          copyText(url).then(function (ok) {
            label.textContent = ok ? 'Copied' : 'Hold to copy';
            setTimeout(function () { label.textContent = 'Copy'; }, 2000);
          });
        } }, label),
        h('a', { class: 'btn small-btn primary', href: mailtoFor({ name: l.name, url: url }), 'aria-label': 'Email the new link to ' + l.name }, 'Email'),
        h('button', { class: 'btn small-btn link', type: 'button', onclick: function (ev) {
          delete S.minted[l.id];
          if (S.justAdded === l.id) S.justAdded = null;
          closePanel(ev.currentTarget, renderInPlace);
        } }, 'Done')
      )
    );
  }

  /* ---- a small confirm dialog (native <dialog>: focus trap, Escape and backdrop come from the browser) ----
     confirmDialog({ title, body, confirmLabel, cancelLabel, danger }) resolves true (confirmed) or false
     (cancelled, Escape, backdrop). The cancel button has the focus, and focus returns to what opened it.
     Without <dialog>.showModal it falls back to window.confirm with the same words. */

  var dialogCount = 0;

  function confirmDialog(o) {
    var canModal = typeof window.HTMLDialogElement === 'function' && typeof window.HTMLDialogElement.prototype.showModal === 'function';
    if (!canModal) return Promise.resolve(window.confirm(o.title + '\n\n' + o.body));
    return new Promise(function (resolve) {
      var opener = document.activeElement;
      var id = 'confirm-' + ++dialogCount;
      var confirmed = false;
      var cancelBtn = h('button', { class: 'btn small-btn', type: 'button' }, o.cancelLabel || 'Cancel');
      var okBtn = h('button', { class: 'btn small-btn ' + (o.danger ? 'danger' : 'primary'), type: 'button' }, o.confirmLabel || 'OK');
      var dlg = h(
        'dialog',
        { class: 'confirm', 'aria-labelledby': id + '-title', 'aria-describedby': id + '-body' },
        h(
          'div',
          { class: 'confirm-inner' },
          h('h2', { class: 'confirm-title', id: id + '-title' }, o.title),
          h('p', { class: 'confirm-body', id: id + '-body' }, o.body),
          h('div', { class: 'confirm-btns' }, cancelBtn, okBtn)
        )
      );
      // Closing fades the dialog and its backdrop out first (quicker than it came in); with Reduce Motion it is instant.
      var leaving = false;
      function leave() {
        if (leaving) return;
        leaving = true;
        if (reducedMotion()) return dlg.close();
        dlg.classList.add('leaving');
        setTimeout(function () { if (dlg.open) dlg.close(); }, MOTION.fast);
      }
      okBtn.addEventListener('click', function () {
        if (leaving) return;
        confirmed = true;
        leave();
      });
      cancelBtn.addEventListener('click', leave);
      // Escape: the same fade. (If the browser insists and closes at once, `close` below still tidies up.)
      dlg.addEventListener('cancel', function (ev) {
        ev.preventDefault();
        leave();
      });
      // The dialog itself has no padding, so a click whose target is the dialog is a click on the backdrop.
      dlg.addEventListener('click', function (ev) {
        if (ev.target === dlg) leave();
      });
      dlg.addEventListener('close', function () {
        if (dlg.parentNode) dlg.parentNode.removeChild(dlg);
        if (opener && opener.isConnected && typeof opener.focus === 'function') opener.focus();
        resolve(confirmed);
      });
      document.body.appendChild(dlg);
      dlg.showModal();
      cancelBtn.focus();
    });
  }

  /* ---- matching a leader to their Lead (ChMS) person (staff) ---- */

  function openMatch(l) {
    if (S.matchOpen !== l.id) markEnter('match-' + l.id);
    S.matchOpen = l.id;
    S.matchChoice = '';
    S.matchMore = false;
    S.matchQuery = null;
    delete S.matchNote[l.id];
    renderInPlace();
    // On a phone, keep the keyboard down so the suggestions stay in view; elsewhere start in the search box.
    var touch = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
    var el = document.getElementById((touch ? 'match-panel-' : 'match-search-') + l.id);
    if (el) el.focus();
  }

  function closeMatch() {
    var panel = S.matchOpen === null ? null : document.getElementById('match-panel-' + S.matchOpen);
    S.matchOpen = null;
    S.matchChoice = '';
    S.matchMore = false;
    S.matchQuery = null;
    closePanel(panel, renderInPlace);
  }

  function matchErrorWords(e) {
    var code = e instanceof ApiError ? e.code : '';
    if (code === 'person_taken') return 'Someone else is already matched to that person. Try Refresh.';
    if (code === 'unknown_person') return 'We couldn’t find that person in Lead any more. Try Refresh.';
    if (code === 'no_link') return 'Make them a link first, then match them.';
    if (code === 'invalid_person') return 'Choose who they are in Lead first.';
    if (code === 'owner_protected') return 'Only the owner can change the owner’s match.';
    if (code === 'forbidden') return 'Only staff can match leaders.';
    return linkErrorWords(e);
  }

  /* After a change, refresh quietly from the server without jumping back to the top. */
  function refreshInPlace() {
    var y = window.scrollY;
    return load(true).then(function () { window.scrollTo(0, y); });
  }

  function sendMatch(l, chmsId, personName, btn, statusEl) {
    btn.disabled = true;
    statusEl.className = 'status-line small';
    statusEl.textContent = chmsId === null ? 'Clearing…' : 'Matching…';
    api('/api/leader-match', { method: 'POST', body: { leaderId: l.id, chmsId: chmsId } })
      .then(function (res) {
        l.matched = !!res.matched;
        if (!l.matched) delete l.leadUrl;
        S.matchMore = false;
        if (chmsId !== null && Array.isArray(S.me.admin.leadPeople)) {
          S.me.admin.leadPeople = S.me.admin.leadPeople.filter(function (p) { return p.id !== chmsId; });
        }
        S.matchNote[l.id] = chmsId === null ? 'Match cleared. Their link still works.' : 'Matched to ' + personName + ' in Lead.';
        markEnter('note-' + l.id);
        var panel = document.getElementById('match-panel-' + l.id);
        S.matchOpen = null;
        S.matchChoice = '';
        S.matchQuery = null;
        closePanel(panel, function () {
          renderInPlace();
          refreshInPlace();
        });
      })
      .catch(function (e) {
        if (e instanceof ApiError && e.status === 401) {
          S.view = 'invalid';
          return render();
        }
        btn.disabled = false;
        statusEl.className = 'status-line small err';
        statusEl.textContent = matchErrorWords(e);
      });
  }

  /* The chooser: pick who this leader is in Lead, then confirm. Clear sits here too.
     Up to 3 suggestions by name (public/name-match.js) sit at the top; one clear front-runner is tagged
     "Likely match", but nothing is ever preselected. Below, everyone else, filtered as staff type. */
  function matchPanel(l) {
    var people = Array.isArray(S.me.admin.leadPeople) ? S.me.admin.leadPeople : [];
    var NM = window.NameMatch;
    var statusEl = h('p', { class: 'status-line small', role: 'status' });
    var panelProps = { class: 'match-panel', id: 'match-panel-' + l.id, tabindex: '-1' };
    var canChoose = people.length > 0 && !!NM;

    if (l.matched) {
      // Matched: the main thing to do is open their Lead profile. Choosing someone else sits behind a
      // disclosure (only when there is someone to choose), and Clear match / Close are quiet links.
      var clearBtn = h('button', { class: 'btn small-btn link warn', type: 'button' }, 'Clear match');
      clearBtn.addEventListener('click', function () {
        confirmDialog({
          title: 'Clear ' + l.name + '’s match?',
          body: 'Their link keeps working, but they won’t see any students until they are matched again.',
          confirmLabel: 'Clear match',
          cancelLabel: 'Keep match',
          danger: true,
        }).then(function (ok) {
          if (ok) sendMatch(l, null, '', clearBtn, statusEl);
        });
      });
      var more = null;
      if (canChoose) {
        var form = chooserForm(l, people, NM, statusEl, 'Change match', null);
        var moreSummary = h('summary', null, 'Match to someone else');
        var morePanel = h('div', { class: 'drawer-panel' }, form);
        more = h('details', { class: 'match-more', open: S.matchMore }, moreSummary, morePanel);
        drawer(moreSummary, morePanel, function (now) { S.matchMore = now; });
      }
      var openLead = l.leadUrl
        ? h('a', { class: 'btn primary open-lead', href: l.leadUrl, target: '_blank', rel: 'noopener noreferrer', 'aria-label': 'Open ' + l.name + ' in Lead' }, 'Open in Lead')
        : S.me.live === false
          ? h('p', { class: 'muted small' }, 'Lead profiles open once real data is connected.')
          : null;
      return h(
        'div',
        panelProps,
        h('div', { class: 'match-lines' }, h('p', { class: 'small' }, firstName(l.name) + ' is matched to their Lead profile.'), h('p', { class: 'muted small' }, 'They see the students assigned to them in Lead.')),
        openLead,
        more,
        h('div', { class: 'match-quiet' }, clearBtn, h('button', { class: 'btn small-btn link', type: 'button', onclick: closeMatch }, 'Close')),
        statusEl
      );
    }

    var cancelBtn = h('button', { class: 'btn small-btn link', type: 'button', onclick: closeMatch }, 'Cancel');
    var head = h('p', { class: 'small' }, 'Who is ' + l.name + ' in Lead? Once real data is connected, they’ll see the students assigned to that person.');

    if (!canChoose) {
      return h(
        'div',
        panelProps,
        head,
        h('p', { class: 'muted small' }, !NM ? 'The list of people didn’t load. Reload the page and try again.' : S.me.live === false ? 'Matching to Lead opens once real data is connected.' : 'Nobody in Lead is free to match right now. People show up here once they have a student assigned or manage a queue.'),
        h('div', { class: 'btns' }, cancelBtn),
        statusEl
      );
    }
    return h('div', panelProps, head, chooserForm(l, people, NM, statusEl, 'Match', cancelBtn));
  }

  /* The chooser form: suggestions, search, a list to pick from, and the save button (plus `extraBtn`, if any). */
  function chooserForm(l, people, NM, statusEl, saveLabel, extraBtn) {
    if (!people.some(function (p) { return p.id === S.matchChoice; })) S.matchChoice = '';

    var ranked = NM.rankPeople(l.name, people); // best first, ties by name
    var suggested = ranked.filter(function (p) { return p.score >= NM.SUGGEST_MIN; }).slice(0, 3);
    var others = ranked.filter(function (p) { return suggested.indexOf(p) === -1; }); // each person shows once

    if (S.matchQuery === null) {
      // Start on the leader's first name, unless that would open on an empty list: then show everyone.
      var first = String(l.name || '').trim().split(/\s+/)[0] || '';
      S.matchQuery = others.some(function (p) { return NM.matchQuery(first, p.name) > 0; }) ? first : '';
    }
    var radioName = 'lead-person-' + l.id;
    var saveBtn = h('button', { class: 'btn small-btn primary', type: 'submit' }, saveLabel);
    var chosenEl = h('p', { class: 'small chosen-line', 'aria-live': 'polite' });

    function showChoice() {
      var chosen = people.filter(function (p) { return p.id === S.matchChoice; })[0];
      saveBtn.disabled = !chosen;
      chosenEl.textContent = chosen ? 'Chosen: ' + chosen.name : '';
    }

    function personRow(p) {
      var radio = h('input', { type: 'radio', name: radioName, value: p.id, checked: S.matchChoice === p.id });
      radio.addEventListener('change', function () {
        if (!radio.checked) return;
        S.matchChoice = p.id;
        statusEl.className = 'status-line small';
        statusEl.textContent = '';
        showChoice();
      });
      return h(
        'label',
        { class: 'person-option' },
        radio,
        h('span', { class: 'person-name' }, p.name),
        p.likely ? h('span', { class: 'likely-tag' }, 'Likely match') : null
      );
    }

    var suggestBox = suggested.length
      ? h(
          'fieldset',
          { class: 'person-set' },
          h('legend', { class: 'field-label' }, 'Suggested'),
          h('div', { class: 'person-list' }, suggested.map(personRow))
        )
      : null;

    var searchId = 'match-search-' + l.id;
    var listId = 'match-results-' + l.id;
    var search = h('input', {
      class: 'text-input',
      id: searchId,
      name: 'lead-search',
      type: 'search',
      maxlength: '80',
      autocapitalize: 'words',
      autocomplete: 'off',
      autocorrect: 'off',
      spellcheck: 'false',
      enterkeyhint: 'search',
      'aria-controls': listId,
    });
    search.value = S.matchQuery;
    var countEl = h('p', { class: 'muted small', role: 'status' });
    var listEl = h('div', { class: 'person-list scroll', id: listId });

    // Typing refills only the list below, so the search box keeps focus and the caret.
    function fillResults() {
      var q = S.matchQuery;
      var hits = [];
      others.forEach(function (p) {
        var fit = NM.matchQuery(q, p.name);
        if (fit > 0) hits.push({ p: p, fit: fit });
      });
      hits.sort(function (a, b) { return b.fit - a.fit; }); // stable: equal fits keep the best-guess order
      while (listEl.firstChild) listEl.removeChild(listEl.firstChild);
      var typed = /\S/.test(q);
      if (hits.length) {
        countEl.textContent = typed
          ? hits.length + ' ' + plural(hits.length, 'match', 'matches')
          : (suggested.length ? 'Everyone else in Lead (' : 'Everyone in Lead (') + hits.length + ')';
        append(listEl, hits.map(function (x) { return personRow(x.p); }));
        return;
      }
      countEl.textContent = '';
      if (!typed) {
        append(listEl, h('p', { class: 'muted small empty-line' }, 'No one else in Lead right now.'));
        return;
      }
      var inSuggested = suggested.some(function (p) { return NM.matchQuery(q, p.name) > 0; });
      var clearSearch = h('button', { class: 'btn small-btn link', type: 'button', onclick: function () {
        search.value = '';
        S.matchQuery = '';
        fillResults();
        search.focus();
      } }, 'Clear search');
      append(
        listEl,
        h(
          'div',
          { class: 'empty-line' },
          h('p', { class: 'muted small' }, inSuggested ? 'No one else by that name in Lead. Clear the search to see everyone.' : 'No one by that name in Lead. Clear the search to see everyone.'),
          clearSearch
        )
      );
    }

    search.addEventListener('input', function () {
      S.matchQuery = search.value;
      fillResults();
    });
    search.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') ev.preventDefault(); // Enter here never confirms a match
    });

    var form = h(
      'form',
      { class: 'match-form', novalidate: true },
      suggestBox,
      h('label', { class: 'field-label', for: searchId }, 'Search people in Lead'),
      search,
      h(
        'fieldset',
        { class: 'person-set' },
        h('legend', { class: 'sr-only' }, suggested.length ? 'Everyone else in Lead' : 'People in Lead'),
        countEl,
        listEl
      ),
      chosenEl,
      h('div', { class: 'btns' }, saveBtn, extraBtn),
      statusEl
    );
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      var chosen = people.filter(function (p) { return p.id === S.matchChoice; })[0];
      if (!chosen) {
        statusEl.className = 'status-line small err';
        statusEl.textContent = 'Choose who they are in Lead first.';
        return;
      }
      if (!window.confirm('Match ' + l.name + ' to ' + chosen.name + ' in Lead? They’ll see the students assigned to ' + chosen.name + '.')) return;
      sendMatch(l, chosen.id, chosen.name, saveBtn, statusEl);
    });
    fillResults();
    showChoice();
    return form;
  }

  function leaderRow(l) {
    var statusEl = h('p', { class: 'status-line small', role: 'status' });
    if (S.matchNote[l.id]) {
      statusEl.className = 'status-line small ok' + (takeEnter('note-' + l.id) ? ' appear' : '');
      statusEl.textContent = S.matchNote[l.id];
    }
    var minted = l.id === S.justAdded ? null : S.minted[l.id]; // the just-added person's link shows under the add form
    var choosing = S.matchOpen === l.id && l.canManage && l.hasLink;
    // Link actions live in a small menu by the bell; the match icon after the name opens the Lead chooser.
    var actions = [];
    if (l.canManage) {
      actions.push({ label: l.hasLink ? 'New link' : 'Make a link', run: function (trigger) { return mintLink(l, trigger, statusEl); } });
      if (l.hasLink && !l.isYou) actions.push({ label: 'Turn off link', run: function (trigger) { return revokeLink(l, trigger, statusEl); } });
    }
    var seen = lastSeenWords(l.lastSeenAt) + (l.canManage ? '' : ' · Only the owner can change this link.');
    return h(
      'li',
      { class: 'card leader-card' },
      h(
        'div',
        { class: 'row person' },
        h('span', { class: 'name' }, l.name, l.isYou ? h('span', { class: 'you' }, ' (you)') : null, matchIcon(l)),
        h(
          'span',
          { class: 'person-end' },
          h('span', { class: 'bell' + (l.notificationsOn ? '' : ' off'), role: 'img', 'aria-label': l.notificationsOn ? 'Notifications on' : 'Notifications off', title: l.notificationsOn ? 'Notifications on' : 'Notifications off' }),
          actions.length ? moreMenu(l, actions) : null
        )
      ),
      l.isStaff || !l.hasLink
        ? h(
            'div',
            { class: 'meta' },
            l.isStaff ? h('span', { class: 'chip staff' }, 'Staff') : null,
            l.hasLink ? null : h('span', { class: 'chip' }, 'no working link')
          )
        : null,
      coordinatesLine(l),
      h('p', { class: 'muted small' }, seen),
      minted ? openingPanel(mintedPanel(l, minted), 'minted-' + l.id) : null,
      choosing ? openingPanel(matchPanel(l), 'match-' + l.id) : null,
      statusEl
    );
  }

  /* ---- the per-row link menu (staff): one open at a time; closes on outside tap, Escape, Tab and after a choice ---- */

  var closeOpenMenu = null;

  function moreMenu(l, actions) {
    var menuId = 'link-menu-' + l.id;
    var trigger = h(
      'button',
      { class: 'more-btn', type: 'button', 'aria-label': 'Link options for ' + l.name, 'aria-haspopup': 'menu', 'aria-expanded': 'false', 'aria-controls': menuId, 'data-leader': String(l.id) },
      h('span', { class: 'more-glyph', 'aria-hidden': 'true' })
    );
    var items = actions.map(function (a) {
      return h('button', { class: 'menu-item', type: 'button', role: 'menuitem', tabindex: '-1', onclick: function () { choose(a); } }, a.label);
    });
    var menu = h('div', { class: 'menu', id: menuId, role: 'menu', 'aria-label': 'Link options for ' + l.name, hidden: true }, items);
    var wrap = h('span', { class: 'more' }, trigger, menu);

    function onDocPointer(ev) {
      if (!wrap.contains(ev.target)) close(false);
    }
    function onKey(ev) {
      var i = items.indexOf(document.activeElement);
      if (ev.key === 'Escape') {
        ev.preventDefault();
        close(true);
      } else if (ev.key === 'Tab') {
        close(false);
      } else if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
        ev.preventDefault();
        var n = items.length;
        items[((i < 0 ? (ev.key === 'ArrowDown' ? -1 : 0) : i) + (ev.key === 'ArrowDown' ? 1 : -1) + n) % n].focus();
      } else if (ev.key === 'Home' || ev.key === 'End') {
        ev.preventDefault();
        items[ev.key === 'Home' ? 0 : items.length - 1].focus();
      }
    }
    function open() {
      if (closeOpenMenu) closeOpenMenu(false);
      menu.hidden = false;
      menu.classList.remove('up');
      trigger.setAttribute('aria-expanded', 'true');
      // Open upwards when there is no room below in the window but there is above; otherwise scroll it into view.
      var r = menu.getBoundingClientRect();
      var t = trigger.getBoundingClientRect();
      if (r.bottom > window.innerHeight - 8 && t.top - r.height - 12 > 0) menu.classList.add('up');
      else if (r.bottom > window.innerHeight - 8 && menu.scrollIntoView) menu.scrollIntoView({ block: 'nearest' });
      document.addEventListener('pointerdown', onDocPointer, true);
      wrap.addEventListener('keydown', onKey);
      closeOpenMenu = close;
      items[0].focus();
    }
    function close(refocus) {
      menu.hidden = true;
      trigger.setAttribute('aria-expanded', 'false');
      document.removeEventListener('pointerdown', onDocPointer, true);
      wrap.removeEventListener('keydown', onKey);
      if (closeOpenMenu === close) closeOpenMenu = null;
      if (refocus) trigger.focus();
    }
    function choose(a) {
      close(true);
      Promise.resolve(a.run(trigger)).then(function () { refocusMenuTrigger(l.id); });
    }
    trigger.addEventListener('click', function () {
      if (menu.hidden) open();
      else close(true);
    });
    trigger.addEventListener('keydown', function (ev) {
      if ((ev.key === 'ArrowDown' || ev.key === 'ArrowUp') && menu.hidden) {
        ev.preventDefault();
        open();
        if (ev.key === 'ArrowUp') items[items.length - 1].focus();
      }
    });
    return wrap;
  }

  /* After an action re-renders the list, put focus back on that row's menu button (if the row is still there). */
  function refocusMenuTrigger(id) {
    var t = document.querySelector('.more-btn[data-leader="' + id + '"]');
    if (t && document.activeElement !== t && (!document.activeElement || document.activeElement === document.body)) t.focus();
  }

  // Staff only (the leader list is): the queues this person coordinates, i.e. sees whole. Read-only, quiet text.
  function coordinatesLine(l) {
    var qs = Array.isArray(l.coordinates) ? l.coordinates : [];
    if (!qs.length) return null;
    return h('p', { class: 'muted small coordinates' }, 'Coordinates ' + listWords(qs));
  }

  function listWords(xs) {
    if (xs.length <= 2) return xs.join(' and ');
    return xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1];
  }

  // A small status icon after the name: matched (check in a circle) or not (dashed circle, question mark).
  // Staff who can manage the row get a button that opens the match chooser; everyone else sees the same look, not interactive.
  function matchIcon(l) {
    if (!l.hasLink || typeof l.matched !== 'boolean') return null;
    var ok = l.matched === true;
    var glyph = h('span', { class: 'match-glyph' });
    var joiner = document.createTextNode('\u2060'); // keeps the icon on the same line as the last word
    if (l.canManage) {
      var label = ok ? 'Matched to Lead. Change' : 'Not matched to Lead. Choose a person';
      return [joiner, h('button', { class: 'match-icon' + (ok ? '' : ' none'), type: 'button', 'aria-label': label, title: label, onclick: function () { openMatch(l); } }, glyph)];
    }
    var plain = ok ? 'Matched to Lead' : 'Not matched to Lead';
    return [joiner, h('span', { class: 'match-icon' + (ok ? '' : ' none'), role: 'img', 'aria-label': plain, title: plain }, glyph)];
  }

  /* ---------------------------------------------------------------- nudges on a break or paused (everyone) */

  /* The staff settings block from the server (nudges.settings), or null for everyone else. */
  function nudgeSettings() {
    var n = S.me && S.me.nudges;
    return n && n.settings ? n.settings : null;
  }

  /* What the last main render showed in Settings and the quiet line, so only a real change animates (a Refresh or a
     tab change that shows the same thing must not replay anything). */
  var shownNudges = { quiet: null, schedule: null, when: {} };

  function quietText() {
    var n = S.me.nudges;
    if (!n || !n.quiet) return '';
    return n.reason === 'break' && n.backOn
      ? 'Nudges are on break until ' + weekdayDate(n.backOn) + '. Your list is still here.'
      : 'Nudges are paused for now. Your list is still here.';
  }

  /* One calm line when no morning nudge goes out: not a warning, the list is still there. It arrives with the screen
     (screen-in); appearing later (staff just paused) it grows in like a drawer, and a new wording fades in. */
  function quietNote() {
    var text = quietText();
    var before = shownNudges.quiet;
    shownNudges.quiet = text;
    if (!text) return null;
    var p = h('p', { class: 'quiet-note' + (before && before !== text ? ' appear' : '') }, text);
    return h('div', { class: 'drawer-panel quiet-wrap' + (before === '' ? ' grow-in' : '') }, p);
  }

  /* ---------------------------------------------------------------- settings (staff): the switch and the breaks */

  /* What will happen, in plain words: one or two short sentences (each on its own line, so a date never breaks). */
  function scheduleWords(st) {
    if (st.paused) return ['Nudges are off until you turn them back on.'];
    if (st.nextNudgeDay && st.lastNudgeDay) {
      var last = st.lastNudgeDay === st.today ? 'Last nudge today.' : 'Last nudge ' + weekdayDate(st.lastNudgeDay) + '.';
      return [last, 'Next nudge ' + weekdayDate(st.nextNudgeDay) + '.'];
    }
    if (st.nextNudgeDay) return ['Nudges are on a break.', 'Next nudge ' + weekdayDate(st.nextNudgeDay) + '.'];
    return ['Nudges go out every morning.', 'No breaks planned.'];
  }

  function settingsErrorWords(e) {
    var code = e instanceof ApiError ? e.code : '';
    if (code === 'forbidden') return 'Only staff can change nudge settings.';
    if (code === 'rate_limited' || (e instanceof ApiError && e.status === 429)) return 'That’s a lot of changes. Give it a few minutes and try again.';
    if (code === 'not_found') return 'We couldn’t find that break any more. Try Refresh.';
    return 'That didn’t go through. Please check your connection and try again.';
  }

  /* A change the server accepted: it answers with the fresh nudges block, so nothing else needs to load. What is about
     to change on screen (the summary, a Now or Next chip that moves) fades out now, so the redraw that follows (after
     a panel has shrunk or the switch has slid) fades the new one in: a cross-fade, never a jump. */
  function takeNudges(res) {
    if (!res || !res.nudges) return;
    S.me.nudges = res.nudges;
    var st = nudgeSettings();
    if (!st) return;
    var sched = document.getElementById('nudge-schedule');
    if (sched && scheduleWords(st).join(' ') !== shownNudges.schedule) sched.classList.add('fade-away');
    var when = {};
    st.breaks.forEach(function (b) { when[b.id] = b.when; });
    Array.prototype.forEach.call(document.querySelectorAll('.brk-when'), function (chip) {
      var id = Number(String(chip.parentNode.id).replace('brk-row-', ''));
      if (when[id] !== shownNudges.when[id]) chip.classList.add('fade-away');
    });
  }

  function settingsView() {
    var st = nudgeSettings();
    return h(
      'div',
      {},
      h('div', { class: 'hello' }, h('h2', {}, 'Settings'), h('p', { class: 'muted' }, 'Choose when morning nudges go out. The app and everyone’s lists keep working.')),
      nudgesSection(st),
      breaksSection(st)
    );
  }

  function nudgesSection(st) {
    var on = !st.paused;
    var sw = h(
      'button',
      {
        class: 'switch',
        id: 'nudge-switch',
        type: 'button',
        role: 'switch',
        'aria-checked': on ? 'true' : 'false',
        'aria-labelledby': 'nudge-switch-label',
        'aria-describedby': 'nudge-schedule',
        disabled: S.swBusy,
        'aria-busy': S.swBusy ? 'true' : null,
      },
      h('span', { class: 'switch-thumb', 'aria-hidden': 'true' })
    );
    var note = h('p', { class: 'status-line small err set-note' + (takeEnter('sw-note') ? ' appear' : ''), role: 'status' }, S.swNote);
    // The plain summary fades in when what it says has changed (the switch, a saved break), never on a plain re-render.
    var lines = scheduleWords(st);
    var changed = shownNudges.schedule !== null && shownNudges.schedule !== lines.join(' ');
    shownNudges.schedule = lines.join(' ');
    sw.addEventListener('click', function () {
      if (S.swBusy) return;
      var turnOff = sw.getAttribute('aria-checked') === 'true';
      var go = function () { setPaused(turnOff, sw); };
      if (!turnOff) return go(); // turning them back on needs no confirming
      confirmDialog({
        title: 'Turn off all nudges?',
        body: 'Nobody gets a morning nudge until you turn them back on. The app and everyone’s lists keep working.',
        confirmLabel: 'Turn off',
        cancelLabel: 'Keep them on',
      }).then(function (ok) {
        if (ok) go();
      });
    });
    return h(
      'section',
      { class: 'set-group', 'aria-labelledby': 'set-nudges-title' },
      h('h3', { class: 'set-label', id: 'set-nudges-title' }, 'Nudges'),
      h(
        'div',
        { class: 'set-card' },
        h(
          'div',
          { class: 'set-row' },
          h('span', { class: 'set-row-text' }, h('span', { class: 'set-row-name', id: 'nudge-switch-label' }, 'All nudges'), h('span', { class: 'muted small' }, 'Every morning, for everyone')),
          sw
        ),
        h('p', { class: 'set-status' + (changed ? ' appear' : ''), id: 'nudge-schedule' }, lines.map(function (line) { return h('span', {}, line + ' '); }))
      ),
      note
    );
  }

  /* Flip the switch at once (it slides), then ask the server; a refusal puts it back and says why. */
  function setPaused(paused, sw) {
    S.swBusy = true;
    S.swNote = '';
    sw.setAttribute('aria-checked', paused ? 'false' : 'true');
    sw.setAttribute('aria-busy', 'true');
    var note = document.querySelector('.set-note');
    if (note) note.textContent = '';
    // The thumb is sliding now: redraw no sooner than it lands, so a quick answer never cuts it short.
    var slid = new Promise(function (resolve) { setTimeout(resolve, reducedMotion() ? 0 : MOTION.base); });
    var call = api('/api/nudges-pause', { method: 'POST', body: { paused: paused } })
      .then(function (res) {
        takeNudges(res);
        announce(paused ? 'All nudges are off.' : 'Nudges are back on.');
      })
      .catch(function (e) {
        if (e instanceof ApiError && e.status === 401) {
          S.swBusy = false;
          S.view = 'invalid';
          return render();
        }
        S.swNote = settingsErrorWords(e);
        markEnter('sw-note');
      });
    // After the answer, give what is fading out (takeNudges) its moment before the redraw fades the new in.
    var faded = call.then(function () {
      return new Promise(function (resolve) { setTimeout(resolve, reducedMotion() ? 0 : MOTION.fast); });
    });
    Promise.all([faded, slid]).then(function () {
      if (S.view !== 'main') return;
      S.swBusy = false;
      var finish = function () {
        renderInPlace();
        var again = document.getElementById('nudge-switch');
        if (again) again.focus({ preventScroll: true });
      };
      // The quiet line is going away (nudges back on): let it shrink shut first, like a closing drawer.
      var wrap = document.querySelector('.quiet-wrap');
      if (wrap && !quietText()) shrinkThen(wrap, finish);
      else finish();
    });
  }

  function breaksSection(st) {
    var open = S.brk.open;
    var rows = st.breaks.map(function (b) { return breakRow(b, st); });
    var list = rows.length
      ? h('ul', { class: 'brk-list' }, rows)
      : h('p', { class: 'muted small brk-empty' }, 'No breaks planned yet.');
    var add;
    if (open === 'new') {
      add = openingPanel(h('div', { class: 'panel brk-new' }, h('h3', {}, 'Add a break'), breakForm(null, st)), 'brk-new');
    } else {
      add = h('div', { class: 'add-closed' }, h('button', { class: 'btn small-btn', id: 'brk-add', type: 'button', onclick: function () { openBreak(null); } }, 'Add a break'));
    }
    return h(
      'section',
      { class: 'set-group', 'aria-labelledby': 'set-breaks-title' },
      h('h3', { class: 'set-label', id: 'set-breaks-title' }, 'Breaks'),
      h('p', { class: 'muted small set-sub' }, 'No nudges go out on these days, for anyone. Plan each one when you know the dates.'),
      list,
      add
    );
  }

  function breakRow(b, st) {
    var open = S.brk.open === b.id;
    // The Now or Next chip fades in where it has just moved to (an edit or a new break changed which one is next).
    var whenMoved = Object.prototype.hasOwnProperty.call(shownNudges.when, b.id) && shownNudges.when[b.id] !== b.when;
    shownNudges.when[b.id] = b.when;
    var panelId = 'brk-panel-' + b.id;
    var btn = h(
      'button',
      {
        class: 'brk-row',
        id: 'brk-row-' + b.id,
        type: 'button',
        'aria-expanded': open ? 'true' : 'false',
        'aria-controls': open ? panelId : null,
        onclick: function () {
          if (S.brk.open === b.id) closeBreak();
          else openBreak(b);
        },
      },
      h('span', { class: 'brk-main' }, h('span', { class: 'brk-name' }, b.name), h('span', { class: 'brk-dates' }, rangeWords(b.firstDay, b.lastDay, st.today))),
      b.when ? h('span', { class: 'chip accent brk-when' + (whenMoved ? ' appear' : '') }, b.when === 'now' ? 'Now' : 'Next') : null,
      h('span', { class: 'fu-chevron', 'aria-hidden': 'true' })
    );
    // A break just added grows in (the row has no padding of its own, so its height can start at 0).
    var grow = takeEnter('brk-row-' + b.id);
    return h('li', { class: 'brk-item' + (open ? ' open' : '') + (grow ? ' grow-in' : '') }, btn, open ? openingPanel(h('div', { id: panelId }, breakForm(b, st)), 'brk-' + b.id) : null);
  }

  /* Open a break's panel (or the empty one for a new break), with what it holds now. One panel at a time. */
  function openBreak(b) {
    if (S.brkBusy) return; // a save or delete is on its way: the panels stay put until it answers
    var key = b ? b.id : 'new';
    var other = S.brk.open !== null && S.brk.open !== key ? document.getElementById('brk-form') : null;
    if (other) {
      // Another panel is open: it shrinks shut first, then this one grows open (never two moving at once).
      S.brk = { open: null, name: '', first: '', last: '' };
      return closePanel(other, function () { openBreak(b); });
    }
    if (S.brk.open !== key) markEnter('brk-' + key);
    S.brk = b ? { open: b.id, name: b.name, first: b.firstDay, last: b.lastDay } : { open: 'new', name: '', first: '', last: '' };
    renderInPlace();
    var el = document.getElementById('brk-name');
    if (el) el.focus({ preventScroll: !b });
  }

  /* Shut the open panel, then put focus back on what opened it. */
  function closeBreak(focusId) {
    if (S.brkBusy) return; // as openBreak: a late answer must never shut a panel opened after it was sent
    var was = S.brk.open;
    var form = document.getElementById('brk-form');
    S.brk = { open: null, name: '', first: '', last: '' };
    closePanel(form, function () {
      renderInPlace();
      var back = document.getElementById(focusId || (was === 'new' ? 'brk-add' : 'brk-row-' + was));
      if (back) back.focus({ preventScroll: true });
    });
  }

  /* The same checks the server makes (src/api/settings.ts), so most mistakes are said at once. Returns a code or null. */
  function checkBreak(d, st, id) {
    var name = d.name.replace(/\s+/g, ' ').trim();
    if (!name) return { code: 'name_required' };
    if (Array.from(name).length > 40) return { code: 'name_too_long' };
    if (!dayParts(d.first) || !dayParts(d.last)) return { code: 'invalid_date' };
    if (d.first > d.last) return { code: 'dates_reversed' };
    if (daysBetween(d.first, d.last) + 1 > 366) return { code: 'break_too_long' };
    if (d.last < st.today) return { code: 'break_over' };
    var clash = st.breaks.filter(function (b) { return b.id !== id && b.firstDay <= d.last && d.first <= b.lastDay; })[0];
    if (clash) return { code: 'break_overlaps', clash: clash };
    return null;
  }

  function breakErrorWords(code, clash, st) {
    if (code === 'name_required') return 'Give the break a name first.';
    if (code === 'name_too_long') return 'That name is a bit long. Please keep it to 40 characters.';
    if (code === 'invalid_name') return 'That name has a character we can’t use. Please type it again.';
    if (code === 'invalid_date') return 'Choose the first and the last quiet day.';
    if (code === 'dates_reversed') return 'The last quiet day comes before the first one. Swap them around and try again.';
    if (code === 'break_too_long') return 'A break can be up to a year long. Try a shorter one.';
    if (code === 'break_over') return 'Those days have already passed. Choose days from today on.';
    if (code === 'too_many_breaks') return 'That’s plenty of breaks planned already. Delete one you don’t need, then add this one.';
    if (code === 'break_overlaps') {
      return clash
        ? 'That overlaps ' + clash.name + ' (' + rangeWords(clash.firstDay, clash.lastDay, st.today) + '). Choose days that don’t share a morning with it.'
        : 'That overlaps another break. Choose days that don’t share a morning with it.';
    }
    return null;
  }

  /* "No nudges Dec 14 to Jan 17 (35 mornings). Back Mon, Jan 18." while the days make sense; nothing otherwise. */
  function breakPreview(d, st) {
    if (!dayParts(d.first) || !dayParts(d.last) || d.first > d.last) return '';
    var n = daysBetween(d.first, d.last) + 1;
    return 'No nudges ' + rangeWords(d.first, d.last, st.today) + ' (' + n + ' ' + plural(n, 'morning', 'mornings') + '). Back ' + weekdayDate(addDaysIso(d.last, 1)) + '.';
  }

  function breakForm(b, st) {
    var id = b ? b.id : null;
    var d = S.brk;
    var statusEl = h('p', { class: 'status-line small', role: 'status' });
    var preview = h('p', { class: 'small brk-preview', 'aria-live': 'polite' }, breakPreview(d, st));
    var nameIn = h('input', { class: 'text-input', id: 'brk-name', name: 'break-name', type: 'text', maxlength: '40', autocomplete: 'off', autocapitalize: 'sentences', enterkeyhint: 'next', placeholder: 'Christmas break' });
    nameIn.value = d.name;
    var firstIn = h('input', { class: 'text-input', id: 'brk-first', name: 'break-first', type: 'date', 'aria-describedby': 'brk-help' });
    firstIn.value = d.first;
    var lastIn = h('input', { class: 'text-input', id: 'brk-last', name: 'break-last', type: 'date', 'aria-describedby': 'brk-help' });
    lastIn.value = d.last;
    function sync() {
      S.brk.name = nameIn.value;
      S.brk.first = firstIn.value;
      S.brk.last = lastIn.value;
      preview.textContent = breakPreview(S.brk, st);
    }
    [nameIn, firstIn, lastIn].forEach(function (el) {
      el.addEventListener('input', sync);
      el.addEventListener('change', sync);
    });
    // A first day picked with no last day yet: offer the same month on the last day's calendar.
    firstIn.addEventListener('change', function () {
      if (firstIn.value) lastIn.min = firstIn.value;
    });
    if (d.first) lastIn.min = d.first;

    function fail(msg) {
      statusEl.className = 'status-line small err';
      void statusEl.offsetWidth; // restart the fade when the same line changes again
      statusEl.className = 'status-line small err appear';
      statusEl.textContent = msg;
    }

    var saveBtn = h('button', { class: 'btn small-btn primary', type: 'submit' }, b ? 'Save' : 'Add break');
    var cancelBtn = h('button', { class: 'btn small-btn link', type: 'button', onclick: function () { closeBreak(); } }, 'Cancel');
    var deleteBtn = b ? h('button', { class: 'btn small-btn link warn brk-delete', type: 'button' }, 'Delete') : null;
    if (deleteBtn) {
      deleteBtn.addEventListener('click', function () {
        confirmDialog({
          title: 'Delete ' + b.name + '?',
          body: 'Nudges will go out as usual on those days.',
          confirmLabel: 'Delete break',
          cancelLabel: 'Keep it',
          danger: true,
        }).then(function (ok) {
          if (!ok) return;
          busy(true);
          statusEl.className = 'status-line small';
          statusEl.textContent = 'Deleting…';
          api('/api/break-delete', { method: 'POST', body: { id: b.id } })
            .then(function (res) {
              S.brkBusy = false;
              takeNudges(res);
              announce(b.name + ' deleted.');
              // The whole row (with its open panel) shrinks shut, then the list is redrawn without it.
              var row = document.getElementById('brk-row-' + b.id);
              S.brk = { open: null, name: '', first: '', last: '' };
              shrinkThen(row && row.closest('.brk-item'), function () {
                renderInPlace();
                var back = document.getElementById('brk-add');
                if (back) back.focus({ preventScroll: true });
              });
            })
            .catch(failed);
        });
      });
    }
    function busy(on) {
      S.brkBusy = on; // also holds every panel where it is (openBreak, closeBreak) until the answer is in
      saveBtn.disabled = on;
      cancelBtn.disabled = on;
      if (deleteBtn) deleteBtn.disabled = on;
    }
    function failed(e) {
      if (e instanceof ApiError && e.status === 401) {
        S.brkBusy = false;
        S.view = 'invalid';
        return render();
      }
      busy(false);
      var code = e instanceof ApiError ? e.code : '';
      var clash = code === 'break_overlaps' ? (checkBreak(S.brk, st, id) || {}).clash : null;
      fail(breakErrorWords(code, clash, st) || settingsErrorWords(e));
    }

    var form = h(
      'form',
      { class: 'brk-form', id: 'brk-form', novalidate: true },
      h('label', { class: 'field-label', for: 'brk-name' }, 'Name'),
      nameIn,
      h(
        'div',
        { class: 'brk-days' },
        h('div', { class: 'date-field' }, h('label', { class: 'field-label', for: 'brk-first' }, 'First quiet day'), firstIn),
        h('div', { class: 'date-field' }, h('label', { class: 'field-label', for: 'brk-last' }, 'Last quiet day'), lastIn)
      ),
      h('p', { class: 'muted small', id: 'brk-help' }, 'The first day is the first morning with no nudge. The last day is the last morning with no nudge. Nudges come back the morning after.'),
      preview,
      h('div', { class: 'brk-btns' }, saveBtn, cancelBtn, deleteBtn),
      statusEl
    );
    form.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        closeBreak();
      }
    });
    form.addEventListener('submit', function (ev) {
      ev.preventDefault();
      sync();
      var bad = checkBreak(S.brk, st, id);
      if (bad) return fail(breakErrorWords(bad.code, bad.clash, st));
      var body = { name: S.brk.name.replace(/\s+/g, ' ').trim(), firstDay: S.brk.first, lastDay: S.brk.last };
      if (b) body.id = b.id;
      busy(true);
      statusEl.className = 'status-line small';
      statusEl.textContent = 'Saving…';
      api(b ? '/api/break-edit' : '/api/break-add', { method: 'POST', body: body })
        .then(function (res) {
          S.brkBusy = false;
          takeNudges(res);
          announce(body.name + ' saved.');
          var saved = (nudgeSettings() ? nudgeSettings().breaks : []).filter(function (x) { return x.firstDay === body.firstDay && x.lastDay === body.lastDay; })[0];
          if (saved && !b) markEnter('brk-row-' + saved.id); // a new row grows in as the add panel shrinks away
          closeBreak(saved ? 'brk-row-' + saved.id : null);
        })
        .catch(failed);
    });
    return form;
  }

  function footer() {
    var kids = [];
    if (S.env.subscribed) {
      var statusEl = h('p', { class: 'status-line small', role: 'status' });
      kids.push(testButton(statusEl, 'small-btn'), statusEl);
    }
    kids.push(h('p', { class: 'muted small' }, 'Holy Nudge · a gentle push for Wildwood College'), wildwoodLogo());
    return h('div', { class: 'footer' }, kids);
  }

  /* ---------------------------------------------------------------- boot */

  function start() {
    if (mock) {
      token = 'mock-token';
      if (mock === 'prelaunch-off') S.skipped = true; // preview the "finish setting up" screen directly
    } else {
      pathToken = getPathToken();
      storedToken = store('get', TOKEN_KEY);
      token = pathToken || storedToken;
    }
    setUpServiceWorker();
    // iOS Safari shows :active (the pressed look) only on pages that listen for touches.
    document.addEventListener('touchstart', function () {}, { passive: true });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'visible' && S.me && S.view === 'main' && Date.now() - S.loadedAt > 60000) load(true);
    });
    if (!token) {
      S.view = 'notoken';
      return render();
    }
    load();
  }

  start();
})();
