
import {
  fileService,
  type DocumentFileStoragePort,
} from "./object-storage";
import { researchExecutionRepo } from "../../database";
import type { IResearchExecutionRepository } from "../../entities/research-execution/researchExecutionRepo";

export interface ResearchDocumentInput {
  objectName: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
}

export type ResearchDocumentStoragePort = Pick<
  DocumentFileStoragePort,
  "uploadDocument"
> &
  Partial<Pick<DocumentFileStoragePort, "providerName">>;

export class ResearchQueryDocumentService {
  private readonly executions: Pick<
    IResearchExecutionRepository,
    "findByExecutionId" | "setExecutionStatus"
  >;
  private readonly fileStorage: ResearchDocumentStoragePort;

  constructor(
    deps: {
      executions?: Pick<
        IResearchExecutionRepository,
        "findByExecutionId" | "setExecutionStatus"
      >;
      fileStorage?: ResearchDocumentStoragePort;
    } = {},
  ) {
    this.executions = deps.executions ?? researchExecutionRepo;
    this.fileStorage = deps.fileStorage ?? fileService;
  }

  public async uploadDocument(
    userId: string,
    executionId: string | undefined,
    document: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
  ): Promise<ResearchDocumentInput> {
    // Log document details before uploading.
    console.log(
      `[ResearchQueryDocumentService] Document uploaded: ${document.originalname}, size: ${document.size} bytes`,
    );

    const storageName = this.fileStorage.providerName ?? "object storage";

    // Upload the document to object storage and retrieve its reference.
    const fileUploadResult = await this.fileStorage.uploadDocument(
      userId,
      document,
    );

    console.log(
      `[ResearchQueryDocumentService] File upload result: ${JSON.stringify(
        fileUploadResult,
        null,
        2,
      )}`,
    );

    // Mark the execution as failed when an execution record already exists.
    if (!fileUploadResult.success) {
      if (executionId) {
        const existingExecution =
          await this.executions.findByExecutionId(executionId);
        if (existingExecution) {
          await this.executions.setExecutionStatus(
            executionId,
            "failed",
            {
              message: fileUploadResult.message,
              occurredAt: new Date(),
            },
          );
        }
      }

      throw new Error(
        `Failed to upload document to ${storageName}: ${fileUploadResult.message}`,
      );
    }

    // Ensure the upload response contains a usable object storage reference.
    const uploadedDocument = fileUploadResult.data;
    if (
      !uploadedDocument ||
      typeof uploadedDocument.objectName !== "string" ||
      !uploadedDocument.objectName.trim() ||
      typeof uploadedDocument.originalName !== "string" ||
      !uploadedDocument.originalName.trim() ||
      typeof uploadedDocument.mimeType !== "string" ||
      !uploadedDocument.mimeType.trim() ||
      !Number.isFinite(uploadedDocument.sizeBytes) ||
      uploadedDocument.sizeBytes < 0
    ) {
      const message =
        `Document upload completed without valid ${storageName} object metadata.`;
      if (executionId) {
        const existingExecution =
          await this.executions.findByExecutionId(executionId);
        if (existingExecution) {
          await this.executions.setExecutionStatus(
            executionId,
            "failed",
            {
              message,
              occurredAt: new Date(),
            },
          );
        }
      }
      throw new Error(message);
    }

    // Return normalized document metadata for further processing.
    return {
      objectName: uploadedDocument.objectName.trim(),
      originalName: uploadedDocument.originalName,
      mimeType: uploadedDocument.mimeType,
      sizeBytes: uploadedDocument.sizeBytes,
    };
  }
}

export const researchQueryDocumentService =
  new ResearchQueryDocumentService();
