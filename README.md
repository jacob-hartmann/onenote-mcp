# OneNote MCP Server

[![CI](https://github.com/jacob-hartmann/onenote-mcp/actions/workflows/ci.yml/badge.svg)](https://github.com/jacob-hartmann/onenote-mcp/actions/workflows/ci.yml)
[![Coverage Status](https://coveralls.io/repos/github/jacob-hartmann/onenote-mcp/badge.svg?branch=main)](https://coveralls.io/github/jacob-hartmann/onenote-mcp?branch=main)
[![CodeQL](https://github.com/jacob-hartmann/onenote-mcp/actions/workflows/codeql.yml/badge.svg)](https://github.com/jacob-hartmann/onenote-mcp/actions/workflows/codeql.yml)
[![OpenSSF Scorecard](https://api.securityscorecards.dev/projects/github.com/jacob-hartmann/onenote-mcp/badge)](https://securityscorecards.dev/viewer/?uri=github.com/jacob-hartmann/onenote-mcp)
[![npm version](https://img.shields.io/npm/v/onenote-mcp)](https://www.npmjs.com/package/onenote-mcp)
[![npm downloads](https://img.shields.io/npm/dm/onenote-mcp)](https://www.npmjs.com/package/onenote-mcp)
[![License](https://img.shields.io/github/license/jacob-hartmann/onenote-mcp)](LICENSE)
[![Node](https://img.shields.io/badge/node-%3E%3D22-339933?logo=node.js&logoColor=white)](https://nodejs.org/)

A [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server for Microsoft OneNote. It covers the 32 OneNote operations documented for Microsoft Graph v1.0 with 26 tools, and adds resources and prompts. It speaks MCP 2026-07-28 and still serves 2025 clients.

## Quick Start

### Prerequisites

- Node.js v22 or higher
- A Microsoft Entra app registration with OAuth enabled
- Client ID and client secret for your app registration

### Step 1: Register an OAuth App

1. Open Microsoft Entra App registrations in Azure Portal
2. Create (or select) an application
3. Add a redirect URI: `http://localhost:3000/callback`
4. Create a client secret
5. Copy **Application (client) ID** and **client secret**

### Step 2: Configure Your MCP Client

#### Claude Desktop (Recommended)

Add to your `claude_desktop_config.json`:

**macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`  
**Windows:** `%APPDATA%\Claude\claude_desktop_config.json`

```json
{
  "mcpServers": {
    "onenote": {
      "command": "npx",
      "args": ["-y", "onenote-mcp"],
      "env": {
        "ONENOTE_OAUTH_CLIENT_ID": "your-client-id",
        "ONENOTE_OAUTH_CLIENT_SECRET": "your-client-secret"
      }
    }
  }
}
```

#### Claude Code (CLI)

```json
{
  "mcpServers": {
    "onenote": {
      "command": "npx",
      "args": ["-y", "onenote-mcp"],
      "env": {
        "ONENOTE_OAUTH_CLIENT_ID": "your-client-id",
        "ONENOTE_OAUTH_CLIENT_SECRET": "your-client-secret"
      }
    }
  }
}
```

#### Cursor

```json
{
  "mcpServers": {
    "onenote": {
      "command": "npx",
      "args": ["-y", "onenote-mcp"],
      "env": {
        "ONENOTE_OAUTH_CLIENT_ID": "your-client-id",
        "ONENOTE_OAUTH_CLIENT_SECRET": "your-client-secret"
      }
    }
  }
}
```

### Step 3: First-Time Authorization

On first use, the server will:

1. Print an OAuth authorization URL to stderr
2. Wait for you to open the URL in your browser
3. Receive the callback at localhost
4. Cache tokens locally for reuse and refresh

## Transport Mode

The server uses stdio by default.

Set `MCP_TRANSPORT=http` to serve Streamable HTTP at `/mcp` instead. In this mode the server is an OAuth proxy, so each client signs in with its own Microsoft account. Register `http://localhost:3001/oauth/callback` (or your issuer URL plus `/oauth/callback`) as a redirect URI in the Entra app. The endpoint is stateless and keeps no sessions.

On a loopback address the server only accepts localhost `Host` and `Origin` headers. If you bind to another address, put it behind a proxy that restricts them, and use an `https` `MCP_ISSUER_URL`.

## Tools

Tool groups can be selected with `ONENOTE_TOOLSETS`. `ONENOTE_READ_ONLY=true` keeps only the tools that change nothing.

### notebooks

| Tool                        | Description                                            |
| --------------------------- | ------------------------------------------------------ |
| `list-notebooks`            | List notebooks                                         |
| `get-notebook`              | Get a notebook with its sections and section groups    |
| `create-notebook`           | Create a notebook                                      |
| `get-recent-notebooks`      | List recently opened notebooks                         |
| `get-notebook-from-web-url` | Look up a notebook by its web URL                      |
| `copy-notebook`             | Copy a notebook (asynchronous)                         |
| `get-notebook-hierarchy`    | Get the whole notebook, section group and section tree |

### section-groups

| Tool                   | Description                           |
| ---------------------- | ------------------------------------- |
| `list-section-groups`  | List section groups                   |
| `get-section-group`    | Get a section group with its children |
| `create-section-group` | Create a section group                |

### sections

| Tool                            | Description                                      |
| ------------------------------- | ------------------------------------------------ |
| `list-sections`                 | List sections                                    |
| `get-section`                   | Get a section                                    |
| `create-section`                | Create a section                                 |
| `copy-section-to-notebook`      | Copy a section to a notebook (asynchronous)      |
| `copy-section-to-section-group` | Copy a section to a section group (asynchronous) |

### pages

| Tool                   | Description                                                       |
| ---------------------- | ----------------------------------------------------------------- |
| `list-pages`           | List pages in one section or in all sections                      |
| `search-pages`         | Find pages by title. Page bodies are not searched                 |
| `get-page`             | Get page metadata                                                 |
| `get-page-content`     | Get the page HTML                                                 |
| `get-page-preview`     | Get up to 300 characters of page text                             |
| `create-page`          | Create a page from HTML, with optional images and files as base64 |
| `update-page`          | Change parts of a page                                            |
| `delete-page`          | Permanently delete a page                                         |
| `copy-page-to-section` | Copy a page to a section (asynchronous)                           |
| `get-resource`         | Download an image or file from a page, up to 5 MiB                |

### operations

| Tool            | Description                |
| --------------- | -------------------------- |
| `get-operation` | Check the status of a copy |

### Lists, copies and uploads

- List tools return one page as `{ "items": [...], "nextLink": "..." }`. Pass `nextLink` back to get the next page.
- Copy tools return an `operationId`. Poll `get-operation` until it reports `completed` or `failed`.
- `create-page` and `update-page` take up to 5 `parts` (`name`, `contentType`, base64 `data`). Refer to a part from the HTML as `name:<name>`. The request limit is 4 MB. The server does not read local files.

## Other notebook roots and scopes

Tools work on your own notebooks by default. Most accept `root`, such as `{ "type": "groups", "id": "..." }`, with `type` set to `users`, `groups` or `sites`. Some tools accept fewer roots; the input schema lists them.

The default scope is `Notes.ReadWrite`, which covers your own notebooks. To reach other users', groups' or sites' notebooks, add `Notes.ReadWrite.All` (or `Notes.Read.All` for reading) to `ONENOTE_OAUTH_SCOPES`. These are work or school account permissions, and your tenant may require admin consent. The signed-in user also needs access to the notebook.

## Resources

| Resource                                    | Content                                 |
| ------------------------------------------- | --------------------------------------- |
| `onenote://notebooks`                       | All notebooks                           |
| `onenote://section-groups`                  | All section groups                      |
| `onenote://sections`                        | All sections                            |
| `onenote://notebooks/{notebookId}`          | A notebook with its sections and groups |
| `onenote://section-groups/{sectionGroupId}` | A section group                         |
| `onenote://sections/{sectionId}`            | A section                               |
| `onenote://notebooks/{notebookId}/sections` | Sections in a notebook                  |
| `onenote://sections/{sectionId}/pages`      | Pages in a section                      |
| `onenote://pages/{pageId}`                  | Page HTML                               |

The ID templates support completion.

## Prompts

| Prompt           | Description                                 |
| ---------------- | ------------------------------------------- |
| `summarize-page` | Summarize a page                            |
| `search-notes`   | Find pages by title and read them           |
| `create-note`    | Create a page in the right notebook section |

## Configuration Reference

| Variable                           | Required | Default                                                   | Description                                                                       |
| ---------------------------------- | -------- | --------------------------------------------------------- | --------------------------------------------------------------------------------- |
| `ONENOTE_OAUTH_CLIENT_ID`          | Yes\*    | -                                                         | OAuth client ID                                                                   |
| `ONENOTE_OAUTH_CLIENT_SECRET`      | Yes\*    | -                                                         | OAuth client secret                                                               |
| `ONENOTE_ACCESS_TOKEN`             | No       | -                                                         | Manual token override (bypasses OAuth)                                            |
| `ONENOTE_OAUTH_TENANT`             | No       | `common`                                                  | OAuth tenant selector                                                             |
| `ONENOTE_OAUTH_REDIRECT_URI`       | No       | `http://localhost:3000/callback`                          | OAuth callback URI                                                                |
| `ONENOTE_OAUTH_SCOPES`             | No       | `offline_access openid profile User.Read Notes.ReadWrite` | Space-delimited OAuth scopes                                                      |
| `ONENOTE_TOKEN_STORE_PATH`         | No       | platform default                                          | Token cache file path                                                             |
| `ONENOTE_OAUTH_AUTHORITY_BASE_URL` | No       | `https://login.microsoftonline.com`                       | OAuth authority base override                                                     |
| `ONENOTE_GRAPH_BASE_URL`           | No       | `https://graph.microsoft.com/v1.0`                        | Graph API base override                                                           |
| `ONENOTE_TOOLSETS`                 | No       | all groups                                                | Comma-separated: `notebooks`, `section-groups`, `sections`, `pages`, `operations` |
| `ONENOTE_READ_ONLY`                | No       | `false`                                                   | `true` exposes only tools that change nothing                                     |
| `MCP_TRANSPORT`                    | No       | `stdio`                                                   | `http` for Streamable HTTP                                                        |
| `MCP_SERVER_HOST`                  | No       | `127.0.0.1`                                               | HTTP bind address                                                                 |
| `MCP_SERVER_PORT`                  | No       | `3001`                                                    | HTTP port                                                                         |
| `MCP_ISSUER_URL`                   | No       | `http://localhost:{port}`                                 | Public URL of the HTTP server                                                     |

\* Required unless `ONENOTE_ACCESS_TOKEN` is set.

## Features

- Stdio and Streamable HTTP transports
- OAuth authorization code flow with automatic token refresh
- Secure token cache with platform-specific default locations
- Microsoft Graph API client with timeouts, retries and pagination
- Security hardening (CodeQL, dependency review, Scorecard, SBOM)
- CI/CD with automated release and npm trusted publishing

## Development

### Setup

```bash
# Clone the repo
git clone https://github.com/jacob-hartmann/onenote-mcp.git
cd onenote-mcp

# Use Node.js 22
# (macOS/Linux nvm): nvm install && nvm use
# (Windows nvm-windows): nvm install 22 && nvm use 22

# Install dependencies
pnpm install

# Copy env template
cp .env.example .env
```

### Running Locally

```bash
# Development mode (auto-reload)
pnpm dev

# Production build
pnpm build

# Production run
pnpm start
```

### Debugging

```bash
# Run from source
pnpm inspect

# Run from built output
pnpm inspect:dist
```

## Contributing

See [CONTRIBUTING.md](./CONTRIBUTING.md).

## Security

See [SECURITY.md](./SECURITY.md).

## Support

See [SUPPORT.md](./SUPPORT.md).

## License

MIT © Jacob Hartmann
