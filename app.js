/* Masrof Dar — offline family expense tracker (vanilla JS, IndexedDB) */
(() => {
  'use strict';

  // ---------- Config ----------
  // Active categories (shown in the form, cards and filters).
  const CATEGORIES = [
    { key: 'dar',      label: 'Dar / T9adiya', icon: '🏠', color: 'var(--c-dar)' },
    { key: 'ana',      label: 'Ana',           icon: 'A',  color: 'var(--c-ana)' },
    { key: 'mohammed', label: 'Mohammed',      icon: 'M',  color: 'var(--c-mohammed)' },
    { key: 'youssef',  label: 'Youssef',       icon: 'Y',  color: 'var(--c-youssef)' },
    { key: 'fatima',   label: 'Fatima Zaahra', icon: 'F',  color: 'var(--c-fatima)' },
    { key: 'hayat',    label: 'Hayat',         icon: 'H',  color: 'var(--c-hayat)' },
    { key: 'voiture',  label: 'Voiture',       icon: '🚗', color: 'var(--c-voiture)' },
  ];
  // Retired categories: old records keep them (we can't guess which child "Weldi"/"Benti" meant).
  // They show up in cards/filters only while some record still uses them; edit a record to move it.
  const LEGACY = [
    { key: 'mrati', label: 'Mrati (ancien)', icon: '👩', color: 'var(--c-legacy)', legacy: true },
    { key: 'weldi', label: 'Weldi (ancien)', icon: '👦', color: 'var(--c-legacy)', legacy: true },
    { key: 'benti', label: 'Benti (ancien)', icon: '👧', color: 'var(--c-legacy)', legacy: true },
    { key: 'autre', label: 'Autre (ancien)', icon: '•',  color: 'var(--c-legacy)', legacy: true },
  ];
  const CAT = Object.fromEntries([...CATEGORIES, ...LEGACY].map(c => [c.key, c]));
  // Old key/label → current key. "Divers" became "Voiture".
  const CATEGORY_ALIASES = { divers: 'voiture', 'fatima zaahra': 'fatima', 'fatima zahra': 'fatima', weldi: 'weldi', benti: 'benti', mrati: 'mrati' };
  const NOTE_SUGGESTIONS = ['T9adiya', 'Mazout', 'Dwa', 'Lma w dow', 'Transport'];
  const DB_NAME = 'masrof-dar';
  const DB_STORE = 'expenses';
  const LS_DATA = 'masrof-dar:expenses';
  const LS_PREFS = 'masrof-dar:prefs';
  // Periods: 'day' (one day), 'week' (Monday–Sunday), or '1' / '3' / '6' / '12' months.
  const isMonthly = p => p !== 'day' && p !== 'week';

  // ---------- Small helpers ----------
  const $ = sel => document.querySelector(sel);
  const pad = n => String(n).padStart(2, '0');
  const toISO = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const todayISO = () => toISO(new Date());
  const nowTime = () => { const d = new Date(); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
  const monthOf = iso => iso.slice(0, 7);
  const uid = () => (crypto && crypto.randomUUID) ? crypto.randomUUID()
    : 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  const round2 = n => Math.round(n * 100) / 100;
  const moneyFmt = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const money = n => moneyFmt.format(n || 0) + ' DH';
  const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const parseISODate = iso => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
  const shiftMonth = (ym, delta) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + delta, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  const shiftDay = (iso, delta) => { const d = parseISODate(iso); d.setDate(d.getDate() + delta); return toISO(d); };
  const plural = n => `${n} ${n === 1 ? 'masrouf' : 'masarif'}`;
  const parseAmount = v => round2(parseFloat(String(v ?? '').replace(',', '.').trim()));

  function loadPrefs() { try { return JSON.parse(localStorage.getItem(LS_PREFS)) || {}; } catch { return {}; } }
  function savePrefs(p) { try { localStorage.setItem(LS_PREFS, JSON.stringify(p)); } catch { /* ignore */ } }

  // ---------- Storage (IndexedDB → localStorage → memory) ----------
  const Store = {
    mode: 'memory',
    db: null,

    async init() {
      if ('indexedDB' in window) {
        try {
          this.db = await new Promise((resolve, reject) => {
            const req = indexedDB.open(DB_NAME, 1);
            req.onupgradeneeded = () => {
              const db = req.result;
              if (!db.objectStoreNames.contains(DB_STORE)) {
                const os = db.createObjectStore(DB_STORE, { keyPath: 'id' });
                os.createIndex('date', 'date');
              }
            };
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
            req.onblocked = () => reject(new Error('IndexedDB bloquée'));
          });
          this.mode = 'idb';
          // Ask the browser not to evict our data.
          if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
          return;
        } catch (e) {
          console.warn('IndexedDB indisponible:', e);
        }
      }
      try {
        const k = '__t'; localStorage.setItem(k, '1'); localStorage.removeItem(k);
        this.mode = 'local';
      } catch {
        this.mode = 'memory';
      }
    },

    _tx(mode, fn) {
      return new Promise((resolve, reject) => {
        const tx = this.db.transaction(DB_STORE, mode);
        fn(tx.objectStore(DB_STORE));
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('Transaction annulée'));
      });
    },

    async getAll() {
      if (this.mode === 'idb') {
        return new Promise((resolve, reject) => {
          const req = this.db.transaction(DB_STORE, 'readonly').objectStore(DB_STORE).getAll();
          req.onsuccess = () => resolve(req.result || []);
          req.onerror = () => reject(req.error);
        });
      }
      if (this.mode === 'local') {
        try { return JSON.parse(localStorage.getItem(LS_DATA)) || []; } catch { return []; }
      }
      return [];
    },

    async putMany(records) {
      if (this.mode === 'idb') return this._tx('readwrite', os => { records.forEach(r => os.put(r)); });
      if (this.mode === 'local') return this._saveLocal();
    },
    async put(record) { return this.putMany([record]); },

    async remove(id) {
      if (this.mode === 'idb') return this._tx('readwrite', os => { os.delete(id); });
      if (this.mode === 'local') return this._saveLocal();
    },

    _saveLocal() {
      localStorage.setItem(LS_DATA, JSON.stringify(state.items));
    },
  };

  // ---------- State ----------
  const prefs = loadPrefs();
  const state = {
    items: [],
    period: 'day',              // always open on "Aujourd'hui"
    day: todayISO(),            // anchor day for 'day' and 'week'
    month: monthOf(todayISO()), // last month of the window for monthly periods
    filter: 'all',
    editingId: null,
    formCat: 'dar',
  };

  // ---------- Elements ----------
  const el = {
    banner: $('#storageBanner'),
    monthText: $('#monthText'), monthInput: $('#monthInput'),
    prev: $('#prevMonth'), next: $('#nextMonth'),
    total: $('#monthTotal'), count: $('#monthCount'), totalLabel: $('#totalLabel'),
    periodTabs: $('#periodTabs'),
    catTotals: $('#catTotals'), chips: $('#filterChips'), list: $('#list'),
    addBtn: $('#addBtn'), themeBtn: $('#themeBtn'), backupBtn: $('#backupBtn'),
    dlg: $('#expenseDialog'), form: $('#expenseForm'), formTitle: $('#formTitle'),
    amount: $('#amountInput'), amountErr: $('#amountError'),
    catPicker: $('#catPicker'), note: $('#noteInput'), noteChips: $('#noteChips'), noteList: $('#noteSuggestions'),
    mazoutField: $('#mazoutField'), mazout: $('#mazoutInput'), mazoutAll: $('#mazoutAll'), mazoutErr: $('#mazoutError'),
    date: $('#dateInput'), time: $('#timeInput'),
    delBtn: $('#deleteBtn'),
    backupDlg: $('#backupDialog'), backupStats: $('#backupStats'),
    csvBtn: $('#csvBtn'), jsonBtn: $('#jsonBtn'), restore: $('#restoreInput'),
    toast: $('#toast'), toastText: $('#toastText'), toastAction: $('#toastAction'),
  };

  // ---------- Sorting & period ----------
  const byNewest = (a, b) =>
    b.date.localeCompare(a.date) ||
    (b.time || '').localeCompare(a.time || '') ||
    (b.createdAt || 0) - (a.createdAt || 0);

  const periodStart = () => shiftMonth(state.month, -(Number(state.period) - 1));
  // Monday of the week containing the anchor day, and the Sunday after it.
  const weekStart = () => { const d = parseISODate(state.day); return shiftDay(state.day, -((d.getDay() + 6) % 7)); };
  const weekEnd = () => shiftDay(weekStart(), 6);
  function inPeriod(iso) {
    if (state.period === 'day') return iso === state.day;
    if (state.period === 'week') return iso >= weekStart() && iso <= weekEnd();
    const ym = monthOf(iso);
    return ym >= periodStart() && ym <= state.month;
  }
  const periodItems = () => state.items.filter(x => inPeriod(x.date));

  // Move the view so a given date is visible (used after save/restore).
  function showDate(iso) {
    if (inPeriod(iso)) return;
    state.day = iso;
    state.month = monthOf(iso);
  }

  function totalLabel() {
    const today = todayISO();
    if (state.period === 'day') return state.day === today ? 'Total · Aujourd’hui' : 'Total du jour';
    if (state.period === 'week') return today >= weekStart() && today <= weekEnd()
      ? 'Total · Cette semaine (lundi → dimanche)' : 'Total de la semaine (lundi → dimanche)';
    return { 1: 'Majmou3 dyal chhar · Total du mois', 3: 'Majmou3 dyal 3 chhour · Total 3 mois', 6: 'Majmou3 dyal 6 chhour · Total 6 mois', 12: 'Majmou3 dyal l3am · Total 12 mois' }[state.period];
  }

  function periodText() {
    if (state.period === 'day') {
      const d = parseISODate(state.day).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
      return state.day === todayISO() ? `Aujourd’hui · ${d}` : parseISODate(state.day).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
    }
    if (state.period === 'week') {
      const a = parseISODate(weekStart()), b = parseISODate(weekEnd());
      const sameMonth = a.getMonth() === b.getMonth();
      const from = a.toLocaleDateString('fr-FR', sameMonth ? { day: 'numeric' } : { day: 'numeric', month: 'short' });
      return `Lun. ${from} – Dim. ${b.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })}`;
    }
    const toDate = ym => { const [y, m] = ym.split('-').map(Number); return new Date(y, m - 1, 1); };
    const end = toDate(state.month);
    if (state.period === '1') return end.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' });
    const start = toDate(periodStart());
    const sameYear = start.getFullYear() === end.getFullYear();
    const s = start.toLocaleDateString('fr-FR', sameYear ? { month: 'short' } : { month: 'short', year: 'numeric' });
    return `${s} – ${end.toLocaleDateString('fr-FR', { month: 'short', year: 'numeric' })}`;
  }

  // Categories to show: all active ones + any retired one still used by a record.
  function visibleCats() {
    const used = new Set(state.items.map(x => x.category));
    return [...CATEGORIES, ...LEGACY.filter(c => used.has(c.key))];
  }

  // ---------- Render ----------
  function render() {
    if (state.filter !== 'all' && !visibleCats().some(c => c.key === state.filter)) state.filter = 'all';

    el.monthText.textContent = periodText();
    if (isMonthly(state.period)) { el.monthInput.type = 'month'; el.monthInput.value = state.month; }
    else { el.monthInput.type = 'date'; el.monthInput.value = state.day; }
    el.periodTabs.querySelectorAll('[data-period]').forEach(b =>
      b.setAttribute('aria-checked', String(b.dataset.period === state.period)));
    el.totalLabel.textContent = totalLabel();

    const items = periodItems();
    const total = round2(items.reduce((s, x) => s + x.amount, 0));
    el.total.textContent = money(total);
    el.count.textContent =
      state.period === 'week' ? `${plural(items.length)} · moyenne ${money(round2(total / 7))} / jour`
      : isMonthly(state.period) && state.period !== '1' ? `${plural(items.length)} · moyenne ${money(round2(total / Number(state.period)))} / mois`
      : plural(items.length);

    // Per-category cards: every entry of the period is added to its person/category.
    const cats = visibleCats();
    const sums = Object.fromEntries(cats.map(c => [c.key, 0]));
    const counts = Object.fromEntries(cats.map(c => [c.key, 0]));
    let mazoutSum = 0;
    items.forEach(x => {
      sums[x.category] = (sums[x.category] || 0) + x.amount;
      counts[x.category] = (counts[x.category] || 0) + 1;
      if (x.category === 'voiture') mazoutSum += x.mazout || 0;
    });
    el.catTotals.innerHTML = cats.map(c => {
      const pct = total > 0 ? Math.round((sums[c.key] / total) * 100) : 0;
      const sub = c.key === 'voiture'
        ? `<span class="cat-sub">⛽ Mazout: <b>${money(round2(mazoutSum))}</b> · Akhrin: ${money(round2(sums.voiture - mazoutSum))}</span>`
        : '';
      const count = counts[c.key] ? `${plural(counts[c.key])} · ${pct}%` : '—';
      return `<button type="button" class="cat-card" data-cat="${c.key}" style="--cat:${c.color}" aria-pressed="${state.filter === c.key}">
        <span class="cat-name"><span class="dot"></span>${esc(c.label)}</span>
        <span class="cat-sum">${money(round2(sums[c.key]))}</span>
        <span class="cat-count">${count}</span>${sub}
        <span class="cat-bar" aria-hidden="true"><span style="width:${pct}%"></span></span>
      </button>`;
    }).join('');

    // Filter chips
    const chip = (key, label, color) =>
      `<button type="button" class="chip" role="radio" data-filter="${key}" aria-checked="${state.filter === key}" ${color ? `style="--cat:${color}"` : ''}>
        ${color ? '<span class="dot"></span>' : ''}${esc(label)}</button>`;
    el.chips.innerHTML = chip('all', 'Kolchi · Tout') + cats.map(c => chip(c.key, c.label, c.color)).join('');

    // List
    const shown = items.filter(x => state.filter === 'all' || x.category === state.filter).sort(byNewest);
    if (!shown.length) {
      let msg;
      if (state.items.length === 0) msg = ['Ma kayn 7ta masrouf', 'Brek 3la <b>+</b> bach tzid l-masrouf l-lowel.'];
      else if (items.length) msg = ['Ma kayn walo f had l-catégorie', 'Aucune dépense pour ce filtre.'];
      else if (state.period === 'day') msg = state.day === todayISO()
        ? ['Ma kayn 7ta masrouf aujourd’hui', 'Aucune dépense aujourd’hui. Brek 3la <b>+</b> bach tzid.']
        : ['Ma kayn walo f had nhar', 'Aucune dépense ce jour-là.'];
      else if (state.period === 'week') msg = ['Ma kayn walo f had simana', 'Aucune dépense cette semaine.'];
      else if (state.period === '1') msg = ['Ma kayn walo f had chhar', 'Aucune dépense ce mois-ci.'];
      else msg = ['Ma kayn walo f had l-période', 'Aucune dépense sur cette période.'];
      el.list.innerHTML = `<div class="empty">
        <svg viewBox="0 0 24 24" width="40" height="40" aria-hidden="true"><path d="M4 7h16v12a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1zM8 7V5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>
        <strong>${msg[0]}</strong><span>${msg[1]}</span></div>`;
      return;
    }

    const today = todayISO();
    const yesterday = shiftDay(today, -1);
    const groups = [];
    shown.forEach(x => {
      const g = groups[groups.length - 1];
      if (g && g.date === x.date) g.items.push(x); else groups.push({ date: x.date, items: [x] });
    });
    el.list.innerHTML = groups.map(g => {
      const label = g.date === today ? 'Aujourd’hui'
        : g.date === yesterday ? 'Hier'
        : parseISODate(g.date).toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
      const sum = round2(g.items.reduce((s, x) => s + x.amount, 0));
      return `<div class="day">
        <div class="day-head"><span>${esc(label)}</span><span>${money(sum)}</span></div>
        <div class="day-items">${g.items.map(itemHTML).join('')}</div>
      </div>`;
    }).join('');
  }

  function itemHTML(x) {
    const c = CAT[x.category] || CAT.autre;
    const meta = [x.note ? esc(x.note) : '', x.mazout ? `⛽ ${money(x.mazout)}` : '', esc(x.time || '')].filter(Boolean).join(' · ');
    return `<button type="button" class="item" data-id="${esc(x.id)}" style="--cat:${c.color}">
      <span class="item-icon" aria-hidden="true">${c.icon}</span>
      <span class="item-main">
        <span class="item-title">${esc(c.label)}</span>
        <span class="item-note">${meta}</span>
      </span>
      <span class="item-amount">${money(x.amount)}</span>
    </button>`;
  }

  // ---------- Form ----------
  function renderCatPicker() {
    const opts = [...CATEGORIES];
    if (CAT[state.formCat] && CAT[state.formCat].legacy) opts.push(CAT[state.formCat]); // editing an old record
    el.catPicker.innerHTML = opts.map(c =>
      `<button type="button" class="cat-opt" role="radio" data-cat="${c.key}" style="--cat:${c.color}" aria-checked="${state.formCat === c.key}">
        <span class="cat-ico" aria-hidden="true">${c.icon}</span>${esc(c.label)}</button>`).join('');
    syncMazoutField();
  }

  function syncMazoutField() {
    el.mazoutField.hidden = state.formCat !== 'voiture';
    el.mazoutErr.hidden = true;
  }

  function openForm(record) {
    state.editingId = record ? record.id : null;
    state.formCat = record ? record.category
      : (state.filter !== 'all' && !CAT[state.filter].legacy ? state.filter : 'dar');
    el.formTitle.textContent = record ? 'Bdel masrouf · Modifier' : 'Zid masrouf · Ajouter';
    el.amount.value = record ? record.amount : '';
    el.mazout.value = record && record.mazout ? record.mazout : '';
    el.note.value = record ? record.note || '' : '';
    el.date.value = record ? record.date
      : inPeriod(todayISO()) ? todayISO()
      : state.period === 'day' ? state.day
      : state.period === 'week' ? weekStart()
      : `${state.month}-01`;
    el.time.value = record ? record.time || '' : nowTime();
    el.delBtn.hidden = !record;
    el.amountErr.hidden = true;
    renderCatPicker();
    el.dlg.showModal();
    // Focus synchronously inside the tap handler so Android opens the keyboard.
    el.amount.focus();
    if (record) el.amount.select();
  }

  async function saveForm() {
    const amount = parseAmount(el.amount.value);
    if (!isFinite(amount) || amount <= 0) {
      el.amountErr.hidden = false;
      el.amount.focus();
      return;
    }
    let mazout = 0;
    if (state.formCat === 'voiture' && String(el.mazout.value).trim() !== '') {
      mazout = parseAmount(el.mazout.value);
      if (!isFinite(mazout) || mazout < 0 || mazout > amount) {
        el.mazoutErr.hidden = false;
        el.mazout.focus();
        return;
      }
    }
    const date = /^\d{4}-\d{2}-\d{2}$/.test(el.date.value) ? el.date.value : todayISO();
    const now = Date.now();
    const existing = state.editingId && state.items.find(x => x.id === state.editingId);
    const record = {
      id: existing ? existing.id : uid(),
      date,
      time: el.time.value || (existing && existing.time) || nowTime(),
      category: state.formCat,
      amount,
      mazout,
      note: el.note.value.trim().slice(0, 80),
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
    };

    if (existing) Object.assign(existing, record); else state.items.push(record);
    try {
      await Store.put(record);
    } catch (e) {
      showBanner('Ma t9ditch nsjjel (stockage plein ou bloqué). ' + (e && e.message ? e.message : ''));
    }
    showDate(date);
    el.dlg.close();
    render();
    toast(existing ? 'Tbdel ✓' : `Tzad ${money(amount)} ✓`);
  }

  async function deleteCurrent() {
    const idx = state.items.findIndex(x => x.id === state.editingId);
    if (idx < 0) return;
    const [removed] = state.items.splice(idx, 1);
    el.dlg.close();
    render();
    try { await Store.remove(removed.id); } catch (e) { showBanner('Erreur de suppression: ' + e.message); }
    toast('Tmse7 · Supprimé', 'Rja3 · Annuler', async () => {
      state.items.push(removed);
      try { await Store.put(removed); } catch (e) { showBanner('Erreur: ' + e.message); }
      render();
    });
  }

  // ---------- Export / Backup ----------
  function csvCell(v) {
    const s = String(v ?? '');
    return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }

  function buildCSV() {
    const rows = [...state.items].sort((a, b) => -byNewest(a, b)); // chronological
    const lines = ['Date,Time,Category,Amount_DH,Mazout_DH,Note'];
    rows.forEach(x => lines.push([
      x.date, x.time || '', (CAT[x.category] || CAT.autre).label, x.amount.toFixed(2),
      x.category === 'voiture' ? (x.mazout || 0).toFixed(2) : '', x.note || '',
    ].map(csvCell).join(',')));
    // BOM so Excel opens accents/Arabic correctly.
    return '﻿' + lines.join('\r\n') + '\r\n';
  }

  async function shareOrDownload(content, filename, mime, title) {
    const blob = new Blob([content], { type: mime });
    if (navigator.share && navigator.canShare && typeof File === 'function') {
      try {
        const file = new File([blob], filename, { type: mime });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title, text: title });
          return 'shared';
        }
      } catch (e) {
        if (e && e.name === 'AbortError') return 'cancelled';
        console.warn('Partage impossible, téléchargement à la place:', e);
      }
    }
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return 'downloaded';
  }

  const stamp = () => { const d = new Date(); return `${todayISO()}_${pad(d.getHours())}${pad(d.getMinutes())}`; };

  async function exportCSV() {
    if (!state.items.length) return toast('Ma kayn walo bach n-exporter');
    const r = await shareOrDownload(buildCSV(), `masrof-dar_${stamp()}.csv`, 'text/csv', 'Masrof Dar — dépenses (CSV)');
    if (r === 'downloaded') toast('CSV tsauvegarda f Téléchargements ✓');
  }

  async function exportJSON() {
    if (!state.items.length) return toast('Ma kayn walo bach n-sauvegardi');
    const payload = {
      app: 'masrof-dar', version: 2, exportedAt: new Date().toISOString(),
      currency: 'MAD', count: state.items.length,
      expenses: [...state.items].sort(byNewest),
    };
    // JSON files usually can't go through the Android share sheet, so this downloads;
    // send the file to Gmail/Drive from the Downloads app.
    const r = await shareOrDownload(JSON.stringify(payload, null, 2), `masrof-dar_backup_${stamp()}.json`, 'application/json', 'Masrof Dar — sauvegarde');
    if (r === 'downloaded') toast('Backup tsauvegarda f Téléchargements ✓');
  }

  // Key or label (any case) → category key. Unknown values go to the "Autre (ancien)" bucket.
  const LABEL_TO_KEY = Object.fromEntries([
    ...[...CATEGORIES, ...LEGACY].flatMap(c => [[c.key, c.key], [c.label.toLowerCase(), c.key]]),
    ...Object.entries(CATEGORY_ALIASES),
  ]);
  const toCategoryKey = raw => LABEL_TO_KEY[String(raw ?? '').toLowerCase().trim()] || 'autre';

  // Validates and upgrades any stored/imported record (old versions included).
  function normalizeRecord(r) {
    if (!r || typeof r !== 'object') return null;
    const amount = parseAmount(r.amount ?? r.Amount_DH);
    const date = String(r.date ?? r.Date ?? '');
    if (!isFinite(amount) || amount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const category = toCategoryKey(r.category ?? r.Category);
    let mazout = category === 'voiture' ? parseAmount(r.mazout ?? r.Mazout_DH) : 0;
    if (!isFinite(mazout) || mazout < 0) mazout = 0;
    const time = String(r.time ?? r.Time ?? '');
    return {
      id: typeof r.id === 'string' && r.id ? r.id : uid(),
      date,
      time: /^\d{2}:\d{2}/.test(time) ? time.slice(0, 5) : '',
      category,
      amount,
      mazout: Math.min(mazout, amount),
      note: String(r.note ?? r.Note ?? '').slice(0, 80),
      createdAt: Number(r.createdAt) || Date.now(),
      updatedAt: Number(r.updatedAt) || Date.now(),
    };
  }

  async function restoreJSON(file) {
    let data;
    try { data = JSON.parse(await file.text()); }
    catch { return toast('Had l-fichier machi JSON sa7i7'); }
    const list = Array.isArray(data) ? data : Array.isArray(data && data.expenses) ? data.expenses : null;
    if (!list) return toast('Ma l9itch les dépenses f had l-fichier');

    const records = list.map(normalizeRecord).filter(Boolean);
    const skipped = list.length - records.length;
    if (!records.length) return toast('Ma kayn 7ta dépense valide');
    if (!confirm(`Restaurer ${records.length} dépense(s)${skipped ? ` (${skipped} ignorée(s))` : ''} ?\nLi 3ndhom nafs l-ID ghadi ytbedlo.`)) return;

    const map = new Map(state.items.map(x => [x.id, x]));
    records.forEach(r => map.set(r.id, r));
    state.items = [...map.values()];
    try { await Store.putMany(records); }
    catch (e) { return showBanner('Erreur de restauration: ' + e.message); }
    const newest = records.slice().sort(byNewest)[0];
    if (newest) showDate(newest.date);
    render(); updateBackupStats();
    toast(`Trestauraw ${records.length} ✓`);
  }

  function updateBackupStats() {
    const total = round2(state.items.reduce((s, x) => s + x.amount, 0));
    const mode = { idb: 'IndexedDB', local: 'localStorage', memory: 'mémoire (temporaire!)' }[Store.mode];
    el.backupStats.textContent = `${plural(state.items.length)} · ${money(total)} au total · stockage: ${mode}`;
  }

  // ---------- UI bits ----------
  let toastTimer;
  function toast(text, actionLabel, onAction) {
    clearTimeout(toastTimer);
    el.toastText.textContent = text;
    el.toastAction.hidden = !actionLabel;
    el.toastAction.textContent = actionLabel || '';
    el.toastAction.onclick = actionLabel ? () => { el.toast.hidden = true; onAction(); } : null;
    el.toast.hidden = false;
    toastTimer = setTimeout(() => { el.toast.hidden = true; }, actionLabel ? 5000 : 2600);
  }

  function showBanner(msg) { el.banner.textContent = msg; el.banner.hidden = false; }

  const THEMES = ['auto', 'dark', 'light'];
  function applyTheme(t) {
    if (t === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', t);
    el.themeBtn.title = 'Thème: ' + ({ auto: 'auto', dark: 'sombre', light: 'clair' }[t]);
    el.themeBtn.setAttribute('aria-label', el.themeBtn.title);
  }

  // ---------- Events ----------
  function step(delta) {
    if (state.period === 'day' || state.period === 'week') {
      state.day = shiftDay(state.day, state.period === 'week' ? 7 * delta : delta);
      state.month = monthOf(state.day);
    } else state.month = shiftMonth(state.month, delta);
    render();
  }

  function bind() {
    el.prev.addEventListener('click', () => step(-1));
    el.next.addEventListener('click', () => step(1));
    el.monthInput.addEventListener('change', () => {
      const v = el.monthInput.value;
      if (!isMonthly(state.period) && /^\d{4}-\d{2}-\d{2}$/.test(v)) { state.day = v; state.month = monthOf(v); }
      else if (/^\d{4}-\d{2}$/.test(v)) state.month = v;
      render();
    });

    el.periodTabs.addEventListener('click', e => {
      const b = e.target.closest('[data-period]'); if (!b) return;
      const p = b.dataset.period;
      // "Aujourd'hui" and "Semaine" always start from today; month views end at the current month.
      state.day = todayISO();
      state.month = monthOf(state.day);
      state.period = p;
      render();
    });

    const setFilter = f => { state.filter = f; render(); };
    el.chips.addEventListener('click', e => { const b = e.target.closest('[data-filter]'); if (b) setFilter(b.dataset.filter); });
    el.catTotals.addEventListener('click', e => { const b = e.target.closest('[data-cat]'); if (b) setFilter(state.filter === b.dataset.cat ? 'all' : b.dataset.cat); });

    el.list.addEventListener('click', e => {
      const b = e.target.closest('.item'); if (!b) return;
      const rec = state.items.find(x => x.id === b.dataset.id);
      if (rec) openForm(rec);
    });

    el.addBtn.addEventListener('click', () => openForm(null));

    el.catPicker.addEventListener('click', e => {
      const b = e.target.closest('[data-cat]'); if (!b) return;
      state.formCat = b.dataset.cat;
      el.catPicker.querySelectorAll('[data-cat]').forEach(x => x.setAttribute('aria-checked', String(x === b)));
      syncMazoutField();
    });

    el.mazoutAll.addEventListener('click', () => {
      const a = parseAmount(el.amount.value);
      if (isFinite(a) && a > 0) { el.mazout.value = a; el.mazoutErr.hidden = true; }
      else { el.amountErr.hidden = false; el.amount.focus(); }
    });
    el.mazout.addEventListener('input', () => { el.mazoutErr.hidden = true; });

    el.noteChips.innerHTML = NOTE_SUGGESTIONS.map(n => `<button type="button" data-note="${esc(n)}">${esc(n)}</button>`).join('');
    el.noteList.innerHTML = NOTE_SUGGESTIONS.map(n => `<option value="${esc(n)}"></option>`).join('');
    el.noteChips.addEventListener('click', e => { const b = e.target.closest('[data-note]'); if (b) el.note.value = b.dataset.note; });

    el.amount.addEventListener('input', () => { el.amountErr.hidden = true; });
    el.form.addEventListener('submit', e => { e.preventDefault(); saveForm(); });
    el.delBtn.addEventListener('click', deleteCurrent);

    el.backupBtn.addEventListener('click', () => { updateBackupStats(); el.backupDlg.showModal(); });
    el.csvBtn.addEventListener('click', exportCSV);
    el.jsonBtn.addEventListener('click', exportJSON);
    el.restore.addEventListener('change', async () => {
      const f = el.restore.files && el.restore.files[0];
      el.restore.value = '';
      if (f) await restoreJSON(f);
    });

    // Close buttons + tap outside to close
    document.querySelectorAll('dialog').forEach(d => {
      d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
    });

    let themeIdx = Math.max(0, THEMES.indexOf(prefs.theme || 'auto'));
    applyTheme(THEMES[themeIdx]);
    el.themeBtn.addEventListener('click', () => {
      themeIdx = (themeIdx + 1) % THEMES.length;
      prefs.theme = THEMES[themeIdx]; savePrefs(prefs);
      applyTheme(prefs.theme);
      toast(el.themeBtn.title);
    });

    // Coming back to the app: if it was on today's view and the date changed, follow today.
    let lastToday = todayISO();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      const t = todayISO();
      if (t !== lastToday && !isMonthly(state.period) && state.day === lastToday) { state.day = t; state.month = monthOf(t); }
      lastToday = t;
      render();
    });
  }

  // ---------- Boot ----------
  async function start() {
    bind();
    await Store.init();
    if (Store.mode === 'local') showBanner('IndexedDB ma khdamach — kansta3mlo localStorage. Dir sauvegarde JSON men w9t l-w9t.');
    if (Store.mode === 'memory') showBanner('⚠ Stockage bloqué f had l-navigateur: les dépenses ghadi ytmse7o mlli tsedd. Dir sauvegarde JSON!');
    try {
      const raw = await Store.getAll();
      const migrated = [];
      state.items = raw.map(r => {
        const n = normalizeRecord(r);
        if (n && (n.category !== r.category || (r.mazout ?? 0) !== n.mazout)) migrated.push(n);
        return n;
      }).filter(Boolean);
      // Save upgraded records (e.g. "divers" → "voiture") so the migration happens once.
      if (migrated.length) await Store.putMany(migrated);
    } catch (e) {
      showBanner('Ma t9ditch n9ra les données: ' + e.message);
    }
    render();

    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW:', err));
    }
  }

  start();
})();
