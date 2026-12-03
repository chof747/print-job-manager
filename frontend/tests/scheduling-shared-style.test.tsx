import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  loadRuntimeConfig: vi.fn(), fetchBackendConfig: vi.fn(), fetchBackendHealth: vi.fn(),
  fetchQueue: vi.fn(), updateJobScheduling: vi.fn(),
}));

vi.mock("../src/ui", async (importOriginal) => {
  const ui = await importOriginal<typeof import("../src/ui")>();
  return { ...ui, inputStyle: `${ui.inputStyle} shared-input-style-marker` };
});
vi.mock("../src/runtime-config", () => ({ loadRuntimeConfig: api.loadRuntimeConfig }));
vi.mock("../src/backend-health", () => ({ fetchBackendConfig: api.fetchBackendConfig, fetchBackendHealth: api.fetchBackendHealth }));
vi.mock("../src/job-import-api-client", () => ({
  importGcode: vi.fn(), createJob: vi.fn(), fetchQueue: api.fetchQueue, updateJobScheduling: api.updateJobScheduling,
}));

import { App } from "../src/app";

afterEach(() => { cleanup(); vi.resetAllMocks(); vi.unstubAllGlobals(); });

it("applies the shared baseline to native scheduling controls without changing date updates", async () => {
  const base = "http://localhost:8000/api/v1";
  const job = { id: "job-cube", state: "ready", version: 0, executionData: { artifactRef: "sha256:cube", artifactFilename: "cube.gcode" }, schedulingData: { priority: 0 } };
  api.loadRuntimeConfig.mockResolvedValue({ apiBaseUrl: base });
  api.fetchBackendHealth.mockResolvedValue({ status: "ok" });
  api.fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  api.fetchQueue.mockResolvedValue({ jobs: [job] });
  api.updateJobScheduling.mockResolvedValue({ ...job, version: 1, schedulingData: { priority: 0, dueDate: "2026-11-07" } });

  render(<App />);
  await screen.findByText("cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  const date = screen.getByLabelText(/due date/i);
  expect(date).toHaveAttribute("type", "date");
  for (const control of [date, screen.getByLabelText(/^priority$/i), screen.getByLabelText(/notes/i), screen.getByLabelText(/assignment mode/i)]) {
    expect(control).toHaveClass("shared-input-style-marker", "focus-visible:ring-2", "focus-visible:ring-cyan-400");
  }
  fireEvent.change(date, { target: { value: "2026-11-07" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));
  await waitFor(() => expect(api.updateJobScheduling).toHaveBeenCalledWith(base, job.id, { dueDate: "2026-11-07", expectedVersion: 0 }));
});
