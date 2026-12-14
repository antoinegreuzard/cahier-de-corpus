import { botIdLogin } from "../../../lib/botid-login.ts";
export const runtime = "nodejs";
export const maxDuration = 30;
export function POST(request: Request) {
  return botIdLogin(request, "/api/admin/session");
}
