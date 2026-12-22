import { providerAuthReturnUrl } from "@t3tools/shared/providerAuthReturnUrl";
import { pmBundleAppName, pmDesktop } from "@t3tools/pm/identity"; // t3code-pm:
import { rawAsset } from "../rawAsset.ts";

const upstreamTemplate = rawAsset("provider/codexAuthCallback.raw.html");
// t3code-pm: the fork desktop names itself in the tab title and brand line.
const template = pmDesktop(
  upstreamTemplate
    .replace("· T3 Code</title>", `· ${pmBundleAppName("T3 Code")}</title>`)
    .replace("<strong>T3</strong> Code</div>", "<strong>Agent Space</strong></div>"),
  upstreamTemplate,
);

export const codexAuthReturnUrl = providerAuthReturnUrl;

const escapeHtml = (value: string) =>
  value.replace(
    /[&<>"']/gu,
    (character) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character]!,
  );

export function codexAuthCallbackPage(
  success: boolean,
  returnUrl: string | undefined,
  nonce: string,
) {
  const destination = codexAuthReturnUrl(returnUrl);
  const title = success ? "You're signed in" : "Sign-in couldn't finish";
  const description = success
    ? destination
      ? pmBundleAppName("Returning to T3 Code. You're ready to continue.")
      : pmBundleAppName("Return to T3 Code to continue. You can close this tab.")
    : pmBundleAppName("Return to T3 Code and try signing in again.");
  const values: Record<string, string> = {
    title: escapeHtml(title),
    description,
    nonce: escapeHtml(nonce),
    status: success ? "success" : "failure",
    icon: success ? "m5 12 4 4L19 6" : "m6 6 12 12M6 18 18 6",
    refresh:
      success && destination
        ? `<meta http-equiv="refresh" content="1;url=${escapeHtml(destination)}">`
        : "",
    link: destination
      ? `<a href="${escapeHtml(destination)}">${pmBundleAppName("Return to T3 Code")}</a>`
      : "",
  };
  return template.replace(/__([a-z]+)__/g, (_, key: string) => values[key]!);
}
