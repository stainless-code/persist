import { stores, storages } from "./content";

const PACKAGE = "@stainless-code/persist";
const mark = (text: string, by: string) =>
  `<mark data-by="${by}">${text}</mark>`;

/** The code for one store and one storage. What a choice decides is marked. */
export const codeFor = (storeAt: number, storageAt: number): string => {
  const store = stores[storeAt]!;
  const storage = storages[storageAt]!;
  const attach = store.call.slice(0, store.call.indexOf("("));
  return [
    `import { ${mark(attach, "store")} } from`,
    `  "${PACKAGE}/sources/${mark(store.from, "store")}";`,
    `import { ${mark(storage.make, "storage")} } from`,
    `  "${PACKAGE}${mark(storage.from, "storage")}";`,
    `import { toHydrationSignal } from "${PACKAGE}";`,
    "",
    `const saved = ${mark(store.call.slice(0, -1), "store")}{`,
    `  name: "app:prefs",`,
    `  storage: ${mark(storage.call.replaceAll(">", "&gt;"), "storage")},`,
    "});",
    "export const prefsReady = toHydrationSignal(saved);",
  ].join("\n");
};
