/**
 * Small client for the LLM hub. No dependencies (uses fetch): copy this one file into any TypeScript app.
 *
 *   const hub = new HubClient(process.env.HUB_URL!, process.env.HUB_KEY!, { appTags: ["academy"] });
 *   const text = await hub.text("hub-fast", [{ role: "user", content: "..." }], { tags: ["news-summary"] });
 *   const data = await hub.chatJson("hub-json", { system, user, validate: (v) => mySchema.parse(v), tags: ["post-draft"] });
 *
 * chatJson asks for one JSON object, parses it (also out of code fences or prose), runs validate (e.g. a Zod
 * schema's parse), and retries once with a short correction note if either step fails.
 *
 * On Cloudflare's AI Gateway (the hub today), pass gateway with the gateway's address and an app token:
 *
 *   const hub = new HubClient(process.env.HUB_URL!, process.env.HUB_KEY!, { gateway: process.env.HUB_GATEWAY, appTags: ["academy"] });
 *
 * HUB_URL is https://gateway.ai.cloudflare.com/v1/<account id>/<gateway>/compat, HUB_GATEWAY is llm-hub (or
 * llm-hub-private), HUB_KEY is the app's Cloudflare token. Model names stay hub-fast, hub-json, ...; the client calls
 * them as the gateway's routes (dynamic/hub-fast), sends tags as metadata, asks Cloudflare not to keep prompt text,
 * and turns cache: true into Cloudflare's cache header.
 *
 * For the self-hosted hub on Cloud Run (later), leave gateway out and pass idToken: a function returning a Google ID
 * token (sent in X-Serverless-Authorization so Authorization stays free for the hub key), or a fixed token.
 */

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type HubOptions = {
  appTags?: string[];
  timeoutMs?: number; // per attempt; the first call after the hub is idle can take tens of seconds
  retries?: number; // extra tries on 429, 5xx or no answer
  fetchImpl?: typeof fetch;
  idToken?: string | (() => string | Promise<string>);
  gateway?: string; // Cloudflare AI Gateway id (llm-hub); leave out for the self-hosted hub
  cacheTtl?: number; // seconds a cached answer is kept, on Cloudflare (default 3600)
  gatewayUrl?: string; // Cloudflare's provider-native address, for embeddings (default https://gateway.ai.cloudflare.com/v1)
};

export class HubError extends Error {
  readonly status: number;
  readonly kind: string;
  constructor(status: number, kind: string, message: string) {
    super(`hub HTTP ${status} ${kind}: ${message}`);
    this.status = status;
    this.kind = kind;
  }
  get retryable(): boolean {
    return [0, 429, 500, 502, 503, 504].includes(this.status);
  }
}

/** The first JSON object in a model reply (some models wrap it in prose or code fences). */
export function extractJson(text: string): unknown {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("reply has no JSON object");
  return JSON.parse(text.slice(start, end + 1));
}

export class HubClient {
  private readonly base: string;
  private readonly appTags: string[];
  private readonly timeoutMs: number;
  private readonly retries: number;
  private readonly doFetch: typeof fetch;
  private readonly apiKey: string;
  private readonly idToken: HubOptions["idToken"];
  private readonly gateway?: string;
  private readonly cacheTtl: number;
  private readonly gatewayUrl: string;
  private readonly compat: boolean;

  constructor(baseUrl: string, apiKey: string, opts: HubOptions = {}) {
    this.apiKey = apiKey;
    this.idToken = opts.idToken;
    this.gateway = opts.gateway || undefined;
    this.cacheTtl = opts.cacheTtl ?? 3600;
    this.gatewayUrl = (opts.gatewayUrl ?? "https://gateway.ai.cloudflare.com/v1").replace(/\/+$/, "");
    const trimmed = baseUrl.replace(/\/+$/, "");
    // Cloudflare's gateway host (https://gateway.ai.cloudflare.com/v1/<account>/<gateway>/compat) takes the app token
    // in cf-aig-authorization; every other address takes it in Authorization and ends in /v1.
    this.compat = trimmed.includes("gateway.ai.cloudflare.com");
    this.base = this.compat || trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
    this.appTags = opts.appTags ?? [];
    this.timeoutMs = opts.timeoutMs ?? 150_000;
    this.retries = opts.retries ?? 1;
    this.doFetch = opts.fetchImpl ?? fetch;
  }

  private async post(path: string, body: unknown, extra: Record<string, string> = {}, url?: string): Promise<any> {
    let lastError: HubError | undefined;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        const headers: Record<string, string> = {
          "content-type": "application/json",
          "user-agent": "llm-hub-client/1.0 (node)", // Cloudflare can turn away default user agents (error 1010)
          ...(url ? {} : this.compat ? { "cf-aig-authorization": `Bearer ${this.apiKey}` } : { authorization: `Bearer ${this.apiKey}` }),
          ...extra,
        };
        if (this.idToken) {
          const token = typeof this.idToken === "function" ? await this.idToken() : this.idToken;
          headers["x-serverless-authorization"] = `Bearer ${token}`;
        }
        const res = await this.doFetch(url ?? `${this.base}${path}`, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(this.timeoutMs),
        });
        if (res.ok) return await res.json();
        const raw = await res.text();
        let kind = "";
        let message = raw.slice(0, 500);
        try {
          const err = JSON.parse(raw)?.error ?? {};
          kind = String(err.type ?? "");
          message = String(err.message ?? message).slice(0, 500);
        } catch {
          /* not JSON */
        }
        lastError = new HubError(res.status, kind, message);
      } catch (e) {
        lastError = new HubError(0, "no_answer", e instanceof Error ? e.message : String(e));
      }
      if (!lastError.retryable || attempt === this.retries) throw lastError;
      await new Promise((r) => setTimeout(r, 5_000 * (attempt + 1)));
    }
    throw lastError;
  }

  private tags(extra?: string[]): string[] {
    return [...this.appTags, ...(extra ?? [])];
  }

  private cloudflareHeaders(tags: string[], cache: boolean): Record<string, string> {
    return {
      "cf-aig-gateway-id": String(this.gateway),
      "cf-aig-collect-log-payload": "false",
      ...(tags.length ? { "cf-aig-metadata": JSON.stringify({ tags: tags.join(",") }) } : {}),
      ...(cache ? { "cf-aig-cache-ttl": String(this.cacheTtl) } : { "cf-aig-skip-cache": "true" }),
    };
  }

  /** One chat completion; returns the full OpenAI-format response. cache: true lets the hub answer a repeat of the
   * same call (same model, messages and params, within an hour) from its cache. Leave it off where a repeat should
   * get a new answer, such as a retry after a bad reply or a "write another" button. */
  async chat(model: string, messages: ChatMessage[], params: Record<string, unknown> & { tags?: string[]; cache?: boolean } = {}) {
    const { tags, cache, ...rest } = params;
    const all = this.tags(tags);
    if (this.gateway) {
      const route = model.startsWith("dynamic/") ? model : `dynamic/${model}`;
      return this.post("/chat/completions", { model: route, messages, ...rest }, this.cloudflareHeaders(all, Boolean(cache)));
    }
    return this.post("/chat/completions", {
      model,
      messages,
      ...rest,
      ...(all.length ? { metadata: { tags: all } } : {}),
      ...(cache ? { cache: { "use-cache": true } } : {}),
    });
  }

  async text(model: string, messages: ChatMessage[], params: Record<string, unknown> & { tags?: string[]; cache?: boolean } = {}) {
    const body = await this.chat(model, messages, params);
    const content: string | null | undefined = body?.choices?.[0]?.message?.content;
    if (!content) throw new HubError(200, "empty_reply", "the model returned no text");
    return content;
  }

  async chatJson<T = unknown>(
    model: string,
    opts: { system: string; user: string; validate?: (value: unknown) => T; tags?: string[]; temperature?: number },
  ): Promise<T> {
    let messages: ChatMessage[] = [
      { role: "system", content: opts.system },
      { role: "user", content: opts.user },
    ];
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      const reply = await this.text(model, messages, {
        tags: opts.tags,
        temperature: opts.temperature ?? 0.3,
        response_format: { type: "json_object" },
      });
      try {
        const parsed = extractJson(reply);
        return opts.validate ? opts.validate(parsed) : (parsed as T);
      } catch (e) {
        lastError = e;
        const why = (e instanceof Error ? e.message : String(e)).slice(0, 200);
        messages = [
          ...messages,
          { role: "assistant", content: reply },
          { role: "user", content: `That reply failed checks (${why}). Reply again with one valid JSON object and nothing else.` },
        ];
      }
    }
    throw new Error(`model reply failed checks twice: ${lastError instanceof Error ? lastError.message : String(lastError)}`);
  }

  /** Embeddings; the same texts give the same vectors, so repeats come from the hub's cache unless cache: false. */
  async embed(texts: string[], opts: { model?: string; tags?: string[]; cache?: boolean } = {}): Promise<number[][]> {
    const all = this.tags(opts.tags);
    if (this.gateway) return this.cloudflareEmbed(texts, all, opts.cache !== false);
    const body = await this.post("/embeddings", {
      model: opts.model ?? "hub-embed",
      input: texts,
      ...(all.length ? { metadata: { tags: all } } : {}),
      ...(opts.cache === false ? {} : { cache: { "use-cache": true } }),
    });
    return [...body.data].sort((a: any, b: any) => a.index - b.index).map((row: any) => row.embedding);
  }

  /** Gateway routes are chat only, so embeddings go to Gemini's own API through the same gateway, which adds the
   * stored Gemini key. Model from cloudflare.yaml (embed). */
  private async cloudflareEmbed(texts: string[], tags: string[], cache: boolean): Promise<number[][]> {
    const account = (/\/accounts\/([^/]+)\//.exec(this.base) ?? /gateway\.ai\.cloudflare\.com\/v1\/([^/]+)\//.exec(this.base))?.[1];
    if (!account) throw new HubError(0, "config", "HUB_URL must be the Cloudflare address with the account id");
    const model = "gemini-embedding-001";
    const url = `${this.gatewayUrl}/${account}/${this.gateway}/google-ai-studio/v1beta/models/${model}:batchEmbedContents`;
    const { "cf-aig-gateway-id": _drop, ...headers } = this.cloudflareHeaders(tags, cache);
    const body = await this.post(
      "",
      { requests: texts.map((text) => ({ model: `models/${model}`, content: { parts: [{ text }] } })) },
      { "cf-aig-authorization": `Bearer ${this.apiKey}`, ...headers },
      url,
    );
    return body.embeddings.map((row: any) => row.values);
  }

  // ---------------------------------------------------------------- background jobs (hub dashboard address only)

  private async getJson(path: string): Promise<any> {
    const res = await this.doFetch(`${this.base}${path}`, {
      headers: { authorization: `Bearer ${this.apiKey}`, "user-agent": "llm-hub-client/1.0 (node)" },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    const raw = await res.text();
    if (!res.ok) {
      let kind = "";
      let message = raw.slice(0, 500);
      try {
        const err = JSON.parse(raw)?.error ?? {};
        kind = String(err.type ?? "");
        message = String(err.message ?? message).slice(0, 500);
      } catch {
        /* not JSON */
      }
      throw new HubError(res.status, kind, message);
    }
    return JSON.parse(raw);
  }

  /** Hands the hub up to 100 calls on one route and returns at once; the hub runs them in the background within the
   * free limits (docs/jobs.md). Only through the hub dashboard (HUB_URL = the dashboard's /v1, a hubk_ key), and
   * never with hub-private. Keep the returned id and collect the answers later with getJob. */
  async submitJob(job: {
    model: string;
    name?: string;
    params?: Record<string, unknown>;
    cacheTtl?: number;
    calls: { ref?: string; messages: ChatMessage[]; params?: Record<string, unknown> }[];
  }): Promise<HubJob> {
    if (this.gateway || this.compat) throw new HubError(0, "config", "background jobs need the hub dashboard's address, not the gateway's");
    return this.post("/jobs", { model: job.model, name: job.name, params: job.params, cache_ttl: job.cacheTtl, calls: job.calls });
  }

  /** A job's progress and, for each call that has run, its answer (content) under the ref you gave it. */
  async getJob(id: string, opts: { calls?: boolean } = {}): Promise<HubJob> {
    return this.getJson(`/jobs/${encodeURIComponent(id)}${opts.calls === false ? "?calls=0" : ""}`);
  }

  /** What this key can still spend today: calls left for the person and app, how many background jobs may still use,
   * each provider's free limit left and route warnings (docs/dashboard.md, "Capacity for agents"). Hub dashboard
   * address only. Ask before a big run and size the batch to background.left. */
  async capacity(): Promise<HubCapacity> {
    if (this.gateway || this.compat) throw new HubError(0, "config", "capacity needs the hub dashboard's address, not the gateway's");
    return this.getJson("/capacity");
  }

  /** Deletes a job and its stored answers once you have saved them (otherwise they go a day after the job ends). */
  async deleteJob(id: string): Promise<void> {
    const res = await this.doFetch(`${this.base}/jobs/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: { authorization: `Bearer ${this.apiKey}`, "user-agent": "llm-hub-client/1.0 (node)" },
      signal: AbortSignal.timeout(this.timeoutMs),
    });
    if (!res.ok && res.status !== 404) throw new HubError(res.status, "delete_failed", (await res.text()).slice(0, 200));
  }
}

export type HubSpend = { used: number; limit: number; left: number };

export type HubCapacity = {
  day: string;
  resets_at: string;
  person: HubSpend & { email: string };
  app: (HubSpend & { id: string; name: string }) | null;
  background: { share: number; stops_at: number; used_by_jobs_today: number; left: number; note: string };
  providers: {
    provider: string;
    model: string;
    routes: string[];
    paid_from: "free tier" | "credit";
    requests_today: number;
    requests_left: number | null;
    tokens_left: number | null;
    used_share: number | null;
  }[];
  analytics_error: string | null;
  routes: { route: string; calls_24h: number; failed_24h: number; fell_back_24h: number; failed_last_15_min: number; calls_last_15_min: number }[];
  warnings: string[];
};

export type HubJobCall = {
  ref: string | null;
  index: number;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  content: string | null;
  finish_reason: string | null;
  error: string | null;
  attempts: number;
  next_try_at: string | null;
};

export type HubJob = {
  id: string;
  name: string | null;
  model: string;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  total: number;
  done: number;
  failed: number;
  waiting: number;
  answers_kept_until: string;
  calls?: HubJobCall[];
};
