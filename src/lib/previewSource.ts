// What the document preview may put in a frame. Uploaded files are whatever the employee chose, and a data: web page framed
// inside HR's screen could show them anything, so only a PDF is framed: by its declared type, or a file stored in our database.
const PB_FILES = 'https://pb.delcargo.us/api/files/';

/** The address to frame for this document, or null when it must not be framed (it can still be downloaded). */
export function pdfFrameSource(url: string, name: string): string | null {
  const isPdfName = name.toLowerCase().endsWith('.pdf');
  if (/^data:application\/pdf[;,]/i.test(url)) return url;
  // A browser that did not know the file's type uploads it as a plain stream: declare it a PDF, so it opens as one and nothing else.
  if (isPdfName && /^data:(application\/octet-stream)?[;,]/i.test(url)) return url.replace(/^data:[^;,]*/i, 'data:application/pdf');
  if (url.startsWith(PB_FILES) && url.split('?')[0].toLowerCase().endsWith('.pdf')) return url;
  return null;
}
