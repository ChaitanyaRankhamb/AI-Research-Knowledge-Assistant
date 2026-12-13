import mongoose from "mongoose";
import type { TransactionOptions } from "mongodb";
import type {
  TransactionRunner,
  TransactionSession,
} from "../../entities/common/persistence";

const transactionOptions: TransactionOptions = {
  readPreference: "primary",
  readConcern: { level: "majority" },
  writeConcern: { w: "majority", j: true },
};

/**
 * Executes a callback within a MongoDB multi-document transaction while
 * keeping Mongoose ClientSession opaque behind TransactionSession.
 */
export const runMongoTransaction: TransactionRunner = async <T>(
  work: (session: TransactionSession) => Promise<T>,
): Promise<T> => {
  const session = await mongoose.startSession();
  try {
    let result: T;
    await session.withTransaction(async () => {
      result = await work(session);
    }, transactionOptions);
    return result!;
  } finally {
    await session.endSession();
  }
};
