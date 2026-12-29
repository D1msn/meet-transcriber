import type { ChatEntry } from "../lib/types";

const seconds = new Intl.NumberFormat("ru-RU", {
  minimumFractionDigits: 1,
  maximumFractionDigits: 1,
});

function nonEmpty(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

export function AssistantReplyMeta({ entry }: { entry: ChatEntry }) {
  if (entry.kind !== "assistant" && entry.kind !== "agent") return null;
  if (entry.status && entry.status !== "done") return null;

  const provider = nonEmpty(entry.provider);
  const requested = nonEmpty(entry.model);
  const reported = nonEmpty(entry.response_model);
  const label = reported || (requested ? `Запрос: ${requested}` : provider);
  const ms = entry.elapsed_ms;
  const elapsed =
    typeof ms === "number" && Number.isFinite(ms) && ms >= 0
      ? `${seconds.format(ms / 1000)} с`
      : null;
  if (!label && !elapsed) return null;

  const title = [
    reported && `Модель в ответе: ${reported}`,
    requested && `Запрошено: ${requested}`,
    provider && `Провайдер: ${provider}`,
  ].filter(Boolean).join("\n");

  return (
    <div
      className="flex min-w-0 max-w-full items-center gap-1 text-[10.5px] leading-normal text-muted"
      title={title || undefined}
    >
      {label && (
        <span className="truncate">
          {label}
          {reported && requested && reported !== requested && ` (запрос: ${requested})`}
        </span>
      )}
      {elapsed && (
        <span className="shrink-0 whitespace-nowrap tabular-nums">
          {label && " · "}{elapsed}
        </span>
      )}
    </div>
  );
}
