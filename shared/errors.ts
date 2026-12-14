export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "La requête a échoué.";
}
