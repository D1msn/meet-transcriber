// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "../components/ui/tooltip";
import { LiveHud } from "./LiveHud";

afterEach(cleanup);

const mockApi = vi.hoisted(() => ({
  getSettings: vi.fn(),
  getHudPinned: vi.fn(),
  setHudPinned: vi.fn(),
  getHudMode: vi.fn(),
  setHudMode: vi.fn(),
  getHudProtected: vi.fn(),
  setHudProtected: vi.fn(),
  getHudScreenInfo: vi.fn(),
  toggleHudMaximize: vi.fn(),
  closeLiveHud: vi.fn(),
  showMainWindow: vi.fn(),
  getRecordingStatus: vi.fn(),
  getLiveSegments: vi.fn(),
  getLiveChat: vi.fn(),
  getLiveSummary: vi.fn(),
  listHarnessCommands: vi.fn(),
  getLiveDnd: vi.fn(),
  setLiveDnd: vi.fn(),
  getLiveYolo: vi.fn(),
  setLiveYolo: vi.fn(),
  getLiveBriefings: vi.fn(),
  getLiveAgenda: vi.fn(),
  setLiveAgenda: vi.fn(),
  toggleLiveAgendaItem: vi.fn(),
  captureLiveSlide: vi.fn(),
  meetingRoute: vi.fn(async () => ({
    revision: "test-route", current: { provider: "claude", kind: "unknown" }, model: "sonnet", choices: [],
  })),
  askLiveAssistant: vi.fn(),
  clickLiveButton: vi.fn(),
  reactLiveMessage: vi.fn(),
  refreshLiveSummary: vi.fn(),
  clearLiveChat: vi.fn(),
  patchSettings: vi.fn(),
  startRecording: vi.fn(),
  stopRecording: vi.fn(),
  keepTemporaryRecording: vi.fn(),
  pickChatAttachment: vi.fn(),
  savePastedImage: vi.fn(),
  respondAssistantConsent: vi.fn(),
}));

const subscriptions = vi.hoisted(() => new Map<string, Set<() => void>>());
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, callback: () => void) => {
    const handlers = subscriptions.get(name) ?? new Set();
    subscriptions.set(name, handlers);
    handlers.add(callback);
    return () => handlers.delete(callback);
  }),
}));

vi.mock("../lib/ipc", () => ({
  api: mockApi,
}));

describe("LiveHud E2E interactions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    subscriptions.clear();
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockReturnValue({ matches: false }),
    });
    Element.prototype.scrollIntoView = vi.fn();

    mockApi.getSettings.mockResolvedValue({
      ui: { theme: "light", aurora: "crimson", motion: true },
      assist: { profile: "work", autonomy: "confirm", frequency: "normal", kb_map: true, kb_exclude: [] },
    });
    const storage = new Map<string, string>();
    Object.defineProperty(window, "localStorage", {
      writable: true,
      value: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => void storage.set(k, String(v)),
        removeItem: (k: string) => void storage.delete(k),
        clear: () => storage.clear(),
      },
    });
    mockApi.getHudPinned.mockResolvedValue(true);
    mockApi.getHudMode.mockResolvedValue("wide");
    mockApi.setHudMode.mockResolvedValue(undefined);
    mockApi.getHudProtected.mockResolvedValue(true);
    mockApi.setHudProtected.mockImplementation(async (on: boolean) => on);
    mockApi.getHudScreenInfo.mockResolvedValue({
      monitor_count: 2,
      single_monitor: false,
      work_width: 1920,
      work_height: 1080,
    });
    mockApi.getRecordingStatus.mockResolvedValue({
      active: true,
      temporary: false,
      elapsed_s: 42,
      mic_level: 0.3,
      sys_level: 0.4,
    });
    mockApi.getLiveSegments.mockResolvedValue([
      { id: "s1", start: 12, end: 16, speaker: "Илья", text: "Проверь SMDEV-123 по ClickHouse", track: "sys" },
    ]);
    mockApi.getLiveChat.mockResolvedValue([
      { id: "u1", kind: "user", text: "Заметка", at: 80, audio_at_s: 0, after_meeting: false },
      {
        id: "m1",
        kind: "assistant",
        text: "Прозвучал тикет SMDEV-123 — проверить в Jira?",
        at: 100,
        proactive: true,
        audio_at_s: 20.25,
        seq: 1,
        after_meeting: false,
        provider: "openai",
        response_model: "live-model",
        elapsed_ms: 1000,
        pin: true,
        buttons: ["Да, проверь", "Не надо"],
      },
    ]);
    mockApi.getLiveSummary.mockResolvedValue({
      topic: "Производительность ClickHouse",
      points: [{ id: "p1", text: "Агрегации на стенде тормозят" }],
      decisions: [{ id: "d1", text: "Профилировать запрос" }],
      tasks: [{ id: "t1", who: "Илья", what: "Проверить SMDEV-123", due: "пятница" }],
      open_questions: [{ id: "q1", text: "Нужен ли индекс?" }],
    });
    mockApi.listHarnessCommands.mockResolvedValue({
      provider: "agy",
      commands: [
        { name: "summary", hint: "", description: "Краткие итоги", source: "meet" },
        { name: "plan", hint: "[задача]", description: "Пошаговое планирование", source: "cli" },
        { name: "newbug", hint: "[описание]", description: "Завести баг в SMDEV", source: "skill", plugin: "tasks-powers" },
      ],
      mcp_servers: [{ name: "vb-jira-tasks", status: "configured" }],
    });
    mockApi.getLiveDnd.mockResolvedValue(false);
    mockApi.setLiveDnd.mockResolvedValue(undefined);
    mockApi.getLiveYolo.mockResolvedValue(false);
    mockApi.setLiveYolo.mockImplementation(async (on: boolean) => on);
    mockApi.getLiveBriefings.mockResolvedValue([]);
    mockApi.getLiveAgenda.mockResolvedValue([]);
    mockApi.setLiveAgenda.mockImplementation(async (items: unknown[]) => items);
    mockApi.toggleLiveAgendaItem.mockResolvedValue([]);
    mockApi.captureLiveSlide.mockResolvedValue({
      slide: { id: "sl1", filename: "slide_001_10s.png", at_s: 10, manual: true, caption: null },
      path: "/tmp/slide_001_10s.png",
    });
    mockApi.clickLiveButton.mockResolvedValue({ id: "m2", kind: "assistant", text: "Проверил SMDEV-123" });
    mockApi.reactLiveMessage.mockResolvedValue(null);
    mockApi.refreshLiveSummary.mockResolvedValue({
      topic: "Обновлённая тема",
      points: [{ id: "p1", text: "Новый пункт" }],
      decisions: [],
      tasks: [],
      open_questions: [],
    });
  });

  it("drops delayed chat, summary and a cancelled question across live resets", async () => {
    let finishChat!: (value: unknown) => void;
    let finishSummary!: (value: unknown) => void;
    let cancel!: (error: string) => void;
    mockApi.getLiveChat.mockImplementationOnce(() => new Promise((resolve) => { finishChat = resolve; }));
    mockApi.getLiveSummary.mockImplementationOnce(() => new Promise((resolve) => { finishSummary = resolve; }));
    mockApi.askLiveAssistant.mockImplementationOnce(() => new Promise((_, reject) => { cancel = reject; }));
    render(<TooltipProvider><LiveHud /></TooltipProvider>);
    const input = await screen.findByPlaceholderText(/команды и навыки/i);
    await waitFor(() => expect(subscriptions.get("live:reset")?.size).toBe(2));
    fireEvent.change(input, { target: { value: "Старая встреча" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(mockApi.askLiveAssistant).toHaveBeenCalledTimes(1));
    await act(async () => {
      subscriptions.get("live:reset")!.forEach((fn) => fn());
      cancel("Старая отмена");
      finishChat([{ id: "old", kind: "user", text: "Старый чат", at: 80 }]);
      finishSummary({ topic: "Старая тема", points: [], decisions: [], tasks: [], open_questions: [] });
    });
    expect(screen.queryByText(/Старая встреча|Старая отмена|Старый чат|Старая тема/)).toBeNull();
    expect(input).toHaveValue("");
    expect(input).not.toBeDisabled();
    expect(screen.queryByText("Проверь SMDEV-123 по ClickHouse")).toBeNull();
  });

  it("opens in wide mode by default, shows combined summary in chat, and renders optimistic user message", async () => {
    let resolveAsk!: (v: unknown) => void;
    mockApi.askLiveAssistant.mockImplementation(
      () => new Promise((r) => { resolveAsk = r; }),
    );

    render(
      <TooltipProvider>
        <LiveHud />
      </TooltipProvider>,
    );

    // 0. Раскрытая расшифровка видна по умолчанию (wide-режим)
    expect(await screen.findByText("Живая расшифровка")).toBeInTheDocument();
    expect(screen.getByText("Проверь SMDEV-123 по ClickHouse")).toBeInTheDocument();

    // 1. Закреплённое проактивное сообщение и его кнопки
    expect(await screen.findByText("Вопрос к вам")).toBeInTheDocument();
    expect(screen.getAllByTitle("Время отправки (местное)")).toHaveLength(2);
    expect(screen.getByTitle("Позиция в записи: 00:00")).toBeInTheDocument();
    expect(screen.getByTitle("Позиция в записи: 00:20")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Перейти к моменту/ })).toBeNull();
    expect(screen.getByTitle(/Модель в ответе: live-model/)).toHaveTextContent("live-model • 1,0 с");
    const btnCheck = screen.getByRole("button", { name: "Да, проверь" });
    fireEvent.click(btnCheck);
    await waitFor(() => expect(mockApi.clickLiveButton).toHaveBeenCalledWith("Да, проверь", "test-route"));

    // 2. Реакция «Полезно»
    fireEvent.click(screen.getByRole("button", { name: "Полезно" }));
    await waitFor(() => expect(mockApi.reactLiveMessage).toHaveBeenCalledWith("m1", "up"));

    // 3. Подсказки команд и скиллов харнесса при вводе «/»
    const textarea = screen.getByPlaceholderText(/команды и навыки/i);
    fireEvent.change(textarea, { target: { value: "/new" } });
    expect(await screen.findByText("/newbug")).toBeInTheDocument();
    expect(screen.getByText("tasks-powers")).toBeInTheDocument();

    // Выбор навыка по Enter подставляет `/newbug ` для ввода аргументов
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect((textarea as HTMLTextAreaElement).value).toBe("/newbug ");

    // 4. Синхронизация режима «Не отвлекать» с бэкендом
    fireEvent.click(screen.getByRole("button", { name: "Не отвлекать" }));
    expect(mockApi.setLiveDnd).toHaveBeenCalledWith(true);

    // 5. Объединённая сводка прямо во вкладке «Чат» (отдельной вкладки «Сводка» больше нет)
    expect(await screen.findAllByText("Производительность ClickHouse")).not.toHaveLength(0);
    expect(screen.getByText("Агрегации на стенде тормозят")).toBeInTheDocument();
    expect(screen.getAllByText("Илья").length).toBeGreaterThanOrEqual(2);
    expect(screen.getByText("пятница")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Обновить" }));
    await waitFor(() => expect(mockApi.refreshLiveSummary).toHaveBeenCalledTimes(1));
    expect(await screen.findAllByText("Обновлённая тема")).not.toHaveLength(0);

    // 6. Непрозрачная поверхность HUD (без стеклянной прозрачности, Issue #18)
    expect(document.querySelector(".meet-hud-surface")).toBeTruthy();
    expect(document.querySelector(".meet-glass-panel")).toBeNull();

    // 7. Переключение защиты экрана (Скрыт -> Виден)
    const protBtn = screen.getByRole("button", { name: "Скрыт от демонстрации экрана" });
    expect(protBtn).toHaveTextContent("Скрыт");
    fireEvent.click(protBtn);
    await waitFor(() => expect(mockApi.setHudProtected).toHaveBeenCalledWith(false));
    expect(await screen.findByRole("button", { name: "Виден на демонстрации экрана" })).toHaveTextContent("Виден");

    // 8. Переключение в компактный режим
    fireEvent.click(screen.getByRole("button", { name: "Компактный режим HUD" }));
    expect(localStorage.getItem("meet.hud.mode")).toBe("compact");
    expect(mockApi.setHudMode).toHaveBeenCalledWith("compact");
    expect(screen.getByTitle("Позиция в записи: 00:20")).toBeInTheDocument();

    // 9. Переключение в режим двух колонок и обратно запоминается (Issue #10)
    fireEvent.click(screen.getByRole("button", { name: "Две колонки (расшифровка и чат)" }));
    expect(localStorage.getItem("meet.hud.mode")).toBe("wide");
    expect(mockApi.setHudMode).toHaveBeenCalledWith("wide");

    fireEvent.click(screen.getByRole("button", { name: "Две колонки (расшифровка и чат)" }));
    expect(localStorage.getItem("meet.hud.mode")).toBe("chat");
    expect(mockApi.setHudMode).toHaveBeenCalledWith("chat");

    // 7. Сообщение пользователя появляется мгновенно до ответа ИИ (Issue #11)
    const chatCallsBefore = mockApi.getLiveChat.mock.calls.length;
    fireEvent.change(textarea, { target: { value: "Проверь статус релиза" } });
    fireEvent.keyDown(textarea, { key: "Enter" });
    expect(await screen.findByText("Проверь статус релиза")).toBeInTheDocument();
    expect(mockApi.askLiveAssistant).toHaveBeenCalledTimes(1);
    expect(screen.getAllByTitle("Время отправки (местное)")).toHaveLength(3);
    resolveAsk({ id: "m3", kind: "assistant", text: "Ок" });
    await waitFor(() => {
      expect(mockApi.getLiveChat.mock.calls.length).toBeGreaterThan(chatCallsBefore);
      expect(screen.queryByText("Проверь статус релиза")).not.toBeInTheDocument();
    });

    // Сворачивание из шапки не прерывает запись и сохраняет последний режим.
    fireEvent.click(screen.getByRole("button", { name: "Свернуть в пилюлю" }));
    expect(mockApi.setHudMode).toHaveBeenLastCalledWith("pill");
    expect(mockApi.stopRecording).not.toHaveBeenCalled();
    expect(mockApi.closeLiveHud).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Развернуть ассистента" }));
    expect(mockApi.setHudMode).toHaveBeenLastCalledWith("chat");
  });
});
