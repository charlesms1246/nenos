// Vibed's sandbox loses payments and cards when two requests reach it at the same time, also when one only reads. This passes them on one after another.
// Only for the demo, where several programs share one test account. It keeps and logs nothing.
import { createServer } from "node:http";

export function createQueue(target: string) {
  let last: Promise<unknown> = Promise.resolve();
  return createServer(async (req, res) => {
    try {
      const body = Buffer.concat(await req.toArray());
      const pass = async () => {
        const headers: Record<string, string> = {};
        for (const name of ["authorization", "content-type", "idempotency-key"]) if (req.headers[name]) headers[name] = String(req.headers[name]);
        const answer = await fetch(target + req.url, { method: req.method, headers, ...(body.length && { body }), signal: AbortSignal.timeout(15_000) });
        return { status: answer.status, text: await answer.text() };
      };
      // Prices belong to no account.
      const turn = req.url === "/pricing" ? pass() : last.then(pass);
      if (req.url !== "/pricing") last = turn.catch(() => {});
      const { status, text } = await turn;
      res.writeHead(status, { "content-type": "application/json" }).end(text);
    } catch {
      res.writeHead(502, { "content-type": "application/json" }).end('{"error":{"code":"NO_ANSWER","message":"Vibed did not answer"}}');
    }
  });
}
