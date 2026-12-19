import type { ComponentPropsWithRef } from 'react'

// Base UI can queue a focus request for the frame after a field unmounts.
// Keep the exit animation, but release focus and input as soon as closing starts.
export function renderPopup(
  props: ComponentPropsWithRef<'div'>,
  state: { open: boolean },
) {
  return <div {...props} inert={!state.open || props.inert} />
}
