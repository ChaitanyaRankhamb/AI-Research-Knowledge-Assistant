import {
  getMinioBucketName,
  getMinioClient,
  initializeMinio,
} from "../../../config/minio.config";
import type {
  ObjectStoragePort,
  PutObjectParams,
} from "./object-storage.port";

/**
 * MinIO-specific implementation of ObjectStoragePort.
 * Keeps MinIO SDK operations isolated from application services.
 */
export class MinioObjectStorageAdapter implements ObjectStoragePort {
  public readonly providerName = "MinIO";

  // Returns the bucket used by this storage adapter.
  public get namespace(): string {
    return getMinioBucketName();
  }

  // Ensures the MinIO bucket and client are ready before storage operations.
  public async initialize(): Promise<void> {
    await initializeMinio();
  }

  // Checks whether an object exists using MinIO's statObject operation.
  public async exists(objectKey: string): Promise<boolean> {
    if (!objectKey.trim()) return false;

    try {
      await getMinioClient().statObject(getMinioBucketName(), objectKey);
      return true;
    } catch {
      return false;
    }
  }

  // Finds the first object whose name starts with the given prefix.
  public async findFirstByPrefix(prefix: string): Promise<string | null> {
    if (!prefix.trim()) return null;

    return new Promise((resolve) => {
      // MinIO returns object listings as a readable stream.
      const stream = getMinioClient().listObjectsV2(
        getMinioBucketName(),
        prefix,
        false,
      );

      let foundObjectName: string | null = null;

      stream.on("data", (obj) => {
        if (obj && obj.name) {
          foundObjectName = obj.name;
        }
      });

      // Returns null if MinIO fails to list the objects.
      stream.on("error", (err) => {
        console.warn(
          `[${this.providerName}ObjectStorageAdapter] Warning listing prefix "${prefix}":`,
          err.message,
        );
        resolve(null);
      });

      // Resolves after the listing stream finishes.
      stream.on("end", () => {
        resolve(foundObjectName);
      });
    });
  }

  // Uploads binary file content along with its content type and metadata.
  public async putObject(params: PutObjectParams): Promise<void> {
    if (!params.objectKey.trim()) {
      throw new Error(`A non-empty ${this.providerName} object key is required.`);
    }

    // MinIO uses x-amz-meta-* HTTP headers, so non-ASCII metadata values must be encoded.
    const headers: Record<string, string> = {
      "Content-Type": params.contentType || "application/octet-stream",
    };

    for (const [key, value] of Object.entries(params.metadata ?? {})) {
      headers[`x-amz-meta-${key}`] =
        key === "original-name" || /[^\x20-\x7e]/.test(value)
          ? encodeURIComponent(value)
          : value;
    }

    await getMinioClient().putObject(
      getMinioBucketName(),
      params.objectKey,
      params.buffer,
      params.sizeBytes,
      headers,
    );
  }

  // Downloads an object and combines its stream chunks into a single Buffer.
  public async getBuffer(objectKey: string): Promise<Buffer> {
    if (typeof objectKey !== "string" || !objectKey.trim()) {
      throw new Error(`A non-empty ${this.providerName} object name is required.`);
    }

    const stream = await getMinioClient().getObject(
      getMinioBucketName(),
      objectKey,
    );

    const chunks: Buffer[] = [];

    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }

    return Buffer.concat(chunks);
  }

  // Deletes an object and returns whether the deletion operation succeeded.
  public async deleteObject(objectKey: string): Promise<boolean> {
    if (!objectKey.trim()) return false;

    try {
      await getMinioClient().removeObject(getMinioBucketName(), objectKey);
      return true;
    } catch (err) {
      console.error(
        `[${this.providerName}ObjectStorageAdapter] Error deleting object "${objectKey}":`,
        err,
      );
      return false;
    }
  }
}