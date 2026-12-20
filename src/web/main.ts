import { h } from "./dom";
import { mount, type Mounted } from "./app";
import { Playground } from "./playground";
import { MemoryStorage, type StorageLike } from "./storage-store";

const PROBE_KEY = "converge:probe";

/** Can the page really keep something in this storage? Some browsers hand one out and then refuse every write. */
function works(storage: StorageLike): boolean {
  try {
    storage.setItem(PROBE_KEY, "1");
    storage.removeItem(PROBE_KEY);
    return true;
  } catch {
    return false;
  }
}

/**
 * Put the demo on the page. It keeps its lists in `browserStorage` if that can be
 * used. If it cannot, the demo runs on a storage that lasts only as long as the
 * page, and says so.
 */
export function start(root: HTMLElement, browserStorage: () => StorageLike | undefined): Mounted {
  let playground: Playground | undefined;
  try {
    const storage = browserStorage();
    // Reading the saved lists can fail too, so opening them is part of the test.
    if (storage && works(storage)) playground = new Playground({ storage });
  } catch {
    playground = undefined;
  }
  const remembers = playground !== undefined;
  const mounted = mount(root, playground ?? new Playground({ storage: new MemoryStorage() }));
  if (!remembers) {
    root.prepend(
      h(
        "p",
        { class: "notice", role: "note" },
        "This browser is not letting the page save anything, so the lists are gone when you close it. Everything else works.",
      ),
    );
  }
  return mounted;
}

const root = document.getElementById("app");
if (root) start(root, () => window.localStorage);
