// Every page the dashboard serves, as server-rendered HTML in AI Academy's look: the same indigo palette (oklch),
// the hub's own sailboat logo (brand.ts), a sidebar with sections, rounded cards with icon tiles, and light and dark themes.
// Values go through html``, which escapes them. The only scripts are /theme.js (sets the theme before the page
// paints) and /app.js (copy buttons, confirm prompts, theme toggle); both are same-origin, so the CSP stays strict.

import type { ApiKey, AppRow, Activity, Group, Route, Usage, User } from "./db.ts";
import type { Job, JobCall, JobStatus } from "./jobs.ts";
import type { Health } from "./health.ts";
import { NEBIUS_CREDIT_USD, WORKERS_AI_DAILY_NEURONS } from "./health.ts";
import type { LimitRow } from "./limits.ts";
import type { ProviderSummary } from "./providers.ts";
import { nameOf, type Room } from "./router.ts";
import { LOGO_SVG } from "./brand.ts";
import { formatNumber as n, html, Safe } from "./util.ts";

export const CSS = `
:root{--bg:oklch(0.99 0 0);--fg:oklch(0.17 0.01 270);--card:oklch(1 0 0);--muted:oklch(0.96 0.005 270);--muted-fg:oklch(0.45 0.02 270);
--primary:oklch(0.47 0.2 275);--primary-fg:oklch(0.99 0 0);--secondary:oklch(0.95 0.01 270);--accent:oklch(0.95 0.02 275);--accent-fg:oklch(0.2 0.05 275);
--danger:oklch(0.55 0.22 27);--border:oklch(0.9 0.01 270);--input:oklch(0.86 0.01 270);--ring:oklch(0.55 0.2 275);--ok:oklch(0.6 0.15 155);--warn:oklch(0.75 0.15 75);
--code-bg:oklch(0.2 0.02 270);--code-fg:oklch(0.93 0.01 270);color-scheme:light}
:root.dark{--bg:oklch(0.15 0.01 270);--fg:oklch(0.96 0.005 270);--card:oklch(0.19 0.012 270);--muted:oklch(0.23 0.012 270);--muted-fg:oklch(0.72 0.02 270);
--primary:oklch(0.72 0.16 275);--primary-fg:oklch(0.15 0.02 275);--secondary:oklch(0.26 0.012 270);--accent:oklch(0.27 0.03 275);--accent-fg:oklch(0.96 0.01 275);
--danger:oklch(0.65 0.2 25);--border:oklch(0.3 0.012 270);--input:oklch(0.34 0.012 270);--ring:oklch(0.72 0.16 275);--ok:oklch(0.72 0.16 155);--warn:oklch(0.8 0.14 80);color-scheme:dark}
@media (prefers-color-scheme:dark){:root:not(.light){--bg:oklch(0.15 0.01 270);--fg:oklch(0.96 0.005 270);--card:oklch(0.19 0.012 270);--muted:oklch(0.23 0.012 270);--muted-fg:oklch(0.72 0.02 270);
--primary:oklch(0.72 0.16 275);--primary-fg:oklch(0.15 0.02 275);--secondary:oklch(0.26 0.012 270);--accent:oklch(0.27 0.03 275);--accent-fg:oklch(0.96 0.01 275);
--danger:oklch(0.65 0.2 25);--border:oklch(0.3 0.012 270);--input:oklch(0.34 0.012 270);--ring:oklch(0.72 0.16 275);--ok:oklch(0.72 0.16 155);--warn:oklch(0.8 0.14 80);color-scheme:dark}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;font:14px/1.55 Geist,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--fg);background:var(--bg);-webkit-font-smoothing:antialiased}
a{color:var(--primary);text-decoration:none}a:hover{text-decoration:underline}
code,pre,.mono{font-family:"Geist Mono",ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12.5px}
:not(pre)>code{background:var(--muted);border-radius:.3rem;padding:.08rem .35rem}
svg.i{width:16px;height:16px;flex:none;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.shell{display:flex;min-height:100vh}
aside.side{position:sticky;top:0;height:100vh;width:256px;flex:none;display:flex;flex-direction:column;gap:1.4rem;padding:1rem;border-right:1px solid var(--border);background:color-mix(in oklch,var(--muted) 25%,transparent)}
.logo{display:inline-flex;align-items:center;gap:.5rem;font-weight:600;letter-spacing:-.01em;color:var(--fg);font-size:15px}.logo:hover{text-decoration:none}
.logo .tile{display:block;width:30px;height:30px;flex:none;transition:transform .2s}.logo .tile svg{display:block;width:100%;height:100%}
.logo:hover .tile{transform:rotate(-4deg)}.logo b{font-weight:700}.logo i{font-style:normal;font-weight:500;color:var(--muted-fg)}
.logo.lg{font-size:20px;gap:.7rem}.logo.lg .tile{width:44px;height:44px}
.side-top{display:flex;align-items:center;justify-content:space-between;padding:0 .25rem}
nav.nav{display:flex;flex-direction:column;gap:1.1rem;flex:1;overflow-y:auto}
nav.nav p{margin:0;padding:0 .75rem .25rem;font-size:11px;font-weight:600;text-transform:uppercase;letter-spacing:.06em;color:color-mix(in oklch,var(--muted-fg) 80%,transparent)}
nav.nav a{display:flex;align-items:center;gap:.6rem;padding:.5rem .75rem;border-radius:8px;color:var(--muted-fg);font-size:14px}
nav.nav a:hover{background:var(--accent);color:var(--accent-fg);text-decoration:none}
nav.nav a.on{background:color-mix(in oklch,var(--primary) 10%,transparent);color:var(--primary);font-weight:500}
.me{display:flex;flex-direction:column;gap:.6rem;border:1px solid var(--border);border-radius:12px;padding:.75rem;background:color-mix(in oklch,var(--muted) 30%,transparent)}
.me .who{display:flex;align-items:center;gap:.6rem;min-width:0}.me .who>span:last-child{min-width:0}
.avatar{display:grid;place-items:center;width:36px;height:36px;flex:none;border-radius:50%;font-size:12px;font-weight:600;color:#fff;background:linear-gradient(135deg,#6366f1,#d946ef)}
.trunc{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.topbar{display:none}
main{min-width:0;flex:1;padding:2.5rem}
.wrap{max-width:72rem;margin:0 auto;display:flex;flex-direction:column;gap:1.75rem}
.head h1{margin:0;font-size:28px;font-weight:600;letter-spacing:-.02em;line-height:1.2}.head p{margin:.3rem 0 0;color:var(--muted-fg);max-width:46rem}
h2{margin:0 0 .75rem;font-size:17px;font-weight:600;letter-spacing:-.01em}
.muted{color:var(--muted-fg)}.small{font-size:12.5px}.nowrap{white-space:nowrap}
.card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:1.25rem;box-shadow:0 1px 2px rgb(0 0 0/.04)}
.card.flush{padding:0;overflow:hidden}
.stack>*+*{margin-top:.75rem}
.grid{display:grid;gap:1rem;grid-template-columns:repeat(auto-fit,minmax(220px,1fr))}
.grid2{display:grid;gap:1rem;grid-template-columns:repeat(auto-fit,minmax(320px,1fr))}
.stat{display:flex;align-items:center;gap:1rem}
.icotile{display:grid;place-items:center;width:40px;height:40px;flex:none;border-radius:10px;background:color-mix(in oklch,var(--primary) 10%,transparent);color:var(--primary)}
.icotile svg.i{width:20px;height:20px}
.stat b{display:block;font-size:24px;font-weight:600;line-height:1;font-variant-numeric:tabular-nums}.stat span{display:block;margin-top:.3rem;font-size:12px;color:var(--muted-fg)}
.link-card{display:flex;gap:.9rem;align-items:flex-start;color:var(--fg);transition:border-color .15s}.link-card:hover{border-color:var(--primary);text-decoration:none}
.link-card b{display:block;font-weight:600}.link-card span span{display:block;color:var(--muted-fg);font-size:13px}
.meter{height:6px;border-radius:99px;background:var(--muted);overflow:hidden;margin:.4rem 0 .2rem}.meter i{display:block;height:100%;background:var(--primary);border-radius:99px}
.meter i.warn{background:var(--warn)}.meter i.bad{background:var(--danger)}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:.65rem .9rem;border-bottom:1px solid var(--border);vertical-align:top}
th{font-weight:500;font-size:12px;color:var(--muted-fg);background:color-mix(in oklch,var(--muted) 50%,transparent)}tr:last-child td{border-bottom:0}
td.r,th.r{text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}
.badge{display:inline-flex;align-items:center;border-radius:99px;padding:.05rem .5rem;font-size:11.5px;font-weight:500;background:var(--secondary);color:var(--fg);vertical-align:middle;white-space:nowrap}
.badge.p{background:color-mix(in oklch,var(--primary) 12%,transparent);color:var(--primary)}
.badge.bad{background:color-mix(in oklch,var(--danger) 15%,transparent);color:var(--danger)}
.badge.ok{background:color-mix(in oklch,var(--ok) 15%,transparent);color:var(--ok)}
.badge.warn{background:color-mix(in oklch,var(--warn) 20%,transparent);color:color-mix(in oklch,var(--warn) 60%,var(--fg))}
.pgrid{display:grid;gap:1rem;grid-template-columns:repeat(auto-fill,minmax(280px,1fr))}
.pcard{display:flex;flex-direction:column;gap:.85rem;color:var(--fg);transition:border-color .15s,transform .15s}.pcard:hover{border-color:var(--primary);text-decoration:none;transform:translateY(-1px)}
.ptop{display:flex;gap:.8rem;align-items:center}.ptop b{display:block;font-size:15px;font-weight:600}
.ptile{display:grid;place-items:center;width:44px;height:44px;flex:none;border-radius:12px;font-weight:700;font-size:15px;letter-spacing:-.02em;color:oklch(0.99 0 0);background:linear-gradient(135deg,oklch(0.62 0.17 var(--h)),oklch(0.48 0.17 calc(var(--h) + 25)))}
.ptile.lg{width:56px;height:56px;border-radius:14px;font-size:19px}
.pstate{display:inline-flex;align-items:center;gap:.4rem;font-size:12.5px;color:var(--muted-fg)}
.pnums{display:grid;grid-template-columns:repeat(3,1fr);gap:.5rem}.pnums b{display:block;font-size:17px;font-weight:600;font-variant-numeric:tabular-nums}.pnums span{font-size:11.5px;color:var(--muted-fg)}
.chips{display:flex;flex-wrap:wrap;gap:.3rem}.pstate .dot{margin:0;width:8px;height:8px}
.flash{border-radius:12px;padding:.8rem 1rem;background:color-mix(in oklch,var(--primary) 8%,transparent);border:1px solid color-mix(in oklch,var(--primary) 25%,transparent)}
.flash.bad{background:color-mix(in oklch,var(--danger) 8%,transparent);border-color:color-mix(in oklch,var(--danger) 30%,transparent)}
form.inline{display:inline}.row{display:flex;gap:.75rem;flex-wrap:wrap;align-items:flex-end}
label.f{display:flex;flex-direction:column;gap:.3rem;font-size:12.5px;font-weight:500;color:var(--muted-fg)}
label.c{display:inline-flex;align-items:center;gap:.4rem;font-size:13px;margin-right:.75rem}
input,select,textarea{font:inherit;color:var(--fg);background:var(--bg);border:1px solid var(--input);border-radius:8px;padding:.45rem .65rem;min-height:36px}
input[type=checkbox]{min-height:0;accent-color:var(--primary)}
input:focus,select:focus,textarea:focus{outline:2px solid var(--ring);outline-offset:1px}
textarea{width:100%;min-height:8rem;resize:vertical}
.btn,button{font:inherit;font-size:13.5px;font-weight:500;cursor:pointer;border-radius:8px;height:36px;padding:0 1rem;border:1px solid transparent;background:var(--primary);color:var(--primary-fg);display:inline-flex;align-items:center;justify-content:center;gap:.45rem;white-space:nowrap}
.btn:hover,button:hover{text-decoration:none;filter:brightness(1.08)}
.btn.outline,button.outline{background:var(--bg);color:var(--fg);border-color:var(--border)}.btn.outline:hover,button.outline:hover{background:var(--accent);filter:none}
.btn.ghost,button.ghost{background:transparent;color:var(--muted-fg)}.btn.ghost:hover,button.ghost:hover{background:var(--accent);color:var(--accent-fg);filter:none}
button.danger{background:transparent;color:var(--danger);border-color:var(--border)}button.danger:hover{background:color-mix(in oklch,var(--danger) 8%,transparent);filter:none}
.btn.sm,button.sm{height:30px;padding:0 .7rem;font-size:12.5px}.btn.icon,button.icon{width:36px;padding:0}
pre{white-space:pre-wrap;word-break:break-word;background:var(--code-bg);color:var(--code-fg);border:1px solid var(--border);border-radius:12px;padding:.9rem 1rem;margin:0;overflow:auto}
.codebox{position:relative}.codebox button.copy{position:absolute;top:.5rem;right:.5rem}
.answer{white-space:pre-wrap;word-break:break-word;background:var(--muted);border-radius:12px;padding:1rem;margin:0}
.secret{font-family:"Geist Mono",ui-monospace,monospace;font-size:13.5px;padding:.8rem;background:var(--muted);border:1px dashed var(--primary);border-radius:10px;word-break:break-all}
.split{display:flex;justify-content:space-between;gap:.75rem;flex-wrap:wrap;align-items:center}
details>summary{cursor:pointer;color:var(--primary);font-weight:500;font-size:13px;list-style:none;margin-top:.6rem}details>summary::-webkit-details-marker{display:none}
.check{display:flex;gap:.75rem;align-items:flex-start;padding:.7rem 0;border-bottom:1px solid var(--border)}.check:last-child{border-bottom:0}
.dot{width:10px;height:10px;border-radius:50%;margin-top:.4rem;flex:none;background:var(--muted-fg)}.dot.ok{background:var(--ok)}.dot.bad{background:var(--danger)}.dot.warn{background:var(--warn)}
.bars{display:flex;gap:4px;align-items:flex-end;height:96px;margin-top:.5rem}
.bars>div{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:flex-end;height:100%;gap:2px;min-width:0}
.bars .col{width:100%;max-width:30px;display:flex;flex-direction:column-reverse;border-radius:4px 4px 0 0;overflow:hidden;min-height:2px;background:var(--muted)}
.bars .b{display:block;background:var(--primary);opacity:.85}.bars .e{display:block;background:var(--danger)}
.bars small{font-size:10.5px;color:var(--muted-fg)}
.tabs{display:inline-flex;gap:.25rem;padding:.25rem;border-radius:10px;background:var(--muted)}.tabs a{padding:.3rem .75rem;border-radius:8px;color:var(--muted-fg);font-size:13px}
.tabs a.on{background:var(--card);color:var(--fg);box-shadow:0 1px 2px rgb(0 0 0/.06)}.tabs a:hover{text-decoration:none;color:var(--fg)}
.hero{position:relative;overflow:hidden}
.grid-bg{position:absolute;inset:0;pointer-events:none;background-image:linear-gradient(to right,color-mix(in oklch,var(--fg) 6%,transparent) 1px,transparent 1px),linear-gradient(to bottom,color-mix(in oklch,var(--fg) 6%,transparent) 1px,transparent 1px);background-size:44px 44px;-webkit-mask-image:radial-gradient(ellipse at top,black 30%,transparent 75%);mask-image:radial-gradient(ellipse at top,black 30%,transparent 75%)}
.signin{min-height:100vh;display:grid;place-items:center;padding:1.5rem}.signin .card{position:relative;max-width:420px;width:100%;padding:2rem;text-align:center}
.fade{animation:fade-up .45s cubic-bezier(.2,.7,.2,1) both}@keyframes fade-up{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}
svg.sun{display:none}:root.dark svg.sun{display:block}:root.dark svg.moon{display:none}
@media (prefers-color-scheme:dark){:root:not(.light) svg.sun{display:block}:root:not(.light) svg.moon{display:none}}
@media (max-width:860px){.shell{display:block}aside.side{display:none}
.topbar{display:flex;position:sticky;top:0;z-index:40;align-items:center;justify-content:space-between;height:56px;padding:0 1rem;border-bottom:1px solid var(--border);background:color-mix(in oklch,var(--bg) 85%,transparent);backdrop-filter:blur(12px)}
.topbar details>summary{margin:0;color:var(--fg)}
.topbar .sheet{position:absolute;left:0;right:0;top:56px;background:var(--bg);border-bottom:1px solid var(--border);padding:1rem;display:flex;flex-direction:column;gap:1rem;max-height:calc(100vh - 56px);overflow:auto}
main{padding:1.25rem 1rem 3rem}.head h1{font-size:22px}.hide-sm{display:none}}
@media (prefers-reduced-motion:reduce){*{animation:none!important;transition:none!important}}
`;

export const THEME_JS = `(function(){try{var t=localStorage.getItem("hub-theme");if(t==="dark"||t==="light")document.documentElement.classList.add(t)}catch(e){}})();`;

export const APP_JS = `
document.addEventListener("click", function (e) {
  var t = e.target.closest && e.target.closest("[data-theme-toggle]");
  if (t) {
    e.preventDefault();
    var root = document.documentElement;
    var dark = root.classList.contains("dark") || (!root.classList.contains("light") && matchMedia("(prefers-color-scheme: dark)").matches);
    root.classList.remove("dark", "light");
    root.classList.add(dark ? "light" : "dark");
    try { localStorage.setItem("hub-theme", dark ? "light" : "dark"); } catch (err) {}
    return;
  }
  var b = e.target.closest && e.target.closest("button.copy");
  if (!b) return;
  e.preventDefault();
  var el = document.getElementById(b.getAttribute("data-copy"));
  if (!el || !navigator.clipboard) return;
  navigator.clipboard.writeText(el.textContent.trim()).then(function () {
    var old = b.textContent; b.textContent = "Copied"; setTimeout(function () { b.textContent = old; }, 1500);
  });
});
document.addEventListener("submit", function (e) {
  var q = e.target.getAttribute("data-confirm");
  if (q && !window.confirm(q)) e.preventDefault();
});
`;

// ---------------------------------------------------------------- icons (Lucide shapes, ISC licence)

const ICONS: Record<string, Safe> = {
  overview: html`<rect width="7" height="9" x="3" y="3" rx="1"/><rect width="7" height="5" x="14" y="3" rx="1"/><rect width="7" height="9" x="14" y="12" rx="1"/><rect width="7" height="5" x="3" y="16" rx="1"/>`,
  playground: html`<path d="M7 8h10"/><path d="M7 12h6"/><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>`,
  apps: html`<rect width="8" height="8" x="3" y="3" rx="2"/><rect width="8" height="8" x="13" y="3" rx="2"/><rect width="8" height="8" x="3" y="13" rx="2"/><path d="M17 13v8"/><path d="M13 17h8"/>`,
  keys: html`<path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"/><path d="m21 2-9.6 9.6"/><circle cx="7.5" cy="15.5" r="5.5"/>`,
  connect: html`<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z"/>`,
  activity: html`<path d="M22 12h-2.48a2 2 0 0 0-1.93 1.46l-2.35 8.36a.25.25 0 0 1-.48 0L9.24 2.18a.25.25 0 0 0-.48 0l-2.35 8.36A2 2 0 0 1 4.49 12H2"/>`,
  users: html`<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>`,
  platforms: html`<path d="m12.83 2.18a2 2 0 0 0-1.66 0L2.6 6.08a1 1 0 0 0 0 1.83l8.58 3.91a2 2 0 0 0 1.66 0l8.58-3.9a1 1 0 0 0 0-1.83Z"/><path d="m22 17.65-9.17 4.16a2 2 0 0 1-1.66 0L2 17.65"/><path d="m22 12.65-9.17 4.16a2 2 0 0 1-1.66 0L2 12.65"/>`,
  status: html`<path d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"/><path d="m9 12 2 2 4-4"/>`,
  gauge: html`<path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/>`,
  zap: html`<path d="M4 14a1 1 0 0 1-.78-1.63l9.9-10.2a.5.5 0 0 1 .86.46l-1.92 6.02A1 1 0 0 0 13 10h7a1 1 0 0 1 .78 1.63l-9.9 10.2a.5.5 0 0 1-.86-.46l1.92-6.02A1 1 0 0 0 11 14z"/>`,
  alert: html`<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3"/><path d="M12 9v4"/><path d="M12 17h.01"/>`,
  coins: html`<circle cx="8" cy="8" r="6"/><path d="M18.09 10.37A6 6 0 1 1 10.34 18"/><path d="M7 6h1v4"/><path d="m16.71 13.88.7.71-2.82 2.82"/>`,
  sun: html`<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>`,
  moon: html`<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>`,
  menu: html`<path d="M4 12h16"/><path d="M4 18h16"/><path d="M4 6h16"/>`,
  jobs: html`<path d="m3 17 2 2 4-4"/><path d="m3 7 2 2 4-4"/><path d="M13 6h8"/><path d="M13 12h8"/><path d="M13 18h8"/>`,
  clock: html`<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>`,
  providers: html`<rect width="20" height="8" x="2" y="2" rx="2"/><rect width="20" height="8" x="2" y="14" rx="2"/><path d="M6 6h.01"/><path d="M6 18h.01"/>`,
  key: html`<path d="m15.5 7.5 2.3 2.3a1 1 0 0 0 1.4 0l2.1-2.1a1 1 0 0 0 0-1.4L19 4"/><path d="m21 2-9.6 9.6"/><circle cx="7.5" cy="15.5" r="5.5"/>`,
};

function icon(name: string, extra = ""): Safe {
  return html`<svg class="i ${extra}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] ?? ""}</svg>`;
}

// ---------------------------------------------------------------- shell

export type Flash = { text: string; bad?: boolean };

const NAV: { label: string; admin?: boolean; items: [string, string, string][] }[] = [
  {
    label: "Use",
    items: [
      ["/", "overview", "Overview"],
      ["/playground", "playground", "Playground"],
      ["/apps", "apps", "Apps"],
      ["/keys", "keys", "My keys"],
      ["/connect", "connect", "Connect"],
    ],
  },
  {
    label: "Watch",
    items: [
      ["/activity", "activity", "Activity"],
      ["/jobs", "jobs", "Jobs"],
    ],
  },
  {
    label: "Admin",
    admin: true,
    items: [
      ["/providers", "providers", "Providers"],
      ["/users", "users", "Users"],
      ["/limits", "platforms", "Models & limits"],
      ["/status", "status", "Setup"],
    ],
  },
];

function logo(large = false): Safe {
  return html`<a class="logo ${large ? "lg" : ""}" href="/"><span class="tile" aria-hidden="true">${new Safe(LOGO_SVG)}</span><span><b>LLM</b> <i>hub</i></span></a>`;
}

function themeButton(): Safe {
  return html`<button type="button" class="ghost icon" data-theme-toggle aria-label="Switch light or dark">${icon("moon", "moon")}${icon("sun", "sun")}</button>`;
}

function initials(email: string): string {
  return email
    .split(/[\s@.]+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
}

function navList(user: User, active: string): Safe {
  return html`<nav class="nav">${NAV.filter((s) => !s.admin || user.role === "admin").map(
    (s) =>
      html`<div><p>${s.label}</p>${s.items.map(
        ([href, key, label]) => html`<a href="${href}" class="${active === key ? "on" : ""}" ${active === key ? html`aria-current="page"` : ""}>${icon(key)}${label}</a>`,
      )}</div>`,
  )}</nav>`;
}

function mePanel(user: User): Safe {
  return html`<div class="me">
    <div class="who"><span class="avatar">${initials(user.email)}</span><span><span class="trunc small" style="font-weight:500">${user.email}</span>
      <span class="trunc small muted">${user.role === "admin" ? "Admin" : "Member"} · ${n(user.daily_requests)} calls a day</span></span></div>
    <form method="post" action="/auth/logout"><button class="outline sm" style="width:100%">Sign out</button></form>
  </div>`;
}

export function page(title: string, user: User | null, active: string, body: Safe, flash?: Flash): string {
  const flashBox = flash ? html`<div class="flash ${flash.bad ? "bad" : ""}" role="status">${flash.text}</div>` : "";
  const inner = user
    ? html`<div class="shell">
        <header class="topbar">${logo()}<div class="row" style="gap:.25rem;align-items:center">${themeButton()}
          <details><summary class="btn ghost icon" aria-label="Menu">${icon("menu")}</summary><div class="sheet">${navList(user, active)}${mePanel(user)}</div></details></div></header>
        <aside class="side"><div class="side-top">${logo()}${themeButton()}</div>${navList(user, active)}${mePanel(user)}</aside>
        <main><div class="wrap fade">${flashBox}${body}</div></main>
      </div>`
    : html`<div class="signin hero"><div class="grid-bg"></div>${flashBox}${body}</div>`;
  return `<!doctype html>${html`<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${title} · LLM hub</title><link rel="icon" href="/favicon.svg" type="image/svg+xml"><link rel="alternate icon" href="/favicon.ico" sizes="48x48"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="theme-color" content="#4F46E5"><script src="/theme.js"></script><link rel="stylesheet" href="/style.css"><script src="/app.js" defer></script></head>
<body>${inner}</body></html>`}`;
}

function head(title: string, lead: string | Safe, right: Safe | "" = ""): Safe {
  return html`<div class="split head"><div><h1>${title}</h1><p>${lead}</p></div>${right}</div>`;
}

function flashBox(message?: Flash): Safe | "" {
  return message ? html`<div class="flash ${message.bad ? "bad" : ""}" role="status">${message.text}</div>` : "";
}

function codebox(id: string, text: string): Safe {
  return html`<div class="codebox"><pre id="${id}">${text}</pre><button class="copy outline sm" data-copy="${id}">Copy</button></div>`;
}

function meter(share: number | null): Safe {
  if (share === null) return html`<span class="muted small">limit unknown</span>`;
  const pct = Math.round(share * 100);
  const tone = pct >= 90 ? "bad" : pct >= 70 ? "warn" : "";
  return html`<div class="meter" title="${pct}% used"><i class="${tone}" style="width:${Math.max(pct, 2)}%"></i></div><span class="small muted">${pct}% used</span>`;
}

function used(value: number, limit: number | null): Safe {
  return limit === null ? html`${n(value)} <span class="muted">/ ?</span>` : html`${n(value)} <span class="muted">/ ${n(limit)}</span>`;
}

function stat(ic: string, value: string, label: string, extra: Safe | "" = ""): Safe {
  return html`<div class="card"><div class="stat"><span class="icotile">${icon(ic)}</span><div><b>${value}</b><span>${label}</span></div></div>${extra}</div>`;
}

function ms(v: number | null | undefined): string {
  if (v === null || v === undefined) return "–";
  return v >= 1000 ? `${(v / 1000).toFixed(1)} s` : `${Math.round(v)} ms`;
}

/** Dollars, with cents shown down to a tenth of a cent so small Nebius spend isn't rounded to $0.00. */
function usd(v: number): string {
  if (v === 0) return "$0";
  return v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(2)}`;
}

function when(iso: string | null | undefined): string {
  return iso ? `${iso.slice(0, 16).replace("T", " ")} UTC` : "never";
}

function bars(rows: { day: string; calls: number; errors: number }[], label: (day: string) => string): Safe {
  const top = Math.max(1, ...rows.map((r) => r.calls));
  return html`<div class="bars">${rows.map(
    (r) =>
      html`<div title="${r.day}: ${r.calls} calls, ${r.errors} failed"><small>${r.calls || ""}</small><span class="col" style="height:${Math.round((r.calls / top) * 70) + 2}px"><span class="b" style="flex:${Math.max(0, r.calls - r.errors)}"></span><span class="e" style="flex:${r.errors}"></span></span><small>${label(r.day)}</small></div>`,
  )}</div>`;
}

// ---------------------------------------------------------------- sign in

export function lockedPage(): string {
  return page(
    "Not set up",
    null,
    "",
    html`<div class="card stack fade"><div>${logo(true)}</div><p class="muted">This dashboard isn't set up yet, so it's locked. The steps are in docs/dashboard.md in the LLM-hub repo.</p></div>`,
  );
}

export function signInPage(reason?: string): string {
  return page(
    "Sign in",
    null,
    "",
    html`<div class="card stack fade">
      <div>${logo(true)}</div>
      <h1 style="margin:.5rem 0 0;font-size:22px;letter-spacing:-.02em">One door to every model</h1>
      <p class="muted" style="margin:0">Your calls, your apps and keys, and how much of the free limits is left.</p>
      ${reason ? html`<div class="flash bad">${reason}</div>` : ""}
      <p style="margin:1.25rem 0 0"><a class="btn" href="/auth/login" style="width:100%">Sign in with Google</a></p>
      <p class="muted small" style="margin:0">Only Google accounts an admin has added can get in.</p>
    </div>`,
  );
}

// ---------------------------------------------------------------- overview

export function overviewPage(opts: {
  user: User;
  rows: LimitRow[];
  mine: Usage;
  today: { calls: number; errors: number; p95: number | null };
  history: (Usage & { day: string })[];
  hubToday: { requests: number; tokens: number; errors: number };
  analyticsError: string | null;
  models: string[];
  apps: number;
  setupGaps: string[];
  health: Health;
}): string {
  const { user, rows, mine, health } = opts;
  const left = Math.max(0, user.daily_requests - mine.requests);
  const share = user.daily_requests ? Math.min(1, mine.requests / user.daily_requests) : 1;
  return page(
    "Overview",
    user,
    "overview",
    html`${head("Overview", "Your calls today, your apps, and how much of each provider's free limit is left.")}
    ${opts.setupGaps.length && user.role === "admin" ? html`<div class="flash bad">Setup isn't finished: ${opts.setupGaps.join(", ")}. See <a href="/status">Setup</a>.</div>` : ""}
    ${health.warnings.map((w) => html`<div class="flash bad">${w}</div>`)}
    <div class="grid">
      ${stat("gauge", n(left), `calls left today of your own cap of ${n(user.daily_requests)} · resets 5:30 AM IST`, meter(share))}
      ${stat("zap", n(opts.today.calls), `your calls today · ${n(opts.today.errors)} failed`)}
      ${stat("activity", ms(opts.today.p95), "the slowest 5% of your calls today took this long or more")}
      ${stat("coins", n(mine.tokens_in + mine.tokens_out), "your tokens today · free plans, so $0")}
    </div>
    <p class="small muted" style="margin:-.75rem 0 0">The ${n(user.daily_requests)} is a cap set in this hub, for all your apps and keys together. It isn't a provider's limit${user.role === "admin" ? html`; change it on <a href="/users">Users</a>, and an app's own cap on <a href="/apps">Apps</a>` : ""}.</p>
    <div class="grid2">
      <div class="card"><div class="split"><b>Your last 7 days</b><a class="small" href="/activity?range=7d">Activity</a></div>
        ${bars(opts.history.map((h) => ({ day: h.day, calls: h.requests, errors: h.errors })), (d) => d.slice(8))}
        <p class="small muted" style="margin:.5rem 0 0">Red is failed calls.</p></div>
      <div class="card stack">
        <b>Hub today, everyone</b>
        ${
          opts.analyticsError
            ? html`<p class="muted small" style="margin:0">Couldn't read usage from Cloudflare: ${opts.analyticsError}.${user.role === "admin" ? html` <a href="/status">Setup</a> says how to fix it.` : ""}</p>`
            : html`<div class="stat"><span class="icotile">${icon("platforms")}</span><div><b>${n(opts.hubToday.requests)}</b><span>provider calls through the gateways · ${n(opts.hubToday.tokens)} tokens, ${n(opts.hubToday.errors)} errors</span></div></div>`
        }
        <p class="small muted" style="margin:0">This counts AI Academy and any app that calls the gateways directly, not only calls made through this dashboard.</p>
      </div>
    </div>
    <div class="grid">
      <a class="card link-card" href="/playground"><span class="icotile">${icon("playground")}</span><span><b>Try a model</b><span>Ask any of your ${opts.models.length} models from the browser.</span></span></a>
      <a class="card link-card" href="/apps"><span class="icotile">${icon("apps")}</span><span><b>${opts.apps ? `Your apps (${opts.apps})` : "Register an app"}</b><span>Each app gets its own keys and daily limit.</span></span></a>
      <a class="card link-card" href="/connect"><span class="icotile">${icon("connect")}</span><span><b>Connect code</b><span>Base URL and ready snippets for Python, Node and curl.</span></span></a>
    </div>
    ${healthSection(health)}
    <section>
      <h2>Free limits left</h2>
      <div class="card flush scroll"><table>
        <thead><tr><th>Provider and model</th><th class="hide-sm">Used by</th><th class="r">Calls today</th><th class="r">Tokens today</th><th class="r">Last minute</th><th>Used</th></tr></thead>
        <tbody>${rows.map(
          (r) => html`<tr>
            <td><b>${r.provider}</b> ${r.edited ? html`<span class="badge" title="edited by ${r.edited.by}">${r.added ? "added" : "edited"}</span>` : ""}<br><code>${r.model}</code>
              <div class="small muted">${r.note}</div>
              ${r.console ? html`<div class="small"><a href="${r.console}" rel="noreferrer">Provider's own numbers</a> · resets ${r.resets}</div>` : ""}</td>
            <td class="small hide-sm">${r.routes.join(", ")}</td>
            <td class="r">${used(r.today.requests, r.rpd)}${r.requestsLeft !== null ? html`<br><span class="small muted">${n(r.requestsLeft)} left</span>` : ""}</td>
            <td class="r">${used(r.today.tokens, r.tpd)}${r.tokensLeft !== null ? html`<br><span class="small muted">${n(r.tokensLeft)} left</span>` : ""}</td>
            <td class="r">${used(r.lastMinute.requests, r.rpm)}<br><span class="small muted">calls</span></td>
            <td style="min-width:110px">${meter(r.usedShare)}${r.today.errors ? html`<div class="small" style="color:var(--danger)">${r.today.errors} errors</div>` : ""}</td>
          </tr>`,
        )}</tbody>
      </table></div>
      <p class="small muted">Counts are calls through the hub's gateways since 00:00 UTC (5:30 AM IST), from Cloudflare's analytics, which samples, so small
      differences are normal. Calls made with the same provider keys outside the gateways aren't counted, and Gemini's day starts at midnight Pacific time.
      "?" means the provider doesn't publish that limit${user.role === "admin" ? html`: copy it from the provider's own numbers on <a href="/limits">Platforms</a>` : ""}.</p>
    </section>`,
  );
}

/** Provider health from the dashboard's own call log, last 24 hours. */
function healthSection(h: Health): Safe {
  const neuronShare = Math.min(1, h.neuronsToday / WORKERS_AI_DAILY_NEURONS);
  return html`<section id="health">
      <h2>Provider health, last 24 hours</h2>
      <div class="grid2">
        <div class="card flush scroll"><table>
          <thead><tr><th>Provider</th><th class="r">Answered</th><th class="r">Last hour</th><th class="r">Average</th><th class="r">Slowest 5%</th><th>Last answer</th></tr></thead>
          <tbody>${
            h.providers.length
              ? h.providers.map(
                  (p) => html`<tr><td><b>${p.provider}</b></td><td class="r">${n(p.answered)}</td><td class="r">${n(p.lastHour)}</td>
                    <td class="r">${ms(p.avgMs)}</td><td class="r">${ms(p.p95Ms)}</td><td class="small nowrap">${when(p.lastAnswer)}</td></tr>`,
                )
              : html`<tr><td colspan="6" class="muted">No calls through the dashboard in the last 24 hours.</td></tr>`
          }</tbody>
        </table></div>
        <div class="card flush scroll"><table>
          <thead><tr><th>Model name</th><th class="r">Calls</th><th class="r">Failed</th><th class="r">From a backup</th></tr></thead>
          <tbody>${
            h.routes.length
              ? h.routes.map(
                  (r) => html`<tr><td><code>${r.route}</code></td><td class="r">${n(r.calls)}</td>
                    <td class="r"${r.failed ? html` style="color:var(--danger)"` : ""}>${n(r.failed)}</td><td class="r">${n(r.fellBack)}</td></tr>`,
                )
              : html`<tr><td colspan="4" class="muted">No calls yet.</td></tr>`
          }</tbody>
        </table>
        <div style="padding:.75rem 1rem" class="small"><b>Workers AI today:</b> about ${n(Math.round(h.neuronsToday))} of ${n(WORKERS_AI_DAILY_NEURONS)} free neurons ${meter(neuronShare)}</div>
        <div style="padding:0 1rem .75rem" class="small"><b>Nebius today:</b> about ${usd(h.nebiusUsdToday)} of the $${NEBIUS_CREDIT_USD} credit (tried last, only when every free provider fails)</div></div>
      </div>
      <p class="small muted">From this dashboard's own call log: calls made with hub keys and in the Playground. "From a backup" means a
      provider other than the model name's first choice answered, usually because the first one was out of free limit or failing.
      The Workers AI and Nebius figures are worked out from tokens at the providers' published rates, so they're estimates;
      Nebius's own Billing page has the real balance.</p>
    </section>`;
}

// ---------------------------------------------------------------- keys

function newKeyBox(key: string): Safe {
  return html`<div class="card stack" style="border-color:var(--primary)">
    <b>Your new key. Copy it now: it won't be shown again.</b>
    <div class="secret" id="newkey">${key}</div>
    <div><button class="copy" data-copy="newkey">Copy key</button></div>
  </div>`;
}

function keyTable(keys: ApiKey[], revokeAction: string, empty: string): Safe {
  return html`<div class="card flush scroll"><table>
    <thead><tr><th>Name</th><th>Starts with</th><th class="hide-sm">Made</th><th>Last used</th><th></th></tr></thead>
    <tbody>${
      keys.length
        ? keys.map(
            (k) => html`<tr><td>${k.name}</td><td><code>${k.prefix}…</code></td><td class="small hide-sm nowrap">${k.created_at.slice(0, 10)}</td>
              <td class="small nowrap">${when(k.last_used_at)}</td>
              <td class="r"><form class="inline" method="post" action="${revokeAction}" data-confirm="Revoke this key? Anything using it stops working at once."><input type="hidden" name="id" value="${k.id}"><button class="danger sm">Revoke</button></form></td></tr>`,
          )
        : html`<tr><td colspan="5" class="muted">${empty}</td></tr>`
    }</tbody>
  </table></div>`;
}

export function keysPage(user: User, keys: ApiKey[], origin: string, newKey?: string, message?: Flash): string {
  const live = keys.filter((k) => !k.revoked_at);
  return page(
    "My keys",
    user,
    "keys",
    html`${head("My keys", html`Personal keys for your own scripts. Calls count against your ${n(user.daily_requests)} a day. For a service or a prototype, <a href="/apps">register an app</a> instead.`)}
    ${flashBox(message)}
    ${newKey ? newKeyBox(newKey) : ""}
    <div class="card"><form method="post" action="/keys" class="row">
      <label class="f" style="flex:1;min-width:12rem">Name it after where you'll use it<input name="name" required maxlength="40" placeholder="laptop script"></label>
      <button>Make a key</button>
    </form></div>
    <section><h2>Your keys</h2>${keyTable(live, "/keys/revoke", "No keys yet.")}</section>
    <section><h2>Calling the hub</h2><div class="stack">
      ${codebox("curl", `curl ${origin}/v1/chat/completions \\\n  -H "Authorization: Bearer $HUB_KEY" -H "Content-Type: application/json" \\\n  -d '{"model":"hub-fast","messages":[{"role":"user","content":"Say hello"}]}'`)}
      <p class="small muted" style="margin:0">Python, Node, LangChain and every endpoint are on <a href="/connect">Connect</a>.</p>
    </div></section>`,
  );
}

// ---------------------------------------------------------------- apps

export function appsPage(opts: {
  user: User;
  apps: AppRow[];
  keys: ApiKey[];
  models: string[];
  everyone: boolean;
  newKey?: string;
  message?: Flash;
}): string {
  const { user, apps } = opts;
  const modelBoxes = (selected: string[]) =>
    html`<div>${opts.models.map((m) => html`<label class="c"><input type="checkbox" name="models" value="${m}" ${selected.includes(m) ? html`checked` : ""}> <code>${m}</code></label>`)}</div>`;
  return page(
    "Apps",
    user,
    "apps",
    html`${head(
      "Apps",
      "Register each thing that calls the hub, like AI Academy or a prototype. Every app gets its own keys, a daily limit and its own line on Activity.",
      user.role === "admin" ? html`<div class="tabs"><a href="/apps" class="${opts.everyone ? "" : "on"}">Mine</a><a href="/apps?all=1" class="${opts.everyone ? "on" : ""}">Everyone's</a></div>` : "",
    )}
    ${flashBox(opts.message)}
    ${opts.newKey ? newKeyBox(opts.newKey) : ""}
    <div class="card stack">
      <b>Register an app</b>
      <form method="post" action="/apps" class="stack">
        <div class="row">
          <label class="f" style="flex:1;min-width:12rem">Name<input name="name" required maxlength="60" placeholder="AI Academy tutor"></label>
          <label class="f" style="flex:2;min-width:14rem">What it does (optional)<input name="description" maxlength="200" placeholder="Course assistant on the production site"></label>
          <label class="f">Calls a day<input type="number" name="daily_requests" min="1" max="100000" value="500" style="width:7rem"></label>
        </div>
        <div><span class="small muted">Models it may use (none ticked means all of yours)</span>${modelBoxes([])}</div>
        <div><button>Register app</button></div>
      </form>
      <p class="small muted" style="margin:0">Your own ${n(user.daily_requests)} calls a day still caps all your apps together.</p>
    </div>
    <section><h2>${apps.length} ${apps.length === 1 ? "app" : "apps"}</h2>
    <div class="stack">${
      apps.length
        ? apps.map((a) => {
            const keys = opts.keys.filter((k) => k.app_id === a.id);
            const share = a.daily_requests ? Math.min(1, a.requests / a.daily_requests) : 1;
            const chosen = a.models ? a.models.split(",").filter(Boolean) : [];
            return html`<div class="card" id="${a.id}">
              <div class="split">
                <div><b style="font-size:15px">${a.name}</b> ${a.disabled ? html`<span class="badge bad">off</span>` : html`<span class="badge ok">on</span>`}
                  ${a.description ? html`<div class="small muted">${a.description}</div>` : ""}
                  <div class="small muted"><code>${a.id}</code> · ${opts.everyone ? html`${a.owner} · ` : ""}since ${a.created_at.slice(0, 10)} · models: ${chosen.length ? chosen.join(", ") : "all of the owner's"}</div></div>
                <div class="small" style="min-width:200px">${n(a.requests)} of ${n(a.daily_requests)} calls today ${meter(share)}<span class="muted">${n(a.tokens_in + a.tokens_out)} tokens · ${n(a.errors)} failed · <a href="/activity?app=${a.id}${opts.everyone ? "&all=1" : ""}">activity</a></span></div>
              </div>
              <div style="margin-top:.9rem">${keyTable(keys, "/apps/revoke-key", "No keys yet: make one below.")}</div>
              <form method="post" action="/apps/key" class="row" style="margin-top:.75rem">
                <input type="hidden" name="app" value="${a.id}">
                <label class="f" style="flex:1;min-width:12rem">New key for<input name="name" required maxlength="40" placeholder="production server"></label>
                <button class="outline">Make a key</button>
              </form>
              <details><summary>Change or remove</summary>
                <form method="post" action="/apps/update" class="stack" style="margin-top:.75rem">
                  <input type="hidden" name="app" value="${a.id}">
                  <div class="row">
                    <label class="f" style="flex:1;min-width:12rem">Name<input name="name" required maxlength="60" value="${a.name}"></label>
                    <label class="f" style="flex:2;min-width:14rem">What it does<input name="description" maxlength="200" value="${a.description ?? ""}"></label>
                    <label class="f">Calls a day<input type="number" name="daily_requests" min="1" max="100000" value="${a.daily_requests}" style="width:7rem"></label>
                    <label class="f">State<select name="disabled"><option value="0" ${a.disabled ? "" : html`selected`}>on</option><option value="1" ${a.disabled ? html`selected` : ""}>off</option></select></label>
                  </div>
                  ${modelBoxes(chosen)}
                  <div><button class="outline">Save</button></div>
                </form>
                <form method="post" action="/apps/remove" data-confirm="Remove ${a.name}? Its keys stop working at once." style="margin-top:.75rem">
                  <input type="hidden" name="app" value="${a.id}"><button class="danger sm">Remove app</button></form>
              </details>
            </div>`;
          })
        : html`<div class="card muted">No apps yet.</div>`
    }</div></section>`,
  );
}

// ---------------------------------------------------------------- connect

export function connectPage(user: User, origin: string, routes: Route[], models: string[]): string {
  const py = `# pip install openai
import os
from openai import OpenAI

hub = OpenAI(base_url=os.environ["HUB_BASE_URL"], api_key=os.environ["HUB_KEY"])
reply = hub.chat.completions.create(
    model="hub-fast",
    messages=[{"role": "user", "content": "Say hello"}],
)
print(reply.choices[0].message.content)`;
  const node = `// npm install openai
import OpenAI from "openai";

const hub = new OpenAI({ baseURL: process.env.HUB_BASE_URL, apiKey: process.env.HUB_KEY });
const reply = await hub.chat.completions.create({
  model: "hub-fast",
  messages: [{ role: "user", content: "Say hello" }],
});
console.log(reply.choices[0].message.content);`;
  const jsonMode = `reply = hub.chat.completions.create(
    model="hub-json",
    response_format={"type": "json_object"},
    messages=[{"role": "user", "content": "List three RAG pitfalls as JSON"}],
)`;
  const lc = `# pip install langchain-openai
import os
from langchain_openai import ChatOpenAI

llm = ChatOpenAI(base_url=os.environ["HUB_BASE_URL"], api_key=os.environ["HUB_KEY"], model="hub-long")
print(llm.invoke("Explain RAG in two lines").content)`;
  const usage = `curl ${origin}/v1/usage -H "Authorization: Bearer $HUB_KEY"
# {"person": {"used": 12, "limit": 200, "left": 188},
#  "app": {"id": "app_...", "used": 9, "limit": 500, "left": 491}, ...}`;
  const env = `HUB_BASE_URL=${origin}/v1
HUB_KEY=hubk_...   # from Apps or My keys; keep it on the server`;
  return page(
    "Connect",
    user,
    "connect",
    html`${head("Connect an app", "The hub speaks the OpenAI chat API, so most libraries work by changing two settings: the base URL and the key.")}
    <div class="grid2">
      <div class="card stack"><div class="stat"><span class="icotile">${icon("apps")}</span><div><b style="font-size:16px">1. Get a key</b></div></div>
        <p class="muted" style="margin:0">For a service, <a href="/apps">register an app</a> and make a key there. For your own scripts, use <a href="/keys">My keys</a>.</p></div>
      <div class="card stack"><div class="stat"><span class="icotile">${icon("connect")}</span><div><b style="font-size:16px">2. Set two settings</b></div></div>${codebox("env", env)}</div>
    </div>
    <section><h2>Endpoints</h2><div class="card flush scroll"><table>
      <thead><tr><th>Call</th><th>What it does</th></tr></thead>
      <tbody>
        <tr><td class="nowrap"><code>POST /v1/chat/completions</code></td><td>OpenAI-style chat. <code>model</code> is one of the hub models below; <code>stream: true</code> works.</td></tr>
        <tr><td class="nowrap"><code>GET /v1/models</code></td><td>The models this key may use.</td></tr>
        <tr><td class="nowrap"><code>GET /v1/usage</code></td><td>Calls used and left today, for the person and, with an app key, the app.</td></tr>
        <tr><td class="nowrap"><code>GET /v1/capacity</code></td><td>Everything an agent needs to plan its next run: calls left today, how many background jobs may still use, each provider's free limit left, and route warnings.</td></tr>
        <tr><td class="nowrap"><code>GET /v1/health</code></td><td>Is the hub up. No key needed.</td></tr>
      </tbody></table></div></section>
    <section><h2>Optional headers</h2><div class="card flush scroll"><table>
      <thead><tr><th>Header</th><th>What it does</th></tr></thead>
      <tbody>
        <tr><td class="nowrap"><code>X-Hub-Job: course-draft</code></td><td>Names what the call is for. Activity groups calls by it; letters, digits, dashes and commas, up to 40.</td></tr>
        <tr><td class="nowrap"><code>X-Hub-Cache-Ttl: 3600</code></td><td>Lets the gateway reuse the same answer for this many seconds (up to a day). Never on private models.</td></tr>
      </tbody></table></div></section>
    <section><h2>Models</h2><div class="card flush scroll"><table>
      <thead><tr><th>Model</th><th>Use it for</th><th>Open to you</th></tr></thead>
      <tbody>${routes
        .filter((r) => r.enabled)
        .map(
          (r) =>
            html`<tr><td><code>${r.name}</code>${r.private ? html` <span class="badge warn">private</span>` : ""}</td><td>${r.label}</td><td>${models.includes(r.name) ? html`<span class="badge ok">yes</span>` : html`<span class="badge">no</span>`}</td></tr>`,
        )}</tbody>
    </table></div></section>
    <section><h2>Code</h2><div class="grid2">
      <div class="stack"><span class="small muted">Python</span>${codebox("py", py)}</div>
      <div class="stack"><span class="small muted">Node.js</span>${codebox("node", node)}</div>
      <div class="stack"><span class="small muted">One JSON object back</span>${codebox("json", jsonMode)}</div>
      <div class="stack"><span class="small muted">LangChain</span>${codebox("lc", lc)}</div>
      <div class="stack"><span class="small muted">How much is left today</span>${codebox("usage", usage)}</div>
    </div></section>
    <section><h2>When a call fails</h2><div class="card flush scroll"><table>
      <thead><tr><th>Status</th><th>Means</th><th>What to do</th></tr></thead>
      <tbody>
        <tr><td>401</td><td>Key missing or revoked, or its app is off</td><td>Make a new key</td></tr>
        <tr><td>403</td><td>Model not open to this key or app</td><td>Pick one from <code>/v1/models</code></td></tr>
        <tr><td>429</td><td>A daily limit is used up (<code>daily_limit</code> or <code>app_daily_limit</code>), or a provider's own limit</td><td>Wait for 00:00 UTC, or ask an admin for more</td></tr>
        <tr><td>502, 503</td><td>The gateway didn't answer, or isn't set up</td><td>Retry after a pause; tell an admin if it lasts</td></tr>
      </tbody></table></div>
      <p class="small muted">Keep keys on servers, never in web pages: the hub sends no CORS headers, so pages on other sites can't call it. Every call shows up on
      <a href="/activity">Activity</a>, without the prompt or the answer.</p>
    </section>`,
  );
}

// ---------------------------------------------------------------- activity

export type ActivityView = {
  range: "1d" | "7d" | "30d";
  scope: { everyone: boolean; app: string | null; model: string | null; errors: boolean; email: string | null };
  apps: { id: string; name: string }[];
  models: string[];
};

function groupTable(title: string, rows: Group[], label: (k: string | null) => Safe | string, total: number): Safe {
  return html`<div class="card flush"><div style="padding:1rem 1rem .5rem"><b>${title}</b></div><div class="scroll"><table>
    <thead><tr><th></th><th class="r">Calls</th><th class="r">Failed</th><th class="r hide-sm">Tokens</th><th class="r">Avg time</th></tr></thead>
    <tbody>${
      rows.length
        ? rows.map(
            (g) => html`<tr><td>${label(g.key)}<div class="meter" style="max-width:160px"><i style="width:${Math.max(2, Math.round((g.calls / Math.max(1, total)) * 100))}%"></i></div></td>
              <td class="r">${n(g.calls)}</td><td class="r">${g.errors ? html`<span style="color:var(--danger)">${n(g.errors)}</span>` : "0"}</td>
              <td class="r hide-sm">${n(g.tokens)}</td><td class="r">${ms(g.avg_ms)}</td></tr>`,
          )
        : html`<tr><td colspan="5" class="muted">Nothing yet.</td></tr>`
    }</tbody></table></div></div>`;
}

export function activityPage(user: User, act: Activity, view: ActivityView): string {
  const { totals } = act;
  const appName = (id: string | null) => (id ? view.apps.find((a) => a.id === id)?.name ?? id : "No app (personal key, playground)");
  const q = (over: Record<string, string | null>) => {
    const base: Record<string, string | null> = {
      range: view.range,
      all: view.scope.everyone ? "1" : null,
      app: view.scope.app,
      model: view.scope.model,
      errors: view.scope.errors ? "1" : null,
      user: view.scope.email,
      ...over,
    };
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(base)) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `/activity?${s}` : "/activity";
  };
  const errRate = totals.calls ? Math.round((totals.errors / totals.calls) * 100) : 0;
  const filtered = view.scope.app || view.scope.model || view.scope.errors || view.scope.email;
  return page(
    "Activity",
    user,
    "activity",
    html`${head(
      "Activity",
      view.scope.everyone ? "Every call through the dashboard: people, apps, models, failures and speed." : "Your calls and your apps' calls: models, failures and speed.",
      html`<div class="tabs">${(["1d", "7d", "30d"] as const).map(
        (r) => html`<a href="${q({ range: r })}" class="${view.range === r ? "on" : ""}">${r === "1d" ? "24 hours" : r === "7d" ? "7 days" : "30 days"}</a>`,
      )}</div>`,
    )}
    <form method="get" action="/activity" class="card row">
      <input type="hidden" name="range" value="${view.range}">
      ${user.role === "admin" ? html`<label class="f">Whose<select name="all"><option value="">Mine</option><option value="1" ${view.scope.everyone ? html`selected` : ""}>Everyone</option></select></label>` : ""}
      <label class="f">App<select name="app"><option value="">All</option><option value="none" ${view.scope.app === "none" ? html`selected` : ""}>No app</option>${view.apps.map(
        (a) => html`<option value="${a.id}" ${view.scope.app === a.id ? html`selected` : ""}>${a.name}</option>`,
      )}</select></label>
      <label class="f">Model<select name="model"><option value="">All</option>${view.models.map((m) => html`<option ${view.scope.model === m ? html`selected` : ""}>${m}</option>`)}</select></label>
      <label class="c" style="height:36px"><input type="checkbox" name="errors" value="1" ${view.scope.errors ? html`checked` : ""}> Failed only</label>
      ${view.scope.email ? html`<input type="hidden" name="user" value="${view.scope.email}"><span class="badge p" style="height:36px">${view.scope.email}</span>` : ""}
      <button class="outline">Show</button>
      ${filtered ? html`<a class="small" href="${q({ app: null, model: null, errors: null, user: null })}" style="align-self:center">Clear filters</a>` : ""}
    </form>
    <div class="grid">
      ${stat("zap", n(totals.calls), `calls · ${n(totals.tokens_in + totals.tokens_out)} tokens`)}
      ${stat("alert", `${errRate}%`, `failed · ${n(totals.errors)} calls, ${n(totals.refused)} of them stopped by a limit or a model rule`)}
      ${stat("activity", ms(act.p50), `typical time · the slowest 5% took ${ms(act.p95)} or more`)}
      ${stat("coins", usd(act.nebiusUsd), "cost: Nebius credit used (estimate); every other provider is on its free plan")}
    </div>
    <div class="card"><b>Calls a day</b>
      ${act.daily.length ? html`${bars(act.daily, (d) => d.slice(5))}<p class="small muted" style="margin:.5rem 0 0">Red is failed calls. Days are UTC.</p>` : html`<p class="muted">No calls in this range yet.</p>`}
    </div>
    <div class="grid2">
      ${groupTable("By model asked for", act.byModel, (k) => html`<a href="${q({ model: k })}"><code>${k ?? "?"}</code></a>`, totals.calls)}
      ${groupTable("By model that answered", act.byServed, (k) => html`<code>${k ?? "none (failed or streamed)"}</code>`, totals.calls)}
      ${groupTable("By app", act.byApp, (k) => html`<a href="${q({ app: k ?? "none" })}">${appName(k)}</a>`, totals.calls)}
      ${act.byJob.length ? groupTable("By job", act.byJob, (k) => html`<code>${k ?? ""}</code>`, totals.calls) : ""}
      ${groupTable("Why calls failed", act.byError, (k) => html`<code>${k ?? ""}</code>`, totals.errors)}
      ${view.scope.everyone ? groupTable("By person", act.byUser, (k) => html`<a href="${q({ user: k })}">${k ?? "?"}</a>`, totals.calls) : ""}
    </div>
    <section><h2>Latest calls</h2><div class="card flush scroll"><table>
      <thead><tr><th>When (UTC)</th>${view.scope.everyone ? html`<th>Person</th>` : ""}<th>App</th><th>Model</th><th>Result</th><th class="r">Time</th><th class="r hide-sm">Tokens in / out</th></tr></thead>
      <tbody>${
        act.recent.length
          ? act.recent.map(
              (r) => html`<tr>
                <td class="small nowrap">${r.at.slice(5, 19).replace("T", " ")}</td>
                ${view.scope.everyone ? html`<td class="small">${r.email}</td>` : ""}
                <td class="small">${r.app_id ? appName(r.app_id) : html`<span class="muted">${r.source === "api" ? "personal key" : r.source}</span>`}</td>
                <td class="small"><code>${r.model}</code>${r.served_by ? html`<div class="muted">${r.served_by}</div>` : ""}${r.tries ? html`<div class="muted" title="${r.tries}">tried first: ${r.tries}</div>` : ""}</td>
                <td>${r.status < 400 ? html`<span class="badge ok">${r.status}</span>` : html`<span class="badge bad">${r.status}</span> <span class="small muted">${r.error ?? ""}</span>`}</td>
                <td class="r small">${r.ms ? ms(r.ms) : "–"}</td>
                <td class="r small hide-sm">${n(r.tokens_in)} / ${n(r.tokens_out)}</td>
              </tr>`,
            )
          : html`<tr><td colspan="7" class="muted">No calls yet.</td></tr>`
      }</tbody></table></div>
      <p class="small muted">The call log keeps 30 days and never stores prompts or answers. Calls that apps make straight to the gateways, not through this
      dashboard, show only in the totals on the Overview and in Cloudflare's AI Gateway logs.</p>
    </section>`,
  );
}

// ---------------------------------------------------------------- playground

export function playgroundPage(
  user: User,
  models: string[],
  routes: Route[],
  form: { model: string; system: string; prompt: string },
  result?: { ok: boolean; text: string; meta: string },
): string {
  return page(
    "Playground",
    user,
    "playground",
    html`${head("Playground", "Try a model. Each try counts as one of your calls for today.")}
    <form method="post" action="/playground" class="card stack">
      <label class="f">Model<select name="model">${models.map(
        (m) => html`<option value="${m}" ${m === form.model ? html`selected` : ""}>${m}: ${routes.find((r) => r.name === m)?.label ?? ""}</option>`,
      )}</select></label>
      <label class="f">Instructions (optional)<input name="system" maxlength="2000" value="${form.system}" placeholder="You are a helpful assistant."></label>
      <label class="f">Message<textarea name="prompt" required maxlength="8000" placeholder="Ask something">${form.prompt}</textarea></label>
      <div><button>Send</button></div>
    </form>
    ${
      result
        ? html`<section><h2>${result.ok ? "Answer" : "It didn't work"}</h2><div class="card stack">
            <div class="codebox"><p class="answer" id="answer">${result.text}</p>${result.ok ? html`<button class="copy outline sm" data-copy="answer">Copy</button>` : ""}</div>
            <p class="small muted" style="margin:0">${result.meta}</p></div></section>`
        : ""
    }`,
  );
}

// ---------------------------------------------------------------- users

export type UserRow = User & Usage & { keys: number };

export function usersPage(admin: User, users: UserRow[], log: { at: string; actor: string; action: string; detail: string }[], message?: Flash): string {
  return page(
    "Users",
    admin,
    "users",
    html`${head("Users", "People on this list sign in with their own Google account and get their own apps, keys and daily limit. All calls run on your provider accounts.")}
    ${flashBox(message)}
    <div class="card stack">
      <b>Add someone</b>
      <form method="post" action="/users/add" class="row">
        <label class="f" style="flex:2;min-width:14rem">Google email<input type="email" name="email" required maxlength="254" placeholder="name@gmail.com" autocomplete="off"></label>
        <label class="f">Role<select name="role"><option value="member">member</option><option value="admin">admin</option></select></label>
        <label class="f">Calls a day<input type="number" name="daily_requests" min="0" max="100000" value="200" style="width:7rem"></label>
        <label class="f">Private model<select name="private_access"><option value="0">no</option><option value="1">yes</option></select></label>
        <button>Add</button>
      </form>
      <p class="small muted" style="margin:0">Nothing is sent to them: tell them the dashboard's address yourself. Admins can also add people, see everyone's activity and change platforms.</p>
    </div>
    <section><h2>${users.length} ${users.length === 1 ? "person" : "people"}</h2>
    <div class="stack">${users.map((u) => {
      const share = u.daily_requests ? Math.min(1, u.requests / u.daily_requests) : 1;
      const self = u.email === admin.email;
      return html`<div class="card">
        <div class="split">
          <div class="row" style="align-items:center;gap:.75rem;flex-wrap:nowrap;min-width:0"><span class="avatar">${initials(u.email)}</span><div style="min-width:0">
            <b style="word-break:break-all">${u.email}</b> <span class="badge ${u.role === "admin" ? "p" : ""}">${u.role}</span>${u.disabled ? html` <span class="badge bad">off</span>` : ""}${u.private_access ? html` <span class="badge warn">private model</span>` : ""}${self ? html` <span class="badge ok">you</span>` : ""}
            <div class="small muted">Added ${u.added_at.slice(0, 10)} by ${u.added_by ?? "?"} · ${u.last_seen_at ? `last signed in ${when(u.last_seen_at)}` : "hasn't signed in yet"}</div></div></div>
          <div class="small" style="min-width:200px">${n(u.requests)} of ${n(u.daily_requests)} calls today${meter(share)}<span class="muted">${u.keys} ${u.keys === 1 ? "key" : "keys"} · <a href="/activity?all=1&user=${encodeURIComponent(u.email)}">activity</a></span></div>
        </div>
        <details><summary>Change</summary>
          <form method="post" action="/users/update" class="row" style="margin-top:.75rem">
            <input type="hidden" name="email" value="${u.email}">
            <label class="f">Role<select name="role"><option value="member" ${u.role === "member" ? html`selected` : ""}>member</option><option value="admin" ${u.role === "admin" ? html`selected` : ""}>admin</option></select></label>
            <label class="f">Calls a day<input type="number" name="daily_requests" min="0" max="100000" value="${u.daily_requests}" style="width:7rem"></label>
            <label class="f">Private model<select name="private_access"><option value="0" ${u.private_access ? "" : html`selected`}>no</option><option value="1" ${u.private_access ? html`selected` : ""}>yes</option></select></label>
            <label class="f">Access<select name="disabled"><option value="0" ${u.disabled ? "" : html`selected`}>on</option><option value="1" ${u.disabled ? html`selected` : ""}>off</option></select></label>
            <button class="outline">Save</button>
          </form>
          ${
            self
              ? ""
              : html`<div class="row" style="margin-top:.75rem">
              ${u.keys ? html`<form method="post" action="/users/revoke-keys" data-confirm="Revoke all of ${u.email}'s keys, their apps' keys included?"><input type="hidden" name="email" value="${u.email}"><button class="danger sm">Revoke their keys</button></form>` : ""}
              <form method="post" action="/users/remove" data-confirm="Remove ${u.email}? Their apps and keys stop working at once."><input type="hidden" name="email" value="${u.email}"><button class="danger sm">Remove</button></form>
            </div>`
          }
        </details>
      </div>`;
    })}</div></section>
    <section><h2>Recent changes</h2><div class="card flush scroll"><table><tbody>${
      log.length
        ? log.map((l) => html`<tr><td class="small nowrap">${when(l.at)}</td><td class="small">${l.actor}</td><td class="small"><code>${l.action}</code> ${l.detail}</td></tr>`)
        : html`<tr><td class="muted">Nothing yet.</td></tr>`
    }</tbody></table></div></section>`,
  );
}

// ---------------------------------------------------------------- platforms (hub models + provider limits)

export function limitsPage(admin: User, routes: Route[], rows: LimitRow[], message?: Flash): string {
  return page(
    "Platforms",
    admin,
    "platforms",
    html`${head("Platforms", "The models the hub offers, and the providers behind them with their free limits.")}
    ${flashBox(message)}
    <section><h2>Hub models</h2>
      <div class="card flush scroll"><table>
        <thead><tr><th>Name</th><th>Use it for</th><th>Gateway</th><th>State</th><th></th></tr></thead>
        <tbody>${routes.map(
          (r) => html`<tr><td><code>${r.name}</code></td><td>${r.label}</td><td class="small">${r.private ? "llm-hub-private" : "llm-hub"}</td>
            <td>${r.enabled ? html`<span class="badge ok">on</span>` : html`<span class="badge">off</span>`}</td>
            <td class="r"><form class="inline" method="post" action="/limits/route"><input type="hidden" name="name" value="${r.name}"><input type="hidden" name="enabled" value="${r.enabled ? "0" : "1"}"><button class="outline sm">${r.enabled ? "Turn off" : "Turn on"}</button></form></td></tr>`,
        )}</tbody>
      </table></div>
      <div class="card stack" style="margin-top:1rem">
        <b>Add a model</b>
        <p class="small muted" style="margin:0">First add a dynamic route with this name to the gateway in Cloudflare (AI > AI Gateway > the gateway > Dynamic routes), with the providers you want behind it. Then add the same name here, and apps can call it.</p>
        <form method="post" action="/limits/route-add" class="row">
          <label class="f">Name<input name="name" required pattern="[a-z0-9][a-z0-9\\-]{1,39}" maxlength="40" placeholder="hub-vision"></label>
          <label class="f" style="flex:1;min-width:14rem">Use it for<input name="label" maxlength="80" placeholder="reading images"></label>
          <label class="f">Gateway<select name="private"><option value="0">llm-hub</option><option value="1">llm-hub-private</option></select></label>
          <button>Add model</button>
        </form>
      </div>
    </section>
    <section><h2>Providers and free limits</h2>
    <p class="muted">Free limits change often. When a provider's own page shows other numbers, put them here. Blank means unknown; you can write <code>14.4k</code> or <code>1m</code>.</p>
    <div class="stack">${rows.map(
      (r) => html`<div class="card">
        <b>${r.provider}</b> <code>${r.model}</code> ${r.added ? html`<span class="badge p">added</span>` : ""} ${
          r.edited ? html`<span class="small muted">edited by ${r.edited.by}, ${r.edited.at.slice(0, 10)}</span>` : html`<span class="small muted">published numbers, read 2026-12-21</span>`
        }
        <div class="small muted">Behind: ${r.routes.join(", ") || "no hub model yet"}</div>
        ${r.console ? html`<div class="small">${r.source && r.source !== r.console ? html`<a href="${r.source}" rel="noreferrer">Provider's limits page</a> · ` : ""}<a href="${r.console}" rel="noreferrer">your limits in the provider's console</a></div>` : ""}
        <form method="post" action="/limits" class="row" style="margin-top:.75rem">
          <input type="hidden" name="provider" value="${r.provider}"><input type="hidden" name="model" value="${r.model}">
          <label class="f">Calls/min<input name="rpm" value="${r.rpm ?? ""}" style="width:6rem"></label>
          <label class="f">Calls/day<input name="rpd" value="${r.rpd ?? ""}" style="width:6rem"></label>
          <label class="f">Tokens/min<input name="tpm" value="${r.tpm ?? ""}" style="width:7rem"></label>
          <label class="f">Tokens/day<input name="tpd" value="${r.tpd ?? ""}" style="width:7rem"></label>
          <label class="f" style="flex:1;min-width:14rem">Note<input name="note" maxlength="200" value="${r.note}"></label>
          <button class="outline">Save</button>
        </form>
      </div>`,
    )}</div>
    <div class="card stack" style="margin-top:1rem">
      <b>Add a provider</b>
      <p class="small muted" style="margin:0">For a new platform you've put behind a gateway route, for example Mistral or OpenRouter on a free plan. Use the provider and model names that Cloudflare's analytics shows, so the usage lines up.</p>
      <form method="post" action="/limits/add" class="row">
        <label class="f">Provider<input name="provider" required maxlength="40" placeholder="mistral"></label>
        <label class="f">Model<input name="model" required maxlength="80" placeholder="mistral-small-latest"></label>
        <label class="f">Behind hub models<input name="routes" maxlength="120" placeholder="hub-fast, hub-long"></label>
        <label class="f">Calls/day<input name="rpd" style="width:6rem"></label>
        <label class="f">Tokens/day<input name="tpd" style="width:7rem"></label>
        <label class="f" style="flex:1;min-width:14rem">Console address<input name="console" type="url" maxlength="200" placeholder="https://console.mistral.ai"></label>
        <button>Add provider</button>
      </form>
    </div>
    </section>`,
  );
}

// ---------------------------------------------------------------- providers

const KIND_BADGE: Record<string, Safe> = {
  free: html`<span class="badge ok">free tier</span>`,
  credit: html`<span class="badge warn">paid from credit</span>`,
  account: html`<span class="badge p">same Cloudflare account</span>`,
  planned: html`<span class="badge">planned</span>`,
};

function stateDot(state: string): Safe {
  const tone = state === "working" ? "ok" : state === "failing" || state === "no-key" ? "bad" : state === "near-limit" ? "warn" : "";
  return html`<span class="dot ${tone}"></span>`;
}

function tile(p: { mark: string; hue: number }, lg = false): Safe {
  return html`<span class="ptile ${lg ? "lg" : ""}" style="--h:${p.hue}" aria-hidden="true">${p.mark}</span>`;
}

function keyLine(p: ProviderSummary): Safe {
  if (!p.needsKey) return html`<span class="small muted">${p.kind === "planned" ? "No key needed until it runs" : "No key needed"}</span>`;
  if (p.keys === null) return html`<span class="small muted">Key status needs the gateway token (Setup)</span>`;
  if (!p.keys.length) return html`<span class="small" style="color:var(--danger)">No key stored</span>`;
  return html`<span class="small muted">${icon("key")} Key ${p.keys[0]!.preview ?? "stored"} · ${p.keys.length === 1 ? "1 gateway" : `${p.keys.length} gateways`}</span>`;
}

const ROOM_WORD: Record<Room["state"], [string, string]> = { ready: ["ok", "has room"], full: ["warn", "full"], resting: ["bad", "resting"] };

/** What the router (router.ts) would do with a call right now, for every provider model in any route. */
function routingNow(rooms: { shared: Room[]; private: Room[] }): Safe {
  const table = (title: string, note: string, list: Room[]) => html`<section><h2>${title}</h2><div class="card flush scroll"><table>
      <thead><tr><th>Provider and model</th><th>Now</th><th class="r">Answered today</th><th class="r hide-sm">Last answer</th><th class="hide-sm">Last problem</th></tr></thead>
      <tbody>${list.map((r) => {
        const [tone, word] = ROOM_WORD[r.state];
        return html`<tr><td><code>${nameOf(r)}</code></td>
          <td class="small"><span class="badge ${tone}">${word}</span>${r.why ? html`<div class="muted">${r.why}${r.until ? `, back ${r.until.slice(11, 16)} UTC` : ""}</div>` : ""}</td>
          <td class="r">${used(r.usedToday, r.limit?.rpd ?? null)}</td>
          <td class="r small nowrap hide-sm">${when(r.row?.last_ok_at)}</td>
          <td class="small hide-sm">${r.row?.last_error ? html`${r.row.last_error}<div class="muted">${when(r.row.last_error_at)}</div>` : html`<span class="muted">none</span>`}</td></tr>`;
      })}</tbody></table></div><p class="small muted">${note}</p></section>`;
  return html`${table("Routing right now", "For each call the hub tries the providers that have room first, in the route's order, then the full and resting ones as a last resort. A provider rests for a while after it says it is full or fails twice. Counts are the hub's own, over each provider's own day.", rooms.shared)}
    ${table("Private route right now", "hub-private uses only providers that say they don't keep or train on what is sent.", rooms.private)}`;
}

export function providersPage(admin: User, providers: ProviderSummary[], opts: { analyticsError: string | null; keyNote: string | null; rooms: { shared: Room[]; private: Room[] } }, message?: Flash): string {
  const live = providers.filter((p) => p.kind !== "planned");
  const working = live.filter((p) => p.state === "working" || p.state === "near-limit").length;
  const calls = live.reduce((a, p) => a + p.requestsToday, 0);
  const missing = live.filter((p) => p.state === "no-key").length;
  return page(
    "Providers",
    admin,
    "providers",
    html`${head("Providers", "Every LLM provider behind the hub: its connection, what it served today against its free limit, and which hub models use it. Open one to manage it.")}
    ${flashBox(message)}
    <div class="grid">
      ${stat("providers", `${working} of ${live.length}`, "providers answered today")}
      ${stat("activity", n(calls), "provider calls today (both gateways)")}
      ${stat("key", missing ? String(missing) : "0", missing ? "providers with no key stored" : "providers missing a key")}
    </div>
    ${opts.analyticsError ? html`<div class="flash bad">Usage numbers are missing: ${opts.analyticsError}.</div>` : ""}
    ${opts.keyNote ? html`<div class="card small muted">${opts.keyNote}</div>` : ""}
    <section><div class="pgrid">${providers.map(
      (p) => html`<a class="card pcard" href="/providers/${p.slug}">
        <div class="ptop">${tile(p)}<div style="min-width:0"><b class="trunc">${p.name}</b><span class="pstate">${stateDot(p.state)}${p.stateText}</span></div></div>
        <div>${KIND_BADGE[p.kind]}</div>
        <div class="pnums">
          <div><b>${n(p.requestsToday)}</b><span>calls today</span></div>
          <div><b>${p.slug === "workers-ai" ? n(Math.round(p.neuronsToday ?? 0)) : n(p.tokensToday)}</b><span>${p.slug === "workers-ai" ? "neurons today" : "tokens today"}</span></div>
          <div><b>${n(p.routes.length)}</b><span>hub models</span></div>
        </div>
        <div>${p.kind === "planned" ? html`<span class="small muted">No usage until it runs</span>` : meter(p.usedShare)}</div>
        ${keyLine(p)}
      </a>`,
    )}</div></section>
    ${routingNow(opts.rooms)}
    <p class="small muted">Tiles show each provider's initials, not its logo. Usage comes from Cloudflare's analytics, which samples counts, so small differences from the providers' own pages are normal.</p>`,
  );
}

export function providerPage(admin: User, p: ProviderSummary, opts: { gateways: string[]; canWrite: boolean; keyNote: string | null }, message?: Flash): string {
  return page(
    p.name,
    admin,
    "providers",
    html`<p class="small"><a href="/providers">← All providers</a></p>
    <div class="split head"><div class="ptop">${tile(p, true)}<div><h1>${p.name}</h1><p>${p.about}</p></div></div>
      <div class="row">${KIND_BADGE[p.kind]}<span class="pstate">${stateDot(p.state)}${p.stateText}</span></div></div>
    ${flashBox(message)}
    <div class="grid">
      ${stat("activity", n(p.requestsToday), "calls today, both gateways")}
      ${p.slug === "workers-ai" ? stat("coins", `${n(Math.round(p.neuronsToday ?? 0))} / 10,000`, "neurons today (estimated, resets 00:00 UTC)") : stat("coins", n(p.tokensToday), "tokens today")}
      ${stat("alert", n(p.errorsToday), "failed calls today")}
      ${stat("clock", p.health?.p95Ms ? `${Math.round(p.health.p95Ms)} ms` : "–", "slowest 5% of answers, last 24 h")}
    </div>

    <section><h2>Connection</h2><div class="card stack">
      ${
        !p.needsKey
          ? html`<p style="margin:0">${p.kind === "planned" ? "Nothing to connect yet. Once the server runs, it is added to the gateway as a custom provider and shows here." : "Runs on the hub's own Cloudflare account, so there is no key to store or rotate."}</p>`
          : p.keys === null
            ? html`<p style="margin:0" class="muted">${opts.keyNote ?? "Key status can't be read."}</p>`
            : p.keys.length
              ? html`<div class="card flush scroll"><table><thead><tr><th>Gateway</th><th>Key</th><th>Changed</th><th>Last used</th></tr></thead><tbody>${p.keys.map(
                  (k) => html`<tr><td><code>${k.gateway}</code></td><td>${k.preview ?? "stored"}</td><td class="small">${k.modified ?? "–"}</td><td class="small">${k.lastUsed ?? "never"}</td></tr>`,
                )}</tbody></table></div>`
              : html`<p style="margin:0;color:var(--danger)">No key is stored for ${p.name}, so every hub model skips it and goes to its next provider.</p>`
      }
      ${
        p.needsKey
          ? html`<div class="stack" style="gap:.5rem">
          <b>${p.keys && p.keys.length ? "Replace the key" : "Connect a key"}</b>
          ${
            opts.canWrite
              ? html`<form method="post" action="/providers/${p.slug}/key" class="row" autocomplete="off">
              <label class="f">Gateway<select name="gateway">${opts.gateways.map((g) => html`<option value="${g}">${g}</option>`)}</select></label>
              <label class="f" style="flex:1;min-width:16rem">API key<input name="secret" type="password" required minlength="8" maxlength="400" autocomplete="off" spellcheck="false"></label>
              <button>${p.keys && p.keys.length ? "Replace key" : "Store key"}</button></form>
              <p class="small muted" style="margin:0">The key goes straight to Cloudflare's Secrets Store for the gateway. The hub never keeps it or shows it again.${p.keysUrl ? html` Make or copy one on <a href="${p.keysUrl}" rel="noreferrer">${p.name}'s keys page</a>.` : ""}</p>`
              : html`<p class="small muted" style="margin:0">To store or replace keys here, the gateway token needs AI Gateway Edit and Secrets Store Edit (Setup). Until then, keys are typed in Cloudflare: AI > AI Gateway > the gateway > Provider keys.${p.keysUrl ? html` Make or copy one on <a href="${p.keysUrl}" rel="noreferrer">${p.name}'s keys page</a>.` : ""}</p>`
          }</div>`
          : ""
      }
      ${p.console ? html`<p class="small" style="margin:0"><a href="${p.console}" rel="noreferrer">${p.name}'s own usage and limits page</a></p>` : ""}
    </div></section>

    <section><h2>Hub models that use it</h2>
      ${
        p.routes.length
          ? html`<div class="card flush scroll"><table><thead><tr><th>Hub model</th><th>Model at ${p.name}</th><th>Place in the route</th></tr></thead><tbody>${p.routes.map(
              (r) => html`<tr><td><code>${r.route}</code></td><td class="small">${r.models.map((m) => html`<code>${m}</code> `)}</td>
                <td>${r.positions.map((pos) => html`<span class="badge ${pos === 1 ? "ok" : ""}">${pos === 1 ? "first choice" : `try ${pos} of ${r.of}`}</span> `)}</td></tr>`,
            )}</tbody></table></div>
            <p class="small muted">The order is set in the repo (config/config.yaml and cloudflare.yaml). The hub follows it for each call, skipping providers that are full or resting; Providers shows which ones are now.</p>`
          : html`<div class="card muted">No hub model uses ${p.name} yet.</div>`
      }
    </section>

    <section><h2>Free limits and use today</h2>
      ${
        p.limits.length
          ? html`<div class="stack">${p.limits.map(
              (r) => html`<div class="card">
              <div class="split"><div><code>${r.model}</code> <span class="small muted">resets ${r.resets}</span></div><div style="min-width:12rem">${meter(r.usedShare)}</div></div>
              <div class="small muted" style="margin:.4rem 0">Today: ${used(r.today.requests, r.rpd)} calls · ${used(r.today.tokens, r.tpd)} tokens${r.today.errors ? html` · <span style="color:var(--danger)">${n(r.today.errors)} failed</span>` : ""}</div>
              <div class="small muted">${r.note}</div>
              <form method="post" action="/limits" class="row" style="margin-top:.75rem">
                <input type="hidden" name="provider" value="${r.provider}"><input type="hidden" name="model" value="${r.model}"><input type="hidden" name="back" value="/providers/${p.slug}">
                <label class="f">Calls/min<input name="rpm" value="${r.rpm ?? ""}" style="width:6rem"></label>
                <label class="f">Calls/day<input name="rpd" value="${r.rpd ?? ""}" style="width:6rem"></label>
                <label class="f">Tokens/min<input name="tpm" value="${r.tpm ?? ""}" style="width:7rem"></label>
                <label class="f">Tokens/day<input name="tpd" value="${r.tpd ?? ""}" style="width:7rem"></label>
                <label class="f" style="flex:1;min-width:14rem">Note<input name="note" maxlength="200" value="${r.note}"></label>
                <button class="outline">Save limits</button>
              </form></div>`,
            )}</div>`
          : html`<div class="card muted">No limits recorded for ${p.name}.</div>`
      }
    </section>`,
  );
}

// ---------------------------------------------------------------- setup

export type Check = { name: string; state: "ok" | "bad" | "warn"; detail: string };

export function statusPage(admin: User, checks: Check[], ranLive: boolean): string {
  return page(
    "Setup",
    admin,
    "status",
    html`${head("Setup", "What the dashboard needs, and whether each part works. Secret values are never shown.")}
    <div class="card">${checks.map((c) => html`<div class="check"><span class="dot ${c.state}"></span><div><b>${c.name}</b><div class="small muted">${c.detail}</div></div></div>`)}</div>
    <form method="post" action="/status" class="row" style="align-items:center"><button>${ranLive ? "Run the live checks again" : "Run live checks"}</button>
      <span class="small muted">Asks Cloudflare for today's usage and sends one short test call to hub-fast (one call from your allowance).</span></form>`,
  );
}

export function notFoundPage(user: User | null): string {
  return page("Not found", user, "", html`<div class="card stack"><h1 style="margin:0">Not found</h1><p style="margin:0"><a href="/">Back to the overview</a></p></div>`);
}

// ---------------------------------------------------------------- background jobs

const JOB_TONE: Record<JobStatus, string> = { queued: "", running: "p", done: "ok", failed: "bad", cancelled: "warn" };
const JOB_WORD: Record<JobStatus, string> = { queued: "waiting", running: "running", done: "done", failed: "failed", cancelled: "cancelled" };

function jobBadge(status: JobStatus): Safe {
  return html`<span class="badge ${JOB_TONE[status]}">${JOB_WORD[status]}</span>`;
}

function jobOpen(j: Job): boolean {
  return j.status === "queued" || j.status === "running";
}

function progress(j: Job): Safe {
  const share = j.total ? (j.done + j.failed) / j.total : 0;
  const pct = Math.round(share * 100);
  return html`<div class="meter" title="${pct}% finished"><i class="${j.failed ? "warn" : ""}" style="width:${Math.max(pct, 2)}%"></i></div>
    <span class="small muted">${n(j.done)} of ${n(j.total)} done${j.failed ? html` · <span style="color:var(--danger)">${n(j.failed)} failed</span>` : ""}</span>`;
}

export type JobsView = {
  user: User;
  jobs: Job[];
  appNames: Record<string, string>;
  everyone: boolean;
  queue: boolean;
  share: number;
  origin: string;
  message?: Flash;
};

export function jobsPage(v: JobsView): string {
  const { user, jobs } = v;
  const open = jobs.filter(jobOpen);
  const waiting = open.reduce((a, j) => a + Math.max(0, j.total - j.done - j.failed), 0);
  const doneCalls = jobs.reduce((a, j) => a + j.done, 0);
  const failedCalls = jobs.reduce((a, j) => a + j.failed, 0);
  const example = `curl -s ${v.origin}/v1/jobs \\
  -H "Authorization: Bearer $HUB_KEY" -H "Content-Type: application/json" \\
  -d '{"name": "summarise", "model": "hub-json",
       "params": {"max_tokens": 800, "response_format": {"type": "json_object"}},
       "calls": [{"ref": "news-42", "messages": [{"role": "user", "content": "Summarise: ..."}]}]}'

# later (same key): progress, and each answer once it has run
curl -s ${v.origin}/v1/jobs/JOB_ID -H "Authorization: Bearer $HUB_KEY"`;
  return page(
    "Jobs",
    user,
    "jobs",
    html`${head(
      "Background jobs",
      "Apps hand the hub a batch of calls and collect the answers later, so a GitHub job doesn't sit waiting on free-tier limits. Live calls always come first.",
      user.role === "admin" ? html`<div class="tabs"><a href="/jobs" class="${v.everyone ? "" : "on"}">Mine</a><a href="/jobs?all=1" class="${v.everyone ? "on" : ""}">Everyone's</a></div>` : "",
    )}
    ${flashBox(v.message)}
    <div class="grid">
      ${stat("jobs", n(open.length), "jobs waiting or running")}
      ${stat("clock", n(waiting), "calls still to run")}
      ${stat("zap", n(doneCalls), "calls answered (jobs below)")}
      ${stat("alert", n(failedCalls), "calls that failed")}
    </div>
    <div class="card small muted">
      ${v.queue ? html`Calls run from the hub's queue, one at a time, as soon as they're sent.` : html`Calls run every 10 minutes (the hub's queue isn't set up yet; docs/jobs.md, step 1).`}
      Background calls stop once a person or app has used ${Math.round(v.share * 100)}% of today's calls, so the tutor and other live features keep the rest; they carry on after 00:00 UTC.
      Calls that hit a rate limit wait and try again (up to 5 tries). Answers are kept for a day after a job ends, and <code>hub-private</code> can't be used here.
    </div>
    <section><h2>${jobs.length ? `${jobs.length} recent ${jobs.length === 1 ? "job" : "jobs"}` : "No jobs yet"}</h2>
    ${
      jobs.length
        ? html`<div class="card flush scroll"><table>
            <thead><tr><th>Job</th><th>App</th><th>Model</th><th style="min-width:180px">Progress</th><th>State</th><th class="r">Sent</th><th></th></tr></thead>
            <tbody>${jobs.map(
              (j) => html`<tr>
                <td><a href="/jobs/${j.id}"><b>${j.name ?? "job"}</b></a><div class="small muted"><code>${j.id}</code>${v.everyone ? html` · ${j.email}` : ""}</div></td>
                <td class="small">${j.app_id ? (v.appNames[j.app_id] ?? j.app_id) : html`<span class="muted">personal key</span>`}</td>
                <td><code>${j.model}</code></td>
                <td>${progress(j)}</td>
                <td>${jobBadge(j.status)}</td>
                <td class="r small muted">${when(j.created_at)}</td>
                <td class="r">${jobOpen(j) ? html`<form method="post" action="/jobs/cancel" class="inline" data-confirm="Cancel this job? Calls that haven't started are dropped."><input type="hidden" name="id" value="${j.id}"><button class="danger sm">Cancel</button></form>` : ""}</td>
              </tr>`,
            )}</tbody></table></div>`
        : html`<div class="card muted">When an app sends a job to <code>/v1/jobs</code>, it shows here with its progress.</div>`
    }</section>
    <section><h2>Send a job</h2><div class="card stack">
      <p class="small muted" style="margin:0">Use an app key from <a href="/apps">Apps</a>. Up to 100 calls a job, all on one route; <code>ref</code> is your own id for each call and comes back with its answer.</p>
      ${codebox("job-example", example)}
    </div></section>`,
  );
}

export function jobPage(user: User, job: Job, calls: JobCall[], appName: string | null, message?: Flash): string {
  const timed = calls.filter((c) => c.ms);
  const avg = timed.length ? timed.reduce((a, c) => a + (c.ms ?? 0), 0) / timed.length : null;
  return page(
    job.name ?? "Job",
    user,
    "jobs",
    html`${head(
      job.name ?? "Job",
      html`<code>${job.id}</code> · <code>${job.model}</code> · ${appName ?? "personal key"}${user.email !== job.email ? html` · ${job.email}` : ""} · sent ${when(job.created_at)}`,
      html`<div class="row"><a class="btn outline" href="/jobs/${job.id}">Refresh</a>${
        jobOpen(job)
          ? html`<form method="post" action="/jobs/cancel" class="inline" data-confirm="Cancel this job? Calls that haven't started are dropped."><input type="hidden" name="id" value="${job.id}"><button class="danger">Cancel job</button></form>`
          : ""
      }</div>`,
    )}
    ${flashBox(message)}
    <div class="grid">
      ${stat("jobs", `${n(job.done)} / ${n(job.total)}`, "calls answered", progress(job))}
      ${stat("alert", n(job.failed), "calls failed")}
      ${stat("zap", ms(avg), "average time a call")}
      ${stat("coins", n(job.tokens_in + job.tokens_out), "tokens in and out")}
    </div>
    <p class="small muted" style="margin:0">${jobBadge(job.status)} The answers go only to the app, through the API. ${
      jobOpen(job) ? html`They're deleted a day after the job ends, or ${when(job.expires_at)} if it never does.` : html`They're deleted ${when(job.expires_at)}, or sooner if the app deletes the job.`
    }</p>
    <div class="card flush scroll"><table>
      <thead><tr><th class="r">#</th><th>Ref</th><th>State</th><th class="r">Tries</th><th class="r">Time</th><th class="r">Tokens</th><th>Answered by</th><th>Note</th></tr></thead>
      <tbody>${calls.map(
        (c) => html`<tr>
          <td class="r muted">${c.pos + 1}</td>
          <td class="small">${c.ref ?? html`<span class="muted">–</span>`}</td>
          <td>${jobBadge(c.status)}</td>
          <td class="r">${c.attempts}</td>
          <td class="r">${ms(c.ms)}</td>
          <td class="r">${c.tokens_in + c.tokens_out ? n(c.tokens_in + c.tokens_out) : "–"}</td>
          <td class="small">${c.served_by ?? ""}</td>
          <td class="small muted">${c.status === "queued" && c.error ? html`${c.error}; next try ${when(c.next_try_at)}` : c.status === "done" ? "" : (c.error ?? "")}</td>
        </tr>`,
      )}</tbody></table></div>`,
  );
}
