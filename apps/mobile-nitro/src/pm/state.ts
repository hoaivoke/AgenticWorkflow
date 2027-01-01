import { createPmClient } from "@t3tools/pm/client";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import { environmentCatalog, environmentPresentations } from "../state/environments.ts";

/** Agent Space's swarm index for this app; `packages/pm` holds the rules. */
export const pmClient = createPmClient(
  connectionAtomRuntime,
  environmentPresentations.serverConfigsAtom,
  environmentCatalog.catalogValueAtom,
);
