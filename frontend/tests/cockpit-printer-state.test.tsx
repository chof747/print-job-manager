import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "../src/app";

const apiBaseUrl = "http://localhost:8000/api/v1";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

it("edits manual printer availability and loaded material from the cockpit", async () => {
  let state = {
    availability: "unknown",
    loadedMaterial: null as { materialType: string; color: string } | null,
    source: "manual",
  };
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/runtime-config.json") return { ok: true, json: async () => ({ apiBaseUrl }) };
    if (url === `${apiBaseUrl}/health`) return { ok: true, json: async () => ({ status: "ok" }) };
    if (url === `${apiBaseUrl}/config`) return { ok: true, json: async () => ({ appName: "print-job-manager", apiBasePath: "/api/v1" }) };
    if (url === `${apiBaseUrl}/queue`) return { ok: true, json: async () => ({ jobs: [] }) };
    if (url === `${apiBaseUrl}/printers`) return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ["p1"] };
    if (url === `${apiBaseUrl}/printers/p1/state`) {
      if (init?.method === "PATCH") state = { ...state, ...JSON.parse(String(init.body)) };
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => state };
    }
    if (url === `${apiBaseUrl}/printers/p1/scheduler-decision`) {
      return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ printerId: "p1", selectedJobId: state.availability === "available" ? "job-1" : null, jobs: [] }) };
    }
    throw new Error(`Unexpected API request: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<App />);

  expect(await screen.findByText(/manual/i)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /edit.*(?:state|printer)/i }));
  const dialog = screen.getByRole("dialog");
  fireEvent.change(within(dialog).getByLabelText(/availability/i), { target: { value: "available" } });
  fireEvent.change(within(dialog).getByLabelText(/material type/i), { target: { value: "PLA" } });
  fireEvent.change(within(dialog).getByLabelText(/color/i), { target: { value: "black" } });
  fireEvent.click(within(dialog).getByRole("button", { name: /save/i }));

  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
    `${apiBaseUrl}/printers/p1/state`,
    expect.objectContaining({ method: "PATCH", body: expect.any(String) }),
  ));
  expect(state).toEqual({ availability: "available", loadedMaterial: { materialType: "PLA", color: "black" }, source: "manual" });
  await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  expect(await screen.findByText(/p1: job-1/i)).toBeVisible();
  expect(screen.getByText(/manual/i)).toBeVisible();
});
