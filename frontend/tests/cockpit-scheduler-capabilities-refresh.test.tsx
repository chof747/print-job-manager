import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "../src/app";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("updates the recommendation after an existing printer gains a required capability", async () => {
  const base = "http://localhost:8000/api/v1";
  let enclosed = false;
  const json = (body: unknown, status = 200) => ({
    ok: status < 400, status, headers: { get: () => "application/json" }, json: async () => body,
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/runtime-config.json") return json({ apiBaseUrl: base });
    if (url === `${base}/health`) return json({ status: "ok" });
    if (url === `${base}/config`) return json({ appName: "print-job-manager" });
    if (url === `${base}/queue`) return json({ jobs: [] });
    if (url.startsWith(`${base}/cockpit`)) return json({ activeJobs: [], failures: [], recentHistory: [] });
    if (url === `${base}/printers`) return json(["p1"]);
    if (url === `${base}/printers/p1` && init?.method === "PUT") {
      enclosed = JSON.parse(String(init.body)).enclosure === true;
      return json({ id: "p1", enclosure: enclosed });
    }
    if (url === `${base}/printers/p1/state`) return json({ availability: "available", loadedMaterial: null, source: "manual" });
    if (url === `${base}/printers/p1/scheduler-decision`) return json({
      printerId: "p1", selectedJobId: enclosed ? "job-1" : null,
      jobs: [{ jobId: "job-1", status: enclosed ? "selected" : "blocked", reasons: [{ code: enclosed ? "highest_rank" : "enclosure_required" }] }],
    });
    throw new Error(`Unexpected fetch: ${url}`);
  }));
  render(<App />);

  expect(await screen.findByText("p1: No eligible job")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /set up printer/i }));
  const dialog = screen.getByRole("dialog", { name: /printer setup/i });
  fireEvent.change(within(dialog).getByLabelText(/printer id/i), { target: { value: "p1" } });
  fireEvent.click(within(dialog).getByLabelText(/enclosure/i));
  fireEvent.click(within(dialog).getByRole("button", { name: /save printer/i }));
  expect(await within(dialog).findByText(/printer saved/i)).toBeVisible();

  expect(await screen.findByText("p1: job-1")).toBeVisible();
});
