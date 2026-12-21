import { Injectable } from '@nestjs/common';
import { OutboxPayloadPreparer } from '@nexhire/infra';
import { EVENTS, isEventEnvelope } from '@nexhire/shared';
import { DocumentClientService } from '../../document-client/document-client.service';
import { CvUploadedPayload } from './cv-event.publisher';

@Injectable()
export class CvUploadedOutboxPreparer implements OutboxPayloadPreparer {
  constructor(private readonly documents: DocumentClientService) {}

  async prepare(routingKey: string, payload: unknown): Promise<unknown> {
    if (routingKey !== EVENTS.CV_UPLOADED) return payload;
    if (!isEventEnvelope<CvUploadedPayload>(payload) || !payload.data.documentId) {
      throw new Error('CV upload outbox event has no document reference');
    }
    const download = await this.documents.createDownloadUrl(payload.data.documentId);
    return { ...payload, data: { ...payload.data, documentUrl: download.url } };
  }
}
