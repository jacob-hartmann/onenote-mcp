/**
 * multipart/form-data bodies for page creation and update. Graph requires CRLF
 * line endings. Parts come from the caller as base64; local files are never read.
 */

import { randomBytes } from "node:crypto";
import { OneNoteClientError } from "./types.js";

/** Microsoft Graph rejects requests over 4 MB. */
export const MAX_MULTIPART_BYTES = 4_000_000;

export interface BinaryPart {
  name: string;
  contentType: string;
  /** Base64-encoded bytes. */
  data: string;
}

/** The HTML (`Presentation`) or JSON (`Commands`) part that leads the body. */
export interface MainPart {
  name: "Presentation" | "Commands";
  contentType: string;
  content: string;
}

export function buildMultipart(
  main: MainPart,
  parts: BinaryPart[]
): { content: Uint8Array<ArrayBuffer>; contentType: string } {
  const names = new Set<string>(["presentation", "commands"]);
  for (const part of parts) {
    const name = part.name.toLowerCase();
    if (names.has(name)) {
      throw new OneNoteClientError(
        `Part name "${part.name}" is reserved or used twice`,
        "INVALID_REQUEST"
      );
    }
    names.add(name);
  }

  const boundary = `onenote-mcp-${randomBytes(16).toString("hex")}`;
  const chunks: Buffer[] = [];
  const add = (name: string, contentType: string, body: Buffer): void => {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\nContent-Type: ${contentType}\r\n\r\n`
      ),
      body,
      Buffer.from("\r\n")
    );
  };

  add(main.name, main.contentType, Buffer.from(main.content, "utf8"));
  for (const part of parts) {
    add(part.name, part.contentType, Buffer.from(part.data, "base64"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));

  const content = Buffer.concat(chunks);
  if (content.byteLength > MAX_MULTIPART_BYTES) {
    throw new OneNoteClientError(
      `The request is ${content.byteLength} bytes; Microsoft Graph accepts at most ${MAX_MULTIPART_BYTES}`,
      "TOO_LARGE"
    );
  }
  return {
    content,
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}
