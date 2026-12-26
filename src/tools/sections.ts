/**
 * Section tools.
 */

import { z } from "zod";
import { SECTION_SELECT_FIELDS } from "../constants.js";
import { rootPath } from "../onenote/graph.js";
import { copyOutput, startCopy } from "./operations.js";
import {
  parentInputs,
  parentPath,
  requireOneParent,
  sectionName,
} from "./section-groups.js";
import {
  COPY_ROOTS,
  defineTool,
  entityResult,
  expandInput,
  idInput,
  listInputs,
  listOutput,
  listResult,
  rootInput,
  sectionSchema,
  segment,
  selectInput,
  type ToolDefinition,
} from "./shared.js";

function copyInput(destination: string): z.ZodObject<{
  sectionId: z.ZodString;
  id: z.ZodString;
  groupId: z.ZodOptional<z.ZodString>;
  renameAs: z.ZodOptional<z.ZodString>;
  root: ReturnType<typeof rootInput>;
}> {
  return z.object({
    sectionId: idInput("ID of the section to copy"),
    id: idInput(`ID of the destination ${destination}`),
    groupId: z
      .string()
      .min(1)
      .optional()
      .describe("ID of the group that owns the destination, if it is a group"),
    renameAs: sectionName("Name of the copy").optional(),
    root: rootInput(COPY_ROOTS),
  });
}

export const sectionTools: ToolDefinition[] = [
  defineTool({
    group: "sections",
    name: "list-sections",
    title: "List Sections",
    description:
      "List all sections, or those directly inside a notebook or section group (sectionGroupId wins). Returns one page; follow nextLink for more.",
    kind: "read",
    input: z.object({ ...parentInputs, ...listInputs, root: rootInput() }),
    output: listOutput(sectionSchema),
    run: async (args, client) =>
      listResult(client, args, {
        path: `${rootPath(args.root)}${parentPath(args)}/sections`,
        select: SECTION_SELECT_FIELDS,
      }),
  }),
  defineTool({
    group: "sections",
    name: "get-section",
    title: "Get Section",
    description: "Get one section, by default with its parent notebook.",
    kind: "read",
    input: z.object({
      sectionId: idInput("Section ID, from list-sections"),
      select: selectInput,
      expand: expandInput.default("parentNotebook"),
      root: rootInput(),
    }),
    output: sectionSchema,
    run: async ({ sectionId, select, expand, root }, client) =>
      entityResult(
        await client.json({
          path: `${rootPath(root)}/sections/${segment(sectionId, "sectionId")}`,
          query: { $select: select, $expand: expand || undefined },
        })
      ),
  }),
  defineTool({
    group: "sections",
    name: "create-section",
    title: "Create Section",
    description:
      "Create a section in a notebook or section group. Give exactly one parent.",
    kind: "create",
    input: z.object({
      displayName: sectionName("Section name"),
      ...parentInputs,
      root: rootInput(),
    }),
    output: sectionSchema,
    run: async ({ displayName, root, ...parents }, client) =>
      entityResult(
        await client.json({
          method: "POST",
          path: `${rootPath(root)}${requireOneParent(parents)}/sections`,
          json: { displayName },
        })
      ),
  }),
  defineTool({
    group: "sections",
    name: "copy-section-to-notebook",
    title: "Copy Section to Notebook",
    description:
      "Copy a section into a notebook. Runs asynchronously; poll get-operation with the returned operationId.",
    kind: "create",
    input: copyInput("notebook"),
    output: copyOutput,
    run: async ({ sectionId, root, ...body }, client) =>
      startCopy(
        client,
        `${rootPath(root)}/sections/${segment(sectionId, "sectionId")}/copyToNotebook`,
        body
      ),
  }),
  defineTool({
    group: "sections",
    name: "copy-section-to-section-group",
    title: "Copy Section to Section Group",
    description:
      "Copy a section into a section group. Runs asynchronously; poll get-operation with the returned operationId.",
    kind: "create",
    input: copyInput("section group"),
    output: copyOutput,
    run: async ({ sectionId, root, ...body }, client) =>
      startCopy(
        client,
        `${rootPath(root)}/sections/${segment(sectionId, "sectionId")}/copyToSectionGroup`,
        body
      ),
  }),
];
