// Instagram Login (OAuth), browser side. The API builds the authorize URL and exchanges the
// code (it holds the Instagram app secret); this server keeps the state in a cookie, so the
// callback only accepts a login that started here, in this browser.

import { NextResponse } from "next/server";
import { parseApiError } from "@/lib/api-error";

const production = process.env.NODE_ENV === "production";

export const CALLBACK_PATH = "/api/instagram/callback";
// "__Host-" needs Secure and path "/", like the session cookie.
export const OAUTH_STATE_COOKIE = production ? "__Host-iw_oauth_state" : "iw_oauth_state";
export const OAUTH_STATE_MAX_AGE_SECONDS = 10 * 60;

export const stateCookieOptions = {
  httpOnly: true,
  secure: production,
  sameSite: "lax" as const, // the callback is a top-level GET coming from instagram.com
  path: "/",
  maxAge: OAUTH_STATE_MAX_AGE_SECONDS,
};

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

/**
 * The address the browser used, from the Host header. Behind the gateway or a tunnel this
 * server only sees plain http, so the scheme cannot be read from the request: everything but
 * localhost is assumed https, which the session cookie already requires.
 */
export function publicOrigin(host: string | null | undefined): string | null {
  if (!host || host.length > 255 || /[\s/\\@?#]/.test(host)) return null;
  const hostname = host.replace(/:\d+$/, "");
  if (!hostname) return null;
  return `${LOCAL_HOSTS.has(hostname) ? "http" : "https"}://${host}`;
}

/** The redirect URI to register in the Meta app and to send to Instagram. */
export function redirectUriFor(host: string | null | undefined): string | null {
  const origin = publicOrigin(host);
  return origin ? `${origin}${CALLBACK_PATH}` : null;
}

export function newState(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return Buffer.from(bytes).toString("base64url");
}

/** Constant-time comparison of the state in the cookie and the one Instagram sent back. */
export function statesMatch(expected: string | undefined, received: string | null): boolean {
  if (!expected || !received || expected.length !== received.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ received.charCodeAt(i);
  return diff === 0;
}

export const CONNECT_RESULTS = [
  "connected",
  "connected_unsubscribed",
  "denied",
  "expired",
  "not_configured",
  "different_account",
  "refused",
  "unavailable",
] as const;
export type ConnectResult = (typeof CONNECT_RESULTS)[number];

export function parseConnectResult(value: unknown): ConnectResult | null {
  return typeof value === "string" && (CONNECT_RESULTS as readonly string[]).includes(value)
    ? (value as ConnectResult)
    : null;
}

/** Maps the API's answer to the exchange (or to the start) to what the settings page says. */
export function resultFromApi(status: number, message: string): ConnectResult {
  if (status === 409) {
    return message.includes("INSTAGRAM_APP_ID") ? "not_configured" : "different_account";
  }
  if (status === 422) return "refused";
  return "unavailable";
}

/** The API's error message, to tell "not configured" from "another account" on a 409. */
export async function apiErrorMessage(response: Response): Promise<string> {
  const body: unknown = await response.json().catch(() => null);
  return parseApiError(body, "").message;
}

/** Back to the settings page with the outcome. A relative Location keeps the browser's origin. */
export function backToSettings(result: ConnectResult): NextResponse {
  return new NextResponse(null, {
    status: 303,
    headers: { Location: `/settings?instagram=${result}`, "Cache-Control": "no-store" },
  });
}
