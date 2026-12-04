/**
 * An upload failure this repository wrote the words for.
 *
 * The distinction is the point. The presigned flow crosses two boundaries the
 * browser can watch fail — this application's own prepare route, and the Blob
 * SDK's handshake with the store — and only one of them writes sentences meant
 * for a person. The SDK's are vendor strings ("Vercel Blob: Failed to retrieve
 * the presigned URL"), and they can carry a URL or a store detail; showing one
 * to an employee tells them nothing they can act on and exposes something they
 * did not ask about.
 *
 * So the storage seam throws this for everything an uploader is meant to read,
 * `cause` keeps whatever really happened for a developer, and the upload panel
 * shows `message` only for this type. A failure of any other shape gets the
 * panel's own generic sentence.
 *
 * Deliberately shared rather than `.client`: the panel that renders the message
 * runs on the server too, and a class the server build has replaced with
 * `undefined` makes `instanceof` a `TypeError` rather than a check.
 */
export class BlobUploadError extends Error {
  constructor(message: string, options?: { readonly cause?: unknown }) {
    super(message, options);
    this.name = "BlobUploadError";
  }
}
