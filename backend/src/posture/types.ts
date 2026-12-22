import type { PostureFinding, ServiceKey } from '@hub/shared';
import type { Graph } from '../graph';

type Observation = Pick<PostureFinding, 'status' | 'detail' | 'action' | 'coverage' | 'table'>;

export interface PostureCheck extends Pick<PostureFinding, 'id' | 'title' | 'refs' | 'permissions'> {
  service: ServiceKey;
  run: (g: Graph, now: number) => Promise<Observation>;
}
