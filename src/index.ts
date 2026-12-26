/**
 * OneNote MCP Server
 *
 * A Model Context Protocol (MCP) server for Microsoft OneNote.
 *
 * - **stdio** (default): for local clients. Logging goes to stderr only.
 * - **http** (`MCP_TRANSPORT=http`): stateless Streamable HTTP with an OAuth
 *   proxy to Microsoft.
 *
 * @see https://modelcontextprotocol.io/
 * @see https://learn.microsoft.com/en-us/graph/onenote-concept-overview
 */

import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { createServer, SERVER_NAME, SERVER_VERSION } from "./mcp-server.js";
import { loadToolsetOptions } from "./tools/toolsets.js";

async function main(): Promise<void> {
  const toolsets = loadToolsetOptions();

  if (process.env["MCP_TRANSPORT"] === "http") {
    const { getHttpServerConfig, startHttpServer } =
      await import("./server/index.js");

    const config = getHttpServerConfig();
    if (!config) {
      console.error(
        `[${SERVER_NAME}] HTTP transport requires ONENOTE_OAUTH_CLIENT_ID and ONENOTE_OAUTH_CLIENT_SECRET, and HTTPS for a non-localhost issuer URL.`
      );
      process.exit(1);
    }

    console.error(
      `[${SERVER_NAME}] Starting server v${SERVER_VERSION} (http transport)...`
    );
    await startHttpServer((http) => createServer({ toolsets, http }), config);
    return;
  }

  console.error(
    `[${SERVER_NAME}] Starting server v${SERVER_VERSION} (stdio transport)...`
  );
  const stdio = serveStdio(() => createServer({ toolsets }), {
    onerror: (error) => {
      console.error(`[${SERVER_NAME}] ${error.message}`);
    },
  });

  const shutdown = (): void => {
    void stdio.close();
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);
}

main().catch((error: unknown) => {
  console.error(
    `[${SERVER_NAME}] Fatal error:`,
    error instanceof Error ? error.message : error
  );
  process.exit(1);
});
