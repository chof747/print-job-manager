import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "../src/app";

const apiBaseUrl = "http://localhost:8000/api/v1";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("shows unknown and unavailable printer state when the queue is empty", async () => {
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/runtime-config.json") return { ok: true, json: async () => ({ apiBaseUrl }) };
    if (url === `${apiBaseUrl}/health`) return { ok: true, json: async () => ({ status: "ok" }) };
    if (url === `${apiBaseUrl}/config`) return { ok: true, json: async () => ({ appName: "print-job-manager", apiBasePath: "/api/v1" }) };
    if (url === `${apiBaseUrl}/queue`) return { ok: true, json: async () => ({ jobs: [] }) };
    if (url === `${apiBaseUrl}/printers`) return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ["busy", "new"] };
    const match = url.match(/\/printers\/(busy|new)\/(state|scheduler-decision)$/);
    if (match) {
      const [, printerId, resource] = match;
      if (resource === "state") return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ availability: printerId === "busy" ? "unavailable" : "unknown", loadedMaterial: null, source: "manual" }) };
      const code = printerId === "busy" ? "printer_unavailable" : "printer_availability_unknown";
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ printerId, selectedJobId: null, jobs: [], reasons: [{ code }] }) };
    }
    throw new Error(`Unexpected API request: ${url}`);
  }));
  render(<App />);

  const busy = await screen.findByText("busy: printer unavailable");
  const newPrinter = screen.getByText("new: printer availability unknown");
  expect(screen.queryByText("Why?")).not.toBeInTheDocument();
  expect(await within(busy.parentElement as HTMLElement).findByText(/availability: unavailable/i)).toBeVisible();
  expect(await within(newPrinter.parentElement as HTMLElement).findByText(/availability: unknown/i)).toBeVisible();
});
