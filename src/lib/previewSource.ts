// What the document preview may put in a frame. Uploaded files are whatever the employee chose, and a web page framed inside
// HR's screen could show them anything, so only a PDF is framed, and only one carried in the record itself (uploads are
// stored as data: URLs). A link is never framed: nothing ties it to the person being reviewed.

/** The address to frame for this document, or null when it must not be framed (it can still be downloaded). */
export function pdfFrameSource(url: string, name: string): string | null {
  if (/^data:application\/pdf[;,]/i.test(url)) return url;
  // A browser that did not know the file's type uploads it as a plain stream: declare it a PDF, so it opens as one and nothing else.
  if (name.toLowerCase().endsWith('.pdf') && /^data:(application\/octet-stream)?[;,]/i.test(url)) return url.replace(/^data:[^;,]*/i, 'data:application/pdf');
  return null;
}
