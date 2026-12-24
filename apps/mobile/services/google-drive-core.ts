// Google Drive requests for the Gallery, without any phone APIs so they can be
// tested: building the URLs and upload body, and reading Drive's answers.
// Invento only asks for `drive.file`: it sees the files it created itself.

export const DRIVE_FILE_SCOPE = 'https://www.googleapis.com/auth/drive.file';
export const DRIVE_FOLDER_NAME = 'Invento';
export const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
/** Files are read into memory to upload, so keep them to a sensible size. */
export const DRIVE_MAX_FILE_BYTES = 20 * 1024 * 1024;

const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FILE_FIELDS = 'id,name,mimeType,thumbnailLink,webViewLink,createdTime,size';

export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  createdTime: string;
  size?: number;
  thumbnailLink?: string;
  webViewLink?: string;
};

export type DriveFileList = { files: DriveFile[]; nextPageToken?: string };

export const SHEET_MIME_TYPES = [
  'text/csv',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
] as const;
const CSV_ALIASES = ['text/comma-separated-values', 'application/csv', 'text/x-csv', 'application/x-csv'];

export type GalleryFileKind = 'image' | 'pdf' | 'sheet';

/**
 * The type to store a file as. Phones label CSV files several ways, and
 * pickers sometimes give a generic type, so the file name's extension decides
 * when the type alone does not.
 */
export function galleryMimeType(mimeType: string | null | undefined, name?: string | null): string {
  const type = (mimeType ?? '').toLowerCase().split(';')[0].trim();
  const extension = (name ?? '').toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? '';
  if (CSV_ALIASES.includes(type) || extension === 'csv') return 'text/csv';
  if (extension === 'xlsx') return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  if (extension === 'xls') return 'application/vnd.ms-excel';
  if (extension === 'pdf' && (!type || type === 'application/octet-stream')) return 'application/pdf';
  return type;
}

/** Photos, PDFs and spreadsheets (Excel, CSV) are what the Gallery keeps. */
export function galleryFileKind(mimeType: string | null | undefined): GalleryFileKind | null {
  const type = (mimeType ?? '').toLowerCase();
  if (type.startsWith('image/')) return 'image';
  if (type === 'application/pdf') return 'pdf';
  if ((SHEET_MIME_TYPES as readonly string[]).includes(type)) return 'sheet';
  return null;
}

export function isGalleryFileType(mimeType: string | null | undefined): boolean {
  return galleryFileKind(mimeType) !== null;
}

/** Quotes a value for a Drive search query. */
const quoted = (value: string) => `'${value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;

export function folderSearchUrl(name = DRIVE_FOLDER_NAME): string {
  const q = `name = ${quoted(name)} and mimeType = ${quoted(DRIVE_FOLDER_MIME)} and trashed = false`;
  return `${API}?${new URLSearchParams({ q, fields: 'files(id,name)', spaces: 'drive', pageSize: '10' })}`;
}

export function createFolderRequest(name = DRIVE_FOLDER_NAME): { url: string; body: string } {
  return { url: `${API}?fields=id`, body: JSON.stringify({ name, mimeType: DRIVE_FOLDER_MIME }) };
}

export function listFilesUrl(folderId: string, pageToken?: string, pageSize = 60): string {
  const params = new URLSearchParams({
    q: `${quoted(folderId)} in parents and trashed = false`,
    fields: `nextPageToken,files(${FILE_FIELDS})`,
    orderBy: 'createdTime desc',
    pageSize: String(pageSize),
    spaces: 'drive',
  });
  if (pageToken) params.set('pageToken', pageToken);
  return `${API}?${params}`;
}

export const fileUrl = (id: string) => `${API}/${encodeURIComponent(id)}`;
export const fileContentUrl = (id: string) => `${fileUrl(id)}?alt=media`;

/**
 * A multipart upload whose file part is sent as base64, which Drive accepts
 * and which lets the phone send a file read with expo-file-system.
 */
export function multipartUpload(input: { name: string; mimeType: string; base64: string; folderId: string; boundary: string }): { url: string; contentType: string; body: string } {
  const { boundary } = input;
  const metadata = JSON.stringify({ name: input.name, mimeType: input.mimeType, parents: [input.folderId] });
  const body = [
    `--${boundary}`,
    'Content-Type: application/json; charset=UTF-8',
    '',
    metadata,
    `--${boundary}`,
    `Content-Type: ${input.mimeType}`,
    'Content-Transfer-Encoding: base64',
    '',
    input.base64,
    `--${boundary}--`,
    '',
  ].join('\r\n');
  return { url: `${UPLOAD}?uploadType=multipart&fields=${encodeURIComponent(FILE_FIELDS)}`, contentType: `multipart/related; boundary=${boundary}`, body };
}

function readFile(value: unknown): DriveFile | null {
  if (!value || typeof value !== 'object') return null;
  const file = value as Record<string, unknown>;
  if (typeof file.id !== 'string' || !file.id) return null;
  const size = typeof file.size === 'string' || typeof file.size === 'number' ? Number(file.size) : NaN;
  return {
    id: file.id,
    name: typeof file.name === 'string' ? file.name : 'Untitled',
    mimeType: typeof file.mimeType === 'string' ? file.mimeType : 'application/octet-stream',
    createdTime: typeof file.createdTime === 'string' ? file.createdTime : '',
    ...(Number.isFinite(size) ? { size } : {}),
    ...(typeof file.thumbnailLink === 'string' ? { thumbnailLink: file.thumbnailLink } : {}),
    ...(typeof file.webViewLink === 'string' ? { webViewLink: file.webViewLink } : {}),
  };
}

export function parseDriveFile(body: unknown): DriveFile {
  const file = readFile(body);
  if (!file) throw new Error('Google Drive sent back an unexpected answer.');
  return file;
}

/** Reads a files.list answer, keeping only images and PDFs. */
export function parseFileList(body: unknown): DriveFileList {
  const data = (body ?? {}) as { files?: unknown; nextPageToken?: unknown };
  const files = (Array.isArray(data.files) ? data.files : []).map(readFile).filter((file): file is DriveFile => !!file && isGalleryFileType(file.mimeType));
  return { files, ...(typeof data.nextPageToken === 'string' && data.nextPageToken ? { nextPageToken: data.nextPageToken } : {}) };
}

/** The first folder a folder search found, if any. */
export function parseFolderId(body: unknown): string | null {
  const files = (body as { files?: unknown } | null)?.files;
  const first = Array.isArray(files) ? readFile(files[0]) : null;
  return first?.id ?? null;
}

/** Drive's error message, or a plain one for the status. */
export function driveErrorMessage(status: number, body: unknown): string {
  const message = (body as { error?: { message?: unknown } } | null)?.error?.message;
  if (status === 401) return 'Your Google sign-in has expired. Connect Google Drive again.';
  if (status === 403) return typeof message === 'string' && message ? `Google Drive refused: ${message}` : 'Google Drive refused the request.';
  if (status === 404) return 'That file is no longer in Google Drive.';
  if (status === 429 || status >= 500) return 'Google Drive is busy. Try again in a moment.';
  return typeof message === 'string' && message ? message : `Google Drive answered with error ${status}.`;
}

/** Errors worth retrying later: no network, Drive busy, or an expired sign-in. */
export function isRetryableDriveStatus(status: number): boolean {
  return status === 0 || status === 401 || status === 408 || status === 429 || status >= 500;
}

const EXTENSIONS: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/heic': 'heic', 'image/heif': 'heif', 'image/gif': 'gif', 'application/pdf': 'pdf', 'text/csv': 'csv', 'application/vnd.ms-excel': 'xls', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx' };

const pad = (value: number) => String(value).padStart(2, '0');

/**
 * A tidy file name: the original name without folders or odd characters, or
 * "Photo 2026-12-21 10-30-05.jpg" when the picker gave none.
 */
export function galleryFileName(original: string | null | undefined, mimeType: string, now: Date): string {
  const extension = EXTENSIONS[mimeType.toLowerCase()] ?? (mimeType.split('/')[1] ?? 'bin').replace(/[^a-z0-9]/gi, '').slice(0, 5);
  const base = (original ?? '').split(/[\\/]/).pop()?.replace(/[\u0000-\u001f<>:"|?*]/g, '').trim() ?? '';
  if (base && !/^[0-9a-f-]{20,}(\.\w+)?$/i.test(base)) return /\.[a-z0-9]{2,5}$/i.test(base) ? base.slice(0, 120) : `${base.slice(0, 110)}.${extension}`;
  const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`;
  const kind = galleryFileKind(mimeType);
  return `${kind === 'pdf' ? 'Document' : kind === 'sheet' ? 'Sheet' : 'Photo'} ${stamp}.${extension}`;
}
