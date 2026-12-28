import type { ContextType, ReactNode } from 'react'
import { ChangesContext } from '../model/changes'
import { CloseGuardContext, type CloseGuard } from '../model/close-guard'
import { PanelNoticesContext, type PanelNotices } from '../model/notices'
import { TabActions } from '../model/tab-actions'
import {
  JournalContext,
  type WorkspaceJournal,
} from '../model/workspace-journal'
import { EditorDocuments } from './editor/shared-document'
import {
  AgentPorts,
  AppPorts,
  EnginePorts,
  FilePorts,
  PanelState,
  SettingsPorts,
  TerminalPorts,
  WorkspacePorts,
  type WorkbenchPorts,
} from './ports'

interface WorkbenchProvidersProps {
  /** The ports of the page, as the panels of the editor area read them. */
  ports: Omit<WorkbenchPorts, 'connection'>
  panelState: ContextType<typeof PanelState>
  /** The journal of the workspace, or none with no workspace. */
  journal?: WorkspaceJournal
  guard: CloseGuard
  panelNotices: PanelNotices
  tabActions: ContextType<typeof TabActions>
  editorDocuments: ContextType<typeof EditorDocuments>
  children: ReactNode
}

/**
 * The contexts that the panels of the editor area and the views read: one
 * for each group of ports, the state of the panels, the journal, the
 * changes of the files, the close guard, the notices of the panels, the tab
 * actions, and the documents of the editors.
 */
export function WorkbenchProviders({
  ports,
  panelState,
  journal,
  guard,
  panelNotices,
  tabActions,
  editorDocuments,
  children,
}: WorkbenchProvidersProps) {
  return (
    <AppPorts value={ports.app}>
      <EnginePorts value={ports.engines}>
        <WorkspacePorts value={ports.workspaces}>
          <FilePorts value={ports.files}>
            <TerminalPorts value={ports.terminals}>
              <AgentPorts value={ports.agents}>
                <SettingsPorts value={ports.settings}>
                  <PanelState value={panelState}>
                    <JournalContext.Provider value={journal}>
                      <ChangesContext.Provider value={ports.files.changes}>
                        <CloseGuardContext.Provider value={guard}>
                          <PanelNoticesContext.Provider value={panelNotices}>
                            <TabActions.Provider value={tabActions}>
                              <EditorDocuments.Provider value={editorDocuments}>
                                {children}
                              </EditorDocuments.Provider>
                            </TabActions.Provider>
                          </PanelNoticesContext.Provider>
                        </CloseGuardContext.Provider>
                      </ChangesContext.Provider>
                    </JournalContext.Provider>
                  </PanelState>
                </SettingsPorts>
              </AgentPorts>
            </TerminalPorts>
          </FilePorts>
        </WorkspacePorts>
      </EnginePorts>
    </AppPorts>
  )
}
