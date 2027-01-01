import { createPmClient } from "@t3tools/pm/client";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { environmentPresentations } from "../state/presentation";

/** Agent Space's swarm index for this app; `packages/pm` holds the rules. */
export const pmClient = createPmClient(
  connectionAtomRuntime,
  environmentPresentations.serverConfigsAtom,
  environmentCatalog.catalogValueAtom,
);
