import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as connect } from "@/app/api/instagram/connect/route";
import { GET as callback } from "@/app/api/instagram/callback/route";
import {
  OAUTH_STATE_COOKIE,
  parseConnectResult,
  publicOrigin,
  redirectUriFor,
  statesMatch,
} from "@/lib/instagram-login";
import { SESSION_COOKIE, createSessionToken } from "@/lib/session";
import { API_TOKEN, setupTestEnv } from "./setup";

setupTestEnv();

const HOST = "insta.example.test";
const REDIRECT = `https://${HOST}/api/instagram/callback`;
const STATE = "A".repeat(43);
const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

async function request(path: string, cookies: Record<string, string> = {}, session = true) {
  const jar = { ...cookies };
  if (session) jar[SESSION_COOKIE] = await createSessionToken();
  const cookie = Object.entries(jar)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  return new NextRequest(`https://${HOST}${path}`, { headers: { host: HOST, cookie } });
}

const location = (response: Response) => response.headers.get("location");
const apiError = (status: number, message: string) =>
  Response.json({ error: { code: "x", message, details: [] } }, { status });

describe("helpers", () => {
  it("builds the public origin from the Host header", () => {
    expect(publicOrigin("insta.example.test")).toBe("https://insta.example.test");
    expect(publicOrigin("abc.trycloudflare.com")).toBe("https://abc.trycloudflare.com");
    expect(publicOrigin("localhost:8080")).toBe("http://localhost:8080");
    expect(publicOrigin("127.0.0.1:3000")).toBe("http://127.0.0.1:3000");
    expect(redirectUriFor("insta.example.test")).toBe(REDIRECT);
  });

  it("refuses hosts that could smuggle another address", () => {
    for (const bad of [null, "", "evil.com/x", "a@b.com", "a b", "x?y", "x#y", "a\\b"]) {
      expect(publicOrigin(bad)).toBeNull();
    }
  });

  it("compares states exactly", () => {
    expect(statesMatch(STATE, STATE)).toBe(true);
    expect(statesMatch(STATE, STATE.slice(1) + "B")).toBe(false);
    expect(statesMatch(STATE, null)).toBe(false);
    expect(statesMatch(undefined, STATE)).toBe(false);
  });

  it("only accepts known results from the URL", () => {
    expect(parseConnectResult("connected")).toBe("connected");
    expect(parseConnectResult("<script>")).toBeNull();
    expect(parseConnectResult(["connected"])).toBeNull();
  });
});

describe("connect route", () => {
  it("sends a visitor without a session to the login page", async () => {
    const response = await connect(await request("/api/instagram/connect", {}, false));
    expect(location(response)).toBe("/login");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks the API for the authorize URL and keeps the state in a cookie", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ authorize_url: "https://www.instagram.com/oauth/authorize?client_id=1" }),
    );
    const response = await connect(await request("/api/instagram/connect"));
    expect(response.status).toBe(303);
    expect(location(response)).toBe("https://www.instagram.com/oauth/authorize?client_id=1");

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.example.test/api/v1/account/oauth/start");
    expect(new Headers(init.headers).get("authorization")).toBe(`Bearer ${API_TOKEN}`);
    const sent = JSON.parse(init.body as string);
    expect(sent.redirect_uri).toBe(REDIRECT);

    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${OAUTH_STATE_COOKIE}=${sent.state}`);
    expect(cookie.toLowerCase()).toContain("httponly");
    expect(sent.state).toMatch(/^[A-Za-z0-9_-]{40,}$/);
  });

  it("never redirects anywhere but Instagram's login page", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ authorize_url: "https://evil.example/oauth" }),
    );
    const response = await connect(await request("/api/instagram/connect"));
    expect(location(response)).toBe("/settings?instagram=unavailable");
  });

  it("reports a missing INSTAGRAM_APP_ID", async () => {
    fetchMock.mockImplementation(async () => apiError(409, "INSTAGRAM_APP_ID is not set"));
    const response = await connect(await request("/api/instagram/connect"));
    expect(location(response)).toBe("/settings?instagram=not_configured");
  });
});

describe("callback route", () => {
  const withState = { [OAUTH_STATE_COOKIE]: STATE };

  it("refuses a callback whose state does not match, without calling the API", async () => {
    const response = await callback(
      await request(`/api/instagram/callback?code=abc1234567&state=${"B".repeat(43)}`, withState),
    );
    expect(location(response)).toBe("/settings?instagram=expired");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("refuses a callback without the state cookie", async () => {
    const response = await callback(
      await request(`/api/instagram/callback?code=abc1234567&state=${STATE}`),
    );
    expect(location(response)).toBe("/settings?instagram=expired");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports a refusal on Instagram", async () => {
    const response = await callback(
      await request(`/api/instagram/callback?error=access_denied&state=${STATE}`, withState),
    );
    expect(location(response)).toBe("/settings?instagram=denied");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("exchanges the code, clears the state and reports success", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ username: "dono", webhook_subscribed_at: "2026-12-05T10:00:00Z" }),
    );
    const response = await callback(
      await request(`/api/instagram/callback?code=abc1234567&state=${STATE}`, withState),
    );
    expect(location(response)).toBe("/settings?instagram=connected");
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://api.example.test/api/v1/account/oauth/exchange");
    expect(JSON.parse(init.body as string)).toEqual({ redirect_uri: REDIRECT, code: "abc1234567" });
    const cookie = response.headers.get("set-cookie") ?? "";
    expect(cookie).toContain(`${OAUTH_STATE_COOKIE}=;`);
    expect(cookie).toMatch(/Max-Age=0/i);
  });

  it("says when the webhooks still need subscribing", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({ username: "dono", webhook_subscribed_at: null }),
    );
    const response = await callback(
      await request(`/api/instagram/callback?code=abc1234567&state=${STATE}`, withState),
    );
    expect(location(response)).toBe("/settings?instagram=connected_unsubscribed");
  });

  it.each([
    [409, "this instance serves @outra", "different_account"],
    [409, "INSTAGRAM_APP_ID is not set", "not_configured"],
    [422, "Meta refused the login", "refused"],
    [502, "upstream", "unavailable"],
  ])("maps API status %i (%s) to %s", async (status, message, result) => {
    fetchMock.mockImplementation(async () => apiError(status, message));
    const response = await callback(
      await request(`/api/instagram/callback?code=abc1234567&state=${STATE}`, withState),
    );
    expect(location(response)).toBe(`/settings?instagram=${result}`);
  });
});
