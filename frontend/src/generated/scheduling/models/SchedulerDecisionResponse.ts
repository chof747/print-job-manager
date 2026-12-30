/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { SchedulerJobDecision } from './SchedulerJobDecision';
import type { SchedulerReason } from './SchedulerReason';
export type SchedulerDecisionResponse = {
    printerId: string;
    selectedJobId: (string | null);
    jobs: Array<SchedulerJobDecision>;
    reasons: Array<SchedulerReason>;
};
