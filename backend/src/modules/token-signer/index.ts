import { jwtTokenSignerAdapter } from "./jwt-token-signer.adapter";
import type { TokenSignerPort } from "./token-signer.port";

export {
  JwtTokenSignerAdapter,
  jwtTokenSignerAdapter,
  type JwtTokenSignerOptions,
} from "./jwt-token-signer.adapter";

export type { AuthTokenPayload, TokenSignerPort } from "./token-signer.port";

// Default token signer bound at the module boundary (swappable per environment/tests).
export const tokenSignerProvider: TokenSignerPort = jwtTokenSignerAdapter;
