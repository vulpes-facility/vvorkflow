// The app core gives this script the policy of the block worker, by the start
// of its name (src-tauri/src/worker_policy.rs). It tells if the policy holds,
// as the block worker itself does (src/shared/markdown/blocks/lock-down.ts).
import('data:text/javascript,').then(
  () => postMessage('no policy'),
  () => postMessage('policy'),
)
