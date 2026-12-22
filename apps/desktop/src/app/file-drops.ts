/**
 * Refuses each drag of files from the system, before any part of the page
 * sees it. The windows have no drop handler of Tauri (`dragDropEnabled:
 * false`), which on Windows takes the place of the drag and drop of the
 * page. Without that handler, a webview opens a dropped file in the place of
 * the app, and the editor puts the text of a dropped file in the document.
 * The app takes no files by a drop, as with the handler.
 */
export function refuseFileDrops(target: EventTarget) {
  for (const type of ['dragenter', 'dragover', 'drop'])
    target.addEventListener(
      type,
      (event) => {
        const transfer = (event as DragEvent).dataTransfer
        if (!transfer?.types.includes('Files')) return
        event.preventDefault()
        event.stopPropagation()
        transfer.dropEffect = 'none'
      },
      { capture: true },
    )
}
