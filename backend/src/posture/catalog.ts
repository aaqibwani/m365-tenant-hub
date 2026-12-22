import { defender } from './defender';
import { devices } from './devices';
import { governance } from './governance';
import { identities } from './identities';
import { inboxForwarding, mailOverrides, sharedSignIn } from './mail';
import { policies } from './policies';
import { sharing } from './sharing';
import type { PostureCheck } from './types';

// Data only: config validates tenant opt-ins against this registry at startup.
export const checks: PostureCheck[] = [
  sharing, sharedSignIn, inboxForwarding, mailOverrides,
  ...policies, ...identities, ...governance, ...devices, ...defender,
];
