// Server-rendered pages. The only script is /app.js (copy buttons and confirm prompts); every action is a plain form,
// so the pages work with a strict Content-Security-Policy and nothing secret ever reaches the browser.

import type { ApiKey, Usage, User } from "./db.ts";
import type { LimitRow } from "./limits.ts";
import { ROUTES } from "./env.ts";
import type { Safe } from "./util.ts";
import { formatNumber, html } from "./util.ts";

export const CSS = `
:root{color-scheme:light dark;--bg:#f7f7fa;--card:#fff;--fg:#17171c;--muted:#686874;--line:#e3e3ea;--soft:#f0f1f6;--accent:#4553e0;--accent-soft:#eceefe;--ok:#1d8a4e;--warn:#b56a00;--bad:#c4372b;--radius:12px;--shadow:0 1px 2px rgba(20,20,40,.06),0 2px 8px rgba(20,20,40,.04)}
@media (prefers-color-scheme:dark){:root{--bg:#0f1014;--card:#17181d;--fg:#ececf1;--muted:#9a9aa6;--line:#2a2b33;--soft:#1e1f26;--accent:#8c97ff;--accent-soft:#232644;--ok:#4cc38a;--warn:#f0a73a;--bad:#ff6b5e;--shadow:none}}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;font:15px/1.55 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:var(--fg);background:var(--bg)}
a{color:var(--accent)}code,pre{font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
header.top{position:sticky;top:0;z-index:5;background:var(--card);border-bottom:1px solid var(--line)}
.bar{max-width:1080px;margin:0 auto;padding:.6rem 1rem;display:flex;align-items:center;gap:.8rem;flex-wrap:wrap}
.brand{font-weight:700;text-decoration:none;color:var(--fg);display:flex;align-items:center;gap:.45rem}
.brand i{width:22px;height:22px;border-radius:7px;background:linear-gradient(135deg,var(--accent),#9b5de5);display:inline-block}
nav.tabs{display:flex;gap:.2rem;overflow-x:auto;flex:1;scrollbar-width:none}nav.tabs::-webkit-scrollbar{display:none}
nav.tabs a{padding:.4rem .7rem;border-radius:8px;color:var(--muted);text-decoration:none;white-space:nowrap;font-weight:500}
nav.tabs a.on{background:var(--accent-soft);color:var(--accent)}nav.tabs a:hover{color:var(--fg)}
.who{display:flex;align-items:center;gap:.5rem;font-size:.85rem;color:var(--muted)}
main{max-width:1080px;margin:0 auto;padding:1.2rem 1rem 3rem}
h1{font-size:1.4rem;margin:.2rem 0 .3rem}h2{font-size:1.05rem;margin:1.8rem 0 .6rem}.lead{color:var(--muted);margin:0 0 1.2rem}
.muted{color:var(--muted)}.small{font-size:.85rem}.nowrap{white-space:nowrap}
.card{background:var(--card);border:1px solid var(--line);border-radius:var(--radius);padding:1rem;box-shadow:var(--shadow)}
.stack>*+*{margin-top:.8rem}
.grid{display:grid;gap:.8rem;grid-template-columns:repeat(auto-fit,minmax(200px,1fr))}
.stat b{display:block;font-size:1.6rem;line-height:1.2;margin:.15rem 0}
.meter{height:6px;border-radius:4px;background:var(--soft);overflow:hidden;margin:.35rem 0}.meter i{display:block;height:100%;background:var(--ok);border-radius:4px}
.meter i.warn{background:var(--warn)}.meter i.bad{background:var(--bad)}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:.55rem .6rem;border-bottom:1px solid var(--line);vertical-align:top}
th{font-weight:600;font-size:.8rem;color:var(--muted);text-transform:uppercase;letter-spacing:.03em}tr:last-child td{border-bottom:0}
td.num,th.num{text-align:right;white-space:nowrap}
.badge{display:inline-block;font-size:.72rem;font-weight:600;padding:.05rem .45rem;border-radius:999px;background:var(--soft);color:var(--muted);vertical-align:middle}
.badge.admin{background:var(--accent-soft);color:var(--accent)}.badge.off{background:#c4372b22;color:var(--bad)}.badge.ok{background:#1d8a4e22;color:var(--ok)}
.flash{border-radius:10px;padding:.7rem .9rem;margin:0 0 1rem;background:var(--accent-soft);color:var(--fg);border:1px solid var(--line)}
.flash.bad{background:#c4372b18;border-color:#c4372b55}
form.inline{display:inline}.row{display:flex;gap:.6rem;flex-wrap:wrap;align-items:end}
label.f{display:flex;flex-direction:column;gap:.25rem;font-size:.82rem;color:var(--muted);font-weight:500}
input,select,textarea{font:inherit;color:var(--fg);background:var(--card);border:1px solid var(--line);border-radius:8px;padding:.5rem .6rem;min-height:2.4rem}
input:focus,select:focus,textarea:focus{outline:2px solid var(--accent);outline-offset:0;border-color:transparent}
textarea{width:100%;min-height:7rem;resize:vertical}
button,.btn{font:inherit;font-weight:600;cursor:pointer;border-radius:8px;padding:.5rem 1rem;min-height:2.4rem;border:1px solid transparent;background:var(--accent);color:#fff;text-decoration:none;display:inline-flex;align-items:center;gap:.4rem}
button.ghost,.btn.ghost{background:transparent;color:var(--accent);border-color:var(--line)}
button.danger{background:transparent;color:var(--bad);border-color:var(--line)}
button.small{padding:.25rem .6rem;min-height:2rem;font-size:.85rem}
pre{white-space:pre-wrap;word-break:break-word;background:var(--soft);border:1px solid var(--line);border-radius:10px;padding:.8rem;margin:.4rem 0;overflow:auto}
.codebox{position:relative}.codebox button.copy{position:absolute;top:.45rem;right:.45rem}
.secret{font:14px/1.45 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;padding:.7rem;background:var(--soft);border:1px dashed var(--accent);border-radius:10px;word-break:break-all}
.users{display:grid;gap:.8rem}
.user-head{display:flex;justify-content:space-between;gap:.6rem;flex-wrap:wrap;align-items:center}
.user-head b{word-break:break-all}
details summary{cursor:pointer;color:var(--accent);font-weight:600;font-size:.9rem;margin-top:.5rem}
.check{display:flex;gap:.6rem;align-items:flex-start;padding:.55rem 0;border-bottom:1px solid var(--line)}.check:last-child{border-bottom:0}
.dot{width:10px;height:10px;border-radius:50%;margin-top:.45rem;flex:none;background:var(--muted)}.dot.ok{background:var(--ok)}.dot.bad{background:var(--bad)}.dot.warn{background:var(--warn)}
.days{display:flex;gap:.35rem;align-items:flex-end;height:70px;margin-top:.5rem}.days div{flex:1;display:flex;flex-direction:column;align-items:center;gap:.2rem;height:100%;justify-content:flex-end}
.days span.b{width:100%;max-width:34px;background:var(--accent);border-radius:4px 4px 0 0;min-height:2px;opacity:.85}.days small{font-size:.7rem;color:var(--muted)}
.signin{max-width:420px;margin:12vh auto;text-align:center}.signin .card{padding:2rem 1.5rem}
@media (max-width:640px){h1{font-size:1.2rem}.who .email{display:none}main{padding:1rem .75rem 3rem}.hide-sm{display:none}}
`;

export const APP_JS = `
document.addEventListener("click", function (e) {
  var b = e.target.closest && e.target.closest("button.copy");
  if (!b) return;
  e.preventDefault();
  var el = document.getElementById(b.getAttribute("data-copy"));
  if (!el || !navigator.clipboard) return;
  navigator.clipboard.writeText(el.textContent.trim()).then(function () {
    var t = b.textContent; b.textContent = "Copied"; setTimeout(function () { b.textContent = t; }, 1500);
  });
});
document.addEventListener("submit", function (e) {
  var q = e.target.getAttribute("data-confirm");
  if (q && !window.confirm(q)) e.preventDefault();
});
`;

export type Flash = { text: string; bad?: boolean };

export function page(title: string, user: User | null, active: string, body: Safe, flash?: Flash): string {
  const tab = (href: string, name: string, label: string) => html`<a href="${href}" class="${active === name ? "on" : ""}">${label}</a>`;
  const header = user
    ? html`<header class="top"><div class="bar">
        <a class="brand" href="/"><i></i>LLM hub</a>
        <nav class="tabs">
          ${tab("/", "overview", "Overview")}${tab("/playground", "playground", "Playground")}${tab("/keys", "keys", "My keys")}
          ${user.role === "admin" ? html`${tab("/users", "users", "Users")}${tab("/limits", "limits", "Limits")}${tab("/status", "status", "Setup")}` : ""}
        </nav>
        <div class="who"><span class="email">${user.email}</span>${user.role === "admin" ? html`<span class="badge admin">admin</span>` : ""}
          <form class="inline" method="post" action="/auth/logout"><button class="ghost small">Sign out</button></form></div>
      </div></header>`
    : "";
  return `<!doctype html>${html`<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex"><title>${title} · LLM hub</title><link rel="stylesheet" href="/style.css"><script src="/app.js" defer></script></head>
<body>${header}<main>${flash ? html`<div class="flash ${flash.bad ? "bad" : ""}" role="status">${flash.text}</div>` : ""}${body}</main></body></html>`}`;
}

export function lockedPage(): string {
  return page(
    "Not set up",
    null,
    "",
    html`<div class="signin"><div class="card"><h1>LLM hub</h1>
      <p class="muted">This dashboard isn't set up yet, so it's locked. The steps are in docs/dashboard.md in the LLM-hub repo.</p></div></div>`,
  );
}

export function signInPage(reason?: string): string {
  return page(
    "Sign in",
    null,
    "",
    html`<div class="signin"><div class="card stack">
      <h1>LLM hub</h1>
      <p class="muted">One place for the hub's models: your calls, your keys, and how much of the free limits is left.</p>
      ${reason ? html`<div class="flash bad">${reason}</div>` : ""}
      <p><a class="btn" href="/auth/login">Sign in with Google</a></p>
      <p class="muted small">Only Google accounts an admin has added can get in.</p>
    </div></div>`,
  );
}

function meter(share: number | null): Safe {
  if (share === null) return html`<span class="muted small">limit unknown</span>`;
  const pct = Math.round(share * 100);
  const cls = pct >= 90 ? "bad" : pct >= 70 ? "warn" : "";
  return html`<div class="meter" title="${pct}% used"><i class="${cls}" style="width:${Math.max(pct, 2)}%"></i></div><span class="small muted">${pct}% used</span>`;
}

function used(n: number, limit: number | null): Safe {
  return limit === null
    ? html`${formatNumber(n)} <span class="muted">/ ?</span>`
    : html`${formatNumber(n)} <span class="muted">/ ${formatNumber(limit)}</span>`;
}

function days(history: (Usage & { day: string })[]): Safe {
  const max = Math.max(1, ...history.map((h) => h.requests));
  return html`<div class="days">${history.map(
    (h) => html`<div title="${h.day}: ${h.requests} calls"><small>${h.requests || ""}</small><span class="b" style="height:${Math.round((h.requests / max) * 48) + 2}px"></span><small>${h.day.slice(8)}</small></div>`,
  )}</div>`;
}

export function overviewPage(opts: {
  user: User;
  rows: LimitRow[];
  mine: Usage;
  history: (Usage & { day: string })[];
  hubToday: { requests: number; tokens: number; errors: number };
  analyticsError: string | null;
  models: string[];
  origin: string;
  setupGaps: string[];
}): string {
  const { user, rows, mine, hubToday } = opts;
  const left = Math.max(0, user.daily_requests - mine.requests);
  const share = user.daily_requests ? Math.min(1, mine.requests / user.daily_requests) : 1;
  return page(
    "Overview",
    user,
    "overview",
    html`<h1>Overview</h1>
    <p class="lead">Your calls today, and how much of each provider's free limit is left.</p>
    ${opts.setupGaps.length && user.role === "admin"
      ? html`<div class="flash bad">Setup isn't finished: ${opts.setupGaps.join(", ")}. See <a href="/status">Setup</a>.</div>`
      : ""}
    <div class="grid">
      <div class="card stat"><span class="muted small">Your calls left today</span><b>${formatNumber(left)}</b>${meter(share)}<span class="small muted">of ${formatNumber(user.daily_requests)} a day · resets 5:30 AM IST</span></div>
      <div class="card stat"><span class="muted small">Your tokens today</span><b>${formatNumber(mine.tokens_in + mine.tokens_out)}</b><span class="small muted">${formatNumber(mine.requests)} calls, ${formatNumber(mine.errors)} failed</span></div>
      <div class="card stat"><span class="muted small">Hub calls today, everyone</span><b>${opts.analyticsError ? "–" : formatNumber(hubToday.requests)}</b><span class="small muted">${opts.analyticsError ? "usage numbers unavailable" : `${formatNumber(hubToday.tokens)} tokens, ${formatNumber(hubToday.errors)} errors`}</span></div>
      <div class="card stat"><span class="muted small">Your last 7 days</span>${days(opts.history)}</div>
    </div>

    <h2>Get started</h2>
    <div class="card stack">
      <p style="margin:0">Try a model on the <a href="/playground">Playground</a>, or <a href="/keys">make a key</a> and call the hub from your own code. It works with any OpenAI-compatible client at:</p>
      <div class="codebox"><pre id="base">${opts.origin}/v1</pre><button class="copy ghost small" data-copy="base">Copy</button></div>
      <p class="small muted" style="margin:0">Models open to you: ${opts.models.map((m, i) => html`${i ? ", " : ""}<code>${m}</code>`)}</p>
    </div>

    <h2>Free limits left</h2>
    ${opts.analyticsError ? html`<div class="flash bad">Couldn't read usage from Cloudflare: ${opts.analyticsError}.${user.role === "admin" ? html` <a href="/status">Setup</a> says how to fix it.` : ""}</div>` : ""}
    <div class="card scroll" style="padding:.3rem .4rem">
    <table>
      <thead><tr><th>Provider and model</th><th class="hide-sm">Used by</th><th class="num">Calls today</th><th class="num">Tokens today</th><th class="num">Last minute</th><th>Used</th></tr></thead>
      <tbody>${rows.map(
        (r) => html`<tr>
          <td><b>${r.provider}</b> ${r.edited ? html`<span class="badge" title="edited by ${r.edited.by}">edited</span>` : ""}<br><code>${r.model}</code>
            <div class="small muted">${r.note}</div>
            <div class="small"><a href="${r.console}" rel="noreferrer">Provider's own numbers</a> · resets ${r.resets}</div></td>
          <td class="small hide-sm">${r.routes.join(", ")}</td>
          <td class="num">${used(r.today.requests, r.rpd)}${r.requestsLeft !== null ? html`<br><span class="small muted">${formatNumber(r.requestsLeft)} left</span>` : ""}</td>
          <td class="num">${used(r.today.tokens, r.tpd)}${r.tokensLeft !== null ? html`<br><span class="small muted">${formatNumber(r.tokensLeft)} left</span>` : ""}</td>
          <td class="num">${used(r.lastMinute.requests, r.rpm)}<br><span class="small muted">calls</span></td>
          <td style="min-width:110px">${meter(r.usedShare)}${r.today.errors ? html`<div class="small" style="color:var(--bad)">${r.today.errors} errors</div>` : ""}</td>
        </tr>`,
      )}</tbody>
    </table></div>
    <p class="small muted">Counts are calls through the hub's gateways since 00:00 UTC (5:30 AM IST), from Cloudflare's analytics, which samples, so
    small differences are normal. Calls made with the same provider keys outside the gateways aren't counted, and Gemini's day starts at
    midnight Pacific time. "?" means the provider doesn't publish that limit${user.role === "admin" ? html`: copy it from the provider's own numbers onto the <a href="/limits">Limits</a> page` : ""}.</p>`,
  );
}

export function keysPage(user: User, keys: ApiKey[], origin: string, newKey?: string, message?: Flash): string {
  const live = keys.filter((k) => !k.revoked_at);
  return page(
    "My keys",
    user,
    "keys",
    html`<h1>My keys</h1>
    <p class="lead">A key lets your scripts and apps call the hub. Calls count against your ${formatNumber(user.daily_requests)} a day.</p>
    ${newKey
      ? html`<div class="card stack" style="border-color:var(--accent)">
          <b>Your new key. Copy it now: it won't be shown again.</b>
          <div class="secret" id="newkey">${newKey}</div>
          <div><button class="copy" data-copy="newkey">Copy key</button></div>
        </div>`
      : ""}
    <div class="card" style="margin-top:1rem">
      <form method="post" action="/keys" class="row">
        <label class="f" style="flex:1;min-width:12rem">Name it after where you'll use it<input name="name" required maxlength="40" placeholder="laptop script"></label>
        <button>Make a key</button>
      </form>
    </div>
    <h2>Your keys</h2>
    <div class="card scroll" style="padding:.3rem .4rem"><table>
      <thead><tr><th>Name</th><th>Starts with</th><th class="hide-sm">Made</th><th>Last used</th><th></th></tr></thead>
      <tbody>${live.length
        ? live.map(
            (k) => html`<tr><td>${k.name}</td><td><code>${k.prefix}…</code></td><td class="small hide-sm nowrap">${k.created_at.slice(0, 10)}</td>
              <td class="small nowrap">${k.last_used_at ? `${k.last_used_at.slice(0, 16).replace("T", " ")} UTC` : "never"}</td>
              <td class="num"><form class="inline" method="post" action="/keys/revoke" data-confirm="Revoke this key? Apps using it stop working at once."><input type="hidden" name="id" value="${k.id}"><button class="danger small">Revoke</button></form></td></tr>`,
          )
        : html`<tr><td colspan="5" class="muted">No keys yet.</td></tr>`}</tbody>
    </table></div>
    <h2>Calling the hub</h2>
    <div class="card stack">
      <span class="small muted">curl</span>
      <div class="codebox"><pre id="curl">curl ${origin}/v1/chat/completions \\
  -H "Authorization: Bearer $HUB_KEY" -H "Content-Type: application/json" \\
  -d '{"model":"hub-fast","messages":[{"role":"user","content":"Say hello"}]}'</pre><button class="copy ghost small" data-copy="curl">Copy</button></div>
      <span class="small muted">Python (openai package)</span>
      <div class="codebox"><pre id="py">import os
from openai import OpenAI
client = OpenAI(base_url="${origin}/v1", api_key=os.environ["HUB_KEY"])
reply = client.chat.completions.create(model="hub-fast", messages=[{"role": "user", "content": "Say hello"}])
print(reply.choices[0].message.content)</pre><button class="copy ghost small" data-copy="py">Copy</button></div>
      <p class="small muted" style="margin:0">Models: ${Object.keys(ROUTES).join(", ")}. hub-private only if an admin opened it for you.</p>
    </div>`,
    message,
  );
}

export function playgroundPage(
  user: User,
  models: string[],
  form: { model: string; system: string; prompt: string },
  result?: { ok: boolean; text: string; meta: string },
): string {
  return page(
    "Playground",
    user,
    "playground",
    html`<h1>Playground</h1>
    <p class="lead">Try a model name. Each try counts as one of your calls for today.</p>
    <form method="post" action="/playground" class="card stack">
      <label class="f">Model<select name="model">${models.map(
        (m) => html`<option value="${m}" ${m === form.model ? html`selected` : ""}>${m}: ${ROUTES[m]?.label ?? ""}</option>`,
      )}</select></label>
      <label class="f">Instructions (optional)<input name="system" maxlength="2000" value="${form.system}" placeholder="You are a helpful assistant."></label>
      <label class="f">Message<textarea name="prompt" required maxlength="8000" placeholder="Ask something">${form.prompt}</textarea></label>
      <div><button>Send</button></div>
    </form>
    ${result
      ? html`<h2>${result.ok ? "Answer" : "It didn't work"}</h2>
        <div class="card"><div class="codebox"><pre id="answer">${result.text}</pre>${result.ok ? html`<button class="copy ghost small" data-copy="answer">Copy</button>` : ""}</div>
        <p class="small muted" style="margin:.4rem 0 0">${result.meta}</p></div>`
      : ""}`,
  );
}

export type UserRow = User & Usage & { keys: number };

export function usersPage(admin: User, users: UserRow[], log: { at: string; actor: string; action: string; detail: string }[], message?: Flash): string {
  return page(
    "Users",
    admin,
    "users",
    html`<h1>Users</h1>
    <p class="lead">People on this list sign in with their own Google account and get their own keys and daily allowance. All calls run on your provider accounts.</p>
    <div class="card stack">
      <b>Add someone</b>
      <form method="post" action="/users/add" class="row">
        <label class="f" style="flex:2;min-width:14rem">Google email<input type="email" name="email" required maxlength="254" placeholder="name@gmail.com" autocomplete="off"></label>
        <label class="f">Role<select name="role"><option value="member">member</option><option value="admin">admin</option></select></label>
        <label class="f">Calls a day<input type="number" name="daily_requests" min="0" max="100000" value="200" style="width:7rem"></label>
        <label class="f">Private model<select name="private_access"><option value="0">no</option><option value="1">yes</option></select></label>
        <button>Add</button>
      </form>
      <p class="small muted" style="margin:0">Nothing is sent to them: tell them the dashboard's address yourself. Admins can also add people and change limits.</p>
    </div>
    <h2>${users.length} ${users.length === 1 ? "person" : "people"}</h2>
    <div class="users">${users.map((u) => {
      const share = u.daily_requests ? Math.min(1, u.requests / u.daily_requests) : 1;
      const isMe = u.email === admin.email;
      return html`<div class="card">
        <div class="user-head">
          <div><b>${u.email}</b> <span class="badge ${u.role === "admin" ? "admin" : ""}">${u.role}</span>${u.disabled ? html` <span class="badge off">off</span>` : ""}${u.private_access ? html` <span class="badge">private model</span>` : ""}${isMe ? html` <span class="badge ok">you</span>` : ""}
            <div class="small muted">Added ${u.added_at.slice(0, 10)} by ${u.added_by ?? "?"} · ${u.last_seen_at ? `last signed in ${u.last_seen_at.slice(0, 16).replace("T", " ")} UTC` : "hasn't signed in yet"}</div></div>
          <div class="small" style="min-width:160px">${formatNumber(u.requests)} of ${formatNumber(u.daily_requests)} calls today${meter(share)}<span class="muted">${u.keys} ${u.keys === 1 ? "key" : "keys"}</span></div>
        </div>
        <details><summary>Change</summary>
          <form method="post" action="/users/update" class="row" style="margin-top:.6rem">
            <input type="hidden" name="email" value="${u.email}">
            <label class="f">Role<select name="role"><option value="member" ${u.role === "member" ? html`selected` : ""}>member</option><option value="admin" ${u.role === "admin" ? html`selected` : ""}>admin</option></select></label>
            <label class="f">Calls a day<input type="number" name="daily_requests" min="0" max="100000" value="${u.daily_requests}" style="width:7rem"></label>
            <label class="f">Private model<select name="private_access"><option value="0" ${u.private_access ? "" : html`selected`}>no</option><option value="1" ${u.private_access ? html`selected` : ""}>yes</option></select></label>
            <label class="f">Access<select name="disabled"><option value="0" ${u.disabled ? "" : html`selected`}>on</option><option value="1" ${u.disabled ? html`selected` : ""}>off</option></select></label>
            <button class="ghost">Save</button>
          </form>
          ${isMe
            ? ""
            : html`<div class="row" style="margin-top:.6rem">
              ${u.keys ? html`<form method="post" action="/users/revoke-keys" data-confirm="Revoke all of ${u.email}'s keys?"><input type="hidden" name="email" value="${u.email}"><button class="danger small">Revoke their keys</button></form>` : ""}
              <form method="post" action="/users/remove" data-confirm="Remove ${u.email}? Their keys stop working at once."><input type="hidden" name="email" value="${u.email}"><button class="danger small">Remove</button></form>
            </div>`}
        </details>
      </div>`;
    })}</div>
    <h2>Recent changes</h2>
    <div class="card scroll" style="padding:.3rem .4rem"><table><tbody>${log.length
      ? log.map(
          (a) => html`<tr><td class="small nowrap">${a.at.slice(0, 16).replace("T", " ")} UTC</td><td class="small">${a.actor}</td><td class="small"><code>${a.action}</code> ${a.detail}</td></tr>`,
        )
      : html`<tr><td class="muted">Nothing yet.</td></tr>`}</tbody></table></div>`,
    message,
  );
}

export function limitsPage(admin: User, rows: LimitRow[], message?: Flash): string {
  return page(
    "Limits",
    admin,
    "limits",
    html`<h1>Provider limits</h1>
    <p class="lead">Free limits change often. When a provider's own page shows other numbers, put them here. Blank means unknown; you can write <code>14.4k</code> or <code>1m</code>.</p>
    <div class="stack">${rows.map(
      (r) => html`<div class="card">
        <b>${r.provider}</b> <code>${r.model}</code> ${r.edited ? html`<span class="small muted">edited by ${r.edited.by}, ${r.edited.at.slice(0, 10)}</span>` : html`<span class="small muted">published numbers, read 2026-12-21</span>`}
        <div class="small"><a href="${r.source}" rel="noreferrer">Provider's limits page</a> · <a href="${r.console}" rel="noreferrer">your limits in the provider's console</a></div>
        <form method="post" action="/limits" class="row" style="margin-top:.6rem">
          <input type="hidden" name="provider" value="${r.provider}"><input type="hidden" name="model" value="${r.model}">
          <label class="f">Calls/min<input name="rpm" value="${r.rpm ?? ""}" style="width:6rem"></label>
          <label class="f">Calls/day<input name="rpd" value="${r.rpd ?? ""}" style="width:6rem"></label>
          <label class="f">Tokens/min<input name="tpm" value="${r.tpm ?? ""}" style="width:7rem"></label>
          <label class="f">Tokens/day<input name="tpd" value="${r.tpd ?? ""}" style="width:7rem"></label>
          <label class="f" style="flex:1;min-width:14rem">Note<input name="note" maxlength="200" value="${r.note}"></label>
          <button class="ghost">Save</button>
        </form>
      </div>`,
    )}</div>`,
    message,
  );
}

export type Check = { name: string; state: "ok" | "bad" | "warn"; detail: string };

export function statusPage(admin: User, checks: Check[], ranLive: boolean): string {
  return page(
    "Setup",
    admin,
    "status",
    html`<h1>Setup</h1>
    <p class="lead">What the dashboard needs, and whether each part works. Secret values are never shown.</p>
    <div class="card">${checks.map(
      (c) => html`<div class="check"><span class="dot ${c.state}"></span><div><b>${c.name}</b><div class="small muted">${c.detail}</div></div></div>`,
    )}</div>
    <form method="post" action="/status" class="row" style="margin-top:1rem"><button>${ranLive ? "Run the live checks again" : "Run live checks"}</button>
      <span class="small muted">Asks Cloudflare for today's usage and sends one short test call to hub-fast (one call from your allowance).</span></form>`,
  );
}

export function notFoundPage(user: User | null): string {
  return page("Not found", user, "", html`<div class="card"><h1>Not found</h1><p><a href="/">Back to the overview</a></p></div>`);
}
