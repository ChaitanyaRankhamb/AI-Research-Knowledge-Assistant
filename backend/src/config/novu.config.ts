import { Novu } from "@novu/api";
import dotenv from "dotenv";

// Load environment variables based on the current environment.
dotenv.config({
  path: process.env.NODE_ENV === "production" ? ".env.production" : ".env",
});

// Cache the Novu client to avoid creating multiple instances.
let cachedClient: Novu | null | undefined;

/**
 * Lazily initializes and returns the Novu client when credentials are present.
 * Avoids module-import crashes and warning noise when Novu is disabled or mocked.
 */
export function getNovuClient(): Novu | null {
  // Return the cached client if initialization has already been attempted.
  if (cachedClient !== undefined) {
    return cachedClient;
  }

  // Read Novu credentials, supporting both secret key and API key names.
  const novuSecretKey = (
    process.env.NOVU_SECRET_KEY ||
    process.env.NOVU_API_KEY ||
    ""
  ).trim();

  // Disable Novu when no valid credentials are configured.
  if (!novuSecretKey) {
    console.warn(
      "[Novu] WARNING: NOVU_SECRET_KEY is not defined in environment variables. Novu services will be disabled.",
    );
    cachedClient = null;
    return cachedClient;
  }

  try {
    // Create the Novu SDK client using the configured credentials.
    cachedClient = new Novu({
      secretKey: novuSecretKey,
      ...(process.env.NOVU_BACKEND_URL && {
        serverURL: process.env.NOVU_BACKEND_URL,
      }),
    });
  } catch (error) {
    // Cache null if client initialization fails.
    console.error("[Novu] Failed to initialize Novu client:", error);
    cachedClient = null;
  }

  return cachedClient;
}

// Checks whether Novu is configured and available during application startup.
export const initializeNovu = async (): Promise<void> => {
  const client = getNovuClient();

  // Skip initialization when Novu is disabled or credentials are missing.
  if (!client) {
    console.warn(
      "[Novu] Novu client is not initialized. Skipping initialization.",
    );
    return;
  }

  console.log("[Novu] Novu client initialized successfully.");
};