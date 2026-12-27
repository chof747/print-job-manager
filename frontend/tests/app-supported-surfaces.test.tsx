import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "../src/app";


const apiBaseUrl = "http://localhost:8000/api/v1";


afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});


it("shows API-backed scheduler decisions alongside import and queue surfaces", async () => {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);

    if (url === "/runtime-config.json") {
      return { ok: true, json: async () => ({ apiBaseUrl }) };
    }

    if (url === `${apiBaseUrl}/health`) {
      return { ok: true, json: async () => ({ status: "ok" }) };
    }

    if (url === `${apiBaseUrl}/config`) {
      return { ok: true, json: async () => ({ appName: "print-job-manager", apiBasePath: "/api/v1" }) };
    }

    if (url === `${apiBaseUrl}/queue`) {
      return { ok: true, json: async () => ({ jobs: [] }) };
    }
    if (url === `${apiBaseUrl}/printers`) {
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ["p1"] };
    }
    if (url === `${apiBaseUrl}/printers/p1/scheduler-decision`) {
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({
        printerId: "p1", selectedJobId: "job-1",
        jobs: [{ jobId: "job-1", status: "selected", reasons: [{ code: "highest_rank" }] }],
      }) };
    }

    throw new Error(`Unexpected API request: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);

  render(<App />);

  expect(await screen.findByRole("region", { name: /guided import/i })).toBeVisible();
  expect(screen.getByRole("region", { name: /active queue/i })).toBeVisible();
  expect(screen.getByRole("heading", { name: /next scheduler decisions/i })).toBeVisible();
  expect(await screen.findByText("p1: job-1")).toBeVisible();
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(`${apiBaseUrl}/queue`));
});
