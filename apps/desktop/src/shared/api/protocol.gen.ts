import { z } from 'zod'

export const protocol = z.object({
  agent_catalog: z
    .object({
      agent: z.enum(['claude', 'codex', 'agy']),
      cliVersion: z
        .union([
          z
            .string()
            .describe(
              'The version of the program, or none when it was not found.',
            ),
          z
            .null()
            .describe(
              'The version of the program, or none when it was not found.',
            ),
        ])
        .describe('The version of the program, or none when it was not found.')
        .optional(),
      efforts: z.array(z.string()),
      error: z
        .union([
          z
            .string()
            .describe('Why the last read failed. The last good read stays.'),
          z
            .null()
            .describe('Why the last read failed. The last good read stays.'),
        ])
        .describe('Why the last read failed. The last good read stays.')
        .optional(),
      models: z.array(
        z.object({
          defaultEffort: z.union([z.string(), z.null()]).optional(),
          efforts: z.union([z.array(z.string()), z.null()]).optional(),
          id: z.string(),
          isDefault: z.boolean(),
          label: z.union([z.string(), z.null()]).optional(),
        }),
      ),
      source: z
        .union([
          z.any().superRefine((x, ctx) => {
            const schemas = [
              z.literal('cli').describe('The program listed its models.'),
              z
                .literal('aliases')
                .describe('The aliases that the program documents.'),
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
                        'Invalid input: Should pass single schema. Passed ' +
                        passed,
                    }
                  : {
                      path: [],
                      code: 'custom',
                      errors: [errors],
                      message:
                        'Invalid input: Should pass single schema. Passed ' +
                        passed,
                    },
              )
            }
          }),
          z.null(),
        ])
        .describe('Where the last good read came from, or none.')
        .optional(),
      stale: z
        .boolean()
        .describe('The program changed since the last good read.')
        .default(false),
      updatedAt: z
        .union([
          z
            .number()
            .int()
            .gte(0)
            .describe('UTC milliseconds of the last good read, or none.'),
          z.null().describe('UTC milliseconds of the last good read, or none.'),
        ])
        .describe('UTC milliseconds of the last good read, or none.')
        .optional(),
    })
    .describe('The models and the efforts of one agent program.'),
  agent_commands: z
    .object({
      agy: z
        .union([
          z
            .object({
              args: z
                .union([z.string(), z.array(z.string())])
                .describe(
                  'The arguments of an [`AgentCommand`]: the line as the owner entered it,\nor the list of separate arguments of older settings, which stays as it is\nuntil the owner edits it. Only the engine knows the shell that reads the\nline.',
                ),
              program: z.string(),
            })
            .describe(
              'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
            ),
          z
            .null()
            .describe(
              'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
            ),
        ])
        .describe(
          'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
        )
        .optional(),
      claude: z
        .union([
          z
            .object({
              args: z
                .union([z.string(), z.array(z.string())])
                .describe(
                  'The arguments of an [`AgentCommand`]: the line as the owner entered it,\nor the list of separate arguments of older settings, which stays as it is\nuntil the owner edits it. Only the engine knows the shell that reads the\nline.',
                ),
              program: z.string(),
            })
            .describe(
              'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
            ),
          z
            .null()
            .describe(
              'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
            ),
        ])
        .describe(
          'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
        )
        .optional(),
      codex: z
        .union([
          z
            .object({
              args: z
                .union([z.string(), z.array(z.string())])
                .describe(
                  'The arguments of an [`AgentCommand`]: the line as the owner entered it,\nor the list of separate arguments of older settings, which stays as it is\nuntil the owner edits it. Only the engine knows the shell that reads the\nline.',
                ),
              program: z.string(),
            })
            .describe(
              'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
            ),
          z
            .null()
            .describe(
              'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
            ),
        ])
        .describe(
          'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
        )
        .optional(),
    })
    .strict()
    .describe(
      'The [`AgentCommand`] of each agent program of an engine, or none for the\nprogram that the engine finds with no arguments.',
    ),
  agent_launch_policy: z
    .object({
      enabled: z.boolean().default(false),
      maxConcurrent: z
        .number()
        .int()
        .gte(0)
        .lte(255)
        .describe('The launched sessions that run at once: 1 to 4.')
        .default(2),
      profiles: z
        .object({
          agy: z
            .object({
              defaultEffort: z.union([z.string(), z.null()]).optional(),
              defaultModel: z.union([z.string(), z.null()]).optional(),
              efforts: z.array(z.string()).default([]),
              enabled: z.boolean().default(false),
              models: z.array(z.string()).default([]),
            })
            .describe(
              'The models and the efforts that an agent may launch with.',
            )
            .default({ efforts: [], enabled: false, models: [] }),
          claude: z
            .object({
              defaultEffort: z.union([z.string(), z.null()]).optional(),
              defaultModel: z.union([z.string(), z.null()]).optional(),
              efforts: z.array(z.string()).default([]),
              enabled: z.boolean().default(false),
              models: z.array(z.string()).default([]),
            })
            .describe(
              'The models and the efforts that an agent may launch with.',
            )
            .default({ efforts: [], enabled: false, models: [] }),
          codex: z
            .object({
              defaultEffort: z.union([z.string(), z.null()]).optional(),
              defaultModel: z.union([z.string(), z.null()]).optional(),
              efforts: z.array(z.string()).default([]),
              enabled: z.boolean().default(false),
              models: z.array(z.string()).default([]),
            })
            .describe(
              'The models and the efforts that an agent may launch with.',
            )
            .default({ efforts: [], enabled: false, models: [] }),
          shell: z
            .object({ enabled: z.boolean().default(false) })
            .strict()
            .describe('A shell has no model and no effort.')
            .default({ enabled: false }),
        })
        .default({
          agy: { efforts: [], enabled: false, models: [] },
          claude: { efforts: [], enabled: false, models: [] },
          codex: { efforts: [], enabled: false, models: [] },
          shell: { enabled: false },
        }),
    })
    .describe(
      'What the owner lets agents launch through `vv ide`\n(`docs/architecture/limits.md`). Each field has a default, so the policy\nof an engine without a file is off.',
    ),
  agent_program: z.object({
    command: z.string(),
    path: z.union([z.string(), z.null()]).optional(),
    usage: z
      .union([
        z
          .object({
            agent: z.enum(['claude', 'codex', 'agy']),
            details: z
              .union([
                z.object({
                  lifetimeTokens: z
                    .union([z.number().int().gte(0), z.null()])
                    .optional(),
                  sessionCostMicrosUsd: z
                    .union([z.number().int().gte(0), z.null()])
                    .optional(),
                  sessionInputTokens: z
                    .union([z.number().int().gte(0), z.null()])
                    .optional(),
                  sessionOutputTokens: z
                    .union([z.number().int().gte(0), z.null()])
                    .optional(),
                }),
                z.null(),
              ])
              .optional(),
            stale: z.boolean(),
            updatedAt: z
              .union([z.number().int().gte(1).lte(253402300799), z.null()])
              .optional(),
            windows: z
              .array(
                z.object({
                  group: z.union([z.string(), z.null()]).optional(),
                  period: z.string(),
                  remainingBps: z
                    .number()
                    .int()
                    .gte(0)
                    .lte(10000)
                    .describe(
                      'A value of 10000 means the full allowance remains.',
                    ),
                  resetsAt: z
                    .union([
                      z.number().int().gte(1).lte(253402300799),
                      z.null(),
                    ])
                    .optional(),
                }),
              )
              .max(128),
          })
          .describe(
            'The last report for display until the first live usage answer.',
          ),
        z
          .null()
          .describe(
            'The last report for display until the first live usage answer.',
          ),
      ])
      .describe(
        'The last report for display until the first live usage answer.',
      )
      .optional(),
  }),
  agent_usage: z
    .object({
      agent: z.enum(['claude', 'codex', 'agy']),
      details: z
        .union([
          z.object({
            lifetimeTokens: z
              .union([z.number().int().gte(0), z.null()])
              .optional(),
            sessionCostMicrosUsd: z
              .union([z.number().int().gte(0), z.null()])
              .optional(),
            sessionInputTokens: z
              .union([z.number().int().gte(0), z.null()])
              .optional(),
            sessionOutputTokens: z
              .union([z.number().int().gte(0), z.null()])
              .optional(),
          }),
          z.null(),
        ])
        .optional(),
      stale: z.boolean(),
      updatedAt: z
        .union([z.number().int().gte(1).lte(253402300799), z.null()])
        .optional(),
      windows: z
        .array(
          z.object({
            group: z.union([z.string(), z.null()]).optional(),
            period: z.string(),
            remainingBps: z
              .number()
              .int()
              .gte(0)
              .lte(10000)
              .describe('A value of 10000 means the full allowance remains.'),
            resetsAt: z
              .union([z.number().int().gte(1).lte(253402300799), z.null()])
              .optional(),
          }),
        )
        .max(128),
    })
    .describe(
      'Times are UTC seconds. Only the client converts them to local time.',
    ),
  attach_session: z
    .object({
      passiveOutput: z
        .union([
          z
            .boolean()
            .describe(
              'Accept output frames of kind 2. Older engines ignore this field.',
            ),
          z
            .null()
            .describe(
              'Accept output frames of kind 2. Older engines ignore this field.',
            ),
        ])
        .describe(
          'Accept output frames of kind 2. Older engines ignore this field.',
        )
        .optional(),
      scrollback: z
        .union([
          z
            .number()
            .int()
            .gte(0)
            .describe(
              'Requested lines of normal screen history. Omit to keep the current limit.',
            ),
          z
            .null()
            .describe(
              'Requested lines of normal screen history. Omit to keep the current limit.',
            ),
        ])
        .describe(
          'Requested lines of normal screen history. Omit to keep the current limit.',
        )
        .optional(),
      session: z.string(),
    })
    .describe(
      'A terminal that can render output without answering its queries.',
    ),
  attribution: z.object({
    author: z.string(),
    branch: z.string(),
    commit: z.string().describe('Empty for a line that has no commit.'),
    contains: z.array(z.string()),
    original: z.number().int().gte(0),
    path: z.string(),
    summary: z.string(),
    time: z.number().int(),
  }),
  browse_folder: z
    .object({
      child: z
        .union([
          z
            .string()
            .describe(
              'One name of a folder in `path`, which the engine joins to it.',
            ),
          z
            .null()
            .describe(
              'One name of a folder in `path`, which the engine joins to it.',
            ),
        ])
        .describe(
          'One name of a folder in `path`, which the engine joins to it.',
        )
        .optional(),
      path: z
        .union([
          z
            .string()
            .describe(
              'The absolute path of the folder, as a [`FolderListing`] gave it or as\nthe user typed it, or none for the projects root.',
            ),
          z
            .null()
            .describe(
              'The absolute path of the folder, as a [`FolderListing`] gave it or as\nthe user typed it, or none for the projects root.',
            ),
        ])
        .describe(
          'The absolute path of the folder, as a [`FolderListing`] gave it or as\nthe user typed it, or none for the projects root.',
        )
        .optional(),
    })
    .describe(
      'Reads one folder of the computer of the engine for the folder picker of\na window on another computer (`docs/architecture/peers.md`, "Remote\nengine", rule 5): its folders, and never its files. The client never\nsplits or joins a path of the engine computer.',
    ),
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
  clear_mail_history: z
    .object({
      target: z
        .union([
          z
            .object({
              id: z
                .string()
                .describe('The public ID of an agent, or the ID of a room.'),
              kind: z.enum(['agent', 'room']),
            })
            .describe('An agent ledger or a room log of the mail history.'),
          z
            .null()
            .describe('An agent ledger or a room log of the mail history.'),
        ])
        .describe('An agent ledger or a room log of the mail history.')
        .optional(),
    })
    .describe(
      'Clears one ledger or room log, or without a target the whole history.',
    ),
  copy_range: z
    .object({
      data: z
        .string()
        .describe('The bytes of the part, in Base64 (RFC 4648, with padding).'),
      executable: z
        .union([
          z
            .boolean()
            .describe(
              'Whether the file has an execute bit of Unix, for the owner, the group\nor the others. A system with no such bit, as Windows, gives none.',
            ),
          z
            .null()
            .describe(
              'Whether the file has an execute bit of Unix, for the owner, the group\nor the others. A system with no such bit, as Windows, gives none.',
            ),
        ])
        .describe(
          'Whether the file has an execute bit of Unix, for the owner, the group\nor the others. A system with no such bit, as Windows, gives none.',
        )
        .optional(),
      generation: z
        .string()
        .describe(
          'An opaque text that stays the same for the whole connection. A change\nof what the engine shares ends the connection, so a copy of another\ngeneration may come from a policy that no longer holds.',
        ),
      name: z
        .string()
        .describe('The name of the file, as the engine found it.'),
      revision: z
        .string()
        .describe(
          'An opaque text that changes when the file is another file, has\nanother size, or has another time of change.',
        ),
      size: z.number().int().gte(0).describe('The size of the file.'),
    })
    .describe(
      'A part of a file for a copy, with its size, its revision, its name, its\nexecute bit, and the generation of the connection.',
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
  create_loose: z
    .object({
      path: z.string().describe('The absolute path of the new file.'),
      text: z.string(),
      worktrees: z
        .array(z.string())
        .describe(
          'The worktrees that the client knows, as `folder.open` answered them:\na path in an open one of these is refused, because the client writes\nit with `file.write`.',
        ),
    })
    .describe(
      'Makes a new file with the text at an absolute path outside the worktrees\nthat the client knows, which the user chose in a save dialog of the\nsystem. Only a client on the computer of the engine makes one, never\nover a file that is there, and only on a drive of that computer.',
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
      profile: z
        .union([
          z
            .string()
            .describe('A shell profile name. None selects the default shell.'),
          z
            .null()
            .describe('A shell profile name. None selects the default shell.'),
        ])
        .describe('A shell profile name. None selects the default shell.')
        .optional(),
      rows: z.number().int().gte(0).lte(65535).describe('1 to 200.'),
      workspace: z
        .union([
          z
            .string()
            .describe(
              'The key of the workspace that the session belongs to. Since protocol\n5.',
            ),
          z
            .null()
            .describe(
              'The key of the workspace that the session belongs to. Since protocol\n5.',
            ),
        ])
        .describe(
          'The key of the workspace that the session belongs to. Since protocol\n5.',
        )
        .optional(),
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
      'Starts a terminal session: the shell of a profile of the engine, in a\npseudo-terminal of this size.',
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
  display_snapshot: z.object({
    entries: z.array(
      z.object({
        engine: z.union([z.string(), z.null()]).optional(),
        revision: z.number().int().gte(0),
        value: z.any().superRefine((x, ctx) => {
          const schemas = [
            z
              .object({
                data: z.array(
                  z
                    .object({
                      drafts: z
                        .union([
                          z
                            .number()
                            .int()
                            .gte(0)
                            .describe(
                              'Only for a local workspace. Remote draft counts belong to the app.',
                            ),
                          z
                            .null()
                            .describe(
                              'Only for a local workspace. Remote draft counts belong to the app.',
                            ),
                        ])
                        .describe(
                          'Only for a local workspace. Remote draft counts belong to the app.',
                        )
                        .optional(),
                      file: z.union([z.string(), z.null()]).optional(),
                      key: z.string(),
                      name: z.string(),
                      terminals: z
                        .union([z.number().int().gte(0), z.null()])
                        .optional(),
                    })
                    .strict(),
                ),
                kind: z.literal('workspaces'),
              })
              .strict(),
            z
              .object({
                data: z.enum(['online', 'offline']),
                kind: z.literal('reachability'),
              })
              .strict(),
            z
              .object({
                data: z
                  .object({
                    buildLabel: z.union([z.string(), z.null()]).optional(),
                    engineVersion: z.union([z.string(), z.null()]).optional(),
                    protocol: z.number().int().gte(0),
                  })
                  .strict(),
                kind: z.literal('facts'),
              })
              .strict(),
            z
              .object({
                data: z.array(
                  z.object({ default: z.boolean(), name: z.string() }).strict(),
                ),
                kind: z.literal('profiles'),
              })
              .strict(),
            z
              .object({
                data: z
                  .object({
                    enabled: z.boolean(),
                    managed: z.boolean(),
                    peers: z.boolean(),
                  })
                  .strict()
                  .describe(
                    'Local display only. No address, device identifier, grant or error.',
                  ),
                kind: z.literal('access'),
              })
              .strict(),
            z
              .object({
                data: z.array(
                  z
                    .object({
                      file: z.union([z.string(), z.null()]).optional(),
                      key: z.string(),
                      name: z.string(),
                      status: z.enum(['shared', 'hidden', 'notShared']),
                    })
                    .strict(),
                ),
                kind: z.literal('sharing'),
              })
              .strict(),
            z
              .object({
                data: z
                  .object({
                    files: z.array(z.string()),
                    plugins: z.array(
                      z
                        .object({
                          bundled: z.boolean(),
                          command: z.string(),
                          conflict: z.boolean(),
                          installed: z.boolean(),
                          legacy: z.boolean(),
                          reference: z.string(),
                          version: z.union([z.string(), z.null()]).optional(),
                        })
                        .strict(),
                    ),
                    programs: z.array(
                      z.object({
                        command: z.string(),
                        path: z.union([z.string(), z.null()]).optional(),
                        usage: z
                          .union([
                            z
                              .object({
                                agent: z.enum(['claude', 'codex', 'agy']),
                                details: z
                                  .union([
                                    z.object({
                                      lifetimeTokens: z
                                        .union([
                                          z.number().int().gte(0),
                                          z.null(),
                                        ])
                                        .optional(),
                                      sessionCostMicrosUsd: z
                                        .union([
                                          z.number().int().gte(0),
                                          z.null(),
                                        ])
                                        .optional(),
                                      sessionInputTokens: z
                                        .union([
                                          z.number().int().gte(0),
                                          z.null(),
                                        ])
                                        .optional(),
                                      sessionOutputTokens: z
                                        .union([
                                          z.number().int().gte(0),
                                          z.null(),
                                        ])
                                        .optional(),
                                    }),
                                    z.null(),
                                  ])
                                  .optional(),
                                stale: z.boolean(),
                                updatedAt: z
                                  .union([
                                    z.number().int().gte(1).lte(253402300799),
                                    z.null(),
                                  ])
                                  .optional(),
                                windows: z
                                  .array(
                                    z.object({
                                      group: z
                                        .union([z.string(), z.null()])
                                        .optional(),
                                      period: z.string(),
                                      remainingBps: z
                                        .number()
                                        .int()
                                        .gte(0)
                                        .lte(10000)
                                        .describe(
                                          'A value of 10000 means the full allowance remains.',
                                        ),
                                      resetsAt: z
                                        .union([
                                          z
                                            .number()
                                            .int()
                                            .gte(1)
                                            .lte(253402300799),
                                          z.null(),
                                        ])
                                        .optional(),
                                    }),
                                  )
                                  .max(128),
                              })
                              .describe(
                                'The last report for display until the first live usage answer.',
                              ),
                            z
                              .null()
                              .describe(
                                'The last report for display until the first live usage answer.',
                              ),
                          ])
                          .describe(
                            'The last report for display until the first live usage answer.',
                          )
                          .optional(),
                      }),
                    ),
                  })
                  .strict(),
                kind: z.literal('inventory'),
              })
              .strict(),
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
                      'Invalid input: Should pass single schema. Passed ' +
                      passed,
                  }
                : {
                    path: [],
                    code: 'custom',
                    errors: [errors],
                    message:
                      'Invalid input: Should pass single schema. Passed ' +
                      passed,
                  },
            )
          }
        }),
      }),
    ),
    usage: z
      .array(
        z
          .object({
            agent: z.enum(['claude', 'codex', 'agy']),
            details: z
              .union([
                z.object({
                  lifetimeTokens: z
                    .union([z.number().int().gte(0), z.null()])
                    .optional(),
                  sessionCostMicrosUsd: z
                    .union([z.number().int().gte(0), z.null()])
                    .optional(),
                  sessionInputTokens: z
                    .union([z.number().int().gte(0), z.null()])
                    .optional(),
                  sessionOutputTokens: z
                    .union([z.number().int().gte(0), z.null()])
                    .optional(),
                }),
                z.null(),
              ])
              .optional(),
            stale: z.boolean(),
            updatedAt: z
              .union([z.number().int().gte(1).lte(253402300799), z.null()])
              .optional(),
            windows: z
              .array(
                z.object({
                  group: z.union([z.string(), z.null()]).optional(),
                  period: z.string(),
                  remainingBps: z
                    .number()
                    .int()
                    .gte(0)
                    .lte(10000)
                    .describe(
                      'A value of 10000 means the full allowance remains.',
                    ),
                  resetsAt: z
                    .union([
                      z.number().int().gte(1).lte(253402300799),
                      z.null(),
                    ])
                    .optional(),
                }),
              )
              .max(128),
          })
          .describe(
            'Times are UTC seconds. Only the client converts them to local time.',
          ),
      )
      .max(3)
      .describe(
        'Local readings for the first frame of a local window. Never published.',
      )
      .optional(),
    version: z
      .object({ epoch: z.string(), revision: z.number().int().gte(0) })
      .strict(),
  }),
  display_version: z
    .object({ epoch: z.string(), revision: z.number().int().gte(0) })
    .strict(),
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
          'unavailable',
          'connectionRefused',
        ])
        .describe(
          'The kind of an error: `notFound`, the path does not exist;\n`permissionDenied`, the path is outside the roots that the engine can\nreach; `invalidArgument`, the request is not valid, for example a relative\npath; `failedPrecondition`, the state does not let the request occur, for\nexample git is missing; `conflict`, the state is not the state that the\nclient read, for example a file changed after its read; `notText`, the\nfile is not text; `tooLarge`, the file is larger than the limit of the\nrequest; `unavailable`, the client cannot reach the engine, for example\nwhen the network is down or no engine listens, and the same request can\nsucceed later. An engine that answers, also with a refusal such as the\nrefusal of another protocol version, never gives `unavailable`;\n`connectionRefused`, the client of the engine could not open the\nconnection because one side refuses it, for example an engine of another\nprotocol version, a refused token or certificate, or an engine that does\nnot start, and the same request fails again until one side changes. Only\nthe client of the engine gives `unavailable` and `connectionRefused`, and\nan engine passes them on only to a client after `hello`, which has the\nprotocol of the engine (from 21). The variants have no doc comments of\ntheir own, so that the schema keeps them as one plain enum.',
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
            event: z.literal('engine.retired'),
            params: z
              .record(z.string(), z.any())
              .describe('The answer of a request that has no value.'),
          })
          .describe(
            'A newer primary took over this profile. Local workbenches only.',
          ),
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
            event: z.literal('worktree.changed'),
            params: z
              .object({
                listingUnchanged: z
                  .boolean()
                  .describe(
                    'The changes leave the names and kinds in folder listings unchanged.',
                  )
                  .optional(),
                paths: z
                  .union([
                    z
                      .array(z.string())
                      .describe(
                        'At most 256 changed paths, relative to the worktree, with `/` between\nthe names; or none, when each path of the worktree can be new.',
                      ),
                    z
                      .null()
                      .describe(
                        'At most 256 changed paths, relative to the worktree, with `/` between\nthe names; or none, when each path of the worktree can be new.',
                      ),
                  ])
                  .describe(
                    'At most 256 changed paths, relative to the worktree, with `/` between\nthe names; or none, when each path of the worktree can be new.',
                  )
                  .optional(),
                worktree: z
                  .string()
                  .describe(
                    'The absolute path of the worktree, as `folder.open` answered it.',
                  ),
              })
              .describe(
                'The changes of a watched worktree, in 100 ms or more.',
              ),
          })
          .describe('Files of a watched worktree changed.'),
        z
          .object({
            event: z.literal('workspace.changed'),
            params: z
              .record(z.string(), z.any())
              .describe('The answer of a request that has no value.'),
          })
          .describe(
            'Read the watched workspace again. No file content on the stream.',
          ),
        z
          .object({
            event: z.literal('mail.changed'),
            params: z.record(z.string(), z.any()),
          })
          .describe(
            'Invalidate the last mail snapshot. No private data on the stream.',
          ),
        z
          .object({
            event: z.literal('agent.usageChanged'),
            params: z.object({ agent: z.enum(['claude', 'codex', 'agy']) }),
          })
          .describe(
            'The engine has a new or stale allowance report. Carry no account data.',
          ),
        z
          .object({
            event: z.literal('ide.open'),
            params: z
              .object({
                agent: z
                  .union([
                    z.literal('claude'),
                    z.literal('codex'),
                    z.literal('agy'),
                    z.literal(null),
                  ])
                  .describe('The program of the agent that asks.')
                  .optional(),
                column: z
                  .union([
                    z.number().int().gte(0).describe('The column, from 1.'),
                    z.null().describe('The column, from 1.'),
                  ])
                  .describe('The column, from 1.')
                  .optional(),
                kind: z.enum(['file', 'diff']),
                line: z
                  .union([
                    z.number().int().gte(0).describe('The line, from 1.'),
                    z.null().describe('The line, from 1.'),
                  ])
                  .describe('The line, from 1.')
                  .optional(),
                path: z
                  .string()
                  .describe(
                    'The path of the file, relative to the worktree, with `/` between the\nnames.',
                  ),
                workspace: z.string().describe('The key of the workspace.'),
                worktree: z
                  .string()
                  .describe(
                    'The absolute path of an open worktree of the workspace.',
                  ),
              })
              .describe(
                'A file or a diff that an agent asks the workbench to open.',
              ),
          })
          .describe(
            'An agent asks the workbench of its workspace to open a file or a diff\nin a background tab. Since protocol 15.',
          ),
        z
          .object({
            event: z.literal('session.created'),
            params: z
              .object({
                columns: z.number().int().gte(0).lte(65535),
                engineVersion: z
                  .union([
                    z
                      .string()
                      .describe(
                        'The release of the earlier engine on the same computer that runs the\nsession, from the names of its files, which only the primary engine\nsets in `session.list`. None for a session of the engine of the\nconnection (`docs/architecture/engine.md`, "Engine versions").',
                      ),
                    z
                      .null()
                      .describe(
                        'The release of the earlier engine on the same computer that runs the\nsession, from the names of its files, which only the primary engine\nsets in `session.list`. None for a session of the engine of the\nconnection (`docs/architecture/engine.md`, "Engine versions").',
                      ),
                  ])
                  .describe(
                    'The release of the earlier engine on the same computer that runs the\nsession, from the names of its files, which only the primary engine\nsets in `session.list`. None for a session of the engine of the\nconnection (`docs/architecture/engine.md`, "Engine versions").',
                  )
                  .optional(),
                folder: z
                  .string()
                  .describe(
                    'The absolute path of the folder where the shell started.',
                  ),
                id: z.string(),
                launched: z
                  .union([
                    z
                      .object({
                        depth: z
                          .number()
                          .int()
                          .gte(0)
                          .lte(255)
                          .describe(
                            '1: a launched session never launches another one.',
                          ),
                        effort: z.union([z.string(), z.null()]).optional(),
                        id: z.string().describe('The ID of the launch.'),
                        launchedMs: z
                          .number()
                          .int()
                          .gte(0)
                          .describe('UTC milliseconds.'),
                        model: z.union([z.string(), z.null()]).optional(),
                        parentAgent: z
                          .union([
                            z
                              .string()
                              .describe(
                                'The public mail ID of the agent that launched it, if it had one.',
                              ),
                            z
                              .null()
                              .describe(
                                'The public mail ID of the agent that launched it, if it had one.',
                              ),
                          ])
                          .describe(
                            'The public mail ID of the agent that launched it, if it had one.',
                          )
                          .optional(),
                        parentId: z
                          .string()
                          .describe(
                            'The terminal session of the agent that launched it.',
                          ),
                        parentProgram: z
                          .union([
                            z.literal('claude'),
                            z.literal('codex'),
                            z.literal('agy'),
                            z.literal(null),
                          ])
                          .describe(
                            'The program of the agent that launched it.',
                          )
                          .optional(),
                        profile: z
                          .string()
                          .describe(
                            'The launch profile: `claude`, `codex`, `agy` or `shell`.',
                          ),
                        promptBytes: z
                          .union([
                            z
                              .number()
                              .int()
                              .gte(0)
                              .describe(
                                'The size of the first prompt in UTF-8 bytes. Only the ledger keeps the text.',
                              ),
                            z
                              .null()
                              .describe(
                                'The size of the first prompt in UTF-8 bytes. Only the ledger keeps the text.',
                              ),
                          ])
                          .describe(
                            'The size of the first prompt in UTF-8 bytes. Only the ledger keeps the text.',
                          )
                          .optional(),
                      })
                      .describe(
                        'The launch of an agent that started the session, or none for a\nterminal of the user. Since protocol 15.',
                      ),
                    z
                      .null()
                      .describe(
                        'The launch of an agent that started the session, or none for a\nterminal of the user. Since protocol 15.',
                      ),
                  ])
                  .describe(
                    'The launch of an agent that started the session, or none for a\nterminal of the user. Since protocol 15.',
                  )
                  .optional(),
                rows: z.number().int().gte(0).lte(65535),
                shell: z
                  .union([
                    z.literal('posix'),
                    z.literal('fish'),
                    z.literal('powershell'),
                    z.literal('cmd'),
                    z.literal('msys'),
                    z.literal('agent'),
                    z.literal('other'),
                    z.literal(null),
                  ])
                  .describe(
                    'The command language of the program that started the session, which\nnever changes, for a paste of paths. Earlier engines leave it out, and\na client then pastes no paths (`docs/architecture/terminals.md`,\n"Dropped paths").',
                  )
                  .optional(),
                title: z
                  .string()
                  .describe(
                    'The last title that the program set, or the name of the shell program,\nor the launch profile of a session that an agent launched.',
                  ),
                workspace: z
                  .union([
                    z
                      .string()
                      .describe(
                        'The key of the workspace that the session belongs to, or none. Since\nprotocol 5.',
                      ),
                    z
                      .null()
                      .describe(
                        'The key of the workspace that the session belongs to, or none. Since\nprotocol 5.',
                      ),
                  ])
                  .describe(
                    'The key of the workspace that the session belongs to, or none. Since\nprotocol 5.',
                  )
                  .optional(),
              })
              .describe('A terminal session.'),
          })
          .describe(
            'A terminal session started in a watched workspace. Since protocol 15.',
          ),
        z
          .object({
            event: z.literal('agent.launchPolicyChanged'),
            params: z.record(z.string(), z.any()),
          })
          .describe('Read the launch policy again. Since protocol 15.'),
        z
          .object({
            event: z.literal('agent.catalogChanged'),
            params: z.record(z.string(), z.any()),
          })
          .describe('Read the agent catalog again. Since protocol 15.'),
        z
          .object({
            event: z.literal('connection.closed'),
            params: z.record(z.string(), z.any()),
          })
          .describe('The connection of the app core to the engine ended.'),
        z
          .object({
            event: z.literal('session.detached'),
            params: z.object({
              sessions: z
                .array(z.string())
                .describe('The ids of the sessions of that earlier engine.'),
            }),
          })
          .describe(
            'The connection of the primary engine to the earlier engine of these\nsessions ended, and the attachments of the client with it, while the\nconnection of the client stays. The client attaches again each of\nthem that a terminal shows. Since protocol 21.',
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
    .describe(
      'A message that the engine sends without a request, to the clients that\nwatch its subject, as a text frame. The app core also sends\n`connection.closed` to the web UI; the engine never sends it.',
    ),
  file_list: z
    .object({ paths: z.array(z.string()), truncated: z.boolean() })
    .describe('The paths relative to one open worktree.'),
  file_matches: z
    .object({
      files: z.array(
        z
          .object({
            path: z
              .string()
              .describe(
                'The file, relative to the worktree, with `/` between the names.',
              ),
            score: z
              .number()
              .int()
              .gte(0)
              .describe(
                'The rank of the match, the lowest first: 0 for the name, 1 for the\nstart of the name, 2 for a part of the name, 3 for a part of the\npath, and 4 and more for the letters of the text in order in the\npath. Between equal ranks, the shorter path comes first, then the\nworktree that the request named first, then the earlier path.',
              ),
            worktree: z
              .string()
              .describe('The worktree of the file, as the request named it.'),
          })
          .describe('A file of [`FileMatches`].'),
      ),
    })
    .describe(
      'The best files of the worktrees for the text of Quick Open, at most 100,\nthe best first. Since protocol 15.',
    ),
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
  finish_image: z
    .object({
      session: z.string(),
      text: z.union([z.string(), z.null()]).optional(),
      upload: z.string(),
    })
    .strict()
    .describe(
      'Consume one upload. Without text, discard it. With text, paste a single\nquoted word into the same terminal. The engine never opens the text.',
    ),
  folder_listing: z
    .object({
      canOpen: z
        .boolean()
        .describe('The device can open the folder as a workspace.'),
      folderVersion: z
        .union([
          z
            .string()
            .describe(
              'The identity of the folder that this read read, when it can open, so\nthat an open of the picker opens this folder and no other one at the\nsame path. It grants nothing.',
            ),
          z
            .null()
            .describe(
              'The identity of the folder that this read read, when it can open, so\nthat an open of the picker opens this folder and no other one at the\nsame path. It grants nothing.',
            ),
        ])
        .describe(
          'The identity of the folder that this read read, when it can open, so\nthat an open of the picker opens this folder and no other one at the\nsame path. It grants nothing.',
        )
        .optional(),
      folders: z
        .array(
          z
            .object({
              link: z
                .boolean()
                .describe(
                  'The entry is a link to a folder, which a browse follows.',
                ),
              name: z.string(),
              path: z
                .string()
                .describe(
                  'The path of the listing with the name after it, which the engine\njoins with no lookup, in the form of [`FolderListing::path`].',
                ),
            })
            .describe('A folder in a [`FolderListing`].'),
        )
        .describe('Its folders that the device reaches, by name.'),
      key: z
        .string()
        .describe(
          'The canonical workspace key for focus and open, unchanged on each client.',
        ),
      parent: z
        .union([
          z
            .string()
            .describe(
              'The path of the folder that holds it, in the same form, when the\ndevice reaches that folder too.',
            ),
          z
            .null()
            .describe(
              'The path of the folder that holds it, in the same form, when the\ndevice reaches that folder too.',
            ),
        ])
        .describe(
          'The path of the folder that holds it, in the same form, when the\ndevice reaches that folder too.',
        )
        .optional(),
      path: z
        .string()
        .describe(
          'The real path of the folder, in the form for a person: on Windows the\nplain form, without `\\\\?\\`, when it names the same folder.',
        ),
      reason: z
        .union([
          z.string().describe('Why the folder cannot open.'),
          z.null().describe('Why the folder cannot open.'),
        ])
        .describe('Why the folder cannot open.')
        .optional(),
      sharesOnOpen: z
        .boolean()
        .describe(
          'An open of the folder from the picker shares it with each device that\nreads the files of this engine.',
        ),
      truncated: z
        .boolean()
        .describe(
          'The folder has more folders than `folders` has: the user can still\ntype the path of one.',
        ),
    })
    .describe(
      'One folder for the folder picker, as the device of the request reaches\nit (`docs/architecture/peers.md`, "Remote engine", rule 5).',
    ),
  folder_row: z
    .object({
      link: z
        .boolean()
        .describe('The entry is a link to a folder, which a browse follows.'),
      name: z.string(),
      path: z
        .string()
        .describe(
          'The path of the listing with the name after it, which the engine\njoins with no lookup, in the form of [`FolderListing::path`].',
        ),
    })
    .describe('A folder in a [`FolderListing`].'),
  forget_workspace: z
    .object({ key: z.string().describe('The key of the workspace.') })
    .describe(
      'Takes a workspace out of the recent workspaces. The engine refuses it\n(`failedPrecondition`) while a terminal of the workspace runs, while its\nlast state has an unsaved draft, and while a workbench shows it.',
    ),
  git_blame: z.object({
    contents: z
      .union([
        z
          .string()
          .describe(
            'Only send the live buffer if the editor has unsaved changes.',
          ),
        z
          .null()
          .describe(
            'Only send the live buffer if the editor has unsaved changes.',
          ),
      ])
      .describe('Only send the live buffer if the editor has unsaved changes.')
      .optional(),
    line: z.number().int().gte(0),
    path: z.string(),
    version: z.string(),
    worktree: z.string(),
  }),
  git_commit: z.object({
    author: z.string(),
    commit: z.string(),
    message: z
      .union([
        z
          .string()
          .describe(
            'The full message, with the summary as its first line. An earlier\nengine omits it, and the client then shows the summary.',
          ),
        z
          .null()
          .describe(
            'The full message, with the summary as its first line. An earlier\nengine omits it, and the client then shows the summary.',
          ),
      ])
      .describe(
        'The full message, with the summary as its first line. An earlier\nengine omits it, and the client then shows the summary.',
      )
      .optional(),
    parents: z.array(z.string()),
    refs: z.string(),
    summary: z.string().describe('The first line of the message.'),
    time: z.number().int(),
  }),
  git_commit_files: z.object({
    base: z.union([z.string(), z.null()]).optional(),
    commit: z.string(),
    worktree: z.string(),
  }),
  git_history: z.object({
    commit: z.union([z.string(), z.null()]).optional(),
    graph: z.union([z.boolean(), z.null()]).optional(),
    line: z.union([z.number().int().gte(0), z.null()]).optional(),
    path: z.union([z.string(), z.null()]).optional(),
    worktree: z.string(),
  }),
  git_patch: z.object({
    path: z.string(),
    staged: z.boolean(),
    worktree: z.string(),
  }),
  git_snapshot: z.object({
    path: z.string(),
    revision: z
      .string()
      .describe('The index, a full commit ID or its first parent.'),
    worktree: z.string(),
  }),
  git_state: z
    .object({
      branch: z.string(),
      changes: z.array(
        z.object({ index: z.string(), path: z.string(), working: z.string() }),
      ),
      head: z.string(),
      revision: z.string(),
    })
    .describe('A snapshot of HEAD and the two columns of git status.'),
  git_update: z.object({
    action: z.enum(['stage', 'unstage', 'commit']),
    expected: z.string(),
    rows: z
      .union([
        z
          .array(z.number().int().gte(0))
          .describe(
            'Zero-based rows in the reviewed patch. Omit for whole-file operations.',
          ),
        z
          .null()
          .describe(
            'Zero-based rows in the reviewed patch. Omit for whole-file operations.',
          ),
      ])
      .describe(
        'Zero-based rows in the reviewed patch. Omit for whole-file operations.',
      )
      .optional(),
    value: z.string().describe('One path or a commit message.'),
    worktree: z.string(),
  }),
  hello: z
    .object({ protocol: z.number().int().gte(0) })
    .describe('Starts a connection with the protocol version of the client.'),
  image_stage: z.object({
    path: z
      .union([
        z
          .string()
          .describe('Only the last part returns a path, after validation.'),
        z
          .null()
          .describe('Only the last part returns a path, after validation.'),
      ])
      .describe('Only the last part returns a path, after validation.')
      .optional(),
    platform: z
      .enum(['windows', 'macos', 'linux'])
      .describe(
        'The system whose terminal the client uses to quote a path for an agent.',
      ),
    received: z.number().int().gte(0),
    upload: z.string(),
  }),
  invalidate_display: z
    .object({
      at: z
        .object({ epoch: z.string(), revision: z.number().int().gte(0) })
        .strict(),
      scope: z.any().superRefine((x, ctx) => {
        const schemas = [
          z.object({ kind: z.literal('sharing') }).strict(),
          z.object({ kind: z.literal('peers') }).strict(),
          z
            .object({
              engine: z.union([z.string(), z.null()]).optional(),
              kind: z.literal('engine'),
            })
            .strict(),
          z
            .object({
              engine: z.union([z.string(), z.null()]).optional(),
              key: z.string(),
              kind: z.literal('workspace'),
            })
            .strict(),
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
                    'Invalid input: Should pass single schema. Passed ' +
                    passed,
                }
              : {
                  path: [],
                  code: 'custom',
                  errors: [errors],
                  message:
                    'Invalid input: Should pass single schema. Passed ' +
                    passed,
                },
          )
        }
      }),
    })
    .strict(),
  launch_policy_saved: z
    .object({
      policy: z
        .object({
          enabled: z.boolean().default(false),
          maxConcurrent: z
            .number()
            .int()
            .gte(0)
            .lte(255)
            .describe('The launched sessions that run at once: 1 to 4.')
            .default(2),
          profiles: z
            .object({
              agy: z
                .object({
                  defaultEffort: z.union([z.string(), z.null()]).optional(),
                  defaultModel: z.union([z.string(), z.null()]).optional(),
                  efforts: z.array(z.string()).default([]),
                  enabled: z.boolean().default(false),
                  models: z.array(z.string()).default([]),
                })
                .describe(
                  'The models and the efforts that an agent may launch with.',
                )
                .default({ efforts: [], enabled: false, models: [] }),
              claude: z
                .object({
                  defaultEffort: z.union([z.string(), z.null()]).optional(),
                  defaultModel: z.union([z.string(), z.null()]).optional(),
                  efforts: z.array(z.string()).default([]),
                  enabled: z.boolean().default(false),
                  models: z.array(z.string()).default([]),
                })
                .describe(
                  'The models and the efforts that an agent may launch with.',
                )
                .default({ efforts: [], enabled: false, models: [] }),
              codex: z
                .object({
                  defaultEffort: z.union([z.string(), z.null()]).optional(),
                  defaultModel: z.union([z.string(), z.null()]).optional(),
                  efforts: z.array(z.string()).default([]),
                  enabled: z.boolean().default(false),
                  models: z.array(z.string()).default([]),
                })
                .describe(
                  'The models and the efforts that an agent may launch with.',
                )
                .default({ efforts: [], enabled: false, models: [] }),
              shell: z
                .object({ enabled: z.boolean().default(false) })
                .strict()
                .describe('A shell has no model and no effort.')
                .default({ enabled: false }),
            })
            .default({
              agy: { efforts: [], enabled: false, models: [] },
              claude: { efforts: [], enabled: false, models: [] },
              codex: { efforts: [], enabled: false, models: [] },
              shell: { enabled: false },
            }),
        })
        .describe(
          'The policy that the engine keeps: the new one, or, when it refused\nthe new one, the one before.',
        ),
      problems: z
        .array(
          z
            .object({
              field: z.enum([
                'maxConcurrent',
                'models',
                'defaultModel',
                'efforts',
                'defaultEffort',
              ]),
              message: z.string().describe('A sentence for the owner.'),
              profile: z
                .union([
                  z.literal('claude'),
                  z.literal('codex'),
                  z.literal('agy'),
                  z.literal('shell'),
                  z.literal(null),
                ])
                .describe(
                  'The profile of the field, or none for a field of the whole policy.',
                )
                .optional(),
            })
            .describe('A reason why the engine refused a launch policy.'),
        )
        .describe(
          'Each reason why the engine refused the new policy, at its field. None\nwhen the engine keeps the new policy.',
        ),
    })
    .describe('The answer of `agent.setLaunchPolicy`. Since protocol 15.'),
  list_agents: z.record(z.string(), z.any()),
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
  list_profiles: z
    .record(z.string(), z.any())
    .describe('Lists the terminal profiles of the engine.'),
  list_projects: z
    .record(z.string(), z.any())
    .describe('Lists the projects: the folders directly in the projects root.'),
  list_recent_workspaces: z
    .record(z.string(), z.any())
    .describe('Lists the recent workspaces of the engine.'),
  list_sessions: z
    .object({
      watchEnds: z
        .union([
          z
            .boolean()
            .describe(
              'Keep receiving session.ended for each listed session after detach.',
            ),
          z
            .null()
            .describe(
              'Keep receiving session.ended for each listed session after detach.',
            ),
        ])
        .describe(
          'Keep receiving session.ended for each listed session after detach.',
        )
        .optional(),
    })
    .describe('Lists the terminal sessions.'),
  locate_entry: z
    .object({
      base: z
        .any()
        .superRefine((x, ctx) => {
          const schemas = [
            z
              .object({
                kind: z.literal('terminal'),
                reported: z.union([z.string(), z.null()]).optional(),
                session: z.union([z.string(), z.null()]).optional(),
                started: z.union([z.string(), z.null()]).optional(),
              })
              .describe(
                'The output of a terminal. A path is absolute, starts with `~/` or\n`~\\` for the home folder of the user of the engine, or is relative.\nThe engine tries a relative path in each of these folders that it\nknows, in this order: the one that the shell reported last, the one\nof the foreground process of the session, and the one where the\nsession started.',
              ),
            z
              .object({
                kind: z.literal('document'),
                path: z.string(),
                worktree: z.string(),
              })
              .describe(
                'A document of an open worktree, by its path in it. A path is relative\nto the folder of the document, or to the worktree when it starts with\n`/`, as on GitHub.',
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
                      'Invalid input: Should pass single schema. Passed ' +
                      passed,
                  }
                : {
                    path: [],
                    code: 'custom',
                    errors: [errors],
                    message:
                      'Invalid input: Should pass single schema. Passed ' +
                      passed,
                  },
            )
          }
        })
        .describe('What the paths of [`LocateEntry`] are relative to.'),
      outside: z
        .boolean()
        .describe(
          'Whether a file outside the worktrees gives [`Location::Loose`]. The\nclient MUST ask for one only for a link that the user can click.',
        ),
      paths: z
        .array(z.string())
        .describe(
          'The paths as the program or the document wrote them, at most\n[`LocateEntry::PATHS`]. A path of more than\n[`LocateEntry::PATH_BYTES`] is no link.',
        ),
      worktrees: z
        .array(z.string())
        .describe(
          'The worktrees that the client knows, as `folder.open` answered them:\nthe engine finds an entry only in an open one of these, and each\nother path is outside the worktrees of the client.',
        ),
    })
    .describe(
      'Finds where the paths of links are, on the computer of the engine\n(`docs/architecture/files.md`, "Paths of links"): of the output of a\nterminal and of a Markdown document. It answers only an authenticated\nworkbench client with `files.read`.',
    ),
  located: z
    .object({
      located: z.array(
        z
          .any()
          .superRefine((x, ctx) => {
            const schemas = [
              z
                .object({
                  entry: z.enum(['file', 'folder']),
                  kind: z.literal('worktree'),
                  path: z.string(),
                  worktree: z.string(),
                })
                .describe(
                  'An entry of an open worktree: the worktree, as the client opened it,\nand the path in it, with `/` between the names.',
                ),
              z
                .object({
                  kind: z.literal('loose'),
                  name: z.string(),
                  token: z.string(),
                })
                .describe(
                  'A file outside the open worktrees, which an opaque token names for\nthis connection only. The token reaches that one file, never its\nfolder, and ends after 10 minutes, when the connection ends, and when\nthe file changes. `name` is the name of the file, for the menus.',
                ),
              z
                .object({
                  kind: z.literal('missing'),
                  path: z.string(),
                  worktree: z.string(),
                })
                .describe(
                  'A path in an open worktree of the client where no entry is.',
                ),
              z
                .object({ kind: z.literal('none') })
                .describe(
                  'No link: a path outside the open worktrees that does not exist, and a\npath that the client does not reach or that is not a file or a folder.\nEach case gives this one answer.',
                ),
              z
                .object({ kind: z.literal('late') })
                .describe(
                  'The engine did not find the place in time, such as on a drive that\ndoes not answer. The client MUST NOT keep it as an answer: another\nrequest can find the place.',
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
                        'Invalid input: Should pass single schema. Passed ' +
                        passed,
                    }
                  : {
                      path: [],
                      code: 'custom',
                      errors: [errors],
                      message:
                        'Invalid input: Should pass single schema. Passed ' +
                        passed,
                    },
              )
            }
          })
          .describe('The place of a located path.'),
      ),
    })
    .describe(
      'Where each path of [`LocateEntry`] is, in their order. The answer never\nholds the absolute path that the engine found, so it never tells the home\nfolder or a folder out of the reach of the client.',
    ),
  loose_created: z
    .object({ name: z.string(), token: z.string(), version: z.string() })
    .describe(
      'The new file of [`CreateLoose`]: the token that a tab keeps, as\n`entry.openLoose` keeps one, the name of the file, and its version.',
    ),
  loose_ref: z
    .object({ token: z.string() })
    .describe(
      'The loose file of a token that `entry.locate` gave this connection, for\na tab: `entry.openLoose` answers its path, which the tab shows, and the\ntoken reaches that one file. A client on another computer only reads it.',
    ),
  mail_history: z
    .object({
      agents: z.array(
        z
          .object({
            agent: z
              .union([
                z.literal('claude'),
                z.literal('codex'),
                z.literal('agy'),
                z.literal(null),
              ])
              .optional(),
            id: z.string(),
            lost: z
              .boolean()
              .describe(
                'A limit, the end of the day, or a full queue of the history dropped\nan unacknowledged letter.',
              ),
            messages: z.number().int().gte(0),
            unsaved: z
              .number()
              .int()
              .gte(0)
              .describe(
                'The changes of the ledger that the engine could not save in the last\nday, such as when the queue of its history was full. Earlier engines\nomit it.',
              )
              .default(0),
            updatedMs: z.number().int().gte(0),
            workspace: z.string(),
          })
          .describe('The ledger of one public agent ID.'),
      ),
      nextCursor: z.union([z.string(), z.null()]).optional(),
      records: z.array(
        z
          .object({
            body: z.union([z.string(), z.null()]).optional(),
            broadcast: z.boolean(),
            description: z.union([z.string(), z.null()]).optional(),
            from: z
              .object({
                agent: z
                  .union([
                    z.literal('claude'),
                    z.literal('codex'),
                    z.literal('agy'),
                    z.literal(null),
                  ])
                  .optional(),
                id: z.string(),
                machine: z.union([z.string(), z.null()]).optional(),
                workspace: z.string(),
              })
              .describe(
                'The sender of a message, or the agent of a room change.',
              ),
            id: z.string(),
            kind: z.any().superRefine((x, ctx) => {
              const schemas = [
                z.enum(['message', 'join', 'leave', 'describe']),
                z
                  .literal('launch')
                  .describe('An agent launched a terminal. Since protocol 15.'),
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
                          'Invalid input: Should pass single schema. Passed ' +
                          passed,
                      }
                    : {
                        path: [],
                        code: 'custom',
                        errors: [errors],
                        message:
                          'Invalid input: Should pass single schema. Passed ' +
                          passed,
                      },
                )
              }
            }),
            launch: z
              .union([
                z
                  .object({
                    child: z
                      .union([
                        z
                          .string()
                          .describe(
                            'The public mail ID of the agent in the new terminal, once it\nregistered.',
                          ),
                        z
                          .null()
                          .describe(
                            'The public mail ID of the agent in the new terminal, once it\nregistered.',
                          ),
                      ])
                      .describe(
                        'The public mail ID of the agent in the new terminal, once it\nregistered.',
                      )
                      .optional(),
                    effort: z.union([z.string(), z.null()]).optional(),
                    folder: z
                      .string()
                      .describe(
                        'The absolute path of the folder of the session.',
                      ),
                    model: z.union([z.string(), z.null()]).optional(),
                    profile: z.string(),
                    prompt: z
                      .union([
                        z
                          .string()
                          .describe(
                            'The first prompt, absent for a shell or a record from an earlier engine.',
                          ),
                        z
                          .null()
                          .describe(
                            'The first prompt, absent for a shell or a record from an earlier engine.',
                          ),
                      ])
                      .describe(
                        'The first prompt, absent for a shell or a record from an earlier engine.',
                      )
                      .optional(),
                    session: z
                      .string()
                      .describe(
                        'The terminal session that the launch started.',
                      ),
                  })
                  .describe('The terminal of a launch. Since protocol 15.'),
                z
                  .null()
                  .describe('The terminal of a launch. Since protocol 15.'),
              ])
              .describe('The terminal of a launch. Since protocol 15.')
              .optional(),
            replyTo: z.union([z.string(), z.null()]).optional(),
            room: z.union([z.string(), z.null()]).optional(),
            timeMs: z.number().int().gte(0),
            to: z
              .array(
                z.object({
                  ackedMs: z
                    .union([z.number().int().gte(0), z.null()])
                    .optional(),
                  delivery: z
                    .enum([
                      'pending',
                      'accepted',
                      'duplicate',
                      'full',
                      'gone',
                      'absent',
                      'failed',
                    ])
                    .describe(
                      'The result of a delivery: `pending` has no receipt yet, `absent` is a\nroom member that left the roster before the send, and `failed` is a peer\nengine that the engine could not reach.',
                    ),
                  message: z
                    .union([
                      z
                        .string()
                        .describe(
                          'The message of this recipient in a room send.',
                        ),
                      z
                        .null()
                        .describe(
                          'The message of this recipient in a room send.',
                        ),
                    ])
                    .describe('The message of this recipient in a room send.')
                    .optional(),
                  party: z
                    .object({
                      agent: z
                        .union([
                          z.literal('claude'),
                          z.literal('codex'),
                          z.literal('agy'),
                          z.literal(null),
                        ])
                        .optional(),
                      id: z.string(),
                      machine: z.union([z.string(), z.null()]).optional(),
                      workspace: z.string(),
                    })
                    .describe(
                      'A sender, a recipient or the agent of a room change, as the engine saw\nit at that time.',
                    ),
                }),
              )
              .describe('Each recipient of a message. A room change has none.'),
          })
          .describe(
            'A message, or in a room log also a join, a leave or a new description.',
          ),
      ),
      rooms: z.array(
        z.object({
          id: z.string(),
          records: z.number().int().gte(0),
          unsaved: z
            .number()
            .int()
            .gte(0)
            .describe(
              'The changes of the room log that the engine could not save in the\nlast day. Earlier engines omit it.',
            )
            .default(0),
          updatedMs: z.number().int().gte(0),
        }),
      ),
    })
    .describe('The index of the mail history, or one page of records.'),
  mail_snapshot: z.object({
    machine: z.union([z.string(), z.null()]).optional(),
    rooms: z
      .union([
        z.array(
          z.object({
            description: z.string(),
            id: z.string(),
            members: z.array(z.string()),
          }),
        ),
        z.null(),
      ])
      .optional(),
    runs: z.array(
      z.object({
        agent: z.enum(['claude', 'codex', 'agy']),
        id: z.string(),
        launch: z
          .union([
            z
              .object({
                effort: z.union([z.string(), z.null()]).optional(),
                model: z.union([z.string(), z.null()]).optional(),
                profile: z.string(),
              })
              .describe(
                'The profile, the model and the effort of the launch of the terminal\nof this run, which an agent launched. Only `mail.read` of the owner\nhas it, never a peer. Since protocol 15.',
              ),
            z
              .null()
              .describe(
                'The profile, the model and the effort of the launch of the terminal\nof this run, which an agent launched. Only `mail.read` of the owner\nhas it, never a peer. Since protocol 15.',
              ),
          ])
          .describe(
            'The profile, the model and the effort of the launch of the terminal\nof this run, which an agent launched. Only `mail.read` of the owner\nhas it, never a peer. Since protocol 15.',
          )
          .optional(),
        launchedBy: z
          .union([
            z
              .string()
              .describe(
                'The public mail ID of the agent that launched the terminal of this\nrun. Only `mail.read` of the owner has it, never a peer. Since\nprotocol 15.',
              ),
            z
              .null()
              .describe(
                'The public mail ID of the agent that launched the terminal of this\nrun. Only `mail.read` of the owner has it, never a peer. Since\nprotocol 15.',
              ),
          ])
          .describe(
            'The public mail ID of the agent that launched the terminal of this\nrun. Only `mail.read` of the owner has it, never a peer. Since\nprotocol 15.',
          )
          .optional(),
        remote: z
          .union([
            z.object({
              engine: z.string(),
              machine: z.union([z.string(), z.null()]).optional(),
              platform: z.string(),
              workspace: z.string(),
            }),
            z.null(),
          ])
          .optional(),
        terminal: z
          .union([
            z
              .string()
              .describe(
                'The terminal session of this run. Only `mail.read` of the owner has\nit, never a peer. Since protocol 15.',
              ),
            z
              .null()
              .describe(
                'The terminal session of this run. Only `mail.read` of the owner has\nit, never a peer. Since protocol 15.',
              ),
          ])
          .describe(
            'The terminal session of this run. Only `mail.read` of the owner has\nit, never a peer. Since protocol 15.',
          )
          .optional(),
        workspace: z.union([z.string(), z.null()]).optional(),
      }),
    ),
  }),
  open_folder: z
    .object({
      path: z
        .string()
        .describe('An absolute path on the machine of the engine.'),
    })
    .describe(
      'Opens a folder: a git repository, or a plain folder.\nOnly the selected folder and the admitted worktrees become roots.',
    ),
  open_workspace: z
    .object({
      approve: z
        .union([
          z
            .boolean()
            .describe(
              'The user asked for this open, so the owner shares the workspace and\nthe projects that it shows now with the devices that reach this\nengine (`docs/architecture/peers.md`, "Shared workspaces"). The app\nsets it for each open that the user asks for, never for the restore\nof the last workspace. The engine takes it only from a client on its\nown computer, and ignores it from a remote client, except with\n`pickedFolderVersion`. Earlier clients omit it.',
            ),
          z
            .null()
            .describe(
              'The user asked for this open, so the owner shares the workspace and\nthe projects that it shows now with the devices that reach this\nengine (`docs/architecture/peers.md`, "Shared workspaces"). The app\nsets it for each open that the user asks for, never for the restore\nof the last workspace. The engine takes it only from a client on its\nown computer, and ignores it from a remote client, except with\n`pickedFolderVersion`. Earlier clients omit it.',
            ),
        ])
        .describe(
          'The user asked for this open, so the owner shares the workspace and\nthe projects that it shows now with the devices that reach this\nengine (`docs/architecture/peers.md`, "Shared workspaces"). The app\nsets it for each open that the user asks for, never for the restore\nof the last workspace. The engine takes it only from a client on its\nown computer, and ignores it from a remote client, except with\n`pickedFolderVersion`. Earlier clients omit it.',
        )
        .optional(),
      path: z
        .string()
        .describe(
          'The absolute path of a workspace file, whose name ends with\n`.vvorkflow-workspace`, or of a folder, which is a workspace of one\nproject.',
        ),
      pickedFolderVersion: z
        .union([
          z
            .string()
            .describe(
              'The `folderVersion` of the [`FolderListing`] of the folder that the\nuser picked in the folder picker of a remote window. The path MUST\nthen be that folder, with that identity (`conflict` when it\nchanged), and the open neither watches nor reads a workspace file.\nWith `approve`, the open of a device that may run terminals shares\nthe folder as an open of the owner does\n(`docs/architecture/peers.md`, "Shared workspaces"); else the open\nhas the reach of each remote open. It grants nothing. Since protocol\n21.',
            ),
          z
            .null()
            .describe(
              'The `folderVersion` of the [`FolderListing`] of the folder that the\nuser picked in the folder picker of a remote window. The path MUST\nthen be that folder, with that identity (`conflict` when it\nchanged), and the open neither watches nor reads a workspace file.\nWith `approve`, the open of a device that may run terminals shares\nthe folder as an open of the owner does\n(`docs/architecture/peers.md`, "Shared workspaces"); else the open\nhas the reach of each remote open. It grants nothing. Since protocol\n21.',
            ),
        ])
        .describe(
          'The `folderVersion` of the [`FolderListing`] of the folder that the\nuser picked in the folder picker of a remote window. The path MUST\nthen be that folder, with that identity (`conflict` when it\nchanged), and the open neither watches nor reads a workspace file.\nWith `approve`, the open of a device that may run terminals shares\nthe folder as an open of the owner does\n(`docs/architecture/peers.md`, "Shared workspaces"); else the open\nhas the reach of each remote open. It grants nothing. Since protocol\n21.',
        )
        .optional(),
      watch: z
        .union([
          z
            .boolean()
            .describe(
              'Watch the definition only. A folder stops the previous watch.',
            ),
          z
            .null()
            .describe(
              'Watch the definition only. A folder stops the previous watch.',
            ),
        ])
        .describe(
          'Watch the definition only. A folder stops the previous watch.',
        )
        .optional(),
    })
    .describe('Opens a workspace (`docs/architecture.md`, "Workspaces").'),
  patch: z.object({ patch: z.string(), revision: z.string() }),
  project: z
    .object({
      git: z.boolean().describe('True when the folder has a `.git` entry.'),
      name: z.string(),
      path: z
        .string()
        .describe('The absolute path, which `folder.open` takes.'),
    })
    .describe('A folder directly in the projects root.'),
  publish_display: z
    .object({
      at: z
        .object({ epoch: z.string(), revision: z.number().int().gte(0) })
        .strict(),
      engine: z.union([z.string(), z.null()]).optional(),
      value: z.any().superRefine((x, ctx) => {
        const schemas = [
          z
            .object({
              data: z.array(
                z
                  .object({
                    drafts: z
                      .union([
                        z
                          .number()
                          .int()
                          .gte(0)
                          .describe(
                            'Only for a local workspace. Remote draft counts belong to the app.',
                          ),
                        z
                          .null()
                          .describe(
                            'Only for a local workspace. Remote draft counts belong to the app.',
                          ),
                      ])
                      .describe(
                        'Only for a local workspace. Remote draft counts belong to the app.',
                      )
                      .optional(),
                    file: z.union([z.string(), z.null()]).optional(),
                    key: z.string(),
                    name: z.string(),
                    terminals: z
                      .union([z.number().int().gte(0), z.null()])
                      .optional(),
                  })
                  .strict(),
              ),
              kind: z.literal('workspaces'),
            })
            .strict(),
          z
            .object({
              data: z.enum(['online', 'offline']),
              kind: z.literal('reachability'),
            })
            .strict(),
          z
            .object({
              data: z
                .object({
                  buildLabel: z.union([z.string(), z.null()]).optional(),
                  engineVersion: z.union([z.string(), z.null()]).optional(),
                  protocol: z.number().int().gte(0),
                })
                .strict(),
              kind: z.literal('facts'),
            })
            .strict(),
          z
            .object({
              data: z.array(
                z.object({ default: z.boolean(), name: z.string() }).strict(),
              ),
              kind: z.literal('profiles'),
            })
            .strict(),
          z
            .object({
              data: z
                .object({
                  enabled: z.boolean(),
                  managed: z.boolean(),
                  peers: z.boolean(),
                })
                .strict()
                .describe(
                  'Local display only. No address, device identifier, grant or error.',
                ),
              kind: z.literal('access'),
            })
            .strict(),
          z
            .object({
              data: z.array(
                z
                  .object({
                    file: z.union([z.string(), z.null()]).optional(),
                    key: z.string(),
                    name: z.string(),
                    status: z.enum(['shared', 'hidden', 'notShared']),
                  })
                  .strict(),
              ),
              kind: z.literal('sharing'),
            })
            .strict(),
          z
            .object({
              data: z
                .object({
                  files: z.array(z.string()),
                  plugins: z.array(
                    z
                      .object({
                        bundled: z.boolean(),
                        command: z.string(),
                        conflict: z.boolean(),
                        installed: z.boolean(),
                        legacy: z.boolean(),
                        reference: z.string(),
                        version: z.union([z.string(), z.null()]).optional(),
                      })
                      .strict(),
                  ),
                  programs: z.array(
                    z.object({
                      command: z.string(),
                      path: z.union([z.string(), z.null()]).optional(),
                      usage: z
                        .union([
                          z
                            .object({
                              agent: z.enum(['claude', 'codex', 'agy']),
                              details: z
                                .union([
                                  z.object({
                                    lifetimeTokens: z
                                      .union([
                                        z.number().int().gte(0),
                                        z.null(),
                                      ])
                                      .optional(),
                                    sessionCostMicrosUsd: z
                                      .union([
                                        z.number().int().gte(0),
                                        z.null(),
                                      ])
                                      .optional(),
                                    sessionInputTokens: z
                                      .union([
                                        z.number().int().gte(0),
                                        z.null(),
                                      ])
                                      .optional(),
                                    sessionOutputTokens: z
                                      .union([
                                        z.number().int().gte(0),
                                        z.null(),
                                      ])
                                      .optional(),
                                  }),
                                  z.null(),
                                ])
                                .optional(),
                              stale: z.boolean(),
                              updatedAt: z
                                .union([
                                  z.number().int().gte(1).lte(253402300799),
                                  z.null(),
                                ])
                                .optional(),
                              windows: z
                                .array(
                                  z.object({
                                    group: z
                                      .union([z.string(), z.null()])
                                      .optional(),
                                    period: z.string(),
                                    remainingBps: z
                                      .number()
                                      .int()
                                      .gte(0)
                                      .lte(10000)
                                      .describe(
                                        'A value of 10000 means the full allowance remains.',
                                      ),
                                    resetsAt: z
                                      .union([
                                        z
                                          .number()
                                          .int()
                                          .gte(1)
                                          .lte(253402300799),
                                        z.null(),
                                      ])
                                      .optional(),
                                  }),
                                )
                                .max(128),
                            })
                            .describe(
                              'The last report for display until the first live usage answer.',
                            ),
                          z
                            .null()
                            .describe(
                              'The last report for display until the first live usage answer.',
                            ),
                        ])
                        .describe(
                          'The last report for display until the first live usage answer.',
                        )
                        .optional(),
                    }),
                  ),
                })
                .strict(),
              kind: z.literal('inventory'),
            })
            .strict(),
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
                    'Invalid input: Should pass single schema. Passed ' +
                    passed,
                }
              : {
                  path: [],
                  code: 'custom',
                  errors: [errors],
                  message:
                    'Invalid input: Should pass single schema. Passed ' +
                    passed,
                },
          )
        }
      }),
    })
    .strict()
    .describe(
      'The version at the start of the read, before the engine answered.',
    ),
  read_agent_catalog: z
    .object({
      refresh: z
        .union([
          z.boolean().describe('Asks the programs again before the answer.'),
          z.null().describe('Asks the programs again before the answer.'),
        ])
        .describe('Asks the programs again before the answer.')
        .optional(),
    })
    .describe(
      'Reads the models and the efforts that the agent programs offer.',
    ),
  read_agent_usage: z.object({
    agent: z.enum(['claude', 'codex', 'agy']),
    refresh: z
      .boolean()
      .describe('Read a pull provider even when the engine has a fresh report.')
      .optional(),
  }),
  read_copy_range: z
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
      source: z
        .any()
        .superRefine((x, ctx) => {
          const schemas = [
            z
              .object({
                kind: z.literal('entry'),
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
                'A regular file of an open worktree, as `file.readRange` reads it.',
              ),
            z
              .object({ kind: z.literal('loose'), token: z.string() })
              .describe(
                'The loose file of a token of [`Location::Loose`]. The token holds\nonly on its connection and while the file is the same.',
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
                      'Invalid input: Should pass single schema. Passed ' +
                      passed,
                  }
                : {
                    path: [],
                    code: 'custom',
                    errors: [errors],
                    message:
                      'Invalid input: Should pass single schema. Passed ' +
                      passed,
                  },
            )
          }
        })
        .describe(
          'A file that a client copies to its own computer: an entry of an open\nworktree, or the loose file of a token that `entry.locate` gave this\nconnection.',
        ),
    })
    .describe(
      'Reads a part of a file for a copy on the computer of the client, with\nwhat the client needs to check the copy, and never the path of the file.',
    ),
  read_display: z
    .object({
      sources: z.array(z.string()),
      view: z
        .union([
          z
            .any()
            .superRefine((x, ctx) => {
              const schemas = [
                z.object({ kind: z.literal('version') }).strict(),
                z
                  .object({
                    current: z.union([z.string(), z.null()]).optional(),
                    inventory: z.boolean(),
                    kind: z.literal('window'),
                    sharing: z.boolean(),
                  })
                  .strict(),
                z.object({ kind: z.literal('engines') }).strict(),
                z.object({ kind: z.literal('workspaces') }).strict(),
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
                          'Invalid input: Should pass single schema. Passed ' +
                          passed,
                      }
                    : {
                        path: [],
                        code: 'custom',
                        errors: [errors],
                        message:
                          'Invalid input: Should pass single schema. Passed ' +
                          passed,
                      },
                )
              }
            })
            .describe(
              'A local desktop can ask for a bounded subset before decoding the values.',
            ),
          z.null(),
        ])
        .describe('Without a view, return all values of the requested sources.')
        .optional(),
    })
    .strict()
    .describe(
      'The saved engines whose rows the desktop can show, in addition to the base.',
    ),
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
  read_launch_policy: z
    .record(z.string(), z.any())
    .describe('Reads the launch policy of the engine.'),
  read_mail: z
    .record(z.string(), z.any())
    .describe(
      'Reads the live state of the mail on the engine: the runs and the rooms.\nThe messages are in the history (`mail.history`).',
    ),
  read_mail_history: z
    .object({
      cursor: z
        .union([
          z.string().describe('The `nextCursor` of the previous page.'),
          z.null().describe('The `nextCursor` of the previous page.'),
        ])
        .describe('The `nextCursor` of the previous page.')
        .optional(),
      limit: z
        .union([
          z
            .number()
            .int()
            .gte(1)
            .lte(100)
            .describe('The number of records, 50 by default.'),
          z.null().describe('The number of records, 50 by default.'),
        ])
        .describe('The number of records, 50 by default.')
        .optional(),
      target: z
        .union([
          z
            .object({
              id: z
                .string()
                .describe('The public ID of an agent, or the ID of a room.'),
              kind: z.enum(['agent', 'room']),
            })
            .describe(
              'Without a target, the answer is the index: each ledger and room log,\nwithout bodies.',
            ),
          z
            .null()
            .describe(
              'Without a target, the answer is the index: each ledger and room log,\nwithout bodies.',
            ),
        ])
        .describe(
          'Without a target, the answer is the index: each ledger and room log,\nwithout bodies.',
        )
        .optional(),
    })
    .describe(
      'Reads the index of the mail history, or one page of a ledger or a room\nlog, newest first.',
    ),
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
  recent_workspace: z
    .object({
      drafts: z
        .union([
          z
            .number()
            .int()
            .gte(0)
            .describe(
              'The number of unsaved drafts in the last state that a client on the\ncomputer of the engine kept, as that client counted them. None when\nno such state had a count, and for a remote client, whose drafts stay\non its own device. Since protocol 16.',
            ),
          z
            .null()
            .describe(
              'The number of unsaved drafts in the last state that a client on the\ncomputer of the engine kept, as that client counted them. None when\nno such state had a count, and for a remote client, whose drafts stay\non its own device. Since protocol 16.',
            ),
        ])
        .describe(
          'The number of unsaved drafts in the last state that a client on the\ncomputer of the engine kept, as that client counted them. None when\nno such state had a count, and for a remote client, whose drafts stay\non its own device. Since protocol 16.',
        )
        .optional(),
      file: z
        .union([
          z
            .string()
            .describe(
              'The absolute path of the workspace file, or none for a workspace of\none project, whose key is the path of its folder.',
            ),
          z
            .null()
            .describe(
              'The absolute path of the workspace file, or none for a workspace of\none project, whose key is the path of its folder.',
            ),
        ])
        .describe(
          'The absolute path of the workspace file, or none for a workspace of\none project, whose key is the path of its folder.',
        )
        .optional(),
      key: z.string(),
      name: z.string(),
    })
    .describe('A workspace that opened before.'),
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
  replace_matches: z
    .object({
      count: z.number().int().gte(0),
      expected: z.string(),
      index: z
        .union([
          z
            .number()
            .int()
            .gte(0)
            .describe(
              'The match to replace, from 0 among the first `count` matches of the\nfile, or none to replace each of them. With an index, the file needs\nat least `count` matches, as a search that stops at its limit finds;\nwithout one, exactly `count`. Since protocol 18.',
            ),
          z
            .null()
            .describe(
              'The match to replace, from 0 among the first `count` matches of the\nfile, or none to replace each of them. With an index, the file needs\nat least `count` matches, as a search that stops at its limit finds;\nwithout one, exactly `count`. Since protocol 18.',
            ),
        ])
        .describe(
          'The match to replace, from 0 among the first `count` matches of the\nfile, or none to replace each of them. With an index, the file needs\nat least `count` matches, as a search that stops at its limit finds;\nwithout one, exactly `count`. Since protocol 18.',
        )
        .optional(),
      path: z.string(),
      replacement: z.string(),
      search: z
        .object({
          exclude: z.string().default(''),
          folder: z.string().default(''),
          include: z.string().default(''),
          includeIgnored: z.boolean().default(false),
          matchCase: z.boolean().describe('Whether the letter case counts.'),
          query: z.string().describe('1 to 1,000 characters.'),
          regex: z
            .boolean()
            .describe(
              'Whether the query is a regular expression of the Rust crate `regex`.',
            ),
          wholeWord: z.boolean().describe('Whether a match is a whole word.'),
          worktree: z
            .string()
            .describe(
              'The absolute path of the worktree, as `folder.open` answered it.',
            ),
        })
        .describe('Finds text in the selected files of one open worktree.'),
    })
    .describe('Confirmed matches in a single snapshot of a file.'),
  repository: z
    .object({
      git: z
        .boolean()
        .describe('False for a plain folder, which has no git status.'),
      name: z
        .string()
        .describe(
          'The name of the main worktree, or the selected one if the main is absent.',
        ),
      repositoryId: z
        .union([
          z
            .string()
            .describe(
              'Stable group key even if the main checkout is not open.',
            ),
          z
            .null()
            .describe(
              'Stable group key even if the main checkout is not open.',
            ),
        ])
        .describe('Stable group key even if the main checkout is not open.')
        .optional(),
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
            main: z
              .boolean()
              .describe(
                'True for the main worktree of the repository, which holds its git\ndata; its other worktrees are linked. False for a plain folder, and\nfrom an engine that does not give it.',
              )
              .optional(),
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
            method: z.literal('display.snapshot'),
            params: z
              .object({
                sources: z.array(z.string()),
                view: z
                  .union([
                    z
                      .any()
                      .superRefine((x, ctx) => {
                        const schemas = [
                          z.object({ kind: z.literal('version') }).strict(),
                          z
                            .object({
                              current: z
                                .union([z.string(), z.null()])
                                .optional(),
                              inventory: z.boolean(),
                              kind: z.literal('window'),
                              sharing: z.boolean(),
                            })
                            .strict(),
                          z.object({ kind: z.literal('engines') }).strict(),
                          z.object({ kind: z.literal('workspaces') }).strict(),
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
                                    'Invalid input: Should pass single schema. Passed ' +
                                    passed,
                                }
                              : {
                                  path: [],
                                  code: 'custom',
                                  errors: [errors],
                                  message:
                                    'Invalid input: Should pass single schema. Passed ' +
                                    passed,
                                },
                          )
                        }
                      })
                      .describe(
                        'A local desktop can ask for a bounded subset before decoding the values.',
                      ),
                    z.null(),
                  ])
                  .describe(
                    'Without a view, return all values of the requested sources.',
                  )
                  .optional(),
              })
              .strict()
              .describe(
                'The saved engines whose rows the desktop can show, in addition to the base.',
              ),
          })
          .describe(
            'The display values for a local desktop. Answers [`DisplaySnapshot`].',
          ),
        z
          .object({
            method: z.literal('display.publish'),
            params: z
              .object({
                at: z
                  .object({
                    epoch: z.string(),
                    revision: z.number().int().gte(0),
                  })
                  .strict(),
                engine: z.union([z.string(), z.null()]).optional(),
                value: z.any().superRefine((x, ctx) => {
                  const schemas = [
                    z
                      .object({
                        data: z.array(
                          z
                            .object({
                              drafts: z
                                .union([
                                  z
                                    .number()
                                    .int()
                                    .gte(0)
                                    .describe(
                                      'Only for a local workspace. Remote draft counts belong to the app.',
                                    ),
                                  z
                                    .null()
                                    .describe(
                                      'Only for a local workspace. Remote draft counts belong to the app.',
                                    ),
                                ])
                                .describe(
                                  'Only for a local workspace. Remote draft counts belong to the app.',
                                )
                                .optional(),
                              file: z.union([z.string(), z.null()]).optional(),
                              key: z.string(),
                              name: z.string(),
                              terminals: z
                                .union([z.number().int().gte(0), z.null()])
                                .optional(),
                            })
                            .strict(),
                        ),
                        kind: z.literal('workspaces'),
                      })
                      .strict(),
                    z
                      .object({
                        data: z.enum(['online', 'offline']),
                        kind: z.literal('reachability'),
                      })
                      .strict(),
                    z
                      .object({
                        data: z
                          .object({
                            buildLabel: z
                              .union([z.string(), z.null()])
                              .optional(),
                            engineVersion: z
                              .union([z.string(), z.null()])
                              .optional(),
                            protocol: z.number().int().gte(0),
                          })
                          .strict(),
                        kind: z.literal('facts'),
                      })
                      .strict(),
                    z
                      .object({
                        data: z.array(
                          z
                            .object({ default: z.boolean(), name: z.string() })
                            .strict(),
                        ),
                        kind: z.literal('profiles'),
                      })
                      .strict(),
                    z
                      .object({
                        data: z
                          .object({
                            enabled: z.boolean(),
                            managed: z.boolean(),
                            peers: z.boolean(),
                          })
                          .strict()
                          .describe(
                            'Local display only. No address, device identifier, grant or error.',
                          ),
                        kind: z.literal('access'),
                      })
                      .strict(),
                    z
                      .object({
                        data: z.array(
                          z
                            .object({
                              file: z.union([z.string(), z.null()]).optional(),
                              key: z.string(),
                              name: z.string(),
                              status: z.enum(['shared', 'hidden', 'notShared']),
                            })
                            .strict(),
                        ),
                        kind: z.literal('sharing'),
                      })
                      .strict(),
                    z
                      .object({
                        data: z
                          .object({
                            files: z.array(z.string()),
                            plugins: z.array(
                              z
                                .object({
                                  bundled: z.boolean(),
                                  command: z.string(),
                                  conflict: z.boolean(),
                                  installed: z.boolean(),
                                  legacy: z.boolean(),
                                  reference: z.string(),
                                  version: z
                                    .union([z.string(), z.null()])
                                    .optional(),
                                })
                                .strict(),
                            ),
                            programs: z.array(
                              z.object({
                                command: z.string(),
                                path: z
                                  .union([z.string(), z.null()])
                                  .optional(),
                                usage: z
                                  .union([
                                    z
                                      .object({
                                        agent: z.enum([
                                          'claude',
                                          'codex',
                                          'agy',
                                        ]),
                                        details: z
                                          .union([
                                            z.object({
                                              lifetimeTokens: z
                                                .union([
                                                  z.number().int().gte(0),
                                                  z.null(),
                                                ])
                                                .optional(),
                                              sessionCostMicrosUsd: z
                                                .union([
                                                  z.number().int().gte(0),
                                                  z.null(),
                                                ])
                                                .optional(),
                                              sessionInputTokens: z
                                                .union([
                                                  z.number().int().gte(0),
                                                  z.null(),
                                                ])
                                                .optional(),
                                              sessionOutputTokens: z
                                                .union([
                                                  z.number().int().gte(0),
                                                  z.null(),
                                                ])
                                                .optional(),
                                            }),
                                            z.null(),
                                          ])
                                          .optional(),
                                        stale: z.boolean(),
                                        updatedAt: z
                                          .union([
                                            z
                                              .number()
                                              .int()
                                              .gte(1)
                                              .lte(253402300799),
                                            z.null(),
                                          ])
                                          .optional(),
                                        windows: z
                                          .array(
                                            z.object({
                                              group: z
                                                .union([z.string(), z.null()])
                                                .optional(),
                                              period: z.string(),
                                              remainingBps: z
                                                .number()
                                                .int()
                                                .gte(0)
                                                .lte(10000)
                                                .describe(
                                                  'A value of 10000 means the full allowance remains.',
                                                ),
                                              resetsAt: z
                                                .union([
                                                  z
                                                    .number()
                                                    .int()
                                                    .gte(1)
                                                    .lte(253402300799),
                                                  z.null(),
                                                ])
                                                .optional(),
                                            }),
                                          )
                                          .max(128),
                                      })
                                      .describe(
                                        'The last report for display until the first live usage answer.',
                                      ),
                                    z
                                      .null()
                                      .describe(
                                        'The last report for display until the first live usage answer.',
                                      ),
                                  ])
                                  .describe(
                                    'The last report for display until the first live usage answer.',
                                  )
                                  .optional(),
                              }),
                            ),
                          })
                          .strict(),
                        kind: z.literal('inventory'),
                      })
                      .strict(),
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
                              'Invalid input: Should pass single schema. Passed ' +
                              passed,
                          }
                        : {
                            path: [],
                            code: 'custom',
                            errors: [errors],
                            message:
                              'Invalid input: Should pass single schema. Passed ' +
                              passed,
                          },
                    )
                  }
                }),
              })
              .strict()
              .describe(
                'The version at the start of the read, before the engine answered.',
              ),
          })
          .describe('Replaces one display value. Answers [`DisplayVersion`].'),
        z
          .object({
            method: z.literal('display.invalidate'),
            params: z
              .object({
                at: z
                  .object({
                    epoch: z.string(),
                    revision: z.number().int().gte(0),
                  })
                  .strict(),
                scope: z.any().superRefine((x, ctx) => {
                  const schemas = [
                    z.object({ kind: z.literal('sharing') }).strict(),
                    z.object({ kind: z.literal('peers') }).strict(),
                    z
                      .object({
                        engine: z.union([z.string(), z.null()]).optional(),
                        kind: z.literal('engine'),
                      })
                      .strict(),
                    z
                      .object({
                        engine: z.union([z.string(), z.null()]).optional(),
                        key: z.string(),
                        kind: z.literal('workspace'),
                      })
                      .strict(),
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
                              'Invalid input: Should pass single schema. Passed ' +
                              passed,
                          }
                        : {
                            path: [],
                            code: 'custom',
                            errors: [errors],
                            message:
                              'Invalid input: Should pass single schema. Passed ' +
                              passed,
                          },
                    )
                  }
                }),
              })
              .strict(),
          })
          .describe(
            'Drops obsolete display values. Answers [`DisplayVersion`].',
          ),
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
                'Opens a folder: a git repository, or a plain folder.\nOnly the selected folder and the admitted worktrees become roots.',
              ),
          })
          .describe('Answers a [`Repository`].'),
        z
          .object({
            method: z.literal('folder.browse'),
            params: z
              .object({
                child: z
                  .union([
                    z
                      .string()
                      .describe(
                        'One name of a folder in `path`, which the engine joins to it.',
                      ),
                    z
                      .null()
                      .describe(
                        'One name of a folder in `path`, which the engine joins to it.',
                      ),
                  ])
                  .describe(
                    'One name of a folder in `path`, which the engine joins to it.',
                  )
                  .optional(),
                path: z
                  .union([
                    z
                      .string()
                      .describe(
                        'The absolute path of the folder, as a [`FolderListing`] gave it or as\nthe user typed it, or none for the projects root.',
                      ),
                    z
                      .null()
                      .describe(
                        'The absolute path of the folder, as a [`FolderListing`] gave it or as\nthe user typed it, or none for the projects root.',
                      ),
                  ])
                  .describe(
                    'The absolute path of the folder, as a [`FolderListing`] gave it or as\nthe user typed it, or none for the projects root.',
                  )
                  .optional(),
              })
              .describe(
                'Reads one folder of the computer of the engine for the folder picker of\na window on another computer (`docs/architecture/peers.md`, "Remote\nengine", rule 5): its folders, and never its files. The client never\nsplits or joins a path of the engine computer.',
              ),
          })
          .describe(
            'Reads the folders of one folder for the folder picker of a window on\nanother computer. Answers a [`FolderListing`]. Since protocol 21.',
          ),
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
            method: z.literal('entry.resolve'),
            params: z
              .object({ path: z.string(), worktree: z.string() })
              .describe(
                'An entry of an open worktree, or the worktree itself for an empty path.',
              ),
          })
          .describe(
            'Checks an entry for a local desktop action. Answers a [`ResolvedEntry`].',
          ),
        z
          .object({
            method: z.literal('entry.locate'),
            params: z
              .object({
                base: z
                  .any()
                  .superRefine((x, ctx) => {
                    const schemas = [
                      z
                        .object({
                          kind: z.literal('terminal'),
                          reported: z.union([z.string(), z.null()]).optional(),
                          session: z.union([z.string(), z.null()]).optional(),
                          started: z.union([z.string(), z.null()]).optional(),
                        })
                        .describe(
                          'The output of a terminal. A path is absolute, starts with `~/` or\n`~\\` for the home folder of the user of the engine, or is relative.\nThe engine tries a relative path in each of these folders that it\nknows, in this order: the one that the shell reported last, the one\nof the foreground process of the session, and the one where the\nsession started.',
                        ),
                      z
                        .object({
                          kind: z.literal('document'),
                          path: z.string(),
                          worktree: z.string(),
                        })
                        .describe(
                          'A document of an open worktree, by its path in it. A path is relative\nto the folder of the document, or to the worktree when it starts with\n`/`, as on GitHub.',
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
                                'Invalid input: Should pass single schema. Passed ' +
                                passed,
                            }
                          : {
                              path: [],
                              code: 'custom',
                              errors: [errors],
                              message:
                                'Invalid input: Should pass single schema. Passed ' +
                                passed,
                            },
                      )
                    }
                  })
                  .describe(
                    'What the paths of [`LocateEntry`] are relative to.',
                  ),
                outside: z
                  .boolean()
                  .describe(
                    'Whether a file outside the worktrees gives [`Location::Loose`]. The\nclient MUST ask for one only for a link that the user can click.',
                  ),
                paths: z
                  .array(z.string())
                  .describe(
                    'The paths as the program or the document wrote them, at most\n[`LocateEntry::PATHS`]. A path of more than\n[`LocateEntry::PATH_BYTES`] is no link.',
                  ),
                worktrees: z
                  .array(z.string())
                  .describe(
                    'The worktrees that the client knows, as `folder.open` answered them:\nthe engine finds an entry only in an open one of these, and each\nother path is outside the worktrees of the client.',
                  ),
              })
              .describe(
                'Finds where the paths of links are, on the computer of the engine\n(`docs/architecture/files.md`, "Paths of links"): of the output of a\nterminal and of a Markdown document. It answers only an authenticated\nworkbench client with `files.read`.',
              ),
          })
          .describe(
            'Finds where the paths of links are. Answers a [`Located`]. Since\nprotocol 19, with a base and more than one path since protocol 22.',
          ),
        z
          .object({
            method: z.literal('entry.resolveLoose'),
            params: z
              .object({ token: z.string() })
              .describe(
                'The loose file of a token that `entry.locate` gave this connection, for\na local desktop action, such as an open in another app. Only a client on\nthe computer of the engine gets its path.',
              ),
          })
          .describe(
            'Checks the loose file of a token of [`Location::Loose`] for a local\ndesktop action. Answers a [`ResolvedEntry`]. Since protocol 19.',
          ),
        z
          .object({
            method: z.literal('entry.openLoose'),
            params: z
              .object({ token: z.string() })
              .describe(
                'The loose file of a token that `entry.locate` gave this connection, for\na tab: `entry.openLoose` answers its path, which the tab shows, and the\ntoken reaches that one file. A client on another computer only reads it.',
              ),
          })
          .describe(
            'Keeps the loose file of a token of [`Location::Loose`] for a tab,\nuntil [`Request::CloseLoose`]. Answers the [`ResolvedEntry`] of the\nfile. Since protocol 20; for a client on another computer, and with\nthe entry in the answer, since protocol 22.',
          ),
        z
          .object({
            method: z.literal('entry.closeLoose'),
            params: z
              .object({ token: z.string() })
              .describe(
                'The loose file of a token that `entry.locate` gave this connection, for\na tab: `entry.openLoose` answers its path, which the tab shows, and the\ntoken reaches that one file. A client on another computer only reads it.',
              ),
          })
          .describe(
            'Ends a token of a loose file. Answers [`Done`]. Since protocol 20.',
          ),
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
        z.object({
          method: z.literal('git.state'),
          params: z
            .object({
              worktree: z
                .string()
                .describe(
                  'The absolute path of the worktree, as `folder.open` answered it.',
                ),
            })
            .describe('Names an open worktree.'),
        }),
        z.object({
          method: z.literal('git.update'),
          params: z.object({
            action: z.enum(['stage', 'unstage', 'commit']),
            expected: z.string(),
            rows: z
              .union([
                z
                  .array(z.number().int().gte(0))
                  .describe(
                    'Zero-based rows in the reviewed patch. Omit for whole-file operations.',
                  ),
                z
                  .null()
                  .describe(
                    'Zero-based rows in the reviewed patch. Omit for whole-file operations.',
                  ),
              ])
              .describe(
                'Zero-based rows in the reviewed patch. Omit for whole-file operations.',
              )
              .optional(),
            value: z.string().describe('One path or a commit message.'),
            worktree: z.string(),
          }),
        }),
        z.object({
          method: z.literal('git.patch'),
          params: z.object({
            path: z.string(),
            staged: z.boolean(),
            worktree: z.string(),
          }),
        }),
        z.object({
          method: z.literal('git.history'),
          params: z.object({
            commit: z.union([z.string(), z.null()]).optional(),
            graph: z.union([z.boolean(), z.null()]).optional(),
            line: z.union([z.number().int().gte(0), z.null()]).optional(),
            path: z.union([z.string(), z.null()]).optional(),
            worktree: z.string(),
          }),
        }),
        z.object({
          method: z.literal('git.commitFiles'),
          params: z.object({
            base: z.union([z.string(), z.null()]).optional(),
            commit: z.string(),
            worktree: z.string(),
          }),
        }),
        z.object({
          method: z.literal('git.snapshot'),
          params: z.object({
            path: z.string(),
            revision: z
              .string()
              .describe('The index, a full commit ID or its first parent.'),
            worktree: z.string(),
          }),
        }),
        z.object({
          method: z.literal('git.blame'),
          params: z.object({
            contents: z
              .union([
                z
                  .string()
                  .describe(
                    'Only send the live buffer if the editor has unsaved changes.',
                  ),
                z
                  .null()
                  .describe(
                    'Only send the live buffer if the editor has unsaved changes.',
                  ),
              ])
              .describe(
                'Only send the live buffer if the editor has unsaved changes.',
              )
              .optional(),
            line: z.number().int().gte(0),
            path: z.string(),
            version: z.string(),
            worktree: z.string(),
          }),
        }),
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
                profile: z
                  .union([
                    z
                      .string()
                      .describe(
                        'A shell profile name. None selects the default shell.',
                      ),
                    z
                      .null()
                      .describe(
                        'A shell profile name. None selects the default shell.',
                      ),
                  ])
                  .describe(
                    'A shell profile name. None selects the default shell.',
                  )
                  .optional(),
                rows: z.number().int().gte(0).lte(65535).describe('1 to 200.'),
                workspace: z
                  .union([
                    z
                      .string()
                      .describe(
                        'The key of the workspace that the session belongs to. Since protocol\n5.',
                      ),
                    z
                      .null()
                      .describe(
                        'The key of the workspace that the session belongs to. Since protocol\n5.',
                      ),
                  ])
                  .describe(
                    'The key of the workspace that the session belongs to. Since protocol\n5.',
                  )
                  .optional(),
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
                'Starts a terminal session: the shell of a profile of the engine, in a\npseudo-terminal of this size.',
              ),
          })
          .describe('Starts a terminal session. Answers its [`SessionInfo`].'),
        z
          .object({
            method: z.literal('session.list'),
            params: z
              .object({
                watchEnds: z
                  .union([
                    z
                      .boolean()
                      .describe(
                        'Keep receiving session.ended for each listed session after detach.',
                      ),
                    z
                      .null()
                      .describe(
                        'Keep receiving session.ended for each listed session after detach.',
                      ),
                  ])
                  .describe(
                    'Keep receiving session.ended for each listed session after detach.',
                  )
                  .optional(),
              })
              .describe('Lists the terminal sessions.'),
          })
          .describe(
            'Answers each [`SessionInfo`], in the order of their start.',
          ),
        z
          .object({
            method: z.literal('session.profiles'),
            params: z
              .record(z.string(), z.any())
              .describe('Lists the terminal profiles of the engine.'),
          })
          .describe(
            'Answers each [`TerminalProfile`] of the engine, with the default\nprofile first when the operating system names one.',
          ),
        z
          .object({
            method: z.literal('agent.list'),
            params: z.record(z.string(), z.any()),
          })
          .describe('Locate supported agent programs without starting them.'),
        z
          .object({
            method: z.literal('agent.usage'),
            params: z.object({
              agent: z.enum(['claude', 'codex', 'agy']),
              refresh: z
                .boolean()
                .describe(
                  'Read a pull provider even when the engine has a fresh report.',
                )
                .optional(),
            }),
          })
          .describe(
            "Read the provider's allowance on this engine, without starting a turn.",
          ),
        z
          .object({
            method: z.literal('mail.read'),
            params: z
              .record(z.string(), z.any())
              .describe(
                'Reads the live state of the mail on the engine: the runs and the rooms.\nThe messages are in the history (`mail.history`).',
              ),
          })
          .describe(
            'Read the runs and the rooms without consuming agent mail.',
          ),
        z
          .object({
            method: z.literal('mail.history'),
            params: z
              .object({
                cursor: z
                  .union([
                    z
                      .string()
                      .describe('The `nextCursor` of the previous page.'),
                    z.null().describe('The `nextCursor` of the previous page.'),
                  ])
                  .describe('The `nextCursor` of the previous page.')
                  .optional(),
                limit: z
                  .union([
                    z
                      .number()
                      .int()
                      .gte(1)
                      .lte(100)
                      .describe('The number of records, 50 by default.'),
                    z.null().describe('The number of records, 50 by default.'),
                  ])
                  .describe('The number of records, 50 by default.')
                  .optional(),
                target: z
                  .union([
                    z
                      .object({
                        id: z
                          .string()
                          .describe(
                            'The public ID of an agent, or the ID of a room.',
                          ),
                        kind: z.enum(['agent', 'room']),
                      })
                      .describe(
                        'Without a target, the answer is the index: each ledger and room log,\nwithout bodies.',
                      ),
                    z
                      .null()
                      .describe(
                        'Without a target, the answer is the index: each ledger and room log,\nwithout bodies.',
                      ),
                  ])
                  .describe(
                    'Without a target, the answer is the index: each ledger and room log,\nwithout bodies.',
                  )
                  .optional(),
              })
              .describe(
                'Reads the index of the mail history, or one page of a ledger or a room\nlog, newest first.',
              ),
          })
          .describe(
            'Read the mail history of this engine for the person who audits it.\nAnswers a [`MailHistory`].',
          ),
        z
          .object({
            method: z.literal('mail.clear'),
            params: z
              .object({
                target: z
                  .union([
                    z
                      .object({
                        id: z
                          .string()
                          .describe(
                            'The public ID of an agent, or the ID of a room.',
                          ),
                        kind: z.enum(['agent', 'room']),
                      })
                      .describe(
                        'An agent ledger or a room log of the mail history.',
                      ),
                    z
                      .null()
                      .describe(
                        'An agent ledger or a room log of the mail history.',
                      ),
                  ])
                  .describe(
                    'An agent ledger or a room log of the mail history.',
                  )
                  .optional(),
              })
              .describe(
                'Clears one ledger or room log, or without a target the whole history.',
              ),
          })
          .describe(
            'Clears the mail history of this engine, except the messages that a\nrecipient has not acknowledged. Answers [`Done`].',
          ),
        z
          .object({
            method: z.literal('session.attach'),
            params: z
              .object({
                passiveOutput: z
                  .union([
                    z
                      .boolean()
                      .describe(
                        'Accept output frames of kind 2. Older engines ignore this field.',
                      ),
                    z
                      .null()
                      .describe(
                        'Accept output frames of kind 2. Older engines ignore this field.',
                      ),
                  ])
                  .describe(
                    'Accept output frames of kind 2. Older engines ignore this field.',
                  )
                  .optional(),
                scrollback: z
                  .union([
                    z
                      .number()
                      .int()
                      .gte(0)
                      .describe(
                        'Requested lines of normal screen history. Omit to keep the current limit.',
                      ),
                    z
                      .null()
                      .describe(
                        'Requested lines of normal screen history. Omit to keep the current limit.',
                      ),
                  ])
                  .describe(
                    'Requested lines of normal screen history. Omit to keep the current limit.',
                  )
                  .optional(),
                session: z.string(),
              })
              .describe(
                'A terminal that can render output without answering its queries.',
              ),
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
            method: z.literal('session.hide'),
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
            'Hides the terminal of the connection for a session, which continues.\nUntil the next attach, the connection gets no output of the session,\nbut the full screen before its end, a snapshot before each query that\nno other terminal answers, and each title that the program sets.\nAnswers [`Done`], or `notFound` when the connection is not attached\nto the session. Since protocol 14.',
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
            method: z.literal('session.stageImage'),
            params: z
              .object({
                data: z.string().describe('PNG bytes in Base64, with padding.'),
                offset: z.number().int().gte(0),
                session: z.string(),
                total: z.number().int().gte(0),
                upload: z.union([z.string(), z.null()]).optional(),
              })
              .strict()
              .describe(
                'One part of an image for a terminal. Only the engine selects the name.\nThe first part omits `upload` and starts at zero.',
              ),
          })
          .describe(
            'Stores a part of a terminal image. Answers [`ImageStage`]. Since protocol 23.',
          ),
        z
          .object({
            method: z.literal('session.finishImage'),
            params: z
              .object({
                session: z.string(),
                text: z.union([z.string(), z.null()]).optional(),
                upload: z.string(),
              })
              .strict()
              .describe(
                'Consume one upload. Without text, discard it. With text, paste a single\nquoted word into the same terminal. The engine never opens the text.',
              ),
          })
          .describe(
            'Pastes a staged image or discards it. Answers [`Done`]. Since protocol 23.',
          ),
        z
          .object({
            method: z.literal('session.resize'),
            params: z
              .object({
                columns: z.number().int().gte(0).lte(65535),
                pixels: z
                  .union([
                    z
                      .object({
                        height: z.number().int().gte(0).lte(65535),
                        width: z.number().int().gte(0).lte(65535),
                      })
                      .describe(
                        'The pixel extent of the grid, without the scrollbar and padding.',
                      ),
                    z
                      .null()
                      .describe(
                        'The pixel extent of the grid, without the scrollbar and padding.',
                      ),
                  ])
                  .describe(
                    'The pixel extent of the grid, without the scrollbar and padding.',
                  )
                  .optional(),
                rows: z.number().int().gte(0).lte(65535),
                session: z.string(),
              })
              .describe('A new size of a session.'),
          })
          .describe('Changes the size of a session. Answers [`Done`].'),
        z
          .object({
            method: z.literal('session.clear'),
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
            'Clears the normal screen and scrollback except for the cursor row.\nAnswers [`Done`]. Since protocol 18.',
          ),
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
            method: z.literal('file.readLoose'),
            params: z
              .object({ token: z.string() })
              .describe(
                'The loose file of a token that `entry.locate` gave this connection, for\na tab: `entry.openLoose` answers its path, which the tab shows, and the\ntoken reaches that one file. A client on another computer only reads it.',
              ),
          })
          .describe(
            'Answers the [`FileText`] of the loose file of a token that\n[`Request::OpenLoose`] keeps. Since protocol 20.',
          ),
        z
          .object({
            method: z.literal('file.writeLoose'),
            params: z
              .object({
                expected: z
                  .string()
                  .describe('The version of the file that the text replaces.'),
                text: z.string(),
                token: z.string(),
              })
              .describe(
                'Writes the text of the loose file of a token that `entry.openLoose`\nkeeps, as [`WriteFile`] writes a file of a worktree, only over the file\nthat is there.',
              ),
          })
          .describe(
            'Writes the loose file of a token that [`Request::OpenLoose`] keeps.\nAnswers its new [`FileVersion`]. Since protocol 20.',
          ),
        z
          .object({
            method: z.literal('file.createLoose'),
            params: z
              .object({
                path: z.string().describe('The absolute path of the new file.'),
                text: z.string(),
                worktrees: z
                  .array(z.string())
                  .describe(
                    'The worktrees that the client knows, as `folder.open` answered them:\na path in an open one of these is refused, because the client writes\nit with `file.write`.',
                  ),
              })
              .describe(
                'Makes a new file with the text at an absolute path outside the worktrees\nthat the client knows, which the user chose in a save dialog of the\nsystem. Only a client on the computer of the engine makes one, never\nover a file that is there, and only on a drive of that computer.',
              ),
          })
          .describe(
            'Makes a new file outside the worktrees for a tab of a local desktop,\nand keeps it as [`Request::OpenLoose`] keeps a token. Answers a\n[`LooseCreated`]. Since protocol 20.',
          ),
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
            method: z.literal('file.readCopyRange'),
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
                source: z
                  .any()
                  .superRefine((x, ctx) => {
                    const schemas = [
                      z
                        .object({
                          kind: z.literal('entry'),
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
                          'A regular file of an open worktree, as `file.readRange` reads it.',
                        ),
                      z
                        .object({ kind: z.literal('loose'), token: z.string() })
                        .describe(
                          'The loose file of a token of [`Location::Loose`]. The token holds\nonly on its connection and while the file is the same.',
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
                                'Invalid input: Should pass single schema. Passed ' +
                                passed,
                            }
                          : {
                              path: [],
                              code: 'custom',
                              errors: [errors],
                              message:
                                'Invalid input: Should pass single schema. Passed ' +
                                passed,
                            },
                      )
                    }
                  })
                  .describe(
                    'A file that a client copies to its own computer: an entry of an open\nworktree, or the loose file of a token that `entry.locate` gave this\nconnection.',
                  ),
              })
              .describe(
                'Reads a part of a file for a copy on the computer of the client, with\nwhat the client needs to check the copy, and never the path of the file.',
              ),
          })
          .describe(
            'Answers a [`CopyRange`]: a part of a file for a copy on the computer\nof the client. Since protocol 19.',
          ),
        z
          .object({
            method: z.literal('transfer.list'),
            params: z
              .object({
                children: z.boolean(),
                cursor: z.union([z.string(), z.null()]).optional(),
                path: z.string(),
                worktree: z.string(),
              })
              .describe(
                'Inspect the entry itself, or a page of its children. The cursor belongs\nto this connection and this folder, and each page consumes its cursor.',
              ),
          })
          .describe(
            'Inspects a transfer source without following links. Since protocol 22.',
          ),
        z
          .object({
            method: z.literal('transfer.read'),
            params: z
              .object({
                length: z.number().int().gte(0),
                offset: z.string(),
                path: z.string(),
                revision: z.union([z.string(), z.null()]).optional(),
                worktree: z.string(),
              })
              .describe(
                'The first read starts at zero with no revision. Further reads must use\nthe returned revision and the next byte, on the same connection.',
              ),
          })
          .describe('Reads one part of a transfer source. Since protocol 22.'),
        z
          .object({
            method: z.literal('transfer.readSmall'),
            params: z
              .object({
                sources: z.array(
                  z
                    .object({ path: z.string(), size: z.number().int().gte(0) })
                    .describe(
                      'A listing supplies the length. A file that grew cannot expand the batch.',
                    ),
                ),
                worktree: z.string(),
              })
              .describe(
                'Results are in request order. A change or an error fails only its file.',
              ),
          })
          .describe('Reads a bounded batch of small files. Since protocol 22.'),
        z
          .object({
            method: z.literal('transfer.abortRead'),
            params: z
              .object({ token: z.string(), worktree: z.string() })
              .describe(
                'Stop a directory cursor or a file read before its end.',
              ),
          })
          .describe(
            'Releases a cursor or an unfinished read. Since protocol 22.',
          ),
        z
          .object({
            method: z.literal('transfer.mkdir'),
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
          .describe(
            'Creates one new folder without following links. Since protocol 22.',
          ),
        z
          .object({
            method: z.literal('transfer.begin'),
            params: z
              .object({
                execute: z.number().int().gte(0).lte(65535),
                path: z.string(),
                size: z.string(),
                worktree: z.string(),
              })
              .describe(
                'Create an incomplete file. Only the three Unix execute bits can cross.',
              ),
          })
          .describe(
            'Creates one incomplete file for an upload. Since protocol 22.',
          ),
        z
          .object({
            method: z.literal('transfer.write'),
            params: z
              .object({
                data: z.string(),
                offset: z.string(),
                upload: z.string(),
                worktree: z.string(),
              })
              .describe(
                'Data is Base64. The offset is the next byte in decimal text.',
              ),
          })
          .describe(
            'Appends one acknowledged part to an upload. Since protocol 22.',
          ),
        z
          .object({
            method: z.literal('transfer.commit'),
            params: z
              .object({
                name: z.union([z.string(), z.null()]).optional(),
                upload: z.string(),
                worktree: z.string(),
              })
              .describe(
                'Only a name conflict permits another commit with a new leaf.',
              ),
          })
          .describe(
            'Publishes one complete file without replacement. Since protocol 22.',
          ),
        z
          .object({
            method: z.literal('transfer.abort'),
            params: z.object({ upload: z.string(), worktree: z.string() }),
          })
          .describe('Discards an unfinished file. Since protocol 22.'),
        z
          .object({
            method: z.literal('transfer.putSmall'),
            params: z.object({
              files: z.array(
                z.object({
                  data: z.string(),
                  execute: z.number().int().gte(0).lte(65535),
                  path: z.string(),
                }),
              ),
              worktree: z.string(),
            }),
          })
          .describe(
            'Publishes a small batch with one result per file. Since protocol 22.',
          ),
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
            method: z.literal('entry.copy'),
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
          .describe('Copies an entry to a new path inside one worktree.'),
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
            method: z.literal('worktree.watch'),
            params: z
              .object({
                registrationsOnly: z
                  .boolean()
                  .describe(
                    'Watch only the Git registrations while no file view needs the tree.',
                  )
                  .default(false),
                worktree: z
                  .string()
                  .describe(
                    'The absolute path of the worktree, as `folder.open` answered it.',
                  ),
              })
              .describe(
                'Replaces the watch of this worktree on this connection.',
              ),
          })
          .describe(
            'The connection watches an open worktree: each change of it comes as\nthe event `worktree.changed`. Answers [`Done`] when the engine\nwatches it, so a read after the answer loses no change.',
          ),
        z
          .object({
            method: z.literal('worktree.unwatch'),
            params: z
              .object({
                worktree: z
                  .string()
                  .describe(
                    'The absolute path of the worktree, as `folder.open` answered it.',
                  ),
              })
              .describe('Names an open worktree.'),
          })
          .describe(
            'The connection no longer watches a worktree. Answers [`Done`].',
          ),
        z
          .object({
            method: z.literal('search.text'),
            params: z
              .object({
                exclude: z.string().default(''),
                folder: z.string().default(''),
                include: z.string().default(''),
                includeIgnored: z.boolean().default(false),
                matchCase: z
                  .boolean()
                  .describe('Whether the letter case counts.'),
                query: z.string().describe('1 to 1,000 characters.'),
                regex: z
                  .boolean()
                  .describe(
                    'Whether the query is a regular expression of the Rust crate `regex`.',
                  ),
                wholeWord: z
                  .boolean()
                  .describe('Whether a match is a whole word.'),
                worktree: z
                  .string()
                  .describe(
                    'The absolute path of the worktree, as `folder.open` answered it.',
                  ),
              })
              .describe(
                'Finds text in the selected files of one open worktree.',
              ),
          })
          .describe(
            'Finds a text in the files of a worktree. Answers the first page of\nits [`SearchResult`], and stops the last search of the connection.',
          ),
        z
          .object({
            method: z.literal('search.more'),
            params: z
              .object({ search: z.number().int().gte(0) })
              .describe(
                'Names the search of the connection. Since protocol 15.',
              ),
          })
          .describe(
            'Answers the next page of the search of the connection, a\n[`SearchResult`]. Since protocol 15.',
          ),
        z
          .object({
            method: z.literal('search.cancel'),
            params: z
              .object({ search: z.number().int().gte(0) })
              .describe(
                'Names the search of the connection. Since protocol 15.',
              ),
          })
          .describe(
            'Stops the search of the connection. Answers [`Done`]. Since protocol\n15.',
          ),
        z
          .object({
            method: z.literal('search.files'),
            params: z
              .object({
                query: z
                  .string()
                  .describe(
                    'At most 1,000 characters. An empty text lists the shortest paths.\nSince protocol 15.',
                  )
                  .default(''),
                worktrees: z
                  .array(z.string())
                  .describe(
                    'The absolute path of each worktree, as `folder.open` answered it.\nSince protocol 15.',
                  ),
              })
              .describe(
                'The text of Quick Open in the open worktrees of a workspace.',
              ),
          })
          .describe(
            'Answers the best files of the worktrees for the text of Quick Open, a\n[`FileMatches`], and stops the list before it on the connection.',
          ),
        z
          .object({
            method: z.literal('search.replace'),
            params: z
              .object({
                count: z.number().int().gte(0),
                expected: z.string(),
                index: z
                  .union([
                    z
                      .number()
                      .int()
                      .gte(0)
                      .describe(
                        'The match to replace, from 0 among the first `count` matches of the\nfile, or none to replace each of them. With an index, the file needs\nat least `count` matches, as a search that stops at its limit finds;\nwithout one, exactly `count`. Since protocol 18.',
                      ),
                    z
                      .null()
                      .describe(
                        'The match to replace, from 0 among the first `count` matches of the\nfile, or none to replace each of them. With an index, the file needs\nat least `count` matches, as a search that stops at its limit finds;\nwithout one, exactly `count`. Since protocol 18.',
                      ),
                  ])
                  .describe(
                    'The match to replace, from 0 among the first `count` matches of the\nfile, or none to replace each of them. With an index, the file needs\nat least `count` matches, as a search that stops at its limit finds;\nwithout one, exactly `count`. Since protocol 18.',
                  )
                  .optional(),
                path: z.string(),
                replacement: z.string(),
                search: z
                  .object({
                    exclude: z.string().default(''),
                    folder: z.string().default(''),
                    include: z.string().default(''),
                    includeIgnored: z.boolean().default(false),
                    matchCase: z
                      .boolean()
                      .describe('Whether the letter case counts.'),
                    query: z.string().describe('1 to 1,000 characters.'),
                    regex: z
                      .boolean()
                      .describe(
                        'Whether the query is a regular expression of the Rust crate `regex`.',
                      ),
                    wholeWord: z
                      .boolean()
                      .describe('Whether a match is a whole word.'),
                    worktree: z
                      .string()
                      .describe(
                        'The absolute path of the worktree, as `folder.open` answered it.',
                      ),
                  })
                  .describe(
                    'Finds text in the selected files of one open worktree.',
                  ),
              })
              .describe('Confirmed matches in a single snapshot of a file.'),
          })
          .describe(
            'Replaces the matches of a search in one file, or only one of them,\nand answers the matches of the file after the write, a\n[`SearchResult`] (before protocol 18, a [`FileVersion`]).',
          ),
        z
          .object({
            method: z.literal('workspace.open'),
            params: z
              .object({
                approve: z
                  .union([
                    z
                      .boolean()
                      .describe(
                        'The user asked for this open, so the owner shares the workspace and\nthe projects that it shows now with the devices that reach this\nengine (`docs/architecture/peers.md`, "Shared workspaces"). The app\nsets it for each open that the user asks for, never for the restore\nof the last workspace. The engine takes it only from a client on its\nown computer, and ignores it from a remote client, except with\n`pickedFolderVersion`. Earlier clients omit it.',
                      ),
                    z
                      .null()
                      .describe(
                        'The user asked for this open, so the owner shares the workspace and\nthe projects that it shows now with the devices that reach this\nengine (`docs/architecture/peers.md`, "Shared workspaces"). The app\nsets it for each open that the user asks for, never for the restore\nof the last workspace. The engine takes it only from a client on its\nown computer, and ignores it from a remote client, except with\n`pickedFolderVersion`. Earlier clients omit it.',
                      ),
                  ])
                  .describe(
                    'The user asked for this open, so the owner shares the workspace and\nthe projects that it shows now with the devices that reach this\nengine (`docs/architecture/peers.md`, "Shared workspaces"). The app\nsets it for each open that the user asks for, never for the restore\nof the last workspace. The engine takes it only from a client on its\nown computer, and ignores it from a remote client, except with\n`pickedFolderVersion`. Earlier clients omit it.',
                  )
                  .optional(),
                path: z
                  .string()
                  .describe(
                    'The absolute path of a workspace file, whose name ends with\n`.vvorkflow-workspace`, or of a folder, which is a workspace of one\nproject.',
                  ),
                pickedFolderVersion: z
                  .union([
                    z
                      .string()
                      .describe(
                        'The `folderVersion` of the [`FolderListing`] of the folder that the\nuser picked in the folder picker of a remote window. The path MUST\nthen be that folder, with that identity (`conflict` when it\nchanged), and the open neither watches nor reads a workspace file.\nWith `approve`, the open of a device that may run terminals shares\nthe folder as an open of the owner does\n(`docs/architecture/peers.md`, "Shared workspaces"); else the open\nhas the reach of each remote open. It grants nothing. Since protocol\n21.',
                      ),
                    z
                      .null()
                      .describe(
                        'The `folderVersion` of the [`FolderListing`] of the folder that the\nuser picked in the folder picker of a remote window. The path MUST\nthen be that folder, with that identity (`conflict` when it\nchanged), and the open neither watches nor reads a workspace file.\nWith `approve`, the open of a device that may run terminals shares\nthe folder as an open of the owner does\n(`docs/architecture/peers.md`, "Shared workspaces"); else the open\nhas the reach of each remote open. It grants nothing. Since protocol\n21.',
                      ),
                  ])
                  .describe(
                    'The `folderVersion` of the [`FolderListing`] of the folder that the\nuser picked in the folder picker of a remote window. The path MUST\nthen be that folder, with that identity (`conflict` when it\nchanged), and the open neither watches nor reads a workspace file.\nWith `approve`, the open of a device that may run terminals shares\nthe folder as an open of the owner does\n(`docs/architecture/peers.md`, "Shared workspaces"); else the open\nhas the reach of each remote open. It grants nothing. Since protocol\n21.',
                  )
                  .optional(),
                watch: z
                  .union([
                    z
                      .boolean()
                      .describe(
                        'Watch the definition only. A folder stops the previous watch.',
                      ),
                    z
                      .null()
                      .describe(
                        'Watch the definition only. A folder stops the previous watch.',
                      ),
                  ])
                  .describe(
                    'Watch the definition only. A folder stops the previous watch.',
                  )
                  .optional(),
              })
              .describe(
                'Opens a workspace (`docs/architecture.md`, "Workspaces").',
              ),
          })
          .describe(
            'Opens a workspace: a workspace file or a folder. Answers its\n[`Workspace`], and makes it the first of the recent workspaces.',
          ),
        z
          .object({
            method: z.literal('workspace.resume'),
            params: z
              .object({
                target: z
                  .any()
                  .superRefine((x, ctx) => {
                    const schemas = [
                      z.object({ kind: z.literal('last') }).strict(),
                      z
                        .object({
                          approve: z.union([z.boolean(), z.null()]).optional(),
                          kind: z.literal('path'),
                          path: z.string(),
                          pickedFolderVersion: z
                            .union([z.string(), z.null()])
                            .optional(),
                        })
                        .strict(),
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
                                'Invalid input: Should pass single schema. Passed ' +
                                passed,
                            }
                          : {
                              path: [],
                              code: 'custom',
                              errors: [errors],
                              message:
                                'Invalid input: Should pass single schema. Passed ' +
                                passed,
                            },
                      )
                    }
                  })
                  .describe(
                    'The last permitted recent workspace, or a path with the rules of [`OpenWorkspace`].',
                  ),
              })
              .strict()
              .describe(
                'Resumes one workspace on the current connection, without changing its watch.',
              ),
          })
          .describe(
            'Opens a workspace and reads repositories and live sessions. Answers [`Resumed`].',
          ),
        z
          .object({
            method: z.literal('workspace.write'),
            params: z
              .object({
                expectedVersion: z
                  .union([
                    z
                      .string()
                      .describe(
                        'Last version read, or an empty string to create. Earlier clients omit it.',
                      ),
                    z
                      .null()
                      .describe(
                        'Last version read, or an empty string to create. Earlier clients omit it.',
                      ),
                  ])
                  .describe(
                    'Last version read, or an empty string to create. Earlier clients omit it.',
                  )
                  .optional(),
                path: z
                  .string()
                  .describe(
                    'The absolute path of the file, whose name ends with\n`.vvorkflow-workspace`.',
                  ),
                projects: z
                  .array(z.string())
                  .describe(
                    'The absolute paths of the projects. The file keeps a path in the\nfolder of the file as a path relative to that folder.',
                  ),
                settings: z
                  .object({
                    editorTabSize: z
                      .union([
                        z
                          .number()
                          .int()
                          .gte(1)
                          .lte(8)
                          .describe(
                            'The width of a tab in columns. None inherits the app setting.',
                          ),
                        z
                          .null()
                          .describe(
                            'The width of a tab in columns. None inherits the app setting.',
                          ),
                      ])
                      .describe(
                        'The width of a tab in columns. None inherits the app setting.',
                      )
                      .optional(),
                    editorWhitespace: z
                      .union([
                        z.literal('none'),
                        z.literal('selection'),
                        z.literal('trailing'),
                        z.literal('all'),
                        z.literal(null),
                      ])
                      .describe(
                        'The whitespace to show in the editor. None inherits the app setting.',
                      )
                      .optional(),
                    editorWordWrap: z
                      .union([
                        z
                          .boolean()
                          .describe(
                            'Wrap long lines in the editor. None inherits the app setting.',
                          ),
                        z
                          .null()
                          .describe(
                            'Wrap long lines in the editor. None inherits the app setting.',
                          ),
                      ])
                      .describe(
                        'Wrap long lines in the editor. None inherits the app setting.',
                      )
                      .optional(),
                    terminalProfile: z
                      .union([
                        z
                          .string()
                          .describe(
                            'The name of a terminal profile of the engine. None leaves the setting\nto the app.',
                          ),
                        z
                          .null()
                          .describe(
                            'The name of a terminal profile of the engine. None leaves the setting\nto the app.',
                          ),
                      ])
                      .describe(
                        'The name of a terminal profile of the engine. None leaves the setting\nto the app.',
                      )
                      .optional(),
                  })
                  .describe(
                    'The settings of a workspace (`docs/architecture.md`, "Settings").',
                  ),
              })
              .describe('Writes a workspace file.'),
          })
          .describe(
            'Writes the projects and the settings of a workspace to a workspace\nfile. Answers the [`Workspace`] of that file.',
          ),
        z
          .object({
            method: z.literal('workspace.recent'),
            params: z
              .record(z.string(), z.any())
              .describe('Lists the recent workspaces of the engine.'),
          })
          .describe(
            'Lists the recent workspaces of the engine, the last one that opened\nfirst. Answers each [`RecentWorkspace`].',
          ),
        z
          .object({
            method: z.literal('workspace.saveState'),
            params: z
              .object({
                drafts: z
                  .union([
                    z
                      .number()
                      .int()
                      .gte(0)
                      .describe(
                        'The number of unsaved drafts in the state, which the client counts,\nso that the engine never reads the state. The recent workspace keeps\nit. Since protocol 16.',
                      ),
                    z
                      .null()
                      .describe(
                        'The number of unsaved drafts in the state, which the client counts,\nso that the engine never reads the state. The recent workspace keeps\nit. Since protocol 16.',
                      ),
                  ])
                  .describe(
                    'The number of unsaved drafts in the state, which the client counts,\nso that the engine never reads the state. The recent workspace keeps\nit. Since protocol 16.',
                  )
                  .optional(),
                key: z.string().describe('The key of the workspace.'),
                state: z
                  .any()
                  .describe(
                    'The state, which the engine keeps as it is: at most 16 MiB as JSON.',
                  ),
              })
              .describe('Keeps the state of the tabs of a workspace.'),
          })
          .describe(
            'Keeps the state of the tabs of a workspace. Answers [`Done`].',
          ),
        z
          .object({
            method: z.literal('workspace.forget'),
            params: z
              .object({ key: z.string().describe('The key of the workspace.') })
              .describe(
                'Takes a workspace out of the recent workspaces. The engine refuses it\n(`failedPrecondition`) while a terminal of the workspace runs, while its\nlast state has an unsaved draft, and while a workbench shows it.',
              ),
          })
          .describe(
            'Takes a workspace out of the recent workspaces, and keeps its state.\nAnswers [`Done`]. Since protocol 16.',
          ),
        z
          .object({
            method: z.literal('agent.launchPolicy'),
            params: z
              .record(z.string(), z.any())
              .describe('Reads the launch policy of the engine.'),
          })
          .describe(
            'Answers the [`AgentLaunchPolicy`] of the engine, and sends\n`agent.launchPolicyChanged` once after its next change. Since protocol\n15.',
          ),
        z
          .object({
            method: z.literal('agent.setLaunchPolicy'),
            params: z
              .object({
                enabled: z.boolean().default(false),
                maxConcurrent: z
                  .number()
                  .int()
                  .gte(0)
                  .lte(255)
                  .describe('The launched sessions that run at once: 1 to 4.')
                  .default(2),
                profiles: z
                  .object({
                    agy: z
                      .object({
                        defaultEffort: z
                          .union([z.string(), z.null()])
                          .optional(),
                        defaultModel: z
                          .union([z.string(), z.null()])
                          .optional(),
                        efforts: z.array(z.string()).default([]),
                        enabled: z.boolean().default(false),
                        models: z.array(z.string()).default([]),
                      })
                      .describe(
                        'The models and the efforts that an agent may launch with.',
                      )
                      .default({ efforts: [], enabled: false, models: [] }),
                    claude: z
                      .object({
                        defaultEffort: z
                          .union([z.string(), z.null()])
                          .optional(),
                        defaultModel: z
                          .union([z.string(), z.null()])
                          .optional(),
                        efforts: z.array(z.string()).default([]),
                        enabled: z.boolean().default(false),
                        models: z.array(z.string()).default([]),
                      })
                      .describe(
                        'The models and the efforts that an agent may launch with.',
                      )
                      .default({ efforts: [], enabled: false, models: [] }),
                    codex: z
                      .object({
                        defaultEffort: z
                          .union([z.string(), z.null()])
                          .optional(),
                        defaultModel: z
                          .union([z.string(), z.null()])
                          .optional(),
                        efforts: z.array(z.string()).default([]),
                        enabled: z.boolean().default(false),
                        models: z.array(z.string()).default([]),
                      })
                      .describe(
                        'The models and the efforts that an agent may launch with.',
                      )
                      .default({ efforts: [], enabled: false, models: [] }),
                    shell: z
                      .object({ enabled: z.boolean().default(false) })
                      .strict()
                      .describe('A shell has no model and no effort.')
                      .default({ enabled: false }),
                  })
                  .default({
                    agy: { efforts: [], enabled: false, models: [] },
                    claude: { efforts: [], enabled: false, models: [] },
                    codex: { efforts: [], enabled: false, models: [] },
                    shell: { enabled: false },
                  }),
              })
              .describe(
                'What the owner lets agents launch through `vv ide`\n(`docs/architecture/limits.md`). Each field has a default, so the policy\nof an engine without a file is off.',
              ),
          })
          .describe(
            'Replaces the [`AgentLaunchPolicy`] of the engine, or refuses it at its\nfields. Answers a [`LaunchPolicySaved`]. Since protocol 15.',
          ),
        z
          .object({
            method: z.literal('agent.setCommands'),
            params: z
              .object({
                agy: z
                  .union([
                    z
                      .object({
                        args: z
                          .union([z.string(), z.array(z.string())])
                          .describe(
                            'The arguments of an [`AgentCommand`]: the line as the owner entered it,\nor the list of separate arguments of older settings, which stays as it is\nuntil the owner edits it. Only the engine knows the shell that reads the\nline.',
                          ),
                        program: z.string(),
                      })
                      .describe(
                        'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
                      ),
                    z
                      .null()
                      .describe(
                        'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
                      ),
                  ])
                  .describe(
                    'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
                  )
                  .optional(),
                claude: z
                  .union([
                    z
                      .object({
                        args: z
                          .union([z.string(), z.array(z.string())])
                          .describe(
                            'The arguments of an [`AgentCommand`]: the line as the owner entered it,\nor the list of separate arguments of older settings, which stays as it is\nuntil the owner edits it. Only the engine knows the shell that reads the\nline.',
                          ),
                        program: z.string(),
                      })
                      .describe(
                        'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
                      ),
                    z
                      .null()
                      .describe(
                        'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
                      ),
                  ])
                  .describe(
                    'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
                  )
                  .optional(),
                codex: z
                  .union([
                    z
                      .object({
                        args: z
                          .union([z.string(), z.array(z.string())])
                          .describe(
                            'The arguments of an [`AgentCommand`]: the line as the owner entered it,\nor the list of separate arguments of older settings, which stays as it is\nuntil the owner edits it. Only the engine knows the shell that reads the\nline.',
                          ),
                        program: z.string(),
                      })
                      .describe(
                        'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
                      ),
                    z
                      .null()
                      .describe(
                        'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
                      ),
                  ])
                  .describe(
                    'The program and the arguments that the owner sets for an agent program\nin **Settings > Agents** (`docs/architecture/workbench.md`, "Agents").\nAn empty program is the program that the engine finds.',
                  )
                  .optional(),
              })
              .strict()
              .describe(
                'The [`AgentCommand`] of each agent program of an engine, or none for the\nprogram that the engine finds with no arguments.',
              ),
          })
          .describe(
            'Replaces the [`AgentCommands`] that the engine runs for `vv ide\nlaunch` and for the catalog. Answers [`Done`]. Since protocol 21.',
          ),
        z
          .object({
            method: z.literal('agent.catalog'),
            params: z
              .object({
                refresh: z
                  .union([
                    z
                      .boolean()
                      .describe('Asks the programs again before the answer.'),
                    z
                      .null()
                      .describe('Asks the programs again before the answer.'),
                  ])
                  .describe('Asks the programs again before the answer.')
                  .optional(),
              })
              .describe(
                'Reads the models and the efforts that the agent programs offer.',
              ),
          })
          .describe(
            'Answers each [`AgentCatalog`], and sends `agent.catalogChanged` once\nafter its next change. Since protocol 15.',
          ),
        z
          .object({
            method: z.literal('ide.watch'),
            params: z
              .object({ workspace: z.union([z.string(), z.null()]).optional() })
              .describe(
                'Sends the IDE events of one workspace to this connection, or with no\nworkspace ends the watch.',
              ),
          })
          .describe(
            'Sends the IDE events of a workspace to this connection, in place of\nthose of the last watch: `ide.open`, and `session.created` to a\nconnection that also runs terminals. With no workspace, the\nconnection gets none. Answers [`Done`]. Since protocol 15.',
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
      pixels: z
        .union([
          z
            .object({
              height: z.number().int().gte(0).lte(65535),
              width: z.number().int().gte(0).lte(65535),
            })
            .describe(
              'The pixel extent of the grid, without the scrollbar and padding.',
            ),
          z
            .null()
            .describe(
              'The pixel extent of the grid, without the scrollbar and padding.',
            ),
        ])
        .describe(
          'The pixel extent of the grid, without the scrollbar and padding.',
        )
        .optional(),
      rows: z.number().int().gte(0).lte(65535),
      session: z.string(),
    })
    .describe('A new size of a session.'),
  resolve_entry: z
    .object({ path: z.string(), worktree: z.string() })
    .describe(
      'An entry of an open worktree, or the worktree itself for an empty path.',
    ),
  resolve_loose: z
    .object({ token: z.string() })
    .describe(
      'The loose file of a token that `entry.locate` gave this connection, for\na local desktop action, such as an open in another app. Only a client on\nthe computer of the engine gets its path.',
    ),
  resolved_entry: z
    .object({ kind: z.enum(['file', 'folder']), path: z.string() })
    .describe(
      'The absolute path and kind of the entry after the engine checked it.',
    ),
  resume_workspace: z
    .object({
      target: z
        .any()
        .superRefine((x, ctx) => {
          const schemas = [
            z.object({ kind: z.literal('last') }).strict(),
            z
              .object({
                approve: z.union([z.boolean(), z.null()]).optional(),
                kind: z.literal('path'),
                path: z.string(),
                pickedFolderVersion: z.union([z.string(), z.null()]).optional(),
              })
              .strict(),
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
                      'Invalid input: Should pass single schema. Passed ' +
                      passed,
                  }
                : {
                    path: [],
                    code: 'custom',
                    errors: [errors],
                    message:
                      'Invalid input: Should pass single schema. Passed ' +
                      passed,
                  },
            )
          }
        })
        .describe(
          'The last permitted recent workspace, or a path with the rules of [`OpenWorkspace`].',
        ),
    })
    .strict()
    .describe(
      'Resumes one workspace on the current connection, without changing its watch.',
    ),
  resumed: z
    .object({
      opened: z
        .union([
          z.object({
            projects: z
              .union([
                z.object({
                  entries: z.array(
                    z.union([
                      z.object({
                        value: z
                          .object({
                            git: z
                              .boolean()
                              .describe(
                                'False for a plain folder, which has no git status.',
                              ),
                            name: z
                              .string()
                              .describe(
                                'The name of the main worktree, or the selected one if the main is absent.',
                              ),
                            repositoryId: z
                              .union([
                                z
                                  .string()
                                  .describe(
                                    'Stable group key even if the main checkout is not open.',
                                  ),
                                z
                                  .null()
                                  .describe(
                                    'Stable group key even if the main checkout is not open.',
                                  ),
                              ])
                              .describe(
                                'Stable group key even if the main checkout is not open.',
                              )
                              .optional(),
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
                                    .describe(
                                      'True for the worktree of the opened folder.',
                                    ),
                                  main: z
                                    .boolean()
                                    .describe(
                                      'True for the main worktree of the repository, which holds its git\ndata; its other worktrees are linked. False for a plain folder, and\nfrom an engine that does not give it.',
                                    )
                                    .optional(),
                                  path: z
                                    .string()
                                    .describe(
                                      'The absolute path of the worktree.',
                                    ),
                                })
                                .describe('One worktree of a repository.'),
                            ),
                          })
                          .describe(
                            'A repository and its worktrees, or a plain folder as one worktree.',
                          ),
                      }),
                      z.object({
                        error: z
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
                                'unavailable',
                                'connectionRefused',
                              ])
                              .describe(
                                'The kind of an error: `notFound`, the path does not exist;\n`permissionDenied`, the path is outside the roots that the engine can\nreach; `invalidArgument`, the request is not valid, for example a relative\npath; `failedPrecondition`, the state does not let the request occur, for\nexample git is missing; `conflict`, the state is not the state that the\nclient read, for example a file changed after its read; `notText`, the\nfile is not text; `tooLarge`, the file is larger than the limit of the\nrequest; `unavailable`, the client cannot reach the engine, for example\nwhen the network is down or no engine listens, and the same request can\nsucceed later. An engine that answers, also with a refusal such as the\nrefusal of another protocol version, never gives `unavailable`;\n`connectionRefused`, the client of the engine could not open the\nconnection because one side refuses it, for example an engine of another\nprotocol version, a refused token or certificate, or an engine that does\nnot start, and the same request fails again until one side changes. Only\nthe client of the engine gives `unavailable` and `connectionRefused`, and\nan engine passes them on only to a client after `hello`, which has the\nprotocol of the engine (from 21). The variants have no doc comments of\ntheir own, so that the schema keeps them as one plain enum.',
                              ),
                            message: z
                              .string()
                              .describe('A sentence for the user.'),
                          })
                          .describe('A refused or failed request.'),
                      }),
                      z.object({ deferred: z.boolean() }),
                    ]),
                  ),
                }),
                z.object({ deferred: z.boolean() }),
              ])
              .describe(
                'One slot per visible project, or a single marker when the list cannot fit.',
              ),
            workspace: z
              .object({
                file: z
                  .union([
                    z
                      .string()
                      .describe(
                        'The absolute path of the workspace file, or none for a workspace of\none project.',
                      ),
                    z
                      .null()
                      .describe(
                        'The absolute path of the workspace file, or none for a workspace of\none project.',
                      ),
                  ])
                  .describe(
                    'The absolute path of the workspace file, or none for a workspace of\none project.',
                  )
                  .optional(),
                key: z
                  .string()
                  .describe(
                    'The canonical path of the workspace file, or of the folder of its one\nproject: the key of its state and of its sessions.',
                  ),
                name: z
                  .string()
                  .describe(
                    'The name of the file without its extension, or the name of the folder.',
                  ),
                projects: z
                  .array(z.string())
                  .describe(
                    'The absolute paths of its projects, in the order of the file.',
                  ),
                settings: z
                  .object({
                    editorTabSize: z
                      .union([
                        z
                          .number()
                          .int()
                          .gte(1)
                          .lte(8)
                          .describe(
                            'The width of a tab in columns. None inherits the app setting.',
                          ),
                        z
                          .null()
                          .describe(
                            'The width of a tab in columns. None inherits the app setting.',
                          ),
                      ])
                      .describe(
                        'The width of a tab in columns. None inherits the app setting.',
                      )
                      .optional(),
                    editorWhitespace: z
                      .union([
                        z.literal('none'),
                        z.literal('selection'),
                        z.literal('trailing'),
                        z.literal('all'),
                        z.literal(null),
                      ])
                      .describe(
                        'The whitespace to show in the editor. None inherits the app setting.',
                      )
                      .optional(),
                    editorWordWrap: z
                      .union([
                        z
                          .boolean()
                          .describe(
                            'Wrap long lines in the editor. None inherits the app setting.',
                          ),
                        z
                          .null()
                          .describe(
                            'Wrap long lines in the editor. None inherits the app setting.',
                          ),
                      ])
                      .describe(
                        'Wrap long lines in the editor. None inherits the app setting.',
                      )
                      .optional(),
                    terminalProfile: z
                      .union([
                        z
                          .string()
                          .describe(
                            'The name of a terminal profile of the engine. None leaves the setting\nto the app.',
                          ),
                        z
                          .null()
                          .describe(
                            'The name of a terminal profile of the engine. None leaves the setting\nto the app.',
                          ),
                      ])
                      .describe(
                        'The name of a terminal profile of the engine. None leaves the setting\nto the app.',
                      )
                      .optional(),
                  })
                  .describe(
                    'The settings of a workspace (`docs/architecture.md`, "Settings").',
                  ),
                state: z
                  .any()
                  .describe(
                    'The state of its tabs that the web UI kept, or none.',
                  )
                  .optional(),
                version: z
                  .union([
                    z
                      .string()
                      .describe(
                        'SHA-256 of the file bytes. Null for folders or a filtered list.',
                      ),
                    z
                      .null()
                      .describe(
                        'SHA-256 of the file bytes. Null for folders or a filtered list.',
                      ),
                  ])
                  .describe(
                    'SHA-256 of the file bytes. Null for folders or a filtered list.',
                  )
                  .optional(),
              })
              .describe('A workspace that the engine opened.'),
          }),
          z.null(),
        ])
        .optional(),
      sessions: z
        .union([
          z.object({
            value: z.array(
              z
                .object({
                  columns: z.number().int().gte(0).lte(65535),
                  engineVersion: z
                    .union([
                      z
                        .string()
                        .describe(
                          'The release of the earlier engine on the same computer that runs the\nsession, from the names of its files, which only the primary engine\nsets in `session.list`. None for a session of the engine of the\nconnection (`docs/architecture/engine.md`, "Engine versions").',
                        ),
                      z
                        .null()
                        .describe(
                          'The release of the earlier engine on the same computer that runs the\nsession, from the names of its files, which only the primary engine\nsets in `session.list`. None for a session of the engine of the\nconnection (`docs/architecture/engine.md`, "Engine versions").',
                        ),
                    ])
                    .describe(
                      'The release of the earlier engine on the same computer that runs the\nsession, from the names of its files, which only the primary engine\nsets in `session.list`. None for a session of the engine of the\nconnection (`docs/architecture/engine.md`, "Engine versions").',
                    )
                    .optional(),
                  folder: z
                    .string()
                    .describe(
                      'The absolute path of the folder where the shell started.',
                    ),
                  id: z.string(),
                  launched: z
                    .union([
                      z
                        .object({
                          depth: z
                            .number()
                            .int()
                            .gte(0)
                            .lte(255)
                            .describe(
                              '1: a launched session never launches another one.',
                            ),
                          effort: z.union([z.string(), z.null()]).optional(),
                          id: z.string().describe('The ID of the launch.'),
                          launchedMs: z
                            .number()
                            .int()
                            .gte(0)
                            .describe('UTC milliseconds.'),
                          model: z.union([z.string(), z.null()]).optional(),
                          parentAgent: z
                            .union([
                              z
                                .string()
                                .describe(
                                  'The public mail ID of the agent that launched it, if it had one.',
                                ),
                              z
                                .null()
                                .describe(
                                  'The public mail ID of the agent that launched it, if it had one.',
                                ),
                            ])
                            .describe(
                              'The public mail ID of the agent that launched it, if it had one.',
                            )
                            .optional(),
                          parentId: z
                            .string()
                            .describe(
                              'The terminal session of the agent that launched it.',
                            ),
                          parentProgram: z
                            .union([
                              z.literal('claude'),
                              z.literal('codex'),
                              z.literal('agy'),
                              z.literal(null),
                            ])
                            .describe(
                              'The program of the agent that launched it.',
                            )
                            .optional(),
                          profile: z
                            .string()
                            .describe(
                              'The launch profile: `claude`, `codex`, `agy` or `shell`.',
                            ),
                          promptBytes: z
                            .union([
                              z
                                .number()
                                .int()
                                .gte(0)
                                .describe(
                                  'The size of the first prompt in UTF-8 bytes. Only the ledger keeps the text.',
                                ),
                              z
                                .null()
                                .describe(
                                  'The size of the first prompt in UTF-8 bytes. Only the ledger keeps the text.',
                                ),
                            ])
                            .describe(
                              'The size of the first prompt in UTF-8 bytes. Only the ledger keeps the text.',
                            )
                            .optional(),
                        })
                        .describe(
                          'The launch of an agent that started the session, or none for a\nterminal of the user. Since protocol 15.',
                        ),
                      z
                        .null()
                        .describe(
                          'The launch of an agent that started the session, or none for a\nterminal of the user. Since protocol 15.',
                        ),
                    ])
                    .describe(
                      'The launch of an agent that started the session, or none for a\nterminal of the user. Since protocol 15.',
                    )
                    .optional(),
                  rows: z.number().int().gte(0).lte(65535),
                  shell: z
                    .union([
                      z.literal('posix'),
                      z.literal('fish'),
                      z.literal('powershell'),
                      z.literal('cmd'),
                      z.literal('msys'),
                      z.literal('agent'),
                      z.literal('other'),
                      z.literal(null),
                    ])
                    .describe(
                      'The command language of the program that started the session, which\nnever changes, for a paste of paths. Earlier engines leave it out, and\na client then pastes no paths (`docs/architecture/terminals.md`,\n"Dropped paths").',
                    )
                    .optional(),
                  title: z
                    .string()
                    .describe(
                      'The last title that the program set, or the name of the shell program,\nor the launch profile of a session that an agent launched.',
                    ),
                  workspace: z
                    .union([
                      z
                        .string()
                        .describe(
                          'The key of the workspace that the session belongs to, or none. Since\nprotocol 5.',
                        ),
                      z
                        .null()
                        .describe(
                          'The key of the workspace that the session belongs to, or none. Since\nprotocol 5.',
                        ),
                    ])
                    .describe(
                      'The key of the workspace that the session belongs to, or none. Since\nprotocol 5.',
                    )
                    .optional(),
                })
                .describe('A terminal session.'),
            ),
          }),
          z.object({
            error: z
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
                    'unavailable',
                    'connectionRefused',
                  ])
                  .describe(
                    'The kind of an error: `notFound`, the path does not exist;\n`permissionDenied`, the path is outside the roots that the engine can\nreach; `invalidArgument`, the request is not valid, for example a relative\npath; `failedPrecondition`, the state does not let the request occur, for\nexample git is missing; `conflict`, the state is not the state that the\nclient read, for example a file changed after its read; `notText`, the\nfile is not text; `tooLarge`, the file is larger than the limit of the\nrequest; `unavailable`, the client cannot reach the engine, for example\nwhen the network is down or no engine listens, and the same request can\nsucceed later. An engine that answers, also with a refusal such as the\nrefusal of another protocol version, never gives `unavailable`;\n`connectionRefused`, the client of the engine could not open the\nconnection because one side refuses it, for example an engine of another\nprotocol version, a refused token or certificate, or an engine that does\nnot start, and the same request fails again until one side changes. Only\nthe client of the engine gives `unavailable` and `connectionRefused`, and\nan engine passes them on only to a client after `hello`, which has the\nprotocol of the engine (from 21). The variants have no doc comments of\ntheir own, so that the schema keeps them as one plain enum.',
                  ),
                message: z.string().describe('A sentence for the user.'),
              })
              .describe('A refused or failed request.'),
          }),
        ])
        .describe('The list is authoritative only on success.'),
    })
    .describe(
      'The workspace is absent only when there was no accessible recent workspace.',
    ),
  save_workspace_state: z
    .object({
      drafts: z
        .union([
          z
            .number()
            .int()
            .gte(0)
            .describe(
              'The number of unsaved drafts in the state, which the client counts,\nso that the engine never reads the state. The recent workspace keeps\nit. Since protocol 16.',
            ),
          z
            .null()
            .describe(
              'The number of unsaved drafts in the state, which the client counts,\nso that the engine never reads the state. The recent workspace keeps\nit. Since protocol 16.',
            ),
        ])
        .describe(
          'The number of unsaved drafts in the state, which the client counts,\nso that the engine never reads the state. The recent workspace keeps\nit. Since protocol 16.',
        )
        .optional(),
      key: z.string().describe('The key of the workspace.'),
      state: z
        .any()
        .describe(
          'The state, which the engine keeps as it is: at most 16 MiB as JSON.',
        ),
    })
    .describe('Keeps the state of the tabs of a workspace.'),
  search_files: z
    .object({
      query: z
        .string()
        .describe(
          'At most 1,000 characters. An empty text lists the shortest paths.\nSince protocol 15.',
        )
        .default(''),
      worktrees: z
        .array(z.string())
        .describe(
          'The absolute path of each worktree, as `folder.open` answered it.\nSince protocol 15.',
        ),
    })
    .describe('The text of Quick Open in the open worktrees of a workspace.'),
  search_ref: z
    .object({ search: z.number().int().gte(0) })
    .describe('Names the search of the connection. Since protocol 15.'),
  search_result: z
    .object({
      done: z
        .boolean()
        .describe(
          'Whether the search ended: no page follows. Since protocol 15.',
        ),
      matches: z.array(
        z
          .object({
            column: z
              .number()
              .int()
              .gte(0)
              .describe('The column of the match in the line, from 0.'),
            length: z.number().int().gte(0),
            line: z.number().int().gte(0).describe('The line, from 1.'),
            path: z
              .string()
              .describe(
                'The file, relative to the worktree, with `/` between the names.',
              ),
            preview: z
              .string()
              .describe(
                'A part of the line, with at most 200 characters on each side of the\nmatch.',
              ),
            start: z
              .number()
              .int()
              .gte(0)
              .describe('The start of the match in the preview.'),
            version: z.string(),
          })
          .describe(
            'One match of a search. Each column, start, and length counts UTF-16 code\nunits.',
          ),
      ),
      search: z
        .number()
        .int()
        .gte(0)
        .describe(
          'The search, for `search.more` and `search.cancel`. Since protocol 15.',
        ),
      truncated: z
        .boolean()
        .describe(
          'Whether the search stopped before the end: at its limit of matches,\nor because it was stopped.',
        ),
    })
    .describe(
      'A page of the matches of a search, in the order of the paths and the\nlines. The matches of a file are on one page. `search.replace` answers the\nmatches of its file after the write, with the search 0 and `done`.',
    ),
  search_text: z
    .object({
      exclude: z.string().default(''),
      folder: z.string().default(''),
      include: z.string().default(''),
      includeIgnored: z.boolean().default(false),
      matchCase: z.boolean().describe('Whether the letter case counts.'),
      query: z.string().describe('1 to 1,000 characters.'),
      regex: z
        .boolean()
        .describe(
          'Whether the query is a regular expression of the Rust crate `regex`.',
        ),
      wholeWord: z.boolean().describe('Whether a match is a whole word.'),
      worktree: z
        .string()
        .describe(
          'The absolute path of the worktree, as `folder.open` answered it.',
        ),
    })
    .describe('Finds text in the selected files of one open worktree.'),
  session_info: z
    .object({
      columns: z.number().int().gte(0).lte(65535),
      engineVersion: z
        .union([
          z
            .string()
            .describe(
              'The release of the earlier engine on the same computer that runs the\nsession, from the names of its files, which only the primary engine\nsets in `session.list`. None for a session of the engine of the\nconnection (`docs/architecture/engine.md`, "Engine versions").',
            ),
          z
            .null()
            .describe(
              'The release of the earlier engine on the same computer that runs the\nsession, from the names of its files, which only the primary engine\nsets in `session.list`. None for a session of the engine of the\nconnection (`docs/architecture/engine.md`, "Engine versions").',
            ),
        ])
        .describe(
          'The release of the earlier engine on the same computer that runs the\nsession, from the names of its files, which only the primary engine\nsets in `session.list`. None for a session of the engine of the\nconnection (`docs/architecture/engine.md`, "Engine versions").',
        )
        .optional(),
      folder: z
        .string()
        .describe('The absolute path of the folder where the shell started.'),
      id: z.string(),
      launched: z
        .union([
          z
            .object({
              depth: z
                .number()
                .int()
                .gte(0)
                .lte(255)
                .describe('1: a launched session never launches another one.'),
              effort: z.union([z.string(), z.null()]).optional(),
              id: z.string().describe('The ID of the launch.'),
              launchedMs: z.number().int().gte(0).describe('UTC milliseconds.'),
              model: z.union([z.string(), z.null()]).optional(),
              parentAgent: z
                .union([
                  z
                    .string()
                    .describe(
                      'The public mail ID of the agent that launched it, if it had one.',
                    ),
                  z
                    .null()
                    .describe(
                      'The public mail ID of the agent that launched it, if it had one.',
                    ),
                ])
                .describe(
                  'The public mail ID of the agent that launched it, if it had one.',
                )
                .optional(),
              parentId: z
                .string()
                .describe(
                  'The terminal session of the agent that launched it.',
                ),
              parentProgram: z
                .union([
                  z.literal('claude'),
                  z.literal('codex'),
                  z.literal('agy'),
                  z.literal(null),
                ])
                .describe('The program of the agent that launched it.')
                .optional(),
              profile: z
                .string()
                .describe(
                  'The launch profile: `claude`, `codex`, `agy` or `shell`.',
                ),
              promptBytes: z
                .union([
                  z
                    .number()
                    .int()
                    .gte(0)
                    .describe(
                      'The size of the first prompt in UTF-8 bytes. Only the ledger keeps the text.',
                    ),
                  z
                    .null()
                    .describe(
                      'The size of the first prompt in UTF-8 bytes. Only the ledger keeps the text.',
                    ),
                ])
                .describe(
                  'The size of the first prompt in UTF-8 bytes. Only the ledger keeps the text.',
                )
                .optional(),
            })
            .describe(
              'The launch of an agent that started the session, or none for a\nterminal of the user. Since protocol 15.',
            ),
          z
            .null()
            .describe(
              'The launch of an agent that started the session, or none for a\nterminal of the user. Since protocol 15.',
            ),
        ])
        .describe(
          'The launch of an agent that started the session, or none for a\nterminal of the user. Since protocol 15.',
        )
        .optional(),
      rows: z.number().int().gte(0).lte(65535),
      shell: z
        .union([
          z.literal('posix'),
          z.literal('fish'),
          z.literal('powershell'),
          z.literal('cmd'),
          z.literal('msys'),
          z.literal('agent'),
          z.literal('other'),
          z.literal(null),
        ])
        .describe(
          'The command language of the program that started the session, which\nnever changes, for a paste of paths. Earlier engines leave it out, and\na client then pastes no paths (`docs/architecture/terminals.md`,\n"Dropped paths").',
        )
        .optional(),
      title: z
        .string()
        .describe(
          'The last title that the program set, or the name of the shell program,\nor the launch profile of a session that an agent launched.',
        ),
      workspace: z
        .union([
          z
            .string()
            .describe(
              'The key of the workspace that the session belongs to, or none. Since\nprotocol 5.',
            ),
          z
            .null()
            .describe(
              'The key of the workspace that the session belongs to, or none. Since\nprotocol 5.',
            ),
        ])
        .describe(
          'The key of the workspace that the session belongs to, or none. Since\nprotocol 5.',
        )
        .optional(),
    })
    .describe('A terminal session.'),
  session_ref: z
    .object({
      session: z
        .string()
        .describe('The id of the session: 16 lowercase hexadecimal digits.'),
    })
    .describe('Names a terminal session.'),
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
  shutdown: z
    .object({ force: z.union([z.boolean(), z.null()]).optional() })
    .describe(
      'Stops the engine process. An engine with sessions refuses it, unless\n`force` is true: then it ends all the sessions first.',
    ),
  stage_image: z
    .object({
      data: z.string().describe('PNG bytes in Base64, with padding.'),
      offset: z.number().int().gte(0),
      session: z.string(),
      total: z.number().int().gte(0),
      upload: z.union([z.string(), z.null()]).optional(),
    })
    .strict()
    .describe(
      'One part of an image for a terminal. Only the engine selects the name.\nThe first part omits `upload` and starts at zero.',
    ),
  terminal_profile: z
    .object({
      arguments: z.array(z.string()).describe('The arguments of the program.'),
      default: z
        .boolean()
        .describe(
          'Whether the operating system names this shell as the shell of the\nuser. At most one profile is the default.',
        ),
      name: z
        .string()
        .describe(
          'The name, which `session.create` takes: one name for each profile.',
        ),
      program: z.string().describe('The absolute path of the program.'),
    })
    .describe('A shell that the engine can start in a terminal session.'),
  transfer_abort: z.object({ upload: z.string(), worktree: z.string() }),
  transfer_abort_read: z
    .object({ token: z.string(), worktree: z.string() })
    .describe('Stop a directory cursor or a file read before its end.'),
  transfer_begin: z
    .object({
      execute: z.number().int().gte(0).lte(65535),
      path: z.string(),
      size: z.string(),
      worktree: z.string(),
    })
    .describe(
      'Create an incomplete file. Only the three Unix execute bits can cross.',
    ),
  transfer_commit: z
    .object({
      name: z.union([z.string(), z.null()]).optional(),
      upload: z.string(),
      worktree: z.string(),
    })
    .describe('Only a name conflict permits another commit with a new leaf.'),
  transfer_files: z.object({
    reads: z.array(
      z.any().superRefine((x, ctx) => {
        const schemas = [
          z.object({ data: z.string(), kind: z.literal('file') }),
          z.object({ kind: z.literal('failed'), reason: z.string() }),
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
                    'Invalid input: Should pass single schema. Passed ' +
                    passed,
                }
              : {
                  path: [],
                  code: 'custom',
                  errors: [errors],
                  message:
                    'Invalid input: Should pass single schema. Passed ' +
                    passed,
                },
          )
        }
      }),
    ),
  }),
  transfer_list: z
    .object({
      children: z.boolean(),
      cursor: z.union([z.string(), z.null()]).optional(),
      path: z.string(),
      worktree: z.string(),
    })
    .describe(
      'Inspect the entry itself, or a page of its children. The cursor belongs\nto this connection and this folder, and each page consumes its cursor.',
    ),
  transfer_page: z.object({
    cursor: z.union([z.string(), z.null()]).optional(),
    items: z.array(
      z
        .any()
        .superRefine((x, ctx) => {
          const schemas = [
            z.object({
              kind: z.literal('file'),
              name: z.string(),
              size: z.string(),
            }),
            z.object({ kind: z.literal('folder'), name: z.string() }),
            z.object({
              kind: z.literal('skipped'),
              name: z.string(),
              reason: z.string(),
            }),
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
                      'Invalid input: Should pass single schema. Passed ' +
                      passed,
                  }
                : {
                    path: [],
                    code: 'custom',
                    errors: [errors],
                    message:
                      'Invalid input: Should pass single schema. Passed ' +
                      passed,
                  },
            )
          }
        })
        .describe(
          'A name is one component. The client never uses a skipped name as a path.',
        ),
    ),
  }),
  transfer_part: z.object({
    data: z.string(),
    revision: z.string(),
    size: z.string(),
  }),
  transfer_put_small: z.object({
    files: z.array(
      z.object({
        data: z.string(),
        execute: z.number().int().gte(0).lte(65535),
        path: z.string(),
      }),
    ),
    worktree: z.string(),
  }),
  transfer_read: z
    .object({
      length: z.number().int().gte(0),
      offset: z.string(),
      path: z.string(),
      revision: z.union([z.string(), z.null()]).optional(),
      worktree: z.string(),
    })
    .describe(
      'The first read starts at zero with no revision. Further reads must use\nthe returned revision and the next byte, on the same connection.',
    ),
  transfer_read_small: z
    .object({
      sources: z.array(
        z
          .object({ path: z.string(), size: z.number().int().gte(0) })
          .describe(
            'A listing supplies the length. A file that grew cannot expand the batch.',
          ),
      ),
      worktree: z.string(),
    })
    .describe(
      'Results are in request order. A change or an error fails only its file.',
    ),
  transfer_started: z.object({
    part: z
      .union([
        z
          .string()
          .describe(
            'The actual temporary leaf for a report after a lost connection.',
          ),
        z
          .null()
          .describe(
            'The actual temporary leaf for a report after a lost connection.',
          ),
      ])
      .describe(
        'The actual temporary leaf for a report after a lost connection.',
      )
      .optional(),
    upload: z.string(),
  }),
  transfer_write: z
    .object({
      data: z.string(),
      offset: z.string(),
      upload: z.string(),
      worktree: z.string(),
    })
    .describe('Data is Base64. The offset is the next byte in decimal text.'),
  transfer_written: z.object({
    writes: z.array(
      z.any().superRefine((x, ctx) => {
        const schemas = [
          z.object({ kind: z.literal('stored') }),
          z.object({
            error: z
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
                    'unavailable',
                    'connectionRefused',
                  ])
                  .describe(
                    'The kind of an error: `notFound`, the path does not exist;\n`permissionDenied`, the path is outside the roots that the engine can\nreach; `invalidArgument`, the request is not valid, for example a relative\npath; `failedPrecondition`, the state does not let the request occur, for\nexample git is missing; `conflict`, the state is not the state that the\nclient read, for example a file changed after its read; `notText`, the\nfile is not text; `tooLarge`, the file is larger than the limit of the\nrequest; `unavailable`, the client cannot reach the engine, for example\nwhen the network is down or no engine listens, and the same request can\nsucceed later. An engine that answers, also with a refusal such as the\nrefusal of another protocol version, never gives `unavailable`;\n`connectionRefused`, the client of the engine could not open the\nconnection because one side refuses it, for example an engine of another\nprotocol version, a refused token or certificate, or an engine that does\nnot start, and the same request fails again until one side changes. Only\nthe client of the engine gives `unavailable` and `connectionRefused`, and\nan engine passes them on only to a client after `hello`, which has the\nprotocol of the engine (from 21). The variants have no doc comments of\ntheir own, so that the schema keeps them as one plain enum.',
                  ),
                message: z.string().describe('A sentence for the user.'),
              })
              .describe('A refused or failed request.'),
            kind: z.literal('failed'),
          }),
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
                    'Invalid input: Should pass single schema. Passed ' +
                    passed,
                }
              : {
                  path: [],
                  code: 'custom',
                  errors: [errors],
                  message:
                    'Invalid input: Should pass single schema. Passed ' +
                    passed,
                },
          )
        }
      }),
    ),
  }),
  watch_ide: z
    .object({ workspace: z.union([z.string(), z.null()]).optional() })
    .describe(
      'Sends the IDE events of one workspace to this connection, or with no\nworkspace ends the watch.',
    ),
  watch_worktree: z
    .object({
      registrationsOnly: z
        .boolean()
        .describe(
          'Watch only the Git registrations while no file view needs the tree.',
        )
        .default(false),
      worktree: z
        .string()
        .describe(
          'The absolute path of the worktree, as `folder.open` answered it.',
        ),
    })
    .describe('Replaces the watch of this worktree on this connection.'),
  welcome: z
    .object({
      buildLabel: z
        .union([
          z
            .string()
            .describe(
              'Display only. Older engines report only their numeric release.',
            ),
          z
            .null()
            .describe(
              'Display only. Older engines report only their numeric release.',
            ),
        ])
        .describe(
          'Display only. Older engines report only their numeric release.',
        )
        .optional(),
      engineVersion: z
        .union([
          z
            .string()
            .describe(
              'The serving process reports its release. Earlier engines omit this field.',
            ),
          z
            .null()
            .describe(
              'The serving process reports its release. Earlier engines omit this field.',
            ),
        ])
        .describe(
          'The serving process reports its release. Earlier engines omit this field.',
        )
        .optional(),
      permissions: z
        .union([
          z
            .array(
              z
                .enum([
                  'mail',
                  'files.read',
                  'files.write',
                  'terminal',
                  'admin',
                ])
                .describe(
                  'Operations the owner grants to the current peer. The engine checks each\nrequest independently of the capabilities displayed by a client.',
                ),
            )
            .describe(
              'Only an authenticated peer receives this snapshot. Local connections\nand older engines omit it.',
            ),
          z
            .null()
            .describe(
              'Only an authenticated peer receives this snapshot. Local connections\nand older engines omit it.',
            ),
        ])
        .describe(
          'Only an authenticated peer receives this snapshot. Local connections\nand older engines omit it.',
        )
        .optional(),
      protocol: z.number().int().gte(0),
      root: z.string().describe('The absolute path of the projects root.'),
    })
    .describe(
      'The answer to [`Hello`] when the engine speaks the protocol of the client.',
    ),
  workspace: z
    .object({
      file: z
        .union([
          z
            .string()
            .describe(
              'The absolute path of the workspace file, or none for a workspace of\none project.',
            ),
          z
            .null()
            .describe(
              'The absolute path of the workspace file, or none for a workspace of\none project.',
            ),
        ])
        .describe(
          'The absolute path of the workspace file, or none for a workspace of\none project.',
        )
        .optional(),
      key: z
        .string()
        .describe(
          'The canonical path of the workspace file, or of the folder of its one\nproject: the key of its state and of its sessions.',
        ),
      name: z
        .string()
        .describe(
          'The name of the file without its extension, or the name of the folder.',
        ),
      projects: z
        .array(z.string())
        .describe(
          'The absolute paths of its projects, in the order of the file.',
        ),
      settings: z
        .object({
          editorTabSize: z
            .union([
              z
                .number()
                .int()
                .gte(1)
                .lte(8)
                .describe(
                  'The width of a tab in columns. None inherits the app setting.',
                ),
              z
                .null()
                .describe(
                  'The width of a tab in columns. None inherits the app setting.',
                ),
            ])
            .describe(
              'The width of a tab in columns. None inherits the app setting.',
            )
            .optional(),
          editorWhitespace: z
            .union([
              z.literal('none'),
              z.literal('selection'),
              z.literal('trailing'),
              z.literal('all'),
              z.literal(null),
            ])
            .describe(
              'The whitespace to show in the editor. None inherits the app setting.',
            )
            .optional(),
          editorWordWrap: z
            .union([
              z
                .boolean()
                .describe(
                  'Wrap long lines in the editor. None inherits the app setting.',
                ),
              z
                .null()
                .describe(
                  'Wrap long lines in the editor. None inherits the app setting.',
                ),
            ])
            .describe(
              'Wrap long lines in the editor. None inherits the app setting.',
            )
            .optional(),
          terminalProfile: z
            .union([
              z
                .string()
                .describe(
                  'The name of a terminal profile of the engine. None leaves the setting\nto the app.',
                ),
              z
                .null()
                .describe(
                  'The name of a terminal profile of the engine. None leaves the setting\nto the app.',
                ),
            ])
            .describe(
              'The name of a terminal profile of the engine. None leaves the setting\nto the app.',
            )
            .optional(),
        })
        .describe(
          'The settings of a workspace (`docs/architecture.md`, "Settings").',
        ),
      state: z
        .any()
        .describe('The state of its tabs that the web UI kept, or none.')
        .optional(),
      version: z
        .union([
          z
            .string()
            .describe(
              'SHA-256 of the file bytes. Null for folders or a filtered list.',
            ),
          z
            .null()
            .describe(
              'SHA-256 of the file bytes. Null for folders or a filtered list.',
            ),
        ])
        .describe(
          'SHA-256 of the file bytes. Null for folders or a filtered list.',
        )
        .optional(),
    })
    .describe('A workspace that the engine opened.'),
  workspace_settings: z
    .object({
      editorTabSize: z
        .union([
          z
            .number()
            .int()
            .gte(1)
            .lte(8)
            .describe(
              'The width of a tab in columns. None inherits the app setting.',
            ),
          z
            .null()
            .describe(
              'The width of a tab in columns. None inherits the app setting.',
            ),
        ])
        .describe(
          'The width of a tab in columns. None inherits the app setting.',
        )
        .optional(),
      editorWhitespace: z
        .union([
          z.literal('none'),
          z.literal('selection'),
          z.literal('trailing'),
          z.literal('all'),
          z.literal(null),
        ])
        .describe(
          'The whitespace to show in the editor. None inherits the app setting.',
        )
        .optional(),
      editorWordWrap: z
        .union([
          z
            .boolean()
            .describe(
              'Wrap long lines in the editor. None inherits the app setting.',
            ),
          z
            .null()
            .describe(
              'Wrap long lines in the editor. None inherits the app setting.',
            ),
        ])
        .describe(
          'Wrap long lines in the editor. None inherits the app setting.',
        )
        .optional(),
      terminalProfile: z
        .union([
          z
            .string()
            .describe(
              'The name of a terminal profile of the engine. None leaves the setting\nto the app.',
            ),
          z
            .null()
            .describe(
              'The name of a terminal profile of the engine. None leaves the setting\nto the app.',
            ),
        ])
        .describe(
          'The name of a terminal profile of the engine. None leaves the setting\nto the app.',
        )
        .optional(),
    })
    .describe(
      'The settings of a workspace (`docs/architecture.md`, "Settings").',
    ),
  worktree_ref: z
    .object({
      worktree: z
        .string()
        .describe(
          'The absolute path of the worktree, as `folder.open` answered it.',
        ),
    })
    .describe('Names an open worktree.'),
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
  write_loose: z
    .object({
      expected: z
        .string()
        .describe('The version of the file that the text replaces.'),
      text: z.string(),
      token: z.string(),
    })
    .describe(
      'Writes the text of the loose file of a token that `entry.openLoose`\nkeeps, as [`WriteFile`] writes a file of a worktree, only over the file\nthat is there.',
    ),
  write_session: z
    .object({
      data: z
        .string()
        .describe('The input bytes in Base64 (RFC 4648, with padding).'),
      session: z.string(),
    })
    .describe('Input for the program of a session.'),
  write_workspace: z
    .object({
      expectedVersion: z
        .union([
          z
            .string()
            .describe(
              'Last version read, or an empty string to create. Earlier clients omit it.',
            ),
          z
            .null()
            .describe(
              'Last version read, or an empty string to create. Earlier clients omit it.',
            ),
        ])
        .describe(
          'Last version read, or an empty string to create. Earlier clients omit it.',
        )
        .optional(),
      path: z
        .string()
        .describe(
          'The absolute path of the file, whose name ends with\n`.vvorkflow-workspace`.',
        ),
      projects: z
        .array(z.string())
        .describe(
          'The absolute paths of the projects. The file keeps a path in the\nfolder of the file as a path relative to that folder.',
        ),
      settings: z
        .object({
          editorTabSize: z
            .union([
              z
                .number()
                .int()
                .gte(1)
                .lte(8)
                .describe(
                  'The width of a tab in columns. None inherits the app setting.',
                ),
              z
                .null()
                .describe(
                  'The width of a tab in columns. None inherits the app setting.',
                ),
            ])
            .describe(
              'The width of a tab in columns. None inherits the app setting.',
            )
            .optional(),
          editorWhitespace: z
            .union([
              z.literal('none'),
              z.literal('selection'),
              z.literal('trailing'),
              z.literal('all'),
              z.literal(null),
            ])
            .describe(
              'The whitespace to show in the editor. None inherits the app setting.',
            )
            .optional(),
          editorWordWrap: z
            .union([
              z
                .boolean()
                .describe(
                  'Wrap long lines in the editor. None inherits the app setting.',
                ),
              z
                .null()
                .describe(
                  'Wrap long lines in the editor. None inherits the app setting.',
                ),
            ])
            .describe(
              'Wrap long lines in the editor. None inherits the app setting.',
            )
            .optional(),
          terminalProfile: z
            .union([
              z
                .string()
                .describe(
                  'The name of a terminal profile of the engine. None leaves the setting\nto the app.',
                ),
              z
                .null()
                .describe(
                  'The name of a terminal profile of the engine. None leaves the setting\nto the app.',
                ),
            ])
            .describe(
              'The name of a terminal profile of the engine. None leaves the setting\nto the app.',
            )
            .optional(),
        })
        .describe(
          'The settings of a workspace (`docs/architecture.md`, "Settings").',
        ),
    })
    .describe('Writes a workspace file.'),
})
