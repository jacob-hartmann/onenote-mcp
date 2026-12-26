/** In-process MCP client and fake Microsoft Graph for tests. */

import { Client } from "@modelcontextprotocol/client";
import { InMemoryTransport } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { vi } from "vitest";
import { createServer, type ServerOptions } from "../mcp-server.js";
import { loadToolsetOptions } from "../tools/toolsets.js";

export const GRAPH = "https://graph.microsoft.com/v1.0";

export interface SentRequest {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
}

export type Reply = (request: SentRequest) => Response;

export function jsonReply(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

/** Stub `fetch` and record what would have been sent to Graph. */
export function fakeGraph(reply: Reply): SentRequest[] {
  const sent: SentRequest[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn((input: URL | string, init: RequestInit = {}) => {
      const request = {
        method: init.method ?? "GET",
        url: new URL(input),
        headers: new Headers(init.headers),
        body: init.body,
      };
      sent.push(request);
      return Promise.resolve(reply(request));
    })
  );
  return sent;
}

/** Connect a client to the server over an in-process stdio-like transport. */
export async function connect(
  options: Partial<ServerOptions> = {},
  mode: "legacy" | "auto" = "auto"
): Promise<Client> {
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  serveStdio(
    () => createServer({ toolsets: loadToolsetOptions({}), ...options }),
    { transport: serverSide }
  );
  const client = new Client(
    { name: "test", version: "1.0.0" },
    { versionNegotiation: { mode } }
  );
  await client.connect(clientSide);
  return client;
}

export function textOf(result: { content?: unknown }): string {
  return (result.content as { text?: string }[])[0]?.text ?? "";
}
