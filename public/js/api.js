export class ApiError extends Error {
  constructor(message, status = 0, details = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.details = details;
  }
}

function queryString(values = {}) {
  const query = new URLSearchParams();
  Object.entries(values).forEach(([key, value]) => {
    if (value !== undefined && value !== null && value !== '') query.set(key, value);
  });
  const text = query.toString();
  return text ? `?${text}` : '';
}

function titleCaseEnum(value = '') {
  return String(value)
    .replaceAll('-', ' ')
    .replaceAll('_', ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

function serializeTask(task) {
  return {
    ...task,
    ...(task.status ? { status: titleCaseEnum(task.status) } : {}),
    ...(task.priority ? { priority: titleCaseEnum(task.priority) } : {}),
  };
}

function serializeProject(project) {
  return {
    ...project,
    ...(project.status ? { status: titleCaseEnum(project.status) } : {}),
    ...(project.health ? { health: titleCaseEnum(project.health) } : {}),
  };
}

async function request(path, options = {}) {
  const headers = new Headers(options.headers || {});
  const hasBody = options.body !== undefined && options.body !== null;
  if (hasBody && !(options.body instanceof FormData) && !(options.body instanceof Blob)) {
    headers.set('Content-Type', 'application/json');
  }
  headers.set('Accept', 'application/json');

  let response;
  try {
    response = await fetch(path, {
      ...options,
      credentials: 'same-origin',
      headers,
      body:
        hasBody && headers.get('Content-Type') === 'application/json'
          ? JSON.stringify(options.body)
          : options.body,
    });
  } catch (error) {
    throw new ApiError('Sapphire OS could not reach the server. Check your connection and try again.', 0, error);
  }

  const contentType = response.headers.get('content-type') || '';
  let payload = null;
  if (response.status !== 204) {
    try {
      payload = contentType.includes('application/json')
        ? await response.json()
        : await response.text();
    } catch {
      payload = null;
    }
  }

  if (!response.ok) {
    const message =
      payload?.error?.message || payload?.message || (typeof payload?.error === 'string' && payload.error) || (typeof payload === 'string' && payload) || `Request failed (${response.status})`;
    throw new ApiError(message, response.status, payload?.error?.details || payload?.details || payload);
  }

  return payload;
}

async function download(path, suggestedName) {
  let response;
  try {
    response = await fetch(path, { credentials: 'same-origin' });
  } catch (error) {
    throw new ApiError('The export could not be downloaded. Check your connection and try again.', 0, error);
  }
  if (!response.ok) {
    let payload = null;
    try {
      payload = await response.json();
    } catch {
      // The response may not be JSON.
    }
    throw new ApiError(payload?.error?.message || payload?.message || (typeof payload?.error === 'string' && payload.error) || `Export failed (${response.status})`, response.status, payload?.error?.details || payload);
  }
  const blob = await response.blob();
  const disposition = response.headers.get('content-disposition') || '';
  const match = disposition.match(/filename\*?=(?:UTF-8''|["'])?([^"';]+)/i);
  const filename = match ? decodeURIComponent(match[1]) : suggestedName;
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

export const api = {
  request,

  async session() {
    try {
      return await request('/api/session');
    } catch (error) {
      if (window.__EMBEDDED_BOOTSTRAP__) {
        return { user: window.__EMBEDDED_BOOTSTRAP__.user, permissions: window.__EMBEDDED_BOOTSTRAP__.permissions };
      }
      if (error instanceof ApiError && error.status === 404) return request('/api/auth/me');
      throw error;
    }
  },

  login(credentials) {
    return request('/api/auth/login', { method: 'POST', body: credentials });
  },

  logout() {
    return request('/api/auth/logout', { method: 'POST' });
  },

  bootstrap() {
    if (window.__EMBEDDED_BOOTSTRAP__) return window.__EMBEDDED_BOOTSTRAP__;
    return request('/api/bootstrap');
  },

  operations() {
    if (window.__EMBEDDED_OPERATIONS__) return window.__EMBEDDED_OPERATIONS__;
    return request('/api/operations');
  },
  createOperation(resource, record) { return request(`/api/operations/${resource}`, { method: 'POST', body: record }); },
  swarm() {
    if (window.__EMBEDDED_SWARM__) return window.__EMBEDDED_SWARM__;
    return request('/api/swarm');
  },
  leads(params = {}) {
    if (window.__EMBEDDED_LEADS__) return window.__EMBEDDED_LEADS__;
    return request(`/api/leads${queryString(params)}`);
  },
  updateLead(id, updates) { return request(`/api/leads/${encodeURIComponent(id)}`, { method: 'PATCH', body: updates }); },
  contentCalendar(params = {}) {
    if (window.__EMBEDDED_CALENDAR__) return window.__EMBEDDED_CALENDAR__;
    return request(`/api/content-calendar${queryString(params)}`);
  },

  createTask(task) {
    return request('/api/tasks', { method: 'POST', body: serializeTask(task) });
  },

  taskDetail(id) {
    return request(`/api/tasks/${encodeURIComponent(id)}`);
  },

  updateTask(id, task) {
    return request(`/api/tasks/${encodeURIComponent(id)}`, { method: 'PATCH', body: serializeTask(task) });
  },

  deleteTask(id) {
    return request(`/api/tasks/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  taskStatus(id, status, reason = '') {
    if (window.__EMBEDDED_BOOTSTRAP__) {
      const task = window.__EMBEDDED_BOOTSTRAP__.tasks?.find((t) => String(t.id) === String(id));
      if (task) {
        task.status = titleCaseEnum(status);
        task.blockedReason = reason;
      }
      return Promise.resolve({ task, success: true });
    }
    return request(`/api/tasks/${encodeURIComponent(id)}/status`, {
      method: 'POST',
      body: { status: titleCaseEnum(status), reason },
    });
  },

  addComment(taskId, body) {
    return request(`/api/tasks/${encodeURIComponent(taskId)}/comments`, {
      method: 'POST',
      body: { body },
    });
  },

  search(query) {
    return request(`/api/search${queryString({ q: query })}`);
  },

  notifications() {
    return request('/api/notifications');
  },

  readNotification(id) {
    return request(`/api/notifications/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: { read: true },
    });
  },

  readAllNotifications() {
    return request('/api/notifications/read-all', { method: 'PATCH', body: {} });
  },

  calendar(month) {
    return request(`/api/calendar${queryString({ month })}`);
  },

  createCalendarEvent(event) {
    return request('/api/calendar', {
      method: 'POST',
      body: { ...event, eventType: titleCaseEnum(event.eventType || 'Meeting') },
    });
  },

  generateReport(period, departmentId = null) {
    return request('/api/reports/generate', {
      method: 'POST',
      body: { period, departmentId },
    });
  },

  exportReport(id) {
    return download(`/api/reports/${encodeURIComponent(id)}/export?format=csv`, `sapphire-report-${id}.csv`);
  },

  updateProfile(profile) {
    return request('/api/me', { method: 'PATCH', body: profile });
  },

  updatePreferences(preferences) {
    return request('/api/me/preferences', { method: 'PATCH', body: preferences });
  },

  updatePresence(status) {
    return request('/api/presence', { method: 'POST', body: { availability: titleCaseEnum(status) } });
  },

  inviteUser(user) {
    return request('/api/users/invite', { method: 'POST', body: user });
  },

  updateUser(id, changes) {
    return request(`/api/users/${encodeURIComponent(id)}`, { method: 'PATCH', body: changes });
  },

  createDepartment(department) {
    return request('/api/departments', { method: 'POST', body: department });
  },

  createProject(project) {
    return request('/api/projects', { method: 'POST', body: serializeProject(project) });
  },

  updateProject(id, changes) {
    return request(`/api/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body: serializeProject(changes) });
  },

  audit() {
    return request('/api/audit?limit=200');
  },

  exportBackup(month) {
    return download(`/api/backups/export${queryString({ month })}`, `sapphire-os-${month}.json`);
  },
};
