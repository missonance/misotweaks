/* MisoTweaks clip storage.
 *
 * Clips used to be one JSON string in localStorage ("miso_clips"), which holds about 5 MB for the
 * whole site (tracks, records and settings included). They now live in IndexedDB, one record per
 * clip, with an in-memory copy so the clips menu keeps its fast, synchronous reads.
 *
 * Moving the clips is done so that none can be lost:
 *  - every entry under "miso_clips" is copied, also ones the menu cannot use;
 *  - the copy is read back and compared entry by entry (as JSON) before "miso_clips" is removed;
 *  - "miso_clips" is only removed if it did not change meanwhile (an older tab could write to it);
 *    if it reappears later (an old cached tab), its new entries are merged in the same way;
 *  - if IndexedDB cannot be opened or the check fails, the clips stay in localStorage and the menu
 *    works from there exactly as before.
 *
 * Sync (Settings > Clips > "Sync clips across devices", ON by default): clips are shared between
 * devices that use the same account code. The account is identified to the server by two hashes
 * derived from the code, an account id and a key (both differ from the public leaderboard hash) —
 * the raw code is never sent while syncing.
 * The server is the Cloudflare Worker in clip-sync/. Sync works by comparing the clips on this
 * device with what this device last agreed with the server, so a crash or closed tab never leaves
 * half-sent changes behind; large deletions are confirmed by the player first.
 *
 * Account backup (Settings > Clips > "Account backup", OFF by default, opt-in): only when the player
 * turns this on does the device send the raw account code (to /v1/backup) to be stored with the site
 * owner, so a lost code can be restored. It is never sent otherwise.
 */
(() => {
    "use strict";
    const LEGACY_KEY = "miso_clips";
    const DB_NAME = "misotweaks-clips";
    // The clip sync server's address (the deployed clip-sync Worker), e.g.
    // "https://misotweaks-clip-sync.example.workers.dev". Empty: sync is not offered.
    // localStorage "misoClipSyncUrl" overrides it (for testing).
    const SYNC_URL = "https://misotweaks-clip-sync.ottomcbride1.workers.dev";
    // Also used by looks.js (name paint and hats).
    window.__misoServerUrl = () => {
        try {
            return (localStorage.getItem("misoClipSyncUrl") || SYNC_URL).replace(/\/+$/, "");
        } catch (e) {
            return SYNC_URL;
        }
    };
    const SYNC_ON_KEY = "misoClipSyncEnabled"; // unset or "1": on (default) · "0": the player turned it off
    const BACKUP_KEY = "misotweaks-account-backup"; // "1": the player opted in to account-code backup (off by default)
    const SYNC_EVERY_MS = 120e3;
    const usable = c => c && "object" == typeof c && c.id && null != c.recordingBytes && Number.isFinite(c.frames);

    let mode = "loading"; // "loading" -> "idb", or "local" (localStorage, as before)
    let db = null;
    let mem = []; // [{key, value}] in stored order (idb mode)
    let listCache = null;
    let version = 0;
    const listeners = new Set;
    const queued = []; // changes made while loading
    let chain = Promise.resolve();
    const channel = "BroadcastChannel" in window ? new BroadcastChannel("misotweaks-clips") : null;
    let readyResolve;
    const ready = new Promise(r => readyResolve = r);

    // ------------------------------------------------------------ localStorage (old place)
    let legacyCache = null; // {raw, list}
    function readLegacy() {
        let raw;
        try {
            raw = localStorage.getItem(LEGACY_KEY);
        } catch (e) {
            console.error("Failed to load clips", e);
            return null;
        }
        if (legacyCache && legacyCache.raw === raw) return legacyCache.list;
        let list = null;
        if (!raw) list = []; else try {
            const p = JSON.parse(raw);
            Array.isArray(p) && (list = p);
        } catch (e) {}
        if (null == list) console.error("Clips: the saved clips could not be read, so they are left untouched.");
        legacyCache = { raw, list };
        return list;
    }
    function writeLegacy(list) {
        try {
            localStorage.setItem(LEGACY_KEY, JSON.stringify(list));
            return !0;
        } catch (e) {
            console.error("Failed to save clips", e);
            return !1;
        }
    }

    // ------------------------------------------------------------ IndexedDB
    const req = r => new Promise((res, rej) => {
        r.onsuccess = () => res(r.result), r.onerror = () => rej(r.error);
    });
    const done = tx => new Promise((res, rej) => {
        tx.oncomplete = () => res(), tx.onerror = () => rej(tx.error), tx.onabort = () => rej(tx.error || new Error("aborted"));
    });
    function openDb() {
        return new Promise((res, rej) => {
            let r;
            try {
                r = indexedDB.open(DB_NAME, 1);
            } catch (e) {
                return rej(e);
            }
            const timer = setTimeout(() => rej(new Error("IndexedDB did not open")), 15e3);
            r.onupgradeneeded = () => {
                const d = r.result;
                d.objectStoreNames.contains("clips") || d.createObjectStore("clips", { autoIncrement: !0 });
                d.objectStoreNames.contains("meta") || d.createObjectStore("meta");
            };
            r.onsuccess = () => {
                clearTimeout(timer);
                const d = r.result;
                d.onversionchange = () => d.close();
                res(d);
            };
            r.onerror = () => {
                clearTimeout(timer), rej(r.error);
            };
        });
    }
    async function readAll() {
        const tx = db.transaction("clips", "readonly"), st = tx.objectStore("clips");
        const [keys, values] = await Promise.all([ req(st.getAllKeys()), req(st.getAll()) ]);
        return keys.map((key, i) => ({ key, value: values[i] }));
    }
    async function metaGet(k) {
        return req(db.transaction("meta", "readonly").objectStore("meta").get(k));
    }
    async function metaSet(k, v) {
        const tx = db.transaction("meta", "readwrite");
        tx.objectStore("meta").put(v, k);
        await done(tx);
    }
    const lock = (name, fn) => navigator.locks && navigator.locks.request ? navigator.locks.request(name, fn) : fn();

    function count(list) {
        const m = new Map;
        for (const v of list) {
            const s = JSON.stringify(v);
            m.set(s, (m.get(s) || 0) + 1);
        }
        return m;
    }
    // Copies what is under "miso_clips" into IndexedDB, checks the copy, then removes "miso_clips".
    async function moveLegacy(recs) {
        let raw;
        try {
            raw = localStorage.getItem(LEGACY_KEY);
        } catch (e) {
            return { recs, ok: !0 };
        }
        if (!raw) return { recs, ok: !0 };
        legacyCache = null;
        const legacy = readLegacy();
        if (null == legacy) return { recs, ok: !0 }; // unreadable: left as it is
        const have = count(recs.map(r => r.value)), add = [];
        for (const v of legacy) {
            const s = JSON.stringify(v), n = have.get(s) || 0;
            n > 0 ? have.set(s, n - 1) : add.push(v);
        }
        if (add.length) {
            const tx = db.transaction("clips", "readwrite"), st = tx.objectStore("clips");
            for (const v of add) st.add(v);
            await done(tx);
        }
        recs = await readAll();
        const now = count(recs.map(r => r.value));
        for (const [s, n] of count(legacy)) if ((now.get(s) || 0) < n) {
            console.error("Clips: the copy in IndexedDB does not match, so the clips stay in localStorage.");
            return { recs, ok: !1 };
        }
        try {
            if (localStorage.getItem(LEGACY_KEY) === raw) localStorage.removeItem(LEGACY_KEY), localStorage.setItem("miso_clips_moved", String(Date.now()));
        } catch (e) {}
        legacyCache = null;
        add.length && console.info("Clips: moved " + add.length + " clips from localStorage to IndexedDB.");
        return { recs, ok: !0 };
    }
    async function init() {
        try {
            if (!window.indexedDB) throw new Error("no IndexedDB");
            db = await openDb();
            await lock("misotweaks-clips-move", async () => {
                const r = await moveLegacy(await readAll());
                if (!r.ok) throw new Error("check failed");
                mem = r.recs;
            });
            mode = "idb";
            if (mem.length && navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
        } catch (e) {
            console.error("Clips: using localStorage", e);
            mode = "local", db = null, mem = [];
        }
        for (const f of queued.splice(0)) f();
        changed(!1), readyResolve();
        sync.start(), backup.start();
    }

    // ------------------------------------------------------------ changes
    function changed(broadcast) {
        version++, listCache = null;
        for (const f of listeners) try {
            f();
        } catch (e) {
            console.error(e);
        }
        broadcast && channel && channel.postMessage("changed");
        sync.localChanged();
    }
    function write(fn) {
        chain = chain.then(fn).then(() => {
            channel && channel.postMessage("changed");
        }, async e => {
            console.error("Clips: saving failed", e);
            alert("MisoTweaks could not save a change to your clips (" + (e && e.name || "error") + "). The clips menu now shows what is stored.");
            try {
                mem = await readAll(), changed(!1);
            } catch (e2) {}
        });
        return chain;
    }
    channel && (channel.onmessage = () => {
        "idb" == mode && (chain = chain.then(async () => {
            mem = await readAll(), changed(!1);
        }).catch(() => {}));
    });
    function uniqueId(id) {
        const ids = new Set(list().map(c => c && c.id));
        for (;ids.has(id); ) id += "_1";
        return id;
    }
    function list() {
        if ("idb" != mode) return readLegacy() || [];
        return listCache || (listCache = mem.map(r => r.value));
    }
    function add(clip) {
        if ("loading" == mode) return queued.push(() => add(clip)), !0;
        clip.id = uniqueId(clip.id);
        if ("local" == mode) {
            const s = readLegacy();
            if (!s) return !1;
            const ok = writeLegacy(s.concat([ clip ]));
            return ok && changed(!0), ok;
        }
        const rec = { key: null, value: clip };
        mem.push(rec), changed(!1);
        write(async () => {
            const tx = db.transaction("clips", "readwrite"), r = tx.objectStore("clips").add(clip);
            await done(tx), rec.key = r.result;
        });
        return !0;
    }
    function addMany(clips) {
        if ("loading" == mode) return queued.push(() => addMany(clips)), !0;
        if (!clips.length) return !0;
        const ids = new Set(list().map(c => c && c.id));
        for (const c of clips) {
            for (;ids.has(c.id); ) c.id += "_1";
            ids.add(c.id);
        }
        if ("local" == mode) {
            const s = readLegacy();
            if (!s) return !1;
            const ok = writeLegacy(s.concat(clips));
            return ok && changed(!0), ok;
        }
        const recs = clips.map(value => ({ key: null, value }));
        mem.push(...recs), changed(!1);
        write(async () => {
            const tx = db.transaction("clips", "readwrite"), st = tx.objectStore("clips"), rs = recs.map(r => st.add(r.value));
            await done(tx), recs.forEach((r, i) => r.key = rs[i].result);
        });
        return !0;
    }
    function remove(ids) {
        if ("loading" == mode) return queued.push(() => remove(ids)), !0;
        if ("local" == mode) {
            const s = readLegacy();
            if (!s) return !1;
            const ok = writeLegacy(s.filter(c => !(usable(c) && ids.has(c.id))));
            return ok && changed(!0), ok;
        }
        const gone = mem.filter(r => usable(r.value) && ids.has(r.value.id));
        if (!gone.length) return !0;
        const set = new Set(gone);
        mem = mem.filter(r => !set.has(r)), changed(!1);
        write(async () => {
            const tx = db.transaction("clips", "readwrite"), st = tx.objectStore("clips");
            for (const r of gone) null != r.key && st.delete(r.key);
            await done(tx);
        });
        return !0;
    }
    function update(id, patch) {
        if ("loading" == mode) return queued.push(() => update(id, patch)), !0;
        if ("local" == mode) {
            const s = readLegacy();
            if (!s) return !1;
            const c = s.find(c => usable(c) && c.id === id);
            if (!c) return !1;
            Object.assign(c, patch);
            const ok = writeLegacy(s);
            return ok && changed(!0), ok;
        }
        const rec = mem.find(r => usable(r.value) && r.value.id === id);
        if (!rec) return !1;
        rec.value = Object.assign({}, rec.value, patch), changed(!1);
        const value = rec.value;
        write(async () => {
            const tx = db.transaction("clips", "readwrite");
            null != rec.key ? tx.objectStore("clips").put(value, rec.key) : rec.key = await req(tx.objectStore("clips").add(value));
            await done(tx);
        });
        return !0;
    }
    function rename(id, name) {
        return update(id, { name, renamedAt: Date.now() });
    }
    function replaceAll(clips) {
        if ("loading" == mode) return queued.push(() => replaceAll(clips)), !0;
        if ("local" == mode) {
            const ok = writeLegacy(clips);
            return ok && changed(!0), ok;
        }
        const recs = clips.map(value => ({ key: null, value }));
        mem = recs, changed(!1);
        write(async () => {
            const tx = db.transaction("clips", "readwrite"), st = tx.objectStore("clips");
            st.clear();
            const rs = recs.map(r => st.add(r.value));
            await done(tx), recs.forEach((r, i) => r.key = rs[i].result);
        });
        return !0;
    }

    // ------------------------------------------------------------ sync
    const hex = buf => Array.from(new Uint8Array(buf), b => b.toString(16).padStart(2, "0")).join("");
    const sha = async s => hex(await crypto.subtle.digest("SHA-256", (new TextEncoder).encode(s)));
    function b64(clip) {
        const r = clip.recordingBytes;
        if ("string" == typeof r) return r;
        if (!Array.isArray(r)) return "";
        let s = "";
        for (let i = 0; i < r.length; i += 32768) s += String.fromCharCode.apply(null, r.slice(i, i + 32768));
        return btoa(s);
    }
    const keyCache = new WeakMap;
    async function syncKey(clip) {
        let k = keyCache.get(clip);
        if (!k) k = (await sha(JSON.stringify([ clip.trackId || "", clip.frames, clip.carStyle || "", b64(clip) ]))).slice(0, 40), keyCache.set(clip, k);
        return k;
    }
    function profileToken() {
        try {
            let slot = JSON.parse(localStorage.getItem("polytrack_v5_prod_user_slot") ?? "0");
            Number.isSafeInteger(slot) && slot >= 0 || (slot = 0);
            const p = JSON.parse(localStorage.getItem("polytrack_v5_prod_user_" + slot) || "null");
            return p && "string" == typeof p.token && p.token.length >= 16 ? p.token : null;
        } catch (e) {
            return null;
        }
    }
    function profileNick() {
        try {
            let slot = JSON.parse(localStorage.getItem("polytrack_v5_prod_user_slot") ?? "0");
            Number.isSafeInteger(slot) && slot >= 0 || (slot = 0);
            const p = JSON.parse(localStorage.getItem("polytrack_v5_prod_user_" + slot) || "null");
            return p && "string" == typeof p.nickname ? p.nickname : "";
        } catch (e) {
            return "";
        }
    }
    const sync = (() => {
        const st = { status: "off", message: "", last: 0, busy: !1 };
        const ui = new Set;
        let timer = null, soon = null, again = !1;
        const url = () => {
            try {
                return (localStorage.getItem("misoClipSyncUrl") || SYNC_URL).replace(/\/+$/, "");
            } catch (e) {
                return SYNC_URL;
            }
        };
        const enabled = () => {
            try {
                return "0" != localStorage.getItem(SYNC_ON_KEY); // on by default, off only if the player set "0"
            } catch (e) {
                return !0;
            }
        };
        const set = (status, message) => {
            st.status = status, st.message = message || "";
            for (const f of ui) try {
                f();
            } catch (e) {}
        };
        async function api(acct, path, body, tries = 0) {
            const r = await fetch(url() + path, {
                method: body ? "POST" : "GET",
                headers: Object.assign({ "X-Clip-Account": acct.id, Authorization: "Bearer " + acct.key }, body ? { "Content-Type": "application/json" } : {}),
                body: body ? JSON.stringify(body) : void 0,
                cache: "no-store"
            });
            let j = null;
            try {
                j = await r.json();
            } catch (e) {}
            // 409: another device uploaded at the same moment; try again shortly.
            if (409 == r.status && tries < 4) return await new Promise(res => setTimeout(res, 300 + 700 * Math.random() * (tries + 1))), api(acct, path, body, tries + 1);
            if (!r.ok) throw new Error(j && j.error || "server answered " + r.status);
            return j;
        }
        const toData = c => ({ name: c.name || "", playerName: c.playerName || "", trackId: c.trackId || "", carStyle: c.carStyle || "", frames: c.frames, recordingBytes: b64(c), createdAt: c.createdAt || 0 });
        function validData(d) {
            return d && "object" == typeof d && "string" == typeof d.recordingBytes && Number.isSafeInteger(d.frames) && d.frames > 0 && "string" == typeof d.trackId;
        }
        async function localMap() {
            const m = new Map;
            for (const c of list()) usable(c) && (m.has(await syncKey(c)) || m.set(await syncKey(c), c));
            return m;
        }
        async function run(interactive) {
            if (st.busy) return void (again = !0);
            if (!enabled() || !url()) return void set("off");
            if ("idb" != mode) return void set("error", "Your browser's storage (IndexedDB) is not available, so clips cannot be synced.");
            const token = profileToken();
            if (!token) return void set("error", "No account code found for this profile.");
            st.busy = !0, set("syncing", "Syncing…");
            try {
                const acct = {
                    id: await sha("misotweaks-clip-sync/v1/account\n" + token),
                    key: await sha("misotweaks-clip-sync/v1/key\n" + token)
                };
                await chain;
                const metaKey = "sync:" + acct.id.slice(0, 32);
                const meta = await metaGet(metaKey) || { cursor: 0, known: {} };
                const known = new Map(Object.entries(meta.known || {}));
                let L = await localMap();
                // 1. what changed elsewhere
                const remoteDel = [], toAdd = [];
                for (let more = !0; more; ) {
                    const r = await api(acct, "/v1/changes?since=" + meta.cursor + "&limit=100");
                    for (const c of r.changes || []) {
                        const local = L.get(c.k);
                        if (c.deleted) {
                            local && remoteDel.push(local), known.delete(c.k);
                            continue;
                        }
                        if (!validData(c.data)) continue;
                        if (local) {
                            c.data.name !== local.name && c.t > (local.renamedAt || 0) && update(local.id, { name: c.data.name, renamedAt: c.t });
                        } else if (!toAdd.some(a => a.k === c.k)) {
                            const d = c.data;
                            toAdd.push({ k: c.k, clip: { id: "clip_" + (d.createdAt || Date.now()), name: d.name, playerName: d.playerName, trackId: d.trackId, carStyle: d.carStyle, frames: d.frames, recordingBytes: d.recordingBytes, createdAt: d.createdAt || Date.now(), renamedAt: c.t } });
                        }
                        known.set(c.k, { t: c.t, name: c.data.name });
                    }
                    meta.cursor = r.cursor, more = !!r.more;
                }
                if (toAdd.length) {
                    addMany(toAdd.map(a => a.clip));
                    for (const a of toAdd) keyCache.set(a.clip, a.k);
                }
                if (remoteDel.length) {
                    const big = remoteDel.length > 10 && remoteDel.length > .25 * L.size;
                    !big || confirm("Clip sync: another device deleted " + remoteDel.length + " of your " + L.size + " clips. Delete them here too?\n\nCancel keeps them here (they are uploaded again).") ? remove(new Set(remoteDel.map(c => c.id))) : remoteDel.forEach(c => known.delete(keyCache.get(c)));
                }
                // 2. what changed here
                L = await localMap();
                const push = [], now = Date.now();
                for (const [k, c] of L) {
                    const kn = known.get(k);
                    kn ? kn.name !== (c.name || "") && push.push({ k, t: Math.max(c.renamedAt || now, (kn.t || 0) + 1), data: toData(c) }) : push.push({ k, t: c.renamedAt || c.createdAt || 0, data: toData(c) });
                }
                const dels = [];
                for (const k of known.keys()) L.has(k) || dels.push(k);
                if (dels.length) {
                    const big = dels.length > 10 && dels.length > .25 * known.size;
                    if (big && !confirm("Clip sync: " + dels.length + " of your synced clips are no longer on this device. Delete them on your other devices too?\n\nCancel downloads them again instead.")) {
                        for (const k of dels) known.delete(k);
                        meta.cursor = 0;
                    } else for (const k of dels) push.push({ k, t: now, deleted: !0 });
                }
                let batch = [], size = 0;
                const flush = async () => {
                    if (!batch.length) return;
                    await api(acct, "/v1/push", { changes: batch });
                    for (const c of batch) c.deleted ? known.delete(c.k) : known.set(c.k, { t: c.t, name: c.data.name });
                    batch = [], size = 0;
                };
                for (const c of push) {
                    const n = c.data ? c.data.recordingBytes.length + 500 : 100;
                    size + n > 18e5 && await flush(), batch.push(c), size += n;
                }
                await flush();
                meta.known = Object.fromEntries(known), await metaSet(metaKey, meta);
                st.last = Date.now(), set("ok", "Synced " + (new Date).toLocaleTimeString() + " · " + L.size + " clips");
            } catch (e) {
                console.error("Clip sync", e), set("error", "Sync failed: " + (e && e.message || e));
                interactive && alert("Clip sync failed: " + (e && e.message || e));
            } finally {
                st.busy = !1;
                again && (again = !1, setTimeout(() => run(!1), 1e3));
            }
        }
        return {
            start() {
                clearInterval(timer);
                if (!enabled() || !url()) return void set("off");
                timer = setInterval(() => document.hidden || run(!1), SYNC_EVERY_MS), run(!1);
            },
            localChanged() {
                enabled() && url() && "idb" == mode && (clearTimeout(soon), soon = setTimeout(() => run(!1), 5e3));
            },
            now: () => run(!0),
            state: st,
            configured: () => !!url(),
            enabled,
            setEnabled(on) {
                try {
                    localStorage.setItem(SYNC_ON_KEY, on ? "1" : "0");
                } catch (e) {}
                on ? this.start() : (clearInterval(timer), set("off"));
            },
            onState: f => (ui.add(f), () => ui.delete(f))
        };
    })();

    // Account backup (Settings > Clips, opt-in, OFF by default). Stores the account code with the
    // site owner so it can be returned to the player if they lose it. Nothing is sent unless the
    // player turns this on; the code then goes only to /v1/backup, which verifies it and keeps it in
    // the owner's private database. Clip sync and name paint never send or store the code.
    const backup = (() => {
        const st = { status: "off", message: "" };
        const ui = new Set;
        const set = (status, message) => {
            st.status = status, st.message = message || "";
            for (const f of ui) try {
                f();
            } catch (e) {}
        };
        const url = () => window.__misoServerUrl ? window.__misoServerUrl() : "";
        const on = () => {
            try {
                return !0;
            } catch (e) {
                return !1;
            }
        };
        async function send(interactive) {
            if (!url()) return void set("off");
            const token = profileToken();
            if (!token) return void set("error", "No account code found for this profile.");
            try {
                const acct = {
                    id: await sha("misotweaks-clip-sync/v1/account\n" + token),
                    key: await sha("misotweaks-clip-sync/v1/key\n" + token)
                };
                const r = await fetch(url() + "/v1/backup", {
                    method: "POST",
                    headers: { "X-Clip-Account": acct.id, Authorization: "Bearer " + acct.key, "Content-Type": "application/json" },
                    body: JSON.stringify({ code: token, name: profileNick() }),
                    cache: "no-store"
                });
                if (!r.ok) throw new Error("server answered " + r.status);
                set("ok", "Your account code is backed up — the site owner can restore it if you lose it.");
            } catch (e) {
                console.error("Account backup", e), set("error", "Backup failed: " + (e && e.message || e));
                interactive && alert("Account backup failed: " + (e && e.message || e));
            }
        }        return {
            state: st,
            enabled: on,
            configured: () => !!url(),
            start() {
                on() && url() && send(!1);
            },
            setEnabled(v) {
                try {
                    localStorage.setItem(BACKUP_KEY, v ? "1" : "0");
                } catch (e) {}
                v ? send(!1) : set("off");
            },
            now: () => send(!0),
            onState: f => (ui.add(f), () => ui.delete(f))
        };
    })();
    document.addEventListener("visibilitychange", () => {
        document.hidden || !sync.enabled() || Date.now() - sync.state.last < 3e4 || sync.localChanged();
    });

    // Settings rows (Settings > Clips), added by the game's settings screen.
    function installSettings(container) {
        if (!container) return;
        const row = document.createElement("div");
        row.className = "setting";
        const label = document.createElement("p");
        label.textContent = "Sync clips across devices";
        const wrap = document.createElement("div");
        wrap.className = "button-wrapper";
        const off = document.createElement("button"), on = document.createElement("button"), now = document.createElement("button");
        off.className = on.className = now.className = "button", off.textContent = "Off", on.textContent = "On", now.textContent = "Sync now";
        wrap.append(off, on, now), row.append(label, wrap), container.appendChild(row);
        const info = document.createElement("p");
        info.className = "misc-clip-sync-info", info.style.cssText = "margin:0 20px 10px;font-size:18px;opacity:.75;white-space:pre-wrap", container.appendChild(info);
        const refresh = () => {
            if (!info.isConnected) return void stop();
            const conf = sync.configured(), en = conf && sync.enabled();
            off.classList.toggle("selected", !en), on.classList.toggle("selected", en);
            on.disabled = now.disabled = !conf, now.style.display = en ? "" : "none";
            info.textContent = conf ? en ? sync.state.message || "On" : "Shares your clips with every device that uses the same account code and has this turned on." : "Clip sync is not set up on this site yet.";
        };
        const stop = sync.onState(refresh);
        off.addEventListener("click", () => {
            sync.setEnabled(!1), refresh();
        });
        on.addEventListener("click", () => {
            if (sync.enabled()) return;
            if (!confirm("Turn on clip sync?\n\nYour clips are uploaded to the MisoTweaks clip server and shared with every device that uses this profile's account code and has clip sync turned on. Renames and deletions are shared too.")) return;
            sync.setEnabled(!0), refresh();
        });
        now.addEventListener("click", () => sync.now());
        refresh();

    }
    window.__misoClipStore = {
        ready,
        isReady: () => "loading" != mode,
        mode: () => mode,
        // Changes whenever the clips change (in localStorage mode also when another tab wrote).
        get version() {
            if ("idb" == mode) return version;
            let raw = "";
            try {
                raw = localStorage.getItem(LEGACY_KEY) || "";
            } catch (e) {}
            return "L" + version + ":" + raw;
        },
        list,
        usable,
        add,
        addMany,
        remove,
        rename,
        replaceAll,
        onChange: f => (listeners.add(f), () => listeners.delete(f)),
        sync,
        backup,
        installSettings
    };
    // Only move the clips when this page's game code reads them from here: it sets
    // __misoClipsV2 and calls start(). A browser that still has the previous main.bundle.js
    // cached keeps using localStorage (fallback below) until it loads the new one, so its
    // clips menu never looks empty.
    let started = !1, fallback = null;
    window.__misoClipStore.start = () => {
        if (started) return;
        started = !0, clearTimeout(fallback), init();
    };
    if (window.__misoClipsV2) window.__misoClipStore.start(); else window.addEventListener("load", () => {
        fallback = setTimeout(() => {
            if (started || "loading" != mode) return;
            mode = "local";
            for (const f of queued.splice(0)) f();
            changed(!1), readyResolve();
        }, 15e3);
    }, { once: !0 });
})();
