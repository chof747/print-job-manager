import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Fragment, useContext, useEffect, useRef, useState } from "react";
import { useForm } from "react-hook-form";

import { fetchBackendConfig, fetchBackendHealth } from "./backend-health";
import type { Job } from "./job-import-api-client";
import { fetchJob } from "./job-import-api-client";
import { loadRuntimeConfig } from "./runtime-config";
import { BootstrapStateCacheContext, RuntimeConfigContext } from "./runtime-config-gate";
import { Badge, Button, Card, FormField, inputStyle, ReasonList, StatusPill, Stepper } from "./ui";
import { useJobImport } from "./use-job-import";
import { QueueFilters } from "./queue-filters";
import { OperatorSetup, SetupDialog } from "./operator-setup";
import { useJobEligibility } from "./use-job-eligibility";
import type { EligibilityResponse } from "./generated/scheduling/models/EligibilityResponse";
import { CockpitPrinterState } from "./cockpit-printer-state";
import { useCockpitPrinters, useSchedulerDecisions } from "./use-cockpit-printers";

const importInputClass = "rounded-xl border border-slate-300 bg-white px-3 py-2 text-slate-900 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400";

function formatEstimatedDuration(seconds: number) {
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const remainingSeconds = seconds % 60;

  return hours ? `${hours}h ${minutes}m ${remainingSeconds}s` : `${minutes}m ${remainingSeconds}s`;
}

function formatTags(tags: string[]) {
  return tags.map((tag) =>
    !tag || /[",\r\n]/.test(tag) || tag !== tag.trim()
      ? `"${tag.replace(/"/g, '""')}"`
      : tag,
  ).join(", ");
}

function parseTags(input: string): string[] {
  const tags: string[] = [];
  let index = 0;
  while (index < input.length) {
    while (index < input.length && /\s/.test(input[index])) index++;
    let tag = "";
    if (input[index] === '"') {
      index++;
      let closed = false;
      while (index < input.length) {
        if (input[index] === '"') {
          if (input[index + 1] === '"') {
            tag += '"';
            index += 2;
          } else {
            index++;
            closed = true;
            break;
          }
        } else {
          tag += input[index++];
        }
      }
      while (index < input.length && /\s/.test(input[index])) index++;
      if (!closed) throw new Error("Add a closing quote to the tag.");
      if (index < input.length && input[index] !== ",") throw new Error("Separate quoted tags with commas.");
      tags.push(tag);
    } else {
      while (index < input.length && input[index] !== ",") {
        if (input[index] === '"') throw new Error("Place quotes around the entire tag and close the quote.");
        tag += input[index++];
      }
      if (tag.trim()) tags.push(tag.trim());
    }
    if (input[index] === ",") index++;
  }
  return tags;
}

type SchedulingFormValues = {
  priority: string;
  dueDate: string;
  notes: string;
  tags: string;
  assignmentMode: "" | "preferred" | "required";
  printerId: string;
};

type ImportFormValues = {
  planningValues: Record<string, string>;
  requireEnclosure: boolean;
  requireHardenedNozzle: boolean;
  materialColor: string;
  materialAmount: string;
  requiredVolume: { x: string; y: string; z: string };
};

function formatExtractedValue(key: string, value: unknown) {
  if (key === "estimatedDuration" && typeof value === "number") return formatEstimatedDuration(value);
  if (key === "dimensions" && value && typeof value === "object" && "x" in value && "y" in value && "z" in value) {
    return `${value.x} × ${value.y} × ${value.z} mm`;
  }
  return String(value);
}


export function App() {
  const [queryClient] = useState(() => new QueryClient());
  return <QueryClientProvider client={queryClient}><AppContent /></QueryClientProvider>;
}

function jobFilename(executionData: unknown, artifact: { id: string; filename: string } | null) {
  if (executionData && typeof executionData === "object") {
    if ("artifactFilename" in executionData && typeof executionData.artifactFilename === "string") {
      return executionData.artifactFilename;
    }
    if (artifact && "artifactRef" in executionData && executionData.artifactRef === artifact.id) {
      return artifact.filename;
    }
  }
  return "Legacy G-code job";
}

function AppContent() {
  const runtimeConfig = useContext(RuntimeConfigContext);
  const bootstrapStateCache = useContext(BootstrapStateCacheContext);
  const hasBootstrappedSuccessfully = useRef(false);
  const [status, setStatus] = useState<string | null>(bootstrapStateCache?.value?.status ?? null);
  const [appName, setAppName] = useState<string | null>(bootstrapStateCache?.value?.appName ?? null);
  const [apiBaseUrl, setApiBaseUrl] = useState<string | null>(bootstrapStateCache?.value?.apiBaseUrl ?? null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [requirementErrors, setRequirementErrors] = useState<string[]>([]);
  const [invalidVolumeAxes, setInvalidVolumeAxes] = useState<string[]>([]);
  const importForm = useForm<ImportFormValues>({
    defaultValues: { planningValues: {}, requireEnclosure: false, requireHardenedNozzle: false, materialColor: "", materialAmount: "", requiredVolume: { x: "", y: "", z: "" } },
  });
  const planningValues = importForm.watch("planningValues");
  const [editingJob, setEditingJob] = useState<Job | null>(null);
  const [detailJob, setDetailJob] = useState<Job | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [eligibilityPrinterId, setEligibilityPrinterId] = useState("");
  const [eligibility, setEligibility] = useState<({ printerId: string } & EligibilityResponse) | null>(null);
  const [eligibilityError, setEligibilityError] = useState<string | null>(null);
  const eligibilityRequest = useRef(0);
  const eligibilityMutation = useJobEligibility();
  const printers = useCockpitPrinters(apiBaseUrl);
  const decisions = useSchedulerDecisions(apiBaseUrl, printers.data);
  const [detailSelection, setDetailSelection] = useState<{ jobId: string; section: string } | null>(null);
  const detailRequest = useRef(0);
  const [materialFilter, setMaterialFilter] = useState("");
  const [importDetailsOpen, setImportDetailsOpen] = useState(false);
  const [successDismissed, setSuccessDismissed] = useState(false);
  const [createErrorDismissed, setCreateErrorDismissed] = useState(false);
  const [refreshWarningDismissed, setRefreshWarningDismissed] = useState(false);
  const importFileInput = useRef<HTMLInputElement>(null);
  const editingSession = useRef(0);
  const schedulingEditButton = useRef<HTMLButtonElement | null>(null);
  const pendingSchedulingSession = useRef<number | null>(null);
  const [pendingSession, setPendingSession] = useState<number | null>(null);
  const schedulingSaveButton = useRef<HTMLButtonElement>(null);
  const restoreSchedulingSaveFocus = useRef(false);
  const [schedulingError, setSchedulingError] = useState<string | null>(null);
  const [priorityError, setPriorityError] = useState<string | null>(null);
  const [schedulingSaveError, setSchedulingSaveError] = useState<string | null>(null);
  const [runNextError, setRunNextError] = useState<string | null>(null);
  const [runNextPending, setRunNextPending] = useState(false);
  const [tagsError, setTagsError] = useState<string | null>(null);
  const [printerLoadErrorDismissed, setPrinterLoadErrorDismissed] = useState(false);
  const [noPrintersDismissed, setNoPrintersDismissed] = useState(false);
  const { register, reset, getValues, watch } = useForm<SchedulingFormValues>({
    defaultValues: { priority: "", dueDate: "", notes: "", tags: "", assignmentMode: "", printerId: "" },
  });
  const assignmentMode = watch("assignmentMode");
  const { artifact, extractedMetadata, provenance, diagnostics, missingPlanningValues, jobs, cockpit, cockpitError, createError, refreshWarning, isCreated, isImporting, isCreating, importFile, create, updateScheduling, runNext } = useJobImport(apiBaseUrl, materialFilter);

  useEffect(() => {
    if (refreshWarning) {
      setRefreshWarningDismissed(false);
      if (isCreated) setSuccessDismissed(false);
    }
  }, [refreshWarning, isCreated]);

  useEffect(() => {
    if (!schedulingSaveError && restoreSchedulingSaveFocus.current) {
      restoreSchedulingSaveFocus.current = false;
      schedulingSaveButton.current?.focus();
    }
  }, [schedulingSaveError]);

  useEffect(() => {
    let isActive = true;

    void Promise.resolve(runtimeConfig ?? loadRuntimeConfig())
      .then(async (config) => {
        const [health, backendConfig] = await Promise.all([
          fetchBackendHealth(config.apiBaseUrl),
          fetchBackendConfig(config.apiBaseUrl),
        ]);

        return {
          health,
          backendConfig,
          apiBaseUrl: config.apiBaseUrl,
        };
      })
      .then(({ health, backendConfig, apiBaseUrl }) => {
        if (!isActive) {
          return;
        }

        hasBootstrappedSuccessfully.current = true;
        setErrorMessage(null);

        const nextStatus = health && typeof health === "object" && "status" in health ? String(health.status) : "unknown";
        const nextAppName =
          backendConfig && typeof backendConfig === "object" && "appName" in backendConfig
            ? String(backendConfig.appName)
            : "unknown";
        if (bootstrapStateCache) {
          bootstrapStateCache.value = {
            status: nextStatus,
            appName: nextAppName,
            apiBaseUrl,
          };
        }

        setStatus(nextStatus);
        setAppName(nextAppName);
        setApiBaseUrl(apiBaseUrl);
      })
      .catch((error: unknown) => {
        if (isActive && bootstrapStateCache?.value) {
          hasBootstrappedSuccessfully.current = true;
          setErrorMessage(null);
          setStatus(bootstrapStateCache.value.status);
          setAppName(bootstrapStateCache.value.appName);
          setApiBaseUrl(bootstrapStateCache.value.apiBaseUrl);
          return;
        }

        if (isActive && !hasBootstrappedSuccessfully.current) {
          setErrorMessage(error instanceof Error ? error.message : "Failed to bootstrap app");
        }
      });

    return () => {
      isActive = false;
    };
  }, [bootstrapStateCache, runtimeConfig]);

  if (errorMessage) {
    return <>{errorMessage}</>;
  }

  if (status === null || appName === null || apiBaseUrl === null) {
    return null;
  }

  async function handleImportGcode(file: File | undefined) {
    if (!file) {
      return;
    }

    try {
      await importFile(file);
      setImportDetailsOpen(true);
      setImportError(null);
      setRequirementErrors([]);
      setInvalidVolumeAxes([]);
      importForm.reset({
        planningValues: Object.fromEntries(Object.keys(importForm.getValues("planningValues")).map((key) => [key, ""])),
        requireEnclosure: false, requireHardenedNozzle: false, materialColor: "", materialAmount: "",
        requiredVolume: { x: "", y: "", z: "" },
      });
    } catch (error: unknown) {
      setImportError(error instanceof Error ? error.message : "Unable to import G-code");
    }
  }

  async function handleCreateJob() {
    const { planningValues, requireEnclosure, requireHardenedNozzle, materialColor, materialAmount, requiredVolume } = importForm.getValues();
    if (!artifact || missingPlanningValues.some((value) => !planningValues[value]?.trim())) {
      return;
    }
    const nozzle = planningValues.nozzleDiameter;
    const errors: string[] = [];
    if (nozzle && (!Number.isFinite(Number(nozzle)) || Number(nozzle) <= 0)) errors.push("Enter a positive finite nozzle diameter.");
    const hasMaterialRequirement = Boolean(materialColor.trim() || materialAmount.trim());
    if (materialAmount.trim() && (!Number.isFinite(Number(materialAmount)) || Number(materialAmount) <= 0)) errors.push("Enter a positive finite material amount.");
    const volumeValues = [requiredVolume.x, requiredVolume.y, requiredVolume.z];
    const hasVolumeRequirement = volumeValues.some((value) => value.trim());
    setInvalidVolumeAxes(hasVolumeRequirement ? (["x", "y", "z"] as const).filter((axis) => !requiredVolume[axis].trim() || !Number.isFinite(Number(requiredVolume[axis])) || Number(requiredVolume[axis]) <= 0) : []);
    if (hasVolumeRequirement && volumeValues.some((value) => !value.trim() || !Number.isFinite(Number(value)) || Number(value) <= 0)) errors.push("Enter positive finite values for all three build volume dimensions (X, Y, and Z).");
    setRequirementErrors(errors);
    if (errors.length) return;
    const requirements = {
      ...(requireEnclosure ? { enclosure: true } : {}),
      ...(requireHardenedNozzle ? { hardenedNozzle: true } : {}),
      ...(hasMaterialRequirement ? { material: { ...(materialColor.trim() ? { color: materialColor.trim() } : {}), ...(materialAmount.trim() ? { amountGrams: Number(materialAmount) } : {}) } } : {}),
      ...(hasVolumeRequirement ? { buildVolume: { x: Number(requiredVolume.x), y: Number(requiredVolume.y), z: Number(requiredVolume.z) } } : {}),
    };
    const submittedValues = Object.fromEntries(Object.entries(planningValues).filter(([, value]) => value.trim()));
    if (!submittedValues.nozzleDiameter?.trim()) delete submittedValues.nozzleDiameter;
    setSuccessDismissed(false);
    setCreateErrorDismissed(false);
    await create(artifact.id, submittedValues, Object.keys(requirements).length ? requirements : undefined);
  }

  async function handleJobDetails(jobId: string, section: string) {
    const request = ++detailRequest.current;
    eligibilityRequest.current++;
    setEligibilityPrinterId("");
    setEligibility(null);
    setEligibilityError(null);
    setDetailSelection({ jobId, section });
    setDetailJob(null);
    setDetailError(null);
    try {
      const job = await fetchJob(apiBaseUrl!, jobId);
      if (detailRequest.current === request) {
        setDetailJob(job);
        setEligibilityPrinterId(job.schedulingData.printerAssignment?.printerId ?? "");
      }
    } catch {
      if (detailRequest.current === request) setDetailError("Unable to fetch job details");
    }
  }

  async function handleCheckEligibility(jobId: string) {
    const printerId = eligibilityPrinterId.trim();
    if (!printerId) {
      setEligibilityError("Select a printer to check eligibility.");
      return;
    }
    const request = ++eligibilityRequest.current;
    setEligibility(null);
    setEligibilityError(null);
    try {
      const result = await eligibilityMutation.mutateAsync({ apiBaseUrl: apiBaseUrl!, jobId, printerId });
      if (eligibilityRequest.current === request) setEligibility({ printerId, ...result });
    } catch {
      if (eligibilityRequest.current === request) setEligibilityError("Unable to check eligibility");
    }
  }

  function renderJobDetails(jobId: string, section: string) {
    if (detailSelection?.jobId !== jobId || detailSelection.section !== section) return null;
    return (
      <Card aria-label="Job details" className="mt-3 bg-slate-50">
        <div className="flex items-center justify-between gap-4">
          <h3 className="text-base font-bold text-slate-900">Job details</h3>
          <button type="button" aria-label="Close details" className="rounded-md p-1 text-slate-500 hover:bg-slate-200 hover:text-slate-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400" onClick={() => {
            detailRequest.current++;
            eligibilityRequest.current++;
            setDetailSelection(null);
            setDetailJob(null);
            setDetailError(null);
          }}>
            <svg aria-hidden="true" className="h-5 w-5" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M5 5l10 10M15 5L5 15" />
            </svg>
          </button>
        </div>
        {detailError ? <p role="alert">{detailError}</p> : detailJob ? (
          <dl className="mt-4 grid gap-3 text-sm sm:grid-cols-3">
            <div><dt className="text-slate-500">File</dt><dd className="mt-1 break-all font-medium text-slate-900">{jobFilename(detailJob.executionData, artifact)}</dd></div>
            <div><dt className="text-slate-500">Status</dt><dd className="mt-1 font-medium text-slate-900">{detailJob.state}</dd></div>
            {typeof detailJob.executionData.material === "string" && <div><dt className="text-slate-500">Material</dt><dd className="mt-1 font-medium text-slate-900">{detailJob.executionData.material}</dd></div>}
            {detailJob.executionData.requirements?.material?.color && <div><dt className="text-slate-500">Required color</dt><dd className="mt-1 font-medium text-slate-900">{detailJob.executionData.requirements.material.color}</dd></div>}
          </dl>
        ) : <p role="status">Loading job details…</p>}
        {detailJob && section === "active" && (
          <div>
            <FormField label="Printer ID">
              <select aria-invalid={eligibilityError === "Select a printer to check eligibility." || undefined} aria-describedby={eligibilityError === "Select a printer to check eligibility." ? "eligibility-printer-error" : undefined} className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-slate-900 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400" value={eligibilityPrinterId} onChange={(event) => {
                eligibilityRequest.current++;
                setEligibilityPrinterId(event.target.value);
                setEligibility(null);
                setEligibilityError(null);
              }}>
                <option value="">Select a printer</option>
                {eligibilityPrinterId && !printers.data?.includes(eligibilityPrinterId) && <option value={eligibilityPrinterId}>{eligibilityPrinterId}{printers.isSuccess ? " (not in printer catalog)" : ""}</option>}
                {(printers.data ?? []).map((id) => <option key={id} value={id}>{id}</option>)}
              </select>
            </FormField>
            {eligibilityError === "Select a printer to check eligibility." && <p id="eligibility-printer-error" role="alert" className="mt-2 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{eligibilityError}</p>}
            {printers.isLoading && <p role="status">Loading printers…</p>}
            {printers.isError && <p role="alert">Unable to load printers. Try refreshing the page.</p>}
            {printers.isSuccess && printers.data.length === 0 && <p>No printers available. Set up a printer first.</p>}
            <Button type="button" onClick={() => void handleCheckEligibility(jobId)}>Check eligibility</Button>
            {eligibilityError && eligibilityError !== "Select a printer to check eligibility." && <SetupDialog title="Eligibility check failed" onClose={() => setEligibilityError(null)}>
              <p role="alert" className="rounded-xl border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-800">{eligibilityError}. Please try again.</p>
            </SetupDialog>}
            {eligibility && !eligibility.eligible && <SetupDialog title="Job blocked" onClose={() => setEligibility(null)}>
              <div role="alert" className="rounded-xl border border-red-300 bg-red-50 p-4 text-red-800">
                <p className="font-bold">{eligibility.printerId}: Blocked</p>
                <p className="mt-2 text-sm">This job cannot run on this printer because:</p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{eligibility.failures.map((failure, index) => <li key={`${failure.code}-${index}`}>{failure.code.replace(/_/g, " ")}</li>)}</ul>
              </div>
              {!!eligibility.satisfied?.length && <div className="mt-4 text-sm text-slate-600"><p className="font-bold">Satisfied requirements</p><ul className="mt-2 list-disc pl-5">{eligibility.satisfied.map((item, index) => <li key={`${item.code}-${index}`}>{item.code.replace(/_/g, " ")}</li>)}</ul></div>}
            </SetupDialog>}
            {eligibility?.eligible && <SetupDialog title="Job eligible" onClose={() => setEligibility(null)}>
              <div role="status" className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-emerald-800">
                <p className="font-bold">{eligibility.printerId}: Eligible</p>
                <p className="mt-2 text-sm">This job can run on this printer based on the current eligibility checks.</p>
                {!!eligibility.satisfied?.length && <><p className="mt-3 text-sm font-bold">Satisfied requirements</p><ul className="mt-2 list-disc space-y-1 pl-5 text-sm">{eligibility.satisfied.map((item, index) => <li key={`${item.code}-${index}`}>{item.code.replace(/_/g, " ")}</li>)}</ul></>}
              </div>
            </SetupDialog>}
          </div>
        )}
      </Card>
    );
  }

  async function handleSaveScheduling(job: (typeof jobs)[number]) {
    const session = editingSession.current;
    if (pendingSchedulingSession.current === session) return;
    const { priority, dueDate, notes, tags, assignmentMode, printerId } = getValues();
    const printerAssignment = assignmentMode ? { mode: assignmentMode, printerId } : null;
    setSchedulingError(null);
    setPriorityError(null);
    setSchedulingSaveError(null);
    setTagsError(null);
    if (!priority.trim()) {
      setPriorityError("Priority is required");
      return;
    }
    if (assignmentMode && !printers.data?.includes(printerId)) {
      setSchedulingError("Select a registered printer for this assignment.");
      return;
    }
    let parsedTags: string[];
    try {
      parsedTags = parseTags(tags);
    } catch (error: unknown) {
      setTagsError(error instanceof Error ? error.message : "Check the tag format.");
      return;
    }
    pendingSchedulingSession.current = session;
    schedulingSaveButton.current?.closest('[role="dialog"]')?.querySelector<HTMLButtonElement>('button')?.focus();
    setPendingSession(session);
    try {
      const updatedJob = await updateScheduling(job, {
      ...(Number(priority) !== job.schedulingData.priority ? { priority: Number(priority) } : {}),
      ...(dueDate !== (job.schedulingData.dueDate ?? "") ? { dueDate: dueDate || null } : {}),
      ...(notes !== (job.schedulingData.notes ?? "") ? { notes } : {}),
      ...(tags !== formatTags(job.schedulingData.tags ?? []) ? { tags: parsedTags } : {}),
      ...(JSON.stringify(printerAssignment) !== JSON.stringify(job.schedulingData.printerAssignment ?? null) ? { printerAssignment } : {}),
      });
      if (updatedJob && editingSession.current === session) {
        setEditingJob((currentJob) => currentJob?.id === job.id ? null : currentJob);
      } else if (!updatedJob && editingSession.current === session) {
        setSchedulingSaveError("Unable to confirm the scheduling update.");
      }
    } catch (error: unknown) {
      if (editingSession.current === session) {
        setSchedulingSaveError(error instanceof Error ? error.message : "Unable to update job scheduling");
      }
    } finally {
      if (pendingSchedulingSession.current === session) {
        pendingSchedulingSession.current = null;
        setPendingSession(null);
      }
    }
  }

  const formatPlanningValueLabel = (value: string) => value.replace(/([a-z])([A-Z])/g, "$1 $2");
  const hasBlankPlanningValue = missingPlanningValues.some((value) => !planningValues[value]?.trim());
  const activeJobs = cockpit ? cockpit.activeJobs.map((job) => {
    const queuedJob = jobs.find((item) => item.id === job.id);
    return queuedJob && queuedJob.version > job.version ? queuedJob : job;
  }) : materialFilter ? [] : jobs;

  // Recommendations use the full queue even when the operator filters the list.
  const queueById = new Map([...jobs, ...activeJobs].map((job) => [job.id, job]));
  const counts = new Map<string, number>();
  for (const job of queueById.values()) {
    const name = jobFilename(job.executionData, artifact);
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  function jobLabel(id: string) {
    const job = queueById.get(id);
    if (!job) return id;
    const name = jobFilename(job.executionData, artifact);
    return counts.get(name) === 1 ? name : `${name} · #${id.replace(/^job-/, "").slice(0, 8)}`;
  }

  function reasonLabel(code: string, jobId: string, selectedJobId: string | null) {
    if (code === "loaded_material") {
      const data = queueById.get(jobId)?.executionData;
      const color = data?.requirements?.material?.color;
      const required = [data?.material, color].filter(Boolean).join(" · ");
      if (jobId !== selectedJobId) {
        return required ? `requires ${required}, which isn't loaded` : "no confirmed material match";
      }
      return color ? `loaded material and color match (${required})` : "loaded material matches";
    }
    return code.replaceAll("_", " ");
  }

  return (
    <main aria-label="Operations" className="min-h-screen bg-slate-50 text-slate-900">
      <header className="sticky top-0 z-10 border-b border-slate-200 bg-white/90 px-4 py-4 backdrop-blur md:px-6">
        <div className="mx-auto flex max-w-7xl items-center justify-between gap-4">
          <div>
            <h1 className="text-xl font-bold tracking-tight">Print Job Manager</h1>
            <p className="text-sm text-slate-500">Structured operations shell</p>
          </div>
          <Badge className="bg-indigo-50 text-indigo-800">Operations</Badge>
        </div>
      </header>
      <div className="mx-auto grid max-w-7xl grid-cols-1 gap-5 p-4 md:p-6 lg:grid-cols-[minmax(0,1fr)_300px]">
        {cockpitError && <p role="alert">Unable to load cockpit</p>}
        <Card aria-labelledby="scheduler-decisions-heading" className="lg:col-span-2">
          <h2 id="scheduler-decisions-heading">Next scheduler decisions</h2>
          <p className="mt-1 text-sm text-slate-500">Recommendations use current eligibility and printer availability.</p>
          {decisions.isLoading && <p role="status">Loading scheduler decisions…</p>}
          {decisions.isError && <p role="alert">Unable to load scheduler decisions.</p>}
          {!!decisions.data?.failed.length && <p role="alert">Unable to load scheduler decisions for: {decisions.data.failed.join(", ")}.</p>}
          {decisions.data && decisions.data.successful.length === 0 && decisions.data.failed.length === 0 && <p>No printers configured.</p>}
          {decisions.data?.successful.map((decision) => (
            <div key={decision.printerId} className="mt-3 rounded-xl border border-slate-200 px-4 py-3">
              <p className="break-all font-bold">
                {decision.printerId}: {decision.selectedJobId ? jobLabel(decision.selectedJobId) : (decision.reasons?.map((reason) => reason.code.replaceAll("_", " ")).join(", ") || "No eligible job")}
              </p>
              {apiBaseUrl && <CockpitPrinterState apiBaseUrl={apiBaseUrl} printerId={decision.printerId} onSaved={() => { void decisions.refetch(); }} />}
              {decision.jobs.length > 0 && <details className="mt-2 text-sm">
                <summary>Why?</summary>
                <ul>{decision.jobs.map((job) => (
                  <li className="break-words" key={job.jobId}>
                    {jobLabel(job.jobId)}: {job.status.replaceAll("_", " ")} — {job.reasons.map((reason) => reasonLabel(reason.code, job.jobId, decision.selectedJobId)).join(", ")}
                  </li>
                ))}</ul>
              </details>}
            </div>
          ))}
        </Card>
        <Card aria-labelledby="active-queue-heading" className="lg:col-span-2">
          <h2 id="active-queue-heading">Active queue</h2>
          <QueueFilters applied={materialFilter} onApply={setMaterialFilter} />
          <p className="mt-1 text-sm text-slate-500">The queue is the scheduler's projection of active jobs.</p>
          <div className="mt-4 grid gap-2">
            {activeJobs.map((job) => (
              <div key={job.id} className="rounded-xl border border-slate-200 px-4 py-3">
                <div className="flex items-center justify-between gap-4">
                  <strong className="break-all">{jobLabel(job.id)}</strong>
                  <StatusPill tone="ready">{job.state}</StatusPill>
                </div>
                <p className="mt-1 text-sm text-slate-500">Priority: {job.schedulingData.priority}</p>
                {job.schedulingData.manualDirective === "run_next" && <p>Run next</p>}
                {job.schedulingData.dueDate && <p>Due date: {job.schedulingData.dueDate}</p>}
                {job.schedulingData.notes && <p>Notes: {job.schedulingData.notes}</p>}
                {!!job.schedulingData.tags?.length && <p>Tags: {job.schedulingData.tags.join(", ")}</p>}
                {typeof job.executionData.material === "string" && <p>Material: {job.executionData.material}</p>}
                {job.executionData.requirements?.material?.color && <p>Required color: {job.executionData.requirements.material.color}</p>}
                {job.schedulingData.printerAssignment && (
                  <p>Printer: {job.schedulingData.printerAssignment.mode} {job.schedulingData.printerAssignment.printerId}</p>
                )}
                <Button type="button" onClick={() => void handleJobDetails(job.id, "active")}>Details</Button>
                {renderJobDetails(job.id, "active")}
                {job.state === "ready" && (
                  <>
                    <Button type="button" variant="secondary" disabled={runNextPending} onClick={() => {
                      const clear = job.schedulingData.manualDirective === "run_next";
                      setRunNextPending(true);
                      void runNext(job, clear).catch(() => setRunNextError(clear ? "Unable to return job to scheduler control" : "Unable to mark job run next")).finally(() => setRunNextPending(false));
                    }}>{job.schedulingData.manualDirective === "run_next" ? "Return to scheduler control" : "Mark run next"}</Button>
                    <Button
                      type="button"
                      variant="secondary"
                      className="mt-3"
                      onClick={(event) => {
                        schedulingEditButton.current = event.currentTarget;
                        editingSession.current++;
                        setEditingJob(job);
                        setSchedulingError(null);
                        setPriorityError(null);
                        setSchedulingSaveError(null);
                        setTagsError(null);
                        setPrinterLoadErrorDismissed(false);
                        setNoPrintersDismissed(false);
                        reset({
                          priority: String(job.schedulingData.priority),
                          dueDate: job.schedulingData.dueDate ?? "",
                          notes: job.schedulingData.notes ?? "",
                          tags: formatTags(job.schedulingData.tags ?? []),
                          assignmentMode: job.schedulingData.printerAssignment?.mode ?? "",
                          printerId: job.schedulingData.printerAssignment?.printerId ?? "",
                        });
                      }}
                    >
                      Edit scheduling
                    </Button>
                  {editingJob?.id === job.id && (
                    <SetupDialog title="Edit scheduling" onClose={() => { editingSession.current++; setEditingJob(null); schedulingEditButton.current?.focus(); }}>
                    <fieldset disabled={pendingSession === editingSession.current} className="grid gap-3">
                      <FormField label="Priority">
                        <input
                          type="number"
                          className={inputStyle}
                          aria-invalid={!!priorityError}
                          aria-describedby={priorityError ? "scheduling-priority-error" : undefined}
                          {...register("priority")}
                        />
                      </FormField>
                      {priorityError && <p id="scheduling-priority-error" role="alert" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{priorityError}</p>}
                      <FormField label="Due date">
                        <input
                          type="date"
                          className={inputStyle}
                          {...register("dueDate")}
                        />
                      </FormField>
                      <FormField label="Notes">
                        <textarea
                          className={inputStyle}
                          {...register("notes")}
                        />
                      </FormField>
                      <FormField label="Tags">
                        <input
                          className={inputStyle}
                          aria-invalid={!!tagsError}
                          aria-describedby={tagsError ? "scheduling-tags-error" : undefined}
                          {...register("tags")}
                        />
                        {tagsError && <span id="scheduling-tags-error" role="alert" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{tagsError}</span>}
                      </FormField>
                      <FormField label="Assignment mode">
                        <select className={inputStyle} {...register("assignmentMode")}>
                          <option value="">None</option>
                          <option value="preferred">Preferred</option>
                          <option value="required">Required</option>
                        </select>
                      </FormField>
                      {assignmentMode !== "" && (
                        <FormField label="Printer ID">
                          <select
                            className={inputStyle}
                            aria-invalid={!!schedulingError}
                            aria-describedby={schedulingError ? "scheduling-printer-error" : undefined}
                            {...register("printerId")}
                          >
                            <option value="">Select a printer</option>
                            {(printers.data ?? []).map((id) => <option key={id} value={id}>{id}</option>)}
                          </select>
                          {schedulingError && <span id="scheduling-printer-error" role="alert" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">{schedulingError}</span>}
                        </FormField>
                      )}
                      <Button ref={schedulingSaveButton} type="button" onClick={() => void handleSaveScheduling(editingJob)}>Save scheduling</Button>
                    </fieldset>
                    {assignmentMode !== "" && printers.isSuccess && printers.data.length === 0 && !noPrintersDismissed && <SetupDialog title="No printers available" fallbackFocusSelector={'select[name="assignmentMode"]:not(:disabled)'} onClose={() => setNoPrintersDismissed(true)}>
                      <p role="alert" className="rounded-xl border border-red-300 bg-red-50 p-4 text-red-800">No printers available. Set up a printer first.</p>
                    </SetupDialog>}
                    {assignmentMode !== "" && printers.isError && !printerLoadErrorDismissed && <SetupDialog title="Printer loading failed" fallbackFocusSelector={'select[name="assignmentMode"]:not(:disabled)'} onClose={() => setPrinterLoadErrorDismissed(true)}>
                      <p role="alert" className="rounded-xl border border-red-300 bg-red-50 p-4 text-red-800">Unable to load printers. Try again.</p>
                      <Button type="button" disabled={printers.isFetching} onClick={() => void printers.refetch()}>Retry</Button>
                    </SetupDialog>}
                    {schedulingSaveError && <SetupDialog title="Save failed" onClose={() => { restoreSchedulingSaveFocus.current = true; setSchedulingSaveError(null); }}>
                      <p role="alert" className="rounded-xl border border-red-300 bg-red-50 p-4 text-red-800">{schedulingSaveError} Please try again.</p>
                    </SetupDialog>}
                    </SetupDialog>
                  )}
                  </>
                )}
              </div>
            ))}
            {!activeJobs.length && <p className="rounded-xl bg-slate-50 px-4 py-3 text-sm text-slate-500">No active jobs yet.</p>}
          </div>
        </Card>
        {runNextError && <SetupDialog title="Run next failed" onClose={() => setRunNextError(null)}>
          <p role="alert" className="rounded-xl border border-red-300 bg-red-50 p-4 text-red-800">{runNextError}. Please try again.</p>
        </SetupDialog>}
        <Card aria-labelledby="guided-import-heading" className="border-indigo-200 bg-gradient-to-br from-indigo-50 to-white">
          <div className="mb-5 flex items-start justify-between gap-4">
            <div>
              <p className="text-xs font-extrabold uppercase tracking-widest text-indigo-700">Import G-code</p>
              <h2 id="guided-import-heading" className="mt-1 text-2xl font-bold tracking-tight">Guided import</h2>
              <p className="mt-1 text-sm text-slate-600">Create a complete job from one uploaded G-code file.</p>
            </div>
            <StatusPill tone={artifact && !isCreated ? "ready" : "neutral"}>{artifact && !isCreated ? "Uploaded" : "Awaiting file"}</StatusPill>
          </div>
          <Stepper activeStep={artifact && !isCreated ? 2 : 0} />
          <div className="mt-6 grid gap-4">
            <FormField label="G-code file">
            <input
              ref={importFileInput}
              type="file"
              accept=".gcode"
              aria-label="G-code file"
              className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-slate-900 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
              disabled={isImporting || (isCreating && !isCreated)}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                void handleImportGcode(file);
              }}
            />
            </FormField>
          {isImporting && (
            <p role="status" aria-label="Uploading G-code" className="rounded-xl border border-indigo-200 bg-indigo-100 px-3 py-2 text-sm font-bold text-indigo-800">
              Uploading G-code...
            </p>
          )}
           {importError && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{importError}</p>}
          {artifact && !isCreated && importDetailsOpen && <SetupDialog title="Import details" onClose={() => { if (!isCreating) setImportDetailsOpen(false); }}>
            <div className="grid gap-4">
            {artifact && !isCreated && Object.entries(extractedMetadata).map(([key, value]) => (
             <Fragment key={key}>
               <FormField label={formatPlanningValueLabel(key)}>
                 <input
                    className="rounded-xl border border-slate-300 bg-slate-100 px-3 py-2 text-slate-900 shadow-sm"
                    readOnly
                    value={formatExtractedValue(key, value)}
                  />
               </FormField>
                {provenance[key] && <p className="text-sm text-slate-500">Source: {provenance[key].parser}, {provenance[key].sourceKey}</p>}
              </Fragment>
            ))}
           {artifact && !isCreated && diagnostics.map((diagnostic) => (
             <p key={`${diagnostic.code}-${diagnostic.sourceKey}`} className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
               {`${diagnostic.code.replace(/_/g, " ").replace(/^./, (letter) => letter.toUpperCase())}: ${diagnostic.sourceKey}`}
             </p>
           ))}
           {artifact && !isCreated && missingPlanningValues.map((value) => (
            <Fragment key={value}>
              <p className="text-sm text-slate-600">{`${formatPlanningValueLabel(value)} is required.`}</p>
              <FormField label={formatPlanningValueLabel(value)}>
                <input
                  className="rounded-xl border border-slate-300 bg-white px-3 py-2 text-slate-900 shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400"
                  aria-invalid={value === "nozzleDiameter" && requirementErrors.includes("Enter a positive finite nozzle diameter.") || undefined}
                  aria-describedby={value === "nozzleDiameter" && requirementErrors.includes("Enter a positive finite nozzle diameter.") ? "nozzle-error" : undefined}
                  {...importForm.register(`planningValues.${value}`)}
                />
                {value === "nozzleDiameter" && requirementErrors.includes("Enter a positive finite nozzle diameter.") && <span id="nozzle-error" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">Enter a positive finite nozzle diameter.</span>}
              </FormField>
            </Fragment>
           ))}
           {artifact && !isCreated && extractedMetadata.nozzleDiameter == null && !missingPlanningValues.includes("nozzleDiameter") && (
             <FormField label="Nozzle diameter">
               <input className={importInputClass} type="number" min="0" step="any" aria-invalid={requirementErrors.includes("Enter a positive finite nozzle diameter.") || undefined} aria-describedby={requirementErrors.includes("Enter a positive finite nozzle diameter.") ? "nozzle-error" : undefined} {...importForm.register("planningValues.nozzleDiameter")} />
               {requirementErrors.includes("Enter a positive finite nozzle diameter.") && <span id="nozzle-error" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">Enter a positive finite nozzle diameter.</span>}
             </FormField>
           )}
           {artifact && !isCreated && (
             <>
              <label>
                 <input type="checkbox" {...importForm.register("requireEnclosure")} />
                Require enclosure
              </label>
              <label>
                 <input type="checkbox" {...importForm.register("requireHardenedNozzle")} />
                Require hardened nozzle
              </label>
              <FormField label="Material color">
                 <input className={importInputClass} {...importForm.register("materialColor")} />
              </FormField>
              <FormField label="Material amount (grams)">
                 <input className={importInputClass} type="number" min="0" aria-invalid={requirementErrors.includes("Enter a positive finite material amount.") || undefined} aria-describedby={requirementErrors.includes("Enter a positive finite material amount.") ? "material-amount-error" : undefined} {...importForm.register("materialAmount")} />
                 {requirementErrors.includes("Enter a positive finite material amount.") && <span id="material-amount-error" className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">Enter a positive finite material amount.</span>}
              </FormField>
              {(["x", "y", "z"] as const).map((axis) => (
                <FormField key={axis} label={`Minimum build volume ${axis.toUpperCase()}`}>
                  <input className={importInputClass} type="number" min="0" step="any" aria-invalid={invalidVolumeAxes.includes(axis) || undefined} aria-describedby={invalidVolumeAxes.includes(axis) ? `volume-${axis}-error` : undefined} {...importForm.register(`requiredVolume.${axis}`)} />
                  {invalidVolumeAxes.includes(axis) && <span id={`volume-${axis}-error`} className="rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-800">Enter a positive finite volume value.</span>}
                </FormField>
              ))}
              {requirementErrors.length > 0 && <div role="alert">{requirementErrors.map((error) => <p key={error}>{error}</p>)}</div>}
              {(missingPlanningValues.length > 0 || requirementErrors.length === 0) && <ReasonList reasons={missingPlanningValues.length ? ["Complete the required planning values before creating the job."] : ["This job has all required planning values."]} />}
              <Button
                type="button"
                disabled={isImporting || isCreating || hasBlankPlanningValue}
                onClick={() => void handleCreateJob()}
              >
                Create job
              </Button>
            </>
          )}
            </div>
          </SetupDialog>}
          {!isCreated && importDetailsOpen && createError && !createErrorDismissed && <SetupDialog title="Job creation failed" onClose={() => setCreateErrorDismissed(true)}>
            <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{createError}</p>
          </SetupDialog>}
          {isCreated && !successDismissed && <SetupDialog title="Job created" onClose={() => { setSuccessDismissed(true); importFileInput.current?.focus(); }}>
            <p role="status" aria-label="Job created" className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm font-bold text-emerald-800">
              Job created
            </p>
            {refreshWarning && <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{refreshWarning}</p>}
          </SetupDialog>}
          {!isCreated && refreshWarning && !refreshWarningDismissed && <SetupDialog title="Queue refresh failed" onClose={() => setRefreshWarningDismissed(true)}>
            <p role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{refreshWarning}</p>
          </SetupDialog>}
          </div>
        </Card>
        <OperatorSetup apiBaseUrl={apiBaseUrl} />
        <Card as="aside" aria-label="Backend runtime status" className="h-fit">
          <p className="text-xs font-extrabold uppercase tracking-widest text-slate-500">System summary</p>
          <h2 className="mt-1 text-lg font-bold">Backend runtime</h2>
          <dl className="mt-4 grid gap-3 text-sm">
            <div><dt className="text-slate-500">Backend app</dt><dd className="font-bold">{appName}</dd></div>
            <div><dt className="text-slate-500">API base URL</dt><dd className="break-all font-bold">{apiBaseUrl}</dd></div>
            <div className="flex items-center justify-between gap-3"><dt className="text-slate-500">Backend status</dt><dd><StatusPill tone={status === "ok" ? "ready" : "attention"}>{status}</StatusPill></dd></div>
          </dl>
        </Card>
        <Card aria-label="Failures">
          <h2>Failures</h2>
          {cockpit?.failures.map((job) => (
            <div key={job.id}>
              <p>{jobFilename(job.executionData, artifact)}</p>
              <Button type="button" onClick={() => void handleJobDetails(job.id, "failures")}>Details</Button>
              {renderJobDetails(job.id, "failures")}
            </div>
          ))}
        </Card>
        <Card aria-label="Recent history">
          <h2>Recent history</h2>
          {cockpit?.recentHistory.map((job) => (
            <div key={job.id}>
              <p>{jobFilename(job.executionData, artifact)} — {job.state}</p>
              <Button type="button" onClick={() => void handleJobDetails(job.id, "history")}>Details</Button>
              {renderJobDetails(job.id, "history")}
            </div>
          ))}
        </Card>
      </div>
    </main>
  );
}
