/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { SchedulerReason } from './SchedulerReason';
export type SchedulerJobDecision = {
    jobId: string;
    status: string;
    reasons: Array<SchedulerReason>;
    rank?: (number | null);
};
