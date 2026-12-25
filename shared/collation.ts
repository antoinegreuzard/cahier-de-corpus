// Reusing one collator matters: String.localeCompare resolves the locale options
// again for each comparison, which dominates the sort of a large corpus.
export const comparePaths = new Intl.Collator("fr", { numeric: true }).compare;
