import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import type { UpdateSchedulingRequest } from "./generated/scheduling/models/UpdateSchedulingRequest";
import {
  createJob,
  fetchCockpit,
  fetchImportReview,
  fetchQueue,
  importGcode,
  markJobRunNext,
  type Cockpit,
  type ImportedArtifact,
  type Job,
  type PlanningValues,
  type HardRequirements,
} from "./job-import-api-client";
import { useJobScheduling } from "./use-job-scheduling";

export function useJobImport(apiBaseUrl: string | null, materialFilter = "") {
  const [artifact, setArtifact] = useState<ImportedArtifact | null>(null);
  const [importId, setImportId] = useState<string | null>(null);
  const [extractedMetadata, setExtractedMetadata] = useState<Record<string, string | number>>({});
  const [provenance, setProvenance] = useState<Record<string, { parser: string; sourceKey: string }>>({});
  const [diagnostics, setDiagnostics] = useState<Array<{ code: string; sourceKey: string }>>([]);
  const [missingPlanningValues, setMissingPlanningValues] = useState<string[]>([]);
  const queryClient = useQueryClient();
  const queueKey = ["active-queue", apiBaseUrl];
  const cockpitKey = ["cockpit", apiBaseUrl, materialFilter];
  const { data: cockpit, isError: cockpitError } = useQuery({
    queryKey: cockpitKey,
    queryFn: () => fetchCockpit(apiBaseUrl!, materialFilter),
    enabled: apiBaseUrl !== null,
    retry: false,
  });
  const { data: jobs = [] } = useQuery<Job[]>({
    queryKey: queueKey,
    queryFn: async () => (await fetchQueue(apiBaseUrl!)).jobs,
    enabled: apiBaseUrl !== null,
    retry: false,
    staleTime: Infinity,
    structuralSharing: (oldData, newData) => {
      const currentJobs = oldData as Job[] | undefined;
      return (newData as Job[]).map((queuedJob) => {
        const currentJob = currentJobs?.find((item) => item.id === queuedJob.id);
        return currentJob && currentJob.version > queuedJob.version ? currentJob : queuedJob;
      });
    },
  });
  const [createError, setCreateError] = useState<string | null>(null);
  const [refreshWarning, setRefreshWarning] = useState<string | null>(null);
  const [isCreated, setIsCreated] = useState(false);
  const [isImporting, setIsImporting] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const creating = useRef(false);
  const queueRequestVersion = useRef(0);
  const schedulingMutation = useJobScheduling();

  async function importFile(file: File | undefined) {
    if (!apiBaseUrl || !file) {
      return;
    }

    setIsImporting(true);
    try {
      const uploaded = await importGcode(apiBaseUrl, file);
      const result = uploaded.import?.id
        ? await fetchImportReview(apiBaseUrl, uploaded.import.id)
        : uploaded;
      setArtifact(result.artifact);
      setImportId(uploaded.import?.id ?? null);
      setExtractedMetadata(result.extractedMetadata ?? {});
      setProvenance(result.provenance ?? {});
      setDiagnostics(result.diagnostics ?? []);
      setMissingPlanningValues(result.missingPlanningValues);
      setCreateError(null);
      setIsCreated(false);
    } finally {
      setIsImporting(false);
    }
  }

  async function create(artifactId: string, planningValues: PlanningValues, requirements?: HardRequirements) {
    if (!apiBaseUrl || creating.current) {
      return;
    }

    creating.current = true;
    setIsCreating(true);
    setRefreshWarning(null);
    let jobCreated = false;
    setIsCreated(false);
    try {
      const createdJob = requirements
        ? await createJob(apiBaseUrl, importId ?? artifactId, planningValues, requirements)
        : await createJob(apiBaseUrl, importId ?? artifactId, planningValues);
      jobCreated = true;
      setCreateError(null);
      setIsCreated(true);
      void queryClient.invalidateQueries({ queryKey: ["cockpit", apiBaseUrl] });
      const requestVersion = ++queueRequestVersion.current;
      await queryClient.cancelQueries({ queryKey: queueKey, exact: true });
      const queue = await fetchQueue(apiBaseUrl);
      if (requestVersion === queueRequestVersion.current) {
        queryClient.setQueryData<Job[]>(queueKey, (currentJobs = []) => queue.jobs.map((queuedJob) => {
          const currentJob = currentJobs.find((item) => item.id === queuedJob.id);
          return currentJob && currentJob.version > queuedJob.version ? currentJob : queuedJob;
        }));
      }
      queryClient.setQueryData<Cockpit>(cockpitKey, (current) => {
        if (!current || materialFilter || current.activeJobs.some((job) => job.id === createdJob.id)) return current;
        return { ...current, activeJobs: [...current.activeJobs, createdJob] };
      });
    } catch (error: unknown) {
      if (jobCreated) {
        setRefreshWarning("Job was created, but the active queue could not be refreshed");
        return;
      }

      const detail = error && typeof error === "object" && "detail" in error ? error.detail : undefined;
      const missingValues =
        detail &&
        typeof detail === "object" &&
        "missingPlanningValues" in detail &&
        Array.isArray(detail.missingPlanningValues)
          ? detail.missingPlanningValues
          : null;
      setCreateError(
        missingValues
          ? `Missing planning values: ${missingValues.join(", ")}`
          : typeof detail === "string"
            ? detail
            : "Unable to create job",
      );
    } finally {
      creating.current = false;
      setIsCreating(false);
    }
  }

  async function updateScheduling(job: Job, changes: Omit<UpdateSchedulingRequest, "expectedVersion">) {
    if (!apiBaseUrl) {
      return;
    }

    const updatedJob = await schedulingMutation.mutateAsync({
      apiBaseUrl,
      jobId: job.id,
      changes: { ...changes, expectedVersion: job.version },
    });
    queryClient.setQueryData<Job[]>(queueKey, (currentJobs = []) => currentJobs.map((currentJob) =>
      currentJob.id === updatedJob.id && currentJob.version <= updatedJob.version ? updatedJob : currentJob,
    ));
    void queryClient.invalidateQueries({ queryKey: ["cockpit", apiBaseUrl] });
    return updatedJob;
  }

  async function runNext(job: Job, clear = false) {
    if (!apiBaseUrl) return;
    const updatedJob = await markJobRunNext(apiBaseUrl, job.id, clear);
    queryClient.setQueryData<Job[]>(queueKey, (currentJobs = []) => currentJobs.map((currentJob) =>
      currentJob.id === updatedJob.id && currentJob.version <= updatedJob.version ? updatedJob : currentJob,
    ));
    void queryClient.invalidateQueries({ queryKey: ["cockpit", apiBaseUrl] });
  }

  return { artifact, extractedMetadata, provenance, diagnostics, missingPlanningValues, jobs, cockpit, cockpitError, createError, refreshWarning, isCreated, isImporting, isCreating, importFile, create, updateScheduling, runNext };
}
