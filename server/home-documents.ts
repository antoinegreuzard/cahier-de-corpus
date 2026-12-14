import type { Store } from "./archive.ts";
import type { documentCatalog } from "./document-catalog.ts";
import type { HomeDocument, HomeDocuments } from "../shared/home-documents.ts";

export function homeDocuments(
  store: Store,
  catalog: ReturnType<typeof documentCatalog>,
) {
  const saved = (): HomeDocument[] =>
    JSON.parse(store.getSetting("homeDocuments") || "[]");
  function read(): HomeDocuments {
    const all = catalog.all().documents;
    const selection = saved().map((item) => {
      const current = all.find((d) => d.id === item.id);
      return current
        ? {
            id: current.id,
            title: current.title,
            path: current.path,
            available: true,
          }
        : { ...item, available: false };
    });
    return {
      selection,
      documents: selection.length
        ? selection.flatMap((item) => all.find((d) => d.id === item.id) || [])
        : all.slice(0, 3),
    };
  }
  function select(ids: unknown): HomeDocuments {
    if (
      !Array.isArray(ids) ||
      ids.length > 3 ||
      ids.some((id) => typeof id !== "string" || id.length > 200) ||
      new Set(ids).size !== ids.length
    )
      throw new Error("Choisissez au plus trois documents différents.");
    const all = catalog.all().documents;
    const previous = saved();
    const selection = ids.map((id) => {
      const item =
        all.find((d) => d.id === id) || previous.find((d) => d.id === id);
      if (!item) throw new Error("Un document sélectionné n’est pas publié.");
      return { id: item.id, title: item.title, path: item.path };
    });
    store.setSetting("homeDocuments", JSON.stringify(selection));
    return read();
  }
  return { read, select };
}
