import { AppLogo } from './logos/converge';

export function BrandMark({ plain = false }: { plain?: boolean }) {
  return (
    <span className={plain ? 'brand-mark brand-mark-plain' : 'brand-mark'} aria-hidden>
      <AppLogo title="M365 Tenant Hub" />
    </span>
  );
}