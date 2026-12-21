// Server-rendered pages. No scripts: every action is a plain form, so the pages work with a strict
// Content-Security-Policy and nothing secret ever reaches the browser.

import type { ApiKey, Usage, User } from "./db.ts";
import type { LimitRow } from "./limits.ts";
import { ROUTES } from "./env.ts";
import type { Safe } from "./util.ts";
import { formatNumber, html } from "./util.ts";

export const CSS = `
:root{color-scheme:light dark;--fg:#1d1d1f;--muted:#6e6e73;--line:#d9d9de;--panel:#f6f6f8;--accent:#3a5bd9;--ok:#1f8a4c;--warn:#b26a00;--bad:#c0392b}
@media (prefers-color-scheme:dark){:root{--fg:#ececf0;--muted:#a0a0a8;--line:#3a3a40;--panel:#1e1e22;--accent:#8aa2ff;--ok:#4cc38a;--warn:#f0a73a;--bad:#ff6b5e}}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:var(--fg);background:Canvas}
header{display:flex;gap:1rem;align-items:center;flex-wrap:wrap;padding:.8rem 1.2rem;border-bottom:1px solid var(--line)}
header strong{margin-right:auto}nav a{margin-right:.9rem;color:var(--fg);text-decoration:none}nav a.on{color:var(--accent);font-weight:600}
main{max-width:1050px;margin:0 auto;padding:1.2rem}h1{font-size:1.35rem;margin:.2rem 0 1rem}h2{font-size:1.05rem;margin:1.6rem 0 .6rem}
.muted{color:var(--muted)}.small{font-size:.85rem}table{width:100%;border-collapse:collapse;margin:.4rem 0}th,td{text-align:left;padding:.45rem .5rem;border-bottom:1px solid var(--line);vertical-align:top}
th{font-weight:600;font-size:.85rem;color:var(--muted)}td.num,th.num{text-align:right;white-space:nowrap}
.panel{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:1rem;margin:.8rem 0}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:.8rem}.card{background:var(--panel);border:1px solid var(--line);border-radius:10px;padding:.8rem}
.card b{display:block;font-size:1.4rem}.bar{height:6px;border-radius:3px;background:var(--line);overflow:hidden;min-width:80px}.bar i{display:block;height:100%;background:var(--ok)}
.bar i.warn{background:var(--warn)}.bar i.bad{background:var(--bad)}
form.inline{display:inline}input,select,textarea,button{font:inherit;color:inherit}input,select,textarea{background:Canvas;border:1px solid var(--line);border-radius:6px;padding:.35rem .5rem}
textarea{width:100%;min-height:8rem}button{background:var(--accent);color:#fff;border:0;border-radius:6px;padding:.4rem .9rem;cursor:pointer}button.plain{background:transparent;color:var(--accent);border:1px solid var(--line)}
button.danger{background:transparent;color:var(--bad);border:1px solid var(--line)}.row{display:flex;gap:.6rem;flex-wrap:wrap;align-items:end}.row label{display:flex;flex-direction:column;font-size:.85rem;gap:.2rem}
.flash{border-left:4px solid var(--accent);padding:.6rem .8rem;background:var(--panel);margin:.6rem 0}.flash.bad{border-color:var(--bad)}
code,pre{font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace}pre{white-space:pre-wrap;background:var(--panel);border:1px solid var(--line);border-radius:8px;padding:.8rem;overflow:auto}
.signin{max-width:420px;margin:12vh auto;text-align:center}.signin a.btn{display:inline-block;background:var(--accent);color:#fff;padding:.6rem 1.2rem;border-radius:8px;text-decoration:none}
.tag{display:inline-block;font-size:.75rem;padding:0 .4rem;border:1px solid var(--line);border-radius:4px;color:var(--muted)}
`;

export function page(title: string, user: User | null, active: string, body: Safe, flash?: { text: string; bad?: boolean }): string {
  const nav = user
    ? html`<nav>
        <a href="/" class="${active === "overview" ? "on" : ""}">Overview</a>
        <a href="/playground" class="${active === "playground" ? "on" : ""}">Playground</a>
        <a href="/keys" class="${active === "keys" ? "on" : ""}">My keys</a>
        ${user.role === "admin"
          ? html`<a href="/users" class="${active === "users" ? "on" : ""}">Users</a><a href="/limits" class="${active === "limits" ? "on" : ""}">Limits</a>`
          : ""}
      </nav>
      <span class="muted small">${user.email}</span>
      <form class="inline" method="post" action="/auth/logout"><button class="plain">Sign out</button></form>`
    : "";
  return `<!doctype html>${html`<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · LLM hub</title><link rel="stylesheet" href="/style.css"></head>
<body>${user ? html`<header><strong>LLM hub</strong>${nav}</header>` : ""}
<main>${flash ? html`<div class="flash ${flash.bad ? "bad" : ""}">${flash.text}</div>` : ""}${body}</main></body></html>`}`;
}

export function signInPage(reason?: string): string {
  return page(
    "Sign in",
    null,
    "",
    html`<div class="signin">
      <h1>LLM hub</h1>
      <p class="muted">Free model limits, your usage and the people who can use the hub.</p>
      ${reason ? html`<div class="flash bad">${reason}</div>` : ""}
      <p><a class="btn" href="/auth/login">Sign in with Google</a></p>
      <p class="muted small">Only Google accounts an admin has added can get in.</p>
    </div>`,
  );
}

function share(row: LimitRow): Safe {
  if (row.usedShare === null) return html`<span class="muted small">limit unknown</span>`;
  const pct = Math.round(row.usedShare * 100);
  const cls = pct >= 90 ? "bad" : pct >= 70 ? "warn" : "";
  return html`<div class="bar" title="${pct}% used"><i class="${cls}" style="width:${pct}%"></i></div><span class="small muted">${pct}% used</span>`;
}

function limitCell(used: number, limit: number | null): Safe {
  return limit === null
    ? html`${formatNumber(used)} <span class="muted">/ ?</span>`
    : html`${formatNumber(used)} <span class="muted">/ ${formatNumber(limit)}</span>`;
}

export function overviewPage(opts: {
  user: User;
  rows: LimitRow[];
  mine: Usage;
  hubToday: { requests: number; tokens: number; errors: number };
  analyticsError: string | null;
  models: string[];
}): string {
  const { user, rows, mine, hubToday } = opts;
  const left = Math.max(0, user.daily_requests - mine.requests);
  return page(
    "Overview",
    user,
    "overview",
    html`<h1>Overview</h1>
    <div class="cards">
      <div class="card"><span class="muted small">Your calls left today</span><b>${formatNumber(left)}</b><span class="small muted">of ${formatNumber(user.daily_requests)}, resets 00:00 UTC (5:30 AM IST)</span></div>
      <div class="card"><span class="muted small">Your tokens today</span><b>${formatNumber(mine.tokens_in + mine.tokens_out)}</b><span class="small muted">${formatNumber(mine.errors)} failed calls</span></div>
      <div class="card"><span class="muted small">Hub calls today, all apps</span><b>${formatNumber(hubToday.requests)}</b><span class="small muted">${formatNumber(hubToday.tokens)} tokens, ${formatNumber(hubToday.errors)} errors</span></div>
      <div class="card"><span class="muted small">Models open to you</span><b>${opts.models.length}</b><span class="small muted">${opts.models.join(", ")}</span></div>
    </div>

    <h2>Free limits left</h2>
    ${opts.analyticsError ? html`<div class="flash bad">Couldn't read usage from Cloudflare: ${opts.analyticsError}. Limits below show no usage.</div>` : ""}
    <table>
      <thead><tr><th>Provider and model</th><th>Used by</th><th class="num">Calls today</th><th class="num">Tokens today</th><th class="num">Last minute</th><th>Used</th></tr></thead>
      <tbody>${rows.map(
        (r) => html`<tr>
          <td><b>${r.provider}</b><br><code>${r.model}</code>${r.edited ? html` <span class="tag" title="edited by ${r.edited.by}">edited</span>` : ""}
            <div class="small muted">${r.note}</div>
            <div class="small"><a href="${r.console}">Provider's own numbers</a> · resets ${r.resets}</div></td>
          <td class="small">${r.routes.join(", ")}</td>
          <td class="num">${limitCell(r.today.requests, r.rpd)}${r.requestsLeft !== null ? html`<br><span class="small muted">${formatNumber(r.requestsLeft)} left</span>` : ""}</td>
          <td class="num">${limitCell(r.today.tokens, r.tpd)}${r.tokensLeft !== null ? html`<br><span class="small muted">${formatNumber(r.tokensLeft)} left</span>` : ""}</td>
          <td class="num">${limitCell(r.lastMinute.requests, r.rpm)} calls<br><span class="small muted">${limitCell(r.lastMinute.tokens, r.tpm)} tokens</span></td>
          <td>${share(r)}${r.today.errors ? html`<div class="small" style="color:var(--bad)">${r.today.errors} errors</div>` : ""}</td>
        </tr>`,
      )}</tbody>
    </table>
    <p class="small muted">Counts are calls through the llm-hub and llm-hub-private gateways since 00:00 UTC, from Cloudflare's analytics
    (sampled, so they can differ a little). Calls made with the same provider keys outside the gateways aren't counted, and Gemini's day
    starts at midnight Pacific time. "?" means the provider doesn't publish that limit for this model: check the provider's own numbers${
      user.role === "admin" ? html`, then set it on the <a href="/limits">Limits</a> page` : ""
    }.</p>`,
  );
}

export function keysPage(user: User, keys: ApiKey[], origin: string, newKey?: string, message?: { text: string; bad?: boolean }): string {
  const live = keys.filter((k) => !k.revoked_at);
  return page(
    "My keys",
    user,
    "keys",
    html`<h1>My keys</h1>
    ${newKey
      ? html`<div class="panel"><b>Your new key.</b> Copy it now: it won't be shown again.<pre>${newKey}</pre></div>`
      : ""}
    <p>A key lets your scripts and apps call the hub through this dashboard. Calls count against your ${formatNumber(user.daily_requests)} a day.</p>
    <form method="post" action="/keys" class="row">
      <label>Name<input name="name" required maxlength="40" placeholder="laptop script"></label>
      <button>Make a key</button>
    </form>
    <table>
      <thead><tr><th>Name</th><th>Starts with</th><th>Made</th><th>Last used</th><th></th></tr></thead>
      <tbody>${live.length
        ? live.map(
            (k) => html`<tr><td>${k.name}</td><td><code>${k.prefix}…</code></td><td class="small">${k.created_at.slice(0, 16).replace("T", " ")} UTC</td>
              <td class="small">${k.last_used_at ? `${k.last_used_at.slice(0, 16).replace("T", " ")} UTC` : "never"}</td>
              <td><form class="inline" method="post" action="/keys/revoke"><input type="hidden" name="id" value="${k.id}"><button class="danger">Revoke</button></form></td></tr>`,
          )
        : html`<tr><td colspan="5" class="muted">No keys yet.</td></tr>`}</tbody>
    </table>
    <h2>Calling the hub with a key</h2>
    <pre>curl ${origin}/v1/chat/completions \\
  -H "Authorization: Bearer $HUB_KEY" -H "Content-Type: application/json" \\
  -d '{"model":"hub-fast","messages":[{"role":"user","content":"Say hello"}]}'</pre>
    <p class="small muted">Any OpenAI-compatible client works with base URL <code>${origin}/v1</code>. Models: ${Object.keys(ROUTES).join(", ")} (hub-private only if an admin opened it for you).</p>`,
    message,
  );
}

export function playgroundPage(user: User, models: string[], form: { model: string; prompt: string }, result?: { ok: boolean; text: string; meta: string }): string {
  return page(
    "Playground",
    user,
    "playground",
    html`<h1>Playground</h1>
    <p class="muted">Try a model name. Each try counts as one of your calls for today.</p>
    <form method="post" action="/playground">
      <div class="row"><label>Model<select name="model">${models.map(
        (m) => html`<option value="${m}" ${m === form.model ? html`selected` : ""}>${m}: ${ROUTES[m]?.label ?? ""}</option>`,
      )}</select></label></div>
      <p><textarea name="prompt" required maxlength="8000" placeholder="Ask something">${form.prompt}</textarea></p>
      <button>Send</button>
    </form>
    ${result
      ? html`<h2>${result.ok ? "Answer" : "It didn't work"}</h2><pre>${result.text}</pre><p class="small muted">${result.meta}</p>`
      : ""}`,
  );
}

export type UserRow = User & Usage & { keys: number };

export function usersPage(admin: User, users: UserRow[], log: { at: string; actor: string; action: string; detail: string }[], message?: { text: string; bad?: boolean }): string {
  return page(
    "Users",
    admin,
    "users",
    html`<h1>Users</h1>
    <div class="panel">
      <b>Add someone</b>
      <p class="small muted">They sign in with this Google account. Nothing is sent to them: tell them the dashboard's address yourself.</p>
      <form method="post" action="/users/add" class="row">
        <label>Google email<input type="email" name="email" required maxlength="254" placeholder="name@gmail.com"></label>
        <label>Role<select name="role"><option value="member">member</option><option value="admin">admin</option></select></label>
        <label>Calls a day<input type="number" name="daily_requests" min="0" max="100000" value="200"></label>
        <label>Private model<select name="private_access"><option value="0">no</option><option value="1">yes</option></select></label>
        <button>Add</button>
      </form>
    </div>
    <table>
      <thead><tr><th>Email</th><th>Role</th><th class="num">Calls a day</th><th>Private</th><th class="num">Used today</th><th class="num">Keys</th><th></th></tr></thead>
      <tbody>${users.map(
        (u) => html`<tr>
          <td>${u.email}${u.disabled ? html` <span class="tag">off</span>` : ""}<div class="small muted">added by ${u.added_by ?? "?"} ${u.added_at.slice(0, 10)}</div></td>
          <td colspan="3">
            <form method="post" action="/users/update" class="row">
              <input type="hidden" name="email" value="${u.email}">
              <select name="role"><option value="member" ${u.role === "member" ? html`selected` : ""}>member</option><option value="admin" ${u.role === "admin" ? html`selected` : ""}>admin</option></select>
              <input type="number" name="daily_requests" min="0" max="100000" value="${u.daily_requests}" style="width:6rem">
              <select name="private_access"><option value="0" ${u.private_access ? "" : html`selected`}>no</option><option value="1" ${u.private_access ? html`selected` : ""}>yes</option></select>
              <select name="disabled"><option value="0" ${u.disabled ? "" : html`selected`}>on</option><option value="1" ${u.disabled ? html`selected` : ""}>off</option></select>
              <button class="plain">Save</button>
            </form>
          </td>
          <td class="num">${formatNumber(u.requests)}<br><span class="small muted">${formatNumber(u.tokens_in + u.tokens_out)} tokens</span></td>
          <td class="num">${u.keys}</td>
          <td>${u.email === admin.email
            ? html`<span class="small muted">you</span>`
            : html`<form class="inline" method="post" action="/users/remove"><input type="hidden" name="email" value="${u.email}"><button class="danger">Remove</button></form>`}</td>
        </tr>`,
      )}</tbody>
    </table>
    <p class="small muted">Removing someone signs them out at their next page and revokes their keys. "Off" keeps them on the list but locked out.</p>
    <h2>Recent changes</h2>
    <table><tbody>${log.map(
      (a) => html`<tr><td class="small">${a.at.slice(0, 16).replace("T", " ")} UTC</td><td class="small">${a.actor}</td><td class="small"><code>${a.action}</code> ${a.detail}</td></tr>`,
    )}</tbody></table>`,
    message,
  );
}

export function limitsPage(admin: User, rows: LimitRow[], message?: { text: string; bad?: boolean }): string {
  return page(
    "Limits",
    admin,
    "limits",
    html`<h1>Provider limits</h1>
    <p>Free limits change often. When a provider's own page shows other numbers, put them here. Blank means unknown. You can write <code>14.4k</code> or <code>1m</code>.</p>
    ${rows.map(
      (r) => html`<div class="panel">
        <b>${r.provider}</b> <code>${r.model}</code> ${r.edited ? html`<span class="small muted">edited by ${r.edited.by}, ${r.edited.at.slice(0, 10)}</span>` : html`<span class="small muted">published numbers, read 2026-12-21</span>`}
        <div class="small"><a href="${r.source}">Provider's limits page</a> · <a href="${r.console}">your limits in the provider's console</a></div>
        <form method="post" action="/limits" class="row" style="margin-top:.5rem">
          <input type="hidden" name="provider" value="${r.provider}"><input type="hidden" name="model" value="${r.model}">
          <label>Calls/min<input name="rpm" value="${r.rpm ?? ""}" style="width:6rem"></label>
          <label>Calls/day<input name="rpd" value="${r.rpd ?? ""}" style="width:6rem"></label>
          <label>Tokens/min<input name="tpm" value="${r.tpm ?? ""}" style="width:7rem"></label>
          <label>Tokens/day<input name="tpd" value="${r.tpd ?? ""}" style="width:7rem"></label>
          <label style="flex:1;min-width:14rem">Note<input name="note" maxlength="200" value="${r.note}"></label>
          <button class="plain">Save</button>
        </form>
      </div>`,
    )}`,
    message,
  );
}
