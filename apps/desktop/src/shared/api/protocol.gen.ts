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
  create_session: z
    .object({
      columns: z.number().int().gte(0).lte(65535).describe('2 to 500.'),
      rows: z.number().int().gte(0).lte(65535).describe('1 to 200.'),
      worktree: z
        .union([
          z
            .string()
            .describe(
              'The open worktree where the shell starts. None is the projects root.',
            ),
          z
            .null()
            .describe(
              'The open worktree where the shell starts. None is the projects root.',
            ),
        ])
        .describe(
          'The open worktree where the shell starts. None is the projects root.',
        )
        .optional(),
    })
    .describe(
      'Starts a terminal session: the shell of the user, in a pseudo-terminal of\nthis size.',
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
          'otherEngine',
        ])
        .describe(
          'The kind of an error: `notFound`, the path does not exist;\n`permissionDenied`, the path is outside the roots that the engine can\nreach; `invalidArgument`, the request is not valid, for example a relative\npath; `failedPrecondition`, the state does not let the request occur, for\nexample git is missing; `otherEngine`, an engine of another protocol\nversion has terminal sessions and does not stop, so the app starts no\nengine until the user stops that one (only the app core answers it). The\nvariants have no doc comments of their own, so that the schema keeps them\nas one plain enum.',
        ),
      message: z.string().describe('A sentence for the user.'),
    })
    .describe('A refused or failed request.'),
  event: z
    .any()
    .superRefine((x, ctx) => {
      const schemas = [
        z
          .object({
            event: z.literal('session.resized'),
            params: z.object({
              columns: z.number().int().gte(0).lte(65535),
              rows: z.number().int().gte(0).lte(65535),
              session: z.string(),
            }),
          })
          .describe(
            'The size of a session changed. The output after it is for this size.',
          ),
        z
          .object({
            event: z.literal('session.ended'),
            params: z.object({
              exitCode: z
                .union([
                  z
                    .number()
                    .int()
                    .gte(0)
                    .describe(
                      'The exit code of the shell: 0 to 4,294,967,295, or none.',
                    ),
                  z
                    .null()
                    .describe(
                      'The exit code of the shell: 0 to 4,294,967,295, or none.',
                    ),
                ])
                .describe(
                  'The exit code of the shell: 0 to 4,294,967,295, or none.',
                )
                .optional(),
              session: z.string(),
              signal: z
                .union([
                  z
                    .number()
                    .int()
                    .describe(
                      'The signal that ended the shell, or none. Always none on Windows.',
                    ),
                  z
                    .null()
                    .describe(
                      'The signal that ended the shell, or none. Always none on Windows.',
                    ),
                ])
                .describe(
                  'The signal that ended the shell, or none. Always none on Windows.',
                )
                .optional(),
            }),
          })
          .describe('A session ended. Nothing of the session comes after it.'),
        z
          .object({
            event: z.literal('connection.closed'),
            params: z.record(z.string(), z.any()),
          })
          .describe('The connection of the app core to the engine ended.'),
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
    .describe(
      'A message that the engine sends without a request, to the clients that\nwatch its subject, as a text frame. The app core also sends\n`connection.closed` to the web UI; the engine never sends it.',
    ),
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
  list_sessions: z
    .record(z.string(), z.any())
    .describe('Lists the terminal sessions.'),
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
  read_status: z
    .object({
      worktree: z.string().describe('The absolute path of the worktree.'),
    })
    .describe('Reads the git status of a worktree.'),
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
            method: z.literal('session.create'),
            params: z
              .object({
                columns: z
                  .number()
                  .int()
                  .gte(0)
                  .lte(65535)
                  .describe('2 to 500.'),
                rows: z.number().int().gte(0).lte(65535).describe('1 to 200.'),
                worktree: z
                  .union([
                    z
                      .string()
                      .describe(
                        'The open worktree where the shell starts. None is the projects root.',
                      ),
                    z
                      .null()
                      .describe(
                        'The open worktree where the shell starts. None is the projects root.',
                      ),
                  ])
                  .describe(
                    'The open worktree where the shell starts. None is the projects root.',
                  )
                  .optional(),
              })
              .describe(
                'Starts a terminal session: the shell of the user, in a pseudo-terminal of\nthis size.',
              ),
          })
          .describe('Starts a terminal session. Answers its [`SessionInfo`].'),
        z
          .object({
            method: z.literal('session.list'),
            params: z
              .record(z.string(), z.any())
              .describe('Lists the terminal sessions.'),
          })
          .describe(
            'Answers each [`SessionInfo`], in the order of their start.',
          ),
        z
          .object({
            method: z.literal('session.attach'),
            params: z
              .object({
                session: z
                  .string()
                  .describe(
                    'The id of the session: 16 lowercase hexadecimal digits.',
                  ),
              })
              .describe('Names a terminal session.'),
          })
          .describe(
            'Attaches the connection to a session: the screen comes, then the\noutput. Answers its [`SessionInfo`].',
          ),
        z
          .object({
            method: z.literal('session.detach'),
            params: z
              .object({
                session: z
                  .string()
                  .describe(
                    'The id of the session: 16 lowercase hexadecimal digits.',
                  ),
              })
              .describe('Names a terminal session.'),
          })
          .describe(
            'Detaches the connection from a session, which continues. Answers [`Done`].',
          ),
        z
          .object({
            method: z.literal('session.write'),
            params: z
              .object({
                data: z
                  .string()
                  .describe(
                    'The input bytes in Base64 (RFC 4648, with padding).',
                  ),
                session: z.string(),
              })
              .describe('Input for the program of a session.'),
          })
          .describe(
            'Sends input to the program of a session. Answers [`Done`] when the\ninput is in the queue of the session.',
          ),
        z
          .object({
            method: z.literal('session.resize'),
            params: z
              .object({
                columns: z.number().int().gte(0).lte(65535),
                rows: z.number().int().gte(0).lte(65535),
                session: z.string(),
              })
              .describe('A new size of a session.'),
          })
          .describe('Changes the size of a session. Answers [`Done`].'),
        z
          .object({
            method: z.literal('session.kill'),
            params: z
              .object({
                session: z
                  .string()
                  .describe(
                    'The id of the session: 16 lowercase hexadecimal digits.',
                  ),
              })
              .describe('Names a terminal session.'),
          })
          .describe(
            'Ends a session as the close of a terminal window does. Answers [`Done`].',
          ),
        z
          .object({
            method: z.literal('shutdown'),
            params: z
              .object({ force: z.union([z.boolean(), z.null()]).optional() })
              .describe(
                'Stops the engine process. An engine with sessions refuses it, unless\n`force` is true: then it ends all the sessions first.',
              ),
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
  resize_session: z
    .object({
      columns: z.number().int().gte(0).lte(65535),
      rows: z.number().int().gte(0).lte(65535),
      session: z.string(),
    })
    .describe('A new size of a session.'),
  session_info: z
    .object({
      columns: z.number().int().gte(0).lte(65535),
      folder: z
        .string()
        .describe('The absolute path of the folder where the shell started.'),
      id: z.string(),
      rows: z.number().int().gte(0).lte(65535),
      title: z
        .string()
        .describe(
          'The last title that the program set, or the name of the shell program.',
        ),
    })
    .describe('A terminal session.'),
  session_ref: z
    .object({
      session: z
        .string()
        .describe('The id of the session: 16 lowercase hexadecimal digits.'),
    })
    .describe('Names a terminal session.'),
  shutdown: z
    .object({ force: z.union([z.boolean(), z.null()]).optional() })
    .describe(
      'Stops the engine process. An engine with sessions refuses it, unless\n`force` is true: then it ends all the sessions first.',
    ),
  welcome: z
    .object({
      protocol: z.number().int().gte(0),
      root: z.string().describe('The absolute path of the projects root.'),
    })
    .describe(
      'The answer to [`Hello`] when the engine speaks the protocol of the client.',
    ),
  write_session: z
    .object({
      data: z
        .string()
        .describe('The input bytes in Base64 (RFC 4648, with padding).'),
      session: z.string(),
    })
    .describe('Input for the program of a session.'),
})
