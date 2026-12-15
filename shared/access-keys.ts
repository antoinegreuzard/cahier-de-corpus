export type AccessKeyEnv = {
  CAHIER_ADMIN_TOKEN?: string;
  CAHIER_VIEWER_TOKEN?: string;
  MARIA_ADMIN_TOKEN?: string;
  MARIA_VIEWER_TOKEN?: string;
};

export function configuredAccessKeys(
  env: AccessKeyEnv | Record<string, string | undefined>,
) {
  return {
    adminToken: env.CAHIER_ADMIN_TOKEN || env.MARIA_ADMIN_TOKEN,
    readerToken: env.CAHIER_VIEWER_TOKEN || env.MARIA_VIEWER_TOKEN,
  };
}
