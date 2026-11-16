/**
 * `sidebarFiles` namespace dictionaries, and the namespace's declaration.
 *
 * The failure lines name what the tree could not list, one code each, because a
 * directory that is gone, one outside the workspace, and a path that is not a
 * directory each suggest a different next step.
 *
 * The namespace merge lives with its key set so that any module naming
 * `TranslateNS<'sidebarFiles'>` or `PropsLocale<'sidebarFiles'>` needs only this
 * file, whichever entry a program loads first.
 */
import type {} from '@cortex/client-ui-slots'

declare module '@cortex/client-ui-slots' {
  interface LocaleNamespaceMap {
    /** File-tree type name, guide entry, navigator controls, row states, and failure lines. */
    sidebarFiles: SidebarFilesKey
  }
}

/** Simplified Chinese dictionary and key-set source of truth. */
export const zh = {
  'shortcut.noSession': '请先选择会话',
  'type.label': '文件',
  'guide.title': '工作区文件',
  'guide.description': '浏览会话工作区的文件',
  loading: '正在读取…',
  empty: '空目录',
  // Backport row: English text; Cortex adds no new non-English copy.
  emptyHidden: 'Hidden entries are not shown',
  truncated: '条目太多，只显示了一部分。',
  noWorkspace: '这个会话没有工作区目录。',
  reload: '重新读取',
  autoRefresh: '自动刷新',
  'autoRefresh.enable': '开启自动刷新',
  'autoRefresh.disable': '关闭自动刷新',
  'entry.other': '这不是文件或目录，没法打开。',
  // Rows added by the backport carry the English text; Cortex adds no new non-English copy.
  'entry.noViewer': 'No viewer can open this file.',
  'navigator.show': 'Show file tree',
  'navigator.hide': 'Hide file tree',
  'navigator.resize': 'Resize file tree',
  'error.notFound': '这个目录不在了。可能已被移动或删除。',
  'error.outsideWorkspace': '这个目录在工作区之外，侧栏不会读取它。',
  'error.notDirectory': '这不是一个目录。',
  'error.unavailable': '读取失败：{message}',
  // Search rows added by the backport carry the English text.
  'search.placeholder': 'Search files',
  'search.settings': 'Search settings',
  'search.clear': 'Clear search',
  'search.showHidden': 'Show hidden entries',
  'search.results': 'Results: {count}',
  'search.empty': 'No matches',
  'search.emptyHint.hidden': 'Hidden entries are not shown.',
  'search.emptyHint.excluded': 'Excluded files and directories are not shown.',
  'search.emptyHint.both': 'Hidden entries and excluded files and directories are not shown.',
  'search.emptyHint.ignored': 'Files and directories ignored by ignore files such as .gitignore are not shown.',
  'search.emptyHint.hiddenIgnored': 'Hidden entries, and files and directories ignored by ignore files such as .gitignore, are not shown.',
  'search.emptyHint.excludedIgnored': 'Excluded files and directories, and those ignored by ignore files such as .gitignore, are not shown.',
  'search.emptyHint.all': 'Hidden entries, excluded files and directories, and those ignored by ignore files such as .gitignore, are not shown.',
  'search.emptyHint.label': 'Why there are no matches',
  'search.truncated': 'Showing only the first {count} results. Narrow the search to see the rest.',
  'search.incomplete': 'The search passed its file limit, or some directories could not be read, so results may be incomplete.',
  'search.failed': 'Search failed: {message}',
  'search.retry': 'Retry',
  'settings.title': 'Excluded files and directories',
  'settings.description': 'Only affects search results, not the file tree.',
  'settings.respectGitignore': 'Respect ignore files (.gitignore, etc.)',
  'settings.add': 'Add file or directory',
  'settings.close': 'Close',
  'settings.restore': 'Restore default list',
  'settings.remove': 'Remove {path}',
  'settings.toggle': 'Exclude {path}',
  'settings.invalid.empty': 'Enter a name or relative path.',
  'settings.invalid.nul': 'The path cannot contain a NUL character.',
  'settings.invalid.absolute': 'Use a path relative to the workspace.',
  'settings.invalid.parent': 'The path cannot contain . or .. segments.',
  'settings.invalid.glob': 'The path cannot contain wildcards * ? [ ] { } !.',
} satisfies Record<string, string>

/** Files dictionary key union. */
export type SidebarFilesKey = keyof typeof zh

/** English dictionary, checked against the Chinese key set. */
export const en = {
  'shortcut.noSession': 'Select a session first',
  'type.label': 'Files',
  'guide.title': 'Workspace files',
  'guide.description': 'Browse files in this session\'s workspace',
  loading: 'Reading…',
  empty: 'Empty directory',
  emptyHidden: 'Hidden entries are not shown',
  truncated: 'Too many entries, showing only some of them.',
  noWorkspace: 'This session has no workspace directory.',
  reload: 'Reload',
  autoRefresh: 'Auto refresh',
  'autoRefresh.enable': 'Enable auto refresh',
  'autoRefresh.disable': 'Disable auto refresh',
  'entry.other': 'Not a file or a directory, so it cannot be opened.',
  'entry.noViewer': 'No viewer can open this file.',
  'navigator.show': 'Show file tree',
  'navigator.hide': 'Hide file tree',
  'navigator.resize': 'Resize file tree',
  'error.notFound': 'That directory is gone. It may have been moved or deleted.',
  'error.outsideWorkspace': 'That directory is outside the workspace, so the sidebar will not read it.',
  'error.notDirectory': 'That is not a directory.',
  'error.unavailable': 'Read failed: {message}',
  'search.placeholder': 'Search files',
  'search.settings': 'Search settings',
  'search.clear': 'Clear search',
  'search.showHidden': 'Show hidden entries',
  'search.results': 'Results: {count}',
  'search.empty': 'No matches',
  'search.emptyHint.hidden': 'Hidden entries are not shown.',
  'search.emptyHint.excluded': 'Excluded files and directories are not shown.',
  'search.emptyHint.both': 'Hidden entries and excluded files and directories are not shown.',
  'search.emptyHint.ignored': 'Files and directories ignored by ignore files such as .gitignore are not shown.',
  'search.emptyHint.hiddenIgnored': 'Hidden entries, and files and directories ignored by ignore files such as .gitignore, are not shown.',
  'search.emptyHint.excludedIgnored': 'Excluded files and directories, and those ignored by ignore files such as .gitignore, are not shown.',
  'search.emptyHint.all': 'Hidden entries, excluded files and directories, and those ignored by ignore files such as .gitignore, are not shown.',
  'search.emptyHint.label': 'Why there are no matches',
  'search.truncated': 'Showing only the first {count} results. Narrow the search to see the rest.',
  'search.incomplete': 'The search passed its file limit, or some directories could not be read, so results may be incomplete.',
  'search.failed': 'Search failed: {message}',
  'search.retry': 'Retry',
  'settings.title': 'Excluded files and directories',
  'settings.description': 'Only affects search results, not the file tree.',
  'settings.respectGitignore': 'Respect ignore files (.gitignore, etc.)',
  'settings.add': 'Add file or directory',
  'settings.close': 'Close',
  'settings.restore': 'Restore default list',
  'settings.remove': 'Remove {path}',
  'settings.toggle': 'Exclude {path}',
  'settings.invalid.empty': 'Enter a name or relative path.',
  'settings.invalid.nul': 'The path cannot contain a NUL character.',
  'settings.invalid.absolute': 'Use a path relative to the workspace.',
  'settings.invalid.parent': 'The path cannot contain . or .. segments.',
  'settings.invalid.glob': 'The path cannot contain wildcards * ? [ ] { } !.',
} satisfies Record<SidebarFilesKey, string>
