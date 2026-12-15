import jwt, { type SignOptions } from "jsonwebtoken";
import type { AuthTokenPayload, TokenSignerPort } from "./token-signer.port";

const DEFAULT_ACCESS_EXPIRES_IN = "30m";
const DEFAULT_REFRESH_EXPIRES_IN = "7d";

export interface JwtTokenSignerOptions {
  accessSecret?: string;
  refreshSecret?: string;
  accessExpiresIn?: SignOptions["expiresIn"];
  refreshExpiresIn?: SignOptions["expiresIn"];
}

/**
 * `jsonwebtoken` adapter implementing TokenSignerPort.
 * Reads JWT secrets lazily on sign/verify so importing auth modules in tests
 * or alternate compositions never triggers dotenv side effects or startup throws.
 */
export class JwtTokenSignerAdapter implements TokenSignerPort {
  public readonly providerName = "jsonwebtoken";

  private readonly configuredAccessSecret?: string;
  private readonly configuredRefreshSecret?: string;
  private readonly accessExpiresIn: SignOptions["expiresIn"];
  private readonly refreshExpiresIn: SignOptions["expiresIn"];

  constructor(options: JwtTokenSignerOptions = {}) {
    this.configuredAccessSecret = options.accessSecret;
    this.configuredRefreshSecret = options.refreshSecret;
    this.accessExpiresIn = options.accessExpiresIn ?? DEFAULT_ACCESS_EXPIRES_IN;
    this.refreshExpiresIn =
      options.refreshExpiresIn ?? DEFAULT_REFRESH_EXPIRES_IN;
  }

  private getAccessSecret(): string {
    const secret =
      this.configuredAccessSecret ?? process.env.JWT_ACCESS_SECRET;
    if (!secret) {
      throw new Error("JWT_ACCESS_SECRET is not defined");
    }
    return secret;
  }

  private getRefreshSecret(): string {
    const secret =
      this.configuredRefreshSecret ?? process.env.JWT_REFRESH_SECRET;
    if (!secret) {
      throw new Error("JWT_REFRESH_SECRET is not defined");
    }
    return secret;
  }

  public generateAccessToken(payload: AuthTokenPayload): string {
    return jwt.sign(payload, this.getAccessSecret(), {
      expiresIn: this.accessExpiresIn,
    });
  }

  public generateRefreshToken(payload: AuthTokenPayload): string {
    return jwt.sign(payload, this.getRefreshSecret(), {
      expiresIn: this.refreshExpiresIn,
    });
  }

  public verifyAccessToken(token: string): AuthTokenPayload {
    try {
      return jwt.verify(token, this.getAccessSecret()) as AuthTokenPayload;
    } catch {
      throw new Error("Invalid or expired access token");
    }
  }

  public verifyRefreshToken(token: string): AuthTokenPayload {
    try {
      return jwt.verify(token, this.getRefreshSecret()) as AuthTokenPayload;
    } catch {
      throw new Error("Invalid or expired refresh token");
    }
  }
}

export const jwtTokenSignerAdapter = new JwtTokenSignerAdapter();
