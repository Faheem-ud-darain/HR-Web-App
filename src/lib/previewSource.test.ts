import { describe, it, expect } from 'vitest';
import { pdfFrameSource } from './previewSource';

describe('pdfFrameSource', () => {
  it('frames PDFs', () => {
    expect(pdfFrameSource('data:application/pdf;base64,AA', 'cv.pdf')).toBe('data:application/pdf;base64,AA');
    expect(pdfFrameSource('data:application/octet-stream;base64,AA', 'cv.PDF')).toBe('data:application/pdf;base64,AA');
    expect(pdfFrameSource('https://pb.delcargo.us/api/files/a/b/cv.pdf?token=x', 'cv.pdf')).toBeTruthy();
    expect(pdfFrameSource('https://pb.delcargo.us/api/files/a/b/cv.pdf#page=2', 'cv.pdf')).toBeTruthy();
  });
  it('never frames a web page, whatever the file is called', () => {
    expect(pdfFrameSource('data:text/html;base64,AA', 'cv.pdf')).toBeNull();
    expect(pdfFrameSource('data:image/svg+xml;base64,AA', 'id.svg')).toBeNull();
    expect(pdfFrameSource('https://evil.test/cv.pdf', 'cv.pdf')).toBeNull();
  });
  it('goes by the stored file path, not what follows it', () => {
    expect(pdfFrameSource('https://pb.delcargo.us/api/files/a/b/document.html#cv.pdf', 'cv.pdf')).toBeNull();
    expect(pdfFrameSource('https://pb.delcargo.us/api/files/a/b/document.html?name=cv.pdf', 'cv.pdf')).toBeNull();
    expect(pdfFrameSource('https://pb.delcargo.us/api/files/../../x/cv.pdf', 'cv.pdf')).toBeNull();
  });
});
