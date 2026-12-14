export const isOffice = (path: string) => /\.(pptx?|docx?|xlsx?)$/i.test(path)
export const isDocument = (path: string) =>
  /\.pdf$/i.test(path) || isOffice(path)
