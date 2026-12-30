/* generated using openapi-typescript-codegen -- do not edit */
/* istanbul ignore file */
/* tslint:disable */
/* eslint-disable */
import type { LoadedMaterialRequest } from './LoadedMaterialRequest';
export type PrinterStateResponse = {
    availability: 'available' | 'unavailable' | 'unknown';
    loadedMaterial: (LoadedMaterialRequest | null);
    source: string;
};
