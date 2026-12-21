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

  const todayObj = new Date();
  const TODAY_KEY = toDateKey(todayObj.getFullYear(), todayObj.getMonth(), todayObj.getDate());

  const state = {
    currency: 'S/ ',
    theme: 'auto', // 'auto' | 'light' | 'dark'
    viewYear: todayObj.getFullYear(),
    viewMonth: todayObj.getMonth(),
    selectedDate: TODAY_KEY,
    daily: {},
    transactions: [],
    isDemo: false,
    demoBannerDismissed: false,
    installBannerDismissed: false
  };

  let highlightedWeekIndex = null;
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

  function isStandalone() {
    return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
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
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      const darkPref = window.matchMedia('(prefers-color-scheme: dark)').matches;
      const isDark = state.theme === 'dark' || (state.theme === 'auto' && darkPref);
      metaTheme.setAttribute('content', isDark ? '#0b1117' : '#0d9488');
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
      localStorage.setItem(STORAGE_KEY, JSON.stringify({
        currency: state.currency,
        theme: state.theme,
        daily: state.daily,
        transactions: state.transactions,
        isDemo: state.isDemo,
        demoBannerDismissed: state.demoBannerDismissed,
        installBannerDismissed: state.installBannerDismissed
      }));
    } catch (_) {
      // Ignore storage failures
    }
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return false;
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        if (typeof parsed.currency === 'string') state.currency = parsed.currency;
        if (['auto', 'light', 'dark'].includes(parsed.theme)) state.theme = parsed.theme;
        if (parsed.daily && typeof parsed.daily === 'object') state.daily = parsed.daily;
        if (Array.isArray(parsed.transactions)) state.transactions = parsed.transactions;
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
    renderTransactionsList();
    renderAnnual(yearSum);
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

  function exportJson() {
    const payload = JSON.stringify({
      version: 1,
      exportedAt: new Date().toISOString(),
      currency: state.currency,
      theme: state.theme,
      daily: state.daily,
      transactions: state.transactions
    }, null, 2);
    downloadFile(`respaldo-ingresos-${TODAY_KEY}.json`, payload, 'application/json');
    showToast('Respaldo JSON guardado');
  }

  // Mobile bottom nav active indicator on scroll
  function setupScrollSpy() {
    const navItems = Array.from(document.querySelectorAll('.bnav-item'));
    const sections = navItems.map((a) => document.getElementById(a.dataset.nav)).filter(Boolean);
    if (!('IntersectionObserver' in window) || sections.length === 0) return;

    const observer = new IntersectionObserver((entries) => {
      const visible = entries.filter((e) => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio);
      if (!visible.length) return;
      const activeId = visible[0].target.id;
      navItems.forEach((a) => a.classList.toggle('is-active', a.dataset.nav === activeId));
    }, { rootMargin: '-20% 0px -55% 0px', threshold: [0.1, 0.4] });

    sections.forEach((s) => observer.observe(s));
  }

  // Service Worker registration
  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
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
        try {
          const data = JSON.parse(String(reader.result));
          if (!data || typeof data !== 'object' || typeof data.daily !== 'object' || !Array.isArray(data.transactions)) {
            throw new Error('Inválido');
          }
          if (typeof data.currency === 'string') state.currency = data.currency;
          if (['auto', 'light', 'dark'].includes(data.theme)) state.theme = data.theme;
          state.daily = data.daily;
          state.transactions = data.transactions;
          state.isDemo = false;
          applyTheme();
          saveState();
          renderAll();
          showToast('Respaldo importado');
        } catch (_) {
          showToast('El archivo JSON no es válido');
        }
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

    const clearAction = () => {
      openConfirm(
        '¿Limpiar todos los datos?',
        'Se borrarán todos los ingresos diarios, extras (+) y gastos (−) guardados. Haz un respaldo JSON antes si lo necesitas.',
        () => {
          state.daily = {};
          state.transactions = [];
          state.isDemo = false;
          state.demoBannerDismissed = true;
          resetTxForm();
          saveState();
          renderAll();
          showToast('Datos borrados. Listo para empezar de cero.');
        }
      );
    };

    document.getElementById('clearAllBtn').addEventListener('click', () => { menu.classList.add('hidden'); clearAction(); });
    document.getElementById('bannerClearBtn').addEventListener('click', clearAction);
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

  // Init
  initMonthSelect();
  if (!loadState()) buildDemoData();
  applyTheme();
  document.getElementById('txDate').value = TODAY_KEY;
  updateTypeToggleUI(txType, document.getElementById('txTypeIncome'), document.getElementById('txTypeExpense'));
  populateCategorySelect(document.getElementById('txCat'), txType);
  updateTypeToggleUI(modalTxType, document.getElementById('modalTxIncomeBtn'), document.getElementById('modalTxExpenseBtn'));
  populateCategorySelect(document.getElementById('modalTxCat'), modalTxType);
  bindEvents();
  setupScrollSpy();
  updateOfflineBanner();
  updateInstallUI();
  renderAll();
  registerServiceWorker();
})();
