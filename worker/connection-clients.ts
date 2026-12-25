// Hosted applications allowed to request consent. Both publish an OAuth client
// metadata document; self-declared names never grant access.
const clients = {
  "https://chatgpt.com/oauth/client.json": {
    app: "chatgpt",
    label: "Work",
    origin: "https://chatgpt.com",
  },
  "https://claude.ai/oauth/mcp-oauth-client-metadata": {
    app: "claude",
    label: "Claude",
    origin: "https://claude.ai",
  },
} as const;

export type ConnectionClient = (typeof clients)[keyof typeof clients];

export const connectionOrigins = Object.values(clients).map(
  (client) => client.origin,
);

export function connectionClient(
  id: string | null | undefined,
): ConnectionClient | undefined {
  return id && Object.hasOwn(clients, id)
    ? clients[id as keyof typeof clients]
    : undefined;
}
