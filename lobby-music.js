/* MisoTweaks Lobby Music — synced YouTube playback for multiplayer lobbies.
 *
 * The host picks a YouTube video; everyone in the lobby hears it in sync. The choice and
 * playback position travel over a DEDICATED P2P data channel ("mtmusic") that we add to every
 * RTCPeerConnection the game makes — it runs parallel to the game's own reliable/unreliable
 * channels and never touches the deterministic lockstep protocol. Each client embeds the video
 * with YouTube's official IFrame Player API (nothing is downloaded or re-hosted; it's the same
 * as everyone opening the same link). Host-only control by default; the host can let others change it.
 *
 * Topology: MisoTweaks multiplayer is a star (joiners each open one RTCPeerConnection to the host).
 * So the host is the hub: guest control requests go to the host, and the host re-broadcasts state
 * to everyone. Against an unmodded peer the negotiated channel simply never opens — no music, no harm.
 */
(() => {
    "use strict";

    const ENABLED_KEY = "mtLobbyMusic.enabled.v1";   // "true" / "false" (default on)
    const VOL_KEY = "mtLobbyMusic.volume.v1";        // 0 - 100 (local only)
    const MUTE_KEY = "mtLobbyMusic.muted.v1";        // "true" / "false" (local only)
    const enabled = () => { try { return localStorage.getItem(ENABLED_KEY) !== "false"; } catch (e) { return true; } };
    const setEnabled = (v) => { try { localStorage.setItem(ENABLED_KEY, v ? "true" : "false"); } catch (e) {} };
    let localVol = 70; try { const v = parseInt(localStorage.getItem(VOL_KEY), 10); if (v >= 0 && v <= 100) localVol = v; } catch (e) {}
    let localMuted = false; try { localMuted = localStorage.getItem(MUTE_KEY) === "true"; } catch (e) {}
    const saveLocal = () => { try { localStorage.setItem(VOL_KEY, String(localVol)); localStorage.setItem(MUTE_KEY, localMuted ? "true" : "false"); } catch (e) {} };

    const CHAN_LABEL = "mtmusic", CHAN_ID = 1000;

    // ---- Shared state (host-authoritative) --------------------------------
    // videoId: current YouTube id | null ; playing: bool ; time: seconds at `at` ; at: Date.now() epoch ; title: string
    let state = { videoId: null, playing: false, time: 0, at: 0, title: "", allowGuests: false };
    let isHost = false, inLobby = false, forceShow = false;
    const channels = new Set();     // open "mtmusic" data channels

    // ---- YouTube IFrame player --------------------------------------------
    let player = null, ytReady = false, pendingApply = false, needGesture = false, lastVid = null;

    function loadYT() {
        if (window.YT && window.YT.Player) { buildPlayer(); return; }
        if (document.getElementById("mt-yt-api")) return;
        const prev = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = () => { try { prev && prev(); } catch (e) {} buildPlayer(); };
        const s = document.createElement("script"); s.id = "mt-yt-api"; s.src = "https://www.youtube.com/iframe_api";
        (document.head || document.documentElement).appendChild(s);
    }

    function buildPlayer() {
        if (player || !window.YT || !window.YT.Player) return;
        let host = document.getElementById("mt-yt-host");
        if (!host) {
            host = document.createElement("div"); host.id = "mt-yt-host";
            // Kept in the DOM (not display:none) at 1px so audio keeps playing while the panel is closed.
            host.style.cssText = "position:fixed;left:0;bottom:0;width:1px;height:1px;overflow:hidden;opacity:.01;pointer-events:none;z-index:-1;";
            const inner = document.createElement("div"); inner.id = "mt-yt-player"; host.appendChild(inner);
            document.body.appendChild(host);
        }
        try {
            player = new YT.Player("mt-yt-player", {
                width: "200", height: "120",
                playerVars: { autoplay: 0, controls: 0, disablekb: 1, modestbranding: 1, rel: 0, playsinline: 1, fs: 0 },
                events: {
                    onReady: () => {
                        ytReady = true;
                        try { player.setVolume(localVol); localMuted ? player.mute() : player.unMute(); } catch (e) {}
                        if (pendingApply) { pendingApply = false; applyState(); }
                        updatePanel();
                    },
                    onStateChange: () => { updatePanel(); checkGesture(); },
                    onError: () => { setNow("Couldn't play that video"); }
                }
            });
        } catch (e) {}
    }

    // ---- YouTube URL / id parsing -----------------------------------------
    function parseVideo(input) {
        if (!input) return null;
        const s = String(input).trim();
        if (/^[\w-]{11}$/.test(s)) return { id: s, t: 0 };
        let m, id = null, t = 0;
        try {
            const u = new URL(s.indexOf("http") === 0 ? s : "https://" + s);
            if (u.hostname.indexOf("youtu.be") >= 0) id = u.pathname.slice(1, 12);
            else if (u.searchParams.get("v")) id = u.searchParams.get("v");
            else if ((m = u.pathname.match(/\/(?:embed|shorts|v)\/([\w-]{11})/))) id = m[1];
            const tp = u.searchParams.get("t") || u.searchParams.get("start");
            if (tp) { const mm = String(tp).match(/(?:(\d+)m)?(?:(\d+)s?)?/); t = mm ? (parseInt(mm[1] || 0, 10) * 60 + parseInt(mm[2] || 0, 10)) : parseInt(tp, 10) || 0; }
        } catch (e) {
            m = s.match(/[\w-]{11}/); if (m) id = m[0];
        }
        return (id && /^[\w-]{11}$/.test(id)) ? { id: id, t: t || 0 } : null;
    }

    // ---- Apply shared state to this client's player -----------------------
    function targetTime() { return Math.max(0, state.time + (state.playing ? (Date.now() - state.at) / 1000 : 0)); }

    function applyState() {
        if (!enabled()) return;
        if (!player || !ytReady) { pendingApply = true; return; }
        try {
            if (!state.videoId) { player.stopVideo(); lastVid = null; updatePanel(); return; }
            const tt = targetTime();
            if (state.videoId !== lastVid) {
                lastVid = state.videoId;
                player.loadVideoById({ videoId: state.videoId, startSeconds: tt });
                if (!state.playing) setTimeout(() => { try { player.pauseVideo(); } catch (e) {} }, 350);
            } else if (state.playing) {
                let cur = 0; try { cur = player.getCurrentTime() || 0; } catch (e) {}
                if (Math.abs(cur - tt) > 2) { try { player.seekTo(tt, true); } catch (e) {} }
                try { if (player.getPlayerState() !== 1) player.playVideo(); } catch (e) {}
            } else {
                try { player.pauseVideo(); } catch (e) {}
            }
            try { player.setVolume(localMuted ? 0 : localVol); localMuted ? player.mute() : player.unMute(); } catch (e) {}
            setTimeout(checkGesture, 900);
        } catch (e) {}
        updatePanel();
    }

    // Browsers block autoplay with sound until a gesture; if we should be playing but aren't, prompt a click.
    function checkGesture() {
        try {
            if (state.videoId && state.playing && player && player.getPlayerState && player.getPlayerState() !== 1 && player.getPlayerState() !== 3) {
                needGesture = true; updatePanel();
            } else { needGesture = false; updatePanel(); }
        } catch (e) {}
    }

    // ---- Networking: broadcast / receive over the mtmusic channels --------
    function send(ch, obj) { try { if (ch.readyState === "open") ch.send(JSON.stringify(obj)); } catch (e) {} }
    function broadcast(obj) { channels.forEach((ch) => send(ch, obj)); }
    function stateMsg() { return { t: "state", videoId: state.videoId, playing: state.playing, time: state.time, at: state.at, title: state.title, allowGuests: state.allowGuests }; }

    function handleMessage(ch, data) {
        let msg; try { msg = JSON.parse(data); } catch (e) { return; }
        if (!msg || typeof msg !== "object") return;
        if (msg.t === "state") {
            // Only guests accept state (from the host). The host is the source of truth.
            if (isHost) return;
            state = { videoId: msg.videoId || null, playing: !!msg.playing, time: +msg.time || 0, at: +msg.at || Date.now(), title: msg.title || "", allowGuests: !!msg.allowGuests };
            applyState();
        } else if (msg.t === "ctl") {
            // A guest asked to change something. Only the host acts on it, and only if guests are allowed.
            if (!isHost || !state.allowGuests) return;
            applyControl(msg);
        }
    }

    // Host applies a control (its own, or a guest's relayed one), then tells everyone.
    function applyControl(c) {
        if (c.action === "set" && c.videoId) { state.videoId = c.videoId; state.time = +c.time || 0; state.playing = true; state.at = Date.now(); state.title = ""; }
        else if (c.action === "play") { state.time = c.time != null ? +c.time : curTime(); state.at = Date.now(); state.playing = true; }
        else if (c.action === "pause") { state.time = c.time != null ? +c.time : curTime(); state.at = Date.now(); state.playing = false; }
        else if (c.action === "seek") { state.time = +c.time || 0; state.at = Date.now(); }
        else return;
        applyState();
        // Pull the real title once the player knows it, then rebroadcast.
        broadcast(stateMsg());
        setTimeout(() => { const nt = videoTitle(); if (nt && nt !== state.title) { state.title = nt; broadcast(stateMsg()); updatePanel(); } }, 1200);
    }

    function curTime() { try { return player ? (player.getCurrentTime() || 0) : 0; } catch (e) { return 0; } }
    function videoTitle() { try { const d = player && player.getVideoData && player.getVideoData(); return d && d.title ? d.title : ""; } catch (e) { return ""; } }

    // A control initiated on THIS client (host acts directly; a guest sends a request to the host).
    function initControl(c) {
        if (isHost) applyControl(c);
        else if (state.allowGuests) broadcast({ t: "ctl", action: c.action, videoId: c.videoId, time: c.time });
    }

    function onChannelOpen(ch) {
        if (isHost) send(ch, stateMsg());   // sync a freshly-joined peer
        updatePanel();
    }
    function onChannelClose() {
        if (channels.size === 0) { inLobby = false; stopAll(); }
        updatePanel();
    }
    function stopAll() {
        state = { videoId: null, playing: false, time: 0, at: 0, title: "", allowGuests: false };
        lastVid = null; try { if (player) player.stopVideo(); } catch (e) {}
        updatePanel();
    }

    // ---- Transport hooks: wrap RTCPeerConnection + WebSocket --------------
    function attachChannel(pc) {
        let ch;
        try { ch = pc.createDataChannel(CHAN_LABEL, { negotiated: true, id: CHAN_ID, ordered: true }); } catch (e) { return; }
        ch.onopen = () => { channels.add(ch); onChannelOpen(ch); };
        ch.onclose = () => { channels.delete(ch); onChannelClose(); };
        ch.onerror = () => {};
        ch.onmessage = (ev) => handleMessage(ch, ev.data);
    }

    function wrapRTC() {
        const Native = window.RTCPeerConnection || window.webkitRTCPeerConnection;
        if (!Native || Native.__mtWrapped) return;
        const Wrapped = function (...args) {
            const pc = new Native(...args);
            try { if (enabled()) attachChannel(pc); } catch (e) {}
            return pc;
        };
        Wrapped.prototype = Native.prototype;
        try { Object.setPrototypeOf(Wrapped, Native); } catch (e) {}
        Wrapped.__mtWrapped = true;
        try { window.RTCPeerConnection = Wrapped; } catch (e) {}
        try { if (window.webkitRTCPeerConnection) window.webkitRTCPeerConnection = Wrapped; } catch (e) {}
    }

    function wrapWS() {
        const Native = window.WebSocket;
        if (!Native || Native.__mtWrapped) return;
        const Wrapped = function (url, protocols) {
            const ws = protocols !== undefined ? new Native(url, protocols) : new Native(url);
            try {
                const u = String(url);
                if (u.indexOf("/multiplayer/host") >= 0) { isHost = true; enterLobby(); }
                else if (u.indexOf("/multiplayer/join") >= 0) { isHost = false; enterLobby(); }
            } catch (e) {}
            return ws;
        };
        Wrapped.prototype = Native.prototype;
        for (const k of ["CONNECTING", "OPEN", "CLOSING", "CLOSED"]) try { Wrapped[k] = Native[k]; } catch (e) {}
        try { Object.setPrototypeOf(Wrapped, Native); } catch (e) {}
        Wrapped.__mtWrapped = true;
        try { window.WebSocket = Wrapped; } catch (e) {}
    }

    function enterLobby() { inLobby = true; loadYT(); updatePanel(); }

    // Keep late joiners / drifting clients in sync: the host rebroadcasts periodically.
    setInterval(() => {
        if (!isHost || channels.size === 0 || !state.videoId) return;
        if (state.playing) { state.time = curTime(); state.at = Date.now(); }
        broadcast(stateMsg());
    }, 5000);

    // ---- UI ----------------------------------------------------------------
    let panel = null, nowEl = null, hostBox = null, playBtn = null, urlInput = null, guestChk = null,
        volSlider = null, muteBtn = null, gateBtn = null, settingsSync = null;

    function panelVisible() { return enabled() && (inLobby || forceShow); }

    function ensureStyle() {
        if (document.getElementById("mt-lm-style")) return;
        const st = document.createElement("style"); st.id = "mt-lm-style";
        st.textContent = `
#mt-lm-panel { position: fixed; left: 12px; bottom: 12px; width: 260px; z-index: 2147483000; display: none;
  flex-direction: column; box-sizing: border-box; font-family: ForcedSquare, Arial, sans-serif; color: var(--text-color, #fff);
  background: var(--surface-color, #28346a); border: 2px solid var(--button-color, #112052); }
#mt-lm-panel.mt-open { display: flex; }
#mt-lm-panel .mtlm-head { display: flex; align-items: center; gap: 6px; padding: 6px 10px 4px; font-style: italic; font-size: 15px; }
#mt-lm-panel .mtlm-head .mtlm-title { flex: 1; }
#mt-lm-panel .mtlm-min { cursor: pointer; opacity: .7; padding: 0 4px; }
#mt-lm-panel .mtlm-min:hover { opacity: 1; }
#mt-lm-panel .mtlm-now { padding: 0 10px 6px; font-style: italic; font-size: 12px; opacity: .85;
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
#mt-lm-panel .mtlm-sec { padding: 6px 10px; border-top: 1px solid color-mix(in srgb, var(--button-color, #112052) 70%, transparent); }
#mt-lm-panel .mtlm-urlrow { display: flex; gap: 4px; margin-bottom: 5px; }
#mt-lm-panel .mtlm-url { flex: 1 1 0; min-width: 0; box-sizing: border-box; padding: 4px 6px; outline: none;
  font: italic 12px ForcedSquare, Arial, sans-serif; color: var(--text-color, #fff);
  background: var(--surface-tertiary-color, #192042); border: 1px solid var(--button-color, #112052); }
#mt-lm-panel .mtlm-btn { font: italic 13px ForcedSquare, Arial, sans-serif; color: var(--text-color, #fff);
  background: var(--button-color, #112052); border: none; padding: 4px 9px; cursor: pointer; white-space: nowrap; }
#mt-lm-panel .mtlm-btn:hover { background: var(--button-hover-color, #334b77); }
#mt-lm-panel .mtlm-ctlrow { display: flex; align-items: center; gap: 8px; }
#mt-lm-panel .mtlm-chk { display: flex; align-items: center; gap: 5px; font-style: italic; font-size: 11.5px; opacity: .9; cursor: pointer; margin-top: 6px; }
#mt-lm-panel .mtlm-vol { display: flex; align-items: center; gap: 8px; }
#mt-lm-panel .mtlm-vol .mtlm-vlab { font-style: italic; font-size: 12px; opacity: .8; }
#mt-lm-panel .mtlm-vol input[type=range] { flex: 1; min-width: 0; }
#mt-lm-panel .mtlm-gate { margin: 0 10px 8px; padding: 6px; text-align: center; cursor: pointer;
  font: italic 13px ForcedSquare, Arial, sans-serif; color: var(--text-color, #fff);
  background: color-mix(in srgb, #2f8f4f 70%, transparent); display: none; }
#mt-lm-panel.mt-gate .mtlm-gate { display: block; }
#mt-lm-reopen { position: fixed; left: 12px; bottom: 12px; z-index: 2147483000; display: none; cursor: pointer;
  font: italic 14px ForcedSquare, Arial, sans-serif; color: var(--text-color, #fff);
  background: var(--surface-color, #28346a); border: 2px solid var(--button-color, #112052); padding: 5px 10px; }
#mt-lm-reopen.mt-show { display: block; }
`;
        document.head.appendChild(st);
    }

    let minimized = false;
    function buildPanel() {
        ensureStyle();
        panel = document.createElement("div"); panel.id = "mt-lm-panel";
        const head = document.createElement("div"); head.className = "mtlm-head";
        const title = document.createElement("span"); title.className = "mtlm-title"; title.textContent = "\u266A Lobby Music";
        const min = document.createElement("span"); min.className = "mtlm-min"; min.textContent = "\u2013"; min.title = "Minimise";
        min.addEventListener("click", () => { minimized = true; updatePanel(); });
        head.append(title, min);

        nowEl = document.createElement("div"); nowEl.className = "mtlm-now"; nowEl.textContent = "Nothing playing";

        gateBtn = document.createElement("div"); gateBtn.className = "mtlm-gate"; gateBtn.textContent = "\u25B6 Click to play lobby music";
        gateBtn.addEventListener("click", () => { needGesture = false; try { player.unMute(); if (localMuted) player.mute(); player.setVolume(localMuted ? 0 : localVol); player.playVideo(); } catch (e) {} applyState(); });

        // Host (or allowed guest) controls
        hostBox = document.createElement("div"); hostBox.className = "mtlm-sec";
        const urlRow = document.createElement("div"); urlRow.className = "mtlm-urlrow";
        urlInput = document.createElement("input"); urlInput.className = "mtlm-url"; urlInput.type = "text";
        urlInput.placeholder = "YouTube link or ID\u2026"; urlInput.spellcheck = false; urlInput.autocomplete = "off";
        const setBtn = document.createElement("button"); setBtn.className = "mtlm-btn"; setBtn.type = "button"; setBtn.textContent = "Play";
        setBtn.addEventListener("click", () => {
            const p = parseVideo(urlInput.value);
            if (!p) { setNow("Not a valid YouTube link"); return; }
            urlInput.value = ""; initControl({ action: "set", videoId: p.id, time: p.t });
        });
        urlInput.addEventListener("keydown", (e) => { e.stopPropagation(); if (e.key === "Enter") setBtn.click(); });
        for (const t of ["pointerdown", "mousedown", "click", "keyup", "keypress"]) urlInput.addEventListener(t, (ev) => ev.stopPropagation());
        urlRow.append(urlInput, setBtn);

        const ctlRow = document.createElement("div"); ctlRow.className = "mtlm-ctlrow";
        playBtn = document.createElement("button"); playBtn.className = "mtlm-btn"; playBtn.type = "button"; playBtn.textContent = "\u23F8 Pause";
        playBtn.addEventListener("click", () => { initControl({ action: state.playing ? "pause" : "play" }); });
        ctlRow.append(playBtn);

        guestChk = document.createElement("label"); guestChk.className = "mtlm-chk";
        const cb = document.createElement("input"); cb.type = "checkbox";
        cb.addEventListener("change", () => { if (!isHost) return; state.allowGuests = cb.checked; broadcast(stateMsg()); updatePanel(); });
        guestChk.append(cb, document.createTextNode("Let anyone change the music"));
        guestChk._cb = cb;

        hostBox.append(urlRow, ctlRow, guestChk);

        // Local volume / mute (everyone)
        const local = document.createElement("div"); local.className = "mtlm-sec";
        const vol = document.createElement("div"); vol.className = "mtlm-vol";
        const vlab = document.createElement("span"); vlab.className = "mtlm-vlab"; vlab.textContent = "Volume";
        volSlider = document.createElement("input"); volSlider.type = "range"; volSlider.min = "0"; volSlider.max = "100"; volSlider.step = "5"; volSlider.value = String(localVol);
        volSlider.addEventListener("input", () => { localVol = parseInt(volSlider.value, 10); if (localMuted && localVol > 0) { localMuted = false; } saveLocal(); try { player.setVolume(localMuted ? 0 : localVol); localMuted ? player.mute() : player.unMute(); } catch (e) {} updateMuteBtn(); });
        muteBtn = document.createElement("button"); muteBtn.className = "mtlm-btn"; muteBtn.type = "button";
        muteBtn.addEventListener("click", () => { localMuted = !localMuted; saveLocal(); try { localMuted ? player.mute() : player.unMute(); player.setVolume(localMuted ? 0 : localVol); } catch (e) {} updateMuteBtn(); });
        vol.append(vlab, volSlider, muteBtn);
        local.append(vol);

        panel.append(head, nowEl, gateBtn, hostBox, local);
        for (const t of ["pointerdown", "mousedown", "wheel", "keyup", "keypress"]) panel.addEventListener(t, (ev) => ev.stopPropagation());
        document.body.appendChild(panel);

        const reopen = document.createElement("div"); reopen.id = "mt-lm-reopen"; reopen.textContent = "\u266A Music";
        reopen.addEventListener("click", () => { minimized = false; updatePanel(); });
        document.body.appendChild(reopen);

        updateMuteBtn();
    }

    function updateMuteBtn() { if (muteBtn) muteBtn.textContent = localMuted ? "\uD83D\uDD07" : "\uD83D\uDD0A"; }
    function setNow(t) { if (nowEl) nowEl.textContent = t; }

    function updatePanel() {
        if (!panel) return;
        const show = panelVisible();
        const reopen = document.getElementById("mt-lm-reopen");
        panel.classList.toggle("mt-open", show && !minimized);
        if (reopen) reopen.classList.toggle("mt-show", show && minimized);
        if (!show) return;
        // now-playing line
        const title = state.title || videoTitle();
        setNow(state.videoId ? (title ? title : "Playing\u2026") + (state.playing ? "" : "  (paused)") : "Nothing playing");
        // who may control
        const canControl = isHost || state.allowGuests;
        hostBox.style.display = canControl ? "" : "none";
        if (playBtn) playBtn.textContent = state.playing ? "\u23F8 Pause" : "\u25B6 Play";
        if (guestChk) { guestChk.style.display = isHost ? "" : "none"; if (guestChk._cb) guestChk._cb.checked = !!state.allowGuests; }
        if (volSlider) volSlider.value = String(localVol);
        updateMuteBtn();
        panel.classList.toggle("mt-gate", !!needGesture);
    }

    // ---- Settings (main game Settings menu) --------------------------------
    function installSettings(container) {
        if (!container) return;
        const row = document.createElement("div"); row.className = "setting";
        const label = document.createElement("p"); label.textContent = "Lobby music (multiplayer)";
        const wrap = document.createElement("div"); wrap.style.display = "flex"; wrap.style.gap = "6px";
        const off = document.createElement("button"), on = document.createElement("button");
        off.className = on.className = "button"; off.type = on.type = "button"; off.textContent = "Off"; on.textContent = "On";
        settingsSync = () => { off.classList.toggle("selected", !enabled()); on.classList.toggle("selected", enabled()); };
        off.addEventListener("click", () => { setEnabled(false); try { if (player) player.stopVideo(); } catch (e) {} updatePanel(); settingsSync(); });
        on.addEventListener("click", () => { setEnabled(true); wrapRTC(); settingsSync(); });
        wrap.append(off, on); row.append(label, wrap); container.appendChild(row); settingsSync();
    }

    // ---- Boot --------------------------------------------------------------
    wrapRTC();
    wrapWS();
    if (document.body) buildPanel();
    else window.addEventListener("DOMContentLoaded", buildPanel);

    window.__misoLobbyMusic = {
        installSettings(c) { installSettings(c); }
    };
})();
