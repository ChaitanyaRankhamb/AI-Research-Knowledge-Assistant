import { createHash } from "node:crypto";
import type { UserId } from "../../../entities/user/userId";
import type { UserRepository } from "../../../entities/user/userRepo";
import type {
  DocumentFileStoragePort,
  FileServiceResponse,
  ObjectStoragePort,
  UploadableDocument,
} from "./object-storage.port";

/**
 * Handles document storage operations independently of the storage provider.
 * Responsible for user validation, SHA-256 deduplication, uploads, retrieval, and deletion.
 */
export class FileService implements DocumentFileStoragePort {
  // Depends only on the required repository methods instead of the concrete implementation.
  private readonly users: Pick<UserRepository, "findUserById">;

  // Storage provider is injected through the ObjectStoragePort abstraction.
  private readonly storage: ObjectStoragePort;

  constructor(deps: {
    users: Pick<UserRepository, "findUserById">;
    storage: ObjectStoragePort;
  }) {
    this.users = deps.users;
    this.storage = deps.storage;
  }

  // Exposes the name of the currently configured storage provider.
  public get providerName(): string {
    return this.storage.providerName;
  }

  // Generates a SHA-256 hash to identify files by their content.
  public computeFileHash(buffer: Buffer): string {
    const hash = createHash("sha256");
    hash.update(buffer);
    return hash.digest("hex");
  }

  /**
   * Validates the user, checks for duplicate content, and uploads the document.
   * Deduplication is scoped to individual users.
   */
  public async uploadDocument(
    userId: UserId | string,
    document: UploadableDocument,
  ): Promise<FileServiceResponse> {
    try {
      // Verify that the uploading user exists through the injected repository.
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

      // Calculate the content hash to detect duplicate files.
      const fileHash = this.computeFileHash(document.buffer);

      if (!fileHash || fileHash.length !== 64) {
        return {
          success: false,
          message: "Invalid SHA-256 hash computed. Upload aborted.",
        };
      }

      // Create a user-specific object key using the hash and sanitized filename.
      const sanitizedName = originalName.replace(/[^a-zA-Z0-9._-]/g, "_");
      const targetObjectName = `${userIdStr}/${fileHash}_${sanitizedName}`;
      const storageNamespace =
        this.storage.namespace ?? this.storage.providerName;

      // First, check whether the exact object key already exists.
      const exactExists = await this.storage.exists(targetObjectName);

      if (exactExists) {
        console.log(
          `[FileService] Document '${originalName}' (hash: ${fileHash}) already exists at '${targetObjectName}'. Skipping ${this.storage.providerName} upload.`,
        );

        return {
          success: true,
          message: `Document already exists in ${this.storage.providerName} storage. Upload skipped.`,
          data: {
            storageNamespace,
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

      // Next, search by hash to detect identical content with a different filename.
      const existingHashObject = await this.storage.findFirstByPrefix(
        `${userIdStr}/${fileHash}_`,
      );

      if (existingHashObject) {
        console.log(
          `[FileService] Identical document content (hash: ${fileHash}) already exists at '${existingHashObject}'. Skipping ${this.storage.providerName} upload.`,
        );

        return {
          success: true,
          message: `Identical document content already exists in ${this.storage.providerName} storage. Upload skipped.`,
          data: {
            storageNamespace,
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

      // Upload the document with provider-independent metadata.
      await this.storage.putObject({
        objectKey: targetObjectName,
        buffer: document.buffer,
        sizeBytes: document.size,
        contentType: document.mimetype || "application/octet-stream",
        metadata: {
          "file-hash": fileHash,
          "original-name": originalName,
          "user-id": userIdStr,
          "uploaded-at": new Date().toISOString(),
        },
      });

      console.log(
        `[FileService] Successfully uploaded document '${originalName}' to ${this.storage.providerName} at '${targetObjectName}'.`,
      );

      return {
        success: true,
        message: `Document uploaded to ${this.storage.providerName} storage successfully.`,
        data: {
          storageNamespace,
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
      const errorMessage = err instanceof Error ? err.message : String(err);

      // Convert unexpected storage or repository errors into a service response.
      console.error(
        `[FileService] Error uploading document to ${this.storage.providerName}:`,
        errorMessage,
      );

      return {
        success: false,
        message: `${this.storage.providerName} upload error: ${errorMessage}`,
      };
    }
  }

  // Retrieves the stored document through the storage abstraction.
  public async getDocumentBuffer(objectName: string): Promise<Buffer> {
    if (typeof objectName !== "string" || !objectName.trim()) {
      throw new Error(
        `A non-empty ${this.storage.providerName} object name is required.`,
      );
    }

    return this.storage.getBuffer(objectName);
  }

  // Deletes the document without depending on the underlying storage SDK.
  public async deleteDocument(objectName: string): Promise<boolean> {
    return this.storage.deleteObject(objectName);
  }
}