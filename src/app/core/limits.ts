export const MAX_ZIP_BYTES = 8 * 1024 * 1024; // 8 MiB uploaded zip limit
export const MAX_YAML_BYTES = 4 * 1024 * 1024; // 4 MiB single YAML file limit
export const MAX_ZIP_ENTRIES = 2000;
export const MAX_ENTRY_UNPACKED_BYTES = 4 * 1024 * 1024; // 4 MiB per archive entry
export const MAX_TOTAL_UNPACKED_BYTES = 64 * 1024 * 1024; // 64 MiB total unpacked across archive
export const MAX_COMPRESSION_RATIO = 100;
export const RATIO_CHECK_MIN_BYTES = 4096;

export const MAX_YAML_ALIASES = 50;
export const MAX_YAML_DEPTH = 32;

export const WORKER_TIMEOUT_MS = 10_000;

export const MAX_MERMAID_TEXT_LENGTH = 50_000;
export const MAX_MERMAID_EDGES = 350;
export const MAX_MERMAID_LABEL_LENGTH = 48;

export const MAX_CACHE_ENTRIES = 8;
