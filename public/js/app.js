import { api, ApiError } from './api.js';
import { icon } from './icons.js';
import {
  clamp,
  departmentFrom,
  esc,
  formatDate,
  formatFullDate,
  formatTime,
  formToObject,
  initials,
  isoDate,
  isOverdue,
  normalizeBootstrap,
  normalizePresence,
  normalizeStatus,
  percentage,
  presenceLabel,
  projectFrom,
  relativeTime,
  roleLevel,
  sameDay,
  statusLabel,
  taskFrom,
  userFrom,
} from './utils.js';

const app = document.querySelector('#app');

const ROUTES = {
  overview: { label: 'Overview', icon: 'overview' },
  leads: { label: 'Leads Intelligence', icon: 'growth' },
  calendar: { label: 'Content Calendar', icon: 'calendar' },
  swarm: { label: 'AI Swarm War Room', icon: 'sparkles' },
  operations: { label: 'Command Center', icon: 'activity' },
  tasks: { label: 'My Tasks', icon: 'tasks' },
  people: { label: 'People & Trinity', icon: 'people' },
  departments: { label: 'Departments', icon: 'departments' },
  projects: { label: 'Projects', icon: 'projects' },
  reports: { label: 'Reports', icon: 'reports' },
  settings: { label: 'Settings', icon: 'settings' },
};

const state = {
  auth: 'loading',
  sessionUser: null,
  data: null,
  operations: null,
  authError: '',
  pageError: null,
  route: parseRoute(),
  sse: 'connecting',
  source: null,
  calendarCache: new Map(),
  auditLoaded: false,
  filters: {
    taskTab: 'today',
    taskScope: 'mine',
    taskQuery: '',
    peopleQuery: '',
    peopleView: 'funnel',
    departmentQuery: '',
    projectQuery: '',
    reportPeriod: 'daily',
    settingsTab: 'profile',
    operationsTab: 'clients',
  },
  calendarCursor: new Date(new Date().getFullYear(), new Date().getMonth(), 1),
  ui: {
    sidebar: false,
    search: false,
    searchQuery: '',
    searchResults: null,
    searchLoading: false,
    notifications: false,
    taskId: null,
    taskLoading: false,
    taskError: null,
    auditLoading: false,
    modal: null,
    busy: '',
    toasts: [],
  },
};

function parseRoute() {
  const raw = location.hash.replace(/^#\/?/, '') || 'overview';
  const [pathname, queryText = ''] = raw.split('?');
  const segments = pathname.split('/').filter(Boolean);
  return {
    name: segments[0] || 'overview',
    id: segments[1] ? decodeURIComponent(segments[1]) : null,
    query: Object.fromEntries(new URLSearchParams(queryText)),
  };
}

function currentUser() {
  return state.data?.user || state.sessionUser || {};
}

function isExecutiveLeadership(user = currentUser()) {
  if (!user) return false;
  const id = String(user.id || '');
  const email = String(user.email || '').toLowerCase();
  const role = String(user.role || '').toLowerCase();
  const title = String(user.title || '').toLowerCase();

  // Polin (Founder & CEO) and Rayat (CTO & Co-founder) ONLY
  if (id === 'usr_founder' || id === 'usr_rayat') return true;
  if (email === 'founder@sapphirelead.com' || email === 'cto@sapphirelead.com' || email === 'rayat@sapphirelead.com') return true;
  if (title.includes('founder') || title.includes('ceo') || title.includes('cto') || title.includes('co-founder')) return true;
  if (role.includes('executive leadership') || role.includes('founder') || role.includes('cto')) return true;

  return false;
}

function isOperationsLeadership(user = currentUser()) {
  if (isExecutiveLeadership(user)) return true;
  const email = String(user.email || '').toLowerCase();
  const role = String(user.role || '').toLowerCase();
  const title = String(user.title || '').toLowerCase();
  return email === 'coo@sapphirelead.example' || title.includes('coo') || role.includes('coo');
}

function accessLevel() {
  return roleLevel(currentUser(), state.data?.permissions || {});
}

function canManageTasks() {
  const permissions = state.data?.permissions || {};
  if (Object.hasOwn(permissions, 'canAssignTasks')) return Boolean(permissions.canAssignTasks);
  return accessLevel() !== 'member' || Boolean(permissions.manageTasks);
}

function canAdmin() {
  const permissions = state.data?.permissions || {};
  return accessLevel() === 'admin' || Boolean(permissions.manageWorkspace || permissions.admin || permissions.canManageUsers || permissions.canManageDepartments || permissions.canManageProjects || permissions.canReadAudit || permissions.canManageBackups);
}

function canManageUsers() {
  const permissions = state.data?.permissions || {};
  return Object.hasOwn(permissions, 'canManageUsers') ? Boolean(permissions.canManageUsers) : accessLevel() === 'admin';
}

function canManageDepartments() {
  const permissions = state.data?.permissions || {};
  return Object.hasOwn(permissions, 'canManageDepartments') ? Boolean(permissions.canManageDepartments) : accessLevel() === 'admin';
}

function canManageProjects() {
  const permissions = state.data?.permissions || {};
  return Object.hasOwn(permissions, 'canManageProjects') ? Boolean(permissions.canManageProjects) : accessLevel() !== 'member';
}

function canGenerateReports() {
  const permissions = state.data?.permissions || {};
  return Object.hasOwn(permissions, 'canGenerateReports') ? Boolean(permissions.canGenerateReports) : accessLevel() !== 'member';
}

function canReadAudit() {
  const permissions = state.data?.permissions || {};
  return Object.hasOwn(permissions, 'canReadAudit') ? Boolean(permissions.canReadAudit) : accessLevel() === 'admin';
}

function canManageBackups() {
  const permissions = state.data?.permissions || {};
  return Object.hasOwn(permissions, 'canManageBackups') ? Boolean(permissions.canManageBackups) : accessLevel() === 'admin';
}

function userById(id) {
  if (!id) return null;
  if (String(currentUser().id) === String(id)) return currentUser();
  return state.data?.users.find((user) => String(user.id) === String(id)) || null;
}

function departmentById(id) {
  return state.data?.departments.find((department) => String(department.id) === String(id)) || null;
}

function projectById(id) {
  return state.data?.projects.find((project) => String(project.id) === String(id)) || null;
}

function taskById(id) {
  return state.data?.tasks.find((task) => String(task.id) === String(id)) || null;
}

function unwrap(payload, key) {
  if (!payload) return null;
  return payload[key] || payload.data?.[key] || payload.data || payload;
}

function isUnauthorized(error) {
  return error instanceof ApiError && error.status === 401;
}

function errorMessage(error) {
  if (error instanceof ApiError) return error.message;
  return error?.message || 'Something went wrong. Please try again.';
}

async function start() {
  bindEvents();
  render();
  if (window.__EMBEDDED_BOOTSTRAP__) {
    const urlParams = new URLSearchParams(window.location.search);
    const asUser = urlParams.get('as') || urlParams.get('user') || localStorage.getItem('sapphire_preview_persona');
    let targetUser = window.__EMBEDDED_BOOTSTRAP__.user;
    if (asUser) {
      const match = window.__EMBEDDED_BOOTSTRAP__.users?.find((u) => 
        String(u.id).toLowerCase() === asUser.toLowerCase() ||
        String(u.name).toLowerCase().includes(asUser.toLowerCase()) ||
        String(u.email).toLowerCase().includes(asUser.toLowerCase())
      );
      if (match) targetUser = match;
    }
    state.sessionUser = userFrom(targetUser);
    await loadWorkspace();
    return;
  }
  try {
    const session = await api.session();
    const sessionUser = session?.user || session?.data?.user || (session?.authenticated === false ? null : session);
    if (!sessionUser?.id && !sessionUser?.email) {
      state.auth = 'signed-out';
      render();
      return;
    }
    state.sessionUser = userFrom(sessionUser);
    await loadWorkspace();
  } catch (error) {
    if (isUnauthorized(error)) {
      state.auth = 'signed-out';
    } else {
      state.auth = 'signed-out';
      state.authError = errorMessage(error);
    }
    render();
  }
}

async function loadWorkspace({ silent = false } = {}) {
  if (!silent) state.auth = 'loading-workspace';
  state.pageError = null;
  if (!silent) render();
  try {
    const payload = await api.bootstrap();
    state.data = normalizeBootstrap(payload, state.sessionUser);
    if (state.sessionUser) {
      state.data.user = state.sessionUser;
    }
    state.sessionUser = state.data.user;
    state.auth = 'ready';
    state.pageError = null;
    connectEvents();
    render();
    ensureRouteData();
  } catch (error) {
    if (isUnauthorized(error)) {
      state.auth = 'signed-out';
      state.data = null;
      disconnectEvents();
    } else if (error instanceof ApiError && error.status === 403) {
      state.auth = 'forbidden';
      state.pageError = error;
    } else if (silent) {
      state.pageError = error;
      toast(errorMessage(error), 'error');
    } else {
      state.auth = 'workspace-error';
      state.pageError = error;
    }
    render();
  }
}

function connectEvents() {
  if (!('EventSource' in window) || state.source) return;
  state.sse = 'connecting';
  const source = new EventSource('/api/events');
  state.source = source;
  source.addEventListener('open', () => {
    state.sse = 'connected';
    updateConnectionIndicator();
  });
  source.addEventListener('error', () => {
    state.sse = 'reconnecting';
    updateConnectionIndicator();
  });
  source.addEventListener('message', (event) => {
    try {
      handleLiveEvent(JSON.parse(event.data));
    } catch {
      // Ignore malformed events; the stream will continue.
    }
  });
  const liveTypes = [
    'task.created', 'task.updated', 'task.commented',
    'user.invited', 'user.updated', 'presence.updated',
    'department.created', 'department.updated', 'department.deleted',
    'project.created', 'project.updated',
    'calendar.created', 'calendar.updated', 'calendar.deleted',
    'report.generated', 'notification.read', 'notifications.read',
    'daily_update.updated', 'settings.updated',
  ];
  liveTypes.forEach((type) => source.addEventListener(type, (event) => {
    try {
      handleLiveEvent({ type, data: JSON.parse(event.data) });
    } catch {
      // Ignore malformed events; the stream will continue.
    }
  }));
}

function disconnectEvents() {
  state.source?.close();
  state.source = null;
  state.sse = 'connecting';
}

function handleLiveEvent(event) {
  if (!state.data || !event) return;
  const type = event.type || event.event;
  const payload = event.data || event.payload || event;
  if (['task.created', 'task.updated'].includes(type)) {
    const task = taskFrom(payload.task || payload);
    const index = state.data.tasks.findIndex((item) => String(item.id) === String(task.id));
    if (type === 'task.deleted' || type === 'task.archived') {
      if (index >= 0) state.data.tasks.splice(index, 1);
    } else if (index >= 0) {
      state.data.tasks[index] = { ...state.data.tasks[index], ...task, comments: task.comments?.length ? task.comments : state.data.tasks[index].comments };
    } else {
      state.data.tasks.unshift(task);
    }
  }
  if (type === 'task.commented') {
    const task = taskById(payload.taskId);
    if (task && payload.comment) task.comments = [...(task.comments || []), payload.comment];
  }
  if (payload.activity && !state.data.activity.some((item) => String(item.id) === String(payload.activity.id))) state.data.activity.unshift(payload.activity);
  if (type === 'notification.created') state.data.notifications.unshift(payload.notification || payload);
  if (type === 'activity.created') state.data.activity.unshift(payload.activity || payload);
  if (type === 'stats.updated') state.data.stats = payload.stats || payload;
  if (['user.updated', 'user.invited', 'presence.updated'].includes(type) && payload.user) {
    const user = userFrom(payload.user);
    const index = state.data.users.findIndex((item) => String(item.id) === String(user.id));
    if (index >= 0) state.data.users[index] = user;
    else state.data.users.push(user);
    if (String(user.id) === String(currentUser().id)) state.data.user = user;
  }
  if (type === 'report.generated' && payload.report) state.data.reports.unshift(payload.report);
  render();
}

function updateConnectionIndicator() {
  const indicators = document.querySelectorAll('[data-connection]');
  indicators.forEach((element) => {
    element.className = `connection connection--${state.sse}`;
    element.innerHTML = state.sse === 'reconnecting'
      ? `${icon('wifiOff', 14)} <span>Reconnecting…</span>`
      : `${icon('wifi', 14)} <span>${state.sse === 'connected' ? 'Live' : 'Connecting…'}</span>`;
  });
}

function render() {
  document.body.classList.toggle('compact-mode', Boolean(state.data?.preferences?.compactMode));
  document.body.classList.toggle('overlay-open', Boolean(state.ui.modal || state.ui.search || state.ui.notifications));
  if (state.auth === 'loading') {
    app.innerHTML = renderBoot('Checking your session…');
    return;
  }
  if (state.auth === 'signed-out') {
    app.innerHTML = renderSignIn();
    return;
  }
  if (state.auth === 'loading-workspace') {
    app.innerHTML = renderWorkspaceSkeleton();
    return;
  }
  if (state.auth === 'workspace-error') {
    app.innerHTML = renderFatalError();
    return;
  }
  if (state.auth === 'forbidden') {
    app.innerHTML = renderForbidden();
    return;
  }
  app.innerHTML = renderShell();
}

function renderBoot(message) {
  return `
    <main class="boot-screen" aria-busy="true">
      ${brandLockup(true)}
      <div class="boot-line" aria-hidden="true"><span></span></div>
      <p>${esc(message)}</p>
    </main>`;
}

function brandLockup(centered = false, compact = false) {
  return `
    <div class="brand-lockup ${centered ? 'brand-lockup--centered' : ''} ${compact ? 'brand-lockup--compact' : ''}">
      <span class="brand-gem" aria-hidden="true">S</span>
      <span><strong>Sapphire</strong> OS</span>
    </div>`;
}

function renderSignIn() {
  return `
    <main class="auth-layout">
      <section class="auth-visual" aria-label="Sapphire Lead">
        <img src="/assets/sapphire-lead.jpeg" alt="Sapphire Lead" />
        <div class="auth-visual__veil"></div>
        <div class="auth-visual__content">
          <span class="eyebrow">The company operating system</span>
          <h1>Every day, clearly aligned.</h1>
          <p>See what is moving, what is blocked, and where the company needs attention—in under a minute.</p>
          <div class="auth-proof">
            <span>${icon('activity', 17)} Live company pulse</span>
            <span>${icon('shield', 17)} Private workspace</span>
          </div>
        </div>
      </section>
      <section class="auth-panel">
        <div class="auth-card">
          ${brandLockup(false)}
          <div class="auth-heading">
            <span class="eyebrow">Executive Workspace</span>
            <h2>Sign in to Sapphire OS</h2>
            <p>One workspace for your $50K/mo AI agency engine & company pulse.</p>
          </div>
          <div class="quick-login-card">
            <button class="quick-login-btn" type="button" data-action="quick-login-founder" ${state.ui.busy === 'login' ? 'disabled' : ''}>
              ${state.ui.busy === 'login' ? '<span class="spinner"></span> Authenticating…' : '<span class="pulsing-dot"></span> ⚡ One-Click Founder Access'}
            </button>
            <div class="quick-login-hint">Salehin Ahmed Polin · Auto-authenticates with highest privilege</div>
          </div>
          <div class="auth-divider"><span>or sign in manually</span></div>
          ${state.authError ? inlineAlert(state.authError, 'error') : ''}
          <form id="login-form" class="stack-form" novalidate>
            <label class="field">
              <span>Email address</span>
              <span class="input-shell">${icon('mail', 18)}<input name="email" type="email" autocomplete="email" placeholder="founder@sapphirelead.com" value="founder@sapphirelead.com" required /></span>
            </label>
            <label class="field">
              <span>Password</span>
              <span class="input-shell">${icon('lock', 18)}<input id="login-password" name="password" type="password" autocomplete="current-password" placeholder="Sapphire2026!" value="Sapphire2026!" required /><button class="input-icon" type="button" data-action="toggle-password" aria-label="Show password">${icon('eye', 18)}</button></span>
            </label>
            <div class="form-row form-row--between">
              <label class="check-field"><input name="remember" type="checkbox" /><span>Keep me signed in</span></label>
              <button class="link-button" type="button" data-action="forgot-password">Forgot password?</button>
            </div>
            <button class="button button--primary button--wide" type="submit" ${state.ui.busy === 'login' ? 'disabled' : ''}>
              ${state.ui.busy === 'login' ? '<span class="spinner"></span> Signing in…' : `Continue ${icon('arrowRight', 18)}`}
            </button>
          </form>
          <p class="auth-security">${icon('shield', 14)} Secured access · Activity is audit logged</p>
        </div>
      </section>
    </main>
    ${renderToasts()}`;
}

function renderWorkspaceSkeleton() {
  return `
    <div class="app-shell app-shell--loading">
      <aside class="sidebar">${brandLockup(false, true)}${Array.from({ length: 7 }, () => '<span class="skeleton skeleton--nav"></span>').join('')}</aside>
      <div class="workspace"><header class="topbar"><span class="skeleton skeleton--title"></span><span class="skeleton skeleton--avatar"></span></header><main class="page"><div class="skeleton skeleton--hero"></div><div class="metric-grid">${Array.from({ length: 5 }, () => '<span class="skeleton skeleton--metric"></span>').join('')}</div><div class="content-grid"><span class="skeleton skeleton--panel"></span><span class="skeleton skeleton--panel"></span></div></main></div>
    </div>`;
}

function renderFatalError() {
  return `
    <main class="state-page">
      <div class="state-illustration state-illustration--error">${icon('alert', 34)}</div>
      <span class="eyebrow">Workspace unavailable</span>
      <h1>We couldn’t open Sapphire OS</h1>
      <p>${esc(errorMessage(state.pageError))}</p>
      <div class="button-row"><button class="button button--primary" data-action="retry-workspace">${icon('refresh', 17)} Try again</button><button class="button button--secondary" data-action="logout">Sign out</button></div>
    </main>
    ${renderToasts()}`;
}

function renderForbidden() {
  return `
    <main class="state-page">
      <div class="state-illustration">${icon('shield', 34)}</div>
      <span class="eyebrow">Access restricted</span>
      <h1>This workspace is not available to your account</h1>
      <p>${esc(errorMessage(state.pageError))}</p>
      <button class="button button--secondary" data-action="logout">Sign in with another account</button>
    </main>`;
}

function renderPersonaSwitcher() {
  const user = currentUser();
  const all = [
    { id: 'usr_founder', label: '👑 Polin (Founder & CEO)' },
    { id: 'usr_rayat', label: '⚡ Rayat (CTO & Co-founder)' },
    { id: 'usr_muneem', label: '🛡️ Priyo (COO Delivery)' },
    { id: 'usr_jarif', label: '🎨 Jim (Creative Production)' },
    { id: 'usr_shawal', label: '🚀 Shawal (Branding & Design)' },
    { id: 'usr_naimur', label: '📋 Naimur (HR & Ops)' },
    { id: 'usr_shams', label: '🔍 Shams (Pinterest Research)' },
    { id: 'usr_marsia', label: '💡 Marsia (Creative Vault)' },
    { id: 'usr_mahia', label: '⭐ Mahia (Client Experience)' },
    { id: 'usr_alvee', label: '🤝 Alvee (Production Assistant)' },
  ];
  return `
    <div class="persona-switch-pill" style="display:inline-flex; align-items:center; gap:6px; background:rgba(255,255,255,0.06); border:1px solid rgba(56,189,248,0.3); border-radius:18px; padding:3px 10px;">
      <span style="font-size:11px; color:#94a3b8; font-weight:600;">👁️ Role Preview:</span>
      <select data-action="switch-persona" style="background:transparent; border:none; color:#38bdf8; font-weight:700; font-size:12px; cursor:pointer; outline:none;">
        ${all.map((p) => `<option value="${p.id}" ${String(user.id) === String(p.id) ? 'selected' : ''} style="background:#090d16; color:#f8fafc;">${p.label}</option>`).join('')}
      </select>
    </div>
  `;
}

function renderShell() {
  const route = state.route.name;
  const routeInfo = ROUTES[route] || { label: 'Not found', icon: 'alert' };
  const unread = state.data.notifications.filter((notification) => !notification.read && !notification.readAt).length;
  return `
    <div class="app-shell">
      <div class="mobile-scrim ${state.ui.sidebar ? 'is-visible' : ''}" data-action="close-sidebar"></div>
      ${renderSidebar()}
      <div class="workspace">
        <header class="topbar">
          <div class="topbar__leading">
            <button class="icon-button mobile-only" data-action="toggle-sidebar" aria-label="Open navigation">${icon('menu', 20)}</button>
            <div><span class="topbar__context">Sapphire Lead</span><h1>${esc(routeInfo.label)}</h1></div>
          </div>
          <div class="topbar__actions">
            ${renderPersonaSwitcher()}
            <div data-connection class="connection connection--${state.sse}">${state.sse === 'reconnecting' ? `${icon('wifiOff', 14)} <span>Reconnecting…</span>` : `${icon('wifi', 14)} <span>${state.sse === 'connected' ? 'Live' : 'Connecting…'}</span>`}</div>
            <button class="search-trigger" data-action="open-search" aria-label="Search Sapphire OS">${icon('search', 17)}<span>Search workspace</span><kbd>⌘ K</kbd></button>
            <button class="button button--primary button--new" data-action="new-task">${icon('plus', 17)}<span>New task</span></button>
            <button class="icon-button notification-button" data-action="open-notifications" aria-label="Notifications${unread ? `, ${unread} unread` : ''}">${icon('bell', 19)}${unread ? `<span class="notification-dot">${unread > 9 ? '9+' : unread}</span>` : ''}</button>
            ${renderProfileMenuTrigger()}
          </div>
        </header>
        ${state.pageError ? `<div class="connection-banner">${icon('alert', 16)}<span>${esc(errorMessage(state.pageError))}</span><button data-action="retry-workspace">Retry</button></div>` : ''}
        <main class="page" id="main-content" tabindex="-1">${renderRoute()}</main>
      </div>
      ${renderMobileNav()}
      ${renderOverlays()}
      ${renderToasts()}
    </div>`;
}

function renderSidebar() {
  const user = currentUser();
  const isExec = isExecutiveLeadership(user);
  const isOps = isOperationsLeadership(user);

  let primary = [];
  if (isExec) {
    // Executive Suite: Polin & Rayat see the entire command cockpit
    primary = ['overview', 'leads', 'calendar', 'swarm', 'operations', 'tasks', 'people', 'departments', 'projects', 'reports'];
  } else if (isOps) {
    // Operations Suite: Priyo sees client delivery, team execution & departments
    primary = ['overview', 'calendar', 'tasks', 'people', 'departments', 'projects', 'reports'];
  } else {
    // Clean Scoped Team Suite: Jim, Shawal, Shams, Mahia, Marsia, Naimur, Alvee
    // ONLY see what is important for their daily execution
    primary = ['overview', 'tasks', 'calendar', 'departments'];
  }

  return `
    <aside class="sidebar ${state.ui.sidebar ? 'is-open' : ''}" aria-label="Main navigation">
      <div class="sidebar__brand">${brandLockup(false, true)}<button class="icon-button mobile-only" data-action="close-sidebar" aria-label="Close navigation">${icon('x', 19)}</button></div>
      <nav class="sidebar__nav">
        <span class="sidebar__label">${isExec ? 'Executive Suite' : isOps ? 'Operations Command' : 'Team Workspace'}</span>
        ${primary.map((route) => navItem(route)).join('')}
        ${isExec ? `
        <div style="margin: 16px 8px 8px 8px; padding-top: 12px; border-top: 1px solid rgba(255,255,255,0.08);">
          <a class="nav-item" href="/crm.html" target="_blank" style="background: linear-gradient(135deg, rgba(0,102,255,0.18), rgba(0,240,255,0.15)); border: 1px solid rgba(0,240,255,0.35); box-shadow: 0 0 16px rgba(0,102,255,0.3); text-decoration: none;">
            <span style="font-size:16px;">⚡</span>
            <span style="font-weight:700; background:linear-gradient(90deg,#ffffff,#38bdf8); -webkit-background-clip:text; -webkit-text-fill-color:transparent;">2050 Neural Matrix</span>
            <span style="font-size:9px; background:#00ff9d; color:#030712; font-weight:800; padding:2px 6px; border-radius:4px; margin-left:auto;">LIVE</span>
          </a>
        </div>` : ''}
      </nav>
      <div class="sidebar__footer">
        ${navItem('settings')}
        <div class="sidebar-profile">
          ${avatar(user, 'sm')}
          <div><strong>${esc(user.name)}</strong><span>${esc(user.role || 'Member')}</span></div>
          <button class="icon-button" data-action="logout" aria-label="Sign out">${icon('logOut', 17)}</button>
        </div>
      </div>
    </aside>`;
}

function navItem(route) {
  const item = ROUTES[route];
  const active = state.route.name === route;
  const blockedCount = route === 'tasks'
    ? state.data.tasks.filter((task) => normalizeStatus(task.status) === 'blocked' && (canManageTasks() || String(task.ownerId) === String(currentUser().id))).length
    : 0;
  return `<a class="nav-item ${active ? 'is-active' : ''}" href="#/${route}" data-route="${route}">${icon(item.icon, 19)}<span>${esc(item.label)}</span>${blockedCount ? `<small>${blockedCount}</small>` : ''}</a>`;
}

function renderProfileMenuTrigger() {
  const user = currentUser();
  return `<button class="profile-trigger" data-action="profile-settings" aria-label="Open profile settings">${avatar(user, 'xs')}<span class="presence-dot presence-dot--${normalizePresence(user.presence)}"></span></button>`;
}

function renderMobileNav() {
  const routes = ['overview', 'tasks', 'calendar', 'people'];
  return `
    <nav class="mobile-nav" aria-label="Mobile navigation">
      ${routes.slice(0, 2).map((route) => mobileNavItem(route)).join('')}
      <button class="mobile-create" data-action="new-task" aria-label="Create task">${icon('plus', 23)}</button>
      ${routes.slice(2).map((route) => mobileNavItem(route)).join('')}
    </nav>`;
}

function mobileNavItem(route) {
  const item = ROUTES[route];
  return `<a class="mobile-nav__item ${state.route.name === route ? 'is-active' : ''}" href="#/${route}">${icon(item.icon, 19)}<span>${item.label.replace('My ', '')}</span></a>`;
}

function renderRestrictedExecutiveSuite(featureName = 'Executive Suite') {
  return `
    <section class="state-page state-page--inside" style="max-width: 620px; margin: 40px auto; text-align: center; padding: 48px 24px; background: rgba(11,15,25,0.7); border: 1px solid rgba(255,255,255,0.08); border-radius: 16px; backdrop-filter: blur(16px);">
      <div class="state-illustration" style="margin-bottom: 20px;">${icon('shield', 42)}</div>
      <span class="eyebrow" style="color: #38bdf8; letter-spacing: 0.1em; text-transform: uppercase; font-weight: 700;">Confidential Command Layer</span>
      <h2 style="margin: 12px 0; font-size: 24px; font-weight: 800; color: #f8fafc;">${esc(featureName)} Restricted</h2>
      <p style="color: #94a3b8; font-size: 15px; line-height: 1.6; margin-bottom: 28px;">
        This pipeline (Outbound Leads Pipeline, 21-Agent AI Swarm War Room & Asian Factory Sourcing) is reserved exclusively for Executive Leadership (Polin & Rayat). Your mission is client delivery, high-taste creative benchmarking, and executing your daily sprint checklist.
      </p>
      <div style="display: flex; gap: 12px; justify-content: center;">
        <a class="button button--primary" href="#/tasks">${icon('tasks', 16)} <span>Open My Tasks & Sprint</span></a>
        <a class="button button--secondary" href="#/overview">Return to Home</a>
      </div>
    </section>
  `;
}

function renderRoute() {
  const isExec = isExecutiveLeadership();
  const isOps = isOperationsLeadership();

  if (['leads', 'swarm', 'operations'].includes(state.route.name) && !isExec) {
    return renderRestrictedExecutiveSuite(state.route.name === 'swarm' ? 'AI Swarm War Room' : state.route.name === 'leads' ? 'Leads Intelligence' : 'Command Center');
  }

  if (['people', 'projects', 'reports'].includes(state.route.name) && !isExec && !isOps) {
    return renderRestrictedExecutiveSuite('Agency Operations & Reports');
  }

  switch (state.route.name) {
    case 'overview': return renderOverview();
    case 'leads': return renderLeads();
    case 'calendar': return renderContentCalendarPage();
    case 'swarm': return renderSwarm();
    case 'tasks': return renderTasks();
    case 'people': return renderPeople();
    case 'departments': return renderDepartments();
    case 'projects': return renderProjects();
    case 'operations': return renderOperations();
    case 'reports': return renderReports();
    case 'settings': return renderSettings();
    default: return renderNotFound();
  }
}

function renderNotFound() {
  return `<section class="state-page state-page--inside"><div class="state-illustration">${icon('search', 32)}</div><span class="eyebrow">404</span><h2>That page isn’t here</h2><p>The link may be outdated, or the page may have moved.</p><a class="button button--primary" href="#/overview">Return to overview</a></section>`;
}

function renderLeads() {
  const d = state.leadsData;
  if (!d) {
    ensureLeads();
    return `<section class="leads-radar-page"><div class="panel"><span class="spinner"></span><p style="margin-top:12px;color:#94a3b8">Scanning 192 Verified Founder Leads & Pipeline Telemetry…</p></div></section>`;
  }

  const leads = d.leads || [];
  const total = d.total || leads.length;
  const industries = d.industries || [];
  const analytics = d.analytics || {};
  const activeNiche = state.filters.leadsNiche || 'all';
  const activeStage = state.filters.leadsStage || 'all';
  const query = (state.filters.leadsQuery || '').toLowerCase();
  const selectedLead = leads.find((l) => l.id === state.filters.selectedLeadId);

  const filtered = leads.filter((l) => {
    if (activeNiche !== 'all' && !l.niche.toLowerCase().includes(activeNiche.toLowerCase())) return false;
    if (activeStage !== 'all' && l.stage !== activeStage) return false;
    if (query && !l.brand.toLowerCase().includes(query) && !l.contact_name.toLowerCase().includes(query) && !l.niche.toLowerCase().includes(query)) return false;
    return true;
  });

  return `
    <section class="leads-radar-page">
      ${pageHeader({
        eyebrow: '192 Verified Founder Leads · 0% Bounce Gating',
        title: 'Leads Intelligence & Pipeline Radar',
        description: 'Forensic lead tracking across 5 core high-margin DTC niches. Track what is working vs what is not working in real-time, double down on high-reply industries, and advance leads to $2,000–$5,000/mo retainers.',
        actions: `
          <div style="display:flex;align-items:center;gap:10px">
            <input type="search" placeholder="Search brands, founders, niches…" value="${esc(state.filters.leadsQuery || '')}" data-action="search-leads-input" style="background:rgba(255,255,255,0.06);border:1px solid rgba(255,255,255,0.15);padding:8px 14px;border-radius:10px;color:#fff;font-size:13px;width:260px">
          </div>
        `,
      })}

      <!-- WHAT IS WORKING VS WHAT IS NOT WORKING ANALYTICS BANNER -->
      <div class="analytics-intel-deck">
        <div class="intel-box intel-box--working">
          <div class="intel-box-title">
            <span>🚀</span>
            <span>WHAT IS WORKING (DOUBLE DOWN)</span>
          </div>
          <div class="intel-item">
            <span>🔥</span>
            <div><strong>Top Performing Niche:</strong> ${esc(analytics.topPerformingNiche || 'Pet Nutrition & Dog Supplements (38% reply rate)')}</div>
          </div>
          <div class="intel-item">
            <span>🎯</span>
            <div><strong>Winning Hook Angle:</strong> ${esc(analytics.topAngle || 'Mobile checkout drop-off + Guangdong packaging margin recapture')}</div>
          </div>
          <div class="intel-item">
            <span>💡</span>
            <div><strong>Executive Strategy:</strong> ${esc(analytics.recommendation || 'Increase Pet Nutrition and Anti-Aging outbound volume by 50% this week.')}</div>
          </div>
        </div>

        <div class="intel-box intel-box--not-working">
          <div class="intel-box-title">
            <span>⚠️</span>
            <span>WHAT IS NOT WORKING (STOP WASTING TIME)</span>
          </div>
          <div class="intel-item">
            <span>🛑</span>
            <div><strong>Weakest Conversion Niche:</strong> General wellness blogs with no proprietary physical packaging (8% reply rate).</div>
          </div>
          <div class="intel-item">
            <span>📉</span>
            <div><strong>Losing Angle:</strong> Generic marketing pitch without mentioning specific FOB pricing or fax order leaks.</div>
          </div>
          <div class="intel-item">
            <span>⚙️</span>
            <div><strong>Correction:</strong> Purge catch-all domains and only contact founders with verifiable physical manufacturing COGS.</div>
          </div>
        </div>
      </div>

      <!-- INDUSTRY NICHE SELECTOR PILLS -->
      <div style="display:flex;flex-direction:column;gap:10px">
        <div class="niche-pills-wrap">
          <button class="niche-pill ${activeNiche === 'all' ? 'is-active' : ''}" data-action="filter-leads-niche" data-niche="all">
            🌐 All Industries (${total})
          </button>
          <button class="niche-pill ${activeNiche === 'Pet' ? 'is-active' : ''}" data-action="filter-leads-niche" data-niche="Pet">
            🐶 Pet Nutrition & Canine Care (48) <small style="color:#10b981">38% Reply</small>
          </button>
          <button class="niche-pill ${activeNiche === 'joint' || activeNiche === 'aging' ? 'is-active' : ''}" data-action="filter-leads-niche" data-niche="joint">
            ⚡ Anti-Aging & Joint Care (45) <small style="color:#00f2fe">32% Reply</small>
          </button>
          <button class="niche-pill ${activeNiche === 'probiotic' || activeNiche === 'digestive' ? 'is-active' : ''}" data-action="filter-leads-niche" data-niche="probiotic">
            💊 Gut Health & Probiotics (39) <small style="color:#a78bfa">27% Reply</small>
          </button>
          <button class="niche-pill ${activeNiche === 'herbal' || activeNiche === 'botanicals' ? 'is-active' : ''}" data-action="filter-leads-niche" data-niche="herbal">
            🌿 Herbal Remedies & Extracts (35) <small style="color:#f59e0b">22% Reply</small>
          </button>
          <button class="niche-pill ${activeNiche === 'pain' || activeNiche === 'recovery' ? 'is-active' : ''}" data-action="filter-leads-niche" data-niche="pain">
            🩺 Neuropathy & Pain Recovery (25) <small style="color:#38bdf8">29% Reply</small>
          </button>
        </div>

        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="tab ${activeStage === 'all' ? 'is-active' : ''}" data-action="filter-leads-stage" data-stage="all">All Stages (${filtered.length})</button>
          <button class="tab ${activeStage === 'Verified' ? 'is-active' : ''}" data-action="filter-leads-stage" data-stage="Verified">Verified Ready</button>
          <button class="tab ${activeStage === 'Sequence 1' ? 'is-active' : ''}" data-action="filter-leads-stage" data-stage="Sequence 1">In Sequence</button>
          <button class="tab ${activeStage === 'Replied' ? 'is-active' : ''}" data-action="filter-leads-stage" data-stage="Replied">Replied</button>
          <button class="tab ${activeStage === 'Booked' ? 'is-active' : ''}" data-action="filter-leads-stage" data-stage="Booked">Call Booked</button>
        </div>
      </div>

      <!-- LEADS TABLE -->
      <div class="leads-table-wrap">
        <table class="leads-table">
          <thead>
            <tr>
              <th>Brand & Domain</th>
              <th>Industry / Niche</th>
              <th>Contact Person</th>
              <th>Email</th>
              <th>Diagnosed Profit Leak</th>
              <th>Sourcing Material</th>
              <th>Stage</th>
              <th>Actions</th>
            </tr>
          </thead>
          <tbody>
            ${filtered.slice(0, 50).map((l) => `
              <tr>
                <td class="lead-brand-cell">
                  <strong>${esc(l.brand)}</strong>
                  <a href="https://${esc(l.website)}" target="_blank" rel="noopener">${esc(l.website)}</a>
                </td>
                <td><span class="lead-niche-tag">${esc(l.niche)}</span></td>
                <td>
                  <strong style="color:#fff">${esc(l.contact_name)}</strong>
                  <div style="font-size:11px;color:#64748b">${esc(l.contact_title)}</div>
                </td>
                <td><code style="color:#38bdf8;font-size:12px">${esc(l.email)}</code></td>
                <td style="max-width:220px;font-size:12px;color:#94a3b8">${esc((l.pain_diagnosed || '').slice(0, 90))}…</td>
                <td style="max-width:180px;font-size:12px;color:#cbd5e1">${esc((l.sourcing_material || '').slice(0, 60))}</td>
                <td>
                  <span class="status-pill status-pill--${l.stage === 'Booked' ? 'completed' : l.stage === 'Replied' ? 'review' : 'progress'}">
                    ${esc(l.stage)}
                  </span>
                </td>
                <td>
                  <div style="display:flex;gap:6px">
                    <button class="op-btn" style="padding:4px 8px;font-size:11px" data-action="inspect-lead" data-lead-id="${esc(l.id)}">
                      Dossier
                    </button>
                    <button class="button button--ghost button--small" style="padding:4px 8px;font-size:11px" data-action="advance-lead-stage" data-lead-id="${esc(l.id)}">
                      Advance →
                    </button>
                  </div>
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
        ${filtered.length > 50 ? `<div style="padding:12px 16px;font-size:12px;color:#64748b;text-align:center">Showing top 50 of ${filtered.length} matching leads</div>` : ''}
      </div>

      <!-- LEAD DOSSIER MODAL -->
      ${selectedLead ? `
        <div class="overlay-backdrop" data-action="close-lead-dossier">
          <div class="overlay-panel" data-overlay-panel style="max-width:620px;background:rgba(8,16,32,0.95);backdrop-filter:blur(32px);border:1px solid rgba(0,242,254,0.3);box-shadow:0 25px 70px rgba(0,0,0,0.8)">
            <div class="panel__header" style="border-bottom:1px solid rgba(255,255,255,0.08);padding-bottom:14px">
              <div>
                <span class="eyebrow eyebrow--brand"><span class="tactical-radar"></span> LEAD INTEL DOSSIER</span>
                <h2 style="font-size:22px;margin:4px 0;color:#fff">${esc(selectedLead.brand)}</h2>
                <div style="font-size:12px;color:#94a3b8">${esc(selectedLead.contact_name)} (${esc(selectedLead.contact_title)}) · <a href="https://${esc(selectedLead.website)}" target="_blank" style="color:#00f2fe">${esc(selectedLead.website)}</a></div>
              </div>
              <button class="icon-button" data-action="close-lead-dossier">${icon('x', 18)}</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:14px;margin:18px 0">
              <div>
                <span class="eyebrow">Diagnosed Profit Leak</span>
                <p style="font-size:13px;color:#f87171;line-height:1.5;margin:4px 0 0 0;background:rgba(239,68,68,0.08);padding:10px;border-radius:8px;border:1px solid rgba(239,68,68,0.2)">
                  ${esc(selectedLead.pain_diagnosed)}
                </p>
              </div>
              <div>
                <span class="eyebrow">Direct-Response First Line Hook</span>
                <p style="font-size:13px;color:#00f2fe;line-height:1.5;margin:4px 0 0 0;background:rgba(0,242,254,0.06);padding:10px;border-radius:8px;border:1px solid rgba(0,242,254,0.2)">
                  "${esc(selectedLead.first_line)}"
                </p>
              </div>
              <div>
                <span class="eyebrow">Actionable Free Value Idea</span>
                <p style="font-size:13px;color:#e2e8f0;line-height:1.5;margin:4px 0 0 0;background:rgba(255,255,255,0.03);padding:10px;border-radius:8px;border:1px solid rgba(255,255,255,0.08)">
                  ${esc(selectedLead.free_idea)}
                </p>
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
                <div>
                  <span class="eyebrow">Sourcing Materials Needed</span>
                  <div style="font-size:12px;color:#cbd5e1;margin-top:4px">${esc(selectedLead.sourcing_material)}</div>
                </div>
                <div>
                  <span class="eyebrow">Pipeline Stage</span>
                  <div style="font-size:12px;color:#34d399;margin-top:4px;font-weight:700">${esc(selectedLead.stage)}</div>
                </div>
              </div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;border-top:1px solid rgba(255,255,255,0.08);padding-top:14px">
              <button class="button button--secondary" data-action="close-lead-dossier">Close</button>
              <button class="button button--primary" data-action="advance-lead-stage" data-lead-id="${esc(selectedLead.id)}">Advance to Next Stage →</button>
            </div>
          </div>
        </div>
      ` : ''}
    </section>
  `;
}

function renderContentCalendarPage() {
  const d = state.contentCalendarData;
  if (!d) {
    ensureContentCalendar();
    return `<section class="calendar-schedule-page"><div class="panel"><span class="spinner"></span><p style="margin-top:12px;color:#94a3b8">Loading 30-Day LinkedIn & Instagram Content Calendars…</p></div></section>`;
  }

  const posts = d.posts || [];
  const summary = d.summary || {};
  const activeChannel = state.filters.calendarChannel || 'all';
  const filtered = activeChannel === 'all' ? posts : posts.filter((p) => p.channel === activeChannel);

  return `
    <section class="calendar-schedule-page">
      ${pageHeader({
        eyebrow: '30-Day Multi-Platform Content Publishing Pipeline',
        title: 'LinkedIn & Instagram Content Publishing Calendar',
        description: '30-Day publishing roadmap enforcing the 4 pillars (Factory Sourcing 25%, Checkout Friction 25%, Margin Math 20%, Founder Teardowns 30%). Jim & Alvee deliver 30 new videos & 30 new designs within the next 4 days.',
        actions: `
          <div style="display:flex;gap:8px">
            <button class="button ${activeChannel === 'all' ? 'button--primary' : 'button--secondary'}" data-action="filter-calendar-channel" data-channel="all">All (${(summary.linkedinCount || 0) + (summary.instagramCount || 0)})</button>
            <button class="button ${activeChannel === 'linkedin' ? 'button--primary' : 'button--secondary'}" data-action="filter-calendar-channel" data-channel="linkedin">LinkedIn (${summary.linkedinCount || 30})</button>
            <button class="button ${activeChannel === 'instagram' ? 'button--primary' : 'button--secondary'}" data-action="filter-calendar-channel" data-channel="instagram">Instagram (${summary.instagramCount || 30})</button>
          </div>
        `,
      })}

      <!-- 4-DAY SPRINT STATUS BANNER -->
      <div style="background:radial-gradient(circle at 10% 50%, rgba(236,72,153,0.15), transparent 60%), rgba(10,20,38,0.7);border:1px solid rgba(236,72,153,0.3);border-radius:16px;padding:20px;display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:16px">
        <div>
          <span class="eyebrow" style="color:#f472b6"><span class="tactical-radar" style="background:#ec4899"></span> HIGH-STAKES 4-DAY CREATIVE SPRINT</span>
          <h3 style="font-size:18px;margin:4px 0;color:#fff">Target: 30 New Videos & 30 New Graphic Designs for Sapphire Lead</h3>
          <p style="font-size:12px;color:#94a3b8;margin:0">Assigned Team: <strong>Jim (Jarif) & Alvee</strong> (Production) · <strong>Marsia & Shams</strong> (50 Researched Ideas) · <strong>Shawal</strong> (Pacing Tracker) · Reporting to <strong>Priyo & Naimur</strong>.</p>
        </div>
        <div style="display:flex;gap:12px">
          <div style="background:rgba(255,255,255,0.04);padding:8px 14px;border-radius:10px;text-align:center">
            <span style="font-size:11px;color:#64748b;display:block">DAILY PACE</span>
            <strong style="color:#00f2fe;font-size:14px">8 Assets / Day</strong>
          </div>
          <div style="background:rgba(255,255,255,0.04);padding:8px 14px;border-radius:10px;text-align:center">
            <span style="font-size:11px;color:#64748b;display:block">DEADLINE</span>
            <strong style="color:#f87171;font-size:14px">4 Days (Strict)</strong>
          </div>
        </div>
      </div>

      <!-- POSTS GRID -->
      <div class="calendar-posts-grid">
        ${filtered.map((p) => `
          <div class="calendar-post-card calendar-post-card--${p.channel === 'linkedin' ? 'li' : 'ig'}">
            <div>
              <div class="post-header">
                <span class="channel-badge channel-badge--${esc(p.channel)}">${esc(p.channel)}</span>
                <span style="font-size:12px;color:#94a3b8;font-family:monospace">📅 ${esc(p.post_date)}</span>
              </div>
              <div style="margin:8px 0">
                <span class="lead-niche-tag" style="background:rgba(0,242,254,0.1);border-color:rgba(0,242,254,0.3);color:#00f2fe;font-size:10px">${esc(p.pillar)}</span>
                <span style="font-size:11px;color:#64748b;margin-left:6px">Format: ${esc(p.format)}</span>
              </div>
              <div class="post-hook">${esc(p.hook)}</div>
            </div>

            <div class="post-copy">${esc(p.copy_preview)}</div>

            <div class="post-footer">
              <span>Creator: <strong style="color:#fff">${esc(p.assignee_name)}</strong></span>
              <span class="status-pill status-pill--${p.status === 'In Production' ? 'progress' : 'completed'}">
                ${esc(p.status)}
              </span>
            </div>
          </div>
        `).join('')}
      </div>
    </section>
  `;
}

function renderSwarm() {
  const s = state.swarm || state.data?.swarm;
  if (!s) {
    ensureSwarm();
    return `<section class="swarm-page"><div class="panel"><span class="spinner"></span><p style="margin-top:12px;color:#94a3b8">Booting AI Swarm Tactical Command Deck…</p></div></section>`;
  }

  const trinity = s.trinity || [];
  const divisions = s.divisions || [];
  const operatives = s.operatives || [];
  const activeDiv = state.filters.swarmDivision || 'all';
  const visibleOps = activeDiv === 'all' ? operatives : operatives.filter((op) => op.divisionId === activeDiv);
  const selectedOp = operatives.find((op) => op.id === state.filters.selectedOperativeId);
  const selectedBriefKey = state.filters.selectedIntelTarget;
  const selectedBrief = selectedBriefKey ? s.directIntelBriefs?.[selectedBriefKey] : null;

  return `
    <section class="swarm-war-room">
      ${pageHeader({
        eyebrow: 'Autonomous AI Swarm · 21 Operatives Synced',
        title: 'AI Swarm War Room & Command Deck',
        description: 'Supreme Command Theater for Polin (Revenue & Acquisition), Rayat (CTO & Project Head), and Priyo (COO). Live telemetry, military-grade chain of command, and automated deliverable execution.',
        actions: `
          <button class="button button--secondary" data-action="view-intel-brief" data-target="polin">👑 Polin Brief</button>
          <button class="button button--secondary" data-action="view-intel-brief" data-target="rayat">⚡ Rayat Sync</button>
          <button class="button button--secondary" data-action="view-intel-brief" data-target="priyo">🛡️ Priyo Desk</button>
        `,
      })}

      <!-- THE FOUNDING TRINITY -->
      <div class="trinity-deck">
        <div class="trinity-header">
          <div>
            <span class="eyebrow eyebrow--brand"><span class="tactical-radar"></span> THE CORE 3-PERSON EXECUTIVE TRINITY</span>
            <h2>Founding High Command · Roles & Strategic Division of Labor</h2>
          </div>
          <div style="font-size:12px;color:#94a3b8;display:flex;align-items:center;gap:8px">
            <span class="status-pill status-pill--completed">100% Alignment</span>
            <span>Target: $50,000 / mo Agency Sprint</span>
          </div>
        </div>

        <div class="trinity-grid">
          ${trinity.map((t) => `
            <div class="trinity-card trinity-card--${esc(t.id)}">
              <div class="trinity-card-top">
                <div class="trinity-avatar">${t.avatarSymbol}</div>
                <div class="trinity-meta">
                  <div class="trinity-name">
                    <span>${esc(t.name)}</span>
                    <span class="eyebrow" style="color:#00f2fe;font-size:10px">${esc(t.callsign)}</span>
                  </div>
                  <div class="trinity-title">${esc(t.title)}</div>
                </div>
              </div>
              <div class="trinity-focus">
                <strong style="color:#fff;display:block;margin-bottom:3px">Core Command Remit:</strong>
                ${esc(t.focus)}
              </div>
              <div>
                <div style="font-size:11px;color:#94a3b8;margin-bottom:6px;font-weight:600">Key Sprints & Deliverables:</div>
                <div class="trinity-tags">
                  ${t.deliverables.map((d) => `<span class="trinity-tag">${esc(d)}</span>`).join('')}
                </div>
              </div>
              <div style="display:flex;justify-content:space-between;align-items:center;padding-top:10px;border-top:1px solid rgba(255,255,255,0.06);font-size:11px">
                <span style="color:#38bdf8">Node: ${esc(t.node)}</span>
                <span class="status-pill status-pill--completed">${esc(t.status)}</span>
              </div>
            </div>
          `).join('')}
        </div>
      </div>

      <!-- DIVISION FILTER TABS -->
      <div class="swarm-nav-wrap">
        <div class="swarm-divisions-tabs">
          <button class="swarm-div-btn ${activeDiv === 'all' ? 'is-active' : ''}" data-action="swarm-filter-division" data-division="all">
            🔥 All Operatives (${operatives.length})
          </button>
          ${divisions.map((d) => `
            <button class="swarm-div-btn ${activeDiv === d.id ? 'is-active' : ''}" data-action="swarm-filter-division" data-division="${esc(d.id)}">
              ${esc(d.badge)} (${d.agentIds.length})
            </button>
          `).join('')}
        </div>
        <div style="font-size:12px;color:#94a3b8;display:flex;align-items:center;gap:10px">
          <span>Chain of Command: <strong style="color:#00f2fe">Direct Department Rollup</strong></span>
        </div>
      </div>

      <!-- 21 AI OPERATIVES HOLOGRAPHIC GRID -->
      <div class="operatives-grid">
        ${visibleOps.map((op) => `
          <div class="operative-card" style="border-top: 2px solid ${op.divisionId === 'div_revenue' ? '#00f2fe' : op.divisionId === 'div_delivery' ? '#6366f1' : op.divisionId === 'div_sourcing' ? '#10b981' : op.divisionId === 'div_media' ? '#ec4899' : '#f59e0b'}">
            <div>
              <div class="op-header">
                <div class="op-codename-wrap">
                  <div class="op-real-name">${esc(op.openbotName)}</div>
                  <div class="op-codename">${esc(op.callsign)}</div>
                </div>
                <div style="display:flex;align-items:center;gap:6px">
                  <span class="tactical-radar"></span>
                  <span class="status-pill status-pill--completed">${esc(op.status)}</span>
                </div>
              </div>
              <div class="op-role">${esc(op.role)}</div>
            </div>

            <div class="op-chain">
              <span>⚔️</span>
              <span><strong>Chain of Command:</strong> ${esc(op.chainOfCommand)}</span>
            </div>

            <div class="op-telemetry">
              <strong style="color:#fff;display:block;margin-bottom:2px">⚡ Live Mission Telemetry:</strong>
              ${esc(op.telemetry)}
            </div>

            <div>
              <div style="font-size:11px;color:#64748b;margin-bottom:4px;font-weight:600">WEAPONS-GRADE MECHANISM:</div>
              <p style="font-size:12px;color:#cbd5e1;line-height:1.4;margin:0">${esc(op.weaponsGradeSpec)}</p>
            </div>

            <div class="op-footer">
              <div style="display:flex;align-items:center;gap:8px">
                <span class="trinity-tag" style="color:#00f2fe;border-color:rgba(0,242,254,0.3)">${esc(op.cadence)}</span>
                <span style="color:#64748b">Eff: ${esc(op.metrics?.efficiency || '98%')}</span>
              </div>
              <button class="op-btn" data-action="inspect-operative" data-operative-id="${esc(op.id)}">
                Inspect Dossier →
              </button>
            </div>
          </div>
        `).join('')}
      </div>

      <!-- OPERATIVE DOSSIER MODAL -->
      ${selectedOp ? `
        <div class="overlay-backdrop" data-action="close-operative-dossier">
          <div class="overlay-panel" data-overlay-panel style="max-width:640px;background:rgba(8,16,32,0.95);backdrop-filter:blur(32px);border:1px solid rgba(0,242,254,0.3);box-shadow:0 25px 70px rgba(0,0,0,0.8)">
            <div class="panel__header" style="border-bottom:1px solid rgba(255,255,255,0.08);padding-bottom:14px">
              <div>
                <span class="eyebrow eyebrow--brand"><span class="tactical-radar"></span> CLASSIFIED OPERATIVE DOSSIER</span>
                <h2 style="font-size:24px;font-family:'JetBrains Mono',monospace;margin:4px 0;color:#00f2fe">${esc(selectedOp.callsign)}</h2>
                <div style="font-size:12px;color:#94a3b8">Engine: ${esc(selectedOp.openbotName)} · ID: ${esc(selectedOp.id)}</div>
              </div>
              <button class="icon-button" data-action="close-operative-dossier">${icon('x', 18)}</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:16px;margin:20px 0">
              <div>
                <span class="eyebrow">Assigned Tactical Role</span>
                <p style="font-size:14px;color:#fff;font-weight:600;margin:4px 0">${esc(selectedOp.role)}</p>
              </div>
              <div class="op-chain" style="font-size:13px;padding:10px 14px">
                <span>🏛️</span>
                <span><strong>Direct Chain of Command:</strong> ${esc(selectedOp.chainOfCommand)}</span>
              </div>
              <div style="background:rgba(0,242,254,0.05);border:1px solid rgba(0,242,254,0.2);padding:14px;border-radius:12px">
                <span class="eyebrow" style="color:#00f2fe">Active Mission Telemetry</span>
                <p style="font-size:13px;color:#e2e8f0;line-height:1.5;margin:6px 0 0 0">${esc(selectedOp.telemetry)}</p>
              </div>
              <div>
                <span class="eyebrow">Weapons-Grade Capability Spec</span>
                <p style="font-size:13px;color:#94a3b8;line-height:1.5;margin:4px 0 0 0">${esc(selectedOp.weaponsGradeSpec)}</p>
              </div>
              <div>
                <span class="eyebrow">Operational Philosophy & Logic</span>
                <p style="font-size:13px;color:#a78bfa;font-family:monospace;background:rgba(0,0,0,0.3);padding:10px;border-radius:8px;border:1px solid rgba(255,255,255,0.05);margin:4px 0 0 0">
                  ${esc(selectedOp.systemPromptPhilosophy)}
                </p>
              </div>
              <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:10px">
                <div style="background:rgba(255,255,255,0.03);padding:10px;border-radius:8px;text-align:center">
                  <span style="font-size:11px;color:#64748b;display:block">EXECUTION CADENCE</span>
                  <strong style="color:#00f2fe;font-size:13px">${esc(selectedOp.cadence)}</strong>
                </div>
                <div style="background:rgba(255,255,255,0.03);padding:10px;border-radius:8px;text-align:center">
                  <span style="font-size:11px;color:#64748b;display:block">EFFICIENCY RATING</span>
                  <strong style="color:#10b981;font-size:13px">${esc(selectedOp.metrics?.efficiency || '99%')}</strong>
                </div>
                <div style="background:rgba(255,255,255,0.03);padding:10px;border-radius:8px;text-align:center">
                  <span style="font-size:11px;color:#64748b;display:block">SYSTEM UPTIME</span>
                  <strong style="color:#fff;font-size:13px">${esc(selectedOp.metrics?.uptime || '100%')}</strong>
                </div>
              </div>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:10px;border-top:1px solid rgba(255,255,255,0.08);padding-top:14px">
              <button class="button button--secondary" data-action="close-operative-dossier">Close Dossier</button>
            </div>
          </div>
        </div>
      ` : ''}

      <!-- DIRECT INTEL BRIEF MODAL -->
      ${selectedBrief ? `
        <div class="overlay-backdrop" data-action="close-intel-brief">
          <div class="overlay-panel" data-overlay-panel style="max-width:600px;background:rgba(8,16,32,0.95);backdrop-filter:blur(32px);border:1px solid rgba(36,216,255,0.3);box-shadow:0 25px 70px rgba(0,0,0,0.8)">
            <div class="panel__header" style="border-bottom:1px solid rgba(255,255,255,0.08);padding-bottom:14px">
              <div>
                <span class="eyebrow eyebrow--brand"><span class="tactical-radar"></span> EXECUTIVE INTELLIGENCE BRIEF</span>
                <h2 style="font-size:22px;margin:4px 0;color:#fff">${esc(selectedBrief.title)}</h2>
                <div style="font-size:12px;color:#94a3b8">Prepared by: <strong style="color:#00f2fe">${esc(selectedBrief.author)}</strong> for ${esc(selectedBrief.target)}</div>
              </div>
              <button class="icon-button" data-action="close-intel-brief">${icon('x', 18)}</button>
            </div>
            <div style="margin:20px 0">
              <div style="display:flex;flex-direction:column;gap:12px">
                ${selectedBrief.bullets.map((b) => `
                  <div style="display:flex;align-items:flex-start;gap:12px;background:rgba(255,255,255,0.03);padding:12px;border-radius:10px;border:1px solid rgba(255,255,255,0.06)">
                    <span style="color:#00f2fe;font-size:16px;margin-top:2px">⚡</span>
                    <p style="font-size:13px;color:#e2e8f0;line-height:1.5;margin:0">${esc(b)}</p>
                  </div>
                `).join('')}
              </div>
            </div>
            <div style="display:flex;justify-content:flex-end;gap:10px;border-top:1px solid rgba(255,255,255,0.08);padding-top:14px">
              <button class="button button--primary" data-action="close-intel-brief">Acknowledged & Dismiss</button>
            </div>
          </div>
        </div>
      ` : ''}
    </section>
  `;
}

function renderOperations() {
  if (!state.operations) return `<section>${pageHeader({eyebrow:'AI-powered operations',title:'Operations Command Center',description:'Loading clients, attendance, meetings, KPIs, and company knowledge…'})}<div class="panel"><span class="spinner"></span></div></section>`;
  const o=state.operations; const m=o.metrics; const tab=state.filters.operationsTab;
  const tabs=[['clients','Clients'],['attendance','Attendance'],['meetings','Meeting intelligence'],['kpis','KPIs'],['knowledge','Knowledge base']];
  return `<section class="operations-page">
    ${pageHeader({eyebrow:'Founder five-minute view',title:'Operations Command Center',description:'One source of truth for client health, team accountability, meetings, performance, and decisions.'})}
    <div class="metric-grid metric-grid--five">
      ${metricCard({label:'Monthly revenue',value:`$${Number(m.monthlyRevenue).toLocaleString()}`,note:'Active retainers',iconName:'growth'})}
      ${metricCard({label:'Active clients',value:m.activeClients,note:`${m.atRiskClients} need attention`,iconName:'people',tone:m.atRiskClients?'amber':'green'})}
      ${metricCard({label:'Attendance',value:`${m.attendanceRate}%`,note:'This month',iconName:'check',tone:m.attendanceRate<95?'amber':'green'})}
      ${metricCard({label:'Meeting records',value:m.meetingsDocumented,note:'This month',iconName:'calendar'})}
      ${metricCard({label:'Knowledge items',value:m.knowledgeCount,note:'Searchable source of truth',iconName:'reports'})}
    </div>
    <div class="tabs" role="tablist">${tabs.map(([id,label])=>`<button class="tab ${tab===id?'is-active':''}" data-action="operations-tab" data-tab="${id}">${esc(label)}</button>`).join('')}</div>
    ${renderOperationsPanel(tab,o)}
  </section>`;
}

function renderOperationsPanel(tab,o) {
  if (tab==='clients') return `<div class="content-grid"><div class="panel"><div class="panel__header"><div><span class="eyebrow">Portfolio</span><h3>Client health</h3></div></div><div class="ops-list">${o.clients.map(c=>`<article class="ops-row"><div><strong>${esc(c.name)}</strong><span>${esc(c.ownerName||'Unassigned')} · ${esc(c.nextMilestone||'No milestone')}</span></div><div><span class="status-pill status-pill--${c.health<70?'blocked':'completed'}">${c.health}% health</span><strong>$${Number(c.monthlyRevenue).toLocaleString()}</strong></div></article>`).join('')}</div></div>${operationsForm('clients')}</div>`;
  if (tab==='attendance') return `<div class="content-grid"><div class="panel"><div class="panel__header"><div><span class="eyebrow">People operations</span><h3>Attendance register</h3></div></div><div class="ops-list">${o.attendance.map(a=>`<article class="ops-row"><div><strong>${esc(a.userName)}</strong><span>${formatDate(a.attendanceDate)} · ${esc(a.eventTitle||'Company meeting')}</span></div><span class="status-pill status-pill--${a.status==='Absent'?'blocked':a.status==='Late'?'review':'completed'}">${esc(a.status)}${a.minutesLate?` · ${a.minutesLate}m`:''}</span></article>`).join('')}</div></div>${operationsForm('attendance')}</div>`;
  if (tab==='meetings') return `<div class="content-grid"><div class="panel"><div class="panel__header"><div><span class="eyebrow">Fathom → Sapphire OS</span><h3>Meeting intelligence</h3></div></div>${o.meetings.map(x=>`<article class="knowledge-card"><div class="card-topline"><span class="eyebrow">${esc(x.source)} · ${formatDate(x.meetingDate)}</span></div><h3>${esc(x.title)}</h3><p>${esc(x.summary||'No summary yet.')}</p>${x.decisions?`<p><strong>Decisions:</strong> ${esc(x.decisions)}</p>`:''}${x.actionItems?`<p><strong>Actions:</strong> ${esc(x.actionItems)}</p>`:''}</article>`).join('')}</div>${operationsForm('meetings')}</div>`;
  if (tab==='kpis') return `<div class="content-grid"><div class="panel"><div class="panel__header"><div><span class="eyebrow">Accountability</span><h3>Company scorecard</h3></div></div><div class="ops-list">${o.kpis.map(k=>{const pct=k.target?Math.round(k.actual/k.target*100):0;return `<article class="ops-kpi"><div class="progress-label"><span><strong>${esc(k.metric)}</strong><small>${esc(k.category)} · ${esc(k.ownerName||'Unassigned')}</small></span><strong>${k.unit==='currency'?'$':''}${Number(k.actual).toLocaleString()} / ${Number(k.target).toLocaleString()}${k.unit==='percent'?'%':''}</strong></div><div class="progress-track"><span style="width:${Math.min(100,pct)}%"></span></div></article>`}).join('')}</div></div>${operationsForm('kpis')}</div>`;
  return `<div class="content-grid"><div class="panel"><div class="panel__header"><div><span class="eyebrow">Never answer twice</span><h3>SOPs, policies, and decisions</h3></div></div>${o.knowledge.map(k=>`<article class="knowledge-card"><div class="card-topline"><span class="eyebrow">${esc(k.itemType)} · ${esc(k.status)}</span><small>${esc(k.departmentName||'Company')}</small></div><h3>${esc(k.title)}</h3><p>${esc(k.content)}</p><small>Owner: ${esc(k.ownerName||'Unassigned')} · Review ${k.reviewDate?formatDate(k.reviewDate):'not scheduled'}</small></article>`).join('')}</div>${operationsForm('knowledge')}</div>`;
}

function operationsForm(resource) {
  const users=state.data.users.map(u=>`<option value="${esc(u.id)}">${esc(u.name)}</option>`).join('');
  const head=`<form id="operations-form" data-resource="${resource}" class="panel stack-form"><div><span class="eyebrow">Quick capture</span><h3>Add ${resource==='kpis'?'KPI':resource.slice(0,-1)}</h3></div>`;
  const submit=`<button class="button button--primary" type="submit">${icon('plus',16)} Save to command center</button></form>`;
  if(resource==='clients') return `${head}<label class="field"><span>Client name</span><input name="name" required></label><label class="field"><span>Owner</span><select name="ownerId">${users}</select></label><div class="form-grid"><label class="field"><span>Status</span><select name="status"><option>Onboarding</option><option>Active</option><option>At Risk</option><option>Lead</option></select></label><label class="field"><span>Health (0–100)</span><input name="health" type="number" min="0" max="100" value="80"></label></div><label class="field"><span>Monthly revenue</span><input name="monthlyRevenue" type="number" min="0"></label><label class="field"><span>Next milestone</span><input name="nextMilestone"></label>${submit}`;
  if(resource==='attendance') return `${head}<label class="field"><span>Employee</span><select name="userId">${users}</select></label><div class="form-grid"><label class="field"><span>Date</span><input name="attendanceDate" type="date" value="${isoDate()}" required></label><label class="field"><span>Status</span><select name="status"><option>Present</option><option>Late</option><option>Absent</option><option>Excused</option></select></label></div><label class="field"><span>Minutes late</span><input name="minutesLate" type="number" min="0" value="0"></label><label class="field"><span>Reason</span><input name="reason"></label>${submit}`;
  if(resource==='meetings') return `${head}<label class="field"><span>Meeting title</span><input name="title" required></label><div class="form-grid"><label class="field"><span>Date</span><input name="meetingDate" type="date" value="${isoDate()}" required></label><label class="field"><span>Source</span><select name="source"><option>Fathom</option><option>Manual</option><option>Google Meet</option></select></label></div><label class="field"><span>Executive summary</span><textarea name="summary" rows="3"></textarea></label><label class="field"><span>Decisions</span><textarea name="decisions" rows="2"></textarea></label><label class="field"><span>Action items (owner: action)</span><textarea name="actionItems" rows="3"></textarea></label><label class="field"><span>Risks</span><textarea name="risks" rows="2"></textarea></label>${submit}`;
  if(resource==='kpis') return `${head}<label class="field"><span>Metric</span><input name="metric" required></label><label class="field"><span>Category</span><input name="category" required placeholder="Sales, Delivery, People…"></label><label class="field"><span>Owner</span><select name="ownerId">${users}</select></label><div class="form-grid"><label class="field"><span>Target</span><input name="target" type="number" step="any"></label><label class="field"><span>Actual</span><input name="actual" type="number" step="any"></label></div><label class="field"><span>Unit</span><select name="unit"><option value="number">Number</option><option value="percent">Percent</option><option value="currency">Currency</option></select></label>${submit}`;
  return `${head}<label class="field"><span>Type</span><select name="itemType"><option>SOP</option><option>Policy</option><option>Decision</option><option>Template</option><option>Process</option></select></label><label class="field"><span>Title</span><input name="title" required></label><label class="field"><span>Status</span><select name="status"><option>Draft</option><option>Active</option><option>Needs Review</option></select></label><label class="field"><span>Instructions / decision</span><textarea name="content" rows="7"></textarea></label><label class="field"><span>Review date</span><input name="reviewDate" type="date"></label><label class="field"><span>Tags</span><input name="tags" placeholder="operations, client, daily"></label>${submit}`;
}

function inlineAlert(message, type = 'info') {
  return `<div class="inline-alert inline-alert--${type}" role="alert">${icon(type === 'error' ? 'alert' : 'activity', 17)}<span>${esc(message)}</span></div>`;
}

function avatar(user = {}, size = 'md') {
  const label = user.name || user.email || 'Team member';
  if (user.avatar) return `<span class="avatar avatar--${size}"><img src="${esc(user.avatar)}" alt="${esc(label)}" /></span>`;
  return `<span class="avatar avatar--${size}" aria-label="${esc(label)}">${esc(initials(label))}</span>`;
}

function allUsers() {
  const users = [...(state.data?.users || [])];
  if (currentUser().id && !users.some((user) => String(user.id) === String(currentUser().id))) users.unshift(currentUser());
  return users;
}

function pageHeader({ eyebrow = '', title, description = '', actions = '' }) {
  return `
    <header class="page-header">
      <div>${eyebrow ? `<span class="eyebrow">${esc(eyebrow)}</span>` : ''}<h2>${esc(title)}</h2>${description ? `<p>${esc(description)}</p>` : ''}</div>
      ${actions ? `<div class="page-header__actions">${actions}</div>` : ''}
    </header>`;
}

function statusPill(status, label = '') {
  const normalized = normalizeStatus(status);
  const iconName = normalized === 'completed' ? 'check' : normalized === 'blocked' ? 'blocked' : normalized === 'in_progress' ? 'play' : normalized === 'review' ? 'eye' : 'clock';
  return `<span class="status-pill status-pill--${normalized}">${icon(iconName, 13)}${esc(label || statusLabel(normalized))}</span>`;
}

function priorityPill(priority = 'medium') {
  const value = String(priority).toLowerCase();
  return `<span class="priority priority--${esc(value)}"><i></i>${esc(value[0]?.toUpperCase() + value.slice(1))}</span>`;
}

function presencePill(presence = 'offline') {
  const normalized = normalizePresence(presence);
  return `<span class="presence-pill"><i class="presence-dot presence-dot--${normalized}"></i>${esc(presenceLabel(normalized))}</span>`;
}

function progressBar(value, label = '') {
  const safe = clamp(value);
  return `<div class="progress-wrap">${label ? `<div class="progress-label"><span>${esc(label)}</span><strong>${safe}%</strong></div>` : ''}<div class="progress-track"><span style="width:${safe}%"></span></div></div>`;
}

function emptyState({ iconName = 'tasks', title, copy, action = '' }) {
  return `<div class="empty-state"><span class="empty-state__icon">${icon(iconName, 24)}</span><h3>${esc(title)}</h3><p>${esc(copy)}</p>${action}</div>`;
}

function metricCard({ label, value, note = '', iconName = 'activity', tone = 'blue', route = '' }) {
  const tag = route ? 'a' : 'article';
  return `<${tag} class="metric-card metric-card--${tone}" ${route ? `href="${esc(route)}"` : ''}><div class="metric-card__top"><span>${esc(label)}</span><i>${icon(iconName, 18)}</i></div><strong>${esc(value)}</strong>${note ? `<small>${esc(note)}</small>` : ''}</${tag}>`;
}

function taskCounts(tasks = state.data.tasks) {
  return tasks.reduce(
    (counts, task) => {
      const status = normalizeStatus(task.status);
      counts.total += 1;
      counts[status] = (counts[status] || 0) + 1;
      if (isOverdue(task)) counts.overdue += 1;
      return counts;
    },
    { total: 0, todo: 0, in_progress: 0, review: 0, completed: 0, blocked: 0, overdue: 0 },
  );
}

function getMyTasks() {
  return state.data.tasks.filter((task) => String(task.ownerId) === String(currentUser().id));
}

function renderOverview() {
  return isExecutiveLeadership() ? renderLeaderOverview() : renderMemberOverview();
}

function renderLeaderOverview() {
  const people = allUsers();
  const tasks = state.data.tasks;
  const counts = taskCounts(tasks);
  const online = people.filter((user) => !['offline', ''].includes(normalizePresence(user.presence))).length;
  const working = people.filter((user) => normalizePresence(user.presence) === 'busy' || tasks.some((task) => String(task.ownerId) === String(user.id) && normalizeStatus(task.status) === 'in_progress')).length;
  const completedToday = tasks.filter((task) => normalizeStatus(task.status) === 'completed' && sameDay(task.completedAt || task.updatedAt)).length;
  const riskProjects = state.data.projects.filter((project) => ['at_risk', 'blocked', 'off_track'].includes(project.health) || normalizeStatus(project.status) === 'blocked');
  const blocked = tasks.filter((task) => normalizeStatus(task.status) === 'blocked');
  const urgent = [...blocked, ...tasks.filter(isOverdue)].filter((task, index, array) => array.findIndex((item) => String(item.id) === String(task.id)) === index);
  const report = [...state.data.reports].sort((a, b) => new Date(b.createdAt || b.generatedAt || 0) - new Date(a.createdAt || a.generatedAt || 0))[0];
  const completion = percentage(counts.completed, counts.total);
  return `
    ${pageHeader({
      eyebrow: formatFullDate(),
      title: greeting(currentUser().name),
      description: 'Here is the company pulse—what is moving, what needs attention, and where to focus next.',
      actions: `${canGenerateReports() ? `<button class="button button--secondary" data-action="generate-report" data-period="daily">${icon('sparkles', 17)} Daily brief</button>` : ''}<button class="button button--primary" data-action="new-task">${icon('plus', 17)} Assign work</button>`,
    })}
    <section class="founder-hud">
      <div class="hud-top">
        <div class="hud-title-wrap">
          <span class="eyebrow eyebrow--brand"><span class="pulsing-dot"></span> AUTONOMOUS AI SWARM · 21 AGENTS ACTIVE · FOUNDING TRINITY (POLIN · RAYAT · PRIYO)</span>
          <h2>Sapphire Lead $50K MRR Command Cockpit</h2>
          <div class="hud-subtitle">
            <span>Mission: Retainer Clients @ $2,000–$5,000/mo ($50K Scale Engine)</span>
            <span>·</span>
            <span>Live Operating Mode: Full Loop (Two Profit Leaks & Factory Sourcing)</span>
          </div>
        </div>
        <div class="hud-actions">
          <a class="hud-btn hud-btn--primary" href="#/swarm" style="background: linear-gradient(135deg, rgba(0,242,254,0.25), rgba(157,78,221,0.25)); border-color: rgba(0,242,254,0.4)">
            ${icon('sparkles', 15)} AI Swarm War Room (21 Operatives)
          </a>
          <a class="hud-btn" href="#/operations">
            ${icon('activity', 15)} Operations Command Center
          </a>
        </div>
      </div>

      <div class="hud-grid">
        <div class="hud-card">
          <div class="hud-card-label"><span>Monthly Recurring Revenue Goal</span><span style="color:#00f2fe">Scale Sprint</span></div>
          <div class="hud-card-value">$50,000 <small style="font-size:14px;color:#94a3b8;font-weight:400">/ mo Target</small></div>
          <div class="hud-progress-wrap"><div class="hud-progress-bar" style="width: 100%; background: linear-gradient(90deg, #10b981, #00f2fe)"></div></div>
          <div class="hud-card-sub">Goal: Retainer Partners @ $2,000–$5,000/mo</div>
        </div>

        <div class="hud-card">
          <div class="hud-card-label"><span>Outbound Pipeline Runway</span><span style="color:#10b981">100% Verified</span></div>
          <div class="hud-card-value">105 Leads <small style="font-size:14px;color:#10b981;font-weight:400">· 2.6 Days Buffer</small></div>
          <div class="hud-progress-wrap"><div class="hud-progress-bar" style="width: 87.5%; background: linear-gradient(90deg, #10b981, #00f2fe)"></div></div>
          <div class="hud-card-sub">MillionVerifier Gated · Staged Batch: SL-157 to SL-161</div>
        </div>

        <div class="hud-card">
          <div class="hud-card-label"><span>Sabri Suby Halo Strategy</span><span style="color:#f2b84b">4 Tiers</span></div>
          <div class="hud-card-value">Godfather Offer <small style="font-size:14px;color:#94a3b8;font-weight:400">Active</small></div>
          <div class="hud-progress-wrap"><div class="hud-progress-bar" style="width: 100%; background: linear-gradient(90deg, #ff007a, #9d4edd)"></div></div>
          <div class="hud-card-sub">3% Buy Now · 17% Info · 20% Problem · 60% Unaware</div>
        </div>

        <div class="hud-card">
          <div class="hud-card-label"><span>Guangdong Sourcing Wedge</span><span style="color:#00f2fe">Factory Direct</span></div>
          <div class="hud-card-value">35% - 50% <small style="font-size:14px;color:#34d399;font-weight:400">COGS Recapture</small></div>
          <div class="hud-progress-wrap"><div class="hud-progress-bar" style="width: 100%; background: linear-gradient(90deg, #168dff, #00f2fe)"></div></div>
          <div class="hud-card-sub">Sourcing savings fund the $2,000–$5,000/mo retainer</div>
        </div>
      </div>

      <div class="swarm-strip">
        <div style="font-size:12px;color:#94a3b8;display:flex;align-items:center;gap:6px">
          <span class="pulsing-dot"></span>
          <strong style="color:#fff">Autonomous AI Swarm:</strong> 21 Specialized Operatives Synced
        </div>
        <div class="swarm-pills">
          <a class="swarm-pill swarm-pill--active" href="#/swarm" style="text-decoration:none;border-color:rgba(0,242,254,0.5);color:#00f2fe;background:rgba(0,242,254,0.1)">⚡ Open AI War Room (21 Agents) →</a>
          <span class="swarm-pill swarm-pill--active">👑 Polin (Revenue)</span>
          <span class="swarm-pill swarm-pill--active">⚡ Rayat (CTO & Node B)</span>
          <span class="swarm-pill swarm-pill--active">🛡️ Priyo (COO Delivery)</span>
          <span class="swarm-pill">🎯 Ghost Protocol (40 Leads/Day)</span>
          <span class="swarm-pill">🏭 Kobalt-Prime (Guangdong Sourcing)</span>
        </div>
      </div>
    </section>
    <section class="metric-grid metric-grid--five" aria-label="Company metrics">
      ${metricCard({ label: 'Online now', value: String(online), note: `${people.length} teammates`, iconName: 'people', tone: 'blue', route: '#/people' })}
      ${metricCard({ label: 'Working', value: String(working), note: 'Active focus', iconName: 'play', tone: 'blue', route: '#/people' })}
      ${metricCard({ label: 'Blocked', value: String(counts.blocked), note: counts.blocked ? 'Needs attention' : 'Clear right now', iconName: 'blocked', tone: counts.blocked ? 'red' : 'green', route: '#/tasks?tab=blocked' })}
      ${metricCard({ label: 'Completed today', value: String(completedToday), note: `${completion}% overall completion`, iconName: 'check', tone: 'green', route: '#/tasks?tab=completed' })}
      ${metricCard({ label: 'Overdue', value: String(counts.overdue), note: riskProjects.length ? `${riskProjects.length} projects at risk` : 'No projects at risk', iconName: 'alert', tone: counts.overdue ? 'amber' : 'green', route: '#/tasks?tab=overdue' })}
    </section>
    ${renderMinimalTeamChecklist()}
    <section class="dashboard-grid dashboard-grid--primary">
      <article class="panel company-pulse">
        <div class="panel__header"><div><span class="eyebrow">Company pulse</span><h3>Work moving today</h3></div><span class="panel-stat">${completion}% complete</span></div>
        ${counts.total ? `
          <div class="pulse-total"><strong>${counts.total}</strong><span>tracked tasks</span></div>
          <div class="segmented-progress" aria-label="Task status distribution">
            ${counts.completed ? `<span class="segment segment--completed" style="width:${percentage(counts.completed, counts.total)}%" title="${counts.completed} completed"></span>` : ''}
            ${counts.in_progress ? `<span class="segment segment--progress" style="width:${percentage(counts.in_progress, counts.total)}%" title="${counts.in_progress} in progress"></span>` : ''}
            ${counts.review ? `<span class="segment segment--review" style="width:${percentage(counts.review, counts.total)}%" title="${counts.review} in review"></span>` : ''}
            ${counts.blocked ? `<span class="segment segment--blocked" style="width:${percentage(counts.blocked, counts.total)}%" title="${counts.blocked} blocked"></span>` : ''}
            ${counts.todo ? `<span class="segment segment--todo" style="width:${percentage(counts.todo, counts.total)}%" title="${counts.todo} todo"></span>` : ''}
          </div>
          <div class="legend-grid">
            ${legendItem('Completed', counts.completed, 'completed')}${legendItem('In progress', counts.in_progress, 'progress')}${legendItem('In review', counts.review, 'review')}${legendItem('Blocked', counts.blocked, 'blocked')}${legendItem('To do', counts.todo, 'todo')}
          </div>` : emptyState({ title: 'No work tracked yet', copy: 'Create the first task to start the company pulse.', action: '<button class="button button--secondary button--small" data-action="new-task">Create task</button>' })}
      </article>
      <article class="panel ai-brief">
        <div class="panel__header"><div><span class="eyebrow eyebrow--brand">${icon('sparkles', 13)} Sapphire daily brief</span><h3>${report ? esc(report.title || 'Company summary') : 'Your first summary is ready to create'}</h3></div>${report ? `<span class="live-badge">${reportSourceLabel(report)}</span>` : ''}</div>
        ${report ? renderReportPreview(report) : `<p class="panel-copy">Turn today’s completed work, blockers, and risks into a clear founder-ready update.</p>${canGenerateReports() ? `<button class="button button--primary button--small" data-action="generate-report" data-period="daily">${icon('sparkles', 16)} Generate daily brief</button>` : '<span class="subtle-note">A manager can generate the next company brief.</span>'}`}
      </article>
    </section>
    <section class="dashboard-grid dashboard-grid--secondary">
      <article class="panel urgent-panel">
        <div class="panel__header"><div><span class="eyebrow">Action center</span><h3>Blockers & overdue work</h3></div><a class="text-link" href="#/tasks?tab=blocked">View all ${icon('arrowRight', 14)}</a></div>
        ${urgent.length ? `<div class="compact-task-list">${urgent.slice(0, 6).map((task) => taskRow(task, { compact: true })).join('')}</div>` : emptyState({ iconName: 'check', title: 'The runway is clear', copy: 'No blocked or overdue tasks need attention.' })}
      </article>
      <article class="panel activity-panel">
        <div class="panel__header"><div><span class="eyebrow">Live updates</span><h3>Company activity</h3></div><span class="live-badge"><i></i> Live</span></div>
        ${renderActivityFeed(state.data.activity.slice(0, 7))}
      </article>
    </section>
    <section class="section-block">
      <div class="section-heading"><div><span class="eyebrow">Department health</span><h3>Teams at a glance</h3></div><a class="text-link" href="#/departments">All departments ${icon('arrowRight', 14)}</a></div>
      ${state.data.departments.length ? `<div class="department-strip">${state.data.departments.slice(0, 5).map(departmentHealthCard).join('')}</div>` : emptyState({ iconName: 'departments', title: 'No departments yet', copy: 'Create departments in Settings to organize people and work.' })}
    </section>`;
}

function renderMemberOverview() {
  const tasks = getMyTasks();
  const counts = taskCounts(tasks);
  const active = tasks.find((task) => task.isFocus) || tasks.find((task) => normalizeStatus(task.status) === 'in_progress');
  const today = tasks.filter((task) => sameDay(task.plannedDate || task.deadline) && !['completed', 'archived', 'cancelled'].includes(normalizeStatus(task.status)));
  const complete = tasks.filter((task) => normalizeStatus(task.status) === 'completed' && sameDay(task.completedAt || task.updatedAt));
  const blocked = tasks.filter((task) => normalizeStatus(task.status) === 'blocked');
  const tomorrow = tasks.filter((task) => {
    const date = new Date();
    date.setDate(date.getDate() + 1);
    return sameDay(task.plannedDate || task.deadline, date) && normalizeStatus(task.status) !== 'completed';
  });
  const dayProgress = percentage(complete.length, complete.length + today.length);
  return `
    ${pageHeader({ eyebrow: formatFullDate(), title: greeting(currentUser().name), description: 'Your focused execution workspace. Finish today\'s work today, raise blockers early, and log your daily report.', actions: `<label class="presence-select">${presencePill(currentUser().presence)}<select aria-label="Update presence" data-presence>${presenceOptions(currentUser().presence)}</select>${icon('chevronDown', 14)}</label>` })}

    <!-- Sapphire Core Production Mandate -->
    <div style="background: linear-gradient(135deg, rgba(14,165,233,0.12), rgba(2,6,23,0.85)); border: 1px solid rgba(56,189,248,0.25); border-radius: 14px; padding: 18px 22px; margin-bottom: 24px; box-shadow: 0 8px 24px rgba(0,0,0,0.35);">
      <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:12px;">
        <div>
          <div style="display:flex; align-items:center; gap:8px;">
            <span class="status-pill status-pill--in_progress" style="font-size:10px; font-weight:700;">PRODUCTION MANDATE</span>
            <span style="font-size:12px; color:#38bdf8; font-weight:700;">60+ Monthly Content & Flawless Client Delivery</span>
          </div>
          <p style="margin:6px 0 0 0; font-size:13px; color:#cbd5e1; max-width:760px; line-height:1.5;">
            <strong>Oil on your own machine:</strong> Founder outreach and autonomous AI agents run in the background. Your sole responsibility is 10/10 client delivery, high-taste creative benchmarking, and completing your daily sprint tasks.
          </p>
        </div>
        <div style="text-align:right;">
          <span style="display:block; font-size:10px; color:#94a3b8; text-transform:uppercase; font-weight:700; letter-spacing:0.05em;">Mandatory Daily Report</span>
          <span style="font-size:13px; font-weight:800; color:#00f0ff;">11:30 PM BST Sharp</span>
        </div>
      </div>
    </div>

    ${renderMinimalTeamChecklist()}

    <section class="focus-card ${active ? '' : 'focus-card--empty'}" style="margin-top: 24px;">
      <div class="focus-card__glow"></div>
      <div class="focus-card__content"><span class="eyebrow eyebrow--brand">${icon('activity', 13)} Current focus</span>${active ? `<button class="focus-title" data-action="open-task" data-task-id="${esc(active.id)}"><strong>${esc(active.title)}</strong>${icon('arrowUpRight', 17)}</button><div class="focus-meta">${statusPill(active.status)}${active.deadline ? `<span>${icon('calendar', 14)} ${esc(formatDate(active.deadline))}</span>` : ''}${active.estimate ? `<span>${icon('clock', 14)} ${esc(active.estimate)}</span>` : ''}</div>` : `<h3>Choose what you are working on</h3><p>Start one of today’s tasks to make your focus visible to the team.</p>`}</div>
      <div class="focus-progress"><strong>${dayProgress}%</strong><span>today complete</span></div>
    </section>
    <section class="daily-grid" aria-label="Daily work">
      ${dailyCard('Today', today, 'today', 'tasks', 'Work planned for today')}
      ${dailyCard('Completed', complete, 'completed', 'check', 'Finished today')}
      ${dailyCard('Blocked', blocked, 'blocked', 'blocked', 'Waiting for help')}
      ${dailyCard('Tomorrow', tomorrow, 'tomorrow', 'calendar', 'Next up')}
    </section>
    <section class="dashboard-grid dashboard-grid--secondary">
      <article class="panel"><div class="panel__header"><div><span class="eyebrow">Today’s plan</span><h3>Your tasks</h3></div><a class="text-link" href="#/tasks">Open task view ${icon('arrowRight', 14)}</a></div>${today.length ? `<div class="compact-task-list">${today.slice(0, 5).map((task) => taskRow(task, { compact: true })).join('')}</div>` : emptyState({ iconName: 'tasks', title: 'Clear runway', copy: 'Nothing is planned for today.', action: '<button class="button button--secondary button--small" data-action="new-task">Add a task</button>' })}</article>
      <article class="panel activity-panel"><div class="panel__header"><div><span class="eyebrow">Team pulse</span><h3>Recent activity</h3></div><span class="live-badge"><i></i> Live</span></div>${renderActivityFeed(state.data.activity.slice(0, 6))}</article>
    </section>`;
}

function renderMinimalTeamChecklist() {
  const teamTasks = state.data.tasks.filter((t) => t.ownerId !== 'usr_founder' && !['archived', 'cancelled'].includes(normalizeStatus(t.status)));
  teamTasks.sort((a, b) => {
    const aDone = normalizeStatus(a.status) === 'completed';
    const bDone = normalizeStatus(b.status) === 'completed';
    if (aDone !== bDone) return aDone ? 1 : -1;
    return (a.deadline || '9999') > (b.deadline || '9999') ? 1 : -1;
  });

  const blockedCount = teamTasks.filter((t) => normalizeStatus(t.status) === 'blocked').length;
  const completedCount = teamTasks.filter((t) => normalizeStatus(t.status) === 'completed').length;

  return `
    <section class="minimal-checklist-section">
      <div class="minimal-checklist-header">
        <div>
          <div style="display:flex; align-items:center; gap:8px;">
            <span class="presence-dot presence-dot--blocked"></span>
            <span class="eyebrow eyebrow--brand" style="margin:0;">TEAM EXECUTION SPRINT · TICK BOX TO COMPLETE</span>
          </div>
          <h3 style="margin:4px 0 0 0; font-size:17px; font-weight:700; color:#fff;">
            Team Sprint Deliverables (${blockedCount} Blocked / Not Started · ${completedCount} Completed)
          </h3>
        </div>
        <div style="display:flex; align-items:center; gap:12px;">
          <span style="font-size:11px; color:#94a3b8;">Click the square to tick & complete:</span>
          <span class="status-pill status-pill--${blockedCount > 0 ? 'blocked' : 'completed'}">${blockedCount > 0 ? `${blockedCount} Blocked` : 'All Done'}</span>
        </div>
      </div>
      <div class="minimal-checklist-list">
        ${teamTasks.map((task) => {
          const owner = userById(task.ownerId);
          const isDone = normalizeStatus(task.status) === 'completed';
          const isBlocked = normalizeStatus(task.status) === 'blocked';
          return `
            <div class="minimal-checklist-row ${isDone ? 'minimal-checklist-row--done' : ''}">
              <button 
                class="mini-tick-box ${isDone ? 'mini-tick-box--checked' : ''}" 
                data-action="task-status" 
                data-task-id="${esc(task.id)}" 
                data-status="${isDone ? 'blocked' : 'completed'}" 
                title="${isDone ? 'Click to reopen as blocked' : 'Click to tick & complete'}"
                aria-label="${isDone ? 'Reopen' : 'Complete'} ${esc(task.title)}"
              >
                ${isDone ? icon('check', 13) : ''}
              </button>
              
              <div class="minimal-row-main">
                <div style="display:flex; align-items:center; gap:10px; min-width:0;">
                  ${owner ? avatar(owner, 'xxs') : ''}
                  <span class="minimal-row-title ${isDone ? 'minimal-row-title--done' : ''}" title="${esc(task.title)}">
                    ${esc(task.title)}
                  </span>
                </div>
                
                <div class="minimal-row-meta">
                  <span style="font-size:11px; color:#94a3b8; font-weight:600;">${owner ? esc(owner.name) : 'Unassigned'}</span>
                  ${task.deadline ? `<span style="font-size:10px; color:#64748b; font-family:'JetBrains Mono',monospace;">Due ${esc(formatDate(task.deadline))}</span>` : ''}
                  <span class="badge ${isDone ? 'badge--green' : isBlocked ? 'badge--red' : 'badge--amber'}" style="font-size:10px; font-weight:700; padding:2px 7px;">
                    ${isDone ? 'Completed' : 'Blocked / Pending'}
                  </span>
                </div>
              </div>
            </div>
          `;
        }).join('')}
      </div>
    </section>
  `;
}

function greeting(name = '') {
  const hour = new Date().getHours();
  const salutation = hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  return `${salutation}${name ? `, ${name.split(' ')[0]}` : ''}`;
}

function legendItem(label, value, tone) {
  return `<div class="legend-item"><i class="legend-dot legend-dot--${tone}"></i><span>${esc(label)}</span><strong>${value || 0}</strong></div>`;
}

function renderReportPreview(report) {
  const summary = report.summary || report.content || report.overview || '';
  const generatedAt = report.generatedAt || report.createdAt;
  return `<p class="report-preview">${esc(String(summary).slice(0, 240) || 'Summary generated from current company activity.')}${String(summary).length > 240 ? '…' : ''}</p><div class="brief-footer"><span>${icon('clock', 14)} ${generatedAt ? `Generated ${relativeTime(generatedAt)}` : 'Recently generated'}</span><a href="#/reports" class="text-link">Open report ${icon('arrowRight', 14)}</a></div>`;
}

function renderActivityFeed(items) {
  if (!items.length) return emptyState({ iconName: 'activity', title: 'Quiet so far', copy: 'Company updates will appear here as work moves.' });
  return `<div class="activity-feed">${items.map(activityItem).join('')}</div>`;
}

function activityItem(activity) {
  const actor = userById(activity.userId || activity.actorId) || { name: activity.actorName || activity.actor || 'A teammate' };
  const text = activity.message || activity.description || activity.text || `${actor.name} updated company work`;
  const time = activity.createdAt || activity.timestamp;
  return `<div class="activity-item">${avatar(actor, 'xs')}<div><p>${esc(text)}</p><span>${time ? relativeTime(time) : 'Recently'}</span></div><i class="activity-item__mark"></i></div>`;
}

function departmentHealthCard(department) {
  const members = allUsers().filter((user) => String(user.departmentId) === String(department.id));
  const tasks = state.data.tasks.filter((task) => String(task.departmentId) === String(department.id));
  const counts = taskCounts(tasks);
  const completion = percentage(counts.completed, counts.total);
  return `<a class="department-health" href="#/departments/${encodeURIComponent(department.id)}"><div class="department-health__top"><span class="department-icon">${icon('departments', 18)}</span><span class="health-state ${counts.blocked ? 'health-state--risk' : ''}"><i></i>${counts.blocked ? 'Needs attention' : 'On track'}</span></div><h4>${esc(department.name)}</h4><p>${members.length} ${members.length === 1 ? 'person' : 'people'} · ${counts.blocked} blocked</p>${progressBar(completion, 'Completion')}</a>`;
}

function dailyCard(title, tasks, tab, iconName, copy) {
  const tone = tab === 'completed' ? 'green' : tab === 'blocked' ? 'red' : tab === 'tomorrow' ? 'slate' : 'blue';
  return `<a class="daily-card daily-card--${tone}" href="#/tasks?tab=${tab}"><span class="daily-card__icon">${icon(iconName, 19)}</span><div><strong>${tasks.length}</strong><h3>${esc(title)}</h3><p>${esc(copy)}</p></div>${icon('arrowUpRight', 16, 'daily-card__arrow')}</a>`;
}

function taskRow(task, { compact = false } = {}) {
  const owner = userById(task.ownerId);
  const project = projectById(task.projectId);
  const status = normalizeStatus(task.status);
  const overdue = isOverdue(task);
  return `
    <article class="task-row ${compact ? 'task-row--compact' : ''} ${overdue ? 'task-row--overdue' : ''}">
      <button class="task-check task-check--${status}" data-action="task-status" data-task-id="${esc(task.id)}" data-status="${status === 'completed' ? 'todo' : 'completed'}" aria-label="${status === 'completed' ? 'Reopen' : 'Complete'} ${esc(task.title)}">${status === 'completed' ? icon('check', 14) : ''}</button>
      <button class="task-row__main" data-action="open-task" data-task-id="${esc(task.id)}"><strong>${esc(task.title)}</strong><span>${project ? esc(project.name) : 'No project'}${task.deadline ? ` · <span class="${overdue ? 'text-danger' : ''}">${overdue ? 'Overdue ' : ''}${esc(formatDate(task.deadline))}</span>` : ''}</span></button>
      <div class="task-row__meta">${priorityPill(task.priority)}${statusPill(task.status)}${owner ? avatar(owner, 'xxs') : ''}</div>
      ${status !== 'blocked' && status !== 'completed' ? `<button class="icon-button task-row__quick" data-action="block-task" data-task-id="${esc(task.id)}" title="Block task" aria-label="Block ${esc(task.title)}">${icon('blocked', 16)}</button>` : ''}
      ${icon('chevronRight', 16, 'task-row__chevron')}
    </article>`;
}

function renderTasks() {
  const activeTab = state.route.query.tab || state.filters.taskTab;
  state.filters.taskTab = activeTab;
  const scope = canManageTasks() ? state.filters.taskScope : 'mine';
  let tasks = scope === 'all' ? [...state.data.tasks] : getMyTasks();
  const query = state.filters.taskQuery.trim().toLowerCase();
  if (query) tasks = tasks.filter((task) => `${task.title} ${task.description}`.toLowerCase().includes(query));
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tasks = tasks.filter((task) => {
    const status = normalizeStatus(task.status);
    if (activeTab === 'today') return sameDay(task.plannedDate || task.deadline) && !['completed', 'archived', 'cancelled'].includes(status);
    if (activeTab === 'completed') return status === 'completed';
    if (activeTab === 'blocked') return status === 'blocked';
    if (activeTab === 'tomorrow') return sameDay(task.plannedDate || task.deadline, tomorrow) && !['completed', 'archived', 'cancelled'].includes(status);
    if (activeTab === 'overdue') return isOverdue(task);
    return !['archived', 'cancelled'].includes(status);
  });
  tasks.sort((a, b) => taskSort(a, b));
  const base = scope === 'all' ? state.data.tasks : getMyTasks();
  const tabCounts = {
    today: base.filter((task) => sameDay(task.plannedDate || task.deadline) && !['completed', 'archived', 'cancelled'].includes(normalizeStatus(task.status))).length,
    completed: base.filter((task) => normalizeStatus(task.status) === 'completed').length,
    blocked: base.filter((task) => normalizeStatus(task.status) === 'blocked').length,
    tomorrow: base.filter((task) => sameDay(task.plannedDate || task.deadline, tomorrow) && !['completed', 'archived', 'cancelled'].includes(normalizeStatus(task.status))).length,
  };
  const completeToday = base.filter((task) => normalizeStatus(task.status) === 'completed' && sameDay(task.completedAt || task.updatedAt)).length;
  const todayTotal = tabCounts.today + completeToday;
  return `
    ${pageHeader({ eyebrow: 'Daily workspace', title: 'My Tasks', description: 'A simple rhythm for what is happening today, what is done, what is blocked, and what comes next.', actions: `<button class="button button--primary" data-action="new-task">${icon('plus', 17)} Add task</button>` })}
    <section class="task-summary">
      <div><span class="task-summary__ring" style="--progress:${percentage(completeToday, todayTotal)}"><strong>${percentage(completeToday, todayTotal)}%</strong></span><div><span class="eyebrow">Today’s progress</span><h3>${completeToday} of ${todayTotal} completed</h3><p>${tabCounts.blocked ? `${tabCounts.blocked} blocked task${tabCounts.blocked === 1 ? '' : 's'} need attention.` : 'No blockers in your way.'}</p></div></div>
      <span class="task-summary__date">${icon('calendar', 16)} ${esc(formatFullDate())}</span>
    </section>
    <section class="task-toolbar">
      <div class="daily-tabs" role="tablist" aria-label="Task view">
        ${taskTab('today', 'Today', tabCounts.today)}${taskTab('completed', 'Completed', tabCounts.completed)}${taskTab('blocked', 'Blocked', tabCounts.blocked)}${taskTab('tomorrow', 'Tomorrow', tabCounts.tomorrow)}
      </div>
      <div class="toolbar-actions">
        <label class="compact-input">${icon('search', 16)}<input id="task-query" type="search" value="${esc(state.filters.taskQuery)}" placeholder="Find a task" aria-label="Find a task" data-filter-input="taskQuery" /></label>
        ${canManageTasks() ? `<label class="select-shell"><select aria-label="Task scope" data-filter-select="taskScope"><option value="mine" ${scope === 'mine' ? 'selected' : ''}>My tasks</option><option value="all" ${scope === 'all' ? 'selected' : ''}>Company tasks</option></select>${icon('chevronDown', 14)}</label>` : ''}
      </div>
    </section>
    ${tasks.length ? `<section class="task-list" aria-label="${esc(statusLabel(activeTab))} tasks"><div class="task-list__heading"><span>${esc(taskTabTitle(activeTab))}</span><small>${tasks.length} ${tasks.length === 1 ? 'task' : 'tasks'}</small></div>${tasks.map((task) => taskRow(task)).join('')}</section>` : emptyState({
      iconName: activeTab === 'completed' ? 'check' : activeTab === 'blocked' ? 'blocked' : activeTab === 'tomorrow' ? 'calendar' : 'tasks',
      title: taskEmptyTitle(activeTab, query),
      copy: taskEmptyCopy(activeTab, query),
      action: query ? '<button class="button button--secondary button--small" data-action="clear-task-query">Clear search</button>' : '<button class="button button--secondary button--small" data-action="new-task">Add a task</button>',
    })}`;
}

function taskTab(tab, label, count) {
  const active = state.filters.taskTab === tab;
  return `<button class="daily-tab ${active ? 'is-active' : ''}" role="tab" aria-selected="${active}" data-action="task-tab" data-tab="${tab}">${esc(label)}<small>${count}</small></button>`;
}

function taskSort(a, b) {
  const priority = { urgent: 0, high: 1, medium: 2, low: 3 };
  if (isOverdue(a) !== isOverdue(b)) return isOverdue(a) ? -1 : 1;
  if (priority[a.priority] !== priority[b.priority]) return (priority[a.priority] ?? 4) - (priority[b.priority] ?? 4);
  return new Date(a.deadline || a.plannedDate || 0) - new Date(b.deadline || b.plannedDate || 0);
}

function taskTabTitle(tab) {
  return { today: 'Planned for today', completed: 'Completed work', blocked: 'Waiting for help', tomorrow: 'Planned for tomorrow', overdue: 'Overdue work', all: 'All active work' }[tab] || 'Tasks';
}

function taskEmptyTitle(tab, query) {
  if (query) return 'No matching tasks';
  return { today: 'Clear runway', completed: 'Nothing completed yet', blocked: 'No blockers', tomorrow: 'Tomorrow is open', overdue: 'Nothing overdue' }[tab] || 'No tasks yet';
}

function taskEmptyCopy(tab, query) {
  if (query) return 'Try a different search or clear the current query.';
  return { today: 'Nothing is planned for today. Add a task when you are ready.', completed: 'Finished tasks will collect here as work moves.', blocked: 'There is no blocked work in this view.', tomorrow: 'Plan the next most important thing before the day ends.', overdue: 'Everything with a deadline is currently on track.' }[tab] || 'Create the first task to begin.';
}

function renderPeople() {
  if (state.route.id) return renderPersonDetail(state.route.id);
  const query = state.filters.peopleQuery.trim().toLowerCase();
  const viewMode = state.filters.peopleView || 'funnel';
  const all = allUsers().filter((user) => user.active !== 0 && user.active !== false && user.id !== 'usr_polin');
  const people = all.filter((user) => !query || `${user.name} ${user.role} ${user.title || ''} ${departmentById(user.departmentId)?.name || ''}`.toLowerCase().includes(query));
  const online = all.filter((user) => normalizePresence(user.presence) !== 'offline').length;
  const needsHelp = all.filter((user) => normalizePresence(user.presence) === 'blocked').length;

  const viewControls = `
    <div style="display:inline-flex; background:rgba(0,0,0,0.4); padding:3px; border-radius:10px; border:1px solid rgba(255,255,255,0.08); margin-right:8px;">
      <button class="button button--small ${viewMode === 'funnel' ? 'button--primary' : 'button--ghost'}" data-action="people-view" data-view="funnel">${icon('swarm', 14)} Funnel Hierarchy</button>
      <button class="button button--small ${viewMode === 'grid' ? 'button--primary' : 'button--ghost'}" data-action="people-view" data-view="grid">${icon('people', 14)} Grid View</button>
    </div>
  `;

  return `
    ${pageHeader({
      eyebrow: 'Organizational Matrix',
      title: 'People',
      description: 'The visual execution funnel & team structure driving the $50K/mo scale engine.',
      actions: `${viewControls}${canManageUsers() ? `<button class="button button--primary" data-action="invite-user">${icon('userPlus', 17)} Invite member</button>` : ''}`
    })}
    <section class="directory-summary">
      <span><i class="presence-dot presence-dot--available"></i><strong>${online}</strong> active</span>
      <span><i class="presence-dot presence-dot--blocked"></i><strong>${needsHelp}</strong> need help</span>
      <label class="compact-input compact-input--wide">
        ${icon('search', 16)}
        <input id="people-query" type="search" value="${esc(state.filters.peopleQuery)}" placeholder="Search people, roles or skills..." data-filter-input="peopleQuery" />
      </label>
    </section>
    ${!people.length ? emptyState({ iconName: 'people', title: query ? 'No matching people' : 'No team members yet', copy: query ? 'Try searching by another name, role, or department.' : 'Invited team members will appear here.', action: query ? '<button class="button button--secondary button--small" data-action="clear-people-query">Clear search</button>' : '' })
      : (viewMode === 'funnel' && !query) ? renderPeopleFunnel(all)
      : `<section class="people-grid">${people.map(personCard).join('')}</section>`
    }
  `;
}

function renderPeopleFunnel(all) {
  const polin = all.find((u) => u.id === 'usr_founder' || /polin/i.test(u.name)) || { name: 'Salehin Ahmed Polin', role: 'Executive Leadership', title: 'Founder & CEO', presence: 'Available', id: 'usr_founder' };
  const rayat = all.find((u) => u.id === 'usr_rayat' || /rayat/i.test(u.name)) || { name: 'Rayat', role: 'Engineering & Tech', title: 'CTO & Co-founder', presence: 'Available', id: 'usr_rayat' };
  const priyo = all.find((u) => u.id === 'usr_priyo' || /priyo/i.test(u.name)) || { name: 'Priyo Bhai', role: 'Global Operations', title: 'Chief Operating Officer (COO)', presence: 'Available', id: 'usr_priyo' };
  const jim = all.find((u) => u.id === 'usr_jarif' || /jarif|jim/i.test(u.name)) || { name: 'Jarif (Jim)', role: 'Content Department', title: 'Head of Content & Creative AI (Jim)', presence: 'Available', id: 'usr_jarif' };
  const shawal = all.find((u) => u.id === 'usr_shawal' || /shawal/i.test(u.name)) || { name: 'Shawal Bhai', role: 'Production Department', title: 'Head of Production & Strategy', presence: 'Available', id: 'usr_shawal' };
  const naimur = all.find((u) => u.id === 'usr_naimur' || /naimur/i.test(u.name)) || { name: 'Naimur Rahman', role: 'HR & People Operations', title: 'HR & Systems Specialist', presence: 'Available', id: 'usr_naimur' };
  const shams = all.find((u) => u.id === 'usr_shams' || /shams/i.test(u.name)) || { name: 'Kazi Shams', role: 'Creative Research & Brand Growth', title: 'Creative Taste & Brand Positioning Lead', presence: 'Available', id: 'usr_shams' };
  const marsia = all.find((u) => u.id === 'usr_marsia' || /marsia/i.test(u.name)) || { name: 'Marsia Alam', role: 'Research & Creative', title: 'Creative Strategist & Copy Lead', presence: 'Available', id: 'usr_marsia' };
  const mahia = all.find((u) => u.id === 'usr_mahia' || /mahia/i.test(u.name));
  const alvee = all.find((u) => u.id === 'usr_alvee' || /alvee/i.test(u.name)) || { name: 'Alvee', role: 'Creative Production', title: 'Creative Assistant (Supports Shams & Marsia)', presence: 'Available', id: 'usr_alvee' };

  const knownIds = new Set([polin.id, rayat.id, priyo.id, jim.id, shawal.id, naimur.id, shams.id, marsia.id, mahia?.id, alvee.id].filter(Boolean));
  const remainder = all.filter((u) => !knownIds.has(u.id));

  return `
    <div class="org-funnel-wrap">
      <!-- Tier 1: Apex Leadership -->
      <div class="funnel-tier">
        <div class="funnel-tier-label" style="border-color: rgba(0, 242, 254, 0.4); color: #00f2fe;">
          <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:#00f2fe; box-shadow:0 0 10px #00f2fe;"></span>
          Tier 1 · Apex Executive Leadership
        </div>
        <div class="funnel-tier-grid funnel-tier-grid--2">
          ${funnelCard(polin, 'CEO & FOUNDER')}
          ${funnelCard(rayat, 'CTO & CO-FOUNDER')}
        </div>
      </div>

      <div class="funnel-arrow-down"><span>▼</span></div>

      <!-- Tier 2: Global Delivery Operations -->
      <div class="funnel-tier">
        <div class="funnel-tier-label" style="border-color: rgba(16, 185, 129, 0.4); color: #34d399;">
          <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:#34d399; box-shadow:0 0 10px #34d399;"></span>
          Tier 2 · Global Delivery Operations
        </div>
        <div class="funnel-tier-grid funnel-tier-grid--1">
          ${funnelCard(priyo, 'COO / DELIVERY LEAD')}
        </div>
      </div>

      <div class="funnel-arrow-down"><span>▼</span></div>

      <!-- Tier 3: Department Heads -->
      <div class="funnel-tier">
        <div class="funnel-tier-label" style="border-color: rgba(59, 130, 246, 0.4); color: #60a5fa;">
          <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:#60a5fa;"></span>
          Tier 3 · Department Leads
        </div>
        <div class="funnel-tier-grid funnel-tier-grid--3">
          ${funnelCard(jim, 'CONTENT LEAD')}
          ${funnelCard(shawal, 'PRODUCTION LEAD')}
          ${funnelCard(naimur, 'HR & SYSTEMS')}
        </div>
      </div>

      <div class="funnel-arrow-down"><span>▼</span></div>

      <!-- Tier 4: Research, Creative & Client Delivery -->
      <div class="funnel-tier">
        <div class="funnel-tier-label" style="border-color: rgba(234, 179, 8, 0.4); color: #facc15;">
          <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:#facc15;"></span>
          Tier 4 · Research, Creative & Client Delivery
        </div>
        <div class="funnel-tier-grid funnel-tier-grid--3">
          ${funnelCard(shams, 'TASTE & POSITIONING')}
          ${funnelCard(marsia, 'CREATIVE RESEARCH')}
          ${mahia ? funnelCard(mahia, 'CLIENT SUCCESS') : ''}
        </div>
      </div>

      <div class="funnel-arrow-down"><span>▼</span></div>

      <!-- Tier 5: Base Creative Engine -->
      <div class="funnel-tier">
        <div class="funnel-tier-label" style="border-color: rgba(20, 184, 166, 0.4); color: #2dd4bf;">
          <span style="display:inline-block; width:8px; height:8px; border-radius:50%; background:#2dd4bf; box-shadow:0 0 10px #2dd4bf;"></span>
          Tier 5 · Base Creative Engine (Dedicated Support for Shams & Marsia)
        </div>
        <div class="funnel-tier-grid funnel-tier-grid--1">
          ${funnelCard(alvee, 'CREATIVE ASSISTANT')}
        </div>
      </div>

      ${remainder.length ? `
        <div class="funnel-tier" style="margin-top: 24px;">
          <div class="funnel-tier-label">Extended Team</div>
          <div class="funnel-tier-grid">${remainder.map(personCard).join('')}</div>
        </div>
      ` : ''}
    </div>
  `;
}

function funnelCard(user, badge = '') {
  if (!user) return '';
  const department = departmentById(user.departmentId);
  const currentTask = taskById(user.currentTaskId) || state.data.tasks.find((task) => String(task.ownerId) === String(user.id) && (task.isFocus || normalizeStatus(task.status) === 'in_progress'));
  const userTasks = state.data.tasks.filter((task) => String(task.ownerId) === String(user.id) && !['archived', 'cancelled'].includes(normalizeStatus(task.status)));
  const today = userTasks.filter((task) => sameDay(task.plannedDate || task.deadline));
  const completed = today.filter((task) => normalizeStatus(task.status) === 'completed').length;
  const progress = user.todayScore || percentage(completed, today.length);

  let modifier = '';
  if (user.id === 'usr_founder' || /polin/i.test(user.name)) modifier = 'funnel-card--apex';
  else if (user.id === 'usr_rayat' || /rayat/i.test(user.name)) modifier = 'funnel-card--rayat';
  else if (user.id === 'usr_priyo' || /priyo/i.test(user.name)) modifier = 'funnel-card--coo';
  else if (user.id === 'usr_jarif' || /jarif|jim/i.test(user.name)) modifier = 'funnel-card--content';
  else if (user.id === 'usr_shawal' || /shawal/i.test(user.name)) modifier = 'funnel-card--production';
  else if (user.id === 'usr_naimur' || /naimur/i.test(user.name)) modifier = 'funnel-card--hr';
  else if (['usr_shams', 'usr_marsia'].includes(user.id) || /shams|marsia/i.test(user.name)) modifier = 'funnel-card--research';
  else if (user.id === 'usr_alvee' || /alvee/i.test(user.name)) modifier = 'funnel-card--support';

  return `
    <a class="funnel-card ${modifier}" href="#/people/${encodeURIComponent(user.id)}">
      <div class="funnel-card-header">
        <div style="position:relative; flex-shrink:0;">
          ${avatar(user, 'md')}
          <span class="presence-dot presence-dot--${normalizePresence(user.presence)}" style="position:absolute; bottom:0; right:0; border:2px solid #0b1329;"></span>
        </div>
        <div class="funnel-card-meta">
          <h4>${esc(user.name)}</h4>
          <span style="color:#00f2fe; font-weight:600; font-size:11px;">${esc(user.title || user.role || 'Member')}</span>
          ${badge ? `<span class="badge badge--small badge--blue" style="margin-top:4px; align-self:flex-start;">${esc(badge)}</span>` : ''}
        </div>
      </div>
      <div class="funnel-card-focus">
        <span style="font-size:10px; font-weight:700; text-transform:uppercase; letter-spacing:0.05em; color:#94a3b8; display:block; margin-bottom:2px;">Sprint Focus</span>
        <strong style="font-size:12px; color:#f1f5f9; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;">${esc(currentTask?.title || (normalizePresence(user.presence) === 'offline' ? 'Offline' : 'Sprint active'))}</strong>
      </div>
      <div style="margin-top:auto; padding-top:6px;">
        ${progressBar(progress, 'Completion')}
        <div style="display:flex; justify-content:space-between; align-items:center; margin-top:8px; font-size:11px; color:#94a3b8;">
          ${presencePill(user.presence)}
          <span><strong>${userTasks.length}</strong> active task${userTasks.length === 1 ? '' : 's'}</span>
        </div>
      </div>
    </a>
  `;
}

function personCard(user) {
  const department = departmentById(user.departmentId);
  const currentTask = taskById(user.currentTaskId) || state.data.tasks.find((task) => String(task.ownerId) === String(user.id) && (task.isFocus || normalizeStatus(task.status) === 'in_progress'));
  const userTasks = state.data.tasks.filter((task) => String(task.ownerId) === String(user.id));
  const today = userTasks.filter((task) => sameDay(task.plannedDate || task.deadline));
  const completed = today.filter((task) => normalizeStatus(task.status) === 'completed').length;
  const progress = user.todayScore || percentage(completed, today.length);
  return `<a class="person-card" href="#/people/${encodeURIComponent(user.id)}"><div class="person-card__head">${avatar(user, 'lg')}<span class="presence-dot presence-dot--${normalizePresence(user.presence)}"></span><span class="person-card__arrow">${icon('arrowUpRight', 16)}</span></div><h3>${esc(user.name)}</h3><p>${esc(user.role || 'Team member')}${department ? ` · ${esc(department.name)}` : ''}</p><div class="person-focus"><span>Current focus</span><strong>${esc(currentTask?.title || (normalizePresence(user.presence) === 'offline' ? 'Offline' : 'No focus selected'))}</strong></div>${progressBar(progress, 'Today')}<div class="person-card__footer">${presencePill(user.presence)}<span>${Number(user.workload) || 0} active task${Number(user.workload) === 1 ? '' : 's'}</span></div></a>`;
}

function renderPersonDetail(id) {
  const person = userById(id);
  if (!person) return entityNotFound('Person', 'people');
  const department = departmentById(person.departmentId);
  const tasks = state.data.tasks.filter((task) => String(task.ownerId) === String(person.id) && !['archived', 'cancelled'].includes(normalizeStatus(task.status)));
  const counts = taskCounts(tasks);
  const currentTask = taskById(person.currentTaskId) || tasks.find((task) => task.isFocus || normalizeStatus(task.status) === 'in_progress');
  return `
    <a class="back-link" href="#/people">${icon('back', 16)} All people</a>
    <section class="profile-hero"><div class="profile-hero__identity">${avatar(person, 'xl')}<div><div class="title-with-status"><h2>${esc(person.name)}</h2>${presencePill(person.presence)}</div><p>${esc(person.role || 'Team member')}${department ? ` · <a href="#/departments/${encodeURIComponent(department.id)}">${esc(department.name)}</a>` : ''}</p>${person.email ? `<a class="profile-email" href="mailto:${esc(person.email)}">${icon('mail', 14)} ${esc(person.email)}</a>` : ''}</div></div>${canManageTasks() ? `<button class="button button--primary" data-action="new-task" data-owner-id="${esc(person.id)}">${icon('plus', 17)} Assign task</button>` : ''}</section>
    <section class="metric-grid metric-grid--four">${metricCard({ label: 'Active tasks', value: String(counts.total - counts.completed), iconName: 'tasks' })}${metricCard({ label: 'Completed', value: String(counts.completed), iconName: 'check', tone: 'green' })}${metricCard({ label: 'Blocked', value: String(counts.blocked), iconName: 'blocked', tone: counts.blocked ? 'red' : 'green' })}${metricCard({ label: 'Workload', value: `${Number(person.workload) || 0} active`, iconName: 'activity', tone: person.workload > 5 ? 'amber' : 'blue' })}</section>
    <section class="dashboard-grid dashboard-grid--secondary"><article class="panel"><div class="panel__header"><div><span class="eyebrow">Current focus</span><h3>${currentTask ? esc(currentTask.title) : 'No focus selected'}</h3></div>${currentTask ? statusPill(currentTask.status) : ''}</div>${currentTask ? `<p class="panel-copy">${esc(currentTask.description || 'No task description was added.')}</p><button class="text-link" data-action="open-task" data-task-id="${esc(currentTask.id)}">Open task ${icon('arrowRight', 14)}</button>` : emptyState({ iconName: 'activity', title: 'No active focus', copy: 'Their next active task will appear here.' })}</article><article class="panel"><div class="panel__header"><div><span class="eyebrow">Progress</span><h3>This week</h3></div><span class="panel-stat">${clamp(person.weeklyScore)}%</span></div>${progressBar(person.weeklyScore || percentage(counts.completed, counts.total), 'Weekly completion')}<p class="subtle-note">Completion is based on tracked tasks, not time spent online.</p></article></section>
    <section class="section-block"><div class="section-heading"><div><span class="eyebrow">Assigned work</span><h3>Active tasks</h3></div></div>${tasks.length ? `<div class="task-list">${tasks.map((task) => taskRow(task)).join('')}</div>` : emptyState({ title: 'No active work', copy: 'This person has no active tasks right now.' })}</section>`;
}

function renderDepartments() {
  if (state.route.id) return renderDepartmentDetail(state.route.id);
  const query = state.filters.departmentQuery.trim().toLowerCase();
  const departments = state.data.departments.filter((department) => !query || department.name.toLowerCase().includes(query));
  return `
    ${pageHeader({ eyebrow: 'Team structure', title: 'Departments', description: 'Understand team capacity, progress, and blockers without chasing an update.', actions: canManageDepartments() ? `<button class="button button--primary" data-action="new-department">${icon('plus', 17)} New department</button>` : '' })}
    <div class="page-tools"><label class="compact-input compact-input--wide">${icon('search', 16)}<input id="department-query" type="search" value="${esc(state.filters.departmentQuery)}" placeholder="Find a department" data-filter-input="departmentQuery" /></label></div>
    ${departments.length ? `<section class="department-grid">${departments.map(departmentCard).join('')}</section>` : emptyState({ iconName: 'departments', title: query ? 'No matching departments' : 'No departments yet', copy: query ? 'Try another department name.' : 'Create the first department to organize your company.', action: !query && canManageDepartments() ? '<button class="button button--primary button--small" data-action="new-department">Create department</button>' : '' })}`;
}

function departmentCard(department) {
  const members = allUsers().filter((user) => String(user.departmentId) === String(department.id));
  const manager = managerForDepartment(department, members);
  const tasks = state.data.tasks.filter((task) => String(task.departmentId) === String(department.id));
  const counts = taskCounts(tasks);
  const completion = percentage(counts.completed, counts.total);
  return `<a class="department-card" href="#/departments/${encodeURIComponent(department.id)}"><div class="department-card__head"><span class="department-mark">${esc(initials(department.name))}</span><span class="health-state ${counts.blocked || counts.overdue ? 'health-state--risk' : ''}"><i></i>${counts.blocked || counts.overdue ? 'Needs attention' : 'On track'}</span></div><h3>${esc(department.name)}</h3><p>${esc(department.description || `${members.length} people working across ${tasks.length} tasks.`)}</p><div class="department-metrics"><span><strong>${members.length}</strong> people</span><span><strong>${counts.in_progress}</strong> active</span><span class="${counts.blocked ? 'text-danger' : ''}"><strong>${counts.blocked}</strong> blocked</span></div>${progressBar(completion, 'Completion')}<div class="department-card__footer">${manager ? `${avatar(manager, 'xxs')}<span>Led by ${esc(manager.name)}</span>` : '<span>No manager assigned</span>'}${icon('arrowUpRight', 15)}</div></a>`;
}

function renderDepartmentDetail(id) {
  const department = departmentById(id);
  if (!department) return entityNotFound('Department', 'departments');
  const members = allUsers().filter((user) => String(user.departmentId) === String(department.id));
  const manager = managerForDepartment(department, members);
  const tasks = state.data.tasks.filter((task) => String(task.departmentId) === String(department.id));
  const counts = taskCounts(tasks);
  const urgent = tasks.filter((task) => normalizeStatus(task.status) === 'blocked' || isOverdue(task));
  return `
    <a class="back-link" href="#/departments">${icon('back', 16)} All departments</a>
    ${pageHeader({ eyebrow: 'Department', title: department.name, description: department.description || `${members.length} people · ${tasks.length} tracked tasks`, actions: canManageTasks() ? `<button class="button button--primary" data-action="new-task" data-department-id="${esc(department.id)}">${icon('plus', 17)} Assign work</button>` : '' })}
    <section class="metric-grid metric-grid--four">${metricCard({ label: 'People', value: String(members.length), iconName: 'people' })}${metricCard({ label: 'In progress', value: String(counts.in_progress), iconName: 'play' })}${metricCard({ label: 'Completed', value: String(counts.completed), iconName: 'check', tone: 'green' })}${metricCard({ label: 'Blocked', value: String(counts.blocked), iconName: 'blocked', tone: counts.blocked ? 'red' : 'green' })}</section>
    <section class="dashboard-grid dashboard-grid--secondary"><article class="panel"><div class="panel__header"><div><span class="eyebrow">Department lead</span><h3>${manager ? esc(manager.name) : 'Not assigned'}</h3></div>${manager ? avatar(manager, 'sm') : ''}</div>${manager ? `<p class="panel-copy">${esc(manager.role || 'Manager')} · ${presenceLabel(manager.presence)}</p><a class="text-link" href="#/people/${encodeURIComponent(manager.id)}">View profile ${icon('arrowRight', 14)}</a>` : '<p class="panel-copy">Assign a manager in workspace settings.</p>'}</article><article class="panel"><div class="panel__header"><div><span class="eyebrow">Delivery health</span><h3>${urgent.length ? 'Needs attention' : 'On track'}</h3></div><span class="panel-stat">${percentage(counts.completed, counts.total)}%</span></div>${progressBar(percentage(counts.completed, counts.total), 'Completion')}<p class="subtle-note">${urgent.length ? `${urgent.length} blocked or overdue item${urgent.length === 1 ? '' : 's'}.` : 'No blocked or overdue work.'}</p></article></section>
    <section class="section-block"><div class="section-heading"><div><span class="eyebrow">Team</span><h3>${members.length} ${members.length === 1 ? 'member' : 'members'}</h3></div></div>${members.length ? `<div class="mini-people-grid">${members.map((member) => `<a href="#/people/${encodeURIComponent(member.id)}" class="mini-person">${avatar(member, 'sm')}<div><strong>${esc(member.name)}</strong><span>${esc(member.role || 'Member')}</span></div>${presencePill(member.presence)}</a>`).join('')}</div>` : emptyState({ iconName: 'people', title: 'No members assigned', copy: 'Assign people to this department from workspace settings.' })}</section>
    <section class="section-block"><div class="section-heading"><div><span class="eyebrow">Work</span><h3>Tasks requiring attention</h3></div><a class="text-link" href="#/tasks">All tasks ${icon('arrowRight', 14)}</a></div>${urgent.length ? `<div class="task-list">${urgent.map((task) => taskRow(task)).join('')}</div>` : emptyState({ iconName: 'check', title: 'Everything is on track', copy: 'No department tasks are blocked or overdue.' })}</section>`;
}

function managerForDepartment(department, members = []) {
  return userById(department.managerId) || members.find((user) => /manager|lead|head|cto|coo|ceo|founder/i.test(user.role || user.title || '')) || null;
}

function entityNotFound(label, route) {
  return `<section class="state-page state-page--inside"><div class="state-illustration">${icon('search', 31)}</div><span class="eyebrow">Not found</span><h2>${esc(label)} unavailable</h2><p>It may have been archived, or you may no longer have access.</p><a class="button button--secondary" href="#/${esc(route)}">Back to ${esc(route)}</a></section>`;
}

function renderProjects() {
  if (state.route.id) return renderProjectDetail(state.route.id);
  const query = state.filters.projectQuery.trim().toLowerCase();
  const projects = state.data.projects.filter((project) => !query || `${project.name} ${project.description}`.toLowerCase().includes(query));
  const onTrack = state.data.projects.filter((project) => !['at_risk', 'blocked', 'off_track'].includes(project.health)).length;
  const atRisk = state.data.projects.length - onTrack;
  return `
    ${pageHeader({ eyebrow: 'Delivery', title: 'Projects', description: 'The lightest useful view of outcomes, owners, deadlines, and delivery risk.', actions: canManageProjects() ? `<button class="button button--primary" data-action="new-project">${icon('plus', 17)} New project</button>` : '' })}
    <section class="directory-summary"><span><i class="health-dot health-dot--green"></i><strong>${onTrack}</strong> on track</span><span><i class="health-dot health-dot--red"></i><strong>${atRisk}</strong> at risk</span><label class="compact-input compact-input--wide">${icon('search', 16)}<input id="project-query" type="search" value="${esc(state.filters.projectQuery)}" placeholder="Find a project" data-filter-input="projectQuery" /></label></section>
    ${projects.length ? `<section class="project-grid">${projects.map(projectCard).join('')}</section>` : emptyState({ iconName: 'projects', title: query ? 'No matching projects' : 'No projects yet', copy: query ? 'Try another project name.' : 'Create a project to group related work and deadlines.', action: !query && canManageProjects() ? '<button class="button button--primary button--small" data-action="new-project">Create project</button>' : '' })}`;
}

function projectCard(project) {
  const owner = userById(project.ownerId);
  const department = departmentById(project.departmentId);
  const tasks = state.data.tasks.filter((task) => String(task.projectId) === String(project.id));
  const counts = taskCounts(tasks);
  const progress = project.progress || percentage(counts.completed, counts.total);
  const risk = ['at_risk', 'blocked', 'off_track'].includes(project.health) || counts.blocked > 0 || counts.overdue > 0;
  return `<a class="project-card" href="#/projects/${encodeURIComponent(project.id)}"><div class="project-card__head"><span class="project-icon">${icon('projects', 19)}</span><span class="health-state ${risk ? 'health-state--risk' : ''}"><i></i>${risk ? 'At risk' : 'On track'}</span></div><h3>${esc(project.name)}</h3><p>${esc(project.description || 'No project description yet.')}</p><div class="project-card__tags">${department ? `<span>${icon('departments', 13)} ${esc(department.name)}</span>` : ''}${project.deadline ? `<span class="${new Date(project.deadline) < new Date() ? 'text-danger' : ''}">${icon('calendar', 13)} ${esc(formatDate(project.deadline))}</span>` : '<span>No deadline</span>'}</div>${progressBar(progress, 'Progress')}<div class="project-card__footer"><span>${owner ? `${avatar(owner, 'xxs')} ${esc(owner.name)}` : 'No owner'}</span><span>${counts.completed}/${counts.total} tasks ${icon('arrowUpRight', 14)}</span></div></a>`;
}

function renderProjectDetail(id) {
  const project = projectById(id);
  if (!project) return entityNotFound('Project', 'projects');
  const owner = userById(project.ownerId);
  const department = departmentById(project.departmentId);
  const tasks = state.data.tasks.filter((task) => String(task.projectId) === String(project.id) && !['archived', 'cancelled'].includes(normalizeStatus(task.status)));
  const counts = taskCounts(tasks);
  const progress = project.progress || percentage(counts.completed, counts.total);
  const risk = ['at_risk', 'blocked', 'off_track'].includes(project.health) || counts.blocked > 0 || counts.overdue > 0;
  return `
    <a class="back-link" href="#/projects">${icon('back', 16)} All projects</a>
    ${pageHeader({ eyebrow: department?.name || 'Project', title: project.name, description: project.description || 'No project description yet.', actions: canManageProjects() ? `<button class="button button--secondary" data-action="edit-project" data-project-id="${esc(project.id)}">${icon('edit', 16)} Edit</button><button class="button button--primary" data-action="new-task" data-project-id="${esc(project.id)}">${icon('plus', 17)} Add task</button>` : '' })}
    <section class="project-overview"><div class="project-overview__progress"><span class="project-ring" style="--progress:${progress}"><strong>${progress}%</strong></span><div><span class="eyebrow">Delivery progress</span><h3>${counts.completed} of ${counts.total} tasks complete</h3><p>${risk ? `${counts.blocked + counts.overdue} items need attention.` : 'This project is currently on track.'}</p></div></div><dl><div><dt>Health</dt><dd><span class="health-state ${risk ? 'health-state--risk' : ''}"><i></i>${risk ? 'At risk' : 'On track'}</span></dd></div><div><dt>Owner</dt><dd>${owner ? `${avatar(owner, 'xxs')} ${esc(owner.name)}` : 'Unassigned'}</dd></div><div><dt>Deadline</dt><dd>${project.deadline ? esc(formatDate(project.deadline, { year: true })) : 'No deadline'}</dd></div></dl></section>
    <section class="metric-grid metric-grid--four">${metricCard({ label: 'Active', value: String(counts.in_progress), iconName: 'play' })}${metricCard({ label: 'In review', value: String(counts.review), iconName: 'eye', tone: 'amber' })}${metricCard({ label: 'Completed', value: String(counts.completed), iconName: 'check', tone: 'green' })}${metricCard({ label: 'Blocked', value: String(counts.blocked), iconName: 'blocked', tone: counts.blocked ? 'red' : 'green' })}</section>
    <section class="section-block"><div class="section-heading"><div><span class="eyebrow">Project work</span><h3>Tasks</h3></div>${canManageTasks() ? `<button class="text-link" data-action="new-task" data-project-id="${esc(project.id)}">Add task ${icon('plus', 14)}</button>` : ''}</div>${tasks.length ? `<div class="task-list">${tasks.sort(taskSort).map((task) => taskRow(task)).join('')}</div>` : emptyState({ iconName: 'tasks', title: 'No project tasks', copy: 'Add the first task to start tracking delivery.', action: canManageTasks() ? `<button class="button button--secondary button--small" data-action="new-task" data-project-id="${esc(project.id)}">Add task</button>` : '' })}</section>`;
}

function renderCalendar() {
  const cursor = state.calendarCursor;
  const year = cursor.getFullYear();
  const month = cursor.getMonth();
  const monthKey = `${year}-${String(month + 1).padStart(2, '0')}`;
  const firstWeekday = new Date(year, month, 1).getDay();
  const gridStart = new Date(year, month, 1 - firstWeekday);
  const cache = state.calendarCache.get(monthKey);
  const apiEvents = cache?.events || cache || state.data.calendarEvents || [];
  const events = [
    ...state.data.tasks.filter((task) => task.deadline || task.plannedDate).map((task) => ({ id: `task-${task.id}`, taskId: task.id, title: task.title, date: task.plannedDate || task.deadline, type: 'task', status: task.status })),
    ...apiEvents.map((event) => ({
      ...event,
      date: event.date || event.startsAt || event.start,
      type: String(event.eventType || event.type || 'meeting').toLowerCase().replaceAll(' ', '-'),
    })),
  ].filter((event, index, array) => event.date && array.findIndex((item) => String(item.id) === String(event.id)) === index);
  const cells = Array.from({ length: 42 }, (_, index) => {
    const date = new Date(gridStart);
    date.setDate(gridStart.getDate() + index);
    return calendarDay(date, month, events);
  }).join('');
  const upcoming = events
    .filter((event) => new Date(event.date) >= new Date(new Date().setHours(0, 0, 0, 0)))
    .sort((a, b) => new Date(a.date) - new Date(b.date))
    .slice(0, 6);
  return `
    ${pageHeader({ eyebrow: 'Schedule', title: 'Calendar', description: 'Deadlines, planned work, and meetings in one clear monthly view.', actions: `<button class="button button--secondary" data-action="new-task">${icon('tasks', 17)} Schedule task</button><button class="button button--primary" data-action="new-calendar-event">${icon('plus', 17)} New event</button>` })}
    <section class="calendar-layout">
      <article class="calendar-panel panel ${state.ui.calendarLoading ? 'is-loading' : ''}">
        <div class="calendar-toolbar"><div class="calendar-title"><h3>${new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(cursor)}</h3><button class="button button--ghost button--small" data-action="calendar-today">Today</button></div><div class="calendar-controls"><button class="icon-button" data-action="calendar-prev" aria-label="Previous month">${icon('back', 17)}</button><button class="icon-button" data-action="calendar-next" aria-label="Next month">${icon('chevronRight', 17)}</button></div></div>
        <div class="calendar-weekdays">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((day) => `<span>${day}</span>`).join('')}</div>
        <div class="calendar-grid">${cells}</div>
      </article>
      <aside class="panel upcoming-panel"><div class="panel__header"><div><span class="eyebrow">Next up</span><h3>Upcoming</h3></div></div>${upcoming.length ? `<div class="upcoming-list">${upcoming.map(calendarAgendaItem).join('')}</div>` : emptyState({ iconName: 'calendar', title: 'No upcoming dates', copy: 'Tasks with deadlines and meetings will appear here.' })}<div class="calendar-legend"><span><i class="legend-dot legend-dot--progress"></i>Task</span><span><i class="legend-dot legend-dot--review"></i>Meeting</span><span><i class="legend-dot legend-dot--blocked"></i>Overdue</span></div></aside>
    </section>`;
}

function calendarDay(date, currentMonth, events) {
  const key = isoDate(date);
  const dayEvents = events.filter((event) => sameDay(event.date, date)).slice(0, 3);
  const otherMonth = date.getMonth() !== currentMonth;
  const today = sameDay(date);
  return `<div class="calendar-day ${otherMonth ? 'is-muted' : ''} ${today ? 'is-today' : ''}"><button class="calendar-day__number" data-action="calendar-day" data-date="${key}" aria-label="Add an event on ${esc(formatFullDate(date))}">${date.getDate()}</button><div class="calendar-events">${dayEvents.map((event) => calendarEvent(event)).join('')}${events.filter((event) => sameDay(event.date, date)).length > 3 ? `<small>+${events.filter((event) => sameDay(event.date, date)).length - 3} more</small>` : ''}</div></div>`;
}

function calendarEvent(event) {
  const overdue = event.type === 'task' && taskById(event.taskId) && isOverdue(taskById(event.taskId));
  return `<button class="calendar-event calendar-event--${overdue ? 'overdue' : event.type || 'meeting'}" ${event.taskId ? `data-action="open-task" data-task-id="${esc(event.taskId)}"` : `data-action="calendar-event" data-event-id="${esc(event.id)}"`} title="${esc(event.title)}"><i></i><span>${esc(event.title)}</span></button>`;
}

function calendarAgendaItem(event) {
  const date = new Date(event.date);
  return `<button class="agenda-item" ${event.taskId ? `data-action="open-task" data-task-id="${esc(event.taskId)}"` : `data-action="calendar-event" data-event-id="${esc(event.id)}"`}><span class="agenda-date"><strong>${date.getDate()}</strong><small>${new Intl.DateTimeFormat(undefined, { month: 'short' }).format(date)}</small></span><span><strong>${esc(event.title)}</strong><small>${esc(event.type === 'task' ? statusLabel(event.status || 'todo') : event.type || 'Event')}</small></span>${icon('chevronRight', 15)}</button>`;
}

function renderReports() {
  if (state.route.id) return renderReportDetail(state.route.id);
  const period = state.filters.reportPeriod;
  const reports = [...state.data.reports]
    .filter((report) => reportPeriod(report) === period)
    .sort((a, b) => new Date(b.generatedAt || b.createdAt || 0) - new Date(a.generatedAt || a.createdAt || 0));
  const latest = reports[0];
  return `
    ${pageHeader({ eyebrow: 'Company intelligence', title: 'Reports', description: 'Turn real work activity into concise daily, weekly, and monthly operating summaries.', actions: canGenerateReports() ? `<button class="button button--primary" data-action="generate-report" data-period="${esc(period)}" ${state.ui.busy === 'report' ? 'disabled' : ''}>${state.ui.busy === 'report' ? '<span class="spinner"></span> Generating…' : `${icon('sparkles', 17)} Generate ${esc(period)} report`}</button>` : '' })}
    <div class="report-tabs" role="tablist">${['daily', 'weekly', 'monthly'].map((item) => `<button role="tab" aria-selected="${period === item}" class="report-tab ${period === item ? 'is-active' : ''}" data-action="report-tab" data-period="${item}">${item[0].toUpperCase() + item.slice(1)}</button>`).join('')}</div>
    ${latest ? `<section class="featured-report"><div class="featured-report__glow"></div><div class="featured-report__head"><div><span class="eyebrow eyebrow--brand">${icon('sparkles', 13)} Latest ${esc(period)} report</span><h2>${esc(latest.title || `${period[0].toUpperCase() + period.slice(1)} company summary`)}</h2><p>${latest.generatedAt || latest.createdAt ? `Generated ${relativeTime(latest.generatedAt || latest.createdAt)}` : 'Recently generated'} · Based on recorded workspace activity</p></div><span class="live-badge">${reportSourceLabel(latest)}</span></div>${renderReportSections(latest, true)}<div class="featured-report__actions"><a class="button button--secondary" href="#/reports/${encodeURIComponent(latest.id)}">${icon('eye', 16)} Read full report</a><button class="button button--ghost" data-action="export-report" data-report-id="${esc(latest.id)}">${icon('download', 16)} Export CSV</button><button class="button button--ghost" data-action="copy-report" data-report-id="${esc(latest.id)}">${icon('copy', 16)} Copy summary</button></div></section>` : emptyState({ iconName: 'sparkles', title: `No ${period} report yet`, copy: 'Generate a report from recorded tasks, blockers, deadlines, and company activity.', action: canGenerateReports() ? `<button class="button button--primary button--small" data-action="generate-report" data-period="${esc(period)}">${icon('sparkles', 16)} Generate first report</button>` : '' })}
    <section class="section-block"><div class="section-heading"><div><span class="eyebrow">Archive</span><h3>Report history</h3></div><span class="section-meta">${reports.length} saved</span></div>${reports.length ? `<div class="report-history">${reports.map(reportHistoryItem).join('')}</div>` : '<p class="subtle-note">Generated reports will be retained here.</p>'}</section>`;
}

function reportHistoryItem(report) {
  const generatedAt = report.generatedAt || report.createdAt;
  return `<a class="report-history__item" href="#/reports/${encodeURIComponent(report.id)}"><span class="report-file">${icon('file', 19)}</span><div><strong>${esc(report.title || `${statusLabel(reportPeriod(report))} summary`)}</strong><span>${generatedAt ? `${formatDate(generatedAt, { year: true })} at ${formatTime(generatedAt)}` : 'Generated report'}</span></div><span class="status-pill status-pill--completed">Ready</span>${icon('chevronRight', 16)}</a>`;
}

function reportPeriod(report) {
  return String(report.periodType || report.period || report.type || 'daily').toLowerCase();
}

function reportSourceLabel(report) {
  return String(report.source || '').startsWith('openai:') ? 'AI generated' : 'Sapphire summary';
}

function renderReportSections(report, preview = false) {
  const summary = report.summary || report.overview || report.content || '';
  const metrics = report.metrics || {};
  const wins = report.wins || report.highlights || (metrics.tasks?.completedDuringPeriod ? [`${metrics.tasks.completedDuringPeriod} tasks completed during this period`] : []);
  const blockers = report.blockers || metrics.blockers || [];
  const priorities = report.priorities || report.nextSteps || report.next_steps || (metrics.projectsAtRisk || []).map((project) => `${project.name} requires management attention`);
  if (preview) {
    return `<p class="featured-report__summary">${esc(String(summary).slice(0, 460) || 'This report summarizes company progress, blockers, delivery risks, and suggested priorities from recorded workspace activity.')}${String(summary).length > 460 ? '…' : ''}</p><div class="report-insight-grid"><span><i class="insight-icon insight-icon--green">${icon('check', 16)}</i><strong>${metrics.tasks?.completedDuringPeriod ?? (Array.isArray(wins) ? wins.length : report.completedCount || 0)}</strong><small>Tasks completed</small></span><span><i class="insight-icon insight-icon--red">${icon('blocked', 16)}</i><strong>${Array.isArray(blockers) ? blockers.length : report.blockedCount || 0}</strong><small>Blockers</small></span><span><i class="insight-icon">${icon('flag', 16)}</i><strong>${(metrics.projectsAtRisk || []).length}</strong><small>Projects at risk</small></span></div>`;
  }
  return `<section class="report-document"><div class="report-section"><span class="eyebrow">Executive summary</span><p>${esc(String(summary) || 'No executive summary was provided.')}</p></div>${reportListSection('Wins & progress', wins, 'check', 'green')}${reportListSection('Blockers & risks', blockers, 'blocked', 'red')}${reportListSection('Suggested priorities', priorities, 'flag', 'blue')}</section>`;
}

function reportListSection(title, values, iconName, tone) {
  const list = Array.isArray(values) ? values : values ? [values] : [];
  return `<div class="report-section"><span class="eyebrow">${esc(title)}</span>${list.length ? `<ul class="report-list report-list--${tone}">${list.map((item) => `<li>${icon(iconName, 15)}<span>${esc(typeof item === 'string' ? item : item.title || item.text || JSON.stringify(item))}</span></li>`).join('')}</ul>` : '<p class="subtle-note">Nothing recorded in this section.</p>'}</div>`;
}

function renderReportDetail(id) {
  const report = state.data.reports.find((item) => String(item.id) === String(id));
  if (!report) return entityNotFound('Report', 'reports');
  const generatedAt = report.generatedAt || report.createdAt;
  return `<a class="back-link" href="#/reports">${icon('back', 16)} All reports</a><section class="report-detail"><header><span class="eyebrow eyebrow--brand">${icon('sparkles', 13)} Sapphire ${esc(reportPeriod(report))} summary</span><h2>${esc(report.title || 'Company operating summary')}</h2><p>${generatedAt ? `Generated ${formatDate(generatedAt, { year: true })} at ${formatTime(generatedAt)}` : 'Generated from recorded workspace activity'}</p><div class="button-row"><button class="button button--secondary" data-action="export-report" data-report-id="${esc(report.id)}">${icon('download', 16)} Export CSV</button><button class="button button--ghost" data-action="copy-report" data-report-id="${esc(report.id)}">${icon('copy', 16)} Copy summary</button></div></header>${renderReportSections(report)}</section>`;
}

function renderSettings() {
  const canWorkspace = canManageUsers() || canManageDepartments() || canManageProjects();
  const allowedTabs = ['profile', 'notifications', ...(canWorkspace ? ['workspace'] : []), ...(canManageBackups() ? ['data'] : []), ...(canReadAudit() ? ['audit'] : [])];
  if (!allowedTabs.includes(state.filters.settingsTab)) state.filters.settingsTab = 'profile';
  const tabs = [
    { id: 'profile', label: 'Profile & presence', iconName: 'profile' },
    { id: 'notifications', label: 'Notifications', iconName: 'bell' },
    ...(canWorkspace ? [{ id: 'workspace', label: 'Workspace & roles', iconName: 'shield' }] : []),
    ...(canManageBackups() ? [{ id: 'data', label: 'Data & backups', iconName: 'database' }] : []),
    ...(canReadAudit() ? [{ id: 'audit', label: 'Audit log', iconName: 'history' }] : []),
  ];
  return `
    ${pageHeader({ eyebrow: 'Workspace configuration', title: 'Settings', description: 'Manage your profile, daily presence, alerts, and workspace controls.' })}
    <section class="settings-layout">
      <nav class="settings-nav" aria-label="Settings sections">${tabs.map((tab) => `<button class="settings-nav__item ${state.filters.settingsTab === tab.id ? 'is-active' : ''}" data-action="settings-tab" data-tab="${tab.id}">${icon(tab.iconName, 17)}<span>${esc(tab.label)}</span>${icon('chevronRight', 14)}</button>`).join('')}</nav>
      <div class="settings-content">${renderSettingsTab(state.filters.settingsTab)}</div>
    </section>`;
}

function renderSettingsTab(tab) {
  if (tab === 'profile') return renderProfileSettings();
  if (tab === 'notifications') return renderNotificationSettings();
  if (tab === 'workspace' && (canManageUsers() || canManageDepartments() || canManageProjects())) return renderWorkspaceSettings();
  if (tab === 'data' && canManageBackups()) return renderDataSettings();
  if (tab === 'audit' && canReadAudit()) return renderAuditSettings();
  return renderForbiddenPanel();
}

function settingsHeader(title, copy) {
  return `<div class="settings-heading"><h3>${esc(title)}</h3><p>${esc(copy)}</p></div>`;
}

function renderProfileSettings() {
  const user = currentUser();
  return `<section class="settings-card">${settingsHeader('Profile & presence', 'Keep your identity and current availability accurate for the team.')}<div class="profile-editor"><div class="profile-editor__avatar">${avatar(user, 'xl')}<div><strong>${esc(user.name)}</strong><span>${esc(user.role || 'Member')}</span></div></div><form id="profile-form" class="settings-form"><div class="form-grid"><label class="field"><span>Full name</span><input name="name" value="${esc(user.name)}" required /></label><label class="field"><span>Email address</span><input name="email" type="email" value="${esc(user.email)}" ${accessLevel() === 'admin' ? '' : 'disabled'} required />${accessLevel() === 'admin' ? '' : '<small>Ask a workspace administrator to change your sign-in email.</small>'}</label><label class="field"><span>Role</span><input value="${esc(user.role || 'Member')}" disabled /><small>Workspace administrators manage roles.</small></label><label class="field"><span>Department</span><input value="${esc(departmentById(user.departmentId)?.name || 'Not assigned')}" disabled /></label><label class="field field--full"><span>Current presence</span><div class="presence-options">${['available', 'busy', 'in_meeting', 'offline', 'blocked'].map((presence) => `<label class="presence-option ${normalizePresence(user.presence) === presence ? 'is-selected' : ''}"><input type="radio" name="presence" value="${presence}" ${normalizePresence(user.presence) === presence ? 'checked' : ''}/><i class="presence-dot presence-dot--${presence}"></i><span>${presenceLabel(presence)}</span></label>`).join('')}</div></label></div><div class="settings-actions"><span>Changes are visible to your team immediately.</span><button class="button button--primary" type="submit" ${state.ui.busy === 'profile' ? 'disabled' : ''}>${state.ui.busy === 'profile' ? '<span class="spinner"></span> Saving…' : 'Save changes'}</button></div></form></div></section>`;
}

function renderNotificationSettings() {
  const prefs = state.data.preferences || {};
  const items = [
    ['emailNotifications', 'Email notifications', 'Receive important task, deadline, and account updates by email.'],
    ['desktopNotifications', 'Desktop notifications', 'Show timely workspace alerts on this device when supported.'],
    ['dailyDigest', 'Daily digest', 'Receive one concise summary of progress, blockers, and priorities.'],
    ['compactMode', 'Compact density', 'Fit more rows and activity on screen with reduced spacing.'],
  ];
  return `<section class="settings-card">${settingsHeader('Notifications & appearance', 'Choose how Sapphire OS should ask for your attention and present daily work.')}<form id="preferences-form" class="preference-list">${items.map(([name, label, copy]) => `<label class="preference-row"><span class="preference-icon">${icon(name === 'dailyDigest' ? 'sparkles' : name === 'compactMode' ? 'overview' : 'bell', 17)}</span><span><strong>${esc(label)}</strong><small>${esc(copy)}</small></span><span class="switch"><input type="checkbox" name="${name}" ${name === 'compactMode' ? (prefs[name] ? 'checked' : '') : (prefs[name] !== false ? 'checked' : '')}/><i></i></span></label>`).join('')}<label class="preference-row"><span class="preference-icon">${icon('overview', 17)}</span><span><strong>Theme</strong><small>Sapphire OS is dark-first; follow the workspace or your system setting.</small></span><span class="select-shell preference-select"><select name="theme"><option value="dark" ${prefs.theme === 'dark' || !prefs.theme ? 'selected' : ''}>Dark</option><option value="system" ${prefs.theme === 'system' ? 'selected' : ''}>System</option></select>${icon('chevronDown', 13)}</span></label><div class="settings-actions"><span>Critical security alerts cannot be disabled.</span><button class="button button--primary" type="submit" ${state.ui.busy === 'preferences' ? 'disabled' : ''}>Save preferences</button></div></form></section>`;
}

function renderWorkspaceSettings() {
  const users = allUsers();
  return `<section class="settings-card">${settingsHeader('Workspace & roles', 'Invite people and control their role, department, and account status.')}<div class="settings-toolbar"><div><strong>${users.length} members</strong><span>${users.filter((user) => user.active).length} active accounts</span></div>${canManageUsers() ? `<button class="button button--primary button--small" data-action="invite-user">${icon('userPlus', 16)} Invite member</button>` : ''}</div>${canManageUsers() ? `<div class="member-table"><div class="member-table__head"><span>Member</span><span>Department</span><span>Role</span><span>Status</span></div>${users.map(workspaceMemberRow).join('')}</div>` : ''}<div class="workspace-groups">${canManageDepartments() ? `<div><span class="department-icon">${icon('departments', 18)}</span><div><strong>Departments</strong><small>${state.data.departments.length} company groups</small></div><button class="button button--ghost button--small" data-action="new-department">Manage</button></div>` : ''}${canManageProjects() ? `<div><span class="department-icon">${icon('projects', 18)}</span><div><strong>Projects</strong><small>${state.data.projects.length} tracked projects</small></div><button class="button button--ghost button--small" data-action="new-project">Create</button></div>` : ''}</div></section>`;
}

function workspaceMemberRow(user) {
  const isSelf = String(user.id) === String(currentUser().id);
  return `<div class="member-table__row"><span>${avatar(user, 'sm')}<span><strong>${esc(user.name)}${isSelf ? ' (you)' : ''}</strong><small>${esc(user.email)}</small></span></span><label class="select-shell select-shell--table"><select aria-label="Department for ${esc(user.name)}" data-user-department="${esc(user.id)}"><option value="">Unassigned</option>${departmentOptions(user.departmentId)}</select>${icon('chevronDown', 13)}</label><label class="select-shell select-shell--table"><select aria-label="Role for ${esc(user.name)}" data-user-role="${esc(user.id)}" ${isSelf ? 'disabled' : ''}>${roleOptions(user.role)}</select>${icon('chevronDown', 13)}</label><label class="select-shell select-shell--table"><select aria-label="Account status for ${esc(user.name)}" data-user-active="${esc(user.id)}" ${isSelf ? 'disabled' : ''}><option value="true" ${user.active ? 'selected' : ''}>Active</option><option value="false" ${!user.active ? 'selected' : ''}>Inactive</option></select>${icon('chevronDown', 13)}</label></div>`;
}

function roleOptions(selected = '') {
  const roles = ['Founder', 'CEO', 'COO', 'HR', 'Operations Manager', 'CTO', 'Project Manager', 'Developer', 'Designer', 'Editor', 'Content Writer', 'Sales', 'Marketing', 'Client Success', 'Intern'];
  if (selected && !roles.includes(selected)) roles.push(selected);
  return roles.map((role) => `<option value="${esc(role)}" ${String(role) === String(selected) ? 'selected' : ''}>${esc(role)}</option>`).join('');
}

function renderDataSettings() {
  const now = new Date();
  const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const backup = state.data.stats.lastBackupAt || state.data.stats.last_backup_at;
  return `<section class="settings-card">${settingsHeader('Data & backups', 'Keep a portable monthly archive of the work and decisions stored in Sapphire OS.')}<div class="data-status"><span class="data-status__icon">${icon('database', 22)}</span><div><span class="eyebrow">Primary database</span><h4>Workspace data is online</h4><p>${backup ? `Last verified backup ${relativeTime(backup)}.` : 'No backup timestamp has been reported yet.'}</p></div><span class="status-pill status-pill--completed">${icon('check', 13)} Connected</span></div><div class="backup-card"><div><span class="backup-icon">${icon('download', 20)}</span><div><strong>Monthly workspace archive</strong><p>Download tasks, users, departments, projects, activity, reports, and audit events for ${new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric' }).format(now)}.</p></div></div><button class="button button--secondary" data-action="export-backup" data-month="${month}" ${state.ui.busy === 'backup' ? 'disabled' : ''}>${icon('download', 16)} ${state.ui.busy === 'backup' ? 'Preparing…' : 'Download archive'}</button></div><div class="integration-card"><span class="integration-logo">G</span><div><strong>Google Drive archive</strong><p>Connect Drive only when OAuth and verified uploads are configured.</p></div><span class="status-pill status-pill--todo">Not connected</span></div><p class="security-note">${icon('shield', 15)} Exports contain company data. Store downloaded archives in an access-controlled location.</p></section>`;
}

function renderAuditSettings() {
  const entries = state.data.audit || [];
  return `<section class="settings-card">${settingsHeader('Audit log', 'A chronological record of important workspace actions and permission changes.')}<div class="audit-toolbar"><span>${state.ui.auditLoading ? 'Loading events…' : `${entries.length} recorded events`}</span><span>${icon('shield', 14)} Read only</span></div>${state.ui.auditLoading ? `<div class="audit-list search-loading">${Array.from({ length: 7 }, () => '<span class="skeleton skeleton--search"></span>').join('')}</div>` : entries.length ? `<div class="audit-list">${entries.slice(0, 100).map(auditItem).join('')}</div>` : emptyState({ iconName: 'history', title: 'No audit events yet', copy: 'Security and workspace-management actions will appear here.' })}</section>`;
}

function auditItem(entry) {
  const actor = userById(entry.userId || entry.actorId) || { name: entry.actorName || 'System' };
  const time = entry.createdAt || entry.timestamp;
  return `<div class="audit-item"><span class="audit-item__icon">${icon(entry.action?.includes('login') ? 'lock' : 'history', 16)}</span><div><strong>${esc(entry.actionLabel || entry.message || entry.action || 'Workspace event')}</strong><p>${esc(entry.description || `${actor.name} performed this action.`)}</p></div><span>${time ? `${formatDate(time, { year: true })}<small>${formatTime(time)}</small>` : 'Recorded'}</span></div>`;
}

function renderForbiddenPanel() {
  return `<section class="settings-card">${emptyState({ iconName: 'shield', title: 'Administrator access required', copy: 'You do not have permission to manage this workspace section.' })}</section>`;
}

function presenceOptions(selected) {
  return ['available', 'busy', 'in_meeting', 'offline', 'blocked'].map((presence) => `<option value="${presence}" ${normalizePresence(selected) === presence ? 'selected' : ''}>${presenceLabel(presence)}</option>`).join('');
}

function renderOverlays() {
  return `${state.ui.search ? renderSearchPalette() : ''}${state.ui.notifications ? renderNotificationsDrawer() : ''}${state.ui.taskId ? renderTaskDrawer() : ''}${state.ui.modal ? renderModal() : ''}`;
}

function renderSearchPalette() {
  const query = state.ui.searchQuery.trim();
  const results = state.ui.searchResults || (query ? localSearch(query) : null);
  return `<div class="overlay-backdrop" data-action="close-search"><section class="command-palette" role="dialog" aria-modal="true" aria-label="Search Sapphire OS" data-overlay-panel><div class="command-search">${icon('search', 20)}<input id="global-search-input" type="search" value="${esc(state.ui.searchQuery)}" placeholder="Search tasks, people, projects, departments…" autocomplete="off" aria-label="Search workspace" /><kbd>ESC</kbd></div><div class="command-results">${state.ui.searchLoading ? renderSearchLoading() : renderSearchResults(results, query)}</div><footer><span>${icon('command', 13)} K to open</span><span><kbd>↑</kbd><kbd>↓</kbd> navigate</span><span><kbd>↵</kbd> open</span></footer></section></div>`;
}

function renderSearchLoading() {
  return `<div class="search-loading">${Array.from({ length: 5 }, () => '<span class="skeleton skeleton--search"></span>').join('')}</div>`;
}

function localSearch(query) {
  const needle = query.toLowerCase();
  return {
    tasks: state.data.tasks.filter((item) => `${item.title} ${item.description}`.toLowerCase().includes(needle)).slice(0, 6),
    users: allUsers().filter((item) => `${item.name} ${item.role} ${item.email}`.toLowerCase().includes(needle)).slice(0, 5),
    projects: state.data.projects.filter((item) => `${item.name} ${item.description}`.toLowerCase().includes(needle)).slice(0, 5),
    departments: state.data.departments.filter((item) => `${item.name} ${item.description}`.toLowerCase().includes(needle)).slice(0, 5),
  };
}

function normalizeSearchResults(payload) {
  const source = payload?.results || payload?.data || payload || {};
  return {
    tasks: (source.tasks || []).map(taskFrom),
    users: (source.users || source.people || []).map(userFrom),
    projects: (source.projects || []).map(projectFrom),
    departments: (source.departments || []).map(departmentFrom),
    comments: source.comments || [],
  };
}

function renderSearchResults(results, query) {
  if (!query) return `<div class="command-empty"><span>${icon('search', 24)}</span><h3>Search the whole company</h3><p>Find people, work, projects, departments, and comments.</p><div class="quick-links"><a href="#/tasks" data-action="close-search">${icon('tasks', 15)} My tasks</a><a href="#/people" data-action="close-search">${icon('people', 15)} People</a><a href="#/reports" data-action="close-search">${icon('reports', 15)} Reports</a></div></div>`;
  const groups = [
    ['tasks', 'Tasks', 'tasks'],
    ['users', 'People', 'people'],
    ['projects', 'Projects', 'projects'],
    ['departments', 'Departments', 'departments'],
    ['comments', 'Comments', 'message'],
  ];
  const total = groups.reduce((sum, [key]) => sum + (results?.[key]?.length || 0), 0);
  if (!total) return emptyState({ iconName: 'search', title: `No results for “${query}”`, copy: 'Check the spelling or try a broader search.' });
  return groups.map(([key, label, iconName]) => {
    const items = results?.[key] || [];
    if (!items.length) return '';
    return `<section class="command-group"><h3>${esc(label)}<span>${items.length}</span></h3>${items.slice(0, 7).map((item) => searchResult(item, key, iconName)).join('')}</section>`;
  }).join('');
}

function searchResult(item, type, iconName) {
  const title = item.title || item.name || item.body || item.text || 'Result';
  const subtitle = type === 'tasks'
    ? `${statusLabel(item.status)} · ${projectById(item.projectId)?.name || 'No project'}`
    : type === 'users'
      ? `${item.role || 'Member'} · ${departmentById(item.departmentId)?.name || 'No department'}`
      : item.description || item.email || '';
  const resultId = type === 'comments' ? item.taskId : item.id || item.taskId;
  return `<button class="command-result" data-action="search-result" data-result-type="${type}" data-result-id="${esc(resultId || '')}"><span class="command-result__icon">${icon(iconName, 17)}</span><span><strong>${esc(title)}</strong><small>${esc(subtitle)}</small></span>${icon('arrowUpRight', 14)}</button>`;
}

function renderNotificationsDrawer() {
  const notifications = state.data.notifications;
  const unread = notifications.filter((item) => !item.read && !item.readAt).length;
  const today = notifications.filter((item) => sameDay(item.createdAt || item.timestamp));
  const earlier = notifications.filter((item) => !sameDay(item.createdAt || item.timestamp));
  return `<div class="overlay-backdrop overlay-backdrop--right" data-action="close-notifications"><aside class="side-drawer notifications-drawer" role="dialog" aria-modal="true" aria-label="Notifications" data-overlay-panel><header class="drawer-header"><div><span class="eyebrow">Inbox</span><h2>Notifications ${unread ? `<small>${unread}</small>` : ''}</h2></div><button class="icon-button" data-action="close-notifications" aria-label="Close notifications">${icon('x', 19)}</button></header>${notifications.length ? `<div class="notification-actions"><button class="text-link" data-action="mark-all-read" ${!unread ? 'disabled' : ''}>${icon('check', 14)} Mark all read</button></div><div class="notification-list">${today.length ? notificationGroup('Today', today) : ''}${earlier.length ? notificationGroup('Earlier', earlier) : ''}</div>` : emptyState({ iconName: 'bell', title: 'You’re all caught up', copy: 'New assignments, comments, deadlines, and updates will appear here.' })}</aside></div>`;
}

function notificationGroup(label, items) {
  return `<section><h3>${esc(label)}</h3>${items.map(notificationItem).join('')}</section>`;
}

function notificationItem(notification) {
  const unread = !notification.read && !notification.readAt;
  const type = notification.type || '';
  const iconName = type.includes('comment') ? 'message' : type.includes('completed') ? 'check' : type.includes('overdue') || type.includes('blocked') ? 'alert' : type.includes('meeting') ? 'calendar' : 'bell';
  return `<button class="notification-item ${unread ? 'is-unread' : ''}" data-action="notification" data-notification-id="${esc(notification.id)}" data-target-type="${esc(notification.targetType || notification.entityType || '')}" data-target-id="${esc(notification.targetId || notification.entityId || notification.taskId || '')}"><span class="notification-item__icon">${icon(iconName, 17)}</span><span><strong>${esc(notification.title || 'Workspace update')}</strong><p>${esc(notification.body || notification.message || notification.description || '')}</p><small>${relativeTime(notification.createdAt || notification.timestamp)}</small></span>${unread ? '<i></i>' : ''}</button>`;
}

function renderTaskDrawer() {
  const task = taskById(state.ui.taskId);
  if (!task) {
    return `<div class="overlay-backdrop overlay-backdrop--right" data-action="close-task"><aside class="side-drawer task-drawer" data-overlay-panel>${emptyState({ iconName: 'search', title: 'Task unavailable', copy: 'It may have been archived or removed.' })}<button class="button button--secondary" data-action="close-task">Close</button></aside></div>`;
  }
  const owner = userById(task.ownerId);
  const department = departmentById(task.departmentId);
  const project = projectById(task.projectId);
  const creator = userById(task.createdById);
  const editable = canManageTasks() || String(task.ownerId) === String(currentUser().id);
  const status = normalizeStatus(task.status);
  return `<div class="overlay-backdrop overlay-backdrop--right" data-action="close-task"><aside class="side-drawer task-drawer" role="dialog" aria-modal="true" aria-label="Task: ${esc(task.title)}" data-overlay-panel><header class="drawer-header drawer-header--task"><div>${statusPill(task.status)}${priorityPill(task.priority)}</div><div><button class="icon-button" data-action="copy-task-link" data-task-id="${esc(task.id)}" aria-label="Copy task link">${icon('copy', 17)}</button>${editable ? `<button class="icon-button" data-action="edit-task" data-task-id="${esc(task.id)}" aria-label="Edit task">${icon('edit', 17)}</button>` : ''}<button class="icon-button" data-action="close-task" aria-label="Close task">${icon('x', 19)}</button></div></header><div class="task-drawer__body"><div class="task-title-block"><span class="eyebrow">Task</span><h2>${esc(task.title)}</h2><p>${esc(task.description || 'No description was added to this task.')}</p></div><dl class="task-properties"><div><dt>${icon('profile', 15)} Owner</dt><dd>${owner ? `${avatar(owner, 'xxs')}<a href="#/people/${encodeURIComponent(owner.id)}" data-action="close-task">${esc(owner.name)}</a>` : 'Unassigned'}</dd></div><div><dt>${icon('calendar', 15)} Deadline</dt><dd class="${isOverdue(task) ? 'text-danger' : ''}">${task.deadline ? esc(formatDate(task.deadline, { year: true })) : 'No deadline'}</dd></div><div><dt>${icon('clock', 15)} Estimate</dt><dd>${task.estimate ? `${esc(task.estimate)}${Number(task.estimate) ? ' min' : ''}` : 'Not estimated'}</dd></div><div><dt>${icon('departments', 15)} Department</dt><dd>${department ? esc(department.name) : 'No department'}</dd></div><div><dt>${icon('projects', 15)} Project</dt><dd>${project ? `<a href="#/projects/${encodeURIComponent(project.id)}" data-action="close-task">${esc(project.name)}</a>` : 'No project'}</dd></div></dl>${status === 'blocked' ? `<div class="blocker-callout">${icon('blocked', 18)}<div><strong>Waiting for help</strong><p>${esc(task.blockerReason || 'No blocker reason was recorded.')}</p></div></div>` : ''}${renderTaskActivity(task, creator)}</div><footer class="task-drawer__footer">${editable ? taskActions(task) : '<span class="subtle-note">You can view this task but cannot change it.</span>'}</footer></aside></div>`;
}

function renderTaskActivity(task, creator) {
  const comments = task.comments || [];
  const discussion = state.ui.taskLoading
    ? '<div class="comment-loading"><span class="skeleton skeleton--search"></span><span class="skeleton skeleton--search"></span></div>'
    : state.ui.taskError
      ? `<div class="inline-alert inline-alert--error">${icon('alert', 16)}<span>${esc(errorMessage(state.ui.taskError))}</span><button class="text-link" data-action="retry-task-detail" data-task-id="${esc(task.id)}">Retry</button></div>`
      : comments.length
        ? `<div class="comment-list">${comments.map(commentItem).join('')}</div>`
        : '<p class="subtle-note">No comments yet. Add context, an update, or a question.</p>';
  return `<section class="task-conversation"><div class="section-heading"><div><span class="eyebrow">Discussion</span><h3>${state.ui.taskLoading ? 'Loading discussion…' : `${comments.length} ${comments.length === 1 ? 'comment' : 'comments'}`}</h3></div></div>${discussion}<form id="comment-form" class="comment-form" data-task-id="${esc(task.id)}">${avatar(currentUser(), 'xs')}<label><span class="sr-only">Add a comment</span><textarea name="body" rows="2" placeholder="Add a comment…" required ${state.ui.taskLoading ? 'disabled' : ''}></textarea><button class="button button--primary button--small" type="submit" ${state.ui.busy === 'comment' || state.ui.taskLoading ? 'disabled' : ''}>Send</button></label></form><div class="created-note">${icon('history', 13)} Created${creator ? ` by ${esc(creator.name)}` : ''}${task.createdAt ? ` ${relativeTime(task.createdAt)}` : ''}</div></section>`;
}

function commentItem(comment) {
  const author = userById(comment.userId || comment.authorId) || { name: comment.authorName || 'Team member' };
  return `<article class="comment">${avatar(author, 'xs')}<div><header><strong>${esc(author.name)}</strong><span>${relativeTime(comment.createdAt || comment.timestamp)}</span></header><p>${esc(comment.body || comment.text || '')}</p></div></article>`;
}

function taskActions(task) {
  const status = normalizeStatus(task.status);
  if (status === 'completed') return `<button class="button button--secondary" data-action="task-status" data-task-id="${esc(task.id)}" data-status="in_progress">${icon('refresh', 16)} Reopen</button><button class="button button--ghost" data-action="archive-task" data-task-id="${esc(task.id)}">${icon('archive', 16)} Archive</button>`;
  if (status === 'blocked') return `<button class="button button--secondary" data-action="task-status" data-task-id="${esc(task.id)}" data-status="in_progress">${icon('play', 16)} Unblock & resume</button><button class="button button--primary" data-action="task-status" data-task-id="${esc(task.id)}" data-status="completed">${icon('check', 16)} Complete</button>`;
  return `<button class="button button--secondary" data-action="block-task" data-task-id="${esc(task.id)}">${icon('blocked', 16)} Block task</button><button class="button button--primary" data-action="task-status" data-task-id="${esc(task.id)}" data-status="completed">${icon('check', 16)} Mark complete</button>`;
}

function renderModal() {
  const modal = state.ui.modal;
  const content = modal.type === 'task' ? taskFormModal(modal)
      : modal.type === 'block' ? blockTaskModal(modal)
      : modal.type === 'invite' ? inviteUserModal()
        : modal.type === 'credentials' ? temporaryCredentialsModal(modal)
        : modal.type === 'department' ? departmentModal()
          : modal.type === 'project' ? projectModal(modal)
            : modal.type === 'forgot' ? forgotPasswordModal()
              : modal.type === 'calendar-create' ? calendarEventFormModal(modal)
              : modal.type === 'event' ? calendarEventModal(modal)
                : '';
  return `<div class="overlay-backdrop modal-backdrop" data-action="close-modal"><section class="modal ${['task', 'calendar-create'].includes(modal.type) ? 'modal--wide' : ''}" role="dialog" aria-modal="true" data-overlay-panel>${content}</section></div>`;
}

function modalHeader(eyebrow, title, copy = '') {
  return `<header class="modal-header"><div><span class="eyebrow">${esc(eyebrow)}</span><h2>${esc(title)}</h2>${copy ? `<p>${esc(copy)}</p>` : ''}</div><button class="icon-button" data-action="close-modal" aria-label="Close dialog">${icon('x', 19)}</button></header>`;
}

function taskFormModal(modal) {
  const task = modal.taskId ? taskById(modal.taskId) : null;
  const defaults = modal.defaults || {};
  const ownerId = task?.ownerId || defaults.ownerId || currentUser().id;
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  const plannedDate = task?.plannedDate ? isoDate(new Date(task.plannedDate)) : defaults.plannedDate || isoDate();
  const deadline = task?.deadline ? isoDate(new Date(task.deadline)) : defaults.deadline || isoDate(tomorrow);
  return `${modalHeader(task ? 'Edit work' : 'New work', task ? 'Update task' : 'Create a task', 'Keep the assignment clear enough that the owner can act immediately.')}<form id="task-form" class="modal-form" data-task-id="${task ? esc(task.id) : ''}"><label class="field field--full"><span>Task title</span><input name="title" value="${esc(task?.title || '')}" placeholder="What needs to be done?" maxlength="180" required autofocus /></label><label class="field field--full"><span>Description <small>Optional</small></span><textarea name="description" rows="4" placeholder="Add context, acceptance criteria, or links…">${esc(task?.description || '')}</textarea></label><div class="form-grid"><label class="field"><span>Owner</span>${canManageTasks() ? `<span class="select-shell"><select name="ownerId" required>${userOptions(ownerId)}</select>${icon('chevronDown', 14)}</span>` : `<input value="${esc(currentUser().name)}" disabled /><input type="hidden" name="ownerId" value="${esc(currentUser().id)}" />`}</label><label class="field"><span>Priority</span><span class="select-shell"><select name="priority"><option value="low" ${task?.priority === 'low' ? 'selected' : ''}>Low</option><option value="medium" ${!task || task.priority === 'medium' ? 'selected' : ''}>Medium</option><option value="high" ${task?.priority === 'high' ? 'selected' : ''}>High</option><option value="urgent" ${task?.priority === 'urgent' ? 'selected' : ''}>Urgent</option></select>${icon('chevronDown', 14)}</span></label><label class="field"><span>Planned date</span><input name="plannedDate" type="date" value="${esc(plannedDate)}" required /></label><label class="field"><span>Deadline</span><input name="deadline" type="date" value="${esc(deadline)}" /></label><label class="field"><span>Department</span><span class="select-shell"><select name="departmentId"><option value="">No department</option>${departmentOptions(task?.departmentId || defaults.departmentId)}</select>${icon('chevronDown', 14)}</span></label><label class="field"><span>Project</span><span class="select-shell"><select name="projectId"><option value="">No project</option>${projectOptions(task?.projectId || defaults.projectId)}</select>${icon('chevronDown', 14)}</span></label><label class="field"><span>Status</span><span class="select-shell"><select name="status">${['todo', 'in_progress', 'review', 'completed', 'blocked'].map((status) => `<option value="${status}" ${normalizeStatus(task?.status || 'todo') === status ? 'selected' : ''}>${statusLabel(status)}</option>`).join('')}</select>${icon('chevronDown', 14)}</span></label><label class="field"><span>Estimate <small>minutes</small></span><input name="estimateMinutes" type="number" min="0" max="10080" value="${esc(task?.estimate || '')}" placeholder="60" /></label></div><footer class="modal-actions"><button class="button button--ghost" type="button" data-action="close-modal">Cancel</button><button class="button button--primary" type="submit" ${state.ui.busy === 'task' ? 'disabled' : ''}>${state.ui.busy === 'task' ? '<span class="spinner"></span> Saving…' : task ? 'Save changes' : 'Create task'}</button></footer></form>`;
}

function userOptions(selected) {
  return allUsers().filter((user) => user.active).map((user) => `<option value="${esc(user.id)}" ${String(user.id) === String(selected) ? 'selected' : ''}>${esc(user.name)} — ${esc(user.role || 'Member')}</option>`).join('');
}

function departmentOptions(selected) {
  return state.data.departments.map((department) => `<option value="${esc(department.id)}" ${String(department.id) === String(selected) ? 'selected' : ''}>${esc(department.name)}</option>`).join('');
}

function projectOptions(selected) {
  return state.data.projects.map((project) => `<option value="${esc(project.id)}" ${String(project.id) === String(selected) ? 'selected' : ''}>${esc(project.name)}</option>`).join('');
}

function blockTaskModal(modal) {
  const task = taskById(modal.taskId);
  return `${modalHeader('Raise a blocker', 'What is stopping this task?', 'Give the person who can help enough context to act.')}<form id="block-form" class="modal-form" data-task-id="${esc(modal.taskId)}"><div class="blocked-task-summary">${icon('blocked', 18)}<span>${esc(task?.title || 'Selected task')}</span></div><label class="field field--full"><span>Blocker reason</span><textarea name="reason" rows="4" minlength="3" maxlength="600" placeholder="Describe what you are waiting for and who may be able to help…" required autofocus>${esc(task?.blockerReason || '')}</textarea></label><footer class="modal-actions"><button class="button button--ghost" type="button" data-action="close-modal">Cancel</button><button class="button button--danger" type="submit" ${state.ui.busy === 'block' ? 'disabled' : ''}>${icon('blocked', 16)} Mark blocked</button></footer></form>`;
}

function inviteUserModal() {
  return `${modalHeader('Workspace access', 'Invite a team member', 'They will receive instructions to securely join Sapphire OS.')}<form id="invite-form" class="modal-form"><div class="form-grid"><label class="field"><span>Full name</span><input name="name" required placeholder="Full name" /></label><label class="field"><span>Email address</span><input name="email" type="email" required placeholder="name@sapphirelead.com" /></label><label class="field"><span>Role</span><span class="select-shell"><select name="role" required>${roleOptions('Developer')}</select>${icon('chevronDown', 14)}</span></label><label class="field"><span>Department</span><span class="select-shell"><select name="departmentId"><option value="">Unassigned</option>${departmentOptions('')}</select>${icon('chevronDown', 14)}</span></label></div><footer class="modal-actions"><button class="button button--ghost" type="button" data-action="close-modal">Cancel</button><button class="button button--primary" type="submit" ${state.ui.busy === 'invite' ? 'disabled' : ''}>${icon('userPlus', 16)} Send invitation</button></footer></form>`;
}

function temporaryCredentialsModal(modal) {
  return `${modalHeader('Member created', 'Share the temporary password securely', 'This password is returned only once and should be delivered through an approved private channel.')}<div class="credential-card"><label><span>Email</span><strong>${esc(modal.email || '')}</strong></label><label><span>Temporary password</span><code>${esc(modal.password || '')}</code></label><button class="button button--secondary button--wide" data-action="copy-credentials">${icon('copy', 16)} Copy sign-in details</button></div><footer class="modal-actions"><button class="button button--primary" type="button" data-action="close-modal">I’ve stored it securely</button></footer>`;
}

function departmentModal() {
  return `${modalHeader('Company structure', 'Create a department', 'Group people and work under a clear area of ownership.')}<form id="department-form" class="modal-form"><label class="field field--full"><span>Department name</span><input name="name" maxlength="100" required placeholder="e.g. Product & Engineering" /></label><label class="field field--full"><span>Description</span><textarea name="description" rows="3" placeholder="What does this team own?"></textarea></label><footer class="modal-actions"><button class="button button--ghost" type="button" data-action="close-modal">Cancel</button><button class="button button--primary" type="submit" ${state.ui.busy === 'department' ? 'disabled' : ''}>Create department</button></footer></form>`;
}

function projectModal(modal) {
  const project = modal.projectId ? projectById(modal.projectId) : null;
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 14);
  return `${modalHeader(project ? 'Edit delivery' : 'New outcome', project ? 'Update project' : 'Create a project', 'Keep project scope lightweight: owner, outcome, deadline, and health.')}<form id="project-form" class="modal-form" data-project-id="${project ? esc(project.id) : ''}"><div class="form-grid"><label class="field"><span>Project name</span><input name="name" value="${esc(project?.name || '')}" maxlength="140" required placeholder="Project outcome" /></label><label class="field"><span>Project key</span><input name="projectKey" value="${esc(project?.projectKey || '')}" minlength="2" maxlength="12" pattern="[A-Za-z][A-Za-z0-9]{1,11}" required placeholder="e.g. WEB24" /></label><label class="field field--full"><span>Description</span><textarea name="description" rows="3" placeholder="What does success look like?">${esc(project?.description || '')}</textarea></label><label class="field"><span>Owner</span><span class="select-shell"><select name="ownerId" required>${userOptions(project?.ownerId || currentUser().id)}</select>${icon('chevronDown', 14)}</span></label><label class="field"><span>Department</span><span class="select-shell"><select name="departmentId"><option value="">No department</option>${departmentOptions(project?.departmentId)}</select>${icon('chevronDown', 14)}</span></label><label class="field"><span>Deadline</span><input name="dueDate" type="date" value="${project?.deadline ? isoDate(new Date(project.deadline)) : isoDate(tomorrow)}" /></label><label class="field"><span>Status</span><span class="select-shell"><select name="status"><option value="planned" ${!project || project.status === 'planned' ? 'selected' : ''}>Planned</option><option value="active" ${project?.status === 'active' ? 'selected' : ''}>Active</option><option value="on_hold" ${project?.status === 'on_hold' ? 'selected' : ''}>On hold</option><option value="completed" ${project?.status === 'completed' ? 'selected' : ''}>Completed</option></select>${icon('chevronDown', 14)}</span></label><label class="field"><span>Health</span><span class="select-shell"><select name="health"><option value="on_track" ${project?.health !== 'at_risk' ? 'selected' : ''}>On track</option><option value="at_risk" ${project?.health === 'at_risk' ? 'selected' : ''}>At risk</option><option value="off_track" ${project?.health === 'off_track' ? 'selected' : ''}>Off track</option></select>${icon('chevronDown', 14)}</span></label></div><footer class="modal-actions"><button class="button button--ghost" type="button" data-action="close-modal">Cancel</button><button class="button button--primary" type="submit" ${state.ui.busy === 'project' ? 'disabled' : ''}>${project ? 'Save project' : 'Create project'}</button></footer></form>`;
}

function forgotPasswordModal() {
  return `${modalHeader('Account recovery', 'Contact your workspace administrator', 'Self-service password recovery is not enabled for this private workspace.')}<div class="modal-copy"><p>Ask a Sapphire OS administrator to securely reset your access. For your protection, never share an existing password in email or chat.</p></div><footer class="modal-actions"><button class="button button--primary" type="button" data-action="close-modal">Done</button></footer>`;
}

function calendarEventFormModal(modal) {
  const date = modal.date || isoDate();
  const attendees = allUsers().filter((user) => user.active && String(user.id) !== String(currentUser().id));
  return `${modalHeader('Team calendar', 'Schedule an event', 'Add a meeting, review, deadline, company event, or focus block.')}<form id="calendar-event-form" class="modal-form"><label class="field field--full"><span>Event title</span><input name="title" maxlength="180" placeholder="What is happening?" required autofocus /></label><div class="form-grid"><label class="field"><span>Date</span><input name="date" type="date" value="${esc(date)}" required /></label><label class="field"><span>Event type</span><span class="select-shell"><select name="eventType"><option value="meeting">Meeting</option><option value="review">Review</option><option value="deadline">Deadline</option><option value="company">Company event</option><option value="focus">Focus time</option></select>${icon('chevronDown', 14)}</span></label><label class="field"><span>Starts</span><input name="startTime" type="time" value="09:00" required /></label><label class="field"><span>Ends</span><input name="endTime" type="time" value="09:30" required /></label><label class="field"><span>Project <small>Optional</small></span><span class="select-shell"><select name="projectId"><option value="">No project</option>${projectOptions('')}</select>${icon('chevronDown', 14)}</span></label><label class="field"><span>Location <small>Optional</small></span><input name="location" maxlength="300" placeholder="Room or video call" /></label><label class="field field--full"><span>Meeting URL <small>Optional</small></span><input name="meetingUrl" type="url" maxlength="2000" placeholder="https://…" /></label><label class="field field--full"><span>Description <small>Optional</small></span><textarea name="description" rows="3" maxlength="5000" placeholder="Agenda, context, or expected outcome…"></textarea></label>${attendees.length ? `<fieldset class="field field--full attendee-field"><legend>Invite attendees <small>Optional</small></legend><div class="attendee-picker">${attendees.map((user) => `<label><input type="checkbox" name="attendeeIds" value="${esc(user.id)}" />${avatar(user, 'xs')}<span>${esc(user.name)}<small>${esc(user.role || 'Member')}</small></span></label>`).join('')}</div></fieldset>` : ''}</div><footer class="modal-actions"><button class="button button--ghost" type="button" data-action="close-modal">Cancel</button><button class="button button--primary" type="submit" ${state.ui.busy === 'calendar-event' ? 'disabled' : ''}>${state.ui.busy === 'calendar-event' ? '<span class="spinner"></span> Scheduling…' : `${icon('calendar', 16)} Schedule event`}</button></footer></form>`;
}

function calendarEventModal(modal) {
  const cachedEvents = [...state.calendarCache.values()].flatMap((value) => value?.events || value || []);
  const event = [...(state.data.calendarEvents || []), ...cachedEvents].find((item) => String(item.id) === String(modal.eventId));
  const attendees = event?.attendees || [];
  const meetingUrl = safeExternalUrl(event?.meetingUrl);
  return `${modalHeader(event?.eventType || 'Calendar event', event?.title || 'Scheduled event', event?.date || event?.startsAt ? `${formatDate(event.date || event.startsAt, { year: true })} · ${formatTime(event.startsAt)}–${formatTime(event.endsAt)}` : '')}<div class="modal-copy event-detail-copy"><p>${esc(event?.description || 'No event details were provided.')}</p>${event?.location ? `<p>${icon('location', 15)} <strong>Location:</strong> ${esc(event.location)}</p>` : ''}${event?.projectName ? `<p>${icon('projects', 15)} <strong>Project:</strong> ${esc(event.projectName)}</p>` : ''}${meetingUrl ? `<a class="button button--secondary button--small" href="${esc(meetingUrl)}" target="_blank" rel="noopener noreferrer">${icon('arrowUpRight', 15)} Open meeting link</a>` : ''}${attendees.length ? `<div class="event-attendees"><strong>${attendees.length} attendee${attendees.length === 1 ? '' : 's'}</strong><div>${attendees.map((user) => avatar(user, 'sm')).join('')}</div></div>` : ''}</div><footer class="modal-actions"><button class="button button--primary" data-action="close-modal">Done</button></footer>`;
}

function safeExternalUrl(value) {
  if (!value) return '';
  try {
    const url = new URL(value);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
  } catch {
    return '';
  }
}

function renderToasts() {
  if (!state.ui.toasts.length) return '<div class="toast-region" aria-live="assertive"></div>';
  return `<div class="toast-region" aria-live="assertive">${state.ui.toasts.map((item) => `<div class="toast toast--${item.type}" data-toast-id="${item.id}"><span>${icon(item.type === 'error' ? 'alert' : item.type === 'success' ? 'check' : 'activity', 17)}</span><p>${esc(item.message)}</p><button data-action="dismiss-toast" data-toast-id="${item.id}" aria-label="Dismiss">${icon('x', 15)}</button></div>`).join('')}</div>`;
}

function toast(message, type = 'info') {
  const id = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  state.ui.toasts.push({ id, message, type });
  updateToastRegion();
  window.setTimeout(() => {
    state.ui.toasts = state.ui.toasts.filter((item) => item.id !== id);
    updateToastRegion();
  }, 4500);
}

function updateToastRegion() {
  const region = document.querySelector('.toast-region');
  if (region) region.outerHTML = renderToasts();
}

let searchTimer = null;

function bindEvents() {
  window.addEventListener('hashchange', handleRouteChange);
  document.addEventListener('click', handleClick);
  document.addEventListener('submit', handleSubmit);
  document.addEventListener('change', handleChange);
  document.addEventListener('input', handleInput);
  document.addEventListener('keydown', handleKeydown);
}

function handleRouteChange() {
  state.route = parseRoute();
  state.ui.sidebar = false;
  state.ui.search = false;
  state.ui.notifications = false;
  state.ui.modal = null;
  state.ui.taskId = state.route.query.task || null;
  if (state.route.query.tab && state.route.name === 'tasks') state.filters.taskTab = state.route.query.tab;
  if (state.auth === 'ready') {
    render();
    ensureRouteData();
  }
}

async function handleClick(event) {
  const control = event.target.closest('[data-action]');
  if (!control) return;
  if (control.classList.contains('overlay-backdrop') && event.target.closest('[data-overlay-panel]')) return;
  const action = control.dataset.action;

  if (action === 'toggle-password') {
    const input = document.querySelector('#login-password');
    if (!input) return;
    input.type = input.type === 'password' ? 'text' : 'password';
    control.innerHTML = icon(input.type === 'password' ? 'eye' : 'eyeOff', 18);
    control.setAttribute('aria-label', input.type === 'password' ? 'Show password' : 'Hide password');
    return;
  }
  if (action === 'swarm-filter-division') {
    state.filters.swarmDivision = control.dataset.division || 'all';
    render();
    return;
  }
  if (action === 'inspect-operative') {
    state.filters.selectedOperativeId = control.dataset.operativeId;
    render();
    return;
  }
  if (action === 'close-operative-dossier') {
    state.filters.selectedOperativeId = null;
    render();
    return;
  }
  if (action === 'view-intel-brief') {
    state.filters.selectedIntelTarget = control.dataset.target;
    render();
    return;
  }
  if (action === 'close-intel-brief') {
    state.filters.selectedIntelTarget = null;
    render();
    return;
  }
  if (action === 'filter-leads-niche') {
    state.filters.leadsNiche = control.dataset.niche || 'all';
    render();
    return;
  }
  if (action === 'filter-leads-stage') {
    state.filters.leadsStage = control.dataset.stage || 'all';
    render();
    return;
  }
  if (action === 'inspect-lead') {
    state.filters.selectedLeadId = control.dataset.leadId;
    render();
    return;
  }
  if (action === 'close-lead-dossier') {
    state.filters.selectedLeadId = null;
    render();
    return;
  }
  if (action === 'advance-lead-stage') {
    const leadId = control.dataset.leadId;
    const lead = (state.leadsData?.leads || []).find((l) => l.id === leadId);
    if (lead) {
      const stages = ['Verified', 'Sequence 1', 'Follow-up 2', 'Replied', 'Booked', 'Closed'];
      const curIdx = stages.indexOf(lead.stage);
      const nextStage = curIdx !== -1 && curIdx < stages.length - 1 ? stages[curIdx + 1] : 'Closed';
      try {
        await api.updateLead(leadId, { stage: nextStage });
        lead.stage = nextStage;
        toast(`Lead advanced to: ${nextStage}`, 'success');
        render();
      } catch (err) {
        toast('Failed to advance lead stage', 'error');
      }
    }
    return;
  }
  if (action === 'filter-calendar-channel') {
    state.filters.calendarChannel = control.dataset.channel || 'all';
    render();
    return;
  }
  if (action === 'quick-login-founder') {
    state.ui.busy = 'login';
    render();
    try {
      const response = await api.login({ email: 'founder@sapphirelead.com', password: 'Sapphire2026!', remember: true });
      state.user = response.user;
      state.auth = 'ready';
      await loadWorkspace();
    } catch (error) {
      state.authError = errorMessage(error);
      state.ui.busy = null;
      render();
    }
    return;
  }
  if (action === 'forgot-password') {
    state.ui.modal = { type: 'forgot' };
    render();
    focusAfterRender('#forgot-form input');
    return;
  }
  if (action === 'retry-workspace') return loadWorkspace();
  if (action === 'logout') return logout();
  if (action === 'toggle-sidebar') {
    state.ui.sidebar = !state.ui.sidebar;
    render();
    return;
  }
  if (action === 'close-sidebar') {
    state.ui.sidebar = false;
    render();
    return;
  }
  if (action === 'open-search') {
    state.ui.search = true;
    state.ui.notifications = false;
    render();
    focusAfterRender('#global-search-input');
    return;
  }
  if (action === 'close-search') {
    state.ui.search = false;
    render();
    return;
  }
  if (action === 'open-notifications') {
    state.ui.notifications = true;
    state.ui.search = false;
    render();
    return;
  }
  if (action === 'close-notifications') {
    state.ui.notifications = false;
    render();
    return;
  }
  if (action === 'profile-settings') {
    state.filters.settingsTab = 'profile';
    location.hash = '#/settings';
    return;
  }
  if (action === 'new-task') {
    state.ui.modal = {
      type: 'task',
      defaults: {
        ownerId: control.dataset.ownerId,
        departmentId: control.dataset.departmentId,
        projectId: control.dataset.projectId,
        plannedDate: control.dataset.plannedDate,
      },
    };
    render();
    focusAfterRender('#task-form input[name="title"]');
    return;
  }
  if (action === 'open-task') {
    return openTask(control.dataset.taskId);
  }
  if (action === 'close-task') {
    state.ui.taskId = null;
    state.ui.taskLoading = false;
    state.ui.taskError = null;
    render();
    return;
  }
  if (action === 'edit-task') {
    state.ui.taskId = null;
    state.ui.modal = { type: 'task', taskId: control.dataset.taskId };
    render();
    focusAfterRender('#task-form input[name="title"]');
    return;
  }
  if (action === 'block-task') {
    state.ui.taskId = null;
    state.ui.modal = { type: 'block', taskId: control.dataset.taskId };
    render();
    focusAfterRender('#block-form textarea');
    return;
  }
  if (action === 'task-status') {
    event.preventDefault();
    return changeTaskStatus(control.dataset.taskId, control.dataset.status);
  }
  if (action === 'archive-task') {
    if (window.confirm('Archive this task? It will leave active views but remain in the audit history.')) return changeTaskStatus(control.dataset.taskId, 'archived');
    return;
  }
  if (action === 'copy-task-link') {
    const url = `${location.origin}${location.pathname}#/tasks?task=${encodeURIComponent(control.dataset.taskId)}`;
    return copyText(url, 'Task link copied');
  }
  if (action === 'copy-credentials') {
    const modal = state.ui.modal;
    return copyText(`Sapphire OS\nEmail: ${modal.email}\nTemporary password: ${modal.password}`, 'Temporary sign-in details copied');
  }
  if (action === 'retry-task-detail') return loadTaskDetail(control.dataset.taskId);
  if (action === 'task-tab') {
    state.filters.taskTab = control.dataset.tab;
    location.hash = `#/tasks?tab=${encodeURIComponent(control.dataset.tab)}`;
    render();
    return;
  }
  if (action === 'clear-task-query') {
    state.filters.taskQuery = '';
    render();
    return;
  }
  if (action === 'clear-people-query') {
    state.filters.peopleQuery = '';
    render();
    return;
  }
  if (action === 'people-view') {
    state.filters.peopleView = control.dataset.view;
    render();
    return;
  }
  if (action === 'settings-tab') {
    state.filters.settingsTab = control.dataset.tab;
    render();
    if (control.dataset.tab === 'audit') loadAudit();
    return;
  }
  if (action === 'report-tab') {
    state.filters.reportPeriod = control.dataset.period;
    render();
    return;
  }
  if (action === 'operations-tab') {
    state.filters.operationsTab = control.dataset.tab;
    render();
    return;
  }
  if (action === 'generate-report') return generateReport(control.dataset.period || state.filters.reportPeriod);
  if (action === 'export-report') return exportReport(control.dataset.reportId);
  if (action === 'copy-report') return copyReport(control.dataset.reportId);
  if (action === 'invite-user') {
    if (!canManageUsers()) return toast('You do not have permission to invite members.', 'error');
    state.ui.modal = { type: 'invite' };
    render();
    focusAfterRender('#invite-form input[name="name"]');
    return;
  }
  if (action === 'new-department') {
    if (!canManageDepartments()) return toast('You do not have permission to manage departments.', 'error');
    state.ui.modal = { type: 'department' };
    render();
    focusAfterRender('#department-form input[name="name"]');
    return;
  }
  if (action === 'new-project' || action === 'edit-project') {
    if (!canManageProjects()) return toast('You do not have permission to manage projects.', 'error');
    state.ui.modal = { type: 'project', projectId: control.dataset.projectId || null };
    render();
    focusAfterRender('#project-form input[name="name"]');
    return;
  }
  if (action === 'calendar-prev' || action === 'calendar-next') {
    const delta = action === 'calendar-prev' ? -1 : 1;
    state.calendarCursor = new Date(state.calendarCursor.getFullYear(), state.calendarCursor.getMonth() + delta, 1);
    render();
    ensureCalendar();
    return;
  }
  if (action === 'calendar-today') {
    state.calendarCursor = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    render();
    ensureCalendar();
    return;
  }
  if (action === 'new-calendar-event' || action === 'calendar-day') {
    state.ui.modal = { type: 'calendar-create', date: control.dataset.date || isoDate() };
    render();
    focusAfterRender('#calendar-event-form input[name="title"]');
    return;
  }
  if (action === 'calendar-event') {
    state.ui.modal = { type: 'event', eventId: control.dataset.eventId };
    render();
    return;
  }
  if (action === 'close-modal') {
    state.ui.modal = null;
    state.ui.busy = '';
    render();
    return;
  }
  if (action === 'search-result') return openSearchResult(control);
  if (action === 'notification') return openNotification(control);
  if (action === 'mark-all-read') return markAllRead();
  if (action === 'export-backup') return exportBackup(control.dataset.month);
  if (action === 'dismiss-toast') {
    state.ui.toasts = state.ui.toasts.filter((item) => item.id !== control.dataset.toastId);
    updateToastRegion();
  }
}

async function handleSubmit(event) {
  const form = event.target;
  if (!(form instanceof HTMLFormElement)) return;
  event.preventDefault();
  if (!form.reportValidity()) return;
  const values = formToObject(form);
  if (form.id === 'login-form') return submitLogin(form, values);
  if (form.id === 'task-form') return submitTask(form, values);
  if (form.id === 'block-form') return submitBlock(form, values);
  if (form.id === 'comment-form') return submitComment(form, values);
  if (form.id === 'profile-form') return submitProfile(form, values);
  if (form.id === 'preferences-form') return submitPreferences(form);
  if (form.id === 'invite-form') return submitInvite(form, values);
  if (form.id === 'department-form') return submitDepartment(form, values);
  if (form.id === 'project-form') return submitProject(form, values);
  if (form.id === 'calendar-event-form') return submitCalendarEvent(form, values);
  if (form.id === 'forgot-form') return submitForgot(form, values);
  if (form.id === 'operations-form') return submitOperation(form, values);
}

async function submitOperation(form, values) {
  setFormBusy(form,true);
  try {
    await api.createOperation(form.dataset.resource,values);
    const payload=await api.operations();
    state.operations=payload.operations||payload.data?.operations;
    render(); toast('Command center updated','success');
  } catch(error) { setFormBusy(form,false); toast(errorMessage(error),'error'); }
}

function handleChange(event) {
  const control = event.target;
  if (control.matches('[data-action="switch-persona"]')) {
    const targetUser = state.data?.users?.find((u) => String(u.id) === String(control.value)) || 
      (window.__EMBEDDED_BOOTSTRAP__?.users?.find((u) => String(u.id) === String(control.value)));
    if (targetUser) {
      try { localStorage.setItem('sapphire_preview_persona', control.value); } catch {}
      state.data.user = userFrom(targetUser);
      state.sessionUser = state.data.user;
      render();
      toast(`Simulating view for ${targetUser.name} (${targetUser.title || targetUser.role})`, 'info');
    }
    return;
  }
  if (control.matches('[data-filter-select]')) {
    state.filters[control.dataset.filterSelect] = control.value;
    render();
    return;
  }
  if (control.matches('[data-presence]')) {
    updatePresence(control.value);
    return;
  }
  if (control.matches('[data-user-role]')) {
    updateUserField(control.dataset.userRole, { role: control.value }, 'Member role updated');
    return;
  }
  if (control.matches('[data-user-department]')) {
    updateUserField(control.dataset.userDepartment, { departmentId: control.value || null }, 'Member department updated');
    return;
  }
  if (control.matches('[data-user-active]')) {
    updateUserField(control.dataset.userActive, { active: control.value === 'true' }, control.value === 'true' ? 'Member account activated' : 'Member account deactivated');
  }
}

function handleInput(event) {
  const input = event.target;
  if (input.id === 'global-search-input') {
    state.ui.searchQuery = input.value;
    state.ui.searchResults = input.value.trim() ? localSearch(input.value.trim()) : null;
    const results = document.querySelector('.command-results');
    if (results) results.innerHTML = renderSearchResults(state.ui.searchResults, input.value.trim());
    clearTimeout(searchTimer);
    if (input.value.trim().length >= 2) searchTimer = window.setTimeout(() => performSearch(input.value.trim()), 260);
    return;
  }
  if (input.dataset?.action === 'search-leads-input') {
    state.filters.leadsQuery = input.value;
    const position = input.selectionStart;
    render();
    focusAfterRender('[data-action="search-leads-input"]', position);
    return;
  }
  if (input.matches('[data-filter-input]')) {
    const key = input.dataset.filterInput;
    state.filters[key] = input.value;
    const position = input.selectionStart;
    render();
    focusAfterRender(`#${input.id}`, position);
  }
}

function handleKeydown(event) {
  if (state.ui.search && ['ArrowDown', 'ArrowUp'].includes(event.key)) {
    const results = [...document.querySelectorAll('.command-result')];
    if (!results.length) return;
    event.preventDefault();
    const current = results.indexOf(document.activeElement);
    const next = event.key === 'ArrowDown'
      ? (current + 1 + results.length) % results.length
      : (current <= 0 ? results.length - 1 : current - 1);
    results[next].focus();
    return;
  }
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    if (state.auth !== 'ready') return;
    state.ui.search = true;
    state.ui.notifications = false;
    render();
    focusAfterRender('#global-search-input');
    return;
  }
  if (event.key === 'Escape') {
    if (state.ui.modal) state.ui.modal = null;
    else if (state.ui.taskId) state.ui.taskId = null;
    else if (state.ui.search) state.ui.search = false;
    else if (state.ui.notifications) state.ui.notifications = false;
    else if (state.ui.sidebar) state.ui.sidebar = false;
    else return;
    render();
  }
}

function focusAfterRender(selector, position = null) {
  requestAnimationFrame(() => {
    const element = document.querySelector(selector);
    if (!element) return;
    element.focus();
    if (position !== null && element.setSelectionRange) element.setSelectionRange(position, position);
  });
}

function setFormBusy(form, busy) {
  form?.setAttribute('aria-busy', String(busy));
  form?.querySelectorAll('button[type="submit"]').forEach((button) => { button.disabled = busy; });
}

async function refreshAfterMutation() {
  const payload = await api.bootstrap();
  state.data = normalizeBootstrap(payload, state.sessionUser);
  state.sessionUser = state.data.user;
  state.pageError = null;
}

async function submitLogin(form, values) {
  state.ui.busy = 'login';
  state.authError = '';
  render();
  try {
    const response = await api.login({ email: values.email.trim(), password: values.password, remember: values.remember === 'on' });
    state.sessionUser = userFrom(response?.user || response?.data?.user || response);
    await loadWorkspace();
  } catch (error) {
    state.ui.busy = '';
    state.authError = errorMessage(error);
    render();
    focusAfterRender('#login-form input[name="email"]');
  }
}

async function logout() {
  try {
    await api.logout();
  } catch (error) {
    if (!isUnauthorized(error)) {
      toast(errorMessage(error), 'error');
      return;
    }
  }
  disconnectEvents();
  state.auth = 'signed-out';
  state.data = null;
  state.sessionUser = null;
  state.ui = { ...state.ui, modal: null, taskId: null, search: false, notifications: false, busy: '', toasts: [] };
  render();
}

async function submitTask(form, values) {
  const id = form.dataset.taskId;
  if (!id && normalizeStatus(values.status) === 'blocked') {
    toast('Create the task first, then use Block task to record the blocker reason.', 'error');
    return;
  }
  const task = {
    title: values.title.trim(),
    description: values.description.trim(),
    ownerId: values.ownerId || currentUser().id,
    priority: values.priority,
    plannedDate: values.plannedDate || null,
    deadline: values.deadline || null,
    departmentId: values.departmentId || null,
    projectId: values.projectId || null,
    status: values.status,
    estimateMinutes: values.estimateMinutes ? Number(values.estimateMinutes) : null,
  };
  state.ui.busy = 'task';
  setFormBusy(form, true);
  try {
    if (id) await api.updateTask(id, task);
    else await api.createTask(task);
    state.ui.modal = null;
    state.ui.busy = '';
    await refreshAfterMutation();
    render();
    toast(id ? 'Task updated' : 'Task created', 'success');
  } catch (error) {
    state.ui.busy = '';
    setFormBusy(form, false);
    toast(errorMessage(error), 'error');
  }
}

async function submitBlock(form, values) {
  state.ui.busy = 'block';
  setFormBusy(form, true);
  try {
    await api.taskStatus(form.dataset.taskId, 'blocked', values.reason.trim());
    state.ui.modal = null;
    state.ui.busy = '';
    await refreshAfterMutation();
    render();
    toast('Blocker raised and shared with the team', 'success');
  } catch (error) {
    state.ui.busy = '';
    setFormBusy(form, false);
    toast(errorMessage(error), 'error');
  }
}

async function changeTaskStatus(id, status) {
  if (!id || !status || state.ui.busy) return;
  state.ui.busy = `status-${id}`;
  try {
    await api.taskStatus(id, status);
    if (status === 'archived') state.ui.taskId = null;
    await refreshAfterMutation();
    state.ui.busy = '';
    render();
    toast(status === 'completed' ? 'Task completed' : status === 'archived' ? 'Task archived' : `Task moved to ${statusLabel(status)}`, 'success');
  } catch (error) {
    state.ui.busy = '';
    toast(errorMessage(error), 'error');
  }
}

async function openTask(id) {
  if (!id) return;
  state.ui.modal = null;
  state.ui.search = false;
  state.ui.notifications = false;
  state.ui.taskId = id;
  state.ui.taskError = null;
  state.ui.taskLoading = true;
  render();
  await loadTaskDetail(id);
}

async function loadTaskDetail(id, { renderAfter = true } = {}) {
  if (!id) return;
  state.ui.taskLoading = true;
  state.ui.taskError = null;
  try {
    const payload = await api.taskDetail(id);
    const source = payload?.data || payload || {};
    const rawTask = source.task || source;
    const detail = taskFrom({
      ...rawTask,
      comments: source.comments || rawTask.comments || [],
    });
    const index = state.data.tasks.findIndex((task) => String(task.id) === String(id));
    if (index >= 0) state.data.tasks[index] = { ...state.data.tasks[index], ...detail };
    else state.data.tasks.unshift(detail);
  } catch (error) {
    state.ui.taskError = error;
  } finally {
    state.ui.taskLoading = false;
    if (renderAfter && String(state.ui.taskId) === String(id)) render();
  }
}

async function submitComment(form, values) {
  state.ui.busy = 'comment';
  setFormBusy(form, true);
  try {
    await api.addComment(form.dataset.taskId, values.body.trim());
    await refreshAfterMutation();
    state.ui.taskId = form.dataset.taskId;
    await loadTaskDetail(form.dataset.taskId, { renderAfter: false });
    state.ui.busy = '';
    render();
    focusAfterRender('#comment-form textarea');
    toast('Comment added', 'success');
  } catch (error) {
    state.ui.busy = '';
    setFormBusy(form, false);
    toast(errorMessage(error), 'error');
  }
}

async function submitProfile(form, values) {
  state.ui.busy = 'profile';
  setFormBusy(form, true);
  try {
    await Promise.all([
      api.updateProfile({ name: values.name.trim(), ...(values.email ? { email: values.email.trim() } : {}) }),
      api.updatePresence(values.presence),
    ]);
    await refreshAfterMutation();
    state.ui.busy = '';
    render();
    toast('Profile updated', 'success');
  } catch (error) {
    state.ui.busy = '';
    setFormBusy(form, false);
    toast(errorMessage(error), 'error');
  }
}

async function submitPreferences(form) {
  const values = Object.fromEntries([
    ...[...form.querySelectorAll('input[type="checkbox"]')].map((input) => [input.name, input.checked]),
    ...[...form.querySelectorAll('select')].map((select) => [select.name, select.value]),
  ]);
  state.ui.busy = 'preferences';
  setFormBusy(form, true);
  try {
    await api.updatePreferences(values);
    state.data.preferences = { ...state.data.preferences, ...values };
    state.ui.busy = '';
    render();
    toast('Notification preferences saved', 'success');
  } catch (error) {
    state.ui.busy = '';
    setFormBusy(form, false);
    toast(errorMessage(error), 'error');
  }
}

async function submitInvite(form, values) {
  state.ui.busy = 'invite';
  setFormBusy(form, true);
  try {
    const response = await api.inviteUser({ name: values.name.trim(), email: values.email.trim(), role: values.role, departmentId: values.departmentId || null });
    state.ui.busy = '';
    await refreshAfterMutation();
    const temporaryPassword = response?.temporaryPassword || response?.data?.temporaryPassword;
    state.ui.modal = temporaryPassword ? { type: 'credentials', email: values.email.trim(), password: temporaryPassword } : null;
    render();
    toast(temporaryPassword ? 'Member account created' : `Invitation created for ${values.email}`, 'success');
  } catch (error) {
    state.ui.busy = '';
    setFormBusy(form, false);
    toast(errorMessage(error), 'error');
  }
}

async function submitDepartment(form, values) {
  state.ui.busy = 'department';
  setFormBusy(form, true);
  try {
    await api.createDepartment({ name: values.name.trim(), description: values.description.trim() });
    state.ui.modal = null;
    state.ui.busy = '';
    await refreshAfterMutation();
    render();
    toast('Department created', 'success');
  } catch (error) {
    state.ui.busy = '';
    setFormBusy(form, false);
    toast(errorMessage(error), 'error');
  }
}

async function submitProject(form, values) {
  const id = form.dataset.projectId;
  const project = { name: values.name.trim(), projectKey: values.projectKey.trim().toUpperCase(), description: values.description.trim(), ownerId: values.ownerId, departmentId: values.departmentId || null, dueDate: values.dueDate || null, status: values.status, health: values.health };
  state.ui.busy = 'project';
  setFormBusy(form, true);
  try {
    if (id) await api.updateProject(id, project);
    else await api.createProject(project);
    state.ui.modal = null;
    state.ui.busy = '';
    await refreshAfterMutation();
    render();
    toast(id ? 'Project updated' : 'Project created', 'success');
  } catch (error) {
    state.ui.busy = '';
    setFormBusy(form, false);
    toast(errorMessage(error), 'error');
  }
}

async function submitCalendarEvent(form, values) {
  const startsAt = new Date(`${values.date}T${values.startTime}`);
  const endsAt = new Date(`${values.date}T${values.endTime}`);
  if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime()) || endsAt <= startsAt) {
    toast('Choose an end time after the event starts.', 'error');
    form.querySelector('[name="endTime"]')?.focus();
    return;
  }
  const attendeeIds = [...form.querySelectorAll('input[name="attendeeIds"]:checked')].map((input) => input.value);
  state.ui.busy = 'calendar-event';
  setFormBusy(form, true);
  try {
    await api.createCalendarEvent({
      title: values.title.trim(),
      description: values.description?.trim() || '',
      eventType: values.eventType,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      location: values.location?.trim() || '',
      meetingUrl: values.meetingUrl?.trim() || '',
      projectId: values.projectId || null,
      attendeeIds,
    });
    state.ui.modal = null;
    state.ui.busy = '';
    state.calendarCache.clear();
    await refreshAfterMutation();
    render();
    ensureCalendar();
    toast('Calendar event scheduled', 'success');
  } catch (error) {
    state.ui.busy = '';
    setFormBusy(form, false);
    toast(errorMessage(error), 'error');
  }
}

async function submitForgot(form, values) {
  state.ui.busy = 'forgot';
  setFormBusy(form, true);
  try {
    await api.request('/api/auth/forgot-password', { method: 'POST', body: { email: values.email.trim() } });
    state.ui.modal = null;
    state.ui.busy = '';
    render();
    toast('If that account exists, recovery instructions have been sent.', 'success');
  } catch (error) {
    state.ui.busy = '';
    setFormBusy(form, false);
    toast(errorMessage(error), 'error');
  }
}

async function updatePresence(presence) {
  try {
    await api.updatePresence(presence);
    state.data.user.presence = normalizePresence(presence);
    state.sessionUser = state.data.user;
    render();
    toast(`Presence set to ${presenceLabel(presence)}`, 'success');
  } catch (error) {
    toast(errorMessage(error), 'error');
    render();
  }
}

async function updateUserField(id, changes, successMessage) {
  if (!canManageUsers()) return;
  try {
    await api.updateUser(id, changes);
    await refreshAfterMutation();
    render();
    toast(successMessage, 'success');
  } catch (error) {
    toast(errorMessage(error), 'error');
    render();
  }
}

async function performSearch(query) {
  if (!state.ui.search || query !== state.ui.searchQuery.trim()) return;
  state.ui.searchLoading = true;
  const results = document.querySelector('.command-results');
  if (results) results.innerHTML = renderSearchLoading();
  try {
    const payload = await api.search(query);
    if (query !== state.ui.searchQuery.trim()) return;
    state.ui.searchResults = normalizeSearchResults(payload);
  } catch (error) {
    if (query !== state.ui.searchQuery.trim()) return;
    state.ui.searchResults = localSearch(query);
    toast(errorMessage(error), 'error');
  } finally {
    state.ui.searchLoading = false;
    const current = document.querySelector('.command-results');
    if (current) current.innerHTML = renderSearchResults(state.ui.searchResults, state.ui.searchQuery.trim());
  }
}

function openSearchResult(control) {
  const type = control.dataset.resultType;
  const id = control.dataset.resultId;
  state.ui.search = false;
  if (type === 'tasks' || type === 'comments') {
    return openTask(id);
  }
  const route = type === 'users' ? 'people' : type;
  location.hash = `#/${route}/${encodeURIComponent(id)}`;
}

async function openNotification(control) {
  const id = control.dataset.notificationId;
  try {
    await api.readNotification(id);
    const notification = state.data.notifications.find((item) => String(item.id) === String(id));
    if (notification) notification.read = true;
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
  state.ui.notifications = false;
  const type = control.dataset.targetType.toLowerCase();
  const targetId = control.dataset.targetId;
  if (type.includes('task') || (!type && targetId)) {
    openTask(targetId);
  } else if (type.includes('project')) location.hash = `#/projects/${encodeURIComponent(targetId)}`;
  else if (type.includes('user') || type.includes('person')) location.hash = `#/people/${encodeURIComponent(targetId)}`;
  else render();
}

async function markAllRead() {
  try {
    await api.readAllNotifications();
    state.data.notifications.forEach((notification) => { notification.read = true; });
    render();
    toast('All notifications marked read', 'success');
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

async function generateReport(period) {
  if (!canGenerateReports()) return toast('You do not have permission to generate reports.', 'error');
  if (state.ui.busy) return;
  state.ui.busy = 'report';
  render();
  try {
    await api.generateReport(period);
    await refreshAfterMutation();
    state.filters.reportPeriod = period;
    state.ui.busy = '';
    if (state.route.name !== 'reports') location.hash = '#/reports';
    else render();
    toast(`${period[0].toUpperCase() + period.slice(1)} report generated`, 'success');
  } catch (error) {
    state.ui.busy = '';
    render();
    toast(errorMessage(error), 'error');
  }
}

async function exportReport(id) {
  try {
    await api.exportReport(id);
    toast('Report downloaded', 'success');
  } catch (error) {
    toast(errorMessage(error), 'error');
  }
}

function reportText(report) {
  const sections = [report.title || 'Sapphire OS report', report.summary || report.overview || report.content || ''];
  [['Wins', report.wins || report.highlights], ['Blockers', report.blockers], ['Priorities', report.priorities || report.nextSteps || report.next_steps]].forEach(([label, items]) => {
    if (!items) return;
    const list = Array.isArray(items) ? items : [items];
    sections.push(`${label}:\n${list.map((item) => `- ${typeof item === 'string' ? item : item.title || item.text}`).join('\n')}`);
  });
  return sections.filter(Boolean).join('\n\n');
}

function copyReport(id) {
  const report = state.data.reports.find((item) => String(item.id) === String(id));
  if (!report) return toast('Report unavailable', 'error');
  return copyText(reportText(report), 'Report summary copied');
}

async function copyText(text, successMessage) {
  try {
    if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(text);
    else {
      const textarea = document.createElement('textarea');
      textarea.value = text;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.append(textarea);
      textarea.select();
      document.execCommand('copy');
      textarea.remove();
    }
    toast(successMessage, 'success');
  } catch {
    toast('Could not copy to the clipboard', 'error');
  }
}

async function exportBackup(month) {
  if (!canManageBackups()) return toast('You do not have permission to export workspace data.', 'error');
  state.ui.busy = 'backup';
  render();
  try {
    await api.exportBackup(month);
    toast('Monthly workspace archive downloaded', 'success');
  } catch (error) {
    toast(errorMessage(error), 'error');
  } finally {
    state.ui.busy = '';
    render();
  }
}

async function loadAudit() {
  if (!canReadAudit() || state.auditLoaded || state.ui.auditLoading) return;
  state.ui.auditLoading = true;
  render();
  try {
    const payload = await api.audit();
    const source = payload?.data || payload || {};
    state.data.audit = source.audit || source.events || [];
    state.auditLoaded = true;
  } catch (error) {
    toast(errorMessage(error), 'error');
  } finally {
    state.ui.auditLoading = false;
    if (state.route.name === 'settings' && state.filters.settingsTab === 'audit') render();
  }
}

function ensureRouteData() {
  if (state.route.name === 'leads') ensureLeads();
  if (state.route.name === 'calendar') ensureContentCalendar();
  if (state.route.name === 'operations') ensureOperations();
  if (state.route.name === 'swarm') ensureSwarm();
  if (state.route.name === 'settings' && state.filters.settingsTab === 'audit') loadAudit();
  if (state.ui.taskId) loadTaskDetail(state.ui.taskId);
}

async function ensureLeads() {
  try {
    const payload = await api.leads({
      niche: state.filters.leadsNiche,
      stage: state.filters.leadsStage,
      q: state.filters.leadsQuery,
    });
    state.leadsData = payload;
    if (state.route.name === 'leads') render();
  } catch (error) {
    state.pageError = error;
    toast(errorMessage(error), 'error');
  }
}

async function ensureContentCalendar() {
  try {
    const payload = await api.contentCalendar({
      channel: state.filters.calendarChannel,
    });
    state.contentCalendarData = payload;
    if (state.route.name === 'calendar') render();
  } catch (error) {
    state.pageError = error;
    toast(errorMessage(error), 'error');
  }
}

async function ensureSwarm() {
  try {
    const payload = await api.swarm();
    state.swarm = payload;
    if (state.route.name === 'swarm') render();
  } catch (error) {
    state.pageError = error;
    toast(errorMessage(error), 'error');
  }
}

async function ensureOperations() {
  try {
    const payload=await api.operations();
    state.operations=payload.operations||payload.data?.operations;
    if(state.route.name==='operations') render();
  } catch(error) { state.pageError=error; toast(errorMessage(error),'error'); }
}

async function ensureCalendar() {
  const cursor = state.calendarCursor;
  const key = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}`;
  if (state.calendarCache.has(key) || state.ui.calendarLoading) return;
  state.ui.calendarLoading = true;
  const panel = document.querySelector('.calendar-panel');
  panel?.classList.add('is-loading');
  try {
    const payload = await api.calendar(key);
    const source = payload?.data || payload || {};
    state.calendarCache.set(key, Array.isArray(source) ? source : source.events || source.calendarEvents || []);
    state.pageError = null;
  } catch (error) {
    state.pageError = error;
    toast(errorMessage(error), 'error');
  } finally {
    state.ui.calendarLoading = false;
    if (state.route.name === 'calendar') render();
  }
}

if (state.route.query.task) state.ui.taskId = state.route.query.task;
start();
