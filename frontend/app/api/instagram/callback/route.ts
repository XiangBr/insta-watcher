import type { NextRequest } from "next/server";
import { backendFetch } from "@/lib/backend";
import {
  OAUTH_STATE_COOKIE,
  apiErrorMessage,
  type ConnectResult,
  backToSettings,
  redirectUriFor,
  resultFromApi,
  stateCookieOptions,
  statesMatch,
} from "@/lib/instagram-login";
import { SESSION_COOKIE, isValidSessionToken } from "@/lib/session";

/** Where Instagram sends the browser back, with ?code&state (or ?error when refused). */
export async function GET(request: NextRequest): Promise<Response> {
  if (!(await isValidSessionToken(request.cookies.get(SESSION_COOKIE)?.value))) {
    return new Response(null, { status: 303, headers: { Location: "/login" } });
  }
  const params = request.nextUrl.searchParams;
  const expected = request.cookies.get(OAUTH_STATE_COOKIE)?.value;

  const finish = (result: ConnectResult) => {
    const response = backToSettings(result);
    // The state is single use: drop it whatever happened.
    response.cookies.set(OAUTH_STATE_COOKIE, "", { ...stateCookieOptions, maxAge: 0 });
    return response;
  };

  if (!statesMatch(expected, params.get("state"))) return finish("expired");
  if (params.get("error")) return finish("denied");
  // Instagram appends "#_" to the redirect; fragments never reach the server, but be safe.
  const code = params.get("code")?.replace(/#_$/, "");
  if (!code) return finish("expired");
  const redirectUri = redirectUriFor(request.headers.get("host"));
  if (!redirectUri) return finish("unavailable");

  try {
    const upstream = await backendFetch("/api/v1/account/oauth/exchange", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ redirect_uri: redirectUri, code }),
    });
    if (!upstream.ok) return finish(resultFromApi(upstream.status, await apiErrorMessage(upstream)));
    const account = (await upstream.json()) as { webhook_subscribed_at?: string | null };
    return finish(account.webhook_subscribed_at ? "connected" : "connected_unsubscribed");
  } catch {
    return finish("unavailable");
  }
}
