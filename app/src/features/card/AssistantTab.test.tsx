// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "../../components/ui/tooltip";
import { ChatMessageTime } from "../../components/ChatMessageTime";
import { playClock } from "../../lib/store";
import { AudioPlayer } from "./AudioPlayer";
import { AssistantTab } from "./AssistantTab";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  playClock.reset();
});

const mockApi = vi.hoisted(() => ({
  listHarnessCommands: vi.fn(),
  meetingRoute: vi.fn(async () => ({
    revision: "test-route", current: { provider: "claude", kind: "unknown" }, model: "sonnet", choices: [],
  })),
  askAssistant: vi.fn(),
  clearAssistantChat: vi.fn(),
  pickChatAttachment: vi.fn(),
  savePastedImage: vi.fn(),
  respondAssistantConsent: vi.fn(),
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn().mockResolvedValue(() => {}),
}));

vi.mock("../../lib/ipc", () => ({
  api: mockApi,
  audioUrl: () => "/synthetic.opus",
}));

describe("AssistantTab E2E", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Element.prototype.scrollIntoView = vi.fn();
    mockApi.listHarnessCommands.mockResolvedValue({
      provider: "claude",
      commands: [
        { name: "summary", hint: "", description: "Краткие итоги", source: "meet" },
        { name: "newfeat", hint: "[описание]", description: "Оформить фичу в FEATURES", source: "skill", plugin: "tasks-powers" },
      ],
      mcp_servers: [],
    });
    mockApi.askAssistant.mockResolvedValue({
      id: "a1",
      kind: "assistant",
      text: "Готово: проверил итоги",
      at: 200,
      seq: 2,
      after_meeting: true,
    });
    mockApi.clearAssistantChat.mockResolvedValue(undefined);
  });

  it("seeks the right player at the saved sample position or a marked legacy estimate", async () => {
    vi.stubGlobal("ResizeObserver", class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
    const started = "2026-12-29T23:59:30+03:00";
    const at = Date.parse(started) / 1000 + 65;
    const base = { kind: "user", text: "Вопрос", at, seq: null, after_meeting: false };
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <AssistantTab
            recordingId="example" hasAudio
            meta={{ source: "record", started_at: started, duration_s: 4200 }}
            chat={[
              { ...base, id: "1" },
              { ...base, id: "2", kind: "assistant", text: "Ответ", at: at + 4000, audio_at_s: 3723.875 },
              { ...base, id: "3", after_meeting: true, audio_at_s: 5 },
              { ...base, id: "4", at: null },
            ]}
            quote={null} onClearQuote={vi.fn()}
          />
          <AudioPlayer recordingId="example" durationFallback={4200} mediaPort={0} mediaToken=""
            tracks={{ sys: true, mic: true, source: false, playback: true }} analysis={null} segments={[]} />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    const audio = container.querySelector("audio")!;
    audio.play = vi.fn().mockResolvedValue(undefined);
    const clocks = screen.getAllByTitle("Время отправки (местное)");
    expect(clocks).toHaveLength(3);
    expect(clocks[0]).toHaveTextContent(new Date(at * 1000).toTimeString().slice(0, 8));
    const jumps = screen.getAllByRole("button", { name: /Перейти к моменту записи/ });
    expect(jumps).toHaveLength(2);
    expect(jumps[0]).toHaveTextContent("≈01:05");
    fireEvent.click(jumps[0]);
    expect(playClock.consumeSeek("other")).toBeNull();
    fireEvent.loadedMetadata(audio);
    expect(audio.currentTime).toBe(65);
    Object.defineProperty(audio, "readyState", { value: 1 });
    expect(jumps[1]).toHaveTextContent("01:02:03");
    fireEvent.click(jumps[1]);
    expect(audio.currentTime).toBe(3723.875);
    expect(audio.play).toHaveBeenCalledTimes(2);
  });

  it("never estimates an unsafe position or links a missing recording", () => {
    const meta = { source: "record", started_at: "2026-01-01T00:00:00Z", duration_s: 90 };
    const start = Date.parse(meta.started_at) / 1000;
    const entry = { kind: "user", at: start + 30, after_meeting: false };
    const { rerender } = render(<ChatMessageTime entry={entry} meta={meta} />);
    expect(screen.getByText("≈00:30")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
    for (const patch of [
      { source: "import" }, { source: "merged" }, { merged_from: ["a", "b"] },
      { sleep_gaps: [["00:01", "120 с"]] }, { started_at: "2026-01-01T00:00:00" },
      { started_at: undefined }, { started_at: "bad" }, { duration_s: 0 }, { duration_s: 29 }, { ended_at: "2026-01-01T00:05:00Z" },
    ]) {
      rerender(<ChatMessageTime entry={entry} meta={{ ...meta, ...patch }} playbackId="id" />);
      expect(screen.queryByRole("button")).toBeNull();
    }
    for (const patch of [{ at: start - 1 }, { at: NaN }, { audio_at_s: null }, { audio_at_s: -1 }, { audio_at_s: 91 }]) {
      rerender(<ChatMessageTime entry={{ ...entry, ...patch }} meta={meta} playbackId="id" />);
      expect(screen.queryByRole("button")).toBeNull();
    }
    rerender(<ChatMessageTime entry={{ ...entry, audio_at_s: 12.5 }} meta={{ ...meta, sleep_gaps: [["gap"]] }} />);
    expect(screen.getByTitle("Позиция в записи: 00:12")).toBeInTheDocument();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows each saved reply's model and time without guessing missing metadata", async () => {
    const reply = { kind: "assistant", text: "Ответ", at: null, seq: null, after_meeting: true };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <AssistantTab
            recordingId="example"
            chat={[
              { ...reply, id: "1", model: "alias", response_model: "vendor/model", provider: "openai", elapsed_ms: 3200 },
              { ...reply, id: "2", kind: "agent", provider: "codex", elapsed_ms: 0 },
              { ...reply, id: "3" },
              { ...reply, id: "4", kind: "system", model: "ignored" },
              { ...reply, id: "5", status: "pending", model: "ignored" },
            ]}
            quote={null}
            onClearQuote={vi.fn()}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    const meta = await screen.findByTitle(/Модель в ответе: vendor\/model/);
    expect(meta).toHaveTextContent("vendor/model (запрос: alias) • 3,2 с");
    expect(meta.title).toContain("Запрошено: alias");
    expect(meta.title).toContain("Провайдер: openai");
    expect(screen.getByTitle("Провайдер: codex")).toHaveTextContent("codex • 0,0 с");
    expect(screen.queryByText(/ignored|claude|openai/)).not.toBeInTheDocument();
  });

  it("shows harness skills on '/' and sends questions with quote", async () => {
    const qc = new QueryClient();
    const onClearQuote = vi.fn();

    render(
      <QueryClientProvider client={qc}>
        <TooltipProvider>
          <AssistantTab
            recordingId="2026-12-17_10-00"
            chat={[]}
            quote="Проверь SMDEV-123"
            onClearQuote={onClearQuote}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );

    expect(screen.getByText("Проверь SMDEV-123")).toBeInTheDocument();

    const textarea = screen.getByPlaceholderText(/команды и навыки/i);
    fireEvent.change(textarea, { target: { value: "/newf" } });
    expect(await screen.findByText("/newfeat")).toBeInTheDocument();
    expect(screen.getByText("tasks-powers")).toBeInTheDocument();

    // Нажатие Tab дополняет навык с пробелом
    fireEvent.keyDown(textarea, { key: "Tab" });
    expect((textarea as HTMLTextAreaElement).value).toBe("/newfeat ");

    // Вводим аргумент и отправляем
    fireEvent.change(textarea, { target: { value: "/newfeat ускорить поиск" } });
    fireEvent.keyDown(textarea, { key: "Enter" });

    await waitFor(() =>
      expect(mockApi.askAssistant).toHaveBeenCalledWith(
        "2026-12-17_10-00",
        "/newfeat ускорить поиск",
        "Проверь SMDEV-123",
        [],
        "test-route",
      ),
    );
    expect(onClearQuote).toHaveBeenCalled();
  });
});
