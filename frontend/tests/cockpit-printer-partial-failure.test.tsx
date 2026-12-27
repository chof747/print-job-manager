import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "../src/app";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("keeps an available printer's decision visible when another printer's decision fails", async () => {
  const base = "http://localhost:8000/api/v1";
  const json = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: { get: () => "application/json" }, json: async () => body });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/runtime-config.json") return json({ apiBaseUrl: base });
    if (url === `${base}/health`) return json({ status: "ok" });
    if (url === `${base}/config`) return json({ appName: "print-job-manager" });
    if (url === `${base}/queue`) return json({ jobs: [] });
    if (url.startsWith(`${base}/cockpit`)) return json({ activeJobs: [], failures: [], recentHistory: [] });
    if (url === `${base}/printers`) return json(["ready", "other"]);
    if (url === `${base}/printers/ready/state`) return json({ availability: "available", loadedMaterial: null, source: "manual" });
    if (url === `${base}/printers/ready/scheduler-decision`) return json({ printerId: "ready", selectedJobId: "job-1", jobs: [] });
    if (url === `${base}/printers/other/scheduler-decision`) return json({}, 503);
    throw new Error(`Unexpected fetch: ${url}`);
  }));

  render(<App />);

  expect(await screen.findByText("ready: job-1", {}, { timeout: 2000 })).toBeVisible();
});

it("identifies a printer whose scheduler decision could not be loaded", async () => {
  const base = "http://localhost:8000/api/v1";
  const json = (body: unknown, status = 200) => ({ ok: status < 400, status, headers: { get: () => "application/json" }, json: async () => body });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/runtime-config.json") return json({ apiBaseUrl: base });
    if (url === `${base}/health`) return json({ status: "ok" });
    if (url === `${base}/config`) return json({ appName: "print-job-manager" });
    if (url === `${base}/queue`) return json({ jobs: [] });
    if (url.startsWith(`${base}/cockpit`)) return json({ activeJobs: [], failures: [], recentHistory: [] });
    if (url === `${base}/printers`) return json(["ready", "other"]);
    if (url === `${base}/printers/ready/state`) return json({ availability: "available", loadedMaterial: null, source: "manual" });
    if (url === `${base}/printers/ready/scheduler-decision`) return json({ printerId: "ready", selectedJobId: "job-1", jobs: [] });
    if (url === `${base}/printers/other/scheduler-decision`) return json({}, 503);
    throw new Error(`Unexpected fetch: ${url}`);
  }));

  render(<App />);

  expect(await screen.findByText("ready: job-1")).toBeVisible();
  expect(screen.getByRole("alert")).toHaveTextContent(/other.*(?:unable|failed|error)|(?:unable|failed|error).*other/i);
});
