import * as Minio from "minio";
import dotenv from "dotenv";

dotenv.config();

let cachedClient: Minio.Client | undefined;
let cachedBucketName: string | undefined;

function readRequiredEnv(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`${name} is not defined in the environment variables.`);
  }
  return value;
}

/**
 * Lazily returns the configured MinIO client so importing config modules
 * without MinIO env vars does not throw at startup/test import time.
 */
export function getMinioClient(): Minio.Client {
  if (!cachedClient) {
    cachedClient = new Minio.Client({
      endPoint: readRequiredEnv("MINIO_ENDPOINT"),
      port: Number.parseInt(readRequiredEnv("MINIO_PORT"), 10),
      useSSL: process.env.MINIO_USE_SSL === "true",
      accessKey: readRequiredEnv("MINIO_ACCESS_KEY"),
      secretKey: readRequiredEnv("MINIO_SECRET_KEY"),
    });
  }
  return cachedClient;
}

/**
 * Lazily returns the configured MinIO bucket name.
 */
export function getMinioBucketName(): string {
  if (!cachedBucketName) {
    cachedBucketName = readRequiredEnv("MINIO_BUCKET_NAME");
  }
  return cachedBucketName;
}

/**
 * Ensures the configured MinIO bucket exists before handling object operations.
 */
export const initializeMinio = async (): Promise<void> => {
  try {
    const client = getMinioClient();
    const bucketName = getMinioBucketName();
    console.log("Minio connected successfully.");
    const exists = await client.bucketExists(bucketName);
    if (!exists) {
      await client.makeBucket(bucketName, "us-east-1");
      console.log(`Bucket ${bucketName} created successfully.`);
    }
  } catch (error) {
    console.error("Error initializing Minio:", error);
  }
};
