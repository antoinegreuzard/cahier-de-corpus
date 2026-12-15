export const CORPUS_STORAGE_BUDGET = 3 * 1024 ** 3;
export const CORPUS_DATABASE_BUDGET = 4 * 1024 ** 3;

export const INDEX_LIMITS = {
  fileBytes: 256 * 1024,
  textBytes: 384 * 1024 * 1024,
  dailyReads: 100000,
  dailyWrites: 20000,
};

type LimitName =
  | "CAHIER_CORPUS_STORAGE_LIMIT"
  | "CAHIER_CORPUS_DATABASE_LIMIT"
  | "CAHIER_INDEX_TEXT_LIMIT"
  | "CAHIER_INDEX_DAILY_READ_LIMIT"
  | "CAHIER_INDEX_DAILY_WRITE_LIMIT";

export type CorpusLimitsEnvironment = Partial<Record<LimitName, string>>;

function limit(name: LimitName, value: string | undefined, fallback: number) {
  if (value === undefined || value === "") return fallback;
  const parsed = Number(value);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(parsed) || parsed <= 0)
    throw new Error(`${name}_INVALID`);
  return parsed;
}

export function configuredCorpusFileLimit(value?: string) {
  return limit("CAHIER_CORPUS_STORAGE_LIMIT", value, CORPUS_STORAGE_BUDGET);
}

export function configuredCorpusLimits(
  env: CorpusLimitsEnvironment | Record<string, string | undefined>,
) {
  return {
    storage: {
      files: configuredCorpusFileLimit(env.CAHIER_CORPUS_STORAGE_LIMIT),
      database: limit(
        "CAHIER_CORPUS_DATABASE_LIMIT",
        env.CAHIER_CORPUS_DATABASE_LIMIT,
        CORPUS_DATABASE_BUDGET,
      ),
    },
    index: {
      fileBytes: INDEX_LIMITS.fileBytes,
      textBytes: limit(
        "CAHIER_INDEX_TEXT_LIMIT",
        env.CAHIER_INDEX_TEXT_LIMIT,
        INDEX_LIMITS.textBytes,
      ),
      dailyReads: limit(
        "CAHIER_INDEX_DAILY_READ_LIMIT",
        env.CAHIER_INDEX_DAILY_READ_LIMIT,
        INDEX_LIMITS.dailyReads,
      ),
      dailyWrites: limit(
        "CAHIER_INDEX_DAILY_WRITE_LIMIT",
        env.CAHIER_INDEX_DAILY_WRITE_LIMIT,
        INDEX_LIMITS.dailyWrites,
      ),
    },
  };
}
