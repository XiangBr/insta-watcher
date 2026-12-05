// The schedule page's rules, kept apart from React so they can be tested. Dates are shown and
// typed in the browser's time zone; the API always receives an absolute time (ISO with Z).
import type { components } from "@/lib/api-types";
import type { PillTone } from "@/components/ui";
import { messages } from "@/lib/messages";

export type ScheduledPost = components["schemas"]["ScheduledPostOut"];
export type PublishedPost = components["schemas"]["PublishedOut"];
export type Calendar = components["schemas"]["CalendarOut"];
export type View = "month" | "week";

// Instagram's limits (backend: app/meta/limits.py).
export const CAPTION_MAX = 2200;
export const HASHTAG_MAX = 30;
export const MENTION_MAX = 20;
export const CAROUSEL_MAX = 10;
export const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
export const RATIO_MIN = 4 / 5;
export const RATIO_MAX = 1.91;
export const WIDTH_MIN = 320;
export const WIDTH_MAX = 1440;

const pad = (n: number) => String(n).padStart(2, "0");

/** "2026-12-05" for the local day of a date. */
export function dayKey(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function parseDayKey(key: string): Date {
  const [y, m, d] = key.split("-").map(Number);
  return new Date(y!, m! - 1, d!);
}

export function addDays(date: Date, days: number): Date {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}

/** Sunday-first weeks covering the month of `anchor`. Every day is a local midnight. */
export function monthGrid(anchor: Date): Date[][] {
  const first = new Date(anchor.getFullYear(), anchor.getMonth(), 1);
  let day = addDays(first, -first.getDay());
  const weeks: Date[][] = [];
  do {
    const week: Date[] = [];
    for (let i = 0; i < 7; i++) {
      week.push(day);
      day = addDays(day, 1);
    }
    weeks.push(week);
  } while (day.getMonth() === anchor.getMonth());
  return weeks;
}

export function weekDays(anchor: Date): Date[] {
  const start = new Date(anchor.getFullYear(), anchor.getMonth(), anchor.getDate());
  const sunday = addDays(start, -start.getDay());
  return Array.from({ length: 7 }, (_, i) => addDays(sunday, i));
}

export function visibleDays(view: View, anchor: Date): Date[] {
  return view === "month" ? monthGrid(anchor).flat() : weekDays(anchor);
}

/** The query for GET /schedule/posts: from the first visible day to the day after the last. */
export function rangeFor(view: View, anchor: Date): { start: string; end: string } {
  const days = visibleDays(view, anchor);
  return {
    start: days[0]!.toISOString(),
    end: addDays(days[days.length - 1]!, 1).toISOString(),
  };
}

export function shift(view: View, anchor: Date, step: -1 | 1): Date {
  if (view === "week") return addDays(anchor, 7 * step);
  return new Date(anchor.getFullYear(), anchor.getMonth() + step, 1);
}

/** The values of a date input and a time input, in local time. */
export function toInputs(iso: string): { date: string; time: string } {
  const d = new Date(iso);
  return { date: dayKey(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
}

/** Local date and time typed by the person, as an absolute time. Null if incomplete. */
export function fromInputs(date: string, time: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) return null;
  const parsed = new Date(`${date}T${time}:00`);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/** The same local time of day, on another day. Used when a post is dragged. */
export function moveToDay(iso: string, key: string): string {
  const { time } = toInputs(iso);
  return fromInputs(key, time)!;
}

/** The first round hour after now, for a new post on `key` (today: next hour; else 12:00). */
export function defaultTime(key: string, now: Date = new Date()): string {
  if (key !== dayKey(now)) return "12:00";
  const next = Math.min(23, now.getHours() + 1);
  return `${pad(next)}:00`;
}

export function isPast(iso: string, now: Date = new Date()): boolean {
  return new Date(iso).getTime() < now.getTime() - 60_000;
}

export function timeLabel(iso: string): string {
  return new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
}

export function zoneName(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Posts of the range, by local day, in time order. Scheduled first, then the rest. */
export function byDay(calendar: Calendar | undefined): Map<string, CalendarItem[]> {
  const map = new Map<string, CalendarItem[]>();
  if (!calendar) return map;
  const add = (key: string, item: CalendarItem) => {
    const list = map.get(key) ?? [];
    list.push(item);
    map.set(key, list);
  };
  for (const post of calendar.posts) {
    const at = post.status === "PUBLISHED" && post.published_at ? post.published_at : post.scheduled_at;
    add(dayKey(new Date(at)), { kind: "scheduled", at, post });
  }
  for (const post of calendar.published) {
    add(dayKey(new Date(post.posted_at)), { kind: "published", at: post.posted_at, post });
  }
  for (const list of map.values()) list.sort((a, b) => a.at.localeCompare(b.at));
  return map;
}

export type CalendarItem =
  | { kind: "scheduled"; at: string; post: ScheduledPost }
  | { kind: "published"; at: string; post: PublishedPost };

// ---- caption --------------------------------------------------------------------------------

const HASHTAG = /(?<![\p{L}\p{N}_])#[\p{L}\p{N}_]+/gu;
const MENTION = /(?<![\p{L}\p{N}_@])@[\p{L}\p{N}_.]+/gu;

export function captionStats(caption: string) {
  const text = caption.trim();
  return {
    chars: [...text].length,
    hashtags: text.match(HASHTAG)?.length ?? 0,
    mentions: text.match(MENTION)?.length ?? 0,
  };
}

/** The first problem with the post as typed, or null. Mirrors the API's checks. */
export function postProblem(
  caption: string,
  mediaCount: number,
  scheduledAt: string | null,
  now: Date = new Date(),
): keyof typeof PROBLEMS | null {
  const stats = captionStats(caption);
  if (mediaCount === 0) return "noMedia";
  if (mediaCount > CAROUSEL_MAX) return "tooMany";
  if (stats.chars > CAPTION_MAX) return "captionLong";
  if (stats.hashtags > HASHTAG_MAX) return "hashtags";
  if (stats.mentions > MENTION_MAX) return "mentions";
  if (!scheduledAt) return "noDate";
  if (isPast(scheduledAt, now)) return "past";
  return null;
}

export const PROBLEMS = messages.schedule.problems;

export const kindOf = (count: number): "IMAGE" | "CAROUSEL" => (count > 1 ? "CAROUSEL" : "IMAGE");

// ---- status ---------------------------------------------------------------------------------

const TONES: Record<string, PillTone> = {
  SCHEDULED: "accent",
  PUBLISHING: "wait",
  PUBLISHED: "ok",
  FAILED: "fail",
  MISSED: "wait",
  UNCONFIRMED: "unconf",
};

export function statusOf(status: string): { label: string; tone: PillTone } {
  return { label: messages.schedule.status[status] ?? status, tone: TONES[status] ?? "muted" };
}

// The API writes errors in English (they also go to the logs). These are the ones a person
// meets on this page, in plain Portuguese; anything else is shown as it came.
const E = messages.schedule.errors;
const ERRORS: [RegExp, string][] = [
  [/PUBLIC_URL is not set/, E.publicUrl],
  [/no active Instagram account/, E.noAccount],
  [/token refused/, E.tokenRefused],
  [/limit of \d+ posts per 24 h/, E.quota],
  [/scheduled time passed while the instance was off/, E.missed],
  [/interrupted while publishing|no clear answer from Meta|already published/, E.unconfirmed],
  [/Meta is still processing/, E.processing],
  [/permission|\(#10\)|code 10\b/i, E.permission],
  [/scheduled_at is in the past|choose a new date/, PROBLEMS.past],
  [/image larger than 8 MB/, E.tooBig],
  [/aspect ratio/, E.ratio],
  [/narrower than/, E.narrow],
  [/not a JPEG|damaged JPEG|truncated JPEG/, E.unreadable],
  [/being published right now/, E.busy],
  [/may already be on the profile/, E.maybeOut],
];

export function errorText(message: string | null | undefined): string {
  if (!message) return "";
  for (const [pattern, text] of ERRORS) if (pattern.test(message)) return text;
  return message;
}

// ---- image crop -----------------------------------------------------------------------------

/** The centred crop that brings an image inside Instagram's 4:5 to 1.91:1, and the size to
 * draw it at (at most 1440 px wide). */
export function cropFor(width: number, height: number) {
  const ratio = width / height;
  let sw = width;
  let sh = height;
  if (ratio < RATIO_MIN) sh = Math.round(width / RATIO_MIN);
  else if (ratio > RATIO_MAX) sw = Math.round(height * RATIO_MAX);
  const sx = Math.round((width - sw) / 2);
  const sy = Math.round((height - sh) / 2);
  const scale = Math.min(1, WIDTH_MAX / sw);
  return {
    sx,
    sy,
    sw,
    sh,
    width: Math.round(sw * scale),
    height: Math.round(sh * scale),
    cropped: sw !== width || sh !== height,
  };
}

/** Where the dashboard reads an uploaded image (through the BFF, with the session). */
export const mediaUrl = (id: number) => `/api/bff/api/v1/schedule/media/${id}/file`;
