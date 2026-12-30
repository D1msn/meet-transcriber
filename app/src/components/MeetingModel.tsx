import { useCallback, useEffect, useRef, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { listen } from "@tauri-apps/api/event";
import { AlertTriangle, Bot, Check, ChevronDown, Globe, Monitor, ShieldCheck, X } from "lucide-react";
import { api } from "../lib/ipc";
import type { MeetingDestination, MeetingRoute, ModelOption } from "../lib/types";
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip";

const providers: Record<string, string> = {
  auto: "Авто",
  agy: "Antigravity",
  claude: "Claude Code",
  codex: "OpenAI Codex",
  openai: "OpenAI API / Ollama",
};
const kinds = {
  loopback: "Loopback • локальная точка входа",
  trusted: "Сервер отмечен вами как доверенный",
  external: "Внешний сервер • доверие не задано",
  unknown: "Конечный адрес неизвестен",
};

// A server can be marked trusted only by the owner, for one exact HTTPS origin.
export function trustOrigin(raw?: string | null) {
  try {
    const url = new URL(raw ?? "");
    if (url.protocol === "https:" && !/^(?:localhost|127\..*|\[::1\])$/.test(url.hostname)) return url.origin;
  } catch {
    /* Invalid addresses are never trusted. */
  }
  return null;
}

function describe(target: MeetingDestination) {
  return [providers[target.provider] ?? "Неизвестный провайдер", target.origin, kinds[target.kind]]
    .filter(Boolean)
    .join(" • ");
}

// null means the live session (including temporary recordings), not the global settings.
export function useMeetingRoute(id: string | null, sessionId?: string | null) {
  const key = JSON.stringify([id, sessionId]);
  const serial = useRef(0);
  const activeKey = useRef(key);
  const [snapshot, setSnapshot] = useState<{ key: string; view: MeetingRoute | null }>();
  const refresh = useCallback(async () => {
    // A native dialog in the previous meeting can finish after the next one opens.
    if (activeKey.current !== key) return;
    const ticket = ++serial.current;
    try {
      const view = await api.meetingRoute(id);
      if (ticket === serial.current) setSnapshot({ key, view });
    } catch {
      if (ticket === serial.current) setSnapshot({ key, view: null });
    }
  }, [key, id]);
  useEffect(() => {
    activeKey.current = key;
    void refresh();
    const events = ["settings:updated", "meeting:route"];
    if (id === null) events.push("live:reset");
    const subs = events.map((event) =>
      listen(event, () => {
        if (activeKey.current !== key) return;
        if (event === "live:reset") setSnapshot(undefined);
        void refresh();
      }).catch(() => undefined),
    );
    return () => {
      activeKey.current = "";
      serial.current++;
      for (const sub of subs) void sub.then((off) => off?.());
    };
  }, [key, id, refresh]);
  const view = snapshot?.key === key ? snapshot.view : undefined;
  return { id, view, refresh };
}

export function MeetingModel({
  route,
  variant = "chat",
  busy,
}: {
  route: ReturnType<typeof useMeetingRoute>;
  variant?: "chat" | "live" | "hud";
  busy?: boolean;
}) {
  const { id, view, refresh } = route;
  const [open, setOpen] = useState(false);
  const [catalog, setCatalog] = useState<{ revision: string; provider: string; models?: ModelOption[] }>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const model = view?.model || "По умолчанию";
  const label = view ? `${view.auto ? "Авто • " : ""}${model}` : view === null ? "Неизвестно" : "Модель…";
  const blocked = view === null || view?.blocked;
  const info = view ? `${describe(view.current)} • ${label}` : "Получатель не определён";
  const Icon = blocked
    ? AlertTriangle
    : view?.current.kind === "trusted"
      ? ShieldCheck
      : view?.current.kind === "loopback"
        ? Monitor
        : view?.current.kind === "external"
          ? Globe
          : Bot;
  const selected = catalog && catalog.revision === view?.revision ? catalog : undefined;

  const load = async (provider: string) => {
    if (!view) return;
    setError("");
    const request = { provider, revision: view.revision };
    setCatalog(request);
    // Explicit user action only; no CLI execution or HTTP probes while rendering/opening the dialog.
    const models = await api.listLlmModels(provider).catch(() => []);
    setCatalog((cur) => (cur === request ? { ...request, models } : cur));
  };
  const choose = async (provider: string | null, model: string | null) => {
    if (pending || !view) return;
    setPending(true);
    setError("");
    try {
      // Rust checks the revision and requests native confirmation before committing a new recipient.
      await api.selectMeetingModel(id, view.revision, provider, model);
      setOpen(false);
    } catch (e) {
      setError(String(e));
    } finally {
      await refresh();
      setPending(false);
    }
  };
  const item =
    "flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-left text-xs hover:bg-surface-secondary focus-visible:ring-2 focus-visible:ring-accent/70 focus-visible:outline-none disabled:opacity-65";
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(value) => {
        if (pending) return;
        setOpen(value);
        setCatalog(undefined);
        setError("");
        if (value) void refresh();
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <Dialog.Trigger asChild>
            <button
              type="button"
              aria-label={`Модель встречи: ${info}`}
              disabled={busy}
              className={`inline-flex min-w-0 items-center justify-center gap-1.5 rounded-lg text-[11.5px] font-medium transition-colors hover:bg-surface-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/70 disabled:opacity-60 ${blocked ? "text-amber-600 dark:text-amber-400" : "text-muted"} ${
                variant === "hud"
                  ? "h-6.5 w-6.5 shrink-0"
                  : variant === "live"
                    ? "h-[26px] max-w-[32%] shrink-0 px-1.5 @max-[360px]:w-6"
                    : "h-7 max-w-56 px-2 @max-[215px]:w-7"
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
              {variant !== "hud" && (
                <span
                  className={`flex min-w-0 items-center gap-1 ${variant === "live" ? "@max-[360px]:hidden" : "@max-[215px]:hidden"}`}
                >
                  <span className="truncate">{label}</span>
                  <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
                </span>
              )}
            </button>
          </Dialog.Trigger>
        </TooltipTrigger>
        <TooltipContent
          side={variant === "hud" ? "bottom" : "top"}
          className="max-w-[min(19rem,90vw)] break-words"
        >
          {blocked && "Отправка приостановлена • "}
          {info}
        </TooltipContent>
      </Tooltip>
      <Dialog.Portal>
        <Dialog.Overlay className="meet-fade-in fixed inset-0 z-50 bg-black/35" />
        <Dialog.Content className="meet-popover fixed left-1/2 top-1/2 z-50 max-h-[92vh] w-[min(23rem,94vw)] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-2xl border border-border/80 bg-surface p-3.5 text-foreground shadow-xl outline-none">
          <div className="flex items-center justify-between gap-2">
            <Dialog.Title className="text-sm font-semibold">Модель встречи</Dialog.Title>
            <Dialog.Close
              disabled={pending}
              aria-label="Закрыть выбор модели"
              className="rounded-lg p-1 text-muted hover:bg-surface-secondary"
            >
              <X className="h-4 w-4" />
            </Dialog.Close>
          </div>
          <Dialog.Description className="mb-2 text-[11px] leading-relaxed text-muted">
            Для чата и фоновой обработки этой встречи. Общие настройки не изменятся.
          </Dialog.Description>
          {view ? (
            <>
              <div className="mb-2 space-y-0.5 rounded-xl bg-surface-secondary px-3 py-2 text-xs [overflow-wrap:anywhere]">
                <div className="font-medium">
                  {providers[view.current.provider] ?? "Неизвестный провайдер"} • {label}
                </div>
                {view.default_model && view.model && (
                  <div className="text-[11px] text-muted">Запрос по умолчанию</div>
                )}
                {view.current.origin && <div className="font-mono text-[11px]">{view.current.origin}</div>}
                <div className="text-[11px] text-muted">{kinds[view.current.kind]}</div>
                {view.current.kind === "loopback" && (
                  <p className="text-[11px] text-muted">Сервис может пересылать запросы дальше.</p>
                )}
                {view.current.provider === "agy" && (
                  <p className="text-[11px] text-muted">
                    Если модель недоступна, Antigravity может выбрать запасную.
                  </p>
                )}
                {view.blocked ? (
                  <p className="text-amber-600 dark:text-amber-400">
                    Отправка остановлена. Выберите получателя заново.
                  </p>
                ) : (
                  !view.bound && <p className="text-muted">Ещё не закреплён. Потребуется подтверждение.</p>
                )}
              </div>
              <fieldset disabled={pending}>
                <legend className="px-2 py-1 text-[11px] font-medium text-muted">
                  Выберите провайдера для загрузки моделей
                </legend>
                {view.choices.map((p) => (
                  <button
                    type="button"
                    key={p.provider}
                    className={item}
                    disabled={!p.available}
                    aria-pressed={selected?.provider === p.provider}
                    onClick={() => void load(p.provider)}
                  >
                    <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                      {providers[p.provider] ?? p.provider}
                      <span className="block text-[11px] text-muted">
                        {!p.available ? "Недоступен" : p.origin || kinds[p.kind]}
                      </span>
                    </span>
                    {selected?.provider === p.provider && (
                      <Check className="h-3.5 w-3.5 shrink-0 text-accent" />
                    )}
                  </button>
                ))}
                {selected && (
                  <div
                    className="mt-1 max-h-[34vh] overflow-y-auto border-t border-separator py-1"
                    aria-live="polite"
                  >
                    <button
                      type="button"
                      className={item}
                      onClick={() => void choose(selected.provider, null)}
                    >
                      {selected.provider === "openai" && view.api_default
                        ? `По умолчанию (${view.api_default})`
                        : "Модель по умолчанию"}
                    </button>
                    {!selected.models ? (
                      <p className="px-2 py-1 text-xs text-muted">Загружаю модели…</p>
                    ) : selected.models.length ? (
                      selected.models.map((m) => (
                        <button
                          type="button"
                          key={m.id}
                          className={item}
                          onClick={() => void choose(selected.provider, m.id)}
                        >
                          <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                            {m.label || m.id}
                            {m.label && m.id !== m.label && (
                              <span className="block text-[11px] text-muted">{m.id}</span>
                            )}
                          </span>
                          {view.current.provider === selected.provider && m.id === view.model && (
                            <Check className="h-3.5 w-3.5 shrink-0 text-accent" />
                          )}
                        </button>
                      ))
                    ) : (
                      <p className="px-2 py-1 text-xs text-muted">
                        Список недоступен. Повторите выбор провайдера или укажите ID через /model.
                      </p>
                    )}
                  </div>
                )}
                <button
                  type="button"
                  className={`${item} mt-1 border-t border-separator text-accent`}
                  onClick={() => void choose(null, null)}
                >
                  Взять текущий выбор из настроек
                </button>
              </fieldset>
            </>
          ) : (
            <button type="button" className={item} onClick={() => void refresh()}>
              Обновить данные получателя
            </button>
          )}
          {error && (
            <p role="alert" className="mt-2 text-xs text-danger">
              {error}
            </p>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
