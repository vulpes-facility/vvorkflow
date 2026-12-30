/** The sample documents with diagrams of the Markdown preview stories. */

/** A fenced block with the language `mermaid`. */
export const fence = (source: string) => `${'```'}mermaid\n${source}\n${'```'}`

/** One diagram of each type that the preview draws, by the name of the type. */
export const diagramSources: Record<string, string> = {
  Flowchart: `flowchart LR
  accTitle: The way of a request
  A[Request] --> B{Allowed?}
  B -->|yes| C[(Files)]
  B -.->|no| D[Answer 403]
  subgraph Engine
    C --> E["\`**bold** and *한국어*\`"]
  end
  style D fill:#f9f`,
  Sequence: `sequenceDiagram
  actor U as User
  participant A as App
  U->>+A: Open a file
  loop each part
    A-->>U: 1 MiB
  end
  Note over U,A: The app keeps no file
  A-->>-U: End`,
  Class: `classDiagram
  Animal <|-- Duck
  Animal : +int age
  class Duck {
    +swim()
  }`,
  State: `stateDiagram-v2
  [*] --> Still
  Still --> Moving
  Moving --> Still
  Moving --> [*]`,
  'Entity relationship': `erDiagram
  CUSTOMER ||--o{ ORDER : places
  ORDER {
    int id
    string note
  }`,
  Gantt: `gantt
  dateFormat YYYY-MM-DD
  section Work
  Design :a1, 2026-01-05, 7d
  Build :after a1, 14d`,
  Pie: `pie title Pets
  "Dogs" : 386
  "Cats" : 85`,
  Git: `gitGraph
  commit
  branch develop
  commit
  checkout main
  merge develop`,
  Mindmap: `mindmap
  root((Parts))
    App
      Window
    Engine`,
  Timeline: `timeline
  title Releases
  2025 : 0.1
  2026 : 0.21 : 0.22`,
  Quadrant: `quadrantChart
  x-axis Low cost --> High cost
  y-axis Low value --> High value
  Search: [0.3, 0.8]`,
  'XY chart': `xychart-beta
  x-axis [Jan, Feb, Mar]
  y-axis "Users" 0 --> 10
  bar [5, 6, 9]
  line [4, 6, 8]`,
  Architecture: `architecture-beta
  group api(cloud)[API]
  service db(database)[Database] in api
  service server(server)[Server] in api
  db:L -- R:server`,
  Sankey: `sankey-beta
Coal,Power,10
Power,Homes,6
Power,Losses,4`,
  Journey: `journey
  title A day
  section Work
    Code: 5: Me
    Review: 3: Me`,
  C4: `C4Context
  Person(user, "User", "Writes code")
  System(ide, "IDE", "Edits files")
  Rel(user, ide, "Uses")`,
  Packet: `packet-beta
  0-15: "Source port"
  16-31: "Target port"`,
  Kanban: `kanban
  Todo
    [Write the docs]
  Done
    [Write the code]`,
  Requirement: `requirementDiagram
  requirement quick {
    id: 1
    text: Starts in one second
    risk: high
    verifymethod: test
  }
  element app {
    type: program
  }
  app - satisfies -> quick`,
  Radar: `radar-beta
  axis speed, size, tests
  curve now{3, 2, 5}`,
  Treemap: `treemap-beta
"Source"
  "App": 10
  "Engine": 20`,
  'Tree view': `treeView-beta
  src
    app
      main.ts
    shared`,
  Ishikawa: `ishikawa-beta
  Slow start
    Files
      Too many
    Network`,
  JSON: `json-beta
{"name": "app", "tags": ["fast", true, null]}`,
  ZenUML: `zenuml
  App->Engine: read
  Engine->App: text`,
  Wardley: `wardley-beta
  title Editor
  component User [0.9, 0.5]
  component Editor [0.6, 0.7]
  User->Editor`,
  Cynefin: `cynefin-beta
  complex
    "New design"
  clear
    "Rename"`,
}

/** The sources that the preview refuses, with a part of the reason. */
export const refusedDiagrams: [source: string, reason: string][] = [
  ['flowchart LR\n  A --', 'Line 2: '],
  ['not a diagram', 'The first line has no type of a diagram.'],
  ['venn-beta\n  set A', 'The preview does not draw the type venn.'],
  [
    'flowchart LR\n  A --> x\n  mermaid x {\n    pie\n    "a" : 1\n  }',
    'The preview does not draw a diagram inside a diagram.',
  ],
  [
    `flowchart LR\n${Array.from({ length: 1_100 }, (_, index) => `  N${index}`).join('\n')}`,
    'The diagram is too large.',
  ],
  [
    'flowchart LR\n  A --> B\n  linkStyle 0 stroke-dasharray: 0.001 0.001',
    'The picture has a part that the preview does not show.',
  ],
]

/** The first diagrams, for the screens. */
export const diagrams = `# Diagrams

The text before the first diagram.

${['Flowchart', 'Sequence', 'Class', 'Pie']
  .map((name) => `## ${name}\n\n${fence(diagramSources[name]!)}`)
  .join('\n\n')}

## A type with no picture

${fence('venn-beta\n  set A')}

## A mistake

${fence('flowchart LR\n  A --')}

The text after the last diagram.
`

/** A document with one diagram. */
export const oneDiagram = (source: string) =>
  `# One diagram\n\n${fence(source)}\n\nThe end.\n`
