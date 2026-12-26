/**
 * Tool registration, filtered by ONENOTE_TOOLSETS and ONENOTE_READ_ONLY.
 */

import type { McpServer } from "@modelcontextprotocol/server";
import type { OneNoteClient } from "../onenote/client.js";
import {
  checkOutput,
  errorResult,
  TOOL_GROUPS,
  type ToolDefinition,
  type ToolGroup,
  type ToolKind,
} from "./shared.js";

export interface ToolsetOptions {
  groups: ReadonlySet<ToolGroup>;
  readOnly: boolean;
}

/** Read the options from the environment. Throws on an unknown group name. */
export function loadToolsetOptions(
  env: NodeJS.ProcessEnv = process.env
): ToolsetOptions {
  const names = (env["ONENOTE_TOOLSETS"] ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name !== "");
  const unknown = names.filter(
    (name) => !(TOOL_GROUPS as readonly string[]).includes(name)
  );
  if (unknown.length > 0) {
    throw new Error(
      `Unknown ONENOTE_TOOLSETS value: ${unknown.join(", ")}. Valid values: ${TOOL_GROUPS.join(", ")}.`
    );
  }
  return {
    groups: new Set(
      names.length > 0 ? (names as ToolGroup[]) : [...TOOL_GROUPS]
    ),
    readOnly: env["ONENOTE_READ_ONLY"]?.trim().toLowerCase() === "true",
  };
}

const ANNOTATIONS: Record<
  ToolKind,
  { readOnly: boolean; destructive: boolean; idempotent: boolean }
> = {
  read: { readOnly: true, destructive: false, idempotent: true },
  create: { readOnly: false, destructive: false, idempotent: false },
  update: { readOnly: false, destructive: true, idempotent: false },
  delete: { readOnly: false, destructive: true, idempotent: true },
};

export function registerToolDefinitions(
  server: McpServer,
  definitions: readonly ToolDefinition[],
  options: ToolsetOptions,
  getClient: () => Promise<OneNoteClient>
): void {
  for (const tool of definitions) {
    if (!options.groups.has(tool.group)) continue;
    if (options.readOnly && tool.kind !== "read") continue;

    const hints = ANNOTATIONS[tool.kind];
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        inputSchema: tool.input,
        ...(tool.output && { outputSchema: tool.output }),
        annotations: {
          readOnlyHint: hints.readOnly,
          destructiveHint: hints.destructive,
          idempotentHint: hints.idempotent,
          openWorldHint: true,
        },
      },
      async (args: unknown) => {
        try {
          return checkOutput(
            tool,
            await tool.run(args as never, await getClient())
          );
        } catch (error) {
          return errorResult(error);
        }
      }
    );
  }
}
