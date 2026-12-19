import { resolveTxt } from 'node:dns/promises';
import type { Graph } from '../graph';

export interface DomainAuth {
  domain: string;
  policy: string;
  enforced: boolean;
  spf: boolean;
}

export const dmarcPolicy = (record?: string) => /;\s*p=(\w+)/i.exec(record ?? '')?.[1]?.toLowerCase() ?? 'missing';

// DMARC and SPF are public DNS records, so this needs no Exchange access. The domain list comes from Graph.
export async function domainAuth(g: Graph): Promise<DomainAuth[]> {
  const domains = (await g.list<any>('/domains'))
    .filter((d) => d.isVerified && d.supportedServices?.includes('Email') && !String(d.id).endsWith('.onmicrosoft.com'))
    .map((d) => String(d.id));
  const txt = async (name: string) => (await resolveTxt(name).catch(() => [] as string[][])).map((r) => r.join(''));
  return Promise.all(
    domains.map(async (domain) => {
      const policy = dmarcPolicy((await txt(`_dmarc.${domain}`)).find((r) => /^v=DMARC1/i.test(r)));
      return {
        domain,
        policy,
        enforced: policy === 'quarantine' || policy === 'reject',
        spf: (await txt(domain)).some((r) => /^v=spf1/i.test(r)),
      };
    }),
  );
}
