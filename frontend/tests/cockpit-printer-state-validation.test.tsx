import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "../src/app";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("associates the missing color validation error with the color input", async () => {
  const base = "http://localhost:8000/api/v1";
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/runtime-config.json") return { ok: true, json: async () => ({ apiBaseUrl: base }) };
    if (url === `${base}/health`) return { ok: true, json: async () => ({ status: "ok" }) };
    if (url === `${base}/config`) return { ok: true, json: async () => ({ appName: "print-job-manager" }) };
    if (url === `${base}/queue`) return { ok: true, json: async () => ({ jobs: [] }) };
    if (url.startsWith(`${base}/cockpit`)) return { ok: true, headers: { get: () => "application/json" }, json: async () => ({ activeJobs: [], failures: [], recentHistory: [] }) };
    if (url === `${base}/printers`) return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ["p1"] };
    if (url === `${base}/printers/p1/state` && init?.method !== "PATCH") return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ availability: "unknown", loadedMaterial: null, source: "manual" }) };
    if (url === `${base}/printers/p1/scheduler-decision`) return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ printerId: "p1", selectedJobId: null, jobs: [] }) };
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<App />);

  fireEvent.click(await screen.findByRole("button", { name: /edit printer state/i }));
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText(/material type/i), { target: { value: "PLA" } });
  fireEvent.click(within(dialog).getByRole("button", { name: /save/i }));

  const color = within(dialog).getByLabelText(/color/i);
  expect(color).toHaveAttribute("aria-invalid", "true");
  expect(color).toHaveAccessibleDescription(/color/i);
  expect(within(dialog).getByLabelText(/material type/i)).toHaveValue("PLA");
  expect(fetchMock.mock.calls.some(([, init]) => init?.method === "PATCH")).toBe(false);
});
