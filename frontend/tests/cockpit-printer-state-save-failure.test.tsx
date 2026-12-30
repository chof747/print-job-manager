import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "../src/app";

const apiBaseUrl = "http://localhost:8000/api/v1";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("does not close with stale printer state when refresh fails after a successful save", async () => {
  let saved = false;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/runtime-config.json") return { ok: true, json: async () => ({ apiBaseUrl }) };
    if (url === `${apiBaseUrl}/health`) return { ok: true, json: async () => ({ status: "ok" }) };
    if (url === `${apiBaseUrl}/config`) return { ok: true, json: async () => ({ appName: "print-job-manager", apiBasePath: "/api/v1" }) };
    if (url === `${apiBaseUrl}/queue`) return { ok: true, json: async () => ({ jobs: [] }) };
    if (url === `${apiBaseUrl}/printers`) return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ["p1"] };
    if (url === `${apiBaseUrl}/printers/p1/state`) {
      if (init?.method === "PATCH") {
        saved = true;
        return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ availability: "available", loadedMaterial: { materialType: "PLA", color: "black" }, source: "manual" }) };
      }
      if (saved) return { ok: false, status: 503, headers: { get: () => "application/json" }, json: async () => ({}) };
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ availability: "unknown", loadedMaterial: null, source: "manual" }) };
    }
    if (url === `${apiBaseUrl}/printers/p1/scheduler-decision`) return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ printerId: "p1", selectedJobId: null, jobs: [] }) };
    throw new Error(`Unexpected API request: ${url}`);
  }));
  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: /edit printer state/i }));
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText(/availability/i), { target: { value: "available" } });
  fireEvent.change(within(dialog).getByLabelText(/material type/i), { target: { value: "PLA" } });
  fireEvent.change(within(dialog).getByLabelText(/color/i), { target: { value: "black" } });
  fireEvent.click(within(dialog).getByRole("button", { name: /save/i }));

  await waitFor(() => {
    const openDialog = screen.queryByRole("dialog");
    if (openDialog) {
      expect(within(openDialog).getByRole("alert")).toHaveTextContent(/unable|failed|error/i);
      expect(within(openDialog).getByLabelText(/availability/i)).toHaveValue("available");
      expect(within(openDialog).getByLabelText(/material type/i)).toHaveValue("PLA");
      expect(within(openDialog).getByLabelText(/color/i)).toHaveValue("black");
    } else {
      expect(screen.getByText(/availability: available/i)).toBeVisible();
      expect(screen.getByText(/loaded material: PLA.*black/i)).toBeVisible();
    }
  }, { timeout: 10000 });
}, 12000);

it("keeps printer state edits and shows an error when saving fails", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/runtime-config.json") return { ok: true, json: async () => ({ apiBaseUrl }) };
    if (url === `${apiBaseUrl}/health`) return { ok: true, json: async () => ({ status: "ok" }) };
    if (url === `${apiBaseUrl}/config`) return { ok: true, json: async () => ({ appName: "print-job-manager", apiBasePath: "/api/v1" }) };
    if (url === `${apiBaseUrl}/queue`) return { ok: true, json: async () => ({ jobs: [] }) };
    if (url === `${apiBaseUrl}/printers`) return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ["p1"] };
    if (url === `${apiBaseUrl}/printers/p1/state`) {
      if (init?.method === "PATCH") return { ok: false, status: 500, headers: { get: () => "application/json" }, json: async () => ({}) };
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ availability: "unknown", loadedMaterial: null, source: "manual" }) };
    }
    if (url === `${apiBaseUrl}/printers/p1/scheduler-decision`) return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ printerId: "p1", selectedJobId: null, jobs: [] }) };
    throw new Error(`Unexpected API request: ${url}`);
  }));
  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: /edit printer state/i }));
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText(/availability/i), { target: { value: "available" } });
  fireEvent.change(within(dialog).getByLabelText(/material type/i), { target: { value: "PLA" } });
  fireEvent.change(within(dialog).getByLabelText(/color/i), { target: { value: "black" } });
  fireEvent.click(within(dialog).getByRole("button", { name: /save/i }));

  expect(await within(dialog).findByText(/unable to save.*try again/i)).toBeVisible();
  expect(dialog).toBeVisible();
  expect(within(dialog).getByLabelText(/availability/i)).toHaveValue("available");
  expect(within(dialog).getByLabelText(/material type/i)).toHaveValue("PLA");
  expect(within(dialog).getByLabelText(/color/i)).toHaveValue("black");
});

it("shows a dismissible failure overlay without discarding printer state edits", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/runtime-config.json") return { ok: true, json: async () => ({ apiBaseUrl }) };
    if (url === `${apiBaseUrl}/health`) return { ok: true, json: async () => ({ status: "ok" }) };
    if (url === `${apiBaseUrl}/config`) return { ok: true, json: async () => ({ appName: "print-job-manager", apiBasePath: "/api/v1" }) };
    if (url === `${apiBaseUrl}/queue`) return { ok: true, json: async () => ({ jobs: [] }) };
    if (url === `${apiBaseUrl}/printers`) return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ["p1"] };
    if (url === `${apiBaseUrl}/printers/p1/state`) {
      if (init?.method === "PATCH") return { ok: false, status: 500, headers: { get: () => "application/json" }, json: async () => ({}) };
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ availability: "unknown", loadedMaterial: null, source: "manual" }) };
    }
    if (url === `${apiBaseUrl}/printers/p1/scheduler-decision`) return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ printerId: "p1", selectedJobId: null, jobs: [] }) };
    throw new Error(`Unexpected API request: ${url}`);
  }));
  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: /edit printer state/i }));
  const editor = screen.getByRole("dialog", { name: /edit printer state/i });
  fireEvent.change(within(editor).getByLabelText(/availability/i), { target: { value: "available" } });
  fireEvent.click(within(editor).getByRole("button", { name: /save/i }));

  const overlay = await screen.findByRole("dialog", { name: /(?:unable|failed|error)/i });
  expect(overlay).toHaveTextContent(/unable to save.*try again/i);
  fireEvent.click(within(overlay).getByRole("button", { name: /close|dismiss/i }));
  expect(screen.queryByRole("dialog", { name: /(?:unable|failed|error)/i })).not.toBeInTheDocument();
  expect(within(editor).getByLabelText(/availability/i)).toHaveValue("available");
});
