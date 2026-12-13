import type { UserId } from "../../../entities/user/userId";

// Parameters required to store a file in object storage.
export interface PutObjectParams {
  objectKey: string; // Unique key used to identify the stored object.
  buffer: Buffer; // Actual binary content of the file.
  sizeBytes: number; // File size in bytes.
  contentType: string; // MIME type of the file.
  metadata?: Record<string, string>; // Optional custom metadata stored with the file.
}

/**
 * Defines a provider-independent contract for object storage.
 * Implementations can use MinIO, AWS S3, GCS, or local file storage.
 */
export interface ObjectStoragePort {
  readonly providerName: string; // Identifies the storage provider.
  readonly namespace?: string; // Optional bucket or storage namespace.

  initialize(): Promise<void>; // Initializes the storage provider.
  exists(objectKey: string): Promise<boolean>; // Checks whether an object exists.
  findFirstByPrefix(prefix: string): Promise<string | null>; // Finds the first object matching a key prefix.
  putObject(params: PutObjectParams): Promise<void>; // Uploads an object to storage.
  getBuffer(objectKey: string): Promise<Buffer>; // Retrieves an object's binary content.
  deleteObject(objectKey: string): Promise<boolean>; // Deletes an object and returns whether it was deleted.
}

// Represents an uploaded document before it is stored.
export interface UploadableDocument {
  originalname: string; // Original filename provided by the user.
  mimetype: string; // MIME type of the uploaded document.
  size: number; // Document size in bytes.
  buffer: Buffer; // Document content in binary format.
}

// Contains the result and metadata of a document upload.
export interface FileUploadResultData {
  storageNamespace: string; // Storage namespace containing the document.
  objectName: string; // Unique object key used to retrieve the document.
  fileHash: string; // Content hash used to identify duplicate files.
  originalName: string; // Original filename provided by the user.
  sizeBytes: number; // Uploaded document size in bytes.
  mimeType: string; // MIME type of the document.
  isDuplicate: boolean; // Indicates whether the file already exists.
  skipped: boolean; // Indicates whether the upload was skipped.
}

// Standard response returned by the document storage service.
export interface FileServiceResponse {
  success: boolean; // Indicates whether the operation succeeded.
  message: string; // Describes the operation result.
  data?: FileUploadResultData; // Upload details, available when applicable.
}

/**
 * Defines application-level document storage operations.
 * Handles document uploads, deduplication, retrieval, and deletion.
 */
export interface DocumentFileStoragePort {
  readonly providerName: string; // Identifies the underlying storage provider.

  // Uploads a user's document and handles duplicate detection.
  uploadDocument(
    userId: UserId | string,
    document: UploadableDocument,
  ): Promise<FileServiceResponse>;

  // Retrieves the stored document as a binary buffer.
  getDocumentBuffer(objectName: string): Promise<Buffer>;

  // Deletes a document from the underlying storage provider.
  deleteDocument(objectName: string): Promise<boolean>;
}