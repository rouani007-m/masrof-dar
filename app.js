/* Masrof Yawmi — offline expense & income tracker (vanilla JS, IndexedDB) */
(() => {
  'use strict';

  // ---------- Config ----------
  const APP = 'masrof-yawmi';
  const APP_NAME = 'Masrof Yawmi';

  // Expense categories (shown in the form, cards and filters).
  const CATEGORIES = [
    { key: 'ana',      label: 'Ana',           icon: 'A',  color: 'var(--c-ana)' },
    { key: 'dar',      label: 'Dar / T9adiya', icon: '🏠', color: 'var(--c-dar)' },
    { key: 'mohammed', label: 'Mohammed',      icon: 'M',  color: 'var(--c-mohammed)' },
    { key: 'youssef',  label: 'Youssef',       icon: 'Y',  color: 'var(--c-youssef)' },
    { key: 'fatima',   label: 'Fatima Zahrae', icon: 'F',  color: 'var(--c-fatima)' },
    { key: 'hayat',    label: 'Hayat',         icon: 'H',  color: 'var(--c-hayat)' },
    { key: 'voiture',  label: 'Voiture',       icon: '🚗', color: 'var(--c-voiture)' },
  ];
  // Retired categories: old records keep them; they show only while some record still uses them.
  const LEGACY = [
    { key: 'weldi', label: 'Weldi (ancien)', icon: '👦', color: 'var(--c-legacy)', legacy: true },
    { key: 'benti', label: 'Benti (ancien)', icon: '👧', color: 'var(--c-legacy)', legacy: true },
    { key: 'autre', label: 'Autre (ancien)', icon: '•',  color: 'var(--c-legacy)', legacy: true },
  ];
  const CAT = Object.fromEntries([...CATEGORIES, ...LEGACY].map(c => [c.key, c]));
  const CATEGORY_ALIASES = {
    divers: 'voiture', 'fatima zaahra': 'fatima', 'fatima zahra': 'fatima', 'fatima zahrae': 'fatima',
    weldi: 'weldi', benti: 'benti',
    mrati: 'ana', // Mrati was removed: her old entries count under Ana
  };

  // Income (Madakhil) sources. Each entry also has its own title/note.
  const SOURCES = [
    { key: 'skpro', label: 'SKPro', icon: '💼', color: 'var(--c-skpro)' },
    { key: 'autre', label: 'Autre', icon: '💰', color: 'var(--accent)' },
  ];
  const SRC = Object.fromEntries(SOURCES.map(s => [s.key, s]));
  // Older entries may carry an old source (Mbi3a, Salaire…); it becomes their title if they have none.
  const OLD_SOURCES = { mbi3a: 'Mbi3a', salaire: 'Salaire', client: 'Client' };

  const NOTE_SUGGESTIONS = {
    expense: ['T9adiya', 'Mazout', 'Dwa', 'Lma w dow', 'Transport'],
    income: [],
  };

  // Storage names are kept from the old "Masrof Dar" version so existing data is never lost.
  const DB_NAME = 'masrof-dar';
  const DB_STORE = 'expenses';           // holds both expenses and income (kind: 'income')
  const LS_DATA = 'masrof-dar:expenses';
  const LS_PREFS = 'masrof-dar:prefs';
  const DAY_MS = 86400000;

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
  const signedMoney = n => (n > 0 ? '+' : n < 0 ? '−' : '') + money(Math.abs(n));
  const esc = s => String(s).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const parseISODate = iso => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
  const shiftMonth = (ym, delta) => { const [y, m] = ym.split('-').map(Number); const d = new Date(y, m - 1 + delta, 1); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`; };
  const shiftDay = (iso, delta) => { const d = parseISODate(iso); d.setDate(d.getDate() + delta); return toISO(d); };
  const plural = n => `${n} ${n === 1 ? 'masrouf' : 'masarif'}`;
  const pluralInc = n => `${n} ${n === 1 ? 'dakhla' : 'dakhlat'}`;
  const parseAmount = v => round2(parseFloat(String(v ?? '').replace(',', '.').trim()));
  const sumOf = list => round2(list.reduce((s, x) => s + x.amount, 0));
  const fmtWhen = ts => new Date(ts).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

  function loadPrefs() { try { return JSON.parse(localStorage.getItem(LS_PREFS)) || {}; } catch { return {}; } }
  function savePrefs() { try { localStorage.setItem(LS_PREFS, JSON.stringify(prefs)); } catch { /* ignore */ } }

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
      localStorage.setItem(LS_DATA, JSON.stringify([...state.items, ...state.income]));
    },
  };

  // ---------- State ----------
  const prefs = loadPrefs();
  if (prefs.backupEvery === undefined) prefs.backupEvery = 7; // reminder on by default
  const state = {
    items: [],                  // expenses (Masarif)
    income: [],                 // income (Madakhil)
    view: 'exp',                // always open on Masarif
    period: 'day',              // always open on "Aujourd'hui"
    day: todayISO(),            // anchor day for 'day' and 'week'
    month: monthOf(todayISO()), // last month of the window for monthly periods
    filter: 'all',              // Masarif: category filter
    incFilter: 'all',           // Madakhil: source filter (all / skpro / autre)
    query: '',                  // word filter (note, category/source, amount)
    editingId: null,
    formKind: 'expense',
    formCat: 'dar',             // category (expense) or source (income) picked in the form
  };

  // ---------- Elements ----------
  const el = {
    banner: $('#storageBanner'),
    backupBanner: $('#backupBanner'), backupBannerText: $('#backupBannerText'), backupBannerBtn: $('#backupBannerBtn'),
    backupDot: $('#backupDot'),
    viewTabs: $('#viewTabs'),
    monthText: $('#monthText'), monthInput: $('#monthInput'),
    prev: $('#prevMonth'), next: $('#nextMonth'),
    total: $('#monthTotal'), count: $('#monthCount'), totalLabel: $('#totalLabel'),
    balExp: $('#balExp'), balInc: $('#balInc'), balNet: $('#balNet'),
    periodTabs: $('#periodTabs'),
    catTotals: $('#catTotals'), chips: $('#filterChips'), list: $('#list'),
    search: $('#searchInput'), searchClear: $('#searchClear'), filterSum: $('#filterSum'),
    addBtn: $('#addBtn'), themeBtn: $('#themeBtn'), backupBtn: $('#backupBtn'),
    dlg: $('#expenseDialog'), form: $('#expenseForm'), formTitle: $('#formTitle'),
    amount: $('#amountInput'), amountErr: $('#amountError'),
    catLegend: $('#catLegend'), catPicker: $('#catPicker'),
    note: $('#noteInput'), noteLabel: $('#noteLabel'), noteChips: $('#noteChips'), noteList: $('#noteSuggestions'),
    mazoutField: $('#mazoutField'), mazout: $('#mazoutInput'), mazoutAll: $('#mazoutAll'), mazoutErr: $('#mazoutError'),
    date: $('#dateInput'), time: $('#timeInput'),
    delBtn: $('#deleteBtn'), saveBtn: $('#saveBtn'),
    backupDlg: $('#backupDialog'), backupStats: $('#backupStats'),
    gmailBtn: $('#gmailBtn'), jsonBtn: $('#jsonBtn'), restore: $('#restoreInput'),
    csvBtn: $('#csvBtn'), csvIncBtn: $('#csvIncBtn'),
    everySel: $('#everySel'), lastBackupText: $('#lastBackupText'),
    hookUrl: $('#hookUrl'), hookToken: $('#hookToken'), hookAfter: $('#hookAfter'), hookTest: $('#hookTest'), hookStatus: $('#hookStatus'),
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

  // Move the view so a given date is visible (used after save/restore).
  function showDate(iso) {
    if (inPeriod(iso)) return;
    state.day = iso;
    state.month = monthOf(iso);
  }

  function periodName() {
    const today = todayISO();
    if (state.period === 'day') return state.day === today ? 'Aujourd’hui' : 'ce jour';
    if (state.period === 'week') return today >= weekStart() && today <= weekEnd() ? 'Cette semaine' : 'Semaine';
    return { 1: 'Chhar', 3: '3 mois', 6: '6 mois', 12: '12 mois' }[state.period];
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

  // Expense categories to show: all active ones + any retired one still used by a record.
  function visibleCats() {
    const used = new Set(state.items.map(x => x.category));
    return [...CATEGORIES, ...LEGACY.filter(c => used.has(c.key))];
  }

  // Word filter: case- and accent-insensitive, on title/note, category or source, and amount.
  const fold = s => String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  function matches(x, q) {
    const label = x.kind === 'income' ? (SRC[x.source] || SRC.autre).label : (CAT[x.category] || CAT.autre).label;
    return fold(`${x.note || ''} ${label} ${x.amount} ${moneyFmt.format(x.amount)}`).includes(q);
  }

  // ---------- Render ----------
  function render() {
    const isInc = state.view === 'inc';
    document.body.classList.toggle('view-inc', isInc);
    el.viewTabs.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.view === state.view)));
    el.addBtn.setAttribute('aria-label', isInc ? 'Zid dakhel / Ajouter un revenu' : 'Zid masrouf / Ajouter');


    if (state.filter !== 'all' && !visibleCats().some(c => c.key === state.filter)) state.filter = 'all';

    el.monthText.textContent = periodText();
    if (isMonthly(state.period)) { el.monthInput.type = 'month'; el.monthInput.value = state.month; }
    else { el.monthInput.type = 'date'; el.monthInput.value = state.day; }
    el.periodTabs.querySelectorAll('[data-period]').forEach(b =>
      b.setAttribute('aria-checked', String(b.dataset.period === state.period)));

    // Totals for both sides, so the balance strip is always right (never filtered).
    const expItems = state.items.filter(x => inPeriod(x.date));
    const incItems = state.income.filter(x => inPeriod(x.date));
    const expTotal = sumOf(expItems), incTotal = sumOf(incItems);
    const net = round2(incTotal - expTotal);
    el.balExp.textContent = money(expTotal);
    el.balInc.textContent = money(incTotal);
    el.balNet.textContent = signedMoney(net);
    el.balNet.className = net > 0 ? 'pos' : net < 0 ? 'neg' : '';

    // Word filter first, then the category (Masarif) or source (Madakhil) filter.
    const q = fold(state.query.trim());
    const base = (isInc ? incItems : expItems).filter(x => !q || matches(x, q));
    const defs = isInc ? SOURCES : visibleCats();
    const keyOf = isInc ? (x => x.source) : (x => x.category);
    const filter = isInc ? state.incFilter : state.filter;
    const fdef = filter !== 'all' ? defs.find(c => c.key === filter) : null;
    const items = base.filter(x => filter === 'all' || keyOf(x) === filter);
    const total = sumOf(items);
    const baseTotal = sumOf(base);
    const pl = isInc ? pluralInc : plural;

    el.totalLabel.textContent = [isInc ? 'Madakhil' : 'Masarif', fdef && fdef.label, q && `« ${state.query.trim()} »`, periodName()]
      .filter(Boolean).join(' · ');
    el.total.textContent = money(total);
    el.count.textContent =
      state.period === 'week' ? `${pl(items.length)} · moyenne ${money(round2(total / 7))} / jour`
      : isMonthly(state.period) && state.period !== '1' ? `${pl(items.length)} · moyenne ${money(round2(total / Number(state.period)))} / mois`
      : pl(items.length);

    // Per-category / per-source cards: every entry of the period (matching the word) is added to its group.
    const sums = Object.fromEntries(defs.map(c => [c.key, 0]));
    const counts = Object.fromEntries(defs.map(c => [c.key, 0]));
    let mazoutSum = 0;
    base.forEach(x => {
      const k = keyOf(x);
      sums[k] = (sums[k] || 0) + x.amount;
      counts[k] = (counts[k] || 0) + 1;
      if (!isInc && x.category === 'voiture') mazoutSum += x.mazout || 0;
    });
    el.catTotals.classList.toggle('two', isInc);
    el.catTotals.innerHTML = defs.map(c => {
      const pct = baseTotal > 0 ? Math.round((sums[c.key] / baseTotal) * 100) : 0;
      const sub = !isInc && c.key === 'voiture'
        ? `<span class="cat-sub">⛽ Mazout: <b>${money(round2(mazoutSum))}</b> · Akhrin: ${money(round2(sums.voiture - mazoutSum))}</span>`
        : '';
      const count = counts[c.key] ? `${pl(counts[c.key])} · ${pct}%` : '—';
      return `<button type="button" class="cat-card" data-cat="${c.key}" style="--cat:${c.color}" aria-pressed="${filter === c.key}">
        <span class="cat-name"><span class="dot"></span>${esc(c.label)}</span>
        <span class="cat-sum">${money(round2(sums[c.key]))}</span>
        <span class="cat-count">${count}</span>${sub}
        <span class="cat-bar" aria-hidden="true"><span style="width:${pct}%"></span></span>
      </button>`;
    }).join('');

    // Filter chips
    const chip = (key, label, color) =>
      `<button type="button" class="chip" role="radio" data-filter="${key}" aria-checked="${filter === key}" ${color ? `style="--cat:${color}"` : ''}>
        ${color ? '<span class="dot"></span>' : ''}${esc(label)}</button>`;
    el.chips.innerHTML = chip('all', 'Kolchi · Tout') + defs.map(c => chip(c.key, c.label, c.color)).join('');

    // Search box + result line
    if (document.activeElement !== el.search) el.search.value = state.query;
    el.search.placeholder = isInc ? 'Qelleb b kelma (ex: SKPro, avance…)' : 'Qelleb b kelma (ex: dwa, mazout…)';
    el.searchClear.hidden = !state.query;
    el.filterSum.hidden = !(q || fdef);
    el.filterSum.innerHTML = `🔎 ${esc([fdef && fdef.label, q && `« ${state.query.trim()} »`].filter(Boolean).join(' · '))} : <b>${money(total)}</b> · ${pl(items.length)}`;

    updateBackupBanner();

    // List
    const all = isInc ? state.income : state.items;
    const shown = [...items].sort(byNewest);
    if (!shown.length) {
      let msg;
      if (all.length === 0) msg = isInc
        ? ['Ma kayn 7ta dakhel', 'Brek 3la <b>+</b> bach tzid l-madakhil (flos li dkhlou).']
        : ['Ma kayn 7ta masrouf', 'Brek 3la <b>+</b> bach tzid l-masrouf l-lowel.'];
      else if ((isInc ? incItems : expItems).length) msg = ['Ma kayn walo f had l-filtre', 'Rien pour ce filtre / ce mot.'];
      else if (state.period === 'day') msg = state.day === todayISO()
        ? [isInc ? 'Ma kayn 7ta dakhel aujourd’hui' : 'Ma kayn 7ta masrouf aujourd’hui', 'Brek 3la <b>+</b> bach tzid.']
        : ['Ma kayn walo f had nhar', 'Rien ce jour-là.'];
      else if (state.period === 'week') msg = ['Ma kayn walo f had simana', 'Rien cette semaine.'];
      else if (state.period === '1') msg = ['Ma kayn walo f had chhar', 'Rien ce mois-ci.'];
      else msg = ['Ma kayn walo f had l-période', 'Rien sur cette période.'];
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
      const sum = sumOf(g.items);
      return `<div class="day">
        <div class="day-head"><span>${esc(label)}</span><span>${isInc ? '+ ' : ''}${money(sum)}</span></div>
        <div class="day-items">${g.items.map(itemHTML).join('')}</div>
      </div>`;
    }).join('');
  }

  function itemHTML(x) {
    const isInc = x.kind === 'income';
    const src = isInc && (SRC[x.source] || SRC.autre);
    // Income: the title is the note (or the source name); the source is shown underneath.
    const c = isInc ? { ...src, label: x.note || src.label } : (CAT[x.category] || CAT.autre);
    const meta = [isInc ? src.label : x.note ? esc(x.note) : '', x.mazout ? `⛽ ${money(x.mazout)}` : '', esc(x.time || '')].filter(Boolean).join(' · ');
    return `<button type="button" class="item" data-id="${esc(x.id)}" data-kind="${isInc ? 'income' : 'expense'}" style="--cat:${c.color}">
      <span class="item-icon" aria-hidden="true">${c.icon}</span>
      <span class="item-main">
        <span class="item-title">${esc(c.label)}</span>
        <span class="item-note">${meta}</span>
      </span>
      <span class="item-amount${isInc ? ' inc' : ''}">${isInc ? '+ ' : ''}${money(x.amount)}</span>
    </button>`;
  }

  // ---------- Form (expense or income) ----------
  const listOf = kind => kind === 'income' ? state.income : state.items;

  function renderCatPicker() {
    const isInc = state.formKind === 'income';
    const opts = isInc ? [...SOURCES] : [...CATEGORIES];
    if (!isInc && CAT[state.formCat] && CAT[state.formCat].legacy) opts.push(CAT[state.formCat]); // editing an old record
    el.catPicker.innerHTML = opts.map(c =>
      `<button type="button" class="cat-opt" role="radio" data-cat="${c.key}" style="--cat:${c.color}" aria-checked="${state.formCat === c.key}">
        <span class="cat-ico" aria-hidden="true">${c.icon}</span>${esc(c.label)}</button>`).join('');
    syncMazoutField();
  }

  function renderNoteChips() {
    const list = NOTE_SUGGESTIONS[state.formKind];
    el.noteChips.hidden = !list.length;
    el.noteChips.innerHTML = list.map(n => `<button type="button" data-note="${esc(n)}">${esc(n)}</button>`).join('');
    el.noteList.innerHTML = list.map(n => `<option value="${esc(n)}"></option>`).join('');
  }

  function syncMazoutField() {
    el.mazoutField.hidden = !(state.formKind === 'expense' && state.formCat === 'voiture');
    el.mazoutErr.hidden = true;
  }

  function openForm(record, kind) {
    const isInc = (record ? record.kind : kind) === 'income';
    state.formKind = isInc ? 'income' : 'expense';
    state.editingId = record ? record.id : null;
    if (isInc) state.formCat = record ? (SRC[record.source] ? record.source : 'autre')
      : (state.incFilter !== 'all' ? state.incFilter : 'skpro');
    else state.formCat = record ? record.category
      : (state.filter !== 'all' && !CAT[state.filter].legacy ? state.filter : 'dar');
    el.formTitle.textContent = isInc
      ? (record ? 'Bdel dakhel · Modifier' : 'Zid dakhel · Revenu')
      : (record ? 'Bdel masrouf · Modifier' : 'Zid masrouf · Ajouter');
    el.catLegend.textContent = isInc ? 'Masdar / Source' : 'Catégorie / Chkoun';
    el.noteLabel.innerHTML = isInc ? 'Titre / Note <small>(ex: chnou had l-flos)</small>' : 'Note <small>(ikhtiyari / optionnel)</small>';
    el.note.placeholder = isInc ? 'ex: Khlas, avance, commande…' : 'ex: T9adiya';
    el.saveBtn.textContent = record ? 'Sjjel tabdil · Enregistrer' : 'Sjjel · Enregistrer';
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
    renderNoteChips();
    el.dlg.showModal();
    // Focus synchronously inside the tap handler so Android opens the keyboard.
    el.amount.focus();
    if (record) el.amount.select();
  }

  async function saveForm() {
    const isInc = state.formKind === 'income';
    const amount = parseAmount(el.amount.value);
    if (!isFinite(amount) || amount <= 0) {
      el.amountErr.hidden = false;
      el.amount.focus();
      return;
    }
    let mazout = 0;
    if (!isInc && state.formCat === 'voiture' && String(el.mazout.value).trim() !== '') {
      mazout = parseAmount(el.mazout.value);
      if (!isFinite(mazout) || mazout < 0 || mazout > amount) {
        el.mazoutErr.hidden = false;
        el.mazout.focus();
        return;
      }
    }
    const date = /^\d{4}-\d{2}-\d{2}$/.test(el.date.value) ? el.date.value : todayISO();
    const now = Date.now();
    const list = listOf(state.formKind);
    const existing = state.editingId && list.find(x => x.id === state.editingId);
    const base = {
      id: existing ? existing.id : uid(),
      date,
      time: el.time.value || (existing && existing.time) || nowTime(),
      amount,
      note: el.note.value.trim().slice(0, 80),
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
    };
    const record = isInc
      ? { ...base, kind: 'income', source: SRC[state.formCat] ? state.formCat : 'autre' }
      : { ...base, kind: 'expense', category: state.formCat, mazout };

    if (existing) Object.assign(existing, record); else list.push(record);
    try {
      await Store.put(record);
    } catch (e) {
      showBanner('Ma t9ditch nsjjel (stockage plein ou bloqué). ' + (e && e.message ? e.message : ''));
    }
    showDate(date);
    el.dlg.close();
    markChanged();
    render();
    toast(existing ? 'Tbdel ✓' : isInc ? `Dkhel ${money(amount)} ✓` : `Tzad ${money(amount)} ✓`);
  }

  async function deleteCurrent() {
    const list = listOf(state.formKind);
    const idx = list.findIndex(x => x.id === state.editingId);
    if (idx < 0) return;
    const [removed] = list.splice(idx, 1);
    el.dlg.close();
    render();
    try { await Store.remove(removed.id); } catch (e) { showBanner('Erreur de suppression: ' + e.message); }
    markChanged();
    toast('Tmse7 · Supprimé', 'Rja3 · Annuler', async () => {
      listOf(removed.kind).push(removed);
      try { await Store.put(removed); } catch (e) { showBanner('Erreur: ' + e.message); }
      markChanged();
      render();
    });
  }

  // ---------- Export / Backup ----------
  function csvCell(v) {
    const s = String(v ?? '');
    return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  }
  const chrono = list => [...list].sort((a, b) => -byNewest(a, b));

  function buildCSV() {
    const lines = ['Date,Time,Category,Amount_DH,Mazout_DH,Note'];
    chrono(state.items).forEach(x => lines.push([
      x.date, x.time || '', (CAT[x.category] || CAT.autre).label, x.amount.toFixed(2),
      x.category === 'voiture' ? (x.mazout || 0).toFixed(2) : '', x.note || '',
    ].map(csvCell).join(',')));
    // BOM so Excel opens accents/Arabic correctly.
    return '﻿' + lines.join('\r\n') + '\r\n';
  }

  function buildIncomeCSV() {
    const lines = ['Date,Time,Source,Titre_Note,Amount_DH'];
    chrono(state.income).forEach(x => lines.push([
      x.date, x.time || '', (SRC[x.source] || SRC.autre).label, x.note || '', x.amount.toFixed(2),
    ].map(csvCell).join(',')));
    return '﻿' + lines.join('\r\n') + '\r\n';
  }

  function backupPayload() {
    return {
      app: APP, version: 4, exportedAt: new Date().toISOString(), currency: 'MAD',
      count: { expenses: state.items.length, income: state.income.length },
      expenses: [...state.items].sort(byNewest),
      income: [...state.income].sort(byNewest),
    };
  }

  function download(content, filename, mime) {
    const url = URL.createObjectURL(new Blob([content], { type: mime }));
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.rel = 'noopener';
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function shareOrDownload(content, filename, mime, title) {
    if (navigator.share && navigator.canShare && typeof File === 'function') {
      try {
        const file = new File([content], filename, { type: mime });
        if (navigator.canShare({ files: [file] })) {
          await navigator.share({ files: [file], title, text: title });
          return 'shared';
        }
      } catch (e) {
        if (e && e.name === 'AbortError') return 'cancelled';
        console.warn('Partage impossible, téléchargement à la place:', e);
      }
    }
    download(content, filename, mime);
    return 'downloaded';
  }

  const stamp = () => { const d = new Date(); return `${todayISO()}_${pad(d.getHours())}${pad(d.getMinutes())}`; };
  const hasData = () => state.items.length + state.income.length > 0;

  async function exportCSV(kind) {
    const list = kind === 'income' ? state.income : state.items;
    if (!list.length) return toast('Ma kayn walo bach n-exporter');
    const name = kind === 'income' ? 'madakhil' : 'masarif';
    const csv = kind === 'income' ? buildIncomeCSV() : buildCSV();
    const r = await shareOrDownload(csv, `${APP}_${name}_${stamp()}.csv`, 'text/csv', `${APP_NAME} — ${name} (CSV)`);
    if (r === 'downloaded') toast('CSV tsauvegarda f Téléchargements ✓');
  }

  async function exportJSON() {
    if (!hasData()) return toast('Ma kayn walo bach n-sauvegardi');
    download(JSON.stringify(backupPayload(), null, 2), `${APP}_backup_${stamp()}.json`, 'application/json');
    markBackedUp('json');
    toast('Backup tsauvegarda f Téléchargements ✓');
  }

  // One tap: open the Android share sheet with the backup attached (pick Gmail).
  // Chrome on Android won't share .json files, so the same JSON is offered as .json.txt;
  // "Restaurer JSON" accepts both.
  async function sendToGmail() {
    if (!hasData()) return toast('Ma kayn walo bach n-sauvegardi');
    const json = JSON.stringify(backupPayload(), null, 2);
    const name = `${APP}_backup_${stamp()}`;
    const subject = `${APP_NAME} · sauvegarde ${todayISO()}`;
    if (navigator.share && navigator.canShare && typeof File === 'function') {
      for (const [fname, mime] of [[`${name}.json`, 'application/json'], [`${name}.json.txt`, 'text/plain']]) {
        const file = new File([json], fname, { type: mime });
        if (!navigator.canShare({ files: [file] })) continue;
        try {
          await navigator.share({ files: [file], title: subject, text: subject });
          markBackedUp('gmail');
          toast('Sauvegarde tsiftat ✓');
        } catch (e) {
          if (!e || e.name !== 'AbortError') toast('Partage impossible: ' + (e && e.message ? e.message : ''));
        }
        return;
      }
    }
    // No file sharing here (e.g. desktop): download it, then open an email draft to attach it.
    download(json, `${name}.json`, 'application/json');
    markBackedUp('json');
    const body = `Zid l-fichier ${name}.json (f Téléchargements) b7al pièce jointe.`;
    window.open(`mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`, '_blank');
  }

  // Key or label (any case) → category key. Unknown values go to the "Autre (ancien)" bucket.
  const LABEL_TO_KEY = Object.fromEntries([
    ...[...CATEGORIES, ...LEGACY].flatMap(c => [[c.key, c.key], [c.label.toLowerCase(), c.key]]),
    ...Object.entries(CATEGORY_ALIASES),
  ]);
  const toCategoryKey = raw => LABEL_TO_KEY[String(raw ?? '').toLowerCase().trim()] || 'autre';

  function baseFields(r) {
    const amount = parseAmount(r.amount ?? r.Amount_DH);
    const date = String(r.date ?? r.Date ?? '');
    if (!isFinite(amount) || amount <= 0 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
    const time = String(r.time ?? r.Time ?? '');
    return {
      id: typeof r.id === 'string' && r.id ? r.id : uid(),
      date,
      time: /^\d{2}:\d{2}/.test(time) ? time.slice(0, 5) : '',
      amount,
      note: String(r.note ?? r.Note ?? '').slice(0, 80),
      createdAt: Number(r.createdAt) || Date.now(),
      updatedAt: Number(r.updatedAt) || Date.now(),
    };
  }

  // Validates and upgrades any stored/imported expense (old versions included).
  function normalizeRecord(r) {
    if (!r || typeof r !== 'object') return null;
    const b = baseFields(r);
    if (!b) return null;
    const category = toCategoryKey(r.category ?? r.Category);
    let mazout = category === 'voiture' ? parseAmount(r.mazout ?? r.Mazout_DH) : 0;
    if (!isFinite(mazout) || mazout < 0) mazout = 0;
    return { ...b, kind: 'expense', category, mazout: Math.min(mazout, b.amount) };
  }

  function normalizeIncome(r) {
    if (!r || typeof r !== 'object') return null;
    const b = baseFields(r);
    if (!b) return null;
    if (!b.note && r.Titre_Note) b.note = String(r.Titre_Note).slice(0, 80);
    const raw = String(r.source ?? r.Source ?? '').trim();
    const key = raw.toLowerCase().replace(/[\s-]/g, '');
    // Known sources stay; entries without one count as SKPro if their title says so, else Autre.
    const source = SRC[key] ? key : /sk\s*-?\s*pro/i.test(b.note) ? 'skpro' : 'autre';
    // An old source name (Mbi3a, Salaire…) becomes the title when there is none.
    const note = b.note || (SRC[key] ? '' : OLD_SOURCES[key] || raw.slice(0, 80));
    return { ...b, kind: 'income', source, note };
  }

  const normalizeAny = r => (r && r.kind === 'income') ? normalizeIncome(r) : normalizeRecord(r);

  async function restoreJSON(file) {
    let data;
    try { data = JSON.parse(await file.text()); }
    catch { return toast('Had l-fichier machi JSON sa7i7'); }
    let rawExp = [], rawInc = [];
    if (Array.isArray(data)) rawExp = data;
    else if (data && (Array.isArray(data.expenses) || Array.isArray(data.income))) {
      rawExp = Array.isArray(data.expenses) ? data.expenses : [];
      rawInc = Array.isArray(data.income) ? data.income : [];
    } else return toast('Ma l9itch les données f had l-fichier');

    const records = [...rawExp.map(normalizeAny), ...rawInc.map(normalizeIncome)].filter(Boolean);
    const skipped = rawExp.length + rawInc.length - records.length;
    if (!records.length) return toast('Ma kayn 7ta ligne valide');
    const nInc = records.filter(r => r.kind === 'income').length;
    if (!confirm(`Restaurer ${records.length - nInc} masarif + ${nInc} madakhil${skipped ? ` (${skipped} ignorée(s))` : ''} ?\nLi 3ndhom nafs l-ID ghadi ytbedlo.`)) return;

    const merge = (list, kind) => {
      const map = new Map(list.map(x => [x.id, x]));
      records.filter(r => r.kind === kind).forEach(r => map.set(r.id, r));
      return [...map.values()];
    };
    state.items = merge(state.items, 'expense');
    state.income = merge(state.income, 'income');
    try { await Store.putMany(records); }
    catch (e) { return showBanner('Erreur de restauration: ' + e.message); }
    const newest = records.slice().sort(byNewest)[0];
    if (newest) showDate(newest.date);
    markChanged();
    render(); updateBackupStats();
    toast(`Trestauraw ${records.length} ✓`);
  }

  // ---------- Backup reminder & auto-backup ----------
  let sending = false;
  let autoTimer;

  const hookReady = () => /^https:\/\/script\.google(usercontent)?\.com\//.test(prefs.hookUrl || '') && !!prefs.hookToken;
  const daysSince = ts => Math.floor((Date.now() - ts) / DAY_MS);

  function markChanged() {
    prefs.changes = (prefs.changes || 0) + 1;
    savePrefs();
    clearTimeout(autoTimer);
    autoTimer = setTimeout(() => autoBackup('change'), 5000);
  }

  function markBackedUp(how) {
    prefs.lastBackupAt = Date.now();
    prefs.lastBackupHow = how;
    prefs.changes = 0;
    prefs.pending = false;
    savePrefs();
    updateBackupBanner();
    updateBackupStats();
  }

  // A backup is due when there is something new and the chosen delay (or change count) is reached.
  function isDue() {
    if (!hasData()) return false;
    if (prefs.lastBackupAt && !prefs.changes) return false; // nothing new since the last backup
    const every = Number(prefs.backupEvery || 0);
    const byTime = every > 0 && (!prefs.lastBackupAt || Date.now() - prefs.lastBackupAt >= every * DAY_MS);
    const after = Number(prefs.hookAfter || 0);
    const byChanges = hookReady() && after > 0 && (prefs.changes || 0) >= after;
    return byTime || byChanges;
  }

  function updateBackupBanner() {
    const due = isDue();
    el.backupDot.hidden = !due;
    // With a working webhook the app sends by itself; only nag when it can't.
    const hookFailing = prefs.hookStatus && !prefs.hookStatus.ok;
    const show = due && (!hookReady() || prefs.pending || hookFailing);
    el.backupBanner.hidden = !show;
    if (!show) return;
    if (hookReady() && !navigator.onLine) {
      el.backupBannerText.textContent = '⏳ Sauvegarde auto en attente — ghadi tsift mlli yrja3 internet.';
    } else if (prefs.lastBackupAt) {
      const d = daysSince(prefs.lastBackupAt);
      el.backupBannerText.textContent = `⚠ Akher sauvegarde: ${d === 0 ? 'lyoum' : d === 1 ? 'hier' : `${d} jours`}. Sift wa7da jdida.`;
    } else {
      el.backupBannerText.textContent = '⚠ Mazal ma dertich sauvegarde.';
    }
  }

  function updateBackupStats() {
    const mode = { idb: 'IndexedDB', local: 'localStorage', memory: 'mémoire (temporaire!)' }[Store.mode];
    el.backupStats.textContent = `${plural(state.items.length)} · ${pluralInc(state.income.length)} · stockage: ${mode}`;
    const how = { json: 'téléchargée', gmail: 'partagée (Gmail)', auto: 'auto (Apps Script)' }[prefs.lastBackupHow] || '';
    el.lastBackupText.textContent = prefs.lastBackupAt
      ? `Dernière sauvegarde: ${fmtWhen(prefs.lastBackupAt)} ${how ? '· ' + how : ''}${prefs.changes ? ` · ${prefs.changes} changement(s) depuis` : ''}`
      : 'Aucune sauvegarde pour l’instant.';
    el.everySel.value = String(prefs.backupEvery || 0);
    el.hookAfter.value = String(prefs.hookAfter || 0);
    if (document.activeElement !== el.hookUrl) el.hookUrl.value = prefs.hookUrl || '';
    if (document.activeElement !== el.hookToken) el.hookToken.value = prefs.hookToken || '';
    let st;
    if (!prefs.hookUrl && !prefs.hookToken) st = 'Non configuré.';
    else if (!hookReady()) st = '⚠ L-URL khass tbda b https://script.google.com/… w l-code secret khasso ykoun.';
    else if (sending) st = '⏳ Envoi en cours…';
    else if (!prefs.hookStatus) st = 'Configuré. Brek 3la « Tester » bach tjarrab.';
    else st = `${prefs.hookStatus.ok ? '✓' : '✗'} ${fmtWhen(prefs.hookStatus.at)} — ${prefs.hookStatus.msg}`;
    if (hookReady() && prefs.pending && !sending) st += ' · en attente';
    el.hookStatus.textContent = st;
  }

  // Sends the full backup to the user's own Google Apps Script, which emails it to their Gmail.
  // Runs only while the app is open (on open, when coming back online, a few seconds after changes).
  async function autoBackup(reason) {
    if (!hookReady() || sending) return;
    const manual = reason === 'manual';
    if (!manual && !isDue()) return;
    if (manual && !hasData()) return toast('Ma kayn walo bach n-sauvegardi');
    if (!navigator.onLine) {
      prefs.pending = true; savePrefs(); updateBackupBanner(); updateBackupStats();
      if (manual) toast('Ma kaynch internet — ghadi tsift mn b3d');
      return;
    }
    // After a failure, wait 10 minutes before retrying on its own.
    if (!manual && prefs.hookStatus && !prefs.hookStatus.ok && Date.now() - prefs.hookStatus.at < 10 * 60 * 1000) return;

    sending = true; updateBackupStats();
    let ok = false, msg = '';
    try {
      const body = JSON.stringify({
        token: prefs.hookToken, app: APP, reason,
        backup: backupPayload(), csv: buildCSV(), csvIncome: buildIncomeCSV(),
      });
      // text/plain keeps this a "simple" request (no CORS preflight), which Apps Script needs.
      const res = await fetch(prefs.hookUrl, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body });
      const data = await res.json().catch(() => null);
      if (data && data.ok) { ok = true; msg = `Email tsift l ${data.to || 'Gmail'}`; }
      else msg = data && data.error ? `Erreur script: ${data.error}` : `Réponse inattendue (${res.status})`;
    } catch (e) {
      msg = 'Ma wselch l Google (internet / URL)';
    }
    sending = false;
    prefs.hookStatus = { ok, msg, at: Date.now() };
    if (ok) markBackedUp('auto');
    else { prefs.pending = true; savePrefs(); }
    updateBackupBanner(); updateBackupStats();
    if (manual || ok) toast(ok ? 'Sauvegarde auto tsiftat l Gmail ✓' : msg);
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
    el.viewTabs.addEventListener('click', e => {
      const b = e.target.closest('[data-view]'); if (!b) return;
      if (state.view !== b.dataset.view) state.query = ''; // each view starts without a word filter
      state.view = b.dataset.view;
      render();
    });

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
      // Every period starts from today / the current month.
      state.day = todayISO();
      state.month = monthOf(state.day);
      state.period = b.dataset.period;
      render();
    });

    const setFilter = f => { if (state.view === 'inc') state.incFilter = f; else state.filter = f; render(); };
    const currentFilter = () => state.view === 'inc' ? state.incFilter : state.filter;
    el.search.addEventListener('input', () => { state.query = el.search.value; render(); });
    el.searchClear.addEventListener('click', () => { state.query = ''; el.search.value = ''; render(); el.search.focus(); });
    el.chips.addEventListener('click', e => { const b = e.target.closest('[data-filter]'); if (b) setFilter(b.dataset.filter); });
    el.catTotals.addEventListener('click', e => { const b = e.target.closest('[data-cat]'); if (b) setFilter(currentFilter() === b.dataset.cat ? 'all' : b.dataset.cat); });

    el.list.addEventListener('click', e => {
      const b = e.target.closest('.item'); if (!b) return;
      const rec = listOf(b.dataset.kind).find(x => x.id === b.dataset.id);
      if (rec) openForm(rec);
    });

    el.addBtn.addEventListener('click', () => openForm(null, state.view === 'inc' ? 'income' : 'expense'));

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

    el.noteChips.addEventListener('click', e => { const b = e.target.closest('[data-note]'); if (b) el.note.value = b.dataset.note; });

    el.amount.addEventListener('input', () => { el.amountErr.hidden = true; });
    el.form.addEventListener('submit', e => { e.preventDefault(); saveForm(); });
    el.delBtn.addEventListener('click', deleteCurrent);

    // Backup sheet
    el.backupBtn.addEventListener('click', () => { updateBackupStats(); el.backupDlg.showModal(); });
    el.backupBannerBtn.addEventListener('click', sendToGmail);
    el.gmailBtn.addEventListener('click', sendToGmail);
    el.jsonBtn.addEventListener('click', exportJSON);
    el.csvBtn.addEventListener('click', () => exportCSV('expense'));
    el.csvIncBtn.addEventListener('click', () => exportCSV('income'));
    el.restore.addEventListener('change', async () => {
      const f = el.restore.files && el.restore.files[0];
      el.restore.value = '';
      if (f) await restoreJSON(f);
    });
    el.everySel.addEventListener('change', () => { prefs.backupEvery = Number(el.everySel.value); savePrefs(); updateBackupBanner(); updateBackupStats(); });
    el.hookAfter.addEventListener('change', () => { prefs.hookAfter = Number(el.hookAfter.value); savePrefs(); updateBackupBanner(); });
    const saveHook = () => {
      const url = el.hookUrl.value.trim(), token = el.hookToken.value.trim();
      if (url === (prefs.hookUrl || '') && token === (prefs.hookToken || '')) return;
      prefs.hookUrl = url;
      prefs.hookToken = token;
      prefs.hookStatus = null;
      savePrefs(); updateBackupStats(); updateBackupBanner();
    };
    el.hookUrl.addEventListener('change', saveHook);
    el.hookToken.addEventListener('change', saveHook);
    el.hookTest.addEventListener('click', () => {
      saveHook();
      if (!hookReady()) return toast('Kmmel l-URL (script.google.com) w l-code secret');
      autoBackup('manual');
    });

    // Close buttons + tap outside to close
    document.querySelectorAll('dialog').forEach(d => {
      d.addEventListener('click', e => { if (e.target === d || e.target.closest('[data-close]')) d.close(); });
    });

    let themeIdx = Math.max(0, THEMES.indexOf(prefs.theme || 'auto'));
    applyTheme(THEMES[themeIdx]);
    el.themeBtn.addEventListener('click', () => {
      themeIdx = (themeIdx + 1) % THEMES.length;
      prefs.theme = THEMES[themeIdx]; savePrefs();
      applyTheme(prefs.theme);
      toast(el.themeBtn.title);
    });

    // Coming back to the app: follow today if the date changed, and try a pending auto-backup.
    let lastToday = todayISO();
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      const t = todayISO();
      if (t !== lastToday && !isMonthly(state.period) && state.day === lastToday) { state.day = t; state.month = monthOf(t); }
      lastToday = t;
      render();
      autoBackup('open');
    });
    window.addEventListener('online', () => { updateBackupBanner(); autoBackup('online'); });
    window.addEventListener('offline', updateBackupBanner);
  }

  // ---------- Boot ----------
  async function start() {
    bind();
    await Store.init();
    if (Store.mode === 'local') showBanner('IndexedDB ma khdamach — kansta3mlo localStorage. Dir sauvegarde JSON men w9t l-w9t.');
    if (Store.mode === 'memory') showBanner('⚠ Stockage bloqué f had l-navigateur: les données ghadi ytmse7o mlli tsedd. Dir sauvegarde JSON!');
    try {
      const raw = await Store.getAll();
      const migrated = [];
      raw.forEach(r => {
        const n = normalizeAny(r);
        if (!n) return;
        if (n.kind === 'income') state.income.push(n); else state.items.push(n);
        // Save upgraded records once (e.g. "divers" → "voiture", missing kind/mazout fields).
        if (n.kind !== r.kind || n.category !== r.category || (n.mazout ?? 0) !== (r.mazout ?? 0)
          || n.source !== r.source || (n.note || '') !== (r.note || '')) migrated.push(n);
      });
      if (migrated.length) await Store.putMany(migrated);
    } catch (e) {
      showBanner('Ma t9ditch n9ra les données: ' + e.message);
    }
    render();
    setTimeout(() => autoBackup('start'), 2500);

    if ('serviceWorker' in navigator && /^https?:$/.test(location.protocol)) {
      navigator.serviceWorker.register('sw.js').catch(err => console.warn('SW:', err));
    }
  }

  start();
})();
