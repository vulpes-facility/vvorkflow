// Runs first in each Office worker. Check the script policy in the worker,
// as in the Markdown block worker. WebKit can deliver the first request
// while the check is pending, even with a top-level await.
{
  const pending = []
  function hold(event) {
    event.stopImmediatePropagation()
    pending.push(event)
  }
  self.addEventListener('message', hold, true)
  const probe = 'data:text/javascript,'
  import(probe).then(
    () => {
      // Closing with a rejected promise alone makes the host wait for a
      // timeout. Report the refusal to the worker's error listener first.
      self.reportError(new Error('The Office worker has no policy.'))
      self.close()
    },
    () => {
      self.removeEventListener('message', hold, true)
      for (const event of pending) self.dispatchEvent(event)
      pending.length = 0
    },
  )
}
