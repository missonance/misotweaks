/* MisoTweaks credits: a "Credits" button in the main menu's bottom bar that opens a panel. */
(() => {
    "use strict";
    const CREDITS = [
        { title: "Original game", people: [ { name: "Kodub", role: "Creator of PolyTrack", url: "https://www.kodub.com" } ] },
        { title: "Modpack", people: [ { name: "Miso", role: "Creator of MisoTweaks", url: "https://github.com/missonance/misotweaks" } ] },
        { title: "This update", people: [ { name: "Hiksi" } ] },
        { title: "Helped make it", people: [ { name: "lizerdliker" }, { name: "Tundra" } ] },
    ];
    const css = `
#mt-credits { position: fixed; inset: 0; z-index: 9999; display: none; align-items: center; justify-content: center;
  background: rgba(0, 0, 0, 0.75); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); pointer-events: auto; }
#mt-credits.open { display: flex; }
#mt-credits .panel { width: min(520px, 92vw); max-height: min(640px, 86vh); display: flex; flex-direction: column; overflow: hidden;
  background: var(--surface-color, #192042); clip-path: polygon(0 0, 100% 0, calc(100% - 12px) 100%, 0 100%); }
#mt-credits .head { display: flex; align-items: center; justify-content: space-between; padding: 16px 24px 14px;
  background: var(--surface-secondary-color, #212b58); border-bottom: 1px solid rgba(255, 255, 255, 0.08); }
#mt-credits .head span { font-size: 32px; color: var(--text-color, #fff); }
#mt-credits .head button { all: unset; cursor: pointer; width: 32px; height: 32px; text-align: center; font-size: 20px;
  line-height: 32px; color: var(--text-color, #fff); opacity: 0.6; }
#mt-credits .head button:hover { opacity: 1; }
#mt-credits .body { overflow-y: auto; padding: 8px 24px 28px; background: var(--surface-secondary-color, #212b58); }
#mt-credits h3 { margin: 18px 0 8px; font-size: 16px; font-weight: normal; letter-spacing: 0.5px; text-transform: uppercase;
  color: var(--text-color, #fff); opacity: 0.5; }
#mt-credits .who { display: flex; align-items: baseline; gap: 12px; padding: 6px 0; font-size: 24px; color: var(--text-color, #fff); }
#mt-credits .who a { color: inherit; text-decoration: none; }
#mt-credits .who a:hover { text-decoration: underline; }
#mt-credits .who small { font-size: 17px; opacity: 0.6; }
`;
    let overlay = null;
    function build() {
        const style = document.createElement("style");
        style.textContent = css;
        document.head.appendChild(style);
        overlay = document.createElement("div");
        overlay.id = "mt-credits";
        const panel = document.createElement("div");
        panel.className = "panel";
        const head = document.createElement("div");
        head.className = "head";
        const title = document.createElement("span");
        title.textContent = "Credits";
        const close = document.createElement("button");
        close.textContent = "✕";
        close.title = "Close";
        close.addEventListener("click", hide);
        head.append(title, close);
        const body = document.createElement("div");
        body.className = "body";
        for (const group of CREDITS) {
            const h = document.createElement("h3");
            h.textContent = group.title;
            body.appendChild(h);
            for (const p of group.people) {
                const row = document.createElement("div");
                row.className = "who";
                let name;
                if (p.url) {
                    name = document.createElement("a");
                    name.href = p.url;
                    name.target = "_blank";
                    name.rel = "noopener noreferrer";
                } else name = document.createElement("span");
                name.textContent = p.name;
                // Painted like everywhere else when the name has a name paint.
                window.__misoLooks && window.__misoLooks.paint(name, { nickname: p.name, multiplayer: !0 });
                row.appendChild(name);
                if (p.role) {
                    const role = document.createElement("small");
                    role.textContent = p.role;
                    row.appendChild(role);
                }
                body.appendChild(row);
            }
        }
        panel.append(head, body);
        overlay.appendChild(panel);
        overlay.addEventListener("click", e => {
            e.target === overlay && hide();
        });
        // Keys must not reach the game while the panel is open; Escape closes it.
        window.addEventListener("keydown", e => {
            if (!overlay.classList.contains("open")) return;
            e.stopImmediatePropagation();
            if (e.code === "Escape") e.preventDefault(), hide();
        }, !0);
        document.body.appendChild(overlay);
    }
    function show() {
        overlay || build();
        overlay.classList.add("open");
    }
    function hide() {
        overlay && overlay.classList.remove("open");
    }
    // Called by the main menu when it builds its bottom bar.
    function addButton(bar, list, click) {
        const b = document.createElement("button");
        b.className = "button right";
        b.innerHTML = '<img className="button-icon" src="images/helmet.svg">';
        b.appendChild(document.createTextNode(" Credits"));
        b.addEventListener("click", () => {
            click && click();
            show();
        });
        bar.appendChild(b);
        list && list.push(b);
        return b;
    }
    window.__misoCredits = { addButton, show, hide };
})();
