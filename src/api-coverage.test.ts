/** Contract test: every documented operation, through a real MCP client. */

import type { Client } from "@modelcontextprotocol/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  COMPOSITE_TOOLS,
  OPERATIONS,
  type Operation,
  type Root,
} from "./api-coverage.js";
import { connect, fakeGraph, GRAPH, jsonReply } from "./test/harness.js";

interface ToolInfo {
  name: string;
  title?: string;
  description?: string;
  inputSchema: {
    properties?: Record<string, Record<string, unknown>>;
    required?: string[];
  };
  annotations?: Record<string, unknown>;
}

let client: Client;
let tools: ToolInfo[];

beforeAll(async () => {
  vi.stubEnv("ONENOTE_ACCESS_TOKEN", "test-token");
  client = await connect();
  tools = (await client.listTools()).tools as ToolInfo[];
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function reply(operation: Operation): Response {
  if (operation.status === 202) {
    return new Response(null, {
      status: 202,
      headers: {
        "operation-location": `${GRAPH}/me/onenote/operations/op-1`,
      },
    });
  }
  if (operation.status === 204) return new Response(null, { status: 204 });
  if (typeof operation.reply === "string") {
    return new Response(Buffer.from(operation.reply, "latin1"), {
      headers: { "content-type": "text/html" },
    });
  }
  return jsonReply(operation.reply, operation.status);
}

const rootArgs: Record<Exclude<Root, "me">, string> = {
  users: "a@b.example",
  groups: "g-1",
  sites: "host.example,1,2",
};

describe("coverage manifest", () => {
  it("lists the 32 documented operations", () => {
    expect(OPERATIONS).toHaveLength(32);
    const keys = OPERATIONS.map((op) => `${op.method} ${op.path}`);
    expect(new Set(keys).size).toBe(32);
  });

  it("matches the registered tools exactly", () => {
    const covered = new Set([
      ...OPERATIONS.map((op) => op.tool),
      ...COMPOSITE_TOOLS,
    ]);
    expect(tools.map((tool) => tool.name).sort()).toEqual([...covered].sort());
  });

  it("describes every tool and input", () => {
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-zA-Z0-9_.-]{1,64}$/);
      expect(tool.title, tool.name).toBeTruthy();
      expect(tool.description, tool.name).toBeTruthy();
      expect(tool.annotations, tool.name).toMatchObject({
        readOnlyHint: expect.any(Boolean) as boolean,
        destructiveHint: expect.any(Boolean) as boolean,
        idempotentHint: expect.any(Boolean) as boolean,
        openWorldHint: true,
      });
      for (const [name, schema] of Object.entries(
        tool.inputSchema.properties ?? {}
      )) {
        expect(schema["description"], `${tool.name}.${name}`).toBeTruthy();
      }
    }
  });

  it("offers each operation's roots on its tool", () => {
    for (const operation of OPERATIONS) {
      const tool = tools.find((t) => t.name === operation.tool);
      const root = tool?.inputSchema.properties?.["root"] as {
        properties: { type: { enum: string[] } };
      };
      expect(root.properties.type.enum, operation.tool).toEqual(
        operation.roots.filter((r) => r !== "me")
      );
    }
  });
});

describe.each(OPERATIONS)("$method $path ($tool)", (operation) => {
  it("sends the documented request for every root", async () => {
    for (const root of operation.roots) {
      const sent = fakeGraph(() => reply(operation));
      const args =
        root === "me"
          ? operation.args
          : { ...operation.args, root: { type: root, id: rootArgs[root] } };
      const result = await client.callTool({
        name: operation.tool,
        arguments: args,
      });

      expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
      expect(sent).toHaveLength(1);
      const request = sent[0]!;
      const prefix =
        root === "me"
          ? "/me"
          : `/${root}/${encodeURIComponent(rootArgs[root])}`;
      expect(request.method).toBe(operation.method);
      expect(request.url.href.split("?")[0]).toBe(
        `${GRAPH}${prefix}/onenote${operation.path}`
      );
      expect(request.headers.get("authorization")).toBe("Bearer test-token");
      for (const [key, value] of Object.entries(operation.query ?? {})) {
        expect(request.url.searchParams.get(key)).toBe(value);
      }
      if (operation.body !== undefined) {
        expect(JSON.parse(request.body as string)).toEqual(operation.body);
      }
    }
  });

  it("requires the operation's required inputs", () => {
    const tool = tools.find((t) => t.name === operation.tool)!;
    const inputs = Object.keys(tool.inputSchema.properties ?? {});
    for (const name of operation.required) expect(inputs).toContain(name);
    // Only inputs every operation behind a tool needs are required in its schema.
    for (const name of tool.inputSchema.required ?? []) {
      expect(operation.required).toContain(name);
    }
  });
});

describe("composite tools", () => {
  it("search-pages filters on the title and escapes quotes", async () => {
    const sent = fakeGraph(() => jsonReply({ value: [] }));
    await client.callTool({
      name: "search-pages",
      arguments: { query: "Bob's", sectionId: "s1" },
    });
    expect(sent[0]?.url.pathname).toBe("/v1.0/me/onenote/sections/s1/pages");
    expect(sent[0]?.url.searchParams.get("$filter")).toBe(
      "contains(tolower(title),'bob''s')"
    );
    expect(sent[0]?.url.searchParams.has("search")).toBe(false);
  });

  it("get-notebook-hierarchy completes deep and paged levels", async () => {
    const next = `${GRAPH}/me/onenote/notebooks?$skiptoken=2`;
    const sent = fakeGraph(({ url }) => {
      if (url.pathname.endsWith("/sectionGroups/deep")) {
        return jsonReply({ id: "deep", sections: [{ id: "s-deep" }] });
      }
      if (url.searchParams.has("$skiptoken")) {
        return jsonReply({
          value: [{ id: "nb2", sections: [], sectionGroups: [] }],
        });
      }
      return jsonReply({
        "@odata.nextLink": next,
        value: [
          {
            id: "nb1",
            sections: [],
            "sections@odata.nextLink": `${GRAPH}/me/onenote/notebooks?$skiptoken=2`,
            sectionGroups: [
              { id: "g1", sections: [], sectionGroups: [{ id: "deep" }] },
            ],
          },
        ],
      });
    });
    const result = await client.callTool({
      name: "get-notebook-hierarchy",
      arguments: {},
    });
    expect(result.isError).toBeFalsy();
    expect(JSON.stringify(result.structuredContent)).toContain("s-deep");
    expect(
      (result.structuredContent as { items: unknown[] }).items
    ).toHaveLength(2);
    expect(sent).toHaveLength(4);
  });
});
