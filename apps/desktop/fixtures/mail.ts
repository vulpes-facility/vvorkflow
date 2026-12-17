import type { MailRun, MailSource, MailSnapshot } from '../src/pages/workbench'

const codex: MailRun = {
  id: '843de0c5-5138-4785-affd-fcb12ce5b757',
  agent: 'codex',
}
const claude: MailRun = {
  id: 'cf4bac21-f537-4fe1-a85d-82427ad771ab',
  agent: 'claude',
  workspace: 'design.vvorkflow-workspace',
}
const windows: MailRun = {
  agent: 'agy',
  id: '3125ed36-6f42-46ea-b3d4-2f7fbba538e4',
  remote: {
    engine: '10d2711a-f776-41b6-a232-e6bb23195323',
    platform: 'windows',
    machine: 'Studio-PC',
    workspace: 'desktop-tests.vvorkflow-workspace',
  },
}
const check = '18f94934-7db8-488b-8fd9-db5f63e689e2'
const timeMs = new Date(2026, 11, 15, 15, 42).getTime()

export function sampleMail(): MailSource {
  let data: MailSnapshot = {
    machine: 'MacBook-Pro',
    runs: [codex, claude, windows],
    rooms: [
      {
        id: 'win-tests',
        description:
          'Windows installer checks with an active terminal before and after the update.',
        members: [codex.id, windows.id],
      },
      {
        id: 'release',
        description: '',
        members: [codex.id, claude.id],
      },
    ],
    messages: [
      {
        id: '69497cb0-2442-49f6-a51e-d91e5c42698f',
        room: 'win-tests',
        from: windows,
        to: codex,
        timeMs,
        replyTo: check,
        body: 'All 18 checks passed on Windows.\nThe terminal reattached after the update and kept the previous session.',
      },
      {
        id: check,
        room: 'win-tests',
        from: codex,
        to: windows,
        timeMs: timeMs - 180000,
        body: 'Can you check the Windows installer with a terminal open?',
      },
      {
        id: '830ed872-98ec-461e-ac87-d0814ea69a2c',
        room: 'release',
        broadcast: true,
        from: claude,
        to: codex,
        timeMs: timeMs - 360000,
        body: 'The update is ready for testing.',
      },
    ],
  }
  return {
    read: async () => data,
    subscribe(changed) {
      function deliver() {
        data = {
          machine: data.machine,
          runs: [codex, claude],
          messages: [
            {
              id: '2ae435c1-ec1c-4fe1-b8cf-86246d7d0ce9',
              from: codex,
              to: {
                agent: 'codex',
                id: 'ca5acdc2-12c5-4c17-85fe-e1509bdc944d',
              },
              timeMs: timeMs + 60000,
              body: '<b>Results</b> are ready.',
            },
            ...data.messages,
          ],
        }
        changed()
      }
      window.addEventListener('sample-mail', deliver)
      return () => window.removeEventListener('sample-mail', deliver)
    },
  }
}
