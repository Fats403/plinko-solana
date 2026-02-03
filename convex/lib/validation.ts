// Validation helpers for Convex functions

// Solana addresses are base58 encoded and 32-44 characters
const SOLANA_ADDRESS_REGEX = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidSolanaAddress(address: string): boolean {
  return SOLANA_ADDRESS_REGEX.test(address);
}

export function validateSolanaAddress(address: string, fieldName: string = "address"): void {
  if (!address || typeof address !== "string") {
    throw new Error(`${fieldName} is required`);
  }
  if (!isValidSolanaAddress(address)) {
    throw new Error(`Invalid ${fieldName} format`);
  }
}

export function validatePositiveNumber(value: number, fieldName: string = "value"): void {
  if (typeof value !== "number" || isNaN(value)) {
    throw new Error(`${fieldName} must be a number`);
  }
  if (value <= 0) {
    throw new Error(`${fieldName} must be positive`);
  }
  if (!isFinite(value)) {
    throw new Error(`${fieldName} must be finite`);
  }
}

export function validateBetAmount(amount: number, minBet: number = 1, maxBet: number = 100000): void {
  validatePositiveNumber(amount, "Bet amount");
  if (amount < minBet) {
    throw new Error(`Bet amount must be at least ${minBet}`);
  }
  if (amount > maxBet) {
    throw new Error(`Bet amount cannot exceed ${maxBet}`);
  }
}

export function validateWithdrawalAmount(amount: number, maxWithdrawal: number = 1000000): void {
  validatePositiveNumber(amount, "Withdrawal amount");
  if (amount > maxWithdrawal) {
    throw new Error(`Withdrawal amount cannot exceed ${maxWithdrawal}`);
  }
}

// Validate hex string (for seeds, signatures)
export function isValidHexString(str: string, expectedLength?: number): boolean {
  if (!/^[a-fA-F0-9]+$/.test(str)) {
    return false;
  }
  if (expectedLength !== undefined && str.length !== expectedLength) {
    return false;
  }
  return true;
}

// Validate transaction signature (base58, typically 88 characters)
const SIGNATURE_REGEX = /^[1-9A-HJ-NP-Za-km-z]{86,90}$/;

export function isValidTransactionSignature(signature: string): boolean {
  return SIGNATURE_REGEX.test(signature);
}
