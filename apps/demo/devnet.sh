#!/bin/sh
# Starts the whole site on this computer, against devnet, with the keys and the .env file of this folder. Open http://localhost:3700
# Vibed is a stand-in. With --sandbox it is Vibed's own sandbox, which holds no more than 50 cards for each account.
cd "$(dirname "$0")" || exit 1
if [ -f ../../.env ]; then set -a; . ../../.env; set +a; fi
[ "$1" = "--sandbox" ] || unset VIBED_API_KEY
[ -d ../web/.next ] || (cd ../web && npx next build)
SIGNER_KEY="$(cat ../../keys/devnet-service.json)" DEMO_KEY="$(cat ../../keys/demo-bank.json)" \
USDC_MINT=AE4KE6UtQam7D9Z82vqsa2b5cCY83DcBtGsqkLiuhVRe SOLANA_RPC_URL="${SOLANA_RPC_URL:-https://api.devnet.solana.com}" \
DATA="${DATA:-../../target/demo-data}" WORLDS_READY="${WORLDS_READY:-1}" TRUSTED_PROXIES=0 SITE_ADDRESS="http://localhost:${PORT:-3700}" PORT="${PORT:-3700}" INNER_PORTS=4700 HOST=127.0.0.1 exec node src/all.ts
