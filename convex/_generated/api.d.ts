/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as crons from "../crons.js";
import type * as deposits from "../deposits.js";
import type * as games from "../games.js";
import type * as gamesAction from "../gamesAction.js";
import type * as lib_auth from "../lib/auth.js";
import type * as lib_idempotency from "../lib/idempotency.js";
import type * as lib_rateLimit from "../lib/rateLimit.js";
import type * as lib_validation from "../lib/validation.js";
import type * as sessions from "../sessions.js";
import type * as sessionsAction from "../sessionsAction.js";
import type * as system from "../system.js";
import type * as users from "../users.js";
import type * as withdrawals from "../withdrawals.js";
import type * as withdrawalsAction from "../withdrawalsAction.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  crons: typeof crons;
  deposits: typeof deposits;
  games: typeof games;
  gamesAction: typeof gamesAction;
  "lib/auth": typeof lib_auth;
  "lib/idempotency": typeof lib_idempotency;
  "lib/rateLimit": typeof lib_rateLimit;
  "lib/validation": typeof lib_validation;
  sessions: typeof sessions;
  sessionsAction: typeof sessionsAction;
  system: typeof system;
  users: typeof users;
  withdrawals: typeof withdrawals;
  withdrawalsAction: typeof withdrawalsAction;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
