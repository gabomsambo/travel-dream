jest.mock('child_process', () => ({
  execFile: jest.fn((file: string, args: string[], callback: (error: Error | null, stdout: string, stderr: string) => void) => {
    callback(null, 'tesseract 5.0', '');
  }),
}));

import { execFile } from 'child_process';
import { OCRServiceServer, runTesseract } from '../ocr-service-server';

describe('OCRServiceServer', () => {
  it('runs the executable with separate arguments', async () => {
    const ocr = new OCRServiceServer();

    await expect(ocr.checkTesseractAvailability()).resolves.toBe(true);
    expect(execFile).toHaveBeenCalledWith('tesseract', ['--version'], expect.any(Function));
  });

  it('keeps shell metacharacters inside individual file and option arguments', async () => {
    const imagePath = '/tmp/image; touch /tmp/pwned.png';
    const language = 'eng; echo unsafe';

    await runTesseract(imagePath, '/tmp/output file', language, 6);

    expect(execFile).toHaveBeenLastCalledWith(
      'tesseract',
      [imagePath, '/tmp/output file', '-l', language, '--psm', '6'],
      expect.any(Function),
    );
  });
});
