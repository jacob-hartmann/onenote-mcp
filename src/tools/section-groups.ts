/**
 * Section group tools.
 */

import { z } from "zod";
import { SECTION_GROUP_SELECT_FIELDS } from "../constants.js";
import { rootPath } from "../onenote/graph.js";
import { OneNoteClientError } from "../onenote/types.js";
import {
  defineTool,
  entityResult,
  expandInput,
  idInput,
  listInputs,
  listOutput,
  listResult,
  rootInput,
  sectionGroupSchema,
  segment,
  selectInput,
  type ToolDefinition,
} from "./shared.js";

/** Characters OneNote rejects in section and section group names. */
export const SECTION_NAME = /^[^?*\\/:<>|&#'%~]+$/;
export const SECTION_NAME_MESSAGE =
  "Names cannot contain ? * / : < > | & # ' % ~ or \\";

export function sectionName(description: string): z.ZodString {
  return z
    .string()
    .min(1)
    .max(50)
    .regex(SECTION_NAME, SECTION_NAME_MESSAGE)
    .describe(`${description} (max 50; not ? * \\ / : < > | & # ' % ~)`);
}

export const parentInputs = {
  notebookId: z
    .string()
    .min(1)
    .optional()
    .describe("ID of the parent notebook"),
  sectionGroupId: z
    .string()
    .min(1)
    .optional()
    .describe("ID of the parent section group"),
};

interface ParentArgs {
  notebookId?: string | undefined;
  sectionGroupId?: string | undefined;
}

/** `/sectionGroups/{id}`, `/notebooks/{id}`, or empty. The group wins. */
export function parentPath({ notebookId, sectionGroupId }: ParentArgs): string {
  if (sectionGroupId !== undefined) {
    return `/sectionGroups/${segment(sectionGroupId, "sectionGroupId")}`;
  }
  return notebookId === undefined
    ? ""
    : `/notebooks/${segment(notebookId, "notebookId")}`;
}

export function requireOneParent(args: ParentArgs): string {
  if ((args.notebookId === undefined) === (args.sectionGroupId === undefined)) {
    throw new OneNoteClientError(
      "Provide exactly one of notebookId or sectionGroupId",
      "INVALID_REQUEST"
    );
  }
  return parentPath(args);
}

export const sectionGroupTools: ToolDefinition[] = [
  defineTool({
    group: "section-groups",
    name: "list-section-groups",
    title: "List Section Groups",
    description:
      "List all section groups, or those directly inside a notebook or section group (sectionGroupId wins). Returns one page; follow nextLink for more.",
    kind: "read",
    input: z.object({ ...parentInputs, ...listInputs, root: rootInput() }),
    output: listOutput(sectionGroupSchema),
    run: async (args, client) =>
      listResult(client, args, {
        path: `${rootPath(args.root)}${parentPath(args)}/sectionGroups`,
        select: SECTION_GROUP_SELECT_FIELDS,
      }),
  }),
  defineTool({
    group: "section-groups",
    name: "get-section-group",
    title: "Get Section Group",
    description:
      "Get one section group, by default with its sections and section groups.",
    kind: "read",
    input: z.object({
      sectionGroupId: idInput("Section group ID, from list-section-groups"),
      select: selectInput,
      expand: expandInput.default("sections,sectionGroups"),
      root: rootInput(),
    }),
    output: sectionGroupSchema,
    run: async ({ sectionGroupId, select, expand, root }, client) =>
      entityResult(
        await client.json({
          path: `${rootPath(root)}/sectionGroups/${segment(sectionGroupId, "sectionGroupId")}`,
          query: { $select: select, $expand: expand || undefined },
        })
      ),
  }),
  defineTool({
    group: "section-groups",
    name: "create-section-group",
    title: "Create Section Group",
    description:
      "Create a section group in a notebook or in another section group. Give exactly one parent.",
    kind: "create",
    input: z.object({
      displayName: sectionName("Section group name"),
      ...parentInputs,
      root: rootInput(),
    }),
    output: sectionGroupSchema,
    run: async ({ displayName, root, ...parents }, client) =>
      entityResult(
        await client.json({
          method: "POST",
          path: `${rootPath(root)}${requireOneParent(parents)}/sectionGroups`,
          json: { displayName },
        })
      ),
  }),
];
