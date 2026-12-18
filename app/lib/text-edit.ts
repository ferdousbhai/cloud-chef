/** Surgical exact-match text replacement shared by MCP `edit_files` and the account runtime's `/v1/projects/commit`. */

export type TextEdit = {
  path: string;
  oldText: string;
  newText: string;
  replaceAll?: boolean;
};

export function applyTextEdit(
  content: string,
  edit: TextEdit,
): { content: string; replacements: number } | { error: string } {
  const parts = content.split(edit.oldText);
  const occurrences = parts.length - 1;
  if (occurrences === 0) {
    return {
      error: `Could not find oldText in "${edit.path}". Call read_file to inspect the exact lines before editing.`,
    };
  }
  if (occurrences > 1 && !edit.replaceAll) {
    return {
      error: `Found ${occurrences} matches for oldText in "${edit.path}". Include more surrounding lines in oldText or set replaceAll=true.`,
    };
  }
  if (edit.replaceAll) {
    return { content: parts.join(edit.newText), replacements: occurrences };
  }
  const idx = content.indexOf(edit.oldText);
  return {
    content: `${content.slice(0, idx)}${edit.newText}${content.slice(idx + edit.oldText.length)}`,
    replacements: 1,
  };
}
