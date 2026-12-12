import { createHash } from "node:crypto";

/**
 * Generates a deterministic RFC 4122 UUID-v5-shaped identifier from an arbitrary seed
 * (e.g., `doc:${executionId}` or `${ingestionId}:${chunkId}`) so retries remain idempotent
 * across vector databases that require UUID point IDs.
 */
export function buildDeterministicPointId(seed: string): string {
  // Generate a SHA-256 hash from the input seed.
  const hash = createHash("sha256").update(seed).digest("hex");

  // Divide the hash into parts to construct a UUID-shaped identifier.
  const part1 = hash.slice(0, 8);
  const part2 = hash.slice(8, 12);

  // Set the UUID version field to 5.
  const part3 = `5${hash.slice(13, 16)}`;

  // Set the UUID variant bits according to RFC 4122.
  const variantNibble = ((parseInt(hash.slice(16, 17), 16) & 0x3) | 0x8).toString(
    16,
  );
  const part4 = `${variantNibble}${hash.slice(17, 20)}`;
  const part5 = hash.slice(20, 32);

  // Combine all parts into the final UUID-shaped identifier.
  return `${part1}-${part2}-${part3}-${part4}-${part5}`;
}
