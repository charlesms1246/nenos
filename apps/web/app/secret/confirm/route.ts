import { secret } from "../secret.ts";
export const POST = (request: Request) => secret(request, (b) => [`/orgs/${b.org}/seats/${b.seat}/confirm`, { action: b.action }]);
