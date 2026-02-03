// Wallet signature authentication helpers
// Uses nacl for Ed25519 signature verification (works in Node.js)

import { PublicKey } from "@solana/web3.js";
import nacl from "tweetnacl";
import bs58 from "bs58";

// Session-based auth: sign once, valid for 24 hours
const SESSION_VALIDITY_MS = 24 * 60 * 60 * 1000; // 24 hours

// For initial session creation, signature must be fresh
const SIGNATURE_VALIDITY_MS = 5 * 60 * 1000; // 5 minutes

export interface SignedMessage {
  message: string;
  signature: string; // base58 encoded
  publicKey: string; // wallet address
}

export interface SessionAuth {
  sessionId: string;
  walletAddress: string;
}

export const SESSION_VALIDITY = SESSION_VALIDITY_MS;

/**
 * Create a message to be signed by the wallet
 */
export function createAuthMessage(
  action: string,
  walletAddress: string,
  timestamp: number,
  nonce: string
): string {
  return `${action}:${walletAddress}:${timestamp}:${nonce}`;
}

/**
 * Verify a wallet signature
 * Returns true if the signature is valid and not expired
 */
export function verifyWalletSignature(
  signedMessage: SignedMessage,
  expectedAction: string,
  expectedWallet: string
): { valid: boolean; error?: string } {
  try {
    // Decode the signature from base58
    const signatureBytes = bs58.decode(signedMessage.signature);
    
    // Get the public key bytes
    const publicKey = new PublicKey(signedMessage.publicKey);
    const publicKeyBytes = publicKey.toBytes();

    // Verify the wallet matches
    if (signedMessage.publicKey !== expectedWallet) {
      return { valid: false, error: "Wallet address mismatch" };
    }

    // Verify the signature
    const messageBytes = new TextEncoder().encode(signedMessage.message);
    const isValid = nacl.sign.detached.verify(
      messageBytes,
      signatureBytes,
      publicKeyBytes
    );

    if (!isValid) {
      return { valid: false, error: "Invalid signature" };
    }

    // Parse and validate the message content
    const parts = signedMessage.message.split(":");
    if (parts.length < 4) {
      return { valid: false, error: "Invalid message format" };
    }

    const [action, walletAddress, timestampStr] = parts;

    // Verify action matches
    if (action !== expectedAction) {
      return { valid: false, error: "Action mismatch" };
    }

    // Verify wallet matches
    if (walletAddress !== expectedWallet) {
      return { valid: false, error: "Wallet mismatch in message" };
    }

    // Verify timestamp is not too old
    const timestamp = parseInt(timestampStr, 10);
    const now = Date.now();
    if (isNaN(timestamp) || now - timestamp > SIGNATURE_VALIDITY_MS) {
      return { valid: false, error: "Signature expired" };
    }

    // Verify timestamp is not in the future (with some tolerance)
    if (timestamp > now + 60000) {
      return { valid: false, error: "Signature timestamp in future" };
    }

    return { valid: true };
  } catch (error) {
    return { 
      valid: false, 
      error: error instanceof Error ? error.message : "Signature verification failed" 
    };
  }
}

/**
 * Verify signature and throw if invalid
 */
export function requireValidSignature(
  signedMessage: SignedMessage,
  expectedAction: string,
  expectedWallet: string
): void {
  const result = verifyWalletSignature(signedMessage, expectedAction, expectedWallet);
  if (!result.valid) {
    throw new Error(`Authentication failed: ${result.error}`);
  }
}

/**
 * Verify a session creation signature
 * The message should be "session:{walletAddress}:{timestamp}:{nonce}"
 */
export function verifySessionSignature(
  signedMessage: SignedMessage,
  expectedWallet: string
): { valid: boolean; error?: string } {
  return verifyWalletSignature(signedMessage, "session", expectedWallet);
}
