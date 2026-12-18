// The engine can be on another OS. Keep its exact paths as keys and request
// arguments. Only shorten Windows drive and UNC names at the point of display.
export function displayPath(path: string): string {
  const normal = path
    .replace(/^[/\\]{2}\?[/\\](?=[a-z]:[/\\])/i, '')
    .replace(/^[/\\]{2}\?[/\\]UNC[/\\]/i, '\\\\')
  return /^(?:[a-z]:[/\\]|\\\\[^?.\\])/i.test(normal)
    ? normal.replaceAll('/', '\\')
    : path
}
