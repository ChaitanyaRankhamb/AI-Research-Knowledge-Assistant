import connectDB, { disconnectDB } from "../../config/mongo.connection";
import type { DatabaseLifecycle } from "../../entities/common/persistence";

/**
 * MongoDB lifecycle adapter implementing the DB-agnostic connect/disconnect port.
 */
export const mongoDatabaseLifecycle: DatabaseLifecycle = {
  connect: connectDB,
  disconnect: disconnectDB,
};
