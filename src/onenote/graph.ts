/**
 * Graph OneNote paths and collection paging.
 */

import type { GraphRequest, OneNoteClient } from "./client.js";
import { OneNoteClientError } from "./types.js";
import { sanitizeId } from "../utils/validation.js";
import { ONENOTE_MAX_PAGINATION_PAGES } from "../constants.js";

/** Containers other than the signed-in user that can own OneNote content. */
export type RootType = "users" | "groups" | "sites";

export interface Root {
  type: RootType;
  id: string;
}

/** `/me/onenote`, or the same under a user, group, or SharePoint site. */
export function rootPath(root?: Root): string {
  return root
    ? `/${root.type}/${sanitizeId(root.id, "root.id")}/onenote`
    : "/me/onenote";
}

export interface Collection {
  items: unknown[];
  nextLink?: string | undefined;
  count?: number | undefined;
}

function toCollection(data: unknown): Collection {
  const body = data as {
    value?: unknown;
    "@odata.nextLink"?: unknown;
    "@odata.count"?: unknown;
  } | null;
  // A missing or null value is an empty list.
  const value = body?.value ?? [];
  if (!Array.isArray(value)) {
    throw new OneNoteClientError(
      "Microsoft Graph did not return a collection",
      "UNKNOWN"
    );
  }
  const nextLink = body?.["@odata.nextLink"];
  const count = body?.["@odata.count"];
  return {
    items: value,
    ...(typeof nextLink === "string" && { nextLink }),
    ...(typeof count === "number" && { count }),
  };
}

/** Fetch one page of a collection. */
export async function getCollection(
  client: OneNoteClient,
  request: GraphRequest
): Promise<Collection> {
  return toCollection(await client.json(request));
}

/**
 * Check that a nextLink supplied by a caller points at the named OneNote
 * collection, so that the cursor cannot be used to read other Graph data.
 */
export function checkNextLink(
  client: OneNoteClient,
  nextLink: string,
  collection: string
): string {
  const segments = client
    .resolveUrl(nextLink)
    .pathname.toLowerCase()
    .split("/");
  if (
    !segments.includes("onenote") ||
    segments.at(-1) !== collection.toLowerCase()
  ) {
    throw new OneNoteClientError(
      `nextLink is not a OneNote ${collection} link returned by this tool`,
      "INVALID_REQUEST"
    );
  }
  return nextLink;
}

/** Follow every nextLink. Fails instead of returning a partial list. */
export async function getAll(
  client: OneNoteClient,
  request: GraphRequest
): Promise<unknown[]> {
  const items: unknown[] = [];
  let next: GraphRequest = request;
  for (let page = 0; page < ONENOTE_MAX_PAGINATION_PAGES; page++) {
    const result = await getCollection(client, next);
    items.push(...result.items);
    if (result.nextLink === undefined) return items;
    next = { path: result.nextLink };
  }
  throw new OneNoteClientError(
    `The list has more than ${ONENOTE_MAX_PAGINATION_PAGES} result pages; use a list tool and follow nextLink`,
    "TOO_LARGE"
  );
}
