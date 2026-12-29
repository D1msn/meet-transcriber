// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { AiModelPickerSection } from "../../components/AiModelRunMenu";
import { TooltipProvider } from "../../components/ui/tooltip";
import { api } from "../../lib/ipc";
import type { Settings } from "../../lib/types";
import { AiSettings } from "./AiSettings";

vi.mock("../../lib/ipc", () => ({
  api: {
    listLlmProviders: async () => [{ id: "codex", name: "Codex", available: true }],
    listLlmModels: vi.fn(),
  },
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const model = { id: "new-id", label: "New Name" };
const saved = { provider: "codex", model: model.id } as const;
const list = vi.mocked(api.listLlmModels);

it("обновляет каталог Codex без сброса выбора и даёт ввести ID при сбое", async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const settings: Pick<Settings, "llm" | "assist"> = {
    llm: {
      ...saved, effort: null, openai_base_url: null,
      auto_summary: false, auto_analysis: false, auto_title: false, auto_improve: false,
    },
    assist: {
      profile: "work", autonomy: "confirm", frequency: "normal", kb_map: false, kb_exclude: [],
    },
  };
  const onPatch = vi.fn();
  list.mockResolvedValueOnce([model])
    .mockResolvedValueOnce([model])
    .mockResolvedValueOnce([{ id: "other", label: "Other" }])
    .mockRejectedValueOnce(new Error("offline"));
  const open = (id: string | null) => {
    const llm = { ...settings.llm, model: id };
    return render(
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <AiSettings settings={{ ...settings, llm }} onPatch={onPatch} />
        </TooltipProvider>
      </QueryClientProvider>,
    );
  };
  const first = open(null);
  await screen.findByText("По умолчанию");
  first.unmount();
  open(model.id);
  const refresh = screen.getByText("Обновить модели");
  await screen.findByText(model.label);
  expect(list).toHaveBeenCalledWith("codex");
  expect(list).toHaveBeenCalledTimes(2);
  fireEvent.click(refresh);
  await screen.findByText(`${model.id} (нет в списке)`);
  fireEvent.click(refresh);
  await screen.findByText(/Список Codex недоступен/);
  const input = screen.getByRole("textbox", { name: "Модель ИИ" });
  expect(input).toHaveValue(model.id);
  expect(onPatch).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: " custom-id " } });
  fireEvent.blur(input);
  expect(onPatch).toHaveBeenCalledWith({ llm: { model: "custom-id" } });
  fireEvent.change(input, { target: { value: "" } });
  fireEvent.blur(input);
  expect(onPatch).toHaveBeenLastCalledWith({ llm: { model: null } });
});

it("для разового запуска заново получает модели Codex при открытии", async () => {
  const client = new QueryClient();
  const onChange = vi.fn();
  list.mockResolvedValueOnce([model]).mockResolvedValueOnce([]);
  const open = () => render(
    <QueryClientProvider client={client}>
      <AiModelPickerSection value={saved} onChange={onChange} />
    </QueryClientProvider>,
  );
  const first = open();
  await screen.findByText(model.label);
  first.unmount();
  open();
  await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  await screen.findByText(`${model.id} (нет в списке)`);
  expect(onChange).not.toHaveBeenCalled();
});
