import { TransferError, ZIP_LIMIT } from "./library-transfer.ts";

// Production also enables global_fetch_strictly_public: DNS answers resolving
// to private networks are rejected by workerd, including rebinding attempts.
export async function downloadWorkFile(
  url: string,
  fetcher = fetch,
  limit = ZIP_LIMIT,
) {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new TransferError("INVALID_FILE_URL");
  }
  if (
    parsed.protocol !== "https:" ||
    parsed.username ||
    parsed.password ||
    parsed.hash ||
    parsed.port ||
    !parsed.hostname.includes(".") ||
    parsed.hostname.endsWith(".localhost") ||
    parsed.hostname.startsWith("[") ||
    /^[\d.]+$/.test(parsed.hostname)
  )
    throw new TransferError("INVALID_FILE_URL");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    const response = await fetcher(parsed.href, {
      redirect: "manual",
      signal: controller.signal,
    });
    if (response.status !== 200 || !response.body)
      throw new TransferError("FILE_DOWNLOAD_FAILED");
    if (Number(response.headers.get("content-length")) > limit)
      throw new TransferError("ARCHIVE_TOO_LARGE");
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) throw new TransferError("ARCHIVE_TOO_LARGE");
        chunks.push(value);
      }
    } finally {
      await reader.cancel();
    }
    return Buffer.concat(chunks);
  } catch (error) {
    // Signed URLs and response bodies never leave this function in an error.
    if (error instanceof TransferError) throw error;
    throw new TransferError("FILE_DOWNLOAD_FAILED");
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}
