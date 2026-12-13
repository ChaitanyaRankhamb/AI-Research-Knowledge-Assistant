import { RedisTokenStoreAdapter } from "./redis-token-store.adapter";
import {
  REFRESH_TOKEN_TTL_SECONDS,
  type TokenStorePort,
} from "./token-store.port";

export { REFRESH_TOKEN_TTL_SECONDS, RedisTokenStoreAdapter };
export type { TokenStorePort };

// Active token/session store bound at a single composition boundary.
export const tokenStoreProvider: TokenStorePort = new RedisTokenStoreAdapter();
