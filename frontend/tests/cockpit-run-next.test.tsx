import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "../src/app";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("identifies a run-next job in the active queue", async () => {
  const base = "http://localhost:8000/api/v1";
  const job = {
    id: "job-1", state: "ready", version: 1,
    executionData: { artifactRef: "artifact-1", artifactFilename: "bracket.gcode", material: "PLA" },
    schedulingData: { priority: 0, manualDirective: "run_next" },
  };
  const json = (body: unknown) => ({
    ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => body,
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === "/runtime-config.json") return json({ apiBaseUrl: base });
    if (url === `${base}/health`) return json({ status: "ok" });
    if (url === `${base}/config`) return json({ appName: "print-job-manager" });
    if (url === `${base}/queue`) return json({ jobs: [job] });
    if (url === `${base}/cockpit`) return json({ activeJobs: [job], failures: [], recentHistory: [] });
    throw new Error(`Unexpected fetch: ${url}`);
  }));

  render(<App />);
  await screen.findByText("bracket.gcode");
  const activeQueue = screen.getByRole("region", { name: /active queue/i });

  expect(within(activeQueue).getByText(/run[ -]next/i)).toBeVisible();
});

it("lets an operator mark a ready job run next", async () => {
  const base = "http://localhost:8000/api/v1";
  let job = {
    id: "job-1", state: "ready", version: 0,
    executionData: { artifactRef: "artifact-1", artifactFilename: "bracket.gcode", material: "PLA" },
    schedulingData: { priority: 0, manualDirective: null as string | null },
  };
  const json = (body: unknown) => ({
    ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => body,
  });
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = input instanceof Request ? input.method : init?.method;
    if (url === "/runtime-config.json") return json({ apiBaseUrl: base });
    if (url === `${base}/health`) return json({ status: "ok" });
    if (url === `${base}/config`) return json({ appName: "print-job-manager" });
    if (url === `${base}/queue`) return json({ jobs: [job] });
    if (url === `${base}/cockpit`) return json({ activeJobs: [job], failures: [], recentHistory: [] });
    if (url === `${base}/jobs/job-1/run-next` && method === "PUT") {
      job = { ...job, version: 1, schedulingData: { priority: 0, manualDirective: "run_next" } };
      return json(job);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);

  render(<App />);
  await screen.findByText("bracket.gcode");
  const activeQueue = screen.getByRole("region", { name: /active queue/i });
  fireEvent.click(within(activeQueue).getByRole("button", { name: /run[ -]next/i }));

  await waitFor(() => expect(job.schedulingData.manualDirective).toBe("run_next"));
  expect(await within(activeQueue).findByText(/^run[ -]next$/i)).toBeVisible();
});

it("lets an operator return a run-next job to scheduler control", async () => {
  const base = "http://localhost:8000/api/v1";
  let job = {
    id: "job-1", state: "ready", version: 1,
    executionData: { artifactRef: "artifact-1", artifactFilename: "bracket.gcode", material: "PLA" },
    schedulingData: { priority: 0, manualDirective: "run_next" as string | null },
  };
  const json = (body: unknown) => ({
    ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => body,
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input);
    const method = input instanceof Request ? input.method : init?.method;
    if (url === "/runtime-config.json") return json({ apiBaseUrl: base });
    if (url === `${base}/health`) return json({ status: "ok" });
    if (url === `${base}/config`) return json({ appName: "print-job-manager" });
    if (url === `${base}/queue`) return json({ jobs: [job] });
    if (url === `${base}/cockpit`) return json({ activeJobs: [job], failures: [], recentHistory: [] });
    if (url === `${base}/jobs/job-1/run-next` && method === "DELETE") {
      job = { ...job, version: 2, schedulingData: { priority: 0, manualDirective: null } };
      return json(job);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }));

  render(<App />);
  await screen.findByText("bracket.gcode");
  const activeQueue = screen.getByRole("region", { name: /active queue/i });
  fireEvent.click(within(activeQueue).getByRole("button", { name: /return.*scheduler|clear.*run[ -]next/i }));

  await waitFor(() => expect(job.schedulingData.manualDirective).toBeNull());
  await waitFor(() => expect(within(activeQueue).queryByText(/^run[ -]next$/i)).not.toBeInTheDocument());
});
