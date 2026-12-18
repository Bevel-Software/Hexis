import type { FileReader, ReadOrigin, ReadResult } from './file-reader.js';
import {
  IMAGE_EXTENSIONS,
  IMAGE_MAX_RAW_BYTES,
  imageDimensions,
  imageMimeType,
  imageNote,
  oversizedImageNotice,
} from './image-read.js';

/**
 * FileReader over the image types `read_file` returns as a native MCP image
 * content block (`.svg` is text and stays on the text path). Within the raw
 * cap the read yields the picture itself (base64 + mime + the self-describing
 * note); over it, the honest downscale refusal — see image-read.ts for the
 * cap arithmetic and header-parsing details.
 *
 * No `greppableText`: a picture is never text-searchable. Not `textEditable`
 * either: a picture is bytes, and text written to `logo.png` could only
 * produce a broken image — new pictures arrive through upload, existing ones
 * travel with copy_file/move_file.
 */
export class ImageReader implements FileReader {
  readonly extensions: readonly string[] = IMAGE_EXTENSIONS;
  readonly textEditable = false;
  readonly fileKind = 'image' as const;

  mimeFor(path: string): string {
    return imageMimeType(path);
  }

  async read(bytes: Buffer, path: string, origin?: ReadOrigin): Promise<ReadResult> {
    const mime = imageMimeType(path);
    const cap = origin?.imageMaxBytes ?? IMAGE_MAX_RAW_BYTES;
    if (bytes.length > cap) {
      return { kind: 'refusal', message: oversizedImageNotice(path, mime, bytes.length, cap) };
    }
    return {
      kind: 'image',
      data: bytes.toString('base64'),
      mimeType: mime,
      note: imageNote(path, mime, bytes.length, imageDimensions(bytes)),
    };
  }
}
