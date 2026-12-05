"use client";

import { useMemo, useState, useSyncExternalStore, type DragEvent } from "react";
import useSWR from "swr";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ImageIcon,
  PlusIcon,
} from "@/components/icons";
import { Button, IconButton, Notice, PageHeader } from "@/components/ui";
import { ApiCallError } from "@/lib/api-error";
import { browserApi, unwrap } from "@/lib/api.client";
import { messages } from "@/lib/messages";
import {
  byDay,
  dayKey,
  errorText,
  isPast,
  mediaUrl,
  moveToDay,
  rangeFor,
  shift,
  statusOf,
  timeLabel,
  visibleDays,
  zoneName,
  type Calendar,
  type CalendarItem,
  type ScheduledPost,
  type View,
} from "@/lib/schedule";
import { PostEditor, type EditorTarget } from "./post-editor";

const t = messages.schedule;
type Flash = { kind: "ok" | "error"; text: string } | null;

const DOT: Record<string, string> = {
  accent: "bg-accent",
  wait: "bg-wait",
  ok: "bg-ok",
  fail: "bg-fail",
  unconf: "bg-unconf",
  muted: "bg-muted",
};

function messageOf(error: unknown): string {
  return error instanceof ApiCallError ? errorText(error.message) : messages.common.loadFailed;
}

function title(view: View, anchor: Date): string {
  if (view === "month") {
    const text = anchor.toLocaleDateString("pt-BR", { month: "long", year: "numeric" });
    return text.charAt(0).toUpperCase() + text.slice(1);
  }
  const days = visibleDays("week", anchor);
  const first = days[0]!;
  const last = days[6]!;
  const short = (d: Date) => d.toLocaleDateString("pt-BR", { day: "numeric", month: "short" });
  return `${short(first)} – ${short(last)} de ${last.getFullYear()}`;
}

/** A small square picture. A file that is gone (pruned after publishing) leaves the tile. */
function Thumb({ src, size }: { src: string | null; size: string }) {
  const [failed, setFailed] = useState(false);
  return (
    <span
      className={`relative grid shrink-0 place-items-center overflow-hidden rounded-md bg-surface-2 text-muted ${size}`}
    >
      <ImageIcon size={14} />
      {src && !failed ? (
        // Our own files or Instagram's CDN: already sized, nothing for next/image to do.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={src}
          alt=""
          loading="lazy"
          onError={() => setFailed(true)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : null}
    </span>
  );
}

function ItemChip({
  item,
  roomy,
  onOpen,
  onDragStart,
  onDragEnd,
}: {
  item: CalendarItem;
  roomy: boolean;
  onOpen: (post: ScheduledPost) => void;
  onDragStart: (post: ScheduledPost) => void;
  onDragEnd: () => void;
}) {
  const time = timeLabel(item.at);
  // Week view: picture on top, text below (columns are narrow). Month view: one line.
  const base = `flex w-full gap-2 rounded-md text-left text-xs transition-colors ${
    roomy ? "flex-col p-1.5" : "items-center p-1"
  }`;
  const thumbSize = roomy ? "aspect-square w-full" : "size-6";
  if (item.kind === "published") {
    const post = item.post;
    return (
      <a
        href={post.permalink ?? undefined}
        target="_blank"
        rel="noreferrer"
        title={`${time} · ${t.published}`}
        className={`${base} text-muted hover:bg-surface-2`}
      >
        <Thumb src={post.thumbnail_url} size={thumbSize} />
        <span className="w-full min-w-0 flex-1">
          <span className="block tabular-nums">{time}</span>
          {roomy ? (
            <>
              <span className="block">{t.published}</span>
              <span className="mt-0.5 line-clamp-2 break-words">{post.caption || t.noCaption}</span>
            </>
          ) : null}
        </span>
      </a>
    );
  }
  const post = item.post;
  const status = statusOf(post.status);
  const first = post.media[0];
  return (
    <button
      type="button"
      draggable={post.editable}
      onDragStart={(event: DragEvent) => {
        event.dataTransfer.effectAllowed = "move";
        event.dataTransfer.setData("text/plain", String(post.id));
        onDragStart(post);
      }}
      onDragEnd={onDragEnd}
      onClick={() => onOpen(post)}
      title={`${time} · ${status.label}`}
      className={`${base} border border-line bg-surface hover:border-accent ${
        post.editable ? "cursor-grab active:cursor-grabbing" : ""
      }`}
    >
      <Thumb src={first ? mediaUrl(first.id) : null} size={thumbSize} />
      <span className="w-full min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span aria-hidden className={`size-1.5 shrink-0 rounded-full ${DOT[status.tone]}`} />
          <span className="font-semibold tabular-nums">{time}</span>
        </span>
        {roomy ? (
          <>
            <span className="block text-muted">
              {status.label} · {post.kind === "CAROUSEL" ? t.carousel(post.media.length) : t.image}
            </span>
            <span className="mt-0.5 line-clamp-2 break-words">{post.caption || t.noCaption}</span>
          </>
        ) : (
          <span className="sr-only">{status.label}</span>
        )}
      </span>
    </button>
  );
}

const MONTH_LIMIT = 3;
const noop = () => () => {};

/** The calendar depends on "today" and the browser's time zone, which the server (UTC in
 * Docker) does not share: it is drawn in the browser only, to keep hydration exact. */
export function ScheduleView() {
  const inBrowser = useSyncExternalStore(noop, () => true, () => false);
  if (!inBrowser) {
    return (
      <div className="space-y-6">
        <PageHeader title={t.title} />
        <p className="text-sm text-muted">{messages.common.loading}</p>
      </div>
    );
  }
  return <Schedule />;
}

function Schedule() {
  const [view, setView] = useState<View>("month");
  const [anchor, setAnchor] = useState(() => new Date());
  const [editing, setEditing] = useState<EditorTarget | null>(null);
  const [flash, setFlash] = useState<Flash>(null);
  const [dragging, setDragging] = useState<ScheduledPost | null>(null);
  const [dropKey, setDropKey] = useState<string | null>(null);

  const range = useMemo(() => rangeFor(view, anchor), [view, anchor]);
  const days = useMemo(() => visibleDays(view, anchor), [view, anchor]);
  const calendar = useSWR(
    ["schedule", range.start, range.end],
    () => unwrap(browserApi.GET("/api/v1/schedule/posts", { params: { query: range } })),
    {
      keepPreviousData: true,
      // Fast while something is being published, so the result shows up without a reload.
      refreshInterval: (data?: Calendar) =>
        data?.posts.some((p) => p.status === "PUBLISHING") ? 4000 : 30000,
    },
  );
  const items = useMemo(() => byDay(calendar.data), [calendar.data]);
  const todayKey = dayKey(new Date());

  async function move(post: ScheduledPost, key: string) {
    const at = moveToDay(post.scheduled_at, key);
    if (key === dayKey(new Date(post.scheduled_at))) return;
    if (isPast(at)) {
      setFlash({ kind: "error", text: t.movePast });
      return;
    }
    // Shown in the new day at once; the answer from the API replaces it.
    await calendar.mutate(
      (current) =>
        current && {
          ...current,
          posts: current.posts.map((p) => (p.id === post.id ? { ...p, scheduled_at: at } : p)),
        },
      { revalidate: false },
    );
    try {
      await unwrap(
        browserApi.PATCH("/api/v1/schedule/posts/{post_id}", {
          params: { path: { post_id: post.id } },
          body: { scheduled_at: at },
        }),
      );
      setFlash({ kind: "ok", text: t.moved });
    } catch (error) {
      setFlash({ kind: "error", text: messageOf(error) });
    }
    await calendar.mutate();
  }

  function onDrop(event: DragEvent, key: string) {
    event.preventDefault();
    setDropKey(null);
    const post = dragging;
    setDragging(null);
    if (post) void move(post, key);
  }

  function openNew(key: string) {
    setFlash(null);
    setEditing({ mode: "new", day: key });
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title={t.title}
        actions={
          <Button variant="primary" onClick={() => openNew(todayKey)}>
            <PlusIcon size={18} />
            {t.newPost}
          </Button>
        }
      />

      {calendar.data && !calendar.data.can_publish ? (
        <p className="rounded-lg bg-wait-soft px-4 py-3 text-sm font-medium text-wait">
          {t.cannotPublish}
        </p>
      ) : null}
      {flash ? <Notice kind={flash.kind}>{flash.text}</Notice> : null}
      {calendar.error && !calendar.data ? (
        <Notice kind="error">{messageOf(calendar.error)}</Notice>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1">
          <IconButton label={t.previous} onClick={() => setAnchor(shift(view, anchor, -1))}>
            <ChevronLeftIcon size={18} />
          </IconButton>
          <IconButton label={t.next} onClick={() => setAnchor(shift(view, anchor, 1))}>
            <ChevronRightIcon size={18} />
          </IconButton>
          <Button variant="ghost" onClick={() => setAnchor(new Date())}>
            {t.today}
          </Button>
          <h2 className="ml-2 text-lg font-bold" aria-live="polite">
            {title(view, anchor)}
          </h2>
        </div>
        <div role="radiogroup" aria-label={t.viewLabel} className="flex rounded-lg bg-surface-2 p-1">
          {(["month", "week"] as const).map((option) => (
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={view === option}
              onClick={() => setView(option)}
              className={`rounded-md px-3 py-1.5 text-sm font-semibold transition-colors ${
                view === option ? "bg-surface text-fg shadow-card" : "text-muted hover:text-fg"
              }`}
            >
              {option === "month" ? t.month : t.week}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-line bg-surface shadow-card">
        <div className="grid grid-cols-7 border-b border-line bg-surface-2 text-center text-xs font-semibold text-muted">
          {t.weekdays.map((name) => (
            <div key={name} className="py-2">
              {name}
            </div>
          ))}
        </div>
        <div className="grid grid-cols-7">
          {days.map((day) => {
            const key = dayKey(day);
            const list = items.get(key) ?? [];
            const past = key < todayKey;
            const outside = view === "month" && day.getMonth() !== anchor.getMonth();
            const shown = view === "month" ? list.slice(0, MONTH_LIMIT) : list;
            const hidden = list.length - shown.length;
            const canDrop = dragging !== null && !past;
            return (
              <div
                key={key}
                onDragOver={(event) => {
                  if (!canDrop) return;
                  event.preventDefault();
                  event.dataTransfer.dropEffect = "move";
                  if (dropKey !== key) setDropKey(key);
                }}
                onDragLeave={() => setDropKey((current) => (current === key ? null : current))}
                onDrop={(event) => onDrop(event, key)}
                className={`group flex min-w-0 flex-col gap-1 ${view === "month" ? "min-h-28" : "min-h-96"} border-r border-b border-line p-1.5 last:border-r-0 [&:nth-child(7n)]:border-r-0 ${
                  outside || past ? "bg-surface-2/40" : ""
                } ${dropKey === key ? "bg-accent-soft ring-2 ring-accent ring-inset" : ""}`}
              >
                <div className="flex items-center justify-between">
                  <span
                    className={`grid size-6 place-items-center rounded-full text-xs font-semibold tabular-nums ${
                      key === todayKey
                        ? "bg-accent text-accent-fg"
                        : outside
                          ? "text-muted/60"
                          : past
                            ? "text-muted"
                            : ""
                    }`}
                  >
                    {day.getDate()}
                  </span>
                  {!past ? (
                    <IconButton
                      label={t.addOn(day.toLocaleDateString("pt-BR"))}
                      onClick={() => openNew(key)}
                      className="size-6! opacity-0 group-hover:opacity-100 focus-visible:opacity-100 max-md:hidden"
                    >
                      <PlusIcon size={14} />
                    </IconButton>
                  ) : null}
                </div>
                {shown.map((item) => (
                  <ItemChip
                    key={item.kind === "scheduled" ? `s${item.post.id}` : `p${item.post.media_id}`}
                    item={item}
                    roomy={view === "week"}
                    onOpen={(post) => {
                      setFlash(null);
                      setEditing({ mode: "edit", post });
                    }}
                    onDragStart={setDragging}
                    onDragEnd={() => {
                      setDragging(null);
                      setDropKey(null);
                    }}
                  />
                ))}
                {hidden > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      setAnchor(day);
                      setView("week");
                    }}
                    className="rounded-md px-1 text-left text-xs font-semibold text-accent hover:underline"
                  >
                    {t.more(hidden)}
                  </button>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>

      <div className="space-y-1 text-sm text-muted">
        <p>{t.dragHint}</p>
        <p>{t.zone(zoneName())}</p>
      </div>

      {editing ? (
        <PostEditor
          key={editing.mode === "new" ? `new-${editing.day}` : `edit-${editing.post.id}`}
          target={editing}
          onClose={() => setEditing(null)}
          onDone={async (text) => {
            setEditing(null);
            setFlash({ kind: "ok", text });
            await calendar.mutate();
          }}
        />
      ) : null}
    </div>
  );
}
