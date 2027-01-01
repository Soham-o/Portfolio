// "Ask About Me" console + contact form (index.html, section #ask).
// Answers come from knowledge-base.json and are matched in the browser: no API, no cost.

/* ════════════════════════════════════════════════════════════
   CONFIG: the only block you need to edit
   ════════════════════════════════════════════════════════════
   This file is PUBLIC. Only put values here that are safe for anyone to read.

   Contact form, use ONE of these (web3formsKey wins if both are set):
     web3formsKey  Free key from https://web3forms.com. It is designed to be
                   public: it can only send mail to your own inbox.
     webhookUrl    An https webhook that accepts a JSON POST, e.g. n8n. Your
                   Telegram bot token stays inside n8n, never here.
                   A Discord webhook URL works too, but anyone who reads this
                   file could post to it or delete it, so route it through n8n
                   if that matters. Telegram bot URLs are refused on purpose.
   With neither set, the form offers a pre-filled email instead.          */
var ASK_CONFIG = {
    web3formsKey: '4b6048a9-b14e-47d3-bd09-d8f832420d8d',
    webhookUrl: '',
    fallbackEmail: 'sohampanda95599@gmail.com',
    cooldownSeconds: 60,

    // Optional, for later: a serverless LLM endpoint (Cloudflare Worker, Vercel…).
    // It is asked ONLY when the knowledge base has no answer.
    // Receives POST {"question": "..."} and must return {"answer": "..."}.
    // Keep the LLM's API key in the serverless function, never here.
    // If you turn it on, also update the "site" answer in knowledge-base.json,
    // which promises that questions never leave the browser.
    llm: { endpoint: '', timeoutMs: 12000 }
};

(function () {
    'use strict';

    // ── 1. Q&A engine (pure functions, covered by tests/site.test.mjs) ──
    var STOP = 'a an the is are was am do does did you your u ur i me my of to for in on at and or with it its this that be can could would please tell show give what whats which how about any some'.split(' ');

    function words(text) {
        return String(text || '').toLowerCase().replace(/['’]/g, '').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    }

    // Edit distance where swapping two neighbouring letters counts as one typo
    function distance(a, b) {
        if (Math.abs(a.length - b.length) > 2) return 9;
        var d = [], i, j;
        for (i = 0; i <= a.length; i++) d[i] = [i];
        for (j = 0; j <= b.length; j++) d[0][j] = j;
        for (i = 1; i <= a.length; i++) {
            for (j = 1; j <= b.length; j++) {
                var cost = a[i - 1] === b[j - 1] ? 0 : 1;
                d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
                if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
            }
        }
        return d[a.length][b.length];
    }

    // 1 = same word, 0.6 = probable typo, 0 = different. Short words must match exactly.
    function similarity(a, b) {
        if (a === b) return 1;
        var len = Math.min(a.length, b.length);
        if (len < 5) return 0;
        return distance(a, b) <= (len >= 9 ? 2 : 1) ? 0.6 : 0;
    }

    function hasSequence(tokens, phrase, fuzzy) {
        var seq = words(phrase);
        if (!seq.length) return false;
        for (var i = 0; i + seq.length <= tokens.length; i++) {
            var ok = seq.every(function (w, k) { return fuzzy ? similarity(tokens[i + k], w) > 0 : tokens[i + k] === w; });
            if (ok) return true;
        }
        return false;
    }

    function scoreIntent(intent, tokens, content) {
        var score = 0;
        (intent.phrases || []).forEach(function (p) { if (hasSequence(tokens, p)) score += 2 + words(p).length; });
        content.forEach(function (t) {
            var best = 0;
            (intent.keywords || []).forEach(function (k) { best = Math.max(best, similarity(t, k)); });
            score += best * 2;
        });
        return score;
    }

    function projectList(kb, github) {
        var aliases = kb.aliases || {};
        var fromGithub = ((github && github.projects) || []).map(function (p) {
            var links = [{ label: 'Project page', href: p.page }, { label: 'GitHub', href: p.url }];
            if (p.demo) links.push({ label: 'Live demo', href: p.demo });
            return { id: p.slug, title: p.title, aliases: aliases[p.slug] || [], summary: p.summary, tech: p.tech, links: links };
        });
        return (kb.projects || []).concat(fromGithub);
    }

    // The project whose (longest) name appears in the question
    function findProject(tokens, kb, github) {
        var best = null, size = 0;
        projectList(kb, github).forEach(function (p) {
            [p.title].concat(p.aliases || []).forEach(function (name) {
                var n = words(name).join('').length;
                if (n > size && hasSequence(tokens, name, true)) { best = p; size = n; }
            });
        });
        return best;
    }

    // "Opsee, Cursor Bite and Kinesis": one entry per project family, newest first
    function latestNames(github) {
        var seen = {};
        var names = github.projects.filter(function (p) {
            var family = words(p.title)[0];
            if (seen[family]) return false;
            return (seen[family] = true);
        }).slice(0, 3).map(function (p) { return p.title; });
        return names.length > 1 ? names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1] : names[0];
    }

    function fill(text, github) {
        return text
            .replace('{latest}', function () { return latestNames(github); })
            .replace('{count}', String(github.projects.length))
            .replace('{python}', String(github.projects.filter(function (p) { return p.tech.indexOf('Python') !== -1; }).length));
    }

    function pack(entry, id, github, turn) {
        var live = entry.live && github && github.projects && github.projects.length;
        var variants = live ? entry.live : entry.answers;
        var text = variants[(turn || 0) % variants.length];
        return {
            id: id,
            text: (live ? fill(text, github) : text).split('\n'),
            links: entry.links || [],
            followups: entry.followups || [],
            action: entry.action || '',
            offer: entry.offer || ''
        };
    }

    function answer(question, kb, github, turn) {
        var tokens = words(question);
        var content = tokens.filter(function (t) { return STOP.indexOf(t) === -1; });

        var project = findProject(tokens, kb, github);
        if (project) {
            var lines = [project.title + ': ' + project.summary];
            if (project.tech && project.tech.length) lines.push('Built with ' + project.tech.join(', ') + '.');
            return { id: 'project:' + project.id, text: lines, links: project.links || [], followups: ['Show your AI & hardware projects', 'Tech stack?'], action: '', offer: '' };
        }

        var best = null, top = 0;
        kb.intents.forEach(function (intent) {
            var s = scoreIntent(intent, tokens, content);
            if (s > top) { top = s; best = intent; }
        });
        if (best && top >= 1.2) return pack(best, best.id, github, turn);
        return pack(kb.fallback, 'fallback', github, turn);
    }

    // Only same-site relative links, https, mailto and #anchors are ever rendered
    function safeHref(href) {
        var h = String(href || '').trim();
        if (/^(https:\/\/|mailto:|#)/i.test(h)) return h;
        return /^[a-z0-9][\w./#-]*$/i.test(h) ? h : '';
    }

    // ── 2. Contact pipeline ──────────────────────────────────
    var EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
    var HANDLE = /^@?[\w][\w./:-]{2,}$/;

    function validate(m) {
        var errors = {};
        var t = function (k) { return String(m[k] || '').trim(); };
        if (!t('name')) errors.name = 'What should I call you?';
        else if (t('name').length > 80) errors.name = 'That name is a little long (80 characters max).';
        if (!EMAIL.test(t('from')) && !HANDLE.test(t('from'))) errors.from = 'Enter an email address or a handle, so Soham can reply.';
        if (!t('topic')) errors.topic = 'Pick a topic.';
        if (t('message').length < 10) errors.message = 'A few more words, please (10 characters at least).';
        else if (t('message').length > 3000) errors.message = 'Please keep it under 3000 characters.';
        return errors;
    }

    function summary(m) {
        return 'New portfolio message\nName: ' + m.name + '\nReply to: ' + m.from + '\nTopic: ' + m.topic + '\n\n' + m.message;
    }

    // Returns null when no usable destination is configured
    function buildRequest(config, m) {
        if (config.web3formsKey) {
            var body = {
                access_key: config.web3formsKey,
                subject: 'Portfolio: ' + m.topic + ' from ' + m.name,
                name: m.name, contact: m.from, topic: m.topic, message: m.message
            };
            if (EMAIL.test(m.from)) body.email = m.from; // becomes the reply-to address
            return { kind: 'web3forms', url: 'https://api.web3forms.com/submit', body: body };
        }
        var url;
        try { url = new URL(config.webhookUrl); } catch (e) { return null; }
        if (url.protocol !== 'https:') return null;
        if (url.hostname === 'api.telegram.org') {
            console.warn('ask-console: a Telegram bot URL contains your bot token and must not be published. Use n8n or Web3Forms.');
            return null;
        }
        if (/(^|\.)discord(app)?\.com$/.test(url.hostname)) {
            // allowed_mentions: a visitor can never ping @everyone
            return { kind: 'webhook', url: url.href, body: { content: summary(m).slice(0, 2000), allowed_mentions: { parse: [] } } };
        }
        return {
            kind: 'webhook', url: url.href,
            body: { name: m.name, contact: m.from, topic: m.topic, message: m.message, text: summary(m), source: 'portfolio' }
        };
    }

    // true only when the service confirms it accepted the message
    function send(request, fetchImpl) {
        return fetchImpl(request.url, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify(request.body)
        }).then(function (res) {
            if (!res.ok) return false;
            if (request.kind !== 'web3forms') return true;
            return res.json().then(function (data) { return data.success === true; });
        }).catch(function () { return false; });
    }

    function cooldownLeft(last, now, ms) {
        if (!last || now < last) return 0;
        return Math.max(0, Math.ceil((last + ms - now) / 1000));
    }

    function mailto(config, m) {
        return 'mailto:' + config.fallbackEmail + '?subject=' + encodeURIComponent('Portfolio: ' + m.topic) +
            '&body=' + encodeURIComponent(m.message + '\n\n' + m.name + ' (' + m.from + ')');
    }

    // ── 3. Optional LLM hook ─────────────────────────────────
    function askLLM(question, config, fetchImpl) {
        if (!/^https:\/\//.test(config.endpoint)) return Promise.resolve('');
        var ctl = new AbortController();
        var timer = setTimeout(function () { ctl.abort(); }, config.timeoutMs);
        return fetchImpl(config.endpoint, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ question: question }),
            signal: ctl.signal
        }).then(function (r) { return r.ok ? r.json() : {}; })
            .then(function (d) { return typeof d.answer === 'string' ? d.answer.slice(0, 2000) : ''; })
            .catch(function () { return ''; })
            .finally(function () { clearTimeout(timer); });
    }

    window.AskConsole = {
        answer: answer, safeHref: safeHref, validate: validate,
        buildRequest: buildRequest, send: send, cooldownLeft: cooldownLeft
    };

    // ── 4. Interface ─────────────────────────────────────────
    var root = document.getElementById('ask');
    if (!root) return;

    var $ = function (sel) { return root.querySelector(sel); };
    var log = $('.ask-log'), chipRow = $('.ask-chips'), askForm = $('.ask-form'), input = $('#ask-input');
    var form = $('.ask-contact'), status = $('.ask-status'), sent = $('.ask-sent');
    var tabs = { ask: $('#ask-tab-console'), contact: $('#ask-tab-contact') };
    var panels = { ask: $('#ask-panel-console'), contact: $('#ask-panel-contact') };
    var kb = null, turn = 0, busy = false;

    function el(tag, className, text) {
        var node = document.createElement(tag);
        if (className) node.className = className;
        if (text) node.textContent = text; // always text, never HTML
        return node;
    }

    function openTab(name, focus) {
        Object.keys(tabs).forEach(function (k) {
            var on = k === name;
            tabs[k].classList.toggle('is-active', on);
            tabs[k].setAttribute('aria-selected', on ? 'true' : 'false');
            tabs[k].tabIndex = on ? 0 : -1;
            panels[k].hidden = !on;
        });
        if (focus) (name === 'contact' ? (form.hidden ? $('.ask-again') : $('#ask-name')) : input).focus({ preventScroll: true });
    }

    function button(text, className, onClick) {
        var b = el('button', className, text);
        b.type = 'button';
        b.addEventListener('click', onClick);
        return b;
    }

    function addLine(who, lines) {
        var row = el('div', 'ask-line ask-line-' + who);
        row.appendChild(el('span', 'ask-who', who === 'you' ? 'you' : 'soham.console'));
        lines.forEach(function (t) { row.appendChild(el('p', '', t)); });
        log.appendChild(row);
        while (log.children.length > 40) log.removeChild(log.firstChild);
        log.scrollTop = log.scrollHeight;
        return row;
    }

    function renderAnswer(a) {
        var row = addLine('bot', a.text);
        var extras = el('div', 'ask-links');
        a.links.forEach(function (l) {
            var href = safeHref(l.href);
            if (!href) return;
            var link = el('a', 'ask-link', l.label + ' →');
            link.href = href;
            if (/^https:/.test(href) || /\.pdf$/.test(href)) { link.target = '_blank'; link.rel = 'noopener'; }
            extras.appendChild(link);
        });
        if (a.offer === 'contact') extras.appendChild(button('Ping Soham directly →', 'ask-link', function () { openTab('contact', true); }));
        if (extras.children.length) row.appendChild(extras);
        log.scrollTop = log.scrollHeight;
        renderChips(a.followups.length ? a.followups : defaultChips());
        if (a.action === 'contact') setTimeout(function () { openTab('contact', true); }, 700);
    }

    function defaultChips() { return kb ? kb.chips.map(function (c) { return c.text; }) : []; }

    function renderChips(list) {
        chipRow.textContent = '';
        list.forEach(function (text) {
            chipRow.appendChild(button(text, 'skill-item ask-chip', function () { ask(text); input.focus({ preventScroll: true }); }));
        });
    }

    function ask(question) {
        var q = String(question || '').trim().slice(0, 300);
        if (!q || busy || !kb) return;
        busy = true;
        input.value = '';
        addLine('you', [q]);
        var pending = addLine('bot', ['…']);
        pending.classList.add('is-pending');
        var github = window.PortfolioGitHub ? window.PortfolioGitHub.load() : Promise.resolve({ data: null });
        var pause = new Promise(function (r) { setTimeout(r, 280); }); // long enough to read as a reply
        Promise.all([github, pause]).then(function (r) {
            var a = answer(q, kb, r[0].data, turn++);
            if (a.id !== 'fallback') return a;
            return askLLM(q, ASK_CONFIG.llm, window.fetch.bind(window)).then(function (text) {
                if (text) a.text = text.split('\n');
                return a;
            });
        }).then(function (a) {
            pending.remove();
            renderAnswer(a);
            busy = false;
        });
    }

    askForm.addEventListener('submit', function (e) { e.preventDefault(); ask(input.value); });
    Object.keys(tabs).forEach(function (k) {
        tabs[k].addEventListener('click', function () { openTab(k, k === 'contact'); });
        tabs[k].addEventListener('keydown', function (e) {
            if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
            e.preventDefault();
            var other = k === 'ask' ? 'contact' : 'ask';
            openTab(other);
            tabs[other].focus();
        });
    });

    // ── Contact form ──
    function read() {
        var out = {};
        ['name', 'from', 'topic', 'message'].forEach(function (k) { out[k] = form.elements[k].value.trim(); });
        return out;
    }

    function showErrors(errors) {
        ['name', 'from', 'topic', 'message'].forEach(function (k) {
            var field = form.elements[k];
            document.getElementById(field.id + '-error').textContent = errors[k] || '';
            if (errors[k]) field.setAttribute('aria-invalid', 'true'); else field.removeAttribute('aria-invalid');
        });
        var first = Object.keys(errors)[0];
        if (first) form.elements[first].focus();
        return !first;
    }

    function say(text, m) {
        status.textContent = text;
        if (m) {
            status.appendChild(document.createTextNode(' '));
            var link = el('a', 'ask-link', 'Open it in your email app →');
            link.href = mailto(ASK_CONFIG, m);
            status.appendChild(link);
        }
    }

    function lastSent() {
        try { return parseInt(localStorage.getItem('ask-last-sent'), 10) || 0; } catch (e) { return lastSent.memory || 0; }
    }

    form.addEventListener('submit', function (e) {
        e.preventDefault();
        var m = read();
        say('');
        if (!showErrors(validate(m))) return;
        if (form.elements.botcheck.checked) { say("That didn't send. You can email Soham instead:", m); return; } // spam honeypot
        var wait = cooldownLeft(lastSent(), Date.now(), ASK_CONFIG.cooldownSeconds * 1000);
        if (wait) { say('Just sent one. Please wait ' + wait + ' seconds before the next.'); return; }
        var request = buildRequest(ASK_CONFIG, m);
        if (!request) { say("The direct line isn't connected yet, but your message is ready to go.", m); return; }
        var submit = form.querySelector('[type="submit"]');
        submit.disabled = true;
        say('Sending…');
        send(request, window.fetch.bind(window)).then(function (ok) {
            submit.disabled = false;
            if (!ok) { say("That didn't go through. Your message is still here.", m); return; }
            lastSent.memory = Date.now();
            try { localStorage.setItem('ask-last-sent', String(lastSent.memory)); } catch (err) { /* storage unavailable */ }
            say('');
            form.reset();
            form.hidden = true;
            sent.hidden = false;
            $('.ask-sent-name').textContent = m.name;
            $('.ask-again').focus({ preventScroll: true });
        });
    });
    $('.ask-again').addEventListener('click', function () {
        sent.hidden = true;
        form.hidden = false;
        $('#ask-name').focus({ preventScroll: true });
    });

    // ── Start ──
    root.classList.add('is-ready');
    fetch('knowledge-base.json').then(function (r) {
        if (!r.ok) throw new Error(String(r.status));
        return r.json();
    }).then(function (data) {
        kb = data;
        addLine('bot', [kb.greeting]);
        renderChips(defaultChips());
    }).catch(function () {
        addLine('bot', ["I couldn't load my notes, so I can't answer right now. The contact tab still works."]);
    });
    if (location.hash === '#contact') {
        openTab('contact');
        root.scrollIntoView();
    }
})();
