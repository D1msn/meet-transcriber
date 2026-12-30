// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api } from "../lib/ipc";
import type { MeetingRoute } from "../lib/types";
import { TooltipProvider } from "./ui/tooltip";
import { MeetingModel, trustOrigin, useMeetingRoute } from "./MeetingModel";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn(async () => vi.fn()) }));
vi.mock("../lib/ipc", () => ({
  api: {
    meetingRoute: vi.fn(),
    selectMeetingModel: vi.fn(),
    listLlmModels: vi.fn(),
    patchSettings: vi.fn(),
  },
}));
const endpoint = {
  provider: "openai",
  origin: "https://example.test:9443",
  kind: "external",
  available: true,
} as const;
const view: MeetingRoute = {
  revision: "first",
  current: endpoint,
  model: "local-alias",
  blocked: false,
  bound: true,
  auto: true,
  choices: [endpoint, { provider: "codex", origin: null, kind: "unknown", available: true }],
};
function Test({ id }: { id: string | null }) {
  const route = useMeetingRoute(id);
  return (
    <TooltipProvider>
      <MeetingModel route={route} />
    </TooltipProvider>
  );
}
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

it("opens without probing; loads the actual catalog on demand and keeps a cancelled switch local", async () => {
  vi.mocked(api.meetingRoute).mockResolvedValue(view);
  vi.mocked(api.listLlmModels).mockResolvedValue([{ id: "model-x", label: "New model" }]);
  vi.mocked(api.selectMeetingModel).mockRejectedValueOnce("Передача отменена");
  render(<Test id="example" />);
  const trigger = await screen.findByRole("button", {
    name: /Модель встречи:.*example.test:9443.*Авто.*local-alias/,
  });
  expect(trigger.querySelector(".lucide-shield-check")).toBeNull();
  fireEvent.click(trigger);
  expect(await screen.findByRole("dialog")).toHaveTextContent("Внешний сервер");
  expect(api.listLlmModels).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Codex/ }));
  expect(api.listLlmModels).toHaveBeenCalledWith("codex");
  fireEvent.click(await screen.findByRole("button", { name: /New model/ }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Передача отменена");
  expect(api.selectMeetingModel).toHaveBeenCalledWith("example", "first", "codex", "model-x");
  expect(api.patchSettings).not.toHaveBeenCalled();
  expect(trigger).toHaveTextContent("local-alias");
  const next = { ...view, model: "model-x", current: view.choices[1], auto: false, revision: "next" };
  vi.mocked(api.meetingRoute).mockResolvedValue(next);
  vi.mocked(api.selectMeetingModel).mockResolvedValue(next);
  fireEvent.click(screen.getByRole("button", { name: /New model/ }));
  await waitFor(() => expect(trigger).toHaveTextContent("model-x"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("doesn't show the old meeting when the active id changes", async () => {
  vi.mocked(api.meetingRoute)
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce({ ...view, model: null, auto: false });
  const { rerender } = render(<Test id="example" />);
  await screen.findByText(/local-alias/);
  rerender(<Test id={null} />);
  expect(screen.queryByText(/local-alias/)).toBeNull();
  expect(await screen.findByText("По умолчанию")).toBeVisible();
});

it("ignores a refresh from a dialog that belonged to the previous live session", async () => {
  vi.mocked(api.meetingRoute)
    .mockResolvedValueOnce(view)
    .mockResolvedValueOnce({ ...view, revision: "hud", model: "idle-model" });
  const { result, rerender } = renderHook(
    (session: string | null) => useMeetingRoute(null, session),
    { initialProps: "old" as string | null },
  );
  await waitFor(() => expect(result.current.view?.model).toBe("local-alias"));
  const stale = result.current.refresh;
  rerender(null);
  await waitFor(() => expect(result.current.view?.model).toBe("idle-model"));
  await act(stale);
  expect(api.meetingRoute).toHaveBeenCalledTimes(2);
  expect(result.current.view?.revision).toBe("hud");
});

it("offers trust only for HTTPS origins, with no userinfo, path, query or fragment", () => {
  expect(trustOrigin("https://user:private@example.test:9443/secret?key=value#part")).toBe(endpoint.origin);
  for (const raw of ["bad", "file:///x", "http://example.test", "https://[::1]", "https://127.0.0.2"])
    expect(trustOrigin(raw)).toBeNull();
});
