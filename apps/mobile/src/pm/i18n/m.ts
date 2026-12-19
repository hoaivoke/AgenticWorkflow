import { getMessages, mSource, onLocaleChange, type M } from "gt-react-native";

// t3code-pm: upstream's synchronous `m` went away with GT samsara.21; PM code outside React still
// resolves messages at call time, so the active locale's resolver is kept here once loaded.
let current: M = mSource;
const refresh = async () => {
  try {
    current = await getMessages();
  } catch {
    current = mSource;
  }
};
void refresh();
onLocaleChange(() => void refresh());

export const m = ((message, values) => current(message, values)) as M;
