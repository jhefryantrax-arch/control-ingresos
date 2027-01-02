(() => {
  'use strict';

  const STORAGE_KEY = 'control_ingresos_pwa_v1';
  const MONTHS = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
  ];
  const MONTHS_SHORT = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
  const WEEKDAYS_FULL = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];

  const CATEGORIES = {
    income: ['Propina', 'Venta extra', 'Bono', 'Reembolso', 'Comisión', 'Otro ingreso'],
    expense: ['Transporte', 'Comida', 'Insumos', 'Servicios', 'Alquiler', 'Personal', 'Otro gasto']
  };

  // Fechas y avisos siempre en hora de Perú (UTC-5, sin horario de verano)
  const PERU_OFFSET_HOURS = 5;
  function peruNow(ms = Date.now()) {
    const p = new Date(ms - PERU_OFFSET_HOURS * 3600000);
    return new Date(p.getUTCFullYear(), p.getUTCMonth(), p.getUTCDate());
  }

  const todayObj = peruNow();
  const TODAY_KEY = toDateKey(todayObj.getFullYear(), todayObj.getMonth(), todayObj.getDate());

  const state = {
    currency: 'S/ ',
    theme: 'auto', // 'auto' | 'light' | 'dark'
    viewYear: todayObj.getFullYear(),
    viewMonth: todayObj.getMonth(),
    selectedDate: TODAY_KEY,
    daily: {},
    transactions: [],
    agenda: [],
    // Propio de cada dispositivo: no se incluye en el respaldo JSON
    reminders: { enabled: false, dailyTime: '20:00', agendaTime: '09:00' },
    isDemo: false,
    demoBannerDismissed: false,
    installBannerDismissed: false
  };

  // Días de anticipación para avisar de un cobro / pago
  const AGENDA_SOON_DAYS = 7;

  let highlightedWeekIndex = null;
  let agendaKind = 'pay';
  // Día en que se ocultó el aviso de ingresos: se guarda para que siga oculto al volver a abrir la app
  const BANNER_HIDDEN_KEY = 'control_ingresos_aviso_oculto_v1';
  let dailyBannerHiddenOn = '';
  try { dailyBannerHiddenOn = localStorage.getItem(BANNER_HIDDEN_KEY) || ''; } catch (_) {}
  let reminderSyncTimer = null;
  let txType = 'expense';
  let modalTxType = 'expense';
  let txFilterType = 'all';
  let editingTxId = null;
  let undoSnapshot = null;
  let toastActionCb = null;
  let toastTimer = null;
  let confirmCallback = null;
  let deferredInstallPrompt = null;
  let swRegistration = null;

  // Helpers
  function round2(n) {
    const val = Number(n) || 0;
    const r = Math.round((val + Number.EPSILON) * 100) / 100;
    return Object.is(r, -0) ? 0 : r;
  }

  function parseAmount(raw) {
    if (typeof raw !== 'string') return NaN;
    let cleaned = raw.trim().replace(/\s+/g, '');
    if (!cleaned) return NaN;
    if (cleaned.includes(',') && cleaned.includes('.')) {
      if (cleaned.lastIndexOf(',') > cleaned.lastIndexOf('.')) {
        cleaned = cleaned.replace(/\./g, '').replace(',', '.');
      } else {
        cleaned = cleaned.replace(/,/g, '');
      }
    } else if (cleaned.includes(',')) {
      const parts = cleaned.split(',');
      if (parts.length === 2 && parts[1].length <= 2) {
        cleaned = cleaned.replace(',', '.');
      } else {
        cleaned = cleaned.replace(/,/g, '');
      }
    }
    const n = Number(cleaned);
    return Number.isFinite(n) ? round2(n) : NaN;
  }

  function toDateKey(year, monthIndex, day) {
    return `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  }

  function parseDateKey(key) {
    const [y, m, d] = key.split('-').map(Number);
    return { year: y, month: m - 1, day: d };
  }

  function shiftDateKey(key, deltaDays) {
    const { year, month, day } = parseDateKey(key);
    const dt = new Date(year, month, day + deltaDays);
    return toDateKey(dt.getFullYear(), dt.getMonth(), dt.getDate());
  }

  function formatLongDate(key) {
    const { year, month, day } = parseDateKey(key);
    const dt = new Date(year, month, day);
    return `${WEEKDAYS_FULL[dt.getDay()]}, ${day} de ${MONTHS[month].toLowerCase()} de ${year}`;
  }

  function formatShortDate(key) {
    const { year, month, day } = parseDateKey(key);
    return `${day} ${MONTHS_SHORT[month].toLowerCase()} ${year}`;
  }

  function fmtMoney(amount, opts = {}) {
    const val = round2(amount);
    const abs = Math.abs(val);
    const formatted = abs.toLocaleString('en-US', {
      minimumFractionDigits: opts.compact && Number.isInteger(abs) ? 0 : 2,
      maximumFractionDigits: 2
    });
    const sign = val < 0 ? '−' : (opts.showPlus && val > 0 ? '+' : '');
    const prefix = opts.noCurrency ? '' : state.currency;
    return `${sign}${prefix}${formatted}`;
  }

  function fmtCompact(amount) {
    const val = round2(amount);
    const abs = Math.abs(val);
    const sign = val < 0 ? '−' : '';
    if (abs >= 10000) return `${sign}${(abs / 1000).toFixed(1).replace(/\.0$/, '')}k`;
    return `${sign}${abs.toLocaleString('en-US', { minimumFractionDigits: Number.isInteger(abs) ? 0 : 2, maximumFractionDigits: 2 })}`;
  }

  function uid() {
    return 'tx_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function escapeHtml(str) {
    return String(str || '').replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[ch]));
  }

  function isAndroidApk() {
    return typeof window.AndroidBridge === 'object' && window.AndroidBridge !== null;
  }

  function isStandalone() {
    return isAndroidApk() || window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
  }

  // Theme management
  function applyTheme() {
    const root = document.documentElement;
    const icon = document.getElementById('themeIcon');
    if (state.theme === 'light') {
      root.setAttribute('data-theme', 'light');
      icon.textContent = '☀';
    } else if (state.theme === 'dark') {
      root.setAttribute('data-theme', 'dark');
      icon.textContent = '☾';
    } else {
      root.removeAttribute('data-theme');
      icon.textContent = '◐';
    }
    const darkPref = window.matchMedia('(prefers-color-scheme: dark)').matches;
    const isDark = state.theme === 'dark' || (state.theme === 'auto' && darkPref);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      metaTheme.setAttribute('content', isDark ? '#0b1117' : '#0d9488');
    }
    if (isAndroidApk() && typeof window.AndroidBridge.setSystemTheme === 'function') {
      const paintSystemBars = () => { try { window.AndroidBridge.setSystemTheme(isDark); } catch (_) {} };
      // Durante la animación de apertura, las barras de Android siguen oscuras
      if (document.documentElement.classList.contains('splashing')) window.addEventListener('splashend', paintSystemBars, { once: true });
      else paintSystemBars();
    }
  }

  function cycleTheme() {
    const order = ['auto', 'light', 'dark'];
    const labels = { auto: 'Tema automático', light: 'Tema claro', dark: 'Tema oscuro' };
    const nextIdx = (order.indexOf(state.theme) + 1) % order.length;
    state.theme = order[nextIdx];
    applyTheme();
    saveState();
    showToast(labels[state.theme]);
  }

  // Persistence
  function saveState() {
    try {
      const serialized = JSON.stringify({
        currency: state.currency,
        theme: state.theme,
        daily: state.daily,
        transactions: state.transactions,
        agenda: state.agenda,
        reminders: state.reminders,
        isDemo: state.isDemo,
        demoBannerDismissed: state.demoBannerDismissed,
        installBannerDismissed: state.installBannerDismissed
      });
      localStorage.setItem(STORAGE_KEY, serialized);
      if (isAndroidApk() && typeof window.AndroidBridge.saveBackup === 'function') {
        try { window.AndroidBridge.saveBackup(serialized); } catch (_) {}
      }
    } catch (_) {
      // Ignore storage failures
    }
    queueReminderSync();
    queueCloudSave();
  }

  function loadState() {
    try {
      let raw = localStorage.getItem(STORAGE_KEY);
      if (!raw && isAndroidApk() && typeof window.AndroidBridge.loadBackup === 'function') {
        const mirror = window.AndroidBridge.loadBackup();
        if (mirror && mirror.trim().startsWith('{')) {
          raw = mirror;
          localStorage.setItem(STORAGE_KEY, mirror);
        }
      }
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.currency === 'string') state.currency = parsed.currency;
        if (['auto', 'light', 'dark'].includes(parsed.theme)) state.theme = parsed.theme;
        if (parsed.daily && typeof parsed.daily === 'object') state.daily = parsed.daily;
        if (Array.isArray(parsed.transactions)) state.transactions = parsed.transactions;
        state.agenda = sanitizeAgenda(parsed.agenda);
        state.reminders = sanitizeReminders(parsed.reminders);
        state.isDemo = Boolean(parsed.isDemo);
        state.demoBannerDismissed = Boolean(parsed.demoBannerDismissed);
        state.installBannerDismissed = Boolean(parsed.installBannerDismissed);
        return true;
      }
    } catch (_) {
      // Ignore corrupted data
    }
    return false;
  }

  function buildDemoData() {
    const y = todayObj.getFullYear();
    const m = todayObj.getMonth();
    const daily = {};
    const transactions = [];
    let idCounter = 1;

    const sampleMonthDays = (year, month, baseMin, baseMax, maxDay) => {
      const daysInMonth = new Date(year, month + 1, 0).getDate();
      const limit = maxDay ? Math.min(maxDay, daysInMonth) : daysInMonth;
      for (let d = 1; d <= limit; d++) {
        const dow = new Date(year, month, d).getDay();
        if (dow === 0) continue;
        const seed = ((year * 31 + (month + 1) * 17 + d * 13) % 100) / 100;
        const amount = Math.round((baseMin + (baseMax - baseMin) * seed) / 5) * 5;
        daily[toDateKey(year, month, d)] = { amount, note: dow === 6 ? 'Buen movimiento de sábado' : '' };
      }
    };

    for (let mo = 0; mo <= m; mo++) {
      const isCur = mo === m;
      const maxD = isCur ? todayObj.getDate() : undefined;
      const seasonal = mo === 11 ? 30 : (mo % 3 === 0 ? 15 : 0);
      sampleMonthDays(y, mo, 120 + seasonal, 280 + seasonal, maxD);

      const addTx = (day, type, amount, desc, category) => {
        const daysInM = new Date(y, mo + 1, 0).getDate();
        const safeDay = Math.min(day, maxD || daysInM);
        if (safeDay < 1) return;
        transactions.push({
          id: `demo_${idCounter++}`,
          date: toDateKey(y, mo, safeDay),
          type,
          amount,
          desc,
          category
        });
      };

      if (isCur) {
        addTx(2, 'expense', 380, 'Pago de insumos del mes', 'Insumos');
        addTx(4, 'income', 95, 'Propinas fin de semana', 'Propina');
        addTx(7, 'expense', 68.5, 'Gasolina y movilidad', 'Transporte');
        addTx(10, 'income', 140, 'Venta extra a cliente', 'Venta extra');
        addTx(12, 'expense', 120, 'Servicio de internet y celular', 'Servicios');
        addTx(15, 'expense', 42, 'Almuerzo de trabajo', 'Comida');
        addTx(18, 'income', 180, 'Bono por meta cumplida', 'Bono');
        addTx(20, 'expense', 85, 'Materiales adicionales', 'Insumos');
      } else {
        addTx(3, 'expense', 320 + (mo % 4) * 40, 'Reposición de insumos', 'Insumos');
        addTx(9, 'income', 110 + (mo % 3) * 35, 'Trabajo / venta extra', 'Venta extra');
        addTx(16, 'expense', 140 + (mo % 2) * 30, 'Servicios y transporte', 'Servicios');
        if (mo % 2 === 1) {
          addTx(22, 'income', 90, 'Propinas y comisiones', 'Propina');
        }
      }
    }

    state.daily = daily;
    state.transactions = transactions;
    state.isDemo = true;
    state.demoBannerDismissed = false;
    saveState();
  }

  // Aggregation (Single source of truth)
  function getDaySummary(dateKey) {
    const baseEntry = state.daily[dateKey];
    const base = baseEntry ? round2(baseEntry.amount) : 0;
    const note = baseEntry?.note || '';
    const txs = state.transactions.filter((t) => t.date === dateKey);
    let extra = 0;
    let expense = 0;
    for (const t of txs) {
      if (t.type === 'income') extra += Number(t.amount) || 0;
      else expense += Number(t.amount) || 0;
    }
    extra = round2(extra);
    expense = round2(expense);
    const totalIncome = round2(base + extra);
    const net = round2(totalIncome - expense);
    const hasActivity = Boolean(base !== 0 || txs.length > 0 || note);
    return { dateKey, base, note, extra, expense, totalIncome, net, txs, hasActivity };
  }

  function getMonthWeeks(year, month) {
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const weeks = [];
    let currentDays = [];

    for (let d = 1; d <= daysInMonth; d++) {
      const dt = new Date(year, month, d);
      const monIndex = (dt.getDay() + 6) % 7;
      if (monIndex === 0 && currentDays.length > 0) {
        weeks.push(currentDays);
        currentDays = [];
      }
      currentDays.push(d);
    }
    if (currentDays.length > 0) weeks.push(currentDays);

    return weeks.map((days, idx) => {
      let base = 0, extra = 0, expense = 0, activeDays = 0, txCount = 0;
      for (const d of days) {
        const s = getDaySummary(toDateKey(year, month, d));
        base += s.base;
        extra += s.extra;
        expense += s.expense;
        txCount += s.txs.length;
        if (s.base !== 0 || s.txs.length > 0) activeDays++;
      }
      base = round2(base);
      extra = round2(extra);
      expense = round2(expense);
      const totalIncome = round2(base + extra);
      const net = round2(totalIncome - expense);
      const first = days[0];
      const last = days[days.length - 1];
      const rangeLabel = first === last
        ? `${first} ${MONTHS_SHORT[month].toLowerCase()}`
        : `${first}–${last} ${MONTHS_SHORT[month].toLowerCase()}`;
      return { index: idx, number: idx + 1, days, rangeLabel, base, extra, expense, totalIncome, net, activeDays, txCount };
    });
  }

  function getMonthSummary(year, month) {
    const weeks = getMonthWeeks(year, month);
    let base = 0, extra = 0, expense = 0, activeDays = 0, txCount = 0, expenseCount = 0;
    const prefix = `${year}-${String(month + 1).padStart(2, '0')}-`;
    for (const t of state.transactions) {
      if (t.date.startsWith(prefix) && t.type === 'expense') expenseCount++;
    }
    for (const w of weeks) {
      base += w.base;
      extra += w.extra;
      expense += w.expense;
      activeDays += w.activeDays;
      txCount += w.txCount;
    }
    base = round2(base);
    extra = round2(extra);
    expense = round2(expense);
    const totalIncome = round2(base + extra);
    const net = round2(totalIncome - expense);
    return { year, month, weeks, base, extra, expense, totalIncome, net, activeDays, txCount, expenseCount };
  }

  function getYearSummary(year) {
    const months = [];
    let base = 0, extra = 0, expense = 0, activeMonths = 0, activeDays = 0, expenseCount = 0;
    let bestMonth = null;

    for (let m = 0; m < 12; m++) {
      const ms = getMonthSummary(year, m);
      months.push(ms);
      base += ms.base;
      extra += ms.extra;
      expense += ms.expense;
      activeDays += ms.activeDays;
      expenseCount += ms.expenseCount;
      if (ms.activeDays > 0) {
        activeMonths++;
        if (!bestMonth || ms.net > bestMonth.net) bestMonth = ms;
      }
    }
    base = round2(base);
    extra = round2(extra);
    expense = round2(expense);
    const totalIncome = round2(base + extra);
    const net = round2(totalIncome - expense);
    const avgActiveMonth = activeMonths > 0 ? round2(net / activeMonths) : 0;

    return { year, months, base, extra, expense, totalIncome, net, activeMonths, activeDays, expenseCount, bestMonth, avgActiveMonth };
  }

  // Toast & Confirm
  function showToast(msg, actionLabel = '', actionFn = null, duration = 2800) {
    const el = document.getElementById('toast');
    const text = document.getElementById('toastText');
    const btn = document.getElementById('toastUndoBtn');
    text.textContent = msg;
    toastActionCb = actionFn;
    if (actionLabel && actionFn) {
      btn.textContent = actionLabel;
      btn.classList.remove('hidden');
    } else {
      btn.classList.add('hidden');
    }
    el.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.classList.add('hidden');
      toastActionCb = null;
    }, duration);
  }

  function openConfirm(title, body, onConfirm) {
    document.getElementById('confirmTitle').textContent = title;
    document.getElementById('confirmBody').textContent = body;
    confirmCallback = onConfirm;
    document.getElementById('confirmOverlay').classList.remove('hidden');
  }

  function closeConfirm() {
    document.getElementById('confirmOverlay').classList.add('hidden');
    confirmCallback = null;
  }

  function updateInstallUI() {
    const installed = isStandalone();
    const headerBtn = document.getElementById('installHeaderBtn');
    const banner = document.getElementById('installBanner');
    const menuBtn = document.getElementById('installMenuBtn');

    if (installed) {
      headerBtn.classList.add('hidden');
      banner.classList.add('hidden');
      menuBtn.classList.add('hidden');
      return;
    }

    menuBtn.classList.remove('hidden');
    if (deferredInstallPrompt) {
      headerBtn.classList.remove('hidden');
      banner.classList.toggle('hidden', state.installBannerDismissed);
    } else {
      headerBtn.classList.add('hidden');
      banner.classList.add('hidden');
    }
  }

  async function triggerInstall() {
    if (deferredInstallPrompt) {
      deferredInstallPrompt.prompt();
      const choice = await deferredInstallPrompt.userChoice;
      deferredInstallPrompt = null;
      if (choice && choice.outcome === 'accepted') {
        showToast('Instalando Mis Ingresos...');
      }
      updateInstallUI();
    } else {
      document.getElementById('iosModalOverlay').classList.remove('hidden');
    }
  }

  function updateOfflineBanner() {
    document.getElementById('offlineBanner').classList.toggle('hidden', navigator.onLine);
  }

  // UI helpers
  function initMonthSelect() {
    document.getElementById('monthSelect').innerHTML =
      MONTHS.map((m, i) => `<option value="${i}">${m}</option>`).join('');
  }

  function populateCategorySelect(selectEl, type, selectedVal = '') {
    const cats = CATEGORIES[type];
    selectEl.innerHTML = cats.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join('');
    if (selectedVal && cats.includes(selectedVal)) selectEl.value = selectedVal;
  }

  function updateTypeToggleUI(type, incBtn, expBtn) {
    incBtn.className = type === 'income' ? 'type-btn is-income-active' : 'type-btn';
    expBtn.className = type === 'expense' ? 'type-btn is-expense-active' : 'type-btn';
  }

  // Render
  function renderAll() {
    const monthSum = getMonthSummary(state.viewYear, state.viewMonth);
    const yearSum = getYearSummary(state.viewYear);

    document.getElementById('headerYearLabel').textContent = state.viewYear;
    document.getElementById('annualYearLabel').textContent = state.viewYear;
    document.getElementById('monthSelect').value = String(state.viewMonth);
    document.getElementById('currencySelect').value = state.currency;
    document.getElementById('modalCurrencyPrefix').textContent = state.currency.trim();
    document.getElementById('demoBanner').classList.toggle('hidden', !(state.isDemo && !state.demoBannerDismissed));

    const monthName = MONTHS[state.viewMonth];
    document.getElementById('kpiMonthNetLabel').textContent = `Neto de ${monthName.toLowerCase()}`;
    const kpiNet = document.getElementById('kpiMonthNetValue');
    kpiNet.textContent = fmtMoney(monthSum.net);
    kpiNet.className = `kpi-value tabular ${monthSum.net < 0 ? 'text-error' : ''}`;
    document.getElementById('kpiMonthNetSub').textContent = `${monthSum.activeDays} ${monthSum.activeDays === 1 ? 'día' : 'días'} con registro`;

    document.getElementById('kpiMonthIncValue').textContent = fmtMoney(monthSum.totalIncome);
    document.getElementById('kpiMonthIncSub').textContent = `Base ${fmtMoney(monthSum.base, { compact: true })} + Extra ${fmtMoney(monthSum.extra, { compact: true })}`;

    document.getElementById('kpiMonthExpValue').textContent = fmtMoney(monthSum.expense);
    document.getElementById('kpiMonthExpSub').textContent = `${monthSum.expenseCount} ${monthSum.expenseCount === 1 ? 'gasto' : 'gastos'} en ${monthName.toLowerCase()}`;

    document.getElementById('kpiYearNetLabel').textContent = `Ingreso neto anual ${state.viewYear}`;
    const kpiYear = document.getElementById('kpiYearNetValue');
    kpiYear.textContent = fmtMoney(yearSum.net);
    kpiYear.className = `kpi-value tabular ${yearSum.net < 0 ? 'text-error' : ''}`;
    document.getElementById('kpiYearNetSub').textContent = `Prom. mensual: ${fmtMoney(yearSum.avgActiveMonth, { compact: true })}`;

    renderCalendar(monthSum);
    renderWeeks(monthSum);
    renderAgenda();
    renderDailyBanner();
    renderTransactionsList();
    renderAnnual(yearSum);
  }

  // Agenda de próximos cobros / pagos
  function sanitizeAgenda(list) {
    if (!Array.isArray(list)) return [];
    return list
      .filter((a) => a && typeof a === 'object' && /^\d{4}-\d{2}-\d{2}$/.test(a.date) && String(a.title || '').trim())
      .map((a) => ({
        id: String(a.id || uid()),
        date: a.date,
        title: String(a.title).trim(),
        kind: a.kind === 'collect' ? 'collect' : 'pay',
        amount: Number(a.amount) > 0 ? round2(a.amount) : null,
        done: Boolean(a.done)
      }));
  }

  // Se calcula en cada uso: la app puede quedar abierta de un día para otro
  function currentDateKey(ms) {
    const now = peruNow(ms);
    return toDateKey(now.getFullYear(), now.getMonth(), now.getDate());
  }

  function daysUntil(dateKey) {
    const toUtc = (key) => {
      const { year, month, day } = parseDateKey(key);
      return Date.UTC(year, month, day);
    };
    return Math.round((toUtc(dateKey) - toUtc(currentDateKey())) / 86400000);
  }

  function formatSlashDate(key) {
    return key.split('-').reverse().join('/');
  }

  function getAgendaStatus(item) {
    if (item.done) return { kind: 'done', label: 'Completado', cls: 'tint-success text-success' };
    const days = daysUntil(item.date);
    if (days < 0) return { kind: 'overdue', label: 'Fecha pasada', cls: 'tint-error text-error' };
    if (days === 0) return { kind: 'today', label: 'Vence hoy', cls: 'tint-warning text-warning' };
    if (days <= AGENDA_SOON_DAYS) {
      return { kind: 'soon', label: `En ${days} ${days === 1 ? 'día' : 'días'}`, cls: 'tint-primary text-primary' };
    }
    return { kind: 'scheduled', label: 'Programado', cls: 'tint-muted text-muted' };
  }

  function renderAgenda() {
    // Pendientes primero; cada grupo ordenado por fecha
    const items = state.agenda.slice().sort((a, b) =>
      Number(a.done) - Number(b.done) || a.date.localeCompare(b.date) || a.title.localeCompare(b.title));
    const pending = items.filter((a) => !a.done);

    document.getElementById('agendaPendingLabel').textContent =
      items.length ? `${pending.length} ${pending.length === 1 ? 'pendiente' : 'pendientes'}` : '';

    document.getElementById('agendaList').innerHTML = items.length === 0
      ? '<div class="empty-box">Tu agenda está vacía. Agrega arriba tu próximo cobro o pago.</div>'
      : items.map((a) => {
        const st = getAgendaStatus(a);
        const id = escapeHtml(a.id);
        return `
          <div class="agenda-item ${a.done ? 'is-done' : ''}">
            <div class="agenda-info">
              <div class="agenda-name">${escapeHtml(a.title)}</div>
              <div class="agenda-meta tabular">
                <span class="badge ${st.cls}">${st.label}</span>
                <span>${a.kind === 'collect' ? 'Cobro' : 'Pago'} · ${formatSlashDate(a.date)}</span>
                ${a.amount ? `<strong>${escapeHtml(fmtMoney(a.amount))}</strong>` : ''}
              </div>
            </div>
            <div class="agenda-actions">
              <button type="button" data-agenda-toggle="${id}" class="btn btn-subtle btn-sm">${a.done ? 'Marcar pendiente' : 'Marcar completado'}</button>
              <button type="button" data-agenda-del="${id}" class="btn btn-subtle btn-sm text-error" aria-label="Eliminar ${escapeHtml(a.title)}">Eliminar</button>
            </div>
          </div>
        `;
      }).join('');

    renderAgendaBanner(pending);
  }

  function renderAgendaBanner(pending) {
    const alerts = pending.filter((a) => getAgendaStatus(a).kind !== 'scheduled');
    const overdue = alerts.filter((a) => getAgendaStatus(a).kind === 'overdue').length;
    const soon = alerts.length - overdue;
    const banner = document.getElementById('agendaBanner');
    banner.className = `banner ${overdue ? 'banner-error' : 'banner-warning'} ${alerts.length ? '' : 'hidden'}`;
    if (!alerts.length) return;

    const parts = [];
    if (overdue) parts.push(`${overdue} ${overdue === 1 ? 'vencido' : 'vencidos'}`);
    if (soon) parts.push(`${soon} ${soon === 1 ? 'próximo' : 'próximos'} a vencer`);
    document.getElementById('agendaBannerTitle').textContent = `Agenda: ${parts.join(' y ')}`;

    const shown = alerts.slice(0, 3).map((a) => {
      const amount = a.amount ? ` · ${fmtMoney(a.amount)}` : '';
      return `<li>${escapeHtml(`${a.title}${amount} — ${getAgendaStatus(a).label} (${formatSlashDate(a.date)})`)}</li>`;
    });
    if (alerts.length > 3) shown.push(`<li class="text-muted">y ${alerts.length - 3} más</li>`);
    document.getElementById('agendaBannerList').innerHTML = shown.join('');
  }

  function toggleAgendaItem(id) {
    const item = state.agenda.find((a) => a.id === id);
    if (!item) return;
    item.done = !item.done;
    saveState();
    renderAgenda();
    showToast(item.done ? 'Marcado como completado' : 'Marcado como pendiente');
  }

  function deleteAgendaItem(id) {
    const item = state.agenda.find((a) => a.id === id);
    if (!item) return;
    state.agenda = state.agenda.filter((a) => a.id !== id);
    saveState();
    renderAgenda();
    showToast('Eliminado de la agenda', 'Deshacer', () => {
      state.agenda.push(item);
      saveState();
      renderAgenda();
      showToast('Restaurado en la agenda');
    }, 5000);
  }

  function renderCalendar(monthSum) {
    const grid = document.getElementById('calendarGrid');
    const year = state.viewYear;
    const month = state.viewMonth;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const firstDayMonIdx = (new Date(year, month, 1).getDay() + 6) % 7;

    const highlightedDays = new Set();
    if (highlightedWeekIndex !== null && monthSum.weeks[highlightedWeekIndex]) {
      monthSum.weeks[highlightedWeekIndex].days.forEach((d) => highlightedDays.add(d));
    }

    let html = '';
    for (let i = 0; i < firstDayMonIdx; i++) {
      html += '<div class="cal-empty"></div>';
    }

    for (let d = 1; d <= daysInMonth; d++) {
      const key = toDateKey(year, month, d);
      const s = getDaySummary(key);
      const isToday = key === TODAY_KEY;
      const isSelected = key === state.selectedDate;
      const isWeekHl = highlightedDays.has(d);

      const cls = ['cal-day', isSelected ? 'is-selected' : '', isWeekHl ? 'is-week-hl' : ''].filter(Boolean).join(' ');
      const numCls = ['cal-num', 'tabular', isToday ? 'is-today' : '', s.hasActivity ? 'has-data' : ''].filter(Boolean).join(' ');

      let body = '';
      if (s.hasActivity) {
        const netCls = s.net > 0 ? 'text-success' : (s.net < 0 ? 'text-error' : 'text-muted');
        const metas = [];
        if (s.extra > 0) {
          metas.push(`<span class="desktop-amt text-success tabular">+${fmtCompact(s.extra)}</span><span class="mobile-dot" style="background:var(--success)"></span>`);
        }
        if (s.expense > 0) {
          metas.push(`<span class="desktop-amt text-error tabular">−${fmtCompact(s.expense)}</span><span class="mobile-dot" style="background:var(--error)"></span>`);
        }
        body = `
          <div class="cal-body">
            <div class="cal-net tabular ${netCls}">${fmtCompact(s.net)}</div>
            ${metas.length ? `<div class="cal-meta">${metas.join('')}</div>` : ''}
          </div>
        `;
      }

      const noteDot = s.note ? `<span class="note-dot" title="${escapeHtml(s.note)}"></span>` : '';
      html += `
        <button type="button" data-date="${key}" class="${cls}" aria-label="${formatLongDate(key)}: ${fmtMoney(s.net)}">
          <div class="cal-day-top">
            <span class="${numCls}">${d}</span>
            ${noteDot}
          </div>
          ${body}
        </button>
      `;
    }

    grid.innerHTML = html;
    grid.querySelectorAll('[data-date]').forEach((btn) => {
      btn.addEventListener('click', () => openDayModal(btn.dataset.date));
    });

    const avgDay = monthSum.activeDays > 0 ? round2(monthSum.net / monthSum.activeDays) : 0;
    document.getElementById('calendarHintText').textContent = `Promedio por día activo: ${fmtMoney(avgDay)}`;
  }

  function renderWeeks(monthSum) {
    const list = document.getElementById('weeksList');
    document.getElementById('clearWeekHighlightBtn').classList.toggle('hidden', highlightedWeekIndex === null);
    document.getElementById('weeksSubtitle').textContent = `${MONTHS[monthSum.month]} ${monthSum.year} · toca una semana para resaltarla`;

    const maxAbs = Math.max(1, ...monthSum.weeks.map((w) => Math.abs(w.net)));

    list.innerHTML = monthSum.weeks.map((w) => {
      const isActive = highlightedWeekIndex === w.index;
      const pct = Math.min(100, Math.round((Math.abs(w.net) / maxAbs) * 100));
      const fillColor = w.net < 0 ? 'var(--error)' : 'var(--success)';
      const netCls = w.net > 0 ? 'text-success' : (w.net < 0 ? 'text-error' : 'text-muted');

      return `
        <button type="button" data-week-idx="${w.index}" class="week-row ${isActive ? 'is-active' : ''}">
          <div class="week-top">
            <div style="min-width:0">
              <div class="week-title-row">
                <span class="week-name">Semana ${w.number}</span>
                <span class="week-range tabular">${w.rangeLabel}</span>
              </div>
              <div class="week-breakdown tabular">
                <span>Base: ${fmtCompact(w.base)}</span>
                ${w.extra > 0 ? `<span class="text-success">+${fmtCompact(w.extra)}</span>` : ''}
                ${w.expense > 0 ? `<span class="text-error">−${fmtCompact(w.expense)}</span>` : ''}
              </div>
            </div>
            <div class="week-right">
              <div class="week-net tabular ${netCls}">${fmtMoney(w.net)}</div>
              <div class="week-days">${w.activeDays} ${w.activeDays === 1 ? 'día' : 'días'}</div>
            </div>
          </div>
          <div class="bar-track">
            <div class="bar-fill" style="width:${w.net === 0 ? 0 : Math.max(3, pct)}%; background:${fillColor}"></div>
          </div>
        </button>
      `;
    }).join('');

    list.querySelectorAll('[data-week-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.weekIdx);
        highlightedWeekIndex = highlightedWeekIndex === idx ? null : idx;
        renderCalendar(monthSum);
        renderWeeks(monthSum);
      });
    });

    document.getElementById('weeksTotalBase').textContent = fmtMoney(monthSum.base);
    document.getElementById('weeksTotalExtra').textContent = monthSum.extra > 0 ? `+${fmtMoney(monthSum.extra)}` : fmtMoney(0);
    document.getElementById('weeksTotalExp').textContent = monthSum.expense > 0 ? `−${fmtMoney(monthSum.expense)}` : fmtMoney(0);
    const totalEl = document.getElementById('weeksTotalNet');
    totalEl.textContent = fmtMoney(monthSum.net);
    totalEl.className = `tabular ${monthSum.net < 0 ? 'text-error' : ''}`;
  }

  function renderTransactionsList() {
    const scope = document.getElementById('txScopeFilter').value;
    const query = document.getElementById('txSearch').value.trim().toLowerCase();
    const monthPrefix = `${state.viewYear}-${String(state.viewMonth + 1).padStart(2, '0')}-`;
    const yearPrefix = `${state.viewYear}-`;

    document.querySelectorAll('[data-tx-filter]').forEach((btn) => {
      btn.classList.toggle('is-active', btn.dataset.txFilter === txFilterType);
    });

    const filtered = state.transactions.filter((t) => {
      if (scope === 'month' && !t.date.startsWith(monthPrefix)) return false;
      if (scope === 'day' && t.date !== state.selectedDate) return false;
      if (scope === 'year' && !t.date.startsWith(yearPrefix)) return false;
      if (txFilterType !== 'all' && t.type !== txFilterType) return false;
      if (query) {
        const hay = `${t.desc} ${t.category} ${t.date}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    }).sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id));

    let sumInc = 0, sumExp = 0;
    for (const t of filtered) {
      if (t.type === 'income') sumInc += Number(t.amount) || 0;
      else sumExp += Number(t.amount) || 0;
    }
    sumInc = round2(sumInc);
    sumExp = round2(sumExp);
    const sumNet = round2(sumInc - sumExp);

    document.getElementById('txCountLabel').textContent = filtered.length;
    document.getElementById('txSumInc').textContent = fmtMoney(sumInc);
    document.getElementById('txSumExp').textContent = fmtMoney(sumExp);
    const netEl = document.getElementById('txSumNet');
    netEl.textContent = fmtMoney(sumNet, { showPlus: true });
    netEl.className = `tabular ${sumNet > 0 ? 'text-success' : (sumNet < 0 ? 'text-error' : '')}`;

    const container = document.getElementById('txListContainer');
    if (filtered.length === 0) {
      container.innerHTML = `
        <div class="empty-box">
          No hay movimientos en este filtro. Agrega un <strong class="text-success">+ Ingreso</strong> o <strong class="text-error">− Gasto</strong> arriba para verlo reflejado en todos los bloques.
        </div>
      `;
      return;
    }

    const rows = filtered.map((t) => {
      const isInc = t.type === 'income';
      const badge = isInc
        ? '<span class="badge tint-success text-success">+ Ingreso</span>'
        : '<span class="badge tint-error text-error">− Gasto</span>';
      const amtCls = isInc ? 'text-success' : 'text-error';
      const amtTxt = isInc ? `+${fmtMoney(t.amount)}` : `−${fmtMoney(t.amount)}`;

      return `
        <tr>
          <td class="text-xs text-muted tabular" style="white-space:nowrap">${formatShortDate(t.date)}</td>
          <td>${badge}</td>
          <td class="font-semibold">${escapeHtml(t.desc || t.category)}</td>
          <td class="text-xs text-muted hide-mobile" style="white-space:nowrap">${escapeHtml(t.category)}</td>
          <td class="text-right font-bold tabular ${amtCls}" style="white-space:nowrap">${amtTxt}</td>
          <td class="text-right" style="white-space:nowrap">
            <button type="button" data-edit-tx="${t.id}" class="btn btn-subtle btn-xs">Editar</button>
            <button type="button" data-del-tx="${t.id}" class="btn btn-subtle btn-xs text-error">Borrar</button>
          </td>
        </tr>
      `;
    }).join('');

    container.innerHTML = `
      <div class="table-wrap">
        <table class="tx-table">
          <thead>
            <tr>
              <th>Fecha</th>
              <th>Tipo</th>
              <th>Descripción</th>
              <th class="hide-mobile">Categoría</th>
              <th class="text-right">Monto</th>
              <th class="text-right">Acciones</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;

    container.querySelectorAll('[data-edit-tx]').forEach((btn) => {
      btn.addEventListener('click', () => startEditTx(btn.dataset.editTx));
    });
    container.querySelectorAll('[data-del-tx]').forEach((btn) => {
      btn.addEventListener('click', () => deleteTx(btn.dataset.delTx));
    });
  }

  function renderAnnual(yearSum) {
    document.getElementById('annualTitle').textContent = `Meses del año e ingreso anual — ${yearSum.year}`;
    const annNet = document.getElementById('annualNetTotal');
    annNet.textContent = fmtMoney(yearSum.net);
    annNet.className = `hero-value tabular ${yearSum.net < 0 ? 'text-error' : ''}`;

    document.getElementById('annualIncTotal').textContent = fmtMoney(yearSum.totalIncome);
    document.getElementById('annualBaseSub').textContent = `Diario base: ${fmtMoney(yearSum.base, { compact: true })}`;
    document.getElementById('annualExpTotal').textContent = fmtMoney(yearSum.expense);
    document.getElementById('annualExpCountSub').textContent = `${yearSum.expenseCount} ${yearSum.expenseCount === 1 ? 'gasto' : 'gastos'} en el año`;

    if (yearSum.bestMonth) {
      document.getElementById('annualBestMonth').textContent = MONTHS[yearSum.bestMonth.month];
      document.getElementById('annualBestMonthVal').textContent = fmtMoney(yearSum.bestMonth.net);
    } else {
      document.getElementById('annualBestMonth').textContent = '—';
      document.getElementById('annualBestMonthVal').textContent = fmtMoney(0);
    }

    const chartEl = document.getElementById('annualChart');
    const maxAbs = Math.max(100, ...yearSum.months.map((m) => Math.abs(m.net)));
    const hasNeg = yearSum.months.some((m) => m.net < 0);
    const svgW = 720;
    const svgH = hasNeg ? 176 : 150;
    const padX = 24;
    const padTop = 24;
    const padBot = 30;
    const plotH = svgH - padTop - padBot;
    const zeroY = hasNeg ? padTop + plotH * 0.65 : padTop + plotH;
    const maxPosH = zeroY - padTop;
    const maxNegH = (padTop + plotH) - zeroY;
    const slotW = (svgW - padX * 2) / 12;
    const barW = Math.min(36, slotW * 0.62);

    const bars = yearSum.months.map((ms, idx) => {
      const cx = padX + slotW * idx + slotW / 2;
      const x = cx - barW / 2;
      const isActive = idx === state.viewMonth;
      let rectH = 0;
      let y = zeroY;
      let fill = 'var(--success)';

      if (ms.net > 0) {
        rectH = Math.max(3, (ms.net / maxAbs) * maxPosH);
        y = zeroY - rectH;
        fill = isActive ? 'var(--primary)' : 'var(--success)';
      } else if (ms.net < 0) {
        rectH = Math.max(3, (Math.abs(ms.net) / maxAbs) * (hasNeg ? maxNegH : maxPosH));
        y = zeroY;
        fill = 'var(--error)';
      }

      const label = ms.net !== 0 ? fmtCompact(ms.net) : '';
      const labelY = ms.net >= 0 ? Math.max(13, y - 6) : Math.min(svgH - 32, y + rectH + 14);

      return `
        <g style="cursor:pointer" data-chart-month="${idx}">
          <title>${MONTHS[idx]} ${yearSum.year}: ${fmtMoney(ms.net)}</title>
          <rect x="${x - 6}" y="0" width="${barW + 12}" height="${svgH}" fill="transparent"></rect>
          ${ms.net !== 0
            ? `<rect x="${x}" y="${y}" width="${barW}" height="${rectH}" rx="4" fill="${fill}" opacity="${isActive ? '1' : '0.84'}"></rect>`
            : `<rect x="${x}" y="${zeroY - 2}" width="${barW}" height="2" rx="1" fill="var(--border-strong)"></rect>`}
          ${label ? `<text x="${cx}" y="${labelY}" text-anchor="middle" font-size="12" font-weight="${isActive ? '700' : '500'}" fill="${isActive ? 'var(--fg)' : 'var(--muted)'}" style="font-variant-numeric:tabular-nums">${label}</text>` : ''}
          <text x="${cx}" y="${svgH - 9}" text-anchor="middle" font-size="12" font-weight="${isActive ? '700' : '500'}" fill="${isActive ? 'var(--primary)' : 'var(--muted)'}">${MONTHS_SHORT[idx]}</text>
        </g>
      `;
    }).join('');

    chartEl.innerHTML = `
      <svg viewBox="0 0 ${svgW} ${svgH}" style="width:100%; min-width:560px; height:auto; display:block" role="img" aria-label="Gráfico mensual de ingresos netos">
        <line x1="${padX}" y1="${zeroY}" x2="${svgW - padX}" y2="${zeroY}" stroke="var(--border-strong)" stroke-width="1"></line>
        ${bars}
      </svg>
    `;

    chartEl.querySelectorAll('[data-chart-month]').forEach((g) => {
      g.addEventListener('click', () => selectMonth(Number(g.dataset.chartMonth), true));
    });

    const grid = document.getElementById('monthsGrid');
    grid.innerHTML = yearSum.months.map((ms) => {
      const isActive = ms.month === state.viewMonth;
      const netCls = ms.net > 0 ? 'text-success' : (ms.net < 0 ? 'text-error' : 'text-muted');
      return `
        <button type="button" data-month-card="${ms.month}" class="month-card ${isActive ? 'is-active' : ''}">
          <div class="month-top">
            <span class="month-name ${isActive ? 'text-primary' : ''}">${MONTHS[ms.month]}</span>
            <span class="month-days">${ms.activeDays === 0 ? 'Sin datos' : `${ms.activeDays} días`}</span>
          </div>
          <div class="month-net tabular ${netCls}">${fmtMoney(ms.net)}</div>
          <div class="month-foot tabular">
            <span class="text-success">+${fmtCompact(ms.totalIncome)}</span>
            <span class="text-error">−${fmtCompact(ms.expense)}</span>
          </div>
        </button>
      `;
    }).join('');

    grid.querySelectorAll('[data-month-card]').forEach((btn) => {
      btn.addEventListener('click', () => selectMonth(Number(btn.dataset.monthCard), true));
    });
  }

  // ---------------------------------------------------------------------------
  // Recordatorios
  // app.js decide QUÉ avisar y CUÁNDO (buildReminderPlan). Mostrarlo le toca a un
  // solo motor: Android dentro del APK, o el service worker en el navegador.
  // ---------------------------------------------------------------------------
  const REMINDER_HORIZON_DAYS = 30;
  const REMINDER_DAYS_BEFORE = 3;
  const REMINDERS_CACHE = 'control-ingresos-recordatorios';
  const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

  function sanitizeReminders(r) {
    const src = r && typeof r === 'object' ? r : {};
    return {
      enabled: Boolean(src.enabled),
      dailyTime: TIME_RE.test(src.dailyTime) ? src.dailyTime : '20:00',
      agendaTime: TIME_RE.test(src.agendaTime) ? src.agendaTime : '09:00'
    };
  }

  function hasIncomeOn(dateKey) {
    if (state.isDemo) return false; // los datos de ejemplo no cuentan
    return getDaySummary(dateKey).totalIncome > 0;
  }

  function timestampAt(dateKey, time) {
    const { year, month, day } = parseDateKey(dateKey);
    const [h, m] = time.split(':').map(Number);
    return Date.UTC(year, month, day, h + PERU_OFFSET_HOURS, m);
  }

  // "Pago recibo Claro" -> "recibo Claro"
  function reminderName(title) {
    return title.replace(/^(pago|pagar|cobro|cobrar)\s+(de\s+|del\s+|a\s+)?/i, '').trim() || title;
  }

  // Avisos desde 3 días antes hasta el mismo día (daysLeft = 0)
  function reminderBeforeText(item, daysLeft) {
    const name = reminderName(item.title);
    const when = daysLeft === 0 ? 'Hoy' : daysLeft === 1 ? 'Mañana' : `En ${daysLeft} días`;
    if (item.kind === 'collect') return `${when} tienes un cobro: ${name}`;
    const what = /^recibo\b/i.test(name) ? ` tu ${name.charAt(0).toLowerCase()}${name.slice(1)}` : `: ${name}`;
    return daysLeft === 0 ? `Hoy es el último día para pagar${what}` : `${when} vence${what}`;
  }

  function reminderPendingText(items, kind) {
    const names = items.map((a) => reminderName(a.title).replace(/^recibo\s+(de\s+|del\s+)?/i, '') || a.title).join(', ');
    if (kind === 'collect') {
      return items.length === 1 ? `Tienes un cobro pendiente: ${names}` : `Tienes ${items.length} cobros pendientes: ${names}`;
    }
    return items.length === 1 ? `Tienes una deuda pendiente: ${names}` : `Tienes ${items.length} deudas pendientes: ${names}`;
  }

  function buildReminderPlan() {
    if (!state.reminders.enabled) return [];
    const { dailyTime, agendaTime } = state.reminders;
    const pending = state.agenda.filter((a) => !a.done);
    const today = currentDateKey();
    const plan = [];
    const amountOf = (items) => {
      const sum = round2(items.reduce((acc, a) => acc + (a.amount || 0), 0));
      return sum > 0 ? `Monto estimado: ${fmtMoney(sum)}` : '';
    };

    for (let i = 0; i < REMINDER_HORIZON_DAYS; i++) {
      const day = shiftDateKey(today, i);

      if (!hasIncomeOn(day)) {
        plan.push({ id: `daily:${day}`, at: timestampAt(day, dailyTime), title: '¿Ya añadiste tus ingresos hoy?', body: 'Toca para registrarlos.' });
      }

      for (let left = 0; left <= REMINDER_DAYS_BEFORE; left++) {
        const target = shiftDateKey(day, left);
        pending.filter((a) => a.date === target).forEach((a) => {
          plan.push({ id: `soon:${a.id}:${day}`, at: timestampAt(day, agendaTime), title: reminderBeforeText(a, left), body: amountOf([a]) });
        });
      }

      // Ya vencidos: un solo aviso diario por tipo, aunque haya varios pendientes
      ['pay', 'collect'].forEach((kind) => {
        const due = pending.filter((a) => a.kind === kind && a.date < day);
        if (due.length) {
          plan.push({ id: `${kind}:${day}`, at: timestampAt(day, agendaTime), title: reminderPendingText(due, kind), body: amountOf(due) });
        }
      });
    }
    return plan.sort((a, b) => a.at - b.at);
  }

  // Motor de avisos: 'apk', 'apk-old' (APK sin soporte), 'web' o 'none'
  function reminderEngine() {
    if (isAndroidApk()) return typeof window.AndroidBridge.syncReminders === 'function' ? 'apk' : 'apk-old';
    return 'Notification' in window && 'serviceWorker' in navigator && 'caches' in window ? 'web' : 'none';
  }

  function notificationsAllowed() {
    const engine = reminderEngine();
    if (engine === 'apk') return Boolean(window.AndroidBridge.notificationsAllowed());
    return engine === 'web' && Notification.permission === 'granted';
  }

  function queueReminderSync() {
    clearTimeout(reminderSyncTimer);
    reminderSyncTimer = setTimeout(() => { syncReminders().catch(() => {}); }, 300);
  }

  async function syncReminders() {
    const engine = reminderEngine();
    if (engine !== 'apk' && engine !== 'web') return;
    const plan = JSON.stringify(notificationsAllowed() ? buildReminderPlan() : []);
    if (engine === 'apk') {
      window.AndroidBridge.syncReminders(plan);
      return;
    }
    const cache = await caches.open(REMINDERS_CACHE);
    await cache.put('./reminders-plan', new Response(plan));
  }

  async function checkWebReminders() {
    if (reminderEngine() !== 'web' || !state.reminders.enabled) return;
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg && reg.active) reg.active.postMessage({ type: 'CHECK_REMINDERS' });
  }

  // Chrome en Android, solo con la PWA instalada: despierta la app cerrada cuando Chrome lo decide
  async function updatePeriodicSync(enabled) {
    try {
      const reg = await navigator.serviceWorker.getRegistration();
      if (!reg || !('periodicSync' in reg)) return;
      if (enabled) await reg.periodicSync.register('recordatorios', { minInterval: 6 * 60 * 60 * 1000 });
      else await reg.periodicSync.unregister('recordatorios');
    } catch (_) {
      // Sin permiso o sin instalar: quedan los avisos con la app abierta
    }
  }

  async function toggleReminders() {
    if (state.reminders.enabled && notificationsAllowed()) {
      setRemindersEnabled(false);
      return;
    }
    const engine = reminderEngine();
    if (engine === 'apk') {
      if (notificationsAllowed()) setRemindersEnabled(true);
      else window.AndroidBridge.requestNotifications(); // responde en __onNotificationPermission
    } else if (engine === 'web') {
      onNotificationPermission((await Notification.requestPermission()) === 'granted');
    }
  }

  function onNotificationPermission(granted) {
    if (granted) {
      setRemindersEnabled(true);
    } else if (reminderEngine() === 'apk') {
      showToast('Permiso de avisos denegado', 'Abrir ajustes', () => window.AndroidBridge.openNotificationSettings(), 7000);
    } else {
      showToast('Permite los avisos en tu navegador');
    }
    renderReminders();
  }

  function setRemindersEnabled(enabled) {
    state.reminders.enabled = enabled;
    saveState();
    renderReminders();
    if (reminderEngine() === 'web') updatePeriodicSync(enabled);
    showToast(enabled ? 'Recordatorios activados' : 'Recordatorios desactivados');
  }

  async function testReminder() {
    // Muestra el próximo aviso real de la agenda; si no hay, el de ingresos
    const plan = buildReminderPlan().filter((r) => r.at > Date.now());
    const next = plan.find((r) => !r.id.startsWith('daily:')) || plan[0];
    const title = next ? next.title : '¿Ya añadiste tus ingresos hoy?';
    const body = next
      ? `Prueba. El aviso real llegará el ${formatSlashDate(currentDateKey(next.at))} a las ${next.id.startsWith('daily:') ? state.reminders.dailyTime : state.reminders.agendaTime}.`
      : 'Este es un aviso de prueba.';
    if (reminderEngine() === 'apk') {
      window.AndroidBridge.testReminder(title, body);
      return;
    }
    const reg = await navigator.serviceWorker.getRegistration();
    if (reg && reg.active) reg.showNotification(title, { body, tag: 'test', icon: './icons/icon-192.png' });
    else showToast('Recarga la app e inténtalo otra vez');
  }

  function renderReminders() {
    const engine = reminderEngine();
    const supported = engine === 'apk' || engine === 'web';
    const on = supported && state.reminders.enabled && notificationsAllowed();
    const btn = document.getElementById('reminderToggleBtn');
    btn.classList.toggle('hidden', !supported);
    btn.textContent = on ? 'Desactivar' : 'Activar';
    btn.className = btn.className.replace(/btn-(primary|subtle)/, on ? 'btn-subtle' : 'btn-primary');
    document.getElementById('reminderOptions').classList.toggle('hidden', !on);
    document.getElementById('reminderDailyTime').value = state.reminders.dailyTime;
    document.getElementById('reminderAgendaTime').value = state.reminders.agendaTime;

    let text = 'Te avisa si falta registrar tus ingresos y cuando se acerca un pago o cobro.';
    if (engine === 'apk-old') text = 'Este APK todavía no admite avisos. Necesitas una versión más nueva.';
    else if (engine === 'none') text = 'Este navegador no admite avisos. En iPhone, primero añade la app a la pantalla de inicio.';
    else if (on && engine === 'web') text = 'Activos. Con la app cerrada, el navegador puede retrasarlos o no mostrarlos.';
    else if (on) text = 'Activos, incluso con la app cerrada.';
    document.getElementById('reminderStatus').textContent = text;
  }

  function renderDailyBanner() {
    const today = currentDateKey();
    const show = !state.isDemo
      && dailyBannerHiddenOn !== today
      && Date.now() >= timestampAt(today, state.reminders.dailyTime)
      && !hasIncomeOn(today);
    document.getElementById('dailyBanner').classList.toggle('hidden', !show);
  }

  // ---------------------------------------------------------------------------
  // Cuenta de Google (Firebase, el mismo proyecto que Mi Vehículo) y PIN (solo en el APK)
  //   usuarios/{uid}/ingresos/datos    -> { modified, parts }
  //   usuarios/{uid}/ingresos/parte_N  -> { text }
  // Mi Vehículo usa usuarios/{uid}/registros: no se mezclan.
  // ---------------------------------------------------------------------------
  // Valores públicos por diseño: los datos se protegen con las reglas de Firestore
  const FIREBASE_CONFIG = {
    apiKey: 'AIzaSyBnRphrj2hhgng6FxEKiVa8PAxRjvvnOcQ',
    authDomain: 'mi-vehicul.firebaseapp.com',
    projectId: 'mi-vehicul',
    storageBucket: 'mi-vehicul.firebasestorage.app',
    messagingSenderId: '446701803219'
  };
  const FIREBASE_SDK = 'https://www.gstatic.com/firebasejs/13.5.1';
  const CLOUD_PART_CHARS = 300000; // Firestore admite hasta 1 MB por documento
  const CLOUD_KEY = 'control_ingresos_cloud_v1';
  const WELCOME_KEY = 'control_ingresos_bienvenida_v1';
  const PIN_LENGTH = 4;
  const CLOUD_ERRORS = {
    network: 'Sin conexión. Se guardará cuando vuelva internet.',
    signin: 'Tu sesión venció. Vuelve a iniciar sesión.',
    noaccount: 'No se encontró una cuenta de Google en este celular. Agrégala en los Ajustes de Android.',
    popup: 'El navegador bloqueó la ventana de Google. Toca el botón otra vez.',
    config: 'Falta registrar esta app en Firebase.',
    file: 'La copia de Google no se pudo leer. No se modificó.',
    error: 'Google no respondió bien. Inténtalo de nuevo.'
  };

  // modified: versión de Google ya sincronizada; hash: contenido local en ese momento
  let cloud = { email: '', modified: '', hash: '', savedAt: 0 };
  let cloudBusy = false;
  let cloudPaused = false; // esperando que el usuario resuelva una diferencia
  let cloudError = '';
  let cloudSentHash = '';
  let cloudTimer = null;
  let cloudConflict = null;
  let firebase = null;
  let firebasePromise = null;
  let googleTokenCallback = null;

  let pinMode = null; // { step, title, onDone }
  let pinDigits = '';
  let pinWaitTimer = null;

  function hasAccountSupport() {
    return !isAndroidApk() || typeof window.AndroidBridge.googleSignIn === 'function';
  }

  function hasPinSupport() {
    return isAndroidApk() && typeof window.AndroidBridge.pinEnabled === 'function';
  }

  function loadFirebase() {
    if (firebasePromise) return firebasePromise;
    firebasePromise = Promise.all([
      import(`${FIREBASE_SDK}/firebase-app.js`),
      import(`${FIREBASE_SDK}/firebase-auth.js`),
      import(`${FIREBASE_SDK}/firebase-firestore.js`)
    ]).then(async ([appSdk, authSdk, fs]) => {
      const app = appSdk.initializeApp(FIREBASE_CONFIG);
      const auth = isAndroidApk()
        ? authSdk.initializeAuth(app, { persistence: authSdk.indexedDBLocalPersistence })
        : authSdk.getAuth(app);
      auth.languageCode = 'es';
      await auth.authStateReady();
      firebase = { auth, authSdk, fs, db: fs.getFirestore(app) };
      if (updateGate) updateGate.start(fs, firebase.db);
      authSdk.onAuthStateChanged(auth, (user) => {
        if (user) panelLink.start(fs, firebase.db, user);
        else panelLink.stop();
      });
      return firebase;
    }).catch(() => {
      firebasePromise = null; // permite reintentar cuando vuelva la conexión
      throw Object.assign(new Error('Firebase'), { cloud: 'network' });
    });
    return firebasePromise;
  }

  // ------------------------------------------------------------------
  // Enlace con el panel de administrador (carpeta /panel de Mi-Vehiculo)
  //   perfiles/{uid} -> nombre, correo y uso de cada app (lo escribe la persona)
  //   avisos/{id}    -> mensajes del administrador
  //   bloqueos/{uid} -> { vehiculo, ingresos } en true si se suspendió el acceso
  // Si las reglas de Firestore aún no lo permiten, la app sigue igual que siempre.
  // ------------------------------------------------------------------
  function createPanelLink({ app, version, platform, box, onBlocked, setTopics }) {
    const CLOSED_KEY = 'panel_avisos_cerrados_v1';
    let session = null;

    const load = (key, fallback) => {
      try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
    };
    const store = (key, value) => {
      try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* sin espacio */ }
    };
    const blockKey = uid => `panel_bloqueado_v1_${app}_${uid}`;
    const peruDay = () => new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10);

    function element(tag, className, text) {
      const el = document.createElement(tag);
      el.className = className;
      if (text) el.textContent = text;
      return el;
    }

    function render() {
      box.replaceChildren();
      if (!session || session.blocked) return;
      const closed = load(CLOSED_KEY, []);
      Object.values(session.lists).flat()
        .filter(a => a.enApp === true && Array.isArray(a.apps) && a.apps.includes(app)
          && String(a.hasta || '') >= peruDay() && !closed.includes(a.id))
        .sort((a, b) => b.orden - a.orden)
        .slice(0, 3)
        .forEach(a => {
          const card = element('section', 'panel-notice');
          const body = element('div', 'panel-notice-body');
          body.append(element('strong', 'panel-notice-title', String(a.titulo || '')));
          if (a.texto) body.append(element('p', 'panel-notice-text', String(a.texto)));
          if (/^https:\/\//.test(a.enlace || '')) {
            const link = element('a', 'panel-notice-link', 'Abrir enlace');
            link.href = a.enlace;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            body.append(link);
          }
          const close = element('button', 'panel-notice-close', '✕');
          close.type = 'button';
          close.setAttribute('aria-label', 'Quitar aviso');
          close.addEventListener('click', () => {
            store(CLOSED_KEY, [...load(CLOSED_KEY, []), a.id].slice(-200));
            render();
          });
          card.append(body, close);
          box.append(card);
        });
    }

    async function saveProfile(s) {
      if (s.blocked || Date.now() - s.profileAt < 6 * 3600e3) return;
      s.profileAt = Date.now();
      try {
        const { fs, user } = s;
        const ref = fs.doc(s.db, 'perfiles', user.uid);
        const snap = await fs.getDoc(ref);
        const known = snap.exists() && snap.data().apps && snap.data().apps[app];
        const use = { version, plataforma: platform, ultimo: fs.serverTimestamp() };
        if (!known) use.primero = fs.serverTimestamp();
        await fs.setDoc(ref, {
          nombre: String(user.displayName || '').slice(0, 100),
          correo: user.email,
          apps: { [app]: use }
        }, { merge: true });
      } catch {
        s.profileAt = 0; // se intenta otra vez al volver a la app
      }
    }

    function setBlocked(s, blocked) {
      const changed = s.blocked !== blocked;
      s.blocked = blocked;
      store(blockKey(s.user.uid), blocked);
      if (changed) {
        onBlocked(blocked);
        setTopics(blocked ? [] : [app, `${app}_${s.user.uid}`]);
        render();
      }
      saveProfile(s);
    }

    function start(fs, db, user) {
      stop(false);
      const s = { fs, db, user, blocked: load(blockKey(user.uid), false) === true, lists: {}, profileAt: 0, off: [] };
      session = s;
      onBlocked(s.blocked);
      setTopics(s.blocked ? [] : [app, `${app}_${user.uid}`]);
      const opts = { includeMetadataChanges: true };
      const ignore = () => {};
      s.off.push(fs.onSnapshot(fs.doc(db, 'bloqueos', user.uid), opts, snap => {
        if (session !== s || snap.metadata.fromCache) return;
        setBlocked(s, snap.exists() && snap.data()[app] === true);
      }, ignore));
      ['todos', user.uid].forEach(target => {
        const q = fs.query(fs.collection(db, 'avisos'), fs.where('para', '==', target));
        s.off.push(fs.onSnapshot(q, snap => {
          if (session !== s) return;
          s.lists[target] = snap.docs.map(d => {
            const a = d.data();
            return { ...a, id: d.id, orden: a.creado && a.creado.toMillis ? a.creado.toMillis() : 0 };
          });
          render();
        }, ignore));
      });
    }

    function stop(signedOut = true) {
      if (session) session.off.forEach(fn => fn());
      session = null;
      render();
      if (signedOut) {
        onBlocked(false);
        setTopics([]);
      }
    }

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && session) {
        saveProfile(session);
        render();
      }
    });

    return { start, stop, isBlocked: uid => load(blockKey(uid), false) === true };
  }

  // ------------------------------------------------------------------
  // Actualización obligatoria, controlada desde el panel de administrador
  //   versiones/{app} -> { activo, minima, limite, enlace }
  // Hasta la fecha límite solo avisa; después cierra el paso a las versiones menores que "minima".
  // Se guarda en el celular para que valga también sin internet.
  // ------------------------------------------------------------------
  function createUpdateGate({ app, version, box, overlay, link }) {
    const KEY = `panel_version_v1_${app}`;
    const numbers = v => String(v).split('.').map(n => parseInt(n, 10) || 0);

    function isOlder(a, b) {
      const x = numbers(a);
      const y = numbers(b);
      for (let i = 0; i < Math.max(x.length, y.length); i++) {
        if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
      }
      return false;
    }

    function saved() {
      try { return JSON.parse(localStorage.getItem(KEY)); } catch { return null; }
    }

    function render() {
      const rule = saved();
      const needed = Boolean(rule && rule.activo === true && version && isOlder(version, rule.minima)
        && /^\d{4}-\d{2}-\d{2}$/.test(rule.limite) && /^https:\/\//.test(rule.enlace));
      const today = new Date(Date.now() - 5 * 3600e3).toISOString().slice(0, 10); // Perú
      const days = needed ? Math.round((Date.parse(rule.limite) - Date.parse(today)) / 864e5) : 0;
      overlay.classList.toggle('hidden', !(needed && days < 0));
      box.replaceChildren();
      if (!needed) return;
      link.href = rule.enlace;
      if (days < 0) return;

      const card = document.createElement('section');
      card.className = 'panel-notice';
      const body = document.createElement('div');
      body.className = 'panel-notice-body';
      const title = document.createElement('strong');
      title.className = 'panel-notice-title';
      title.textContent = 'Hay una versión nueva';
      const text = document.createElement('p');
      text.className = 'panel-notice-text';
      text.textContent = days === 0 ? 'Hoy es el último día para actualizar.'
        : days === 1 ? 'Te queda 1 día para actualizar.' : `Te quedan ${days} días para actualizar.`;
      const go = document.createElement('a');
      go.className = 'panel-notice-link';
      go.textContent = 'Actualizar';
      go.href = rule.enlace;
      go.target = '_blank';
      go.rel = 'noopener noreferrer';
      body.append(title, text, go);
      card.append(body);
      box.append(card);
    }

    function start(fs, db) {
      fs.onSnapshot(fs.doc(db, 'versiones', app), { includeMetadataChanges: true }, snap => {
        if (snap.metadata.fromCache) return;
        try {
          if (snap.exists()) localStorage.setItem(KEY, JSON.stringify(snap.data()));
          else localStorage.removeItem(KEY);
        } catch { /* sin espacio */ }
        render();
      }, () => {});
    }

    document.addEventListener('visibilitychange', () => { if (!document.hidden) render(); });
    render();
    return { start };
  }

  let updateGate = null;
  let panelLink = null;
  let accessBlocked = false;

  function setAccessBlocked(blocked) {
    document.getElementById('blockedOverlay').classList.toggle('hidden', !blocked);
    if (blocked === accessBlocked) return;
    accessBlocked = blocked;
    if (!blocked && cloud.email) cloudLoadNow();
  }

  // El APK se suscribe a las notificaciones que envía el panel
  function setPanelTopics(topics) {
    if (!isAndroidApk() || typeof window.AndroidBridge.setNoticeTopics !== 'function') return;
    window.AndroidBridge.setNoticeTopics(JSON.stringify(topics));
    if (!topics.length || window.AndroidBridge.notificationsAllowed()) return;
    try {
      if (localStorage.getItem('panel_permiso_v1')) return; // se pregunta una sola vez
      localStorage.setItem('panel_permiso_v1', '1');
    } catch (_) { return; }
    // Este permiso es para los avisos: no debe activar los recordatorios
    window.__onNotificationPermission = () => {
      window.__onNotificationPermission = onNotificationPermission;
      renderReminders();
    };
    window.AndroidBridge.requestNotifications();
  }

  function initPanelLink() {
    const apk = isAndroidApk();
    panelLink = createPanelLink({
      app: 'ingresos',
      version: (apk && typeof window.AndroidBridge.appVersion === 'function' && window.AndroidBridge.appVersion()) || 'web',
      platform: apk ? 'apk' : 'web',
      box: document.getElementById('panelNotices'),
      onBlocked: setAccessBlocked,
      setTopics: setPanelTopics
    });
    // La web siempre es la última versión: solo el APK puede quedarse atrás
    if (apk && typeof window.AndroidBridge.appVersion === 'function') {
      updateGate = createUpdateGate({
        app: 'ingresos',
        version: window.AndroidBridge.appVersion(),
        box: document.getElementById('updateNotice'),
        overlay: document.getElementById('updateOverlay'),
        link: document.getElementById('updateLink')
      });
    }
    document.getElementById('blockedSignOutBtn').addEventListener('click', finishSignOut);
  }

  function cloudErrorCode(err) {
    if (err && err.cloud) return err.cloud;
    const code = String((err && err.code) || '');
    if (/popup-closed|cancelled-popup/.test(code)) return 'cancel';
    if (code === 'auth/popup-blocked') return 'popup';
    if (/network-request-failed|unavailable|deadline-exceeded/.test(code)) return 'network';
    if (/unauthorized-domain|operation-not-allowed|permission-denied|invalid-credential/.test(code)) return 'config';
    if (/user-token-expired|user-disabled|unauthenticated/.test(code)) return 'signin';
    return 'error';
  }

  // Ejecuta una operación y entrega siempre una respuesta a onCloudResult
  async function runCloud(op, job) {
    let timer;
    try {
      const limit = new Promise((_, reject) => {
        if (op !== 'signIn') timer = setTimeout(() => reject({ cloud: 'network' }), 30000);
      });
      const result = await Promise.race([job(), limit]);
      onCloudResult({ op, ok: true, ...result });
    } catch (err) {
      onCloudResult({ op, ok: false, error: cloudErrorCode(err) });
    } finally {
      clearTimeout(timer);
    }
  }

  function requestGoogleToken() {
    return new Promise((resolve, reject) => {
      googleTokenCallback = (res) => (res.token ? resolve(res.token) : reject({ cloud: res.error }));
      window.AndroidBridge.googleSignIn();
    });
  }

  function cloudSignIn() {
    runCloud('signIn', async () => {
      const { auth, authSdk } = firebase || await loadFirebase();
      if (isAndroidApk()) {
        // Google no permite su ventana web dentro de una app: se usa el selector de Android
        const token = await requestGoogleToken();
        await authSdk.signInWithCredential(auth, authSdk.GoogleAuthProvider.credential(token));
      } else {
        const provider = new authSdk.GoogleAuthProvider();
        provider.setCustomParameters({ prompt: 'select_account' });
        await authSdk.signInWithPopup(auth, provider);
      }
      return { email: auth.currentUser.email };
    });
  }

  async function cloudFolder() {
    const { auth, fs, db } = await loadFirebase();
    const user = auth.currentUser;
    if (!user || user.email !== cloud.email) throw { cloud: 'signin' };
    const doc = (id) => fs.doc(db, 'usuarios', user.uid, 'ingresos', id);
    return { fs, db, doc, all: fs.collection(db, 'usuarios', user.uid, 'ingresos') };
  }

  function cloudLoad() {
    runCloud('load', async () => {
      const { fs, all } = await cloudFolder();
      const docs = {};
      (await fs.getDocsFromServer(all)).forEach((d) => { docs[d.id] = d.data(); });
      if (!docs.datos) return {};
      let content = '';
      for (let i = 0; i < docs.datos.parts; i++) content += docs[`parte_${i}`] ? docs[`parte_${i}`].text : '';
      return { content, modified: docs.datos.modified };
    });
  }

  // Guarda solo si la copia de la nube sigue siendo la que la app conocía
  function cloudSave(json, expected) {
    runCloud('save', async () => {
      const { fs, db, doc } = await cloudFolder();
      const parts = [];
      for (let i = 0; i < json.length; i += CLOUD_PART_CHARS) parts.push(json.slice(i, i + CLOUD_PART_CHARS));
      const modified = new Date().toISOString();
      await fs.runTransaction(db, async (tx) => {
        const current = await tx.get(doc('datos'));
        if (current.exists() && current.data().modified !== expected) throw { cloud: 'conflict' };
        parts.forEach((text, i) => tx.set(doc(`parte_${i}`), { text }));
        const before = current.exists() ? current.data().parts : 0;
        for (let i = parts.length; i < before; i++) tx.delete(doc(`parte_${i}`));
        tx.set(doc('datos'), { modified, parts: parts.length });
      });
      return { modified };
    });
  }

  function cloudData() {
    return { currency: state.currency, daily: state.daily, transactions: state.transactions, agenda: state.agenda };
  }

  function cloudHash(data = cloudData()) {
    const text = JSON.stringify(data);
    let h1 = 0xdeadbeef;
    let h2 = 0x41c6ce57;
    for (let i = 0; i < text.length; i++) {
      const c = text.charCodeAt(i);
      h1 = Math.imul(h1 ^ c, 2654435761);
      h2 = Math.imul(h2 ^ c, 1597334677);
    }
    return `${text.length}-${(h1 >>> 0).toString(36)}-${(h2 >>> 0).toString(36)}`;
  }

  function isLocalEmpty() {
    if (state.agenda.length) return false;
    return state.isDemo || (!Object.keys(state.daily).length && !state.transactions.length);
  }

  function storeCloud() {
    try { localStorage.setItem(CLOUD_KEY, JSON.stringify(cloud)); } catch (_) {}
  }

  function loadCloudState() {
    try {
      const saved = JSON.parse(localStorage.getItem(CLOUD_KEY));
      if (saved && typeof saved.email === 'string') cloud = { ...cloud, ...saved };
    } catch (_) {}
  }

  function markCloudSynced(modified) {
    cloud.modified = modified;
    cloud.hash = cloudHash();
    cloud.savedAt = Date.now();
    cloudError = '';
    storeCloud();
  }

  function queueCloudSave() {
    if (!cloud.email) return;
    clearTimeout(cloudTimer);
    cloudTimer = setTimeout(cloudSaveNow, 3000);
  }

  function cloudSaveNow() {
    if (!cloud.email || cloudBusy || cloudPaused || accessBlocked) return;
    if (state.isDemo || cloudHash() === cloud.hash) { renderAccount(); return; }
    cloudBusy = true;
    cloudSentHash = cloudHash();
    cloudSave(buildBackupJson(), cloud.modified);
    renderAccount();
  }

  function cloudLoadNow() {
    if (!cloud.email || cloudBusy || cloudPaused || accessBlocked) return;
    cloudBusy = true;
    cloudLoad();
    renderAccount();
  }

  // Al abrir, al volver internet o con "Sincronizar": primero se mira qué hay en Google
  function cloudSync() {
    if (cloudConflict) document.getElementById('conflictOverlay').classList.remove('hidden');
    else { cloudPaused = false; cloudLoadNow(); }
  }

  function onCloudResult(res) {
    cloudBusy = false;
    if (!res.ok) {
      if (res.error === 'conflict') { cloudLoadNow(); return; }
      if (res.error !== 'cancel') {
        cloudError = CLOUD_ERRORS[res.error] || CLOUD_ERRORS.error;
        if (res.op === 'signIn') showToast(cloudError, '', null, 5000);
      }
      renderAccount();
      return;
    }

    if (res.op === 'signIn') {
      // Otra cuenta: lo sincronizado antes no vale para esta
      if (res.email !== cloud.email) cloud = { email: res.email, modified: '', hash: '', savedAt: 0 };
      cloudError = '';
      storeCloud();
      showToast(`Sesión iniciada: ${res.email}`);
      if (!document.getElementById('welcomeOverlay').classList.contains('hidden')) showWelcomeStep(2);
      cloudPaused = false;
      cloudLoadNow();
    } else if (res.op === 'save') {
      cloud.modified = res.modified;
      cloud.hash = cloudSentHash;
      cloud.savedAt = Date.now();
      cloudError = '';
      storeCloud();
      if (cloudHash() !== cloud.hash) queueCloudSave(); // hubo cambios mientras se guardaba
    } else if (res.op === 'load') {
      onCloudLoaded(res);
    }
    renderAccount();
  }

  function onCloudLoaded(res) {
    cloudError = '';
    if (!res.content) { // aún no hay copia en esta cuenta
      cloud.modified = '';
      cloud.hash = '';
      cloudSaveNow();
      return;
    }
    if (res.modified === cloud.modified) { // Google no cambió desde la última vez
      cloudSaveNow();
      return;
    }
    try {
      const { currency, daily, transactions, agenda } = JSON.parse(res.content);
      if (cloudHash({ currency, daily, transactions, agenda }) === cloudHash()) { // son iguales
        markCloudSynced(res.modified);
        return;
      }
    } catch (_) {
      // useCloudCopy avisa si no se puede leer
    }
    const localUnchanged = cloud.hash ? cloudHash() === cloud.hash : isLocalEmpty();
    if (localUnchanged) {
      useCloudCopy(res);
      return;
    }
    cloudPaused = true;
    cloudConflict = res;
    const when = new Date(res.modified);
    document.getElementById('conflictText').textContent =
      `La copia de Google es del ${when.toLocaleDateString('es-PE')} a las ${when.toLocaleTimeString('es-PE', { hour: '2-digit', minute: '2-digit' })} y no coincide con los datos de este celular. La que no elijas se reemplaza.`;
    document.getElementById('conflictOverlay').classList.remove('hidden');
  }

  function useCloudCopy(res) {
    if (importBackupJsonText(res.content, 'Datos recuperados de tu cuenta de Google')) {
      markCloudSynced(res.modified);
    } else {
      cloudPaused = true; // no sobrescribir una copia que no se entiende
      cloudError = CLOUD_ERRORS.file;
    }
  }

  function resolveConflict(choice) {
    document.getElementById('conflictOverlay').classList.add('hidden');
    const res = cloudConflict;
    if (!res || choice === 'later') { renderAccount(); return; }
    cloudConflict = null;
    cloudPaused = false;
    if (choice === 'google') {
      useCloudCopy(res);
    } else {
      cloud.modified = res.modified;
      cloud.hash = '';
      state.isDemo = false;
      cloudSaveNow();
    }
    renderAccount();
  }

  function cloudSignOut() {
    openConfirm(
      '¿Cerrar sesión de Google?',
      'Tus datos siguen en este celular y en tu cuenta, pero los cambios nuevos ya no se guardarán en Google.',
      finishSignOut
    );
  }

  function finishSignOut() {
    clearTimeout(cloudTimer);
    cloud = { email: '', modified: '', hash: '', savedAt: 0 };
    cloudError = '';
    cloudPaused = false;
    cloudConflict = null;
    storeCloud();
    renderAccount();
    loadFirebase().then(({ auth, authSdk }) => authSdk.signOut(auth)).catch(() => {});
    if (isAndroidApk()) window.AndroidBridge.googleSignOut();
    showToast('Sesión cerrada');
  }

  function renderAccount() {
    if (!hasAccountSupport()) return;
    const signedIn = Boolean(cloud.email);
    let status = 'Guarda toda tu información en tu cuenta y recupérala si cambias de celular.';
    if (signedIn) {
      if (cloudConflict) status = 'Hay dos versiones de tus datos. Toca "Sincronizar" para elegir.';
      else if (cloudError) status = cloudError;
      else if (cloudBusy) status = 'Sincronizando...';
      else if (state.isDemo) status = 'Se guardará cuando registres tus propios datos.';
      else if (cloudHash() !== cloud.hash) status = 'Cambios pendientes de guardar...';
      else status = `Guardado automático activo. Último cambio guardado: ${new Date(cloud.savedAt).toLocaleString('es-PE', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`;
    } else if (cloudError) {
      status = cloudError;
    }
    document.getElementById('googleTitle').textContent = signedIn ? cloud.email : 'Cuenta de Google';
    document.getElementById('googleStatus').textContent = status;
    document.getElementById('footerText').textContent = signedIn
      ? 'Tus datos se guardan solos en tu cuenta de Google y también funcionan sin internet.'
      : 'Tus datos se guardan en este dispositivo y funcionan sin internet. Inicia sesión con Google para guardarlos también en tu cuenta.';
    document.getElementById('googleSignInBtn').classList.toggle('hidden', signedIn && cloudError !== CLOUD_ERRORS.signin);
    document.getElementById('googleSyncBtn').classList.toggle('hidden', !signedIn);
    document.getElementById('googleSignOutBtn').classList.toggle('hidden', !signedIn);

    if (!hasPinSupport()) return;
    const pinOn = window.AndroidBridge.pinEnabled();
    document.getElementById('pinStatus').textContent = pinOn
      ? 'Activo. Se pide cada vez que abres la app.'
      : 'Pide 4 números para abrir la app.';
    document.getElementById('pinCreateBtn').classList.toggle('hidden', pinOn);
    document.getElementById('pinChangeBtn').classList.toggle('hidden', !pinOn);
    document.getElementById('pinRemoveBtn').classList.toggle('hidden', !pinOn);
  }

  // --- PIN ---
  function openPin(mode) {
    pinMode = mode;
    pinDigits = '';
    document.getElementById('pinTitle').textContent = mode.title;
    document.getElementById('pinError').textContent = '';
    document.getElementById('pinForgotBtn').classList.toggle('hidden', !mode.lock);
    document.getElementById('pinCancelBtn').classList.toggle('hidden', Boolean(mode.lock));
    document.getElementById('pinOverlay').classList.remove('hidden');
    renderPinDots();
  }

  function closePin() {
    clearInterval(pinWaitTimer);
    pinWaitTimer = null;
    pinMode = null;
    pinDigits = '';
    document.getElementById('pinOverlay').classList.add('hidden');
    document.documentElement.classList.remove('locked');
  }

  function lockApp() {
    if (!hasPinSupport() || !window.AndroidBridge.pinEnabled()) return;
    if (document.activeElement) document.activeElement.blur();
    document.documentElement.classList.add('locked');
    openPin({ lock: true, title: 'Ingresa tu PIN', onDone: (pin) => { if (checkPin(pin)) { closePin(); maybeWelcome(); } } });
  }

  function renderPinDots() {
    document.querySelectorAll('#pinDots span').forEach((dot, i) => dot.classList.toggle('is-on', i < pinDigits.length));
    document.getElementById('pinDots').setAttribute('aria-label', `${pinDigits.length} de ${PIN_LENGTH} números`);
  }

  function pressPin(key) {
    if (!pinMode || pinWaitTimer) return;
    if (key === 'del') pinDigits = pinDigits.slice(0, -1);
    else if (pinDigits.length < PIN_LENGTH) pinDigits += key;
    document.getElementById('pinError').textContent = '';
    renderPinDots();
    if (pinDigits.length === PIN_LENGTH) {
      const pin = pinDigits;
      const mode = pinMode;
      setTimeout(() => { // deja ver el último punto
        if (pinMode !== mode || pinDigits !== pin) return;
        pinDigits = '';
        renderPinDots();
        mode.onDone(pin);
      }, 120);
    }
  }

  // checkPin de Android: 0 = correcto, -1 = incorrecto, >0 = segundos de espera
  function checkPin(pin) {
    const result = window.AndroidBridge.pinCheck(pin);
    if (result === 0) return true;
    if (result < 0) {
      document.getElementById('pinError').textContent = 'PIN incorrecto';
      return false;
    }
    let left = result;
    const tick = () => {
      if (left <= 0) {
        clearInterval(pinWaitTimer);
        pinWaitTimer = null;
        document.getElementById('pinError').textContent = '';
        return;
      }
      document.getElementById('pinError').textContent = `Demasiados intentos. Espera ${left} s.`;
      left--;
    };
    clearInterval(pinWaitTimer);
    pinWaitTimer = setInterval(tick, 1000);
    tick();
    return false;
  }

  function createPin(currentPin, onSaved) {
    openPin({
      title: 'Crea un PIN de 4 números',
      onDone: (first) => openPin({
        title: 'Repite el PIN',
        onDone: (second) => {
          if (first !== second) {
            createPin(currentPin, onSaved);
            document.getElementById('pinError').textContent = 'No coinciden. Empieza de nuevo.';
            return;
          }
          const saved = window.AndroidBridge.pinSet(currentPin, second);
          closePin();
          renderAccount();
          showToast(saved ? 'PIN guardado' : 'No se pudo guardar el PIN');
          if (saved && onSaved) onSaved();
        }
      })
    });
  }

  function askCurrentPin(onOk) {
    openPin({ title: 'Ingresa tu PIN actual', onDone: (pin) => { if (checkPin(pin)) onOk(pin); } });
  }

  function onPinForgot(result) {
    if (result === 'ok') {
      closePin();
      renderAccount();
      showToast('PIN eliminado. Crea uno nuevo.', 'Crear PIN', () => createPin('', null), 8000);
    } else if (result === 'unavailable') {
      document.getElementById('pinError').textContent = 'Tu celular no tiene bloqueo de pantalla, así que no se puede comprobar que eres tú.';
    }
  }

  // --- Primera vez: Google y luego PIN ---
  function showWelcomeStep(step) {
    document.getElementById('welcomeStep1').classList.toggle('hidden', step !== 1);
    document.getElementById('welcomeStep2').classList.toggle('hidden', step !== 2);
    document.getElementById('welcomeOverlay').classList.remove('hidden');
    if (step === 2 && window.AndroidBridge.pinEnabled()) finishWelcome();
  }

  function finishWelcome() {
    document.getElementById('welcomeOverlay').classList.add('hidden');
    try { localStorage.setItem(WELCOME_KEY, '1'); } catch (_) {}
  }

  function maybeWelcome() {
    let seen = false;
    try { seen = Boolean(localStorage.getItem(WELCOME_KEY)); } catch (_) {}
    if (!seen) showWelcomeStep(cloud.email ? 2 : 1);
  }

  function initAccount() {
    if (!hasAccountSupport()) return;
    const on = (id, fn) => document.getElementById(id).addEventListener('click', fn);
    const signIn = () => {
      if (cloudBusy) return;
      cloudBusy = true;
      cloudSignIn();
      renderAccount();
    };
    loadCloudState();
    initPanelLink();
    document.getElementById('sec-cuenta').classList.remove('hidden');
    on('googleSignInBtn', signIn);
    on('googleSyncBtn', cloudSync);
    on('googleSignOutBtn', cloudSignOut);
    on('conflictGoogleBtn', () => resolveConflict('google'));
    on('conflictLocalBtn', () => resolveConflict('local'));
    on('conflictLaterBtn', () => resolveConflict('later'));
    on('pinCreateBtn', () => createPin('', null));
    on('pinChangeBtn', () => askCurrentPin((pin) => createPin(pin, null)));
    on('pinRemoveBtn', () => askCurrentPin((pin) => {
      window.AndroidBridge.pinRemove(pin);
      closePin();
      renderAccount();
      showToast('PIN eliminado');
    }));
    on('pinCancelBtn', closePin);
    on('pinForgotBtn', () => window.AndroidBridge.pinForgot());
    on('welcomeGoogleBtn', signIn);
    on('welcomeSkipGoogleBtn', () => showWelcomeStep(2));
    on('welcomePinBtn', () => createPin('', finishWelcome));
    on('welcomeSkipPinBtn', finishWelcome);
    document.getElementById('pinPad').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-pin]');
      if (btn) pressPin(btn.dataset.pin);
    });
    window.addEventListener('online', () => { loadFirebase().catch(() => {}); if (cloudError || cloudHash() !== cloud.hash) cloudLoadNow(); });

    window.__onGoogleToken = (res) => { if (googleTokenCallback) googleTokenCallback(res); };
    window.__onPinForgot = onPinForgot;
    window.__androidLock = lockApp;

    renderAccount();
    document.getElementById('pinRow').classList.toggle('hidden', !hasPinSupport());
    if (hasPinSupport()) {
      if (window.AndroidBridge.pinEnabled()) lockApp();
      else maybeWelcome();
    }
    // Cargar antes del toque: el navegador bloquea la ventana de Google si se abre tarde
    loadFirebase().catch(() => {});
    cloudLoadNow();
  }

  // Navigation
  function selectMonth(monthIdx, scrollToCal = false) {
    state.viewMonth = monthIdx;
    highlightedWeekIndex = null;
    const { year, month } = parseDateKey(state.selectedDate);
    if (year !== state.viewYear || month !== state.viewMonth) {
      const day = (state.viewYear === todayObj.getFullYear() && state.viewMonth === todayObj.getMonth())
        ? todayObj.getDate()
        : 1;
      state.selectedDate = toDateKey(state.viewYear, state.viewMonth, day);
      document.getElementById('txDate').value = state.selectedDate;
    }
    renderAll();
    if (scrollToCal) {
      document.getElementById('sec-calendario').scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }

  function changeMonthBy(delta) {
    let m = state.viewMonth + delta;
    let y = state.viewYear;
    if (m < 0) { m = 11; y--; }
    if (m > 11) { m = 0; y++; }
    state.viewYear = y;
    selectMonth(m, false);
  }

  function changeYearBy(delta) {
    state.viewYear += delta;
    highlightedWeekIndex = null;
    selectMonth(state.viewMonth, false);
  }

  // Day modal
  function openDayModal(dateKey) {
    state.selectedDate = dateKey;
    const { year, month } = parseDateKey(dateKey);
    state.viewYear = year;
    state.viewMonth = month;
    document.getElementById('txDate').value = dateKey;
    renderDayModal();
    renderAll();
    document.getElementById('dayModalOverlay').classList.remove('hidden');
    setTimeout(() => {
      const inp = document.getElementById('modalDailyInput');
      inp.focus();
      inp.select();
    }, 50);
  }

  function closeDayModal() {
    document.getElementById('dayModalOverlay').classList.add('hidden');
  }

  function renderDayModal() {
    const s = getDaySummary(state.selectedDate);
    document.getElementById('dayModalTitle').textContent = formatLongDate(state.selectedDate);
    document.getElementById('modalSumBase').textContent = fmtCompact(s.base);
    document.getElementById('modalSumExtra').textContent = `+${fmtCompact(s.extra)}`;
    document.getElementById('modalSumExp').textContent = `−${fmtCompact(s.expense)}`;
    const netEl = document.getElementById('modalSumNet');
    netEl.textContent = fmtCompact(s.net);
    netEl.className = `f-val tabular ${s.net > 0 ? 'text-success' : (s.net < 0 ? 'text-error' : '')}`;

    document.getElementById('modalDailyInput').value = s.base ? String(s.base) : '';
    document.getElementById('modalDailyNote').value = s.note;

    updateTypeToggleUI(
      modalTxType,
      document.getElementById('modalTxIncomeBtn'),
      document.getElementById('modalTxExpenseBtn')
    );

    const listEl = document.getElementById('modalTxList');
    if (s.txs.length === 0) {
      listEl.innerHTML = '<p class="text-xs text-muted text-center" style="padding:10px 0">Sin extras ni gastos registrados en este día.</p>';
      return;
    }

    listEl.innerHTML = s.txs.map((t) => {
      const isInc = t.type === 'income';
      return `
        <div class="modal-tx-item">
          <div style="min-width:0">
            <div class="text-xs font-semibold" style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap">${escapeHtml(t.desc || t.category)}</div>
            <div class="text-xs text-muted">${escapeHtml(t.category)}</div>
          </div>
          <div class="row-gap" style="flex-shrink:0">
            <span class="text-xs font-bold tabular ${isInc ? 'text-success' : 'text-error'}">${isInc ? '+' : '−'}${fmtMoney(t.amount)}</span>
            <button type="button" data-modal-del-tx="${t.id}" class="btn btn-subtle btn-xs text-error" aria-label="Eliminar">×</button>
          </div>
        </div>
      `;
    }).join('');

    listEl.querySelectorAll('[data-modal-del-tx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        deleteTx(btn.dataset.modalDelTx);
        renderDayModal();
      });
    });
  }

  // CRUD
  function saveDailyAmount(dateKey, amount, note) {
    const clean = round2(amount);
    const cleanNote = (note || '').trim();
    if (clean === 0 && !cleanNote) {
      delete state.daily[dateKey];
    } else {
      state.daily[dateKey] = { amount: clean, note: cleanNote };
    }
    state.isDemo = false;
    saveState();
    renderAll();
  }

  function startEditTx(id) {
    const tx = state.transactions.find((t) => t.id === id);
    if (!tx) return;
    editingTxId = id;
    txType = tx.type;
    updateTypeToggleUI(txType, document.getElementById('txTypeIncome'), document.getElementById('txTypeExpense'));
    populateCategorySelect(document.getElementById('txCat'), txType, tx.category);
    document.getElementById('txDate').value = tx.date;
    document.getElementById('txDesc').value = tx.desc || '';
    document.getElementById('txAmount').value = String(tx.amount);
    document.getElementById('txSubmitBtn').textContent = 'Guardar cambios';
    document.getElementById('txEditingBadge').classList.remove('hidden');
    document.getElementById('sec-movimientos').scrollIntoView({ behavior: 'smooth', block: 'start' });
    document.getElementById('txAmount').focus();
  }

  function resetTxForm() {
    editingTxId = null;
    document.getElementById('txDesc').value = '';
    document.getElementById('txAmount').value = '';
    document.getElementById('txFormError').textContent = '';
    document.getElementById('txSubmitBtn').textContent = 'Agregar movimiento';
    document.getElementById('txEditingBadge').classList.add('hidden');
  }

  function deleteTx(id) {
    const idx = state.transactions.findIndex((t) => t.id === id);
    if (idx === -1) return;
    undoSnapshot = { tx: state.transactions[idx], idx };
    state.transactions.splice(idx, 1);
    if (editingTxId === id) resetTxForm();
    state.isDemo = false;
    saveState();
    renderAll();
    showToast('Movimiento eliminado', 'Deshacer', () => {
      if (!undoSnapshot) return;
      state.transactions.splice(undoSnapshot.idx, 0, undoSnapshot.tx);
      undoSnapshot = null;
      saveState();
      renderAll();
      if (!document.getElementById('dayModalOverlay').classList.contains('hidden')) renderDayModal();
      showToast('Movimiento restaurado');
    }, 5000);
  }

  // Export / Import
  function downloadFile(filename, content, mime) {
    if (isAndroidApk() && typeof window.AndroidBridge.saveFile === 'function') {
      window.AndroidBridge.saveFile(filename, content, mime);
      return;
    }
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function exportCsv() {
    const rows = [['Fecha', 'Tipo', 'Descripcion', 'Categoria', 'Monto']];
    const allDates = new Set(Object.keys(state.daily));
    state.transactions.forEach((t) => allDates.add(t.date));
    const sortedDates = Array.from(allDates).sort();

    for (const d of sortedDates) {
      const entry = state.daily[d];
      if (entry && entry.amount) {
        rows.push([d, 'Ingreso diario', entry.note || 'Ingreso base', 'Diario', round2(entry.amount)]);
      }
      for (const t of state.transactions.filter((x) => x.date === d)) {
        const signed = t.type === 'income' ? round2(t.amount) : -round2(t.amount);
        rows.push([d, t.type === 'income' ? 'Ingreso extra (+)' : 'Gasto (-)', t.desc || t.category, t.category, signed]);
      }
    }

    const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');
    downloadFile(`control-ingresos-${state.viewYear}.csv`, '\uFEFF' + csv, 'text/csv;charset=utf-8;');
    showToast('CSV exportado');
  }

  function importBackupJsonText(text, okMessage) {
    try {
      const data = JSON.parse(String(text));
      if (!data || typeof data !== 'object' || typeof data.daily !== 'object' || !Array.isArray(data.transactions)) {
        throw new Error('Inválido');
      }
      if (typeof data.currency === 'string') state.currency = data.currency;
      if (['auto', 'light', 'dark'].includes(data.theme)) state.theme = data.theme;
      state.daily = data.daily;
      state.transactions = data.transactions;
      // Los respaldos antiguos no traen agenda: en ese caso se conserva la actual
      if (Array.isArray(data.agenda)) state.agenda = sanitizeAgenda(data.agenda);
      state.isDemo = false;
      applyTheme();
      saveState();
      renderAll();
      showToast(okMessage);
      return true;
    } catch (_) {
      showToast('El archivo JSON no es válido');
      return false;
    }
  }

  function buildBackupJson() {
    return JSON.stringify({
      version: 1,
      exportedAt: new Date().toISOString(),
      currency: state.currency,
      theme: state.theme,
      daily: state.daily,
      transactions: state.transactions,
      agenda: state.agenda
    }, null, 2);
  }

  function exportJson() {
    const payload = buildBackupJson();
    downloadFile(`respaldo-ingresos-${TODAY_KEY}.json`, payload, 'application/json');
    showToast('Respaldo JSON guardado');
  }

  // Mobile bottom nav active indicator on scroll
  function setupScrollSpy() {
    const navItems = Array.from(document.querySelectorAll('.bnav-item'));
    const sections = navItems.map((a) => document.getElementById(a.dataset.nav)).filter(Boolean);
    if (sections.length === 0) return;

    const nav = navItems[0].parentElement;
    const pill = document.createElement('div');
    pill.className = 'bnav-pill';
    pill.setAttribute('aria-hidden', 'true');
    navItems.forEach((a) => {
      const copy = document.createElement('span');
      copy.className = 'bnav-item';
      copy.append(...Array.from(a.children, (el) => el.cloneNode(true)));
      pill.append(copy);
    });
    nav.append(pill);

    let current = -1;
    const setActive = (id) => {
      const index = navItems.findIndex((a) => a.dataset.nav === id);
      if (index === current) return;
      pill.classList.toggle('to-right', index > current);
      pill.classList.toggle('to-left', index < current);
      current = index;
      const step = 100 / navItems.length;
      pill.style.setProperty('--pill-l', `${index * step}%`);
      pill.style.setProperty('--pill-r', `${(navItems.length - 1 - index) * step}%`);
      pill.style.setProperty('--pill-color', getComputedStyle(navItems[index]).getPropertyValue('--block'));
      navItems.forEach((a, i) => {
        a.classList.toggle('is-active', i === index);
        if (i === index) a.setAttribute('aria-current', 'true');
        else a.removeAttribute('aria-current');
      });
    };

    // Activo: el último bloque cuyo inicio ya pasó el 40% superior de la pantalla
    let queued = false;
    let tapTimer = null; // tras tocar un botón, la pastilla va directo sin parar en los bloques intermedios
    const update = () => {
      queued = false;
      if (tapTimer) return;
      const line = window.innerHeight * 0.4;
      const passed = sections.filter((s) => s.getBoundingClientRect().top <= line);
      setActive((passed[passed.length - 1] || sections[0]).id);
    };
    const holdTap = (ms) => {
      clearTimeout(tapTimer);
      tapTimer = setTimeout(releaseTap, ms);
    };
    const releaseTap = () => {
      clearTimeout(tapTimer);
      tapTimer = null;
      update();
    };
    navItems.forEach((a) => a.addEventListener('click', () => {
      setActive(a.dataset.nav);
      holdTap(700); // margen para que empiece a moverse en un celular lento
    }));
    window.addEventListener('scroll', () => {
      if (tapTimer) holdTap(200); // 200 ms sin desplazarse: ya llegó
      if (queued) return;
      queued = true;
      requestAnimationFrame(update);
    }, { passive: true });
    // Si el usuario desliza con el dedo, manda el desplazamiento
    window.addEventListener('touchmove', () => { if (tapTimer) releaseTap(); }, { passive: true });
    update();
  }

  // Service Worker registration
  function registerServiceWorker() {
    if (isAndroidApk() || !('serviceWorker' in navigator)) return;
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('./sw.js').then((reg) => {
        swRegistration = reg;
        if (reg.waiting) {
          showUpdateToast();
        }
        reg.addEventListener('updatefound', () => {
          const newWorker = reg.installing;
          if (!newWorker) return;
          newWorker.addEventListener('statechange', () => {
            if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
              showUpdateToast();
            }
          });
        });
      }).catch(() => {
        // Silently ignore SW registration errors (e.g., opened via file://)
      });

      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (refreshing) return;
        refreshing = true;
        window.location.reload();
      });
    });
  }

  function showUpdateToast() {
    showToast('Nueva versión disponible', 'Actualizar', () => {
      if (swRegistration && swRegistration.waiting) {
        swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
      }
    }, 10000);
  }

  // Event binding
  function bindEvents() {
    document.getElementById('yearPrevBtn').addEventListener('click', () => changeYearBy(-1));
    document.getElementById('yearNextBtn').addEventListener('click', () => changeYearBy(1));
    document.getElementById('annualYearPrev').addEventListener('click', () => changeYearBy(-1));
    document.getElementById('annualYearNext').addEventListener('click', () => changeYearBy(1));
    document.getElementById('monthPrevBtn').addEventListener('click', () => changeMonthBy(-1));
    document.getElementById('monthNextBtn').addEventListener('click', () => changeMonthBy(1));
    document.getElementById('monthSelect').addEventListener('change', (e) => selectMonth(Number(e.target.value), false));
    document.getElementById('todayBtn').addEventListener('click', () => {
      state.viewYear = todayObj.getFullYear();
      state.selectedDate = TODAY_KEY;
      selectMonth(todayObj.getMonth(), false);
    });

    document.getElementById('currencySelect').addEventListener('change', (e) => {
      state.currency = e.target.value;
      saveState();
      renderAll();
    });

    document.getElementById('themeToggleBtn').addEventListener('click', cycleTheme);
    document.getElementById('clearWeekHighlightBtn').addEventListener('click', () => {
      highlightedWeekIndex = null;
      renderAll();
    });

    // Install flows
    document.getElementById('installHeaderBtn').addEventListener('click', triggerInstall);
    document.getElementById('installBannerBtn').addEventListener('click', triggerInstall);
    document.getElementById('installMenuBtn').addEventListener('click', () => {
      menu.classList.add('hidden');
      menuBtn.setAttribute('aria-expanded', 'false');
      triggerInstall();
    });
    document.getElementById('installBannerDismissBtn').addEventListener('click', () => {
      state.installBannerDismissed = true;
      saveState();
      updateInstallUI();
    });
    const closeIos = () => document.getElementById('iosModalOverlay').classList.add('hidden');
    document.getElementById('iosModalCloseBtn').addEventListener('click', closeIos);
    document.getElementById('iosModalOkBtn').addEventListener('click', closeIos);
    document.getElementById('iosModalOverlay').addEventListener('click', (e) => {
      if (e.target.id === 'iosModalOverlay') closeIos();
    });

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      updateInstallUI();
    });
    window.addEventListener('appinstalled', () => {
      deferredInstallPrompt = null;
      updateInstallUI();
      showToast('App instalada correctamente');
    });

    window.addEventListener('online', () => { updateOfflineBanner(); showToast('Conexión restaurada'); });
    window.addEventListener('offline', updateOfflineBanner);
    window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

    // Data menu
    const menuBtn = document.getElementById('dataMenuBtn');
    const menu = document.getElementById('dataMenu');
    menuBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const willOpen = menu.classList.contains('hidden');
      menu.classList.toggle('hidden', !willOpen);
      menuBtn.setAttribute('aria-expanded', String(willOpen));
    });
    document.addEventListener('click', () => {
      menu.classList.add('hidden');
      menuBtn.setAttribute('aria-expanded', 'false');
    });
    menu.addEventListener('click', (e) => e.stopPropagation());

    document.getElementById('exportCsvBtn').addEventListener('click', () => { menu.classList.add('hidden'); exportCsv(); });
    document.getElementById('exportJsonBtn').addEventListener('click', () => { menu.classList.add('hidden'); exportJson(); });

    document.getElementById('importJsonInput').addEventListener('change', (e) => {
      menu.classList.add('hidden');
      const file = e.target.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        importBackupJsonText(reader.result, 'Respaldo importado');
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    document.getElementById('loadDemoBtn').addEventListener('click', () => {
      menu.classList.add('hidden');
      openConfirm(
        '¿Cargar datos de ejemplo?',
        'Esto reemplazará tus registros actuales por un ejemplo realista del año en curso.',
        () => {
          buildDemoData();
          state.viewYear = todayObj.getFullYear();
          state.viewMonth = todayObj.getMonth();
          renderAll();
          showToast('Datos de ejemplo cargados');
        }
      );
    });

    // La agenda nunca trae datos de ejemplo, así que "Empezar en blanco" la conserva
    const clearAction = (includeAgenda) => {
      openConfirm(
        '¿Limpiar todos los datos?',
        `Se borrarán todos los ingresos diarios, extras (+) y gastos (−) guardados${includeAgenda ? ', además de tu agenda' : '. Tu agenda se conserva'}.${cloud.email ? ' También se borrarán de tu cuenta de Google.' : ''} Haz un respaldo JSON antes si lo necesitas.`,
        () => {
          state.daily = {};
          state.transactions = [];
          if (includeAgenda) state.agenda = [];
          state.isDemo = false;
          state.demoBannerDismissed = true;
          resetTxForm();
          saveState();
          renderAll();
          showToast('Datos borrados. Listo para empezar de cero.');
        }
      );
    };

    document.getElementById('clearAllBtn').addEventListener('click', () => { menu.classList.add('hidden'); clearAction(true); });
    document.getElementById('bannerClearBtn').addEventListener('click', () => clearAction(false));
    document.getElementById('bannerDismissBtn').addEventListener('click', () => {
      state.demoBannerDismissed = true;
      saveState();
      renderAll();
    });

    // Main tx form
    const txIncBtn = document.getElementById('txTypeIncome');
    const txExpBtn = document.getElementById('txTypeExpense');
    txIncBtn.addEventListener('click', () => {
      txType = 'income';
      updateTypeToggleUI(txType, txIncBtn, txExpBtn);
      populateCategorySelect(document.getElementById('txCat'), txType);
    });
    txExpBtn.addEventListener('click', () => {
      txType = 'expense';
      updateTypeToggleUI(txType, txIncBtn, txExpBtn);
      populateCategorySelect(document.getElementById('txCat'), txType);
    });
    document.getElementById('cancelEditTxBtn').addEventListener('click', resetTxForm);

    document.getElementById('txForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const dateVal = document.getElementById('txDate').value;
      const descVal = document.getElementById('txDesc').value.trim();
      const catVal = document.getElementById('txCat').value;
      const amountVal = parseAmount(document.getElementById('txAmount').value);
      const errEl = document.getElementById('txFormError');

      if (!dateVal) { errEl.textContent = 'Selecciona una fecha válida.'; return; }
      if (!Number.isFinite(amountVal) || amountVal <= 0) { errEl.textContent = 'Ingresa un monto mayor a 0.'; return; }
      errEl.textContent = '';

      if (editingTxId) {
        const idx = state.transactions.findIndex((t) => t.id === editingTxId);
        if (idx !== -1) {
          state.transactions[idx] = { ...state.transactions[idx], date: dateVal, type: txType, amount: amountVal, desc: descVal || catVal, category: catVal };
        }
        showToast('Movimiento actualizado');
      } else {
        state.transactions.push({ id: uid(), date: dateVal, type: txType, amount: amountVal, desc: descVal || catVal, category: catVal });
        showToast(txType === 'income' ? `+${fmtMoney(amountVal)} sumado` : `−${fmtMoney(amountVal)} restado`);
      }

      const { year, month } = parseDateKey(dateVal);
      state.viewYear = year;
      state.viewMonth = month;
      state.selectedDate = dateVal;
      state.isDemo = false;

      resetTxForm();
      saveState();
      renderAll();
    });

    // Agenda
    document.getElementById('agendaForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const dateEl = document.getElementById('agendaDate');
      const titleEl = document.getElementById('agendaTitle');
      const amountEl = document.getElementById('agendaAmount');
      const errEl = document.getElementById('agendaFormError');
      const title = titleEl.value.trim();
      const hasAmount = amountEl.value.trim() !== '';
      const amount = hasAmount ? parseAmount(amountEl.value) : null;

      if (!/^\d{4}-\d{2}-\d{2}$/.test(dateEl.value)) { errEl.textContent = 'Selecciona una fecha válida.'; return; }
      if (!title) { errEl.textContent = 'Escribe el concepto.'; return; }
      if (hasAmount && !(amount > 0)) { errEl.textContent = 'El monto debe ser mayor a 0, o déjalo vacío.'; return; }
      errEl.textContent = '';

      state.agenda.push({ id: uid(), date: dateEl.value, title, kind: agendaKind, amount, done: false });
      titleEl.value = '';
      amountEl.value = '';
      saveState();
      renderAgenda();
      showToast('Agregado a la agenda');
    });
    document.getElementById('agendaList').addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.dataset.agendaToggle) toggleAgendaItem(btn.dataset.agendaToggle);
      else if (btn.dataset.agendaDel) deleteAgendaItem(btn.dataset.agendaDel);
    });
    document.getElementById('agendaBannerBtn').addEventListener('click', () => {
      document.getElementById('sec-agenda').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    const kindPayBtn = document.getElementById('agendaKindPay');
    const kindCollectBtn = document.getElementById('agendaKindCollect');
    const setAgendaKind = (kind) => {
      agendaKind = kind;
      updateTypeToggleUI(kind === 'collect' ? 'income' : 'expense', kindCollectBtn, kindPayBtn);
    };
    kindPayBtn.addEventListener('click', () => setAgendaKind('pay'));
    kindCollectBtn.addEventListener('click', () => setAgendaKind('collect'));
    setAgendaKind('pay');

    // Recordatorios
    document.getElementById('reminderToggleBtn').addEventListener('click', toggleReminders);
    document.getElementById('reminderTestBtn').addEventListener('click', testReminder);
    [['reminderDailyTime', 'dailyTime'], ['reminderAgendaTime', 'agendaTime']].forEach(([elId, key]) => {
      document.getElementById(elId).addEventListener('change', (e) => {
        if (!TIME_RE.test(e.target.value)) { renderReminders(); return; }
        state.reminders[key] = e.target.value;
        saveState();
        renderDailyBanner();
      });
    });
    document.getElementById('dailyBannerAddBtn').addEventListener('click', () => openDayModal(currentDateKey()));
    document.getElementById('dailyBannerHideBtn').addEventListener('click', () => {
      dailyBannerHiddenOn = currentDateKey();
      try { localStorage.setItem(BANNER_HIDDEN_KEY, dailyBannerHiddenOn); } catch (_) {}
      renderDailyBanner();
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) return;
      renderAgenda();
      renderDailyBanner();
      renderReminders();
      queueReminderSync();
    });
    setInterval(() => {
      if (document.hidden) checkWebReminders();
      else renderDailyBanner();
    }, 60000);

    // Filters
    document.getElementById('txScopeFilter').addEventListener('change', renderTransactionsList);
    document.getElementById('txSearch').addEventListener('input', renderTransactionsList);
    document.querySelectorAll('[data-tx-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        txFilterType = btn.dataset.txFilter;
        renderTransactionsList();
      });
    });

    // Day modal
    document.getElementById('modalCloseBtn').addEventListener('click', closeDayModal);
    document.getElementById('dayModalOverlay').addEventListener('click', (e) => {
      if (e.target.id === 'dayModalOverlay') closeDayModal();
    });
    document.getElementById('modalPrevDay').addEventListener('click', () => openDayModal(shiftDateKey(state.selectedDate, -1)));
    document.getElementById('modalNextDay').addEventListener('click', () => openDayModal(shiftDateKey(state.selectedDate, 1)));

    document.querySelectorAll('.quick-add-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const inp = document.getElementById('modalDailyInput');
        const cur = parseAmount(inp.value);
        inp.value = String(round2((Number.isFinite(cur) && cur > 0 ? cur : 0) + Number(btn.dataset.quickAdd)));
      });
    });

    document.getElementById('modalZeroDailyBtn').addEventListener('click', () => {
      document.getElementById('modalDailyInput').value = '';
      saveDailyAmount(state.selectedDate, 0, document.getElementById('modalDailyNote').value);
      renderDayModal();
      showToast('Ingreso diario limpiado');
    });

    document.getElementById('modalDailyForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const raw = document.getElementById('modalDailyInput').value;
      const amount = raw.trim() === '' ? 0 : parseAmount(raw);
      if (!Number.isFinite(amount) || amount < 0) {
        showToast('Ingresa un monto válido (0 o mayor)');
        return;
      }
      saveDailyAmount(state.selectedDate, amount, document.getElementById('modalDailyNote').value);
      renderDayModal();
      showToast(`Guardado: ${fmtMoney(amount)}`);
    });

    const mIncBtn = document.getElementById('modalTxIncomeBtn');
    const mExpBtn = document.getElementById('modalTxExpenseBtn');
    mIncBtn.addEventListener('click', () => {
      modalTxType = 'income';
      updateTypeToggleUI(modalTxType, mIncBtn, mExpBtn);
      populateCategorySelect(document.getElementById('modalTxCat'), modalTxType);
    });
    mExpBtn.addEventListener('click', () => {
      modalTxType = 'expense';
      updateTypeToggleUI(modalTxType, mIncBtn, mExpBtn);
      populateCategorySelect(document.getElementById('modalTxCat'), modalTxType);
    });

    document.getElementById('modalTxForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const desc = document.getElementById('modalTxDesc').value.trim();
      const cat = document.getElementById('modalTxCat').value;
      const amount = parseAmount(document.getElementById('modalTxAmount').value);
      if (!Number.isFinite(amount) || amount <= 0) {
        showToast('Ingresa un monto mayor a 0');
        return;
      }
      state.transactions.push({ id: uid(), date: state.selectedDate, type: modalTxType, amount, desc: desc || cat, category: cat });
      state.isDemo = false;
      document.getElementById('modalTxDesc').value = '';
      document.getElementById('modalTxAmount').value = '';
      saveState();
      renderDayModal();
      renderAll();
      showToast(modalTxType === 'income' ? `+${fmtMoney(amount)} agregado al día` : `−${fmtMoney(amount)} restado al día`);
    });

    // Confirm modal
    document.getElementById('confirmCancelBtn').addEventListener('click', closeConfirm);
    document.getElementById('confirmOverlay').addEventListener('click', (e) => {
      if (e.target.id === 'confirmOverlay') closeConfirm();
    });
    document.getElementById('confirmOkBtn').addEventListener('click', () => {
      const cb = confirmCallback;
      closeConfirm();
      if (cb) cb();
    });

    // Toast action
    document.getElementById('toastUndoBtn').addEventListener('click', () => {
      const fn = toastActionCb;
      toastActionCb = null;
      document.getElementById('toast').classList.add('hidden');
      if (fn) fn();
    });

    // Keyboard escape
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        if (!document.getElementById('confirmOverlay').classList.contains('hidden')) closeConfirm();
        else if (!document.getElementById('iosModalOverlay').classList.contains('hidden')) closeIos();
        else if (!document.getElementById('dayModalOverlay').classList.contains('hidden')) closeDayModal();
        menu.classList.add('hidden');
        menuBtn.setAttribute('aria-expanded', 'false');
      }
    });
  }

  // Native Android bridge callbacks
  window.__onNotificationPermission = onNotificationPermission;
  window.__onAndroidBackupLoaded = function (text) {
    importBackupJsonText(text, 'Respaldo restaurado desde Google Drive');
  };
  window.__androidToast = function (msg) {
    if (msg) showToast(msg);
  };
  window.__androidBack = function () {
    if (pinMode) {
      if (pinMode.lock) return false; // bloqueada: atrás sale de la app
      closePin();
      return true;
    }
    if (!document.getElementById('conflictOverlay').classList.contains('hidden')) { resolveConflict('later'); return true; }
    if (!document.getElementById('welcomeOverlay').classList.contains('hidden')) { finishWelcome(); return true; }
    const confirmOv = document.getElementById('confirmOverlay');
    if (!confirmOv.classList.contains('hidden')) { closeConfirm(); return true; }
    const iosOv = document.getElementById('iosModalOverlay');
    if (!iosOv.classList.contains('hidden')) { iosOv.classList.add('hidden'); return true; }
    const dayOv = document.getElementById('dayModalOverlay');
    if (!dayOv.classList.contains('hidden')) { closeDayModal(); return true; }
    const menu = document.getElementById('dataMenu');
    if (!menu.classList.contains('hidden')) {
      menu.classList.add('hidden');
      document.getElementById('dataMenuBtn').setAttribute('aria-expanded', 'false');
      return true;
    }
    return false;
  };

  // Init
  initMonthSelect();
  if (!loadState()) buildDemoData();
  applyTheme();
  document.getElementById('txDate').value = TODAY_KEY;
  document.getElementById('agendaDate').value = TODAY_KEY;
  updateTypeToggleUI(txType, document.getElementById('txTypeIncome'), document.getElementById('txTypeExpense'));
  populateCategorySelect(document.getElementById('txCat'), txType);
  updateTypeToggleUI(modalTxType, document.getElementById('modalTxIncomeBtn'), document.getElementById('modalTxExpenseBtn'));
  populateCategorySelect(document.getElementById('modalTxCat'), modalTxType);
  bindEvents();
  setupScrollSpy();
  updateOfflineBanner();
  updateInstallUI();
  renderAll();
  if (isAndroidApk()) {
    if (typeof window.AndroidBridge.appVersion === 'function') {
      document.getElementById('appVersion').textContent = `Versión ${window.AndroidBridge.appVersion()}`;
    }
    const bar = document.getElementById('androidBackupBar');
    if (bar && !hasAccountSupport()) bar.classList.remove('hidden');
    document.getElementById('exportJsonBtn').textContent = 'Guardar en Google Drive / archivo';
    document.getElementById('nativeImportBtn').classList.remove('hidden');
    document.getElementById('webImportLabel').classList.add('hidden');
    const quickBtn = document.getElementById('quickDriveSaveBtn');
    if (quickBtn) quickBtn.addEventListener('click', exportJson);
    const nativeImp = document.getElementById('nativeImportBtn');
    if (nativeImp) {
      nativeImp.addEventListener('click', () => {
        document.getElementById('dataMenu').classList.add('hidden');
        document.getElementById('dataMenuBtn').setAttribute('aria-expanded', 'false');
        window.AndroidBridge.openBackupFile();
      });
    }
  }
  renderReminders();
  initAccount();
  registerServiceWorker();
  queueReminderSync();
})();
