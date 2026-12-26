/**
 * Notebook tools.
 */

import { z } from "zod";
import { NOTEBOOK_SELECT_FIELDS } from "../constants.js";
import { getCollection, rootPath } from "../onenote/graph.js";
import { getHierarchy } from "../onenote/hierarchy.js";
import { copyOutput, startCopy } from "./operations.js";
import {
  COPY_ROOTS,
  defineTool,
  entityResult,
  expandInput,
  idInput,
  jsonResult,
  listInputs,
  listOutput,
  listResult,
  notebookSchema,
  rootInput,
  segment,
  selectInput,
  type ToolDefinition,
} from "./shared.js";

const NOTEBOOK_NAME = /^[^?*\\/:<>|'"]+$/;

export const notebookTools: ToolDefinition[] = [
  defineTool({
    group: "notebooks",
    name: "list-notebooks",
    title: "List Notebooks",
    description:
      "List OneNote notebooks. Returns one page; follow nextLink for more.",
    kind: "read",
    input: z.object({ ...listInputs, root: rootInput() }),
    output: listOutput(notebookSchema),
    run: async (args, client) =>
      listResult(client, args, {
        path: `${rootPath(args.root)}/notebooks`,
        select: NOTEBOOK_SELECT_FIELDS,
      }),
  }),
  defineTool({
    group: "notebooks",
    name: "get-notebook",
    title: "Get Notebook",
    description:
      "Get one notebook, by default with its sections and section groups.",
    kind: "read",
    input: z.object({
      notebookId: idInput("Notebook ID, from list-notebooks"),
      select: selectInput,
      expand: expandInput.default("sections,sectionGroups"),
      root: rootInput(),
    }),
    output: notebookSchema,
    run: async ({ notebookId, select, expand, root }, client) =>
      entityResult(
        await client.json({
          path: `${rootPath(root)}/notebooks/${segment(notebookId, "notebookId")}`,
          query: { $select: select, $expand: expand || undefined },
        })
      ),
  }),
  defineTool({
    group: "notebooks",
    name: "create-notebook",
    title: "Create Notebook",
    description: "Create a new notebook. The name must be unique.",
    kind: "create",
    input: z.object({
      displayName: z
        .string()
        .min(1)
        .max(128)
        .regex(NOTEBOOK_NAME, "Names cannot contain ? * / : < > | ' \" or \\")
        .describe("Notebook name (max 128; not ? * \\ / : < > | ' \")"),
      root: rootInput(),
    }),
    output: notebookSchema,
    run: async ({ displayName, root }, client) =>
      entityResult(
        await client.json({
          method: "POST",
          path: `${rootPath(root)}/notebooks`,
          json: { displayName },
        })
      ),
  }),
  defineTool({
    group: "notebooks",
    name: "get-recent-notebooks",
    title: "Get Recent Notebooks",
    description:
      "List the notebooks the user opened most recently. A users root must match the signed-in user.",
    kind: "read",
    input: z.object({
      includePersonalNotebooks: z
        .boolean()
        .describe("Include notebooks owned by the user, not only shared ones"),
      root: rootInput(["users"]),
    }),
    output: listOutput(
      z.looseObject({
        displayName: z.string().nullish(),
        lastAccessedTime: z.string().nullish(),
        links: z.unknown().optional(),
        sourceService: z.string().nullish(),
      })
    ),
    run: async ({ includePersonalNotebooks, root }, client) =>
      jsonResult({
        ...(await getCollection(client, {
          path: `${rootPath(root)}/notebooks/getRecentNotebooks(includePersonalNotebooks=${String(includePersonalNotebooks)})`,
        })),
      }),
  }),
  defineTool({
    group: "notebooks",
    name: "get-notebook-from-web-url",
    title: "Get Notebook from Web URL",
    description:
      "Look up a notebook by its web URL, such as a SharePoint or OneDrive link.",
    kind: "read",
    input: z.object({
      webUrl: z.url().describe("Full web URL of the notebook"),
      root: rootInput(),
    }),
    output: notebookSchema,
    run: async ({ webUrl, root }, client) =>
      entityResult(
        await client.json({
          method: "POST",
          path: `${rootPath(root)}/notebooks/GetNotebookFromWebUrl`,
          json: { webUrl },
        })
      ),
  }),
  defineTool({
    group: "notebooks",
    name: "copy-notebook",
    title: "Copy Notebook",
    description:
      "Copy a notebook to the user's or a group's Notebooks folder. Runs asynchronously; poll get-operation with the returned operationId.",
    kind: "create",
    input: z.object({
      notebookId: idInput("ID of the notebook to copy"),
      groupId: z
        .string()
        .min(1)
        .optional()
        .describe("ID of the destination group; omit to copy to your own"),
      renameAs: z
        .string()
        .min(1)
        .max(128)
        .regex(NOTEBOOK_NAME, "Names cannot contain ? * / : < > | ' \" or \\")
        .optional()
        .describe("Name of the copy; defaults to the original name"),
      root: rootInput(COPY_ROOTS),
    }),
    output: copyOutput,
    run: async ({ notebookId, groupId, renameAs, root }, client) =>
      startCopy(
        client,
        `${rootPath(root)}/notebooks/${segment(notebookId, "notebookId")}/copyNotebook`,
        { groupId, renameAs }
      ),
  }),
  defineTool({
    group: "notebooks",
    name: "get-notebook-hierarchy",
    title: "Get Notebook Hierarchy",
    description:
      "Get the whole tree of notebooks, section groups, and sections. Makes extra requests for deeply nested groups and fails rather than returning part of the tree.",
    kind: "read",
    input: z.object({ root: rootInput() }),
    output: z.object({ items: z.array(notebookSchema) }),
    run: async ({ root }, client) =>
      jsonResult({ items: await getHierarchy(client, rootPath(root)) }),
  }),
];
