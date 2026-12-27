import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { SchedulingClient } from "./generated/scheduling/SchedulingClient";
import type { PrinterStateRequest } from "./generated/scheduling/models/PrinterStateRequest";

function client(apiBaseUrl: string) {
  return new SchedulingClient({ BASE: apiBaseUrl, ENCODE_PATH: encodeURIComponent });
}

export function useCockpitPrinters(apiBaseUrl: string | null) {
  return useQuery({
    queryKey: ["printers", apiBaseUrl],
    enabled: !!apiBaseUrl,
    queryFn: () => client(apiBaseUrl!).default.listPrintersApiV1PrintersGet(),
  });
}

export function useSchedulerDecisions(apiBaseUrl: string | null, printers: string[] | undefined) {
  return useQuery({
    queryKey: ["cockpit", apiBaseUrl, "scheduler-decisions", printers],
    enabled: !!apiBaseUrl && !!printers,
    queryFn: async () => {
      const results = await Promise.allSettled((printers ?? []).map(async (printerId) => {
        const decision = await client(apiBaseUrl!).default.schedulerDecisionApiV1PrintersPrinterIdSchedulerDecisionGet({ printerId });
        if (!decision || !Array.isArray(decision.jobs) || decision.printerId !== printerId) throw new Error("Invalid scheduler decision");
        return decision;
      }));
      return {
        successful: results.filter((result) => result.status === "fulfilled").map((result) => result.value),
        failed: (printers ?? []).filter((_, index) => results[index].status === "rejected"),
      };
    },
  });
}

export function useCockpitPrinterState(apiBaseUrl: string, printerId: string) {
  const queryClient = useQueryClient();
  const queryKey = ["printer-state", apiBaseUrl, printerId];
  const state = useQuery({
    queryKey,
    queryFn: () => client(apiBaseUrl).default.getPrinterStateApiV1PrintersPrinterIdStateGet({ printerId }),
  });
  const save = useMutation({
    mutationFn: (requestBody: PrinterStateRequest) => client(apiBaseUrl).default.patchPrinterStateApiV1PrintersPrinterIdStatePatch({ printerId, requestBody }),
    onSuccess: (updatedState) => { queryClient.setQueryData(queryKey, updatedState); },
  });
  return { state, save };
}
