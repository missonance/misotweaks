/* MisoTweaks Green timer (Settings > Green timer). A draggable green HH:MM:SS timer on top of the game:
 * click to start/stop, double-click to set the time, drag to move, scroll or the corner to resize.
 * Off until turned on; it keeps counting across reloads while running. From the "Timer overlay" userscript. */
(function () {
    "use strict";

    // ---- Settings ---------------------------------------------------------
    const ON_KEY = "mtStopwatchEnabled", KEY_KEY = "mtStopwatchKey";
    const isOn = () => { try { return localStorage.getItem(ON_KEY) === "1"; } catch (e) { return false; } };
    // Optional key that starts/stops the green timer (KeyboardEvent.code). The game still sees it too.
    let TOGGLE_KEY = null;
    try { TOGGLE_KEY = localStorage.getItem(KEY_KEY) || null; } catch (e) {}
    const RUN_COLOR = "#39ff2e";
    const STOP_COLOR = "#8c8c8c";
    // Background darkness behind the digits: 0 = fully see-through, 1 = solid black.
    const BG_OPACITY = 0.3;
    // Extra digit thickness in px (0 = the font's normal bold).
    const STROKE = 2;
    // ----------------------------------------------------------------------

    const STORE_KEY = "mtTimerOverlay.v1";
    const MIN_SCALE = 0.4, MAX_SCALE = 4;

    // Persisted state. While running, the time is base + (now - startedAt),
    // so it keeps counting across reloads.
    const state = { base: 0, startedAt: 0, running: false, x: 24, y: 24, scale: 1 };
    try { Object.assign(state, JSON.parse(localStorage.getItem(STORE_KEY)) || {}); } catch (e) { /* no storage */ }
    function save() {
        try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (e) { /* no storage */ }
    }

    function elapsedMs() {
        return state.base + (state.running ? Date.now() - state.startedAt : 0);
    }

    function format(ms) {
        const total = Math.floor(ms / 1000);
        const h = Math.floor(total / 3600), m = Math.floor(total / 60) % 60, s = total % 60;
        return [h, m, s].map((n) => String(n).padStart(2, "0")).join(":");
    }

    // "1:02:03", "2:30", "90", "1h 2m 3s" -> ms, or null if it can't be read.
    function parse(text) {
        text = text.trim().toLowerCase();
        if (!text) return null;
        let secs = 0;
        if (/[hms]/.test(text)) {
            const re = /(\d+(?:\.\d+)?)\s*([hms])/g;
            let match, any = false;
            while ((match = re.exec(text))) {
                any = true;
                secs += parseFloat(match[1]) * { h: 3600, m: 60, s: 1 }[match[2]];
            }
            if (!any) return null;
        } else {
            const parts = text.split(/[:.,\s]+/).filter(Boolean);
            if (parts.length > 3 || parts.some((p) => !/^\d+$/.test(p))) return null;
            for (const p of parts) secs = secs * 60 + parseInt(p, 10);
        }
        return Math.round(secs * 1000);
    }

    // ---- Keyboard shield ---------------------------------------------------
    // Registered at document-start so it runs before the game's own window
    // listeners: keys typed into the time box never reach the game.
    let input = null;
    function shield(e) {
        if (input) {
            e.stopImmediatePropagation();
            if (e.type === "keydown") {
                if (e.key === "Enter") { e.preventDefault(); finishEdit(true); }
                else if (e.key === "Escape") { e.preventDefault(); finishEdit(false); }
            }
            return;
        }
        if (root && root.isConnected && TOGGLE_KEY && e.type === "keydown" && e.code === TOGGLE_KEY && !e.repeat && !window.__misoClipKeyBindCapturing && !capturing) toggle();
    }
    for (const type of ["keydown", "keyup", "keypress"]) window.addEventListener(type, shield, true);

    // ---- UI -----------------------------------------------------------------
    let root, face, bar, playBtn;

    function build() {
        const font = document.createElement("link");
        font.rel = "stylesheet";
        font.href = "https://fonts.googleapis.com/css2?family=Rajdhani:wght@700&display=swap";
        document.head.appendChild(font);

        const style = document.createElement("style");
        style.textContent = `
#mt-timer { position: fixed; z-index: 2147483647; left: 0; top: 0; --s: 1;
  user-select: none; -webkit-user-select: none; touch-action: none; }
#mt-timer, #mt-timer * { font-style: normal !important; }
#mt-timer .mt-face, #mt-timer .mt-face input { font-family: "Rajdhani", "Bahnschrift", "Segoe UI", sans-serif !important; }
/* Rajdhani tops out at 700; the same-colour stroke makes it a bit heavier. */
#mt-timer .mt-face { background: rgba(10, 12, 10, ${BG_OPACITY}); border: 2px solid rgba(255, 255, 255, ${BG_OPACITY * 0.4});
  border-radius: 0.1em; padding: 0 0.23em; font-size: calc(60px * var(--s)); font-weight: 700; line-height: 1.15;
  letter-spacing: 0.033em; -webkit-text-stroke: calc(${STROKE}px * var(--s)) currentColor;
  font-variant-numeric: tabular-nums; color: ${RUN_COLOR}; cursor: grab; white-space: nowrap;
  text-shadow: 0 0 2px #000, 0 0 4px #000, 0 0 10px ${RUN_COLOR}55; }
#mt-timer.stopped .mt-face { color: ${STOP_COLOR}; text-shadow: 0 0 2px #000, 0 0 4px #000; }
#mt-timer.dragging .mt-face { cursor: grabbing; }
#mt-timer input { all: unset; width: 8ch; font: inherit; color: inherit; caret-color: currentColor;
  border-bottom: 2px solid currentColor; }
#mt-timer .mt-bar { position: absolute; left: 0; top: 100%; padding-top: 4px; display: flex; gap: 4px;
  opacity: 0; pointer-events: none; transition: opacity .12s; }
#mt-timer.hover .mt-bar, #mt-timer.editing .mt-bar { opacity: 1; pointer-events: auto; }
#mt-timer .mt-bar button { all: unset; cursor: pointer; font: 600 12px/1 system-ui, sans-serif; color: #ddd;
  background: #1b1e1b; border: 1px solid #3a3e3a; border-radius: 4px; padding: 5px 8px; }
#mt-timer .mt-bar button:hover { background: #2a2f2a; color: #fff; }
#mt-timer .mt-grip { position: absolute; right: -4px; bottom: -4px; width: 16px; height: 16px; cursor: nwse-resize;
  opacity: 0; transition: opacity .12s;
  background: linear-gradient(135deg, transparent 50%, #ddd 50%, #ddd 60%, transparent 60%, transparent 70%, #ddd 70%, #ddd 80%, transparent 80%); }
#mt-timer.hover .mt-grip, #mt-timer.resizing .mt-grip { opacity: .9; }
`;
        document.head.appendChild(style);

        root = document.createElement("div");
        root.id = "mt-timer";
        face = document.createElement("div");
        face.className = "mt-face";
        face.title = "Click: start/stop · Double-click: set time · Drag: move · Scroll or corner: resize";
        bar = document.createElement("div");
        bar.className = "mt-bar";
        playBtn = button("", toggle);
        bar.append(playBtn, button("Reset", reset), button("Set…", startEdit),
            button("−", () => setScale(state.scale / 1.15)), button("+", () => setScale(state.scale * 1.15)));
        const grip = document.createElement("div");
        grip.className = "mt-grip";
        grip.title = "Drag to resize";
        root.append(face, bar, grip);
        // Clicks on the overlay must not fall through to the game.
        for (const type of ["pointerdown", "mousedown", "click", "dblclick", "contextmenu", "wheel"]) {
            root.addEventListener(type, (e) => e.stopPropagation());
        }
        // Keep the buttons up for a moment after the mouse leaves, so they
        // can be reached without tracing a path down from the digits.
        let hoverTimer = 0;
        root.addEventListener("pointerenter", () => { clearTimeout(hoverTimer); root.classList.add("hover"); });
        root.addEventListener("pointerleave", () => {
            hoverTimer = setTimeout(() => root.classList.remove("hover"), 1200);
        });
        mount();
        document.addEventListener("fullscreenchange", mount);
        window.addEventListener("resize", () => place());

        setupDrag();
        setupGrip(grip);
        root.addEventListener("wheel", (e) => {
            e.preventDefault();
            setScale(state.scale * (e.deltaY < 0 ? 1.1 : 1 / 1.1));
        }, { passive: false });

        place();
        render();
        tick = setInterval(render, 100);
    }
    let tick = 0, capturing = false;
    function enable(on) {
        try { on ? localStorage.setItem(ON_KEY, "1") : localStorage.removeItem(ON_KEY); } catch (e) {}
        if (on) {
            if (!root) build();
            else { mount(); place(); render(); clearInterval(tick); tick = setInterval(render, 100); }
        } else if (root) {
            if (input) finishEdit(false);
            clearInterval(tick);
            root.remove();
        }
    }
    const keyName = (c) => !c ? "None" : c.startsWith("Key") ? c.slice(3) : c.startsWith("Digit") ? c.slice(5) : c.replace(/([a-z])([A-Z])/g, "$1 $2");
    // Settings rows, added by the settings screen.
    function installSettings(container) {
        if (!container) return;
        const row = (text) => {
            const r = document.createElement("div"), p = document.createElement("p"), w = document.createElement("div");
            r.className = "setting"; p.textContent = text; w.className = "button-wrapper"; r.append(p, w); container.appendChild(r);
            return w;
        };
        const w1 = row("Show timer"), off = document.createElement("button"), onB = document.createElement("button");
        off.className = onB.className = "button"; off.textContent = "Off"; onB.textContent = "On"; w1.append(off, onB);
        const sync = () => { off.classList.toggle("selected", !isOn()); onB.classList.toggle("selected", isOn()); };
        off.addEventListener("click", () => { enable(false); sync(); });
        onB.addEventListener("click", () => { enable(true); sync(); });
        sync();
        const w2 = row("Start/stop key"), kb = document.createElement("button");
        w2.parentNode.classList.add("key-binding");
        kb.className = "button"; kb.textContent = keyName(TOGGLE_KEY); kb.title = "Click, then press a key. Escape: no key."; w2.append(kb);
        kb.addEventListener("click", () => {
            kb.textContent = "Press any key...";
            capturing = true; window.__misoClipKeyBindCapturing = true;
            const cap = (e) => {
                window.removeEventListener("keydown", cap, true);
                capturing = false; window.__misoClipKeyBindCapturing = false;
                e.preventDefault(); e.stopImmediatePropagation();
                TOGGLE_KEY = e.code === "Escape" ? null : e.code;
                try { TOGGLE_KEY ? localStorage.setItem(KEY_KEY, TOGGLE_KEY) : localStorage.removeItem(KEY_KEY); } catch (e2) {}
                kb.textContent = keyName(TOGGLE_KEY);
            };
            window.addEventListener("keydown", cap, true);
        });
    }
    window.__misoStopwatch = { installSettings, enable, isOn };

    function button(label, onClick) {
        const b = document.createElement("button");
        b.textContent = label;
        b.addEventListener("click", (e) => { e.stopPropagation(); onClick(); });
        return b;
    }

    // A fullscreen element hides everything outside it, so follow it there.
    function mount() {
        const fs = document.fullscreenElement;
        const parent = fs && !(fs instanceof HTMLCanvasElement) ? fs : document.body;
        if (root.parentNode !== parent) parent.appendChild(root);
    }

    // Keep at least part of the timer on screen. Only the drawn position is
    // clamped, so a brief tiny window doesn't lose the saved spot.
    function clampedPos() {
        if (!window.innerWidth || !window.innerHeight) return { x: state.x, y: state.y };
        return {
            x: Math.max(Math.min(state.x, window.innerWidth - 40), 40 - root.offsetWidth),
            y: Math.max(Math.min(state.y, window.innerHeight - 30), 0),
        };
    }

    // The size is a font-size multiplier (--s), not a transform, so the
    // buttons under the timer stay readable at any size.
    function place() {
        root.style.setProperty("--s", state.scale);
        const { x, y } = clampedPos();
        root.style.transform = `translate(${x}px, ${y}px)`;
    }

    function setScale(scale) {
        state.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
        place();
        save();
    }

    function render() {
        root.classList.toggle("stopped", !state.running);
        playBtn.textContent = state.running ? "Stop" : "Start";
        if (!input) face.textContent = format(elapsedMs());
    }

    // ---- Actions ------------------------------------------------------------
    function toggle() {
        if (input) finishEdit(true);
        if (state.running) {
            state.base = elapsedMs();
            state.running = false;
        } else {
            state.startedAt = Date.now();
            state.running = true;
        }
        save();
        render();
    }

    function reset() {
        if (input) finishEdit(false);
        state.base = 0;
        state.startedAt = Date.now();
        save();
        render();
    }

    function startEdit() {
        if (input) { input.focus(); return; }
        input = document.createElement("input");
        input.value = format(elapsedMs());
        input.spellcheck = false;
        root.classList.add("editing");
        face.textContent = "";
        face.appendChild(input);
        input.addEventListener("blur", () => finishEdit(true));
        input.focus();
        input.select();
    }

    function finishEdit(apply) {
        if (!input) return;
        const value = parse(input.value);
        const box = input;
        input = null; // set first: blur() below re-enters finishEdit
        root.classList.remove("editing");
        if (apply && value !== null) {
            state.base = value;
            state.startedAt = Date.now();
            save();
        }
        box.remove();
        render();
    }

    // ---- Drag / click ---------------------------------------------------------
    function setupDrag() {
        let drag = null, clickTimer = 0;
        face.addEventListener("pointerdown", (e) => {
            if (e.button !== 0 || input) return;
            const start = clampedPos();
            drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, x: start.x, y: start.y, moved: false };
            face.setPointerCapture(e.pointerId);
        });
        face.addEventListener("pointermove", (e) => {
            if (!drag || e.pointerId !== drag.id) return;
            const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
            if (!drag.moved && Math.hypot(dx, dy) < 4) return;
            drag.moved = true;
            root.classList.add("dragging");
            state.x = drag.x + dx;
            state.y = drag.y + dy;
            place();
        });
        const end = (e) => {
            if (!drag || e.pointerId !== drag.id) return;
            const wasDrag = drag.moved;
            drag = null;
            root.classList.remove("dragging");
            if (wasDrag) { save(); return; }
            if (e.type !== "pointerup") return;
            // Single click toggles, but wait to see if it becomes a double-click.
            if (clickTimer) {
                clearTimeout(clickTimer);
                clickTimer = 0;
                startEdit();
            } else {
                clickTimer = setTimeout(() => { clickTimer = 0; toggle(); }, 250);
            }
        };
        face.addEventListener("pointerup", end);
        face.addEventListener("pointercancel", end);
    }

    // Corner grip: the timer's width follows the pointer.
    function setupGrip(grip) {
        let rs = null;
        grip.addEventListener("pointerdown", (e) => {
            if (e.button !== 0) return;
            rs = { id: e.pointerId, sx: e.clientX, w: face.offsetWidth, scale: state.scale };
            grip.setPointerCapture(e.pointerId);
            root.classList.add("resizing");
        });
        grip.addEventListener("pointermove", (e) => {
            if (!rs || e.pointerId !== rs.id) return;
            const w = Math.max(20, rs.w + e.clientX - rs.sx);
            state.scale = Math.min(MAX_SCALE, Math.max(MIN_SCALE, rs.scale * w / rs.w));
            place();
        });
        const end = (e) => {
            if (!rs || e.pointerId !== rs.id) return;
            rs = null;
            root.classList.remove("resizing");
            save();
        };
        grip.addEventListener("pointerup", end);
        grip.addEventListener("pointercancel", end);
    }

    const boot = () => { if (isOn()) build(); };
    if (document.body) boot();
    else document.addEventListener("DOMContentLoaded", boot, { once: true });
})();
