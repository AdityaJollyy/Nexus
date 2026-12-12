import { randomBytes } from "node:crypto";
import { CodeChallengeMethod } from "google-auth-library";
import { type NextRequest, NextResponse } from "next/server";
import { peekConnectToken } from "@/lib/calendar/connect-tokens";
import {
  createOAuthClient,
  doneUrl,
  OAUTH_COOKIE_MAX_AGE_S,
  OAUTH_COOKIE_PATH,
  OAUTH_COOKIES,
  OAUTH_SCOPES,
} from "@/lib/calendar/oauth";

// No `export const runtime`: cacheComponents rejects it (see CLAUDE.md).

/** Starts Google's web-server OAuth flow (with PKCE) for the user behind connect token `t`. */
export async function GET(req: NextRequest) {
  const connectToken = req.nextUrl.searchParams.get("t");
  if (!connectToken || !(await peekConnectToken(connectToken))) {
    return NextResponse.redirect(doneUrl("expired"));
  }

  const client = createOAuthClient();
  const state = randomBytes(32).toString("base64url");
  const { codeVerifier, codeChallenge } = await client.generateCodeVerifierAsync();
  if (!codeChallenge) throw new Error("PKCE code challenge was not generated");

  const authUrl = client.generateAuthUrl({
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: true,
    scope: OAUTH_SCOPES,
    state,
    code_challenge: codeChallenge,
    code_challenge_method: CodeChallengeMethod.S256,
  });

  const res = NextResponse.redirect(authUrl);
  const cookie = {
    httpOnly: true,
    secure: true,
    sameSite: "lax" as const,
    path: OAUTH_COOKIE_PATH,
    maxAge: OAUTH_COOKIE_MAX_AGE_S,
  };
  res.cookies.set(OAUTH_COOKIES.state, state, cookie);
  res.cookies.set(OAUTH_COOKIES.verifier, codeVerifier, cookie);
  res.cookies.set(OAUTH_COOKIES.connectToken, connectToken, cookie);
  return res;
}
