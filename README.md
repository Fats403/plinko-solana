# Pinko Crypto (Solana Plinko)

Provably fair Plinko game built on Solana with a Convex backend and a custom canvas UI. Includes wallet auth, deposits, withdrawals, and server‑side game settlement.

## Features
- Provably fair server/client seed + nonce
- Solana wallet auth (sign once, play many)
- Deposits and withdrawals
- Canvas-based Plinko board with physics replay
- Configurable multipliers and bet limits

## Tech Stack
- Next.js + React
- Convex (database/actions)
- Solana Web3 + Wallet Adapter
- Tailwind CSS

## Getting Started
1. Install dependencies:
   - `npm install` (or `bun install`)
2. Configure environment:
   - `NEXT_PUBLIC_CONVEX_URL`
   - `NEXT_PUBLIC_SOLANA_RPC_URL` (optional)
   - `NEXT_PUBLIC_VAULT_ADDRESS`
   - `SOLANA_RPC_URL` (server-side, optional)
   - `VAULT_ADDRESS`
   - `PLATFORM_PRIVATE_KEY`
3. Run dev server:
   - `npm run dev`

## Notes
- This is a custodial demo: withdrawals are sent from `PLATFORM_PRIVATE_KEY`.
- Set production secrets securely and rotate keys regularly.
- Provably fair verification details are shown per result.