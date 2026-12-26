/**
 * HTTP Server for MCP
 *
 * Express app with:
 * - OAuth authorization server endpoints (via mcpAuthRouter)
 * - OAuth callback from Microsoft
 * - Stateless MCP endpoint behind Bearer auth
 * - Security hardening (Host/Origin checks, helmet, rate limiting, CORS,
 *   cache control, body size limit)
 */

import type { Server } from "node:http";
import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import {
  localhostHostValidation,
  localhostOriginValidation,
  requireBearerAuth,
} from "@modelcontextprotocol/express";
import { toNodeHandler } from "@modelcontextprotocol/node";
import {
  createMcpHandler,
  type AuthInfo,
  type McpServer,
} from "@modelcontextprotocol/server";
import { mcpAuthRouter } from "@modelcontextprotocol/server-legacy/auth";

import { isLocalhost, type HttpServerConfig } from "./config.js";
import {
  OneNoteProxyOAuthProvider,
  handleMicrosoftOAuthCallback,
} from "./onenote-oauth-provider.js";
import { getServerTokenStore } from "./server-token-store.js";
import { isCorsAllowedPath } from "./cors.js";
import { JSONRPC_ERROR_INTERNAL } from "../constants.js";
import { escapeHtml } from "../utils/html.js";

/** Token cleanup interval in milliseconds (5 minutes) */
const TOKEN_CLEANUP_INTERVAL_MS = 5 * 60 * 1000;

/** Rate limit: max requests per window */
const RATE_LIMIT_MAX = 100;

/** Rate limit window in milliseconds (1 minute) */
const RATE_LIMIT_WINDOW_MS = 60 * 1000;

/** Largest MCP request; page uploads are up to about 4 MB before base64. */
const MCP_BODY_LIMIT = "6mb";

/** How long shutdown waits for open connections. */
const SHUTDOWN_TIMEOUT_MS = 5000;

/** Builds the MCP server for one request, with that request's identity. */
export type HttpServerFactory = (http: {
  authInfo?: AuthInfo | undefined;
}) => McpServer;

function errorPage(title: string, message: string): string {
  return `<!DOCTYPE html>
<html>
<head><title>${title}</title></head>
<body>
  <h1>${title}</h1>
  <p>${escapeHtml(message)}</p>
  <p>You can close this window.</p>
</body>
</html>`;
}

const internalError = {
  jsonrpc: "2.0",
  error: { code: JSONRPC_ERROR_INTERNAL, message: "Internal server error" },
  id: null,
};

/** Build the Express app. `close` releases the MCP handler and timers. */
export function createHttpApp(
  getServer: HttpServerFactory,
  config: HttpServerConfig
): { app: express.Express; close: () => Promise<void> } {
  const { host, issuerUrl } = config;
  const provider = new OneNoteProxyOAuthProvider(config);
  const app = express();

  // DNS rebinding protection for loopback binds.
  if (isLocalhost(`http://${host.includes(":") ? `[${host}]` : host}`)) {
    app.use(localhostHostValidation(), localhostOriginValidation());
  } else {
    console.error(
      `[onenote-mcp] Warning: listening on ${host} without Host header validation. Put the server behind a proxy that enforces it.`
    );
  }

  app.use(
    helmet({
      contentSecurityPolicy: {
        directives: {
          defaultSrc: ["'self'"],
          scriptSrc: ["'none'"],
          objectSrc: ["'none'"],
          frameAncestors: ["'none'"],
        },
      },
      // COEP would block streamed MCP responses
      crossOriginEmbedderPolicy: false,
    })
  );

  const limiter = rateLimit({
    windowMs: RATE_LIMIT_WINDOW_MS,
    limit: RATE_LIMIT_MAX,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many requests, please try again later" },
  });
  app.use("/oauth", limiter);
  app.use("/mcp", limiter);

  // CORS: open for OAuth discovery and flow endpoints, closed for /mcp
  app.use((req, res, next) => {
    if (!req.headers.origin) {
      next();
      return;
    }
    if (!isCorsAllowedPath(req.path)) {
      res.status(403).json({ error: "Cross-origin requests not allowed" });
      return;
    }
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    res.setHeader(
      "Access-Control-Allow-Headers",
      "Content-Type, Authorization"
    );
    res.setHeader("Access-Control-Max-Age", "86400");
    if (req.method === "OPTIONS") {
      res.status(204).end();
      return;
    }
    next();
  });

  const noCache: express.RequestHandler = (_req, res, next) => {
    res.setHeader(
      "Cache-Control",
      "no-store, no-cache, must-revalidate, private"
    );
    res.setHeader("Pragma", "no-cache");
    res.setHeader("Expires", "0");
    next();
  };
  for (const path of [
    "/oauth",
    "/mcp",
    "/authorize",
    "/token",
    "/register",
    "/.well-known",
  ]) {
    app.use(path, noCache);
  }

  // AS metadata, authorize, token, register, revoke. These parse their own bodies.
  app.use(
    mcpAuthRouter({
      provider,
      issuerUrl: new URL(issuerUrl),
      scopesSupported: ["read:user"],
      resourceName: "OneNote MCP Server",
    })
  );

  app.get("/oauth/callback", async (req, res) => {
    const { code, state, error, error_description } = req.query;

    if (error) {
      const errorCode = typeof error === "string" ? error : "Unknown error";
      console.error(
        `[onenote-mcp] Microsoft OAuth error: ${JSON.stringify(errorCode.slice(0, 100))}`
      );
      res
        .status(400)
        .send(
          errorPage(
            "Authorization Failed",
            typeof error_description === "string"
              ? error_description
              : errorCode
          )
        );
      return;
    }

    if (typeof code !== "string" || typeof state !== "string") {
      res
        .status(400)
        .send(errorPage("Invalid Request", "Missing code or state parameter."));
      return;
    }

    const result = await handleMicrosoftOAuthCallback(
      config,
      getServerTokenStore(),
      code,
      state
    );
    if ("error" in result) {
      res
        .status(400)
        .send(errorPage("Authorization Failed", result.errorDescription));
      return;
    }
    res.redirect(result.redirectUrl);
  });

  // Each request gets its own server instance, bound to that request's token.
  const onerror = (error: Error): void => {
    console.error("[onenote-mcp] MCP request error:", error.message);
  };
  const mcp = createMcpHandler(
    (context) => getServer({ authInfo: context.authInfo }),
    { onerror }
  );
  const handleMcp = toNodeHandler(mcp, { onerror });

  app.all(
    "/mcp",
    requireBearerAuth({
      verifier: provider,
      resourceMetadataUrl: `${issuerUrl}/.well-known/oauth-protected-resource`,
    }),
    express.json({ limit: MCP_BODY_LIMIT }),
    async (req, res) => {
      await handleMcp(req, res, req.body);
    }
  );

  // Always answer errors with JSON, without internal details.
  app.use(
    (
      err: Error & { status?: number },
      _req: express.Request,
      res: express.Response,
      _next: express.NextFunction
    ) => {
      console.error("[onenote-mcp] Unhandled error:", err.message);
      if (res.headersSent) return;
      if (err.status !== undefined && err.status >= 400 && err.status < 500) {
        res.status(err.status).json({ error: "Invalid request" });
        return;
      }
      res.status(500).json(internalError);
    }
  );

  const cleanup = setInterval(() => {
    getServerTokenStore().cleanup();
  }, TOKEN_CLEANUP_INTERVAL_MS);
  cleanup.unref();

  return {
    app,
    close: async (): Promise<void> => {
      clearInterval(cleanup);
      await mcp.close();
    },
  };
}

/** Start the HTTP server and shut it down cleanly on SIGINT or SIGTERM. */
export async function startHttpServer(
  getServer: HttpServerFactory,
  config: HttpServerConfig
): Promise<Server> {
  const { host, port, issuerUrl } = config;
  const { app, close } = createHttpApp(getServer, config);

  const server = await new Promise<Server>((resolve, reject) => {
    // Express 5 passes listen errors, such as a taken port, to this callback.
    const listening = app.listen(port, host, (error) => {
      if (error) reject(error);
      else resolve(listening);
    });
  });

  console.error(`[onenote-mcp] HTTP server listening on ${host}:${port}`);
  console.error(
    `[onenote-mcp] OAuth metadata: ${issuerUrl}/.well-known/oauth-authorization-server`
  );
  console.error(`[onenote-mcp] MCP endpoint: ${issuerUrl}/mcp`);

  const shutdown = (signal: string): void => {
    console.error(`[onenote-mcp] Received ${signal}, shutting down...`);
    server.close(() => {
      process.exit(0);
    });
    void close();
    setTimeout(() => {
      process.exit(0);
    }, SHUTDOWN_TIMEOUT_MS).unref();
  };
  process.once("SIGINT", () => {
    shutdown("SIGINT");
  });
  process.once("SIGTERM", () => {
    shutdown("SIGTERM");
  });

  return server;
}
