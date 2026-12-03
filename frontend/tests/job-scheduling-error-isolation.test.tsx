import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "../src/app";

const api = vi.hoisted(() => ({
  fetchBackendConfig: vi.fn(), fetchBackendHealth: vi.fn(), fetchQueue: vi.fn(), fetchCockpit: vi.fn(),
  loadRuntimeConfig: vi.fn(), updateJobScheduling: vi.fn(), importGcode: vi.fn(), createJob: vi.fn(),
}));

vi.mock("../src/runtime-config", () => ({ loadRuntimeConfig: api.loadRuntimeConfig }));
vi.mock("../src/backend-health", () => ({
  fetchBackendConfig: api.fetchBackendConfig, fetchBackendHealth: api.fetchBackendHealth,
}));
vi.mock("../src/job-import-api-client", () => api);

afterEach(() => { cleanup(); vi.resetAllMocks(); });

it("keeps focus in the editor during a pending save and after dismissing its failure", async () => {
  const job = {
    id: "job-a", state: "ready", version: 0,
    executionData: { artifactRef: "sha256:a", artifactFilename: "a.gcode" },
    schedulingData: { priority: 0 },
  };
  let failSave!: (error: Error) => void;
  const pendingSave = new Promise<never>((_, reject) => { failSave = reject; });
  api.loadRuntimeConfig.mockResolvedValue({ apiBaseUrl: "http://localhost:8000/api/v1" });
  api.fetchBackendHealth.mockResolvedValue({ status: "ok" });
  api.fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager" });
  api.fetchQueue.mockResolvedValue({ jobs: [job] });
  api.fetchCockpit.mockResolvedValue({ activeJobs: [job], failures: [], recentHistory: [] });
  api.updateJobScheduling.mockReturnValue(pendingSave);

  render(<App />);
  await screen.findByText("a.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "10" } });
  const saveButton = screen.getByRole("button", { name: /save scheduling/i });
  saveButton.focus();
  fireEvent.click(saveButton);
  await waitFor(() => expect(api.updateJobScheduling).toHaveBeenCalled());

  const editor = screen.getByRole("dialog", { name: /scheduling/i });
  expect(editor).toContainElement(document.activeElement);
  expect(document.activeElement).not.toBeDisabled();

  await act(async () => { failSave(new Error("Network error")); await pendingSave.catch(() => {}); });
  const errorDialog = await screen.findByRole("dialog", { name: /(?:error|failed|unable)/i });
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(errorDialog).not.toBeInTheDocument();
  expect(editor).toContainElement(document.activeElement);
  expect(document.activeElement).not.toBeDisabled();
  expect(within(editor).getByLabelText(/^priority$/i)).toHaveValue(10);
});

it("dismisses only the error overlay with Escape and returns focus to scheduling", async () => {
  const job = {
    id: "job-a", state: "ready", version: 0,
    executionData: { artifactRef: "sha256:a", artifactFilename: "a.gcode" },
    schedulingData: { priority: 0 },
  };
  api.loadRuntimeConfig.mockResolvedValue({ apiBaseUrl: "http://localhost:8000/api/v1" });
  api.fetchBackendHealth.mockResolvedValue({ status: "ok" });
  api.fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager" });
  api.fetchQueue.mockResolvedValue({ jobs: [job] });
  api.fetchCockpit.mockResolvedValue({ activeJobs: [job], failures: [], recentHistory: [] });
  api.updateJobScheduling.mockRejectedValue(new Error("Network error"));

  render(<App />);
  await screen.findByText("a.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "10" } });
  const saveButton = screen.getByRole("button", { name: /save scheduling/i });
  saveButton.focus();
  fireEvent.click(saveButton);

  const errorDialog = await screen.findByRole("dialog", { name: /(?:error|failed|unable)/i });
  expect(errorDialog).toContainElement(document.activeElement);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });

  expect(screen.queryByRole("dialog", { name: /(?:error|failed|unable)/i })).not.toBeInTheDocument();
  expect(screen.getByRole("dialog", { name: /scheduling/i })).toBeInTheDocument();
  expect(saveButton).toHaveFocus();
  expect(screen.getByLabelText(/^priority$/i)).toHaveValue(10);
});

it("shows a dismissible actionable error overlay and preserves the draft after a rejected save", async () => {
  const job = {
    id: "job-a", state: "ready", version: 0,
    executionData: { artifactRef: "sha256:a", artifactFilename: "a.gcode" },
    schedulingData: { priority: 0 },
  };
  api.loadRuntimeConfig.mockResolvedValue({ apiBaseUrl: "http://localhost:8000/api/v1" });
  api.fetchBackendHealth.mockResolvedValue({ status: "ok" });
  api.fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager" });
  api.fetchQueue.mockResolvedValue({ jobs: [job] });
  api.fetchCockpit.mockResolvedValue({ activeJobs: [job], failures: [], recentHistory: [] });
  api.updateJobScheduling.mockRejectedValue(new Error("Network error"));

  render(<App />);
  await screen.findByText("a.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "10" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));

  const errorDialog = await screen.findByRole("dialog", { name: /(?:error|failed|unable)/i });
  expect(errorDialog).toHaveTextContent(/retry|try again/i);
  fireEvent.click(within(errorDialog).getByRole("button", { name: /close|dismiss/i }));
  expect(screen.queryByRole("dialog", { name: /(?:error|failed|unable)/i })).not.toBeInTheDocument();
  expect(within(screen.getByRole("dialog", { name: /scheduling/i })).getByLabelText(/^priority$/i)).toHaveValue(10);
});

it("keeps the draft and shows an actionable error when a save is rejected", async () => {
  const job = {
    id: "job-a", state: "ready", version: 0,
    executionData: { artifactRef: "sha256:a", artifactFilename: "a.gcode" },
    schedulingData: { priority: 0 },
  };
  api.loadRuntimeConfig.mockResolvedValue({ apiBaseUrl: "http://localhost:8000/api/v1" });
  api.fetchBackendHealth.mockResolvedValue({ status: "ok" });
  api.fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager" });
  api.fetchQueue.mockResolvedValue({ jobs: [job] });
  api.fetchCockpit.mockResolvedValue({ activeJobs: [job], failures: [], recentHistory: [] });
  api.updateJobScheduling.mockRejectedValue(new Error("Unable to save scheduling. Please retry."));

  render(<App />);
  await screen.findByText("a.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "10" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));

  expect(await screen.findByRole("alert")).toHaveTextContent(/unable to save scheduling.*retry/i);
  const dialog = screen.getByRole("dialog", { name: /scheduling/i });
  expect(within(dialog).getByLabelText(/^priority$/i)).toHaveValue(10);
});

it("does not show a previous job's failed save on another job's edit form", async () => {
  const job = {
    id: "job-a", state: "ready", version: 0,
    executionData: { artifactRef: "sha256:a", artifactFilename: "a.gcode" },
    schedulingData: { priority: 0 },
  };
  const otherJob = {
    ...job, id: "job-b", executionData: { artifactRef: "sha256:b", artifactFilename: "b.gcode" },
  };
  let failSave!: (error: Error) => void;
  const pendingSave = new Promise<never>((_, reject) => { failSave = reject; });
  api.loadRuntimeConfig.mockResolvedValue({ apiBaseUrl: "http://localhost:8000/api/v1" });
  api.fetchBackendHealth.mockResolvedValue({ status: "ok" });
  api.fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager" });
  api.fetchQueue.mockResolvedValue({ jobs: [job, otherJob] });
  api.fetchCockpit.mockResolvedValue({ activeJobs: [job, otherJob], failures: [], recentHistory: [] });
  api.updateJobScheduling.mockReturnValue(pendingSave);

  render(<App />);
  await screen.findByText("a.gcode");
  fireEvent.click(screen.getAllByRole("button", { name: /edit scheduling/i })[0]);
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "10" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));
  fireEvent.click(screen.getByRole("button", { name: /^close$/i }));
  fireEvent.click(screen.getAllByRole("button", { name: /edit scheduling/i })[1]);
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "20" } });
  await act(async () => { failSave(new Error("Job A is stale")); await pendingSave.catch(() => {}); });

  expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  expect(screen.queryByRole("dialog", { name: /(?:error|failed|unable)/i })).not.toBeInTheDocument();
  expect(within(screen.getByRole("dialog", { name: /scheduling/i })).getByLabelText(/^priority$/i)).toHaveValue(20);
});

it("does not show a late failure in a reopened session for the same job", async () => {
  const job = {
    id: "job-a", state: "ready", version: 0,
    executionData: { artifactRef: "sha256:a", artifactFilename: "a.gcode" },
    schedulingData: { priority: 0 },
  };
  let failSave!: (error: Error) => void;
  const pendingSave = new Promise<never>((_, reject) => { failSave = reject; });
  api.loadRuntimeConfig.mockResolvedValue({ apiBaseUrl: "http://localhost:8000/api/v1" });
  api.fetchBackendHealth.mockResolvedValue({ status: "ok" });
  api.fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager" });
  api.fetchQueue.mockResolvedValue({ jobs: [job] });
  api.fetchCockpit.mockResolvedValue({ activeJobs: [job], failures: [], recentHistory: [] });
  api.updateJobScheduling.mockReturnValue(pendingSave);

  render(<App />);
  await screen.findByText("a.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "10" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));
  await waitFor(() => expect(api.updateJobScheduling).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: /^close$/i }));
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "20" } });
  await act(async () => { failSave(new Error("Earlier save failed")); await pendingSave.catch(() => {}); });

  const dialog = screen.getByRole("dialog", { name: /scheduling/i });
  expect(within(dialog).getByLabelText(/^priority$/i)).toHaveValue(20);
  expect(screen.queryByText("Earlier save failed")).not.toBeInTheDocument();
});

it("keeps a reopened same-job draft when an earlier save succeeds", async () => {
  const job = {
    id: "job-a", state: "ready", version: 0,
    executionData: { artifactRef: "sha256:a", artifactFilename: "a.gcode" },
    schedulingData: { priority: 0 },
  };
  let finishSave!: (updatedJob: typeof job) => void;
  const pendingSave = new Promise<typeof job>((resolve) => { finishSave = resolve; });
  api.loadRuntimeConfig.mockResolvedValue({ apiBaseUrl: "http://localhost:8000/api/v1" });
  api.fetchBackendHealth.mockResolvedValue({ status: "ok" });
  api.fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager" });
  api.fetchQueue.mockResolvedValue({ jobs: [job] });
  api.fetchCockpit.mockResolvedValue({ activeJobs: [job], failures: [], recentHistory: [] });
  api.updateJobScheduling.mockReturnValue(pendingSave);

  render(<App />);
  await screen.findByText("a.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "10" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));
  await waitFor(() => expect(api.updateJobScheduling).toHaveBeenCalled());
  fireEvent.click(screen.getByRole("button", { name: /^close$/i }));
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "20" } });
  await act(async () => {
    finishSave({ ...job, version: 1, schedulingData: { priority: 10 } });
    await pendingSave;
  });

  const dialog = screen.getByRole("dialog", { name: /scheduling/i });
  expect(within(dialog).getByLabelText(/^priority$/i)).toHaveValue(20);
});
