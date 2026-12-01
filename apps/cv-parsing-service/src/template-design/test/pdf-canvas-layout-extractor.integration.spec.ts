import { spawnSync } from 'child_process';
import { readdir } from 'fs/promises';
import { tmpdir } from 'os';

import { Logger, ServiceUnavailableException } from '@nestjs/common';

import { ERROR_CODES, type ParsedResume } from '@nexhire/shared';

import { PdfCanvasLayoutExtractorService } from '../pdf-canvas-layout-extractor.service';

const hasPdftohtml = spawnSync('pdftohtml', ['-v'], { windowsHide: true }).status === 0;
const suite =
  hasPdftohtml || process.env.RUN_POPPLER_INTEGRATION_TEST === '1' ? describe : describe.skip;

function buildSyntheticPdf(text: string): Buffer {
  const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const streamBody = `BT /F1 18 Tf 20 350 Td (${escaped}) Tj ET`;
  const objects = [
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 400] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${Buffer.byteLength(streamBody, 'ascii')} >> stream\n${streamBody}\nendstream endobj`,
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
  ];

  let body = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(body, 'ascii'));
    body += `${obj}\n`;
  }

  const xrefStart = Buffer.byteLength(body, 'ascii');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) {
    body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  body += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;

  return Buffer.from(body, 'ascii');
}

suite('PdfCanvasLayoutExtractorService (real pdftohtml integration)', () => {
  let service: PdfCanvasLayoutExtractorService;

  beforeEach(() => {
    service = new PdfCanvasLayoutExtractorService();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('passes onModuleInit startup check without warnings when pdftohtml is installed', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('extracts layout from a synthetic PDF using installed pdftohtml and cleans temp dir', async () => {
    const tempBefore = new Set(
      (await readdir(tmpdir())).filter((name) => name.startsWith('nexhire-template-')),
    );

    const result = await service.extract(
      {
        data: buildSyntheticPdf('LE VAN B'),
        mimeType: 'application/pdf',
      },
      { profile: { fullName: 'LE VAN B' } } as ParsedResume,
    );

    expect(result).not.toBeNull();
    expect(result?.rawPayload).toEqual({
      source: 'pdftohtml',
      pageCount: 1,
      elementsReturned: 1,
    });
    expect(result?.design.pages[0].elements).toEqual([
      expect.objectContaining({
        kind: 'text',
        binding: { field: 'profile.fullName', index: null },
        text: 'NGUYỄN VĂN A',
      }),
    ]);

    const tempAfter = (await readdir(tmpdir())).filter((name) =>
      name.startsWith('nexhire-template-'),
    );
    expect(tempAfter.filter((name) => !tempBefore.has(name))).toEqual([]);
  });

  it('classifies corrupt PDF payload as PDF failure rather than missing binary or DLL init failure', async () => {
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);

    let caught: unknown;
    try {
      await service.extract(
        {
          data: Buffer.from('%PDF-1.4\nnot-a-valid-pdf-stream'),
          mimeType: 'application/pdf',
        },
        { profile: {} } as ParsedResume,
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ServiceUnavailableException);
    const response = (caught as ServiceUnavailableException).getResponse() as {
      code: string;
      message: string;
    };
    expect(response.code).toBe(ERROR_CODES.TEMPLATE_DESIGN.LAYOUT_EXTRACTION_FAILED);
    expect(response.message).toMatch(/corrupt, password-protected, or unreadable/i);
    expect(response.message).not.toMatch(/Windows DLL/i);
  });
});
