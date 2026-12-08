import {
  isAbsolutePath,
  isWindowsAbsolutePath,
  stripSlashPrefixedWindowsDrive,
  tildeHomePath,
} from "./path.ts";

const POSITION_SUFFIX_CAPTURE_PATTERN = /:(\d+)(?::(\d+)|-(\d+))?$/;

const POSITION_HASH_PATTERN = /^#L(\d+)(?:C(\d+)|-L?(\d+))?$/i;

/**
 * Keeps paths percent-encoded to avoid double decoding. `localhost` and `localHostname` (the
 * machine the path lives on) are local authorities; any other becomes a UNC share.
 */
export function parseFileUrlHref(
  href: string,
  localHostname?: string,
): { readonly path: string; readonly hash: string } | null {
  // Chromium on Windows parses any one-letter scheme as a drive letter
  // (`new URL("d:x")` is `file:///D:/x`), so the protocol check alone would turn
  // such links into file links only on Windows.
  if (!href.trim().toLowerCase().startsWith("file:")) return null;
  try {
    const parsed = new URL(href);
    if (parsed.protocol.toLowerCase() !== "file:") return null;

    const host = parsed.hostname.toLowerCase();
    let localHost = "";
    if (host && localHostname) {
      try {
        localHost = new URL(`file://${encodeURIComponent(localHostname)}/`).hostname;
      } catch {
        // System hostnames need not be valid URL authorities; they cannot match a file URI.
      }
    }
    const uncHostname = host === "localhost" || host === localHost ? "" : parsed.hostname;
    const path = uncHostname
      ? `\\\\${uncHostname}${parsed.pathname.replaceAll("/", "\\")}`
      : parsed.pathname;
    if (path.length === 0) return null;
    return { path: stripSlashPrefixedWindowsDrive(quoteStrayPercents(path)), hash: parsed.hash };
  } catch {
    return null;
  }
}

// URL parsing keeps a literal `%` (`100%/`), which would stop the escapes beside it decoding.
// A path that still cannot decode (`%FF`) keeps its original spelling for callers' fallback.
function quoteStrayPercents(path: string): string {
  const quoted = path.replace(/%(?![0-9A-Fa-f]{2})/g, "%25");
  try {
    decodeURIComponent(quoted);
    return quoted;
  } catch {
    return path;
  }
}

export interface FilePathPosition {
  readonly path: string;
  readonly line?: number;
  readonly column?: number;
  /** The last line of a range such as `:42-64`. Editors open at `line`. */
  readonly endLine?: number;
}

export function splitFilePathPosition(path: string, hash = ""): FilePathPosition {
  const suffixMatch = path.match(POSITION_SUFFIX_CAPTURE_PATTERN);
  const match = suffixMatch ?? hash.match(POSITION_HASH_PATTERN);
  if (!match?.[1]) return { path };

  const line = Number.parseInt(match[1], 10);
  const column = match[2] === undefined ? undefined : Number.parseInt(match[2], 10);
  const endLine = match[3] === undefined ? undefined : Number.parseInt(match[3], 10);
  return {
    path: suffixMatch ? path.slice(0, -suffixMatch[0].length) : path,
    ...(line > 0 ? { line } : {}),
    ...(column !== undefined && column > 0 ? { column } : {}),
    ...(line > 0 && endLine !== undefined && endLine > line ? { endLine } : {}),
  };
}

export function formatFilePathPosition(position: FilePathPosition): string {
  if (!position.line) return position.path;
  return `${position.path}:${position.line}${position.column ? `:${position.column}` : ""}`;
}

export function joinPath(base: string, next: string, separator: "/" | "\\"): string {
  if (separator === "\\") {
    const cleanBase = base.replace(/[\\/]+$/, "");
    return `${cleanBase}\\${next.replaceAll("/", "\\")}`;
  }
  const cleanBase = base.replace(/\/+$/, "");
  return `${cleanBase}/${next.replace(/^\/+/, "")}`;
}

function inferHomeFromCwd(cwd: string): string | undefined {
  const posixUser = cwd.match(/^\/Users\/([^/]+)/);
  if (posixUser?.[1]) {
    return `/Users/${posixUser[1]}`;
  }

  const posixHome = cwd.match(/^\/home\/([^/]+)/);
  if (posixHome?.[1]) {
    return `/home/${posixHome[1]}`;
  }

  const windowsUser = cwd.match(/^([A-Za-z]:[\\/]Users[\\/][^\\/]+)/i);
  if (windowsUser?.[1]) {
    return windowsUser[1];
  }

  return undefined;
}

export function resolvePathLinkTarget(rawPath: string, cwd: string): string {
  const position = splitFilePathPosition(rawPath);
  const { path } = position;

  let resolvedPath = path;
  if (path.startsWith("~/") || (isWindowsAbsolutePath(cwd) && path.startsWith("~\\"))) {
    const home = inferHomeFromCwd(cwd);
    if (home) {
      const separator: "/" | "\\" = isWindowsAbsolutePath(home) ? "\\" : "/";
      resolvedPath = joinPath(home, path.slice(2), separator);
    }
  } else if (!isAbsolutePath(path)) {
    const separator: "/" | "\\" = isWindowsAbsolutePath(cwd) ? "\\" : "/";
    resolvedPath = joinPath(cwd, path.replace(/^(?:\.\/)+/, ""), separator);
  }

  return formatFilePathPosition({ ...position, path: resolvedPath });
}

export function fileLinkLabel(file: FilePathPosition, homeDirectory: string | undefined): string {
  return (
    [
      tildeHomePath(file.path, homeDirectory),
      file.line
        ? `L${file.line}${file.endLine ? `–${file.endLine}` : file.column ? `:C${file.column}` : ""}`
        : undefined,
    ]
      .filter(Boolean)
      .join(" · ")
      // macOS stores many names in NFD; compose them for display only.
      .normalize("NFC")
  );
}
