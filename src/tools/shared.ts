/**
 * Shared tool building blocks: definitions, annotations, results, the root
 * selector, list inputs, and response schemas.
 */

import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { OneNoteClient } from "../onenote/client.js";
import {
  checkNextLink,
  getCollection,
  type Root,
  type RootType,
} from "../onenote/graph.js";
import { OneNoteClientError, type OneNoteErrorCode } from "../onenote/types.js";
import { sanitizeId } from "../utils/validation.js";

export const TOOL_GROUPS = [
  "notebooks",
  "section-groups",
  "sections",
  "pages",
  "operations",
] as const;

export type ToolGroup = (typeof TOOL_GROUPS)[number];

/** What a tool does to the user's data; decides its annotations. */
export type ToolKind = "read" | "create" | "update" | "delete";

export interface ToolDefinition {
  group: ToolGroup;
  name: string;
  title: string;
  description: string;
  kind: ToolKind;
  input: z.ZodObject;
  output?: z.ZodObject;
  run: (args: never, client: OneNoteClient) => Promise<CallToolResult>;
}

/** Define a tool with its handler arguments typed from the input schema. */
export function defineTool<S extends z.ZodObject>(definition: {
  group: ToolGroup;
  name: string;
  title: string;
  description: string;
  kind: ToolKind;
  input: S;
  output?: z.ZodObject;
  run: (args: z.output<S>, client: OneNoteClient) => Promise<CallToolResult>;
}): ToolDefinition {
  return definition;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

export function jsonResult(data: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
    structuredContent: data,
  };
}

/** Wrap a single Graph object; an empty response becomes `{}`. */
export function entityResult(data: unknown): CallToolResult {
  return jsonResult((data ?? {}) as Record<string, unknown>);
}

const NEXT_STEPS: Partial<Record<OneNoteErrorCode, string>> = {
  MISSING_TOKEN: "Sign in to Microsoft again.",
  UNAUTHORIZED: "Sign in to Microsoft again.",
  FORBIDDEN:
    "Check that the account can access this item. Group, site, and other users' notebooks need extra OAuth scopes; see the README.",
  NOT_FOUND: "Check the ID with one of the list tools.",
  INVALID_REQUEST: "Correct the input and try again.",
  CONFLICT: "Use a different name or reload the current state.",
  TOO_LARGE: "Send or request less data.",
  RATE_LIMITED: "Wait before trying again.",
  SERVER_ERROR: "Check whether the change was applied before trying again.",
  TIMEOUT: "Check whether the change was applied before trying again.",
  NETWORK_ERROR: "Check whether the change was applied before trying again.",
};

export function errorResult(error: unknown): CallToolResult {
  let text = error instanceof Error ? error.message : "Unknown error";
  if (error instanceof OneNoteClientError) {
    const status = error.statusCode ? ` (HTTP ${error.statusCode})` : "";
    const next = NEXT_STEPS[error.code];
    text = `OneNote API error [${error.code}]${status}: ${error.message}${next ? `\n${next}` : ""}`;
  }
  return { content: [{ type: "text", text }], isError: true };
}

/**
 * The SDK rejects structuredContent that does not match outputSchema, which
 * would turn a completed write into an error that invites a repeat. Null the
 * values that do not fit; the text content keeps the original response.
 */
export function checkOutput(
  tool: Pick<ToolDefinition, "output">,
  result: CallToolResult
): CallToolResult {
  if (!tool.output || result.isError) return result;
  const parsed = tool.output.safeParse(result.structuredContent);
  if (parsed.success) return result;

  const repaired: unknown = structuredClone(result.structuredContent);
  for (const issue of parsed.error.issues) {
    const key = issue.path.at(-1);
    let parent: unknown = repaired;
    for (const step of issue.path.slice(0, -1)) {
      parent = (parent as Record<PropertyKey, unknown> | null | undefined)?.[
        step
      ];
    }
    if (key !== undefined && typeof parent === "object" && parent !== null) {
      (parent as Record<PropertyKey, unknown>)[key] = null;
    }
  }
  if (tool.output.safeParse(repaired).success) {
    return {
      ...result,
      structuredContent: repaired,
    };
  }
  return {
    content: [
      {
        type: "text",
        text: `The request succeeded, so do not repeat it. The response had an unexpected shape:\n${JSON.stringify(result.structuredContent)}`,
      },
    ],
    isError: true,
  };
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------

export function idInput(description: string): z.ZodString {
  return z.string().min(1).describe(description);
}

/** Encode an ID for use as a path segment. */
export function segment(id: string, name: string): string {
  return sanitizeId(id, name);
}

export const ALL_ROOTS = ["users", "groups", "sites"] as const;
export const COPY_ROOTS = ["users", "groups"] as const;

/** Optional owner of the notebooks; omitted means the signed-in user. */
export function rootInput(
  allowed: readonly [RootType, ...RootType[]] = ALL_ROOTS
): z.ZodOptional<z.ZodType<Root>> {
  return z
    .object({
      type: z
        .enum(allowed)
        .describe("Kind of container that owns the notebooks"),
      id: z
        .string()
        .min(1)
        .describe("User ID or principal name, group ID, or site ID"),
    })
    .describe(
      "Whose OneNote content to use. Omit for the signed-in user (/me). Other roots need extra OAuth scopes."
    )
    .optional();
}

export const selectInput = z
  .string()
  .optional()
  .describe("OData $select: comma-separated properties to return");

export const expandInput = z
  .string()
  .optional()
  .describe("OData $expand: related objects to include");

export const listInputs = {
  filter: z
    .string()
    .optional()
    .describe("OData $filter expression, for example isDefault eq true"),
  orderby: z
    .string()
    .optional()
    .describe("OData $orderby, for example lastModifiedDateTime desc"),
  select: selectInput,
  expand: expandInput,
  top: z
    .number()
    .int()
    .min(1)
    .max(100)
    .optional()
    .describe("Maximum number of items in this page of results (1-100)"),
  skip: z.number().int().min(0).optional().describe("Number of items to skip"),
  count: z
    .boolean()
    .optional()
    .describe("Also return the total number of matching items"),
  nextLink: z
    .string()
    .optional()
    .describe(
      "nextLink from an earlier result, to get the following page. All other list inputs are then ignored."
    ),
};

export interface ListArgs {
  filter?: string | undefined;
  orderby?: string | undefined;
  select?: string | undefined;
  expand?: string | undefined;
  top?: number | undefined;
  skip?: number | undefined;
  count?: boolean | undefined;
  nextLink?: string | undefined;
}

/** Fetch one page and describe how to get the next one. */
export async function listResult(
  client: OneNoteClient,
  args: ListArgs,
  options: {
    /** Path of the collection, below the version prefix. */
    path: string;
    /** `$select` used when the caller gives none. */
    select?: string;
    query?: Record<string, string | boolean>;
  }
): Promise<CallToolResult> {
  const collection = options.path.slice(options.path.lastIndexOf("/") + 1);
  const page = await getCollection(
    client,
    args.nextLink !== undefined
      ? { path: checkNextLink(client, args.nextLink, collection) }
      : {
          path: options.path,
          query: {
            $filter: args.filter,
            $orderby: args.orderby,
            $select: args.select ?? options.select,
            $expand: args.expand,
            $top: args.top,
            $skip: args.skip,
            $count: args.count,
            ...options.query,
          },
        }
  );

  // Graph does not always send nextLink when the caller set $top.
  const nextSkip =
    page.nextLink === undefined &&
    args.nextLink === undefined &&
    args.top !== undefined &&
    page.items.length >= args.top
      ? (args.skip ?? 0) + page.items.length
      : undefined;

  return jsonResult({ ...page, ...(nextSkip !== undefined && { nextSkip }) });
}

// ---------------------------------------------------------------------------
// Output schemas
// ---------------------------------------------------------------------------

const text = z.string().nullish();
const flag = z.boolean().nullish();
const num = z.number().nullish();
const links = z.unknown().optional();
const parent = z.looseObject({ id: text, displayName: text }).nullish();
const children = z.array(z.looseObject({ id: text }).nullable()).nullish();

const timestamps = {
  id: text,
  createdDateTime: text,
  lastModifiedDateTime: text,
  self: text,
};

export const notebookSchema = z.looseObject({
  ...timestamps,
  displayName: text,
  isDefault: flag,
  isShared: flag,
  userRole: text,
  sectionsUrl: text,
  sectionGroupsUrl: text,
  links,
  sections: children,
  sectionGroups: children,
});

export const sectionGroupSchema = z.looseObject({
  ...timestamps,
  displayName: text,
  sectionsUrl: text,
  sectionGroupsUrl: text,
  parentNotebook: parent,
  parentSectionGroup: parent,
  sections: children,
  sectionGroups: children,
});

export const sectionSchema = z.looseObject({
  ...timestamps,
  displayName: text,
  isDefault: flag,
  pagesUrl: text,
  links,
  parentNotebook: parent,
  parentSectionGroup: parent,
});

export const pageSchema = z.looseObject({
  ...timestamps,
  title: text,
  level: num,
  order: num,
  contentUrl: text,
  links,
  parentNotebook: parent,
  parentSection: parent,
});

export function listOutput(item: z.ZodType): z.ZodObject {
  return z.object({
    items: z.array(item.nullable()),
    nextLink: z.string().optional().describe("Pass back to get the next page"),
    count: z.number().optional(),
    nextSkip: z
      .number()
      .optional()
      .describe("A full page came back without nextLink; pass as skip"),
  });
}
