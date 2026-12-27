import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "../src/app";


const apiBaseUrl = "http://localhost:8000/api/v1";
const job = {
  id: "job-calibration-cube",
  state: "ready",
  version: 0,
  executionData: {
    artifactRef: "sha256:calibration-cube",
    artifactFilename: "calibration-cube.gcode",
  },
  schedulingData: { priority: 0 },
};

const { fetchBackendConfig, fetchBackendHealth, fetchQueue, loadRuntimeConfig, updateJobScheduling } = vi.hoisted(() => ({
  fetchBackendConfig: vi.fn(),
  fetchBackendHealth: vi.fn(),
  fetchQueue: vi.fn(),
  loadRuntimeConfig: vi.fn(),
  updateJobScheduling: vi.fn(),
}));


vi.mock("../src/runtime-config", () => ({
  loadRuntimeConfig,
}));

vi.mock("../src/backend-health", () => ({
  fetchBackendConfig,
  fetchBackendHealth,
}));

vi.mock("../src/job-import-api-client", () => ({
  importGcode: vi.fn(),
  createJob: vi.fn(),
  fetchQueue,
  updateJobScheduling,
}));


afterEach(() => {
  cleanup();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("opens scheduling editing in a named modal dialog", async () => {
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });

  render(<App />);
  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));

  expect(screen.getByRole("dialog", { name: /scheduling/i })).toHaveAttribute("aria-modal", "true");
});

it("dismisses scheduling with Escape and returns focus to its edit button", async () => {
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });

  render(<App />);
  await screen.findByText("calibration-cube.gcode");
  const editButton = screen.getByRole("button", { name: /edit scheduling/i });
  editButton.focus();
  fireEvent.click(editButton);
  const dialog = screen.getByRole("dialog", { name: /scheduling/i });
  expect(dialog).toContainElement(document.activeElement);
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });

  expect(screen.queryByRole("dialog", { name: /scheduling/i })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: /edit scheduling/i })).toHaveFocus();
  expect(updateJobScheduling).not.toHaveBeenCalled();
});

it("keeps keyboard focus inside the scheduling dialog at both tab boundaries", async () => {
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });

  render(<App />);
  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  const dialog = screen.getByRole("dialog", { name: /scheduling/i });
  const closeButton = within(dialog).getByRole("button", { name: /^close$/i });
  const saveButton = within(dialog).getByRole("button", { name: /save scheduling/i });

  closeButton.focus();
  fireEvent.keyDown(closeButton, { key: "Tab", shiftKey: true });
  expect(saveButton).toHaveFocus();
  fireEvent.keyDown(saveButton, { key: "Tab" });
  expect(closeButton).toHaveFocus();
});

it("keeps the scheduling editor and draft open while the update is pending", async () => {
  let finishSave!: (updatedJob: typeof job) => void;
  const pendingSave = new Promise<typeof job>((resolve) => { finishSave = resolve; });
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });
  updateJobScheduling.mockReturnValue(pendingSave);

  render(<App />);
  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "10" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));
  await waitFor(() => expect(updateJobScheduling).toHaveBeenCalled());

  expect(screen.getByRole("dialog", { name: /scheduling/i })).toBeInTheDocument();
  expect(screen.getByLabelText(/^priority$/i)).toHaveValue(10);

  await act(async () => {
    finishSave({ ...job, version: 1, schedulingData: { priority: 10 } });
    await pendingSave;
  });
});

it("prevents changes and repeated submission while a scheduling save is pending", async () => {
  let finishSave!: (updatedJob: typeof job) => void;
  const pendingSave = new Promise<typeof job>((resolve) => { finishSave = resolve; });
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });
  updateJobScheduling.mockReturnValue(pendingSave);

  render(<App />);
  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "10" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));
  await waitFor(() => expect(updateJobScheduling).toHaveBeenCalledTimes(1));

  expect(screen.getByLabelText(/^priority$/i)).toBeDisabled();
  expect(screen.getByRole("button", { name: /save scheduling/i })).toBeDisabled();

  await act(async () => {
    finishSave({ ...job, version: 1, schedulingData: { priority: 10 } });
    await pendingSave;
  });
});

it("keeps malformed tags and explains how to fix them without saving", async () => {
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });

  render(<App />);
  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/tags/i), { target: { value: '"urgent' } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));

  const dialog = screen.getByRole("dialog", { name: /scheduling/i });
  expect(screen.getByLabelText(/tags/i)).toHaveValue('"urgent');
  expect(updateJobScheduling).not.toHaveBeenCalled();
  expect(await within(dialog).findByRole("alert")).toHaveTextContent(/clos(?:e|ing).*quot/i);
});

it("associates actionable printer assignment validation with the printer field", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ["printer-mk4"] }));
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });

  render(<App />);
  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/assignment mode/i), { target: { value: "preferred" } });
  await screen.findByRole("option", { name: "printer-mk4" });
  const printer = screen.getByLabelText(/printer id/i);
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));

  expect(printer).toHaveAttribute("aria-invalid", "true");
  expect(printer).toHaveAccessibleDescription(/select a registered printer/i);
  expect(screen.getByRole("dialog", { name: /scheduling/i })).toBeInTheDocument();
  expect(updateJobScheduling).not.toHaveBeenCalled();
});

it("recovers printer choices after a transient printer loading failure", async () => {
  vi.stubGlobal("fetch", vi.fn()
    .mockResolvedValueOnce({ ok: false, status: 503, headers: { get: () => "application/json" }, json: async () => ({}) })
    .mockResolvedValue({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ["printer-mk4"] }));
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });

  render(<App />);
  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/assignment mode/i), { target: { value: "preferred" } });

  expect(await screen.findByRole("option", { name: "printer-mk4" }, { timeout: 3000 })).toBeInTheDocument();
});

it("shows a dismissible blocked-outcome overlay when no printer can be assigned", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => [] }));
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });

  render(<App />);
  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "10" } });
  fireEvent.change(screen.getByLabelText(/assignment mode/i), { target: { value: "preferred" } });

  const notice = await screen.findByRole("dialog", { name: /(?:no|unavailable).*printer|printer.*(?:unavailable|available)/i });
  expect(notice).toHaveTextContent(/set up a printer/i);
  fireEvent.click(within(notice).getByRole("button", { name: /close|dismiss/i }));
  expect(screen.getByLabelText(/^priority$/i)).toHaveValue(10);
});

it("shows a dismissible actionable overlay when loading printers fails", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, status: 503, headers: { get: () => "application/json" }, json: async () => ({}) }));
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });

  render(<App />);
  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "10" } });
  fireEvent.change(screen.getByLabelText(/assignment mode/i), { target: { value: "preferred" } });

  const errorDialog = await screen.findByRole("dialog", { name: /(?:printer.*(?:error|failed|unable)|(?:error|failed|unable).*printer)/i }, { timeout: 10000 });
  expect(errorDialog).toHaveTextContent(/refresh|retry|try again/i);
  fireEvent.click(within(errorDialog).getByRole("button", { name: /close|dismiss/i }));
  expect(screen.queryByRole("dialog", { name: /(?:printer.*(?:error|failed|unable)|(?:error|failed|unable).*printer)/i })).not.toBeInTheDocument();
  expect(screen.getByLabelText(/^priority$/i)).toHaveValue(10);
  expect(screen.getByLabelText(/assignment mode/i)).toHaveValue("preferred");
}, 15000);

it("retries failed printer loading without losing the scheduling draft", async () => {
  const printerRequest = vi.fn().mockResolvedValue({ ok: false, status: 503, headers: { get: () => "application/json" }, json: async () => ({}) });
  vi.stubGlobal("fetch", printerRequest);
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });

  render(<App />);
  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "10" } });
  fireEvent.change(screen.getByLabelText(/assignment mode/i), { target: { value: "preferred" } });
  const errorDialog = await screen.findByRole("dialog", { name: /printer.*(?:error|failed|unable)/i }, { timeout: 10000 });

  printerRequest.mockResolvedValue({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ["printer-mk4"] });
  fireEvent.click(within(errorDialog).getByRole("button", { name: /retry|try again/i }));
  expect(await screen.findByRole("option", { name: "printer-mk4" })).toBeInTheDocument();
  expect(screen.getByLabelText(/^priority$/i)).toHaveValue(10);
  expect(screen.getByLabelText(/assignment mode/i)).toHaveValue("preferred");
}, 15000);

it("focuses the printer error overlay when opening an existing assignment after printer loading fails", async () => {
  const printerRequest = vi.fn().mockResolvedValue({ ok: false, status: 503, headers: { get: () => "application/json" }, json: async () => ({}) });
  vi.stubGlobal("fetch", printerRequest);
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [{
    ...job, schedulingData: { priority: 0, printerAssignment: { mode: "preferred", printerId: "printer-mk4" } },
  }] });

  render(<App />);
  await screen.findByText("calibration-cube.gcode");
  await waitFor(() => expect(printerRequest).toHaveBeenCalledTimes(4), { timeout: 10000 });
  expect(printerRequest).toHaveBeenCalledWith(`${apiBaseUrl}/printers`, expect.objectContaining({ method: "GET" }));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  const editButton = screen.getByRole("button", { name: /edit scheduling/i });
  editButton.focus();
  fireEvent.click(editButton);

  const errorDialog = await screen.findByRole("dialog", { name: /(?:printer.*(?:error|failed|unable)|(?:error|failed|unable).*printer)/i });
  expect(errorDialog).toContainElement(document.activeElement);
  fireEvent.click(within(errorDialog).getByRole("button", { name: /close|dismiss/i }));
  const editor = screen.getByRole("dialog", { name: /edit scheduling/i });
  expect(editor).toContainElement(document.activeElement);
  expect(document.activeElement).not.toBeDisabled();
  expect([
    within(editor).getByLabelText(/assignment mode/i),
    within(editor).getByLabelText(/printer id/i),
  ]).toContain(document.activeElement);
  fireEvent.click(within(editor).getByRole("button", { name: /^close$/i }));
  expect(editButton).toHaveFocus();
}, 15000);


it("closes the scheduling editor after a successful priority update and retains the saved value", async () => {
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });
  updateJobScheduling.mockResolvedValue({
    ...job,
    version: 1,
    schedulingData: { priority: 10 },
  });

  render(<App />);

  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "10" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));

  await waitFor(() => expect(updateJobScheduling).toHaveBeenCalledWith(apiBaseUrl, job.id, {
    priority: 10,
    expectedVersion: 0,
  }));
  await waitFor(() => expect(screen.queryByLabelText(/^priority$/i)).not.toBeInTheDocument());
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  expect(await screen.findByDisplayValue("10")).toBeInTheDocument();
});

it("uses the saved job version when editing the same job again", async () => {
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });
  updateJobScheduling
    .mockResolvedValueOnce({ ...job, version: 1, schedulingData: { priority: 10 } })
    .mockResolvedValueOnce({ ...job, version: 2, schedulingData: { priority: 20 } });

  render(<App />);
  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "10" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: /scheduling/i })).not.toBeInTheDocument());

  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  expect(screen.getByLabelText(/^priority$/i)).toHaveValue(10);
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "20" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));
  await waitFor(() => expect(updateJobScheduling).toHaveBeenLastCalledWith(apiBaseUrl, job.id, {
    priority: 20, expectedVersion: 1,
  }));
});

it("edits a queued job due date with its current version", async () => {
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });
  updateJobScheduling.mockResolvedValue({
    ...job,
    version: 1,
    schedulingData: { priority: 0, dueDate: "2026-11-07" },
  });

  render(<App />);

  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/due date/i), { target: { value: "2026-11-07" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));

  await waitFor(() => expect(updateJobScheduling).toHaveBeenCalledWith(apiBaseUrl, job.id, {
    dueDate: "2026-11-07",
    expectedVersion: 0,
  }));
  fireEvent.click(await screen.findByRole("button", { name: /edit scheduling/i }));
  expect(await screen.findByDisplayValue("2026-11-07")).toBeInTheDocument();
});

it("shows saved notes and tags in the queue after the scheduling editor closes", async () => {
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });
  updateJobScheduling.mockResolvedValue({
    ...job, version: 1,
    schedulingData: { priority: 0, notes: "Deliver before Friday", tags: ["urgent", "customer-order"] },
  });

  render(<App />);
  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/notes/i), { target: { value: "Deliver before Friday" } });
  fireEvent.change(screen.getByLabelText(/tags/i), { target: { value: "urgent, customer-order" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));

  await waitFor(() => expect(screen.queryByRole("dialog", { name: /edit scheduling/i })).not.toBeInTheDocument());
  const queue = screen.getByRole("region", { name: /active queue/i });
  expect(queue).toHaveTextContent("Deliver before Friday");
  expect(queue).toHaveTextContent("urgent");
  expect(queue).toHaveTextContent("customer-order");
  fireEvent.click(within(queue).getByRole("button", { name: /edit scheduling/i }));
  expect(screen.getByLabelText(/notes/i)).toHaveValue("Deliver before Friday");
  expect(screen.getByLabelText(/tags/i)).toHaveValue("urgent, customer-order");
});

it("edits queued job notes with its current version", async () => {
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });
  updateJobScheduling.mockResolvedValue({
    ...job,
    version: 1,
    schedulingData: { priority: 0, notes: "Deliver before the trade show." },
  });

  render(<App />);

  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/notes/i), { target: { value: "Deliver before the trade show." } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));

  await waitFor(() => expect(updateJobScheduling).toHaveBeenCalledWith(apiBaseUrl, job.id, expect.objectContaining({
    notes: "Deliver before the trade show.",
    expectedVersion: 0,
  })));
  fireEvent.click(await screen.findByRole("button", { name: /edit scheduling/i }));
  expect(await screen.findByDisplayValue("Deliver before the trade show.")).toBeInTheDocument();
});

it("edits queued job tags with its current version", async () => {
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });
  updateJobScheduling.mockResolvedValue({
    ...job,
    version: 1,
    schedulingData: { priority: 0, tags: ["customer-order", "urgent"] },
  });

  render(<App />);

  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/tags/i), { target: { value: "customer-order, urgent" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));

  await waitFor(() => expect(updateJobScheduling).toHaveBeenCalledWith(apiBaseUrl, job.id, expect.objectContaining({
    tags: ["customer-order", "urgent"],
    expectedVersion: 0,
  })));
  fireEvent.click(await screen.findByRole("button", { name: /edit scheduling/i }));
  expect(await screen.findByDisplayValue(/customer-order.*urgent/i)).toBeInTheDocument();
});

it("preserves a comma-containing tag when editing priority", async () => {
  const taggedJob = { ...job, schedulingData: { priority: 0, tags: ["customer, urgent"] } };
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [taggedJob] });
  updateJobScheduling.mockResolvedValue({
    ...taggedJob, version: 1, schedulingData: { ...taggedJob.schedulingData, priority: 10 },
  });

  render(<App />);
  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/^priority$/i), { target: { value: "10" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));

  await waitFor(() => expect(updateJobScheduling).toHaveBeenCalledWith(apiBaseUrl, job.id, {
    priority: 10,
    expectedVersion: 0,
  }));
  fireEvent.click(await screen.findByRole("button", { name: /edit scheduling/i }));
  expect(await screen.findByDisplayValue('"customer, urgent"')).toBeInTheDocument();
});

it("preserves a comma-containing tag when adding another tag", async () => {
  const taggedJob = { ...job, schedulingData: { priority: 0, tags: ["customer, west"] } };
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [taggedJob] });
  updateJobScheduling.mockResolvedValue({
    ...taggedJob, version: 1,
    schedulingData: { priority: 0, tags: ["customer, west", "urgent"] },
  });

  render(<App />);
  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/tags/i), {
    target: { value: '"customer, west", urgent' },
  });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));

  await waitFor(() => expect(updateJobScheduling).toHaveBeenCalledWith(apiBaseUrl, job.id, {
    tags: ["customer, west", "urgent"],
    expectedVersion: 0,
  }));
});

it("edits a queued job preferred printer assignment with its current version", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ["printer-mk4"] }));
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });
  updateJobScheduling.mockResolvedValue({
    ...job,
    version: 1,
    schedulingData: { priority: 0, printerAssignment: { mode: "preferred", printerId: "printer-mk4" } },
  });

  render(<App />);

  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/assignment mode/i), { target: { value: "preferred" } });
  await screen.findByRole("option", { name: "printer-mk4" });
  fireEvent.change(screen.getByLabelText(/printer id/i), { target: { value: "printer-mk4" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));

  await waitFor(() => expect(updateJobScheduling).toHaveBeenCalledWith(apiBaseUrl, job.id, expect.objectContaining({
    printerAssignment: { mode: "preferred", printerId: "printer-mk4" },
    expectedVersion: 0,
  })));
  fireEvent.click(await screen.findByRole("button", { name: /edit scheduling/i }));
  expect(await screen.findByDisplayValue("printer-mk4")).toBeInTheDocument();
});

it("edits a queued job required printer assignment with its current version", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ["printer-mk4"] }));
  loadRuntimeConfig.mockResolvedValue({ apiBaseUrl });
  fetchBackendHealth.mockResolvedValue({ status: "ok" });
  fetchBackendConfig.mockResolvedValue({ appName: "print-job-manager", apiBasePath: "/api/v1" });
  fetchQueue.mockResolvedValue({ jobs: [job] });
  updateJobScheduling.mockResolvedValue({
    ...job,
    version: 1,
    schedulingData: { priority: 0, printerAssignment: { mode: "required", printerId: "printer-mk4" } },
  });

  render(<App />);

  await screen.findByText("calibration-cube.gcode");
  fireEvent.click(screen.getByRole("button", { name: /edit scheduling/i }));
  fireEvent.change(screen.getByLabelText(/assignment mode/i), { target: { value: "required" } });
  await screen.findByRole("option", { name: "printer-mk4" });
  fireEvent.change(screen.getByLabelText(/printer id/i), { target: { value: "printer-mk4" } });
  fireEvent.click(screen.getByRole("button", { name: /save scheduling/i }));

  await waitFor(() => expect(updateJobScheduling).toHaveBeenCalledWith(apiBaseUrl, job.id, expect.objectContaining({
    printerAssignment: { mode: "required", printerId: "printer-mk4" },
    expectedVersion: 0,
  })));
  fireEvent.click(await screen.findByRole("button", { name: /edit scheduling/i }));
  expect(await screen.findByDisplayValue("printer-mk4")).toBeInTheDocument();
});
