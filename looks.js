/* MisoTweaks name paint and hats.
 *
 * Name paint: your nickname in one colour, a fade of up to 4 colours, or colours painted letter
 * by letter. Shown on leaderboards, in the multiplayer player list and on multiplayer name tags.
 * Hats: a hat on your car (and an optional wobbly pole), in races, replays and multiplayer.
 *
 * Your own look always shows for you. Other MisoTweaks players see it once the site's server is
 * set up (the clip sync Worker, /v1/looks); players on other sites never see it.
 * Settings > "Name paint and hat" opens the editor.
 */
(() => {
    "use strict";
    const LOCAL_KEY = "misotweaks-looks"; // {accountHash: look}
    const SHARE_KEY = "misotweaks-looks-share"; // "0": don't send mine to the server
    const OTHERS_KEY = "misotweaks-looks-others"; // "0": don't show other players' looks
    const PUSHED_KEY = "misotweaks-looks-pushed"; // {accountHash: what the server last accepted}
    const CACHE_MS = 10 * 60e3;
    const HEX = /^[0-9a-f]{6}$/;

    // ------------------------------------------------------------------ accounts
    // SHA-256 (sync), for the account's public hash (the leaderboard's player id).
    const K = [], H0 = [];
    (() => {
        const frac = x => (x - Math.floor(x)) * 4294967296 | 0;
        for (let n = 2, i = 0; i < 64; n++) {
            let prime = !0;
            for (let d = 2; d * d <= n; d++) if (n % d == 0) { prime = !1; break; }
            if (prime) i < 8 && (H0[i] = frac(Math.sqrt(n))), K[i++] = frac(Math.cbrt(n));
        }
    })();
    function sha256hex(str) {
        const b = new TextEncoder().encode(str), len = b.length, n = ((len + 9 + 63) >> 6) << 6;
        const m = new Uint8Array(n);
        m.set(b), m[len] = 128;
        const bits = len * 8;
        m[n - 4] = bits >>> 24, m[n - 3] = bits >>> 16, m[n - 2] = bits >>> 8, m[n - 1] = bits;
        m[n - 8] = Math.floor(len / 536870912);
        const h = H0.slice(), w = new Int32Array(64), r = (x, k) => x >>> k | x << 32 - k;
        for (let o = 0; o < n; o += 64) {
            for (let i = 0; i < 16; i++) w[i] = m[o + 4 * i] << 24 | m[o + 4 * i + 1] << 16 | m[o + 4 * i + 2] << 8 | m[o + 4 * i + 3];
            for (let i = 16; i < 64; i++) {
                const a = w[i - 15], c = w[i - 2];
                w[i] = w[i - 16] + (r(a, 7) ^ r(a, 18) ^ a >>> 3) + w[i - 7] + (r(c, 17) ^ r(c, 19) ^ c >>> 10) | 0;
            }
            let [A, B, C, D, E, F, G, H] = h;
            for (let i = 0; i < 64; i++) {
                const t1 = H + (r(E, 6) ^ r(E, 11) ^ r(E, 25)) + (E & F ^ ~E & G) + K[i] + w[i] | 0;
                const t2 = (r(A, 2) ^ r(A, 13) ^ r(A, 22)) + (A & B ^ A & C ^ B & C) | 0;
                H = G, G = F, F = E, E = D + t1 | 0, D = C, C = B, B = A, A = t1 + t2 | 0;
            }
            h[0] += A, h[1] += B, h[2] += C, h[3] += D, h[4] += E, h[5] += F, h[6] += G, h[7] += H;
        }
        return h.map(x => (x >>> 0).toString(16).padStart(8, "0")).join("");
    }
    let lastToken = null, lastHash = null;
    function profile() {
        try {
            let slot = JSON.parse(localStorage.getItem("polytrack_v5_prod_user_slot") ?? "0");
            Number.isSafeInteger(slot) && slot >= 0 || (slot = 0);
            const p = JSON.parse(localStorage.getItem("polytrack_v5_prod_user_" + slot) || "null");
            if (!p || "string" != typeof p.token) return null;
            p.token !== lastToken && (lastToken = p.token, lastHash = sha256hex(p.token));
            return { token: p.token, hash: lastHash, nickname: "string" == typeof p.nickname ? p.nickname : "", carStyle: p.carStyle };
        } catch (e) {
            return null;
        }
    }
    const read = (k, d) => {
        try {
            const v = JSON.parse(localStorage.getItem(k) || "null");
            return v && "object" == typeof v ? v : d;
        } catch (e) {
            return d;
        }
    };
    const flag = (k, d) => {
        try {
            const v = localStorage.getItem(k);
            return null == v ? d : "1" == v;
        } catch (e) {
            return d;
        }
    };
    const setFlag = (k, v) => {
        try {
            localStorage.setItem(k, v ? "1" : "0");
        } catch (e) {}
    };

    // ------------------------------------------------------------------ looks
    // look = { n: null | {m: "solid"|"fade"|"paint", c: [hex, ...1-4], p: "0120..."},
    //          h: null | {id, c: hex, s: size %}, t: null | {c: hex} (wobbly pole) }
    const HATS = [
        [ "tophat", "Top hat", "232323" ], [ "cap", "Cap", "2f6fde" ], [ "catears", "Cat ears", "2b2b2b" ],
        [ "halo", "Halo", "ffd34d" ], [ "party", "Party hat", "e83f8f" ], [ "crown", "Crown", "ffc531" ],
        [ "cowboy", "Cowboy hat", "8a5a2b" ], [ "viking", "Viking helmet", "9aa3ad" ], [ "propeller", "Propeller cap", "3aa0ff" ],
        [ "cone", "Traffic cone", "ff7a1a" ], [ "chef", "Chef hat", "ffffff" ], [ "wizard", "Wizard hat", "5b3fc9" ]
    ];
    const HAT_IDS = new Set(HATS.map(h => h[0]));
    function clean(l) {
        if (!l || "object" != typeof l) return null;
        const hex = v => "string" == typeof v && HEX.test(v.toLowerCase()) ? v.toLowerCase() : null;
        let n = null, h = null, t = null;
        if (l.n && "object" == typeof l.n && Array.isArray(l.n.c) && [ "solid", "fade", "paint" ].includes(l.n.m)) {
            const c = l.n.c.slice(0, 4).map(hex).filter(Boolean);
            c.length && (n = { m: l.n.m, c }, "paint" == l.n.m && (n.p = String(l.n.p || "").slice(0, 64).replace(/[^0-3]/g, "0")));
        }
        l.h && "object" == typeof l.h && HAT_IDS.has(l.h.id) && (h = { id: l.h.id, c: hex(l.h.c) || HATS.find(x => x[0] == l.h.id)[2], s: Math.max(50, Math.min(150, Math.round(+l.h.s) || 100)) });
        l.t && "object" == typeof l.t && (t = { c: hex(l.t.c) || "ff3b3b" });
        return n || h || t ? { n, h, t } : null;
    }
    function myLook() {
        const p = profile();
        return p ? clean(read(LOCAL_KEY, {})[p.hash]) : null;
    }
    function saveMyLook(look) {
        const p = profile();
        if (!p) return;
        const all = read(LOCAL_KEY, {});
        look = clean(look);
        look ? all[p.hash] = look : delete all[p.hash];
        try {
            localStorage.setItem(LOCAL_KEY, JSON.stringify(all));
        } catch (e) {}
        refreshAll(), schedulePush();
    }

    // Colours of each letter of a name.
    const rgb = h => [ 0, 2, 4 ].map(i => parseInt(h.slice(i, i + 2), 16));
    function letterColours(n, text) {
        const chars = [ ...text ], c = n.c;
        return chars.map((_, i) => {
            if ("solid" == n.m || 1 == c.length) return "#" + c[0];
            if ("paint" == n.m) return "#" + (c[+(n.p || "")[i] || 0] || c[0]);
            const f = (chars.length > 1 ? i / (chars.length - 1) : 0) * (c.length - 1), k = Math.min(Math.floor(f), c.length - 2), u = f - k;
            const a = rgb(c[k]), b = rgb(c[k + 1]);
            return "#" + a.map((v, j) => Math.round(v + (b[j] - v) * u).toString(16).padStart(2, "0")).join("");
        });
    }

    // ------------------------------------------------------------------ other players (server)
    const serverUrl = () => window.__misoServerUrl ? window.__misoServerUrl() : "";
    const byId = new Map, byName = new Map, runOwner = new Map; // id -> {look, at}; name -> {look, at}; "name|frames" -> id
    const wantIds = new Set, wantNames = new Set;
    let fetchTimer = null;
    function seen(id, nickname, frames) {
        "string" == typeof id && /^[0-9a-f]{64}$/.test(id) && (runOwner.set(nickname + "|" + frames, id), runOwner.size > 5e3 && runOwner.delete(runOwner.keys().next().value));
    }
    function lookup(map, want, key) {
        const v = map.get(key);
        if (v && Date.now() - v.at < CACHE_MS) return v.look;
        want.add(key), fetchTimer || (fetchTimer = setTimeout(fetchLooks, 250));
        return v ? v.look : null;
    }
    async function fetchLooks() {
        fetchTimer = null;
        const url = serverUrl(), now = Date.now();
        const ids = [ ...wantIds ].slice(0, 60), names = [ ...wantNames ].slice(0, 30);
        ids.forEach(k => wantIds.delete(k)), names.forEach(k => wantNames.delete(k));
        // Mark as fetched (also when there is no server) so each is asked for once per 10 minutes.
        for (const k of ids) byId.set(k, { look: byId.get(k)?.look ?? null, at: now });
        for (const k of names) byName.set(k, { look: byName.get(k)?.look ?? null, at: now });
        if (url && (ids.length || names.length)) {
            try {
                const q = new URLSearchParams;
                ids.length && q.set("ids", ids.join(","));
                for (const n of names) q.append("name", n);
                const r = await fetch(url + "/v1/looks?" + q, { credentials: "omit" });
                if (r.ok) {
                    const j = await r.json();
                    for (const k of ids) byId.set(k, { look: clean(j.ids?.[k]), at: now });
                    for (const k of names) byName.set(k, { look: clean(j.names?.[k]), at: now });
                    refreshAll();
                }
            } catch (e) {}
        }
        (wantIds.size || wantNames.size) && (fetchTimer = setTimeout(fetchLooks, 250));
    }
    // who: {isSelf} | {userId} | {nickname, time|frames} (a leaderboard run) | {nickname} (multiplayer)
    function resolve(who) {
        if (!who) return null;
        if (who.isSelf) return myLook();
        if (!flag(OTHERS_KEY, !0)) return null;
        const p = profile();
        let id = who.userId;
        if (!id && null != who.nickname) {
            const f = who.frames ?? who.time?.numberOfFrames;
            null != f && (id = runOwner.get(who.nickname + "|" + f));
        }
        if (id) return p && id == p.hash ? myLook() : lookup(byId, wantIds, id);
        if (!who.nickname) return null;
        if (p && who.multiplayer && who.nickname == p.nickname) return myLook();
        return lookup(byName, wantNames, who.nickname.trim().toLowerCase());
    }

    // Sends my look to the server, which checks the account code against the account's public
    // hash and stores only the hash, the nickname and the look.
    let pushTimer = null, pushState = "";
    function schedulePush(delay = 800) {
        clearTimeout(pushTimer), pushTimer = setTimeout(push, delay);
    }
    async function push() {
        const url = serverUrl(), p = profile();
        if (!url || !p) return void (pushState = url ? "" : "no-server", updateStatus());
        const share = flag(SHARE_KEY, !0), look = share ? myLook() : null;
        const sig = JSON.stringify([ p.nickname, look ]), done = read(PUSHED_KEY, {});
        if (done[p.hash] === sig || !share && !(p.hash in done)) return void (pushState = share ? "saved" : "", updateStatus());
        pushState = "saving", updateStatus();
        try {
            const r = await fetch(url + "/v1/looks", {
                method: "POST",
                credentials: "omit",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ token: p.token, nickname: p.nickname, look })
            });
            if (!r.ok) throw new Error("HTTP " + r.status);
            share ? done[p.hash] = sig : delete done[p.hash];
            localStorage.setItem(PUSHED_KEY, JSON.stringify(done)), pushState = share ? "saved" : "";
        } catch (e) {
            pushState = "error", setTimeout(() => schedulePush(0), 6e4);
        }
        updateStatus();
    }

    // ------------------------------------------------------------------ painting names
    const painted = []; // {ref, who, at}
    function applyPaint(el, who) {
        const text = el.__mtText, look = resolve(who), cols = look && look.n ? letterColours(look.n, text) : null;
        const key = cols ? cols.join() : "";
        if (key === (el.__mtKey || "")) return;
        el.__mtKey = key;
        if (!cols) return void (el.textContent = text);
        const chars = [ ...text ];
        el.replaceChildren(...chars.map((ch, i) => {
            const s = document.createElement("span");
            return s.textContent = ch, s.style.color = cols[i], s;
        }));
    }
    function paint(el, who) {
        if (!el) return;
        null == el.__mtText && (el.__mtText = el.textContent);
        el.__mtWho = who, applyPaint(el, who);
        painted.push({ ref: new WeakRef(el), at: Date.now() }), painted.length > 2e3 && prune();
    }
    function prune() {
        const now = Date.now();
        for (let i = painted.length - 1; i >= 0; i--) {
            const el = painted[i].ref.deref();
            (!el || !el.isConnected && now - painted[i].at > 5e3) && painted.splice(i, 1);
        }
    }
    function drawName(ctx, car, text, x, y) {
        const st = cars.get(car), look = st && resolve(st.who);
        if (!look || !look.n) return !1;
        const cols = letterColours(look.n, text), chars = [ ...text ];
        for (let i = 0; i < chars.length; i++) ctx.fillStyle = cols[i], ctx.fillText(chars[i], x + ctx.measureText(chars.slice(0, i).join("")).width, y);
        return !0;
    }

    // ------------------------------------------------------------------ hats
    const kit = () => window.__misoCarKit || null;
    // +1: the car's nose points to +z in its own space. Hats are modelled ~0.25 wide, the car is 1.4.
    const FORWARD = 1, HAT_SCALE = 1.7;
    const cars = new Map; // car -> {who, key, hat, pole, mats, phys}
    const geoCache = new Map;
    function roof(chassis) {
        // Top of the car body, in the body's own space.
        const g = chassis.geometry;
        if (g.__mtRoof) return g.__mtRoof;
        const pos = g.attributes.position;
        let maxY = -1e9, minZ = 1e9, maxZ = -1e9;
        for (let i = 0; i < pos.count; i++) maxY = Math.max(maxY, pos.getY(i)), minZ = Math.min(minZ, pos.getZ(i)), maxZ = Math.max(maxZ, pos.getZ(i));
        let sx = 0, sz = 0, n = 0;
        for (let i = 0; i < pos.count; i++) pos.getY(i) > maxY - .02 && (sx += pos.getX(i), sz += pos.getZ(i), n++);
        // The rear wing: the highest point near the back.
        const back = FORWARD > 0 ? minZ : maxZ;
        let rearY = -1e9, rz = 0, rn = 0;
        for (let i = 0; i < pos.count; i++) {
            const d = Math.abs(pos.getZ(i) - back);
            d > .1 && d < .45 && pos.getY(i) > rearY - .01 && (pos.getY(i) > rearY + .01 && (rz = 0, rn = 0), rearY = Math.max(rearY, pos.getY(i)), rz += pos.getZ(i), rn++);
        }
        return g.__mtRoof = { x: n ? sx / n : 0, y: maxY, z: n ? sz / n : 0, minZ, maxZ, rearY, rearZ: rn ? rz / rn : back };
    }
    function build(look) {
        const { THREE } = kit(), T = THREE, out = { hat: null, pole: null, mats: [] };
        // The game renders colours as linear values, so the picked (sRGB) colour is converted first
        // to look like the colour that was picked.
        const lin = c => {
            const [r, g, b] = rgb(c).map(v => (v /= 255) <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
            return (new T.Color).setRGB(r, g, b);
        };
        const mat = (c, o = {}) => {
            o.emissive && (o.emissive = lin(c));
            const m = new T.MeshStandardMaterial(Object.assign({ color: lin(c), roughness: .65, metalness: 0, flatShading: !0, side: T.DoubleSide }, o));
            return m.name = "Hat", out.mats.push(m), m;
        };
        const geo = (k, f) => geoCache.get(k) || (geoCache.set(k, f()), geoCache.get(k));
        const mesh = (g, m, x = 0, y = 0, z = 0) => {
            const o = new T.Mesh(g, m);
            return o.position.set(x, y, z), o.castShadow = !0, o.receiveShadow = !0, o;
        };
        // The game's three.js has no cylinder/cone/torus, so they are turned from a profile.
        // pts: [radius, y] from bottom to top; x = r sin(phi), z = r cos(phi), like three's cylinder.
        const lathe = (pts, seg, phi0 = 0, phiLen = 2 * Math.PI) => {
            const pos = [], idx = [], closed = phiLen > 2 * Math.PI - 1e-6, cols = closed ? seg : seg + 1, P = pts.length;
            for (let i = 0; i < cols; i++) {
                const ph = phi0 + i / seg * phiLen, sn = Math.sin(ph), cs = Math.cos(ph);
                for (const [r, y] of pts) pos.push(r * sn, y, r * cs);
            }
            for (let i = 0; i < seg; i++) for (let j = 0; j < P - 1; j++) {
                const a = i * P + j, b = (i + 1) % cols * P + j;
                idx.push(a, b, a + 1, a + 1, b, b + 1);
            }
            const g = new T.BufferGeometry;
            return g.setAttribute("position", new T.BufferAttribute(new Float32Array(pos), 3)), g.setIndex(idx), g.computeVertexNormals(), g;
        };
        const cyl = (rt, rb, h, seg = 16, open = !1, phi0, phiLen) => geo("cyl" + [ rt, rb, h, seg, open, phi0, phiLen ], () => lathe(open ? [ [ rb, -h / 2 ], [ rt, h / 2 ] ] : [ [ 0, -h / 2 ], [ rb, -h / 2 ], [ rt, h / 2 ], [ 0, h / 2 ] ], seg, phi0, phiLen));
        const dome = (r, seg = 16) => geo("dome" + r + "," + seg, () => new T.SphereGeometry(r, seg, 8, 0, 2 * Math.PI, 0, Math.PI / 2));
        const sphere = (r, seg = 12) => geo("sph" + r + "," + seg, () => new T.SphereGeometry(r, seg, 8));
        const cone = (r, h, seg = 16) => geo("cone" + [ r, h, seg ], () => lathe([ [ 0, -h / 2 ], [ r, -h / 2 ], [ 0, h / 2 ] ], seg));
        // Lies flat (around the y axis).
        const torus = (R, r, seg = 24) => geo("tor" + [ R, r, seg ], () => lathe(Array.from({ length: 9 }, (_, i) => [ R - r * Math.cos(i / 8 * 2 * Math.PI), -r * Math.sin(i / 8 * 2 * Math.PI) ]), seg));
        if (look.h) {
            const c = look.h.c, g = new T.Group, main = mat(c), dark = () => mat("1a1a1a"), add = (...o) => g.add(...o);
            switch (look.h.id) {
              case "tophat":
                add(mesh(cyl(.19, .19, .015, 24), main, 0, .008), mesh(cyl(.12, .115, .2, 20), main, 0, .115), mesh(cyl(.122, .118, .035, 20), mat("8b1b1b"), 0, .035));
                break;
              case "cap":
                {
                    const v = mesh(cyl(.13, .13, .012, 16, !1, -Math.PI / 2, Math.PI), main, 0, .01, .02);
                    v.scale.set(1, 1, 1.25), v.position.z = .035;
                    add(mesh(dome(.125), main, 0, 0), v, mesh(sphere(.018), main, 0, .125));
                    g.userData.forward = v;
                    break;
                }
              case "catears":
                for (const s of [ -1, 1 ]) {
                    const e = mesh(cone(.07, .13, 4), main, .085 * s, .06), i = mesh(cone(.04, .08, 4), mat("ff7fa8"), .085 * s, .05, .02);
                    e.rotation.z = -.35 * s, i.rotation.z = -.35 * s, add(e, i);
                }
                break;
              case "halo":
                {
                    const h = mesh(torus(.13, .018), mat(c, { emissive: !0, emissiveIntensity: .6, metalness: .3 }), 0, .19);
                    add(h), g.userData.bob = h;
                    break;
                }
              case "party":
                add(mesh(cone(.09, .25), main, 0, .125), mesh(sphere(.03), mat("ffffff"), 0, .255), mesh(torus(.09, .012, 20), mat("ffe14d"), 0, .01));
                break;
              case "crown":
                {
                    const gold = mat(c, { metalness: .55, roughness: .35 });
                    add(mesh(cyl(.11, .1, .07, 16, !0), gold, 0, .035));
                    for (let i = 0; i < 6; i++) {
                        const a = i / 6 * Math.PI * 2;
                        add(mesh(cone(.028, .06, 4), gold, Math.sin(a) * .105, .1, Math.cos(a) * .105));
                        add(mesh(sphere(.016, 8), mat(i % 2 ? "2a7fff" : "e0115f", { roughness: .2 }), Math.sin(a + .52) * .108, .035, Math.cos(a + .52) * .108));
                    }
                    break;
                }
              case "cowboy":
                {
                    const b = mesh(cyl(.22, .2, .014, 24), main, 0, .01);
                    b.scale.set(1, 1, .82);
                    add(b, mesh(cyl(.085, .105, .13, 14), main, 0, .075), mesh(cyl(.107, .108, .025, 14), mat("2b1a0e"), 0, .025));
                    for (const s of [ -1, 1 ]) {
                        const e = mesh(geo("brimup", () => new T.BoxGeometry(.05, .014, .26)), main, .2 * s, .03);
                        e.rotation.z = .6 * s, add(e);
                    }
                    break;
                }
              case "viking":
                {
                    const metal = mat(c, { metalness: .5, roughness: .4 }), horn = mat("f1e6c8");
                    add(mesh(dome(.12), metal), mesh(torus(.12, .012, 24), mat("6b4a2b"), 0, .005));
                    for (const s of [ -1, 1 ]) {
                        const h = mesh(cone(.032, .16, 10), horn, .15 * s, .1);
                        h.rotation.z = -.75 * s, add(h);
                    }
                    break;
                }
              case "propeller":
                {
                    add(mesh(dome(.12), main), mesh(cyl(.006, .006, .06, 6), dark(), 0, .14));
                    const p = new T.Group;
                    p.position.y = .17;
                    p.add(mesh(geo("blade", () => new T.BoxGeometry(.26, .006, .035)), mat("ff3b3b")), mesh(geo("blade2", () => new T.BoxGeometry(.035, .006, .26)), mat("ffe14d")));
                    add(p), g.userData.spin = p;
                    for (let i = 0; i < 4; i++) {
                        const s = mesh(geo("seg" + i, () => new T.SphereGeometry(.1215, 4, 6, i * Math.PI / 2, Math.PI / 4, 0, Math.PI / 2)), mat(i % 2 ? "ff3b3b" : "ffe14d"));
                        add(s);
                    }
                    break;
                }
              case "cone":
                add(mesh(geo("conebase", () => new T.BoxGeometry(.22, .02, .22)), dark(), 0, .01), mesh(cone(.095, .26), main, 0, .15), mesh(cyl(.062, .074, .04, 16), mat("ffffff"), 0, .13));
                break;
              case "chef":
                {
                    const w = mat(c);
                    add(mesh(cyl(.1, .095, .1, 16), w, 0, .05));
                    const puff = mesh(sphere(.135, 14), w, 0, .14);
                    puff.scale.set(1, .62, 1), add(puff);
                    break;
                }
              case "wizard":
                {
                    const t = mesh(cone(.11, .34), main, 0, .18);
                    t.rotation.x = -.15, add(mesh(cyl(.2, .2, .012, 24), main, 0, .006), t, mesh(cyl(.112, .114, .03, 16), mat("ffd34d"), 0, .025));
                    break;
                }
            }
            const s = HAT_SCALE * look.h.s / 100;
            g.scale.setScalar(s), out.hat = g;
            g.userData.id = look.h.id;
        }
        if (look.t) {
            const pole = new T.Group, stick = mesh(cyl(.012, .016, 1.1, 6), mat("333333"), 0, .55), ball = mesh(sphere(.075, 10), mat(look.t.c), 0, 1.13);
            pole.add(stick, ball), out.pole = pole;
        }
        return out;
    }
    function detach(car, st) {
        const parts = car.__mtParts?.();
        for (const o of [ st.hat, st.pole ]) o && o.parent && o.parent.remove(o);
        for (const m of st.mats) parts?.render.removeMaterial(m), m.dispose();
        st.hat = st.pole = null, st.mats = [];
    }
    function attach(car, st) {
        const look = resolve(st.who), key = look ? JSON.stringify([ look.h, look.t ]) : "";
        if (key === st.key) return;
        st.key = key, detach(car, st);
        if (!look || !look.h && !look.t || !kit() || !car.__mtParts) return;
        const parts = car.__mtParts(), r = roof(parts.chassis), b = build(look);
        if (b.hat) {
            b.hat.position.set(r.x, r.y - .005, r.z);
            b.hat.rotation.y = FORWARD > 0 ? 0 : Math.PI, parts.chassis.add(b.hat);
        }
        if (b.pole) {
            b.pole.position.set(0, r.rearY - .01, r.rearZ), parts.chassis.add(b.pole);
        }
        for (const m of b.mats) parts.render.addMaterial(m), null != car.__mpOpacity && (m.opacity = car.__mpOpacity, m.transparent = car.__mpOpacity < 1);
        st.hat = b.hat, st.pole = b.pole, st.mats = b.mats, st.phys = null;
    }
    function tagCar(car, who) {
        if (!car) return;
        who = who ? { isSelf: !!who.isSelf, userId: who.userId, nickname: who.nickname, frames: who.frames ?? who.time?.numberOfFrames, multiplayer: !!who.multiplayer, preview: !!who.preview } : null;
        let st = cars.get(car);
        const same = st && JSON.stringify(st.who) == JSON.stringify(who);
        st || (st = { who, key: "", hat: null, pole: null, mats: [], phys: null }, cars.set(car, st)), st.who = who;
        attach(car, st), same || car.__mtRedrawTag?.();
    }
    function untag(car) {
        const st = cars.get(car);
        st && (detach(car, st), cars.delete(car));
    }
    function update(car, dt) {
        const st = cars.get(car);
        if (!st || !st.hat && !st.pole) return;
        const parts = car.__mtParts(), cockpit = parts.render.camera === car.cameraCockpit;
        st.hat && (st.hat.visible = !cockpit), st.pole && (st.pole.visible = !cockpit);
        dt = Math.min(Math.max(+dt || 0, 0), .05);
        const now = performance.now() / 1e3;
        if (st.hat) {
            const u = st.hat.userData;
            u.spin && (u.spin.rotation.y += dt * (4 + .25 * Math.abs(parts.state.speedKmh || 0)));
            u.bob && (u.bob.position.y = .19 + .012 * Math.sin(now * 2.5));
        }
        if (st.pole && dt > 0) {
            // A spring that leans the pole against the car's acceleration (in the car's own frame).
            const { THREE } = kit(), m = parts.chassis.matrix, pos = (new THREE.Vector3).setFromMatrixPosition(m);
            let p = st.phys;
            if (!p || pos.distanceTo(p.pos) > 3) p = st.phys = { pos, vel: new THREE.Vector3, acc: new THREE.Vector3, ax: 0, az: 0, vx: 0, vz: 0 };
            const vel = pos.clone().sub(p.pos).divideScalar(dt), acc = vel.clone().sub(p.vel).divideScalar(dt);
            p.pos = pos, p.vel = vel;
            const inv = (new THREE.Quaternion).setFromRotationMatrix(m).invert();
            // Smoothed: the car moves in physics steps, so raw frame-to-frame acceleration is noisy.
            acc.applyQuaternion(inv).clampLength(0, 80), p.acc.lerp(acc, 1 - Math.exp(-dt * 12));
            // ~1.5 Hz wobble, lightly damped; full throttle (~10 units/s²) leans it ~0.2 rad.
            const k = 90, c = 6, g = 1.8;
            p.vx += (-k * p.ax - c * p.vx - g * p.acc.z) * dt, p.vz += (-k * p.az - c * p.vz + g * p.acc.x) * dt;
            p.ax = Math.max(-.9, Math.min(.9, p.ax + p.vx * dt)), p.az = Math.max(-.9, Math.min(.9, p.az + p.vz * dt));
            st.pole.rotation.set(p.ax, 0, p.az);
        }
    }

    // ------------------------------------------------------------------ refresh
    function refreshAll() {
        for (const e of painted) {
            const el = e.ref.deref();
            el && applyPaint(el, el.__mtWho);
        }
        for (const [car, st] of cars) attach(car, st), car.__mtRedrawTag?.();
        editor && editor.render();
    }

    // ------------------------------------------------------------------ editor
    const PALETTE = [ "ffffff", "ff3b3b", "ff7a1a", "ffd34d", "6fd16f", "2fd1c5", "3aa0ff", "5b3fc9", "c86bff", "ff5fb4", "8a5a2b", "232323" ];
    const css = `
#mt-looks { position: fixed; inset: 0; z-index: 9999; display: none; align-items: center; justify-content: center;
  background: rgba(0, 0, 0, 0.7); backdrop-filter: blur(5px); -webkit-backdrop-filter: blur(5px); pointer-events: auto;
  color: var(--text-color, #fff); font-style: italic; }
#mt-looks.open { display: flex; }
#mt-looks .panel { width: min(860px, 96vw); max-height: 92vh; display: flex; flex-direction: column; overflow: hidden;
  background: var(--surface-secondary-color, #212b58); clip-path: polygon(0 0, 100% 0, calc(100% - 12px) 100%, 0 100%); }
#mt-looks .head { display: flex; align-items: center; justify-content: space-between; padding: 12px 20px; background: var(--surface-color, #28346a); }
#mt-looks .head span { font-size: 30px; }
#mt-looks .body { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 16px; padding: 16px 20px; overflow-y: auto; }
@media (max-width: 700px) { #mt-looks .body { grid-template-columns: minmax(0, 1fr); } }
#mt-looks h3 { margin: 4px 0 8px; font-size: 15px; font-weight: normal; letter-spacing: .5px; text-transform: uppercase; opacity: .55; }
#mt-looks .name { font-size: 38px; padding: 10px 14px; background: var(--surface-tertiary-color, #192042); white-space: nowrap;
  overflow: hidden; text-overflow: ellipsis; user-select: none; min-height: 1.2em; }
#mt-looks .name.painting span { cursor: crosshair; }
#mt-looks .name.painting span:hover { text-decoration: underline; }
#mt-looks .row { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; margin: 8px 0; }
#mt-looks button.b { all: unset; box-sizing: border-box; cursor: pointer; padding: 6px 12px; min-height: 36px; font-size: 18px;
  background: var(--button-color, #112052); color: var(--text-color, #fff); clip-path: polygon(0 0, 100% 0, calc(100% - 6px) 100%, 0 100%); }
#mt-looks button.b:hover { background: var(--button-hover-color, #334b77); }
#mt-looks button.b.on { background: var(--self-highlight-color, #2e4182); outline: 2px solid #fff; outline-offset: -2px; }
#mt-looks .sw { all: unset; cursor: pointer; width: 34px; height: 34px; box-sizing: border-box; border: 2px solid rgba(255, 255, 255, .25); }
#mt-looks .sw.on { border: 3px solid #fff; }
#mt-looks .sw.small { width: 24px; height: 24px; }
#mt-looks input[type=color] { width: 44px; height: 34px; padding: 0; border: 0; background: none; cursor: pointer; }
#mt-looks .hats { display: grid; grid-template-columns: repeat(auto-fill, minmax(118px, 1fr)); gap: 6px; }
#mt-looks .hats button.b { font-size: 16px; text-align: center; }
#mt-looks canvas.preview { width: 100%; max-width: 100%; aspect-ratio: 16 / 10; display: block; background: var(--surface-tertiary-color, #192042); }
#mt-looks .hint { font-size: 14px; opacity: .65; margin: 4px 0; }
#mt-looks .foot { display: flex; align-items: center; justify-content: space-between; gap: 10px; padding: 10px 20px; background: var(--surface-color, #28346a); }
#mt-looks .status { font-size: 15px; opacity: .8; }
`;
    let editor = null, statusEl = null;
    function updateStatus() {
        if (!statusEl) return;
        const url = serverUrl(), share = flag(SHARE_KEY, !0);
        statusEl.textContent = !url ? "Only you see your look: this site has no MisoTweaks server set up yet." : !share ? "Sharing is off: only you see your look." : "saving" == pushState ? "Saving…" : "error" == pushState ? "Couldn't reach the server. Trying again in a minute." : "Other MisoTweaks players see your look.";
    }
    function openEditor() {
        editor || (editor = makeEditor()), editor.open();
    }
    function makeEditor() {
        const style = document.createElement("style");
        style.textContent = css, document.head.appendChild(style);
        const el = (t, c, txt) => {
            const e = document.createElement(t);
            return c && (e.className = c), null != txt && (e.textContent = txt), e;
        };
        const root = el("div"), panel = el("div", "panel");
        root.id = "mt-looks";
        const head = el("div", "head"), close = el("button", "b", "Close");
        head.append(el("span", null, "Name paint and hat"), close);
        const body = el("div", "body"), left = el("div"), right = el("div");
        body.append(left, right);
        const foot = el("div", "foot");
        statusEl = el("span", "status");
        const shareB = el("button", "b");
        foot.append(statusEl, shareB);
        panel.append(head, body, foot), root.appendChild(panel), document.body.appendChild(root);
        for (const t of [ "keydown", "keyup" ]) root.addEventListener(t, e => {
            e.stopPropagation(), "keydown" == t && "Escape" == e.code && (e.preventDefault(), hide());
        });
        root.addEventListener("click", e => e.target === root && hide()), close.addEventListener("click", () => hide());

        // State being edited (saved on every change).
        let look = null, sel = 0, painting = !1;
        const cur = () => look || (look = { n: null, h: null, t: null });
        const commit = () => (saveMyLook(look), draw());

        // --- name
        const nameBox = el("div", "name"), modes = el("div", "row"), swatches = el("div", "row"), presets = el("div", "row"), picker = el("input");
        picker.type = "color";
        left.append(el("h3", null, "Name"), nameBox, modes, swatches, presets, el("div", "hint", "Fade blends the colours across your name. Paint: pick a colour, then click or drag over letters."));
        picker.addEventListener("input", () => {
            const n = cur().n;
            n && n.c[sel] && (n.c[sel] = picker.value.slice(1), commit());
        });
        for (const c of PALETTE) {
            const b = el("button", "sw small");
            b.style.background = "#" + c, b.title = "#" + c, b.addEventListener("click", () => {
                const n = cur().n || (cur().n = { m: "solid", c: [] });
                n.c.length ? n.c[sel] = c : (n.c = [ c ], sel = 0), commit();
            }), presets.appendChild(b);
        }
        window.addEventListener("mouseup", () => painting = !1);
        function setMode(m) {
            const l = cur(), text = myName();
            if ("none" == m) return l.n = null, commit();
            const n = l.n || (l.n = { m, c: [ "ff3b3b", "3aa0ff" ].slice(0, "solid" == m ? 1 : 2) });
            if ("paint" == m && "paint" != n.m) {
                // Start from what the name looks like now.
                const cols = letterColours(n, text);
                n.p = [ ...text ].map((_, i) => {
                    let best = 0, d = 1e9;
                    n.c.forEach((c, j) => {
                        const a = rgb(c), b = rgb(cols[i].slice(1)), e = a.reduce((s, v, k) => s + (v - b[k]) ** 2, 0);
                        e < d && (d = e, best = j);
                    });
                    return best;
                }).join("");
            }
            "solid" == m && n.c.length > 1 && (n.c = [ n.c[sel] || n.c[0] ], sel = 0), "fade" == m && n.c.length < 2 && n.c.push("3aa0ff"), n.m = m, commit();
        }
        function paintLetter(i) {
            const n = cur().n;
            if (!n || "paint" != n.m) return;
            const p = [ ...(n.p || "") ];
            for (;p.length <= i; ) p.push("0");
            p[i] != String(sel) && (p[i] = String(sel), n.p = p.join(""), commit());
        }

        // --- hat
        const preview = el("canvas", "preview"), hats = el("div", "hats"), hatRow = el("div", "row"), poleRow = el("div", "row"), hatPick = el("input"), polePick = el("input");
        hatPick.type = polePick.type = "color";
        right.append(el("h3", null, "Hat"), preview, hats, hatRow, el("h3", null, "Wobbly pole"), poleRow);
        hatPick.addEventListener("input", () => {
            cur().h && (cur().h.c = hatPick.value.slice(1), commit());
        }), polePick.addEventListener("input", () => {
            cur().t && (cur().t.c = polePick.value.slice(1), commit());
        });
        const hatButtons = [ [ "", "No hat" ], ...HATS ].map(([id, label]) => {
            const b = el("button", "b", label);
            b.addEventListener("click", () => {
                const l = cur();
                l.h = id ? { id, c: l.h?.id == id ? l.h.c : HATS.find(h => h[0] == id)[2], s: l.h?.s || 100 } : null, commit();
            }), hats.appendChild(b);
            return [ id, b ];
        });
        const sizeLabel = el("span", null, ""), smaller = el("button", "b", "−"), bigger = el("button", "b", "+");
        smaller.addEventListener("click", () => cur().h && (cur().h.s = Math.max(50, cur().h.s - 10), commit()));
        bigger.addEventListener("click", () => cur().h && (cur().h.s = Math.min(150, cur().h.s + 10), commit()));
        hatRow.append(el("span", null, "Colour"), hatPick, el("span", null, "Size"), smaller, sizeLabel, bigger);
        const poleOff = el("button", "b", "Off"), poleOn = el("button", "b", "On");
        poleOff.addEventListener("click", () => (cur().t = null, commit())), poleOn.addEventListener("click", () => (cur().t = cur().t || { c: "ff3b3b" }, commit()));
        poleRow.append(poleOff, poleOn, el("span", null, "Ball colour"), polePick);
        shareB.addEventListener("click", () => {
            setFlag(SHARE_KEY, !flag(SHARE_KEY, !0)), draw(), schedulePush(0);
        });

        const myName = () => profile()?.nickname || "Player";
        function draw() {
            const l = look, n = l?.n, text = myName();
            // name preview
            nameBox.__mtText = text, nameBox.__mtKey = "-", applyPaint(nameBox, { isSelf: !0 }), nameBox.classList.toggle("painting", "paint" == n?.m);
            "paint" == n?.m && [ ...nameBox.children ].forEach((s, i) => {
                s.addEventListener("mousedown", e => (e.preventDefault(), painting = !0, paintLetter(i))), s.addEventListener("mouseenter", () => painting && paintLetter(i));
            });
            modes.replaceChildren(...[ [ "none", "Plain" ], [ "solid", "Solid" ], [ "fade", "Fade" ], [ "paint", "Paint" ] ].map(([m, t]) => {
                const b = el("button", "b" + ((n?.m || "none") == m ? " on" : ""), t);
                return b.addEventListener("click", () => setMode(m)), b;
            }));
            swatches.replaceChildren(), sel = Math.min(sel, Math.max(0, (n?.c.length || 1) - 1));
            if (n) {
                n.c.forEach((c, i) => {
                    const b = el("button", "sw" + (i == sel ? " on" : ""));
                    b.style.background = "#" + c, b.title = i == sel ? "Click to change this colour" : "Pick this colour", b.addEventListener("click", () => {
                        i == sel ? (picker.value = "#" + c, picker.click()) : (sel = i, draw());
                    }), swatches.appendChild(b);
                });
                if ("solid" != n.m) {
                    if (n.c.length < 4) {
                        const add = el("button", "b", "+");
                        add.title = "Add a colour", add.addEventListener("click", () => (n.c.push(PALETTE[(n.c.length * 3 + 1) % PALETTE.length]), sel = n.c.length - 1, commit())), swatches.appendChild(add);
                    }
                    if (n.c.length > 1) {
                        const rem = el("button", "b", "−");
                        rem.title = "Remove the picked colour", rem.addEventListener("click", () => {
                            const k = sel;
                            n.c.splice(k, 1), n.p && (n.p = [ ...n.p ].map(d => +d == k ? 0 : +d > k ? +d - 1 : +d).join("")), sel = Math.max(0, k - 1), commit();
                        }), swatches.appendChild(rem);
                    }
                }
                swatches.appendChild(picker), picker.value = "#" + (n.c[sel] || "ffffff");
            }
            presets.style.display = n ? "" : "none";
            // hat
            for (const [id, b] of hatButtons) b.classList.toggle("on", (l?.h?.id || "") == id);
            hatRow.style.display = l?.h ? "" : "none", l?.h && (hatPick.value = "#" + l.h.c, sizeLabel.textContent = l.h.s + "%");
            poleOff.classList.toggle("on", !l?.t), poleOn.classList.toggle("on", !!l?.t), polePick.style.display = l?.t ? "" : "none", l?.t && (polePick.value = "#" + l.t.c);
            shareB.textContent = flag(SHARE_KEY, !0) ? "Sharing: On" : "Sharing: Off", shareB.title = "Show your look to other MisoTweaks players. Saving sends your account code to the server once to check the look is yours.";
            updateStatus();
        }

        // --- 3D preview: the car of the current profile, turning.
        let pv = null, raf = 0, open = !1, last = 0, angle = .6;
        function previewInit() {
            const k = kit();
            if (!k || pv) return;
            try {
                const { THREE, VisualCar, RenderManager } = k;
                // The game's renderer resizes itself to the window when the camera is a perspective
                // one, so this uses an orthographic camera (like the car thumbnails) and sizes the
                // canvas before the renderer reads it.
                const w = preview.clientWidth || 400, h = preview.clientHeight || 250;
                preview.width = Math.round(w), preview.height = Math.round(h);
                const a = w / h, rm = new RenderManager(preview, null, !1), cam = new THREE.OrthographicCamera(-a, a, 1, -1, .1, 1e4);
                cam.zoom = .62, cam.updateProjectionMatrix();
                rm.scene.add(cam), rm.setCamera(cam);
                const car = new VisualCar(null, { position: new THREE.Vector3, quaternion: new THREE.Quaternion }, null, null, rm, null, null, null, null, null, null);
                pv = { rm, cam, car, style: null };
                tagCar(car, { isSelf: !0, preview: !0 });
            } catch (e) {
                console.warn("Look preview unavailable", e), pv = !1;
            }
        }
        function frame(t) {
            if (!open) return;
            raf = requestAnimationFrame(frame);
            if (!pv) return;
            const dt = last ? Math.min(.05, (t - last) / 1e3) : 0;
            last = t, angle += dt * .45;
            const p = profile(), CS = kit().VisualCar.__mtCarStyle;
            if (p && p.carStyle !== pv.style && CS) {
                pv.style = p.carStyle;
                const s = CS.deserializeSafe ? CS.deserializeSafe(p.carStyle) : null;
                s && pv.car.setCarStyle(s);
            }
            pv.cam.position.set(Math.sin(angle) * 50, 20, Math.cos(angle) * 50), pv.cam.lookAt(0, .75, 0);
            pv.car.update(dt), pv.rm.update(new (kit().SunDirection));
        }
        function hide() {
            open = !1, cancelAnimationFrame(raf), root.classList.remove("open");
        }
        return {
            open() {
                look = myLook(), sel = 0, root.classList.add("open"), draw(), previewInit(), open = !0, last = 0, cancelAnimationFrame(raf), raf = requestAnimationFrame(frame), schedulePush(0);
            },
            render() {
                open && draw();
            },
            hide
        };
    }

    // ------------------------------------------------------------------ settings rows
    function installSettings(container) {
        if (!container) return;
        const row = text => {
            const r = document.createElement("div"), p = document.createElement("p"), w = document.createElement("div");
            return r.className = "setting", p.textContent = text, w.className = "button-wrapper", r.append(p, w), container.appendChild(r), w;
        };
        const w1 = row("Your name paint and hat"), b = document.createElement("button");
        b.className = "button", b.textContent = "Customize…", b.addEventListener("click", openEditor), w1.appendChild(b);
        const w2 = row("Other players' name paints and hats"), off = document.createElement("button"), on = document.createElement("button");
        off.className = on.className = "button", off.textContent = "Hide", on.textContent = "Show", w2.append(off, on);
        const sync = () => (off.classList.toggle("selected", !flag(OTHERS_KEY, !0)), on.classList.toggle("selected", flag(OTHERS_KEY, !0)));
        off.addEventListener("click", () => (setFlag(OTHERS_KEY, !1), sync(), refreshAll())), on.addEventListener("click", () => (setFlag(OTHERS_KEY, !0), sync(), refreshAll())), sync();
    }

    window.__misoLooks = { seen, paint, drawName, tagCar, untag, update, installSettings, open: openEditor, mine: myLook, setMine: saveMyLook, resolve, sha256hex, letterColours,
        // For testing: the cars that have a look attached.
        debugCars: () => [ ...cars.values() ].map(st => ({ who: st.who, hat: st.hat?.userData.id ?? null, pole: !!st.pole, tilt: st.phys ? [ +st.phys.ax.toFixed(3), +st.phys.az.toFixed(3) ] : null })) };
    // A nickname change (or a look saved on another device of the same account) is sent again.
    setTimeout(() => schedulePush(0), 5e3);
})();
