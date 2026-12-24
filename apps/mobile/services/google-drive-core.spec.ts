import { describe, expect, it } from 'vitest';
import {
  createFolderRequest,
  driveErrorMessage,
  folderSearchUrl,
  galleryFileKind,
  galleryFileName,
  galleryMimeType,
  isGalleryFileType,
  isRetryableDriveStatus,
  listFilesUrl,
  multipartUpload,
  parseDriveFile,
  parseFileList,
  parseFolderId,
} from './google-drive-core';

const query = (url: string) => new URL(url).searchParams;

describe('Google Drive requests for the Gallery', () => {
  it('finds the Invento folder by name and type, skipping the bin', () => {
    const q = query(folderSearchUrl()).get('q');
    expect(q).toBe("name = 'Invento' and mimeType = 'application/vnd.google-apps.folder' and trashed = false");
    expect(JSON.parse(createFolderRequest().body)).toEqual({ name: 'Invento', mimeType: 'application/vnd.google-apps.folder' });
  });

  it('quotes names safely in a search', () => {
    expect(query(folderSearchUrl("Ravi's shop")).get('q')).toContain("name = 'Ravi\\'s shop'");
  });

  it('lists a folder newest first, with paging', () => {
    const params = query(listFilesUrl('folder1', 'next-page'));
    expect(params.get('q')).toBe("'folder1' in parents and trashed = false");
    expect(params.get('orderBy')).toBe('createdTime desc');
    expect(params.get('pageToken')).toBe('next-page');
    expect(params.get('fields')).toContain('thumbnailLink');
    expect(query(listFilesUrl('folder1')).has('pageToken')).toBe(false);
  });

  it('builds a multipart upload into the folder with the file as base64', () => {
    const upload = multipartUpload({ name: 'Bill.jpg', mimeType: 'image/jpeg', base64: 'AAAA', folderId: 'folder1', boundary: 'b1' });
    expect(upload.url).toContain('uploadType=multipart');
    expect(upload.contentType).toBe('multipart/related; boundary=b1');
    const parts = upload.body.split('\r\n');
    expect(parts[0]).toBe('--b1');
    expect(JSON.parse(parts[3])).toEqual({ name: 'Bill.jpg', mimeType: 'image/jpeg', parents: ['folder1'] });
    expect(upload.body).toContain('Content-Type: image/jpeg\r\nContent-Transfer-Encoding: base64\r\n\r\nAAAA\r\n--b1--');
  });

  it('reads Drive files, keeping only photos and PDFs', () => {
    const list = parseFileList({
      nextPageToken: 'p2',
      files: [
        { id: 'a', name: 'Bill.jpg', mimeType: 'image/jpeg', createdTime: '2026-12-20T10:00:00Z', size: '2048', thumbnailLink: 'https://thumb' },
        { id: 'b', name: 'Notes.txt', mimeType: 'text/plain' },
        { id: 'c', name: 'Invoice.pdf', mimeType: 'application/pdf' },
        { name: 'no id', mimeType: 'image/png' },
      ],
    });
    expect(list.nextPageToken).toBe('p2');
    expect(list.files.map((file) => file.id)).toEqual(['a', 'c']);
    expect(list.files[0]).toMatchObject({ size: 2048, thumbnailLink: 'https://thumb' });
    expect(parseFileList(null)).toEqual({ files: [] });
  });

  it('reads the folder id and rejects an answer without a file id', () => {
    expect(parseFolderId({ files: [{ id: 'f1', name: 'Invento' }] })).toBe('f1');
    expect(parseFolderId({ files: [] })).toBeNull();
    expect(() => parseDriveFile({})).toThrow();
  });

  it('accepts Excel and CSV however the phone labels them', () => {
    expect(galleryMimeType('text/comma-separated-values', 'stock.csv')).toBe('text/csv');
    expect(galleryMimeType('application/octet-stream', 'Rates.CSV')).toBe('text/csv');
    expect(galleryMimeType('text/plain', 'export.csv')).toBe('text/csv');
    expect(galleryMimeType('application/octet-stream', 'Stock.xlsx')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    expect(galleryMimeType('', 'old.xls')).toBe('application/vnd.ms-excel');
    expect(galleryMimeType('application/octet-stream', 'bill.pdf')).toBe('application/pdf');
    expect(galleryMimeType('IMAGE/JPEG', 'x.jpg')).toBe('image/jpeg');
    expect(galleryFileKind('text/csv')).toBe('sheet');
    expect(galleryFileKind('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toBe('sheet');
    expect(galleryFileKind('application/pdf')).toBe('pdf');
    expect(galleryFileKind('image/png')).toBe('image');
    expect(galleryFileKind('application/zip')).toBeNull();
    expect(galleryFileName(null, 'text/csv', new Date(2026, 11, 24, 8, 0, 0))).toBe('Sheet 2026-12-24 08-00-00.csv');
  });

  it('accepts images, PDFs and spreadsheets only', () => {
    expect(isGalleryFileType('image/heic')).toBe(true);
    expect(isGalleryFileType('application/pdf')).toBe(true);
    expect(isGalleryFileType('video/mp4')).toBe(false);
    expect(isGalleryFileType(null)).toBe(false);
  });

  it('names files tidily, or by date when the picker gave none', () => {
    const now = new Date(2026, 11, 21, 9, 5, 7);
    expect(galleryFileName('/storage/emulated/0/DCIM/IMG_2041.jpg', 'image/jpeg', now)).toBe('IMG_2041.jpg');
    expect(galleryFileName('Supplier bill', 'application/pdf', now)).toBe('Supplier bill.pdf');
    expect(galleryFileName(null, 'image/jpeg', now)).toBe('Photo 2026-12-21 09-05-07.jpg');
    expect(galleryFileName('3f2a9c1e-7b4d-4e8a-9c1e-7b4d4e8a9c1e.jpeg', 'image/jpeg', now)).toBe('Photo 2026-12-21 09-05-07.jpg');
    expect(galleryFileName('', 'application/pdf', now)).toBe('Document 2026-12-21 09-05-07.pdf');
  });

  it('explains Drive errors and knows which to retry later', () => {
    expect(driveErrorMessage(401, null)).toMatch(/Connect Google Drive again/);
    expect(driveErrorMessage(403, { error: { message: 'Quota exceeded' } })).toBe('Google Drive refused: Quota exceeded');
    expect(driveErrorMessage(503, null)).toMatch(/busy/);
    expect([0, 401, 429, 500, 503].every(isRetryableDriveStatus)).toBe(true);
    expect([400, 403, 404].some(isRetryableDriveStatus)).toBe(false);
  });
});
