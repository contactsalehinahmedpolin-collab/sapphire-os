import { writeFileSync } from 'node:fs';
import path from 'node:path';

const baseUrl = process.env.BASE_URL || 'http://127.0.0.1:4173';
const cdpPort = Number(process.env.CDP_PORT || 9223);
const output = path.resolve(process.env.SCREENSHOT_PATH || 'test/dashboard.png');
const viewportWidth = Number(process.env.VIEWPORT_WIDTH || 0);
const viewportHeight = Number(process.env.VIEWPORT_HEIGHT || 0);

const tabs = await fetch(`http://127.0.0.1:${cdpPort}/json/list`).then((response) => response.json());
const tab = tabs.find((item) => item.type === 'page');
if (!tab?.webSocketDebuggerUrl) throw new Error('No Chrome page target is available.');

const socket = new WebSocket(tab.webSocketDebuggerUrl);
await new Promise((resolve, reject) => {
  socket.addEventListener('open', resolve, { once: true });
  socket.addEventListener('error', reject, { once: true });
});

let sequence = 0;
const pending = new Map();
const runtimeErrors = [];

socket.addEventListener('message', ({ data }) => {
  const message = JSON.parse(data);
  if (message.id && pending.has(message.id)) {
    const { resolve, reject } = pending.get(message.id);
    pending.delete(message.id);
    if (message.error) reject(new Error(`${message.error.message}: ${message.error.data || ''}`));
    else resolve(message.result);
    return;
  }
  if (message.method === 'Runtime.exceptionThrown') {
    runtimeErrors.push(message.params?.exceptionDetails?.text || 'Uncaught browser exception');
  }
  if (message.method === 'Log.entryAdded' && message.params?.entry?.level === 'error') {
    runtimeErrors.push(message.params.entry.text);
  }
});

function command(method, params = {}) {
  const id = ++sequence;
  socket.send(JSON.stringify({ id, method, params }));
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

async function evaluate(expression) {
  const result = await command('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || 'Browser evaluation failed.');
  return result.result?.value;
}

await Promise.all([
  command('Page.enable'),
  command('Runtime.enable'),
  command('Log.enable'),
]);
if (viewportWidth > 0 && viewportHeight > 0) {
  await command('Emulation.setDeviceMetricsOverride', {
    width: viewportWidth,
    height: viewportHeight,
    deviceScaleFactor: 1,
    mobile: viewportWidth < 768,
  });
}
await command('Page.navigate', { url: baseUrl });

let hasLoginForm = false;
for (let attempt = 0; attempt < 40; attempt += 1) {
  hasLoginForm = await evaluate(`Boolean(document.querySelector('#login-form'))`);
  if (hasLoginForm) break;
  await sleep(100);
}

if (hasLoginForm) await evaluate(`(() => {
  const set = (selector, value) => {
    const input = document.querySelector(selector);
    if (!input) throw new Error('Missing login input: ' + selector);
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  set('[name="email"]', 'founder@sapphirelead.com');
  set('[name="password"]', 'Sapphire2026!');
  document.querySelector('#login-form').requestSubmit();
  return true;
})()`);

let ready = false;
for (let attempt = 0; attempt < 100; attempt += 1) {
  ready = await evaluate(`(() => { const text = document.body.innerText.toLowerCase(); return text.includes('company pulse') && text.includes('action center'); })()`);
  if (ready) break;
  await sleep(100);
}

if (!ready) {
  const body = await evaluate(`document.body.innerText.slice(0, 1200)`);
  throw new Error(`Authenticated dashboard did not render.\n${body}`);
}
const unexpectedRuntimeErrors = runtimeErrors.filter((message) => !/Failed to load resource:.*401 \(Unauthorized\)/.test(message));
if (unexpectedRuntimeErrors.length) throw new Error(`Browser runtime errors:\n${unexpectedRuntimeErrors.join('\n')}`);

const screenshot = await command('Page.captureScreenshot', {
  format: 'png',
  fromSurface: true,
  captureBeyondViewport: false,
});
writeFileSync(output, Buffer.from(screenshot.data, 'base64'));

const summary = await evaluate(`({
  title: document.title,
  heading: document.querySelector('main h2')?.textContent || '',
  metrics: document.querySelectorAll('.metric-card').length,
  tasks: document.querySelectorAll('.task-row').length,
  bodyWidth: document.body.scrollWidth,
  viewportWidth: window.innerWidth
})`);
if (summary.bodyWidth > summary.viewportWidth) {
  throw new Error(`Horizontal overflow detected: body ${summary.bodyWidth}px, viewport ${summary.viewportWidth}px.`);
}
socket.close();

process.stdout.write(`${JSON.stringify({ ok: true, screenshot: output, ...summary })}\n`);
