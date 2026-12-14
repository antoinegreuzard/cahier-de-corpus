import { z } from "zod";

const scopeSchema = z
  .array(
    z.object({
      libraryId: z.string().regex(/^libfile_[A-Za-z0-9_-]+$/),
      filename: z.string().regex(/^[^/\\]+\.md$/),
      category: z.string().min(1),
    }),
  )
  .length(4)
  .refine(
    (scope) =>
      new Set(scope.map(({ libraryId }) => libraryId)).size === scope.length &&
      new Set(scope.map(({ filename }) => filename.normalize("NFC"))).size ===
        scope.length,
  );

export type LibraryScope = z.infer<typeof scopeSchema>;

export function parseLibraryScope(value: string) {
  try {
    return scopeSchema.parse(JSON.parse(value));
  } catch {
    throw new SyncError("INVALID_LIBRARY_SCOPE");
  }
}

export const folderUrl = (id: string) =>
  `https://chatgpt.com/library/share/${id}?account_id=personal`;
export const sourceKey = (id: string) => `library/${id}`;
export const sourceUrl = (id: string) =>
  `https://chatgpt.com/library?file_id=${id}&account_id=personal`;

export class SyncError extends Error {
  readonly code: string;
  constructor(code: string) {
    super(code);
    this.code = code;
  }
}
