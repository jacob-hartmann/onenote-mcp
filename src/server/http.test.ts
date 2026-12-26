/** HTTP mode: hardening, the OAuth proxy flow, and per-request identity. */

import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer } from "../mcp-server.js";
import { loadToolsetOptions } from "../tools/toolsets.js";
import { jsonReply } from "../test/harness.js";
import type { HttpServerConfig } from "./config.js";
import { createHttpApp, startHttpServer } from "./http-server.js";

const realFetch = globalThis.fetch;
const dir = mkdtempSync(join(tmpdir(), "onenote-http-test-"));

let server: Server;
let close: () => Promise<void>;
let base: string;
let config: HttpServerConfig;
/** What the fake Microsoft endpoints received. */
const upstream: { url: string; token: string | null; body: string }[] = [];
let upstreamUser = "alice";

beforeAll(async () => {
  vi.stubEnv("ONENOTE_TOKEN_STORE_PATH", join(dir, "tokens.json"));
  // Would be used if HTTP mode ever fell back to local credentials.
  vi.stubEnv("ONENOTE_ACCESS_TOKEN", "local-user-token");
  vi.spyOn(console, "error").mockImplementation(() => undefined);

  config = {
    host: "127.0.0.1",
    port: 0,
    issuerUrl: "http://localhost:3999",
    microsoftClientId: "client",
    microsoftClientSecret: "client-secret",
    microsoftRedirectUri: "http://localhost:3999/oauth/callback",
    tenant: "common",
    scopes: ["Notes.ReadWrite"],
    authorityBaseUrl: "https://login.microsoftonline.com",
  };
  const app = createHttpApp(
    (http) => createServer({ toolsets: loadToolsetOptions({}), http }),
    config
  );
  close = app.close;
  await new Promise<void>((resolve) => {
    server = app.app.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  vi.stubGlobal(
    "fetch",
    (input: URL | string | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.startsWith(base)) return realFetch(input, init);
      upstream.push({
        url,
        token: new Headers(init?.headers).get("authorization"),
        body: typeof init?.body === "string" ? init.body : "",
      });
      if (url.includes("/oauth2/")) {
        return Promise.resolve(
          jsonReply({
            access_token: `ms-${upstreamUser}`,
            refresh_token: `ms-refresh-${upstreamUser}`,
            expires_in: 3600,
          })
        );
      }
      return Promise.resolve(jsonReply({ value: [] }));
    }
  );
});

afterAll(async () => {
  await close();
  await new Promise((resolve) => server.close(resolve));
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

const REDIRECT = "http://localhost:9999/cb";
const verifier = "v".repeat(64);
const challenge = createHash("sha256").update(verifier).digest("base64url");

interface Registered {
  client_id: string;
  client_secret: string;
}

async function register(): Promise<Registered> {
  const response = await fetch(`${base}/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ redirect_uris: [REDIRECT] }),
  });
  expect(response.status).toBe(201);
  return (await response.json()) as Registered;
}

function form(path: string, body: Record<string, string>): Promise<Response> {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(body).toString(),
  });
}

/** Run /authorize and the Microsoft callback; returns the client redirect. */
async function authorize(client: Registered): Promise<URL> {
  const query = new URLSearchParams({
    response_type: "code",
    client_id: client.client_id,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "client-state",
  });
  const first = await fetch(`${base}/authorize?${query.toString()}`, {
    redirect: "manual",
  });
  const microsoft = new URL(first.headers.get("location")!);
  expect(microsoft.hostname).toBe("login.microsoftonline.com");
  const state = microsoft.searchParams.get("state")!;
  expect(state).not.toBe("client-state");

  const callback = await fetch(
    `${base}/oauth/callback?code=ms-code&state=${state}`,
    { redirect: "manual" }
  );
  return new URL(callback.headers.get("location")!);
}

async function signIn(user: string): Promise<{
  client: Registered;
  access_token: string;
  refresh_token: string;
}> {
  upstreamUser = user;
  const client = await register();
  const back = await authorize(client);
  const response = await form("/token", {
    grant_type: "authorization_code",
    ...client,
    code: back.searchParams.get("code")!,
    code_verifier: verifier,
    redirect_uri: REDIRECT,
  });
  expect(response.status).toBe(200);
  const tokens = (await response.json()) as {
    access_token: string;
    refresh_token: string;
  };
  return { client, ...tokens };
}

async function connectHttp(
  token: string,
  mode: "legacy" | "auto"
): Promise<Client> {
  const client = new Client(
    { name: "test", version: "1.0.0" },
    { versionNegotiation: { mode } }
  );
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
      requestInit: { headers: { authorization: `Bearer ${token}` } },
    })
  );
  return client;
}

describe("OAuth proxy", () => {
  it("advertises iss and echoes state and iss to the client", async () => {
    const metadata = (await (
      await fetch(`${base}/.well-known/oauth-authorization-server`)
    ).json()) as Record<string, unknown>;
    expect(metadata).toMatchObject({
      authorization_response_iss_parameter_supported: true,
      code_challenge_methods_supported: ["S256"],
    });

    const back = await authorize(await register());
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("client-state");
    expect(back.searchParams.get("iss")).toBe(metadata["issuer"]);
  });

  it("rejects an unregistered redirect_uri", async () => {
    const client = await register();
    const response = await fetch(
      `${base}/authorize?response_type=code&client_id=${client.client_id}&redirect_uri=http://evil.example/cb&code_challenge=${challenge}&code_challenge_method=S256`,
      { redirect: "manual" }
    );
    expect(response.status).toBe(400);
  });

  it("enforces PKCE and single-use codes", async () => {
    const client = await register();
    const back = await authorize(client);
    const grant = {
      grant_type: "authorization_code",
      ...client,
      code: back.searchParams.get("code")!,
      redirect_uri: REDIRECT,
    };
    const wrong = await form("/token", {
      ...grant,
      code_verifier: "w".repeat(64),
    });
    expect(wrong.status).toBe(400);
    const good = await form("/token", { ...grant, code_verifier: verifier });
    expect(good.status).toBe(200);
    const again = await form("/token", { ...grant, code_verifier: verifier });
    expect(again.status).toBe(400);
    await expect(again.json()).resolves.toMatchObject({
      error: "invalid_grant",
    });
  });

  it("rejects a bad state at the callback and escapes errors", async () => {
    const bad = await fetch(`${base}/oauth/callback?code=c&state=unknown`);
    expect(bad.status).toBe(400);
    const missing = await fetch(`${base}/oauth/callback`);
    expect(missing.status).toBe(400);
    const denied = await fetch(
      `${base}/oauth/callback?error=denied&error_description=<script>`
    );
    await expect(denied.text()).resolves.toContain("&lt;script&gt;");
  });

  it("leaves the stdio token file untouched", async () => {
    const file = join(dir, "tokens.json");
    writeFileSync(file, "stdio user's tokens");
    const { client, refresh_token } = await signIn("alice");
    const refreshed = await form("/token", {
      grant_type: "refresh_token",
      ...client,
      refresh_token,
    });
    expect(refreshed.status).toBe(200);
    expect(readFileSync(file, "utf8")).toBe("stdio user's tokens");
  });

  it("rotates refresh tokens and lets only the owner revoke", async () => {
    const alice = await signIn("alice");
    const other = await register();
    const mcp = (token: string): Promise<Response> =>
      fetch(`${base}/mcp`, {
        method: "POST",
        headers: { authorization: `Bearer ${token}` },
        body: "{}",
      });

    await form("/revoke", { ...other, token: alice.access_token });
    expect((await mcp(alice.access_token)).status).not.toBe(401);

    const refresh = {
      grant_type: "refresh_token",
      ...alice.client,
      refresh_token: alice.refresh_token,
    };
    expect((await form("/token", { ...refresh, ...other })).status).toBe(400);
    expect((await form("/token", refresh)).status).toBe(200);
    expect((await form("/token", refresh)).status).toBe(400);

    await form("/revoke", { ...alice.client, token: alice.access_token });
    expect((await mcp(alice.access_token)).status).toBe(401);
  });
});

describe("MCP endpoint", () => {
  it.each(["auto", "legacy"] as const)(
    "gives each request its own user's token (%s)",
    async (mode) => {
      const alice = await signIn("alice");
      const bob = await signIn("bob");
      const clients = [
        await connectHttp(alice.access_token, mode),
        await connectHttp(bob.access_token, mode),
      ];
      upstream.length = 0;
      for (const client of [...clients, ...clients]) {
        const result = await client.callTool({
          name: "list-notebooks",
          arguments: {},
        });
        expect(result.isError).toBeFalsy();
        await client.readResource({ uri: "onenote://sections" });
        await client.complete({
          ref: { type: "ref/resource", uri: "onenote://pages/{pageId}" },
          argument: { name: "pageId", value: "" },
        });
      }
      const tokens = upstream.map((r) => r.token);
      const turn = (user: string): string[] =>
        Array<string>(3).fill(`Bearer ms-${user}`);
      expect(tokens).toEqual(
        [turn("alice"), turn("bob"), turn("alice"), turn("bob")].flat()
      );
      for (const client of clients) await client.close();
    }
  );

  it("requires a valid bearer token", async () => {
    for (const headers of [{}, { authorization: "Bearer nope" }]) {
      const response = await fetch(`${base}/mcp`, { method: "POST", headers });
      expect(response.status).toBe(401);
      expect(response.headers.get("www-authenticate")).toContain(
        "resource_metadata"
      );
      expect(response.headers.get("cache-control")).toContain("no-store");
    }
  });

  it("keeps no sessions", async () => {
    const { access_token } = await signIn("alice");
    const response = await fetch(`${base}/mcp`, {
      headers: { authorization: `Bearer ${access_token}` },
    });
    expect(response.status).toBe(405);
    expect(response.headers.get("mcp-session-id")).toBeNull();
  });

  it("accepts uploads above 100 kB but not above the limit", async () => {
    const { access_token } = await signIn("alice");
    const client = await connectHttp(access_token, "auto");
    const result = await client.callTool({
      name: "create-page",
      arguments: { title: "t", content: "x".repeat(500_000) },
    });
    expect(result.isError).toBeFalsy();
    const huge = await fetch(`${base}/mcp`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${access_token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify("x".repeat(7_000_000)),
    });
    expect(huge.status).toBe(413);
  });
});

describe("hardening", () => {
  it("blocks cross-origin MCP calls but allows OAuth discovery", async () => {
    const headers = { origin: "http://localhost:6274" };
    const mcp = await fetch(`${base}/mcp`, { method: "POST", headers });
    expect(mcp.status).toBe(403);
    const preflight = await fetch(`${base}/token`, {
      method: "OPTIONS",
      headers,
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    const remote = await fetch(`${base}/token`, {
      method: "OPTIONS",
      headers: { origin: "https://evil.example" },
    });
    expect(remote.status).toBe(403);
  });

  it("rejects a foreign Host header and sets security headers", async () => {
    const status = await new Promise<number | undefined>((resolve) => {
      request(`${base}/mcp`, { headers: { host: "evil.example" } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      }).end();
    });
    expect(status).toBe(403);
    const response = await fetch(
      `${base}/.well-known/oauth-protected-resource`
    );
    expect(response.headers.get("content-security-policy")).toContain(
      "default-src 'self'"
    );
  });

  it("starts on the configured port and warns off loopback", async () => {
    const before = process.listeners("SIGINT").length;
    const listening = await startHttpServer(
      (http) => createServer({ toolsets: loadToolsetOptions({}), http }),
      { ...config, host: "0.0.0.0" }
    );
    expect((listening.address() as AddressInfo).port).toBeGreaterThan(0);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining("without Host header validation")
    );
    await new Promise((resolve) => listening.close(resolve));
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process
        .listeners(signal)
        .slice(before)
        .forEach((listener) => {
          process.off(signal, listener);
        });
    }
  });
});

it("fails to start when the port is taken", async () => {
  const { port } = server.address() as AddressInfo;
  await expect(
    startHttpServer(
      (http) => createServer({ toolsets: loadToolsetOptions({}), http }),
      { ...config, port }
    )
  ).rejects.toThrow("EADDRINUSE");
});
