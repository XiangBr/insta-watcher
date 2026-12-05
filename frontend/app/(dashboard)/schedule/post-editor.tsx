"use client";

import { useEffect, useId, useRef, useState, type ChangeEvent } from "react";
import useSWR from "swr";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ExternalIcon,
  PlusIcon,
  TrashIcon,
} from "@/components/icons";
import { Button, ConfirmDialog, Field, IconButton, Pill, buttonClass, inputClass } from "@/components/ui";
import { ApiCallError, parseApiError } from "@/lib/api-error";
import { browserApi, unwrap } from "@/lib/api.client";
import { dateTime } from "@/lib/format";
import { ImagePrepError, prepareImage } from "@/lib/image-prep";
import { messages } from "@/lib/messages";
import {
  CAPTION_MAX,
  CAROUSEL_MAX,
  PROBLEMS,
  captionStats,
  dayKey,
  defaultTime,
  errorText,
  fromInputs,
  kindOf,
  mediaUrl,
  postProblem,
  statusOf,
  toInputs,
  type ScheduledPost,
} from "@/lib/schedule";

const t = messages.schedule;
const e = t.editor;

export type EditorTarget = { mode: "new"; day: string } | { mode: "edit"; post: ScheduledPost };

type Media = { id: number; width: number; height: number; cropped?: boolean };
type Confirm = "delete" | "publish" | "duplicate" | null;

function messageOf(error: unknown): string {
  if (error instanceof ApiCallError || error instanceof ImagePrepError) {
    return errorText(error.message);
  }
  return messages.common.loadFailed;
}

async function uploadImage(blob: Blob): Promise<Media> {
  let response: Response;
  try {
    response = await fetch("/api/bff/api/v1/schedule/media", {
      method: "POST",
      headers: { "Content-Type": "image/jpeg" },
      body: blob,
    });
  } catch {
    throw new ApiCallError({ code: "network", message: messages.common.loadFailed, fields: {} }, 0);
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) throw new ApiCallError(parseApiError(body), response.status);
  return body as Media;
}

/** The post as it will look in the feed. Dark in both themes, like the phone preview. */
function Preview({ media, caption, account }: { media: Media[]; caption: string; account: string }) {
  const [index, setIndex] = useState(0);
  const current = media[Math.min(index, media.length - 1)];
  const [expanded, setExpanded] = useState(false);
  const long = caption.length > 125;
  return (
    <div className="overflow-hidden rounded-2xl bg-neutral-950 text-neutral-100">
      <div className="flex items-center gap-2.5 px-3 py-2.5">
        <span className="grid size-7 place-items-center rounded-full bg-neutral-700 text-xs font-semibold uppercase ring-2 ring-rose-400/80">
          {account.charAt(0)}
        </span>
        <span className="text-sm font-semibold">{account}</span>
      </div>
      <div
        className="relative bg-neutral-800"
        style={{ aspectRatio: current ? `${current.width} / ${current.height}` : "4 / 5" }}
      >
        {current ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={mediaUrl(current.id)} alt="" className="absolute inset-0 size-full object-cover" />
        ) : null}
        {media.length > 1 ? (
          <>
            <span className="absolute top-2 right-2 rounded-full bg-black/60 px-2 py-0.5 text-xs">
              {Math.min(index, media.length - 1) + 1}/{media.length}
            </span>
            {index > 0 ? (
              <button
                type="button"
                aria-label={t.previous}
                onClick={() => setIndex(index - 1)}
                className="absolute top-1/2 left-2 grid size-7 -translate-y-1/2 place-items-center rounded-full bg-white/80 text-neutral-900"
              >
                <ChevronLeftIcon size={16} />
              </button>
            ) : null}
            {index < media.length - 1 ? (
              <button
                type="button"
                aria-label={t.next}
                onClick={() => setIndex(index + 1)}
                className="absolute top-1/2 right-2 grid size-7 -translate-y-1/2 place-items-center rounded-full bg-white/80 text-neutral-900"
              >
                <ChevronRightIcon size={16} />
              </button>
            ) : null}
          </>
        ) : null}
      </div>
      {media.length > 1 ? (
        <div className="flex justify-center gap-1 pt-2.5" aria-hidden>
          {media.map((m, i) => (
            <span
              key={m.id}
              className={`size-1.5 rounded-full ${i === Math.min(index, media.length - 1) ? "bg-sky-400" : "bg-neutral-600"}`}
            />
          ))}
        </div>
      ) : null}
      <p className="px-3 pt-2.5 pb-3.5 text-sm break-words whitespace-pre-line">
        <span className="font-semibold">{account}</span>{" "}
        {long && !expanded ? (
          <>
            {caption.slice(0, 125)}…{" "}
            <button type="button" onClick={() => setExpanded(true)} className="text-neutral-400">
              mais
            </button>
          </>
        ) : (
          caption
        )}
      </p>
    </div>
  );
}

export function PostEditor({
  target,
  onClose,
  onDone,
}: {
  target: EditorTarget;
  onClose: () => void;
  onDone: (message: string) => void | Promise<void>;
}) {
  const existing = target.mode === "edit" ? target.post : null;
  const initial = existing
    ? toInputs(existing.scheduled_at)
    : { date: target.mode === "new" ? target.day : dayKey(new Date()), time: "" };

  const [media, setMedia] = useState<Media[]>(existing?.media ?? []);
  const [caption, setCaption] = useState(existing?.caption ?? "");
  const [date, setDate] = useState(initial.date);
  const [time, setTime] = useState(initial.time || defaultTime(initial.date));
  const [preparing, setPreparing] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [tried, setTried] = useState(false);

  const ref = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const account = useSWR("account", () => unwrap(browserApi.GET("/api/v1/account")), {
    revalidateOnFocus: false,
  });

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const status = existing ? existing.status : "NEW";
  const editable = existing ? existing.editable : true;
  const unconfirmed = status === "UNCONFIRMED";
  const scheduledAt = fromInputs(date, time);
  const problem = postProblem(caption, media.length, scheduledAt);
  const stats = captionStats(caption);
  const today = dayKey(new Date());

  async function addFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []).slice(0, CAROUSEL_MAX - media.length);
    event.target.value = "";
    if (!files.length) return;
    setError(null);
    setPreparing(files.length);
    // One at a time, so the carousel keeps the order the files were picked in.
    for (const file of files) {
      try {
        const { blob, cropped } = await prepareImage(file);
        const uploaded = await uploadImage(blob);
        setMedia((current) => [...current, { ...uploaded, cropped }]);
      } catch (err) {
        setError(messageOf(err));
      } finally {
        setPreparing((n) => n - 1);
      }
    }
  }

  function moveMedia(index: number, step: -1 | 1) {
    setMedia((current) => {
      const next = [...current];
      const [item] = next.splice(index, 1);
      next.splice(index + step, 0, item!);
      return next;
    });
  }

  async function run(action: () => Promise<unknown>, done: string) {
    setPending(true);
    setError(null);
    try {
      await action();
      await onDone(done);
    } catch (err) {
      setError(messageOf(err));
      setConfirm(null);
    } finally {
      setPending(false);
    }
  }

  function save(now: boolean) {
    setTried(true);
    const at = now ? new Date().toISOString() : scheduledAt;
    const blocking = now ? postProblem(caption, media.length, at) : problem;
    if (blocking || !at) return;
    const body = {
      kind: kindOf(media.length),
      caption,
      scheduled_at: at,
      media_ids: media.map((m) => m.id),
    };
    const done = now ? t.queued : existing ? t.saved : t.created;
    void run(
      () =>
        unwrap(
          existing
            ? browserApi.PATCH("/api/v1/schedule/posts/{post_id}", {
                params: { path: { post_id: existing.id } },
                body,
              })
            : browserApi.POST("/api/v1/schedule/posts", { body }),
        ),
      done,
    );
  }

  function remove() {
    if (!existing) return;
    void run(
      () =>
        unwrap(
          browserApi.DELETE("/api/v1/schedule/posts/{post_id}", {
            params: { path: { post_id: existing.id } },
          }),
        ),
      t.deleted,
    );
  }

  function publishAnyway() {
    if (!existing) return;
    void run(
      () =>
        unwrap(
          browserApi.POST("/api/v1/schedule/posts/{post_id}/publish-now", {
            params: { path: { post_id: existing.id } },
            body: { accept_duplicate_risk: true },
          }),
        ),
      t.queued,
    );
  }

  async function verify() {
    if (!existing) return;
    setPending(true);
    setError(null);
    try {
      const result = await unwrap(
        browserApi.POST("/api/v1/schedule/posts/{post_id}/verify", {
          params: { path: { post_id: existing.id } },
        }),
      );
      if (result.found) await onDone(t.verifiedFound);
      else setError(t.verifiedMissing);
    } catch (err) {
      setError(messageOf(err));
    } finally {
      setPending(false);
    }
  }

  const badge = existing ? statusOf(existing.status) : null;
  const heading = !existing ? e.newTitle : editable ? e.editTitle : e.viewTitle;
  const readOnlyNote =
    status === "PUBLISHED" ? e.readOnlyPublished : status === "PUBLISHING" ? e.readOnlyPublishing : null;

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        if (!pending) onClose();
      }}
      className="m-auto max-h-[94vh] w-[min(96vw,62rem)] overflow-y-auto rounded-xl border border-line bg-surface p-0 text-fg shadow-card backdrop:bg-black/50"
    >
      <div className="flex items-center justify-between gap-3 border-b border-line px-6 py-4">
        <div className="flex flex-wrap items-center gap-3">
          <h2 id={titleId} className="text-lg font-bold">
            {heading}
          </h2>
          {badge ? (
            <Pill tone={badge.tone} dot>
              {badge.label}
            </Pill>
          ) : null}
        </div>
        <Button variant="ghost" onClick={onClose} disabled={pending}>
          {messages.common.close}
        </Button>
      </div>

      <div className="grid gap-8 px-6 py-6 md:grid-cols-[1fr_17rem]">
        <div className="space-y-6">
          {existing?.error && status !== "PUBLISHED" ? (
            <p role="alert" className="rounded-lg bg-fail-soft px-4 py-3 text-sm font-medium text-fail">
              {errorText(existing.error)}
              {existing.attempts > 0 ? (
                <span className="mt-1 block font-normal opacity-80">
                  {e.attempts(existing.attempts)}
                </span>
              ) : null}
            </p>
          ) : null}
          {readOnlyNote ? (
            <p className="rounded-lg bg-surface-2 px-4 py-3 text-sm text-muted">{readOnlyNote}</p>
          ) : null}

          <section>
            <h3 className="text-sm font-semibold">{e.media}</h3>
            {editable ? <p className="mt-0.5 text-sm text-muted">{e.mediaHint}</p> : null}
            <ol className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-5">
              {media.map((item, index) => (
                <li key={item.id} className="group relative aspect-square overflow-hidden rounded-lg bg-surface-2">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={mediaUrl(item.id)} alt="" className="size-full object-cover" />
                  <span className="absolute top-1 left-1 grid size-5 place-items-center rounded-full bg-black/60 text-[11px] font-semibold text-white">
                    {index + 1}
                  </span>
                  {item.cropped ? (
                    <span className="absolute right-1 bottom-1 left-1 truncate rounded bg-black/60 px-1 text-[10px] text-white" title={e.cropped}>
                      {e.cropped}
                    </span>
                  ) : null}
                  {editable ? (
                    <div className="absolute top-1 right-1 flex gap-0.5 opacity-100 md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100">
                      {index > 0 ? (
                        <IconButton
                          label={e.moveLeft}
                          onClick={() => moveMedia(index, -1)}
                          className="size-6! bg-black/60 text-white! hover:bg-black/80"
                        >
                          <ChevronLeftIcon size={14} />
                        </IconButton>
                      ) : null}
                      {index < media.length - 1 ? (
                        <IconButton
                          label={e.moveRight}
                          onClick={() => moveMedia(index, 1)}
                          className="size-6! bg-black/60 text-white! hover:bg-black/80"
                        >
                          <ChevronRightIcon size={14} />
                        </IconButton>
                      ) : null}
                      <IconButton
                        label={e.remove}
                        onClick={() => setMedia((current) => current.filter((m) => m.id !== item.id))}
                        className="size-6! bg-black/60 text-white! hover:bg-black/80"
                      >
                        <TrashIcon size={14} />
                      </IconButton>
                    </div>
                  ) : null}
                </li>
              ))}
              {editable && media.length + preparing < CAROUSEL_MAX ? (
                <li>
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    disabled={preparing > 0}
                    className="grid aspect-square w-full place-items-center rounded-lg border-2 border-dashed border-line text-muted transition-colors hover:border-accent hover:text-accent disabled:opacity-60"
                  >
                    <span className="flex flex-col items-center gap-1 px-2 text-center text-xs font-semibold">
                      <PlusIcon size={20} />
                      {preparing > 0 ? e.preparing(preparing) : e.add}
                    </span>
                  </button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept="image/*"
                    multiple
                    onChange={addFiles}
                    className="sr-only"
                    tabIndex={-1}
                    aria-hidden
                  />
                </li>
              ) : null}
            </ol>
            {tried && problem && (problem === "noMedia" || problem === "tooMany") ? (
              <p className="mt-1.5 text-sm text-fail">{PROBLEMS[problem]}</p>
            ) : null}
          </section>

          <Field
            label={e.caption}
            hint={e.captionCount(stats.chars, CAPTION_MAX, stats.hashtags, stats.mentions)}
            error={
              tried && (problem === "captionLong" || problem === "hashtags" || problem === "mentions")
                ? PROBLEMS[problem]
                : undefined
            }
          >
            {(props) => (
              <textarea
                {...props}
                rows={6}
                value={caption}
                readOnly={!editable}
                onChange={(event) => setCaption(event.target.value)}
                className={`${inputClass} resize-y`}
              />
            )}
          </Field>

          <div className="grid gap-4 sm:grid-cols-2">
            <Field
              label={e.date}
              error={tried && (problem === "noDate" || problem === "past") ? PROBLEMS[problem] : undefined}
            >
              {(props) => (
                <input
                  {...props}
                  type="date"
                  min={editable ? today : undefined}
                  value={date}
                  readOnly={!editable}
                  onChange={(event) => setDate(event.target.value)}
                  className={inputClass}
                />
              )}
            </Field>
            <Field label={e.time}>
              {(props) => (
                <input
                  {...props}
                  type="time"
                  value={time}
                  readOnly={!editable}
                  onChange={(event) => setTime(event.target.value)}
                  className={inputClass}
                />
              )}
            </Field>
          </div>
          {existing?.published_at ? (
            <p className="text-sm text-muted">
              {t.status.PUBLISHED}: {dateTime(existing.published_at)}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="rounded-lg bg-fail-soft px-4 py-3 text-sm font-medium text-fail">
              {error}
            </p>
          ) : null}
        </div>

        <aside className="space-y-2">
          <h3 className="text-sm font-semibold">{e.preview}</h3>
          <Preview media={media} caption={caption} account={account.data?.username ?? e.yourAccount} />
        </aside>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-6 py-4">
        <div>
          {existing && status !== "PUBLISHING" ? (
            <Button variant="danger" onClick={() => setConfirm("delete")} disabled={pending}>
              <TrashIcon size={16} />
              {e.removePost}
            </Button>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {existing?.permalink ? (
            <a href={existing.permalink} target="_blank" rel="noreferrer" className={buttonClass("secondary")}>
              <ExternalIcon size={16} />
              {e.open}
            </a>
          ) : null}
          {unconfirmed ? (
            <>
              <Button onClick={() => setConfirm("duplicate")} disabled={pending}>
                {e.publishAnyway}
              </Button>
              <Button variant="primary" onClick={() => void verify()} disabled={pending}>
                {pending ? e.verifying : e.verify}
              </Button>
            </>
          ) : null}
          {editable ? (
            <>
              <Button
                onClick={() => {
                  setTried(true);
                  if (!postProblem(caption, media.length, new Date().toISOString())) setConfirm("publish");
                }}
                disabled={pending || preparing > 0}
              >
                {e.publishNow}
              </Button>
              <Button variant="primary" onClick={() => save(false)} disabled={pending || preparing > 0}>
                {pending ? messages.common.saving : existing ? e.save : e.schedule}
              </Button>
            </>
          ) : null}
        </div>
      </div>

      <ConfirmDialog
        open={confirm === "delete"}
        title={e.confirmDeleteTitle}
        confirmLabel={e.removePost}
        pending={pending}
        onConfirm={remove}
        onCancel={() => setConfirm(null)}
      >
        <p>{status === "PUBLISHED" ? e.confirmDeletePublished : e.confirmDelete}</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "publish"}
        title={e.confirmPublishTitle}
        confirmLabel={e.publishNow}
        confirmVariant="primary"
        pending={pending}
        onConfirm={() => save(true)}
        onCancel={() => setConfirm(null)}
      >
        <p>{e.confirmPublish}</p>
      </ConfirmDialog>
      <ConfirmDialog
        open={confirm === "duplicate"}
        title={e.confirmDuplicateTitle}
        confirmLabel={e.publishAnyway}
        pending={pending}
        onConfirm={publishAnyway}
        onCancel={() => setConfirm(null)}
      >
        <p>{e.confirmDuplicate}</p>
      </ConfirmDialog>
    </dialog>
  );
}
