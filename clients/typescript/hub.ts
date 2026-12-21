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
 * The hub key is all a call needs on Render. Only if the hub moves to Cloud Run (private, later) does every call also
 * need a Google ID token, sent in X-Serverless-Authorization so Authorization stays free for the hub key. Pass idToken:
 * a function that returns one (for example from google-auth-library's getIdTokenClient), or a fixed token.
 */

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };

export type HubOptions = {
  appTags?: string[];
  timeoutMs?: number; // per attempt; the first call after the hub is idle can take tens of seconds
  retries?: number; // extra tries on 429, 5xx or no answer
  fetchImpl?: typeof fetch;
  idToken?: string | (() => string | Promise<string>);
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

  constructor(baseUrl: string, apiKey: string, opts: HubOptions = {}) {
    this.apiKey = apiKey;
    this.idToken = opts.idToken;
    const trimmed = baseUrl.replace(/\/+$/, "");
    this.base = trimmed.endsWith("/v1") ? trimmed : `${trimmed}/v1`;
    this.appTags = opts.appTags ?? [];
    this.timeoutMs = opts.timeoutMs ?? 150_000;
    this.retries = opts.retries ?? 1;
    this.doFetch = opts.fetchImpl ?? fetch;
  }

  private async post(path: string, body: unknown): Promise<any> {
    let lastError: HubError | undefined;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        const headers: Record<string, string> = { "content-type": "application/json", authorization: `Bearer ${this.apiKey}` };
        if (this.idToken) {
          const token = typeof this.idToken === "function" ? await this.idToken() : this.idToken;
          headers["x-serverless-authorization"] = `Bearer ${token}`;
        }
        const res = await this.doFetch(`${this.base}${path}`, {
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

  /** One chat completion; returns the full OpenAI-format response. cache: true lets the hub answer a repeat of the
   * same call (same model, messages and params, within an hour) from its cache. Leave it off where a repeat should
   * get a new answer, such as a retry after a bad reply or a "write another" button. */
  async chat(model: string, messages: ChatMessage[], params: Record<string, unknown> & { tags?: string[]; cache?: boolean } = {}) {
    const { tags, cache, ...rest } = params;
    const all = this.tags(tags);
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
    const body = await this.post("/embeddings", {
      model: opts.model ?? "hub-embed",
      input: texts,
      ...(all.length ? { metadata: { tags: all } } : {}),
      ...(opts.cache === false ? {} : { cache: { "use-cache": true } }),
    });
    return [...body.data].sort((a: any, b: any) => a.index - b.index).map((row: any) => row.embedding);
  }
}
