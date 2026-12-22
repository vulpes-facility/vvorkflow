/**
 * The text of a thrown value: the message of an error, or of a refusal that
 * a command of the app core sends as a plain object with a message, such as
 * the error of `new_window`. Any other value gives its text.
 */
export function errorText(thrown: unknown): string {
  return typeof thrown === 'object' &&
    thrown !== null &&
    'message' in thrown &&
    typeof thrown.message === 'string'
    ? thrown.message
    : String(thrown)
}
