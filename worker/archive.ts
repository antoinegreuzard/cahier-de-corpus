const defaultArchiveObjectName = "cahier-de-corpus";

type ArchiveEnvironment = Env & { CAHIER_ARCHIVE_OBJECT_NAME?: string };

export function archive(env: ArchiveEnvironment) {
  return env.ARCHIVE.getByName(
    env.CAHIER_ARCHIVE_OBJECT_NAME || defaultArchiveObjectName,
  );
}
