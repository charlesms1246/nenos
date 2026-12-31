import { createDefaultRpcTransport, createSolanaRpcFromTransport, isSolanaError, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR, type Rpc, type RpcTransport, type SolanaRpcApi } from "@solana/kit";

const TRIES = 5;
const TIMEOUT = 20_000;

/**
 * A connection that waits and asks again when the node says "too many requests". Such a request was
 * never handled, so asking again is safe. A request without an answer ends after 20 seconds, so that it cannot hold up everything else.
 */
export function connect(url: string, transport: RpcTransport = createDefaultRpcTransport({ url })): Rpc<SolanaRpcApi> {
  const patient = async (request: Parameters<RpcTransport>[0]) => {
    for (let tried = 1; ; tried++) {
      try {
        return await transport({ ...request, signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT), ...(request.signal ? [request.signal] : [])]) });
      } catch (e) {
        if (tried >= TRIES || !isSolanaError(e, SOLANA_ERROR__RPC__TRANSPORT_HTTP_ERROR) || e.context.statusCode !== 429) throw e;
        // Public nodes say how many seconds to wait. The random part keeps many waiting requests from returning at once.
        const told = (Number(e.context.headers.get("retry-after")) || 0) * 1000; // some send a date: then only the random part counts
        await new Promise((done) => setTimeout(done, Math.min(told, 15_000) + 300 * 2 ** tried * (0.5 + Math.random())));
      }
    }
  };
  return createSolanaRpcFromTransport(patient as RpcTransport) as Rpc<SolanaRpcApi>;
}
