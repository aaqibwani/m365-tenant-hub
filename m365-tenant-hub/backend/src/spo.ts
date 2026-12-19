import { ClientCertificateCredential } from '@azure/identity';
import { cfg } from './config';
import type { Graph } from './graph';

// SharePoint's own REST API rejects client-secret tokens, so this path needs the certificate credential.
const credentials = new Map<string, ClientCertificateCredential>();

export async function spoAdmin<T = any>(g: Graph, tid: string, path: string): Promise<T> {
  if (!cfg.SPO_ADMIN_API || !cfg.CLIENT_CERT_PATH) throw new Error('SharePoint admin API is not enabled');
  const root = await g.get<{ webUrl: string }>('/sites/root?$select=webUrl');
  const host = new URL(root.webUrl).hostname.replace('.sharepoint.com', '-admin.sharepoint.com');
  let cred = credentials.get(tid);
  if (!cred) credentials.set(tid, (cred = new ClientCertificateCredential(tid, cfg.CLIENT_ID, cfg.CLIENT_CERT_PATH)));
  const token = (await cred.getToken(`https://${host}/.default`))!.token;
  const res = await fetch(`https://${host}${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json;odata=nometadata' },
    signal: AbortSignal.timeout(30_000),
  });
  if (!res.ok) {
    const error = `SharePoint ${res.status} for ${path.split('?')[0]}: ${(await res.text()).slice(0, 160)}`;
    g.note({ path: `${host}${path}`, error });
    throw new Error(error);
  }
  const body = await res.json();
  g.note({ path: `${host}${path}`, keys: Object.keys(body ?? {}) });
  return body;
}
