export type Status = 'ok' | 'wn' | 'cr' | 'in';

export type ServiceKey =
  | 'exchange' | 'sharepoint' | 'onedrive' | 'teams' | 'entra'
  | 'defender' | 'intune' | 'purview' | 'licensing' | 'health';

export interface Kpi {
  label: string;
  value: string;
  status: Status;
  statusText: string;
  hint: string;
}

export interface DataTable {
  title: string;
  columns: string[];
  rows: string[][];
}

export interface ServiceSnapshot {
  service: ServiceKey;
  collectedAt: string;
  kpis: Kpi[];
  tables: DataTable[];
  error?: string;
  notImplemented?: boolean;
  pending?: boolean;
}

export const SERVICES: { key: ServiceKey; label: string; group: string }[] = [
  { key: 'exchange', label: 'Exchange Online', group: 'Workloads' },
  { key: 'sharepoint', label: 'SharePoint Online', group: 'Workloads' },
  { key: 'onedrive', label: 'OneDrive', group: 'Workloads' },
  { key: 'teams', label: 'Microsoft Teams', group: 'Workloads' },
  { key: 'entra', label: 'Entra ID', group: 'Security and identity' },
  { key: 'defender', label: 'Defender for Office 365', group: 'Security and identity' },
  { key: 'intune', label: 'Intune', group: 'Security and identity' },
  { key: 'purview', label: 'Purview', group: 'Security and identity' },
  { key: 'licensing', label: 'Licensing', group: 'Operations' },
  { key: 'health', label: 'Service health', group: 'Operations' },
];
