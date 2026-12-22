import { mediaKind } from './media'

export const isOffice = (path: string) => /\.(pptx?|docx?|xlsx?)$/i.test(path)
export const isDocument = (path: string) =>
  /\.pdf$/i.test(path) || isOffice(path)

/** Whether a file opens in the text editor: no media file and no document. */
export const isTextFile = (path: string) =>
  !mediaKind(path) && !isDocument(path)
