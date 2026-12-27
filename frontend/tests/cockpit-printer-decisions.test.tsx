import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "../src/app";

const apiBaseUrl = "http://localhost:8000/api/v1";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("shows the decision and availability explanation for each printer", async () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/runtime-config.json") return { ok: true, json: async () => ({ apiBaseUrl }) };
    if (url === `${apiBaseUrl}/health`) return { ok: true, json: async () => ({ status: "ok" }) };
    if (url === `${apiBaseUrl}/config`) return { ok: true, json: async () => ({ appName: "print-job-manager", apiBasePath: "/api/v1" }) };
    if (url === `${apiBaseUrl}/queue`) return { ok: true, json: async () => ({ jobs: [] }) };
    if (url === `${apiBaseUrl}/printers`) return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ["ready", "busy", "unknown"] };
    const match = url.match(/\/printers\/(ready|busy|unknown)\/(state|scheduler-decision)$/);
    if (match) {
      const [, printerId, resource] = match;
      const availability = printerId === "ready" ? "available" : printerId === "busy" ? "unavailable" : "unknown";
      if (resource === "state") return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ availability, loadedMaterial: null, source: "manual" }) };
      const code = availability === "unavailable" ? "printer_unavailable" : "printer_availability_unknown";
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({
        printerId,
        selectedJobId: availability === "available" ? "job-1" : null,
        jobs: [{ jobId: "job-1", status: availability === "available" ? "selected" : "blocked", reasons: [{ code: availability === "available" ? "highest_rank" : code }] }],
      }) };
    }
    throw new Error(`Unexpected API request: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<App />);

  expect(await screen.findByText("ready: job-1")).toBeVisible();
  expect(screen.getByText("busy: No eligible job")).toBeVisible();
  expect(screen.getByText("unknown: No eligible job")).toBeVisible();
  for (const summary of screen.getAllByText("Why?")) fireEvent.click(summary);
  expect(screen.getByText(/printer unavailable/i)).toBeVisible();
  expect(screen.getByText(/printer availability unknown/i)).toBeVisible();
});
