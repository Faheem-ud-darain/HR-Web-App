import { compressImageToWebP, fileToDataUrl, MAX_DOCUMENT_IMAGE_BYTES, validatePdfSize } from '@/lib/imageCompressor';
import { isPdf, overBudgetMessage } from '@/lib/core/onboarding';

export type UploadedDoc = { name: string; data: string };

// Reads one chosen file into a stored document: a PDF as it is, an image squeezed to fit what is left of the shared size
// budget. Throws with words worth showing the person.
export async function readDocument(file: File, kind: 'pdf' | 'image', left: number): Promise<UploadedDoc> {
  if (kind === 'pdf') {
    if (!isPdf(file)) throw new Error('The CV must be a PDF file.');
    const tooBig = validatePdfSize(file);
    if (tooBig) throw new Error(tooBig);
    const data = await fileToDataUrl(file);
    if (data.length > left) throw new Error(overBudgetMessage(left));
    return { name: file.name, data };
  }
  if (left < 20_000) throw new Error(overBudgetMessage(left));
  const data = await compressImageToWebP(file, 0.75, Math.min(MAX_DOCUMENT_IMAGE_BYTES, left));
  // The compressor gives its best try even when that is still too big.
  if (data.length > left) throw new Error(overBudgetMessage(left));
  return { name: file.name, data };
}
