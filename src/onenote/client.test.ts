import { afterEach, describe, expect, it, vi } from "vitest";
import { OneNoteClient, retryAfterMs } from "./client.js";
import { getAll } from "./graph.js";
import { fakeGraph, GRAPH, jsonReply } from "../test/harness.js";

const sleep = vi.fn(() => Promise.resolve());
const client = new OneNoteClient({ token: "secret", sleep });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  sleep.mockClear();
});

/** Answer each request with the next queued response. */
function queue(...replies: (Response | Error)[]): ReturnType<typeof fakeGraph> {
  return fakeGraph(() => {
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return next!;
  });
}

const status = (code: number, headers?: Record<string, string>): Response =>
  new Response(null, { status: code, ...(headers && { headers }) });

describe("retries", () => {
  it("retries idempotent requests and honours Retry-After", async () => {
    const sent = queue(
      status(429, { "retry-after": "2" }),
      status(503),
      jsonReply({ ok: true })
    );
    await expect(client.json({ path: "/me" })).resolves.toEqual({ ok: true });
    expect(sent).toHaveLength(3);
    expect(sleep.mock.calls).toEqual([[2000], [1000]]);
  });

  it("gives up after two retries or a long Retry-After", async () => {
    queue(status(502), status(502), status(502));
    await expect(client.json({ path: "/me" })).rejects.toMatchObject({
      code: "SERVER_ERROR",
      retryable: true,
    });
    const sent = queue(status(429, { "retry-after": "3600" }));
    await expect(client.json({ path: "/me" })).rejects.toMatchObject({
      code: "RATE_LIMITED",
    });
    expect(sent).toHaveLength(1);
  });

  it("repeats a POST only after 429", async () => {
    let sent = queue(status(429), jsonReply({}));
    await client.json({ method: "POST", path: "/me", json: {} });
    expect(sent).toHaveLength(2);

    for (const failure of [status(503), new TypeError("reset")]) {
      sent = queue(failure);
      await expect(
        client.empty({ method: "PATCH", path: "/me", json: [] })
      ).rejects.toThrow();
      expect(sent).toHaveLength(1);
    }
  });

  it("retries network errors and reports timeouts", async () => {
    const timeout = new DOMException("late", "TimeoutError");
    queue(new TypeError("reset"), jsonReply([1]));
    await expect(client.json({ path: "/me" })).resolves.toEqual([1]);
    queue(timeout, timeout, timeout);
    await expect(client.json({ path: "/me" })).rejects.toMatchObject({
      code: "TIMEOUT",
    });
  });

  it("parses Retry-After dates", () => {
    expect(retryAfterMs(new Date(0).toUTCString())).toBe(0);
    expect(retryAfterMs("soon")).toBeUndefined();
    expect(retryAfterMs(null)).toBeUndefined();
  });
});

describe("responses", () => {
  it.each([
    [400, "INVALID_REQUEST"],
    [401, "UNAUTHORIZED"],
    [403, "FORBIDDEN"],
    [404, "NOT_FOUND"],
    [409, "CONFLICT"],
    [413, "TOO_LARGE"],
    [418, "UNKNOWN"],
    [500, "SERVER_ERROR"],
  ])("maps HTTP %i to %s with the vendor message", async (code, expected) => {
    queue(jsonReply({ error: { code: "20112", message: "Nope" } }, code));
    const error = client.json({ path: "/me" });
    await expect(error).rejects.toMatchObject({
      code: expected,
      statusCode: code,
      apiMessage: "Nope (20112)",
    });
  });

  it("handles empty and non-JSON bodies", async () => {
    queue(status(204), new Response("<html>"));
    await expect(client.json({ path: "/me" })).resolves.toBeUndefined();
    await expect(client.json({ path: "/me" })).rejects.toThrow("non-JSON");
  });

  it("limits downloads by declared and actual size", async () => {
    queue(new Response("abc", { headers: { "content-length": "3" } }));
    await expect(client.binary({ path: "/me" }, 2)).rejects.toMatchObject({
      code: "TOO_LARGE",
    });
    queue(new Response("abc"));
    await expect(client.binary({ path: "/me" }, 2)).rejects.toMatchObject({
      code: "TOO_LARGE",
    });
    queue(new Response("ab"));
    const file = await client.binary({ path: "/me" }, 2);
    expect(file.bytes).toHaveLength(2);
  });
});

describe("where the token goes", () => {
  it.each([
    "https://evil.example/v1.0/me/onenote/pages",
    "http://graph.microsoft.com/v1.0/me/onenote/pages",
    "https://user@graph.microsoft.com/v1.0/me/onenote/pages",
    "https://graph.microsoft.com/beta/me/onenote/pages",
    "not a url",
  ])("refuses %s", async (link) => {
    const sent = queue();
    await expect(client.json({ path: link })).rejects.toMatchObject({
      code: "INVALID_REQUEST",
    });
    expect(sent).toHaveLength(0);
  });

  it("follows same-host redirects only", async () => {
    const sent = queue(
      status(302, { location: `${GRAPH}/me/other` }),
      jsonReply({})
    );
    await client.json({ path: "/me" });
    expect(sent[1]?.url.href).toBe(`${GRAPH}/me/other`);

    const offsite = queue(status(302, { location: "https://evil.example/x" }));
    await expect(client.json({ path: "/me" })).rejects.toThrow("Refusing");
    expect(offsite).toHaveLength(1);

    queue(status(307, { location: `${GRAPH}/me` }));
    await expect(
      client.json({ method: "POST", path: "/me", json: {} })
    ).rejects.toThrow("redirect");
  });

  it("uses ONENOTE_GRAPH_BASE_URL and rejects unknown hosts", async () => {
    vi.stubEnv("ONENOTE_GRAPH_BASE_URL", "https://graph.microsoft.us/v1.0/");
    const sent = queue(jsonReply({}));
    await new OneNoteClient({ token: "t" }).json({ path: "/me" });
    expect(sent[0]?.url.href).toBe("https://graph.microsoft.us/v1.0/me");

    vi.stubEnv("NODE_ENV", "production");
    expect(
      () => new OneNoteClient({ token: "t", baseUrl: "https://evil.example" })
    ).toThrow("not in the allowed list");
  });
});

describe("getAll", () => {
  it("follows every nextLink", async () => {
    queue(
      jsonReply({ value: [1], "@odata.nextLink": `${GRAPH}/me/more` }),
      jsonReply({ value: [2] })
    );
    await expect(getAll(client, { path: "/me" })).resolves.toEqual([1, 2]);
  });

  it("fails instead of returning a partial list", async () => {
    fakeGraph(() =>
      jsonReply({ value: [1], "@odata.nextLink": `${GRAPH}/me/more` })
    );
    await expect(getAll(client, { path: "/me" })).rejects.toThrow(
      "result pages"
    );
    fakeGraph(() => jsonReply({ value: "x" }));
    await expect(getAll(client, { path: "/me" })).rejects.toThrow("collection");
    fakeGraph(() => jsonReply({}));
    await expect(getAll(client, { path: "/me" })).resolves.toEqual([]);
  });
});
