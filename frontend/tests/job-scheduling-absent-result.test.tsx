import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "../src/app";

const api = vi.hoisted(() => ({
  fetchBackendConfig: vi.fn(), fetchBackendHealth: vi.fn(), fetchQueue: vi.fn(),
  loadRuntimeConfig: vi.fn(), updateScheduling: vi.fn(),
}));

vi.mock("../src/runtime-config", () => ({ loadRuntimeConfig: api.loadRuntimeConfig }));
vi.mock("../src/backend-health", () => ({
  fetchBackendConfig: api.fetchBackendConfig, fetchBackendHealth: api.fetchBackendHealth,
}));
vi.mock("../src/job-import-api-client", () => ({
  fetchQueue: api.fetchQueue, importGcode: vi.fn(), createJob: vi.fn(), updateJobScheduling: vi.fn(),
}));
vi.mock("../src/use-job-import", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/use-job-import")>();
  return {
    ...actual,
    useJobImport: (...args: Parameters<typeof actual.useJobImport>) => ({
      ...actual.useJobImport(...args), updateScheduling: api.updateScheduling,
    }),
  };
});

afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("shows actionable failure feedback and retains the draft when the update returns no job", async () => {
  const job = {
    id: "job-1", state: "ready", version: 0,
    executionData: { artifactRef: "sha256:job", artifactFilename: "job.gcode" },
    schedulingData: { priority: 0 },
  };
  let finishSave!: (result: undefined) => void;
  const pendingSave = new Promise<undefined>((resolve) => { finishSave = resolve; });
  api.loadRuntimeConfig.mockResolvedValue({ apiBaseUrl: "http://localhost:8000/api/v1" });
  api.fetchBackendHealth.mockResolvedValue({ status: "ok" });
  api.fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager" });
  api.fetchQueue.mockResolvedValue({ jobs: [job] });
  api.updateScheduling.mockReturnValue(pendingSave);

  render(<App />);
  await screen.findByText("job.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "10" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));
  await waitFor(() => expect(api.updateScheduling).toHaveBeenCalled());
  await act(async () => { finishSave(undefined); await pendingSave; });

  expect(screen.getByRole("dialog", { name: /scheduling/i })).toBeInTheDocument();
  expect(screen.getByLabelText(/^priority$/i)).toHaveValue(10);
  const errorDialog = await screen.findByRole("dialog", { name: /(?:error|failed|unable)/i });
  expect(errorDialog).toHaveTextContent(/retry|try again/i);
  fireEvent.click(within(errorDialog).getByRole("button", { name: /close|dismiss/i }));
  expect(screen.queryByRole("dialog", { name: /(?:error|failed|unable)/i })).not.toBeInTheDocument();
  expect(screen.getByLabelText(/^priority$/i)).toHaveValue(10);
});
