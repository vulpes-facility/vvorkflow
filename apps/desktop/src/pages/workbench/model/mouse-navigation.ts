/** The side buttons use the same navigation commands as the keyboard. */
export function mouseNavigationAction(button: number) {
  if (button === 3) return 'go-back'
  if (button === 4) return 'go-forward'
}
