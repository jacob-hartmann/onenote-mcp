# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [2.0.0] - 2026-12-26

Full coverage of the OneNote API in Microsoft Graph v1.0, on MCP 2026-07-28.

### Breaking changes

| Old                                                                                     | New                                                           |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| List tools returned `{ notebooks }`, `{ sectionGroups }`, `{ sections }` or `{ pages }` | `{ items, nextLink }`, one page per call                      |
| `search-pages` sent an undocumented `$search` and claimed to search content             | Matches page titles only (documented `title` filter)          |
| `get-notebook-hierarchy` returned `{ notebooks }`                                       | `{ items }`, and fails rather than returning part of the tree |
| `update-page` and `delete-page` returned a sentence                                     | `{ success, pageId }`                                         |
| Section names could contain a backslash                                                 | Rejected, as OneNote does not allow it                        |
| HTTP mode kept sessions (`Mcp-Session-Id`, `GET` and `DELETE` on `/mcp`)                | Stateless; only `POST` is used                                |
| HTTP mode on a loopback address accepted any `Origin` on its OAuth endpoints            | Only localhost origins                                        |

An HTTP sign-in no longer writes the local token file. A stdio session on the same machine needs its own sign-in.

### Added

- Tools: `create-notebook`, `get-recent-notebooks`, `get-notebook-from-web-url`, `copy-notebook`, `create-section-group`, `copy-section-to-notebook`, `copy-section-to-section-group`, `copy-page-to-section`, `get-resource` and `get-operation`.
- A `root` input for the notebooks of users, groups and SharePoint sites.
- OData inputs (`filter`, `orderby`, `select`, `expand`, `top`, `skip`, `count`) on list tools.
- Images and files in `create-page` and `update-page`, supplied as base64.
- Output schemas, titles and annotations on tools.
- Resources for section groups, sections and single objects, with ID completion.
- `ONENOTE_TOOLSETS` and `ONENOTE_READ_ONLY`.
- `iss` in OAuth authorization responses (RFC 9207).

### Changed

- Moved to the MCP TypeScript SDK 2 packages and protocol 2026-07-28. 2025 clients still work.
- Requests to Graph have a timeout and retry throttling and transient errors. A `POST` is repeated only after HTTP 429.

### Fixed

- Void elements such as `<br/>` were written as `<br//>`.
- `ONENOTE_GRAPH_BASE_URL` was documented but ignored.
- HTTP mode answered an invalid bearer token or grant with status 500.
- HTTP mode reported a successful start when its port was already taken.
- Long lists and deep hierarchies could be returned incomplete without saying so.

### Security

- IDs of `.` or `..` are rejected, so they cannot change the request path.
- Only same-host links and redirects are followed with the access token.
- A client can revoke only the tokens issued to it.
- HTTP mode keeps users' Microsoft tokens in memory only. Before, each sign-in or refresh overwrote the local token file, so a stdio session could act as the last HTTP user. stdio now needs its own sign-in.

## [1.1.0] - 2026-12-26

Dependency release. Tools, resources and prompts are unchanged.

### Changed

- Updated runtime dependencies: `@modelcontextprotocol/sdk` 1.32.3, `express-rate-limit` 8.7.6, `helmet` 9.0.0 and `dotenv` 18.0.10.
- Updated development tooling, including TypeScript 6, Vitest 5 and ESLint 10.17, and the pinned GitHub Actions.

### Security

- Refreshed the lockfile to resolve a critical and two high advisories in `cross-spawn` (GHSA-ghv9-86vm-4v8m, GHSA-m6qr-m48x-3xhh, GHSA-w3gc-668g-rf8f) and a low advisory in `hono` (GHSA-fchq-xxfc-3c5m). `pnpm audit` reports no known vulnerabilities.

## [1.0.3] - 2026-11-26

Dependency and security maintenance release. No changes to the tool, resource, or prompt surface. `initialize`, `tools/list`, `resources/list`, `resources/templates/list` and `prompts/list` responses are identical to 1.0.2.

### Security

- Updated `@modelcontextprotocol/sdk` 1.27.1 → 1.32.2 and `zod` 4.3.6 → 4.6.7 to resolve published advisories (including GHSA-f897-62hf-6gxq)
- Updated `express` to ^5.3.0 and `express-rate-limit` to ^8.7.5, picking up patched `body-parser`, `path-to-regexp`, `qs`, `proxy-addr` and `ip-address`
- `pnpm audit --prod` now reports no known vulnerabilities

### Changed

- Updated `helmet` to ^8.3.0 and `dotenv` to ^17.4.2
- Tool input-validation errors are now formatted by the MCP SDK as `<message> at <path>` (for example `Invalid input: expected string, received undefined at pageId`) instead of a JSON dump of the validation issues. The error code (-32602) and `isError` are unchanged
- The stdio transport (MCP SDK) now rejects a single incoming JSON-RPC message larger than 10 MB. This is SDK hardening: the largest valid `create-page` request is still accepted
- HTTP mode: the rate limiter uses the `limit` option instead of its deprecated alias `max` (same limit: 100 requests/minute)

### Infrastructure

- Development tooling updated within current majors (eslint, typescript-eslint, prettier, tsx, vitest, @types/node, MCP Inspector); `tsup` 8 → 9 to pick up a patched `esbuild`
- GitHub Actions updated (checkout v7, setup-node v6.4, pnpm/action-setup v6, harden-runner v2.19.4, codeql-action v4.36.2, dependency-review-action v5, upload-artifact v7.0.1, action-gh-release v3); all remain pinned to commit SHAs

## [1.0.0] - 2026-02-22

### Added

- 16 MCP tools for OneNote read/write access:
  - Notebook tools: `list-notebooks`, `get-notebook`, `get-notebook-hierarchy`
  - Section group tools: `list-section-groups`, `get-section-group`
  - Section tools: `list-sections`, `get-section`, `create-section`
  - Page tools: `list-pages`, `get-page`, `get-page-content`, `get-page-preview`, `create-page`, `update-page`, `delete-page`, `search-pages`
- 5 MCP resources with URI templates:
  - `onenote://notebooks` -- list all notebooks
  - `onenote://notebooks/{notebookId}` -- single notebook with sections
  - `onenote://notebooks/{notebookId}/sections` -- sections in a notebook
  - `onenote://sections/{sectionId}/pages` -- pages in a section
  - `onenote://pages/{pageId}` -- HTML content of a page
- 3 MCP prompt templates: `summarize-page`, `search-notes`, `create-note`
- Microsoft Graph API client with error handling, pagination, and retry flags
- Graph API type definitions for notebooks, sections, section groups, and pages
- HTML utility helpers for page content processing
- Default OAuth scope updated to `Notes.ReadWrite` for write operations

### Changed

- CI workflow now excludes tag pushes to prevent duplicate runs with release workflow
- Release workflow now accepts a `tag` input for manual dispatch
- Release workflow now runs typecheck, lint, and format checks before publishing
- tsup config now injects shebang banner for Unix/macOS CLI compatibility
- package.json now includes `exports` field for proper ESM resolution

### Infrastructure

- STDIO server entrypoint and MCP registration boundaries
- OAuth, token-store, auth, and client foundations for OneNote
- CI/CD, security workflows, and release automation

## [0.1.0] - 2026-02-16

### Added

- Initial project bootstrap
