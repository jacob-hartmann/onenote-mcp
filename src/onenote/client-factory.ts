/**
 * OneNote Client Factory
 *
 * Creates a client for one request. In HTTP mode the token comes from that
 * request's verified bearer token; over stdio it comes from the local auth chain.
 */

import type { AuthInfo } from "@modelcontextprotocol/server";
import { getOneNoteAccessToken } from "./auth.js";
import { OneNoteClient } from "./client.js";
import { OneNoteClientError } from "./types.js";

/**
 * @param http - The HTTP request context (`ctx.http`). Undefined over stdio.
 */
export async function getOneNoteClient(http?: {
  authInfo?: AuthInfo | undefined;
}): Promise<OneNoteClient> {
  // HTTP requests must never fall back to the local user's credentials.
  if (http) {
    const token = http.authInfo?.extra?.["oneNoteToken"];
    if (typeof token !== "string" || token === "") {
      throw new OneNoteClientError(
        "The request carries no OneNote authorization",
        "MISSING_TOKEN"
      );
    }
    return new OneNoteClient({ token });
  }

  let token: string;
  try {
    token = (await getOneNoteAccessToken()).accessToken;
  } catch (error) {
    throw new OneNoteClientError(
      error instanceof Error ? error.message : "Unknown authentication error",
      "MISSING_TOKEN"
    );
  }
  return new OneNoteClient({ token });
}
