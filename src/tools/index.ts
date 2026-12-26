/**
 * All tools, in the order tools/list returns them.
 */

import { notebookTools } from "./notebooks.js";
import { operationTools } from "./operations.js";
import { pageTools } from "./pages.js";
import { sectionGroupTools } from "./section-groups.js";
import { sectionTools } from "./sections.js";
import type { ToolDefinition } from "./shared.js";

export const TOOLS: readonly ToolDefinition[] = [
  ...notebookTools,
  ...sectionGroupTools,
  ...sectionTools,
  ...pageTools,
  ...operationTools,
];
