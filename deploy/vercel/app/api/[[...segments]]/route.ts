import { servePortableRequest } from "../../../runtime.ts";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = servePortableRequest;
export const HEAD = servePortableRequest;
export const POST = servePortableRequest;
export const PUT = servePortableRequest;
export const PATCH = servePortableRequest;
export const DELETE = servePortableRequest;
export const OPTIONS = servePortableRequest;
