/* MisoTweaks: live ghost delta, delta crosshair bars and speed difference.
 * Ported from HikisTrack. Everything is off until the player turns it on in Settings > Ghost Delta;
 * settings save at once in localStorage "misotweaks-ghost-delta".
 *
 * The race scene calls GhostDelta.tick(playerCar, bestGhostEntry, multiplayer)
 * once per rendered frame, right before the HUD updates. The ghost's whole run
 * is already simulated ahead of time (one car state per 1 ms frame), so the
 * live delta is: player time - the time at which the ghost was at the player's
 * current position. Only frames inside the player's current checkpoint segment
 * are considered, which keeps crossing or overlapping routes apart.
 *
 * Per frame this costs a few hundred distance checks and at most a handful of
 * style/text writes, all on elements that are isolated from page layout.
 */
(() => {
  "use strict";
  const KEY = "misotweaks-ghost-delta";
  const DEFAULTS = {
    timerMode: "finish", // "finish": vanilla (time left on the ghost's run) | "live"
    timerFormat: "ms", // "ms" | "seconds" | "time"
    bar: false,
    barOpacity: 85, // %
    barWidth: 360, // px
    barHeight: 8, // px
    barRange: 500, // ms that fill one half of the bar
    barOffset: 70, // px below the screen centre (negative = above)
    barNumber: true,
    textSize: 22, // px
    speed: "off", // "off" | "number" | "bar"
    speedMode: "live", // "live" | "checkpoint"
    speedRange: 30, // km/h that fill one half of the speed bar
    speedHeight: 5, // px
  };
  const MAX_MATCH_DISTANCE = 25; // m; further away than this the match is not trusted
  let S;
  try {
    S = { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || "{}") };
  } catch {
    S = { ...DEFAULTS };
  }
  const save = () => {
    try {
      localStorage.setItem(KEY, JSON.stringify(S));
    } catch {}
  };

  // ---------------------------------------------------------------- matching
  const M = {
    frames: null, // ghost car states, index == frame
    segStart: [], // first frame index for each nextCheckpointIndex
    scanned: 0,
    k: -1, // last matched frame index (search hint)
    car: null,
    lastFrames: -1,
    delta: null, // ms, + behind / - ahead
    liveSpeed: null, // km/h, + faster / - slower
    cpSpeed: null,
    tickAt: 0,
    imperial: false,
  };

  function resetMatch(frames) {
    M.frames = frames;
    M.segStart = [];
    M.scanned = 0;
    M.k = -1;
  }

  function scanSegments(G) {
    const seg = M.segStart;
    for (let i = M.scanned; i < G.length; i++) {
      const c = G[i].nextCheckpointIndex;
      if (seg[c] === undefined) seg[c] = i;
    }
    M.scanned = G.length;
  }

  function segBounds(G, cp) {
    const seg = M.segStart;
    const a = seg[cp];
    if (a === undefined) return null;
    let b = G.length;
    for (let c = cp + 1; c < seg.length; c++)
      if (seg[c] !== undefined) {
        b = seg[c];
        break;
      }
    return [a, b];
  }

  // Best squared distance from p to G[a..b) sampled every `step` frames.
  let bestIdx = -1,
    bestD = Infinity;
  function scan(G, p, a, b, step) {
    bestIdx = -1;
    bestD = Infinity;
    const px = p.x,
      py = p.y,
      pz = p.z;
    for (let i = a; i < b; i += step) {
      const q = G[i].position,
        dx = q.x - px,
        dy = q.y - py,
        dz = q.z - pz,
        d = dx * dx + dy * dy + dz * dz;
      if (d < bestD) {
        bestD = d;
        bestIdx = i;
      }
    }
  }
  function refine(G, p, a, b, step) {
    if (bestIdx < 0) return;
    const lo = Math.max(a, bestIdx - step),
      hi = Math.min(b, bestIdx + step + 1),
      keepI = bestIdx,
      keepD = bestD;
    scan(G, p, lo, hi, 1);
    if (bestD > keepD) {
      bestIdx = keepI;
      bestD = keepD;
    }
  }

  // Projects p onto the two path segments around frame j. Returns the
  // fractional frame of the closest point and writes the squared distance.
  let projD = Infinity,
    projI0 = 0,
    projU = 0;
  function project(G, j, p) {
    const q = G[j].position;
    let bestT = j;
    projD = (q.x - p.x) ** 2 + (q.y - p.y) ** 2 + (q.z - p.z) ** 2;
    projI0 = j;
    projU = 0;
    for (let i0 = j - 1; i0 <= j; i0++) {
      const i1 = i0 + 1;
      if (i0 < 0 || i1 >= G.length) continue;
      const A = G[i0].position,
        B = G[i1].position,
        vx = B.x - A.x,
        vy = B.y - A.y,
        vz = B.z - A.z,
        L = vx * vx + vy * vy + vz * vz;
      if (L < 1e-12) continue;
      let u = ((p.x - A.x) * vx + (p.y - A.y) * vy + (p.z - A.z) * vz) / L;
      u = u < 0 ? 0 : u > 1 ? 1 : u;
      const cx = A.x + vx * u - p.x,
        cy = A.y + vy * u - p.y,
        cz = A.z + vz * u - p.z,
        d = cx * cx + cy * cy + cz * cz;
      if (d < projD) {
        projD = d;
        bestT = i0 + u;
        projI0 = i0;
        projU = u;
      }
    }
    return bestT;
  }

  function match(G, s, entry) {
    const cp = s.nextCheckpointIndex;
    const bounds = segBounds(G, cp);
    if (!bounds) return false;
    const [a, b] = bounds;
    if (b - a < 1) return false;
    const p = s.position;
    let found = false;
    if (M.k >= a && M.k < b) {
      // Local search around the previous match. At 1 frame = 1 ms, 600 frames
      // ahead covers a 0.6 s render hitch at equal speed.
      const lo = Math.max(a, M.k - 150),
        hi = Math.min(b, M.k + 600);
      scan(G, p, lo, hi, 3);
      refine(G, p, lo, hi, 3);
      found = bestIdx >= 0 && bestD < 64; // within 8 m: keep the local match
    }
    if (!found) {
      // Start, a new checkpoint segment and a respawn all put the car at the
      // segment's start, so look there before risking the whole segment
      // (where a route that crosses itself could match the wrong pass).
      const hi = Math.min(b, a + 900);
      scan(G, p, a, hi, 3);
      refine(G, p, a, hi, 3);
      found = bestIdx >= 0 && bestD < 64;
    }
    if (!found) {
      // Lost track (off the ghost's line for a while): whole segment.
      const step = b - a > 6000 ? 8 : 4;
      scan(G, p, a, b, step);
      refine(G, p, a, b, step);
    }
    if (bestIdx < 0 || bestD > MAX_MATCH_DISTANCE * MAX_MATCH_DISTANCE) return false;
    const loading = entry.loadedFrames < entry.maxFrames;
    // Pinned to the last loaded frame while the ghost is still loading: unknown.
    if (loading && bestIdx >= G.length - 2) return false;
    M.k = bestIdx;
    const t = project(G, bestIdx, p);
    const f0 = G[Math.floor(t)].frames;
    M.delta = s.frames - (f0 + (t - Math.floor(t)));
    const g0 = Math.abs(G[projI0].speedKmh),
      g1 = projI0 + 1 < G.length ? Math.abs(G[projI0 + 1].speedKmh) : g0;
    M.liveSpeed = Math.abs(s.speedKmh) - (g0 + (g1 - g0) * projU);
    return true;
  }

  function readImperial() {
    try {
      const list = JSON.parse(localStorage.getItem("polytrack_v5_prod_settings") || "[]");
      const row = list.find((r) => r && r[0] === "ImperialUnitsEnabled");
      return !!row && row[1] === "true";
    } catch {
      return false;
    }
  }

  // ------------------------------------------------------------- formatting
  function fmtDelta(ms) {
    const r = Math.round(ms),
      a = Math.abs(r),
      sign = r > 0 ? "+" : r < 0 ? "-" : "";
    if (S.timerFormat === "seconds") return (r === 0 ? "" : sign) + (a / 1000).toFixed(3);
    if (S.timerFormat === "time") {
      const m = Math.floor(a / 6e4),
        sec = Math.floor((a - 6e4 * m) / 1e3),
        mm = a - 6e4 * m - 1e3 * sec;
      return (r < 0 ? "-" : "+") + String(m).padStart(2, "0") + ":" + String(sec).padStart(2, "0") + "." + String(mm).padStart(3, "0");
    }
    return sign + a + " ms";
  }
  function fmtSpeed(kmh) {
    const v = M.imperial ? kmh / 1.609344 : kmh,
      r = Math.round(v * 10) / 10,
      sign = r > 0 ? "+" : r < 0 ? "-" : "";
    return sign + Math.abs(r).toFixed(1) + (M.imperial ? " mph" : " km/h");
  }

  // -------------------------------------------------------------------- HUD
  const CSS = `
.gd-hud{position:absolute;left:50%;top:50%;width:0;height:0;pointer-events:none;z-index:5;font-family:ForcedSquare,sans-serif;contain:layout style;}
.gd-hud.gd-hidden{display:none;}
.gd-hud .gd-time,.gd-hud .gd-speed{position:absolute;left:calc(var(--gd-w)/-2);width:var(--gd-w);}
.gd-hud .gd-time{top:calc(var(--gd-h)/-2);}
.gd-hud .gd-speed{bottom:calc(var(--gd-h)/2 + 6px);display:flex;flex-direction:column;align-items:center;}
.gd-hud .gd-bar{position:relative;width:100%;contain:strict;}
.gd-hud .gd-time .gd-bar{height:var(--gd-h);}
.gd-hud .gd-speed .gd-bar{height:var(--gd-sh);}
.gd-hud .gd-fill{position:absolute;left:50%;top:0;width:50%;height:100%;transform-origin:0 50%;transform:scaleX(0);background:#5f5;will-change:transform;}
.gd-hud .gd-fill.gd-bad{background:#f55;}
.gd-hud .gd-tick{position:absolute;left:calc(50% - 1px);top:-3px;width:2px;height:calc(100% + 6px);background:#fff;}
.gd-hud .gd-label{width:100%;text-align:center;white-space:nowrap;font-size:var(--gd-fs);line-height:1.15;letter-spacing:1px;color:#fff;text-shadow:1px 1px 1px #000,-1px 1px 1px #000,-1px -1px 1px #000,1px -1px 1px #000;contain:layout paint;height:calc(var(--gd-fs)*1.15);}
.gd-hud .gd-time .gd-label{margin-top:5px;}
.gd-hud .gd-speed .gd-label{margin-bottom:4px;}
.gd-hud .gd-good{color:#5f5;} .gd-hud .gd-badtext{color:#f55;}
.gd-hud .gd-off{display:none;}
.gd-preview{position:relative;margin:4px 10px 14px;height:clamp(150px,32vh,340px);overflow:hidden;background:linear-gradient(180deg,#5a7fa8 0%,#8db3d6 48%,#6b6f73 52%,#3d4145 100%);clip-path:polygon(10px 0,100% 0,calc(100% - 10px) 100%,0 100%);}
.gd-placement{position:fixed;inset:0;z-index:10000;width:100%;height:100%;max-width:none;max-height:none;box-sizing:border-box;border:0;margin:0;padding:0;background:linear-gradient(#5a7fa8 0%,#8db3d6 49.8%,#6b6f73 50%,#3d4145 100%);color:white;}
.gd-placement-toolbar{position:absolute;z-index:7;top:max(10px,env(safe-area-inset-top));right:max(10px,env(safe-area-inset-right));display:flex;gap:6px;}
.gd-placement-controls{position:absolute;z-index:6;right:max(10px,env(safe-area-inset-right));top:60px;width:min(440px,calc(100% - 20px));max-height:calc(100% - 70px);overflow:auto;background:var(--surface-color,#28346a);}
.gd-placement-controls .setting{padding:6px 10px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px;}
.gd-placement-controls .setting p{margin:0;}
.gd-placement-controls .button-wrapper{display:flex;flex-wrap:wrap;gap:4px;}
.gd-placement-controls .button{margin:0;}
.gd-placement-controls .gd-setting-range input[type=range]{width:clamp(74px,30vw,110px);}
.gd-placement-controls .gd-setting-range input[type=number]{width:64px;}
.gd-placement-guide{position:absolute;top:50%;left:50%;transform:translate(-50%,-50%);opacity:.8;}
.gd-placement-scene{position:absolute;inset:0;z-index:0;width:100%;height:100%;pointer-events:none;}
.gd-preview > .gd-caption{position:absolute;left:18px;top:6px;font-size:16px;color:#fff;opacity:.75;text-shadow:1px 1px 1px #000;}
.gd-setting-range{display:flex;align-items:center;gap:8px;flex-wrap:nowrap;}
.gd-setting-range input[type=range]{width:220px;margin:0 4px;}
.gd-setting-range input[type=number]{width:84px;font-size:22px;text-align:center;pointer-events:auto;}
.gd-offset-box{border:0;padding:4px 8px;font-family:inherit;color:var(--text-color,#fff);background-color:rgb(25,32,66);clip-path:polygon(0 0,100% 0,calc(100% - 8px) 100%,0 100%);outline:none;}
.gd-offsets-ui{position:absolute;left:calc(var(--safe-area-horizontal, 0px) + 16px);top:112px;z-index:2;max-width:calc(100% - 32px);opacity:0;transform:translateX(-10px);transition:opacity .25s ease-in-out,transform .25s ease-in-out;pointer-events:none;}
.gd-offsets-ui.visible{opacity:1;transform:none;pointer-events:auto;}
.gd-offsets-ui>h2{margin:0;padding:8px 15px;font-weight:normal;font-size:20px;text-align:center;background-color:var(--surface-color);color:var(--text-color);clip-path:polygon(0 0,100% 0,calc(100% - 8px) 100%,0 100%);}
.gd-offsets-ui>.rows{display:grid;grid-template-columns:auto auto auto auto;gap:4px 10px;align-items:center;padding:6px 10px;background-color:var(--surface-tertiary-color);color:var(--text-color);max-height:50vh;overflow-y:auto;}
.gd-offsets-ui>.rows>.row{display:contents;}
.gd-offsets-ui>.rows>.row.head>span{font-size:15px;opacity:.65;text-align:center;}
.gd-offsets-ui>.rows>.row>.button{margin:0;padding:3px 9px;font-size:18px;}
.gd-offsets-ui>.rows>.row>.label{font-size:18px;max-width:230px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
.gd-offsets-ui>.hint{padding:5px 10px;font-size:14px;opacity:.75;background-color:var(--surface-tertiary-color);color:var(--text-color);}
.gd-offset-small{gap:4px;}
.gd-offset-small>.button{margin:0;padding:3px 9px;font-size:18px;}
.gd-offset-small>input.gd-offset-box{width:78px !important;font-size:18px !important;}
.gd-offset-small>span{font-size:18px !important;}
`;
  function injectCss() {
    if (document.getElementById("gd-style")) return;
    const st = document.createElement("style");
    st.id = "gd-style";
    st.textContent = CSS;
    document.head.appendChild(st);
  }

  function div(cls, parent) {
    const d = document.createElement("div");
    d.className = cls;
    parent && parent.appendChild(d);
    return d;
  }

  class Hud {
    constructor(host) {
      injectCss();
      this.root = div("gd-hud", host);
      this.speed = div("gd-speed", this.root);
      this.speedLabel = div("gd-label", this.speed);
      this.speedBar = div("gd-bar", this.speed);
      this.speedFill = div("gd-fill", this.speedBar);
      div("gd-tick", this.speedBar);
      this.time = div("gd-time", this.root);
      this.timeBar = div("gd-bar", this.time);
      this.timeFill = div("gd-fill", this.timeBar);
      div("gd-tick", this.timeBar);
      this.timeLabel = div("gd-label", this.time);
      this.timeText = this.timeLabel.appendChild(document.createTextNode(""));
      this.speedText = this.speedLabel.appendChild(document.createTextNode(""));
      this.cache = {};
      this.visible = true;
    }
    applyStyle(fixedOffset) {
      const r = this.root.style;
      r.setProperty("--gd-w", S.barWidth + "px");
      r.setProperty("--gd-h", S.barHeight + "px");
      r.setProperty("--gd-sh", S.speedHeight + "px");
      r.setProperty("--gd-fs", S.textSize + "px");
      r.opacity = String(S.barOpacity / 100);
      if (fixedOffset) r.top = "calc(50% + " + S.barOffset + "px)";
      this.time.classList.toggle("gd-off", !S.bar);
      this.timeLabel.classList.toggle("gd-off", !S.barNumber);
      this.speed.classList.toggle("gd-off", S.speed === "off");
      this.speedBar.classList.toggle("gd-off", S.speed !== "bar");
      this.speedLabel.classList.toggle("gd-off", S.speed === "bar" && !S.barNumber);
      // Without the time bar the speed row sits on the crosshair itself.
      this.speed.style.bottom = S.bar ? "" : "0px";
      this.cache = {};
    }
    show(v) {
      if (v === this.visible) return;
      this.visible = v;
      this.root.classList.toggle("gd-hidden", !v);
    }
    _fill(el, key, f, good) {
      // f in [-1, 1]; scaleX(-x) with a left origin grows the bar to the left.
      const q = Math.round(f * 2000) / 2000;
      const c = this.cache;
      if (c[key] !== q) {
        c[key] = q;
        el.style.transform = "scaleX(" + q + ")";
      }
      if (c[key + "g"] !== good) {
        c[key + "g"] = good;
        el.classList.toggle("gd-bad", !good);
      }
    }
    _text(node, label, key, text, cls) {
      const c = this.cache;
      if (c[key] !== text) {
        c[key] = text;
        node.data = text;
      }
      if (c[key + "c"] !== cls) {
        c[key + "c"] = cls;
        label.className = "gd-label" + (cls ? " " + cls : "") + (label.classList.contains("gd-off") ? " gd-off" : "");
      }
    }
    render(delta, speedDiff) {
      if (S.bar) {
        if (delta == null) {
          this._fill(this.timeFill, "tf", 0, true);
          this._text(this.timeText, this.timeLabel, "tt", "- - -", "");
        } else {
          const f = Math.max(-1, Math.min(1, -delta / S.barRange));
          this._fill(this.timeFill, "tf", f, delta <= 0);
          const r = Math.round(delta);
          this._text(this.timeText, this.timeLabel, "tt", fmtDelta(delta), r > 0 ? "gd-badtext" : r < 0 ? "gd-good" : "");
        }
      }
      if (S.speed !== "off") {
        if (speedDiff == null) {
          this._fill(this.speedFill, "sf", 0, true);
          this._text(this.speedText, this.speedLabel, "st", "- - -", "");
        } else {
          const f = Math.max(-1, Math.min(1, speedDiff / S.speedRange));
          this._fill(this.speedFill, "sf", f, speedDiff >= 0);
          const r = Math.round(speedDiff * 10);
          this._text(this.speedText, this.speedLabel, "st", fmtSpeed(speedDiff), r > 0 ? "gd-good" : r < 0 ? "gd-badtext" : "");
        }
      }
    }
  }

  let hud = null;
  function hudWanted() {
    return S.bar || S.speed !== "off";
  }
  function ensureHud() {
    if (hud && hud.root.isConnected) return hud;
    const host = document.getElementById("ui") || document.body;
    hud = new Hud(host);
    hud.applyStyle(true);
    return hud;
  }

  // ------------------------------------------------------------- game hooks
  function tick(car, entry, multiplayer) {
    if (!car) return;
    const s = car.getCarState();
    if (M.car !== car) {
      M.car = car;
      M.lastFrames = -1;
      M.cpSpeed = null;
      M.imperial = readImperial();
    }
    M.tickAt = performance.now();
    const needMatch = S.timerMode === "live" || hudWanted();
    // Multiplayer too: the game still simulates the record ghost's replay there
    // (your PB, or the session best in competitive); it only skips its car.
    const replay = entry && entry.replay && entry.replay.replay;
    const G = needMatch && replay && replay.getFrames ? replay.getFrames() : null;
    if (G !== M.frames) resetMatch(G);
    if (s.frames < M.lastFrames || !s.hasStarted) {
      M.k = -1;
      if (!s.hasStarted) M.cpSpeed = null;
    }
    M.lastFrames = s.frames;
    M.delta = null;
    M.liveSpeed = null;
    if (G && G.length > 1) {
      scanSegments(G);
      if (null != s.finishFrames) {
        // Finished: the exact final difference, same as the vanilla timer.
        M.delta = s.finishFrames - entry.settings.time.numberOfFrames;
        M.liveSpeed = entry.finishSpeedKmh != null ? Math.abs(s.speedKmh) - Math.abs(entry.finishSpeedKmh) : null;
      } else if (!s.hasStarted) {
        M.delta = 0;
        M.liveSpeed = 0;
      } else if (!match(G, s, entry)) {
        M.delta = null;
        M.liveSpeed = null;
      }
    }
    if (!hudWanted() || !G) {
      if (hud) hud.show(false);
      return;
    }
    const h = ensureHud();
    h.show(true);
    h.render(M.delta, S.speedMode === "checkpoint" ? M.cpSpeed : M.liveSpeed);
  }

  function onCheckpoint(index, playerSpeed, entry) {
    const cp = entry && entry.checkpoints && entry.checkpoints[index];
    M.cpSpeed = cp ? Math.abs(playerSpeed) - Math.abs(cp.speedKmh) : null;
  }
  function onFinish(playerSpeed, entry) {
    if (entry && entry.finishSpeedKmh != null) M.cpSpeed = Math.abs(playerSpeed) - Math.abs(entry.finishSpeedKmh);
  }

  // Replaces the timer's "Difference" text while live mode has a match.
  function timerText(car) {
    if (S.timerMode !== "live" || car !== M.car || M.delta == null) return null;
    if (performance.now() - M.tickAt > 250) return null;
    const r = Math.round(M.delta);
    return { text: fmtDelta(M.delta), sign: r > 0 ? 1 : r < 0 ? -1 : 0 };
  }

  function detach() {
    M.car = null;
    resetMatch(null);
    if (hud) hud.show(false);
  }

  // --------------------------------------------------------------- settings
  function el(tag, text, cls) {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  }
  let previewHud = null, placementHud = null;
  function changed() {
    save();
    if (hud) hud.applyStyle(true);
    if (previewHud) previewHud.applyStyle(true);
    if (placementHud) {
      placementHud.applyStyle(true);
      placementHud.render(S.barRange * .5, S.speedRange * .5);
    }
    previewFit && previewFit();
  }
  function choiceRow(container, label, key, options) {
    const row = el("div", null, "setting"),
      wrap = el("div", null, "button-wrapper");
    row.append(el("p", label), wrap);
    const buttons = [];
    for (const [title, value] of options) {
      const b = el("button", title, S[key] === value ? "button selected" : "button");
      b.type = "button";
      b.addEventListener("click", () => {
        for (const o of buttons) o.className = "button";
        b.className = "button selected";
        S[key] = value;
        changed();
      });
      buttons.push(b);
      wrap.append(b);
    }
    container.append(row);
    return row;
  }
  function rangeRow(container, label, key, min, max, step, suffix) {
    const row = el("div", null, "setting"),
      wrap = el("div", null, "button-wrapper gd-setting-range"),
      slider = el("input"),
      num = el("input"),
      unit = el("span", suffix);
    slider.type = "range";
    num.type = "number";
    for (const i of [slider, num]) {
      i.setAttribute("aria-label", label);
      i.min = String(min);
      i.max = String(max);
      i.step = String(step);
      i.value = String(S[key]);
    }
    const commit = (v) => {
      v = Number(v);
      if (!Number.isFinite(v)) v = DEFAULTS[key];
      v = Math.max(min, Math.min(max, Math.round(v / step) * step));
      S[key] = v;
      slider.value = num.value = String(v);
      changed();
    };
    slider.addEventListener("input", () => commit(slider.value));
    num.addEventListener("change", () => commit(num.value));
    num.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        commit(num.value);
        num.blur();
      }
    });
    wrap.append(slider, num, unit);
    row.append(el("p", label), wrap);
    container.append(row);
  }

  let previewFit = null;
  function previewRow(container) {
    const box = el("div", null, "gd-preview");
    box.append(el("div", "Preview (example values)", "gd-caption"));
    container.append(box);
    previewHud = new Hud(box);
    previewHud.applyStyle(true);
    const fit = () => {
      if (!box.isConnected) return;
      const scale = Math.min(1, box.clientWidth / window.innerWidth, box.clientHeight / window.innerHeight);
      previewHud.root.style.transform = "scale(" + scale + ")";
      previewHud.root.style.top = "calc(50% + " + (S.barOffset * scale) + "px)";
    };
    previewFit = fit;
    const observer = new ResizeObserver(fit);
    observer.observe(box);
    window.addEventListener("resize", fit);
    fit();
    const start = performance.now();
    const loop = (now) => {
      if (!box.isConnected) {
        observer.disconnect();
        window.removeEventListener("resize", fit);
        if (previewFit === fit) previewFit = null;
        if (previewHud && previewHud.root.parentNode === box) previewHud = null;
        return;
      }
      const t = (now - start) / 1000;
      const delta = Math.sin(t * 0.9) * S.barRange * 1.15;
      // Checkpoint mode holds each value, like it does in a run.
      const st = S.speedMode === "checkpoint" ? Math.floor(t / 1.6) * 1.6 : t;
      const speed = Math.sin(st * 0.75 + 1) * S.speedRange * 1.1;
      previewHud.render(delta, speed);
      requestAnimationFrame(loop);
    };
    requestAnimationFrame(loop);
  }

  // The full-screen placement preview puts the delta HUD over the player's own car on the
  // Summer 1 start line, so its size and position read the way they will in a real race. The
  // scene (its own tiny WebGL view from the car kit) is built once and reused; its sky clears
  // transparent, so the dialog's own sky-to-ground gradient shows through above the horizon.
  let startScene = null;
  function startLineScene() {
    if (startScene !== null) return startScene || null;
    const kit = window.__misoCarKit;
    if (!kit || !kit.THREE || !kit.VisualCar || !kit.RenderManager || !kit.SunDirection) return startScene = null;
    try {
      const { THREE, VisualCar, RenderManager, SunDirection } = kit;
      const canvas = el("canvas", null, "gd-placement-scene");
      const rm = new RenderManager(canvas, null, false);
      const scene = rm.scene;
      const srgb = (hex) => { const c = new THREE.Color(hex); return c.convertSRGBToLinear ? c.convertSRGBToLinear() : c; };
      const plane = (w, h, color, y) => {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshStandardMaterial({ color: srgb(color), roughness: 1, metalness: 0 }));
        m.rotation.x = -Math.PI / 2; m.position.y = y; m.receiveShadow = true; return m;
      };
      scene.add(plane(400, 400, 0x4f8a3c, 0));            // grass
      const road = plane(8, 120, 0x7d8184, 0.02); road.position.z = 40; scene.add(road);
      scene.add(plane(8, 1.2, 0xffffff, 0.04));           // start line
      const car = new VisualCar(null, { position: new THREE.Vector3(), quaternion: new THREE.Quaternion() }, null, null, rm, null, null, null, null, null, null);
      car.update(0);
      const cam = new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 5000);
      cam.position.set(0, 3.4, -8.5); cam.lookAt(0, 2.2, 22);
      scene.add(cam); rm.setCamera(cam);
      const sun = new SunDirection();
      startScene = {
        canvas,
        refresh() {
          try {
            const slot = JSON.parse(localStorage.getItem("polytrack_v5_prod_user_slot") ?? "0");
            const user = JSON.parse(localStorage.getItem("polytrack_v5_prod_user_" + slot) || "null");
            const cls = window.__clipCarStyleClass;
            if (user && cls) { const style = cls.deserializeSafe(user.carStyle); if (style) car.setCarStyle(style); }
          } catch (e) {}
          car.update(0);
          const a = (window.innerWidth || 16) / (window.innerHeight || 9);
          if (a && Math.abs(cam.aspect - a) > 1e-3) { cam.aspect = a; cam.updateProjectionMatrix(); }
          rm.update(sun);
        },
      };
      return startScene;
    } catch (e) { return startScene = null; }
  }

  function openPlacementPreview(trigger, rows) {
    const dialog = el("dialog", null, "gd-placement");
    dialog.setAttribute("aria-label", "Ghost Delta placement preview");
    const controls = el("div", null, "gd-placement-controls");
    const toolbar = el("div", null, "gd-placement-toolbar");
    const toggle = el("button", "Hide controls", "button");
    const close = el("button", "Done", "button");
    toggle.type = close.type = "button";
    toggle.setAttribute("aria-expanded", "true");
    toggle.addEventListener("click", () => {
      controls.hidden = !controls.hidden;
      toggle.setAttribute("aria-expanded", String(!controls.hidden));
      toggle.textContent = controls.hidden ? "Show controls" : "Hide controls";
    });
    controls.append(...rows);
    toolbar.append(toggle, close);
    const scene = startLineScene();
    if (scene) dialog.append(scene.canvas);
    dialog.append(el("div", "+", "gd-placement-guide"), controls, toolbar);
    document.body.append(dialog);
    placementHud = new Hud(dialog);
    placementHud.applyStyle(true);
    placementHud.render(S.barRange * .5, S.speedRange * .5);
    const onResize = scene ? () => scene.refresh() : null;
    close.addEventListener("click", () => dialog.close());
    for (const type of ["keydown", "keyup"]) dialog.addEventListener(type, (event) => event.stopPropagation());
    dialog.addEventListener("close", () => {
      if (scene) { if (onResize) window.removeEventListener("resize", onResize); scene.canvas.remove(); }
      trigger.after(...rows);
      placementHud = null;
      dialog.remove();
      trigger.focus();
    }, { once: true });
    dialog.showModal();
    if (scene) {
      // The render manager sizes its buffer to the canvas asynchronously; refresh a few times
      // as the modal lays out so the first visible frame is already at the right resolution.
      scene.refresh();
      requestAnimationFrame(() => scene.refresh());
      setTimeout(() => scene.refresh(), 60);
      window.addEventListener("resize", onResize);
    }
  }

  function installSettings(container) {
    if (!container) return;
    injectCss();
    container.append(el("h2", "Ghost Delta"));
    previewRow(container);
    const fullPreview = el("button", "Full-screen placement preview", "button");
    fullPreview.type = "button";
    container.append(fullPreview);
    const controls = document.createDocumentFragment();
    installPreviewControls(controls);
    const rows = [...controls.children];
    container.append(controls);
    fullPreview.addEventListener("click", () => openPlacementPreview(fullPreview, rows));
  }

  function installPreviewControls(container) {
    choiceRow(container, "Timer difference", "timerMode", [
      ["Until ghost finishes", "finish"],
      ["Live vs ghost", "live"],
    ]);
    choiceRow(container, "Live delta format", "timerFormat", [
      ["+123 ms", "ms"],
      ["+0.123", "seconds"],
      ["+00:00.123", "time"],
    ]);
    choiceRow(container, "Delta bar crosshair", "bar", [
      ["Off", false],
      ["On", true],
    ]);
    choiceRow(container, "Numbers on bars", "barNumber", [
      ["Off", false],
      ["On", true],
    ]);
    rangeRow(container, "Bar opacity", "barOpacity", 5, 100, 1, "%");
    rangeRow(container, "Bar width", "barWidth", 80, 1600, 10, "px");
    rangeRow(container, "Bar thickness", "barHeight", 2, 40, 1, "px");
    rangeRow(container, "Text size", "textSize", 10, 60, 1, "px");
    rangeRow(container, "Full bar at", "barRange", 50, 5000, 10, "ms");
    rangeRow(container, "Height from centre", "barOffset", -500, 500, 5, "px");
    choiceRow(container, "Speed difference", "speed", [
      ["Off", "off"],
      ["Number", "number"],
      ["Bar", "bar"],
    ]);
    choiceRow(container, "Speed difference updates", "speedMode", [
      ["Live", "live"],
      ["At checkpoints", "checkpoint"],
    ]);
    rangeRow(container, "Speed full bar at", "speedRange", 5, 300, 1, "km/h");
    rangeRow(container, "Speed bar thickness", "speedHeight", 2, 40, 1, "px");
  }

  // ------------------------------------------------------------ ghost offsets and speeds
  // Ghost cars in a live race can be shifted in time and sped up or slowed down.
  //  - Offset, positive: the ghost starts that much later (beat it by that much to stay ahead).
  //    Negative: it gets a head start (it waits on the start line until your run starts).
  //  - Speed: 110% plays the ghost's run 10% faster than it was driven, 90% slower.
  // A ghost is shown at (your time - offset) x speed of its own run. Only the ghost cars change;
  // split times and the ghost delta still compare against the real runs.
  //  - Settings > "Ghost offset" / "Ghost speed": every ghost.
  //  - "Ghost offsets" panel in a race (while paused, or with K): each ghost on its own. A
  //    ghost's own offset is added to the one for all ghosts, its own speed multiplies it.
  //    Saved per ghost: your PB as "you", a leaderboard run by name and time.
  const OFFSET_KEY = "misotweaks-ghost-offset", EACH_KEY = "misotweaks-ghost-offsets";
  const SPEED_KEY = "misotweaks-ghost-speed", SPEEDS_KEY = "misotweaks-ghost-speeds";
  const OFFSET_MAX = 30000, SPEED_MIN = 10, SPEED_MAX = 500, EACH_MAX_SAVED = 300;
  const clampMs = (ms) => {
    ms = Math.round(Number(ms));
    return Number.isFinite(ms) ? Math.max(-OFFSET_MAX, Math.min(OFFSET_MAX, ms)) : 0;
  };
  const clampPct = (p) => {
    p = Math.round(10 * Number(p)) / 10;
    return Number.isFinite(p) && p > 0 ? Math.max(SPEED_MIN, Math.min(SPEED_MAX, p)) : 100;
  };
  const loadNum = (key, clamp, dflt) => {
    try {
      const v = localStorage.getItem(key);
      return v === null ? dflt : clamp(v);
    } catch (e) {
      return dflt;
    }
  };
  // Per-ghost values: {key: value}, default values are not stored, newest last.
  function perGhost(key, clamp, dflt) {
    let map = {};
    try {
      const v = JSON.parse(localStorage.getItem(key) || "{}");
      if (v && typeof v === "object") for (const k in v) clamp(v[k]) !== dflt && (map[k] = clamp(v[k]));
    } catch (e) {}
    return {
      get: (k) => (k in map ? map[k] : dflt),
      set(k, v) {
        if (!k) return;
        v = clamp(v);
        delete map[k];
        if (v !== dflt) map[k] = v;
        const keys = Object.keys(map);
        for (let i = 0; i < keys.length - EACH_MAX_SAVED; i++) delete map[keys[i]];
        try {
          Object.keys(map).length ? localStorage.setItem(key, JSON.stringify(map)) : localStorage.removeItem(key);
        } catch (e) {}
      },
      all: () => Object.assign({}, map),
    };
  }
  let offsetMs = loadNum(OFFSET_KEY, clampMs, 0), speedPct = loadNum(SPEED_KEY, clampPct, 100);
  const offsets = perGhost(EACH_KEY, clampMs, 0), speeds = perGhost(SPEEDS_KEY, clampPct, 100);
  const saveNum = (key, v, dflt) => {
    try {
      v !== dflt ? localStorage.setItem(key, String(v)) : localStorage.removeItem(key);
    } catch (e) {}
  };
  function setOffset(ms) {
    offsetMs = clampMs(ms);
    saveNum(OFFSET_KEY, offsetMs, 0);
    refreshPanel();
  }
  function setSpeed(p) {
    speedPct = clampPct(p);
    saveNum(SPEED_KEY, speedPct, 100);
    refreshPanel();
  }
  // Which ghost this is, from the race's ghost settings ({nickname, time, isSelf, ...}).
  function ghostKey(g) {
    if (!g) return "";
    if (g.isSelf) return "you";
    const f = g.time && Number.isFinite(g.time.numberOfFrames) ? g.time.numberOfFrames : "";
    return "lb|" + (g.nickname || "") + "|" + f;
  }
  const ghostOwn = (g) => offsets.get(ghostKey(g));
  const setGhostOwn = (g, ms) => offsets.set(ghostKey(g), ms);
  const ghostSpeed = (g) => speeds.get(ghostKey(g));
  const setGhostSpeed = (g, p) => speeds.set(ghostKey(g), p);
  // The frame a ghost should be shown at, for the player's car state. entry is the race's ghost
  // entry: while its run is still being simulated, the ghost is held at the last frame ready
  // (a sped-up ghost could otherwise run past it and be taken as finished).
  function ghostTarget(player, ghost, entry) {
    const f = player.getTime().numberOfFrames;
    if (!player.hasStarted()) return f;
    let t = f - offsetMs - (ghost ? ghostOwn(ghost) : 0);
    const sp = speedPct * (ghost ? ghostSpeed(ghost) : 100);
    if (t > 0 && sp !== 1e4) t = Math.floor(t * sp / 1e4);
    if (entry && entry.carId != null && Number.isFinite(entry.loadedFrames) && t > entry.loadedFrames) t = entry.loadedFrames;
    return t;
  }
  const fmtSec = (ms) => (ms > 0 ? "+" : "") + (ms / 1000).toFixed(3);
  const fmtPct = (p) => (Math.round(10 * p) / 10) + "%";
  const num = (v) => Number(String(v).trim().replace(",", ".").replace("%", ""));
  // − [box] unit + (Reset), for any value. Returns {wrap, show}.
  function numControls(o) {
    const wrap = el("div", null, "button-wrapper gd-setting-range"),
      box = el("input"),
      unit = el("span", o.unit),
      minus = el("button", o.minusText, "button"),
      plus = el("button", o.plusText, "button");
    // A text box like the game's FOV boxes (the settings screen styles text inputs).
    box.type = "text";
    box.inputMode = "decimal";
    box.className = "gd-offset-box";
    box.style.cssText = "width:96px;font-size:22px;text-align:center;pointer-events:auto;";
    unit.style.fontSize = "22px";
    box.title = o.title;
    const show = () => (box.value = o.fmt(o.get()));
    const commit = (v) => {
      Number.isFinite(v) && o.set(v);
      show();
    };
    box.addEventListener("change", () => commit(o.parse(box.value)));
    box.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Enter") {
        commit(o.parse(box.value));
        box.blur();
      }
    });
    box.addEventListener("keyup", (e) => e.stopPropagation());
    for (const b of [minus, plus]) b.type = "button";
    minus.addEventListener("click", () => commit(o.get() - o.step));
    plus.addEventListener("click", () => commit(o.get() + o.step));
    show();
    wrap.append(minus, box, unit, plus);
    if (!o.noReset) {
      const reset = el("button", "Reset", "button");
      reset.type = "button";
      reset.addEventListener("click", () => commit(o.dflt));
      wrap.append(reset);
    }
    if (o.small) wrap.classList.add("gd-offset-small");
    return { wrap, show };
  }
  const offsetOpts = (get, set, extra) => Object.assign({
    get, set, step: 100, dflt: 0, unit: "s", minusText: "-0.1", plusText: "+0.1", fmt: fmtSec,
    parse: (v) => num(v) * 1000,
    title: "Seconds. Positive: the ghost starts later. Negative: it gets a head start.",
  }, extra);
  const speedOpts = (get, set, extra) => Object.assign({
    get, set, step: 5, dflt: 100, unit: "%", minusText: "-5", plusText: "+5", fmt: fmtPct, parse: num,
    title: "Speed of the ghost's run, " + SPEED_MIN + "% to " + SPEED_MAX + "%. 110%: 10% faster than it was driven.",
  }, extra);
  function offsetRow(container) {
    injectCss();
    const row = el("div", null, "setting");
    row.append(el("p", "Ghost offset"), numControls(offsetOpts(() => offsetMs, setOffset)).wrap);
    const row2 = el("div", null, "setting");
    row2.append(el("p", "Ghost speed"), numControls(speedOpts(() => speedPct, setSpeed)).wrap);
    container.append(row, row2);
    panelKeyRow(container);
  }

  // The panel. The race calls pauseMenu(open, ghostEntries) every frame; the panel is only
  // rebuilt when it opens or the ghosts change.
  let panel = null, panelFor = null, panelOpen = false, panelShows = [];
  function refreshPanel() {
    for (const s of panelShows) s();
  }
  function buildPanel(ghosts) {
    injectCss();
    if (!panel) {
      panel = el("div", null, "gd-offsets-ui");
      // Clicks and keys in the panel must not reach the pause menu or the game.
      for (const t of ["keydown", "keyup", "pointerdown", "mousedown", "click", "wheel"]) panel.addEventListener(t, (e) => e.stopPropagation());
    }
    panel.textContent = "";
    panelShows = [];
    panel.append(el("h2", "Ghost offsets and speeds"));
    const rows = el("div", null, "rows");
    const head = el("div", null, "row head");
    head.append(el("span", "", "label"), el("span", "Offset"), el("span", "Speed"), el("span", ""));
    rows.append(head);
    const add = (label, title, oGet, oSet, sGet, sSet) => {
      const r = el("div", null, "row");
      const name = el("span", label, "label");
      name.title = title;
      const a = numControls(offsetOpts(oGet, oSet, { small: !0, noReset: !0 })),
        b = numControls(speedOpts(sGet, sSet, { small: !0, noReset: !0 })),
        reset = el("button", "Reset", "button");
      reset.type = "button";
      reset.addEventListener("click", () => {
        oSet(0), sSet(100), a.show(), b.show();
      });
      panelShows.push(a.show, b.show);
      r.append(name, a.wrap, b.wrap, reset);
      rows.append(r);
    };
    add("All ghosts", "Also in Settings > Ghost offset / Ghost speed", () => offsetMs, setOffset, () => speedPct, setSpeed);
    const seen = new Set;
    for (const g of ghosts) {
      const k = ghostKey(g);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      const t = g.time && Number.isFinite(g.time.numberOfFrames) ? (g.time.numberOfFrames / 1000).toFixed(3) + " s" : "";
      const label = (g.isSelf ? "You" : g.nickname || "Ghost") + (t ? " (" + t + ")" : "");
      add(label, label, () => ghostOwn(g), (ms) => setGhostOwn(g, ms), () => ghostSpeed(g), (p) => setGhostSpeed(g, p));
    }
    panel.append(rows, el("div", "A ghost's offset is added to \"All ghosts\", its speed is multiplied by it. Works at once." + (panelKey ? " " + keyName(panelKey) + " shows or hides this panel." : ""), "hint"));
  }
  // The panel also opens with a key (default K) at any time in a race, e.g. before the start.
  const PANEL_KEY_KEY = "misotweaks-ghost-offsets-key";
  let panelKey = "KeyK", panelForced = false, lastRaceCall = -1e9, capturingKey = false;
  try {
    const v = localStorage.getItem(PANEL_KEY_KEY);
    v !== null && (panelKey = v || null);
  } catch (e) {}
  window.addEventListener("keydown", (e) => {
    if (!panelKey || e.code !== panelKey || e.repeat || capturingKey || window.__misoClipKeyBindCapturing) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const a = document.activeElement;
    if (a && (a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable)) return;
    if (performance.now() - lastRaceCall > 500) return; // not in a race
    panelForced = !panelForced;
  });
  const keyName = (c) => (!c ? "None" : c.startsWith("Key") ? c.slice(3) : c.startsWith("Digit") ? c.slice(5) : c.replace(/([a-z])([A-Z])/g, "$1 $2"));
  function panelKeyRow(container) {
    const row = el("div", null, "setting key-binding"),
      wrap = el("div", null, "button-wrapper"),
      kb = el("button", keyName(panelKey), "button");
    kb.type = "button";
    kb.title = "Click, then press a key. Escape: no key.";
    kb.addEventListener("click", () => {
      kb.textContent = "Press any key...";
      capturingKey = true;
      window.__misoClipKeyBindCapturing = true;
      const cap = (e) => {
        window.removeEventListener("keydown", cap, true);
        capturingKey = false;
        window.__misoClipKeyBindCapturing = false;
        e.preventDefault();
        e.stopImmediatePropagation();
        panelKey = e.code === "Escape" ? null : e.code;
        try {
          localStorage.setItem(PANEL_KEY_KEY, panelKey || "");
        } catch (e2) {}
        kb.textContent = keyName(panelKey);
      };
      window.addEventListener("keydown", cap, true);
    });
    wrap.append(kb);
    row.append(el("p", "Ghost offsets panel key"), wrap);
    container.append(row);
  }
  function pauseMenu(open, entries) {
    if (entries === undefined) panelForced = false; // left the race
    else lastRaceCall = performance.now();
    open = (!!open || panelForced) && !!entries && entries.length > 0;
    if (open) {
      const ghosts = entries.map((e) => e && e.settings).filter(Boolean);
      const sig = ghosts.map(ghostKey).join("\n");
      if (!panelOpen || sig !== panelFor) {
        buildPanel(ghosts);
        panelFor = sig;
      }
      if (!panel.isConnected) {
        const ui = document.getElementById("ui");
        if (!ui) return;
        ui.appendChild(panel);
      }
      if (!panelOpen) refreshPanel(), requestAnimationFrame(() => panel && panel.classList.add("visible"));
    } else if (panelOpen && panel) {
      panel.classList.remove("visible");
      const a = document.activeElement;
      a && panel.contains(a) && a.blur();
    }
    panelOpen = open;
  }

  window.__misoGhostOffset = {
    target: ghostTarget,
    installSettings: offsetRow,
    pauseMenu,
    get ms() {
      return offsetMs;
    },
    set: setOffset,
    get speed() {
      return speedPct;
    },
    setSpeed,
    ghostMs: ghostOwn,
    setGhost: setGhostOwn,
    ghostSpeed,
    setGhostSpeed,
    get saved() {
      return { offsets: offsets.all(), speeds: speeds.all() };
    },
  };

  window.GhostDelta = {
    tick,
    timerText,
    onCheckpoint,
    onFinish,
    detach,
    installSettings,
    get settings() {
      return S;
    },
    // For tests: the matcher's last result.
    get state() {
      return { delta: M.delta, liveSpeed: M.liveSpeed, cpSpeed: M.cpSpeed, k: M.k };
    },
  };
})();
