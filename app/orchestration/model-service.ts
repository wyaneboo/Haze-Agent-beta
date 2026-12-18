import type { AgentModel } from '../adapters/agent-model.js';
import type {
  EffectiveModelRoute,
  ModelReadiness,
  ModelRouteSnapshot,
} from '../contracts/model-routes.js';

/** Runtime-owned admission and dispatch interface; agents never select transports. */
export interface ModelRouteService {
  snapshot(): ModelRouteSnapshot;
  /** Only a scheduler-owned live research admission may request this route. */
  scheduledResearchSnapshot?(): ModelRouteSnapshot | undefined;
  /** Separately configured provider for one-off tracked research. */
  interactiveResearchSnapshot?(): ModelRouteSnapshot | undefined;
  resolve(route: EffectiveModelRoute): AgentModel;
  /** Read-only negotiation before a remote operation spends its call budget. */
  prepare?(
    route: EffectiveModelRoute,
    signal: AbortSignal,
  ): Promise<AgentModel>;
  readiness(): Promise<ModelReadiness>;
}
