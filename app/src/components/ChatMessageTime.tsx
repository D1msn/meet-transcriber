import { AudioLines, Clock } from "lucide-react";
import { formatDuration } from "../lib/format";
import { playClock } from "../lib/store";
import type { ChatEntry } from "../lib/types";

type Entry = Pick<ChatEntry, "kind" | "at" | "after_meeting" | "audio_at_s">;
type Meta = Record<string, unknown>;

const localClock = new Intl.DateTimeFormat("ru-RU", {
  hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});

// Дата в библиотеке может происходить из имени папки, а длина расшифровки
// не включает тишину в конце. Для оценки нужны метаданные самого рекордера.
function recordingDate(value: unknown) {
  return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    ? Date.parse(value) / 1000 : NaN;
}

function audioPosition(entry: Entry, meta?: Meta) {
  if (entry.after_meeting !== false) return null;
  const duration = meta?.duration_s;
  const bounded = typeof duration === "number" && Number.isFinite(duration) && duration > 0;
  const exact = entry.audio_at_s;
  if (exact !== undefined) {
    if (typeof exact !== "number" || !Number.isFinite(exact) || exact < 0) return null;
    // Рекордер округляет длительность до десятых, но не позицию сэмпла.
    if (bounded && exact > duration + 0.05) return null;
    return { seconds: exact, approximate: false };
  }
  if (!meta || meta.source !== "record" || meta.merged_from != null || !bounded) return null;
  if (meta.sleep_gaps !== undefined && (!Array.isArray(meta.sleep_gaps) || meta.sleep_gaps.length)) return null;
  const start = recordingDate(meta.started_at);
  if (!(start > 0) || typeof entry.at !== "number" || !Number.isFinite(entry.at)) return null;
  if (meta.ended_at !== undefined) {
    const end = recordingDate(meta.ended_at);
    // Допускаем небольшой хвост на остановку кодека, но не скачок часов.
    if (!Number.isFinite(end) || end < start || entry.at > end || Math.abs(end - start - duration) > 2) return null;
  }
  const seconds = entry.at - start;
  return seconds >= 0 && seconds <= duration ? { seconds, approximate: true } : null;
}

export function ChatMessageTime({ entry, meta, playbackId }: {
  entry: Entry;
  meta?: Meta;
  playbackId?: string;
}) {
  if (!["user", "assistant", "agent"].includes(entry.kind)) return null;
  const date = typeof entry.at === "number" && entry.at > 0 ? new Date(entry.at * 1000) : null;
  const clock = date && Number.isFinite(date.getTime()) ? localClock.format(date) : null;
  const position = audioPosition(entry, meta);
  if (!clock && !position) return null;

  const item = "inline-flex items-center gap-1 whitespace-nowrap";
  const stamp = position && formatDuration(Math.floor(position.seconds))
    .padStart(position.seconds >= 3600 ? 8 : 5, "0");
  const label = position?.approximate ? `Примерная позиция в записи: ${stamp}` : `Позиция в записи: ${stamp}`;
  const marker = position && (
    <>
      <AudioLines aria-hidden="true" className="size-3" />
      {position.approximate ? `≈${stamp}` : stamp}
    </>
  );
  return (
    <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10.5px] leading-normal text-muted tabular-nums">
      {date && clock && (
        <time dateTime={date.toISOString()} className={item} title="Время отправки (местное)">
          <Clock aria-hidden="true" className="size-3" />
          <span className="sr-only">Время отправки (местное): </span>{clock}
        </time>
      )}
      {position && (playbackId ? (
        <button
          type="button"
          className={`${item} rounded-sm text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2`}
          title={label + " · Перейти и воспроизвести"}
          aria-label={`Перейти к моменту записи ${position.approximate ? "примерно " : ""}${stamp}`}
          onClick={() => playClock.seekFor(playbackId, position.seconds)}
        >
          {marker}
        </button>
      ) : (
        <span className={item} title={label}>
          <span className="sr-only">{position.approximate ? "Примерная позиция в записи" : "Позиция в записи"}: </span>
          {marker}
        </span>
      ))}
    </div>
  );
}
