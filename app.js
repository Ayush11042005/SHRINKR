(function () {
  'use strict';

  var SHORT_DOMAIN = window.location.host || 'localhost:8000';
  var BASE_URL = window.location.origin || 'http://localhost:8000';
  var VIEW_IDS = ['home', 'result', 'my-links', 'link-pulse', 'not-found'];

  var reducedMotion =
    window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var links = [];
  var currentResult = null;
  var currentSort = 'date';
  var currentSortDir = 'desc';
  var newestCode = null;
  var toastTimer = null;
  var linksPollTimer = null;

  var waveChart = null;
  var donutChart = null;
  var pulseRange = '7d';
  var pulseSelectedCode = '';
  var pulseTimer = null;
  var hasCountedPulseStats = false;

  // ---------- Frontend URL Validation (mirrors backend lib/validate.js) ----------
  function isPrivateHostClient(hostname) {
    var h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
    if (
      h === 'localhost' ||
      h.endsWith('.localhost') ||
      h.endsWith('.local') ||
      h.endsWith('.internal') ||
      h.endsWith('.lan') ||
      h === '::1' ||
      h === '::' ||
      h.startsWith('fc') ||
      h.startsWith('fd') ||
      h.startsWith('fe80')
    ) {
      return true;
    }
    var m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
    if (m) {
      var a = Number(m[1]);
      var b = Number(m[2]);
      if (a === 0 || a === 10 || a === 127) return true;
      if (a === 169 && b === 254) return true;
      if (a === 172 && b >= 16 && b <= 31) return true;
      if (a === 192 && b === 168) return true;
      if (a === 100 && b >= 64 && b <= 127) return true;
    }
    return false;
  }

  function isValidDomainClient(hostname) {
    var h = String(hostname || '').toLowerCase();
    if (!h || h.length > 253) return false;
    if (h.startsWith('.') || h.endsWith('.') || h.indexOf('..') !== -1) return false;
    var labels = h.split('.');
    if (labels.length < 2) return false;
    var tld = labels[labels.length - 1];
    if (!/^[a-z]{2,63}$/.test(tld)) return false;
    for (var i = 0; i < labels.length; i++) {
      var label = labels[i];
      if (!label || label.length > 63) return false;
      if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) return false;
    }
    return true;
  }

  function normalizeHost(host) {
    return String(host || '').toLowerCase().replace(/^www\./, '').split(':')[0];
  }

  function validateUrlClient(raw) {
    var trimmed = String(raw || '').trim();
    if (!trimmed) {
      return { ok: false, message: 'Enter a valid link, like https://example.com/page' };
    }
    if (/\s/.test(trimmed)) {
      return { ok: false, message: 'Links cannot contain spaces. Remove any spaces and try again.' };
    }

    var schemeMatch = trimmed.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):/);
    var candidate = trimmed;

    if (schemeMatch) {
      var scheme = schemeMatch[1].toLowerCase();
      if (scheme !== 'http' && scheme !== 'https') {
        return { ok: false, message: 'Only http:// and https:// links are supported.' };
      }
      if (!/^https?:\/\/[^/]/i.test(trimmed)) {
        return { ok: false, message: 'Enter a valid link, like https://example.com/page' };
      }
    } else {
      if (trimmed.indexOf('//') === 0) {
        return { ok: false, message: 'Enter a valid link, like https://example.com/page' };
      }
      candidate = 'https://' + trimmed;
    }

    var parsed;
    try {
      parsed = new URL(candidate);
    } catch (_) {
      return { ok: false, message: 'Enter a valid link, like https://example.com/page' };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, message: 'Only http:// and https:// links are supported.' };
    }

    var host = parsed.hostname.toLowerCase();
    if (isPrivateHostClient(host)) {
      return { ok: false, message: "Local and private network links can't be shortened." };
    }

    var targetNorm = normalizeHost(host);
    var ownNorms = ['shrinkr.link', normalizeHost(SHORT_DOMAIN), normalizeHost(window.location.host)];
    if (ownNorms.indexOf(targetNorm) !== -1) {
      return { ok: false, message: "You can't shorten a SHRINKR link." };
    }

    if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || !isValidDomainClient(host)) {
      return { ok: false, message: 'Enter a valid link, like https://example.com/page' };
    }

    return { ok: true, url: parsed.toString() };
  }

  // ---------- Helpers ----------
  function shortUrlFor(code) {
    return BASE_URL.replace(/\/+$/, '') + '/' + code;
  }

  function displayShortUrlFor(code) {
    return SHORT_DOMAIN + '/' + code;
  }

  function calcSaved(len) {
    var sLen = displayShortUrlFor('Ab3xK9').length;
    if (len <= sLen) return 0;
    return Math.max(1, Math.round(((len - sLen) / len) * 100));
  }

  function avgSavedPct(list) {
    if (!list.length) return 0;
    var sum = list.reduce(function (acc, item) {
      return acc + calcSaved((item.url || '').length);
    }, 0);
    return Math.round(sum / list.length);
  }

  function totalClicks(list) {
    return list.reduce(function (acc, item) {
      return acc + (item.clicks || 0);
    }, 0);
  }

  function formatDate(ts) {
    var d = new Date(ts);
    var dateStr = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
    var timeStr = d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: false });
    return dateStr + ' • ' + timeStr;
  }

  function formatRelativeTime(ts) {
    var diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 60) return 'Just now';
    var diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return diffMin + 'm ago';
    var diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return diffHr + 'h ago';
    var diffDay = Math.floor(diffHr / 24);
    if (diffDay < 30) return diffDay + 'd ago';
    return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
  }

  function hostMonogram(url) {
    try {
      var host = new URL(url).hostname.replace(/^www\./, '');
      return (host.charAt(0) || 'L').toUpperCase();
    } catch (_) {
      return 'L';
    }
  }

  function showToast(msg) {
    var toast = document.getElementById('toast');
    var text = document.getElementById('toast-text');
    if (!toast || !text) return;
    text.textContent = msg;
    toast.hidden = false;
    toast.style.animation = 'none';
    void toast.offsetWidth;
    toast.style.animation = '';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.hidden = true;
    }, 2200);
  }

  function copyToClipboard(text, btn) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(function () {});
    }
    showToast('Copied ' + text);
    if (!btn) return;
    var icon = btn.querySelector('.material-symbols-outlined');
    if (icon) {
      icon.textContent = 'check';
      btn.classList.add('text-success', 'border-success/40');
      setTimeout(function () {
        icon.textContent = 'content_copy';
        btn.classList.remove('text-success', 'border-success/40');
      }, 1600);
    }
  }

  // ---------- API Calls ----------
  async function loadConfig() {
    try {
      var res = await fetch('/api/config', { credentials: 'same-origin' });
      if (!res.ok) return;
      var data = await res.json();
      if (data.baseUrl) BASE_URL = data.baseUrl;
      if (data.shortDomain) SHORT_DOMAIN = data.shortDomain;
    } catch (_) {}
  }

  async function fetchLinks(showLoading) {
    var recentLoading = document.getElementById('recent-loading');
    var myErr = document.getElementById('mylinks-error');
    if (showLoading && recentLoading) recentLoading.hidden = false;
    if (myErr) myErr.hidden = true;

    try {
      var res = await fetch('/api/links', { credentials: 'same-origin', cache: 'no-store' });
      if (!res.ok) throw new Error('Unable to load your links right now.');
      var data = await res.json();
      links = Array.isArray(data.links) ? data.links : [];
      if (!currentResult && links.length > 0) currentResult = links[0];
      updateStats();
      renderRecentLinks();
      renderMyLinks();
    } catch (err) {
      if (myErr) {
        myErr.hidden = false;
        var txt = document.getElementById('mylinks-error-text');
        if (txt) txt.textContent = err.message || 'Unable to reach SHRINKR servers.';
      }
    } finally {
      if (recentLoading) recentLoading.hidden = true;
    }
  }

  // ---------- Stats & Tables ----------
  function updateStats() {
    var count = links.length;
    var clicks = totalClicks(links);
    var saved = avgSavedPct(links);

    var navBadge = document.getElementById('nav-links-badge');
    if (navBadge) navBadge.textContent = String(count);

    var homeLinks = document.getElementById('home-stat-links');
    var homeClicks = document.getElementById('home-stat-clicks');
    var homeSaved = document.getElementById('home-stat-saved');
    if (homeLinks) homeLinks.textContent = count.toLocaleString('en-US');
    if (homeClicks) homeClicks.textContent = clicks.toLocaleString('en-US');
    if (homeSaved) homeSaved.textContent = saved + '%';

    var myCount = document.getElementById('mylinks-count');
    var myClicks = document.getElementById('mylinks-clicks');
    var mySaved = document.getElementById('mylinks-saved');
    if (myCount) myCount.textContent = count.toLocaleString('en-US');
    if (myClicks) myClicks.textContent = clicks.toLocaleString('en-US');
    if (mySaved) mySaved.textContent = saved + '%';

    var heroShort = document.getElementById('hero-short-preview');
    var heroSaved = document.getElementById('hero-saved-preview');
    if (links.length > 0) {
      if (heroShort) heroShort.textContent = '/' + links[0].code;
      if (heroSaved) heroSaved.textContent = calcSaved(links[0].url.length) + '% smaller';
    } else {
      if (heroShort) heroShort.textContent = 'ready';
      if (heroSaved) heroSaved.textContent = 'real redirects';
    }
  }

  function createRowActions(item, showDelete) {
    var wrap = document.createElement('div');
    wrap.className = 'inline-flex items-center justify-end gap-xs sm:gap-sm';

    var fullShort = shortUrlFor(item.code);

    var copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.setAttribute('aria-label', 'Copy ' + fullShort);
    copyBtn.className = 'inline-flex items-center justify-center w-11 h-11 rounded bg-surface-muted border border-border text-text-secondary hover:text-text-primary hover:bg-surface-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary transition-colors duration-state-change';
    copyBtn.innerHTML = '<span class="material-symbols-outlined text-lg" aria-hidden="true">content_copy</span>';
    copyBtn.addEventListener('click', function () {
      copyToClipboard(fullShort, copyBtn);
    });

    var openLink = document.createElement('a');
    openLink.href = fullShort;
    openLink.target = '_blank';
    openLink.rel = 'noopener noreferrer';
    openLink.setAttribute('aria-label', 'Open short link ' + fullShort);
    openLink.className = 'inline-flex items-center justify-center w-11 h-11 rounded bg-surface-muted border border-border text-text-secondary hover:text-text-primary hover:bg-surface-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary transition-colors duration-state-change';
    openLink.innerHTML = '<span class="material-symbols-outlined text-lg" aria-hidden="true">open_in_new</span>';
    openLink.addEventListener('click', function () {
      setTimeout(function () { fetchLinks(false); }, 600);
    });

    wrap.appendChild(copyBtn);
    wrap.appendChild(openLink);

    if (showDelete) {
      var pulseBtn = document.createElement('button');
      pulseBtn.type = 'button';
      pulseBtn.setAttribute('aria-label', 'View analytics for /' + item.code);
      pulseBtn.title = 'View in Link Pulse';
      pulseBtn.className = 'inline-flex items-center justify-center w-11 h-11 rounded bg-surface-muted border border-border text-text-secondary hover:text-primary hover:border-primary/40 hover:bg-surface-elevated focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary transition-colors duration-state-change';
      pulseBtn.innerHTML = '<span class="material-symbols-outlined text-lg" aria-hidden="true">monitoring</span>';
      pulseBtn.addEventListener('click', function () {
        pulseSelectedCode = item.code;
        window.location.hash = '#link-pulse';
      });
      wrap.appendChild(pulseBtn);

      var delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.setAttribute('aria-label', 'Delete ' + fullShort);
      delBtn.className = 'inline-flex items-center justify-center w-11 h-11 rounded bg-surface-muted border border-border text-text-secondary hover:text-error hover:border-error/40 hover:bg-error-container/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-error transition-colors duration-state-change';
      delBtn.innerHTML = '<span class="material-symbols-outlined text-lg" aria-hidden="true">delete</span>';
      delBtn.addEventListener('click', async function () {
        delBtn.disabled = true;
        try {
          var res = await fetch('/api/links/' + encodeURIComponent(item.code), {
            method: 'DELETE',
            credentials: 'same-origin'
          });
          if (!res.ok) throw new Error('Delete failed');
          links = links.filter(function (l) { return l.code !== item.code; });
          updateStats();
          renderRecentLinks();
          renderMyLinks();
          showToast('Deleted /' + item.code);
        } catch (_) {
          delBtn.disabled = false;
          showToast('Could not delete link. Please try again.');
        }
      });
      wrap.appendChild(delBtn);
    }

    return wrap;
  }

  function renderRecentLinks() {
    var tbody = document.getElementById('recent-links-body');
    var wrap = document.getElementById('recent-table-wrap');
    var empty = document.getElementById('recent-empty');
    if (!tbody || !wrap || !empty) return;

    if (links.length === 0) {
      wrap.hidden = true;
      empty.hidden = false;
      return;
    }

    wrap.hidden = false;
    empty.hidden = true;
    tbody.innerHTML = '';

    var top = links.slice(0, 3);
    var maxClicks = Math.max.apply(null, top.map(function (l) { return l.clicks || 1; }).concat([1]));

    top.forEach(function (item) {
      var tr = document.createElement('tr');
      tr.className = 'hover:bg-surface-elevated transition-colors duration-state-change ease-state-change' +
        (item.code === newestCode ? ' row-new' : '');

      var pct = item.clicks > 0 ? Math.max(6, Math.round((item.clicks / maxClicks) * 100)) : 2;
      var tdShort = document.createElement('td');
      tdShort.className = 'px-md md:px-lg py-md whitespace-nowrap';
      tdShort.innerHTML =
        '<div class="inline-flex items-center gap-sm">' +
        '<span class="w-7 h-7 rounded-sm bg-surface-elevated border border-border flex items-center justify-center font-mono text-mono-sm text-text-primary"></span>' +
        '<span class="font-mono text-mono-md text-primary"></span>' +
        '</div>';
      tdShort.querySelector('span.w-7').textContent = hostMonogram(item.url);
      tdShort.querySelector('span.text-primary').textContent = '/' + item.code;

      var tdOrig = document.createElement('td');
      tdOrig.className = 'px-md md:px-lg py-md max-w-sm truncate text-text-secondary hidden md:table-cell';
      var origSpan = document.createElement('span');
      origSpan.className = 'font-mono text-mono-sm';
      origSpan.textContent = item.url;
      tdOrig.appendChild(origSpan);

      var tdClicks = document.createElement('td');
      tdClicks.className = 'px-md md:px-lg py-md text-right tabular-nums whitespace-nowrap';
      tdClicks.innerHTML =
        '<div class="inline-flex flex-col items-end gap-xs">' +
        '<span class="font-mono text-mono-md text-text-primary">' + (item.clicks || 0).toLocaleString('en-US') + '</span>' +
        '<span class="w-16 h-1 rounded-full bg-surface-muted overflow-hidden"><span class="block h-full bg-primary" style="width:' + pct + '%;"></span></span>' +
        '</div>';

      var tdActions = document.createElement('td');
      tdActions.className = 'px-md md:px-lg py-md text-right whitespace-nowrap';
      tdActions.appendChild(createRowActions(item, false));

      tr.appendChild(tdShort);
      tr.appendChild(tdOrig);
      tr.appendChild(tdClicks);
      tr.appendChild(tdActions);
      tbody.appendChild(tr);
    });
  }

  function renderMyLinks() {
    var tbody = document.getElementById('mylinks-body');
    var wrap = document.getElementById('mylinks-table-wrap');
    var empty = document.getElementById('mylinks-empty');
    var emptyTitle = document.getElementById('mylinks-empty-title');
    var emptyDesc = document.getElementById('mylinks-empty-desc');
    var searchEl = document.getElementById('mylinks-search');
    if (!tbody || !wrap || !empty) return;

    var q = searchEl ? searchEl.value.trim().toLowerCase() : '';
    var filtered = links.filter(function (item) {
      if (!q) return true;
      return (
        item.code.toLowerCase().indexOf(q) !== -1 ||
        displayShortUrlFor(item.code).toLowerCase().indexOf(q) !== -1 ||
        item.url.toLowerCase().indexOf(q) !== -1
      );
    });

    filtered.sort(function (a, b) {
      var dir = currentSortDir === 'asc' ? 1 : -1;
      if (currentSort === 'clicks') {
        var diffClicks = (a.clicks || 0) - (b.clicks || 0);
        if (diffClicks !== 0) return diffClicks * dir;
        return ((a.createdAt || 0) - (b.createdAt || 0)) * dir;
      }
      var diffDate = (a.createdAt || 0) - (b.createdAt || 0);
      if (diffDate !== 0) return diffDate * dir;
      return ((a.clicks || 0) - (b.clicks || 0)) * dir;
    });

    var countEl = document.getElementById('mylinks-count');
    if (countEl) countEl.textContent = String(filtered.length);

    if (filtered.length === 0) {
      wrap.hidden = true;
      empty.hidden = false;
      if (q) {
        if (emptyTitle) emptyTitle.textContent = 'No matching links';
        if (emptyDesc) emptyDesc.textContent = 'Try a different short code or destination URL.';
      } else {
        if (emptyTitle) emptyTitle.textContent = 'No links yet';
        if (emptyDesc) emptyDesc.textContent = 'Shorten your first URL to see it tracked here.';
      }
      return;
    }

    wrap.hidden = false;
    empty.hidden = true;
    tbody.innerHTML = '';

    var maxClicks = Math.max.apply(null, filtered.map(function (l) { return l.clicks || 1; }).concat([1]));

    filtered.forEach(function (item) {
      var tr = document.createElement('tr');
      tr.className = 'hover:bg-surface-elevated transition-colors duration-state-change ease-state-change';

      var pct = item.clicks > 0 ? Math.max(6, Math.round((item.clicks / maxClicks) * 100)) : 2;
      var tdShort = document.createElement('td');
      tdShort.className = 'px-md md:px-lg py-md whitespace-nowrap';
      tdShort.innerHTML =
        '<div class="inline-flex items-center gap-sm">' +
        '<span class="w-7 h-7 rounded-sm bg-surface-elevated border border-border flex items-center justify-center font-mono text-mono-sm text-text-primary shrink-0"></span>' +
        '<div class="flex flex-col">' +
        '<span class="font-mono text-mono-md text-primary"></span>' +
        '<span class="sm:hidden font-mono text-mono-sm text-text-secondary"></span>' +
        '</div>' +
        '</div>';
      tdShort.querySelector('span.w-7').textContent = hostMonogram(item.url);
      tdShort.querySelector('span.text-primary').textContent = '/' + item.code;
      tdShort.querySelector('span.sm\\:hidden').textContent = formatRelativeTime(item.createdAt);

      var tdOrig = document.createElement('td');
      tdOrig.className = 'px-md md:px-lg py-md max-w-xs truncate text-text-secondary hidden lg:table-cell';
      var origSpan = document.createElement('span');
      origSpan.className = 'font-mono text-mono-sm';
      origSpan.textContent = item.url;
      tdOrig.appendChild(origSpan);

      var tdDate = document.createElement('td');
      tdDate.className = 'px-md md:px-lg py-md text-text-secondary whitespace-nowrap hidden sm:table-cell';
      tdDate.innerHTML =
        '<div class="flex flex-col">' +
        '<span class="font-body text-body-sm text-text-primary">' + formatDate(item.createdAt) + '</span>' +
        '<span class="font-mono text-mono-sm text-text-secondary">' + formatRelativeTime(item.createdAt) + '</span>' +
        '</div>';

      var tdClicks = document.createElement('td');
      tdClicks.className = 'px-md md:px-lg py-md text-right tabular-nums whitespace-nowrap';
      tdClicks.innerHTML =
        '<div class="inline-flex flex-col items-end gap-xs">' +
        '<span class="font-mono text-mono-md text-text-primary">' + (item.clicks || 0).toLocaleString('en-US') + '</span>' +
        '<span class="w-16 h-1 rounded-full bg-surface-muted overflow-hidden"><span class="block h-full bg-primary" style="width:' + pct + '%;"></span></span>' +
        '</div>';

      var tdActions = document.createElement('td');
      tdActions.className = 'px-md md:px-lg py-md text-right whitespace-nowrap';
      tdActions.appendChild(createRowActions(item, true));

      tr.appendChild(tdShort);
      tr.appendChild(tdOrig);
      tr.appendChild(tdDate);
      tr.appendChild(tdClicks);
      tr.appendChild(tdActions);
      tbody.appendChild(tr);
    });
  }

  function renderResultView(item) {
    if (!item) item = links[0] || null;
    if (!item) return;
    currentResult = item;

    var fullShort = shortUrlFor(item.code);
    var displayShort = displayShortUrlFor(item.code);
    var sLen = displayShort.length;
    var pct = calcSaved(item.url.length);

    var pctEl = document.getElementById('result-reduction-pct');
    var deltaEl = document.getElementById('result-char-delta');
    var origEl = document.getElementById('result-original-url');
    var shortEl = document.getElementById('result-short-url');
    var openEl = document.getElementById('result-open-btn');
    var pill = document.getElementById('result-copied-pill');

    if (pctEl) pctEl.textContent = pct > 0 ? '-' + pct + '%' : '0%';
    if (deltaEl) deltaEl.textContent = item.url.length + ' chars \u2192 ' + sLen + ' chars';
    if (origEl) origEl.textContent = item.url;
    if (shortEl) shortEl.textContent = displayShort;
    if (openEl) openEl.href = fullShort;
    if (pill) pill.hidden = true;
  }

  // ---------- Link Pulse Wave & Donut Analytics ----------
  function animateStatValue(el, target) {
    if (!el) return;
    if (reducedMotion || hasCountedPulseStats) {
      el.textContent = (target || 0).toLocaleString('en-US');
      return;
    }
    var duration = 620;
    var start = performance.now();
    function step(now) {
      var p = Math.min(1, (now - start) / duration);
      var eased = 1 - Math.pow(1 - p, 3);
      el.textContent = Math.round(target * eased).toLocaleString('en-US');
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  function renderDeltaBadge(el, delta) {
    if (!el || !delta) return;
    el.textContent = delta.label || '0%';
    el.classList.remove(
      'text-success', 'border-success/40', 'bg-success-container',
      'text-error', 'border-error/40', 'bg-error-container',
      'text-text-secondary', 'border-border', 'bg-surface-muted'
    );
    if (delta.direction === 'up') {
      el.classList.add('text-success', 'border-success/40', 'bg-success-container');
    } else if (delta.direction === 'down') {
      el.classList.add('text-error', 'border-error/40', 'bg-error-container');
    } else {
      el.classList.add('text-text-secondary', 'border-border', 'bg-surface-muted');
    }
  }

  function renderWaveLegend(series) {
    var legend = document.getElementById('pulse-legend');
    if (!legend) return;
    legend.innerHTML = '';
    if (!series || series.length === 0) return;

    var palette = (window.LinkPulse && window.LinkPulse.WAVE_PALETTE) || [];
    series.forEach(function (item, idx) {
      var chip = document.createElement('span');
      chip.className = 'inline-flex items-center gap-xs px-sm py-1 rounded-sm bg-surface-muted border border-border font-mono text-mono-sm text-text-secondary';

      var dot = document.createElement('span');
      dot.className = 'w-2 h-2 rounded-full shrink-0';
      dot.style.backgroundColor = palette[idx % palette.length]
        ? palette[idx % palette.length].stroke
        : '#7FB2F0';

      var text = document.createElement('span');
      text.textContent = item.name + ' (' + item.total.toLocaleString('en-US') + ')';

      chip.appendChild(dot);
      chip.appendChild(text);
      legend.appendChild(chip);
    });
  }

  function renderDeviceLegend(devices) {
    var container = document.getElementById('pulse-device-legend');
    if (!container) return;
    var colors = (window.LinkPulse && window.LinkPulse.DEVICE_COLORS) || {
      Desktop: '#7FB2F0',
      Mobile: '#2DD4BF',
      Tablet: '#A78BFA'
    };

    var list = devices || [
      { name: 'Desktop', count: 0 },
      { name: 'Mobile', count: 0 },
      { name: 'Tablet', count: 0 }
    ];
    var total = list.reduce(function (sum, d) { return sum + (d.count || 0); }, 0);

    container.innerHTML = '';
    list.forEach(function (item) {
      var pct = total > 0 ? Math.round(((item.count || 0) / total) * 100) : 0;
      var color = colors[item.name] || '#7FB2F0';

      var row = document.createElement('div');
      row.className = 'flex flex-col gap-xs';

      var head = document.createElement('div');
      head.className = 'flex items-center justify-between gap-sm font-mono text-mono-sm';

      var left = document.createElement('span');
      left.className = 'inline-flex items-center gap-sm text-text-primary';
      left.innerHTML = '<span class="w-2.5 h-2.5 rounded-full shrink-0" style="background:' + color + ';"></span>';
      var nameText = document.createElement('span');
      nameText.textContent = item.name;
      left.appendChild(nameText);

      var right = document.createElement('span');
      right.className = 'text-text-secondary tabular-nums';
      right.textContent = (item.count || 0).toLocaleString('en-US') + ' (' + pct + '%)';

      head.appendChild(left);
      head.appendChild(right);

      var track = document.createElement('div');
      track.className = 'h-1.5 w-full rounded-full bg-surface-muted overflow-hidden';

      var fill = document.createElement('div');
      fill.className = 'h-full rounded-full transition-all duration-500';
      fill.style.backgroundColor = color;
      fill.style.width = (item.count > 0 ? Math.max(4, pct) : 0) + '%';

      track.appendChild(fill);
      row.appendChild(head);
      row.appendChild(track);
      container.appendChild(row);
    });
  }

  function syncLinkSelectAndChip(availableLinks, selectedCode) {
    var select = document.getElementById('pulse-link-select');
    var chipWrap = document.getElementById('pulse-filter-chip-wrap');
    var chipLabel = document.getElementById('pulse-filter-chip-label');

    if (select) {
      var existing = Array.prototype.map.call(select.options, function (o) { return o.value; });
      var nextValues = [''].concat((availableLinks || []).map(function (l) { return l.code; }));
      var changed = existing.length !== nextValues.length || existing.some(function (v, i) { return v !== nextValues[i]; });

      if (changed) {
        select.innerHTML = '<option value="">All links</option>';
        (availableLinks || []).forEach(function (l) {
          var opt = document.createElement('option');
          opt.value = l.code;
          opt.textContent = '/' + l.code + ' (' + l.clicks + ')';
          select.appendChild(opt);
        });
      }
      select.value = selectedCode || '';
    }

    if (chipWrap && chipLabel) {
      if (selectedCode) {
        chipLabel.textContent = '/' + selectedCode;
        chipWrap.hidden = false;
      } else {
        chipWrap.hidden = true;
      }
    }
  }

  async function refreshLinkPulse() {
    try {
      var url = '/api/analytics?range=' + encodeURIComponent(pulseRange);
      if (pulseSelectedCode) {
        url += '&code=' + encodeURIComponent(pulseSelectedCode);
      }

      var res = await fetch(url, {
        credentials: 'same-origin',
        cache: 'no-store'
      });
      if (!res.ok) throw new Error('Analytics fetch failed');
      var data = await res.json();

      var syncEl = document.getElementById('pulse-sync-status');
      var updatedEl = document.getElementById('pulse-updated-at');
      var emptyOverlay = document.getElementById('pulse-empty-state');

      if (syncEl) {
        syncEl.textContent = 'Live';
        syncEl.classList.remove('text-error');
        syncEl.classList.add('text-success');
      }
      if (updatedEl) {
        updatedEl.textContent = 'Updated ' + new Date(data.updatedAt || Date.now()).toLocaleTimeString('en-US', { hour12: false });
      }

      syncLinkSelectAndChip(data.availableLinks, data.selectedCode);

      // Stats cards (count up on first load only)
      var stats = data.stats || {
        linksCreated: { value: 0, delta: { label: '0%', direction: 'flat' } },
        humanClicks: { value: 0, delta: { label: '0%', direction: 'flat' } },
        totalClicks: { value: 0, delta: { label: '0%', direction: 'flat' } }
      };

      animateStatValue(document.getElementById('pulse-stat-links'), stats.linksCreated.value);
      animateStatValue(document.getElementById('pulse-stat-human'), stats.humanClicks.value);
      animateStatValue(document.getElementById('pulse-stat-total'), stats.totalClicks.value);
      hasCountedPulseStats = true;

      renderDeltaBadge(document.getElementById('pulse-delta-links'), stats.linksCreated.delta);
      renderDeltaBadge(document.getElementById('pulse-delta-human'), stats.humanClicks.delta);
      renderDeltaBadge(document.getElementById('pulse-delta-total'), stats.totalClicks.delta);

      var hasClicks = (stats.totalClicks.value || 0) > 0;
      if (emptyOverlay) emptyOverlay.hidden = hasClicks;

      renderWaveLegend(data.locationSeries);
      renderDeviceLegend(data.devices);

      if (!waveChart && window.LinkPulse) {
        var stage = document.getElementById('pulse-wave-stage');
        var tooltip = document.getElementById('pulse-tooltip');
        if (stage) waveChart = window.LinkPulse.createWaveChart(stage, tooltip);
      }
      if (waveChart) {
        waveChart.setActive(true);
        waveChart.update(data);
      }

      if (!donutChart && window.LinkPulse) {
        var donutCanvas = document.getElementById('pulse-donut-canvas');
        if (donutCanvas) donutChart = window.LinkPulse.createDonutChart(donutCanvas);
      }
      if (donutChart) {
        donutChart.update(data.devices);
      }
    } catch (_) {
      var syncElErr = document.getElementById('pulse-sync-status');
      if (syncElErr) {
        syncElErr.textContent = 'Offline';
        syncElErr.classList.remove('text-success');
        syncElErr.classList.add('text-error');
      }
    }
  }

  function startPulsePolling() {
    stopPulsePolling();
    refreshLinkPulse();
    pulseTimer = setInterval(refreshLinkPulse, 5000);
  }

  function stopPulsePolling() {
    if (pulseTimer) {
      clearInterval(pulseTimer);
      pulseTimer = null;
    }
    if (waveChart) waveChart.setActive(false);
  }

  var pulseSelect = document.getElementById('pulse-link-select');
  if (pulseSelect) {
    pulseSelect.addEventListener('change', function () {
      pulseSelectedCode = pulseSelect.value || '';
      refreshLinkPulse();
    });
  }

  var pulseChipClear = document.getElementById('pulse-filter-chip-clear');
  if (pulseChipClear) {
    pulseChipClear.addEventListener('click', function () {
      pulseSelectedCode = '';
      if (pulseSelect) pulseSelect.value = '';
      refreshLinkPulse();
    });
  }

  document.querySelectorAll('.pulse-range-btn').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var range = btn.getAttribute('data-pulse-range');
      if (!range) return;
      pulseRange = range;
      document.querySelectorAll('.pulse-range-btn').forEach(function (b) {
        var active = b === btn;
        b.setAttribute('aria-pressed', String(active));
        b.classList.toggle('bg-surface-elevated', active);
        b.classList.toggle('border', active);
        b.classList.toggle('border-primary/50', active);
        b.classList.toggle('text-text-primary', active);
        b.classList.toggle('text-text-secondary', !active);
      });
      refreshLinkPulse();
    });
  });

  // ---------- Router ----------
  function updateNavHighlight(activeRoute) {
    document.querySelectorAll('header .nav-link').forEach(function (link) {
      var target = link.getAttribute('data-nav');
      var isActive = target === activeRoute || (activeRoute === 'result' && target === 'home');
      if (isActive) {
        link.setAttribute('aria-current', 'page');
        link.classList.add('bg-surface', 'border-border', 'text-text-primary');
        link.classList.remove('border-transparent', 'text-text-secondary', 'hover:bg-surface/60');
      } else {
        link.removeAttribute('aria-current');
        link.classList.remove('bg-surface', 'border-border', 'text-text-primary');
        link.classList.add('border-transparent', 'text-text-secondary', 'hover:bg-surface/60');
      }
    });
  }

  function startLinksPolling() {
    stopLinksPolling();
    linksPollTimer = setInterval(function () {
      if (!document.hidden) fetchLinks(false);
    }, 5000);
  }

  function stopLinksPolling() {
    if (linksPollTimer) {
      clearInterval(linksPollTimer);
      linksPollTimer = null;
    }
  }

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) {
      fetchLinks(false);
    }
  });

  function showRoute(rawHash) {
    var clean = (rawHash || '#home').replace(/^#\/?/, '').trim();
    var parts = clean.split('/');
    var route = parts[0] || 'home';

    if (route === 'not-found') {
      var missingAttr = document.body.getAttribute('data-missing-code');
      var codeEl = document.getElementById('not-found-code');
      if (codeEl) codeEl.textContent = '/' + (parts[1] || missingAttr || 'unknown');
    }

    if (VIEW_IDS.indexOf(route) === -1) {
      var codeElOther = document.getElementById('not-found-code');
      if (codeElOther) codeElOther.textContent = '/' + route;
      route = 'not-found';
    }

    VIEW_IDS.forEach(function (id) {
      var panel = document.getElementById('view-' + id);
      if (!panel) return;
      if (id === route) {
        panel.hidden = false;
        panel.classList.remove('is-active');
        void panel.offsetWidth;
        panel.classList.add('is-active');
      } else {
        panel.hidden = true;
        panel.classList.remove('is-active');
      }
    });

    updateNavHighlight(route);

    if (route === 'link-pulse') {
      startPulsePolling();
    } else {
      stopPulsePolling();
    }

    if (route === 'my-links' || route === 'home') {
      fetchLinks(false);
      startLinksPolling();
    } else {
      stopLinksPolling();
    }

    if (route === 'my-links') renderMyLinks();
    if (route === 'result') renderResultView(currentResult);

    window.scrollTo({ top: 0, behavior: reducedMotion ? 'auto' : 'smooth' });
  }

  window.addEventListener('hashchange', function () {
    showRoute(window.location.hash);
  });

  // ---------- Home Form & Fixed Invalid URL Handling ----------
  var form = document.getElementById('home-shrink-form');
  var input = document.getElementById('home-url-input');
  var errorEl = document.getElementById('home-url-error');
  var errorTextEl = document.getElementById('home-url-error-text');
  var telemetryEl = document.getElementById('home-telemetry');
  var barEl = document.getElementById('home-compression-bar');
  var submitBtn = document.getElementById('home-shrink-btn');
  var spinner = document.getElementById('home-shrink-spinner');
  var btnLabel = document.getElementById('home-shrink-label');

  function setInputError(message) {
    if (errorTextEl) errorTextEl.textContent = message;
    if (errorEl) errorEl.hidden = false;
    if (input) {
      input.classList.add('input-invalid');
      input.setAttribute('aria-invalid', 'true');
    }
    if (form) {
      form.classList.remove('reveal-up', 'reveal-delay-1');
      form.classList.add('form-has-error');
      form.classList.remove('shake-error');
      void form.offsetWidth;
      form.classList.add('shake-error');
    }
  }

  function clearInputError() {
    if (errorEl) errorEl.hidden = true;
    if (input) {
      input.classList.remove('input-invalid');
      input.removeAttribute('aria-invalid');
    }
    if (form) form.classList.remove('form-has-error');
  }

  function updateTelemetry(raw) {
    var trimmed = String(raw || '').trim();
    if (!trimmed) {
      if (telemetryEl) telemetryEl.textContent = 'Paste a link to estimate savings';
      if (barEl) barEl.style.width = '18%';
      return;
    }
    var len = trimmed.length;
    var sLen = displayShortUrlFor('Ab3xK9').length;
    var pct = calcSaved(len);
    if (telemetryEl) {
      telemetryEl.textContent = len + ' chars \u2192 ' + sLen + ' chars (-' + pct + '%)';
    }
    if (barEl) {
      barEl.style.width = Math.max(12, Math.min(96, pct || 14)) + '%';
    }
  }

  if (input) {
    input.addEventListener('input', function () {
      clearInputError();
      updateTelemetry(input.value);
    });
  }

  document.querySelectorAll('[data-sample-url]').forEach(function (chip) {
    chip.addEventListener('click', function () {
      var sample = chip.getAttribute('data-sample-url') || '';
      if (!input) return;
      input.value = sample;
      clearInputError();
      updateTelemetry(sample);
      input.focus();
    });
  });

  if (form && input) {
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var rawVal = input.value;

      // Client-side validation — NEVER clear the input on error
      var check = validateUrlClient(rawVal);
      if (!check.ok) {
        setInputError(check.message);
        input.focus();
        return;
      }

      clearInputError();
      form.classList.add('is-compressing');
      if (submitBtn) submitBtn.disabled = true;
      if (spinner) spinner.hidden = false;
      if (btnLabel) btnLabel.textContent = 'Shrinking...';

      try {
        var res = await fetch('/api/links', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: rawVal.trim() })
        });
        var data = await res.json().catch(function () { return {}; });

        if (!res.ok) {
          // Distinguish real validation errors (400) from missing/unreachable backend (404/5xx)
          var fallbackMsg =
            res.status === 404
              ? 'Backend API (/api/links) is not reachable on this host. Run the Node.js server (npm start).'
              : res.status >= 500
              ? 'Server error while shortening this link. Please try again.'
              : 'Enter a valid link, like https://example.com/page';
          setInputError(data.error || fallbackMsg);
          input.focus();
          return;
        }

        var created = data.link;
        newestCode = created.code;
        links.unshift(created);
        currentResult = created;
        updateStats();
        renderRecentLinks();
        renderMyLinks();
        renderResultView(created);

        // Only clear input after successful creation
        input.value = '';
        updateTelemetry('');
        window.location.hash = '#result';
      } catch (_) {
        setInputError('Unable to reach SHRINKR servers. Please try again.');
        input.focus();
      } finally {
        form.classList.remove('is-compressing');
        if (submitBtn) submitBtn.disabled = false;
        if (spinner) spinner.hidden = true;
        if (btnLabel) btnLabel.textContent = 'Shrink it';
      }
    });
  }

  // ---------- Result Copy Button ----------
  var resultCopyBtn = document.getElementById('result-copy-btn');
  if (resultCopyBtn) {
    resultCopyBtn.addEventListener('click', function () {
      if (!currentResult) return;
      var fullShort = shortUrlFor(currentResult.code);
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(fullShort).catch(function () {});
      }
      var icon = resultCopyBtn.querySelector('.material-symbols-outlined');
      var label = resultCopyBtn.querySelector('span.font-label');
      var pill = document.getElementById('result-copied-pill');
      if (icon) icon.textContent = 'check';
      if (label) label.textContent = 'Copied!';
      if (pill) pill.hidden = false;
      showToast('Copied ' + fullShort);

      setTimeout(function () {
        if (icon) icon.textContent = 'content_copy';
        if (label) label.textContent = 'Copy short link';
      }, 1800);
    });
  }

  var resultOpenBtn = document.getElementById('result-open-btn');
  if (resultOpenBtn) {
    resultOpenBtn.addEventListener('click', function () {
      setTimeout(function () { fetchLinks(false); }, 600);
    });
  }

  // ---------- My Links Controls ----------
  var searchInput = document.getElementById('mylinks-search');
  var dateBtn = document.getElementById('sort-date-btn');
  var clicksBtn = document.getElementById('sort-clicks-btn');
  var dateDirIcon = document.getElementById('sort-date-dir');
  var clicksDirIcon = document.getElementById('sort-clicks-dir');
  var thSortDate = document.getElementById('th-sort-date');
  var thSortClicks = document.getElementById('th-sort-clicks');
  var thDateIcon = document.getElementById('th-sort-date-icon');
  var thClicksIcon = document.getElementById('th-sort-clicks-icon');
  var myRetryBtn = document.getElementById('mylinks-retry-btn');

  function updateSortUI() {
    var arrow = currentSortDir === 'asc' ? 'arrow_upward' : 'arrow_downward';
    var isDate = currentSort === 'date';

    if (dateBtn && clicksBtn) {
      dateBtn.setAttribute('aria-pressed', String(isDate));
      dateBtn.classList.toggle('bg-surface-elevated', isDate);
      dateBtn.classList.toggle('border-primary/50', isDate);
      dateBtn.classList.toggle('text-text-primary', isDate);
      dateBtn.classList.toggle('bg-surface', !isDate);
      dateBtn.classList.toggle('border-border', !isDate);
      dateBtn.classList.toggle('text-text-secondary', !isDate);
      var dIcon = dateBtn.querySelector('.material-symbols-outlined');
      if (dIcon) dIcon.classList.toggle('text-primary', isDate);

      clicksBtn.setAttribute('aria-pressed', String(!isDate));
      clicksBtn.classList.toggle('bg-surface-elevated', !isDate);
      clicksBtn.classList.toggle('border-primary/50', !isDate);
      clicksBtn.classList.toggle('text-text-primary', !isDate);
      clicksBtn.classList.toggle('bg-surface', isDate);
      clicksBtn.classList.toggle('border-border', isDate);
      clicksBtn.classList.toggle('text-text-secondary', isDate);
      var cIcon = clicksBtn.querySelector('.material-symbols-outlined');
      if (cIcon) cIcon.classList.toggle('text-primary', !isDate);
    }

    if (dateDirIcon) {
      dateDirIcon.textContent = arrow;
      dateDirIcon.classList.toggle('hidden', !isDate);
    }
    if (clicksDirIcon) {
      clicksDirIcon.textContent = arrow;
      clicksDirIcon.classList.toggle('hidden', isDate);
    }
    if (thSortDate && thDateIcon) {
      thSortDate.classList.toggle('text-text-primary', isDate);
      thDateIcon.textContent = arrow;
      thDateIcon.classList.toggle('hidden', !isDate);
    }
    if (thSortClicks && thClicksIcon) {
      thSortClicks.classList.toggle('text-text-primary', !isDate);
      thClicksIcon.textContent = arrow;
      thClicksIcon.classList.toggle('hidden', isDate);
    }
  }

  function toggleSort(column) {
    if (currentSort === column) {
      currentSortDir = currentSortDir === 'desc' ? 'asc' : 'desc';
    } else {
      currentSort = column;
      currentSortDir = 'desc';
    }
    updateSortUI();
    renderMyLinks();
  }

  if (dateBtn) dateBtn.addEventListener('click', function () { toggleSort('date'); });
  if (clicksBtn) clicksBtn.addEventListener('click', function () { toggleSort('clicks'); });
  if (thSortDate) thSortDate.addEventListener('click', function () { toggleSort('date'); });
  if (thSortClicks) thSortClicks.addEventListener('click', function () { toggleSort('clicks'); });
  updateSortUI();

  if (searchInput) searchInput.addEventListener('input', renderMyLinks);
  if (myRetryBtn) myRetryBtn.addEventListener('click', function () { fetchLinks(true); });

  // ---------- Dynamic Home Animations ----------
  var twEl = document.getElementById('hero-typewriter-text');
  if (twEl && !reducedMotion) {
    var phrases = ['Paste any URL', 'Shrink it in one click', 'Track every visit'];
    var pIdx = 0;
    var cIdx = phrases[0].length;
    var deleting = true;

    function tickTypewriter() {
      var current = phrases[pIdx];
      if (deleting) {
        cIdx = Math.max(0, cIdx - 1);
        twEl.textContent = current.slice(0, cIdx);
        if (cIdx === 0) {
          deleting = false;
          pIdx = (pIdx + 1) % phrases.length;
          setTimeout(tickTypewriter, 260);
        } else {
          setTimeout(tickTypewriter, 34);
        }
      } else {
        cIdx = Math.min(current.length, cIdx + 1);
        twEl.textContent = current.slice(0, cIdx);
        if (cIdx === current.length) {
          deleting = true;
          setTimeout(tickTypewriter, 1500);
        } else {
          setTimeout(tickTypewriter, 52);
        }
      }
    }
    setTimeout(tickTypewriter, 1500);
  }

  var homePanel = document.getElementById('view-home');
  if (homePanel && !reducedMotion) {
    homePanel.addEventListener('mousemove', function (e) {
      var rect = homePanel.getBoundingClientRect();
      var px = ((e.clientX - rect.left) / rect.width) * 100;
      var py = ((e.clientY - rect.top) / rect.height) * 100;
      homePanel.style.setProperty('--spot-x', px.toFixed(1) + '%');
      homePanel.style.setProperty('--spot-y', py.toFixed(1) + '%');
    });
  }

  var stage = document.querySelector('.hero-3d-stage');
  var frame = document.getElementById('hero-3d-frame');
  if (stage && frame && !reducedMotion) {
    stage.addEventListener('mousemove', function (e) {
      var rect = stage.getBoundingClientRect();
      var nx = (e.clientX - rect.left) / rect.width;
      var ny = (e.clientY - rect.top) / rect.height;
      var x = (nx - 0.5) * 2;
      var y = (ny - 0.5) * 2;
      frame.style.animation = 'none';
      frame.style.transform =
        'rotateX(' + (-y * 9).toFixed(2) + 'deg) rotateY(' + (x * 11).toFixed(2) + 'deg) translateZ(10px)';
      frame.style.setProperty('--glare-x', (nx * 100).toFixed(1) + '%');
      frame.style.setProperty('--glare-y', (ny * 100).toFixed(1) + '%');
    });
    stage.addEventListener('mouseleave', function () {
      frame.style.animation = '';
      frame.style.transform = '';
    });
  }

  var canvas = document.getElementById('hero-particles');
  if (canvas && !reducedMotion) {
    var ctx = canvas.getContext('2d');
    var particles = [];
    var dpr = Math.min(window.devicePixelRatio || 1, 2);

    function resizeCanvas() {
      var rect = canvas.parentElement.getBoundingClientRect();
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    function initParticles() {
      var rect = canvas.parentElement.getBoundingClientRect();
      particles = [];
      var count = Math.min(40, Math.max(16, Math.floor(rect.width / 32)));
      for (var i = 0; i < count; i++) {
        particles.push({
          x: Math.random() * rect.width,
          y: Math.random() * rect.height,
          r: 1 + Math.random() * 1.8,
          vx: 0.12 + Math.random() * 0.28,
          vy: (Math.random() - 0.5) * 0.18,
          alpha: 0.14 + Math.random() * 0.34
        });
      }
    }

    function drawParticles() {
      var rect = canvas.parentElement.getBoundingClientRect();
      ctx.clearRect(0, 0, rect.width, rect.height);
      for (var i = 0; i < particles.length; i++) {
        var p = particles[i];
        p.x += p.vx;
        p.y += p.vy;
        if (p.x > rect.width + 10) p.x = -10;
        if (p.y < -10) p.y = rect.height + 10;
        if (p.y > rect.height + 10) p.y = -10;

        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(127, 178, 240, ' + p.alpha + ')';
        ctx.fill();

        for (var j = i + 1; j < particles.length; j++) {
          var q = particles[j];
          var dx = p.x - q.x;
          var dy = p.y - q.y;
          var dist = Math.sqrt(dx * dx + dy * dy);
          if (dist < 110) {
            ctx.beginPath();
            ctx.moveTo(p.x, p.y);
            ctx.lineTo(q.x, q.y);
            ctx.strokeStyle = 'rgba(127, 178, 240, ' + (0.08 * (1 - dist / 110)).toFixed(3) + ')';
            ctx.lineWidth = 0.8;
            ctx.stroke();
          }
        }
      }
      if (!document.getElementById('view-home').hidden) {
        requestAnimationFrame(drawParticles);
      } else {
        setTimeout(function () { requestAnimationFrame(drawParticles); }, 600);
      }
    }

    resizeCanvas();
    initParticles();
    drawParticles();
    window.addEventListener('resize', function () {
      resizeCanvas();
      initParticles();
    });
  }

  // ---------- Initial Boot ----------
  (async function boot() {
    await loadConfig();
    var initialRoute = document.body.getAttribute('data-initial-route');
    showRoute(initialRoute ? '#' + initialRoute : window.location.hash || '#home');
    await fetchLinks(true);
  })();
})();
