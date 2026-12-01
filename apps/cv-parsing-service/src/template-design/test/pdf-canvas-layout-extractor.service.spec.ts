import { Logger, ServiceUnavailableException } from '@nestjs/common';

import { ERROR_CODES, type ParsedResume } from '@nexhire/shared';

import { PdfCanvasLayoutExtractorService } from '../pdf-canvas-layout-extractor.service';

describe('PdfCanvasLayoutExtractorService', () => {
  let service: PdfCanvasLayoutExtractorService;

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    service = new PdfCanvasLayoutExtractorService();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('converts PDF text and embedded images to canvas elements instead of a page snapshot', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <pdf2xml>
        <page number="1" top="0" left="0" height="400" width="200">
          <fontspec id="0" size="20" family="CanvaSans" color="#040404"/>
          <image top="10" left="20" width="50" height="60" src="/tmp/source-1_1.jpg"/>
          <text top="20" left="30" width="120" height="24" font="0"><b>TRẦN MINH KIÊN</b></text>
        </page>
      </pdf2xml>`;
    const imageSrc = 'data:image/jpeg;base64,portrait';

    jest
      .spyOn(
        service as unknown as {
          extractArtifacts: (pdf: Buffer) => Promise<{
            xml: string;
            images: Record<string, string>;
          }>;
        },
        'extractArtifacts',
      )
      .mockResolvedValue({
        xml,
        images: {
          '/tmp/source-1_1.jpg': imageSrc,
          'source-1_1.jpg': imageSrc,
        },
      });

    const result = await service.extract(
      {
        data: Buffer.from('%PDF-1.4'),
        mimeType: 'application/pdf',
      },
      { profile: { fullName: 'TRẦN MINH KIÊN' } } as ParsedResume,
    );

    expect(result).toEqual(
      expect.objectContaining({
        rawPayload: expect.objectContaining({
          source: 'pdftohtml',
          pageCount: 1,
          elementsReturned: 2,
        }),
      }),
    );
    expect(result?.design.pages[0].elements).toEqual([
      expect.objectContaining({
        kind: 'image',
        src: imageSrc,
        x: 79,
        y: 28,
        width: 199,
        height: 168,
      }),
      expect.objectContaining({
        kind: 'text',
        binding: { field: 'profile.fullName', index: null },
        text: 'NGUYỄN VĂN A',
        x: 119,
        y: 56,
      }),
    ]);
  });

  it('returns null for PDFs without extractable text or embedded image elements', async () => {
    jest
      .spyOn(
        service as unknown as {
          extractArtifacts: (pdf: Buffer) => Promise<{
            xml: string;
            images: Record<string, string>;
          }>;
        },
        'extractArtifacts',
      )
      .mockResolvedValue({
        xml: '<pdf2xml><page number="1" top="0" left="0" height="400" width="200"></page></pdf2xml>',
        images: {},
      });

    await expect(
      service.extract(
        {
          data: Buffer.from('%PDF-1.4'),
          mimeType: 'application/pdf',
        },
        { profile: {} } as ParsedResume,
      ),
    ).resolves.toBeNull();
  });

  it('returns null for non-PDF or empty documents without invoking pdftohtml', async () => {
    const runSpy = jest.spyOn(
      service as unknown as {
        runPdftohtml: (
          args: string[],
          options?: { timeout?: number; cwd?: string },
        ) => Promise<{ stdout: string; stderr: string }>;
      },
      'runPdftohtml',
    );

    await expect(
      service.extract(
        {
          data: Buffer.from('not-a-pdf'),
          mimeType: 'image/png',
        },
        { profile: {} } as ParsedResume,
      ),
    ).resolves.toBeNull();

    await expect(
      service.extract(
        {
          data: Buffer.alloc(0),
          mimeType: 'application/pdf',
        },
        { profile: {} } as ParsedResume,
      ),
    ).resolves.toBeNull();

    expect(runSpy).not.toHaveBeenCalled();
  });

  it('extracts normal PDF layout through runPdftohtml temp artifact handling', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <pdf2xml>
        <page number="1" top="0" left="0" height="400" width="200">
          <fontspec id="0" size="18" family="LeagueSpartan" color="#111111"/>
          <text top="20" left="30" width="100" height="22" font="0"><b>LE VAN B</b></text>
        </page>
      </pdf2xml>`;

    const runSpy = jest
      .spyOn(
        service as unknown as {
          runPdftohtml: (
            args: string[],
            options?: { timeout?: number; cwd?: string },
          ) => Promise<{ stdout: string; stderr: string }>;
        },
        'runPdftohtml',
      )
      .mockResolvedValue({ stdout: xml, stderr: '' });

    const result = await service.extract(
      {
        data: Buffer.from('%PDF-1.4'),
        mimeType: 'application/pdf',
      },
      { profile: { fullName: 'LE VAN B' } } as ParsedResume,
    );

    expect(runSpy).toHaveBeenCalledWith(
      ['-xml', '-stdout', expect.stringContaining('source.pdf')],
      {
        cwd: expect.stringContaining('nexhire-template-'),
      },
    );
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
  });

  it('passes windowsHide: true and fresh extraction cwd to child_process.execFile', async () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
      <pdf2xml>
        <page number="1" top="0" left="0" height="400" width="200">
          <fontspec id="0" size="18" family="LeagueSpartan" color="#111111"/>
          <text top="20" left="30" width="100" height="22" font="0"><b>LE VAN B</b></text>
        </page>
      </pdf2xml>`;

    const execFileMock = jest.fn(
      (
        _file: string,
        _args: string[],
        _options: Record<string, unknown>,
        callback: (error: Error | null, stdout: string, stderr: string) => void,
      ) => {
        callback(null, xml, '');
      },
    );

    let isolatedResult: unknown;
    await jest.isolateModulesAsync(async () => {
      jest.doMock('child_process', () => ({ execFile: execFileMock }));
      const { PdfCanvasLayoutExtractorService: IsolatedService } =
        await import('../pdf-canvas-layout-extractor.service');
      const isolated = new IsolatedService();

      await isolated.onModuleInit();
      isolatedResult = await isolated.extract(
        {
          data: Buffer.from('%PDF-1.4'),
          mimeType: 'application/pdf',
        },
        { profile: { fullName: 'LE VAN B' } } as ParsedResume,
      );
    });

    expect(execFileMock).toHaveBeenCalledTimes(2);
    expect(execFileMock).toHaveBeenNthCalledWith(
      1,
      'pdftohtml',
      ['-v'],
      expect.objectContaining({
        timeout: 3000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
      }),
      expect.any(Function),
    );
    const [, extractArgs, extractOptions] = execFileMock.mock.calls[1];
    expect(extractArgs).toEqual(['-xml', '-stdout', expect.stringContaining('source.pdf')]);
    expect(extractOptions).toEqual(
      expect.objectContaining({
        timeout: 15000,
        maxBuffer: 8 * 1024 * 1024,
        windowsHide: true,
        cwd: expect.stringContaining('nexhire-template-'),
      }),
    );
    expect(extractArgs[2]).toContain(String(extractOptions.cwd));
    expect(isolatedResult).toEqual(
      expect.objectContaining({
        rawPayload: expect.objectContaining({ source: 'pdftohtml', pageCount: 1 }),
      }),
    );
  });

  it('throws actionable LAYOUT_EXTRACTION_FAILED when pdftohtml binary is missing (ENOENT)', async () => {
    const enoent = Object.assign(new Error('spawn pdftohtml ENOENT'), {
      code: 'ENOENT',
      syscall: 'spawn pdftohtml',
    });

    jest
      .spyOn(
        service as unknown as {
          runPdftohtml: (
            args: string[],
            options?: { timeout?: number; cwd?: string },
          ) => Promise<{ stdout: string; stderr: string }>;
        },
        'runPdftohtml',
      )
      .mockRejectedValue(enoent);

    let caught: unknown;
    try {
      await service.extract(
        {
          data: Buffer.from('%PDF-1.4'),
          mimeType: 'application/pdf',
        },
        { profile: {} } as ParsedResume,
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ServiceUnavailableException);
    expect((caught as ServiceUnavailableException).getResponse()).toEqual({
      code: ERROR_CODES.TEMPLATE_DESIGN.LAYOUT_EXTRACTION_FAILED,
      message: expect.stringMatching(/pdftohtml.*PATH.*restart/i),
    });
  });

  it('throws distinct LAYOUT_EXTRACTION_FAILED when pdftohtml execution fails', async () => {
    const execError = Object.assign(new Error('Command failed: pdftohtml'), {
      code: 1,
      stderr: 'Syntax Error: Document stream is empty',
    });

    jest
      .spyOn(
        service as unknown as {
          runPdftohtml: (
            args: string[],
            options?: { timeout?: number; cwd?: string },
          ) => Promise<{ stdout: string; stderr: string }>;
        },
        'runPdftohtml',
      )
      .mockRejectedValue(execError);

    let caught: unknown;
    try {
      await service.extract(
        {
          data: Buffer.from('%PDF-1.4'),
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
    expect(response.message).toMatch(/failed while running pdftohtml/i);
    expect(response.message).toMatch(/corrupt/i);
    expect(response.message).not.toMatch(/not installed/i);
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      expect.stringContaining('stderr=Syntax Error: Document stream is empty'),
    );
  });

  it.each([
    { code: 3221225794, expectedHex: '0xC0000142', label: 'unsigned STATUS_DLL_INIT_FAILED' },
    { code: -1073741502, expectedHex: '0xC0000142', label: 'signed STATUS_DLL_INIT_FAILED' },
    { code: 3221225781, expectedHex: '0xC0000135', label: 'STATUS_DLL_NOT_FOUND' },
  ])(
    'distinguishes Windows DLL/init failure ($label) from invalid PDF',
    async ({ code, expectedHex }) => {
      const dllInitError = Object.assign(new Error('Command failed: pdftohtml'), {
        code,
        stderr: '',
      });

      jest
        .spyOn(
          service as unknown as {
            runPdftohtml: (
              args: string[],
              options?: { timeout?: number; cwd?: string },
            ) => Promise<{ stdout: string; stderr: string }>;
          },
          'runPdftohtml',
        )
        .mockRejectedValue(dllInitError);

      let caught: unknown;
      try {
        await service.extract(
          {
            data: Buffer.from('%PDF-1.4'),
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
      expect(response.message).toContain(expectedHex);
      expect(response.message).toMatch(/Windows DLL\/process initialization/i);
      expect(response.message).not.toMatch(/corrupt|password-protected/i);
      expect(Logger.prototype.error).toHaveBeenCalledWith(
        expect.stringContaining(`code=${String(code)} (${expectedHex})`),
      );
    },
  );

  it('throws timeout LAYOUT_EXTRACTION_FAILED when pdftohtml times out', async () => {
    const timeoutError = Object.assign(new Error('Command timed out'), {
      killed: true,
      signal: 'SIGTERM',
    });

    jest
      .spyOn(
        service as unknown as {
          runPdftohtml: (
            args: string[],
            options?: { timeout?: number; cwd?: string },
          ) => Promise<{ stdout: string; stderr: string }>;
        },
        'runPdftohtml',
      )
      .mockRejectedValue(timeoutError);

    let caught: unknown;
    try {
      await service.extract(
        {
          data: Buffer.from('%PDF-1.4'),
          mimeType: 'application/pdf',
        },
        { profile: {} } as ParsedResume,
      );
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ServiceUnavailableException);
    expect((caught as ServiceUnavailableException).getResponse()).toEqual({
      code: ERROR_CODES.TEMPLATE_DESIGN.LAYOUT_EXTRACTION_FAILED,
      message: 'PDF layout extraction timed out while running pdftohtml',
    });
  });

  it('logs a non-fatal startup warning when pdftohtml is missing during onModuleInit', async () => {
    const enoent = Object.assign(new Error('spawn pdftohtml ENOENT'), {
      code: 'ENOENT',
      syscall: 'spawn pdftohtml',
    });

    jest
      .spyOn(
        service as unknown as {
          runPdftohtml: (
            args: string[],
            options?: { timeout?: number; cwd?: string },
          ) => Promise<{ stdout: string; stderr: string }>;
        },
        'runPdftohtml',
      )
      .mockRejectedValue(enoent);

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.stringMatching(/pdftohtml.*PATH.*restarted/i),
    );
  });

  it('logs a non-fatal startup warning for non-ENOENT execution failures during onModuleInit', async () => {
    const dllInitError = Object.assign(new Error('Command failed: pdftohtml -v'), {
      code: 3221225794,
      stderr: '',
    });

    jest
      .spyOn(
        service as unknown as {
          runPdftohtml: (
            args: string[],
            options?: { timeout?: number; cwd?: string },
          ) => Promise<{ stdout: string; stderr: string }>;
        },
        'runPdftohtml',
      )
      .mockRejectedValue(dllInitError);

    await expect(service.onModuleInit()).resolves.toBeUndefined();
    expect(Logger.prototype.warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /startup check failed.*code=3221225794 \(0xC0000142\).*LAYOUT_EXTRACTION_FAILED/i,
      ),
    );
  });
});
