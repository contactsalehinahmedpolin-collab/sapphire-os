import { newId, nowIso } from './db.mjs';

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value || '') && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

function isoDate(date) {
  return date.toISOString().slice(0, 10);
}

export function reportRange(periodType, anchor = isoDate(new Date())) {
  if (!['daily', 'weekly', 'monthly'].includes(periodType)) throw new Error('Unsupported report period');
  if (!validDate(anchor)) throw new Error('Invalid report anchor date');
  const point = new Date(`${anchor}T12:00:00Z`);
  let start = new Date(point);
  let end = new Date(point);
  if (periodType === 'weekly') {
    const dayFromMonday = (point.getUTCDay() + 6) % 7;
    start.setUTCDate(point.getUTCDate() - dayFromMonday);
    end = new Date(start);
    end.setUTCDate(start.getUTCDate() + 6);
  } else if (periodType === 'monthly') {
    start = new Date(Date.UTC(point.getUTCFullYear(), point.getUTCMonth(), 1, 12));
    end = new Date(Date.UTC(point.getUTCFullYear(), point.getUTCMonth() + 1, 0, 12));
  }
  return { start: isoDate(start), end: isoDate(end) };
}

export function collectReportMetrics(db, start, end) {
  const taskCounts = db.prepare(`
    SELECT
      COUNT(*) AS total,
      SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN status = 'Blocked' THEN 1 ELSE 0 END) AS blocked,
      SUM(CASE WHEN status NOT IN ('Completed', 'Cancelled', 'Archived') THEN 1 ELSE 0 END) AS active,
      SUM(CASE WHEN deadline < date('now') AND status NOT IN ('Completed', 'Cancelled', 'Archived') THEN 1 ELSE 0 END) AS overdue
    FROM tasks
    WHERE date(created_at) <= ? AND (archived_at IS NULL OR date(archived_at) >= ?)
  `).get(end, start);
  const completedDuringPeriod = db.prepare(`
    SELECT COUNT(*) AS count FROM tasks
    WHERE completed_at IS NOT NULL AND date(completed_at) BETWEEN ? AND ?
  `).get(start, end).count;
  const createdDuringPeriod = db.prepare(`
    SELECT COUNT(*) AS count FROM tasks WHERE date(created_at) BETWEEN ? AND ?
  `).get(start, end).count;
  const activityCount = db.prepare(`
    SELECT COUNT(*) AS count FROM activity_events WHERE date(created_at) BETWEEN ? AND ?
  `).get(start, end).count;
  const dailyUpdates = db.prepare(`
    SELECT COUNT(*) AS count, COUNT(DISTINCT user_id) AS contributors
    FROM daily_updates WHERE update_date BETWEEN ? AND ?
  `).get(start, end);
  const departments = db.prepare(`
    SELECT d.id, d.name,
      COUNT(t.id) AS total,
      SUM(CASE WHEN t.status = 'Completed' THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN t.status = 'Blocked' THEN 1 ELSE 0 END) AS blocked,
      SUM(CASE WHEN t.deadline < date('now') AND t.status NOT IN ('Completed', 'Cancelled', 'Archived') THEN 1 ELSE 0 END) AS overdue
    FROM departments d
    LEFT JOIN tasks t ON t.department_id = d.id AND date(t.created_at) <= ?
    GROUP BY d.id ORDER BY completed DESC, d.name
  `).all(end).map((row) => ({
    ...row,
    total: Number(row.total || 0),
    completed: Number(row.completed || 0),
    blocked: Number(row.blocked || 0),
    overdue: Number(row.overdue || 0),
  }));
  const contributors = db.prepare(`
    SELECT u.id, u.name, u.title, d.name AS department,
      COUNT(t.id) AS completed,
      COALESCE(SUM(t.estimate_minutes), 0) AS completedMinutes
    FROM users u
    LEFT JOIN departments d ON d.id = u.department_id
    LEFT JOIN tasks t ON t.owner_id = u.id AND t.completed_at IS NOT NULL
      AND date(t.completed_at) BETWEEN ? AND ?
    WHERE u.active = 1
    GROUP BY u.id
    HAVING completed > 0
    ORDER BY completed DESC, completedMinutes DESC, u.name
    LIMIT 10
  `).all(start, end).map((row) => ({
    ...row,
    completed: Number(row.completed),
    completedMinutes: Number(row.completedMinutes),
  }));
  const blockers = db.prepare(`
    SELECT t.id, t.title, t.blocked_reason AS blockedReason, t.deadline,
      u.name AS ownerName, d.name AS departmentName
    FROM tasks t
    JOIN users u ON u.id = t.owner_id
    LEFT JOIN departments d ON d.id = t.department_id
    WHERE t.status = 'Blocked'
    ORDER BY CASE WHEN t.deadline IS NULL THEN 1 ELSE 0 END, t.deadline
  `).all();
  const projectsAtRisk = db.prepare(`
    SELECT id, name, project_key AS projectKey, health, progress, due_date AS dueDate
    FROM projects WHERE status = 'Active' AND health IN ('At Risk', 'Off Track')
    ORDER BY CASE health WHEN 'Off Track' THEN 0 ELSE 1 END, due_date
  `).all();

  const total = Number(taskCounts.total || 0);
  const completed = Number(taskCounts.completed || 0);
  return {
    period: { start, end },
    tasks: {
      total,
      completed,
      active: Number(taskCounts.active || 0),
      blocked: Number(taskCounts.blocked || 0),
      overdue: Number(taskCounts.overdue || 0),
      createdDuringPeriod: Number(createdDuringPeriod),
      completedDuringPeriod: Number(completedDuringPeriod),
      completionRate: total ? Math.round((completed / total) * 100) : 0,
    },
    activityCount: Number(activityCount),
    dailyUpdates: Number(dailyUpdates.count || 0),
    dailyUpdateContributors: Number(dailyUpdates.contributors || 0),
    departments,
    contributors,
    blockers,
    projectsAtRisk,
  };
}

export function deterministicSummary(periodType, metrics) {
  const label = periodType[0].toUpperCase() + periodType.slice(1);
  const lines = [
    `${label} operating summary for ${metrics.period.start}${metrics.period.end === metrics.period.start ? '' : ` to ${metrics.period.end}`}.`,
    `${metrics.tasks.completedDuringPeriod} task${metrics.tasks.completedDuringPeriod === 1 ? '' : 's'} completed and ${metrics.tasks.createdDuringPeriod} created during the period.`,
    `Current workload: ${metrics.tasks.active} active, ${metrics.tasks.blocked} blocked, and ${metrics.tasks.overdue} overdue.`,
    `${metrics.dailyUpdateContributors} team member${metrics.dailyUpdateContributors === 1 ? '' : 's'} submitted ${metrics.dailyUpdates} daily update${metrics.dailyUpdates === 1 ? '' : 's'}.`,
  ];
  if (metrics.projectsAtRisk.length) {
    lines.push(`Attention needed: ${metrics.projectsAtRisk.map((project) => project.name).join(', ')} ${metrics.projectsAtRisk.length === 1 ? 'is' : 'are'} at risk.`);
  }
  if (metrics.blockers.length) {
    lines.push(`Priority blockers: ${metrics.blockers.slice(0, 3).map((task) => `${task.title} (${task.ownerName})`).join('; ')}.`);
  } else {
    lines.push('No active task blockers are recorded.');
  }
  return lines.join(' ');
}

async function openAiSummary(config, periodType, metrics, fallback) {
  if (!config.openAiApiKey) return { summary: fallback, source: 'deterministic', providerError: '' };
  try {
    const response = await fetch(`${config.openAiBaseUrl}/responses`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${config.openAiApiKey}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: config.openAiModel,
        instructions: 'You are Sapphire Lead’s COO analyst. Write a concise factual operating summary. Do not invent data, judge employees, or expose sensitive identifiers. Highlight outcomes, blockers, overdue work, project risk, and the next management action.',
        input: `Create a ${periodType} report from this JSON:\n${JSON.stringify(metrics)}`,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) throw new Error(`OpenAI request failed (${response.status})`);
    const payload = await response.json();
    const summary = payload.output_text
      || payload.output?.flatMap((item) => item.content || []).find((item) => item.type === 'output_text')?.text;
    if (!summary || typeof summary !== 'string') throw new Error('OpenAI response did not contain output text');
    return { summary: summary.trim(), source: `openai:${config.openAiModel}`, providerError: '' };
  } catch (error) {
    return { summary: fallback, source: 'deterministic', providerError: String(error.message || error).slice(0, 300) };
  }
}

export async function generateReport(db, config, { periodType, anchor, generatedBy }) {
  const { start, end } = reportRange(periodType, anchor);
  const metrics = collectReportMetrics(db, start, end);
  const fallback = deterministicSummary(periodType, metrics);
  const generated = await openAiSummary(config, periodType, metrics, fallback);
  const report = {
    id: newId('rpt'),
    periodType,
    periodStart: start,
    periodEnd: end,
    title: `${periodType[0].toUpperCase() + periodType.slice(1)} report · ${start}${end === start ? '' : ` — ${end}`}`,
    summary: generated.summary,
    metrics,
    source: generated.source,
    providerError: generated.providerError,
    generatedBy,
    createdAt: nowIso(),
  };
  db.prepare(`INSERT INTO reports
    (id, period_type, period_start, period_end, title, summary, metrics_json, source, provider_error, generated_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(report.id, report.periodType, report.periodStart, report.periodEnd, report.title,
      report.summary, JSON.stringify(report.metrics), report.source, report.providerError,
      report.generatedBy, report.createdAt);
  return report;
}

export function hydrateReport(row) {
  if (!row) return null;
  return {
    id: row.id,
    periodType: row.period_type ?? row.periodType,
    periodStart: row.period_start ?? row.periodStart,
    periodEnd: row.period_end ?? row.periodEnd,
    title: row.title,
    summary: row.summary,
    metrics: typeof row.metrics_json === 'string' ? JSON.parse(row.metrics_json) : row.metrics,
    source: row.source,
    providerError: row.provider_error ?? row.providerError ?? '',
    generatedBy: row.generated_by ?? row.generatedBy,
    generatedByName: row.generated_by_name ?? row.generatedByName,
    createdAt: row.created_at ?? row.createdAt,
  };
}

function csvCell(value) {
  const text = value == null ? '' : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

export function reportCsv(report) {
  const rows = [
    ['Sapphire OS report', report.title],
    ['Period', `${report.periodStart} to ${report.periodEnd}`],
    ['Source', report.source],
    ['Summary', report.summary],
    [],
    ['Metric', 'Value'],
    ['Tasks total', report.metrics.tasks.total],
    ['Tasks completed', report.metrics.tasks.completed],
    ['Completed during period', report.metrics.tasks.completedDuringPeriod],
    ['Tasks active', report.metrics.tasks.active],
    ['Tasks blocked', report.metrics.tasks.blocked],
    ['Tasks overdue', report.metrics.tasks.overdue],
    ['Daily update contributors', report.metrics.dailyUpdateContributors],
    [],
    ['Department', 'Total', 'Completed', 'Blocked', 'Overdue'],
    ...report.metrics.departments.map((department) => [department.name, department.total, department.completed, department.blocked, department.overdue]),
  ];
  return rows.map((row) => row.map(csvCell).join(',')).join('\r\n');
}

