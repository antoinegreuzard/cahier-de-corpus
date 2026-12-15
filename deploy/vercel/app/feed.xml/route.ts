export function GET() {
  return new Response(null, {
    status: 410,
    headers: { "Cache-Control": "no-store" },
  });
}

export const HEAD = GET;
