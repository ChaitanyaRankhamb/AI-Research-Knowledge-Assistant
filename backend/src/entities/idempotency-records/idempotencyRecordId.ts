/**
 * Value object representing an IdempotencyRecord identifier.
 */
export class IdempotencyRecordId {
  constructor(private readonly value: string) {}

  public toString(): string {
    return this.value;
  }

  public equals(other: IdempotencyRecordId): boolean {
    return this.value === other.toString();
  }
}
