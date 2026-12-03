import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

import { App } from "../src/app";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("keeps creation failure and entered values available after dismissal during a pending request", async () => {
  const base = "http://localhost:8000/api/v1";
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json" },
  });
  let finishCreate!: (response: Response) => void;
  const pendingCreate = new Promise<Response>((resolve) => { finishCreate = resolve; });
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/runtime-config.json") return json({ apiBaseUrl: base });
    if (url === `${base}/health`) return json({ status: "ok" });
    if (url === `${base}/config`) return json({ appName: "print-job-manager" });
    if (url === `${base}/queue`) return json({ jobs: [] });
    if (url.startsWith(`${base}/cockpit`)) return json({ activeJobs: [], failures: [], recentHistory: [] });
    if (url === `${base}/import` && init?.method === "POST") {
      return json({ artifact: { id: "cube", filename: "cube.gcode" }, missingPlanningValues: ["material"], diagnostics: [] }, 201);
    }
    if (url === `${base}/import/cube/jobs` && init?.method === "POST") return pendingCreate;
    throw new Error(`Unexpected fetch: ${url}`);
  });
  vi.stubGlobal("fetch", fetchMock);

  render(<App />);
  fireEvent.change(await screen.findByLabelText(/g-code file/i), {
    target: { files: [new File(["G28"], "cube.gcode")] },
  });
  fireEvent.change(await screen.findByLabelText(/^material$/i), { target: { value: "PLA" } });
  fireEvent.click(screen.getByRole("button", { name: /create job/i }));
  await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url) === `${base}/import/cube/jobs`)).toBe(true));
  fireEvent.keyDown(document, { key: "Escape" });
  await act(async () => { finishCreate(json({ detail: "Unable to create job" }, 500)); await pendingCreate; });

  expect(await screen.findByText(/unable to create job/i)).toBeVisible();
  expect(screen.getByLabelText(/^material$/i)).toHaveValue("PLA");
  expect(screen.getByRole("button", { name: /create job/i })).toBeEnabled();
});

it("allows the same file to be imported again after creating a job", async () => {
  const base = "http://localhost:8000/api/v1";
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json" },
  });
  let imports = 0;
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/runtime-config.json") return json({ apiBaseUrl: base });
    if (url === `${base}/health`) return json({ status: "ok" });
    if (url === `${base}/config`) return json({ appName: "print-job-manager" });
    if (url === `${base}/queue`) return json({ jobs: [] });
    if (url.startsWith(`${base}/cockpit`)) return json({ activeJobs: [], failures: [], recentHistory: [] });
    if (url === `${base}/import` && init?.method === "POST") {
      imports++;
      return json({ artifact: { id: "cube", filename: "cube.gcode" }, missingPlanningValues: [], diagnostics: [] }, 201);
    }
    if (url === `${base}/import/cube/jobs` && init?.method === "POST") {
      return json({ id: "job-1", state: "ready", version: 0, executionData: { artifactRef: "cube" }, schedulingData: { priority: 0 } }, 201);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }));

  render(<App />);
  const input = await screen.findByLabelText<HTMLInputElement>(/g-code file/i);
  const file = new File(["G28"], "cube.gcode");
  // jsdom cannot populate the native file input value from a synthetic file selection.
  let value = "C:\\fakepath\\cube.gcode";
  Object.defineProperty(input, "value", { configurable: true, get: () => value, set: (next: string) => { value = next; } });
  fireEvent.change(input, { target: { files: [file] } });
  fireEvent.click(await screen.findByRole("button", { name: /create job/i }));
  await screen.findByRole("status", { name: /job created/i });
  fireEvent.click(within(screen.getByRole("dialog", { name: /job created/i })).getByRole("button", { name: /close|dismiss/i }));

  const readyInput = screen.getByLabelText<HTMLInputElement>(/g-code file/i);
  expect(readyInput.value).toBe("");
  fireEvent.change(readyInput, { target: { files: [file] } });
  await waitFor(() => expect(imports).toBe(2));
  expect(await screen.findByRole("button", { name: /create job/i })).toBeVisible();
});

it("presents import details in a dismissible dialog", async () => {
  const base = "http://localhost:8000/api/v1";
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json" },
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/runtime-config.json") return json({ apiBaseUrl: base });
    if (url === `${base}/health`) return json({ status: "ok" });
    if (url === `${base}/config`) return json({ appName: "print-job-manager" });
    if (url === `${base}/queue`) return json({ jobs: [] });
    if (url.startsWith(`${base}/cockpit`)) return json({ activeJobs: [], failures: [], recentHistory: [] });
    if (url === `${base}/import` && init?.method === "POST") {
      return json({ artifact: { id: "cube", filename: "cube.gcode" }, missingPlanningValues: ["material"], diagnostics: [] }, 201);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }));

  render(<App />);
  fireEvent.change(await screen.findByLabelText(/g-code file/i), {
    target: { files: [new File(["G28"], "cube.gcode")] },
  });
  const dialog = await screen.findByRole("dialog", { name: /import/i });
  expect(dialog).toContainElement(screen.getByLabelText(/^material$/i));
  fireEvent.keyDown(document, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: /import/i })).not.toBeInTheDocument());
  expect(screen.getByLabelText(/g-code file/i)).toBeEnabled();
});

it("closes the import details after a job is successfully created", async () => {
  const base = "http://localhost:8000/api/v1";
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {
    status, headers: { "Content-Type": "application/json" },
  });
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === "/runtime-config.json") return json({ apiBaseUrl: base });
    if (url === `${base}/health`) return json({ status: "ok" });
    if (url === `${base}/config`) return json({ appName: "print-job-manager" });
    if (url === `${base}/queue`) return json({ jobs: [] });
    if (url.startsWith(`${base}/cockpit`)) return json({ activeJobs: [], failures: [], recentHistory: [] });
    if (url === `${base}/import` && init?.method === "POST") {
      return json({ artifact: { id: "cube", filename: "cube.gcode" }, missingPlanningValues: ["material"], diagnostics: [] }, 201);
    }
    if (url === `${base}/import/cube/jobs` && init?.method === "POST") {
      return json({ id: "job-1", state: "ready", version: 0, executionData: { artifactRef: "cube" }, schedulingData: { priority: 0 } }, 201);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  }));

  render(<App />);
  fireEvent.change(await screen.findByLabelText(/g-code file/i), {
    target: { files: [new File(["G28"], "cube.gcode")] },
  });
  fireEvent.change(await screen.findByLabelText(/^material$/i), { target: { value: "PLA" } });
  fireEvent.click(screen.getByRole("button", { name: /create job/i }));

  expect(await screen.findByRole("status", { name: /job created/i })).toBeVisible();
  expect(screen.queryByRole("button", { name: /create job/i })).not.toBeInTheDocument();
  expect(screen.getByText(/awaiting file/i)).toBeVisible();
  const feedback = screen.getByRole("dialog", { name: /job created/i });
  fireEvent.click(within(feedback).getByRole("button", { name: /close|dismiss/i }));
  expect(screen.queryByRole("status", { name: /job created/i })).not.toBeInTheDocument();
});
