/* MisoTweaks Editor Hotbar — a Minecraft-style 9-slot favourites bar for the track editor.
 *
 * Nine partially-transparent squares (in the game's theme colours) sit at the bottom of the editor.
 * Each slot can hold either a single block (keeping its colour and rotation axis) or a copied/cut chunk
 * (the editor's clipboard, keeping every part's colour and axis). Keys 1-9 (rebindable in Settings) switch
 * to a slot and apply its contents; Ctrl+1..9 (or Ctrl/middle-click a slot) store the current selection;
 * right-click a slot clears it.
 *
 * The editor hands us a bridge (window.__misoHotbar.editor) with capture / apply / thumb / parts helpers
 * that reach into its private state. The bar is attached inside the editor container, so it shows and hides
 * with the editor automatically. */
(function () {
    "use strict";

    const SLOTS = 9;
    const SLOTS_KEY = "mtHotbar.slots.v1";     // JSON array of 9 (null | descriptor)
    const KEYS_KEY = "mtHotbar.keys.v1";       // JSON array of 9 KeyboardEvent.code
    const ON_KEY = "mtHotbar.enabled.v1";      // "true" / "false" (default on)
    const ACTIVE_KEY = "mtHotbar.active.v1";   // last active slot index
    const DEFAULT_KEYS = ["Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8", "Digit9"];

    const isOn = () => { try { return localStorage.getItem(ON_KEY) !== "false"; } catch (e) { return true; } };
    const setOn = (v) => { try { localStorage.setItem(ON_KEY, v ? "true" : "false"); } catch (e) {} };

    let keys = DEFAULT_KEYS.slice();
    try { const k = JSON.parse(localStorage.getItem(KEYS_KEY)); if (Array.isArray(k) && k.length === SLOTS) keys = k; } catch (e) {}
    const saveKeys = () => { try { localStorage.setItem(KEYS_KEY, JSON.stringify(keys)); } catch (e) {} };

    let slots = new Array(SLOTS).fill(null);
    try { const s = JSON.parse(localStorage.getItem(SLOTS_KEY)); if (Array.isArray(s)) for (let i = 0; i < SLOTS; i++) slots[i] = s[i] || null; } catch (e) {}
    for (const s of slots) if (s) delete s.thumb;   // regenerate previews so they reflect colour + rotation axis
    const saveSlots = () => { try { localStorage.setItem(SLOTS_KEY, JSON.stringify(slots)); } catch (e) {} };

    let active = 0;
    try { const a = parseInt(localStorage.getItem(ACTIVE_KEY), 10); if (a >= 0 && a < SLOTS) active = a; } catch (e) {}
    const saveActive = () => { try { localStorage.setItem(ACTIVE_KEY, String(active)); } catch (e) {} };

    let bridge = null, root = null, slotEls = [], syncSettings = null, capturingSlot = -1;

    const keyName = (c) => !c ? "None" : c.startsWith("Digit") ? c.slice(5) : c.startsWith("Key") ? c.slice(3) : c.replace(/([a-z])([A-Z])/g, "$1 $2");

    // ---- Mirror a copied selection (horizontal left<->right flip) -----------
    const MIRROR_ON_KEY = "mtMirror.enabled.v1";     // "true" / "false" (default on)
    const MIRROR_HKEY_KEY = "mtMirror.hkey.v1";      // X-axis (left<->right) mirror key code
    const MIRROR_HKEY_Z_KEY = "mtMirror.hkeyZ.v1";   // Z-axis (forward<->back) mirror key code
    const DEFAULT_MIRROR_HKEY = "KeyM";
    const DEFAULT_MIRROR_HKEY_Z = "KeyN";
    const mirrorEnabled = () => { try { return localStorage.getItem(MIRROR_ON_KEY) !== "false"; } catch (e) { return true; } };
    const setMirrorEnabled = (v) => { try { localStorage.setItem(MIRROR_ON_KEY, v ? "true" : "false"); } catch (e) {} };
    let mirrorHKey = DEFAULT_MIRROR_HKEY, mirrorHKeyZ = DEFAULT_MIRROR_HKEY_Z;
    try { const v = localStorage.getItem(MIRROR_HKEY_KEY); if (v !== null) mirrorHKey = v; } catch (e) {}
    try { const v = localStorage.getItem(MIRROR_HKEY_Z_KEY); if (v !== null) mirrorHKeyZ = v; } catch (e) {}
    const saveMirrorKeys = () => { try { localStorage.setItem(MIRROR_HKEY_KEY, mirrorHKey); localStorage.setItem(MIRROR_HKEY_Z_KEY, mirrorHKeyZ); } catch (e) {} };

    // ---- Reference underlay (ghost of another saved track) -----------------
    const REF_ON_KEY = "mtRef.enabled.v1";           // "true" / "false" (default on)
    const REF_OPACITY_KEY = "mtRef.opacity.v1";      // 0.05 - 0.95
    const refOn = () => { try { return localStorage.getItem(REF_ON_KEY) !== "false"; } catch (e) { return true; } };
    const setRefOn = (v) => { try { localStorage.setItem(REF_ON_KEY, v ? "true" : "false"); } catch (e) {} };
    let refOpacity = 0.35;
    try { const v = parseFloat(localStorage.getItem(REF_OPACITY_KEY)); if (v > 0 && v <= 0.95) refOpacity = v; } catch (e) {}
    const saveRefOpacity = () => { try { localStorage.setItem(REF_OPACITY_KEY, String(refOpacity)); } catch (e) {} };

    // Shared bottom tools row (holds the Mirror + Reference buttons).
    let toolsRoot = null, mirrorBtn = null, mirrorBtnZ = null, mirrorSync = null;
    let refBtn = null, refPanel = null, refTitleEl = null, refOffEl = null, refSync = null, refActiveId = null, refActiveName = "";
    let refOffset = { x: 0, y: 0, z: 0 };

    // ---- UI ----------------------------------------------------------------
    function build(container) {
        if (!root) {
            if (!document.getElementById("mt-hotbar-style")) {
                const style = document.createElement("style");
                style.id = "mt-hotbar-style";
                style.textContent = `
#mt-hotbar { position: absolute; left: 50%; bottom: 16px; transform: translateX(-50%);
  display: flex; gap: 6px; z-index: 45; pointer-events: auto;
  font-family: ForcedSquare, Arial, sans-serif; }
#mt-hotbar .mth-slot { position: relative; width: 52px; height: 52px; box-sizing: border-box;
  background: color-mix(in srgb, var(--surface-color, #28346a) 55%, transparent);
  border: 2px solid color-mix(in srgb, var(--button-color, #112052) 75%, transparent);
  cursor: pointer; }
#mt-hotbar .mth-slot:hover { border-color: color-mix(in srgb, var(--button-hover-color, #334b77) 85%, transparent); }
#mt-hotbar .mth-slot.mth-active { border-color: var(--text-color, #fff);
  background: color-mix(in srgb, var(--button-hover-color, #334b77) 60%, transparent); }
#mt-hotbar .mth-num { position: absolute; top: 1px; left: 4px; font-size: 12px; font-style: italic;
  color: var(--text-color, #fff); opacity: .7; text-shadow: 0 1px 2px #000; pointer-events: none; }
#mt-hotbar .mth-img { position: absolute; left: 3px; right: 3px; top: 7px; bottom: 3px;
  width: calc(100% - 6px); height: calc(100% - 10px); object-fit: contain; pointer-events: none; }
#mt-hotbar .mth-chunk { position: absolute; inset: 0; display: flex; align-items: center; justify-content: center;
  flex-direction: column; color: var(--text-color, #fff); font-style: italic; pointer-events: none; }
#mt-hotbar .mth-chunk .mth-ic { font-size: 19px; line-height: 1; }
#mt-hotbar .mth-chunk .mth-n { font-size: 11px; opacity: .85; margin-top: 1px; }
#mt-hotbar .mth-badge { position: absolute; right: 1px; bottom: 0; font-size: 10px; font-style: italic; line-height: 1;
  padding: 1px 3px; color: var(--text-color, #fff); pointer-events: none;
  background: color-mix(in srgb, var(--button-color, #112052) 80%, transparent); text-shadow: 0 1px 2px #000; }
#mt-tools { position: absolute; left: 50%; bottom: 78px; transform: translateX(-50%);
  display: flex; gap: 6px; z-index: 45; pointer-events: auto; font-family: ForcedSquare, Arial, sans-serif; }
#mt-tools .mtm-btn { font: italic 15px/1 ForcedSquare, Arial, sans-serif; color: var(--text-color, #fff);
  background: color-mix(in srgb, var(--surface-color, #28346a) 80%, transparent);
  border: 2px solid color-mix(in srgb, var(--button-color, #112052) 80%, transparent);
  padding: 5px 10px; cursor: pointer; max-width: 240px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
#mt-tools .mtm-btn:hover { background: color-mix(in srgb, var(--button-hover-color, #334b77) 75%, transparent); }
#mt-tools .mtm-btn.mt-on { border-color: var(--text-color, #fff);
  background: color-mix(in srgb, var(--button-hover-color, #334b77) 70%, transparent); }
#mt-ref-panel { position: absolute; left: 50%; bottom: 120px; transform: translateX(-50%);
  width: 212px; display: none; flex-direction: column; box-sizing: border-box;
  background: var(--surface-color, #28346a); border: 2px solid var(--button-color, #112052);
  z-index: 47; pointer-events: auto; font-family: ForcedSquare, Arial, sans-serif; color: var(--text-color, #fff); }
#mt-ref-panel.mt-open { display: flex; }
#mt-ref-panel .mtr-head { display: flex; align-items: center; padding: 7px 10px 4px; font-style: italic; font-size: 15px; }
#mt-ref-panel .mtr-head .mtr-title { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#mt-ref-panel .mtr-x { cursor: pointer; opacity: .7; padding: 0 4px; }
#mt-ref-panel .mtr-x:hover { opacity: 1; }
#mt-ref-panel .mtr-move { padding: 2px 10px 6px; }
#mt-ref-panel .mtr-movelab { display: flex; justify-content: space-between; font-style: italic; font-size: 12px; opacity: .85; margin-bottom: 4px; }
#mt-ref-panel .mtr-movelab .mtr-off { opacity: .7; }
#mt-ref-panel .mtr-pad { display: grid; grid-template-columns: repeat(3, 1fr); gap: 3px; }
#mt-ref-panel .mtr-padbtn { font: 14px/1 ForcedSquare, Arial, sans-serif; color: var(--text-color, #fff);
  background: var(--surface-tertiary-color, #192042); border: 1px solid var(--button-color, #112052);
  padding: 5px 0; cursor: pointer; }
#mt-ref-panel .mtr-padbtn:hover { background: var(--button-hover-color, #334b77); }
#mt-ref-panel .mtr-padbtn.mtr-reset { font-size: 12px; opacity: .85; }
#mt-ref-panel .mtr-padsp { visibility: hidden; }
#mt-ref-panel .mtr-foot { display: flex; align-items: center; gap: 8px; padding: 6px 10px;
  border-top: 1px solid color-mix(in srgb, var(--button-color, #112052) 70%, transparent); }
#mt-ref-panel .mtr-foot .mtr-oplab { font-style: italic; font-size: 12px; opacity: .8; }
#mt-ref-panel .mtr-foot input[type=range] { flex: 1; min-width: 0; }
#mt-ref-panel .mtr-btns { display: flex; gap: 6px; padding: 0 10px 8px; }
#mt-ref-panel .mtr-btn { flex: 1; font: italic 13px ForcedSquare, Arial, sans-serif; color: var(--text-color, #fff);
  background: var(--button-color, #112052); border: none; padding: 5px 8px; cursor: pointer; }
#mt-ref-panel .mtr-btn:hover { background: var(--button-hover-color, #334b77); }
#mt-mirror-toast { position: absolute; left: 50%; bottom: 122px; transform: translateX(-50%);
  max-width: 70%; padding: 7px 14px; font: italic 14px/1.3 ForcedSquare, Arial, sans-serif; text-align: center;
  color: var(--text-color, #fff); background: color-mix(in srgb, var(--surface-tertiary-color, #192042) 92%, transparent);
  border: 1px solid color-mix(in srgb, var(--button-color, #112052) 90%, transparent);
  z-index: 46; pointer-events: none; opacity: 0; transition: opacity .2s; }
#mt-mirror-toast.mt-show { opacity: 1; }
`;
                document.head.appendChild(style);
            }

            root = document.createElement("div");
            root.id = "mt-hotbar";
            slotEls = [];
            for (let i = 0; i < SLOTS; i++) {
                const s = document.createElement("div");
                s.className = "mth-slot";
                const num = document.createElement("span"); num.className = "mth-num"; num.textContent = String(i + 1);
                s.appendChild(num);
                s.addEventListener("click", (e) => { e.stopPropagation(); (e.ctrlKey || e.metaKey || !slots[i]) ? assign(i) : select(i); });
                s.addEventListener("auxclick", (e) => { if (e.button === 1) { e.preventDefault(); e.stopPropagation(); assign(i); } });
                s.addEventListener("contextmenu", (e) => { e.preventDefault(); e.stopPropagation(); clearSlot(i); });
                for (const t of ["pointerdown", "mousedown", "dblclick", "wheel"]) s.addEventListener(t, (ev) => ev.stopPropagation());
                root.appendChild(s);
                slotEls.push(s);
            }
        }
        if (container && root.parentNode !== container) container.appendChild(root);
        root.style.display = isOn() ? "" : "none";
        render();
    }

    // A slot's contents as a parts array the chunk renderer can draw (a single part becomes a 1-part chunk,
    // keeping its colour + rotation axis so the slot preview matches what will be placed).
    function partsOf(d) {
        if (!d) return [];
        if (d.type === "chunk") return d.parts || [];
        return [{ id: d.id, offset: { x: 0, y: 0, z: 0 }, rotation: d.rotation | 0, rotationAxis: d.rotationAxis, color: d.color }];
    }

    function render() {
        if (!root) return;
        for (let i = 0; i < SLOTS; i++) {
            const el = slotEls[i], d = slots[i], num = el.querySelector(".mth-num");
            el.classList.toggle("mth-active", i === active);
            el.title = d
                ? ("Slot " + (i + 1) + " \u2014 click or press " + keyName(keys[i]) + " to use \u00B7 Ctrl+click to replace \u00B7 right-click to clear")
                : ("Slot " + (i + 1) + " (empty) \u2014 select a block or copy a chunk, then click or press " + keyName(keys[i]) + " to store it here");
            el.innerHTML = ""; el.appendChild(num);
            if (!d) continue;
            const parts = partsOf(d);
            if (d.thumb) {
                const img = document.createElement("img"); img.className = "mth-img"; img.src = d.thumb; el.appendChild(img);
            } else {
                if (d.type === "chunk") {
                    const c = document.createElement("div"); c.className = "mth-chunk";
                    const ic = document.createElement("span"); ic.className = "mth-ic"; ic.textContent = "\u25A6"; c.appendChild(ic); el.appendChild(c);
                }
                if (bridge && bridge.chunkThumb) bridge.chunkThumb(parts).then((u) => { if (u) { d.thumb = u; saveSlots(); render(); } }).catch(() => {});
            }
            if (d.type === "chunk") {
                const badge = document.createElement("span"); badge.className = "mth-badge"; badge.textContent = String(d.parts ? d.parts.length : (d.count || 0));
                el.appendChild(badge);
            }
        }
    }

    function select(i) {
        if (i < 0 || i >= SLOTS) return;
        active = i; saveActive(); render();
        const d = slots[i];
        if (d && bridge && bridge.apply) { bridge.apply(d); if (bridge.click) bridge.click(); }
    }

    function assign(i) {
        if (i < 0 || i >= SLOTS || !bridge || !bridge.capture) return;
        const d = bridge.capture();
        if (!d) return;                       // nothing currently selected / no chunk active
        slots[i] = d; saveSlots();
        active = i; saveActive();
        if (bridge.chunkThumb) bridge.chunkThumb(partsOf(d)).then((u) => { if (u) { d.thumb = u; saveSlots(); render(); } }).catch(() => {});
        render();
        if (bridge.click) bridge.click();
    }

    function clearSlot(i) {
        if (i < 0 || i >= SLOTS) return;
        slots[i] = null; saveSlots(); render();
    }

    // ---- Mirror control -----------------------------------------------------
    function editorOpen() {
        try { const c = bridge && bridge.container && bridge.container();
            return !!(c && c.isConnected && c.offsetParent !== null && !(c.closest && c.closest("[inert]"))); }
        catch (e) { return false; }
    }

    let toastEl = null, toastTimer = 0;
    function toast(text) {
        const c = (bridge && bridge.container && bridge.container()) || document.body;
        if (!toastEl) { toastEl = document.createElement("div"); toastEl.id = "mt-mirror-toast"; }
        if (toastEl.parentNode !== c) c.appendChild(toastEl);
        toastEl.textContent = text; toastEl.classList.add("mt-show");
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { if (toastEl) toastEl.classList.remove("mt-show"); }, 4500);
    }

    function doMirror(axis) {
        if (!bridge || !bridge.mirror) return;
        let res; try { res = bridge.mirror(axis); } catch (e) { return; }
        if (bridge.click) bridge.click();
        if (!res || !res.ok) { toast("Nothing to mirror \u2014 copy or cut a section first, then mirror."); return; }
        let msg = (axis === "y" ? "Flipped " : "Mirrored ") + res.total + " part" + (res.total === 1 ? "" : "s") + " \u2014 place it with paste / click";
        if (res.flagged && res.flagged.length) {
            const names = res.flagged.slice(0, 4).map(humanize).join(", ") + (res.flagged.length > 4 ? "\u2026" : "");
            msg += " \u00B7 " + res.flagged.length + " may not mirror cleanly: " + names;
        }
        toast(msg);
    }

    function buildTools(container) {
        if (!container) return;
        if (!toolsRoot) {
            toolsRoot = document.createElement("div"); toolsRoot.id = "mt-tools";
            mirrorBtn = document.createElement("button"); mirrorBtn.type = "button"; mirrorBtn.className = "mtm-btn";
            mirrorBtn.textContent = "\u21C4 Mirror";
            mirrorBtn.addEventListener("click", (e) => { e.stopPropagation(); doMirror("x"); });

            mirrorBtnZ = document.createElement("button"); mirrorBtnZ.type = "button"; mirrorBtnZ.className = "mtm-btn";
            mirrorBtnZ.textContent = "\u21C5 Mirror";
            mirrorBtnZ.addEventListener("click", (e) => { e.stopPropagation(); doMirror("z"); });

            refBtn = document.createElement("button"); refBtn.type = "button"; refBtn.className = "mtm-btn";
            refBtn.textContent = "\u29C9 Reference";
            refBtn.title = "Show a dimmed ghost of another saved track to build alongside";
            refBtn.addEventListener("click", (e) => { e.stopPropagation(); onRefButton(); });

            for (const b of [mirrorBtn, mirrorBtnZ, refBtn])
                for (const t of ["pointerdown", "mousedown", "dblclick", "wheel"]) b.addEventListener(t, (ev) => ev.stopPropagation());

            toolsRoot.append(mirrorBtn, mirrorBtnZ, refBtn);
            buildRefPanel();
        }
        updateMirrorTitles();
        if (toolsRoot.parentNode !== container) container.appendChild(toolsRoot);
        if (refPanel && refPanel.parentNode !== container) container.appendChild(refPanel);
        updateToolsVisibility();
    }

    function updateMirrorTitles() {
        if (mirrorBtn) mirrorBtn.title = "Mirror the copied section left \u2194 right (X axis)" + (mirrorHKey ? " \u2014 " + keyName(mirrorHKey) : "");
        if (mirrorBtnZ) mirrorBtnZ.title = "Mirror the copied section forward \u2194 back (Z axis)" + (mirrorHKeyZ ? " \u2014 " + keyName(mirrorHKeyZ) : "");
    }

    function updateToolsVisibility() {
        const m = mirrorEnabled() ? "" : "none";
        if (mirrorBtn) mirrorBtn.style.display = m;
        if (mirrorBtnZ) mirrorBtnZ.style.display = m;
        if (refBtn) refBtn.style.display = refOn() ? "" : "none";
    }

    // ---- Reference control panel (track picked via the editor's own Load dialog) ----
    function buildRefPanel() {
        refPanel = document.createElement("div"); refPanel.id = "mt-ref-panel";
        const head = document.createElement("div"); head.className = "mtr-head";
        refTitleEl = document.createElement("span"); refTitleEl.className = "mtr-title"; refTitleEl.textContent = "Reference";
        const x = document.createElement("span"); x.className = "mtr-x"; x.textContent = "\u2715"; x.title = "Close this panel";
        x.addEventListener("click", (e) => { e.stopPropagation(); closeRefPanel(); });
        head.append(refTitleEl, x);

        // Move pad: nudge the ghost by whole grid cells so you can line it up with your build.
        const moveWrap = document.createElement("div"); moveWrap.className = "mtr-move";
        const moveLab = document.createElement("div"); moveLab.className = "mtr-movelab"; moveLab.textContent = "Move";
        refOffEl = document.createElement("span"); refOffEl.className = "mtr-off"; refOffEl.textContent = "0, 0, 0";
        moveLab.appendChild(refOffEl);
        const grid = document.createElement("div"); grid.className = "mtr-pad";
        const nudge = (dx, dy, dz) => { if (!bridge || !bridge.nudgeUnderlay) return; const o = bridge.nudgeUnderlay(dx, dy, dz); if (o) { refOffset = o; updateOff(); } };
        const padBtn = (label, title, dx, dy, dz) => {
            const b = document.createElement("button"); b.type = "button"; b.className = "mtr-padbtn"; b.textContent = label; b.title = title;
            b.addEventListener("click", (e) => { e.stopPropagation(); nudge(dx, dy, dz); });
            return b;
        };
        // row 1: forward / up ; row 2: left / reset / right ; row 3: back / down
        const blank = () => { const s = document.createElement("span"); s.className = "mtr-padsp"; return s; };
        const reset = document.createElement("button"); reset.type = "button"; reset.className = "mtr-padbtn mtr-reset"; reset.textContent = "\u25C9"; reset.title = "Reset position";
        reset.addEventListener("click", (e) => { e.stopPropagation(); if (bridge && bridge.nudgeUnderlay) { const o = bridge.getUnderlayOffset && bridge.getUnderlayOffset(); if (o) bridge.nudgeUnderlay(-o.x, -o.y, -o.z); refOffset = { x: 0, y: 0, z: 0 }; updateOff(); } });
        grid.append(
            padBtn("\u2191", "Forward", 0, 0, -1), padBtn("\u25B2", "Up", 0, 1, 0), blank(),
            padBtn("\u2190", "Left", -1, 0, 0), reset, padBtn("\u2192", "Right", 1, 0, 0),
            padBtn("\u2193", "Back", 0, 0, 1), padBtn("\u25BC", "Down", 0, -1, 0), blank()
        );
        moveWrap.append(moveLab, grid);

        const foot = document.createElement("div"); foot.className = "mtr-foot";
        const oplab = document.createElement("span"); oplab.className = "mtr-oplab"; oplab.textContent = "Opacity";
        const slider = document.createElement("input"); slider.type = "range"; slider.min = "5"; slider.max = "90"; slider.step = "5";
        slider.value = String(Math.round(refOpacity * 100));
        slider.addEventListener("input", () => { refOpacity = parseInt(slider.value, 10) / 100; saveRefOpacity(); if (bridge && bridge.setUnderlayOpacity) bridge.setUnderlayOpacity(refOpacity); });
        foot.append(oplab, slider);

        const btns = document.createElement("div"); btns.className = "mtr-btns";
        const change = document.createElement("button"); change.className = "mtr-btn"; change.type = "button"; change.textContent = "Change\u2026";
        change.title = "Pick a different track"; change.addEventListener("click", (e) => { e.stopPropagation(); openNativePicker(); });
        const hide = document.createElement("button"); hide.className = "mtr-btn mtr-hide"; hide.type = "button"; hide.textContent = "Hide";
        hide.addEventListener("click", (e) => { e.stopPropagation(); clearRef(); });
        btns.append(change, hide);

        refPanel.append(head, moveWrap, foot, btns);
        for (const t of ["pointerdown", "mousedown", "click", "dblclick", "wheel", "keyup", "keypress"]) refPanel.addEventListener(t, (ev) => ev.stopPropagation());
    }

    function updateOff() { if (refOffEl) refOffEl.textContent = refOffset.x + ", " + refOffset.y + ", " + refOffset.z; }
    function closeRefPanel() { if (refPanel) refPanel.classList.remove("mt-open"); }
    function openRefPanel() { if (refPanel) refPanel.classList.add("mt-open"); }

    // Reference button: no ghost yet -> open the game's own Load dialog to pick one; ghost active -> toggle the control panel.
    function onRefButton() {
        if (bridge && bridge.underlayActive && bridge.underlayActive()) {
            refPanel && refPanel.classList.contains("mt-open") ? closeRefPanel() : openRefPanel();
        } else openNativePicker();
    }
    function openNativePicker() { if (bridge && bridge.openRefPicker) bridge.openRefPicker(); }

    // Called by the patched editor when a track is chosen in the Load dialog while in reference mode.
    // meta is the track's {name, author, lastModified}; loaderFn resolves to its TrackData.
    function onRefPicked(meta, loaderFn) {
        if (!bridge || !bridge.showUnderlayFromLoader) return;
        const name = (meta && meta.name) ? meta.name : "Reference";
        refOffset = { x: 0, y: 0, z: 0 };
        toast("Loading reference\u2026");
        bridge.showUnderlayFromLoader(loaderFn, refOpacity, refOffset).then((r) => {
            if (r && r.ok) { refActiveId = name; refActiveName = name; updateRefBtn(); updateOff(); openRefPanel(); toast("Reference: " + name + " (" + r.parts + " parts) \u2014 use Move to line it up"); }
            else if (r && r.tooLarge) toast("\u201C" + name + "\u201D is too large to show as a reference (" + r.parts + " parts).");
            else toast("Couldn't load that track as a reference.");
        }).catch(() => toast("Couldn't load that track as a reference."));
    }

    function clearRef() {
        if (bridge && bridge.hideUnderlay) bridge.hideUnderlay();
        refActiveId = null; refActiveName = ""; refOffset = { x: 0, y: 0, z: 0 }; updateRefBtn(); closeRefPanel();
    }

    function updateRefBtn() {
        if (!refBtn) return;
        if (refActiveId) { refBtn.textContent = "\u29C9 " + refActiveName; refBtn.classList.add("mt-on"); }
        else { refBtn.textContent = "\u29C9 Reference"; refBtn.classList.remove("mt-on"); }
    }

    // ---- Keyboard: slot keys (capture phase, before the editor) -------------
    function visible() {
        return root && root.style.display !== "none" && root.offsetParent !== null &&
            !(root.closest && root.closest("[inert]"));
    }
    function onKey(e) {
        if (e.type !== "keydown" || e.repeat) return;
        if (capturingSlot >= 0 || window.__misoClipKeyBindCapturing) return;
        const t = e.target;
        if (t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
        // Mirror keys work whenever the editor is open, even if the hotbar is hidden.
        if (mirrorEnabled() && editorOpen()) {
            if (mirrorHKey && e.code === mirrorHKey) { e.preventDefault(); e.stopPropagation(); doMirror("x"); return; }
            if (mirrorHKeyZ && e.code === mirrorHKeyZ) { e.preventDefault(); e.stopPropagation(); doMirror("z"); return; }
        }
        if (!visible()) return;
        const idx = keys.indexOf(e.code);
        if (idx < 0) return;
        e.preventDefault(); e.stopPropagation();
        (e.ctrlKey || e.metaKey || !slots[idx]) ? assign(idx) : select(idx);
    }
    window.addEventListener("keydown", onKey, true);

    // ---- Part search (mounted at the top of the right-hand part panel) ------
    const SEARCH_ON_KEY = "mtSearch.enabled.v1";
    const searchOn = () => { try { return localStorage.getItem(SEARCH_ON_KEY) !== "false"; } catch (e) { return true; } };
    const setSearchOn = (v) => { try { localStorage.setItem(SEARCH_ON_KEY, v ? "true" : "false"); } catch (e) {} };
    let palette = null, searchWrap = null, searchInput = null, searchResults = null, searchSync = null;
    const thumbCache = new Map();
    const humanize = (s) => String(s == null ? "" : s).replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2");

    function buildSearch(container) {
        if (!container) return;
        palette = container;
        if (!document.getElementById("mt-search-style")) {
            const style = document.createElement("style");
            style.id = "mt-search-style";
            style.textContent = `
.side-panel .mts-wrap { position: sticky; top: 0; z-index: 6; box-sizing: border-box; display: flex;
  min-width: 164px; padding: 2px 10px 4px; background: var(--surface-color, #28346a); }
.side-panel .mts-wrap .search-bar-container { display: flex; flex-grow: 1; min-width: 0; position: relative; }
.side-panel .mts-wrap .search-bar-container > input { flex: 1 1 0; min-width: 0; outline: none; }
.side-panel .mts-results { display: none; grid-template-columns: repeat(2, 86px); justify-content: center; gap: 4px; padding: 0 6px 8px; }
.side-panel.mt-searching .mts-results { display: grid; }
.side-panel.mt-searching > .category-panel,
.side-panel.mt-searching > .part-panel,
.side-panel.mt-searching > .color-panel { display: none !important; }
.side-panel .mts-tile { position: relative; cursor: pointer; box-sizing: border-box; padding: 2px;
  background: color-mix(in srgb, var(--button-color, #112052) 45%, transparent);
  border: 1px solid transparent; display: flex; flex-direction: column; align-items: center; }
.side-panel .mts-tile:hover { border-color: var(--text-color, #fff);
  background: color-mix(in srgb, var(--button-hover-color, #334b77) 60%, transparent); }
.side-panel .mts-img { width: 100%; height: 44px; object-fit: contain; pointer-events: none; }
.side-panel .mts-label { width: 100%; font-size: 8.5px; line-height: 1.05; text-align: center;
  color: var(--text-color, #fff); overflow: hidden; pointer-events: none; }
.side-panel .mts-empty { grid-column: 1 / -1; padding: 12px 6px; text-align: center; font-style: italic;
  color: var(--text-color, #fff); opacity: .6; font-size: 12px; }
`;
            document.head.appendChild(style);
        }
        if (!searchWrap) {
            searchWrap = document.createElement("div"); searchWrap.className = "mts-wrap";
            const bar = document.createElement("div"); bar.className = "search-bar-container";
            searchInput = document.createElement("input");
            searchInput.type = "text"; searchInput.spellcheck = false; searchInput.autocomplete = "off";
            searchInput.autocapitalize = "off"; searchInput.enterKeyHint = "search"; searchInput.size = 1;
            searchInput.placeholder = "Search\u2026";
            const searchIcon = document.createElement("img"); searchIcon.src = "images/search.svg";
            bar.append(searchInput, searchIcon);
            searchWrap.appendChild(bar);
            searchResults = document.createElement("div"); searchResults.className = "mts-results";
            searchInput.addEventListener("input", runSearch);
            searchInput.addEventListener("keydown", (e) => {
                e.stopPropagation();
                if (e.key === "Escape") { searchInput.value = ""; runSearch(); searchInput.blur(); }
            });
            // Tell the editor we're typing so its shortcuts (Escape to exit, copy/cut/fill, etc.) don't fire.
            searchInput.addEventListener("focus", () => { try { bridge && bridge.setTyping && bridge.setTyping(true); } catch (e) {} });
            searchInput.addEventListener("blur", () => { try { bridge && bridge.setTyping && bridge.setTyping(false); } catch (e) {} });
            for (const t of ["pointerdown", "mousedown", "click", "dblclick", "wheel", "keyup", "keypress"]) {
                searchWrap.addEventListener(t, (ev) => ev.stopPropagation());
                searchResults.addEventListener(t, (ev) => ev.stopPropagation());
            }
        }
        if (searchWrap.parentNode !== container) {
            container.insertBefore(searchWrap, container.firstChild);
            container.insertBefore(searchResults, searchWrap.nextSibling);
        }
        searchWrap.style.display = searchOn() ? "" : "none";
        if (!searchOn()) palette.classList.remove("mt-searching");
    }

    function runSearch() {
        if (!searchResults || !palette) return;
        const q = searchInput.value.trim().toLowerCase();
        searchResults.innerHTML = "";
        if (!q || !bridge || !bridge.parts) { palette.classList.remove("mt-searching"); return; }
        palette.classList.add("mt-searching");
        let list = []; try { list = bridge.parts() || []; } catch (e) { list = []; }
        const seen = new Set(), matches = [];
        for (const p of list) {
            if (p.id == null || seen.has(p.id)) continue;
            const human = humanize(p.name), hay = (human + " " + (p.name || "") + " " + (p.category || "")).toLowerCase();
            if (hay.indexOf(q) < 0) continue;
            seen.add(p.id); matches.push({ id: p.id, label: human });
            if (matches.length >= 80) break;
        }
        if (!matches.length) {
            const e = document.createElement("div"); e.className = "mts-empty"; e.textContent = "No parts found";
            searchResults.appendChild(e); return;
        }
        for (const m of matches) {
            const tile = document.createElement("div"); tile.className = "mts-tile"; tile.title = m.label;
            const img = document.createElement("img"); img.className = "mts-img";
            const cached = thumbCache.get(m.id);
            if (cached) img.src = cached;
            else if (bridge.thumb) bridge.thumb(m.id).then((u) => { if (u) { thumbCache.set(m.id, u); img.src = u; } }).catch(() => {});
            const label = document.createElement("div"); label.className = "mts-label"; label.textContent = m.label;
            tile.append(img, label);
            tile.addEventListener("click", () => {
                if (bridge.selectById) bridge.selectById(m.id);
                if (bridge.click) bridge.click();
                searchInput.value = ""; searchResults.innerHTML = ""; palette.classList.remove("mt-searching");
            });
            searchResults.appendChild(tile);
        }
    }

    // ---- Public API (called by the patched editor) -------------------------
    window.__misoHotbar = {
        editor(cb) {
            bridge = cb;
            build(cb && cb.container ? cb.container() : null);
            buildTools(cb && cb.container ? cb.container() : null);
            // Start each editor session with no reference ghost (clear any stale one).
            try { if (cb && cb.hideUnderlay) cb.hideUnderlay(); } catch (e) {}
            refActiveId = null; refActiveName = ""; refOffset = { x: 0, y: 0, z: 0 }; updateRefBtn(); updateOff(); closeRefPanel();
            // The part palette is built slightly after this hook fires, so mount the search once it exists.
            let tries = 0;
            const mountSearch = () => {
                const pc = cb && cb.paletteContainer ? cb.paletteContainer() : null;
                if (pc) buildSearch(pc);
                else if (tries++ < 120) requestAnimationFrame(mountSearch);
            };
            mountSearch();
        },
        // The editor calls this when a track is chosen in the Load dialog opened in reference mode.
        onRefPicked(id, loaderFn) { onRefPicked(id, loaderFn); },
        // The editor calls this when it is exited, so we drop the reference UI state too.
        onEditorExit() { refActiveId = null; refActiveName = ""; refOffset = { x: 0, y: 0, z: 0 }; updateRefBtn(); updateOff(); closeRefPanel(); },
        installSettings(container) { installSettings(container); },
    };

    // ---- Settings (added to the main game Settings, like the straightness meter) ----
    function installSettings(container) {
        if (!container) return;
        const row = (text) => {
            const r = document.createElement("div"), p = document.createElement("p"), w = document.createElement("div");
            r.className = "setting"; p.textContent = text; w.className = "button-wrapper"; r.append(p, w); container.appendChild(r);
            return w;
        };

        const w1 = row("Editor hotbar"), off = document.createElement("button"), on = document.createElement("button");
        off.className = on.className = "button"; off.type = on.type = "button"; off.textContent = "Off"; on.textContent = "On"; w1.append(off, on);
        syncSettings = () => { off.classList.toggle("selected", !isOn()); on.classList.toggle("selected", isOn()); };
        off.addEventListener("click", () => { setOn(false); if (root) root.style.display = "none"; syncSettings(); });
        on.addEventListener("click", () => { setOn(true); if (root) root.style.display = ""; syncSettings(); });
        syncSettings();

        const w2 = row("Hotbar slot keys");
        w2.style.flexWrap = "wrap"; w2.style.justifyContent = "flex-end"; w2.style.gap = "4px";
        for (let i = 0; i < SLOTS; i++) {
            const b = document.createElement("button"); b.className = "button"; b.type = "button";
            b.style.minWidth = "32px"; b.style.padding = "4px 6px";
            b.textContent = keyName(keys[i]); b.title = "Slot " + (i + 1) + ": click, then press a key (Escape = none)";
            b.addEventListener("click", () => {
                b.textContent = "\u2026";
                capturingSlot = i; window.__misoClipKeyBindCapturing = true;
                const cap = (ev) => {
                    window.removeEventListener("keydown", cap, true);
                    capturingSlot = -1; window.__misoClipKeyBindCapturing = false;
                    ev.preventDefault(); ev.stopImmediatePropagation();
                    keys[i] = ev.code === "Escape" ? "" : ev.code; saveKeys();
                    b.textContent = keyName(keys[i]);
                };
                window.addEventListener("keydown", cap, true);
            });
            w2.appendChild(b);
        }

        const w3 = row("Hotbar slots"), reset = document.createElement("button");
        reset.className = "button"; reset.type = "button"; reset.textContent = "Clear all";
        w3.append(reset);
        reset.addEventListener("click", () => { slots = new Array(SLOTS).fill(null); saveSlots(); render(); });

        const w4 = row("Part search"), soff = document.createElement("button"), son = document.createElement("button");
        soff.className = son.className = "button"; soff.type = son.type = "button"; soff.textContent = "Off"; son.textContent = "On"; w4.append(soff, son);
        searchSync = () => { soff.classList.toggle("selected", !searchOn()); son.classList.toggle("selected", searchOn()); };
        soff.addEventListener("click", () => { setSearchOn(false); if (searchWrap) searchWrap.style.display = "none"; if (palette) palette.classList.remove("mt-searching"); searchSync(); });
        son.addEventListener("click", () => { setSearchOn(true); if (searchWrap) searchWrap.style.display = ""; searchSync(); });
        searchSync();

        // Rebind helper for single keys (mirror).
        const mkRebind = (getV, setV) => {
            const b = document.createElement("button"); b.className = "button"; b.type = "button";
            b.style.minWidth = "56px"; b.textContent = keyName(getV()); b.title = "Click, then press a key (Escape = none)";
            b.addEventListener("click", () => {
                b.textContent = "\u2026"; capturingSlot = 999; window.__misoClipKeyBindCapturing = true;
                const cap = (ev) => {
                    window.removeEventListener("keydown", cap, true);
                    capturingSlot = -1; window.__misoClipKeyBindCapturing = false;
                    ev.preventDefault(); ev.stopImmediatePropagation();
                    setV(ev.code === "Escape" ? "" : ev.code); b.textContent = keyName(getV());
                };
                window.addEventListener("keydown", cap, true);
            });
            return b;
        };

        const w5 = row("Mirror selection"), xoff = document.createElement("button"), xon = document.createElement("button");
        xoff.className = xon.className = "button"; xoff.type = xon.type = "button"; xoff.textContent = "Off"; xon.textContent = "On"; w5.append(xoff, xon);
        mirrorSync = () => { xoff.classList.toggle("selected", !mirrorEnabled()); xon.classList.toggle("selected", mirrorEnabled()); };
        xoff.addEventListener("click", () => { setMirrorEnabled(false); updateToolsVisibility(); mirrorSync(); });
        xon.addEventListener("click", () => { setMirrorEnabled(true); updateToolsVisibility(); mirrorSync(); });
        mirrorSync();

        const w6 = row("Mirror key (left \u2194 right)");
        w6.append(mkRebind(() => mirrorHKey, (v) => { mirrorHKey = v; saveMirrorKeys(); updateMirrorTitles(); }));

        const w6b = row("Mirror key (forward \u2194 back)");
        w6b.append(mkRebind(() => mirrorHKeyZ, (v) => { mirrorHKeyZ = v; saveMirrorKeys(); updateMirrorTitles(); }));

        const w7 = row("Reference underlay"), roff = document.createElement("button"), ron = document.createElement("button");
        roff.className = ron.className = "button"; roff.type = ron.type = "button"; roff.textContent = "Off"; ron.textContent = "On"; w7.append(roff, ron);
        refSync = () => { roff.classList.toggle("selected", !refOn()); ron.classList.toggle("selected", refOn()); };
        roff.addEventListener("click", () => { setRefOn(false); closeRefPanel(); updateToolsVisibility(); refSync(); });
        ron.addEventListener("click", () => { setRefOn(true); updateToolsVisibility(); refSync(); });
        refSync();
    }
})();
