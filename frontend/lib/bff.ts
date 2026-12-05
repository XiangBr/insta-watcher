// Which backend paths the browser may reach through /api/bff. The browser is untrusted:
// it gets the admin API, minus the login throttle (which only this server may call).

const SEGMENT_FORBIDDEN = /[\\/\u0000-\u001f]/;
export const MAX_BODY_BYTES = 1024 * 1024;
// The one upload: a scheduled post's image, already converted to JPEG by the browser.
export const UPLOAD_PATH = "/api/v1/schedule/media";
export const UPLOAD_MAX_BYTES = 8 * 1024 * 1024;
export const UPLOAD_CONTENT_TYPE = "image/jpeg";

/** Body limit and Content-Type sent upstream for a backend path (query string excluded). */
export function bodyRules(path: string): { maxBytes: number; contentType: string } {
  if (path === UPLOAD_PATH) return { maxBytes: UPLOAD_MAX_BYTES, contentType: UPLOAD_CONTENT_TYPE };
  return { maxBytes: MAX_BODY_BYTES, contentType: "application/json" };
}

/** Maps /api/bff/api/v1/x?y=1 to the backend path, or null if it must not be forwarded. */
export function backendPath(segments: string[], search: string): string | null {
  if (segments.length < 3 || segments[0] !== "api" || segments[1] !== "v1") return null;
  for (const segment of segments) {
    if (!segment || segment === "." || segment === ".." || SEGMENT_FORBIDDEN.test(segment)) {
      return null;
    }
  }
  if (segments[2] === "login-throttle") return null;
  return `/${segments.map(encodeURIComponent).join("/")}${search}`;
}

export function upstreamError(): Response {
  return Response.json(
    { error: { code: "upstream_error", message: "API unreachable", details: [] } },
    { status: 502, headers: { "Cache-Control": "no-store" } },
  );
}
