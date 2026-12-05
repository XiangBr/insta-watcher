import { describe, expect, it } from "vitest";
import {
  byDay,
  captionStats,
  cropFor,
  dayKey,
  defaultTime,
  errorText,
  fromInputs,
  monthGrid,
  moveToDay,
  postProblem,
  rangeFor,
  toInputs,
  weekDays,
  type Calendar,
} from "@/lib/schedule";

describe("calendar grid", () => {
  it("covers the month in Sunday-first weeks", () => {
    const weeks = monthGrid(new Date(2026, 11, 17)); // December 2026 starts on a Tuesday
    expect(dayKey(weeks[0]![0]!)).toBe("2026-11-29");
    expect(weeks.every((w) => w.length === 7 && w[0]!.getDay() === 0)).toBe(true);
    const last = weeks[weeks.length - 1]!;
    expect(last.some((d) => dayKey(d) === "2026-12-31")).toBe(true);
    expect(last[6]!.getMonth()).toBe(0); // runs into January, then stops
  });

  it("asks the API for the whole visible range", () => {
    const { start, end } = rangeFor("week", new Date(2026, 11, 10, 15));
    expect(new Date(start).getTime()).toBe(new Date(2026, 11, 6).getTime());
    expect(new Date(end).getTime()).toBe(new Date(2026, 11, 13).getTime());
    expect(weekDays(new Date(2026, 11, 6)).map(dayKey)[0]).toBe("2026-12-06");
  });
});

describe("local date and time", () => {
  it("round-trips the inputs", () => {
    const iso = fromInputs("2026-12-10", "09:30")!;
    expect(toInputs(iso)).toEqual({ date: "2026-12-10", time: "09:30" });
    expect(fromInputs("2026-12-10", "")).toBeNull();
  });

  it("keeps the time of day when a post moves", () => {
    const iso = fromInputs("2026-12-10", "18:45")!;
    expect(toInputs(moveToDay(iso, "2026-12-12"))).toEqual({ date: "2026-12-12", time: "18:45" });
  });

  it("suggests the next hour today and noon on other days", () => {
    const now = new Date(2026, 11, 5, 14, 20);
    expect(defaultTime("2026-12-05", now)).toBe("15:00");
    expect(defaultTime("2026-12-08", now)).toBe("12:00");
  });
});

describe("caption and post checks", () => {
  it("counts hashtags and mentions like the API", () => {
    expect(captionStats("Olá #ia #ação e @liga.da.ia, mail a@b.com #")).toEqual({
      chars: 43,
      hashtags: 2,
      mentions: 1,
    });
  });

  it("names the first problem", () => {
    const now = new Date(2026, 11, 5, 12);
    const later = new Date(2026, 11, 6, 12).toISOString();
    expect(postProblem("", 0, later, now)).toBe("noMedia");
    expect(postProblem("", 11, later, now)).toBe("tooMany");
    expect(postProblem(Array(31).fill("#a").join(" "), 1, later, now)).toBe("hashtags");
    expect(postProblem("ok", 1, null, now)).toBe("noDate");
    expect(postProblem("ok", 1, new Date(2026, 11, 4).toISOString(), now)).toBe("past");
    expect(postProblem("ok", 3, later, now)).toBeNull();
  });

  it("translates the API's errors and keeps unknown ones", () => {
    expect(errorText("PUBLIC_URL is not set: Meta cannot fetch the media")).toContain("PUBLIC_URL");
    expect(errorText("Meta refused: something new")).toBe("Meta refused: something new");
  });
});

describe("crop", () => {
  it("crops tall photos to 4:5 and wide ones to 1.91:1, then caps the width", () => {
    expect(cropFor(3000, 4000)).toMatchObject({ sw: 3000, sh: 3750, width: 1440, height: 1800, cropped: true });
    const wide = cropFor(4000, 1000);
    expect(wide.sw).toBe(1910);
    expect(wide.sx).toBe(1045);
    expect(cropFor(1080, 1080)).toMatchObject({ width: 1080, height: 1080, cropped: false });
  });
});

describe("byDay", () => {
  it("groups by local day and places published posts on their publish day", () => {
    const at = (d: number, h: number) => new Date(2026, 11, d, h).toISOString();
    const post = (id: number, scheduled: string, status = "SCHEDULED", published: string | null = null) => ({
      id, kind: "IMAGE", caption: "", scheduled_at: scheduled, status, error: null, attempts: 0,
      permalink: null, published_at: published, media: [], editable: status === "SCHEDULED",
    });
    const calendar: Calendar = {
      can_publish: true,
      posts: [post(1, at(10, 18)), post(2, at(10, 9)), post(3, at(9, 9), "PUBLISHED", at(11, 8))],
      published: [{ media_id: "m", posted_at: at(10, 12), media_type: "IMAGE", caption: null, permalink: null, thumbnail_url: null }],
    };
    const days = byDay(calendar);
    expect(days.get("2026-12-10")!.map((i) => (i.kind === "scheduled" ? i.post.id : "m"))).toEqual([2, "m", 1]);
    expect(days.get("2026-12-11")!.length).toBe(1);
    expect(days.has("2026-12-09")).toBe(false);
  });
});
