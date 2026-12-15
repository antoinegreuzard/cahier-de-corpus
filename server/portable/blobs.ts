export interface PortableBlobStore {
  write(
    key: string,
    body: ReadableStream<Uint8Array>,
    size: number | null,
  ): Promise<void>;
  open(
    key: string,
    range?: { offset: number; length: number },
  ): Promise<ReadableStream<Uint8Array> | null>;
  remove(key: string): Promise<void>;
}
