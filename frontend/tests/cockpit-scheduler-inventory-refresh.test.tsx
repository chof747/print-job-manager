import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "../src/app";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it("updates the printer recommendation after adding material makes a job eligible", async () => {
  const base = "http://localhost:8000/api/v1";
  let stocked = false;
  const json = (body: unknown, status = 200) => ({
    ok: status < 400, status, headers: { get: () => "application/json" }, json: async () => body,
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/runtime-config.json") return json({ apiBaseUrl: base });
    if (url === `${base}/health`) return json({ status: "ok" });
    if (url === `${base}/config`) return json({ appName: "print-job-manager" });
    if (url === `${base}/queue`) return json({ jobs: [
      { id: "job-1", state: "ready", version: 1, executionData: { artifactFilename: "bracket.gcode" }, schedulingData: { priority: 0 } },
    ] });
    if (url.startsWith(`${base}/cockpit`)) return json({ activeJobs: [], failures: [], recentHistory: [] });
    if (url === `${base}/printers`) return json(["p1"]);
    if (url === `${base}/printers/p1/state`) return json({ availability: "available", loadedMaterial: null, source: "manual" });
    if (url === `${base}/printers/p1/scheduler-decision`) return json({
      printerId: "p1", selectedJobId: stocked ? "job-1" : null,
      jobs: [{ jobId: "job-1", status: stocked ? "selected" : "blocked", reasons: [{ code: stocked ? "highest_rank" : "insufficient_material" }] }],
    });
    if (url === `${base}/inventory/materials` && init?.method === "POST") {
      stocked = true;
      return json({ id: "material-1" }, 201);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }));
  render(<App />);

  expect(await screen.findByText("p1: No eligible job")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /add material/i }));
  const dialog = screen.getByRole("dialog", { name: /material setup/i });
  fireEvent.change(within(dialog).getByLabelText(/material type/i), { target: { value: "PLA" } });
  fireEvent.change(within(dialog).getByLabelText(/color/i), { target: { value: "black" } });
  fireEvent.change(within(dialog).getByLabelText(/amount/i), { target: { value: "500" } });
  fireEvent.click(within(dialog).getByRole("button", { name: /save material/i }));
  expect(await within(dialog).findByText(/material saved/i)).toBeVisible();

  expect(await screen.findByText("p1: bracket.gcode")).toBeVisible();
  fireEvent.click(screen.getByText("Why?"));
  expect(screen.getByText("bracket.gcode: selected — highest rank")).toBeVisible();
});
