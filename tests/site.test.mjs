// Public-site features: console Q&A engine, contact pipeline, GitHub data cache, swarm, and page hygiene.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { REPO_ROOT } from './helpers/site.mjs';
import { repairAnchors, sanitizeReadmeHtml } from '../tools/sync/readme.mjs';
import { validateHtml } from '../tools/sync/validate.mjs';
import { slimGithubData } from '../tools/build-github-data.mjs';

const src = (f) => fs.readFile(path.join(REPO_ROOT, f), 'utf8');
const json = async (f) => JSON.parse(await src(f));

/** Load a browser script with just enough window for its pure functions (no DOM). */
async function load(file, extra = {}) {
  const store = new Map();
  const window = {
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
    },
    ...extra,
  };
  const document = { querySelectorAll: () => [], getElementById: () => null, querySelector: () => null, addEventListener() {}, readyState: 'complete' };
  const ctx = vm.createContext({ window, document, console, URL, setTimeout, clearTimeout, localStorage: window.localStorage, sessionStorage: window.localStorage, AbortController, ...extra });
  vm.runInContext(await src(file), ctx, { filename: file });
  return { window, store };
}

/* ── console engine ── */

const engine = async () => {
  const { window } = await load('ask-console.js');
  const kb = await json('knowledge-base.json');
  const gh = slimGithubData(await json('data/projects.json'));
  return { ...window.AskConsole, kb, gh, ask: (q, data = gh) => window.AskConsole.answer(q, kb, data) };
};

test('console: every suggested chip gets its intended answer', async () => {
  const { ask, kb } = await engine();
  for (const chip of kb.chips) assert.equal(ask(chip.text).id, chip.intent, chip.text);
});

test('console: free-form and misspelled questions find the right intent', async () => {
  const { ask } = await engine();
  const cases = {
    'what tech do u use': 'stack', 'which langauges do you know': 'stack', 'are you open to an internship?': 'availability',
    'do you do freelance work': 'availability', 'where do you study': 'education', 'who are you': 'about',
    'whats your work experiance': 'experience', 'can i see your resume': 'resume', 'hello there': 'greeting',
    'have you contributed to open source': 'opensource', 'where are you based': 'location', 'thanks!': 'thanks',
  };
  for (const [q, id] of Object.entries(cases)) assert.equal(ask(q).id, id, q);
});

test('console: contact words open the contact form', async () => {
  const { ask } = await engine();
  for (const q of ['contact', 'hire', 'email', 'I want to hire you', 'how do I email you?', 'ping me', 'get in touch']) {
    const a = ask(q);
    assert.equal(a.action, 'contact', q);
  }
  for (const q of ['tech stack?', 'who are you', 'do you do freelance work']) assert.notEqual(ask(q).action, 'contact', q);
});

test('console: answers about a named project, from GitHub data or the knowledge base', async () => {
  const { ask } = await engine();
  const cursor = ask('tell me about cursor bite');
  assert.equal(cursor.id, 'project:cursor-bite');
  assert.ok(cursor.links.some((l) => l.href === 'projects/cursor-bite.html'));
  assert.equal(ask('what is calmreder').id, 'project:calmreader', 'typo tolerated');
  const nt = ask('What is The Neural Times?');
  assert.equal(nt.id, 'project:the-neural-times');
  assert.ok(nt.links.some((l) => l.href.startsWith('https://neural-times.')));
});

test('console: "building right now" uses live repos and still answers without them', async () => {
  const { ask, gh } = await engine();
  const a = ask('What are you building right now?');
  assert.match(a.text.join(' '), new RegExp(gh.projects[0].title, 'i'));
  const offline = ask('What are you building right now?', null);
  assert.equal(offline.id, 'now');
  assert.ok(offline.text.join(' ').length > 40);
  assert.doesNotMatch(offline.text.join(' '), /\{|undefined|null/);
});

test('console: unknown questions say so and suggest something', async () => {
  const { ask } = await engine();
  for (const q of ['what is the capital of peru', 'asdf qwer zxcv', '   ', '🙂']) {
    const a = ask(q);
    assert.equal(a.id, 'fallback', q);
    assert.ok(a.followups.length);
  }
});

test('knowledge base: valid references, safe links, no phone number or secret', async () => {
  const { kb, safeHref } = await engine();
  const ids = new Set(kb.intents.map((i) => i.id));
  assert.equal(ids.size, kb.intents.length, 'unique ids');
  for (const c of kb.chips) assert.ok(ids.has(c.intent), c.intent);
  for (const i of kb.intents) {
    assert.ok(i.answers.length, i.id);
    for (const f of i.followups || []) assert.equal(typeof f, 'string');
    for (const l of i.links || []) {
      assert.ok(safeHref(l.href), l.href);
      if (!/^(https?:|mailto:|#)/.test(l.href)) await fs.access(path.join(REPO_ROOT, l.href.split('#')[0]));
    }
  }
  assert.doesNotMatch(JSON.stringify(kb), /\+91|\b\d{10}\b/);
  for (const bad of ['javascript:alert(1)', ' JavaScript:x', 'data:text/html,x', '//evil.example', 'http://x.example']) assert.equal(safeHref(bad), '', bad);
});

/* ── contact pipeline ── */

const good = { name: 'Asha', from: 'asha@example.com', topic: 'Internship', message: 'Hello, we have an opening.' };

test('contact: validation', async () => {
  const { window } = await load('ask-console.js');
  const v = window.AskConsole.validate;
  assert.deepEqual(Object.keys(v(good)), []);
  assert.deepEqual(Object.keys(v({ ...good, from: '@asha_dev' })), [], 'a handle is fine');
  assert.deepEqual(Object.keys(v({ name: ' ', from: 'x', topic: '', message: 'hi' })).sort(), ['from', 'message', 'name', 'topic']);
  assert.ok(v({ ...good, from: 'asha@' }).from);
  assert.ok(v({ ...good, message: 'x'.repeat(3001) }).message);
});

test('contact: builds Web3Forms, generic webhook and Discord requests', async () => {
  const { window } = await load('ask-console.js');
  const build = window.AskConsole.buildRequest;
  const w3 = build({ web3formsKey: 'KEY', webhookUrl: '' }, good);
  assert.equal(w3.url, 'https://api.web3forms.com/submit');
  assert.equal(w3.body.access_key, 'KEY');
  assert.equal(w3.body.email, 'asha@example.com');
  assert.match(w3.body.subject, /Internship/);
  assert.ok(!('email' in build({ web3formsKey: 'KEY' }, { ...good, from: '@asha' }).body), 'a handle is not sent as reply-to');
  const hook = build({ web3formsKey: '', webhookUrl: 'https://n8n.example/webhook/abc' }, good);
  assert.equal(hook.url, 'https://n8n.example/webhook/abc');
  assert.equal(hook.body.message, good.message);
  const d = build({ webhookUrl: 'https://discord.com/api/webhooks/1/x' }, { ...good, message: '@everyone hi' });
  assert.deepEqual(JSON.parse(JSON.stringify(d.body.allowed_mentions)), { parse: [] });
  assert.ok(d.body.content.length <= 2000);
  assert.equal(build({ web3formsKey: '', webhookUrl: '' }, good), null, 'not configured');
});

test('contact: a Telegram bot token or plain-http webhook is refused', async () => {
  const { window } = await load('ask-console.js', { console: { warn() {} } });
  for (const u of ['https://api.telegram.org/bot123:ABC/sendMessage', 'http://n8n.example/hook', 'nonsense']) {
    assert.equal(window.AskConsole.buildRequest({ webhookUrl: u }, good), null, u);
  }
});

test('contact: success is only reported when the service confirms it', async () => {
  const { window } = await load('ask-console.js');
  const send = (res, req = { url: 'https://api.web3forms.com/submit', body: {}, kind: 'web3forms' }) => window.AskConsole.send(req, async () => res);
  assert.equal(await send({ ok: true, json: async () => ({ success: true }) }), true);
  assert.equal(await send({ ok: true, json: async () => ({ success: false }) }), false);
  assert.equal(await send({ ok: false, json: async () => ({}) }), false);
  assert.equal(await send({ ok: true }, { url: 'https://x.example', body: {}, kind: 'webhook' }), true);
  assert.equal(await window.AskConsole.send({ url: 'https://x.example', body: {}, kind: 'webhook' }, async () => { throw new Error('offline'); }), false);
});

test('contact: cooldown between messages', async () => {
  const { window } = await load('ask-console.js');
  const left = window.AskConsole.cooldownLeft;
  assert.equal(left(0, 1000, 60000), 0);
  assert.equal(left(1000, 31000, 60000), 30);
  assert.equal(left(1000, 61001, 60000), 0);
  assert.equal(left(99999999, 1000, 60000), 0, 'a clock set back never locks the form');
});

test('repo ships no contact key or webhook', async () => {
  const js = await src('ask-console.js');
  assert.match(js, /web3formsKey:\s*''/);
  assert.match(js, /webhookUrl:\s*''/);
  assert.match(js, /endpoint:\s*''/);
});

/* ── github-data.json + cache ── */

test('github data: slim file has only public display fields', async () => {
  const slim = slimGithubData(await json('data/projects.json'));
  assert.ok(slim.projects.length > 0);
  for (const p of slim.projects) {
    assert.deepEqual(Object.keys(p).sort(), ['demo', 'page', 'pushedAt', 'slug', 'stars', 'summary', 'tech', 'title', 'url']);
  }
  const times = slim.projects.map((p) => p.pushedAt);
  assert.deepEqual(times, [...times].sort().reverse(), 'newest first');
  assert.ok(JSON.stringify(slim).length < 30000, 'small enough to cache');
});

test('github data: one-hour cache, then refresh, then last good copy when offline', async () => {
  let calls = 0; let online = true; let now = 1_000_000;
  const payload = { projects: [{ slug: 'a' }] };
  const fetch = async () => { calls += 1; if (!online) throw new Error('offline'); return { ok: true, json: async () => payload }; };
  const { window, store } = await load('github-sync.js', { fetch });
  const get = () => window.PortfolioGitHub.load({ now: () => now });
  assert.equal((await get()).source, 'network');
  assert.equal((await get()).source, 'cache');
  assert.equal(calls, 1);
  now += 3_600_001;
  assert.equal((await get()).source, 'network');
  assert.equal(calls, 2);
  now += 3_600_001; online = false;
  const stale = await get();
  assert.equal(stale.source, 'stale');
  assert.equal(stale.data.projects[0].slug, 'a');
  store.clear();
  const none = await get();
  assert.equal(none.source, 'none');
  assert.equal(none.data, null);
  store.set('github-data', '{broken');
  online = true;
  assert.equal((await get()).source, 'network', 'a corrupt cache entry is ignored');
});

/* ── generated pages ── */

test('readme anchors: near matches are repointed, dead ones become plain text', () => {
  const html = '<h2 id="readme--quick-start--deployment">x</h2><h2 id="readme-features">y</h2>'
    + '<a href="#readme-features" rel="a">F</a><a href="#readme--features">G</a><a href="#readme--quick-start"><strong>Q</strong></a>'
    + '<a href="#readme-">Demo</a><a href="#readme-results">R</a><a href="https://x.example">E</a>';
  const out = repairAnchors(html);
  assert.match(out, /<a href="#readme-features" rel="a">F<\/a><a href="#readme-features">G<\/a>/);
  assert.match(out, /<a href="#readme--quick-start--deployment"><strong>Q<\/strong><\/a>/);
  assert.match(out, /<\/a>DemoR<a href="https:\/\/x\.example">E<\/a>$/);
});

test('readme images always have an alt attribute', () => {
  const out = sanitizeReadmeHtml('<img src="https://x.example/a.png"><img src="https://x.example/b.png" alt="B">', (u) => u);
  assert.match(out, /a\.png"[^>]* alt=""/);
  assert.match(out, /alt="B"/);
});

test('validator accepts the new page scripts and still rejects others', () => {
  const page = (s) => `<html><body>${s}</body></html>`;
  assert.deepEqual(validateHtml('p', page('<script src="agent-swarm.js" defer></script>')), []);
  assert.equal(validateHtml('p', page('<script src="https://evil.example/agent-swarm.js"></script>')).length, 1);
  assert.equal(validateHtml('p', page('<script>1</script>')).length, 1);
});

/* ── hand-written pages ── */

test('main pages: footer, favicon, accessible names, swarm script', async () => {
  for (const f of ['index.html', 'about.html', 'projects.html', 'journey.html', 'templates/project.html']) {
    const h = await src(f);
    assert.doesNotMatch(h, /Reserved\.copy;/, `${f}: footer text`);
    assert.doesNotMatch(h, /href="#"/, `${f}: placeholder link`);
    assert.match(h, /rel="icon"/, `${f}: favicon`);
    assert.match(h, /id="theme-switcher"[^>]*aria-label="/, `${f}: theme button name`);
    assert.match(h, /github\.com\/[^>]*aria-label="GitHub"/, `${f}: GitHub link name`);
    assert.match(h, /aria-label="LinkedIn"/, `${f}: LinkedIn link name`);
    assert.equal(/agent-swarm\.js/.test(h), f !== 'templates/project.html', `${f}: swarm only on main pages`);
  }
});
