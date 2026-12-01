import path from 'node:path';
import { fileURLToPath } from 'node:url';

const sourceDirectory = path.dirname(fileURLToPath(import.meta.url));
export const projectRoot = path.resolve(sourceDirectory, '..');

function integer(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export const config = Object.freeze({
  env: process.env.NODE_ENV || 'development',
  host: process.env.HOST || '127.0.0.1',
  port: integer(process.env.PORT, 4173),
  databasePath: path.resolve(process.env.SAPPHIRE_DB_PATH || path.join(projectRoot, 'data', 'sapphire-os.sqlite')),
  backupDirectory: path.resolve(process.env.SAPPHIRE_BACKUP_DIR || path.join(projectRoot, 'data', 'backups')),
  publicDirectory: path.resolve(process.env.SAPPHIRE_PUBLIC_DIR || path.join(projectRoot, 'public')),
  sessionCookie: 'sapphire_session',
  sessionTtlMs: integer(process.env.SESSION_TTL_HOURS, 24 * 7) * 60 * 60 * 1000,
  secureCookies: process.env.NODE_ENV === 'production',
  bodyLimitBytes: integer(process.env.BODY_LIMIT_BYTES, 1_048_576),
  openAiApiKey: process.env.OPENAI_API_KEY || '',
  openAiModel: process.env.OPENAI_MODEL || 'gpt-5.6-luna',
  openAiBaseUrl: (process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/$/, ''),
});

export const ROLE = Object.freeze({
  FOUNDER: 'Founder',
  CEO: 'CEO',
  COO: 'COO',
  HR: 'HR',
  OPERATIONS_MANAGER: 'Operations Manager',
  CTO: 'CTO',
  PROJECT_MANAGER: 'Project Manager',
  DEVELOPER: 'Developer',
  DESIGNER: 'Designer',
  EDITOR: 'Editor',
  CONTENT_WRITER: 'Content Writer',
  SALES: 'Sales',
  MARKETING: 'Marketing',
  CLIENT_SUCCESS: 'Client Success',
  INTERN: 'Intern',
});

export const ROLES = Object.freeze(Object.values(ROLE));
export const EXECUTIVE_ROLES = Object.freeze([ROLE.FOUNDER, ROLE.CEO, ROLE.COO]);
export const MANAGER_ROLES = Object.freeze([
  ...EXECUTIVE_ROLES,
  ROLE.OPERATIONS_MANAGER,
  ROLE.CTO,
  ROLE.PROJECT_MANAGER,
]);
export const PEOPLE_ADMIN_ROLES = Object.freeze([...EXECUTIVE_ROLES, ROLE.HR]);
