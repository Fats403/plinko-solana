#!/usr/bin/env bash
set -euo pipefail

if ! command -v solana >/dev/null 2>&1; then
  echo "Solana CLI not found. Installing official Solana CLI..."
  sh -c "$(curl -sSfL https://release.solana.com/v1.18.20/install)"
  export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"
fi

if ! command -v solana >/dev/null 2>&1; then
  echo "Solana CLI still not found on PATH."
  echo "Add this to your shell profile and retry:"
  echo 'export PATH="$HOME/.local/share/solana/install/active_release/bin:$PATH"'
  exit 1
fi

if ! command -v bun >/dev/null 2>&1; then
  echo "bun is required to encode the private key. Please install bun first."
  exit 1
fi

KEYPAIR_PATH="${HOME}/.config/solana/pinko-devnet.json"

mkdir -p "$(dirname "$KEYPAIR_PATH")"
if [[ ! -f "$KEYPAIR_PATH" ]]; then
  solana-keygen new --outfile "$KEYPAIR_PATH" --no-passphrase --silent
fi

PUBKEY="$(solana-keygen pubkey "$KEYPAIR_PATH")"

BASE58_SECRET="$(KEYPAIR_PATH="$KEYPAIR_PATH" bun -e "import fs from 'fs'; import bs58 from 'bs58'; const kp=JSON.parse(fs.readFileSync(process.env.KEYPAIR_PATH,'utf8')); console.log(bs58.encode(Uint8Array.from(kp)));" )"

echo "== Solana Devnet Keys =="
echo "VAULT_ADDRESS=${PUBKEY}"
echo "PLATFORM_PRIVATE_KEY=${BASE58_SECRET}"
echo ""

echo "Airdropping 2 SOL on devnet..."
solana airdrop 2 "$PUBKEY" --url https://api.devnet.solana.com || true

echo ""
echo "Add to .env.local (frontend):"
echo "NEXT_PUBLIC_SOLANA_RPC_URL=https://api.devnet.solana.com"
echo "NEXT_PUBLIC_VAULT_ADDRESS=${PUBKEY}"
echo ""
echo "Add to Convex envs (backend):"
echo "SOLANA_RPC_URL=https://api.devnet.solana.com"
echo "VAULT_ADDRESS=${PUBKEY}"
echo "PLATFORM_PRIVATE_KEY=${BASE58_SECRET}"
