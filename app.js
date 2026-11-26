(() => {
  'use strict';

  const SIZES = [4, 12, 17, 21, 33];
  const STORE_KEY = 'mrb-transports-v1';
  const SECTIONS = ['trips', 'stock', 'franchises', 'rents', 'trucks'];
  const AUTH_EMAIL_DOMAIN = 'users.mrb-transports.invalid';
  const USERNAME_PATTERN = /^[a-z0-9][a-z0-9._-]{2,31}$/;
  const $ = (selector) => document.querySelector(selector);
  const $$ = (selector) => [...document.querySelectorAll(selector)];
  let supabaseClient = null;
  let currentUser = null;
  let currentProfile = null;
  let lastSavedState = '';
  let stateSaveInProgress = false;
  let loadingUserId = '';
  const todayISO = () => {
    const date = new Date();
    return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10);
  };

  const emptyCylinderCounts = () => Object.fromEntries(SIZES.map((size) => [size, { sent: 0, returnedEmpty: 0, myEmpty: 0 }]));

  function makeEmptyState() {
    return {
      stock: Object.fromEntries(SIZES.map((size) => [size, 0])),
      mrbStock: Object.fromEntries(SIZES.map((size) => [size, 0])),
      stockAdjustments: Object.fromEntries(SIZES.map((size) => [size, 0])),
      stockMovements: [],
      rentAudit: [],
      truckNotifications: [],
      franchises: [],
      trucks: [],
      rentHistory: [],
      trips: []
    };
  }

  function canView(section) {
    return Boolean(currentProfile && (currentProfile.is_admin || currentProfile.permissions?.includes(section)));
  }

  function isAdmin() {
    return Boolean(currentProfile?.is_admin);
  }

  function applyPermissions() {
    SECTIONS.forEach((section) => {
      const element = document.getElementById(section);
      if (element) element.classList.toggle('hidden', !canView(section));
      const link = document.querySelector(`.nav-link[data-section="${section}"]`);
      if (link) link.classList.toggle('hidden', !canView(section));
    });
    document.querySelector('.stock-card')?.classList.toggle('hidden', !canView('stock') || !canView('trips'));
    document.querySelectorAll('.stat-card:not(.stock-card)').forEach((card, index) => {
      const section = ['trips', 'franchises', 'rents'][index];
      card.classList.toggle('hidden', !canView(section) || (section === 'rents' && !canView('trips')));
    });
    $('#noSectionAccess')?.classList.toggle('hidden', !currentProfile || isAdmin() || SECTIONS.some(canView));
    [
      ['openTripTop', 'trips'],
      ['emptyAddTrip', 'trips'],
      ['openStock', 'stock'],
      ['sectionStockEdit', 'stock'],
      ['transferMrb', 'stock'],
      ['openFranchise', 'franchises'],
      ['openRent', 'rents'],
      ['openTruck', 'trucks']
    ].forEach(([id, section]) => {
      const button = document.getElementById(id);
      if (button) button.classList.toggle('hidden', !isAdmin() || !canView(section));
    });
    $('#manageUsers')?.classList.toggle('hidden', !isAdmin());
  }

  function migrateState(saved) {
    const state = saved;
    state.stock ||= { 4: 0, 12: 0, 17: 0, 21: 0, 33: 0 };
    state.stockAdjustments ||= { 4: 0, 12: 0, 17: 0, 21: 0, 33: 0 };
    state.mrbStock ||= Object.fromEntries(SIZES.map((size) => [size, Number(state.stock[size] || 0) + Number(state.stockAdjustments[size] || 0)]));
    state.stockMovements = Array.isArray(state.stockMovements) ? state.stockMovements : [];
    state.rentAudit = Array.isArray(state.rentAudit) ? state.rentAudit : [];
    state.truckNotifications = Array.isArray(state.truckNotifications) ? state.truckNotifications : [];
    state.franchises ||= [];
    state.trucks = Array.isArray(state.trucks) ? state.trucks : [];
    state.rentHistory = Array.isArray(state.rentHistory) ? state.rentHistory : [];
    state.trips = Array.isArray(state.trips) ? state.trips : [];
    state.trips = state.trips.map((trip) => {
      if (Array.isArray(trip.loads)) {
        trip.loads.forEach((load) => {
          load.cylinders ||= emptyCylinderCounts();
          SIZES.forEach((size) => {
          const counts = load.cylinders?.[size] || {};
          load.cylinders[size] = { sent: 0, returnedEmpty: 0, myEmpty: 0, mrbAllocated: 0, mrbReturned: 0, ...counts };
          });
        });
        return trip;
      }
      const cylinders = emptyCylinderCounts();
      SIZES.forEach((size) => {
        const old = trip.loads?.[size] || {};
        cylinders[size] = {
          sent: Number(old.sent ?? old.sentFull ?? 0),
          returnedEmpty: Number(old.returnedEmpty ?? old.gotEmpty ?? 0),
          myEmpty: Number(old.myEmpty ?? old.sentEmpty ?? 0),
          mrbAllocated: Number(old.mrbAllocated || 0),
          mrbReturned: Number(old.mrbReturned || 0)
        };
      });
      return { id: trip.id, date: trip.date, driver: trip.driver || '', truck: trip.truck || '', loads: [{ franchiseId: trip.franchiseId, cylinders }] };
    });
    return state;
  }

  let state = makeEmptyState();
  let activeDate = '';
  let toastTimer;
  let editingFranchiseId = '';
  let editingTruckId = '';
  let editingRentKey = '';
  let activeSectionId = '';
  let activeSectionPlaceholder = null;
  let returnToSectionId = '';

  function sectionPayloads() {
    const names = Object.fromEntries(state.franchises.map((franchise) => [franchise.id, franchise.name]));
    const withNames = (item) => ({ ...item, franchiseName: names[item.franchiseId] || item.franchiseName || '' });
    const stockMovement = (movement) => ({
      ...movement,
      franchiseName: names[movement.franchiseId] || movement.franchiseName || '',
      fromFranchiseName: names[movement.fromFranchiseId] || movement.fromFranchiseName || '',
      toFranchiseName: names[movement.toFranchiseId] || movement.toFranchiseName || ''
    });
    return [
      { section: 'trips', payload: { trips: state.trips.map((trip) => ({ ...trip, loads: trip.loads.map(withNames) })) } },
      { section: 'stock', payload: { franchiseNames: Object.entries(names).map(([id, name]) => ({ id, name })), stock: state.stock, mrbStock: state.mrbStock, stockAdjustments: state.stockAdjustments, stockMovements: state.stockMovements.map(stockMovement) } },
      { section: 'franchises', payload: { franchises: state.franchises } },
      { section: 'rents', payload: { franchiseNames: Object.entries(names).map(([id, name]) => ({ id, name })), rentHistory: state.rentHistory.map(withNames), rentAudit: state.rentAudit.map(withNames) } },
      { section: 'trucks', payload: { trucks: state.trucks, truckNotifications: state.truckNotifications } }
    ];
  }

  async function saveState() {
    if (!isAdmin() || !supabaseClient || stateSaveInProgress) {
      showToast('Only an administrator can save shared business data.');
      return false;
    }
    stateSaveInProgress = true;
    const snapshot = JSON.stringify(state);
    try {
      $('#syncStatus').lastElementChild.textContent = 'Saving shared data…';
      const { error } = await supabaseClient.from('app_sections').upsert(
        sectionPayloads().map((row) => ({ ...row, updated_at: new Date().toISOString() })),
        { onConflict: 'section' }
      );
      if (error) throw error;
      lastSavedState = snapshot;
      $('#syncStatus').lastElementChild.textContent = 'Shared data saved';
      return true;
    } catch (error) {
      console.error('Could not save shared data:', error);
      if (lastSavedState) state = migrateState(JSON.parse(lastSavedState));
      $('#syncStatus').lastElementChild.textContent = 'Sync failed';
      showToast(`Could not save shared data: ${error.message || 'check your connection and permissions.'}`);
      return false;
    } finally {
      stateSaveInProgress = false;
    }
  }

  function buildStateFromSections(rows) {
    const next = makeEmptyState();
    rows.forEach((row) => {
      Object.assign(next, row.payload);
      if (row.payload.franchiseNames) {
        next.franchiseNames = Object.fromEntries((row.payload.franchiseNames || []).map((item) => [item.id, item.name]));
      }
    });
    const migrated = migrateState(next);
    migrated.franchiseNames = {
      ...migrated.franchiseNames,
      ...Object.fromEntries(migrated.franchises.map((franchise) => [franchise.id, franchise.name]))
    };
    migrated.trips.forEach((trip) => trip.loads.forEach((load) => {
      if (load.franchiseName) migrated.franchiseNames[load.franchiseId] = load.franchiseName;
    }));
    migrated.rentHistory.forEach((entry) => {
      if (entry.franchiseName) migrated.franchiseNames[entry.franchiseId] = entry.franchiseName;
    });
    migrated.rentAudit.forEach((entry) => {
      if (entry.franchiseName) migrated.franchiseNames[entry.franchiseId] = entry.franchiseName;
    });
    migrated.stockMovements.forEach((movement) => {
      if (movement.franchiseName) migrated.franchiseNames[movement.franchiseId] = movement.franchiseName;
      if (movement.fromFranchiseName) migrated.franchiseNames[movement.fromFranchiseId] = movement.fromFranchiseName;
      if (movement.toFranchiseName) migrated.franchiseNames[movement.toFranchiseId] = movement.toFranchiseName;
    });
    return migrated;
  }

  function setAuthMessage(message) {
    $('#authMessage').textContent = message;
  }

  function clearLegacyBrowserData() {
    try {
      localStorage.removeItem(STORE_KEY);
    } catch (error) {
      console.warn('Could not clear the old local-only data cache:', error);
    }
  }

  function showSignedOut(message = '') {
    currentUser = null;
    currentProfile = null;
    loadingUserId = '';
    state = makeEmptyState();
    lastSavedState = '';
    $('#authGate').classList.remove('hidden');
    $('.app-shell').classList.add('hidden');
    $('#tripPage').classList.add('hidden');
    $('#sectionPage').classList.add('hidden');
    setAuthMessage(message);
  }

  async function loadSignedInUser(user) {
    if (loadingUserId === user.id) return;
    loadingUserId = user.id;
    currentUser = user;
    try {
      const { data: profile, error: profileError } = await supabaseClient
        .from('profiles')
        .select('user_id,username,is_admin,permissions')
        .eq('user_id', user.id)
        .single();
      if (profileError) throw profileError;
      if (currentUser?.id !== user.id) return;
      currentProfile = profile;
      const { data: rows, error: stateError } = await supabaseClient
        .from('app_sections')
        .select('section,payload');
      if (stateError) throw stateError;
      if (currentUser?.id !== user.id) return;

      if (!rows.length && isAdmin()) {
        let saved = null;
        try {
          saved = localStorage.getItem(STORE_KEY);
        } catch (error) {
          console.warn('Could not read the old local-only data cache:', error);
        }
        const importLegacy = saved && window.confirm('No shared records exist yet. Import the saved data from this browser into the shared business account? Choose Cancel to start with empty shared records; the old local copy will remain on this browser.');
        if (importLegacy) {
          const legacy = JSON.parse(saved);
          if (!legacy || !Array.isArray(legacy.franchises) || !Array.isArray(legacy.trips)) {
            throw new Error('The saved browser data is not valid and cannot be imported.');
          }
          state = migrateState(legacy);
        } else state = makeEmptyState();
        $('#authGate').classList.add('hidden');
        $('.app-shell').classList.remove('hidden');
        $('#accountUsername').textContent = profile.username;
        applyPermissions();
        if (!(await saveState())) throw new Error('Could not initialize shared records.');
        if (importLegacy) clearLegacyBrowserData();
      } else {
        state = buildStateFromSections(rows);
        lastSavedState = JSON.stringify(state);
      }

      $('#authGate').classList.add('hidden');
      $('.app-shell').classList.remove('hidden');
      $('#accountUsername').textContent = profile.username;
      setAuthMessage('');
      applyPermissions();
      $('#tripDate').value = todayISO();
      render();
    } catch (error) {
      console.error('Could not load shared account:', error);
      currentProfile = null;
      await supabaseClient.auth.signOut();
      showSignedOut(`Could not open this account: ${error.message || 'contact your administrator.'}`);
    } finally {
      loadingUserId = '';
    }
  }

  async function bootAuthentication() {
    const config = window.MRB_SUPABASE_CONFIG;
    if (!config?.url || !config?.publishableKey) {
      showSignedOut('Sign-in is not configured yet. Follow the Supabase setup steps in README.md.');
      $('#loginForm').querySelector('button[type="submit"]').disabled = true;
      return;
    }
    if (!window.supabase?.createClient) {
      showSignedOut('The sign-in service could not load. Check your internet connection and reload.');
      return;
    }
    supabaseClient = window.supabase.createClient(config.url, config.publishableKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    });
    supabaseClient.auth.onAuthStateChange((_event, session) => {
      window.setTimeout(() => {
        if (session?.user) void loadSignedInUser(session.user);
        else showSignedOut();
      }, 0);
    });
    const { data, error } = await supabaseClient.auth.getSession();
    if (error) {
      showSignedOut(`Could not check your sign-in: ${error.message}`);
      return;
    }
    if (data.session?.user) await loadSignedInUser(data.session.user);
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
  }

  function franchiseName(id) {
    return state.franchises.find((item) => item.id === id)?.name || state.franchiseNames?.[id] || 'Franchise';
  }

  function formatDate(dateString, options = { day: 'numeric', month: 'short', year: 'numeric' }) {
    if (!dateString) return '';
    return new Date(`${dateString}T12:00:00`).toLocaleDateString(undefined, options);
  }

  function money(value) {
    return new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 2 }).format(Number(value || 0));
  }

  function tripLines(trip) {
    return (trip.loads || []).flatMap((franchiseLoad) => SIZES.map((size) => {
      const counts = franchiseLoad.cylinders?.[size] || {};
      const sent = Number(counts.sent || 0);
      const returnedEmpty = Number(counts.returnedEmpty || 0);
      const myEmpty = Number(counts.myEmpty || 0);
      const mrbAllocated = Number(counts.mrbAllocated || 0);
      const mrbReturned = Number(counts.mrbReturned || 0);
      return { franchiseId: franchiseLoad.franchiseId, size, sent, userOwned: Math.max(0, sent - mrbAllocated), returnedEmpty, myEmpty, mrbAllocated, mrbReturned };
    }).filter((line) => line.sent || line.returnedEmpty || line.myEmpty));
  }

  function rentRateAt(franchiseId, size, date) {
    const entries = state.rentHistory.filter((entry) => entry.franchiseId === franchiseId && entry.effectiveDate <= date)
      .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate));
    if (!entries.length) return null;
    const value = entries[0].rates?.[size];
    return value === '' || value === undefined || value === null ? null : Number(value);
  }

  function lineRent(line, date) {
    const rate = rentRateAt(line.franchiseId, line.size, date);
    return { rate, amount: rate === null ? 0 : line.sent * rate };
  }

  function tripSummary(trip) {
    const lines = tripLines(trip);
    const sent = lines.reduce((sum, line) => sum + line.sent, 0);
    const returned = lines.reduce((sum, line) => sum + line.returnedEmpty, 0);
    const rent = lines.reduce((sum, line) => sum + lineRent(line, trip.date).amount, 0);
    return { lines, sent, returned, rent, franchiseCount: new Set(lines.map((line) => line.franchiseId)).size };
  }

  function calculateStock(includeAdjustments = true) {
    const stock = Object.fromEntries(SIZES.map((size) => [size, Number(state.stock[size] || 0)]));
    state.trips.forEach((trip) => (trip.loads || []).forEach((franchiseLoad) => SIZES.forEach((size) => {
      const counts = franchiseLoad.cylinders?.[size] || {};
      stock[size] += Number(counts.returnedEmpty || 0) - Number(counts.myEmpty || 0);
    })));
    if (includeAdjustments) SIZES.forEach((size) => { stock[size] += Number(state.stockAdjustments?.[size] || 0); });
    return stock;
  }

  function recordMovement(movement) {
    if (state.stockMovements.some((item) => item.idempotencyKey === movement.idempotencyKey)) return false;
    state.stockMovements.push({ id: `move-${Date.now()}-${state.stockMovements.length}`, createdAt: new Date().toISOString(), direction: 1, ...movement });
    return true;
  }

  function allocatedMrbStock(size) {
    return state.stockMovements.reduce((balance, movement) => {
      if (Number(movement.size) !== Number(size)) return balance;
      const quantity = Number(movement.quantity || 0) * Number(movement.direction || 1);
      if (movement.type === 'allocation') return balance + quantity;
      if (movement.type === 'return') return balance - quantity;
      return balance;
    }, 0);
  }

  function availableMrbStock(size) {
    return Number(state.mrbStock[size] || 0) - allocatedMrbStock(size);
  }

  function franchiseMrbStock(franchiseId, size) {
    return state.stockMovements.reduce((balance, movement) => {
      if (Number(movement.size) !== Number(size)) return balance;
      const quantity = Number(movement.quantity || 0) * Number(movement.direction || 1);
      if (movement.type === 'allocation' && movement.franchiseId === franchiseId) return balance + quantity;
      if (movement.type === 'return' && movement.franchiseId === franchiseId) return balance - quantity;
      if (movement.type === 'transfer') {
        if (movement.fromFranchiseId === franchiseId) return balance - quantity;
        if (movement.toFranchiseId === franchiseId) return balance + quantity;
      }
      return balance;
    }, 0);
  }

  function renderStockMovements() {
    const body = $('#stockHistoryList');
    if (!body) return;
    const movements = [...state.stockMovements].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 40);
    body.innerHTML = movements.length ? movements.map((movement) => {
      const action = movement.idempotencyKey?.endsWith(':reversal') ? 'Reversed movement' : movement.type === 'allocation' ? 'Allocated to' : movement.type === 'return' ? 'Returned from' : movement.type === 'transfer' ? 'Transferred' : 'Stock adjustment';
      const parties = movement.type === 'transfer'
        ? `${franchiseName(movement.fromFranchiseId)} → ${franchiseName(movement.toFranchiseId)}`
        : movement.franchiseId ? franchiseName(movement.franchiseId) : 'Central stock';
      return `<tr><td>${escapeHtml(formatDate((movement.createdAt || '').slice(0, 10)))}</td><td>${escapeHtml(action)}</td><td>${escapeHtml(parties)}</td><td>${Number(movement.size)} Kg</td><td>${movement.direction === -1 ? '−' : ''}${Number(movement.quantity || 0)}</td><td>${escapeHtml(movement.reference || '')}</td></tr>`;
    }).join('') : '<tr><td colspan="6">No MRB stock movements recorded yet.</td></tr>';
  }

  function renderStats(trips) {
    const stock = calculateStock();
    $('#totalEmpty').textContent = SIZES.reduce((sum, size) => sum + stock[size], 0);
    $('#tripCount').textContent = trips.length;
    $('#franchiseCount').textContent = state.franchises.length;
    $('#rentTotal').textContent = money(trips.reduce((sum, trip) => sum + tripSummary(trip).rent, 0));
    $('.stock-card').classList.toggle('hidden', !canView('stock') || !canView('trips'));
    $('.stat-card:nth-child(2)').classList.toggle('hidden', !canView('trips'));
    $('.stat-card:nth-child(3)').classList.toggle('hidden', !canView('franchises'));
    $('.stat-card:nth-child(4)').classList.toggle('hidden', !canView('rents') || !canView('trips'));
  }

  function renderStock() {
    const total = SIZES.reduce((sum, size) => sum + availableMrbStock(size), 0);
    $('#stockList').innerHTML = SIZES.map((size) => `<div class="mrb-stock-row"><strong>${size} Kg</strong><span>Total ${Number(state.mrbStock[size] || 0)}</span><span>Allocated ${allocatedMrbStock(size)}</span><strong>Available ${availableMrbStock(size)}</strong></div>`).join('');
    $('#stockTotalSide').textContent = `${total} available`;
    const franchiseBody = $('#franchiseStockList');
    if (franchiseBody) {
      const stockFranchises = state.franchises.length
        ? state.franchises
        : Object.entries(state.franchiseNames || {}).map(([id, name]) => ({ id, name }));
      const rows = stockFranchises.flatMap((franchise) => SIZES.map((size) => ({ franchise, size, quantity: franchiseMrbStock(franchise.id, size) })).filter((row) => row.quantity !== 0));
      franchiseBody.innerHTML = rows.length ? rows.map(({ franchise, size, quantity }) => `<tr><th scope="row">${escapeHtml(franchise.name)}</th><td>${size} Kg</td><td>${quantity}</td></tr>`).join('') : '<tr><td colspan="3">No MRB cylinders allocated to franchises.</td></tr>';
    }
    renderStockMovements();
  }

  function renderTrips() {
    const filtered = [...state.trips].filter((trip) => !activeDate || trip.date === activeDate).sort((a, b) => b.date.localeCompare(a.date));
    renderStats(filtered);
    const list = $('#tripList');
    $('#emptyTrips').classList.toggle('hidden', filtered.length > 0);
    list.classList.toggle('hidden', filtered.length === 0);
    const grouped = Object.groupBy ? Object.groupBy(filtered, (trip) => trip.date) : filtered.reduce((groups, trip) => {
      (groups[trip.date] ||= []).push(trip);
      return groups;
    }, {});
    list.innerHTML = Object.entries(grouped).map(([dateString, dateTrips]) => `<section class="trip-date-group">
      <div class="trip-date-heading"><strong>${escapeHtml(formatDate(dateString, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }))}</strong><span>${dateTrips.length} ${dateTrips.length === 1 ? 'trip' : 'trips'}</span></div>
      ${dateTrips.map((trip) => {
      const summary = tripSummary(trip);
      const franchiseRows = (trip.loads || []).map((load) => {
        const lines = tripLines({ loads: [load] });
        const sizes = lines.map((line) => `${line.size}Kg: ${line.sent} sent (${line.mrbAllocated} MRB, ${line.userOwned} user-owned), ${line.returnedEmpty} empty back, ${line.myEmpty} My Empty, ${line.mrbReturned} MRB returned`).join(' · ');
        return `<div class="trip-franchise-summary"><strong>${escapeHtml(franchiseName(load.franchiseId))}</strong><span>${sizes || 'No cylinders recorded'}</span></div>`;
      }).join('');
      return `<article class="trip-row" data-open-trip="${escapeHtml(trip.id)}" tabindex="0" role="button" aria-label="View trip on ${escapeHtml(formatDate(trip.date))}">
        <div class="trip-row-heading"><div class="trip-main"><div class="trip-name">Driver: ${escapeHtml(trip.driver || 'Not entered')}</div><div class="trip-details">Truck: ${escapeHtml(trip.truck || 'Not entered')} · ${summary.franchiseCount} ${summary.franchiseCount === 1 ? 'franchise' : 'franchises'}</div></div><div class="trip-moved">${canView('rents') ? `<strong>${money(summary.rent)}</strong>` : ''}${isAdmin() ? `<button class="icon-button" data-delete-trip="${escapeHtml(trip.id)}" title="Delete trip" aria-label="Delete trip">×</button>` : ''}</div></div>
        <div class="trip-franchise-summaries">${franchiseRows}</div>
      </article>`;
      }).join('')}
    </section>`).join('');
  }

  function renderFranchises() {
    const list = $('#franchiseList');
    if (!state.franchises.length) {
      list.innerHTML = '<p class="no-franchises">No franchises yet. Add one when you are ready.</p>';
      return;
    }
    list.innerHTML = state.franchises.map((franchise) => {
      const tripCount = state.trips.filter((trip) => (trip.loads || []).some((load) => load.franchiseId === franchise.id)).length;
      const initials = franchise.name.split(/\s+/).slice(0, 2).map((word) => word[0]).join('').toUpperCase();
      return `<div class="franchise-card"><span class="franchise-avatar">${escapeHtml(initials)}</span><span class="franchise-info"><strong>${escapeHtml(franchise.name)}</strong><small>${escapeHtml(franchise.phone || 'No phone added')}</small></span><span class="franchise-trips">${tripCount} trips</span>${isAdmin() ? `<button class="icon-button" data-edit-franchise="${escapeHtml(franchise.id)}" title="Edit franchise" aria-label="Edit ${escapeHtml(franchise.name)}">✎</button><button class="icon-button" data-delete-franchise="${escapeHtml(franchise.id)}" title="Remove franchise" aria-label="Remove ${escapeHtml(franchise.name)}">×</button>` : ''}</div>`;
    }).join('');
  }

  function currentRent(franchiseId, size, date = todayISO()) {
    const rate = rentRateAt(franchiseId, size, date);
    return rate === null ? 'Not set' : money(rate);
  }

  function renderRents() {
    const body = $('#rentList');
    const rentFranchises = canView('franchises')
      ? state.franchises
      : Object.entries(state.franchiseNames || {}).map(([id, name]) => ({ id, name }));
    if (!rentFranchises.length) {
      body.innerHTML = '<tr><td colspan="6">Add a franchise to set its rent.</td></tr>';
      return;
    }
    body.innerHTML = rentFranchises.map((franchise) => `<tr><th scope="row">${escapeHtml(franchise.name)}</th>${SIZES.map((size) => `<td>${currentRent(franchise.id, size)}</td>`).join('')}</tr>`).join('');
    const historyBody = $('#rentHistoryList');
    const history = [...state.rentHistory].sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate));
    historyBody.innerHTML = history.length ? history.map((entry) => `<tr><td>${escapeHtml(formatDate(entry.effectiveDate))}</td><th scope="row">${escapeHtml(franchiseName(entry.franchiseId))}</th>${SIZES.map((size) => {
      const rate = entry.rates?.[size];
      return `<td>${rate === null || rate === undefined ? 'Not set' : money(rate)}</td>`;
    }).join('')}${isAdmin() ? `<td><button class="text-button" data-edit-rent-franchise="${escapeHtml(entry.franchiseId)}" data-edit-rent-date="${escapeHtml(entry.effectiveDate)}">Edit</button></td>` : ''}</tr>`).join('') : '<tr><td colspan="8">No rent changes saved yet.</td></tr>';
    const auditBody = $('#rentAuditList');
    auditBody.innerHTML = state.rentAudit.length ? [...state.rentAudit].sort((a, b) => b.changedAt.localeCompare(a.changedAt)).map((entry) => {
      const summarize = (rates) => SIZES.map((size) => `${size} Kg ${rates?.[size] === null || rates?.[size] === undefined ? '—' : money(rates[size])}`).join(', ');
      return `<tr><td>${escapeHtml(formatDate((entry.changedAt || '').slice(0, 10)))}</td><th scope="row">${escapeHtml(franchiseName(entry.franchiseId))}</th><td>${escapeHtml(formatDate(entry.effectiveDate))}</td><td>${escapeHtml(summarize(entry.oldRates))}</td><td>${escapeHtml(summarize(entry.newRates))}</td></tr>`;
    }).join('') : '<tr><td colspan="5">No rent edits recorded yet.</td></tr>';
  }

  function documentExpiries(truck) {
    return [{ label: 'FC', date: truck.fcDate }, { label: 'Insurance', date: truck.insuranceDate }, { label: 'Pollution', date: truck.pollutionDate }];
  }

  function daysUntil(dateString) {
    if (!dateString) return Number.POSITIVE_INFINITY;
    const today = new Date(`${todayISO()}T00:00:00`);
    const expiry = new Date(`${dateString}T00:00:00`);
    return Math.ceil((expiry.getTime() - today.getTime()) / 86_400_000);
  }

  function monthsBefore(dateString, months) {
    const date = new Date(`${dateString}T12:00:00`);
    const day = date.getDate();
    date.setDate(1);
    date.setMonth(date.getMonth() - months);
    date.setDate(Math.min(day, new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate()));
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  }

  function renderTrucks() {
    const list = $('#truckList');
    const banner = $('#truckReminderBanner');
    $('#truckChoices').innerHTML = state.trucks.map((truck) => `<option value="${escapeHtml(truck.number)}"></option>`).join('');
    if (!state.trucks.length) {
      list.innerHTML = '<p class="no-franchises">No trucks added yet. Add a truck to keep its document dates here.</p>';
      banner.classList.add('hidden');
      return;
    }
    if (isAdmin()) checkTruckReminders();
    const alerts = state.trucks.flatMap((truck) => truck.reminders ? documentExpiries(truck).filter((item) => item.date).map((item) => {
      const reminderDate = monthsBefore(item.date, 2);
      const key = `${truck.id}:${item.label}:${item.date}`;
      const sent = state.truckNotifications.some((notice) => notice.key === key);
      return { truck, ...item, reminderDate, sent, days: daysUntil(item.date) };
    }).filter((item) => item.sent || todayISO() >= item.reminderDate || item.days < 0) : []);
    banner.classList.toggle('hidden', alerts.length === 0);
    banner.textContent = alerts.map((item) => `${item.truck.number} ${item.label}: expires ${formatDate(item.date)} · ${item.sent ? '2-month reminder sent' : item.days < 0 ? 'expired; reminder was missed while app was closed' : '2-month reminder due'}`).join(' · ');
    list.innerHTML = state.trucks.map((truck) => `<article class="truck-card"><div class="truck-card-heading"><span class="truck-avatar" aria-hidden="true">▰</span><strong>${escapeHtml(truck.number)}</strong>${isAdmin() ? `<div class="truck-actions"><button class="icon-button" data-edit-truck="${escapeHtml(truck.id)}" aria-label="Edit ${escapeHtml(truck.number)}" title="Edit truck">✎</button><button class="icon-button" data-delete-truck="${escapeHtml(truck.id)}" aria-label="Remove ${escapeHtml(truck.number)}" title="Remove truck">×</button></div>` : ''}</div><div class="truck-documents">${documentExpiries(truck).map((item) => {
      const days = daysUntil(item.date);
      const reminderDate = item.date ? monthsBefore(item.date, 2) : '';
      const key = `${truck.id}:${item.label}:${item.date}`;
      const sent = state.truckNotifications.some((notice) => notice.key === key);
      const expiryClass = days < 0 ? 'expired' : days <= 30 ? 'soon' : 'valid';
      const reminderState = !item.date ? 'Expiry date not set' : !truck.reminders ? 'Reminders off' : sent ? 'Reminder sent' : todayISO() > reminderDate ? 'Reminder date passed while app was closed' : todayISO() === reminderDate ? 'Reminder due today' : `Reminder scheduled ${formatDate(reminderDate)}`;
      const expiryText = days < 0 ? `Expired ${Math.abs(days)} days ago` : `Expires ${formatDate(item.date)}`;
      return `<div class="truck-document"><span>${item.label}</span><strong class="doc-${expiryClass}">${escapeHtml(expiryText)}</strong><small class="reminder-status">${escapeHtml(reminderState)}</small></div>`;
    }).join('')}</div><div class="truck-card-footer"><span class="status-dot ${truck.reminders ? '' : 'muted-dot'}"></span>${truck.reminders ? 'Expiry reminders on' : 'Reminders off'}</div></article>`).join('');
  }

  async function checkTruckReminders() {
    if (!isAdmin()) return;
    let updated = false;
    state.trucks.filter((truck) => truck.reminders).forEach((truck) => documentExpiries(truck).filter((item) => item.date).forEach((item) => {
      const reminderDate = monthsBefore(item.date, 2);
      const key = `${truck.id}:${item.label}:${item.date}`;
      if (todayISO() !== reminderDate || state.truckNotifications.some((notice) => notice.key === key)) return;
      state.truckNotifications.push({ key, truckId: truck.id, truckNumber: truck.number, document: item.label, expiryDate: item.date, reminderDate, createdAt: new Date().toISOString() });
      updated = true;
      if ('Notification' in window && Notification.permission === 'granted') {
        new Notification('MRB Transports: expiry in 2 months', { body: `${truck.number}: ${item.label} expires ${formatDate(item.date)}.` });
      }
    }));
    if (updated && await saveState()) renderTrucks();
  }

  function renderStockInputs() {
    $('#stockInputs').innerHTML = SIZES.map((size) => `<div class="stock-input-row"><label for="opening-${size}">${size} Kg total stock</label><input id="opening-${size}" name="opening-${size}" type="number" min="${Math.max(0, allocatedMrbStock(size))}" step="1" value="${Number(state.mrbStock[size] || 0)}" required></div>`).join('');
  }

  function render() {
    applyPermissions();
    renderStock();
    renderTrips();
    renderFranchises();
    renderRents();
    renderTrucks();
  }

  function renderFranchiseSelect(select, selected = '') {
    select.innerHTML = '<option value="">Choose a franchise</option>' + state.franchises.map((item) => `<option value="${escapeHtml(item.id)}" ${item.id === selected ? 'selected' : ''}>${escapeHtml(item.name)}</option>`).join('');
  }

  function openTransferForm() {
    if (state.franchises.length < 2) {
      showToast('Add at least two franchises to transfer stock.');
      return;
    }
    $('#transferForm').reset();
    renderFranchiseSelect($('#transferFrom'));
    renderFranchiseSelect($('#transferTo'));
    openModal('transferModal');
  }

  function updateTripFranchiseOptions() {
    const selectedIds = $$('.trip-load-franchise').map((select) => select.value).filter(Boolean);
    $$('.trip-load-franchise').forEach((select) => {
      [...select.options].forEach((option) => {
        option.disabled = Boolean(option.value && option.value !== select.value && selectedIds.includes(option.value));
      });
    });
    $('#addTripFranchise').disabled = $$('.trip-load-card').length >= state.franchises.length;
  }

  function addFranchiseLoad(selectedId = '') {
    const item = document.createElement('section');
    item.className = 'trip-load-card';
    item.innerHTML = `<div class="trip-load-head"><label>Franchise<select class="trip-load-franchise" required></select></label><button type="button" class="remove-load-button" aria-label="Remove this franchise load">Remove</button></div>
      <div class="load-column-head"><span>Cylinder</span><span>Sent</span><span>Empty back</span><span>My Empty</span><span>MRB loaded</span><span>MRB returned</span></div>
      <div class="trip-load-rows">${SIZES.map((size) => `<div class="trip-load-row"><strong>${size} Kg</strong><input type="number" min="0" step="1" value="0" name="sent-${size}" aria-label="${size} Kg total sent"><input type="number" min="0" step="1" value="0" name="returned-${size}" aria-label="${size} Kg empty returned"><input type="number" min="0" step="1" value="0" name="myEmpty-${size}" aria-label="${size} Kg My Empty used"><input type="number" min="0" step="1" value="0" name="mrb-${size}" aria-label="${size} Kg MRB cylinders loaded"><input type="number" min="0" step="1" value="0" name="mrbReturned-${size}" aria-label="${size} Kg MRB cylinders returned"></div>`).join('')}</div>`;
    const select = item.querySelector('select');
    renderFranchiseSelect(select, selectedId);
    select.addEventListener('change', updateTripFranchiseOptions);
    item.querySelector('.remove-load-button').addEventListener('click', () => {
      if ($$('.trip-load-card').length === 1) {
        showToast('A trip needs at least one franchise.');
        return;
      }
      item.remove();
      updateTripFranchiseOptions();
    });
    $('#tripFranchiseLoads').appendChild(item);
    updateTripFranchiseOptions();
  }

  function renderRentInputs(values = null) {
    $('#rentInputs').innerHTML = SIZES.map((size) => `<div class="stock-input-row"><label for="rent-${size}">${size} Kg · ₹ per cylinder</label><input id="rent-${size}" name="rate-${size}" type="number" min="0" step="0.01" placeholder="No rent" value="${values?.[size] ?? ''}"></div>`).join('');
  }

  function ratesAt(franchiseId, date) {
    return Object.fromEntries(SIZES.map((size) => [size, rentRateAt(franchiseId, size, date)]));
  }

  function openRentForm(entry = null) {
    if (!state.franchises.length) {
      showToast('Add a franchise first, then set its rent.');
      openModal('franchiseModal');
      return;
    }
    $('#rentForm').reset();
    editingRentKey = entry ? `${entry.franchiseId}:${entry.effectiveDate}` : '';
    renderFranchiseSelect($('#rentFranchise'), entry?.franchiseId || '');
    $('#rentDate').value = entry?.effectiveDate || todayISO();
    $('#rentDate').readOnly = Boolean(entry);
    renderRentInputs(entry?.rates || null);
    if (entry) $('#rentModal').querySelector('.modal-heading h2').textContent = 'Edit franchise rent';
    else $('#rentModal').querySelector('.modal-heading h2').textContent = 'Set franchise rent';
    openModal('rentModal');
  }

  function openModal(id) {
    const modal = document.getElementById(id);
    if (typeof modal.showModal === 'function') modal.showModal();
    else modal.setAttribute('open', '');
  }

  function closeModal(id) {
    const modal = document.getElementById(id);
    if (typeof modal.close === 'function') modal.close();
    else modal.removeAttribute('open');
  }

  function showToast(message) {
    const toast = $('#toast');
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.remove('show'), 2600);
  }

  function openTripForm() {
    if (!isAdmin()) return;
    if (!state.franchises.length) {
      showToast('Add a franchise first, then record a trip.');
      openModal('franchiseModal');
      return;
    }
    $('#tripForm').reset();
    $('#tripDate').value = todayISO();
    $('#tripFranchiseLoads').innerHTML = '';
    addFranchiseLoad();
    openModal('tripModal');
  }

  function openTripDetail(tripId) {
    const trip = state.trips.find((item) => item.id === tripId);
    if (!trip) return;
    const summary = tripSummary(trip);
    const loadsHtml = (trip.loads || []).map((franchiseLoad) => {
      const franchiseLines = tripLines({ loads: [franchiseLoad] });
      if (!franchiseLines.length) return '';
      const rentHeaders = canView('rents') ? '<th>Rate</th><th>Rent</th>' : '';
      return `<section class="detail-franchise"><h3>${escapeHtml(franchiseName(franchiseLoad.franchiseId))}</h3><div class="detail-table-wrap"><table class="detail-table"><thead><tr><th>Cylinder</th><th>Sent</th><th>User-owned</th><th>Empty back</th><th>My Empty</th><th>MRB loaded</th><th>MRB returned</th>${rentHeaders}</tr></thead><tbody>${franchiseLines.map((line) => {
        const rent = lineRent(line, trip.date);
        return `<tr><th>${line.size} Kg</th><td>${line.sent}</td><td>${line.userOwned}</td><td>${line.returnedEmpty}</td><td>${line.myEmpty}</td><td>${line.mrbAllocated}</td><td>${line.mrbReturned}</td>${canView('rents') ? `<td>${rent.rate === null ? 'No rate' : money(rent.rate)}</td><td>${money(rent.amount)}</td>` : ''}</tr>`;
      }).join('')}</tbody></table></div></section>`;
    }).join('');
    $('#tripPageContent').innerHTML = `<div class="trip-detail-page"><div class="modal-heading"><div><p class="eyebrow">TRIP DETAILS</p><h1>${escapeHtml(formatDate(trip.date))}</h1></div>${canView('rents') ? `<strong class="trip-page-total">${money(summary.rent)} total rent</strong>` : ''}</div>
      <div class="detail-trip-meta"><span><small>DRIVER</small><strong>${escapeHtml(trip.driver || 'Not entered')}</strong></span><span><small>TRUCK</small><strong>${escapeHtml(trip.truck || 'Not entered')}</strong></span><span><small>FRANCHISES</small><strong>${summary.franchiseCount}</strong></span></div>
      ${loadsHtml || '<p class="no-franchises">No cylinder loads were recorded for this trip.</p>'}</div>`;
    $('#home').classList.add('hidden');
    $('#sectionPage').classList.add('hidden');
    returnToSectionId = activeSectionId;
    $('#tripPage').classList.remove('hidden');
    document.body.classList.add('trip-open');
    document.body.classList.remove('section-open');
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function closeTripDetail() {
    $('#tripPage').classList.add('hidden');
    document.body.classList.remove('trip-open');
    if (returnToSectionId) {
      $('#sectionPage').classList.remove('hidden');
      document.body.classList.add('section-open');
    } else {
      $('#home').classList.remove('hidden');
    }
    returnToSectionId = '';
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  const SECTION_TITLES = {
    trips: { title: 'Trips', eyebrow: 'DELIVERY RECORDS' },
    stock: { title: 'MRB Stocks', eyebrow: 'YOUR CYLINDER STOCK' },
    franchises: { title: 'Franchises', eyebrow: 'YOUR PARTNERS' },
    rents: { title: 'Rent', eyebrow: 'FRANCHISE RATES' },
    trucks: { title: 'Trucks', eyebrow: 'VEHICLES & REMINDERS' }
  };

  function openSectionPage(sectionId) {
    if (!SECTION_TITLES[sectionId] || !canView(sectionId)) return;
    if (activeSectionId === sectionId && !$('#sectionPage').classList.contains('hidden')) return;
    if (activeSectionId && activeSectionId !== sectionId) restoreSection();
    const section = document.getElementById(sectionId);
    if (!section) return;
    activeSectionPlaceholder = document.createComment(`Return ${sectionId} to dashboard`);
    section.parentNode.insertBefore(activeSectionPlaceholder, section);
    $('#sectionPageBody').appendChild(section);
    $('#sectionPageTitle').textContent = SECTION_TITLES[sectionId].title;
    $('#sectionPageEyebrow').textContent = SECTION_TITLES[sectionId].eyebrow;
    $('#sectionStockEdit').classList.toggle('hidden', sectionId !== 'stock' || !isAdmin());
    $('#home').classList.add('hidden');
    $('#sectionPage').classList.remove('hidden');
    document.body.classList.add('section-open');
    activeSectionId = sectionId;
    $$('.nav-link').forEach((link) => link.classList.toggle('active', link.dataset.section === sectionId));
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function restoreSection() {
    if (!activeSectionId || !activeSectionPlaceholder) return;
    const section = document.getElementById(activeSectionId);
    activeSectionPlaceholder.parentNode?.insertBefore(section, activeSectionPlaceholder);
    activeSectionPlaceholder.remove();
    activeSectionPlaceholder = null;
    activeSectionId = '';
  }

  function closeSectionPage() {
    restoreSection();
    $('#sectionPage').classList.add('hidden');
    $('#home').classList.remove('hidden');
    document.body.classList.remove('section-open');
    $$('.nav-link').forEach((link) => link.classList.toggle('active', link.dataset.section === 'home'));
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function csvCell(value) {
    return `"${String(value ?? '').replace(/"/g, '""')}"`;
  }

  function exportCsv() {
    const trips = [...state.trips].filter((trip) => !activeDate || trip.date === activeDate).sort((a, b) => a.date.localeCompare(b.date));
    if (!trips.length) {
      showToast('No trips to download for this date.');
      return;
    }
    const header = ['Load date (YYYY-MM-DD)', 'Franchise name', 'Driver', 'Truck', 'Cylinder type', 'Cylinders sent', 'User-owned cylinders', 'Empty cylinders returned', 'My Empty used', 'MRB cylinders allocated', 'MRB cylinders returned'];
    if (canView('rents')) header.push('Rent per cylinder (INR)', 'Rent total (INR)');
    const rows = [header];
    trips.forEach((trip) => tripLines(trip).forEach((line) => {
      const rent = lineRent(line, trip.date);
      const row = [trip.date, franchiseName(line.franchiseId), trip.driver || '', trip.truck || '', `${line.size} Kg`, line.sent, line.userOwned, line.returnedEmpty, line.myEmpty, line.mrbAllocated, line.mrbReturned];
      if (canView('rents')) row.push(rent.rate === null ? '' : rent.rate, rent.amount.toFixed(2));
      rows.push(row);
    }));
    const csv = '\uFEFF' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `MRB-Transport-trips-${activeDate || 'all-dates'}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    showToast('Trip report downloaded.');
  }

  $('#todayText').textContent = `${new Date().toLocaleDateString(undefined, { weekday: 'long' })} at a glance`;
  $('#dateChip').textContent = new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') {
    window.addEventListener('load', () => navigator.serviceWorker.register('./service-worker.js').catch((error) => console.warn('Could not register offline app support:', error)));
  }
  window.addEventListener('focus', () => {
    if (!currentProfile) return;
    if (isAdmin()) void checkTruckReminders();
    void loadSignedInUser(currentUser);
  });
  window.setInterval(() => {
    if (document.hidden) return;
    if (currentUser && !isAdmin()) {
      void loadSignedInUser(currentUser);
      return;
    }
    if (!isAdmin()) return;
    const notificationCount = state.truckNotifications.length;
    void checkTruckReminders().then(() => {
      if (state.truckNotifications.length !== notificationCount) renderTrucks();
    });
  }, 60_000);

  $('#openTripTop').addEventListener('click', openTripForm);
  $('#emptyAddTrip').addEventListener('click', openTripForm);
  $$('.nav-link').forEach((link) => link.addEventListener('click', (event) => {
    event.preventDefault();
    const sectionId = link.dataset.section;
    if (sectionId === 'home') closeSectionPage();
    else openSectionPage(sectionId);
  }));
  $('#backFromSection').addEventListener('click', closeSectionPage);
  $('#viewAllTrips').addEventListener('click', () => { activeDate = ''; $('#dateFilter').value = ''; renderTrips(); document.getElementById('trips').scrollIntoView({ behavior: 'smooth' }); });
  $('#openFranchise').addEventListener('click', () => {
    editingFranchiseId = '';
    $('#franchiseForm').reset();
    $('#franchiseModalTitle').textContent = 'Add a franchise';
    openModal('franchiseModal');
  });
  $('#openStock').addEventListener('click', () => { renderStockInputs(); openModal('stockModal'); });
  $('#sectionStockEdit').addEventListener('click', () => { renderStockInputs(); openModal('stockModal'); });
  $('#openTruck').addEventListener('click', () => {
    editingTruckId = '';
    $('#truckForm').reset();
    $('#truckModalTitle').textContent = 'Add truck';
    $('#truckForm').elements.reminders.checked = true;
    openModal('truckModal');
  });
  $('#backToDashboard').addEventListener('click', closeTripDetail);
  $('#openRent').addEventListener('click', openRentForm);
  $('#transferMrb').addEventListener('click', openTransferForm);
  $('#addTripFranchise').addEventListener('click', () => addFranchiseLoad());
  $('#dateFilter').addEventListener('change', (event) => { activeDate = event.target.value; renderTrips(); });
  $('#clearFilter').addEventListener('click', () => { activeDate = ''; $('#dateFilter').value = ''; renderTrips(); });
  $('#exportCsv').addEventListener('click', exportCsv);

  $('#rentFranchise').addEventListener('change', () => renderRentInputs(ratesAt($('#rentFranchise').value, $('#rentDate').value || todayISO())));
  $('#rentDate').addEventListener('change', () => {
    if ($('#rentFranchise').value) renderRentInputs(ratesAt($('#rentFranchise').value, $('#rentDate').value));
  });

  $('#tripForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!isAdmin()) return;
    const form = new FormData(event.currentTarget);
    const loads = $$('.trip-load-card').map((card) => {
      const franchiseId = card.querySelector('.trip-load-franchise').value;
      const cylinders = emptyCylinderCounts();
      SIZES.forEach((size) => {
        cylinders[size] = {
          sent: Number(card.querySelector(`[name="sent-${size}"]`).value || 0),
          returnedEmpty: Number(card.querySelector(`[name="returned-${size}"]`).value || 0),
          myEmpty: Number(card.querySelector(`[name="myEmpty-${size}"]`).value || 0),
          mrbAllocated: Number(card.querySelector(`[name="mrb-${size}"]`).value || 0),
          mrbReturned: Number(card.querySelector(`[name="mrbReturned-${size}"]`).value || 0)
        };
      });
      return { franchiseId, cylinders };
    });
    if (loads.some((load) => !load.franchiseId)) {
      showToast('Choose a franchise for each load.');
      return;
    }
    if (new Set(loads.map((load) => load.franchiseId)).size !== loads.length) {
      showToast('Choose each franchise only once per trip.');
      return;
    }
    const requestedBySize = Object.fromEntries(SIZES.map((size) => [size, 0]));
    for (const load of loads) {
      for (const size of SIZES) {
        const counts = load.cylinders[size];
        if (Object.values(counts).some((count) => !Number.isSafeInteger(count) || count < 0)) {
          showToast('Cylinder quantities must be whole numbers greater than or equal to zero.');
          return;
        }
        if (counts.mrbAllocated > counts.sent) {
          showToast(`${size} Kg MRB loaded cannot exceed the total sent.`);
          return;
        }
        if (counts.mrbReturned > franchiseMrbStock(load.franchiseId, size) + counts.mrbAllocated) {
          showToast(`${franchiseName(load.franchiseId)} does not hold that many ${size} Kg MRB cylinders.`);
          return;
        }
        requestedBySize[size] += counts.mrbAllocated;
      }
    }
    const shortage = SIZES.find((size) => requestedBySize[size] > availableMrbStock(size));
    if (shortage) {
      showToast(`Only ${availableMrbStock(shortage)} ${shortage} Kg MRB cylinders are available.`);
      return;
    }
    if (!loads.some((load) => SIZES.some((size) => Object.values(load.cylinders[size]).some((count) => count > 0)))) {
      showToast('Enter at least one cylinder count.');
      return;
    }
    const tripId = `trip-${crypto.randomUUID?.() || Date.now()}`;
    const trip = { id: tripId, date: form.get('date'), driver: String(form.get('driver')).trim(), truck: String(form.get('truck')).trim(), loads };
    state.trips.push(trip);
    loads.forEach((load) => SIZES.forEach((size) => {
      const counts = load.cylinders[size];
      if (counts.mrbAllocated) recordMovement({ type: 'allocation', tripId, sourceId: tripId, franchiseId: load.franchiseId, size, quantity: counts.mrbAllocated, idempotencyKey: `${tripId}:${load.franchiseId}:${size}:allocation`, reference: trip.truck });
      if (counts.mrbReturned) recordMovement({ type: 'return', tripId, sourceId: tripId, franchiseId: load.franchiseId, size, quantity: counts.mrbReturned, idempotencyKey: `${tripId}:${load.franchiseId}:${size}:return`, reference: trip.truck });
    }));
    if (!(await saveState())) {
      state.trips = state.trips.filter((item) => item.id !== tripId);
      state.stockMovements = state.stockMovements.filter((item) => item.tripId !== tripId);
      return;
    }
    activeDate = '';
    $('#dateFilter').value = '';
    closeModal('tripModal');
    render();
    showToast('Trip saved. MRB stock allocations are updated.');
  });

  $('#franchiseForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!isAdmin()) return;
    const form = new FormData(event.currentTarget);
    const name = String(form.get('name')).trim();
    if (!name) return;
    const phone = String(form.get('phone') || '').trim();
    if (editingFranchiseId) {
      const franchise = state.franchises.find((item) => item.id === editingFranchiseId);
      if (franchise) Object.assign(franchise, { name, phone });
    } else {
      state.franchises.push({ id: `fr-${Date.now()}`, name, phone });
    }
    if (!(await saveState())) return;
    closeModal('franchiseModal');
    render();
    showToast(editingFranchiseId ? 'Franchise details updated.' : 'Franchise added.');
    editingFranchiseId = '';
  });

  $('#stockForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!isAdmin()) return;
    const form = new FormData(event.currentTarget);
    const updatedStock = Object.fromEntries(SIZES.map((size) => [size, Number(form.get(`opening-${size}`) || 0)]));
    if (SIZES.some((size) => !Number.isSafeInteger(updatedStock[size]) || updatedStock[size] < allocatedMrbStock(size))) {
      showToast('Total stock must be a whole number and cannot be below allocated stock.');
      return;
    }
    const previousState = JSON.stringify(state);
    SIZES.forEach((size) => {
      const previous = Number(state.mrbStock[size] || 0);
      const difference = updatedStock[size] - previous;
      if (difference) recordMovement({ type: 'adjustment', size, quantity: Math.abs(difference), direction: Math.sign(difference), idempotencyKey: `stock-edit:${Date.now()}:${size}`, reference: 'Manual stock edit' });
      state.mrbStock[size] = updatedStock[size];
    });
    if (!(await saveState())) {
      state = JSON.parse(previousState);
      return;
    }
    closeTripDetail();
    closeModal('stockModal');
    render();
    showToast('MRB stocks updated.');
  });

  $('#transferForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!isAdmin()) return;
    const form = new FormData(event.currentTarget);
    const fromFranchiseId = String(form.get('fromFranchiseId') || '');
    const toFranchiseId = String(form.get('toFranchiseId') || '');
    const size = Number(form.get('size'));
    const quantity = Number(form.get('quantity'));
    if (!fromFranchiseId || !toFranchiseId || fromFranchiseId === toFranchiseId || !SIZES.includes(size) || !Number.isSafeInteger(quantity) || quantity <= 0) {
      showToast('Choose different franchises, a cylinder size, and a positive whole quantity.');
      return;
    }
    if (quantity > franchiseMrbStock(fromFranchiseId, size)) {
      showToast(`${franchiseName(fromFranchiseId)} does not hold that many ${size} Kg MRB cylinders.`);
      return;
    }
    const previousState = JSON.stringify(state);
    const id = `transfer-${crypto.randomUUID?.() || Date.now()}`;
    recordMovement({ type: 'transfer', fromFranchiseId, toFranchiseId, size, quantity, idempotencyKey: id, reference: String(form.get('reference') || '').trim() });
    if (!(await saveState())) {
      state = JSON.parse(previousState);
      return;
    }
    closeModal('transferModal');
    render();
    showToast('MRB stock transfer saved.');
  });

  $('#truckForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!isAdmin()) return;
    const form = new FormData(event.currentTarget);
    const truckData = {
      number: String(form.get('number')).trim(),
      fcDate: String(form.get('fcDate')),
      insuranceDate: String(form.get('insuranceDate')),
      pollutionDate: String(form.get('pollutionDate')),
      reminders: form.get('reminders') === 'on'
    };
    if (!truckData.number) return;
    if (editingTruckId) {
      const truck = state.trucks.find((item) => item.id === editingTruckId);
      if (truck) Object.assign(truck, truckData);
    } else {
      state.trucks.push({ id: `truck-${Date.now()}`, ...truckData });
    }
    if (truckData.reminders && 'Notification' in window && Notification.permission === 'default') {
      try {
        const permission = await Notification.requestPermission();
        if (permission !== 'granted') showToast('In-app expiry warnings are on; browser notifications were not allowed.');
      } catch (error) {
        console.warn('Could not request notification permission:', error);
      }
    }
    if (!(await saveState())) return;
    closeModal('truckModal');
    render();
    showToast(editingTruckId ? 'Truck details updated.' : 'Truck added.');
    editingTruckId = '';
  });

  $('#rentForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!isAdmin()) return;
    const form = new FormData(event.currentTarget);
    const franchiseId = String(form.get('franchiseId') || '');
    const effectiveDate = String(form.get('effectiveDate') || '');
    if (!franchiseId || !effectiveDate) return;
    const rates = Object.fromEntries(SIZES.map((size) => {
      const raw = String(form.get(`rate-${size}`) ?? '').trim();
      return [size, raw === '' ? null : Number(raw)];
    }));
    if (SIZES.some((size) => rates[size] !== null && (!Number.isFinite(rates[size]) || rates[size] < 0))) {
      showToast('Rent rates must be valid amounts greater than or equal to zero.');
      return;
    }
    const earlier = [...state.rentHistory].filter((entry) => entry.franchiseId === franchiseId && entry.effectiveDate < effectiveDate)
      .sort((a, b) => b.effectiveDate.localeCompare(a.effectiveDate))[0];
    SIZES.forEach((size) => {
      if (rates[size] === null && earlier?.rates?.[size] !== null && earlier?.rates?.[size] !== undefined) {
        rates[size] = Number(earlier.rates[size]);
      }
    });
    const existing = state.rentHistory.find((entry) => entry.franchiseId === franchiseId && entry.effectiveDate === effectiveDate);
    const previousState = JSON.stringify(state);
    if (existing) {
      state.rentAudit.push({ id: `rent-audit-${Date.now()}`, franchiseId, effectiveDate, oldRates: { ...existing.rates }, newRates: { ...rates }, changedAt: new Date().toISOString() });
      existing.rates = rates;
    } else state.rentHistory.push({ franchiseId, effectiveDate, rates });
    if (!(await saveState())) {
      state = JSON.parse(previousState);
      return;
    }
    closeModal('rentModal');
    render();
    editingRentKey = '';
    $('#rentDate').readOnly = false;
    showToast(existing ? 'Rent rates updated and audited.' : 'Rent saved from the selected date.');
  });

  document.addEventListener('click', async (event) => {
    const closeButton = event.target.closest('[data-close]');
    if (closeButton) {
      closeModal(closeButton.dataset.close);
      return;
    }
    const editFranchiseButton = event.target.closest('[data-edit-franchise]');
    if (editFranchiseButton) {
      if (!isAdmin()) return;
      const franchise = state.franchises.find((item) => item.id === editFranchiseButton.dataset.editFranchise);
      if (!franchise) return;
      editingFranchiseId = franchise.id;
      $('#franchiseModalTitle').textContent = 'Edit a franchise';
      $('#franchiseForm').elements.name.value = franchise.name;
      $('#franchiseForm').elements.phone.value = franchise.phone || '';
      openModal('franchiseModal');
      return;
    }
    const editRentButton = event.target.closest('[data-edit-rent-franchise]');
    if (editRentButton) {
      if (!isAdmin()) return;
      const entry = state.rentHistory.find((item) => item.franchiseId === editRentButton.dataset.editRentFranchise && item.effectiveDate === editRentButton.dataset.editRentDate);
      if (entry) openRentForm(entry);
      return;
    }
    const editTruckButton = event.target.closest('[data-edit-truck]');
    if (editTruckButton) {
      if (!isAdmin()) return;
      const truck = state.trucks.find((item) => item.id === editTruckButton.dataset.editTruck);
      if (!truck) return;
      editingTruckId = truck.id;
      $('#truckModalTitle').textContent = 'Edit truck';
      $('#truckForm').elements.number.value = truck.number;
      $('#truckForm').elements.fcDate.value = truck.fcDate;
      $('#truckForm').elements.insuranceDate.value = truck.insuranceDate;
      $('#truckForm').elements.pollutionDate.value = truck.pollutionDate;
      $('#truckForm').elements.reminders.checked = Boolean(truck.reminders);
      openModal('truckModal');
      return;
    }
    const deleteTruckButton = event.target.closest('[data-delete-truck]');
    if (deleteTruckButton) {
      if (!isAdmin()) return;
      const truck = state.trucks.find((item) => item.id === deleteTruckButton.dataset.deleteTruck);
      if (!truck || !window.confirm(`Remove truck ${truck.number}? Existing trips will stay saved.`)) return;
      state.trucks = state.trucks.filter((item) => item.id !== truck.id);
      if (!(await saveState())) return;
      render();
      showToast('Truck removed.');
      return;
    }
    const openSectionButton = event.target.closest('[data-open-section]');
    if (openSectionButton) {
      openSectionPage(openSectionButton.dataset.openSection);
      return;
    }
    const deleteTripButton = event.target.closest('[data-delete-trip]');
    if (deleteTripButton) {
      if (!isAdmin()) return;
      const trip = state.trips.find((item) => item.id === deleteTripButton.dataset.deleteTrip);
      if (!trip || !window.confirm('Remove this trip? Stock and rent totals will be recalculated, and its MRB movements will be reversed in the audit history.')) return;
      const previousState = JSON.stringify(state);
      state.stockMovements.filter((movement) => movement.sourceId === trip.id).forEach((movement) => recordMovement({
        type: movement.type,
        tripId: trip.id,
        sourceId: trip.id,
        franchiseId: movement.franchiseId,
        size: movement.size,
        quantity: movement.quantity,
        direction: -1,
        idempotencyKey: `${movement.idempotencyKey}:reversal`,
        reference: `Reversal: ${trip.truck}`
      }));
      state.trips = state.trips.filter((item) => item.id !== trip.id);
      if (!(await saveState())) {
        state = JSON.parse(previousState);
        return;
      }
      render();
      showToast('Trip removed and totals recalculated.');
      return;
    }
    const deleteFranchiseButton = event.target.closest('[data-delete-franchise]');
    if (deleteFranchiseButton) {
      if (!isAdmin()) return;
      const franchise = state.franchises.find((item) => item.id === deleteFranchiseButton.dataset.deleteFranchise);
      if (!franchise || !window.confirm(`Remove ${franchise.name}? Saved trip and rent history will stay in your records.`)) return;
      state.franchises = state.franchises.filter((item) => item.id !== franchise.id);
      if (!(await saveState())) return;
      render();
      showToast('Franchise removed.');
      return;
    }
    const tripRow = event.target.closest('[data-open-trip]');
    if (tripRow && !event.target.closest('button')) openTripDetail(tripRow.dataset.openTrip);
  });

  document.addEventListener('keydown', (event) => {
    if ((event.key === 'Enter' || event.key === ' ') && event.target.matches('[data-open-trip]')) {
      event.preventDefault();
      openTripDetail(event.target.dataset.openTrip);
    }
  });

  async function invokeUserManagement(body) {
    const { data, error } = await supabaseClient.functions.invoke('manage-users', { body });
    if (error) {
      let message = error.message;
      try {
        const detail = await error.context.json();
        message = detail.error || message;
      } catch {
        // Keep the SDK error when the response does not contain JSON.
      }
      throw new Error(message);
    }
    if (data?.error) throw new Error(data.error);
    return data;
  }

  function selectedPermissions(form) {
    return [...form.querySelectorAll('input[name="permissions"]:checked')].map((input) => input.value);
  }

  function normalizeUsername(value) {
    return String(value || '').trim().toLowerCase();
  }

  function authEmailForUsername(username) {
    return `${username}@${AUTH_EMAIL_DOMAIN}`;
  }

  async function refreshUserList() {
    const list = $('#userList');
    list.innerHTML = '<p class="stock-help">Loading users…</p>';
    try {
      const { users } = await invokeUserManagement({ action: 'list' });
      list.innerHTML = users.length ? users.map((user) => {
        if (user.is_admin) {
          return `<article class="managed-user"><strong>${escapeHtml(user.username)}</strong><span>Administrator · all sections</span></article>`;
        }
        return `<article class="managed-user"><strong>${escapeHtml(user.username)}</strong><form class="user-permission-form" data-user-id="${escapeHtml(user.user_id)}"><fieldset class="permission-options">${SECTIONS.map((section) => `<label><input type="checkbox" name="permissions" value="${section}" ${user.permissions.includes(section) ? 'checked' : ''}>${section === 'trips' ? 'Trips and load data' : section === 'stock' ? 'MRB stock' : section === 'franchises' ? 'Franchise records' : section === 'rents' ? 'Rent data' : 'Truck documents'}</label>`).join('')}</fieldset><button class="button button-light button-small" type="submit">Save permissions</button></form><form class="user-password-form" data-user-id="${escapeHtml(user.user_id)}"><label>Set a new password<input name="password" type="password" autocomplete="new-password" minlength="10" required></label><button class="button button-light button-small" type="submit">Reset password</button></form></article>`;
      }).join('') : '<p class="stock-help">No users yet.</p>';
    } catch (error) {
      list.innerHTML = '';
      $('#userManagementMessage').textContent = `Could not load users: ${error.message}`;
    }
  }

  $('#loginForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!supabaseClient) return;
    const form = new FormData(event.currentTarget);
    const username = normalizeUsername(form.get('username'));
    if (!USERNAME_PATTERN.test(username)) {
      setAuthMessage('Username must be 3–32 characters and use letters, numbers, dots, underscores, or hyphens.');
      return;
    }
    setAuthMessage('Signing in…');
    const { error } = await supabaseClient.auth.signInWithPassword({
      email: authEmailForUsername(username),
      password: String(form.get('password'))
    });
    if (error) setAuthMessage(`Sign-in failed: ${error.message}`);
  });

  $('#passwordForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!supabaseClient || !currentUser) return;
    const password = String(new FormData(event.currentTarget).get('password'));
    const { error } = await supabaseClient.auth.updateUser({ password });
    if (error) {
      showToast(`Could not update password: ${error.message}`);
      return;
    }
    closeModal('passwordModal');
    event.currentTarget.reset();
    showToast('Password updated.');
  });

  $('#changePassword').addEventListener('click', () => openModal('passwordModal'));
  $('#signOut').addEventListener('click', async () => {
    const { error } = await supabaseClient.auth.signOut();
    if (error) showToast(`Could not sign out: ${error.message}`);
  });

  $('#manageUsers').addEventListener('click', async () => {
    if (!isAdmin()) return;
    $('#userManagementMessage').textContent = '';
    openModal('usersModal');
    await refreshUserList();
  });

  $('#createUserForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!isAdmin()) return;
    const form = event.currentTarget;
    const formData = new FormData(form);
    const username = normalizeUsername(formData.get('username'));
    const password = String(formData.get('password'));
    if (!USERNAME_PATTERN.test(username)) {
      $('#userManagementMessage').textContent = 'Username must be 3–32 characters and use letters, numbers, dots, underscores, or hyphens.';
      return;
    }
    if (password.length < 10) {
      $('#userManagementMessage').textContent = 'Use an initial password with at least 10 characters.';
      return;
    }
    const permissions = selectedPermissions(form);
    if (!permissions.length) {
      $('#userManagementMessage').textContent = 'Select at least one section for the new user.';
      return;
    }
    $('#userManagementMessage').textContent = 'Creating user…';
    try {
      const result = await invokeUserManagement({ action: 'create', username, password, permissions });
      $('#userManagementMessage').textContent = result.message;
      form.reset();
      await refreshUserList();
    } catch (error) {
      $('#userManagementMessage').textContent = `Could not create user: ${error.message}`;
    }
  });

  $('#userList').addEventListener('submit', async (event) => {
    if (!event.target.matches('.user-permission-form, .user-password-form')) return;
    event.preventDefault();
    if (!isAdmin()) return;
    const form = event.target;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      let result;
      if (form.matches('.user-permission-form')) {
        $('#userManagementMessage').textContent = 'Saving permissions…';
        result = await invokeUserManagement({
          action: 'permissions',
          userId: form.dataset.userId,
          permissions: selectedPermissions(form)
        });
      } else {
        const password = String(new FormData(form).get('password'));
        if (password.length < 10) throw new Error('Use a password with at least 10 characters.');
        $('#userManagementMessage').textContent = 'Resetting password…';
        result = await invokeUserManagement({
          action: 'set-password',
          userId: form.dataset.userId,
          password
        });
        form.reset();
      }
      $('#userManagementMessage').textContent = result.message;
    } catch (error) {
      $('#userManagementMessage').textContent = `Could not update user: ${error.message}`;
    } finally {
      button.disabled = false;
    }
  });

  void bootAuthentication();
})();
