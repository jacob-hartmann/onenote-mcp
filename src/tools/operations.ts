/**
 * Long-running operation status, and the shared handling of 202 responses.
 */

import type { CallToolResult } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { OneNoteClient } from "../onenote/client.js";
import { rootPath } from "../onenote/graph.js";
import {
  defineTool,
  entityResult,
  idInput,
  jsonResult,
  rootInput,
  segment,
  type ToolDefinition,
} from "./shared.js";

const OPERATION_PATH =
  /(?:\/(users|groups|sites)\/([^/]+))?\/(?:onenote|notes)\/operations\/([^/?#]+)$/;

export const copyOutput = z.object({
  status: z.literal("accepted"),
  operationId: z
    .string()
    .optional()
    .describe("Pass to get-operation; absent if Graph returned none"),
  operationRoot: z
    .object({ type: z.string(), id: z.string() })
    .optional()
    .describe("Pass as root to get-operation"),
  operationLocation: z.string().optional(),
  note: z.string().optional(),
});

/**
 * Start a copy. Graph answers 202 with an Operation-Location header; only the
 * operation ID is taken from it, so nothing is ever fetched from that URL.
 */
export async function startCopy(
  client: OneNoteClient,
  path: string,
  body: Record<string, string | undefined>
): Promise<CallToolResult> {
  const { headers, data } = await client.accepted({
    method: "POST",
    path,
    json: body,
  });
  const location = headers.get("operation-location") ?? "";
  const [, rootType, rootId, fromHeader] = OPERATION_PATH.exec(location) ?? [];
  const fromBody = (data as { id?: unknown } | undefined)?.id;
  const operationId =
    fromHeader !== undefined
      ? decodeURIComponent(fromHeader)
      : typeof fromBody === "string"
        ? fromBody
        : undefined;
  if (operationId === undefined) {
    return jsonResult({
      status: "accepted",
      note: "The copy was accepted but Graph returned no operation ID. Do not repeat it; check the destination.",
    });
  }

  let trusted = location !== "";
  try {
    client.resolveUrl(location);
  } catch {
    trusted = false;
  }

  return jsonResult({
    status: "accepted",
    operationId,
    ...(rootType !== undefined &&
      rootId !== undefined && {
        operationRoot: { type: rootType, id: decodeURIComponent(rootId) },
      }),
    ...(trusted && { operationLocation: location }),
  });
}

export const operationTools: ToolDefinition[] = [
  defineTool({
    group: "operations",
    name: "get-operation",
    title: "Get Operation Status",
    description:
      "Get the status of a copy started by a copy-* tool. Poll until status is completed or failed.",
    kind: "read",
    input: z.object({
      operationId: idInput("Operation ID returned by a copy tool"),
      root: rootInput(),
    }),
    output: z.looseObject({
      id: z.string().nullish(),
      status: z.string().nullish(),
      createdDateTime: z.string().nullish(),
      lastActionDateTime: z.string().nullish(),
      percentComplete: z.union([z.string(), z.number()]).nullish(),
      resourceId: z.string().nullish(),
      resourceLocation: z.string().nullish(),
      error: z.unknown().optional(),
    }),
    run: async ({ operationId, root }, client) =>
      entityResult(
        await client.json({
          path: `${rootPath(root)}/operations/${segment(operationId, "operationId")}`,
        })
      ),
  }),
];
