/** Android records Ogg Opus, so the recording uploads as it is. */
export function withUploadRecording<T>(
  uri: string,
  upload: (uri: string) => Promise<T>,
): Promise<T> {
  return upload(uri);
}
