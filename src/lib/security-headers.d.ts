export const BOTID_EXCLUDED_SEGMENT: string;
export const ALL_PATHS_SOURCE: string;
export const FRAMING_PATHS_SOURCE: string;
export const REPORT_ONLY_POLICY: string;

export type SecurityHeader = { key: string; value: string };
export type SecurityHeaderRule = { source: string; headers: SecurityHeader[] };

export function securityHeaderRules(): SecurityHeaderRule[];
