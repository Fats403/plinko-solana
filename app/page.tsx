"use client";

import React, { useEffect, useRef, useState, useCallback } from "react";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { WalletMultiButton } from "@solana/wallet-adapter-react-ui";
import {
  LAMPORTS_PER_SOL,
  PublicKey,
  SystemProgram,
  Transaction,
} from "@solana/web3.js";
import { useAction, useMutation, useQuery } from "convex/react";
import { api } from "../convex/_generated/api";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "../components/ui/dialog";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";

// ============================================================================
// GAME CONFIGURATION
// ============================================================================
const ROWS = 12;
const SLOTS = 9;
const MULTIPLIERS = [5, 2, 1, 0.5, 0.2, 0.5, 1, 2, 5];

// Canvas dimensions
const CANVAS_WIDTH = 480;
const CANVAS_HEIGHT = 560;
const PEG_RADIUS = 4;
const BALL_RADIUS = 7;
const PEG_GAP = 36;
const ROW_GAP = 35;
const TOP_PADDING = 50;

// Slot area
const SLOT_AREA_TOP = TOP_PADDING + ROWS * ROW_GAP + 12;
const SLOT_WIDTH = CANVAS_WIDTH / SLOTS;

// Physics constants
const GRAVITY = 0.28;
const BOUNCE = 0.7;
const FRICTION = 0.99;

// Slot colors (green edges = high multiplier, red center = low)
const SLOT_COLORS = [
  "#22c55e", "#84cc16", "#eab308", "#f97316", "#ef4444",
  "#f97316", "#eab308", "#84cc16", "#22c55e",
];

// Animation timing (ms) - keeps drop duration consistent across devices
const BALL_DROP_DURATION_MS = 2000;

// ============================================================================
// TYPES
// ============================================================================
type Point = { x: number; y: number };

interface SimulatedPath {
  positions: Point[];
  finalSlot: number;
}

interface GameResult {
  slot: number;
  payoutTokens: number;
  profitTokens: number;
  multiplier: number;
  serverSeedHash: string;
  serverSeed: string;
  clientSeed: string;
  nonce: number;
  wasPrecommitted: boolean;
}

// ============================================================================
// PEG LAYOUT
// ============================================================================
const createPegLayout = (): Point[][] => {
  const pegs: Point[][] = [];
  const centerX = CANVAS_WIDTH / 2;

  for (let row = 0; row < ROWS; row++) {
    const pegsInRow = row + 3;
    const rowWidth = (pegsInRow - 1) * PEG_GAP;
    const startX = centerX - rowWidth / 2;
    const y = TOP_PADDING + row * ROW_GAP;

    const rowPegs: Point[] = [];
    for (let col = 0; col < pegsInRow; col++) {
      rowPegs.push({ x: startX + col * PEG_GAP, y });
    }
    pegs.push(rowPegs);
  }

  return pegs;
};

const PEGS = createPegLayout();

// Drop zone - always between the top 3 pegs
const DROP_ZONE_LEFT = PEGS[0][0].x + PEG_GAP * 0.25;
const DROP_ZONE_RIGHT = PEGS[0][2].x - PEG_GAP * 0.25;
const DROP_ZONE_WIDTH = DROP_ZONE_RIGHT - DROP_ZONE_LEFT;

// ============================================================================
// SEEDED RANDOM NUMBER GENERATOR
// ============================================================================
const mulberry32 = (seed: number) => {
  return () => {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

// ============================================================================
// PHYSICS SIMULATION - Pure physics, no manipulation
// ============================================================================
const simulateDrop = (seed: number): SimulatedPath => {
  const rand = mulberry32(seed);
  const positions: Point[] = [];

  // Start within drop zone (between top 3 pegs)
  const startX = DROP_ZONE_LEFT + rand() * DROP_ZONE_WIDTH;
  let x = startX;
  let y = TOP_PADDING - 20;
  let vx = (rand() - 0.5) * 0.4;
  let vy = 0;

  positions.push({ x, y });

  const maxFrames = 500;
  let frame = 0;

  while (y < SLOT_AREA_TOP + 10 && frame < maxFrames) {
    vy += GRAVITY;
    vx *= FRICTION;
    x += vx;
    y += vy;

    // Peg collisions
    for (const row of PEGS) {
      for (const peg of row) {
        const dx = x - peg.x;
        const dy = y - peg.y;
        const dist = Math.sqrt(dx * dx + dy * dy);
        const minDist = BALL_RADIUS + PEG_RADIUS;

        if (dist < minDist && dist > 0) {
          const nx = dx / dist;
          const ny = dy / dist;
          const overlap = minDist - dist;

          x += nx * overlap * 1.05;
          y += ny * overlap * 1.05;

          const dot = vx * nx + vy * ny;
          vx = (vx - 2 * dot * nx) * BOUNCE;
          vy = (vy - 2 * dot * ny) * BOUNCE;

          // Random bounce variation (the essence of Plinko)
          vx += (rand() - 0.5) * 0.5;

          if (vy < 0.3) vy = 0.3;
        }
      }
    }

    // Wall collisions
    if (x < 15) { x = 15; vx = Math.abs(vx) * 0.4; }
    if (x > CANVAS_WIDTH - 15) { x = CANVAS_WIDTH - 15; vx = -Math.abs(vx) * 0.4; }

    positions.push({ x, y });
    frame++;
  }

  const finalSlot = Math.max(0, Math.min(SLOTS - 1, Math.floor(x / SLOT_WIDTH)));
  return { positions, finalSlot };
};

// ============================================================================
// PATH CACHE - Categorized by which slot they NATURALLY land in
// ============================================================================
type PathCache = Map<number, SimulatedPath[]>;

const buildPathCache = (): PathCache => {
  const cache: PathCache = new Map();
  for (let i = 0; i < SLOTS; i++) {
    cache.set(i, []);
  }

  // Generate many paths and categorize by natural landing slot
  const pathsPerSlot = 40;
  let seed = 1;
  let totalAttempts = 0;
  const maxAttempts = 5000;

  // Keep generating until we have enough for each slot or hit max attempts
  while (totalAttempts < maxAttempts) {
    const path = simulateDrop(seed);
    const slotPaths = cache.get(path.finalSlot)!;
    
    if (slotPaths.length < pathsPerSlot) {
      slotPaths.push(path);
    }

    // Check if we have enough for all slots
    let allFull = true;
    for (let i = 0; i < SLOTS; i++) {
      if (cache.get(i)!.length < Math.min(pathsPerSlot, 5)) {
        allFull = false;
        break;
      }
    }
    if (allFull && totalAttempts > 500) break;

    seed++;
    totalAttempts++;
  }

  return cache;
};

// Generate a path for a specific slot on-demand
const findPathForSlot = (targetSlot: number, startSeed: number): SimulatedPath => {
  let seed = startSeed;
  for (let i = 0; i < 2000; i++) {
    const path = simulateDrop(seed);
    if (path.finalSlot === targetSlot) {
      return path;
    }
    seed++;
  }
  // Fallback - shouldn't happen but return any path
  return simulateDrop(startSeed);
};

// ============================================================================
// MAIN COMPONENT
// ============================================================================
// Ball instance for tracking multiple balls
interface BallInstance {
  id: number;
  position: Point;
  finalSlot: number;
  finished: boolean;
}

let ballIdCounter = 0;

export default function PlinkoGame() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pathCacheRef = useRef<PathCache | null>(null);
  const animationFrameRef = useRef<number>(0);
  // Track multiple balls
  const activeBallsRef = useRef<Map<number, BallInstance>>(new Map());
  const audioContextRef = useRef<AudioContext | null>(null);

  const { publicKey, sendTransaction, signMessage } = useWallet();
  const { connection } = useConnection();
  const walletAddress = publicKey?.toBase58() ?? null;

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const apiAny = api as any;
  const config = useQuery(apiAny.system.getConfig, {});
  const user = useQuery(
    apiAny.users.getByWallet,
    walletAddress ? { walletAddress } : "skip"
  );

  const getOrCreate = useMutation(apiAny.users.getOrCreate);
  const createPendingDeposit = useMutation(apiAny.deposits.createPendingDeposit);
  const requestWithdrawal = useAction(apiAny.withdrawalsAction.requestWithdrawal);
  const playGame = useAction(apiAny.gamesAction.play);
  const createSession = useAction(apiAny.sessionsAction.createSession);

  // Session state - sign once, play many
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [isCreatingSession, setIsCreatingSession] = useState(false);
  const [sessionAttempted, setSessionAttempted] = useState(false);

  // Helper to create signed auth message for session creation
  const createSignedMessage = useCallback(async () => {
    if (!publicKey || !signMessage) {
      throw new Error("Wallet not connected or doesn't support signing");
    }
    
    const timestamp = Date.now();
    const nonce = crypto.randomUUID();
    const message = `session:${publicKey.toBase58()}:${timestamp}:${nonce}`;
    const messageBytes = new TextEncoder().encode(message);
    
    // Sign the message with the wallet
    const signature = await signMessage(messageBytes);
    
    // Convert signature to base58
    const bs58Chars = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    let signatureBase58 = "";
    let num = BigInt(0);
    for (const byte of signature) {
      num = num * BigInt(256) + BigInt(byte);
    }
    if (num === BigInt(0)) {
      signatureBase58 = "1";
    } else {
      while (num > 0) {
        signatureBase58 = bs58Chars[Number(num % BigInt(58))] + signatureBase58;
        num = num / BigInt(58);
      }
    }
    // Add leading '1's for leading zero bytes
    for (const byte of signature) {
      if (byte === 0) signatureBase58 = "1" + signatureBase58;
      else break;
    }
    
    return {
      message,
      signature: signatureBase58,
      publicKey: publicKey.toBase58(),
    };
  }, [publicKey, signMessage]);

  // Create session when wallet connects (sign once)
  const initializeSession = useCallback(async () => {
    if (!publicKey || !signMessage || sessionId || isCreatingSession || sessionAttempted) return;
    
    setIsCreatingSession(true);
    setSessionAttempted(true);
    try {
      const signedMessage = await createSignedMessage();
      const result = await createSession({ signedMessage });
      setSessionId(result.sessionId);
      console.log("Session created:", result.sessionId);
    } catch (error) {
      console.error("Failed to create session:", error);
      setStatusMessage("Please sign to authenticate your wallet");
    } finally {
      setIsCreatingSession(false);
    }
  }, [publicKey, signMessage, sessionId, isCreatingSession, sessionAttempted, createSignedMessage, createSession]);

  const [isMounted, setIsMounted] = useState(false);
  const [isReady, setIsReady] = useState(false);
  // Track number of active balls instead of boolean
  const [activeBalls, setActiveBalls] = useState(0);
  const [lastResult, setLastResult] = useState<GameResult | null>(null);
  const [activeSlot, setActiveSlot] = useState<number | null>(null);
  const [displayBalance, setDisplayBalance] = useState<number | null>(null);
  const [hashVerified, setHashVerified] = useState<boolean | null>(null);
  const [soundEnabled, setSoundEnabled] = useState(true);

  const [depositOpen, setDepositOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);
  const [depositAmount, setDepositAmount] = useState("0.1");
  const [depositStatus, setDepositStatus] = useState("");
  const [depositError, setDepositError] = useState("");
  const [withdrawAmount, setWithdrawAmount] = useState("");
  const [withdrawStatus, setWithdrawStatus] = useState("");
  const [withdrawError, setWithdrawError] = useState("");
  const [betAmount, setBetAmount] = useState("100");
  const [statusMessage, setStatusMessage] = useState("");
  const [isProcessingDeposit, setIsProcessingDeposit] = useState(false);
  const [isProcessingWithdraw, setIsProcessingWithdraw] = useState(false);

  // Convert technical errors to user-friendly messages
  const getUserFriendlyError = useCallback((error: unknown): string => {
    const message = error instanceof Error ? error.message : String(error);
    
    // Rate limiting
    const rateLimitMatch = message.match(/Rate limited.*?(\d+)\s*seconds/i);
    if (rateLimitMatch) {
      return `Slow down! Try again in ${rateLimitMatch[1]}s`;
    }
    if (message.includes("Rate limited")) {
      return "Too many requests. Please wait a moment.";
    }
    
    // Balance issues
    if (message.includes("Insufficient") || message.includes("insufficient")) {
      return "Not enough tokens";
    }
    
    // Session issues
    if (message.includes("Session not found") || message.includes("Session expired")) {
      setSessionId(null);
      setSessionAttempted(false);
      return "Session expired. Click to reconnect.";
    }
    if (message.includes("Authentication failed")) {
      return "Please sign to authenticate";
    }
    
    // Validation errors
    if (message.includes("Minimum bet")) {
      return message; // Already user-friendly
    }
    if (message.includes("Maximum bet") || message.includes("cannot exceed")) {
      return message;
    }
    if (message.includes("must be positive")) {
      return "Enter a valid amount";
    }
    
    // Network errors
    if (message.includes("fetch") || message.includes("network") || message.includes("Network")) {
      return "Connection error. Please try again.";
    }
    
    // Wallet errors
    if (message.includes("User rejected")) {
      return "Cancelled";
    }
    
    // Generic fallback - don't expose internal details
    console.error("Game error:", message);
    return "Something went wrong. Please try again.";
  }, []);

  const getAudioContext = useCallback(() => {
    if (!soundEnabled) return null;
    if (!audioContextRef.current) {
      audioContextRef.current = new AudioContext();
    }
    if (audioContextRef.current.state === "suspended") {
      void audioContextRef.current.resume();
    }
    return audioContextRef.current;
  }, [soundEnabled]);

  const playTone = useCallback((type: "drop" | "win" | "lose") => {
    const audioContext = getAudioContext();
    if (!audioContext) return;

    const now = audioContext.currentTime;
    const oscillator = audioContext.createOscillator();
    const gain = audioContext.createGain();

    oscillator.type = type === "lose" ? "triangle" : "sine";
    if (type === "drop") {
      oscillator.frequency.setValueAtTime(520, now);
      oscillator.frequency.exponentialRampToValueAtTime(220, now + 0.18);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.12, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.2);
    } else if (type === "win") {
      oscillator.frequency.setValueAtTime(660, now);
      oscillator.frequency.exponentialRampToValueAtTime(990, now + 0.2);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.18, now + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);
    } else {
      oscillator.frequency.setValueAtTime(240, now);
      oscillator.frequency.exponentialRampToValueAtTime(140, now + 0.25);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.14, now + 0.03);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.3);
    }

    oscillator.connect(gain);
    gain.connect(audioContext.destination);
    oscillator.start(now);
    oscillator.stop(now + 0.4);
  }, [getAudioContext]);

  const sha256Hex = useCallback(async (input: string) => {
    if (!crypto?.subtle) return null;
    const data = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest("SHA-256", data.buffer as ArrayBuffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  }, []);

  // Sync display balance with server balance (when no balls are dropping)
  useEffect(() => {
    if (activeBalls === 0 && user?.tokenBalance !== undefined) {
      setDisplayBalance(user.tokenBalance);
    }
  }, [user?.tokenBalance, activeBalls]);

  useEffect(() => {
    if (!lastResult) {
      setHashVerified(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      const hash = await sha256Hex(lastResult.serverSeed);
      if (!cancelled) {
        setHashVerified(hash ? hash === lastResult.serverSeedHash : null);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [lastResult, sha256Hex]);

  // ============================================================================
  // CANVAS RENDERING
  // ============================================================================
  const render = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Background
    ctx.fillStyle = "#0c0f14";
    ctx.fillRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

    // Drop zone indicator
    ctx.fillStyle = "rgba(251, 191, 36, 0.08)";
    ctx.beginPath();
    ctx.moveTo(DROP_ZONE_LEFT - 10, 5);
    ctx.lineTo(DROP_ZONE_RIGHT + 10, 5);
    ctx.lineTo(CANVAS_WIDTH / 2 + 3, TOP_PADDING - 12);
    ctx.lineTo(CANVAS_WIDTH / 2 - 3, TOP_PADDING - 12);
    ctx.closePath();
    ctx.fill();

    // Pegs
    for (const row of PEGS) {
      for (const peg of row) {
        // Subtle glow
        const glow = ctx.createRadialGradient(peg.x, peg.y, 0, peg.x, peg.y, PEG_RADIUS * 2);
        glow.addColorStop(0, "rgba(148, 163, 184, 0.12)");
        glow.addColorStop(1, "transparent");
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(peg.x, peg.y, PEG_RADIUS * 2, 0, Math.PI * 2);
        ctx.fill();

        // Peg body
        ctx.fillStyle = "#94a3b8";
        ctx.beginPath();
        ctx.arc(peg.x, peg.y, PEG_RADIUS, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Slots
    const slotHeight = CANVAS_HEIGHT - SLOT_AREA_TOP - 6;
    for (let i = 0; i < SLOTS; i++) {
      const x = i * SLOT_WIDTH + 2;
      const w = SLOT_WIDTH - 4;
      const isActive = activeSlot === i;

      ctx.fillStyle = isActive ? SLOT_COLORS[i] : `${SLOT_COLORS[i]}40`;
      ctx.beginPath();
      ctx.roundRect(x, SLOT_AREA_TOP, w, slotHeight, 5);
      ctx.fill();

      if (!isActive) {
        ctx.strokeStyle = `${SLOT_COLORS[i]}60`;
        ctx.lineWidth = 1;
        ctx.stroke();
      }

      ctx.fillStyle = isActive ? "#000" : "#fff";
      ctx.font = "bold 11px system-ui, sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(`${MULTIPLIERS[i]}x`, x + w / 2, SLOT_AREA_TOP + slotHeight / 2);
    }

    // Draw all active balls
    for (const ball of activeBallsRef.current.values()) {
      const pos = ball.position;
      
      // Glow
      const ballGlow = ctx.createRadialGradient(pos.x, pos.y, 0, pos.x, pos.y, BALL_RADIUS * 2);
      ballGlow.addColorStop(0, "rgba(251, 191, 36, 0.5)");
      ballGlow.addColorStop(1, "transparent");
      ctx.fillStyle = ballGlow;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, BALL_RADIUS * 2, 0, Math.PI * 2);
      ctx.fill();

      // Ball body
      const grad = ctx.createRadialGradient(
        pos.x - BALL_RADIUS * 0.3, pos.y - BALL_RADIUS * 0.3, 0,
        pos.x, pos.y, BALL_RADIUS
      );
      grad.addColorStop(0, "#fde047");
      grad.addColorStop(0.6, "#fbbf24");
      grad.addColorStop(1, "#f59e0b");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(pos.x, pos.y, BALL_RADIUS, 0, Math.PI * 2);
      ctx.fill();
    }

    animationFrameRef.current = requestAnimationFrame(render);
  }, [activeSlot]);

  // ============================================================================
  // INITIALIZATION
  // ============================================================================
  useEffect(() => {
    setIsMounted(true);
  }, []);

  useEffect(() => {
    if (!walletAddress) {
      // Clear session when wallet disconnects
      setSessionId(null);
      setSessionAttempted(false);
      return;
    }
    void getOrCreate({ walletAddress });
  }, [walletAddress, getOrCreate]);

  // Create session when wallet connects (only once per connection)
  useEffect(() => {
    if (walletAddress && !sessionId && !isCreatingSession && !sessionAttempted && signMessage) {
      void initializeSession();
    }
  }, [walletAddress, sessionId, isCreatingSession, sessionAttempted, signMessage, initializeSession]);

  // Build path cache
  useEffect(() => {
    if (!isMounted) return;
    const timer = setTimeout(() => {
      pathCacheRef.current = buildPathCache();
      setIsReady(true);
    }, 50);
    return () => clearTimeout(timer);
  }, [isMounted]);

  // Start render loop
  useEffect(() => {
    if (!isMounted || !canvasRef.current) return;

    const canvas = canvasRef.current;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = CANVAS_WIDTH * dpr;
    canvas.height = CANVAS_HEIGHT * dpr;
    const ctx = canvas.getContext("2d");
    if (ctx) ctx.scale(dpr, dpr);

    animationFrameRef.current = requestAnimationFrame(render);
    return () => cancelAnimationFrame(animationFrameRef.current);
  }, [isMounted, render]);

  // ============================================================================
  // BALL ANIMATION - Pure replay of recorded physics, supports multiple balls
  // ============================================================================
  const animateBall = useCallback((path: SimulatedPath): Promise<void> => {
    return new Promise((resolve) => {
      const { positions, finalSlot } = path;
      let startTime: number | null = null;
      
      // Create unique ball instance
      const ballId = ++ballIdCounter;
      const ball: BallInstance = {
        id: ballId,
        position: positions[0],
        finalSlot,
        finished: false,
      };
      activeBallsRef.current.set(ballId, ball);

      const animate = (timestamp: number) => {
        if (startTime === null) startTime = timestamp;
        const elapsed = timestamp - startTime;
        const progress = Math.min(1, elapsed / BALL_DROP_DURATION_MS);
        const index = Math.min(
          positions.length - 1,
          Math.floor(progress * positions.length)
        );

        if (progress >= 1) {
          // Animation complete - show final position briefly
          ball.position = positions[positions.length - 1];
          ball.finished = true;
          setActiveSlot(finalSlot);
          
          setTimeout(() => {
            // Remove this ball from active balls
            activeBallsRef.current.delete(ballId);
            // Only clear active slot if no other balls are near the end
            const remainingBalls = Array.from(activeBallsRef.current.values());
            if (!remainingBalls.some(b => b.finished)) {
              setActiveSlot(null);
            }
            resolve();
          }, 400);
          return;
        }

        // Pure replay - no modification of position
        ball.position = positions[index];
        requestAnimationFrame(animate);
      };

      requestAnimationFrame(animate);
    });
  }, []);

  // ============================================================================
  // GAME ACTIONS
  // ============================================================================
  const generateClientSeed = () => {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    return Array.from(bytes).map((b) => b.toString(16).padStart(2, "0")).join("");
  };

  const handlePlay = async () => {
    if (!walletAddress) {
      setStatusMessage("Connect your wallet first.");
      return;
    }
    if (!sessionId) {
      // Try to create session if not exists (reset sessionAttempted to allow retry)
      if (!isCreatingSession) {
        setStatusMessage("Authenticating... Please sign the message.");
        setSessionAttempted(false); // Allow retry
        void initializeSession();
      }
      return;
    }
    if (!isReady || !pathCacheRef.current) return;

    const bet = Number(betAmount);
    if (!bet || bet <= 0) {
      setStatusMessage("Enter a valid bet amount.");
      return;
    }

    // Check balance before betting
    const currentBalance = displayBalance ?? 0;
    if (bet > currentBalance) {
      setStatusMessage("Insufficient balance.");
      return;
    }

    // Allow multiple concurrent balls - just increment counter
    setActiveBalls(prev => prev + 1);
    setStatusMessage("");

    // Optimistically deduct bet from display
    setDisplayBalance(prev => (prev ?? 0) - bet);

    try {
      playTone("drop");
      // Get result from server using session (no signing needed!)
      const result = await playGame({
        walletAddress,
        betAmountTokens: bet,
        clientSeed: generateClientSeed(),
        sessionId,
      });

      const targetSlot = result.resultSlot;

      // Get a path that NATURALLY lands in the target slot
      let path: SimulatedPath | undefined;
      const cachedPaths = pathCacheRef.current.get(targetSlot);
      
      if (cachedPaths && cachedPaths.length > 0) {
        // Pick random path from cache
        const idx = Math.floor(Math.random() * cachedPaths.length);
        path = cachedPaths[idx];
      } else {
        // Generate one on-the-fly
        path = findPathForSlot(targetSlot, Date.now());
      }

      // Animate the ball (pure physics replay)
      await animateBall(path);

      // Add winnings to display balance (bet was already deducted)
      setDisplayBalance(prev => (prev ?? 0) + result.payoutTokens);

      setLastResult({
        slot: targetSlot,
        payoutTokens: result.payoutTokens,
        profitTokens: result.profitTokens,
        multiplier: result.multiplier,
        serverSeedHash: result.serverSeedHash,
        serverSeed: result.serverSeed,
        clientSeed: result.clientSeed,
        nonce: result.nonce,
        wasPrecommitted: result.wasPrecommitted,
      });

      playTone(result.profitTokens > 0 ? "win" : "lose");
    } catch (error) {
      // Restore bet on error
      setDisplayBalance(prev => (prev ?? 0) + bet);
      const errorMsg = getUserFriendlyError(error);
      setStatusMessage(errorMsg);
      // Auto-clear error after 3 seconds
      setTimeout(() => setStatusMessage(prev => prev === errorMsg ? "" : prev), 3000);
    } finally {
      // Decrement active balls counter
      setActiveBalls(prev => Math.max(0, prev - 1));
    }
  };

  const handleDeposit = async () => {
    if (!publicKey || !walletAddress) {
      setDepositError("Connect your wallet first.");
      return;
    }

    const vault = process.env.NEXT_PUBLIC_VAULT_ADDRESS;
    if (!vault) {
      setDepositError("Missing vault address.");
      return;
    }

    const amount = Number(depositAmount);
    if (!amount || amount <= 0) {
      setDepositError("Enter a valid amount.");
      return;
    }

    setIsProcessingDeposit(true);
    setDepositError("");
    setDepositStatus("Sending...");

    try {
      const tx = new Transaction().add(
        SystemProgram.transfer({
          fromPubkey: publicKey,
          toPubkey: new PublicKey(vault),
          lamports: Math.round(amount * LAMPORTS_PER_SOL),
        })
      );

      const sig = await sendTransaction(tx, connection);
      await connection.confirmTransaction(sig, "confirmed");
      await createPendingDeposit({ walletAddress, signature: sig, amountSOL: amount });
      setDepositStatus("Deposit submitted!");
    } catch (error) {
      setDepositError(getUserFriendlyError(error));
    } finally {
      setIsProcessingDeposit(false);
    }
  };

  const handleWithdraw = async () => {
    if (!walletAddress) {
      setWithdrawError("Connect your wallet first.");
      return;
    }
    if (!sessionId) {
      setWithdrawError("Please authenticate first (refresh and sign the message).");
      return;
    }

    const amount = Number(withdrawAmount);
    if (!amount || amount <= 0) {
      setWithdrawError("Enter a valid amount.");
      return;
    }

    const currentBalance = displayBalance ?? 0;
    if (amount > currentBalance) {
      setWithdrawError("Insufficient balance.");
      return;
    }

    setIsProcessingWithdraw(true);
    setWithdrawError("");
    setWithdrawStatus("Processing withdrawal...");

    try {
      // Call the withdrawal action using session (no signing needed!)
      await requestWithdrawal({
        walletAddress,
        amountTokens: amount,
        destinationAddress: walletAddress,
        sessionId,
      });
      
      setWithdrawStatus("Withdrawal complete!");
      setWithdrawAmount("");
      // Update display balance
      setDisplayBalance(currentBalance - amount);
    } catch (error) {
      setWithdrawError(getUserFriendlyError(error));
      setWithdrawStatus("");
    } finally {
      setIsProcessingWithdraw(false);
    }
  };

  if (!isMounted) return null;

  const solPrice = config?.solPriceUSD ?? 0;
  const tokenValue = config?.tokenValueUSD ?? 0.01;
  const estimatedTokens = Number(depositAmount) > 0 && solPrice > 0
    ? (Number(depositAmount) * solPrice) / tokenValue
    : 0;

  const networkLabel = connection.rpcEndpoint.includes("devnet")
    ? "Devnet"
    : connection.rpcEndpoint.includes("testnet")
    ? "Testnet"
    : "Mainnet";

  const shownBalance = displayBalance ?? user?.tokenBalance ?? 0;

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-950 to-slate-900 text-white">
      {/* Header */}
      <header className="flex items-center justify-between px-6 py-3 border-b border-white/10 bg-slate-900/50 backdrop-blur">
      <div className="flex items-center gap-2">
        <h1 className="text-xl font-bold bg-gradient-to-r from-amber-400 to-orange-500 bg-clip-text text-transparent">
          Solana Plinko
        </h1>
        <span className="px-3 py-1 text-xs rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
            {networkLabel}
          </span>
          </div>
        <div className="flex items-center gap-4">
        <Dialog open={depositOpen} onOpenChange={setDepositOpen}>
            <DialogTrigger asChild>
              <Button variant="ghost" size="sm">Deposit</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Deposit SOL</DialogTitle>
              </DialogHeader>
              <div className="space-y-4">
                <p className="text-sm text-slate-400">
                  SOL Price: {solPrice > 0 ? `$${solPrice.toFixed(2)}` : "Loading..."}
                </p>
                <Input
                  type="number"
                  min="0"
                  step="0.01"
                  value={depositAmount}
                  onChange={(e) => setDepositAmount(e.target.value)}
                  placeholder="Amount in SOL"
                />
                <p className="text-sm text-slate-500">
                  ≈ {estimatedTokens > 0 ? estimatedTokens.toFixed(2) : "—"} tokens
                </p>
                <Button onClick={handleDeposit} disabled={isProcessingDeposit} className="w-full">
                  {isProcessingDeposit ? "Processing..." : "Confirm Deposit"}
                </Button>
                {depositError && <p className="text-sm text-red-400">{depositError}</p>}
                {depositStatus && !depositError && <p className="text-sm text-green-400">{depositStatus}</p>}
              </div>
            </DialogContent>
          </Dialog>

          <Dialog open={withdrawOpen} onOpenChange={(open) => {
            setWithdrawOpen(open);
            if (!open) {
              setWithdrawError("");
              setWithdrawStatus("");
            }
          }}>
            <DialogTrigger asChild>
              <Button variant="ghost" size="sm">Withdraw</Button>
            </DialogTrigger>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Withdraw Tokens</DialogTitle>
              </DialogHeader>
              {(() => {
                const withdrawTokens = Number(withdrawAmount) || 0;
                const solRate = config?.solToTokensRate || 0;
                const minWithdrawSOL = config?.minWithdrawalSOL || 0.1;
                const minWithdrawTokens = solRate > 0 ? minWithdrawSOL * solRate : 0;
                const withdrawSOL = solRate > 0 ? withdrawTokens / solRate : 0;
                
                const hasEnoughBalance = withdrawTokens > 0 && withdrawTokens <= shownBalance;
                const meetsMinimum = withdrawTokens >= minWithdrawTokens;
                const canWithdraw = hasEnoughBalance && meetsMinimum && withdrawTokens > 0;

                return (
                  <div className="space-y-4">
                    {/* Balance info */}
                    <div className="flex justify-between items-center p-3 rounded-lg bg-white/5">
                      <span className="text-sm text-slate-400">Available Balance</span>
                      <span className="font-semibold text-amber-400">{shownBalance.toFixed(2)} tokens</span>
                    </div>

                    {/* Minimum info */}
                    <div className="flex justify-between items-center p-3 rounded-lg bg-white/5">
                      <span className="text-sm text-slate-400">Minimum Withdrawal</span>
                      <span className="text-sm text-slate-300">
                        {minWithdrawTokens > 0 ? `${minWithdrawTokens.toFixed(0)} tokens` : "Loading..."}
                        <span className="text-slate-500 ml-1">({minWithdrawSOL} SOL)</span>
                      </span>
                    </div>

                    {/* Input */}
                    <div>
                      <label className="block text-sm text-slate-400 mb-2">Amount to withdraw</label>
                      <Input
                        type="number"
                        min="1"
                        value={withdrawAmount}
                        onChange={(e) => {
                          setWithdrawAmount(e.target.value);
                          setWithdrawError("");
                          setWithdrawStatus("");
                        }}
                        placeholder="Enter token amount"
                        className={withdrawTokens > 0 ? (canWithdraw ? "border-green-500/50" : "border-red-500/50") : ""}
                      />
                    </div>

                    {/* Conversion display */}
                    {withdrawTokens > 0 && (
                      <div className={`p-3 rounded-lg border ${canWithdraw ? "bg-green-500/10 border-green-500/30" : "bg-red-500/10 border-red-500/30"}`}>
                        <div className="flex justify-between items-center">
                          <span className="text-sm text-slate-400">You will receive</span>
                          <span className={`font-semibold ${canWithdraw ? "text-green-400" : "text-red-400"}`}>
                            {withdrawSOL > 0 ? `~${withdrawSOL.toFixed(6)} SOL` : "—"}
                          </span>
                        </div>
                        {!canWithdraw && (
                          <p className="text-xs text-red-400 mt-2">
                            {!hasEnoughBalance && withdrawTokens > shownBalance && "Insufficient balance"}
                            {hasEnoughBalance && !meetsMinimum && `Below minimum (${minWithdrawTokens.toFixed(0)} tokens)`}
                            {withdrawTokens <= 0 && "Enter an amount"}
                          </p>
                        )}
                      </div>
                    )}

                    {/* Submit button */}
                    <Button 
                      onClick={handleWithdraw} 
                      disabled={isProcessingWithdraw || !canWithdraw} 
                      className={`w-full ${canWithdraw ? "bg-green-600 hover:bg-green-500" : ""}`}
                    >
                      {isProcessingWithdraw ? "Processing..." : canWithdraw ? "Confirm Withdrawal" : "Enter Valid Amount"}
                    </Button>

                    {/* Status messages */}
                    {withdrawError && <p className="text-sm text-red-400 text-center">{withdrawError}</p>}
                    {withdrawStatus && !withdrawError && <p className="text-sm text-green-400 text-center">{withdrawStatus}</p>}
                  </div>
                );
              })()}
            </DialogContent>
          </Dialog>
          <div className="flex items-center gap-2 px-4 py-2 rounded-lg bg-white/5">
            <span className="text-sm text-slate-400">Balance:</span>
            <span className="font-semibold text-amber-400">
              {shownBalance.toFixed(2)}
            </span>
          </div>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setSoundEnabled((prev) => !prev)}
          >
            {soundEnabled ? "Sound: On" : "Sound: Off"}
          </Button>

          <WalletMultiButton />
        </div>
      </header>

      {/* Main Content */}
      <main className="flex flex-wrap justify-center gap-8 p-8 max-w-5xl mx-auto">
        {/* Game Board */}
        <div className="relative">
          <div className="rounded-2xl overflow-hidden shadow-2xl shadow-black/50 border border-white/10">
            <canvas
              ref={canvasRef}
              style={{ width: CANVAS_WIDTH, height: CANVAS_HEIGHT }}
              className="block"
            />
          </div>
          {!isReady && (
            <div className="absolute inset-0 flex items-center justify-center bg-slate-950/90 rounded-2xl">
              <div className="flex flex-col items-center gap-3">
                <div className="w-6 h-6 border-2 border-amber-400 border-t-transparent rounded-full animate-spin" />
                <span className="text-sm text-slate-400">Loading...</span>
              </div>
            </div>
          )}
        </div>

        {/* Controls */}
        <div className="w-72 space-y-4">
          <h2 className="text-4xl font-extrabold bg-gradient-to-r from-amber-400 to-orange-500 bg-clip-text text-transparent">
            PLINKO
          </h2>

          {/* Bet Card */}
          <div className="p-5 rounded-xl bg-white/5 border border-white/10 space-y-4">
            <label className="block text-sm text-slate-400">Bet Amount (Tokens)</label>
            <Input
              type="number"
              min="1"
              value={betAmount}
              onChange={(e) => setBetAmount(e.target.value)}
            />
            <div className="flex gap-2">
              {[10, 50, 100, 500].map((val) => (
                <button
                  key={val}
                  onClick={() => setBetAmount(String(val))}
                  className="flex-1 py-1.5 text-xs font-medium rounded-md bg-white/5 hover:bg-white/10 border border-white/10 transition"
                >
                  {val}
                </button>
              ))}
            </div>
            <Button
              onClick={handlePlay}
              disabled={!isReady || !sessionId || isCreatingSession}
              className="w-full h-12 text-base font-semibold bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-black"
            >
              {isCreatingSession ? "Authenticating..." : activeBalls > 0 ? `Drop Ball (${activeBalls} active)` : "Drop Ball"}
            </Button>
          </div>

          {/* Result Card */}
          {lastResult && (
            <div className="p-5 rounded-xl bg-emerald-500/10 border border-emerald-500/30 text-center space-y-2">
              <p className="text-sm text-emerald-300">Result</p>
              <p className="text-3xl font-bold text-emerald-400">{lastResult.multiplier}x</p>
              <p className="text-lg text-emerald-300">
                {lastResult.profitTokens > 0
                  ? `+${lastResult.profitTokens.toFixed(2)} Tokens`
                  : lastResult.profitTokens < 0
                  ? `-${Math.abs(lastResult.profitTokens).toFixed(2)} Tokens`
                  : "No net change"}
              </p>
              <p className="text-xs text-slate-400">
                Fairness: {hashVerified === true ? "Verified" : hashVerified === false ? "Check failed" : "Checking..."}
              </p>
              <details className="mt-4 text-left text-xs text-slate-500">
                <summary className="cursor-pointer text-sky-400 hover:text-sky-300">
                  Fairness details
                </summary>
                <div className="mt-2 space-y-1 break-all">
                  <p><strong>Commitment:</strong> {lastResult.wasPrecommitted ? "Pre-committed before your drop" : "Generated at play time"}</p>
                  <p><strong>Verification:</strong> {hashVerified === true ? "Hash verified" : hashVerified === false ? "Hash mismatch" : "Hash pending"}</p>
                  <p><strong>Hash:</strong> {lastResult.serverSeedHash}</p>
                  <p><strong>Server:</strong> {lastResult.serverSeed}</p>
                  <p><strong>Client:</strong> {lastResult.clientSeed}</p>
                  <p><strong>Nonce:</strong> {lastResult.nonce}</p>
                </div>
              </details>
            </div>
          )}

          {statusMessage && (
            <p className="text-sm text-amber-400 text-center">{statusMessage}</p>
          )}
        </div>
      </main>
    </div>
  );
}
