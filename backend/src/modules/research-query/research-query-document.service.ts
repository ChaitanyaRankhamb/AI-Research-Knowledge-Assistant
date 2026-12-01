
import { fileService } from "./minio/file.service";
import { researchExecutionRepository } from "../../database/mongo/research-execution/researchExecutionModelRepo";

export interface ResearchDocumentInput {
  objectName: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
}

class ResearchQueryDocumentService {
  public async uploadDocument(
    userId: string,
    executionId: string,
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

    // Upload the document to MinIO and retrieve its object reference.
    const fileUploadResult = await fileService.uploadDocument(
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

    // Mark the execution as failed if MinIO upload fails.
    if (!fileUploadResult.success) {
      await researchExecutionRepository.setExecutionStatus(
        executionId,
        "failed",
        {
          message: fileUploadResult.message,
          occurredAt: new Date(),
        },
      );

      throw new Error(
        `Failed to upload document to MinIO: ${fileUploadResult.message}`,
      );
    }

    // Ensure the upload response contains a usable MinIO object reference.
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
        "Document upload completed without valid MinIO object metadata.";
      await researchExecutionRepository.setExecutionStatus(
        executionId,
        "failed",
        {
          message,
          occurredAt: new Date(),
        },
      );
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
