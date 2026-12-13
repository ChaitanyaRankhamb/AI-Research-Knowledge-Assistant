import { userRepo } from "../../../database";
import { FileService } from "./file.service";
import { MinioObjectStorageAdapter } from "./minio-object-storage.adapter";
import type {
  DocumentFileStoragePort,
  FileServiceResponse,
  FileUploadResultData,
  ObjectStoragePort,
  PutObjectParams,
  UploadableDocument,
} from "./object-storage.port";

// Expose concrete implementations for direct use when needed.
export { FileService, MinioObjectStorageAdapter };

// Expose storage contracts and related types to other modules.
export type {
  DocumentFileStoragePort,
  FileServiceResponse,
  FileUploadResultData,
  ObjectStoragePort,
  PutObjectParams,
  UploadableDocument,
};

// Composition boundary: selects the active object storage implementation.
export const objectStorageProvider: ObjectStoragePort =
  new MinioObjectStorageAdapter();

// Creates a shared document storage service with its dependencies injected.
export const fileService: DocumentFileStoragePort = new FileService({
  users: userRepo,
  storage: objectStorageProvider,
});