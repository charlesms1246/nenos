import { secret } from "../secret.ts";
export const POST = (request: Request) => secret(request, (b) => [`/orgs/${b.org}/seats/${b.seat}/${b.action}`, { message: b.message, signature: b.signature }]);
