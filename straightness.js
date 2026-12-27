/* MisoTweaks Straightness meter (Settings > Straightness meter). A draggable in-game panel, styled to
 * match the game's HUD (ForcedSquare, the --surface / --text colours), that shows the player car's live
 * position and rotation (heading / pitch / roll, plus the raw quaternion) and a visual indicator of how
 * "straight" the car is: how close its heading is to an axis (every 90 deg) and how level it sits.
 *
 * It also draws three lines out of the car in the world: a WHITE line along the car's own heading, a GREEN
 * line along the nearest perfectly-straight axis (when the car is straight the two overlap), and a RED line
 * along the direction the car is actually moving, with the live speed (3 decimals) printed next to it.
 * The lines use window.__misoCarKit.THREE and the camera handed in by window.StraightMeter.scene.
 *
 * Locked like the map optimizer: it stays hidden until a run finishes in exactly 4.000 s (4000 frames),
 * which calls window.StraightMeter.finished(4000); the unlock lasts until the tab is reloaded.
 *
 * Off by default once unlocked. A customizable key (Settings, default G) and the On/Off setting both
 * toggle it. The race scene feeds it the player car each frame via window.StraightMeter.tick(car). */
(function () {
    "use strict";

    // ---- Settings ---------------------------------------------------------
    const ON_KEY = "_straightEnabled";     // "true" / "false"
    const KEY_KEY = "_straightKeyBind";    // KeyboardEvent.code, or "" for no key
    const POS_KEY = "mtStraight.pos.v1";   // { x, y } of the overlay
    const DEFAULT_KEY = "KeyG";
    // Heading is called "straight" (green) when it is within this many degrees of an axis.
    const ALIGN_TOL = 0.5;
    // Full-scale of the off-axis bar and the level box, in degrees.
    const YAW_RANGE = 15, LEVEL_RANGE = 15;
    // Exact finish time (in frames; 1000 = 1.000 s) that unlocks the meter, matching the optimizer.
    const UNLOCK_FRAMES = 4000;
    // Forward lines: short world length, how far above the car they sit, and their fixed screen width
    // in pixels (drawn as 2D trails, like BruteForce's 4px car trails).
    const LINE_LEN = 5, LINE_LIFT = 0.5, LINE_PX = 4;
    const COL_GREEN = 0x46d17a, COL_WHITE = 0xffffff, COL_RED = 0xff4d4d;
    // ----------------------------------------------------------------------

    const isOn = () => { try { return localStorage.getItem(ON_KEY) === "true"; } catch (e) { return false; } };
    const setOn = (v) => { try { localStorage.setItem(ON_KEY, v ? "true" : "false"); } catch (e) {} };
    let TOGGLE_KEY = DEFAULT_KEY;
    try { const k = localStorage.getItem(KEY_KEY); if (k !== null) TOGGLE_KEY = k; } catch (e) {}

    const pos = { x: 24, y: 120 };
    try { Object.assign(pos, JSON.parse(localStorage.getItem(POS_KEY)) || {}); } catch (e) {}
    const savePos = () => { try { localStorage.setItem(POS_KEY, JSON.stringify(pos)); } catch (e) {} };

    let unlocked = false;          // set true by finished(UNLOCK_FRAMES); lasts until reload.

    const DEG = 180 / Math.PI;
    const clamp1 = (v) => (v < -1 ? -1 : v > 1 ? 1 : v);

    // Quaternion {x,y,z,w} -> { yaw, pitch, roll } in degrees, YXZ order (yaw about world-up applied
    // first), matching three.js Euler("YXZ"). Written out so it needs no library.
    function eulerYXZ(q) {
        const x = q.x, y = q.y, z = q.z, w = q.w;
        const x2 = x + x, y2 = y + y, z2 = z + z;
        const xx = x * x2, yy = y * y2, zz = z * z2;
        const xy = x * y2, xz = x * z2, yz = y * z2;
        const wx = w * x2, wy = w * y2, wz = w * z2;
        const m11 = 1 - (yy + zz), m13 = xz + wy;
        const m21 = xy + wz, m22 = 1 - (xx + zz), m23 = yz - wx;
        const m31 = xz - wy, m33 = 1 - (xx + yy);
        const pitch = Math.asin(-clamp1(m23));
        let yaw, roll;
        if (Math.abs(m23) < 0.9999999) {
            yaw = Math.atan2(m13, m33);
            roll = Math.atan2(m21, m22);
        } else {
            yaw = Math.atan2(-m31, m11);
            roll = 0;
        }
        return { yaw: yaw * DEG, pitch: pitch * DEG, roll: roll * DEG };
    }

    // Signed smallest difference of a heading from the nearest 90 deg axis, in (-45, 45].
    function axisOffset(yawDeg) {
        let d = yawDeg - Math.round(yawDeg / 90) * 90;
        if (d > 45) d -= 90; else if (d <= -45) d += 90;
        return d;
    }

    const keyName = (c) => !c ? "None" : c.startsWith("Key") ? c.slice(3) : c.startsWith("Digit") ? c.slice(5) : c.replace(/([a-z])([A-Z])/g, "$1 $2");

    // ---- UI ----------------------------------------------------------------
    let root, els = null, lastTick = 0, capturing = false, syncSettings = null, watchdog = 0;

    function build() {
        const style = document.createElement("style");
        style.textContent = `
#mt-straight { position: fixed; z-index: 2147483646; left: 0; top: 0; width: 228px;
  box-sizing: border-box; background: var(--surface-color, #28346a); color: var(--text-color, #fff);
  font-family: ForcedSquare, Arial, sans-serif; font-style: italic; line-height: 1.1;
  user-select: none; -webkit-user-select: none; touch-action: none; }
#mt-straight * { box-sizing: border-box; }
#mt-straight .mts-title { display: flex; align-items: center; justify-content: space-between;
  padding: 5px 9px; background: var(--surface-tertiary-color, #192042); cursor: grab;
  font-size: 17px; color: var(--text-color, #fff); }
#mt-straight.dragging .mts-title { cursor: grabbing; }
#mt-straight .mts-tag { font-size: 15px; }
#mt-straight .mts-body { padding: 8px 9px 9px; }
#mt-straight .mts-top { display: flex; align-items: center; gap: 9px; }
#mt-straight .mts-meter { position: relative; flex: 1; height: 14px;
  background: var(--surface-tertiary-color, #192042); overflow: hidden; }
#mt-straight .mts-center { position: absolute; left: 50%; top: 0; width: 2px; height: 100%;
  margin-left: -1px; background: ${hex(COL_GREEN)}; }
#mt-straight .mts-needle { position: absolute; top: 0; bottom: 0; width: 3px; margin-left: -1.5px;
  left: 50%; background: #fff; transition: left .05s linear; }
#mt-straight .mts-level { position: relative; width: 36px; height: 36px; flex: 0 0 auto;
  background: var(--surface-tertiary-color, #192042); }
#mt-straight .mts-level .mts-lh, #mt-straight .mts-level .mts-lv { position: absolute; background: rgba(255,255,255,0.2); }
#mt-straight .mts-level .mts-lh { left: 2px; right: 2px; top: 50%; height: 1px; }
#mt-straight .mts-level .mts-lv { top: 2px; bottom: 2px; left: 50%; width: 1px; }
#mt-straight .mts-dot { position: absolute; width: 8px; height: 8px; margin: -4px 0 0 -4px;
  left: 50%; top: 50%; background: #fff; transition: left .05s linear, top .05s linear, background .1s; }
#mt-straight .mts-off { margin: 7px 0 2px; text-align: center; font-size: 16px;
  font-variant-numeric: tabular-nums; color: ${hex(COL_GREEN)}; }
#mt-straight .mts-grid { margin-top: 5px; font-size: 14px; font-variant-numeric: tabular-nums; }
#mt-straight .mts-grid .mts-r { display: flex; justify-content: space-between; gap: 8px;
  white-space: nowrap; padding: 1px 0; }
#mt-straight .mts-grid .mts-k { color: #8ea3d6; }
#mt-straight .mts-grid .mts-v { color: var(--text-color, #fff); }
#mt-straight .mts-grid .mts-quat { color: #aab6dc; font-size: 12.5px; }
#mt-straight.mts-idle { opacity: 0.7; }
#mt-straight.mts-warn .mts-tag, #mt-straight.mts-warn .mts-off { color: #ffcf4d; }
#mt-straight.mts-bad .mts-tag, #mt-straight.mts-bad .mts-off { color: #ff6b5f; }
`;
        document.head.appendChild(style);

        root = document.createElement("div");
        root.id = "mt-straight";
        root.innerHTML =
            '<div class="mts-title"><span>STRAIGHTNESS</span><span class="mts-tag">\u2014</span></div>' +
            '<div class="mts-body">' +
            '  <div class="mts-top">' +
            '    <div class="mts-meter"><div class="mts-center"></div><div class="mts-needle"></div></div>' +
            '    <div class="mts-level"><div class="mts-lh"></div><div class="mts-lv"></div><div class="mts-dot"></div></div>' +
            '  </div>' +
            '  <div class="mts-off">\u2014</div>' +
            '  <div class="mts-grid">' +
            row("Heading", "yaw") + row("Pitch", "pitch") + row("Roll", "roll") +
            row("Pos X", "px") + row("Pos Y", "py") + row("Pos Z", "pz") + row("Speed", "spd") +
            '    <div class="mts-r mts-quat"><span class="mts-k">Quat</span><span class="mts-v" data-f="quat">\u2014</span></div>' +
            '  </div>' +
            '</div>';

        els = {
            tag: root.querySelector(".mts-tag"),
            needle: root.querySelector(".mts-needle"),
            dot: root.querySelector(".mts-dot"),
            off: root.querySelector(".mts-off"),
        };
        for (const f of ["yaw", "pitch", "roll", "px", "py", "pz", "spd", "quat"]) els[f] = root.querySelector('[data-f="' + f + '"]');

        for (const type of ["pointerdown", "mousedown", "click", "dblclick", "contextmenu", "wheel"]) {
            root.addEventListener(type, (e) => e.stopPropagation());
        }
        setupDrag(root.querySelector(".mts-title"));
        mount();
        document.addEventListener("fullscreenchange", mount);
        window.addEventListener("resize", place);
        place();
        renderIdle();

        clearInterval(watchdog);
        watchdog = setInterval(() => {
            if (root && unlocked && isOn() && performance.now() - lastTick > 400) { renderIdle(); hideLines(); }
        }, 250);
    }

    function row(label, f) {
        return '    <div class="mts-r"><span class="mts-k">' + label + '</span>' +
            '<span class="mts-v" data-f="' + f + '">\u2014</span></div>';
    }
    function hex(n) { return "#" + n.toString(16).padStart(6, "0"); }

    function mount() {
        if (!root) return;
        const fs = document.fullscreenElement;
        const parent = fs && !(fs instanceof HTMLCanvasElement) ? fs : document.body;
        if (root.parentNode !== parent) parent.appendChild(root);
    }

    function place() {
        if (!root) return;
        const w = root.offsetWidth || 228, h = root.offsetHeight || 60;
        const x = Math.max(Math.min(pos.x, window.innerWidth - 40), 40 - w);
        const y = Math.max(Math.min(pos.y, window.innerHeight - 30), 0);
        root.style.transform = "translate(" + x + "px, " + y + "px)";
    }

    function show(on) {
        if (on) { if (!root) build(); mount(); root.style.display = ""; place(); }
        else if (root) root.style.display = "none";
    }

    function setStatusClass(cls) {
        root.classList.remove("mts-warn", "mts-bad");
        if (cls) root.classList.add(cls);
    }

    function renderIdle() {
        if (!root || !els) return;
        root.classList.add("mts-idle");
        setStatusClass(null);
        els.tag.textContent = "idle";
        els.off.textContent = "no run";
        els.needle.style.left = "50%";
        els.dot.style.left = "50%"; els.dot.style.top = "50%"; els.dot.style.background = "#fff";
        for (const f of ["yaw", "pitch", "roll", "px", "py", "pz", "spd", "quat"]) els[f].textContent = "\u2014";
    }

    const fdeg = (v) => (v >= 0 ? "+" : "") + v.toFixed(2) + "\u00B0";
    const fnum = (v) => (v >= 0 ? " " : "") + v.toFixed(3);

    function render(d) {
        if (!root || !els) return;
        root.classList.remove("mts-idle");

        const off = d.offset, a = Math.abs(off);
        setStatusClass(a <= ALIGN_TOL ? null : a <= 5 ? "mts-warn" : "mts-bad");
        els.tag.textContent = a <= ALIGN_TOL ? "STRAIGHT" : "off " + fdeg(off);

        // Off-axis bar: green centre line is a perfect axis; the white marker is the car's heading.
        const frac = clamp1(off / YAW_RANGE);
        els.needle.style.left = (50 + frac * 50) + "%";

        // Level box: the dot drifts with roll (x) and pitch (y); centred means flat.
        const rx = clamp1(d.roll / LEVEL_RANGE), ry = clamp1(d.pitch / LEVEL_RANGE);
        els.dot.style.left = (50 + rx * 50) + "%";
        els.dot.style.top = (50 - ry * 50) + "%";
        els.dot.style.background = (Math.abs(d.pitch) <= ALIGN_TOL && Math.abs(d.roll) <= ALIGN_TOL) ? hex(COL_GREEN) : "#fff";

        els.off.textContent = a <= ALIGN_TOL ? "straight" : "off axis " + fdeg(off);

        els.yaw.textContent = fdeg(d.yaw);
        els.pitch.textContent = fdeg(d.pitch);
        els.roll.textContent = fdeg(d.roll);
        els.px.textContent = fnum(d.pos.x);
        els.py.textContent = fnum(d.pos.y);
        els.pz.textContent = fnum(d.pos.z);
        els.spd.textContent = (d.speed == null ? "\u2014" : Math.round(Math.abs(d.speed)) + " km/h");
        els.quat.textContent = [d.quat.x, d.quat.y, d.quat.z, d.quat.w].map((v) => v.toFixed(3)).join(" ");
    }

    // ---- Forward lines, drawn as fixed-width 2D screen trails (white = car heading, green = axis) ----
    // The 3D endpoints are projected to the screen with the game camera, then stroked as 4px lines on a
    // transparent overlay canvas, so they keep a constant pixel width like BruteForce's car trails.
    let camera3 = null, gameCanvas = null, lineCanvas = null, lctx = null;
    // For the red movement line: last sampled position and the last significant travel direction (xz).
    let lastMovePos = null, moveDir = null;

    function setScene(scene, camera, canvas) {
        if (camera) camera3 = camera;
        if (canvas && typeof canvas.getBoundingClientRect === "function") gameCanvas = canvas;
    }

    function ensureCanvas() {
        if (!lineCanvas) {
            lineCanvas = document.createElement("canvas");
            lineCanvas.id = "mt-straight-lines";
            lineCanvas.style.cssText = "position:fixed;left:0;top:0;pointer-events:none;z-index:2147483645;";
            lctx = lineCanvas.getContext("2d");
        }
        const fs = document.fullscreenElement;
        const parent = fs && !(fs instanceof HTMLCanvasElement) ? fs : document.body;
        if (lineCanvas.parentNode !== parent) parent.appendChild(lineCanvas);
    }

    function hideLines() {
        if (lctx && lineCanvas) lctx.clearRect(0, 0, lineCanvas.width, lineCanvas.height);
        lastMovePos = null; moveDir = null;   // forget travel history so the next run starts clean
    }

    function drawLines(state) {
        const K = window.__misoCarKit;
        if (!K || !K.THREE || !K.THREE.Vector3 || !camera3 || !gameCanvas) return;
        ensureCanvas();
        const T = K.THREE;
        const dpr = window.devicePixelRatio || 1;
        const vw = window.innerWidth, vh = window.innerHeight;
        if (lineCanvas.width !== Math.round(vw * dpr) || lineCanvas.height !== Math.round(vh * dpr)) {
            lineCanvas.width = Math.round(vw * dpr); lineCanvas.height = Math.round(vh * dpr);
            lineCanvas.style.width = vw + "px"; lineCanvas.style.height = vh + "px";
        }
        lctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        lctx.clearRect(0, 0, vw, vh);

        const q = new T.Quaternion(state.quaternion.x, state.quaternion.y, state.quaternion.z, state.quaternion.w);
        const fwd = new T.Vector3(0, 0, 1).applyQuaternion(q); fwd.y = 0;
        if (fwd.lengthSq() < 1e-8) fwd.set(0, 0, 1); else fwd.normalize();
        const ideal = Math.abs(fwd.x) >= Math.abs(fwd.z)
            ? new T.Vector3(fwd.x >= 0 ? 1 : -1, 0, 0)
            : new T.Vector3(0, 0, fwd.z >= 0 ? 1 : -1);
        const o = new T.Vector3(state.position.x, state.position.y + LINE_LIFT, state.position.z);
        const pW = o.clone().addScaledVector(fwd, LINE_LEN);
        const pG = o.clone().addScaledVector(ideal, LINE_LEN);

        // Red movement line: direction the car is actually travelling, from frame-to-frame xz motion.
        const spd = Math.abs(state.speedKmh || 0);
        if (lastMovePos && spd > 0.0005) {   // refresh the heading only while genuinely moving (avoids parked jitter)
            const dx = state.position.x - lastMovePos.x, dz = state.position.z - lastMovePos.z;
            const m = Math.hypot(dx, dz);
            if (m > 1e-9 && m < 50) moveDir = { x: dx / m, z: dz / m };   // ignore no-op frames and teleports
        }
        lastMovePos = { x: state.position.x, z: state.position.z };
        // Once a travel direction is known, keep the line shown at any speed (down to 0.001 and even stopped).
        const pR = moveDir
            ? o.clone().addScaledVector(new T.Vector3(moveDir.x, 0, moveDir.z), LINE_LEN) : null;

        const rect = gameCanvas.getBoundingClientRect();
        const proj = (p) => {
            const v = p.clone().project(camera3);
            if (v.z < -1 || v.z > 1) return null;           // behind the camera / beyond the frustum
            return { x: rect.left + (v.x * 0.5 + 0.5) * rect.width, y: rect.top + (-v.y * 0.5 + 0.5) * rect.height };
        };
        const so = proj(o), sw = proj(pW), sg = proj(pG), sr = pR ? proj(pR) : null;
        lctx.lineWidth = LINE_PX; lctx.lineCap = "round"; lctx.lineJoin = "round";
        const seg = (a, b, color) => { if (!a || !b) return; lctx.strokeStyle = color; lctx.beginPath(); lctx.moveTo(a.x, a.y); lctx.lineTo(b.x, b.y); lctx.stroke(); };
        seg(so, sw, "#fff");            // the car's own heading
        seg(so, sg, hex(COL_GREEN));   // the perfectly-straight axis
        seg(so, sr, hex(COL_RED));     // the direction of travel, drawn on top

        // Speed readout (3 decimals) printed next to the red movement line.
        if (sr) {
            const label = spd.toFixed(3) + " km/h";
            lctx.font = "italic 14px ForcedSquare, Arial, sans-serif";
            lctx.textBaseline = "middle"; lctx.textAlign = "left";
            lctx.lineWidth = 3; lctx.lineJoin = "round"; lctx.strokeStyle = "rgba(0,0,0,0.8)";
            lctx.strokeText(label, sr.x + 7, sr.y);
            lctx.fillStyle = hex(COL_RED);
            lctx.fillText(label, sr.x + 7, sr.y);
        }
    }

    // ---- Per-frame hook (called by the race scene) -------------------------
    function tick(car) {
        if (!unlocked || !isOn()) { if (root && root.style.display !== "none") show(false); hideLines(); return; }
        if (!root) build();
        if (root.style.display === "none") show(true);
        if (!car || typeof car.getCarState !== "function") { hideLines(); return; }
        const s = car.getCarState();
        if (!s || !s.position || !s.quaternion) { hideLines(); return; }
        if (!s.hasStarted) { renderIdle(); hideLines(); return; }
        lastTick = performance.now();
        const e = eulerYXZ(s.quaternion);
        render({ pos: s.position, quat: s.quaternion, yaw: e.yaw, pitch: e.pitch, roll: e.roll, offset: axisOffset(e.yaw), speed: s.speedKmh });
        drawLines(s);
    }

    // ---- Lock (same idea as the map optimizer) -----------------------------
    function finished(numberOfFrames) {
        if (unlocked || numberOfFrames !== UNLOCK_FRAMES) return;
        unlocked = true;
        if (typeof console !== "undefined") console.info("Straightness meter unlocked!");
        if (settingsSection) settingsSection.style.display = "";
        if (isOn()) { if (!root) build(); show(true); renderIdle(); }
    }

    // ---- Enable / toggle ---------------------------------------------------
    function enable(on) {
        setOn(on);
        if (on && unlocked) { if (!root) build(); show(true); renderIdle(); }
        else { show(false); hideLines(); }
        if (syncSettings) syncSettings();
    }
    function toggle() { if (unlocked) enable(!isOn()); }

    // ---- Keyboard: the toggle key (capture phase, before the game) ----------
    function onKey(e) {
        if (e.type !== "keydown" || e.repeat || !unlocked) return;
        if (!TOGGLE_KEY || e.code !== TOGGLE_KEY) return;
        if (window.__misoClipKeyBindCapturing || capturing) return;
        const t = e.target;
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
        toggle();
    }
    window.addEventListener("keydown", onKey, true);

    // ---- Drag --------------------------------------------------------------
    function setupDrag(handle) {
        let drag = null;
        handle.addEventListener("pointerdown", (e) => {
            if (e.button !== 0) return;
            drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, x: pos.x, y: pos.y, moved: false };
            handle.setPointerCapture(e.pointerId);
        });
        handle.addEventListener("pointermove", (e) => {
            if (!drag || e.pointerId !== drag.id) return;
            const dx = e.clientX - drag.sx, dy = e.clientY - drag.sy;
            if (!drag.moved && Math.hypot(dx, dy) < 4) return;
            drag.moved = true;
            root.classList.add("dragging");
            pos.x = drag.x + dx; pos.y = drag.y + dy;
            place();
        });
        const end = (e) => {
            if (!drag || e.pointerId !== drag.id) return;
            const moved = drag.moved;
            drag = null;
            root.classList.remove("dragging");
            if (moved) savePos();
        };
        handle.addEventListener("pointerup", end);
        handle.addEventListener("pointercancel", end);
    }

    // ---- Settings rows -----------------------------------------------------
    // The bundle only calls installSettings when the meter is unlocked (same as the optimizer's buttons),
    // but we also keep a handle so a mid-screen unlock can reveal the section.
    let settingsSection = null;
    function installSettings(container) {
        if (!container) return;
        const row2 = (text) => {
            const r = document.createElement("div"), p = document.createElement("p"), w = document.createElement("div");
            r.className = "setting"; p.textContent = text; w.className = "button-wrapper"; r.append(p, w); container.appendChild(r);
            return w;
        };

        const w1 = row2("Show straightness meter"), off = document.createElement("button"), onB = document.createElement("button");
        off.className = onB.className = "button"; off.type = onB.type = "button";
        off.textContent = "Off"; onB.textContent = "On"; w1.append(off, onB);
        syncSettings = () => { off.classList.toggle("selected", !isOn()); onB.classList.toggle("selected", isOn()); };
        off.addEventListener("click", () => enable(false));
        onB.addEventListener("click", () => enable(true));
        syncSettings();

        const w2 = row2("Toggle key"), kb = document.createElement("button");
        w2.parentNode.classList.add("key-binding");
        kb.className = "button"; kb.type = "button"; kb.textContent = keyName(TOGGLE_KEY);
        kb.title = "Click, then press a key. Escape: no key.";
        w2.append(kb);
        kb.addEventListener("click", () => {
            kb.textContent = "Press any key...";
            capturing = true; window.__misoClipKeyBindCapturing = true;
            const cap = (e) => {
                window.removeEventListener("keydown", cap, true);
                capturing = false; window.__misoClipKeyBindCapturing = false;
                e.preventDefault(); e.stopImmediatePropagation();
                TOGGLE_KEY = e.code === "Escape" ? "" : e.code;
                try { localStorage.setItem(KEY_KEY, TOGGLE_KEY); } catch (e2) {}
                kb.textContent = keyName(TOGGLE_KEY);
            };
            window.addEventListener("keydown", cap, true);
        });

        const w3 = row2("Overlay position"), reset = document.createElement("button");
        reset.className = "button"; reset.type = "button"; reset.textContent = "Reset";
        w3.append(reset);
        reset.addEventListener("click", () => { pos.x = 24; pos.y = 120; savePos(); place(); });
    }

    window.StraightMeter = {
        tick, enable, toggle, isOn, installSettings, finished, scene: setScene,
        get unlocked() { return unlocked; },
    };

    // If it was left on AND it is already unlocked this session, show it at once.
    const boot = () => { if (unlocked && isOn()) { build(); show(true); } };
    if (document.body) boot();
    else document.addEventListener("DOMContentLoaded", boot, { once: true });
})();
