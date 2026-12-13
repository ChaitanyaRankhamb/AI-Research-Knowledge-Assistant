
import dotenv from "dotenv";
import { createHash } from "node:crypto";
import { minioClient, BUCKET_NAME } from "../../../config/minio.config";
import { UserId } from "../../../entities/user/userId";
import { userRepo } from "../../../database";
import type { UserRepository } from "../../../entities/user/userRepo";
import type { ResearchDocumentFile } from "../langchain/document-loader";

dotenv.config();

export interface FileUploadResultData {
  bucketName: string;
  objectName: string;
  fileHash: string;
  originalName: string;
  sizeBytes: number;
  mimeType: string;
  isDuplicate: boolean;
  skipped: boolean;
}

export interface FileServiceResponse {
  success: boolean;
  message: string;
  data?: FileUploadResultData;
}

/**
 * Handles document storage and retrieval using MinIO.
 * Supports user-specific storage and content-based deduplication.
 */
export class FileService {
  private readonly client = minioClient;
  private readonly users: Pick<UserRepository, "findUserById">;

  constructor(users: Pick<UserRepository, "findUserById"> = userRepo) {
    this.users = users;
  }

  // Load the configured MinIO bucket or fail during initialization.
  private readonly bucketName: string =
    BUCKET_NAME ??
    (() => {
      throw new Error(
        "MINIO_BUCKET_NAME is not defined in the environment variables.",
      );
    })();

  // Generate a SHA-256 hash to identify files by their content.
  public computeFileHash(buffer: Buffer): string {
    const hash = createHash("sha256");
    hash.update(buffer);
    return hash.digest("hex");
  }

  // Check whether a specific object already exists in MinIO.
  public async checkObjectExists(
    bucket: string,
    objectName: string,
  ): Promise<boolean> {
    try {
      await this.client.statObject(bucket, objectName);
      return true;
    } catch {
      return false;
    }
  }

  // Find an existing file with the same hash inside the user's storage namespace.
  public async findExistingFileByHash(
    bucket: string,
    userIdStr: string,
    fileHash: string,
  ): Promise<string | null> {
    return new Promise((resolve) => {
      const prefix = `${userIdStr}/${fileHash}_`;
      const stream = this.client.listObjectsV2(bucket, prefix, false);

      let foundObjectName: string | null = null;

      // Capture the matching object name from the MinIO listing stream.
      stream.on("data", (obj) => {
        if (obj && obj.name) {
          foundObjectName = obj.name;
        }
      });

      // Return null if MinIO fails to list the objects.
      stream.on("error", (err) => {
        console.warn(
          `[FileService] Warning listing objects for prefix ${prefix}:`,
          err.message,
        );
        resolve(null);
      });

      // Return the discovered object after listing completes.
      stream.on("end", () => {
        resolve(foundObjectName);
      });
    });
  }

  // Upload a document to MinIO with user-specific content deduplication.
  public async uploadDocument(
    userId: UserId | string,
    document: ResearchDocumentFile,
  ): Promise<FileServiceResponse> {
    try {
      // Verify that the uploading user exists via the injected UserRepository port.
      const user = await this.users.findUserById(userId.toString());

      if (!user) {
        return {
          success: false,
          message: "User not found. Upload aborted.",
        };
      }

      // Reject missing documents or empty file buffers.
      if (!document || !document.buffer || document.buffer.length === 0) {
        return {
          success: false,
          message: "No document provided or document buffer is empty.",
        };
      }

      const userIdStr =
        typeof userId === "string" ? userId : userId.toString();
      const originalName = document.originalname || "document";

      // Calculate the content hash to identify duplicate files.
      const fileHash = this.computeFileHash(document.buffer);

      if (!fileHash || fileHash.length !== 64) {
        return {
          success: false,
          message: "Invalid SHA-256 hash computed. Upload aborted.",
        };
      }

      // Sanitize the filename and create a user-specific MinIO object key.
      const sanitizedName = originalName.replace(/[^a-zA-Z0-9._-]/g, "_");
      const targetObjectName = `${userIdStr}/${fileHash}_${sanitizedName}`;

      // Check whether the exact object already exists.
      const exactExists = await this.checkObjectExists(
        this.bucketName,
        targetObjectName,
      );

      if (exactExists) {
        console.log(
          `[FileService] Document '${originalName}' (hash: ${fileHash}) already exists at '${targetObjectName}'. Skipping MinIO upload.`,
        );

        // Reuse the existing object instead of uploading it again.
        return {
          success: true,
          message: "Document already exists in MinIO storage. Upload skipped.",
          data: {
            bucketName: this.bucketName,
            objectName: targetObjectName,
            fileHash,
            originalName,
            sizeBytes: document.size,
            mimeType: document.mimetype,
            isDuplicate: true,
            skipped: true,
          },
        };
      }

      // Check for identical content uploaded under a different filename.
      const existingHashObject = await this.findExistingFileByHash(
        this.bucketName,
        userIdStr,
        fileHash,
      );

      if (existingHashObject) {
        console.log(
          `[FileService] Identical document content (hash: ${fileHash}) already exists at '${existingHashObject}'. Skipping MinIO upload.`,
        );

        // Return the existing object reference to avoid duplicate storage.
        return {
          success: true,
          message:
            "Identical document content already exists in MinIO storage. Upload skipped.",
          data: {
            bucketName: this.bucketName,
            objectName: existingHashObject,
            fileHash,
            originalName,
            sizeBytes: document.size,
            mimeType: document.mimetype,
            isDuplicate: true,
            skipped: true,
          },
        };
      }

      // Upload the file buffer along with its metadata to MinIO.
      await this.client.putObject(
        this.bucketName,
        targetObjectName,
        document.buffer,
        document.size,
        {
          "Content-Type": document.mimetype || "application/octet-stream",
          "x-amz-meta-file-hash": fileHash,
          "x-amz-meta-original-name": encodeURIComponent(originalName),
          "x-amz-meta-user-id": userIdStr,
          "x-amz-meta-uploaded-at": new Date().toISOString(),
        },
      );

      console.log(
        `[FileService] Successfully uploaded document '${originalName}' to MinIO at '${targetObjectName}'.`,
      );

      // Return the uploaded object's reference and metadata.
      return {
        success: true,
        message: "Document uploaded to MinIO storage successfully.",
        data: {
          bucketName: this.bucketName,
          objectName: targetObjectName,
          fileHash,
          originalName,
          sizeBytes: document.size,
          mimeType: document.mimetype,
          isDuplicate: false,
          skipped: false,
        },
      };
    } catch (err: unknown) {
      // Convert unexpected MinIO or database errors into a consistent response.
      const errorMessage =
        err instanceof Error ? err.message : String(err);

      console.error(
        `[FileService] Error uploading document to MinIO:`,
        errorMessage,
      );

      return {
        success: false,
        message: `MinIO upload error: ${errorMessage}`,
      };
    }
  }

  // Retrieve a readable stream for processing a stored document.
  public async getDocumentStream(objectName: string) {
    if (typeof objectName !== "string" || !objectName.trim()) {
      throw new Error("A non-empty MinIO object name is required.");
    }

    return this.client.getObject(this.bucketName, objectName);
  }

  // Read the complete MinIO stream and combine its chunks into one buffer.
  public async getDocumentBuffer(objectName: string): Promise<Buffer> {
    const stream = await this.getDocumentStream(objectName);
    const chunks: Buffer[] = [];

    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }

    return Buffer.concat(chunks);
  }

  // Delete a stored document from the configured MinIO bucket.
  public async deleteDocument(objectName: string): Promise<boolean> {
    try {
      await this.client.removeObject(this.bucketName, objectName);
      return true;
    } catch (err) {
      console.error(`[FileService] Error deleting object ${objectName}:`, err);
      return false;
    }
  }
}

// Export a shared FileService instance across the application.
export const fileService = new FileService();
