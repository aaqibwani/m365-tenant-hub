import { SERVICES, type ServiceKey } from '@hub/shared';

/** Official Microsoft product icons vendored under `public/icons/services/`. */
const SERVICE_ICON_SRC: Record<ServiceKey, string> = {
  exchange: '/icons/services/exchange.svg',
  sharepoint: '/icons/services/sharepoint.svg',
  onedrive: '/icons/services/onedrive.svg',
  teams: '/icons/services/teams.svg',
  entra: '/icons/services/entra.svg',
  defender: '/icons/services/defender.svg',
  intune: '/icons/services/intune.svg',
  purview: '/icons/services/purview.svg',
  licensing: '/icons/services/licensing.svg',
  health: '/icons/services/health.svg',
};

export function ServiceLogo({
  service,
  size = 48,
  className,
  title,
}: {
  service: ServiceKey;
  size?: number;
  className?: string;
  /** Accessible name when the logo is not paired with visible text. */
  title?: string;
}) {
  const label = title ?? SERVICES.find((s) => s.key === service)?.label ?? service;

  const decorative = !title;

  return (
    <img
      src={SERVICE_ICON_SRC[service]}
      alt={decorative ? '' : label}
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : label}
      width={size}
      height={size}
      className={className}
      loading="lazy"
      decoding="async"
      draggable={false}
    />
  );
}

export function serviceMeta(service: ServiceKey) {
  const entry = SERVICES.find((s) => s.key === service);
  return { group: entry?.group ?? 'Workloads' };
}