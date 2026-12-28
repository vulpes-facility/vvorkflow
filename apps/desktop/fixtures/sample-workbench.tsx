// The workbench with sample repositories, for the stories. It never goes into `src/`.
import { useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo } from 'react'
import { WorkbenchPage } from '../src/pages/workbench'
import { engineKeys } from '../src/pages/workbench/model/query-keys'
import { enginesKey, type EngineList } from '../src/shared/api'
import { engineId } from '../src/shared/lib'
import {
  sampleRepositories,
  sampleSource,
  type SampleRepository,
} from './repositories'
import { addFolder, openPath, sampleFileDrops } from './file-drops'
import { workbenchPorts, type WorkbenchArgs } from './workbench-ports'

export type SampleWorkbenchProps = Omit<
  WorkbenchArgs,
  'repositories' | 'explorer'
> & { repositories?: SampleRepository[] }

/**
 * The workbench page, with the sample repositories served as the engine would.
 * A change of the samples, as a story test makes it, reaches the Explorer like
 * an update from the engine: the queries read again.
 */
export function SampleWorkbench({
  repositories,
  ...props
}: SampleWorkbenchProps) {
  const queryClient = useQueryClient()
  const ports = workbenchPorts({
    fileDrops: sampleFileDrops,
    onAddFolder: addFolder,
    onOpenPath: openPath,
    ...props,
  })
  // The search reads the sample files, so that it finds their saves.
  const read = ports.files.source?.read
  const write = ports.files.source?.write
  const source = useMemo(
    () => sampleSource(repositories ?? [], read, write),
    [repositories, read, write],
  )
  // The queries keep their keys, so they show the old answers until they
  // read the new samples. The page reads them from its active engine.
  useEffect(() => {
    const catalog = queryClient.getQueryData<EngineList>(enginesKey)
    void queryClient.invalidateQueries({
      queryKey: engineKeys.explorer(engineId(catalog?.current), source.id),
    })
  }, [source, queryClient])
  const opened = useMemo(
    () => sampleRepositories(repositories ?? []),
    [repositories],
  )
  return (
    <WorkbenchPage
      {...ports}
      files={{
        ...ports.files,
        repositories: repositories ? opened : undefined,
        explorer: repositories ? source : undefined,
      }}
    />
  )
}
