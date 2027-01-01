// Agent swarm: a few decorative AI-agent cursors that roam the page.
// Self-contained: builds its own overlay and navbar toggle, and removes both where it shouldn't run.
// Never interactive (pointer-events: none). Off for reduced motion, touch and small screens.
// Styles: "AGENT SWARM" at the end of style.css.
(function () {
    'use strict';

    var AGENTS = [
        { role: 'Architect', notes: ['mapping layout...', 'reviewing structure...', 'planning next step...'] },
        { role: 'Builder', notes: ['verifying build...', 'running tests...', 'wiring webhook...'] },
        { role: 'Researcher', notes: ['reading docs...', 'inspecting card...', 'taking notes...'] },
        { role: 'Ops', notes: ['syncing repo...', 'checking uptime...', 'watching logs...'] }
    ];
    // Things worth visiting, on any page
    var LANDMARKS = '.hero-img, .col-text h1, .btn-primary, .hstat, .ask-console, .about-img, .skill-item, .section-heading, ' +
        '.featured-project, .small-project, .timeline-content, .sync-panel, .stat-item, .journey-closing-quote';
    var NEAR = 130; // px: how close the visitor's mouse must be before an agent steps aside

    var roomy = window.matchMedia('(min-width: 769px) and (hover: hover) and (pointer: fine)');
    var wide = window.matchMedia('(min-width: 1200px)');
    var calm = window.matchMedia('(prefers-reduced-motion: reduce)');

    var overlay = null, toggle = null, agents = [], frame = 0, last = 0;
    var mouse = { x: -9999, y: -9999 };
    var view = { w: 0, h: 0, y: 0 };

    function wanted() {
        try { return localStorage.getItem('swarm') !== 'off'; } catch (e) { return wanted.memory !== false; }
    }

    function random(min, max) { return min + Math.random() * (max - min); }
    function clamp(v, min, max) { return Math.max(min, Math.min(max, v)); }

    function measure() {
        view.w = document.documentElement.clientWidth;
        view.h = window.innerHeight;
        view.y = window.scrollY;
    }

    // Would an agent resting here sit on text or a control?
    function coversText(x, y) {
        return [[4, 4], [20, 24], [70, 24], [125, 24], [20, 42], [70, 42], [110, 42]].some(function (p) {
            var node = document.elementFromPoint(x + p[0], y + p[1]);
            if (!node) return false;
            if (node.closest('a, button, input, textarea, select, .arch-svg, .ask-log')) return true;
            return Array.prototype.some.call(node.childNodes, function (n) { return n.nodeType === 3 && n.nodeValue.trim(); });
        });
    }

    // ── Targets: a visible landmark's outer edge, so labels don't sit on its text ──
    function pickTarget(agent) {
        var taken = agents.map(function (a) { return a.element; });
        var seen = Array.prototype.filter.call(document.querySelectorAll(LANDMARKS), function (node) {
            if (taken.indexOf(node) !== -1) return false;
            var r = node.getBoundingClientRect();
            return r.width > 0 && r.bottom > 110 && r.top < view.h - 60;
        });
        var spot = null;
        for (var i = 0; i < 14 && !spot; i++) {
            var node = i < 10 ? seen[Math.floor(Math.random() * seen.length)] : null; // then any empty area
            var x = random(40, view.w - 170), y = random(120, view.h - 80);
            if (node) {
                var r = node.getBoundingClientRect();
                x = Math.random() < 0.7 ? r.right + random(2, 22) : r.left - random(30, 60);
                y = r.bottom - random(-8, Math.min(r.height * 0.5, 120));
            }
            x = clamp(x, 16, view.w - 165);
            y = clamp(y, 100, view.h - 60);
            if (!coversText(x, y)) spot = { x: x, y: y, node: node };
        }
        spot = spot || { x: view.w - 150, y: view.h - 60, node: null };
        agent.element = spot.node;
        agent.tx = spot.x;
        agent.ty = spot.y + view.y; // page coordinates, so agents stay put while scrolling
        agent.node.classList.add('is-moving');
        agent.inspecting = false;
    }

    function setNote(agent, text) {
        agent.note.textContent = text;
        agent.node.classList.toggle('is-noting', !!text);
    }

    function arrive(agent, now) {
        agent.inspecting = true;
        agent.node.classList.remove('is-moving');
        agent.until = now + random(1800, 4200);
        if (Math.random() < 0.6) setNote(agent, agent.notes[Math.floor(Math.random() * agent.notes.length)]);
    }

    function step(now) {
        frame = window.requestAnimationFrame(step);
        var dt = Math.min((now - last) / 1000, 0.05); // never jump after a slow frame
        last = now;
        agents.forEach(function (a) {
            var top = a.ty - view.y;
            if (top < 40 || top > view.h + 20) { setNote(a, ''); pickTarget(a); } // scrolled away: follow the visitor

            var dx = a.tx - a.x, dy = a.ty - a.y, gap = Math.hypot(dx, dy);
            if (!a.inspecting && gap < 6) arrive(a, now);
            if (a.inspecting && now > a.until) { setNote(a, ''); pickTarget(a); }

            // Critically damped spring: eases in and out without overshooting
            var k = a.pace;
            a.vx += (dx * k * k - 2 * k * a.vx) * dt;
            a.vy += (dy * k * k - 2 * k * a.vy) * dt;
            a.x += a.vx * dt;
            a.y += a.vy * dt;

            // Step aside when the visitor's mouse is close, drift back when it leaves
            var mx = a.x - mouse.x, my = a.y - view.y - mouse.y, d = Math.hypot(mx, my) || 1;
            var push = d < NEAR ? (1 - d / NEAR) * 70 : 0;
            a.ox += (mx / d * push - a.ox) * Math.min(1, dt * 7);
            a.oy += (my / d * push - a.oy) * Math.min(1, dt * 7);
            if ((d < NEAR) !== a.near) { a.near = d < NEAR; a.node.classList.toggle('is-near', a.near); }

            var bob = a.inspecting ? Math.sin(now / 420 + a.phase) * 2.5 : 0;
            a.node.style.transform = 'translate3d(' + (a.x + a.ox).toFixed(1) + 'px,' + (a.y - view.y + a.oy + bob).toFixed(1) + 'px,0)';
        });
    }

    // ── Overlay ──
    var ARROW = 'M2 1.5 17 9.2l-6.6 1.9-3.3 6.3z';

    function build() {
        overlay = document.createElement('div');
        overlay.className = 'swarm-layer';
        overlay.setAttribute('aria-hidden', 'true');
        agents = AGENTS.slice(0, wide.matches ? 4 : 2).map(function (def, i) {
            var node = document.createElement('div');
            node.className = 'swarm-agent' + (i % 2 ? ' is-alt' : '');
            node.innerHTML = '<svg width="18" height="18" viewBox="0 0 18 18"><path d="' + ARROW + '"/></svg>' +
                '<span class="swarm-tag">Agent // ' + def.role + '</span><span class="swarm-note"></span>';
            overlay.appendChild(node);
            return {
                node: node, note: node.querySelector('.swarm-note'), notes: def.notes, element: null,
                x: random(0, view.w), y: view.y + view.h + 40, vx: 0, vy: 0, ox: 0, oy: 0, tx: 0, ty: 0,
                pace: random(1.3, 1.9), phase: i * 1.7, inspecting: false, until: 0, near: false
            };
        });
        agents.forEach(pickTarget);
        document.body.appendChild(overlay);
    }

    function play() {
        if (frame || !overlay || document.hidden) return;
        last = window.performance.now();
        frame = window.requestAnimationFrame(step);
    }

    function pause() { window.cancelAnimationFrame(frame); frame = 0; }

    function clear() {
        pause();
        if (overlay) overlay.remove();
        overlay = null;
        agents = [];
    }

    // ── Navbar toggle ──
    function buildToggle() {
        var theme = document.getElementById('theme-switcher');
        if (!theme) return;
        toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.className = 'swarm-toggle';
        toggle.addEventListener('click', function () {
            wanted.memory = !wanted();
            try { localStorage.setItem('swarm', wanted.memory ? 'on' : 'off'); } catch (e) { /* storage unavailable */ }
            refresh();
        });
        theme.parentNode.insertBefore(toggle, theme);
    }

    function refresh() {
        clear();
        var allowed = roomy.matches && !calm.matches;
        if (!allowed) {
            if (toggle) toggle.remove();
            toggle = null;
            return;
        }
        if (!toggle) buildToggle();
        var on = wanted();
        if (toggle) {
            toggle.textContent = 'Swarm: ' + (on ? 'ON' : 'OFF');
            toggle.setAttribute('aria-pressed', on ? 'true' : 'false');
            toggle.title = on ? 'Hide the roaming agent cursors' : 'Show the roaming agent cursors';
        }
        if (on) { measure(); build(); play(); }
    }

    window.addEventListener('mousemove', function (e) { mouse.x = e.clientX; mouse.y = e.clientY; }, { passive: true });
    document.addEventListener('mouseleave', function () { mouse.x = mouse.y = -9999; });
    window.addEventListener('scroll', function () { view.y = window.scrollY; }, { passive: true });
    window.addEventListener('resize', function () { measure(); agents.forEach(pickTarget); }, { passive: true });
    document.addEventListener('visibilitychange', function () { if (document.hidden) pause(); else play(); });
    // Fade back while someone is typing, so nothing competes with a form
    document.addEventListener('focusin', function (e) { if (overlay) overlay.classList.toggle('is-quiet', /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)); });
    document.addEventListener('focusout', function () { if (overlay) overlay.classList.remove('is-quiet'); });
    [roomy, wide, calm].forEach(function (q) { q.addEventListener('change', refresh); });

    refresh();
})();
