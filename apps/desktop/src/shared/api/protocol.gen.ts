import { z } from 'zod'

export const protocol = z.object({
  changed_path: z
    .object({
      path: z.string(),
      status: z.enum([
        'added',
        'modified',
        'deleted',
        'untracked',
        'conflict',
        'ignored',
      ]),
    })
    .describe(
      'A path with a git status, relative to its worktree, with `/` between the\nnames. A folder that git reports as a whole, such as an ignored or an\nuntracked folder, ends with `/`.',
    ),
  create_directory: z
    .object({
      path: z
        .string()
        .describe(
          'The new folder, relative to the worktree, with `/` between the names.',
        ),
      worktree: z
        .string()
        .describe(
          'The absolute path of the worktree, as `folder.open` answered it.',
        ),
    })
    .describe('Makes a folder in a worktree.'),
  create_project: z
    .object({
      name: z
        .string()
        .describe(
          'The name of the folder: one name that each system accepts, which does\nnot start with a dot.',
        ),
    })
    .describe(
      'Makes a project: a new, empty folder directly in the projects root.',
    ),
  delete_entry: z
    .object({
      path: z.string().describe('The entry, relative to the worktree.'),
      worktree: z
        .string()
        .describe(
          'The absolute path of the worktree, as `folder.open` answered it.',
        ),
    })
    .describe(
      'Moves a file, a folder, or a symbolic link to the trash of the machine of\nthe engine.',
    ),
  directory_entry: z
    .object({ kind: z.enum(['file', 'folder']), name: z.string() })
    .describe('An entry of a folder.'),
  done: z
    .record(z.string(), z.any())
    .describe('The answer of a request that has no value.'),
  engine_error: z
    .object({
      code: z
        .enum([
          'notFound',
          'permissionDenied',
          'invalidArgument',
          'failedPrecondition',
          'conflict',
          'notText',
          'tooLarge',
        ])
        .describe(
          'The kind of an error: `notFound`, the path does not exist;\n`permissionDenied`, the path is outside the roots that the engine can\nreach; `invalidArgument`, the request is not valid, for example a relative\npath; `failedPrecondition`, the state does not let the request occur, for\nexample git is missing; `conflict`, the state is not the state that the\nclient read, for example a file changed after its read; `notText`, the\nfile is not text; `tooLarge`, the file is larger than the limit of the\nrequest. The variants have no doc comments of their own, so that the\nschema keeps them as one plain enum.',
        ),
      message: z.string().describe('A sentence for the user.'),
    })
    .describe('A refused or failed request.'),
  file_range: z
    .object({
      data: z
        .string()
        .describe('The bytes of the part, in Base64 (RFC 4648, with padding).'),
      revision: z
        .string()
        .describe(
          'An opaque text that changes when the file is another file, has\nanother size, or has another time of change.',
        ),
      size: z.number().int().gte(0).describe('The size of the file.'),
    })
    .describe('A part of a file, its size, and its revision.'),
  file_text: z
    .object({
      text: z
        .string()
        .describe(
          'The bytes of the file as UTF-8, with nothing changed: the line endings\nand a byte order mark stay.',
        ),
      version: z
        .string()
        .describe(
          'The SHA-256 of the bytes, as 64 lowercase hexadecimal characters.',
        ),
    })
    .describe('The text of a file, and its version.'),
  file_version: z
    .object({
      version: z
        .string()
        .describe(
          'The SHA-256 of the bytes, as 64 lowercase hexadecimal characters.',
        ),
    })
    .describe('The version of a file after a write.'),
  hello: z
    .object({ protocol: z.number().int().gte(0) })
    .describe('Starts a connection with the protocol version of the client.'),
  list_directory: z
    .object({
      path: z
        .string()
        .describe(
          'The folder, relative to the worktree, with `/` between the names.\nAn empty path is the worktree itself.',
        ),
      worktree: z.string().describe('The absolute path of the worktree.'),
    })
    .describe(
      'Lists one folder of a worktree. The engine reads only this folder, so that\na large tree, such as `node_modules`, costs nothing until the user opens it.',
    ),
  list_projects: z
    .record(z.string(), z.any())
    .describe('Lists the projects: the folders directly in the projects root.'),
  open_folder: z
    .object({
      path: z
        .string()
        .describe('An absolute path on the machine of the engine.'),
    })
    .describe(
      'Opens a folder: a git repository, or a plain folder.\nThe engine adds the folder, and each worktree of its repository, to the\nroots that later requests can reach (core value 6).',
    ),
  project: z
    .object({
      git: z.boolean().describe('True when the folder has a `.git` entry.'),
      name: z.string(),
      path: z
        .string()
        .describe('The absolute path, which `folder.open` takes.'),
    })
    .describe('A folder directly in the projects root.'),
  read_file: z
    .object({
      path: z
        .string()
        .describe(
          'The file, relative to the worktree, with `/` between the names.',
        ),
      worktree: z
        .string()
        .describe(
          'The absolute path of the worktree, as `folder.open` answered it.',
        ),
    })
    .describe('Reads a text file of a worktree.'),
  read_range: z
    .object({
      length: z
        .number()
        .int()
        .gte(0)
        .describe(
          'The largest number of bytes of the part, from 0 to 1,048,576.',
        ),
      offset: z
        .number()
        .int()
        .gte(0)
        .describe('The first byte of the part, at most 2^53 − 1.'),
      path: z
        .string()
        .describe(
          'The file, relative to the worktree, with `/` between the names.',
        ),
      revision: z
        .union([
          z
            .string()
            .describe(
              'The revision of an earlier read. The engine refuses the read when the\nfile has another one.',
            ),
          z
            .null()
            .describe(
              'The revision of an earlier read. The engine refuses the read when the\nfile has another one.',
            ),
        ])
        .describe(
          'The revision of an earlier read. The engine refuses the read when the\nfile has another one.',
        )
        .optional(),
      worktree: z
        .string()
        .describe(
          'The absolute path of the worktree, as `folder.open` answered it.',
        ),
    })
    .describe(
      'Reads a part of a regular file of a worktree, of each size, for a viewer\nof images, videos, and sounds.',
    ),
  read_status: z
    .object({
      worktree: z.string().describe('The absolute path of the worktree.'),
    })
    .describe('Reads the git status of a worktree.'),
  rename_entry: z
    .object({
      from: z.string().describe('The entry, relative to the worktree.'),
      to: z.string().describe('The new path, relative to the worktree.'),
      worktree: z
        .string()
        .describe(
          'The absolute path of the worktree, as `folder.open` answered it.',
        ),
    })
    .describe(
      'Gives a file, a folder, or a symbolic link a new path in its worktree.',
    ),
  repository: z
    .object({
      git: z
        .boolean()
        .describe('False for a plain folder, which has no git status.'),
      name: z.string().describe('The name of the folder of the main worktree.'),
      worktrees: z.array(
        z
          .object({
            branch: z
              .union([
                z
                  .string()
                  .describe(
                    'The checked-out branch, without `refs/heads/`. None when the HEAD is\ndetached, or for a plain folder.',
                  ),
                z
                  .null()
                  .describe(
                    'The checked-out branch, without `refs/heads/`. None when the HEAD is\ndetached, or for a plain folder.',
                  ),
              ])
              .describe(
                'The checked-out branch, without `refs/heads/`. None when the HEAD is\ndetached, or for a plain folder.',
              )
              .optional(),
            current: z
              .boolean()
              .describe('True for the worktree of the opened folder.'),
            path: z.string().describe('The absolute path of the worktree.'),
          })
          .describe('One worktree of a repository.'),
      ),
    })
    .describe(
      'A repository and its worktrees, or a plain folder as one worktree.',
    ),
  request: z
    .any()
    .superRefine((x, ctx) => {
      const schemas = [
        z
          .object({
            method: z.literal('hello'),
            params: z
              .object({ protocol: z.number().int().gte(0) })
              .describe(
                'Starts a connection with the protocol version of the client.',
              ),
          })
          .describe('The first request of a connection. Answers [`Welcome`].'),
        z
          .object({
            method: z.literal('project.list'),
            params: z
              .record(z.string(), z.any())
              .describe(
                'Lists the projects: the folders directly in the projects root.',
              ),
          })
          .describe('Answers each [`Project`] in the projects root.'),
        z
          .object({
            method: z.literal('project.create'),
            params: z
              .object({
                name: z
                  .string()
                  .describe(
                    'The name of the folder: one name that each system accepts, which does\nnot start with a dot.',
                  ),
              })
              .describe(
                'Makes a project: a new, empty folder directly in the projects root.',
              ),
          })
          .describe(
            'Makes a folder in the projects root. Answers its [`Project`].',
          ),
        z
          .object({
            method: z.literal('folder.open'),
            params: z
              .object({
                path: z
                  .string()
                  .describe('An absolute path on the machine of the engine.'),
              })
              .describe(
                'Opens a folder: a git repository, or a plain folder.\nThe engine adds the folder, and each worktree of its repository, to the\nroots that later requests can reach (core value 6).',
              ),
          })
          .describe('Answers a [`Repository`].'),
        z
          .object({
            method: z.literal('directory.list'),
            params: z
              .object({
                path: z
                  .string()
                  .describe(
                    'The folder, relative to the worktree, with `/` between the names.\nAn empty path is the worktree itself.',
                  ),
                worktree: z
                  .string()
                  .describe('The absolute path of the worktree.'),
              })
              .describe(
                'Lists one folder of a worktree. The engine reads only this folder, so that\na large tree, such as `node_modules`, costs nothing until the user opens it.',
              ),
          })
          .describe('Answers each [`DirectoryEntry`] of the folder.'),
        z
          .object({
            method: z.literal('git.status'),
            params: z
              .object({
                worktree: z
                  .string()
                  .describe('The absolute path of the worktree.'),
              })
              .describe('Reads the git status of a worktree.'),
          })
          .describe('Answers each [`ChangedPath`] of the worktree.'),
        z
          .object({
            method: z.literal('file.read'),
            params: z
              .object({
                path: z
                  .string()
                  .describe(
                    'The file, relative to the worktree, with `/` between the names.',
                  ),
                worktree: z
                  .string()
                  .describe(
                    'The absolute path of the worktree, as `folder.open` answered it.',
                  ),
              })
              .describe('Reads a text file of a worktree.'),
          })
          .describe('Answers the [`FileText`] of a file.'),
        z
          .object({
            method: z.literal('file.write'),
            params: z
              .object({
                expected: z
                  .union([
                    z
                      .string()
                      .describe(
                        'The version of the file that the text replaces. With none, the engine\nmakes a new file, and refuses a name that is there.',
                      ),
                    z
                      .null()
                      .describe(
                        'The version of the file that the text replaces. With none, the engine\nmakes a new file, and refuses a name that is there.',
                      ),
                  ])
                  .describe(
                    'The version of the file that the text replaces. With none, the engine\nmakes a new file, and refuses a name that is there.',
                  )
                  .optional(),
                path: z
                  .string()
                  .describe(
                    'The file, relative to the worktree, with `/` between the names.',
                  ),
                text: z.string(),
                worktree: z
                  .string()
                  .describe(
                    'The absolute path of the worktree, as `folder.open` answered it.',
                  ),
              })
              .describe('Writes the text of a file of a worktree.'),
          })
          .describe('Writes a file. Answers its new [`FileVersion`].'),
        z
          .object({
            method: z.literal('git.show'),
            params: z
              .object({
                path: z
                  .string()
                  .describe(
                    'The file, relative to the worktree, with `/` between the names.',
                  ),
                worktree: z
                  .string()
                  .describe(
                    'The absolute path of the worktree, as `folder.open` answered it.',
                  ),
              })
              .describe(
                'Reads the text of a file in the commit `HEAD` of its worktree, for the\ndiff.',
              ),
          })
          .describe('Answers the [`FileText`] of a file in the commit `HEAD`.'),
        z
          .object({
            method: z.literal('file.readRange'),
            params: z
              .object({
                length: z
                  .number()
                  .int()
                  .gte(0)
                  .describe(
                    'The largest number of bytes of the part, from 0 to 1,048,576.',
                  ),
                offset: z
                  .number()
                  .int()
                  .gte(0)
                  .describe('The first byte of the part, at most 2^53 − 1.'),
                path: z
                  .string()
                  .describe(
                    'The file, relative to the worktree, with `/` between the names.',
                  ),
                revision: z
                  .union([
                    z
                      .string()
                      .describe(
                        'The revision of an earlier read. The engine refuses the read when the\nfile has another one.',
                      ),
                    z
                      .null()
                      .describe(
                        'The revision of an earlier read. The engine refuses the read when the\nfile has another one.',
                      ),
                  ])
                  .describe(
                    'The revision of an earlier read. The engine refuses the read when the\nfile has another one.',
                  )
                  .optional(),
                worktree: z
                  .string()
                  .describe(
                    'The absolute path of the worktree, as `folder.open` answered it.',
                  ),
              })
              .describe(
                'Reads a part of a regular file of a worktree, of each size, for a viewer\nof images, videos, and sounds.',
              ),
          })
          .describe('Answers a [`FileRange`]: a part of a file of each size.'),
        z
          .object({
            method: z.literal('directory.create'),
            params: z
              .object({
                path: z
                  .string()
                  .describe(
                    'The new folder, relative to the worktree, with `/` between the names.',
                  ),
                worktree: z
                  .string()
                  .describe(
                    'The absolute path of the worktree, as `folder.open` answered it.',
                  ),
              })
              .describe('Makes a folder in a worktree.'),
          })
          .describe('Makes a folder. Answers [`Done`].'),
        z
          .object({
            method: z.literal('entry.rename'),
            params: z
              .object({
                from: z
                  .string()
                  .describe('The entry, relative to the worktree.'),
                to: z
                  .string()
                  .describe('The new path, relative to the worktree.'),
                worktree: z
                  .string()
                  .describe(
                    'The absolute path of the worktree, as `folder.open` answered it.',
                  ),
              })
              .describe(
                'Gives a file, a folder, or a symbolic link a new path in its worktree.',
              ),
          })
          .describe(
            'Gives an entry a new path in its worktree. Answers [`Done`].',
          ),
        z
          .object({
            method: z.literal('entry.delete'),
            params: z
              .object({
                path: z
                  .string()
                  .describe('The entry, relative to the worktree.'),
                worktree: z
                  .string()
                  .describe(
                    'The absolute path of the worktree, as `folder.open` answered it.',
                  ),
              })
              .describe(
                'Moves a file, a folder, or a symbolic link to the trash of the machine of\nthe engine.',
              ),
          })
          .describe('Moves an entry to the trash. Answers [`Done`].'),
        z
          .object({
            method: z.literal('shutdown'),
            params: z
              .record(z.string(), z.any())
              .describe('Stops the engine process.'),
          })
          .describe(
            'Stops the engine process. Answers [`Done`], then the process stops.\nIt is valid before `hello`, and its shape never changes, so that each\napp can stop an engine of an older version.',
          ),
      ]
      const { errors, failed } = schemas.reduce<{
        errors: z.core.$ZodIssue[]
        failed: number
      }>(
        ({ errors, failed }, schema) =>
          ((result) =>
            result.error
              ? {
                  errors: [...errors, ...result.error.issues],
                  failed: failed + 1,
                }
              : { errors, failed })(schema.safeParse(x)),
        { errors: [], failed: 0 },
      )
      const passed = schemas.length - failed
      if (passed !== 1) {
        ctx.addIssue(
          errors.length
            ? {
                path: [],
                code: 'invalid_union',
                errors: [errors],
                message:
                  'Invalid input: Should pass single schema. Passed ' + passed,
              }
            : {
                path: [],
                code: 'custom',
                errors: [errors],
                message:
                  'Invalid input: Should pass single schema. Passed ' + passed,
              },
        )
      }
    })
    .describe('A request to the engine: its method, and its params.'),
  show_file: z
    .object({
      path: z
        .string()
        .describe(
          'The file, relative to the worktree, with `/` between the names.',
        ),
      worktree: z
        .string()
        .describe(
          'The absolute path of the worktree, as `folder.open` answered it.',
        ),
    })
    .describe(
      'Reads the text of a file in the commit `HEAD` of its worktree, for the\ndiff.',
    ),
  shutdown: z.record(z.string(), z.any()).describe('Stops the engine process.'),
  welcome: z
    .object({
      protocol: z.number().int().gte(0),
      root: z.string().describe('The absolute path of the projects root.'),
    })
    .describe(
      'The answer to [`Hello`] when the engine speaks the protocol of the client.',
    ),
  write_file: z
    .object({
      expected: z
        .union([
          z
            .string()
            .describe(
              'The version of the file that the text replaces. With none, the engine\nmakes a new file, and refuses a name that is there.',
            ),
          z
            .null()
            .describe(
              'The version of the file that the text replaces. With none, the engine\nmakes a new file, and refuses a name that is there.',
            ),
        ])
        .describe(
          'The version of the file that the text replaces. With none, the engine\nmakes a new file, and refuses a name that is there.',
        )
        .optional(),
      path: z
        .string()
        .describe(
          'The file, relative to the worktree, with `/` between the names.',
        ),
      text: z.string(),
      worktree: z
        .string()
        .describe(
          'The absolute path of the worktree, as `folder.open` answered it.',
        ),
    })
    .describe('Writes the text of a file of a worktree.'),
})
