// Failed attempts only: valid high-entropy keys stay usable behind shared
// proxies/NATs. Neither client-supplied forwarding headers nor user agents
// provide an identity. Bound memory and expire each client's fixed window.
export function loginLimit() {
  const clients = new Map<string, { count: number; expires: number }>();
  return (client: string, now = Date.now()) => {
    for (const [key, value] of clients)
      if (value.expires <= now) clients.delete(key);
    let bucket = clients.get(client);
    if (bucket && bucket.count >= 10) return false;
    if (!bucket) {
      if (clients.size >= 1024) clients.delete(clients.keys().next().value!);
      bucket = { count: 0, expires: now + 60000 };
      clients.set(client, bucket);
    }
    bucket.count++;
    return true;
  };
}
