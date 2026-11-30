
import mongoose, { ConnectOptions } from "mongoose";
import dotenv from "dotenv";
import { AppError } from "../Error/appError";

// Load environment variables based on the current environment.
dotenv.config({
  path:
    process.env.NODE_ENV === "production" ? ".env.production" : ".env",
});

const MONGO_URI = process.env.MONGODB_URI!;

// Stop application startup if MongoDB URI is missing.
if (!MONGO_URI) {
  throw new AppError(
    "MONGODB_URI is not defined in environment variables",
    500,
  );
}

// Track whether MongoDB is already connected.
let isConnected = false;

// Configure replica set, write safety, and connection pool settings.
const mongooseOptions: ConnectOptions = {
  // Wait for most replica set members to confirm writes.
  w: "majority",
  journal: true,

  // Retry supported read and write operations on temporary failures.
  retryWrites: true,
  retryReads: true,

  // Send read operations to the primary node.
  readPreference: "primary",

  // Configure the maximum and minimum database connections.
  maxPoolSize: 50,
  minPoolSize: 10,

  // Maximum time to find a suitable MongoDB server.
  serverSelectionTimeoutMS: 5000,

  // Check replica set members periodically for their status.
  heartbeatFrequencyMS: 10000,

  // Maximum time a socket can remain inactive.
  socketTimeoutMS: 45000,
};

// Log when MongoDB successfully connects.
mongoose.connection.on("connected", () => {
  console.log("[MongoDB] Connection established to replica set.");
});

// Log database connection errors.
mongoose.connection.on("error", (err) => {
  console.error("[MongoDB] Connection error:", err);
});

// Log when MongoDB loses its connection.
mongoose.connection.on("disconnected", () => {
  console.warn("[MongoDB] Disconnected from replica set. Automatic reconnection in progress...");
});

// Log when MongoDB reconnects successfully.
mongoose.connection.on("reconnected", () => {
  console.log("[MongoDB] Successfully reconnected to replica set.");
});

const connectDB = async () => {
  // Reuse the existing connection if already connected.
  if (isConnected) {
    console.log("Using existing DB connection");
    return;
  }

  try {
    // Establish connection using the configured options.
    const conn = await mongoose.connect(MONGO_URI, mongooseOptions);

    // Update connection status after successful connection.
    isConnected = conn.connections[0].readyState === 1;

    console.log(
      `[MongoDB] Connected to database "${conn.connection.name}" on "${conn.connection.host}".`,
    );
  } catch (error) {
    // Stop the application if the initial connection fails.
    console.error("MongoDB Connection Error:", error);
    process.exit(1);
  }
};

export default connectDB;
