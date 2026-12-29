const maximumClients = 1024;

// Callers supply a trusted identity. Expire each client's fixed window and
// cap memory for long-lived processes and Durable Objects. Pass `count: false`
// to consult a quota without using it.
export function requestLimit(maximum: number, windowMs = 60_000) {
  const clients = new Map<string, { count: number; expires: number }>();
  return (client: string, now = Date.now(), { count = true } = {}) => {
    let bucket = clients.get(client);
    if (!count)
      return !bucket || bucket.expires <= now || bucket.count < maximum;
    if (!bucket || bucket.expires <= now) {
      if (!bucket && clients.size >= maximumClients) {
        for (const [key, value] of clients)
          if (value.expires <= now) clients.delete(key);
        if (clients.size >= maximumClients)
          clients.delete(clients.keys().next().value!);
      }
      bucket = { count: 0, expires: now + windowMs };
      clients.set(client, bucket);
    }
    if (bucket.count >= maximum) return false;
    bucket.count++;
    return true;
  };
}

export function loginLimit() {
  // Keep the tighter limit specific to failed attempts so valid keys remain
  // usable after ordinary failed attempts behind a shared proxy or NAT.
  return requestLimit(10);
}
