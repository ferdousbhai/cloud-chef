export const ACCOUNT_RUNTIME_SERVICE = 'cloudchef-account-runtime';
export const ACCOUNT_RUNTIME_PROTOCOL_VERSION = 1;

/** Limits for ZIP uploads and repo file inspection in the account runtime. */
export const ACCOUNT_RUNTIME_MAX_FILES = 1_000;
export const ACCOUNT_RUNTIME_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const ACCOUNT_RUNTIME_MAX_UPLOAD_BYTES = 24 * 1024 * 1024;
export const ACCOUNT_RUNTIME_MAX_UPLOADED_FILES_BYTES = 48 * 1024 * 1024;
export const ACCOUNT_RUNTIME_MAX_BLOB_READ_BYTES = 512 * 1024;
/** POSIX PATH_MAX ceiling shared across repository path reads, commits, build plans, and MCP tools. */
export const ACCOUNT_RUNTIME_MAX_PATH_LENGTH = 4_096;

export type AccountRuntimeCommit = {
  hash: string;
  message: string;
  author: { name: string; email: string };
  committedAt: number;
  parents: string[];
};

export type AccountRuntimeTreeEntry = {
  path: string;
  mode: string;
  oid: string;
};

export type AccountRuntimeBlob = {
  path: string;
  oid: string;
  size: number;
  binary: boolean;
  truncated: boolean;
  content: string | null;
};

export type AccountRuntimeBranch = {
  name: string;
  commit: string;
};

export type AccountRuntimeCommitDiffFile = {
  path: string;
  status: 'added' | 'modified' | 'removed';
  before: string | null;
  after: string | null;
  binary: boolean;
  truncated: boolean;
};

export type AccountRuntimeSearchMatch = {
  path: string;
  line: number;
  text: string;
};
