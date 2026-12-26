/**
 * Notebook > section group > section tree.
 *
 * Graph limits $expand to two levels, so deeper section groups are fetched one
 * at a time.
 */

import type { OneNoteClient } from "./client.js";
import { getAll } from "./graph.js";
import { OneNoteClientError } from "./types.js";
import { sanitizeId } from "../utils/validation.js";

const SECTION_FIELDS = "$select=id,displayName,isDefault,self";
const GROUP_EXPAND =
  `sections(${SECTION_FIELDS}),` + "sectionGroups($select=id,displayName,self)";
const NOTEBOOK_EXPAND =
  `sections(${SECTION_FIELDS}),` +
  `sectionGroups($select=id,displayName,self;$expand=${GROUP_EXPAND})`;

const MAX_DEPTH = 10;

interface Node {
  id?: string;
  sections?: unknown[];
  sectionGroups?: Node[];
  "sections@odata.nextLink"?: string;
  "sectionGroups@odata.nextLink"?: string;
}

/** Append the remaining pages of an expanded collection. */
async function completeExpanded(
  client: OneNoteClient,
  node: Node,
  key: "sections" | "sectionGroups"
): Promise<void> {
  const link = node[`${key}@odata.nextLink`];
  if (link === undefined) return;
  const rest = await getAll(client, { path: link });
  const expanded: unknown[] = node[key] ?? [];
  // The undefined link is dropped when the tree is serialised.
  Object.assign(node, {
    [key]: [...expanded, ...rest],
    [`${key}@odata.nextLink`]: undefined,
  });
}

async function completeNode(
  client: OneNoteClient,
  root: string,
  node: Node,
  depth: number
): Promise<void> {
  if (depth > MAX_DEPTH) {
    throw new OneNoteClientError(
      `Section groups are nested more than ${MAX_DEPTH} levels deep; browse them with list-section-groups`,
      "TOO_LARGE"
    );
  }

  // Groups below the $expand limit arrive without their children.
  if (depth > 0 && (!node.sections || !node.sectionGroups) && node.id) {
    const full = (await client.json({
      path: `${root}/sectionGroups/${sanitizeId(node.id, "sectionGroupId")}`,
      query: { $select: "id,displayName,self", $expand: GROUP_EXPAND },
    })) as Node;
    Object.assign(node, full);
  }

  await completeExpanded(client, node, "sections");
  await completeExpanded(client, node, "sectionGroups");

  for (const group of node.sectionGroups ?? []) {
    await completeNode(client, root, group, depth + 1);
  }
}

/** @param root - OneNote root path, such as `/me/onenote`. */
export async function getHierarchy(
  client: OneNoteClient,
  root: string
): Promise<unknown[]> {
  const notebooks = (await getAll(client, {
    path: `${root}/notebooks`,
    query: {
      $select: "id,displayName,isDefault,isShared,userRole,self",
      $expand: NOTEBOOK_EXPAND,
    },
  })) as Node[];

  for (const notebook of notebooks) {
    await completeNode(client, root, notebook, 0);
  }
  return notebooks;
}
