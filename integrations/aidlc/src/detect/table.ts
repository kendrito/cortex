/**
 * The pair table the intent scorer reads (maps/translation.md 3.1 and 3.8): programming languages,
 * frameworks and in-language construct migrations, each with the words that name it, the source
 * extensions that count it in a workspace and the files that mean a project of it already exists.
 * Human languages and file formats are deliberately absent, so "translate the README to Spanish" or
 * "convert CSV to JSON" can never form a pair. Pure data plus a compiled matcher; no Node imports.
 */

export type EntryKind = 'language' | 'framework'

export interface LanguageEntry {
  /** Stable id, also used in adapter hints ("cpp", "rust", "react"). */
  id: string
  /** Display name, at most 40 characters (the detection record's language cap). */
  name: string
  kind: EntryKind
  /** Literal words that name the entry. Matched as whole words, longest first. */
  aliases: readonly string[]
  /** Aliases match exactly as written ("Go", "Swift", "React"); otherwise case is ignored. */
  caseSensitive?: boolean
  /** A bare mention counts only next to a direction word or a code noun ("from C", "the C library"). */
  contextual?: boolean
  /** Mentions may carry a version ("Python 2", "Java 21", "C++17") and "X 2 to 3" forms a pair. */
  versioned?: boolean
  /** Source extensions, lower case with the dot. Frameworks list none and use their host languages. */
  exts: readonly string[]
  /** Framework: the language ids whose files it is written in. */
  host?: readonly string[]
  /** File names (or `*.ext`) whose presence means a project of this language already exists. */
  scaffold?: readonly string[]
}

/** An in-language migration of one construct or type ("class components to hooks", "int32 to int64"). */
export interface ConstructPair {
  id: string
  /** Regular-expression sources (case-insensitive) for the old and the new form. */
  from: readonly string[]
  to: readonly string[]
  /** Names shown in the pair; null takes the matched words (used by the integer-width rule). */
  fromName: string | null
  toName: string | null
}

export interface PairTable {
  entries: readonly LanguageEntry[]
  constructs: readonly ConstructPair[]
}

const C_FAMILY_SCAFFOLD = ['CMakeLists.txt', 'Makefile', 'GNUmakefile', 'meson.build', 'compile_commands.json', '*.vcxproj', 'BUILD.bazel']

export const DEFAULT_PAIR_TABLE: PairTable = {
  entries: [
    // Languages
    { id: 'c', name: 'C', kind: 'language', aliases: ['C', 'ANSI C', 'C89', 'C99', 'C11', 'C17'], caseSensitive: true, contextual: true, exts: ['.c'], scaffold: C_FAMILY_SCAFFOLD },
    { id: 'cpp', name: 'C++', kind: 'language', aliases: ['C++', 'C/C++', 'cpp', 'CPP', 'Cpp', 'cplusplus'], versioned: true, exts: ['.cpp', '.cc', '.cxx', '.c++', '.hpp', '.hh', '.hxx', '.h++', '.ipp', '.tpp', '.inl'], scaffold: C_FAMILY_SCAFFOLD },
    { id: 'objc', name: 'Objective-C', kind: 'language', aliases: ['Objective-C', 'ObjC', 'Obj-C', 'Objective C'], exts: ['.m', '.mm'] },
    { id: 'csharp', name: 'C#', kind: 'language', aliases: ['C#', 'C Sharp', 'csharp', 'CSharp'], versioned: true, exts: ['.cs'], scaffold: ['*.csproj', '*.sln'] },
    { id: 'fsharp', name: 'F#', kind: 'language', aliases: ['F#', 'F Sharp', 'fsharp'], exts: ['.fs', '.fsx', '.fsi'], scaffold: ['*.fsproj'] },
    { id: 'rust', name: 'Rust', kind: 'language', aliases: ['Rust'], exts: ['.rs'], scaffold: ['Cargo.toml'] },
    { id: 'go', name: 'Go', kind: 'language', aliases: ['Go', 'Golang', 'golang', 'GoLang'], caseSensitive: true, contextual: true, exts: ['.go'], scaffold: ['go.mod'] },
    { id: 'zig', name: 'Zig', kind: 'language', aliases: ['Zig'], caseSensitive: true, exts: ['.zig'], scaffold: ['build.zig'] },
    { id: 'python', name: 'Python', kind: 'language', aliases: ['Python', 'CPython'], versioned: true, exts: ['.py', '.pyi', '.pyw'], scaffold: ['pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt'] },
    { id: 'javascript', name: 'JavaScript', kind: 'language', aliases: ['JavaScript', 'Javascript', 'JS', 'ECMAScript', 'Node.js', 'NodeJS', 'ES5', 'ES6'], exts: ['.js', '.jsx', '.mjs', '.cjs'], scaffold: ['package.json'] },
    { id: 'typescript', name: 'TypeScript', kind: 'language', aliases: ['TypeScript', 'Typescript', 'TS'], exts: ['.ts', '.tsx', '.mts', '.cts'], scaffold: ['tsconfig.json'] },
    { id: 'java', name: 'Java', kind: 'language', aliases: ['Java'], versioned: true, exts: ['.java'], scaffold: ['pom.xml', 'build.gradle', 'build.gradle.kts'] },
    { id: 'kotlin', name: 'Kotlin', kind: 'language', aliases: ['Kotlin'], exts: ['.kt', '.kts'], scaffold: ['build.gradle.kts', 'build.gradle'] },
    { id: 'scala', name: 'Scala', kind: 'language', aliases: ['Scala'], versioned: true, exts: ['.scala', '.sc'], scaffold: ['build.sbt'] },
    { id: 'groovy', name: 'Groovy', kind: 'language', aliases: ['Groovy'], caseSensitive: true, exts: ['.groovy'] },
    { id: 'swift', name: 'Swift', kind: 'language', aliases: ['Swift'], caseSensitive: true, versioned: true, exts: ['.swift'], scaffold: ['Package.swift', '*.xcodeproj'] },
    { id: 'dart', name: 'Dart', kind: 'language', aliases: ['Dart'], caseSensitive: true, exts: ['.dart'], scaffold: ['pubspec.yaml'] },
    { id: 'ruby', name: 'Ruby', kind: 'language', aliases: ['Ruby'], caseSensitive: true, versioned: true, exts: ['.rb'], scaffold: ['Gemfile'] },
    { id: 'php', name: 'PHP', kind: 'language', aliases: ['PHP'], versioned: true, exts: ['.php'], scaffold: ['composer.json'] },
    { id: 'perl', name: 'Perl', kind: 'language', aliases: ['Perl'], caseSensitive: true, versioned: true, exts: ['.pl', '.pm'] },
    { id: 'lua', name: 'Lua', kind: 'language', aliases: ['Lua', 'LuaJIT'], exts: ['.lua'] },
    { id: 'haskell', name: 'Haskell', kind: 'language', aliases: ['Haskell'], exts: ['.hs'], scaffold: ['stack.yaml', '*.cabal'] },
    { id: 'ocaml', name: 'OCaml', kind: 'language', aliases: ['OCaml'], exts: ['.ml', '.mli'], scaffold: ['dune-project'] },
    { id: 'elixir', name: 'Elixir', kind: 'language', aliases: ['Elixir'], exts: ['.ex', '.exs'], scaffold: ['mix.exs'] },
    { id: 'erlang', name: 'Erlang', kind: 'language', aliases: ['Erlang'], exts: ['.erl', '.hrl'], scaffold: ['rebar.config'] },
    { id: 'clojure', name: 'Clojure', kind: 'language', aliases: ['Clojure', 'ClojureScript'], exts: ['.clj', '.cljs', '.cljc'], scaffold: ['project.clj', 'deps.edn'] },
    { id: 'fortran', name: 'Fortran', kind: 'language', aliases: ['Fortran', 'FORTRAN', 'Fortran 77', 'Fortran 90'], exts: ['.f', '.f77', '.f90', '.f95', '.f03', '.for'] },
    { id: 'cobol', name: 'COBOL', kind: 'language', aliases: ['COBOL', 'Cobol'], exts: ['.cob', '.cbl', '.cpy'] },
    { id: 'pascal', name: 'Pascal', kind: 'language', aliases: ['Pascal', 'Delphi', 'Object Pascal'], caseSensitive: true, contextual: true, exts: ['.pas', '.dpr', '.pp'] },
    { id: 'vb', name: 'Visual Basic', kind: 'language', aliases: ['Visual Basic', 'VB.NET', 'VB6', 'VBA', 'VBScript'], exts: ['.vb', '.bas', '.cls', '.frm', '.vbs'], scaffold: ['*.vbproj'] },
    { id: 'powershell', name: 'PowerShell', kind: 'language', aliases: ['PowerShell', 'Powershell'], exts: ['.ps1', '.psm1'] },
    { id: 'bash', name: 'Bash', kind: 'language', aliases: ['Bash', 'bash', 'shell scripts', 'shell script'], exts: ['.sh', '.bash'] },
    { id: 'matlab', name: 'MATLAB', kind: 'language', aliases: ['MATLAB', 'Matlab'], exts: [] },
    { id: 'julia', name: 'Julia', kind: 'language', aliases: ['Julia'], caseSensitive: true, contextual: true, exts: ['.jl'], scaffold: ['Project.toml'] },
    // Frameworks (counted through their host languages)
    { id: 'angularjs', name: 'AngularJS', kind: 'framework', aliases: ['AngularJS', 'Angular.js', 'Angular 1', 'angularjs'], exts: [], host: ['javascript', 'typescript'] },
    { id: 'angular', name: 'Angular', kind: 'framework', aliases: ['Angular'], caseSensitive: true, versioned: true, exts: [], host: ['typescript', 'javascript'] },
    { id: 'react', name: 'React', kind: 'framework', aliases: ['React', 'React.js', 'ReactJS'], caseSensitive: true, versioned: true, exts: [], host: ['javascript', 'typescript'] },
    { id: 'vue', name: 'Vue', kind: 'framework', aliases: ['Vue', 'Vue.js', 'VueJS'], caseSensitive: true, versioned: true, exts: [], host: ['javascript', 'typescript'] },
    { id: 'svelte', name: 'Svelte', kind: 'framework', aliases: ['Svelte', 'SvelteKit'], caseSensitive: true, exts: ['.svelte'], host: ['javascript', 'typescript'] },
    { id: 'jquery', name: 'jQuery', kind: 'framework', aliases: ['jQuery', 'jquery', 'JQuery'], caseSensitive: true, exts: [], host: ['javascript'] },
    { id: 'backbone', name: 'Backbone', kind: 'framework', aliases: ['Backbone.js', 'Backbone'], caseSensitive: true, exts: [], host: ['javascript'] },
    { id: 'ember', name: 'Ember', kind: 'framework', aliases: ['Ember.js', 'EmberJS', 'Ember'], caseSensitive: true, exts: [], host: ['javascript'] },
    { id: 'nextjs', name: 'Next.js', kind: 'framework', aliases: ['Next.js', 'NextJS'], exts: [], host: ['javascript', 'typescript'] },
    { id: 'express', name: 'Express', kind: 'framework', aliases: ['Express.js', 'Express'], caseSensitive: true, contextual: true, exts: [], host: ['javascript', 'typescript'] },
    { id: 'django', name: 'Django', kind: 'framework', aliases: ['Django'], caseSensitive: true, versioned: true, exts: [], host: ['python'] },
    { id: 'flask', name: 'Flask', kind: 'framework', aliases: ['Flask'], caseSensitive: true, exts: [], host: ['python'] },
    { id: 'fastapi', name: 'FastAPI', kind: 'framework', aliases: ['FastAPI'], exts: [], host: ['python'] },
    { id: 'rails', name: 'Ruby on Rails', kind: 'framework', aliases: ['Ruby on Rails', 'Rails'], caseSensitive: true, versioned: true, exts: [], host: ['ruby'] },
    { id: 'spring', name: 'Spring Boot', kind: 'framework', aliases: ['Spring Boot', 'Spring'], caseSensitive: true, exts: [], host: ['java', 'kotlin'] },
    { id: 'laravel', name: 'Laravel', kind: 'framework', aliases: ['Laravel'], caseSensitive: true, exts: [], host: ['php'] },
    { id: 'aspnet', name: 'ASP.NET', kind: 'framework', aliases: ['ASP.NET Core', 'ASP.NET MVC', 'ASP.NET'], exts: [], host: ['csharp'] },
    { id: 'electron', name: 'Electron', kind: 'framework', aliases: ['Electron'], caseSensitive: true, exts: [], host: ['javascript', 'typescript'] },
    { id: 'tauri', name: 'Tauri', kind: 'framework', aliases: ['Tauri'], caseSensitive: true, exts: [], host: ['rust', 'typescript', 'javascript'] },
  ],
  constructs: [
    {
      id: 'react-class-to-hooks',
      from: ['class(?:-based)? components?', 'react class(?:es| components?)', 'component classes'],
      to: ['hooks', 'react hooks', 'function(?:al)? components?'],
      fromName: 'class components', toName: 'hooks',
    },
    {
      id: 'callbacks-to-async',
      from: ['callbacks?', 'callback-style code', 'promise chains?'],
      to: ['async/await', 'async-await', 'async functions?', 'promises'],
      fromName: 'callbacks', toName: 'async/await',
    },
    {
      id: 'commonjs-to-esm',
      from: ['commonjs', 'require\\(\\)(?: calls)?', 'cjs modules?'],
      to: ['es modules', 'esm', 'import statements?', 'ecmascript modules'],
      fromName: 'CommonJS', toName: 'ES modules',
    },
    {
      id: 'test-framework',
      from: ['mocha', 'jasmine', 'enzyme', 'karma', 'unittest', 'junit 4', 'jest'],
      to: ['jest', 'vitest', 'react testing library', 'pytest', 'junit 5', 'playwright', 'node:test', 'mocha'],
      fromName: null, toName: null,
    },
    {
      id: 'date-library',
      from: ['moment(?:\\.js)?', 'date-fns', 'dayjs', 'luxon'],
      to: ['date-fns', 'dayjs', 'day\\.js', 'luxon', 'temporal'],
      fromName: null, toName: null,
    },
    {
      id: 'integer-width',
      from: [INT_TYPE()],
      to: [INT_TYPE()],
      fromName: null, toName: null,
    },
  ],
}

function INT_TYPE(): string {
  return '(?:u?int(?:8|16|32|64)(?:_t)?|[iu](?:8|16|32|64)|int|long|float|double|size_t|usize|isize)'
}

/** Human-language names. They never count as languages; they mark natural-language translation. */
const HUMAN_LANGUAGES: readonly string[] = [
  'English', 'Spanish', 'French', 'German', 'Italian', 'Portuguese', 'Dutch', 'Chinese', 'Mandarin', 'Cantonese', 'Japanese',
  'Korean', 'Russian', 'Arabic', 'Hindi', 'Bengali', 'Polish', 'Turkish', 'Swedish', 'Norwegian', 'Danish', 'Finnish',
  'Greek', 'Hebrew', 'Czech', 'Ukrainian', 'Vietnamese', 'Thai', 'Indonesian', 'Malay', 'Romanian', 'Hungarian', 'Persian',
  'Farsi', 'Urdu', 'Tagalog', 'Swahili', 'Catalan', 'Croatian', 'Serbian', 'Bulgarian', 'Slovak', 'Lithuanian', 'Latvian',
  'Estonian', 'Icelandic', 'Irish', 'Welsh', 'Latin',
]

/** File and data formats. Converting between them is not a code campaign. */
const FILE_FORMATS: readonly string[] = [
  'CSV', 'TSV', 'JSON', 'JSONL', 'YAML', 'YML', 'XML', 'TOML', 'INI', 'Markdown', 'HTML', 'PDF', 'Excel', 'XLSX', 'DOCX',
  'Parquet', 'Avro', 'protobuf', 'PNG', 'JPEG', 'JPG', 'GIF', 'SVG', 'WebP', 'MP4', 'MP3', 'WAV',
]

// ---------------------------------------------------------------------------------------------
// Compiled form

export interface CompiledEntry {
  entry: LanguageEntry
  /** Global regex for every alias; group 1 is the version when the entry is versioned. */
  pattern: RegExp
}

export interface CompiledConstruct {
  pair: ConstructPair
  from: RegExp
  to: RegExp
}

export interface CompiledTable {
  table: PairTable
  entries: readonly CompiledEntry[]
  byId: ReadonlyMap<string, LanguageEntry>
  /** Lower-case extension to language id (languages only; `.h` is resolved by the summary). */
  extToLanguage: ReadonlyMap<string, string>
  constructs: readonly CompiledConstruct[]
  /** Alias words that look like file names ("Node.js") and must not count as a file reference. */
  dottedAliases: ReadonlySet<string>
  /** A human language as the target of a translation ("to Spanish", "into plain English"). */
  humanTarget: RegExp
  formats: RegExp
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')

const cache = new WeakMap<PairTable, CompiledTable>()

/** Compiles a table once (cached by identity). */
export function compileTable(table: PairTable): CompiledTable {
  const hit = cache.get(table)
  if (hit) return hit
  const entries: CompiledEntry[] = table.entries.map(entry => {
    const aliases = [...entry.aliases].sort((a, b) => b.length - a.length).map(escape).join('|')
    const version = entry.versioned ? '(?:\\s?(\\d{1,2}(?:\\.\\d{1,2})?)(?![\\d.]*\\s*(?:%|k\\b|files?\\b|lines?\\b)))?' : ''
    const flags = entry.caseSensitive ? 'gu' : 'giu'
    // Not after a dot ("config.js", "jest.config.ts"): dotted names such as "Node.js" are aliases of their own.
    return { entry, pattern: new RegExp(`(?<![\\w+#.])(?:${aliases})${version}(?![\\w+#])`, flags) }
  })
  const byId = new Map(table.entries.map(entry => [entry.id, entry] as const))
  const extToLanguage = new Map<string, string>()
  for (const entry of table.entries) {
    if (entry.kind !== 'language') continue
    for (const ext of entry.exts) if (!extToLanguage.has(ext)) extToLanguage.set(ext, entry.id)
  }
  const constructs = table.constructs.map(pair => ({
    pair,
    from: new RegExp(`(?<![\\w-])(?:${pair.from.join('|')})(?![\\w-])`, 'giu'),
    to: new RegExp(`(?<![\\w-])(?:${pair.to.join('|')})(?![\\w-])`, 'giu'),
  }))
  const dottedAliases = new Set(table.entries.flatMap(entry => entry.aliases).filter(alias => alias.includes('.')).map(alias => alias.toLowerCase()))
  const compiled: CompiledTable = {
    table, entries, byId, extToLanguage, constructs, dottedAliases,
    humanTarget: new RegExp(`\\b(?:to|into|in)\\s+(?:plain\\s+|simple\\s+|proper\\s+)?(?:${HUMAN_LANGUAGES.map(escape).join('|')})(?![\\w])`, 'iu'),
    formats: new RegExp(`(?<![\\w.])(?:${FILE_FORMATS.map(escape).join('|')})(?![\\w])`, 'iu'),
  }
  cache.set(table, compiled)
  return compiled
}

/** Language ids whose files count for an entry (itself, or its hosts for a framework). */
export function languageIdsOf(compiled: CompiledTable, id: string): readonly string[] {
  const entry = compiled.byId.get(id)
  if (!entry) return []
  return entry.kind === 'language' ? [entry.id] : [...(entry.host ?? [])]
}
