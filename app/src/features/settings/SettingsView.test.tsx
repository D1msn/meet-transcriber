// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { TooltipProvider } from "../../components/ui/tooltip";
import { api } from "../../lib/ipc";
import { SettingsView } from "./SettingsView";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("меняет размер текста чата в «Общем» и читает сохранённое значение", async () => {
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  const onPatch = vi.fn(api.patchSettings);
  async function openSettings() {
    const bootstrap = await api.getBootstrap();
    return render(
      <QueryClientProvider client={new QueryClient()}>
        <TooltipProvider>
          <SettingsView
            bootstrap={bootstrap}
            settings={bootstrap.settings}
            onPatch={onPatch}
            saving={false}
            isMac={false}
            onOpenWizard={() => {}}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
  }

  const first = await openSettings();
  const slider = screen.getByRole("slider", { name: "Размер шрифта чата ассистента" });
  expect(slider).toHaveAttribute("aria-valuemin", "12");
  expect(slider).toHaveAttribute("aria-valuemax", "24");
  expect(slider).toHaveAttribute("aria-valuenow", "16");
  fireEvent.keyDown(slider, { key: "ArrowRight" });
  expect(onPatch).toHaveBeenCalledWith({ ui: { assistant_chat_font_size: 17 } });
  await onPatch.mock.results[0].value;
  first.unmount();
  await openSettings();
  expect(screen.getByText("17 px")).toBeInTheDocument();
});
