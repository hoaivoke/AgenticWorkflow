import { useAtomValue } from "@effect/atom-react";

import { environmentThreadShells } from "../state/threads";

// t3code-pm: upstream dropped its live all-shells hook; PM rows still show their workers' live state.
export function useThreadShells() {
  return useAtomValue(environmentThreadShells.threadShellsAtom);
}
