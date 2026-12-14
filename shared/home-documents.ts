import type { CatalogDocument } from "./types.ts";

export type HomeDocument = Pick<CatalogDocument, "id" | "title" | "path"> & {
  available: boolean;
};
export type HomeDocuments = {
  documents: CatalogDocument[];
  selection: HomeDocument[];
};
