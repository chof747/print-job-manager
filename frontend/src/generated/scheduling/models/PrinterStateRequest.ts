/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { LoadedMaterialRequest } from './LoadedMaterialRequest';
export type PrinterStateRequest = {
    availability?: 'available' | 'unavailable' | 'unknown';
    loadedMaterial?: (LoadedMaterialRequest | null);
};
