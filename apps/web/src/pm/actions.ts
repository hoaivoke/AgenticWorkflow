import {
  type AtomCommand,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";

import { toastManager } from "../components/ui/toast";
import { m } from "./i18n/m";
import { appAtomRegistry } from "../rpc/atomRegistry";

/** Runs an Agent Space command outside React and toasts its failure; returns the value or null. */
export async function runPmCommand<W, A, E>(
  command: AtomCommand<W, A, E>,
  value: W,
  failureTitle: string,
): Promise<A | null> {
  const result = await runAtomCommand(appAtomRegistry, command, value, { label: command.label });
  if (result._tag === "Success") return result.value;
  if (isAtomCommandInterrupted(result)) return null;
  toastManager.add({
    type: "error",
    title: failureTitle,
    description: thrownErrorMessage(squashAtomCommandFailure(result), m) ?? undefined,
  });
  return null;
}
