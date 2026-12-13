export async function droppedFiles(data: DataTransfer): Promise<File[]> {
  const read = async (entry: FileSystemEntry): Promise<File[]> => {
    if (entry.isFile) {
      const file = await new Promise<File>((resolve, reject) => (entry as FileSystemFileEntry).file(resolve, reject));
      return [file];
    }
    const reader = (entry as FileSystemDirectoryEntry).createReader();
    const files: File[] = [];
    for (;;) {
      const entries = await new Promise<FileSystemEntry[]>((resolve, reject) => reader.readEntries(resolve, reject));
      if (!entries.length) break;
      for (const child of entries) files.push(...await read(child));
    }
    return files;
  };
  const entries = Array.from(data.items).map(item => item.webkitGetAsEntry()).filter((entry): entry is FileSystemEntry => entry !== null);
  if (!entries.length) return Array.from(data.files);
  const files: File[] = [];
  for (const entry of entries) files.push(...await read(entry));
  return files;
}
